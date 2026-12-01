import { consentMessage } from "../utils/privacyText";
import { menuLabels } from "../utils/menuText";
import { askNumberText } from "../utils/onboardingText";

export const formText = {
    en: {
        title: "Set up account", number: "Account or meter number",
        hint: "Account: exactly 8 digits. Meter: longer. Either one is enough.",
        times: "Daily reminder times · Dhaka", add: "+ Add time", timeLabel: "Choose a reminder time",
        offHint: "None selected = daily updates off. Choose up to 6 times.",
        threshold: "Low-balance warning", currency: "BDT", days: "Or when days left reaches",
        three: "3 days", five: "5 days", off: "Off", language: "Language", agree: "I consent",
        consent: consentMessage("en").text.replace(/<[^>]*>/g, ""), save: "Save", cancel: menuLabels("en").cancel,
        note: "Save verifies with DESCO before storing. Cancel closes the form and discards changes.",
        blank: "Enter your account or meter number.", digits: "Please use digits only. No letters or recharge tokens.",
        length: askNumberText("en").replace(/<[^>]*>/g, "").split("\n\n")[1],
        checking: "Checking your number with DESCO…", loading: "Loading your settings…",
        not_found: "Number not found\nCheck the number and try again. Your form choices are still here; nothing saved.",
        unreachable: "DESCO is not answering\nTry again in a few minutes. Your form choices are still here; nothing saved.",
        busy: "A save is already in progress. Please wait and try again.",
        consent_required: "Please consent before saving.", invalid: "Check your form choices and try again.",
        unauthorized: "Open this form from the bot in Telegram to continue.",
        internal: "Could not complete the request. Please try again.", max: "Choose up to 6 reminder times.",
    },
    bn: {
        title: "অ্যাকাউন্ট সেট আপ করুন", number: "অ্যাকাউন্ট বা মিটার নম্বর",
        hint: "অ্যাকাউন্ট: ঠিক ৮ সংখ্যা। মিটার: ৯–১৪ সংখ্যা। যেকোনো একটি হলেই চলবে।",
        times: "প্রতিদিন রিমাইন্ডারের সময় · ঢাকা", add: "+ সময় যোগ করুন", timeLabel: "রিমাইন্ডারের সময় বেছে নিন",
        offHint: "কোনো সময় বাছাই না করলে দৈনিক আপডেট বন্ধ। সর্বোচ্চ ৬টি সময় বেছে নিন।",
        threshold: "কম ব্যালেন্সের সতর্কতা", currency: "টাকা", days: "অথবা যত দিন বাকি থাকলে",
        three: "৩ দিন", five: "৫ দিন", off: "বন্ধ", language: menuLabels("bn").language, agree: "আমি সম্মতি দিচ্ছি",
        consent: consentMessage("bn").text.replace(/<[^>]*>/g, ""), save: "সেভ করুন", cancel: menuLabels("bn").cancel,
        note: "সেভ করার আগে DESCO-তে যাচাই করা হবে। বাতিল করলে ফর্ম বন্ধ হবে এবং পরিবর্তন সেভ হবে না।",
        blank: "আপনার অ্যাকাউন্ট বা মিটার নম্বর দিন।", digits: "শুধু সংখ্যা ব্যবহার করুন। অক্ষর বা রিচার্জ টোকেন পাঠাবেন না।",
        length: askNumberText("bn").replace(/<[^>]*>/g, "").split("\n\n")[1],
        checking: "DESCO-তে নম্বর মিলিয়ে দেখছি…", loading: "আপনার সেটিংস আনা হচ্ছে…",
        not_found: "নম্বর পাওয়া যায়নি\nনম্বর মিলিয়ে আবার চেষ্টা করুন। আপনার ফর্মের সব পছন্দ এখানেই আছে; কিছু সেভ হয়নি।",
        unreachable: "DESCO সাড়া দিচ্ছে না\nকয়েক মিনিট পরে আবার চেষ্টা করুন। আপনার ফর্মের সব পছন্দ এখানেই আছে; কিছু সেভ হয়নি।",
        busy: "সেভ করা চলছে। একটু অপেক্ষা করে আবার চেষ্টা করুন।",
        consent_required: "সেভ করার আগে সম্মতি দিন।", invalid: "ফর্মের পছন্দগুলো মিলিয়ে আবার চেষ্টা করুন।",
        unauthorized: "এগিয়ে যেতে Telegram-এ বট থেকে এই ফর্ম খুলুন।",
        internal: "অনুরোধ সম্পন্ন করা যায়নি। আবার চেষ্টা করুন।", max: "সর্বোচ্চ ৬টি রিমাইন্ডারের সময় বেছে নিন।",
    },
};
