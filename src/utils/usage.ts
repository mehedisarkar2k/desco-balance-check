import {
    DailyConsumption,
    DescoResponse,
    FetchBalanceParams,
    RechargeRecord,
    fetchBalance,
    fetchDailyConsumption,
    fetchRechargeHistory,
} from "../desco";
import { projectRunway, monthToDateUnits } from "../domain/runway";
import { PendingCharges, RechargeTerms, deriveRechargeTerms, pendingCharges } from "../domain/recharge";
import { fetchedAtOf, markFetched, readSnapshot, staleAsOf } from "../descoStore";
import type { ReplyLanguage } from "../ai/language";
import { estimatePendingRecharge, PendingRechargeEstimate, successfulRecharge } from "../domain/pendingRecharge";
import { shiftDate, todayInBillingZone } from "./dates";

/**
 * Days of history used for the burn-rate average. Fixed, so the runway shown by
 * /balance and by any /usage period agree with each other.
 */
export const USAGE_WINDOW_DAYS = 14;

/**
 * History fetched to build the tariff curve. Wide enough to always include a
 * reading from the previous month, which is the baseline month-to-date
 * consumption is measured against.
 */
export const TARIFF_WINDOW_DAYS = 40;

export interface UsageSummary {
    takaPerDay: number;
    kwhPerDay: number;
    daysRemaining: number;
    runoutDate: Date;
    /** Days actually covered by the sample, which may be less than requested. */
    sampleDays: number;
    /** True when the runway was priced against the tariff, not a flat average. */
    tariffAware: boolean;
    /** Days with use that the average is based on. */
    activeDays?: number;
    /** Days with no recorded use inside that span, left out of the average. */
    skippedDays?: number;
    /** The most recent day DESCO has a reading for. */
    latestDay?: DailyDelta;
    /**
     * True when yesterday's reading was checked for and DESCO has not
     * published it yet, as opposed to it being missing from a saved copy.
     */
    yesterdayUnpublished?: boolean;
}

const DAY_MS = 86_400_000;

function daysBetween(from: string, to: string): number {
    return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

function toDateString(date: Date): string {
    return date.toISOString().slice(0, 10);
}

export { todayInBillingZone };

/** Date range ending the day before `readingTime`, covering `days` days. */
export function consumptionRange(readingTime: string, days: number): { dateFrom: string; dateTo: string } {
    const end = Date.parse(readingTime.slice(0, 10));
    return {
        dateFrom: toDateString(new Date(end - days * DAY_MS)),
        dateTo: toDateString(new Date(end)),
    };
}

export interface DailyDelta {
    /** The day usage is attributed to, i.e. the later of the two readings. */
    date: string;
    taka: number;
    kwh: number;
    /** Days this step covers. Above 1 means readings were missing in between. */
    spanDays: number;
    /**
     * The slab changed during this day, so its cost per unit mixes two rates
     * and is not a tariff DESCO charges. Crossing the 50-unit lifeline also
     * re-prices every earlier unit of the month, which is how one day in
     * September came out at "8.92 BDT/kWh" when no such rate exists.
     */
    slabChange?: boolean;
    /** On a slab-change day, the rate on the neighbouring days before and after it. */
    rateBefore?: number;
    rateAfter?: number;
}

/**
 * Per-step usage from DESCO's cumulative counters.
 *
 * Both counters need care: `consumedTaka` is month-to-date and resets on the
 * 1st, and days go missing from the series entirely, so each step records the
 * number of days it actually spans rather than assuming one.
 */
export function dailyDeltas(rows: DailyConsumption[]): DailyDelta[] {
    const sorted = rows
        .filter((row) => row.date && Number.isFinite(row.consumedTaka) && Number.isFinite(row.consumedUnit))
        .sort((a, b) => a.date.localeCompare(b.date));

    const deltas: DailyDelta[] = [];

    for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1];
        const cur = sorted[i];

        const spanDays = daysBetween(prev.date, cur.date);
        if (spanDays <= 0) continue;

        deltas.push({
            date: cur.date,
            // A drop in consumedTaka means a new month began, so the current
            // value is already that period's usage rather than a running total.
            taka: cur.consumedTaka >= prev.consumedTaka
                ? cur.consumedTaka - prev.consumedTaka
                : cur.consumedTaka,
            // consumedUnit only goes backwards if the meter was replaced.
            kwh: cur.consumedUnit >= prev.consumedUnit
                ? cur.consumedUnit - prev.consumedUnit
                : 0,
            spanDays,
        });
    }

    markSlabChanges(deltas);
    return deltas;
}

