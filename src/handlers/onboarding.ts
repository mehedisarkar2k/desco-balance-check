import { Context } from "telegraf";
import { UserService } from "../services/UserService";
import { verifyDescoNumber } from "../desco";
import { performBalanceCheck } from "../utils/balanceChecker";
import { asciiDigits } from "../utils/times";
import { userLanguage } from "../ai/language";
import { askNumberText, checkingNumberText, notANumberText, numberNotFoundText, descoUnreachableText } from "../utils/onboardingText";
import { userSessions } from "./guidedSession";
import { userIdOf } from "../services/SupportService";
import { consentMessage } from "../utils/privacyText";
import { button, showScreen } from "./menu";
import { menuLabels, tr } from "../utils/menuText";

export type NumberStep = "setup_number" | "update_number" | "one_off_number" | "add_meter_number";
export function isNumberStep(step: string): step is NumberStep {
    return ["setup_number", "update_number", "one_off_number", "add_meter_number"].includes(step);
}

/** Changing a number always requires a fresh consent tap, without clearing the old grant. */
export async function beginNumberFlow(ctx: Context, step: NumberStep) {
    const id = userIdOf(ctx);
    if (!id) return;
    const user = await UserService.getUser(id);
    if (step === "one_off_number" && user?.descoConsentAt) { await startNumberStep(ctx, step); return; }
    const previous = userSessions.get(id);
    userSessions.set(id, { ...(previous?.numberStep === step ? previous : {}), step: "desco_consent", numberStep: step });
    const prompt = consentMessage(userLanguage(user, ctx), true);
    await showScreen(ctx, prompt.text, prompt.extra.reply_markup.inline_keyboard);
}

export async function startNumberStep(ctx: Context, step: NumberStep): Promise<void> {
    const id = userIdOf(ctx);
    if (!id) return;
    const language = userLanguage(await UserService.getUser(id), ctx);
    const l = menuLabels(language);
    const previous = userSessions.get(id);
    userSessions.set(id, { ...previous, step, numberStep: step, number: undefined, kind: undefined, verified: false, consented: previous?.consented });
    // Telegram allows one reply_markup per message. Inline navigation and
    // ForceReply therefore need separate messages.
    await showScreen(ctx, step === "add_meter_number" ? tr(language, "Send your meter number (9–14 digits), from your meter card or recharge SMS. I’ll check it together with your saved account number.", "মিটার কার্ড বা রিচার্জ SMS থেকে মিটার নম্বর (৯–১৪ সংখ্যা) পাঠান। সেভ করা অ্যাকাউন্ট নম্বরের সঙ্গে মিলিয়ে দেখব।") : askNumberText(language), [
        [button(l.where, "number_help")], [button(l.back, "number_back"), button(l.cancel, "cancel")],
    ]);
    const placeholder = step === "add_meter_number" ? tr(language, "Meter number…", "মিটার নম্বর…") : tr(language, "Account or meter number…", "অ্যাকাউন্ট বা মিটার নম্বর…");
    await ctx.reply(placeholder, {
        reply_markup: { force_reply: true, selective: true, input_field_placeholder: placeholder },
    });
}

