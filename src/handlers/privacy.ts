import type { Context } from "telegraf";
import { userIdOf } from "../services/SupportService";
import { UserService } from "../services/UserService";
import { deleteSnapshotsFor } from "../descoStore";
import { deleteTicketsFor } from "../services/SupportTicketService";
import { resetSession } from "../ai/session";
import { userLanguage } from "../ai/language";
import { deletionText, privacyLabels } from "../utils/privacyText";
import { userSessions } from "./guidedSession";
import { handleNumberStep, isNumberStep, startNumberStep } from "./onboarding";
import { showScreen, button } from "./menu";
import { takePendingConsent } from "../services/ConsentService";
import { refreshSchedules } from "../scheduler";

/** Privacy actions always apply to the sender, including during admin support. */
export async function handleDelete(ctx: Context): Promise<void> {
    const id = ctx.from?.id;
    if (!id) return;
    const language = userLanguage(await UserService.getUser(id), ctx);
    const labels = privacyLabels(language);
    userSessions.set(id, { step: "delete_confirm" });
    takePendingConsent(id);
    await showScreen(ctx, deletionText(language), [
        [button(labels.keepUpdated, "delete_data_confirm")],
        [button(labels.everything, "delete_everything_confirm")],
        [button(labels.cancel, "cancel")],
    ]);
}

export async function handlePrivacyCallback(ctx: Context, data: string): Promise<boolean> {
    if (!["desco_consent_continue", "delete_data", "delete_data_confirm", "delete_everything_confirm"].includes(data)) return false;
    const id = ctx.from?.id;
    if (!id) return true;
    if (data === "delete_data") { await handleDelete(ctx); return true; }
    const user = await UserService.getUser(id);
    const language = userLanguage(user, ctx);
    const session = userSessions.get(id);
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
        ? (language === "bn" ? "আপনার সব তথ্য মুছে ফেলা হয়েছে। আর কোনো বার্তা পাবেন না।" : "All your data has been deleted. You will receive no more messages.")
        : (language === "bn" ? "আপনার তথ্য মুছে ফেলা হয়েছে। সেবার আপডেট জানাতে শুধু Telegram ID ও প্রথম নাম রাখা হয়েছে। আবার সেটআপ করতে /start পাঠান।" : "Your data has been deleted. Only your Telegram ID and first name remain for service updates. Use /start to set up again."),
        [[button(language === "bn" ? "আবার সেট আপ করুন" : "Set up again", "return_setup")]]);
    return true;
}
