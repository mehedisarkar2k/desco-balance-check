import type { FetchBalanceParams } from "../desco";
import { PortalError, portalRequest } from "./portalClient";

export interface LinkedAccount {
    accountId: string;
    accountNo?: string;
    meterNo?: string;
    status: string;
    sourceSystem?: string;
}

interface AccountList {
    accounts: LinkedAccount[];
}

/**
 * Privacy rule: a user's account stays linked to the bot's portal profile only
 * while the bot is reading it. Anyone signed in to that profile sees each linked
 * account's owner name and address, so nothing may stay linked at rest. The
 * short linger groups the balance, usage and recharge reads of one request into
 * a single link instead of three.
 */
const LINGER_MS = 60_000;

interface Lease {
    account: LinkedAccount;
    active: number;
    timer?: NodeJS.Timeout;
}

const leases = new Map<string, Lease>();
let queue: Promise<unknown> = Promise.resolve();

function locked<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
}

function keyOf(params: FetchBalanceParams): string {
    return params.accountNo ? `a:${params.accountNo}` : `m:${params.meterNo}`;
}

function matches(account: LinkedAccount, params: FetchBalanceParams): boolean {
    return params.accountNo ? account.accountNo === params.accountNo : account.meterNo === params.meterNo;
}

function linkBody(params: FetchBalanceParams): FetchBalanceParams {
    return { ...(params.accountNo ? { accountNo: params.accountNo } : {}),
        ...(params.meterNo ? { meterNo: params.meterNo } : {}) };
}

async function unlink(accountId: string): Promise<void> {
    await portalRequest("DELETE", `/accounts/${encodeURIComponent(accountId)}/link`);
}

async function listLinked(): Promise<LinkedAccount[]> {
    const result = await portalRequest<AccountList>("GET", "/accounts");
    return result.accounts.map((account) => ({ ...account, accountId: String(account.accountId) }));
}

/** Unlinks every account that no read is using: leftovers from a crash or a restart. */
export function sweepLinkedAccounts(): Promise<number> {
    return locked(async () => {
        const inUse = new Set([...leases.values()].map((lease) => lease.account.accountId));
        const stale = (await listLinked()).filter((account) => !inUse.has(account.accountId));
        for (const account of stale) await unlink(account.accountId);
        return stale.length;
    });
}

async function link(params: FetchBalanceParams): Promise<LinkedAccount> {
    try {
        const linked = await portalRequest<LinkedAccount>("POST", "/accounts/link", linkBody(params));
        return { ...linked, accountId: String(linked.accountId) };
    } catch (error) {
        if (!(error instanceof PortalError)) throw error;
        if (error.errorCode === "ACCOUNT_ALREADY_LINKED") {
            const existing = (await listLinked()).find((account) => matches(account, params));
            if (existing) return existing;
        }
        throw error;
    }
}

function acquire(params: FetchBalanceParams): Promise<Lease> {
    return locked(async () => {
        const key = keyOf(params);
        let lease = leases.get(key);
        if (!lease) {
            let account: LinkedAccount;
            try {
                account = await link(params);
            } catch (error) {
                if (!(error instanceof PortalError) || error.errorCode !== "LINKED_ACCOUNT_LIMIT_REACHED") throw error;
                const inUse = new Set([...leases.values()].map((held) => held.account.accountId));
                for (const stale of await listLinked()) {
                    if (!inUse.has(stale.accountId)) await unlink(stale.accountId);
                }
                account = await link(params);
            }
            lease = { account, active: 0 };
            leases.set(key, lease);
        }
        clearTimeout(lease.timer);
        lease.active++;
        return lease;
    });
}

function release(key: string, lease: Lease): void {
    lease.active--;
    if (lease.active > 0) return;
    lease.timer = setTimeout(() => {
        locked(async () => {
            if (lease.active > 0 || leases.get(key) !== lease) return;
            leases.delete(key);
            await unlink(lease.account.accountId);
        }).catch((error) => console.warn("Could not unlink a DESCO account after reading it:", (error as Error).message));
    }, LINGER_MS);
    lease.timer.unref();
}

/** Links the account, runs the read, and unlinks it again shortly after. */
export async function withLinkedAccount<T>(params: FetchBalanceParams, work: (account: LinkedAccount) => Promise<T>): Promise<T> {
    if (!params.accountNo && !params.meterNo) throw new PortalError(400, "MISSING_NUMBER");
    const key = keyOf(params);
    const lease = await acquire(params);
    try {
        return await work(lease.account);
    } finally {
        release(key, lease);
    }
}
