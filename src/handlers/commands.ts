import { performBalanceCheck } from "../utils/balanceChecker";
import { showStatus } from "../utils/statusCard";
import { showScreen } from "./menu";
import { userLanguage } from "../ai/language";
import { Context } from "telegraf";
import { UserService } from "../services/UserService";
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

    // A saved number goes straight to the card; picking it again was an extra tap.
    if (user && (user.accountNo || user.meterNo)) {
        await performBalanceCheck(ctx, { accountNo: user.accountNo, meterNo: user.meterNo });
    } else {
        await startNumberStep(ctx, "one_off_number");
    }
}

export async function handleUsage(ctx: Context) {
    const userId = userIdOf(ctx);
    if (!userId) return;

    const user = await UserService.getUser(userId);

    if (!user || (!user.accountNo && !user.meterNo)) {
        await showStatus(ctx, "missing");
        return;
    }

    const bn = userLanguage(user, ctx) === "bn";
    await showScreen(ctx, bn ? "<b>📊 ব্যবহার</b>\nকত দিনের ব্যবহার দেখতে চান?" : "<b>📊 Usage</b>\nChoose a period", [
        [7, 15, 30].map(days => ({ text: `${days} ${bn ? "দিন" : "days"}`, callback_data: `usage_${days}` })),
        [{ text: bn ? "অন্য সময়" : "Custom", callback_data: "usage_custom" }, { text: bn ? "‹ হোম" : "‹ Home", callback_data: "home" }],
    ]);
}

export async function handleRecharges(ctx: Context) {
    const userId = userIdOf(ctx);
    if (!userId) return;

    const user = await UserService.getUser(userId);

    if (!user || (!user.accountNo && !user.meterNo)) {
        await showStatus(ctx, "missing");
        return;
    }

    const bn = userLanguage(user, ctx) === "bn";
    await showScreen(ctx, bn ? "<b>💳 রিচার্জ</b>\nসময় বেছে নিন" : "<b>💳 Recharges</b>\nChoose a period", [
        [30, 90, 365].map(days => ({ text: days === 365 ? bn ? "১ বছর" : "1 year" : `${days} ${bn ? "দিন" : "days"}`, callback_data: `recharges_${days}` })),
        [{ text: bn ? "‹ হোম" : "‹ Home", callback_data: "home" }],
    ]);
}

export async function handleSubscribe(ctx: Context) {
    const userId = userIdOf(ctx);
    if (!userId) return;

    const user = await UserService.getUser(userId);
    if (!user || (!user.accountNo && !user.meterNo)) {
        await showStatus(ctx, "missing");
        return;
    }
    await showSettings(ctx);
}
