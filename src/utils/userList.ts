import type { IUser } from "../models/User";
import { userStatus, UserStatus, ReleaseUser } from "./releaseNotice";
import { escapeHtml } from "./html";

export type ListedUser = ReleaseUser & Partial<Pick<IUser, "blockedAt" | "firstName" | "username" | "isSubscribed" | "notificationTimes" | "updatedAt" | "consentAskedAt">>;
export const USER_LIST_FIELDS = "telegramId firstName username blockedAt dataDeletedAt accountNo meterNo descoConsentAt consentAskedAt isSubscribed notificationTimes language updatedAt";
// Display order, most useful first; status precedence itself lives in userStatus.
export const USER_STATUS_LABELS: Record<UserStatus, string> = {
    active: "✅ Active", consent: "⏳ Needs consent", new: "🆕 Never set up",
    deleted: "🗑 Deleted (kept for updates)", blocked: "🚫 Blocked",
};
export const USER_STATUS_ORDER = Object.keys(USER_STATUS_LABELS) as UserStatus[];

function dateLabel(date?: Date): string | null {
    return date && Number.isFinite(new Date(date).getTime())
        ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Dhaka" }).format(new Date(date)) : null;
}

/** Explicit allowlist: no account or meter numbers leave this projection. */
export function userListEntry(user: ListedUser) {
    const status = userStatus(user);
    const remindersOn = status === "active" && Boolean(user.isSubscribed && user.notificationTimes?.length);
    return {
        telegramId: user.telegramId, firstName: user.firstName ?? null, username: user.username ?? null,
        status,
        accountKind: status === "active" ? (user.accountNo && user.meterNo ? "both" : user.accountNo ? "account" : "meter") : null,
        remindersOn, reminderTimes: remindersOn ? [...user.notificationTimes!] : [],
        language: user.language ?? "en", lastActive: dateLabel(user.updatedAt),
        consentAskedAt: status === "consent" ? dateLabel(user.consentAskedAt) : null,
    };
}
export type UserListEntry = ReturnType<typeof userListEntry>;
export function userStatusCounts(users: UserListEntry[]): Record<UserStatus, number> {
    const counts = { blocked: 0, deleted: 0, new: 0, consent: 0, active: 0 };
    for (const user of users) counts[user.status]++;
    return counts;
}

export function userListLine(user: UserListEntry): string {
    const parts = [escapeHtml((user.firstName || "Unnamed").replace(/\s+/g, " ").slice(0, 64)),
        ...(user.username ? [`@${escapeHtml(user.username.slice(0, 32))}`] : []), `ID ${user.telegramId}`];
    if (user.status === "active") parts.push(user.accountKind === "both" ? "account + meter" : user.accountKind!, user.remindersOn ? `🔔 ${escapeHtml(user.reminderTimes.join(", "))}` : "reminders off", user.language);
    if (user.status === "consent" && user.consentAskedAt) parts.push(`asked ${user.consentAskedAt}`);
    parts.push(`last active ${user.lastActive ?? "unknown"}`);
    return parts.join(" · ");
}

export function buildUsersPages(users: UserListEntry[]): string[] {
    const counts = userStatusCounts(users);
    const header = `<b>👥 Users · ${users.length}</b>\n` + USER_STATUS_ORDER.map(status => `${USER_STATUS_LABELS[status].split(" ")[0]} ${counts[status]}`).join(" · ");
    const pages: string[] = [];
    let page = header;
    for (const status of USER_STATUS_ORDER) {
        const group = users.filter(user => user.status === status);
        if (!group.length) continue;
        const title = `\n\n<b>${USER_STATUS_LABELS[status]} · ${group.length}</b>\n`;
        const open = group.length > 5 ? "<blockquote expandable>" : "";
        const close = open ? "</blockquote>" : "";
        let lines: string[] = [];
        for (const user of group) {
            const line = userListLine(user);
            if ((page + title + open + [...lines, line].join("\n") + close).length > 4096) {
                if (lines.length) page += title + open + lines.join("\n") + close;
                pages.push(page);
                page = header;
                lines = [];
            }
            lines.push(line);
        }
        page += title + open + lines.join("\n") + close;
    }
    pages.push(page);
    return pages;
}
