import type { ReplyLanguage } from "../ai/language";
import { escapeHtml } from "./html";
import { tr } from "./menuText";
export type NumberKind = "account" | "meter";
export function askNumberText(l: ReplyLanguage): string {
    return tr(l,
        "<b>Send your account or meter number</b>\n\nAccount: exactly <b>8 digits</b>.\nMeter: <b>9–14 digits</b>.\nEither one is enough.",
        "<b>অ্যাকাউন্ট বা মিটার নম্বর পাঠান</b>\n\nঅ্যাকাউন্ট: ঠিক <b>৮ সংখ্যা</b>।\nমিটার: <b>৯–১৪ সংখ্যা</b>।\nযেকোনো একটি হলেই চলবে।");
}
export const sendNumberText = askNumberText;
export function checkingNumberText(l: ReplyLanguage): string {
    return tr(l, "⏳ Checking this number with DESCO…\nIt has not been saved yet.", "⏳ DESCO-তে নম্বর মিলিয়ে দেখছি…\nএখনো সেভ করা হয়নি।");
}
export function notANumberText(l: ReplyLanguage, input = ""): string {
    if (input && /^\d+$/.test(input)) {
        return tr(l,
            `That is ${input.length < 8 ? "only " : ""}${input.length} digits.\nAn account number has exactly 8 digits. A meter number has 9–14 digits. Please check and resend.`,
            `এটি ${input.length} সংখ্যার।\nঅ্যাকাউন্ট নম্বর ঠিক ৮ সংখ্যার। মিটার নম্বর ৯–১৪ সংখ্যার। মিলিয়ে আবার পাঠান।`);
    }
    return tr(l, "Please use digits only.\nFor example: <code>12345678</code>\nNo letters or recharge tokens.",
        "শুধু সংখ্যা ব্যবহার করুন।\nযেমন: <code>12345678</code>\nঅক্ষর বা রিচার্জ টোকেন পাঠাবেন না।");
}
export function numberNotFoundText(l: ReplyLanguage, number: string): string {
    return tr(l, `<b>Number not found</b>\nDESCO could not find account or meter <code>${escapeHtml(number)}</code>. Nothing saved.\nCheck the digits and try again.`,
        `<b>নম্বর পাওয়া যায়নি</b>\nDESCO-তে <code>${escapeHtml(number)}</code> অ্যাকাউন্ট বা মিটার পাওয়া যায়নি। কিছু সেভ হয়নি।\nসংখ্যাগুলো মিলিয়ে আবার পাঠান।`);
}
export function descoUnreachableText(l: ReplyLanguage): string {
    return tr(l, "<b>DESCO is not answering</b>\nI could not verify your number. Nothing saved.\nTry again in a few minutes.",
        "<b>DESCO সাড়া দিচ্ছে না</b>\nনম্বর যাচাই করা যায়নি। কিছু সেভ হয়নি।\nকয়েক মিনিট পরে আবার চেষ্টা করুন।");
}
export function numberUpdatedText(l: ReplyLanguage): string {
    return tr(l, "✅ Your new number is saved.", "✅ নতুন নম্বর সেভ হয়েছে।");
}
