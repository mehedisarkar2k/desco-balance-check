import type { Context } from "telegraf";
import { userIdOf } from "../services/SupportService";
import { UserService } from "../services/UserService";
import { deleteSnapshotsFor } from "../descoStore";
import { deleteTicketsFor } from "../services/SupportTicketService";
import { resetSession } from "../ai/session";
import { userLanguage } from "../ai/language";
import { consentMessage, deletionText, privacyLabels } from "../utils/privacyText";
import { userSessions } from "./guidedSession";
import { handleNumberStep, isNumberStep, startNumberStep } from "./onboarding";
import { showScreen, button } from "./menu";
import { takePendingConsent } from "../services/ConsentService";
import { buildV3Notice, RELEASE_CONTINUE, RELEASE_STOP_UPDATES } from "../utils/releaseNotice";
import { performBalanceCheck } from "../utils/balanceChecker";
import { refreshSchedules } from "../scheduler";

/** Privacy actions always apply to the sender, including during admin support. */
export async function handleDelete(ctx: Context): Promise<void> {
    const id = ctx.from?.id;
    if (!id) return;
    const user = await UserService.getUser(id);
    const language = userLanguage(user, ctx);
    const labels = privacyLabels(language);
    const message = ctx.callbackQuery && "message" in ctx.callbackQuery ? ctx.callbackQuery.message : undefined;
    const callbacks = message && "reply_markup" in message
        ? message.reply_markup?.inline_keyboard.flat().map(b => "callback_data" in b ? b.callback_data : "") : [];
    const returnConsent = callbacks?.includes(RELEASE_CONTINUE) ? "notice"
        : callbacks?.includes("desco_consent_continue") || userSessions.get(id)?.step === "desco_consent" ? "consent"
        : undefined;
    userSessions.set(id, { step: "delete_confirm", returnConsent });
    takePendingConsent(id);
    await showScreen(ctx, deletionText(language), [
        [button(labels.keepUpdated, "delete_data_confirm")],
        [button(labels.everything, "delete_everything_confirm")],
        [button(labels.cancel, "cancel")],
    ]);
}

/** Return from a deletion opened on a consent prompt without granting consent. */
export async function returnToConsent(ctx: Context): Promise<boolean> {
    const id = ctx.from?.id;
    const draft = id ? userSessions.get(id) : undefined;
    if (!id || draft?.step !== "delete_confirm" || !draft.returnConsent) return false;
    const user = await UserService.getUser(id);
    if (!user || user.dataDeletedAt || (!user.accountNo && !user.meterNo)) return false;
    userSessions.delete(id);
    const notice = buildV3Notice(user);
    const text = draft.returnConsent === "notice" ? notice.text : consentMessage(userLanguage(user, ctx)).text;
    const bn = userLanguage(user, ctx) === "bn";
    await showScreen(ctx, text, [[button(bn ? "✅ চালিয়ে যান" : "✅ Continue", RELEASE_CONTINUE),
        button(bn ? "🗑 তথ্য মুছুন" : "🗑 Delete my data", "delete_data")]]);
    return true;
}

export async function handlePrivacyCallback(ctx: Context, data: string): Promise<boolean> {
    if (!["desco_consent_continue", "delete_data", "delete_data_confirm", "delete_everything_confirm", RELEASE_CONTINUE, RELEASE_STOP_UPDATES].includes(data)) return false;
    const id = ctx.from?.id;
    if (!id) return true;
    if (data === "delete_data") { await handleDelete(ctx); return true; }
    const user = await UserService.getUser(id);
    const language = userLanguage(user, ctx);
    const session = userSessions.get(id);
    if (data === RELEASE_STOP_UPDATES) {
        // An old notice must never delete a subsequently configured account.
        if (!user?.dataDeletedAt || user.accountNo || user.meterNo || userIdOf(ctx) !== id) return true;
        await UserService.deleteUser(id);
        takePendingConsent(id);
        resetSession(id);
        userSessions.delete(id);
        await showScreen(ctx, language === "bn" ? "আপডেট বন্ধ করা হয়েছে। আপনার সব তথ্য মুছে ফেলা হয়েছে।" : "Updates stopped. All your data has been deleted.", []);
        return true;
    }
    if (data === RELEASE_CONTINUE) {
        // This notice is itself the consent prompt, including after a restart.
        if (!user || user.dataDeletedAt || (!user.accountNo && !user.meterNo) || userIdOf(ctx) !== id || session?.step === "delete_confirm") return true;
        await UserService.acceptDescoConsent(id);
        userSessions.delete(id);
        takePendingConsent(id);
        await showScreen(ctx, language === "bn"
            ? "✅ <b>সব প্রস্তুত।</b> আজকের ব্যালেন্স নিচে।"
            : "✅ <b>You're all set.</b> Here is your balance today.", []);
        await performBalanceCheck(ctx, { accountNo: user.accountNo, meterNo: user.meterNo }, true);
        return true;
    }
    if (data === "desco_consent_continue") {
        if (userIdOf(ctx) !== id) {
            await ctx.reply("The account owner needs to give consent in their own chat.");
            return true;
        }
        // A delete confirmation must not be replaced by an old consent button.
        if (session?.step === "delete_confirm" || (user?.dataDeletedAt && session?.step !== "desco_consent")) return true;
        if (session?.step !== "desco_consent" && !(!session && user?.consentAskedAt && !user.dataDeletedAt)) return true;
        await UserService.acceptDescoConsent(id);
        userSessions.delete(id);
        if (session?.step === "desco_consent" && session.number && session.numberStep && isNumberStep(session.numberStep)) {
            userSessions.set(id, { ...session, step: session.numberStep, consented: true });
            await handleNumberStep(ctx, session.numberStep, session.number);
        } else if (session?.numberStep && isNumberStep(session.numberStep)) {
            userSessions.set(id, { ...session, step: session.numberStep, consented: true });
            await startNumberStep(ctx, session.numberStep);
        } else {
            const resume = takePendingConsent(id);
            if (resume) await resume();
            else await ctx.reply(language === "bn" ? "সম্মতি সংরক্ষিত হয়েছে। অনুরোধটি আবার পাঠান।" : "Consent saved. Please repeat your request.");
        }
        return true;
    }
    if (session?.step !== "delete_confirm") return true;
    // Clear settings first so new scheduled work cannot start reading the account.
    await UserService.updateSubscription(id, false);
    await UserService.updateHourlyNotification(id, false);
    if (user?.accountNo || user?.meterNo) await deleteSnapshotsFor(user.accountNo, user.meterNo);
    await deleteTicketsFor(id);
    if (data === "delete_everything_confirm") await UserService.deleteUser(id);
    else await UserService.clearPersonalData(id);
    takePendingConsent(id);
    resetSession(id);
    userSessions.delete(id);
    await refreshSchedules();
    await showScreen(ctx, data === "delete_everything_confirm"
        ? (language === "bn" ? "আপনার সব তথ্য মুছে ফেলা হয়েছে।" : "All your data has been deleted.")
        : (language === "bn" ? "আপনার তথ্য মুছে ফেলা হয়েছে। সেবার আপডেট জানাতে শুধু Telegram ID ও প্রথম নাম রাখা হয়েছে।" : "Your data has been deleted. Only your Telegram ID and first name remain for service updates."),
        [[data === "delete_everything_confirm"
            ? button(language === "bn" ? "⚙️ আবার শুরু করুন" : "⚙️ Start again", "restart_setup")
            : button(language === "bn" ? "🔄 আবার সেটআপ" : "🔄 Set up again", "return_setup")]]);
    return true;
}
