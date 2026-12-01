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

export type NumberStep = "setup_number" | "update_number" | "one_off_number";
export function isNumberStep(step: string): step is NumberStep {
    return ["setup_number", "update_number", "one_off_number"].includes(step);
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
    await showScreen(ctx, askNumberText(language), [
        [button(l.where, "number_help")], [button(l.back, "number_back"), button(l.cancel, "cancel")],
    ]);
    await ctx.reply(tr(language, "Account or meter number…", "অ্যাকাউন্ট বা মিটার নম্বর…"), {
        reply_markup: { force_reply: true, selective: true, input_field_placeholder: tr(language, "Account or meter number…", "অ্যাকাউন্ট বা মিটার নম্বর…") },
    });
}

export async function handleNumberStep(ctx: Context, step: NumberStep, text: string): Promise<void> {
    const id = userIdOf(ctx);
    if (!id) return;
    const user = await UserService.getUser(id);
    const language = userLanguage(user, ctx);
    const l = menuLabels(language);
    const number = asciiDigits(text.trim());
    if (!/^\d{8,14}$/.test(number)) {
        await ctx.reply(notANumberText(language, number), { parse_mode: "HTML", reply_markup: { force_reply: true } });
        return;
    }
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
    try { outcome = await verifyDescoNumber(kind === "account" ? { accountNo: number } : { meterNo: number }); }
    catch { outcome = "unreachable"; }
    // Cancel or a newer input wins over a delayed verification response.
    if (userSessions.get(id) !== draft) return;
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
