import { cachedSeries, isFresh, markFetched, markStale, readSnapshot, waitBriefly, writeSnapshot } from "./descoStore";
import { previousMonthInBillingZone, shiftDate, todayInBillingZone } from "./utils/dates";
import { PortalError, portalRequest } from "./desco/portalClient";
import { withLinkedAccount } from "./desco/slots";
export { countDescoCalls } from "./desco/portalClient";

export interface DescoResponse {
    balance: number;
    /**
     * Month-to-date cost in BDT, NOT kWh. DESCO names this field
     * "currentMonthConsumption", which reads like energy but matches the
     * `consumedTaka` series from getCustomerDailyConsumption.
     */
    currentMonthTaka: number;
    readingTime: string;
}

export interface DailyConsumption {
    date: string;
    /** Month-to-date cost in BDT. Resets to ~0 on the 1st of each month. */
    consumedTaka: number;
    /** Lifetime meter reading in kWh. Only resets if the meter is replaced. */
    consumedUnit: number;
}

export interface RechargeRecord {
    orderID: string;
    /** "YYYY-MM-DD HH:mm:ss.S" in DESCO's response. */
    rechargeDate: string;
    totalAmount: number;
    /** Portion of totalAmount that actually became energy credit. */
    energyAmount: number;
    /** Demand charge, meter rent and VAT, less the rebate. */
    chargeAmount: number;
    rechargeOperator: string;
    orderStatus: string;
    /**
     * DESCO's own breakdown ("Demand Charge", "Meter Rent 1P"), pre-VAT.
     * Kept so a recharge that paid for several months shows it, and so a
     * new kind of charge appears instead of hiding inside chargeAmount.
     */
    chargeItems?: Array<{ name: string; amount: number }>;
}

export interface FetchBalanceParams {
    accountNo?: string;
    meterNo?: string;
}

function memoKey(params: FetchBalanceParams): string {
    return `${params.accountNo ?? ""}:${params.meterNo ?? ""}`;
}
function toNumber(value: unknown): number {
    return value === null || value === undefined || value === "" ? NaN : Number(value);
}
export type DescoReadFailure = "link_refused";
function isLinkRefusal(error: unknown): boolean {
    return error instanceof PortalError && error.status >= 400 && error.status < 500 &&
        error.status !== 401 && error.path === "/accounts/link" && Boolean(error.errorCode) &&
        !["LINKED_ACCOUNT_LIMIT_REACHED", "ACCOUNT_ALREADY_LINKED"].includes(error.errorCode!);
}
export type DescoNumberCheck = "found" | "not_found" | "unreachable";
export async function verifyDescoNumber(params: FetchBalanceParams): Promise<DescoNumberCheck> {
    try {
        return await withLinkedAccount(params, async (account) => account.status === "ACTIVE" ? "found" : "not_found");
    } catch (error) {
        return isLinkRefusal(error) ? "not_found" : "unreachable";
    }
}
type PortalValue = number | string | null;
interface PortalBalance { balance: PortalValue; readingTime: string; currentMonthConsumedTaka?: PortalValue }
interface PortalDay { date: string; rawMonthCumulativeTaka: PortalValue; rawCumulativeUnit: PortalValue }
interface PortalDaily { days: PortalDay[] }
interface PortalMonth { month: string; consumedTaka: PortalValue; consumedUnit: PortalValue; maximumDemand?: PortalValue; maximumDemandExcluded?: boolean }
interface PortalTransaction {
    orderId: string; rechargeDate: string; totalAmount: PortalValue; energyAmount: PortalValue;
    chargeAmount: PortalValue; rechargeOperator: string; orderStatus: string;
    chargeItems?: Array<{ name: string; amount: PortalValue }>;
}
interface PortalSummary extends Omit<CustomerInfo, "sanctionLoad" | "SDName"> { sanctionLoad?: PortalValue; sdName?: string }
interface PortalResponses {
    balance: PortalBalance;
    "usage/daily": PortalDaily;
    "usage/monthly": PortalMonth[];
    transactions: PortalTransaction[];
    summary: PortalSummary;
}
interface TransportFailure { response?: unknown; code?: string; message?: string }
const inFlight = new Map<string, Promise<unknown>>();
async function dataGetResult<P extends keyof PortalResponses>(params: FetchBalanceParams, path: P, query: Record<string, string> = {}): Promise<{ data: PortalResponses[P] | null; reason?: DescoReadFailure }> {
    const suffix = new URLSearchParams(query).toString();
    const key = `${memoKey(params)}:${path}?${suffix}`;
    if (inFlight.has(key)) return inFlight.get(key)! as Promise<{ data: PortalResponses[P] | null; reason?: DescoReadFailure }>;
    let linkedAs = "";
    const request = withLinkedAccount(params, async (account) => {
        linkedAs = `${account.sourceSystem ?? "?"}/${account.status}`;
        if (account.status !== "ACTIVE") return null;
        const url = `/accounts/${encodeURIComponent(account.accountId)}/${path}${suffix ? `?${suffix}` : ""}`;
        try {
            return await portalRequest<PortalResponses[P]>("GET", url);
        } catch (caught: unknown) {
            const error = (caught && typeof caught === "object" ? caught : {}) as TransportFailure;
            // Preserve the balance's single transient retry and hard per-request deadline.
            if (path === "balance" && !error.response && error.code !== "ERR_CANCELED" &&
                (["ECONNABORTED", "ETIMEDOUT", "ECONNRESET"].includes(error.code ?? "") || /timeout/i.test(error.message ?? ""))) {
                await new Promise(resolve => setTimeout(resolve, 700));
                return portalRequest<PortalResponses[P]>("GET", url);
            }
            throw caught;
        }
    }).then(data => ({ data })).catch((error: unknown) => {
        const code = error instanceof PortalError ? error.errorCode :
            (error && typeof error === "object" && "code" in error ? error.code : undefined);
        // Only symbolic codes: never log a response, request, account or meter number.
        // Which step failed (link or a data endpoint) and how DESCO filed the account, so a
        // refusal can be told apart from a missing balance without logging any number.
        const step = error instanceof PortalError && error.path === "/accounts/link" ? "link" : path;
        console.warn("DESCO portal read failed:", typeof code === "string" && /^[A-Z_]+$/.test(code) ? code : "UNKNOWN_ERROR",
            `step=${step}`, linkedAs ? `account=${linkedAs}` : "account=not-linked");
        return { data: null, reason: isLinkRefusal(error) ? "link_refused" as const : undefined };
    });
    inFlight.set(key, request);
    try { return await request; } finally { inFlight.delete(key); }
}

