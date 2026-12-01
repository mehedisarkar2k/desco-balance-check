import type { Context } from "telegraf";
import { userLanguage } from "../ai/language";
import { UserService } from "../services/UserService";
import { userIdOf } from "../services/SupportService";
import { userSessions, GuidedStep } from "./guidedSession";
import { button, showScreen } from "./menu";
import { beginNumberFlow } from "./onboarding";
import { showDefaults } from "./setup";
import { refreshSchedules } from "../scheduler";
import { menuLabels, tr } from "../utils/menuText";
import { privacyLabels } from "../utils/privacyText";
import { settingsPrompt, settingsError } from "../utils/settingsText";
import { parseTimes, asciiDigits } from "../utils/times";

export async function showSettings(ctx: Context, header?: string) {
    const id = userIdOf(ctx);
    if (!id) return;
    userSessions.delete(id);
    const user = await UserService.getUser(id);
    const language = userLanguage(user, ctx);
    const l = menuLabels(language);
    const number = user?.accountNo ?? user?.meterNo;
    const masked = number ? `••••${number.slice(-4)}` : tr(language, "Not set", "সেট করা হয়নি");
    const times = user?.isSubscribed ? user.notificationTimes.join(", ") : tr(language, "Off", "বন্ধ");
    await showScreen(ctx, [header, tr(language,
        `<b>Settings</b>\n${user?.meterNo && !user.accountNo ? "Meter" : "Account"}: ${masked}\nDaily: ${times} · Dhaka\nAlert: ${user?.hourlyNotificationEnabled ? `${user.threshold} BDT or about ${user.thresholdDays} days` : "Off"}\nLanguage: ${language === "bn" ? "বাংলা" : "English"}`,
        `<b>সেটিংস</b>\n${user?.meterNo && !user.accountNo ? "মিটার" : "অ্যাকাউন্ট"}: ${masked}\nপ্রতিদিন: ${times} · ঢাকা\nসতর্কতা: ${user?.hourlyNotificationEnabled ? `${user.threshold} টাকা বা প্রায় ${user.thresholdDays} দিন` : "বন্ধ"}\nভাষা: বাংলা`)].filter(Boolean).join("\n\n"), [
        [button(l.number, "settings_number")], [button(l.times, "settings_times")],
        [button(l.alert, "settings_alert")], [button(l.language, "settings_language")],
        [button(privacyLabels(language).delete, "delete_data")], [button(l.home, "home")],
    ]);
}

async function showPicker(ctx: Context, draft: GuidedStep) {
    const id = userIdOf(ctx);
    if (!id) return;
    const language = userLanguage(await UserService.getUser(id), ctx);
    const l = menuLabels(language);
    userSessions.set(id, draft);
    const kind = draft.step.replace("settings_", "");
    const mark = (text: string, active: boolean) => text + (active ? " ✓" : "");
    let rows;
    if (kind === "times") rows = [
        ["08:00", "09:00", "20:00"].map(time => button(mark(time, !!draft.times?.includes(time)), `time_${time}`)),
        [button(tr(language, "Add time", "সময় যোগ করুন"), "settings_custom_times"), button(tr(language, "Updates off", "আপডেট বন্ধ"), "times_off")],
    ];
    else if (kind === "alert") rows = [
        [100, 200].map(n => button(mark(`${n} BDT`, draft.threshold === n), `alert_bdt_${n}`)),
        [button(tr(language, "Custom BDT", "অন্য টাকার পরিমাণ"), "settings_custom_bdt")],
        [3, 5, 0].map(n => button(mark(n ? tr(language, `${n} days`, `${n} দিন`) : tr(language, "Days off", "দিন বন্ধ"), draft.days === n), `alert_days_${n}`)),
        [button(tr(language, "Custom days", "অন্য দিন"), "settings_custom_days"), button(tr(language, "Alerts off", "সতর্কতা বন্ধ"), "alert_off")],
    ];
    else rows = [[button(mark("English", draft.language === "en"), "language_en"), button(mark("বাংলা", draft.language === "bn"), "language_bn")]];
    rows.push([button(l.review, "settings_review"), button(l.cancel, "cancel")]);
    await showScreen(ctx, settingsPrompt(language, kind), rows);
}

