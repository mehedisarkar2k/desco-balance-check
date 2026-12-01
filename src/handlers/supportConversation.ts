import { randomUUID } from "node:crypto";
import { userSessions } from "./guidedSession";
import type { IUser } from "../models/User";
import { showScreen, button } from "./menu";
import { showStatus } from "../utils/statusCard";
import { notifySupportAdmin, registerAdminMessage } from "../utils/supportAdmin";
import { escapeHtml } from "../utils/html";
import { Context, Markup } from "telegraf";
import { ADMIN_CHAT_ID, bot } from "../bot";
import { ISupportTicket, SupportTicket, TicketMessage } from "../models/SupportTicket";
import { UserService } from "../services/UserService";
import { raiseSupportTicket, SUPPORT_THREAD_MS } from "../services/SupportTicketService";
import { answerSupport } from "../ai/supportAgent";
import { detectReplyLanguage, ReplyLanguage } from "../ai/language";
import { escalationNotice } from "../utils/supportText";

export const SUPPORT_REPLY_PREFIX = "support_reply:";
export const SUPPORT_FEEDBACK_PREFIX = "support_feedback:";
const MAX_AI_ATTEMPTS = 2;
const queues = new Map<number, Promise<unknown>>();

export function isSupportAdmin(ctx: Context): boolean {
    return ctx.from?.id === ADMIN_CHAT_ID && ctx.chat?.id === ADMIN_CHAT_ID && ctx.chat.type === "private";
}

function filter(ticket: ISupportTicket) {
    return { telegramId: ticket.telegramId, status: "open", raisedAt: ticket.raisedAt };
}

function activeUntil() { return new Date(Date.now() + SUPPORT_THREAD_MS); }

function storedMessage(role: TicketMessage["role"], text: string): TicketMessage {
    return { role, text: text.replace(/\b\d{6}\b/g, "[6-digit code omitted]").slice(0, 3500) };
}

async function append(ticket: ISupportTicket, role: TicketMessage["role"], text: string) {
    await SupportTicket.updateOne(filter(ticket), {
        $push: { messages: { $each: [storedMessage(role, text)], $slice: -24 } },
    });
}

export function supportFeedbackButtons(ticket: ISupportTicket, language: ReplyLanguage, answered = false) {
    const key = `${ticket.telegramId}:${ticket.raisedAt.getTime()}`;
    return Markup.inlineKeyboard([
        [...(answered ? [Markup.button.callback(language === "bn" ? "✅ সমাধান হয়েছে" : "✅ Solved", `${SUPPORT_FEEDBACK_PREFIX}${key}:resolved`)] : []),
        Markup.button.callback(language === "bn" ? "অ্যাডমিনের সাহায্য" : "Ask the admin", `${SUPPORT_FEEDBACK_PREFIX}${key}:admin`)],
        [Markup.button.callback(language === "bn" ? "‹ হোম" : "‹ Home", "home")],
    ]);
}

export { notifySupportAdmin } from "../utils/supportAdmin";

export async function escalateSupport(ctx: Context, ticket: ISupportTicket, language: ReplyLanguage, summary: string, reason: string, sharedCode?: string) {
    const updated = await SupportTicket.findOneAndUpdate({ ...filter(ticket), ...(ticket.stage ? { stage: ticket.stage } : {}) }, {
        $set: { stage: "admin", escalatedAt: new Date(), activeUntil: activeUntil(), summary, escalationReason: reason },
    }, { new: true });
    if (!updated) return;
    const delivered = await notifySupportAdmin(updated, "🆘 Support needs your help", sharedCode);
    if (delivered) await SupportTicket.updateOne(filter(updated), { $set: { adminNotifiedAt: new Date() } });
    const notice = escalationNotice(language, delivered);
    await ctx.reply(notice, { parse_mode: "HTML" });
    await append(updated, "bot", notice);
}