/**
 * Flags days whose cost per unit matches neither neighbouring day in the same
 * month. Within a slab consecutive days share a rate, so a day unlike both of
 * its neighbours is one where the slab changed. Neighbours in another month do
 * not count, since the rate resets on the 1st.
 */
function markSlabChanges(deltas: DailyDelta[]) {
    const rate = (day: DailyDelta) => (day.kwh > 0 ? day.taka / day.kwh : NaN);
    const same = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.05, 0.02 * Math.abs(b));

    deltas.forEach((day, i) => {
        const own = rate(day);
        if (!Number.isFinite(own)) return;

        const month = day.date.slice(0, 7);
        const inMonth = (n: DailyDelta | undefined): n is DailyDelta => Boolean(n) && n!.date.slice(0, 7) === month;
        const before = inMonth(deltas[i - 1]) ? rate(deltas[i - 1]) : NaN;
        const after = inMonth(deltas[i + 1]) ? rate(deltas[i + 1]) : NaN;
        const neighbours = [before, after].filter(Number.isFinite);

        if (neighbours.length > 0 && neighbours.every((other) => !same(own, other))) {
            day.slabChange = true;
            if (Number.isFinite(before)) day.rateBefore = Math.round(before * 100) / 100;
            if (Number.isFinite(after)) day.rateAfter = Math.round(after * 100) / 100;
        }
    });
}

/**
 * Average burn rate and runway from the daily series.
 *
 * `rateRows` sets the averaging window; `allRows` may reach further back so the
 * tariff curve can find a previous-month baseline. When that curve is
 * available the runway is projected against the tariff, which matters because
 * a flat average taken late in a month assumes the expensive band continues
 * past the 1st and reports a shorter runway than the customer really has.
 */
export function summarizeUsage(
    rateRows: DailyConsumption[],
    balance: number,
    readingTime: string,
    allRows: DailyConsumption[] = rateRows
): UsageSummary | null {
    const { deltas, skippedDays } = activeDeltas(dailyDeltas(rateRows), dailyDeltas(allRows));
    if (deltas.length === 0) return null;

    const taka = deltas.reduce((sum, d) => sum + d.taka, 0);
    const kwh = deltas.reduce((sum, d) => sum + d.kwh, 0);
    const days = deltas.reduce((sum, d) => sum + d.spanDays, 0);

    if (days <= 0 || taka <= 0) return null;

    const takaPerDay = taka / days;
    const kwhPerDay = kwh / days;

    const monthUnits = monthToDateUnits(allRows, readingTime);
    const runway = monthUnits === null
        ? null
        : projectRunway(allRows, balance, readingTime, kwhPerDay, monthUnits);

    if (runway) {
        return {
            takaPerDay,
            kwhPerDay,
            daysRemaining: runway.days,
            runoutDate: runway.runoutDate,
            sampleDays: days,
            tariffAware: true,
            activeDays: days,
            skippedDays,
        };
    }

    // No usable tariff curve: fall back to a flat average.
    const daysRemaining = Math.max(0, balance / takaPerDay);
    return {
        takaPerDay,
        kwhPerDay,
        daysRemaining,
        runoutDate: new Date(Date.parse(readingTime) + daysRemaining * DAY_MS),
        sampleDays: days,
        tariffAware: false,
        activeDays: days,
        skippedDays,
    };
}

const MIN_ACTIVE_DAYS = 7;
const spanOf = (deltas: DailyDelta[]) => deltas.reduce((sum, d) => sum + d.spanDays, 0);

/**
 * Days with no recorded use (house empty, meter not reporting) would drag the
 * average down and stretch the runway, so they are left out. When the window
 * has too few days with use, earlier days fill it from the longer series.
 */
export function activeDeltas(windowDeltas: DailyDelta[], allDeltas: DailyDelta[]): { deltas: DailyDelta[]; skippedDays: number } {
    let deltas = windowDeltas.filter((d) => d.kwh > 0);
    if (spanOf(deltas) < MIN_ACTIVE_DAYS) {
        const pool = allDeltas.filter((d) => d.kwh > 0);
        const picked: DailyDelta[] = [];
        for (let i = pool.length - 1; i >= 0 && spanOf(picked) < MIN_ACTIVE_DAYS; i--) picked.unshift(pool[i]);
        if (spanOf(picked) > spanOf(deltas)) deltas = picked;
    }
    if (deltas.length === 0) return { deltas, skippedDays: 0 };
    const from = deltas[0].date;
    const source = allDeltas.length >= windowDeltas.length ? allDeltas : windowDeltas;
    const skippedDays = spanOf(source.filter((d) => d.date >= from && d.kwh <= 0));
    return { deltas, skippedDays };
}

