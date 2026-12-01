import type { ReplyLanguage } from "../ai/language";
import type { DailyDelta } from "./usage";
import { formatDayMonth } from "./usage";
export function renderDailyTable(entries: DailyDelta[], language: ReplyLanguage = "en"): string {
    const body = entries.map((row) => {
        const label = formatDayMonth(new Date(Date.parse(row.date)))
            + (row.spanDays > 1 ? ` *${row.spanDays}d` : "");
        // Cost per unit for the day. This is where the banded tariff becomes
        // visible: the same kWh costs far more late in a month than early,
        // which the kWh and BDT columns alone do not reveal.
        const rate = row.kwh > 0 ? (row.taka / row.kwh).toFixed(2) + (row.slabChange ? "†" : "") : "—";
        return `${label.padEnd(10)}${row.kwh.toFixed(2).padStart(6)}${row.taka.toFixed(2).padStart(8)}${rate.padStart(row.slabChange ? 8 : 7)}`;
    });

    return [language === "bn" ? "তারিখ        kWh    টাকা     রেট" : "Date         kWh     BDT   Tariff", ...body].join("\n");
}

/** Footnotes for markers that appear in a day-by-day table. */
function tableNotes(rows: DailyDelta[], language: ReplyLanguage): string[] {
    const notes: string[] = [];
    if (rows.some((row) => row.spanDays > 1)) {
        notes.push(language === "bn" ? "<i>* রিডিং বাদ পড়ায় এই সারিতে একাধিক দিনের ব্যবহার আছে।</i>" : "<i>* DESCO skipped a reading; that row covers several days.</i>");
    }
    if (rows.some((row) => row.slabChange)) {
        notes.push(
            language === "bn" ? "<i>† স্ল্যাব বদলেছে; এই রেট মিশ্র। মাসে ৫০ ইউনিট পার হলে আগের ইউনিটের দামও বদলায়।</i>" : "<i>† The slab changed that day, so the figure mixes rates and is not a DESCO tariff. " +
            "Crossing 50 units in a month also re-prices the month's earlier units.</i>"
        );
    }
    return notes;
}

/**
 * The table as it is sent: the <pre> block, plus a note when a row covers
 * several days, since "6 Sept *2d" means nothing on its own.
 */
export function dailyTableHtml(entries: DailyDelta[], language: ReplyLanguage = "en"): string {
    const rows = entries;
    const lines = [`<pre>${renderDailyTable(rows, language)}</pre>`];

    const notes = tableNotes(rows, language);
    if (notes.length) lines.push(`<blockquote expandable>${notes.join("\n")}</blockquote>`);
    return lines.join("\n");
}

