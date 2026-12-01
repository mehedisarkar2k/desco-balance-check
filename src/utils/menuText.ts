import type { ReplyLanguage } from "../ai/language";
export const tr = (language: ReplyLanguage, en: string, bn: string) => language === "bn" ? bn : en;
export function menuLabels(language: ReplyLanguage) {
    const t = (en: string, bn: string) => tr(language, en, bn);
    return {
        home: t("Home", "হোম"), settings: t("Settings", "সেটিংস"), help: t("Help", "সাহায্য"),
        balance: t("Balance", "ব্যালেন্স"), usage: t("Usage", "ব্যবহার"), recharges: t("Recharges", "রিচার্জ"),
        plan: t("Recharge plan", "রিচার্জ পরিকল্পনা"), cancel: t("Cancel", "বাতিল"), back: t("Back", "ফিরে যান"),
        confirm: t("Confirm", "নিশ্চিত করুন"), review: t("Review", "পর্যালোচনা"),
        number: t("Change number", "নম্বর বদলান"), times: t("Reminder times", "রিমাইন্ডারের সময়"),
        alert: t("Low-balance alert", "কম ব্যালেন্সের সতর্কতা"), language: t("Language", "ভাষা"),
        where: t("Where do I find this?", "নম্বর কোথায় পাব?"),
        next: t("Continue", "এগিয়ে যান"), another: t("Use another number", "অন্য নম্বর দিন"),
    };
}
