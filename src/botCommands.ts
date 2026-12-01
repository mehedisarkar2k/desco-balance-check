/**
 * The single source of truth for the bot's command list.
 *
 * Telegram stores the command menu on its own servers, so registering a
 * handler with `bot.command(...)` does not make it appear in the client. This
 * list is pushed with setMyCommands on startup and also renders /help, so the
 * menu, the help text and the handlers cannot drift apart.
 *
 * Kept free of imports so both the bot and the handlers can use it without a
 * circular dependency.
 */
export const BOT_COMMANDS = [
    { command: "delete", description: "Delete my data" },
    { command: "start", description: "Set up your DESCO account and get started" },
    { command: "balance", description: "Check your current prepaid electricity balance" },
    { command: "usage", description: "Usage overview for the last N days" },
    { command: "recharges", description: "See your recharge history and what it credited" },
    { command: "me", description: "View your account details and subscription status" },
    { command: "update", description: "Update account info, notification times, or alerts" },
    { command: "subscribe", description: "Enable/disable automatic balance notifications" },
    { command: "help", description: "View all available commands and how to use them" },
    { command: "support", description: "Contact the admin for help" },
    { command: "reply", description: "Reply to a user through the bot", admin: true },
    { command: "tickets", description: "Review open support tickets (admin)", admin: true },
    { command: "users", description: "List users grouped by current status (admin)", admin: true },
    { command: "release", description: "Preview this version's announcement (admin)", admin: true },
    { command: "cancel", description: "Stop the step you are in" },
] as const;

export const USER_COMMANDS = BOT_COMMANDS.filter(command => !("admin" in command));
export const ADMIN_COMMANDS = BOT_COMMANDS.filter(command => "admin" in command);

export async function registerBotCommands(telegram: Pick<import("telegraf").Telegram, "setMyCommands">, adminChatId: number) {
    const commands = (items: readonly { command: string; description: string }[]) => items.map(({ command, description }) => ({ command, description }));
    await telegram.setMyCommands(commands(USER_COMMANDS));
    await telegram.setMyCommands(commands([...USER_COMMANDS, ...ADMIN_COMMANDS]), { scope: { type: "chat", chat_id: adminChatId } });
}

export function formatCommandList(exclude: string[] = []): string {
    return USER_COMMANDS
        .filter(({ command }) => !exclude.includes(command))
        .map(({ command, description }) => `/${command} - ${description}`)
        .join("\n");
}
