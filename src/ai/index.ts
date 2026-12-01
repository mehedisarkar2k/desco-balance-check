import { reportKeyboardForText } from "../utils/reportActions";
import { showScreen } from "../handlers/menu";
import { menuLabels } from "../utils/menuText";
import { userLanguage } from "./language";
import { balanceKeyboardForText } from "../utils/balanceActions";
import { Context } from "telegraf";
import { UserService } from "../services/UserService";
import { ADMIN_CHAT_ID } from "../bot";
import { getSession, resetSession } from "./session";
import { askGemini, isAiConfigured } from "./gemini";
import { Role } from "./tools";
import { sanitizeTelegramHtml, stripTelegramHtml } from "./telegramHtml";
import { detectReplyLanguage } from "./language";
import { countDescoCalls } from "../desco";
import { userIdOf } from "../services/SupportService";
import { performBalanceCheck } from "../utils/balanceChecker";

export { isAiConfigured, resetSession };

/**
 * Sends a model reply, falling back to plain text if Telegram still refuses
 * the markup. Losing an answer the model already produced -- and the DESCO
 * calls behind it -- over a formatting fault is the worse outcome.
 */
async function replySafely(ctx: Context, text: string) {
    const reply_markup = balanceKeyboardForText(userIdOf(ctx) ?? 0, text) ?? reportKeyboardForText(userIdOf(ctx) ?? 0, text);
    try {
        await showScreen(ctx, sanitizeTelegramHtml(text), reply_markup?.inline_keyboard ?? []);
    } catch (error: any) {
        if (!/parse entities|can't parse/i.test(error?.message ?? "")) throw error;

        console.warn("Telegram rejected sanitized HTML, retrying as plain text:", error.message);
        await ctx.reply(stripTelegramHtml(text), { reply_markup });
    }
}

function escapeHtml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The admin is identified by chat id rather than anything the user can set,
 * so no profile field or message content can grant it.
 */
export function roleFor(userId: number): Role {
    return userId === ADMIN_CHAT_ID ? "admin" : "user";
}

/**
 * "balance", "balance koto?", "koto taka ache", "ব্যালেন্স কত". Answered with
 * the card directly: through the model it now and then came back empty and
 * the user got "sorry, I didn't understand" for the most common question.
 */
const PLAIN_BALANCE_REQUEST =
    /^((my|amar|what'?s my|what is my)\s+)?(current\s+)?(balance|ব্যালেন্স)(\s+(koto|kot|check|dekhao|dekhaw|dekhan|dao|daw|koto ache|please|pls|now|কত|দেখাও))?$|^koto taka (ache|baki)$|^কত টাকা (আছে|বাকি)$/;

function isPlainBalanceRequest(text: string): boolean {
    return PLAIN_BALANCE_REQUEST.test(text.toLowerCase().replace(/[?!.।]/g, "").trim().replace(/\s+/g, " "));
}

export async function handleAiMessage(ctx: Context, text: string) {
    // The account answered about is the one acted on; the conversation stays
    // with the sender, so the admin's chat never lands in a user's history.
    const senderId = ctx.from?.id;
    const userId = userIdOf(ctx);
    if (!senderId || !userId) return;

    const user = await UserService.getUser(userId);
    const fallbackLanguage = userLanguage(user, ctx);
    const labels = menuLabels(fallbackLanguage);
    const rows = [
        [{ text: labels.balance, callback_data: "home_balance" }, { text: labels.usage, callback_data: "home_usage" }],
        [{ text: labels.recharges, callback_data: "home_recharges" }, { text: labels.plan, callback_data: "home_plan" }],
        [{ text: labels.settings, callback_data: "settings" }, { text: labels.help, callback_data: "home_help" }],
    ];
    if (!isAiConfigured()) {
        await showScreen(ctx, fallbackLanguage === "bn"
            ? "<b>💬 চ্যাট এখন চালু নেই</b>\nমেনু থেকে ব্যালেন্স, ব্যবহার ও রিচার্জের ইতিহাস দেখুন।"
            : "<b>💬 Chat unavailable</b>\nUse the menu to continue. Balance, usage and recharge history are available.", rows);
        return;
    }

    const { session, isNew } = getSession(senderId);

    await ctx.sendChatAction("typing");

    const detected = detectReplyLanguage(text);
    const language = detected ?? session.language;
    session.language = language;

    // The user's next guided flow greets them in this language, so it is worth
    // saving as soon as the message carries a signal.
    if (user && detected && detected !== user.language) {
        await UserService.updateLanguage(userId, detected);
    }

    if (isPlainBalanceRequest(text) && (user?.accountNo || user?.meterNo)) {
        await performBalanceCheck(ctx, { accountNo: user.accountNo, meterNo: user.meterNo });
        return;
    }

    try {
        // Counts requests that actually went to DESCO, not lookups: most are
        // now answered from the saved copy, and the old count of lookups read
        // as DESCO traffic that never happened.
        const { result: reply, calls } = await countDescoCalls(() =>
            askGemini(text, session, {
                userId,
                role: roleFor(userId),
                accountNo: user?.accountNo,
                meterNo: user?.meterNo,
            }, language)
        );

        console.log(
            `AI reply for ${userId} (${isNew ? "new" : "continuing"} session, ${language}): ` +
            `tools=[${reply.toolsUsed.join(", ")}] descoCalls=${calls}`
        );

        await replySafely(ctx, reply.text);
    } catch (error: any) {
        console.error(`AI failed for ${userId}:`, error?.stack || error?.message || error);

        // The admin gets the real error. Debugging this blind means guessing at
        // which of the API key, model name or request shape was rejected.
        if (roleFor(senderId) === "admin") {
            const detail = String(error?.message || error).slice(0, 600);
            await ctx.reply(
                `<b>🚨 AI request failed</b>\n<blockquote expandable>${escapeHtml(detail)}</blockquote>`,
                { parse_mode: "HTML" }
            );
            return;
        }

        await showScreen(ctx, language === "bn" ? "<b>⚠️ উত্তর দেওয়া যায়নি</b>\nআবার চেষ্টা করুন। মেনু থেকেও তথ্য দেখতে পারেন।" : "<b>⚠️ Couldn’t answer</b>\nPlease try again. You can still use the account menu.", rows);
    }
}