export async function handleSettingsCallback(ctx: Context, original: string): Promise<boolean> {
    const aliases: Record<string, string> = { update_account: "settings_number", update_times: "settings_times", update_threshold: "settings_alert", update_threshold_days: "settings_alert", update_hourly: "settings_alert" };
    const data = aliases[original] ?? original;
    if (data !== "settings" && !/^(settings_|time_|times_off|alert_|language_)/.test(data)) return false;
    const id = userIdOf(ctx);
    if (!id) return true;
    const user = await UserService.getUser(id);
    const language = userLanguage(user, ctx);
    const l = menuLabels(language);
    const draft = userSessions.get(id);
    if (data === "settings") { await showSettings(ctx); return true; }
    if (data === "settings_number") { await beginNumberFlow(ctx, "update_number"); return true; }
    if (["settings_times", "settings_alert", "settings_language"].includes(data)) {
        await showPicker(ctx, { ...(draft?.setup ? draft : {}), step: data,
            times: draft?.setup ? draft.times : [...(user?.notificationTimes ?? ["09:00"])],
            subscribed: draft?.setup ? draft.subscribed : user?.isSubscribed ?? true,
            threshold: draft?.setup ? draft.threshold : user?.threshold ?? 100,
            days: draft?.setup ? draft.days : user?.thresholdDays ?? 3,
            enabled: draft?.setup ? draft.enabled : user?.hourlyNotificationEnabled ?? true, language,
        });
        return true;
    }
    if (!draft?.step.startsWith("settings_")) return true;
    if (data === "settings_back" && draft.step.startsWith("settings_review_")) {
        await showPicker(ctx, { ...draft, step: draft.step.replace("settings_review_", "settings_") });
    } else if (data.startsWith("settings_custom_") && ["settings_times", "settings_alert"].includes(draft.step)) {
        const kind = data.slice("settings_custom_".length);
        if (!["times", "bdt", "days"].includes(kind)) return true;
        userSessions.set(id, { ...draft, step: `settings_input_${kind}` });
        await showScreen(ctx, settingsError(language, kind), [[button(l.cancel, "cancel")]]);
        await ctx.reply(tr(language, "Send your new value…", "নতুন মান পাঠান…"), { reply_markup: { force_reply: true } });
    } else if (data.startsWith("time_") && draft.step === "settings_times") {
        const time = data.slice(5);
        if (!["08:00", "09:00", "20:00"].includes(time)) return true;
        const times = draft.times?.includes(time) ? draft.times.filter(t => t !== time) : [...(draft.times ?? []), time].sort();
        await showPicker(ctx, { ...draft, times, subscribed: times.length > 0 });
    } else if (data === "times_off" && draft.step === "settings_times") {
        await showPicker(ctx, { ...draft, subscribed: false });
    } else if (/^alert_(bdt|days)_\d+$/.test(data) && draft.step === "settings_alert") {
        const [, kind, value] = data.split("_");
        const n = Number(value);
        if (!(kind === "bdt" ? [100, 200] : [0, 3, 5]).includes(n)) return true;
        await showPicker(ctx, { ...draft, [kind === "bdt" ? "threshold" : "days"]: n, enabled: true });
    } else if (data === "alert_off" && draft.step === "settings_alert") {
        await showPicker(ctx, { ...draft, enabled: false });
    } else if (["language_en", "language_bn"].includes(data) && draft.step === "settings_language") {
        await showPicker(ctx, { ...draft, language: data === "language_bn" ? "bn" : "en" });
    } else if (data === "settings_review" && ["settings_times", "settings_alert", "settings_language"].includes(draft.step)) {
        const kind = draft.step.slice(9);
        const summary = kind === "times" ? (draft.subscribed ? `${draft.times?.join(", ")} · Asia/Dhaka` : tr(language, "Updates off", "আপডেট বন্ধ"))
            : kind === "alert" ? (draft.enabled ? tr(language, `${draft.threshold} BDT or about ${draft.days} days left`, `${draft.threshold} টাকা বা প্রায় ${draft.days} দিন বাকি`) : tr(language, "Alerts off", "সতর্কতা বন্ধ"))
            : draft.language === "bn" ? "বাংলা" : "English";
        userSessions.set(id, { ...draft, step: `settings_review_${kind}` });
        await showScreen(ctx, tr(language, `<b>Confirm ${kind}?</b>\n${summary}`, `<b>পরিবর্তন নিশ্চিত করবেন?</b>\n${summary}`), [
            [button(l.confirm, "settings_confirm")], [button(l.back, "settings_back"), button(l.cancel, "cancel")],
        ]);
    } else if (data === "settings_confirm" && draft.step.startsWith("settings_review_")) {
        const kind = draft.step.slice("settings_review_".length);
        userSessions.delete(id);
        if (draft.setup) {
            userSessions.set(id, draft);
            await showDefaults(ctx);
        } else {
            if (kind === "times") {
                await UserService.updateNotificationTimes(id, draft.times ?? []);
                await UserService.updateSubscription(id, !!draft.subscribed);
            } else if (kind === "alert") {
                await UserService.updateThreshold(id, draft.threshold ?? 100);
                await UserService.updateThresholdDays(id, draft.days ?? 3);
                await UserService.updateHourlyNotification(id, !!draft.enabled);
            } else if (kind === "language" && draft.language) await UserService.updateLanguage(id, draft.language);
            await refreshSchedules();
            await showSettings(ctx, tr(kind === "language" ? draft.language ?? language : language, "✅ Settings updated.", "✅ সেটিংস বদলানো হয়েছে।"));
        }
    }
    return true;
}

export async function handleSettingsInput(ctx: Context, text: string): Promise<boolean> {
    const id = userIdOf(ctx);
    if (!id) return false;
    const draft = userSessions.get(id);
    if (!draft?.step.startsWith("settings_input_")) return false;
    const kind = draft.step.slice("settings_input_".length);
    const language = userLanguage(await UserService.getUser(id), ctx);
    const input = asciiDigits(text.trim());
    const times = kind === "times" ? parseTimes(input.split(",")) : null;
    const n = /^\d+(?:\.\d+)?$/.test(input) ? Number(input) : NaN;
    if (kind === "times" ? !times : !Number.isFinite(n) || n < 0 || (kind === "days" && (!Number.isInteger(n) || n > 60))) {
        await ctx.reply(settingsError(language, kind), { reply_markup: { force_reply: true } });
        return true;
    }
    await showPicker(ctx, kind === "times" ? { ...draft, step: "settings_times", times: times!, subscribed: true }
        : { ...draft, step: "settings_alert", [kind === "days" ? "days" : "threshold"]: n, enabled: true });
    return true;
}
