import { handleSupport } from "./support";
import type { Context } from "telegraf";
import { UserService } from "../services/UserService";
import { userLanguage } from "../ai/language";
import { userIdOf } from "../services/SupportService";
import { button, showScreen, showHome } from "./menu";
import { userSessions } from "./guidedSession";
import { beginNumberFlow, handleNumberStep, isNumberStep, startNumberStep } from "./onboarding";
import { menuLabels, tr } from "../utils/menuText";
import { refreshSchedules } from "../scheduler";
import { showSettings } from "./settings";
import { RELEASE_SETUP, RELEASE_NUMBER_HELP } from "../utils/releaseNotice";
import { numberUpdatedText } from "../utils/onboardingText";

export async function showWelcome(ctx: Context) {
    const id = userIdOf(ctx);
    if (!id) return;
    const user = await UserService.getUser(id);
    const language = userLanguage(user, ctx);
    userSessions.set(id, { step: "setup_welcome" });
    const appUrl = process.env.RENDER_EXTERNAL_URL;
    const appRows = appUrl?.startsWith("https://")
        ? [[{ text: tr(language, "Set up account", "অ্যাকাউন্ট সেট আপ করুন"), web_app: { url: `${appUrl.replace(/\/$/, "")}/app` } }]]
        : [];
    await showScreen(ctx, user?.dataDeletedAt
        ? tr(language, "<b>👋 Welcome back!</b>\nSet up again with an account or meter number.", "<b>👋 আবার স্বাগতম!</b>\nঅ্যাকাউন্ট বা মিটার নম্বর দিয়ে আবার শুরু করুন।")
        : tr(language, "<b>👋 Welcome!</b>\nI show your DESCO balance and warn you before it runs out.\nOne account or meter number is enough.", "<b>👋 স্বাগতম!</b>\nআমি আপনার DESCO ব্যালেন্স দেখাই, আর কমে গেলে আগেই জানাই।\nঅ্যাকাউন্ট বা মিটার নম্বর—যেকোনো একটি হলেই চলবে।"), [
        [button(tr(language, user?.dataDeletedAt ? "Set up again" : "Get started", user?.dataDeletedAt ? "আবার সেট আপ করুন" : "শুরু করুন"), "setup_begin")],
        ...appRows,
        [button("English", "welcome_en"), button("বাংলা", "welcome_bn")],
    ]);
}

export async function showDefaults(ctx: Context) {
    const id = userIdOf(ctx);
    if (!id) return;
    const draft = userSessions.get(id);
    if (!draft?.verified || draft.numberStep !== "setup_number") return;
    const language = userLanguage(await UserService.getUser(id), ctx);
    const l = menuLabels(language);
    const next = { ...draft, step: "setup_defaults", setup: true, times: draft.times ?? ["09:00"],
        subscribed: draft.subscribed ?? true, threshold: draft.threshold ?? 100, days: draft.days ?? 3, enabled: draft.enabled ?? true };
    userSessions.set(id, next);
    const times = next.subscribed ? next.times.join(", ") : tr(language, "Off", "বন্ধ");
    await showScreen(ctx, tr(language,
        `<b>Your reminders & alerts</b>\nDaily update: <b>${times}</b> (Asia/Dhaka)\nWarn at <b>${next.threshold} BDT</b> or about <b>${next.days} days left</b>.\nYou can change these anytime.`,
        `<b>আপনার রিমাইন্ডার ও সতর্কতা</b>\nপ্রতিদিন: <b>${times}</b> (Asia/Dhaka)\n<b>${next.threshold} টাকা</b> বা প্রায় <b>${next.days} দিন</b> বাকি থাকলে সতর্কতা।\nযেকোনো সময় বদলাতে পারবেন।`), [
        [button(tr(language, "Use these", "এই সেটিংস ব্যবহার করুন"), "setup_save")],
        [button(tr(language, "Change", "বদলান"), "setup_change")],
        [button(l.back, "number_again"), button(l.cancel, "cancel")],
    ]);
}

