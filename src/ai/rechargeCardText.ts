import type { ReplyLanguage } from "./language";

/**
 * The recharge plan as the user sees it, written here rather than by the model.
 *
 * Given a dozen figures and a page of rules, the model quoted the energy credit
 * (1188.59) as the amount to pay, which is short by the VAT; presented the
 * September option as cheaper than October's when the fixed charge is paid
 * either way; and dropped the line saying it was all an estimate once the
 * conversation moved on. A fixed card keeps the amounts, the charges and the
 * assumption together every time.
 *
 * Kept short on purpose: the answer, the one or two things to act on, and the
 * assumption. A card that explained every charge and caveat was read as a
 * wall of text, and a note about a charge read as "recharge again".
 */

export interface CardCharges {
    months: string[];
    totalBDT: number;
}

export interface CardOption {
    from: string;
    to: string;
    suggestedBDT: number;
    safeBDT: number;
    includes: CardCharges;
    /** Charges this recharge does not pay; the next one after it does. */
    later: CardCharges | null;
}

export type CardAway = { from: string; until: string; kwhPerDay: number; openEnded: boolean };

export interface CardInput {
    language: ReplyLanguage;
    today: string;
    until: string;
    balanceBDT: number;
    balanceTimeFacts?: string;
    /** Null when the balance lasts past `until`. */
    balanceRunsOutOn: string | null;
    away: CardAway | null;
    runsOutWhileAway: boolean;
    options: CardOption[];
    /** When no recharge is needed at the recent average but one is at the safe margin. */
    safeOnlyBDT: number | null;
    /** Charges the next recharge will take, when no recharge is needed before `until`. */
    pendingNext: CardCharges | null;
    kwhPerDay: number;
    usageWindowDays: number | null;
    sampleDays?: number | null;
    usageIncreasePercent?: number;
    safeMarginPercent: number;
    /** The departure date was uncertain and the later one was planned for. */
    earlierDeparturePossible: boolean;
    /** "YYYY-MM-DD HH:mm" when the figures come from a saved copy, else null. */
    savedCopyAsOf: string | null;
}

export const MONTHS = {
    en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    bn: ["জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন", "জুলাই", "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর"],
};

/** "সেপ্টেম্বরের", for "by 30 September". The ending follows the name's last sound. */
export const MONTHS_BN_OF = [
    "জানুয়ারির", "ফেব্রুয়ারির", "মার্চের", "এপ্রিলের", "মে-র", "জুনের",
    "জুলাইয়ের", "আগস্টের", "সেপ্টেম্বরের", "অক্টোবরের", "নভেম্বরের", "ডিসেম্বরের",
];

export function parts(date: string): { day: number; month: number } {
    return { day: Number(date.slice(8, 10)), month: Number(date.slice(5, 7)) - 1 };
}

export function day(date: string, language: ReplyLanguage): string {
    const { day, month } = parts(date);
    return `${day} ${MONTHS[language][month]}`;
}

/** "25 অক্টোবরের", for "before 25 October". */
export function dayOfBn(date: string): string {
    const { day, month } = parts(date);
    return `${day} ${MONTHS_BN_OF[month]}`;
}

export function monthNames(months: string[], language: ReplyLanguage): string {
    const names = months.map((m) => MONTHS[language][Number(m.slice(5, 7)) - 1]);
    if (names.length <= 1) return names.join("");
    const joiner = language === "bn" ? " ও " : " and ";
    return `${names.slice(0, -1).join(", ")}${joiner}${names[names.length - 1]}`;
}

/** "অক্টোবর ও নভেম্বরের": the list with its last name in the possessive. */
export function monthNamesOfBn(months: string[]): string {
    const last = months[months.length - 1];
    const lastOf = MONTHS_BN_OF[Number(last.slice(5, 7)) - 1];
    return months.length === 1 ? lastOf : `${monthNames(months.slice(0, -1), "bn")} ও ${lastOf}`;
}

export function range(from: string, to: string, language: ReplyLanguage): string {
    if (from === to) return day(from, language);
    const start = from.slice(0, 7) === to.slice(0, 7) ? String(parts(from).day) : day(from, language);
    return `${start}–${day(to, language)}`;
}

export function awayLine(away: CardAway, language: ReplyLanguage): string {
    if (language === "bn") {
        return away.openEnded
            ? `🧳 বাইরে: ${day(away.from, "bn")} থেকে`
            : `🧳 বাইরে: ${range(away.from, away.until, "bn")}`;
    }
    return away.openEnded
        ? `🧳 Away from ${day(away.from, "en")}`
        : `🧳 Away: ${range(away.from, away.until, "en")}`;
}

/** "দিনে ~6.7 kWh (গত 14 দিনের গড়), বাইরে থাকলে ~1.2 kWh". */
export function usageAssumption(kwhPerDay: number, windowDays: number | null, away: CardAway | null, language: ReplyLanguage, sampleDays?: number | null, increase = 0): string {
    const bn = language === "bn";
    let basis = windowDays === null
        ? (bn ? "আপনার দেওয়া দৈনিক ব্যবহার" : "your specified daily use")
        : (bn ? `গত ${windowDays} দিনের গড়` : `your last ${windowDays} days' average`);
    if (windowDays !== null && sampleDays != null && sampleDays < windowDays) {
        basis += bn ? `, ${sampleDays} দিনের ডেটা পাওয়া গেছে` : `, ${sampleDays} days available`;
    }
    if (increase) basis += bn ? `, ব্যবহার ${increase}% বাড়িয়ে` : `, with ${increase}% more use`;
    const home = bn
        ? `দিনে ~${kwhPerDay.toFixed(2)} kWh (${basis})`
        : `~${kwhPerDay.toFixed(2)} kWh a day (${basis})`;
    if (!away) return home;
    if (away.kwhPerDay > 0) {
        return bn ? `${home}, বাইরে থাকলে ~${away.kwhPerDay} kWh` : `${home}, ~${away.kwhPerDay} kWh while away`;
    }
    return bn ? `${home}, বাইরে থাকলে সব বন্ধ` : `${home}, nothing while away`;
}

export function savedCopyLine(asOf: string | null, language: ReplyLanguage): string | null {
    if (!asOf) return null;
    return language === "bn"
        ? `<i>⚠️ DESCO এখন সাড়া দিচ্ছে না; ${asOf}-এর ডেটা থেকে হিসাব।</i>`
        : `<i>⚠️ DESCO is not responding; this uses data from ${asOf}.</i>`;
}

/** When to recharge: "by 30 Sep" from today, otherwise the window. */
export function when(option: CardOption, today: string, language: ReplyLanguage): string {
    if (language === "bn") {
        if (option.from === today) return `${dayOfBn(option.to)} মধ্যে`;
        if (option.from === option.to) return `${day(option.to, "bn")} তারিখে`;
        const start = option.from.slice(0, 7) === option.to.slice(0, 7) ? String(parts(option.from).day) : day(option.from, "bn");
        return `${start}–${dayOfBn(option.to)} মধ্যে`;
    }
    if (option.from === today) return `By ${day(option.to, "en")}`;
    if (option.from === option.to) return `On ${day(option.to, "en")}`;
    return range(option.from, option.to, "en");
}

