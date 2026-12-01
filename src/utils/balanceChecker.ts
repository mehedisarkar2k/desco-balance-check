import { showStatus } from "./statusCard";
import { overviewScreen, rechargeScreen } from "./reportActions";
import { ensureContextConsent } from "../services/ConsentService";
import { Context } from "telegraf";
import { sendMessage, ADMIN_CHAT_ID } from "../bot";
import { escapeHtml } from "./html";
import { getBalanceReport } from "./usage";
import { balanceActions } from "./balanceActions";
import { showScreen } from "../handlers/menu";
import { formatBalanceMessage } from "./balanceCard";
import { UserService } from "../services/UserService";
import { userIdOf } from "../services/SupportService";
import { userLanguage } from "../ai/language";
import {
    getOverview,
    getRecharges,
} from "./overview";

export async function performBalanceCheck(
    ctx: Context,
    params: { accountNo?: string; meterNo?: string }
) {
    if (!(await ensureContextConsent(ctx))) return;
    if (!params.accountNo && !params.meterNo) {
        await showStatus(ctx, "missing");
        return;
    }

    const result = await getBalanceReport({
        accountNo: params.accountNo,
        meterNo: params.meterNo
    });

    if (result.success && result.report) {
        const { data, usage, pending } = result.report;
        const userId = userIdOf(ctx);
        const user = userId ? await UserService.getUser(userId) : null;
        const language = userLanguage(user, ctx);
        const heading = language === "bn" ? "✅ DESCO ব্যালেন্স" : "✅ DESCO Balance";
        const options = {
            language,
            thresholdTaka: user?.threshold ?? 100,
            thresholdDays: user?.thresholdDays ?? 3,
        };
        await showScreen(ctx, formatBalanceMessage(data, usage, options, heading, pending, result.report),
            balanceActions(userId!, result.report, options, heading).inline_keyboard);
        return;
    }

    await reportFailure(ctx, "Balance Fetch Failed", result.error, result.attemptedUrls);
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
    attemptedUrls?: string[]
) {
    const errorMsg = error || "Incomplete data received from API";
    console.error(`${title} for user ${ctx.from?.id}:`, errorMsg);

    const language = userLanguage(await UserService.getUser(userIdOf(ctx)!), ctx);
    const retry = title.startsWith("Overview") ? "home_usage" : title.startsWith("Recharge") ? "home_recharges" : "home_balance";
    await showScreen(ctx, language === "bn"
        ? "<b>⚠️ তথ্য আনা যায়নি</b>\nDESCO অনুরোধ ব্যর্থ হয়েছে।\nসাপোর্টকে জানানো হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।"
        : "<b>⚠️ Couldn’t load your data</b>\nDESCO request failed.\nSupport has been notified. Try again in a few minutes.",
        [[{ text: language === "bn" ? "আবার চেষ্টা" : "Try again", callback_data: retry }, { text: language === "bn" ? "‹ হোম" : "‹ Home", callback_data: "home" }]]);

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
