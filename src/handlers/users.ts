import type { Context } from "telegraf";
import { ADMIN_CHAT_ID } from "../bot";
import { User } from "../models/User";
import { buildUsersPages, userListEntry, USER_LIST_FIELDS } from "../utils/userList";
import { saveCardPages } from "../utils/cardPages";
import { showScreen } from "./menu";

export async function handleUsers(ctx: Context) {
    if (ctx.from?.id !== ADMIN_CHAT_ID || ctx.chat?.id !== ADMIN_CHAT_ID || ctx.chat.type !== "private") return;
    const users = await User.find({}).sort({ updatedAt: -1 }).select(USER_LIST_FIELDS);
    const screen = saveCardPages(ADMIN_CHAT_ID, buildUsersPages(users.map(userListEntry)), []);
    await showScreen(ctx, screen.text, screen.rows);
}
