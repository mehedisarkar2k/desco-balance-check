import { ADMIN_CHAT_ID } from "../bot";
import { userSessions } from "../handlers/guidedSession";
import { ensureContextConsent } from "../services/ConsentService";
import { Context } from "telegraf";
import { UserService } from "../services/UserService";

export async function autoRegisterMiddleware(ctx: Context, next: () => Promise<void>) {
    // What arrived, not what it said: full updates put names, phone numbers
    // and account numbers into the platform's logs.
    const text = ctx.message && "text" in ctx.message ? ctx.message.text : null;
    const summary = text?.startsWith("/") ? text.split(/\s/)[0] : text !== null ? `text (${text.length} chars)` : "";
    console.log(`📨 ${ctx.updateType} from ${ctx.from?.id ?? "unknown"} ${summary}`.trim());

    if (ctx.myChatMember) {
        const status = ctx.myChatMember.new_chat_member.status;
        if (ctx.chat?.type === "private") {
            if (status === "kicked") await UserService.markBlocked(ctx.chat.id);
            else if (status === "member") await UserService.clearBlocked(ctx.chat.id);
        }
    }

    // Membership/service updates must never recreate a deleted user.
    if (ctx.from && (ctx.updateType === "message" || ctx.updateType === "callback_query")) {
        await UserService.findOrCreate(ctx.from.id, {
            username: ctx.from.username,
            firstName: ctx.from.first_name,
            lastName: ctx.from.last_name,
        });
    }

    // Menus, privacy actions and replies to guided questions need no DESCO read.
    const localCommand = /^\/(start|help|me|update|delete|cancel|leave)(?:@\w+)?(?:\s|$)/.test(text ?? "");
    // Admin tools act on other users or on the bot, never on the admin's own DESCO account.
    const adminCommand = ctx.from?.id === ADMIN_CHAT_ID && /^\/(release|users|tickets|ticket|reply|actas|done)(?:@\w+)?(?:\s|$)/.test(text ?? "");
    const step = userSessions.get(ctx.from?.id ?? 0)?.step ?? "";
    const guidedReply = text !== null && !text.startsWith("/") && /^(setup_number|update_number|one_off_number|add_meter_number|settings_)/.test(step);
    const adminReply = ctx.from?.id === ADMIN_CHAT_ID && ctx.chat?.type === "private" && step === "support_reply_message";
    if (text !== null && !adminReply && !localCommand && !adminCommand && !guidedReply && !(await ensureContextConsent(ctx, next))) return;
    await next();
}
