import { escapeHtml } from "../utils/html";
import { showStatus } from "../utils/statusCard";
import { handleSettingsInput } from "./settings";
import { Context } from "telegraf";
import { UserService } from "../services/UserService";
import { userSessions } from "./commands";
import { performOverview } from "../utils/balanceChecker";
import { MIN_OVERVIEW_DAYS, MAX_OVERVIEW_DAYS } from "../utils/overview";
import { handleAiMessage } from "../ai";
import { handleNumberStep, isNumberStep } from "./onboarding";
import { userIdOf } from "../services/SupportService";
import { ADMIN_CHAT_ID, bot } from "../bot";
import { getPendingText, sendAnnouncementPreview, setPendingText } from "../utils/announcer";
import { rewriteAnnouncement } from "../ai/announcementEditor";
import { handleAdminSupportReply, handleSupportConversation } from "./supportConversation";

export async function handleTextMessage(ctx: Context) {
    const userId = userIdOf(ctx);
    const text = ctx.message && "text" in ctx.message ? ctx.message.text : null;

    if (!userId || !text) return;

    if (await handleSettingsInput(ctx, text)) return;

    if (await handleAdminSupportReply(ctx, text)) return;

    const session = userSessions.get(userId);

    // No guided flow in progress, so treat it as a question for the assistant.
    // Setup and update flows keep priority: a bare number mid-flow is an answer
    // to the question just asked, not a new request.
    if (!session) {
        if (await handleSupportConversation(ctx, text)) return;
        await handleAiMessage(ctx, text);
        return;
    }

    // Setup, update and one-off balance: one number is asked for and checked
    // with DESCO by the onboarding flow.
    if (isNumberStep(session.step)) {
        await handleNumberStep(ctx, session.step, text);
        return;
    }

    if (session.step === "announce_edit") {
        if (ctx.from?.id !== ADMIN_CHAT_ID) {
            userSessions.delete(userId);
            return;
        }
        const current = getPendingText();
        userSessions.delete(userId);
        if (!current) {
            await ctx.reply("<b>📢 No pending announcement</b>\nNothing to send.", { parse_mode: "HTML" });
            return;
        }
        const progress = await ctx.reply("<b>⏳ Rewriting</b>\nPreparing a new preview…", { parse_mode: "HTML" });
        try {
            const rewritten = await rewriteAnnouncement(current, text);
            setPendingText(rewritten);
            await sendAnnouncementPreview(bot, progress.message_id);
        } catch (error: any) {
            await ctx.reply(`<b>⚠️ Rewrite failed</b>\nYour previous draft is still available. Please try again.\n<blockquote expandable>${escapeHtml(String(error?.message || error).split("\n")[0])}</blockquote>`, { parse_mode: "HTML" });
        }
        return;
    }

    // Usage overview flow
    if (session.step === "usage_custom_days") {
        const days = parseInt(text);

        if (isNaN(days) || days < MIN_OVERVIEW_DAYS || days > MAX_OVERVIEW_DAYS) {
            await ctx.reply(
                `❌ Please enter a number of days between ${MIN_OVERVIEW_DAYS} and ${MAX_OVERVIEW_DAYS} (e.g., 10), or /cancel to stop.`
            );
            return;
        }

        const user = await UserService.getUser(userId);
        if (!user || (!user.accountNo && !user.meterNo)) {
            await showStatus(ctx, "missing");
            userSessions.delete(userId);
            return;
        }

        userSessions.delete(userId);

        await performOverview(ctx, { accountNo: user.accountNo, meterNo: user.meterNo }, days);
    }
}
