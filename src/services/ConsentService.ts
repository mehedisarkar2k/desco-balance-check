import type { Context } from "telegraf";
import type { IUser } from "../models/User";
import { ADMIN_CHAT_ID } from "../bot";
import { UserService } from "./UserService";
import { userIdOf } from "./SupportService";
import { detectReplyLanguage, userLanguage } from "../ai/language";
import { userSessions } from "../handlers/guidedSession";
import { consentMessage } from "../utils/privacyText";

export function needsDescoConsent(user: Pick<IUser, "telegramId" | "accountNo" | "meterNo" | "descoConsentAt">): boolean {
    const adminAccount = process.env.DESCO_ACCOUNT_NO ?? process.env.ACCOUNT_NO;
    const exempt = user.telegramId === ADMIN_CHAT_ID && Boolean(adminAccount) && user.accountNo === adminAccount;
    return Boolean(user.accountNo || user.meterNo) && !user.descoConsentAt && !exempt;
}

const pending = new Map<number, { at: number; resume: () => Promise<void> }>();
export function takePendingConsent(id: number): (() => Promise<void>) | undefined {
    const entry = pending.get(id);
    pending.delete(id);
    return entry && Date.now() - entry.at < 10 * 60 * 1000 ? entry.resume : undefined;
}

/** Returns false after showing consent, before any account lookup can run. */
export async function ensureContextConsent(ctx: Context, resume?: () => Promise<void>): Promise<boolean> {
    const id = userIdOf(ctx);
    const user = id ? await UserService.getUser(id) : null;
    if (!user || !needsDescoConsent(user)) return true;
    if (resume) {
        pending.set(user.telegramId, { at: Date.now(), resume });
        userSessions.set(user.telegramId, { step: "desco_consent" });
    }
    const text = ctx.message && "text" in ctx.message ? ctx.message.text : "";
    const language = (!text.startsWith("/") && detectReplyLanguage(text)) || userLanguage(user, ctx);
    await UserService.updateLanguage(user.telegramId, language);
    await UserService.claimConsentPrompt(user.telegramId);
    const prompt = consentMessage(language);
    await ctx.reply(prompt.text, prompt.extra);
    return false;
}
