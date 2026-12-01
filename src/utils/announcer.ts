import { Telegraf, Markup } from "telegraf";
import { ADMIN_CHAT_ID } from "../bot";
import { releaseFor, formatRelease } from "../changelog";
import {
    broadcast,
    claimAnnouncement,
    hasAnnounced,
    recordAnnouncementResult,
    reachableUserCount,
    reachableUsers,
} from "../services/BroadcastService";
import { releaseUserType } from "./releaseNotice";
import { userLanguage } from "../ai/language";
import { stripTelegramHtml } from "../ai/telegramHtml";

export const ANNOUNCE_CONFIRM = "announce_send";
export const ANNOUNCE_DISMISS = "announce_dismiss";
export const ANNOUNCE_EDIT = "announce_edit";

// The signature links to the studio's contact page; a preview card would dwarf the message.
const NO_LINK_PREVIEW = { is_disabled: true };

/** The version being offered for announcement, set when the admin is prompted. */
let pendingVersion: string | null = null;
let pendingText: string | null = null;

export function getPendingVersion(): string | null {
    return pendingVersion;
}

export function getPendingText(): string | null {
    return pendingText;
}

export function setPendingText(text: string): void {
    pendingText = text;
}

export function currentVersion(): string {
    return require("../../package.json").version;
}

export async function sendAnnouncementPreview(bot: Telegraf, messageId?: number): Promise<void> {
    const text = pendingText;
    if (!text) return;

    const release = pendingVersion ? releaseFor(pendingVersion) : null;
    const personalized = Boolean(release?.buildForUser);
    let recipients: number;
    let audience = "";
    if (personalized) {
        const users = await reachableUsers();
        recipients = users.length;
        const counts = { consent: { en: 0, bn: 0 }, new: { en: 0, bn: 0 }, deleted: { en: 0, bn: 0 }, ready: { en: 0, bn: 0 } };
        for (const user of users) counts[releaseUserType(user)][userLanguage(user, {})]++;
        audience = "\n" + [
            `Needs consent: EN ${counts.consent.en} · BN ${counts.consent.bn}`,
            `Never set up: EN ${counts.new.en} · BN ${counts.new.bn}`,
            `Deleted data: EN ${counts.deleted.en} · BN ${counts.deleted.bn}`,
            `Ready: EN ${counts.ready.en} · BN ${counts.ready.bn}`,
            "Sample: needs consent · English",
            "Sample buttons: ✅ Continue · 🗑 Delete my data",
            "Ready: notice with 🏠 Home · 🔋 Balance, followed by a balance card (↻ Check again · 💡 Recharge plan · Details · ‹ Home) when available.",
        ].join("\n");
    } else recipients = await reachableUserCount();
    const sample = personalized ? text : `<blockquote expandable>${text.replace(/<\/?blockquote[^>]*>/g, "")}</blockquote>`;
    const message = `<b>📢 Announcement preview</b>\n<b>${recipients} recipients</b>\nv${pendingVersion} · review before sending${audience}\n\n${sample}`;
    const buttons = Markup.inlineKeyboard([
        [Markup.button.callback(`Send · ${recipients}`, ANNOUNCE_CONFIRM)],
        ...(!personalized ? [[Markup.button.callback("✏️ Change", ANNOUNCE_EDIT)]] : []),
        [Markup.button.callback("Skip", ANNOUNCE_DISMISS)],
    ]);

    const send = (text: string, extra: Parameters<typeof bot.telegram.editMessageText>[4]) => messageId
        ? bot.telegram.editMessageText(ADMIN_CHAT_ID, messageId, undefined, text, extra)
        : bot.telegram.sendMessage(ADMIN_CHAT_ID, text, extra);
    try {
        await send(message, {
            parse_mode: "HTML",
            link_preview_options: NO_LINK_PREVIEW,
            ...buttons,
        });
    } catch (error: any) {
        if (!/parse entities|can't parse/i.test(error?.message ?? "")) throw error;
        // What the admin approves is what goes out: markup Telegram rejected
        // here would fail for every user, and the version cannot be resent.
        if (personalized) throw error;
        pendingText = stripTelegramHtml(text);
        await send(stripTelegramHtml(message), { link_preview_options: NO_LINK_PREVIEW, ...buttons });
    }
}

/**
 * Offers the current version's release notes to the admin for approval.
 *
 * Deliberately does not broadcast by itself. A deploy would otherwise message
 * every user the moment it booted, with no chance to read the notes first or
 * to hold them back, and a bad announcement cannot be recalled.
 */
export async function offerVersionAnnouncement(bot: Telegraf): Promise<string> {
    const version = currentVersion();
    const release = releaseFor(version);

    if (!release) return report(`No release notes for v${version}; nothing to announce.`);
    if (await hasAnnounced(version)) return report(`v${version} was already announced.`);

    pendingVersion = version;
    if (release.buildForUser) {
        pendingText = release.buildForUser({ telegramId: 0, accountNo: "sample" }).text;
    } else {
        const [heading, subtitle, ...notes] = formatRelease(version, release).split("\n");
        pendingText = `${heading}\n${subtitle}\n<blockquote expandable>${notes.join("\n").trim()}</blockquote>`;
    }

    await sendAnnouncementPreview(bot);
    return report(`Preview for v${version} sent to the admin.`);
}

/** Every outcome is logged: a silent return once hid why no preview arrived. */
function report(outcome: string): string {
    console.log(`Release announcement: ${outcome}`);
    return outcome;
}

/** Runs the broadcast the admin approved. */
export async function sendPendingAnnouncement(bot: Telegraf): Promise<string> {
    const version = pendingVersion;
    const text = pendingText;
    if (!version || !text) return "<b>📢 No pending announcement</b>\nNothing to send.";

    // Claiming first means a crash mid-broadcast cannot re-send to everyone.
    if (!(await claimAnnouncement(version))) {
        pendingVersion = null;
        pendingText = null;
        return `<b>✅ Already announced</b>\nVersion ${version} will not be sent again.`;
    }

    pendingVersion = null;
    pendingText = null;
    const result = await broadcast(bot, releaseFor(version)?.buildForUser ?? text);
    await recordAnnouncementResult(version, result);

    return `<b>✅ Announcement sent</b>\n<b>${result.sent} delivered</b>\n` +
        `${result.blocked} unreachable · ${result.failed} failed\nVersion ${version}`;
}

export function dismissPendingAnnouncement(): string {
    const version = pendingVersion;
    pendingVersion = null;
    pendingText = null;
    return version
        ? `<b>🔕 Announcement skipped</b>\nVersion ${version}\nIt will be offered again on restart.`
        : "<b>📢 No pending announcement</b>\nNothing to send.";
}