async function dataGet<P extends keyof PortalResponses>(params: FetchBalanceParams, path: P, query: Record<string, string> = {}, onFailure?: (reason: DescoReadFailure) => void): Promise<PortalResponses[P] | null> {
    const result = await dataGetResult(params, path, query);
    if (result.reason) onFailure?.(result.reason);
    return result.data;
}

/**
 * How long a saved copy is served without asking DESCO again. The balance is
 * kept briefly: after a recharge people check straight away, and a 30-minute
 * copy showed them the balance from before it.
 */
const BALANCE_TTL_MS = 5 * 60 * 1000;
const RECHARGE_TTL_MS = 30 * 60 * 1000;
const DAILY_TTL_MS = 3 * 60 * 60 * 1000;
const MONTHLY_TTL_MS = 12 * 60 * 60 * 1000;
const CUSTOMER_INFO_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How soon an incomplete copy is re-checked: a balance not yet dated today,
 * or a series missing its newest expected entry. Short enough that a reading
 * DESCO has just published shows up within minutes, long enough not to hit
 * DESCO on every request while it has not published yet.
 */
const INCOMPLETE_RETRY_MS = 5 * 60 * 1000;

export async function fetchBalance(params?: FetchBalanceParams): Promise<{
    success: boolean;
    data?: DescoResponse;
    /** Compatibility marker for existing callers. */
    prefix?: string;
    error?: string;
    attemptedUrls?: string[];
    reason?: DescoReadFailure;
}> {
    if (!params) {
        return { success: false, error: "Account parameters are required" };
    }

    const { accountNo, meterNo } = params;

    if (!accountNo && !meterNo) {
        return { success: false, error: "Either Account Number or Meter Number is required" };
    }

    const key = `balance:${memoKey(params)}`;
    const stored = await readSnapshot<{ data: DescoResponse; prefix: string }>(key);

    // DESCO dates the balance with the current day. A copy still carrying an
    // earlier date is incomplete, so it is re-checked soon rather than served
    // for the full interval.
    const datedToday = (stored?.payload?.data?.readingTime ?? "") >= todayInBillingZone();
    const trustFor = datedToday ? BALANCE_TTL_MS : INCOMPLETE_RETRY_MS;

    if (stored && isFresh(stored.fetchedAt, trustFor)) {
        return { success: true, prefix: stored.payload.prefix, data: markFetched(stored.payload.data, new Date(stored.fetchedAt)) };
    }

    const live = fetchLiveBalance(params, key);

    // With a saved copy to fall back on, a slow DESCO is not waited on in full:
    // the copy is shown, marked with its time, and the live fetch carries on
    // to refresh it for next time.
    const outcome = stored ? await waitBriefly(live) : await live;

    if (outcome !== "slow" && outcome.data) {
        return { success: true, prefix: outcome.prefix, data: outcome.data };
    }

    if (stored) {
        console.warn(`DESCO ${outcome === "slow" ? "slow" : "unavailable"}, serving saved balance from ${stored.fetchedAt.toISOString()}`);
        return {
            success: true,
            prefix: stored.payload.prefix,
            data: markFetched(markStale({ ...stored.payload.data }, stored.fetchedAt), new Date(stored.fetchedAt)),
        };
    }

    const attemptedUrls = outcome === "slow" ? [] : outcome.attemptedUrls;
    console.error("❌ DESCO portal balance read failed");

    return {
        success: false,
        error: "Failed to fetch balance from DESCO portal",
        attemptedUrls,
        reason: outcome === "slow" ? undefined : outcome.reason,
    };
}

