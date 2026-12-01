import { handleDelete } from "./handlers/privacy";
import { ADMIN_CHAT_ID, bot, sendMessage } from "./bot";
import { startScheduler } from "./scheduler";
import { connectDatabase } from "./database";
import { sweepLinkedAccounts } from "./desco/slots";
import { startHealthCheckServer } from "./health";
import { startKeepAlive } from "./keepalive";
import { autoRegisterMiddleware } from "./middleware/autoRegister";
import { handleStart, handleHelp, handleMe, handleUpdate, handleBalance, handleSubscribe, handleUsage, handleRecharges, handleCancel, userSessions } from "./handlers/commands";
import { handleCallbackQuery } from "./handlers/callbacks";
import { handleTextMessage } from "./handlers/textMessages";
import { handleSupport, handleActAs, handleDone, handleLeave } from "./handlers/support";
import { handleTickets, handleTicket } from "./handlers/tickets";
import { handleSupportReplyCommand } from "./handlers/supportConversation";
import { userIdOf } from "./services/SupportService";
import { startBotWithRetry, markShuttingDown } from "./utils/botLauncher";
import { BOT_COMMANDS, registerBotCommands } from "./botCommands";
import { offerVersionAnnouncement } from "./utils/announcer";
import { handleUsers } from "./handlers/users";
import { handleRelease } from "./handlers/release";
import { escapeHtml } from "./utils/html";

// Apply middleware
bot.use(autoRegisterMiddleware);

// A command means the user has moved on, so any half-finished guided step is
// dropped before the command runs. Otherwise the step kept catching messages.
bot.use(async (ctx, next) => {
    const text = ctx.message && "text" in ctx.message ? ctx.message.text : "";
    const userId = userIdOf(ctx);
    if (userId && text.startsWith("/")) {
        userSessions.delete(userId);
    }
    await next();
});

// Global error handler for bot errors
bot.catch(async (err: any, ctx: any) => {
    console.error("❌ Bot error:", err);
    try {
        await sendMessage(
            `🚨 <b>Bot Error</b>\n\n` +
            `<b>Error:</b> ${escapeHtml(err.message)}\n` +
            `<b>User:</b> ${ctx.from?.id || 'Unknown'}\n` +
            `<b>Update:</b> ${ctx.updateType}`,
            932626321 // Your admin chat ID
        );
    } catch (notifyError) {
        console.error("Failed to send error notification:", notifyError);
    }
});

// Register command handlers
bot.command("start", handleStart);
bot.command("help", handleHelp);
bot.command("me", handleMe);
bot.command("update", handleUpdate);
bot.command("balance", handleBalance);
bot.command("usage", handleUsage);
bot.command("cancel", handleCancel);
bot.command("recharges", handleRecharges);
bot.command("subscribe", handleSubscribe);
bot.command("support", handleSupport);
bot.command("leave", handleLeave);
bot.command("delete", handleDelete);
// Admin only, and left out of the command menu.
bot.command("actas", handleActAs);
bot.command("done", handleDone);
bot.command("tickets", handleTickets);
bot.command("ticket", (ctx) => handleTicket(ctx));
bot.command("reply", handleSupportReplyCommand);
bot.command("release", handleRelease);
bot.command("users", handleUsers);

// Register event handlers
bot.on("callback_query", handleCallbackQuery);
bot.on("text", handleTextMessage);

/**
 * Checks the token with Telegram, retrying network failures. A single failed
 * request used to end the start-up, and a deploy failed on one blip between
 * the host and Telegram. A rejected token (401) is not retried.
 */
async function authenticateWithRetry(attempts = 5) {
    for (let attempt = 1; ; attempt++) {
        try {
            const botInfo = await bot.telegram.getMe();
            console.log(`✅ Bot authenticated as: @${botInfo.username}`);
            return;
        } catch (authError: any) {
            console.error(`❌ Failed to authenticate bot (attempt ${attempt}/${attempts}):`, authError.message);
            if (authError?.response?.error_code === 401 || attempt >= attempts) {
                throw new Error('Bot token invalid or network issue');
            }
            await new Promise(resolve => setTimeout(resolve, attempt * 5000));
        }
    }
}

