import type { ReplyLanguage } from "../ai/language";
import type { RechargeRecord } from "../desco";
import { escapeHtml } from "./html";
import { formatDayMonth, staleNote } from "./usage";

export const PAYMENTS_PER_PAGE = 5;
export function formatRechargeHistoryMessage(recharges: RechargeRecord[], requestedDays: number, language: ReplyLanguage = "en", page = 0): string {
    const bn = language === "bn";
    const t = (en: string, bangla: string) => bn ? bangla : en;
    const money = (n: number) => `${n.toFixed(2)} ${t("BDT", "টাকা")}`;
    const confirmed = recharges.filter(r => /success/i.test(r.orderStatus));
    const unconfirmed = recharges.filter(r => !/success/i.test(r.orderStatus));
    const total = confirmed.reduce((s, r) => s + r.totalAmount, 0);
    const energy = confirmed.reduce((s, r) => s + r.energyAmount, 0);
    const charges = confirmed.reduce((s, r) => s + r.chargeAmount, 0);
    const pages = Math.max(1, Math.ceil(recharges.length / PAYMENTS_PER_PAGE));
    const index = Math.max(0, Math.min(pages - 1, Math.trunc(page) || 0));
    const lines = [t("<b>💳 Recharges</b>", "<b>💳 রিচার্জ</b>"), t(`Last ${requestedDays} days · Page ${index + 1}/${pages}`, `গত ${requestedDays} দিন · পৃষ্ঠা ${index + 1}/${pages}`)];
    if (!recharges.length) return [...lines, t("No recharges found in this period.", "এই সময়ে কোনো রিচার্জ পাওয়া যায়নি।")].join("\n");
    lines.push("", `<b>${t("Paid", "পরিশোধিত")}: ${money(total)}</b> · ${confirmed.length} ${t("recharges", "রিচার্জ")}`,
        `${t("Energy credit", "এনার্জি ক্রেডিট")}: ${money(energy)}`,
        `${t("Charges &amp; VAT", "চার্জ ও ভ্যাট")}: ${money(charges)}${total > 0 ? ` (${(charges / total * 100).toFixed(1)}%)` : ""}`);
    if (unconfirmed.length) lines.push(t(
        `⚠️ ${unconfirmed.length} orders not confirmed (${money(unconfirmed.reduce((s, r) => s + r.totalAmount, 0))}, not counted above). Check they reached your meter.`,
        `⚠️ ${unconfirmed.length}টি অর্ডার নিশ্চিত নয় (${money(unconfirmed.reduce((s, r) => s + r.totalAmount, 0))}, উপরে গণনা করা হয়নি)। মিটারে পৌঁছেছে কি না দেখুন।`));
    for (const r of recharges.slice(index * PAYMENTS_PER_PAGE, (index + 1) * PAYMENTS_PER_PAGE)) {
        const date = formatDayMonth(new Date(Date.parse(r.rechargeDate.slice(0, 10))));
        lines.push("", `<b>${date} · ${money(r.totalAmount)}</b>`,
            `${/success/i.test(r.orderStatus) ? "✅" : "⚠️"} ${escapeHtml(r.orderStatus)} · ${escapeHtml(r.rechargeOperator)}`,
            `${t("Energy", "এনার্জি")}: ${money(r.energyAmount)} · ${t("Charges", "চার্জ")}: ${money(r.chargeAmount)}`);
        if (r.chargeItems?.length) lines.push(`<blockquote expandable>${r.chargeItems.map(c => `${escapeHtml(c.name)}: ${money(c.amount)}`).join("\n")}</blockquote>`);
    }
    lines.push("", t("The bot cannot take payments.", "বটের মাধ্যমে টাকা পরিশোধ করা যায় না।"));
    const stale = staleNote(recharges);
    if (stale) lines.push(stale);
    return lines.join("\n");
}
