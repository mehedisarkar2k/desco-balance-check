import { ReplyLanguage } from "../ai/language";
import { tr } from "./menuText";
export function settingsPrompt(l: ReplyLanguage, kind: string) {
    if (kind === "times") return tr(l, "<b>When should I send updates?</b>\nDhaka time · select one or more, then Review.", "<b>কখন আপডেট পাঠাব?</b>\nঢাকার সময় · এক বা একাধিক সময় বেছে পর্যালোচনা করুন।");
    if (kind === "alert") return tr(l, "<b>Warn me when…</b>\nChoose a BDT amount or estimated days left, then Review.", "<b>কখন সতর্ক করব?</b>\nটাকার পরিমাণ বা আনুমানিক দিন বেছে পর্যালোচনা করুন।");
    return tr(l, "<b>Choose your language</b>", "<b>আপনার ভাষা বেছে নিন</b>");
}
export function settingsError(l: ReplyLanguage, kind: string) {
    if (kind === "times") return tr(l, "Use HH:MM, 00:00–23:59. Example: 08:00, 16:00", "HH:MM, 00:00–23:59 ব্যবহার করুন। যেমন: 08:00, 16:00");
    if (kind === "days") return tr(l, "Send 0–60 days. 0 disables days warnings.", "০–৬০ দিন পাঠান। ০ দিলে দিনের সতর্কতা বন্ধ হবে।");
    return tr(l, "Send a number of 0 or more. Example: 100", "০ বা তার বেশি একটি সংখ্যা পাঠান। যেমন: 100");
}
