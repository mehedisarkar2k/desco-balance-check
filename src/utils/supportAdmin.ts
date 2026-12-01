import { Markup } from "telegraf";
import { ADMIN_CHAT_ID, bot } from "../bot";
import { ISupportTicket, SupportTicket } from "../models/SupportTicket";
import { UserService } from "../services/UserService";
import { escapeHtml } from "./html";
const SUPPORT_REPLY_PREFIX = "support_reply:";
function filter(ticket: ISupportTicket) { return { telegramId: ticket.telegramId, status: "open", raisedAt: ticket.raisedAt }; }
export async function registerAdminMessage(ticket: ISupportTicket, messageId: number) {
    await SupportTicket.updateOne(filter(ticket), {
        $push: { adminMessageIds: { $each: [messageId], $slice: -40 } },
    });
}

/** Delivery goes to the admin's private chat; replies are matched using stored Telegram message IDs. */
export async function notifySupportAdmin(ticket: ISupportTicket, heading: string, sharedCode?: string): Promise<boolean> {
    const user = await UserService.getUser(ticket.telegramId);
    const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ") || "User";
    const conversation = ticket.messages.slice(-4).map((m) => `${m.role}: ${m.text.slice(0, 550)}`).join("\n\n");
    const text = `<b>${escapeHtml(heading)}</b>\n<b>${escapeHtml(name)} · ${ticket.telegramId}</b>\n` +
        `${escapeHtml((ticket.summary || ticket.issue || "Details requested").slice(0, 700))}\nAI attempts: ${ticket.aiAttempts ?? 0} · Read-only review\n` +
        `<blockquote expandable>${escapeHtml(ticket.escalationReason ?? "")}\n${escapeHtml(conversation)}\n` +
        (sharedCode ? `The user explicitly shared their support code: /actas ${sharedCode}\n` : "") +
        `Reply to this message to answer through the bot, or use /reply ${ticket.telegramId} your message.\n/ticket ${ticket.telegramId}</blockquote>`;
    try {
        const message = await bot.telegram.sendMessage(ADMIN_CHAT_ID, text, { parse_mode: "HTML", ...Markup.inlineKeyboard([
            [Markup.button.callback("💬 Reply through bot", `${SUPPORT_REPLY_PREFIX}${ticket.telegramId}:${ticket.raisedAt.getTime()}`)],
        ]) });
        try { await registerAdminMessage(ticket, message.message_id); }
        catch { console.error("Could not save the support reply mapping; /reply is still available."); }
        return true;
    } catch {
        console.error(`Support notification failed for ticket ${ticket.telegramId}`);
        return false;
    }
}