/** Fetches the balance from DESCO and saves it. */
async function fetchLiveBalance(
    params: FetchBalanceParams,
    key: string
): Promise<{ data?: DescoResponse; prefix?: string; attemptedUrls: string[]; reason?: DescoReadFailure }> {
    const { data, reason } = await dataGetResult(params, "balance");
    if (data?.balance === null || data?.balance === undefined || !data?.readingTime) return { attemptedUrls: [], reason };
    const result: DescoResponse = {
        balance: Number(data.balance),
        currentMonthTaka: Number(data.currentMonthConsumedTaka ?? 0),
        readingTime: String(data.readingTime),
    };
    markFetched(result, new Date());
    await writeSnapshot(key, { data: result, prefix: "portal" });
    return { data: result, prefix: "portal", attemptedUrls: [] };
}

/**
 * Daily consumption rows for a date range, oldest first. `prefix` is retained for compatibility.
 */
export async function fetchDailyConsumption(
    params: FetchBalanceParams,
    dateFrom: string,
    dateTo: string,
    prefix?: string
): Promise<DailyConsumption[] | null> {
    return cachedSeries<DailyConsumption>({
        key: `daily:${memoKey(params)}`,
        ttlMs: DAILY_TTL_MS,
        from: dateFrom,
        to: dateTo,
        // DESCO publishes a day's reading the next morning, so a complete copy
        // runs to yesterday.
        expectedLatest: shiftDate(todayInBillingZone(), -1),
        retryMs: INCOMPLETE_RETRY_MS,
        idOf: (row) => row.date,
        dateOf: (row) => row.date,
        sort: (a, b) => a.date.localeCompare(b.date),
        load: async () => {
            const data = await dataGet(params, "usage/daily", { dateFrom, dateTo });
            if (!Array.isArray(data?.days)) return null;
            return data.days.map((row) => ({
                date: row.date,
                consumedTaka: toNumber(row.rawMonthCumulativeTaka),
                consumedUnit: toNumber(row.rawCumulativeUnit),
            })).filter((row: DailyConsumption) => Boolean(row.date) && Number.isFinite(row.consumedTaka) &&
                Number.isFinite(row.consumedUnit) && row.consumedUnit > 0);
        },
    });
}

export interface CustomerInfo {
    tariffSolution?: string;
    sanctionLoad?: number;
    phaseType?: string;
    feederName?: string;
    meterModel?: string;
    installationDate?: string;
    SDName?: string;
}

export interface MonthlyConsumption {
    /** "YYYY-MM". */
    month: string;
    consumedTaka: number;
    consumedUnit: number;
    maximumDemand?: number;
}

/** Only meter and tariff metadata is returned or saved; owner identity is excluded. */
function meterInfoOnly(info: CustomerInfo): CustomerInfo {
    return {
        tariffSolution: info.tariffSolution, sanctionLoad: info.sanctionLoad,
        phaseType: info.phaseType, feederName: info.feederName, meterModel: info.meterModel,
        installationDate: info.installationDate, SDName: info.SDName,
    };
}