export async function handleSetupCallback(ctx: Context, data: string): Promise<boolean> {
    if (!/^(setup_|welcome_|number_)/.test(data) && data !== RELEASE_SETUP && data !== RELEASE_NUMBER_HELP) return false;
    const id = userIdOf(ctx);
    if (!id) return true;
    const draft = userSessions.get(id);
    const language = userLanguage(await UserService.getUser(id), ctx);
    const l = menuLabels(language);
    if (data === "number_support" && draft?.numberStep === "add_meter_number") {
        userSessions.delete(id);
        await handleSupport(ctx);
    } else if (data === "number_add_meter") {
        const user = await UserService.getUser(id);
        if (user?.accountNo && !user.meterNo) await startNumberStep(ctx, "add_meter_number");
    } else if (data === RELEASE_SETUP) {
        await beginNumberFlow(ctx, "setup_number");
    } else if (data === RELEASE_NUMBER_HELP) {
        userSessions.set(id, { step: "setup_number", numberStep: "setup_number" });
        await handleSetupCallback(ctx, "number_help");
    } else if (data.startsWith("welcome_") && draft?.step === "setup_welcome") {
        await UserService.updateLanguage(id, data === "welcome_bn" ? "bn" : "en");
        await showWelcome(ctx);
    } else if (data === "setup_begin" && draft?.step === "setup_welcome") {
        await beginNumberFlow(ctx, "setup_number");
    } else if (data === "number_back" && draft && isNumberStep(draft.step)) {
        await beginNumberFlow(ctx, draft.step);
    } else if (data === "number_help" && draft && (isNumberStep(draft.step) || draft.step === "number_found")) {
        await showScreen(ctx, tr(language, "<b>Where do I find this?</b>\nOn your meter card or recharge SMS. Copy the account or meter number, not the recharge token.",
            "<b>নম্বর কোথায় পাব?</b>\nমিটার কার্ড বা রিচার্জ SMS-এ পাবেন। অ্যাকাউন্ট বা মিটার নম্বর পাঠান, রিচার্জ টোকেন নয়।"), [
            [button(l.back, "number_again"), button(l.cancel, "cancel")],
        ]);
    } else if (data === "number_again" && draft) {
        const step = draft.numberStep ?? draft.step;
        if (isNumberStep(step)) await startNumberStep(ctx, step);
    } else if (data === "number_retry" && draft?.number && isNumberStep(draft.step)) {
        await handleNumberStep(ctx, draft.step, draft.number);
    } else if (data === "number_accept" && draft?.step === "number_found" && draft.verified && draft.kind && draft.number) {
        if (draft.numberStep === "setup_number") await showDefaults(ctx);
        else {
            userSessions.delete(id);
            await UserService.setDescoNumber(id, draft.kind, draft.number);
            await showSettings(ctx, numberUpdatedText(language));
        }
    } else if (data === "setup_change" && draft?.step === "setup_defaults") {
        await showScreen(ctx, tr(language, "What would you like to change?", "কী বদলাতে চান?"), [
            [button(l.times, "settings_times"), button(l.alert, "settings_alert")],
            [button(l.back, "setup_defaults"), button(l.cancel, "cancel")],
        ]);
    } else if (data === "setup_defaults") await showDefaults(ctx);
    else if (data === "setup_save" && draft?.step === "setup_defaults" && draft.verified && draft.kind && draft.number) {
        // Claim the draft before awaiting writes: old buttons cannot save twice.
        userSessions.delete(id);
        await UserService.setDescoNumber(id, draft.kind, draft.number);
        await UserService.enableDefaultAlerts(id);
        await UserService.updateNotificationTimes(id, draft.times ?? ["09:00"]);
        await UserService.updateSubscription(id, draft.subscribed ?? true);
        await UserService.updateThreshold(id, draft.threshold ?? 100);
        await UserService.updateThresholdDays(id, draft.days ?? 3);
        await UserService.updateHourlyNotification(id, draft.enabled ?? true);
        await refreshSchedules();
        await showHome(ctx, tr(language, "✅ You’re all set.", "✅ সেটআপ সম্পন্ন হয়েছে।"));
    }
    return true;
}
