import type { ReplyLanguage } from "../ai/language";

export function privacyLabels(language: ReplyLanguage) {
    return language === "bn"
        ? { continue: "চালিয়ে যান", delete: "আমার তথ্য মুছুন", cancel: "বাতিল", yes: "হ্যাঁ, মুছুন", keepUpdated: "মুছুন, সেবার আপডেট দিন", everything: "সব তথ্য মুছুন" }
        : { continue: "Continue", delete: "Delete my data", cancel: "Cancel", yes: "Yes, delete", keepUpdated: "Delete, keep me updated", everything: "Delete everything" };
}

export function consentMessage(language: ReplyLanguage, setup = false) {
    const labels = privacyLabels(language);
    return {
        text: language === "bn"
            ? "<b>ব্যালেন্স পড়ার অনুমতি</b>\n\nব্যালেন্স পড়তে বট আপনার অ্যাকাউন্ট নম্বরটি নিজের DESCO পোর্টাল প্রোফাইলে সাময়িকভাবে যুক্ত করে এবং প্রায় এক মিনিট পরে সরিয়ে দেয়। এটি কখনো মালিকের নাম, ঠিকানা বা রিচার্জ টোকেন পড়ে বা সংরক্ষণ করে না।"
            : "<b>Before I read your balance</b>\n\nTo read your balance, the bot briefly links your account number to its DESCO portal profile and unlinks it about a minute later. It never reads or stores the owner's name, address or recharge tokens.",
        extra: { parse_mode: "HTML" as const, reply_markup: { inline_keyboard: [
            [{ text: labels.continue, callback_data: "desco_consent_continue" }],
            [{ text: labels.cancel, callback_data: "cancel" }],
        ] } },
    };
}

export function deletionText(language: ReplyLanguage): string {
    return language === "bn"
        ? "<b>আপনার তথ্য মুছবেন?</b>\nঅ্যাকাউন্ট ও মিটার নম্বর, সংরক্ষিত রিডিং, সময়সূচি, সতর্কতার সীমা, AI চ্যাট ইতিহাস এবং সাপোর্ট টিকিট মুছে যাবে।\n\nসেবার আপডেটের জন্য শুধু Telegram ID ও প্রথম নাম রাখতে পারেন, অথবা সব তথ্য মুছতে পারেন। DESCO-র নিজস্ব রেকর্ড মুছবে না।"
        : "<b>Delete my data?</b>\nRemove account and meter numbers, saved readings, schedule, threshold, AI chat history and support tickets.\n\nKeep only your Telegram ID and first name for service updates, or delete everything to receive no more messages. This does not delete DESCO’s own records.";
}