(async () => {
    try {
        // Check environment
        const environment = process.env.NODE_ENV || 'development';
        console.log(`🚀 Starting bot in ${environment} mode...`);

        // Warn if potentially running duplicate instances
        if (environment === 'development') {
            console.log('⚠️  Running in DEVELOPMENT mode');
            console.log('⚠️  Make sure production instance is STOPPED to avoid conflicts!');
            console.log('⚠️  If you see 409 errors, another instance is already running!');
        }

        await authenticateWithRetry();

        // Start health check server (required for Render)
        console.log("Starting health check server...");
        startHealthCheckServer();

        // Start keep-alive mechanism (prevents Render from sleeping)
        console.log("Starting keep-alive mechanism...");
        startKeepAlive();

        console.log("Connecting to database...");
        await connectDatabase();

        console.log("Launching the TG bot with retry logic...");
        await startBotWithRetry(bot);

        // Telegram keeps the command menu server-side, so it has to be pushed
        // on every start or it silently keeps whatever was set previously.
        try {
            await registerBotCommands(bot.telegram, ADMIN_CHAT_ID);
            console.log(`✅ Registered ${BOT_COMMANDS.length} commands with Telegram`);
        } catch (cmdError: any) {
            console.error("⚠️ Failed to register command menu:", cmdError.message);
        }

        await sendMessage(`<b>✅ Bot started</b>\n<b>${escapeHtml(environment)}</b>\n${new Date().toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })} Dhaka`);

        // A restart can leave accounts linked to the bot's portal profile.
        sweepLinkedAccounts()
            .then((count) => count > 0 && console.log(`Unlinked ${count} leftover DESCO account(s)`))
            .catch((error) => console.error("Could not sweep linked DESCO accounts:", (error as Error).message));

        await startScheduler();

        // Offers this version's release notes to the admin for approval; it
        // never broadcasts on its own.
        try {
            await offerVersionAnnouncement(bot);
        } catch (announceError: any) {
            console.error("Failed to offer version announcement:", announceError.message);
        }

        console.log(`✅ Bot is running and ready to serve multiple users!`);

        process.once("SIGINT", async () => {
            console.log("🛑 Shutting down gracefully...");
            markShuttingDown();
            await sendMessage("<b>⏸️ Bot stopping</b>\nShutdown in progress · Admin status", 932626321);
            bot.stop("SIGINT");
            process.exit(0);
        });
        process.once("SIGTERM", async () => {
            console.log("🛑 Shutting down gracefully...");
            markShuttingDown();
            await sendMessage("<b>⏸️ Bot stopping</b>\nShutdown in progress · Admin status", 932626321);
            bot.stop("SIGTERM");
            process.exit(0);
        });
    } catch (error: any) {
        console.error("❌ Failed to start bot:", error);

        // Try to send error notification to admin
        try {
            // Create a temporary bot instance just for sending the error
            const { Telegraf } = require("telegraf");
            const errorBot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN || "");

            await errorBot.telegram.sendMessage(
                932626321,
                `🚨 <b>Bot Startup Failed</b>\n\n` +
                `<b>Error:</b> ${escapeHtml(error.message)}\n` +
                `<blockquote expandable>${escapeHtml(error.stack?.substring(0, 500))}</blockquote>\n` +
                `<b>Time:</b> ${new Date().toISOString()}`,
                { parse_mode: "HTML" }
            );
        } catch (notifyError) {
            console.error("❌ Failed to send startup error notification:", notifyError);
        }

        process.exit(1);
    }
})();

// Handle uncaught exceptions
process.on('uncaughtException', async (error) => {
    console.error('❌ Uncaught Exception:', error);

    try {
        await sendMessage(
            `🚨 <b>Uncaught Exception</b>\n\n` +
            `<b>Error:</b> ${escapeHtml(error.message)}\n` +
            `<blockquote expandable>${escapeHtml(error.stack?.substring(0, 500))}</blockquote>`,
            932626321
        );
    } catch (err) {
        console.error("Failed to send exception notification");
    }

    process.exit(1);
});

// Handle unhandled promise rejections
process.on('unhandledRejection', async (reason: any) => {
    console.error('❌ Unhandled Rejection:', reason);

    try {
        await sendMessage(
            `🚨 <b>Unhandled Promise Rejection</b>\n\n` +
            `<b>Reason:</b> ${escapeHtml(reason?.message || reason)}\n` +
            `<blockquote expandable>${escapeHtml(reason?.stack?.substring(0, 500) || 'No stack trace')}</blockquote>`,
            932626321
        );
    } catch (err) {
        console.error("Failed to send rejection notification");
    }
});
