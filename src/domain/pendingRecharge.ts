import type { RechargeRecord } from "../desco";

/** DESCO's unzoned timestamps (including date-only readings) are Dhaka time. */
export function descoTime(value: string): number {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return Date.parse(`${value}T00:00:00+06:00`);
    const iso = value.replace(" ", "T");
    return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}+06:00`);
}

export function successfulRecharge(record: RechargeRecord): boolean {
    return /^(execution successful|successful|success|completed|not returnd)$/i.test(record.orderStatus.trim()) &&
        Number.isFinite(record.energyAmount) && record.energyAmount >= 0 && Number.isFinite(record.totalAmount) && record.totalAmount > 0;
}

export interface PendingRechargeEstimate {
    recharges: RechargeRecord[];
    pendingCredit: number;
    estimatedUse: number;
    expected: number;
    daysRemaining: number | null;
    estimatedAt: Date;
}

/** Pure: no clock, I/O, mutation, or assumption that the recharge is already in the reading. */
export function estimatePendingRecharge(
    balance: number, readingTime: string, recharges: RechargeRecord[],
    averageDailyBDT: number | null, at: Date
): PendingRechargeEstimate {
    const reading = descoTime(readingTime);
    const pending = recharges.filter(r => successfulRecharge(r) && descoTime(r.rechargeDate) > reading &&
        descoTime(r.rechargeDate) <= at.getTime());
    const pendingCredit = pending.reduce((sum, r) => sum + r.energyAmount, 0);
    const rate = averageDailyBDT !== null && Number.isFinite(averageDailyBDT) && averageDailyBDT > 0 ? averageDailyBDT : null;
    const hours = Number.isFinite(reading) ? Math.max(0, (at.getTime() - reading) / 3_600_000) : 0;
    const estimatedUse = rate === null ? 0 : rate * hours / 24;
    const expected = balance + pendingCredit - estimatedUse;
    return { recharges: pending, pendingCredit, estimatedUse, expected,
        daysRemaining: rate === null ? null : Math.max(0, expected / rate), estimatedAt: new Date(at) };
}

export function pendingCancelsAlert(estimate: PendingRechargeEstimate | null | undefined, thresholdDays: number, thresholdTaka: number): boolean {
    return Boolean(estimate?.recharges.length && (estimate.daysRemaining === null
        ? estimate.expected > thresholdTaka : estimate.daysRemaining > thresholdDays));
}