export async function handleNumberStep(ctx: Context, step: NumberStep, text: string): Promise<void> {
    const id = userIdOf(ctx);
    if (!id) return;
    const user = await UserService.getUser(id);
    const language = userLanguage(user, ctx);
    const l = menuLabels(language);
    const number = asciiDigits(text.trim());
    if (!(step === "add_meter_number" ? /^\d{9,14}$/ : /^\d{8,14}$/).test(number)) {
        await ctx.reply(step === "add_meter_number" ? tr(language, "Please send a meter number with 9–14 digits only, from your meter card or recharge SMS.", "মিটার কার্ড বা রিচার্জ SMS থেকে শুধু ৯–১৪ সংখ্যার মিটার নম্বর পাঠান।") : notANumberText(language, number), { parse_mode: "HTML", reply_markup: { force_reply: true } });
        return;
    }
    if (step === "add_meter_number" && (!user?.accountNo || user.meterNo)) return;
    const previous = userSessions.get(id);
    if (!user?.descoConsentAt || (step === "update_number" && !previous?.consented)) {
        userSessions.set(id, { step: "desco_consent", number, numberStep: step });
        const prompt = consentMessage(language, true);
        await showScreen(ctx, prompt.text, prompt.extra.reply_markup.inline_keyboard);
        return;
    }
    const draft = { ...previous, step, numberStep: step, number, kind: undefined, verified: false, consented: previous?.consented };
    userSessions.set(id, draft);
    await ctx.reply(checkingNumberText(language));
    const kind = number.length === 8 ? "account" : "meter";
    let outcome;
    try { outcome = await verifyDescoNumber(step === "add_meter_number" ? { accountNo: user.accountNo, meterNo: number } : kind === "account" ? { accountNo: number } : { meterNo: number }); }
    catch { outcome = "unreachable"; }
    // Cancel or a newer input wins over a delayed verification response.
    if (userSessions.get(id) !== draft) return;
    if (step === "add_meter_number") {
        if (outcome !== "found") {
            await showScreen(ctx, outcome === "unreachable"
                ? tr(language, "DESCO is busy. I couldn’t verify both numbers. Your saved account is unchanged. Try again in a few minutes.", "DESCO ব্যস্ত আছে। দুটি নম্বর যাচাই করা যায়নি। সেভ করা অ্যাকাউন্ট অপরিবর্তিত আছে। কয়েক মিনিট পরে আবার চেষ্টা করুন।")
                : tr(language, "DESCO still couldn’t find this account with both numbers. Your saved account is unchanged. Check your meter number and try again.", "দুটি নম্বর দিয়েও DESCO অ্যাকাউন্টটি খুঁজে পায়নি। সেভ করা অ্যাকাউন্ট অপরিবর্তিত আছে। মিটার নম্বর মিলিয়ে আবার চেষ্টা করুন।"), [
                [button(tr(language, "Try again", "আবার চেষ্টা"), "number_again")],
                [button(tr(language, "‹ Home", "‹ হোম"), "home"), button(tr(language, "Support", "সাপোর্ট"), "number_support")],
            ]);
            return;
        }
        userSessions.delete(id);
        const saved = await UserService.addMeterNumber(id, user.accountNo!, number);
        if (saved) await performBalanceCheck(ctx, { accountNo: saved.accountNo, meterNo: saved.meterNo });
        return;
    }
    if (outcome !== "found") {
        await showScreen(ctx, outcome === "unreachable" ? descoUnreachableText(language) : numberNotFoundText(language, number), [
            ...(outcome === "unreachable" ? [[button(tr(language, "Retry same number", "একই নম্বর আবার যাচাই করুন"), "number_retry")]] : []),
            [button(l.another, "number_again")], [button(l.where, "number_help"), button(l.cancel, "cancel")],
        ]);
        return;
    }
    if (step === "one_off_number") {
        userSessions.delete(id);
        await performBalanceCheck(ctx, kind === "account" ? { accountNo: number } : { meterNo: number });
        return;
    }
    userSessions.set(id, { ...draft, step: "number_found", kind, verified: true });
    await showScreen(ctx, tr(language,
        `<b>✓ ${kind === "account" ? "Account" : "Meter"} found</b>\n<code>${number}</code>\nVerified with DESCO.` + (step === "update_number" ? "\nReplace your saved number? Your reminders and alert stay the same." : ""),
        `<b>✓ ${kind === "account" ? "অ্যাকাউন্ট" : "মিটার"} পাওয়া গেছে</b>\n<code>${number}</code>\nDESCO-তে যাচাই হয়েছে।` + (step === "update_number" ? "\nআগের নম্বর বদলাবেন? রিমাইন্ডার ও সতর্কতা একই থাকবে।" : "")), [
        [button(step === "update_number" ? l.confirm : l.next, "number_accept")],
        [button(l.another, "number_again"), button(l.cancel, "cancel")],
    ]);
}
