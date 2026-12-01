import { randomBytes } from "crypto";
import type { IUser } from "../models/User";
import { userLanguage } from "../ai/language";
import type { ReplyLanguage } from "../ai/language";
import type { BalanceReport } from "./usage";
import { BalanceCardOptions, formatBalanceMessage, formatBalanceDetails } from "./balanceCard";

interface SavedCard { userId: number; card: string; details: string; language: ReplyLanguage; expires: number }
const cards = new Map<string, SavedCard>();
const button = (text: string, callback_data: string) => ({ text, callback_data });
export function balanceActions(userId: number, report: BalanceReport, options: BalanceCardOptions, heading?: string) {
    for (const [key, card] of cards) if (card.expires < Date.now()) cards.delete(key);
    while (cards.size >= 500) cards.delete(cards.keys().next().value!);
    const key = randomBytes(8).toString("hex");
    cards.set(key, { userId, language: options.language, expires: Date.now() + 86_400_000,
        card: formatBalanceMessage(report.data, report.usage, options, heading, report.pending, report),
        details: formatBalanceDetails(report, options.language) });
    return cardKeyboard(key, options.language);
}
function cardKeyboard(key: string, language: ReplyLanguage) {
    const bn = language === "bn";
    return { inline_keyboard: [
        [button(bn ? "↻ আবার চেক করুন" : "↻ Check again", "home_balance"), button(bn ? "💡 রিচার্জ পরিকল্পনা" : "💡 Recharge plan", "home_plan")],
        [button(bn ? "বিস্তারিত" : "Details", `balance_details:${key}`), button(bn ? "‹ হোম" : "‹ Home", "home")],
    ] };
}
export function balanceAction(userId: number, callback: string): { text: string; reply_markup: ReturnType<typeof cardKeyboard> } | null {
    const [action, key] = callback.split(":");
    const card = cards.get(key);
    if (!card || card.userId !== userId || card.expires < Date.now()) return null;
    return action === "balance_details" ? { text: card.details, reply_markup: { inline_keyboard: [[button(card.language === "bn" ? "‹ ফিরে যান" : "‹ Back", `balance_back:${key}`)]] } }
        : { text: card.card, reply_markup: cardKeyboard(key, card.language) };
}

/** Attach actions to an exact balance block expanded by the chat display renderer. */
export function balanceKeyboardForText(userId: number, text: string) {
    for (const [key, card] of [...cards].reverse()) {
        if (card.userId === userId && card.expires >= Date.now() && text.includes(card.card)) return cardKeyboard(key, card.language);
    }
    return undefined;
}

/** The same card and saved Details action for interactive and release delivery. */
export function balanceScreen(user: Pick<IUser, "telegramId" | "language" | "threshold" | "thresholdDays">, report: BalanceReport) {
    const language = userLanguage(user, {});
    const heading = language === "bn" ? "✅ DESCO ব্যালেন্স" : "✅ DESCO Balance";
    const options = { language, thresholdTaka: user.threshold ?? 100, thresholdDays: user.thresholdDays ?? 3 };
    return {
        text: formatBalanceMessage(report.data, report.usage, options, heading, report.pending, report),
        reply_markup: balanceActions(user.telegramId, report, options, heading),
    };
}