export interface BalanceReport {
    data: DescoResponse;
    /** Original balance fetch time, including saved-copy and fallback reads. */
    checkedAt?: Date;
    latestRecharge: RechargeRecord | null;
    pendingRecharge: PendingRechargeEstimate;
    /** Null when the daily series is unavailable; the balance is still usable. */
    usage: UsageSummary | null;
    /** The daily readings behind `usage`, so any further projection uses the same inputs. */
    rows: DailyConsumption[] | null;
    /** The last year's recharges; null when DESCO could not supply them. */
    recharges: RechargeRecord[] | null;
    /** How a recharge converts to energy, measured from `recharges`. */
    terms: RechargeTerms;
    /** Fixed charges the next recharge will take first; null when none are owed or unknown. */
    pending: PendingCharges | null;
}

/** Recharges looked at: enough to measure the charges and find the last payment. */
const RECHARGE_WINDOW_DAYS = 365;

/**
 * Fetches the balance and, when possible, the recent daily series to derive a
 * burn rate. A failure to get the series is not fatal.
 */
export async function getBalanceReport(params: FetchBalanceParams, historyDays = TARIFF_WINDOW_DAYS): Promise<{
    success: boolean;
    report?: BalanceReport;
    error?: string;
    attemptedUrls?: string[];
    reason?: import("../desco").DescoReadFailure;
}> {
    const result = await fetchBalance(params);

    if (!result.success || !result.data) {
        return {
            success: false,
            error: result.error,
            attemptedUrls: result.attemptedUrls,
            reason: result.reason,
        };
    }

    const { dateFrom, dateTo } = consumptionRange(result.data.readingTime, Math.max(TARIFF_WINDOW_DAYS, historyDays));
    const today = todayInBillingZone();

    // Asked for alongside the daily series, not after it. Without them the
    // balance is still reported, just without the charges a recharge will pay.
    const rechargesPromise = fetchRechargeHistory(params, shiftDate(today, -RECHARGE_WINDOW_DAYS), today, result.prefix)
        .catch((error: any) => {
            console.error("Failed to load recharge history:", error.message);
            return null;
        });

    let usage: UsageSummary | null = null;
    let rows: DailyConsumption[] | null = null;
    try {
        rows = await fetchDailyConsumption(params, dateFrom, dateTo, result.prefix);
        if (rows) {
            const rateStart = consumptionRange(result.data.readingTime, USAGE_WINDOW_DAYS + 1).dateFrom;
            const rateRows = rows.filter((row) => row.date >= rateStart);
            usage = summarizeUsage(
                rateRows.length >= 2 ? rateRows : rows,
                result.data.balance,
                result.data.readingTime.slice(0, 10),
                rows
            );

            if (usage) {
                const deltas = dailyDeltas(rows);
                const latestDay = deltas[deltas.length - 1];
                const yesterday = shiftDate(todayInBillingZone(), -1);

                usage.latestDay = latestDay;
                usage.yesterdayUnpublished = Boolean(latestDay && latestDay.date < yesterday && !staleAsOf(rows));
            }
        }
    } catch (error: any) {
        console.error("Failed to derive usage summary:", error.message);
    }

    const recharges = await rechargesPromise;
    return { success: true, report: completeBalanceReport(result.data, usage, rows, recharges) };
}

