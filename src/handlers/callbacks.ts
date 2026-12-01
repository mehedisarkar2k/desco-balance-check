import { showStatus } from "../utils/statusCard";
import { handleSetupCallback, showWelcome } from "./setup";
import { handleSettingsCallback, showSettings } from "./settings";
import { balanceAction } from "../utils/balanceActions";
import { cardPage } from "../utils/cardPages";
import { reportAction } from "../utils/reportActions";
import { showHome, showScreen } from "./menu";
import { handleHelp, handleUsage, handleRecharges } from "./commands";
import { handleAiMessage } from "../ai";
import { userLanguage } from "../ai/language";
import { tr } from "../utils/menuText";
import { takePendingConsent } from "../services/ConsentService";
import { handlePrivacyCallback, returnToConsent } from "./privacy";
import { ensureContextConsent } from "../services/ConsentService";
import { Context } from "telegraf";
import { UserService } from "../services/UserService";
import { userSessions } from "./commands";
import { performBalanceCheck, performOverview, performRechargeHistory } from "../utils/balanceChecker";
import { refreshSchedules } from "../scheduler";
import { MAX_OVERVIEW_DAYS } from "../utils/overview";
import { ADMIN_CHAT_ID, bot } from "../bot";
import {
    ANNOUNCE_CONFIRM,
    ANNOUNCE_DISMISS,
    ANNOUNCE_EDIT,
    getPendingVersion,
    sendPendingAnnouncement,
    dismissPendingAnnouncement,
} from "../utils/announcer";
import { ADMIN_REMOVE_PREFIX, userIdOf } from "../services/SupportService";
import { LEAVE_CONFIRM_PREFIX, handleAdminRemove, handleLeaveConfirm } from "./support";
import { startNumberStep } from "./onboarding";
import { showTickets, handleTicketCallback, TICKET_VIEW_PREFIX, TICKET_BALANCE_PREFIX, TICKET_RESOLVE_PREFIX } from "./tickets";
import { handleReplyPicker, REPLY_PICK_PREFIX, handleSupportFeedback, handleSupportReplyButton, SUPPORT_FEEDBACK_PREFIX, SUPPORT_REPLY_PREFIX } from "./supportConversation";

export async function handleCallbackQuery(ctx: Context) {
    await dispatchCallback(ctx, true);
}

