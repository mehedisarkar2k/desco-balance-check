import type { IUser } from "../models/User";
import { userLanguage } from "../ai/language";
import { needsDescoConsent } from "../services/ConsentService";

export type ReleaseUser = Pick<IUser, "telegramId" | "accountNo" | "meterNo" | "descoConsentAt" | "dataDeletedAt" | "language" | "threshold" | "thresholdDays">;
export type ReleaseUserType = "consent" | "new" | "deleted" | "ready";
export interface ReleaseMessage {
    text: string;
    sendBalance?: boolean;
    reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] };
}

export function releaseUserType(user: ReleaseUser): ReleaseUserType {
    if (user.dataDeletedAt) return "deleted";
    if (!user.accountNo && !user.meterNo) return "new";
    return needsDescoConsent(user) ? "consent" : "ready";
}

export type UserStatus = "blocked" | "deleted" | "new" | "consent" | "active";

/** Shared admin status; release audiences remain the source of setup/consent rules. */
export function userStatus(user: ReleaseUser & { blockedAt?: Date }): UserStatus {
    if (user.blockedAt) return "blocked";
    const type = releaseUserType(user);
    return type === "ready" ? "active" : type;
}

export const RELEASE_CONTINUE = "release_consent_continue";
export const RELEASE_SETUP = "release_setup";
export const RELEASE_NUMBER_HELP = "release_number_help";
export const RELEASE_STOP_UPDATES = "release_stop_updates";

export function buildV3Notice(user: ReleaseUser): ReleaseMessage {
    const bn = userLanguage(user, {}) === "bn";
    const type = releaseUserType(user);
    const button = (en: string, bangla: string, callback_data: string) => ({ text: bn ? bangla : en, callback_data });
    const lines = {
        consent: bn ? "<b>চালু করতে এক ট্যাপ।</b> বট শুধু ব্যালেন্স পড়ার সময় আপনার অ্যাকাউন্ট যুক্ত করে, আপনার নাম বা ঠিকানা কখনো দেখে না।" : "<b>One tap to turn it back on.</b> The bot links your account only while reading it and never sees your name or address.",
        new: bn ? "<b>এক মিনিটে সেটআপ।</b> শুধু আপনার অ্যাকাউন্ট বা মিটার নম্বর লাগবে।" : "<b>Set up in under a minute.</b> All it needs is your account or meter number.",
        deleted: bn ? "আপনার অনুরোধে তথ্য মুছে ফেলা হয়েছে। <b>যেকোনো সময় ফিরে আসুন</b>, শুধু অ্যাকাউন্ট নম্বর দিয়ে।" : "Your data was deleted as you asked. <b>Come back any time</b> with just your account number.",
        ready: bn ? "সব প্রস্তুত। আপনার সর্বশেষ ব্যালেন্স নিচে।" : "Everything is ready. Your latest balance is below.",
    };
    const rows = {
        consent: [[button("✅ Continue", "✅ চালিয়ে যান", RELEASE_CONTINUE), button("🗑 Delete my data", "🗑 তথ্য মুছুন", "delete_data")]],
        new: [[button("⚙️ Set up account", "⚙️ অ্যাকাউন্ট সেটআপ", RELEASE_SETUP)], [button("❓ Where do I find my number?", "❓ নম্বর কোথায় পাব?", RELEASE_NUMBER_HELP)]],
        deleted: [[button("🔄 Set up again", "🔄 আবার সেটআপ", "return_setup"), button("🔕 Stop updates", "🔕 আপডেট বন্ধ", RELEASE_STOP_UPDATES)]],
        ready: [[button("🏠 Home", "🏠 হোম", "home"), button("🔋 Balance", "🔋 ব্যালেন্স", "home_balance")]],
    };
    const features = bn ? [
        "🏠 এক ট্যাপের হোম মেনু", "🔋 আগে দিন বাকি, সাথে রিডিং ও রিচার্জের সময়", "⚡ ডেসকো যোগ করার আগেই আজকের রিচার্জ দেখায়", "📏 ব্যবহারহীন দিন বাদ দিয়ে অনুমান", "⚙️ সেটিংস ও তথ্য মোছা এক জায়গায়",
    ] : [
        "🏠 Home menu with one-tap buttons", "🔋 Days left first, with reading and recharge times", "⚡ Today's recharge shown before DESCO adds it", "📏 Estimates skip days with no use", "⚙️ Settings and Delete my data in one place",
    ];
    return {
        text: [
            bn ? "<b>🔋 ডেসকো বট আবার চালু</b>" : "<b>🔋 DESCO Bot is back</b>",
            bn ? "ডেসকো তাদের সিস্টেম বদলেছে, তাই বটটি কিছুদিন বন্ধ ছিল। এখন আবার চালু, আরও পরিষ্কার রূপে।" : "DESCO changed its system, so the bot paused for a while. It works again, with a cleaner look.",
            "", lines[type], "",
            `<blockquote expandable><b>${bn ? "নতুন কী" : "What's new"}</b>\n${features.join("\n")}</blockquote>`,
            `By Thirteen Labs Studio · <a href="https://www.mehedisarkar.com/contact">${bn ? "যোগাযোগ করুন" : "Say hello"}</a>`,
        ].join("\n"),
        reply_markup: { inline_keyboard: rows[type] },
        sendBalance: type === "ready",
    };
}
