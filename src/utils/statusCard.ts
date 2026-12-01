import type { Context } from "telegraf";
import { userLanguage } from "../ai/language";
import { UserService } from "../services/UserService";
import { userIdOf } from "../services/SupportService";
import { showScreen } from "../handlers/menu";

const states = {
    missing: ["🔢 DESCO number needed", "Send an account or meter number. One number is enough. Use /start to set up.", "🔢 DESCO নম্বর প্রয়োজন", "অ্যাকাউন্ট বা মিটার নম্বর দিন। একটি নম্বরই যথেষ্ট। সেটআপ করতে /start দিন।"],
    private: ["💬 Private support", "Open this bot in a private chat, then send /support.", "💬 ব্যক্তিগত সাপোর্ট", "বটের ব্যক্তিগত চ্যাটে এসে /support দিন।"],
    expired: ["↻ This action has expired", "The ticket or account has closed or changed. Open the latest screen.", "↻ এই ধাপের মেয়াদ শেষ", "টিকিট বা অ্যাকাউন্ট বন্ধ হয়েছে বা বদলেছে। সর্বশেষ স্ক্রিন খুলুন।"],
    code: ["⚠️ Check the code", "A support code is 6 digits.", "⚠️ কোডটি দেখুন", "সাপোর্ট কোড ৬ সংখ্যার।"],
    badCode: ["⚠️ Support code unavailable", "That code is wrong, already used or expired. Ask them to send /support for a new one.", "⚠️ সাপোর্ট কোড ব্যবহার করা যাচ্ছে না", "কোড ভুল, ব্যবহৃত বা মেয়াদোত্তীর্ণ। নতুন কোডের জন্য /support দিতে বলুন।"],
    long: ["⚠️ Message too long", "Please send the details in shorter messages (up to 3500 characters each).", "⚠️ মেসেজ বেশি বড়", "বিস্তারিত ছোট মেসেজে পাঠান (প্রতিটি সর্বোচ্চ ৩৫০০ অক্ষর)।"],
    codeExpired: ["⌛ Support code expired", "Send /support for a new code. Your previous code can no longer be used.", "⌛ সাপোর্ট কোডের মেয়াদ শেষ", "নতুন কোডের জন্য /support দিন। আগের কোডটি আর ব্যবহার করা যাবে না।"],
    unavailable: ["🔒 Admin action", "This option is unavailable. Return to your home menu.", "🔒 অ্যাডমিনের কাজ", "এই অপশনটি ব্যবহার করা যাচ্ছে না। হোম মেনুতে ফিরুন।"],
} as const;
export async function showStatus(ctx: Context, state: keyof typeof states) {
    const language = userLanguage(await UserService.getUser(userIdOf(ctx)!), ctx);
    const [enTitle, enBody, bnTitle, bnBody] = states[state];
    await showScreen(ctx, language === "bn" ? `<b>${bnTitle}</b>\n${bnBody}` : `<b>${enTitle}</b>\n${enBody}`,
        [[{ text: language === "bn" ? "‹ হোম" : "‹ Home", callback_data: "home" }]]);
}
