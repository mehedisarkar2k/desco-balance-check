import type { Context } from "telegraf";
import { ADMIN_CHAT_ID, bot } from "../bot";
import { offerVersionAnnouncement } from "../utils/announcer";
import { escapeHtml } from "../utils/html";

/** Admin only: sends the current version's announcement preview again, without a restart. */
export async function handleRelease(ctx: Context): Promise<void> {
    if (ctx.from?.id !== ADMIN_CHAT_ID || ctx.chat?.type !== "private") return;
    try {
        const outcome = await offerVersionAnnouncement(bot);
        if (!outcome.startsWith("Preview")) await ctx.reply(`<b>📢 Release</b>\n${escapeHtml(outcome)}`, { parse_mode: "HTML" });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error("Release preview failed:", message);
        await ctx.reply(`<b>📢 Release preview failed</b>\n<code>${escapeHtml(message)}</code>`, { parse_mode: "HTML" });
    }
}
