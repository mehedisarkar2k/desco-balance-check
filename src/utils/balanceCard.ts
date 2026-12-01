import type { ReplyLanguage } from "../ai/language";
import type { DescoResponse } from "../desco";
import type { PendingCharges } from "../domain/recharge";
import { descoTime, pendingCancelsAlert } from "../domain/pendingRecharge";
import { BalanceReport, UsageSummary, isLowBalance, staleNote } from "./usage";
import { escapeHtml } from "./html";

export interface BalanceCardOptions {
    language: ReplyLanguage;
    thresholdTaka: number;
    thresholdDays: number;
}
export type BalanceFacts = Partial<Pick<BalanceReport, "checkedAt" | "latestRecharge" | "pendingRecharge">>;
const money = (n: number, decimals = 2) => n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

function timestamp(value: string | Date, language: ReplyLanguage, checked = false, now = new Date()): string {
    const at = typeof value === "string" ? new Date(descoTime(value)) : value;
    if (!Number.isFinite(at.getTime())) return language === "bn" ? "অজানা" : "Unknown";
    const locale = language === "bn" ? "bn-BD" : "en-GB";
    const time = at.toLocaleTimeString(locale, { timeZone: "Asia/Dhaka", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
    if (checked && day(at) === day(now)) return `${time} ${language === "bn" ? "আজ" : "today"}`;
    return `${at.toLocaleDateString(locale, { timeZone: "Asia/Dhaka", day: "numeric", month: "short" })} ${time}`;
}

export function balanceTimeFacts(data: DescoResponse, facts: BalanceFacts, language: ReplyLanguage, compact = false): string {
    const bn = language === "bn";
    const last = facts.latestRecharge;
    return [
        `${bn ? "রিডিং" : "Reading"}: ${timestamp(data.readingTime, language)} (${bn ? "DESCO দৈনিক" : "DESCO daily"})`,
        `${bn ? "চেক করা হয়েছে" : "Checked"}: ${facts.checkedAt ? timestamp(facts.checkedAt, language, true) : bn ? "অজানা" : "Unknown"}`,
        `${bn ? "সর্বশেষ রিচার্জ" : "Last recharge"}: ${last ? `${money(last.totalAmount, Number.isInteger(last.totalAmount) ? 0 : 2)} ${bn ? "টাকা" : "BDT"} · ${timestamp(last.rechargeDate, language)}` : bn ? "পাওয়া যায়নি" : "Unavailable"}`,
    ].join(compact ? " · " : "\n");
}

export function balanceIsLow(data: DescoResponse, usage: UsageSummary | null, options: BalanceCardOptions, facts: BalanceFacts = {}): boolean {
    if (pendingCancelsAlert(facts.pendingRecharge, options.thresholdDays, options.thresholdTaka)) return false;
    if (facts.pendingRecharge?.recharges.length) {
        return facts.pendingRecharge.expected <= options.thresholdTaka ||
            (facts.pendingRecharge.daysRemaining !== null && facts.pendingRecharge.daysRemaining <= options.thresholdDays);
    }
    return isLowBalance(data.balance, usage, options.thresholdTaka, options.thresholdDays);
}

export function formatBalanceMessage(
    data: DescoResponse, usage: UsageSummary | null, options: BalanceCardOptions,
    heading?: string, _pending?: PendingCharges | null, facts: BalanceFacts = {}, compact = false
): string {
    const bn = options.language === "bn";
    const currency = bn ? "টাকা" : "BDT";
    const recharge = facts.pendingRecharge;
    const pending = Boolean(recharge?.recharges.length);
    const days = pending ? recharge!.daysRemaining : usage?.daysRemaining;
    const daily = /daily|scheduled|সময়মতো|দৈনিক/i.test(heading ?? "");
    const lines: string[] = [`<b>${daily ? bn ? "🔔 দৈনিক ব্যালেন্স" : "🔔 Daily balance" : bn ? "🔋 ডেসকো ব্যালেন্স" : "🔋 DESCO balance"}</b>`];
    const low = balanceIsLow(data, usage, options, facts);
    if (days !== null && days !== undefined) {
        lines.push(`<b>${low ? "⚠️ " : ""}${bn ? `≈${Math.round(days)} দিন বাকি` : `≈${Math.round(days)} days left`}</b>${pending ? bn ? " আজকের রিচার্জসহ" : " incl. today's recharge" : ""}`);
    } else lines.push(bn ? "কত দিন চলবে: অজানা" : "Days left: unavailable");
    lines.push(`${data.balance.toFixed(2)} ${currency}${pending ? bn ? " · রিচার্জ এখনো ব্যালেন্সে যোগ হয়নি" : " · recharge not in balance yet" : usage ? ` · ${bn ? "গড়" : "Average"}: ${money(usage.takaPerDay)} ${currency}/${bn ? "দিন" : "day"}` : ""}`);
    if (pending) {
        lines.push(bn
            ? `সম্ভাব্য ≈ ${money(recharge!.expected, 0)} টাকা (<i>অনুমান</i>) · চার্জ ও আজকের ব্যবহার বাদ দিয়ে`
            : `Expected ≈ ${money(recharge!.expected, 0)} BDT (<i>estimate</i>) · after charges and today's use`);
        if (recharge!.daysRemaining === null) lines.push(bn ? "ব্যবহারের তথ্য নেই; ব্যবহারের খরচ বাদ দেওয়া যায়নি।" : "Usage unavailable; use since reading could not be deducted.");
        if (usage) lines.push(`${bn ? "গড়" : "Average"}: ${money(usage.takaPerDay)} ${currency}/${bn ? "দিন" : "day"}`);
        if (!low) {
            const wasLow = data.balance <= options.thresholdTaka || Boolean(usage && data.balance / usage.takaPerDay <= options.thresholdDays);
            if (wasLow) lines.push(bn ? "✅ রিচার্জ আসছে। কম ব্যালেন্সের সতর্কতা বাতিল হয়েছে।"
                : "✅ Your recharge is on its way. Low-balance warning cancelled.");
        }
    }
    if (low) lines.push(bn ? "⚠️ ব্যালেন্স কম · শীঘ্রই রিচার্জ করুন।" : "⚠️ Low balance · recharge soon.");
    lines.push(balanceTimeFacts(data, facts, options.language, compact));
    if (!pending && usage) lines.push(bn ? "দিন বাকি: সাম্প্রতিক ব্যবহার ও স্ল্যাব রেট থেকে অনুমান।" : "Days left: estimate from recent use and slab rates.");
    const stale = staleNote(data);
    if (stale) lines.push(stale);
    return lines.join("\n");
}

export function formatLowBalanceAlert(
    data: DescoResponse, usage: UsageSummary | null, options: BalanceCardOptions,
    pending?: PendingCharges | null, facts: BalanceFacts = {}
): string {
    return formatBalanceMessage(data, usage, options, undefined, pending, facts);
}

export function formatBalanceDetails(report: BalanceReport, language: ReplyLanguage): string {
    const bn = language === "bn";
    const t = (en: string, bangla: string) => bn ? bangla : en;
    const currency = bn ? "টাকা" : "BDT";
    const amount = (n: number) => `${money(n)} ${currency}`;
    const estimate = report.pendingRecharge;
    const lines = [t("Recharge details", "রিচার্জের বিস্তারিত"), balanceTimeFacts(report.data, report, language), "",
        `${t("Reading balance", "রিডিং ব্যালেন্স")}: ${amount(report.data.balance)}`];
    const recharges = estimate?.recharges.length ? estimate.recharges : report.latestRecharge ? [report.latestRecharge] : [];
    for (const recharge of recharges) {
        lines.push(`${t("Recharge total", "মোট রিচার্জ")}: ${amount(recharge.totalAmount)} · ${timestamp(recharge.rechargeDate, language)}`);
        for (const item of recharge.chargeItems ?? []) lines.push(`− ${escapeHtml(item.name)}: ${amount(item.amount)}`);
        const listed = (recharge.chargeItems ?? []).reduce((sum, item) => sum + item.amount, 0);
        const other = recharge.totalAmount - recharge.energyAmount - listed;
        if (Math.abs(other) >= 0.01) lines.push(`${t("Other charges / VAT / rebate (net)", "অন্যান্য চার্জ / ভ্যাট / রেয়াত (নিট)")}: ${amount(other)}`);
        lines.push(`→ ${t("Energy credit", "এনার্জি ক্রেডিট")}: ${amount(recharge.energyAmount)}`);
    }
    if (estimate?.recharges.length) {
        lines.push(`+ ${t("Pending energy credit", "অপেক্ষমাণ এনার্জি ক্রেডিট")}: ${amount(estimate.pendingCredit)}`,
            `− ${t("Estimated use since reading", "রিডিংয়ের পর আনুমানিক ব্যবহার")}: ${amount(estimate.estimatedUse)}`,
            `${t("Average", "গড়")}: ${amount(report.usage?.takaPerDay ?? 0)}/${t("day", "দিন")}`,
            `${t("Expected", "সম্ভাব্য")}: ${amount(estimate.expected)} (<i>${t("estimate", "অনুমান")}</i>)`);
    } else lines.push(t("No recharge pending after this reading.", "এই রিডিংয়ের পরে কোনো রিচার্জ অপেক্ষমাণ নেই।"));
    return lines.join("\n");
}
