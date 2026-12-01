import { balanceActions } from "../utils/balanceActions";
import { needsDescoConsent } from "../services/ConsentService";
import { getSavedBalanceReport } from "../utils/usage";
import { formatBalanceMessage } from "../utils/balanceCard";
import type { Context } from "telegraf";
import { userLanguage } from "../ai/language";
import { UserService } from "../services/UserService";
import { userIdOf } from "../services/SupportService";
import { menuLabels, tr } from "../utils/menuText";

export const button = (text: string, callback_data: string) => ({ text, callback_data });
export async function showScreen(ctx: Context, text: string, rows: (ReturnType<typeof button> | { text: string; web_app: { url: string } })[][]) {
    const extra = { parse_mode: "HTML" as const, reply_markup: { inline_keyboard: rows } };
    if (ctx.callbackQuery && ctx.editMessageText) {
        try { await ctx.editMessageText(text, extra); return; }
        catch (error) {
            const message = error instanceof Error ? error.message : "";
            if (/message is not modified/i.test(message)) return;
            if (!/message.*(can't be edited|cannot be edited|not found)|no text/i.test(message)) throw error;
        }
    }
    await ctx.reply(text, extra);
}

/** Optional header is reserved for a saved balance summary. */
export async function showHome(ctx: Context, header?: string) {
    const id = userIdOf(ctx);
    const user = id ? await UserService.getUser(id) : null;
    const language = userLanguage(user, ctx);
    let detailRows: ReturnType<typeof button>[][] = [];
    if (user && !needsDescoConsent(user) && (user.accountNo || user.meterNo)) {
        const saved = await getSavedBalanceReport(user);
        if (saved) {
            detailRows = [balanceActions(id!, saved, { language, thresholdTaka: user.threshold ?? 100, thresholdDays: user.thresholdDays ?? 3 }).inline_keyboard[1]];
            header = [header, formatBalanceMessage(saved.data, saved.usage, { language, thresholdTaka: user.threshold ?? 100, thresholdDays: user.thresholdDays ?? 3 }, undefined, saved.pending, saved, true)].filter(Boolean).join("\n");
        }
    }
    const l = menuLabels(language);
    await showScreen(ctx, [header, tr(language, "<b>What would you like to do?</b>", "<b>কী করতে চান?</b>")].filter(Boolean).join("\n\n"), [
        [button(l.balance, "home_balance"), button(l.usage, "home_usage")],
        [button(l.recharges, "home_recharges"), button(l.plan, "home_plan")],
        [button(l.settings, "settings"), button(l.help, "home_help")],
        ...detailRows,
    ]);
}
