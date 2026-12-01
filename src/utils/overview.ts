import {
    DailyConsumption,
    DescoResponse,
    FetchBalanceParams,
    RechargeRecord,
    fetchBalance,
    fetchDailyConsumption,
    fetchRechargeHistory,
} from "../desco";
import { fetchedAtOf, staleAsOf } from "../descoStore";
import { shiftDate } from "./dates";
import {
    DailyDelta,
    UsageSummary,
    consumptionRange,
    dailyDeltas,
    summarizeUsage,
    todayInBillingZone,
    staleNote,
    USAGE_WINDOW_DAYS,
    TARIFF_WINDOW_DAYS,
} from "./usage";

/** Bounds for the period the user may ask about. */
export const MIN_OVERVIEW_DAYS = 1;
export const MAX_OVERVIEW_DAYS = 90;

export interface PeriodSummary {
    fromDate: string;
    toDate: string;
    /** Days actually covered, which may be short if DESCO has gaps. */
    days: number;
    totalTaka: number;
    totalKwh: number;
    takaPerDay: number;
    kwhPerDay: number;
    /** Busiest and quietest single day; null if every step spans a gap. */
    highest: DailyDelta | null;
    lowest: DailyDelta | null;
    /** Per-day usage, oldest first, for the day-by-day table. */
    entries: DailyDelta[];
}

export interface DailyUsageReport {
    today: string;
    yesterday: string;
    /** Oldest day inside the requested window. */
    firstDay: string;
    /** Everything fetched, oldest first. Wider than the window, so the tariff curve has a baseline. */
    rows: DailyConsumption[];
    /** Only the days inside the requested window. */
    period: PeriodSummary | null;
    /** Newest day DESCO has a reading for. */
    latestReadingDate: string | null;
    /** Yesterday was checked for and DESCO has not published it yet. */
    yesterdayUnpublished: boolean;
    /** When this data was last fetched from DESCO. */
    checkedAt?: Date;
    /** Set when DESCO did not answer and a saved copy was used. */
    savedCopyAsOf?: Date;
}

/**
 * Daily usage for "the last N days", meaning the N days ending yesterday, since
 * today has no reading until tomorrow.
 */
export async function getDailyUsage(
    params: FetchBalanceParams,
    requestedDays: number
): Promise<DailyUsageReport | null> {
    const today = todayInBillingZone();
    const yesterday = shiftDate(today, -1);
    const firstDay = shiftDate(today, -requestedDays);

    // One reading before the window is needed to turn the first cumulative
    // reading into a day's usage, and the tariff curve needs a baseline from
    // the previous month, so the fetch reaches further back than the window.
    const { dateFrom, dateTo } = consumptionRange(today, Math.max(requestedDays + 1, TARIFF_WINDOW_DAYS));
    const rows = await fetchDailyConsumption(params, dateFrom, dateTo);
    if (!rows) return null;

    // Daily figures are computed across everything fetched and only then cut to
    // the window. Cutting first loses the reading before the window, and the
    // old code then fell back to the entire fetch: a request for one day
    // returned thirty-seven, and the newest of those was reported as
    // "yesterday" when it was the day before.
    const entries = dailyDeltas(rows).filter((day) => day.date >= firstDay && day.date <= yesterday);
    const latestReadingDate = rows.length > 0 ? rows[rows.length - 1].date : null;
    const savedCopyAsOf = staleAsOf(rows);

    return {
        today,
        yesterday,
        firstDay,
        rows,
        period: summarizePeriod(entries),
        latestReadingDate,
        yesterdayUnpublished: !savedCopyAsOf && (latestReadingDate ?? "") < yesterday,
        checkedAt: fetchedAtOf(rows),
        savedCopyAsOf,
    };
}

export interface Overview {
    requestedDays: number;
    /** Null when DESCO would not serve the balance; the rest of the report still stands. */
    balance: DescoResponse | null;
    usage: UsageSummary | null;
    period: PeriodSummary | null;
    /** The daily series behind `period`, with its dates and freshness. */
    daily: DailyUsageReport | null;
    /** Null when the lookup failed, empty when there were simply no recharges. */
    recharges: RechargeRecord[] | null;
    /** Set when any part is a saved copy because DESCO did not answer. */
    staleLine?: string | null;
}

