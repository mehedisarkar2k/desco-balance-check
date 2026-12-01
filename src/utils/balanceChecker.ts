import { showStatus } from "./statusCard";
import { overviewScreen, rechargeScreen } from "./reportActions";
import { ensureContextConsent } from "../services/ConsentService";
import { Context } from "telegraf";
import { sendMessage, ADMIN_CHAT_ID } from "../bot";
import { escapeHtml } from "./html";
import { getBalanceReport } from "./usage";
import { balanceScreen } from "./balanceActions";
import { showScreen } from "../handlers/menu";
import { UserService } from "../services/UserService";
import { userIdOf } from "../services/SupportService";
import { userLanguage } from "../ai/language";
import {
    getOverview,
    getRecharges,
} from "./overview";

export async function performBalanceCheck(
    ctx: Context,
    params: { accountNo?: string; meterNo?: string },
    newMessage = false
) {
    if (!(await ensureContextConsent(ctx))) return;
    if (!params.accountNo && !params.meterNo) {
        await showStatus(ctx, "missing");
        return;
    }

    const result = await getBalanceReport({
        accountNo: params.accountNo,
        meterNo: params.meterNo
    }).catch((error: unknown) => ({
        success: false as const, report: undefined, attemptedUrls: undefined,
        error: error instanceof Error ? error.message : String(error),
    }));

    if (result.success && result.report) {
        const userId = userIdOf(ctx)!;
        const user = await UserService.getUser(userId);
        const screen = balanceScreen({ telegramId: userId, language: userLanguage(user, ctx),
            threshold: user?.threshold, thresholdDays: user?.thresholdDays }, result.report);
        if (newMessage) await ctx.reply(screen.text, { parse_mode: "HTML", reply_markup: screen.reply_markup });
        else await showScreen(ctx, screen.text, screen.reply_markup.inline_keyboard);
        return;
    }

    await reportFailure(ctx, "Balance Fetch Failed", result.error, result.attemptedUrls, newMessage);
}

export async function performOverview(
    ctx: Context,
    params: { accountNo?: string; meterNo?: string },
    days: number
) {
    if (!(await ensureContextConsent(ctx))) return;
    if (!params.accountNo && !params.meterNo) {
        await showStatus(ctx, "missing");
        return;
    }

    const result = await getOverview(
        { accountNo: params.accountNo, meterNo: params.meterNo },
        days
    );

    if (result.success && result.overview) {
        const id = userIdOf(ctx)!;
        const language = userLanguage(await UserService.getUser(id), ctx);
        const screen = overviewScreen(id, result.overview, language);
        await showScreen(ctx, screen.text, screen.rows);
        return;
    }

    await reportFailure(ctx, "Overview Fetch Failed", result.error, result.attemptedUrls);
}

export async function performRechargeHistory(
    ctx: Context,
    params: { accountNo?: string; meterNo?: string },
    days: number
) {
    if (!(await ensureContextConsent(ctx))) return;
    if (!params.accountNo && !params.meterNo) {
        await showStatus(ctx, "missing");
        return;
    }

    const result = await getRecharges(params, days);

    if (result.success && result.recharges) {
        const id = userIdOf(ctx)!;
        const language = userLanguage(await UserService.getUser(id), ctx);
        const screen = rechargeScreen(id, result.recharges, days, language);
        await showScreen(ctx, screen.text, screen.rows);
        return;
    }

    await reportFailure(ctx, "Recharge History Fetch Failed", result.error);
}

/** Tells the user something went wrong and forwards the detail to the admin. */
async function reportFailure(
    ctx: Context,
    title: string,
    error?: string,
    attemptedUrls?: string[],
    newMessage = false
) {
    const errorMsg = error || "Incomplete data received from API";
    console.error(`${title} for user ${ctx.from?.id}:`, errorMsg);

    const language = userLanguage(await UserService.getUser(userIdOf(ctx)!), ctx);
    const retry = title.startsWith("Overview") ? "home_usage" : title.startsWith("Recharge") ? "home_recharges" : "home_balance";
    const failureText = language === "bn"
        ? "<b>⚠️ তথ্য আনা যায়নি</b>\nDESCO অনুরোধ ব্যর্থ হয়েছে।\nসাপোর্টকে জানানো হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।"
        : "<b>⚠️ Couldn’t load your data</b>\nDESCO request failed.\nSupport has been notified. Try again in a few minutes.";
    const rows = [[{ text: language === "bn" ? "আবার চেষ্টা" : "Try again", callback_data: retry }, { text: language === "bn" ? "‹ হোম" : "‹ Home", callback_data: "home" }]];
    if (newMessage) await ctx.reply(failureText, { parse_mode: "HTML", reply_markup: { inline_keyboard: rows } });
    else await showScreen(ctx, failureText, rows);

    // Only shown when there is something to show. A bare "No URLs attempted"
    // reads like the bot never tried, when the caller simply does not collect
    // URLs, and that sent the last investigation down the wrong path.
    const urlSection = attemptedUrls?.length
        ? `\n\n<b>Attempted URLs:</b>\n${attemptedUrls.map((url, i) => `${i + 1}. <code>${escapeHtml(url)}</code>`).join("\n")}`
        : "";

    const errorMessage = `
🚨 <b>${title}</b>

<b>User:</b> ${escapeHtml(ctx.from?.first_name || "Unknown")} (@${escapeHtml(ctx.from?.username || "no username")})
<b>User ID:</b> ${ctx.from?.id}
<b>Error:</b> ${escapeHtml(errorMsg)}${urlSection}
`;
    await sendMessage(errorMessage, ADMIN_CHAT_ID);
}
