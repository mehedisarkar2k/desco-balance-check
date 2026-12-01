import type { ReplyLanguage } from "../ai/language";

export function supportIntake(language: ReplyLanguage): string {
    return language === "bn"
        ? "<b>💬 সাপোর্ট</b>\n<b>কী সমস্যা হচ্ছে বলুন</b>\nবাংলা, English বা Banglish-এ এখানেই লিখুন। AI আগে সাহায্যের চেষ্টা করবে; অ্যাডমিন এই চ্যাট দেখতে পারবেন।\nসাধারণ চ্যাটে ফিরতে /cancel দিন।"
        : "<b>💬 Support</b>\n<b>Tell us what went wrong</b>\nWrite here in English, বাংলা or Banglish. AI helps first; the admin can review this chat.\nUse /cancel to return to normal chat.";
}

export function isLateInDhaka(now = new Date()): boolean {
    const hour = Number(new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Dhaka", hour: "2-digit", hourCycle: "h23",
    }).format(now));
    return hour >= 23 || hour < 7;
}

export function escalationNotice(language: ReplyLanguage, delivered: boolean, now = new Date()): string {
    const bn = language === "bn";
    if (!delivered) return bn
        ? "<b>💬 টিকিট সংরক্ষিত</b>\nআপনার সমস্যার বিস্তারিত টিকিটে সংরক্ষণ করেছি, তবে অ্যাডমিনকে নোটিফিকেশন পাঠানো যায়নি। টিকিটটি তাঁর সাপোর্ট তালিকায় আছে। এখানেই আরও তথ্য লিখতে পারেন।"
        : "<b>💬 Ticket saved</b>\nYour details are saved in the support ticket, but the admin notification could not be delivered. The ticket is in their support queue. You can add more details here.";
    const base = bn
        ? "<b>🙋 অ্যাডমিনকে পাঠানো হয়েছে</b>\nআপনার সমস্যার বিস্তারিত অ্যাডমিনকে পাঠিয়েছি। তিনি এখানেই বটের মাধ্যমে উত্তর দেবেন।"
        : "<b>🙋 Sent to the admin</b>\nI've sent your ticket and the details to the admin. They will reply here through the bot.";
    return base + (isLateInDhaka(now)
        ? (bn ? " এখন ঢাকায় গভীর রাত, তাই উত্তর পেতে কিছুটা দেরি হতে পারে।" : " It is late at night in Dhaka, so a reply may take a little longer.")
        : (bn ? " যত দ্রুত সম্ভব দেখে জানাবেন।" : " They will review it as soon as they can."));
}