function completeBalanceReport(data: DescoResponse, usage: UsageSummary | null, rows: DailyConsumption[] | null, recharges: RechargeRecord[] | null): BalanceReport {
    const successful = (recharges ?? []).filter(successfulRecharge).sort((a, b) => b.rechargeDate.localeCompare(a.rechargeDate));
    const latestRecharge = successful[0] ?? null;
    const checkedAt = fetchedAtOf(data);
    const pendingRecharge = estimatePendingRecharge(data.balance, data.readingTime, recharges ?? [], usage?.takaPerDay ?? null, new Date());
    if (usage && pendingRecharge.recharges.length) {
        // The recharged credit is spent at slab rates too, so project it like any balance.
        const readingDate = data.readingTime.slice(0, 10);
        const monthUnits = rows ? monthToDateUnits(rows, readingDate) : null;
        const runway = rows && monthUnits !== null
            ? projectRunway(rows, pendingRecharge.expected, readingDate, usage.kwhPerDay, monthUnits)
            : null;
        if (runway) {
            usage = { ...usage, daysRemaining: runway.days, runoutDate: runway.runoutDate, tariffAware: true };
        } else if (pendingRecharge.daysRemaining !== null) {
            usage = { ...usage, daysRemaining: pendingRecharge.daysRemaining, tariffAware: false,
                runoutDate: new Date(pendingRecharge.estimatedAt.getTime() + pendingRecharge.daysRemaining * DAY_MS) };
        }
    }
    const terms = deriveRechargeTerms(successful);
    const pending = recharges ? pendingCharges(terms, todayInBillingZone().slice(0, 7)) : null;

    return { data, usage, rows, recharges, terms, pending, checkedAt, latestRecharge, pendingRecharge };
}

/** Short "8 Oct" style date. Dates from DESCO are parsed as UTC midnight. */
export function formatDayMonth(date: Date): string {
    return date.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        timeZone: "UTC",
    });
}

/**
 * A line telling the user they are looking at a saved copy, or null when the
 * data is live. Showing saved figures without saying so would pass off an old
 * balance as the current one.
 */
export function staleNote(...sources: unknown[]): string | null {
    const times = sources.map(staleAsOf).filter((t): t is Date => Boolean(t));
    if (times.length === 0) return null;

    const oldest = new Date(Math.min(...times.map((t) => new Date(t).getTime())));
    const when = oldest.toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: process.env.TZ || "Asia/Dhaka",
    });

    return `<i>⚠️ DESCO is not responding right now, so this is the saved data from ${when}. ` +
        `It will refresh by itself once DESCO is back.</i>`;
}

/**
 * States that the runway is a projection, not a promise: an estimate from
 * recent use and the slab rates, so a hotter week or guests staying will
 * shorten it.
 */
export function forecastNote(language: ReplyLanguage, usage?: UsageSummary | null): string {
    const days = usage?.activeDays ?? usage?.sampleDays;
    const skipped = usage?.skippedDays ?? 0;
    if (language === "bn") {
        const basis = days ? `${days} দিনের ব্যবহারের ভিত্তিতে${skipped ? ` (ব্যবহারহীন ${skipped} দিন বাদ)` : ""}` : "সাম্প্রতিক ব্যবহারের ভিত্তিতে";
        return `<i>ℹ️ আনুমানিক, সঠিক নয়: ${basis}, স্ল্যাব রেট ধরে।</i>`;
    }
    const basis = days ? `based on ${days} days of use${skipped ? ` (${skipped} days with no use skipped)` : ""}` : "based on recent use";
    return `<i>ℹ️ Estimate, not exact: ${basis}, priced at the slab rates.</i>`;
}

/** Whether the account should be treated as low: by runway if known, else by balance. */
export function isLowBalance(
    balance: number,
    usage: UsageSummary | null,
    thresholdTaka: number,
    thresholdDays: number
): boolean {
    if (balance <= thresholdTaka) return true;
    return usage !== null && usage.daysRemaining <= thresholdDays;
}

/** Home uses saved copies only; navigation must not trigger a DESCO fetch. */
export async function getSavedBalanceReport(params: FetchBalanceParams): Promise<BalanceReport | null> {
    const suffix = `${params.accountNo ?? ""}:${params.meterNo ?? ""}`;
    const [balance, daily, recharges] = await Promise.all([
        readSnapshot<{ data: DescoResponse }>(`balance:${suffix}`),
        readSnapshot<DailyConsumption[]>(`daily:${suffix}`),
        readSnapshot<RechargeRecord[]>(`recharges:${suffix}`),
    ]);
    if (!balance?.payload?.data) return null;
    const data = markFetched(balance.payload.data, new Date(balance.fetchedAt));
    const rows = Array.isArray(daily?.payload) ? daily.payload.filter(row => row.date <= data.readingTime.slice(0, 10)) : null;
    const rateStart = consumptionRange(data.readingTime, USAGE_WINDOW_DAYS + 1).dateFrom;
    const rateRows = rows?.filter(row => row.date >= rateStart) ?? [];
    const usage = rows ? summarizeUsage(rateRows.length >= 2 ? rateRows : rows, data.balance, data.readingTime.slice(0, 10), rows) : null;
    return completeBalanceReport(data, usage, rows, Array.isArray(recharges?.payload) ? recharges.payload : null);
}
