import { userLanguage } from "../ai/language";
import { Context } from "telegraf";
import { UserService } from "../services/UserService";
import { Markup } from "telegraf";
import { formatCommandList } from "../botCommands";
import { userIdOf } from "../services/SupportService";
import { startNumberStep } from "./onboarding";
import { pauseSupportConversation } from "./supportConversation";

export { userSessions } from "./guidedSession";
import { userSessions } from "./guidedSession";
import { showHome } from "./menu";
import { takePendingConsent } from "../services/ConsentService";
import { showSettings } from "./settings";
import { showWelcome } from "./setup";
import { tr } from "../utils/menuText";

export async function handleCancel(ctx: Context) {
    const userId = userIdOf(ctx);
    if (!userId) return;
    await pauseSupportConversation(ctx);

    userSessions.delete(userId);
    takePendingConsent(userId);
    await UserService.dismissConsentPrompt(ctx.from?.id ?? userId);
    await showHome(ctx, tr(userLanguage(await UserService.getUser(userId), ctx), "Cancelled. Step closed.", "বাতিল হয়েছে। ধাপ বন্ধ করা হয়েছে।"));
}

export async function handleStart(ctx: Context) {
    const id = userIdOf(ctx);
    if (!id) return;
    userSessions.delete(id);
    takePendingConsent(id);
    const user = await UserService.getUser(id);
    if (!user || (!user.accountNo && !user.meterNo)) await showWelcome(ctx);
    else await showHome(ctx);
}

export async function handleHelp(ctx: Context) {
    const helpText = `
📚 <b>DESCO Balance Check Bot - Help</b>

<b>Available Commands:</b>

${formatCommandList()}

<b>💬 Just ask:</b>
You can also type a question instead of using a command — for example
<i>"koto din cholbe?"</i> or <i>"last 7 days usage koto?"</i>

<b>About Subscriptions:</b>
When subscribed, you'll receive automatic balance notifications at your chosen times. You can also set a low balance threshold for alerts.

Need help? Use /support and describe the issue here. AI will try to help, then pass it to the admin if needed. To stop using the bot, use /delete.
`;
    await ctx.reply(helpText, { parse_mode: "HTML" });
}

export async function handleMe(ctx: Context) { await showSettings(ctx); }
export async function handleUpdate(ctx: Context) { await showSettings(ctx); }

export async function handleBalance(ctx: Context) {
    const userId = userIdOf(ctx);

    if (!userId) {
        await ctx.reply("Unable to identify user.");
        return;
    }

    const user = await UserService.getUser(userId);

    // All users follow the same flow - no admin special treatment
    if (user && (user.accountNo || user.meterNo)) {
        // User has saved account details
        await ctx.reply(
            "Choose an option:",
            Markup.inlineKeyboard([
                [Markup.button.callback("Use My Saved Account", "use_saved")],
                [Markup.button.callback("Enter Different Details", "enter_custom")]
            ])
        );
    } else {
        // For users without saved details
        await startNumberStep(ctx, "one_off_number");
    }
}

export async function handleUsage(ctx: Context) {
    const userId = userIdOf(ctx);
    if (!userId) return;

    const user = await UserService.getUser(userId);

    if (!user || (!user.accountNo && !user.meterNo)) {
        await ctx.reply("❌ Please set up your account using /start first.");
        return;
    }

    await ctx.reply(
        "📊 <b>Usage Overview</b>\n\nHow many days would you like to see?",
        {
            parse_mode: "HTML",
            ...Markup.inlineKeyboard([
                [
                    Markup.button.callback("7 days", "usage_7"),
                    Markup.button.callback("15 days", "usage_15"),
                    Markup.button.callback("30 days", "usage_30"),
                ],
                [Markup.button.callback("✏️ Custom", "usage_custom")],
                [Markup.button.callback("❌ Cancel", "cancel")],
            ]),
        }
    );
}

export async function handleRecharges(ctx: Context) {
    const userId = userIdOf(ctx);
    if (!userId) return;

    const user = await UserService.getUser(userId);

    if (!user || (!user.accountNo && !user.meterNo)) {
        await ctx.reply("❌ Please set up your account using /start first.");
        return;
    }

    await ctx.reply(
        "💳 <b>Recharge History</b>\n\nWhich period would you like to see?",
        {
            parse_mode: "HTML",
            ...Markup.inlineKeyboard([
                [
                    Markup.button.callback("30 days", "recharges_30"),
                    Markup.button.callback("90 days", "recharges_90"),
                    Markup.button.callback("1 year", "recharges_365"),
                ],
                [Markup.button.callback("❌ Cancel", "cancel")],
            ]),
        }
    );
}

export async function handleSubscribe(ctx: Context) {
    const userId = userIdOf(ctx);
    if (!userId) return;

    const user = await UserService.getUser(userId);
    if (!user) {
        await ctx.reply("❌ Please use /start to set up your account first.");
        return;
    }

    if (!user.accountNo && !user.meterNo) {
        await ctx.reply("❌ Please set up your account details using /start before subscribing.");
        return;
    }

    const status = user.isSubscribed ? "ON" : "OFF";
    const toggleText = user.isSubscribed ? "Turn OFF" : "Turn ON";

    await ctx.reply(
        `🔔 <b>Notification Subscription</b>\n\n` +
        `Current Status: <b>${status}</b>\n\n` +
        `When subscribed, you'll receive balance updates at your set times.\n` +
        `Current notification times: ${user.notificationTimes.join(", ")}`,
        {
            parse_mode: "HTML",
            ...Markup.inlineKeyboard([
                [Markup.button.callback(`${toggleText} Notifications`, "toggle_subscription")],
                [Markup.button.callback("⚙️ Change Notification Times", "update_times")],
                [Markup.button.callback("❌ Cancel", "cancel")]
            ])
        }
    );
}