export function summarizePeriod(deltas: DailyDelta[]): PeriodSummary | null {
    if (deltas.length === 0) return null;

    const totalTaka = deltas.reduce((sum, d) => sum + d.taka, 0);
    const totalKwh = deltas.reduce((sum, d) => sum + d.kwh, 0);
    const days = deltas.reduce((sum, d) => sum + d.spanDays, 0);

    if (days <= 0) return null;

    // A step covering several days would look like a spike next to single days,
    // so only true one-day steps are eligible for the high/low reading.
    const singleDays = deltas.filter((d) => d.spanDays === 1);

    // Ranked by kWh, not cost. DESCO's tariff is banded, so the rate per unit
    // climbs through the month and resets on the 1st; ranking by taka would
    // report where the month's total had reached rather than the busiest day.
    const byUsage = [...singleDays].sort((a, b) => a.kwh - b.kwh);

    return {
        fromDate: deltas[0].date,
        toDate: deltas[deltas.length - 1].date,
        days,
        totalTaka,
        totalKwh,
        takaPerDay: totalTaka / days,
        kwhPerDay: totalKwh / days,
        highest: byUsage.length > 0 ? byUsage[byUsage.length - 1] : null,
        lowest: byUsage.length > 0 ? byUsage[0] : null,
        entries: deltas,
    };
}

/**
 * Balance, usage over the requested window, and recharges in the same window.
 * Only the balance is required; the rest degrade to null on failure.
 */
export async function getOverview(
    params: FetchBalanceParams,
    requestedDays: number
): Promise<{ success: boolean; overview?: Overview; error?: string; reason?: import("../desco").DescoReadFailure; attemptedUrls?: string[] }> {
    // Recharges cover exactly the requested window. They used to share the
    // wider range fetched for the tariff curve, so "/usage 7" listed a
    // recharge from three weeks earlier under "last 7d".
    const rechargeRange = consumptionRange(todayInBillingZone(), requestedDays);

    // Issued together rather than in sequence. These are independent endpoints,
    // and running them in series meant one slow call delayed the rest and a
    // single failure took down parts of the report that had nothing to do with
    // it. Each is allowed to fail on its own.
    const [balanceResult, daily, recharges] = await Promise.all([
        fetchBalance(params).catch((error: any) => {
            console.error("Overview: balance lookup failed:", error.message);
            return null;
        }),
        getDailyUsage(params, requestedDays).catch((error: any) => {
            console.error("Overview: daily consumption failed:", error.message);
            return null;
        }),
        fetchRechargeHistory(params, rechargeRange.dateFrom, rechargeRange.dateTo).catch((error: any) => {
            console.error("Overview: recharge history failed:", error.message);
            return null;
        }),
    ]);

    const balance = balanceResult?.success ? balanceResult.data ?? null : null;

    // Nothing usable came back at all, so there is no report to show.
    if (!balance && !daily) {
        return {
            success: false,
            error: balanceResult?.error ?? "DESCO did not respond (it may be slow or unavailable right now)",
            attemptedUrls: balanceResult?.attemptedUrls,
            reason: balanceResult?.reason,
        };
    }

    let usage: UsageSummary | null = null;

    // The runway needs a balance to spend down, so it is only produced when the
    // balance came back. The usage table stands on its own without it.
    if (daily && balance) {
        const windowStart = consumptionRange(balance.readingTime, USAGE_WINDOW_DAYS + 1).dateFrom;
        const recent = daily.rows.filter((row) => row.date >= windowStart);
        usage = summarizeUsage(
            recent.length >= 2 ? recent : daily.rows,
            balance.balance,
            balance.readingTime,
            daily.rows
        );
    }

    return {
        success: true,
        overview: {
            requestedDays,
            balance,
            usage,
            period: daily?.period ?? null,
            daily,
            recharges,
            staleLine: staleNote(balance, daily?.rows, recharges),
        },
    };
}

export async function getRecharges(
    params: FetchBalanceParams,
    requestedDays: number
): Promise<{ success: boolean; recharges?: RechargeRecord[]; error?: string; reason?: import("../desco").DescoReadFailure }> {
    // Anchored to today rather than to a meter reading date. This previously
    // called getBalance purely to borrow its readingTime, which tied recharge
    // history to an unrelated endpoint: when getBalance was slow, /recharges
    // spent the whole timeout budget failing without ever asking DESCO for a
    // single recharge. Recharges are timestamped payments, not meter readings,
    // so today's date is the correct anchor anyway.
    const { dateFrom, dateTo } = consumptionRange(todayInBillingZone(), requestedDays);
    let reason: import("../desco").DescoReadFailure | undefined;
    const recharges = await fetchRechargeHistory(params, dateFrom, dateTo, undefined, value => { reason = value; });

    if (recharges === null) {
        return {
            success: false,
            reason,
            error: "DESCO did not return recharge history (it may be slow or unavailable right now)",
        };
    }

    return { success: true, recharges };
}


export { renderDailyTable, dailyTableHtml } from "./dailyCard";
export { formatRechargeHistoryMessage } from "./rechargeHistoryCard";
export { formatOverviewMessage } from "./overviewCard";
