import type { ReplyLanguage } from "../ai/language";
import type { Overview } from "./overview";
import { balanceTimeFacts } from "./balanceCard";
import { fetchedAtOf } from "../descoStore";
import { formatDayMonth, forecastNote } from "./usage";

export function formatOverviewMessage(overview: Overview, language: ReplyLanguage = "en"): string {
    const { requestedDays, balance, usage, period, recharges } = overview;
    const bn = language === "bn";
    const t = (en: string, bangla: string) => bn ? bangla : en;
    const date = (s: string) => formatDayMonth(new Date(Date.parse(s)));
    const lines = [t("<b>📊 Usage summary</b>", "<b>📊 ব্যবহারের সারাংশ</b>"), t(`Last ${requestedDays} days`, `গত ${requestedDays} দিন`)];
    if (period) {
        lines.push(`${date(period.fromDate)} – ${date(period.toDate)}`, "",
            `<b>${period.totalKwh.toFixed(2)} kWh · ${period.totalTaka.toFixed(2)} ${t("BDT", "টাকা")}</b>`,
            `${t("Daily average", "দৈনিক গড়")}: ${period.kwhPerDay.toFixed(2)} kWh · ${period.takaPerDay.toFixed(2)} ${t("BDT", "টাকা")}`);
        if (period.highest && period.lowest && period.highest.date !== period.lowest.date) lines.push(
            `${t("Busiest", "সর্বোচ্চ")}: ${period.highest.kwh.toFixed(2)} kWh · ${date(period.highest.date)}`,
            `${t("Quietest", "সর্বনিম্ন")}: ${period.lowest.kwh.toFixed(2)} kWh · ${date(period.lowest.date)}`);
        if (overview.daily?.yesterdayUnpublished) lines.push(t(`ℹ️ DESCO has not published ${date(overview.daily.yesterday)} yet; newest day shown: ${date(period.toDate)}.`, `ℹ️ DESCO এখনো ${date(overview.daily.yesterday)} প্রকাশ করেনি; সর্বশেষ: ${date(period.toDate)}।`));
        if (period.days < requestedDays - (overview.daily?.yesterdayUnpublished ? 1 : 0)) lines.push(t(`⚠️ Only ${period.days} days of readings available.`, `⚠️ মাত্র ${period.days} দিনের রিডিং পাওয়া গেছে।`));
    } else lines.push(t("No consumption readings available for this range.", "এই সময়ের ব্যবহারের রিডিং পাওয়া যায়নি।"));
    if (balance) {
        const latestRecharge = recharges?.filter(r => /success/i.test(r.orderStatus)).slice().sort((a, b) => b.rechargeDate.localeCompare(a.rechargeDate))[0];
        lines.push("", `<b>🔋 ${balance.balance.toFixed(2)} ${t("BDT", "টাকা")}</b>`,
            `${t("This month", "এই মাসে")}: ${balance.currentMonthTaka.toFixed(2)} ${t("BDT", "টাকা")}`,
            balanceTimeFacts(balance, { checkedAt: fetchedAtOf(balance), latestRecharge }, language));
    } else lines.push(t("Balance unavailable right now. The usage above is still accurate.", "ব্যালেন্স এখন পাওয়া যাচ্ছে না। উপরের ব্যবহার সঠিক আছে।"));
    if (usage) lines.push(t(`≈${Math.floor(usage.daysRemaining)} days left · around ${formatDayMonth(usage.runoutDate)}`, `≈${Math.floor(usage.daysRemaining)} দিন বাকি · প্রায় ${formatDayMonth(usage.runoutDate)}`));
    if (recharges === null) lines.push(t("Recharge history unavailable right now.", "রিচার্জের ইতিহাস এখন পাওয়া যাচ্ছে না।"));
    else lines.push("", t(`💳 Recharges (last ${requestedDays}d): ${recharges.length} · ${recharges.reduce((s, r) => s + r.totalAmount, 0).toFixed(0)} BDT total`, `💳 রিচার্জ (গত ${requestedDays} দিন): ${recharges.length}টি · মোট ${recharges.reduce((s, r) => s + r.totalAmount, 0).toFixed(0)} টাকা`));
    if (usage) lines.push(`<blockquote expandable>${forecastNote(language, usage)}</blockquote>`);
    if (overview.staleLine) lines.push(overview.staleLine);
    return lines.join("\n");
}
