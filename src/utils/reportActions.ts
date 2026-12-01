import { randomBytes } from "crypto";
import type { ReplyLanguage } from "../ai/language";
import type { DailyUsageReport, Overview } from "./overview";
import type { RechargeRecord } from "../desco";
import { dailyTableHtml } from "./dailyCard";
import { formatOverviewMessage } from "./overviewCard";
import { formatRechargeHistoryMessage, PAYMENTS_PER_PAGE } from "./rechargeHistoryCard";

const DAILY_PAGE_SIZE = 10;
type Button = { text: string; callback_data: string };
interface Screen { text: string; rows: Button[][] }
interface Report { owner: number; language: ReplyLanguage; expires: number; overview?: Overview; recharges?: RechargeRecord[]; days: number; entry?: "daily" | "payments" }
const reports = new Map<string, Report>();
const button = (text: string, callback_data: string) => ({ text, callback_data });
function save(report: Omit<Report, "expires">): string {
    for (const [key, value] of reports) if (value.expires < Date.now()) reports.delete(key);
    while (reports.size >= 500) reports.delete(reports.keys().next().value!);
    const key = randomBytes(8).toString("hex");
    reports.set(key, { ...report, expires: Date.now() + 86400000 });
    return key;
}
export function overviewScreen(owner: number, overview: Overview, language: ReplyLanguage): Screen {
    const key = save({ owner, overview, days: overview.requestedDays, language });
    return reportAction(owner, `report:${key}:summary:0`)!;
}
export function rechargeScreen(owner: number, recharges: RechargeRecord[], days: number, language: ReplyLanguage): Screen {
    const key = save({ owner, recharges, days, language, entry: "payments" });
    return reportAction(owner, `report:${key}:payments:0`)!;
}
export function dailyScreen(owner: number, daily: DailyUsageReport, days: number, language: ReplyLanguage): Screen {
    const overview: Overview = { requestedDays: days, daily, period: daily.period, balance: null, usage: null, recharges: null };
    const key = save({ owner, overview, days, language, entry: "daily" });
    return reportAction(owner, `report:${key}:daily:0`)!;
}
export function reportKeyboardForText(owner: number, text: string) {
    for (const [key, report] of [...reports].reverse()) {
        const screen = reportAction(owner, `report:${key}:${report.entry ?? "summary"}:0`);
        if (screen && text.includes(screen.text)) return { inline_keyboard: screen.rows };
    }
    return undefined;
}
export function reportAction(owner: number, callback: string): Screen | null {
    const [prefix, key, view, rawPage] = callback.split(":");
    const r = reports.get(key);
    if (prefix !== "report" || !r || r.owner !== owner || r.expires < Date.now() || !/^\d+$/.test(rawPage) || !["summary", "daily", "payments"].includes(view)) return null;
    const bn = r.language === "bn";
    const t = (en: string, bangla: string) => bn ? bangla : en;
    const cb = (view: string, page = 0) => `report:${key}:${view}:${page}`;
    const rows: Button[][] = [];
    let text: string;
    if (view === "summary" && r.overview) {
        text = formatOverviewMessage(r.overview, r.language);
        if (r.overview.period) rows.push([button(t("Daily table", "দৈনিক তালিকা"), cb("daily"))]);
        if (r.overview.recharges) rows.push([button(t("Payments", "পেমেন্ট"), cb("payments"))]);
    } else {
        const payments = r.recharges ?? r.overview?.recharges ?? [];
        const entries = r.overview?.period?.entries ?? [];
        const size = view === "daily" ? DAILY_PAGE_SIZE : PAYMENTS_PER_PAGE;
        const pages = Math.max(1, Math.ceil((view === "daily" ? entries.length : payments.length) / size));
        const page = Math.min(pages - 1, Number(rawPage));
        text = view === "daily"
            ? `${t("<b>📅 Daily usage</b>", "<b>📅 দৈনিক ব্যবহার</b>")}\n${t("Page", "পৃষ্ঠা")} ${page + 1}/${pages}\n${dailyTableHtml(entries.slice(page * size, (page + 1) * size), r.language)}\n<blockquote expandable>${t("Tariff = BDT per kWh that day. It climbs through the month and resets on the 1st.", "ট্যারিফ = সেদিন প্রতি kWh-এর খরচ। মাসে ব্যবহার বাড়লে রেট বাড়ে এবং ১ তারিখে আবার শুরু হয়।")}</blockquote>`
            : formatRechargeHistoryMessage(payments, r.days, r.language, page);
        const navigation = [];
        if (page > 0) navigation.push(button(t("‹ Previous", "‹ আগের"), cb(view, page - 1)));
        if (page + 1 < pages) navigation.push(button(t("Next ›", "পরের ›"), cb(view, page + 1)));
        if (navigation.length) rows.push(navigation);
        if (r.overview) rows.push([button(t("‹ Summary", "‹ সারাংশ"), cb("summary"))]);
    }
    rows.push([button(t("‹ Home", "‹ হোম"), "home")]);
    return { text, rows };
}