async function processSupportMessage(ctx: Context, text: string): Promise<boolean> {
    const id = ctx.from?.id;
    if (!id || id === ADMIN_CHAT_ID || ctx.chat?.type !== "private" || ctx.chat.id !== id || text.startsWith("/")) return false;
    const ticket = await SupportTicket.findOne({ telegramId: id, status: "open", activeUntil: { $gt: new Date() } }).lean();
    if (!ticket) return false;
    if (text.length > 3500) {
        await showStatus(ctx, "long");
        return true;
    }
    const messageId = ctx.message?.message_id;
    if (!messageId) return false;
    // A redelivered Telegram update must not make the AI answer or the admin receive it twice.
    const updated = await SupportTicket.findOneAndUpdate({
        ...filter(ticket), $or: [{ lastUserMessageId: { $lt: messageId } }, { lastUserMessageId: { $exists: false } }],
    }, {
        $set: { activeUntil: activeUntil(), lastUserMessageId: messageId, ...(ticket.issue ? {} : { issue: text.slice(0, 1000) }) },
        $push: { messages: { $each: [storedMessage("user", text)], $slice: -24 } },
    }, { new: true });
    if (!updated) return true;
    const user = await UserService.getUser(id);
    const language = detectReplyLanguage(text) ?? user?.language ?? "en";
    if (/^\d{6}$/.test(text.trim()) && text.trim() === user?.supportCode) {
        if (!user.supportCodeExpiresAt || user.supportCodeExpiresAt <= new Date()) {
            await showStatus(ctx, "codeExpired");
            return true;
        }
        await escalateSupport(ctx, updated, language, updated.summary || updated.issue,
            "The user shared their code to authorize account help.", text.trim());
        return true;
    }
    if (updated.stage === "admin") {
        const delivered = await notifySupportAdmin(updated, "💬 New reply on a support ticket");
        await ctx.reply(delivered
            ? (language === "bn" ? "<b>✅ মেসেজ পাঠানো হয়েছে</b>\nআপনার মেসেজ অ্যাডমিনকে পাঠিয়েছি। তিনি এখানেই উত্তর দেবেন।" : "<b>✅ Message sent</b>\nYour message has been sent to the admin. They will reply here.")
            : escalationNotice(language, false), { parse_mode: "HTML" });
        return true;
    }
    if ((updated.aiAttempts ?? 0) >= MAX_AI_ATTEMPTS) {
        await escalateSupport(ctx, updated, language, updated.summary || updated.issue, "The issue remains open after two AI support attempts.");
        return true;
    }
    await ctx.sendChatAction("typing");
    const claimed = await SupportTicket.updateOne({ ...filter(updated), ...(updated.stage ? { stage: updated.stage } : {}) }, {
        $inc: { aiAttempts: 1 }, $set: { stage: "ai" },
    });
    if (!claimed.matchedCount) {
        const current = await SupportTicket.findOne(filter(updated)).lean();
        if (current?.stage === "admin") {
            const delivered = await notifySupportAdmin(current, "💬 New reply on a support ticket");
            await ctx.reply(delivered
                ? (language === "bn" ? "<b>✅ মেসেজ পাঠানো হয়েছে</b>\nআপনার মেসেজ অ্যাডমিনকে পাঠিয়েছি।" : "<b>✅ Message sent</b>\nYour message has been sent to the admin.")
                : escalationNotice(language, false), { parse_mode: "HTML" });
        }
        return true;
    }
    updated.aiAttempts = (updated.aiAttempts ?? 0) + 1;
    updated.stage = "ai";
    // The latest message is passed separately; preserve only the earlier transcript as history.
    const decision = await answerSupport({ ...updated.toObject(), messages: updated.messages.slice(0, -1) }, user, text, language);
    if (decision.action === "escalate") {
        await escalateSupport(ctx, updated, language, decision.summary,
            decision.reason + (decision.toolsUsed?.length ? ` Lookups tried: ${decision.toolsUsed.join(", ")}.` : ""));
        return true;
    }
    const stage = decision.action === "answer" ? "awaiting_feedback" : "awaiting_details";
    const saved = await SupportTicket.updateOne({ ...filter(updated), stage: "ai" }, {
        $set: { stage, summary: decision.summary },
        $push: { messages: { $each: [storedMessage("bot", decision.reply)], $slice: -24 } },
    });
    if (!saved.modifiedCount) return true; // An admin took over or the ticket closed during diagnosis.
    const answered = decision.action === "answer";
    const heading = language === "bn" ? answered ? "💬 সাপোর্টের উত্তর" : "💬 আরেকটু বিস্তারিত" : answered ? "💬 Support answer" : "💬 A little more detail";
    const feedback = answered ? language === "bn" ? "\n\nএতে সমস্যার সমাধান হয়েছে? না হলে বিস্তারিত লিখুন বা অ্যাডমিনের সাহায্য চান।" : "\n\nDid this solve it? If not, add details here or ask the admin." : "";
    await ctx.reply(`<b>${heading}</b>\n${escapeHtml(decision.reply)}${feedback}`, { parse_mode: "HTML", ...supportFeedbackButtons(updated, language, answered) });
    return true;
}