async function dispatchCallback(ctx: Context, answer: boolean) {
    const data = ctx.callbackQuery && "data" in ctx.callbackQuery ? ctx.callbackQuery.data : null;
    const userId = userIdOf(ctx);

    if (!userId || !data) return;

    if (answer) await ctx.answerCbQuery();

    if (data.startsWith(REPLY_PICK_PREFIX)) { await handleReplyPicker(ctx, data); return; }

    if (await handlePrivacyCallback(ctx, data)) return;
    if (await handleSetupCallback(ctx, data)) return;
    if (await handleSettingsCallback(ctx, data)) return;
    if (data === "restart_setup") {
        if (!ctx.from || userId !== ctx.from.id) return;
        await UserService.findOrCreate(ctx.from.id, { firstName: ctx.from.first_name, lastName: ctx.from.last_name, username: ctx.from.username });
        userSessions.delete(userId);
        takePendingConsent(userId);
        await showWelcome(ctx);
        return;
    }
    if (data === "return_setup") { await showWelcome(ctx); return; }
    if (data === "home") { userSessions.delete(userId); takePendingConsent(userId); await showHome(ctx); return; }
    if (data === "home_help") { await handleHelp(ctx); return; }
    if (data !== "cancel" && !(await ensureContextConsent(ctx, () => dispatchCallback(ctx, false)))) return;
    if (data.startsWith("tickets_page:")) { await showTickets(ctx, data.split(":")[1]); return; }
    if (data.startsWith("card_page:")) {
        const screen = cardPage(ctx.from!.id, data);
        if (screen) await showScreen(ctx, screen.text, screen.rows);
        else await showScreen(ctx, "<b>↻ Card expired</b>\nOpen the latest ticket.", [[{ text: "‹ Home", callback_data: "home" }]]);
        return;
    }
    if (data.startsWith("report:")) {
        const screen = reportAction(userId, data);
        if (screen) await showScreen(ctx, screen.text, screen.rows);
        else await showScreen(ctx, tr(userLanguage(await UserService.getUser(userId), ctx), "<b>↻ Saved report expired</b>\nOpen a new report from Home.", "<b>↻ রিপোর্টের মেয়াদ শেষ</b>\nহোম থেকে নতুন রিপোর্ট খুলুন।"), [[{ text: "‹ Home", callback_data: "home" }]]);
        return;
    }
    if (data.startsWith("balance_details:") || data.startsWith("balance_back:")) {
        const screen = balanceAction(userId, data);
        if (screen) await showScreen(ctx, screen.text, screen.reply_markup.inline_keyboard);
        else await ctx.reply("This saved card has expired. Check your balance again.");
        return;
    }
    if (data === "home_balance") {
        const user = await UserService.getUser(userId);
        if (user?.accountNo || user?.meterNo) await performBalanceCheck(ctx, { accountNo: user.accountNo, meterNo: user.meterNo });
        else await showWelcome(ctx);
        return;
    }
    if (data === "home_usage") { await handleUsage(ctx); return; }
    if (data === "home_recharges") { await handleRecharges(ctx); return; }
    if (data === "home_plan") {
        const language = userLanguage(await UserService.getUser(userId), ctx);
        await handleAiMessage(ctx, tr(language, "How much should I recharge to last until the end of the month?", "মাসের শেষ পর্যন্ত চালাতে কত রিচার্জ লাগবে?"));
        return;
    }

    if (data.startsWith(SUPPORT_FEEDBACK_PREFIX)) { await handleSupportFeedback(ctx, data); return; }
    if (data.startsWith(SUPPORT_REPLY_PREFIX)) { await handleSupportReplyButton(ctx, data); return; }

    if ([TICKET_VIEW_PREFIX, TICKET_BALANCE_PREFIX, TICKET_RESOLVE_PREFIX].some((prefix) => data.startsWith(prefix))) {
        await handleTicketCallback(ctx, data);
        return;
    }

    if (data === ANNOUNCE_CONFIRM || data === ANNOUNCE_DISMISS || data === ANNOUNCE_EDIT) {
        // Broadcasting reaches every user, so it stays with the admin alone.
        if (ctx.from?.id !== ADMIN_CHAT_ID) {
            await showStatus(ctx, "unavailable");
            return;
        }

        if (data === ANNOUNCE_DISMISS) {
            await showScreen(ctx, dismissPendingAnnouncement(), []);
            return;
        }

        if (data === ANNOUNCE_EDIT) {
            if (!getPendingVersion()) {
                await showScreen(ctx, "<b>📢 No pending announcement</b>\nNothing to send.", []);
                return;
            }
            userSessions.set(userId, { step: "announce_edit" });
            await showScreen(ctx, "<b>✏️ Edit announcement</b>\n<b>What should change?</b>\nTry “make it shorter” or “বাংলায় লিখুন”. /cancel to stop.", [[{ text: "Cancel", callback_data: "cancel" }]]);
            return;
        }

        await showScreen(ctx, "<b>📢 Sending announcement</b>\nDelivery in progress…", []);
        await showScreen(ctx, await sendPendingAnnouncement(bot), []);
        return;
    }

    if (data.startsWith(ADMIN_REMOVE_PREFIX)) {
        await handleAdminRemove(ctx, data);
        return;
    }

    if (data.startsWith(LEAVE_CONFIRM_PREFIX)) {
        await handleLeaveConfirm(ctx, data);
        return;
    }

    if (data === "cancel") {
        if (await returnToConsent(ctx)) return;
        const draft = userSessions.get(userId);
        userSessions.delete(userId);
        if (ctx.from) userSessions.delete(ctx.from.id);
        takePendingConsent(ctx.from?.id ?? userId);
        await UserService.dismissConsentPrompt(ctx.from?.id ?? userId);
        const language = userLanguage(await UserService.getUser(userId), ctx);
        const message = tr(language, "Cancelled. Step closed.", "বাতিল হয়েছে। ধাপ বন্ধ করা হয়েছে।");
        if (!draft?.setup && (draft?.step.startsWith("settings_") || draft?.numberStep === "update_number" || draft?.step === "update_number")) await showSettings(ctx, message);
        else await showHome(ctx, message);
        return;
    }

    if (data === "use_saved") {
        const user = await UserService.getUser(userId);
        if (!user || (!user.accountNo && !user.meterNo)) {
            await showStatus(ctx, "missing");
            return;
        }


        await performBalanceCheck(ctx, {
            accountNo: user.accountNo,
            meterNo: user.meterNo
        });
    } else if (data.startsWith("usage_")) {
        const choice = data.slice("usage_".length);

        if (choice === "custom") {
            userSessions.set(userId, { step: "usage_custom_days" });
            const language = userLanguage(await UserService.getUser(userId), ctx);
            await showScreen(ctx, tr(language, `<b>📅 Custom period</b>\nSend 1–${MAX_OVERVIEW_DAYS} days.`, `<b>📅 সময় বেছে নিন</b>\n১–${MAX_OVERVIEW_DAYS} দিন লিখুন।`), [[{ text: tr(language, "Cancel", "বাতিল"), callback_data: "cancel" }]]);
            return;
        }

        const user = await UserService.getUser(userId);
        if (!user || (!user.accountNo && !user.meterNo)) {
            await showStatus(ctx, "missing");
            return;
        }


        await performOverview(
            ctx,
            { accountNo: user.accountNo, meterNo: user.meterNo },
            Number(choice)
        );
    } else if (data.startsWith("recharges_")) {
        const days = Number(data.slice("recharges_".length));

        const user = await UserService.getUser(userId);
        if (!user || (!user.accountNo && !user.meterNo)) {
            await showStatus(ctx, "missing");
            return;
        }


        await performRechargeHistory(
            ctx,
            { accountNo: user.accountNo, meterNo: user.meterNo },
            days
        );
    } else if (data === "enter_custom") {
        await startNumberStep(ctx, "one_off_number");
    } else if (data === "toggle_subscription") {
        const user = await UserService.getUser(userId);
        if (!user) return;

        const newStatus = !user.isSubscribed;
        await UserService.updateSubscription(userId, newStatus);

        // Refresh notification schedules
        await refreshSchedules();

        const message = newStatus
            ? `✅ Notifications enabled!\n\nYou'll receive balance updates at: ${user.notificationTimes.join(", ")}`
            : "❌ Notifications disabled.";

        await ctx.reply(message);
    }
}