/** Registered meter and tariff details, without owner name or address. */
export async function fetchCustomerInfo(
    params: FetchBalanceParams,
    prefix?: string
): Promise<CustomerInfo | null> {
    const key = `customerInfo:${memoKey(params)}`;
    const stored = await readSnapshot<CustomerInfo>(key);

    if (stored && isFresh(stored.fetchedAt, CUSTOMER_INFO_TTL_MS)) {
        const safe = meterInfoOnly(stored.payload);
        // Remove identity fields left by earlier versions before serving a saved copy.
        if ("customerName" in stored.payload || "installationAddress" in stored.payload) await writeSnapshot(key, safe);
        return safe;
    }

    const data = await dataGet(params, "summary");
    if (data) {
        const result: CustomerInfo = {
            tariffSolution: data.tariffSolution,
            sanctionLoad: data.sanctionLoad == null ? undefined : Number(data.sanctionLoad),
            phaseType: data.phaseType, feederName: data.feederName, meterModel: data.meterModel,
            installationDate: data.installationDate, SDName: data.sdName,
        };
        await writeSnapshot(key, result);
        return result;
    }

    return stored ? markStale(meterInfoOnly(stored.payload), stored.fetchedAt) : null;
}

/** Monthly totals for the last `months` months, oldest first. */
export async function fetchMonthlyConsumption(
    params: FetchBalanceParams,
    months: number,
    prefix?: string
): Promise<MonthlyConsumption[] | null> {
    // Counted from the month in Dhaka. Using the UTC date, between midnight
    // and 06:00 on the 1st "last month" came out as the month before it.
    const [year, month] = previousMonthInBillingZone().split("-").map(Number);
    const to = new Date(Date.UTC(year, month - 1, 1));
    const from = new Date(Date.UTC(year, month - 1 - (months - 1), 1));
    const asMonth = (date: Date) => date.toISOString().slice(0, 7);

    const query = {
        accountNo: params.accountNo,
        meterNo: params.meterNo,
        monthFrom: asMonth(from),
        monthTo: asMonth(to),
    };

    return cachedSeries<MonthlyConsumption>({
        key: `monthly:${memoKey(params)}`,
        ttlMs: MONTHLY_TTL_MS,
        from: query.monthFrom,
        to: query.monthTo,
        expectedLatest: previousMonthInBillingZone(),
        retryMs: INCOMPLETE_RETRY_MS,
        idOf: (row) => row.month,
        dateOf: (row) => row.month,
        sort: (a, b) => a.month.localeCompare(b.month),
        load: async () => {
            const rows = await dataGet(params, "usage/monthly", { monthFrom: query.monthFrom, monthTo: query.monthTo });
            if (!Array.isArray(rows)) return null;
            return rows.map((row) => ({
                month: row.month, consumedTaka: toNumber(row.consumedTaka), consumedUnit: toNumber(row.consumedUnit),
                maximumDemand: row.maximumDemandExcluded || row.maximumDemand == null ? undefined : Number(row.maximumDemand),
            }));
        },
    });
}

/**
 * Recharges in a date range, newest first. Returns an empty array when the
 * account simply had no recharges, and null when the lookup failed.
 */
export async function fetchRechargeHistory(
    params: FetchBalanceParams,
    dateFrom: string,
    dateTo: string,
    prefix?: string,
    onFailure?: (reason: DescoReadFailure) => void
): Promise<RechargeRecord[] | null> {
    return cachedSeries<RechargeRecord>({
        key: `recharges:${memoKey(params)}`,
        ttlMs: RECHARGE_TTL_MS,
        from: dateFrom,
        to: dateTo,
        idOf: (row) => row.orderID,
        dateOf: (row) => row.rechargeDate.slice(0, 10),
        sort: (a, b) => b.rechargeDate.localeCompare(a.rechargeDate),
        load: async () => {
            const rows = await dataGet(params, "transactions", { dateFrom, dateTo }, onFailure);
            if (!Array.isArray(rows)) return null;
            // Explicit allowlist: recharge tokens never reach callers or the snapshot store.
            return rows.map((row) => ({
                orderID: String(row.orderId), rechargeDate: row.rechargeDate,
                totalAmount: Number(row.totalAmount), energyAmount: Number(row.energyAmount),
                chargeAmount: Number(row.chargeAmount), rechargeOperator: row.rechargeOperator,
                orderStatus: row.orderStatus,
                chargeItems: Array.isArray(row.chargeItems) ? row.chargeItems.map((item) => ({
                    name: String(item.name ?? ""), amount: Number(item.amount) || 0,
                })) : undefined,
            }));
        },
    });
}
