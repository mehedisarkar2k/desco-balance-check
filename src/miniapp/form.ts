import { UserService } from "../services/UserService";
import { verifyDescoNumber } from "../desco";
import { refreshSchedules } from "../scheduler";
import { userSessions } from "../handlers/guidedSession";
import { asciiDigits, parseTimes } from "../utils/times";
import { bot } from "../bot";
import { menuLabels, tr } from "../utils/menuText";
import { getBalanceReport } from "../utils/usage";
import { balanceScreen } from "../utils/balanceActions";
import type { MiniAppUser } from "./initData";

export interface FormInput {
    number: string;
    times: string[];
    threshold: number;
    days: 3 | 5 | 0;
    language: "en" | "bn";
    consent: true;
}
export type FormResult = { ok: true } | {
    ok: false;
    error: "invalid" | "consent_required" | "not_found" | "unreachable" | "busy";
    field?: keyof FormInput;
};
export interface FormState {
    language: "en" | "bn";
    number: string;
    times: string[];
    subscribed: boolean;
    threshold: number;
    days: number;
    consented: boolean;
}

export async function loadFormState(userId: number, languageCode?: string): Promise<FormState> {
    const user = await UserService.getUser(userId);
    return {
        language: user?.language ?? (languageCode?.startsWith("bn") ? "bn" : "en"),
        number: user?.accountNo || user?.meterNo || "",
        times: user?.notificationTimes?.length ? user.notificationTimes : ["09:00"],
        subscribed: user?.isSubscribed ?? true,
        threshold: user?.threshold ?? 100,
        days: user?.thresholdDays ?? 3,
        consented: Boolean(user?.descoConsentAt),
    };
}

function validate(input: Record<string, unknown>): FormInput | keyof FormInput {
    if (typeof input.number !== "string") return "number";
    const number = asciiDigits(input.number.trim());
    if (!/^\d{8,14}$/.test(number)) return "number";
    if (!Array.isArray(input.times) || !input.times.every(time => typeof time === "string")) return "times";
    const times = input.times.length === 0 ? [] : parseTimes(input.times);
    if (!times) return "times";
    if (typeof input.threshold !== "number" || !Number.isInteger(input.threshold) || input.threshold < 10 || input.threshold > 500) return "threshold";
    if (input.days !== 3 && input.days !== 5 && input.days !== 0) return "days";
    if (input.language !== "en" && input.language !== "bn") return "language";
    return { number, times, threshold: input.threshold, days: input.days, language: input.language, consent: true };
}

const saving = new Set<number>();
export async function saveForm(user: MiniAppUser, input: unknown): Promise<FormResult> {
    if (saving.has(user.id)) return { ok: false, error: "busy" };
    if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "invalid" };
    const fields = input as Record<string, unknown>;
    if (fields.consent !== true) return { ok: false, error: "consent_required" };
    const validated = validate(fields);
    if (typeof validated === "string") return { ok: false, error: "invalid", field: validated };
    saving.add(user.id);
    try {
        return await saveValidated(user, validated);
    } finally {
        saving.delete(user.id);
    }
}

async function saveValidated(user: MiniAppUser, input: FormInput): Promise<FormResult> {
    const existing = await UserService.getUser(user.id);
    const kind = input.number.length === 8 ? "account" : "meter";
    const changed = input.number !== (kind === "account" ? existing?.accountNo : existing?.meterNo);
    // The ticked box is the consent for this read, so record it before DESCO is asked.
    if (existing) await UserService.acceptDescoConsent(user.id);
    if (changed) {
        let outcome;
        try {
            outcome = await verifyDescoNumber(kind === "account" ? { accountNo: input.number } : { meterNo: input.number });
        } catch (error) {
            console.error("Mini App number verification failed:", error);
            return { ok: false, error: "unreachable" };
        }
        if (outcome !== "found") return { ok: false, error: outcome };
    }
    if (!existing) {
        await UserService.findOrCreate(user.id, { firstName: user.firstName });
        await UserService.acceptDescoConsent(user.id);
    }
    if (changed) await UserService.setDescoNumber(user.id, kind, input.number);
    const times = input.times.length ? input.times : existing?.notificationTimes?.length ? existing.notificationTimes : ["09:00"];
    await UserService.updateNotificationTimes(user.id, times);
    await UserService.updateSubscription(user.id, input.times.length > 0);
    await UserService.updateThreshold(user.id, input.threshold);
    await UserService.updateThresholdDays(user.id, input.days);
    await UserService.updateHourlyNotification(user.id, true);
    await UserService.updateLanguage(user.id, input.language);
    await refreshSchedules();
    userSessions.delete(user.id);
    // Delivery failure must not report a failed save after settings were written.
    try {
        await notifySaved(user.id, input);
    } catch (error) {
        console.error("Mini App saved, but chat delivery failed:", error);
    }
    return { ok: true };
}

async function notifySaved(userId: number, input: FormInput): Promise<void> {
    const l = menuLabels(input.language);
    const times = input.times.length ? input.times.join(", ") : tr(input.language, "Daily updates off", "দৈনিক আপডেট বন্ধ");
    const threshold = tr(input.language, `${input.threshold} BDT`, `${input.threshold} টাকা`);
    const days = input.days ? tr(input.language, ` or ${input.days} days`, ` বা ${input.days} দিন`) : "";
    const title = tr(input.language, "✓ Account found & setup saved", "✓ অ্যাকাউন্ট পাওয়া গেছে ও সেটআপ সেভ হয়েছে");
    await bot.telegram.sendMessage(userId, `${title}\n${input.number}\n${times} · ${threshold}${days}`, {
        reply_markup: { inline_keyboard: [
            [{ text: l.balance, callback_data: "home_balance" }, { text: l.usage, callback_data: "home_usage" }],
            [{ text: l.recharges, callback_data: "home_recharges" }, { text: l.plan, callback_data: "home_plan" }],
            [{ text: l.settings, callback_data: "settings" }, { text: l.help, callback_data: "home_help" }],
        ] },
    });
    const saved = await UserService.getUser(userId);
    if (!saved) throw new Error("Saved Mini App user is missing");
    const balance = await getBalanceReport({ accountNo: saved.accountNo, meterNo: saved.meterNo });
    if (!balance.success || !balance.report) throw new Error(balance.error || "Incomplete balance data");
    const screen = balanceScreen(saved, balance.report);
    await bot.telegram.sendMessage(userId, screen.text, { parse_mode: "HTML", reply_markup: screen.reply_markup });
}