export async function handleSupportConversation(ctx: Context, text: string): Promise<boolean> {
    const id = ctx.from?.id;
    if (!id || id === ADMIN_CHAT_ID) return false;
    const previous = queues.get(id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(() => processSupportMessage(ctx, text));
    queues.set(id, next);
    try { return await next; }
    finally { if (queues.get(id) === next) queues.delete(id); }
}

export async function handleSupportFeedback(ctx: Context, data: string) {
    if (ctx.chat?.type !== "private" || ctx.chat.id !== ctx.from?.id) return;
    const [id, version, action] = data.slice(SUPPORT_FEEDBACK_PREFIX.length).split(":");
    if (!/^\d+$/.test(id) || !/^\d+$/.test(version) || Number(id) !== ctx.from.id) return;
    const ticket = await SupportTicket.findOne({ telegramId: Number(id), status: "open", raisedAt: new Date(Number(version)) }).lean();
    if (!ticket) { await showStatus(ctx, "expired"); return; }
    const user = await UserService.getUser(ticket.telegramId);
    const language = user?.language ?? "en";
    if (action === "resolved") {
        await SupportTicket.updateOne(filter(ticket), { $set: { status: "resolved", resolvedAt: new Date() }, $unset: { activeUntil: 1 } });
        await showScreen(ctx, language === "bn" ? "<b>✅ টিকিট বন্ধ হয়েছে</b>\nআবার সাহায্য লাগলে /support দিন।" : "<b>✅ Ticket closed</b>\nSend /support whenever you need help again.", [[{ text: language === "bn" ? "‹ হোম" : "‹ Home", callback_data: "home" }]]);
    } else if (action === "admin") {
        if (ticket.stage === "admin" && ticket.adminNotifiedAt) {
            await ctx.reply(escalationNotice(language, true), { parse_mode: "HTML" });
            return;
        }
        await escalateSupport(ctx, ticket, language, ticket.summary || ticket.issue, "The customer asked for human help.");
    }
}

export async function pauseSupportConversation(ctx: Context) {
    if (ctx.chat?.type !== "private" || ctx.from?.id === ADMIN_CHAT_ID) return;
    await SupportTicket.updateOne({ telegramId: ctx.from?.id, status: "open" }, { $unset: { activeUntil: 1 } });
}

async function sendAdminReply(ctx: Context, ticket: ISupportTicket, text: string, sourceMessageId?: number) {
    const body = text.trim();
    if (!body || body.length > 3000) { await showScreen(ctx, "<b>⚠️ Check the reply</b>\nWrite a reply between 1 and 3000 characters. Split longer replies into separate messages.", []); return; }
    const messageId = sourceMessageId ?? ctx.message?.message_id;
    if (!messageId) return;
    const claimed = await SupportTicket.updateOne({
        ...filter(ticket), $or: [{ lastAdminMessageId: { $lt: messageId } }, { lastAdminMessageId: { $exists: false } }],
    }, { $set: { stage: "admin", activeUntil: activeUntil(), lastAdminMessageId: messageId } });
    if (!claimed.matchedCount) { await showStatus(ctx, "expired"); return; }
    const user = await UserService.getUser(ticket.telegramId);
    const heading = user?.language === "bn" ? "💬 সাপোর্ট টিম" : "💬 Support team";
    try {
        await bot.telegram.sendMessage(ticket.telegramId, `<b>${heading}</b>\n${escapeHtml(body)}`, { parse_mode: "HTML", ...supportFeedbackButtons(ticket, user?.language ?? "en", true) });
    } catch (error: any) {
        if ((error?.response?.error_code ?? error?.code) === 403) {
            await UserService.markBlocked(ticket.telegramId);
            await showScreen(ctx, "<b>⚠️ Reply not delivered</b>\nThe user blocked the bot or is no longer reachable. They have been marked blocked.", []);
            return;
        }
        await showScreen(ctx, "<b>⚠️ Reply not delivered</b>\nYour reply could not be delivered. The user may have blocked the bot. Nothing was marked as sent.", []);
        return;
    }
    await append(ticket, "admin", body);
    await ctx.reply(`<b>✅ Reply delivered</b>\nReply sent through the bot to ID ${ticket.telegramId}. Their replies will come back here.`, { parse_mode: "HTML" });
}

export const REPLY_PICK_PREFIX = "reply_pick:";
type ReplyContact = Pick<IUser, "telegramId" | "firstName" | "lastName" | "username">;

function reachable(user: IUser | null, id: number): user is IUser {
    return !!user && user.telegramId === id && id !== ADMIN_CHAT_ID && !user.blockedAt && !user.dataDeletedAt;
}

async function replyToUser(ctx: Context, id: number, text: string, messageId?: number) {
    if (!text.trim() || text.trim().length > 3000) {
        await showScreen(ctx, "<b>⚠️ Check the reply</b>\nWrite a reply between 1 and 3000 characters. Split longer replies into separate messages.", []);
        return;
    }
    const user = await UserService.getUser(id);
    if (!reachable(user, id)) {
        await showScreen(ctx, "<b>⚠️ User unavailable</b>\nNo reachable user found. Blocked and deleted users cannot receive replies.", []);
        return;
    }
    const ticket = await SupportTicket.findOne({ telegramId: id, status: "open" }).lean()
        ?? await raiseSupportTicket(id, "Admin started a support conversation.");
    if (ticket) await sendAdminReply(ctx, ticket, text, messageId);
}

async function showReplyPicker(ctx: Context, matches?: ReplyContact[], pendingText?: string) {
    const tickets = await SupportTicket.find({ status: "open" }).sort({ raisedAt: -1 }).select("telegramId").lean();
    const openIds = tickets.map(ticket => ticket.telegramId).filter(id => id !== ADMIN_CHAT_ID);
    let users: ReplyContact[];
    if (matches) {
        users = [...matches.filter(user => openIds.includes(user.telegramId)), ...matches.filter(user => !openIds.includes(user.telegramId))].slice(0, 12);
    } else {
        const open = openIds.length ? await UserService.replyRecipients({ ids: openIds, limit: 12 }) : [];
        const other = open.length < 12 ? await UserService.replyRecipients({ exclude: [ADMIN_CHAT_ID, ...openIds], limit: 12 - open.length }) : [];
        users = [...open, ...other];
    }
    const draftId = randomUUID().slice(0, 8);
    userSessions.set(ADMIN_CHAT_ID, { step: "support_reply_pick", replyDraftId: draftId,
        replyRecipientIds: users.map(user => user.telegramId), pendingText, replyMessageId: ctx.message?.message_id });
    await showScreen(ctx, users.length ? "<b>💬 Reply to a user</b>\nChoose who to reply to." : "<b>💬 No users found</b>\nNo reachable users match that name.", [
        ...users.map(user => [button(Array.from(`${openIds.includes(user.telegramId) ? "🆘 " : ""}${user.firstName || user.telegramId}${user.username ? ` (@${user.username})` : ""}`).slice(0, 60).join(""), `${REPLY_PICK_PREFIX}${draftId}:${user.telegramId}`)]),
        [button("‹ Cancel", `${REPLY_PICK_PREFIX}${draftId}:cancel`)],
    ]);
}

export async function handleReplyPicker(ctx: Context, data: string) {
    if (!isSupportAdmin(ctx)) return;
    const [draftId, target] = data.slice(REPLY_PICK_PREFIX.length).split(":");
    const draft = userSessions.get(ADMIN_CHAT_ID);
    if (!draft || draft.step !== "support_reply_pick" || draft.replyDraftId !== draftId) {
        await showScreen(ctx, "Reply picker expired. Send /reply to start again.", []); return;
    }
    if (target === "cancel") {
        userSessions.delete(ADMIN_CHAT_ID);
        await showScreen(ctx, "Cancelled. Step closed.", []); return;
    }
    const id = Number(target);
    if (!draft.replyRecipientIds?.includes(id)) return;
    const user = await UserService.getUser(id);
    if (!reachable(user, id)) { await showScreen(ctx, "This user is no longer reachable. Send /reply to choose another user.", []); return; }
    if (draft.pendingText) {
        userSessions.delete(ADMIN_CHAT_ID);
        await showScreen(ctx, `💬 Reply to <b>${escapeHtml(user.firstName || String(id))}</b>`, []);
        await replyToUser(ctx, id, draft.pendingText, draft.replyMessageId);
        return;
    }
    userSessions.set(ADMIN_CHAT_ID, { step: "support_reply_message", replyTargetId: id });
    await showScreen(ctx, `💬 Reply to <b>${escapeHtml(user.firstName || String(id))}</b>\nType your message. /cancel to stop.`, []);
}

export async function handleSupportReplyCommand(ctx: Context) {
    if (!isSupportAdmin(ctx)) return;
    userSessions.delete(ADMIN_CHAT_ID);
    const text = ctx.message && "text" in ctx.message ? ctx.message.text : "";
    const input = text.replace(/^\/reply(?:@\w+)?(?:\s+|$)/, "").trim();
    if (!input) { await showReplyPicker(ctx); return; }
    const numeric = /^(\d+)\s+([\s\S]+)$/.exec(input);
    if (numeric && Number.isSafeInteger(Number(numeric[1]))) {
        await replyToUser(ctx, Number(numeric[1]), numeric[2]); return;
    }
    const first = input.split(/\s+/)[0].replace(/^@/, "");
    const candidates = await UserService.replyRecipients({ search: first, exclude: [ADMIN_CHAT_ID], limit: 0 });
    const matched = candidates.flatMap(user => {
        const names = [user.firstName, [user.firstName, user.lastName].filter(Boolean).join(" "), user.username, user.username && `@${user.username}`].filter((name): name is string => !!name);
        const name = names.sort((a, b) => b.length - a.length).find(name => input.toLowerCase().startsWith(name.toLowerCase()) && /\s/.test(input[name.length] ?? ""));
        return name ? [{ user, length: name.length }] : [];
    });
    const longest = Math.max(...matched.map(match => match.length));
    const matches = matched.filter(match => match.length === longest);
    if (matches.length === 1) { await replyToUser(ctx, matches[0].user.telegramId, input.slice(longest).trim()); return; }
    await showReplyPicker(ctx, matches.map(match => match.user), matches.length ? input.slice(longest).trim() : undefined);
}

/** Relay the selected recipient draft or a genuine reply to a stored support message. */
export async function handleAdminSupportReply(ctx: Context, text: string): Promise<boolean> {
    if (!isSupportAdmin(ctx) || text.startsWith("/")) return false;
    const draft = userSessions.get(ADMIN_CHAT_ID);
    if (draft?.step === "support_reply_message" && draft.replyTargetId) {
        if (!text.trim() || text.trim().length > 3000) {
            await showScreen(ctx, "Write a reply between 1 and 3000 characters. /cancel to stop.", []); return true;
        }
        userSessions.delete(ADMIN_CHAT_ID);
        await replyToUser(ctx, draft.replyTargetId, text);
        return true;
    }
    const repliedTo = ctx.message && "reply_to_message" in ctx.message ? ctx.message.reply_to_message?.message_id : undefined;
    if (!repliedTo) return false;
    const ticket = await SupportTicket.findOne({ adminMessageIds: repliedTo }).lean();
    if (!ticket) {
        const reply = ctx.message && "reply_to_message" in ctx.message ? ctx.message.reply_to_message : undefined;
        if (reply && "text" in reply && /Reply to this message to (answer through|send to)|\/reply \d+ your message/.test(reply.text)) {
            await showStatus(ctx, "expired");
            return true;
        }
        return false;
    }
    if (ticket.status !== "open") { await showStatus(ctx, "expired"); return true; }
    await sendAdminReply(ctx, ticket, text);
    return true;
}

export async function handleSupportReplyButton(ctx: Context, data: string) {
    if (!isSupportAdmin(ctx)) return;
    const [id, version] = data.slice(SUPPORT_REPLY_PREFIX.length).split(":");
    if (!/^\d+$/.test(id) || !/^\d+$/.test(version)) return;
    const ticket = await SupportTicket.findOne({ telegramId: Number(id), status: "open", raisedAt: new Date(Number(version)) }).lean();
    if (!ticket) { await showStatus(ctx, "expired"); return; }
    const prompt = await ctx.reply(`<b>💬 Reply through bot</b>\n<b>To user ${id}</b>\nReply to this message to send through the bot. /cancel to stop.`, {
        parse_mode: "HTML",
        reply_markup: { force_reply: true, selective: true },
    });
    await registerAdminMessage(ticket, prompt.message_id);
}
