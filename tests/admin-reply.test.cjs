require('./fixtures.cjs');
const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { User } = require('../dist/models/User');
const { SupportTicket } = require('../dist/models/SupportTicket');
const { UserService } = require('../dist/services/UserService');
const { bot, ADMIN_CHAT_ID } = require('../dist/bot');
const { userSessions } = require('../dist/handlers/guidedSession');
const { handleSupportReplyCommand, handleReplyPicker, handleAdminSupportReply, handleSupportConversation } = require('../dist/handlers/supportConversation');
const { registerBotCommands, USER_COMMANDS, ADMIN_COMMANDS, BOT_COMMANDS, formatCommandList } = require('../dist/botCommands');
const { handleCallbackQuery } = require('../dist/handlers/callbacks');
const { handleTextMessage } = require('../dist/handlers/textMessages');
const { handleCancel } = require('../dist/handlers/commands');
const { autoRegisterMiddleware } = require('../dist/middleware/autoRegister');
let users, tickets, sent, screens, serial;
const clone = structuredClone;
function matches(record, query) {
    return Object.entries(query).every(([key, expected]) => {
        if (key === '$or') return expected.some(q => matches(record, q));
        const value = record[key];
        if (expected instanceof RegExp) return expected.test(value ?? '');
        if (expected instanceof Date) return +expected === +value;
        if (expected && typeof expected === 'object') return Object.entries(expected).every(([op, arg]) => {
            if (op === '$exists') return (value !== undefined) === arg;
            if (op === '$in') return arg.includes(value);
            if (op === '$nin') return !arg.includes(value);
            if (op === '$lt') return value < arg;
            if (op === '$gt') return value > arg;
            throw Error(op);
        });
        return value === expected;
    });
}
function query(records, filter) {
    let rows = records.filter(r => matches(r, filter));
    const chain = {
        select() { return chain; },
        sort(fields) { rows.sort((a, b) => { for (const [key, dir] of Object.entries(fields)) { if (a[key] < b[key]) return -dir; if (a[key] > b[key]) return dir; } return 0; }); return chain; },
        limit(n) { if (n) rows = rows.slice(0, n); return chain; },
        async lean() { return clone(rows); },
    }; return chain;
}
function context(text = '/reply', id = ADMIN_CHAT_ID, callback) {
    const ctx = {
        from: { id }, chat: { id, type: 'private' }, updateType: callback ? 'callback_query' : 'message',
        message: callback ? undefined : { message_id: serial++, text },
        callbackQuery: callback ? { data: callback } : undefined,
        answerCbQuery: async () => {},
        reply: async (text, extra) => { const m = { message_id: serial++, text, extra, edited: false }; screens.push(m); return m; },
        editMessageText: async (text, extra) => { screens.push({ text, extra, edited: true }); },
    }; return ctx;
}
function buttons() { return screens.at(-1).extra.reply_markup.inline_keyboard.flat(); }
beforeEach(() => {
    serial = 100; sent = []; screens = []; tickets = []; userSessions.clear();
    users = [
        { telegramId: 1, firstName: 'Alice', lastName: 'Smith', username: 'alice', updatedAt: new Date(10) },
        { telegramId: 2, firstName: 'Bob', username: 'bobby', updatedAt: new Date(20) },
        { telegramId: 3, firstName: 'Blocked', blockedAt: new Date(), updatedAt: new Date(100) },
        { telegramId: 4, firstName: 'Deleted', dataDeletedAt: new Date(), updatedAt: new Date(100) },
        { telegramId: ADMIN_CHAT_ID, firstName: 'Admin', updatedAt: new Date(100) },
    ];
    mock.method(User, 'find', filter => query(users, filter));
    mock.method(UserService, 'getUser', async id => users.find(u => u.telegramId === id) ?? null);
    mock.method(UserService, 'findOrCreate', async id => users.find(u => u.telegramId === id));
    mock.method(UserService, 'markBlocked', async id => { users.find(u => u.telegramId === id).blockedAt = new Date(); });
    mock.method(SupportTicket, 'find', filter => query(tickets, filter));
    mock.method(SupportTicket, 'findOne', filter => ({ lean: async () => clone(tickets.find(t => matches(t, filter)) ?? null) }));
    mock.method(SupportTicket, 'findOneAndUpdate', async (filter, update, options) => {
        let ticket = tickets.find(t => matches(t, filter));
        if (!ticket && options?.upsert) { ticket = { telegramId: filter.telegramId }; tickets.push(ticket); }
        if (!ticket) return null;
        apply(ticket, update); return clone(ticket);
    });
    mock.method(SupportTicket, 'updateOne', async (filter, update) => {
        const ticket = tickets.find(t => matches(t, filter));
        if (!ticket) return { matchedCount: 0, modifiedCount: 0 };
        apply(ticket, update); return { matchedCount: 1, modifiedCount: 1 };
    });
    mock.method(bot.telegram, 'sendMessage', async (id, text, extra) => { const m = { message_id: serial++, chat: { id }, text, extra }; sent.push(m); return m; });
});
function apply(record, update) {
    Object.assign(record, clone(update.$set ?? {}));
    for (const key of Object.keys(update.$unset ?? {})) delete record[key];
    for (const [key, value] of Object.entries(update.$push ?? {})) record[key] = [...record[key] ?? [], ...clone(value.$each)].slice(value.$slice ?? 0);
}
afterEach(() => { mock.restoreAll(); userSessions.clear(); });

test('default menu and user help exclude admin commands; private admin scope includes them', async () => {
    const calls = [];
    await registerBotCommands({ setMyCommands: async (...args) => calls.push(args) }, ADMIN_CHAT_ID);
    assert.deepEqual(calls[0][0], USER_COMMANDS);
    assert.equal(calls[0][1], undefined);
    assert.deepEqual(calls[1][1], { scope: { type: 'chat', chat_id: ADMIN_CHAT_ID } });
    assert.deepEqual(ADMIN_COMMANDS.map(c => c.command), ['reply', 'tickets', 'users', 'release']);
    assert.equal(calls[1][0].length, BOT_COMMANDS.length);
    for (const command of ADMIN_COMMANDS) {
        assert.ok(!calls[0][0].some(c => c.command === command.command));
        assert.ok(calls[1][0].some(c => c.command === command.command));
        assert.ok(!formatCommandList().includes('/' + command.command));
    }
});

test('picker prioritizes open tickets, orders others by activity, excludes blocked/deleted/admin and caps at twelve', async () => {
    tickets.push({ telegramId: 1, status: 'open', raisedAt: new Date() }, { telegramId: 3, status: 'open' }, { telegramId: 4, status: 'open' });
    users.push(...Array.from({ length: 20 }, (_, i) => ({ telegramId: 10 + i, firstName: 'Z'.repeat(100), updatedAt: new Date(30 + i) })));
    await handleSupportReplyCommand(context());
    const rows = buttons();
    assert.equal(rows.length, 13);
    assert.equal(rows[0].text, '🆘 Alice (@alice)');
    assert.match(rows[1].callback_data, /:29$/);
    assert.equal(rows.at(-1).text, '‹ Cancel');
    assert.ok(rows.every(b => Array.from(b.text).length <= 60));
    assert.ok(!rows.some(b => /:(3|4|932626321)$/.test(b.callback_data)));
});

test('name tap edits picker; next text bypasses consent and delivers support message, opens ticket and routes answer back', async () => {
    await handleSupportReplyCommand(context());
    const alice = buttons().find(b => b.text === 'Alice (@alice)');
    await handleCallbackQuery(context('', ADMIN_CHAT_ID, alice.callback_data));
    assert.equal(screens.at(-1).edited, true);
    assert.equal(screens.at(-1).text, '💬 Reply to <b>Alice</b>\nType your message. /cancel to stop.');
    const input = context('Hello <Alice>');
    await autoRegisterMiddleware(input, () => handleTextMessage(input));
    assert.equal(sent[0].chat.id, 1);
    assert.equal(sent[0].text, '<b>💬 Support team</b>\nHello &lt;Alice&gt;');
    assert.equal(tickets[0].status, 'open');
    assert.equal(tickets[0].stage, 'admin');
    assert.deepEqual(tickets[0].messages, [{ role: 'admin', text: 'Hello <Alice>' }]);
    assert.match(screens.at(-1).text, /Reply delivered/);
    const customer = context('Thanks', 1);
    assert.equal(await handleSupportConversation(customer, 'Thanks'), true);
    assert.equal(sent[1].chat.id, ADMIN_CHAT_ID);
    assert.match(sent[1].text, /Thanks/);
});

for (const target of ['Alice', 'Alice Smith', '@ALICE', '1']) {
    test(`one-line reply resolves ${target} and opens support ticket`, async () => {
        await handleSupportReplyCommand(context(`/reply ${target} Hello there`));
        assert.equal(sent.length, 1);
        assert.equal(sent[0].chat.id, 1);
        assert.match(sent[0].text, /Hello there$/);
        assert.equal(tickets[0].stage, 'admin');
    });
}

test('ambiguous name picker contains only matching users and preserves message on selection', async () => {
    users.push({ telegramId: 5, firstName: 'Alice', username: 'other', updatedAt: new Date(50) });
    await handleSupportReplyCommand(context('/reply Alice Hello both'));
    assert.equal(sent.length, 0);
    assert.deepEqual(buttons().map(b => b.text), ['Alice (@other)', 'Alice (@alice)', '‹ Cancel']);
    await handleReplyPicker(context('', ADMIN_CHAT_ID, buttons()[0].callback_data), buttons()[0].callback_data);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chat.id, 5);
    assert.match(sent[0].text, /Hello both$/);
});

test('403 marks blocked, reports plainly, records no sent message and excludes future picker', async () => {
    mock.method(bot.telegram, 'sendMessage', async () => { throw { response: { error_code: 403 } }; });
    await handleSupportReplyCommand(context('/reply Bob Hello'));
    assert.ok(users[1].blockedAt);
    assert.match(screens.at(-1).text, /marked blocked/);
    assert.deepEqual(tickets[0].messages, []);
    await handleSupportReplyCommand(context());
    assert.ok(!buttons().some(b => b.text.includes('Bob')));
});

test('cancel and expired picker clear drafts, while non-admin and group attempts do nothing', async () => {
    await handleSupportReplyCommand(context());
    const cancel = buttons().at(-1).callback_data;
    await handleReplyPicker(context('', ADMIN_CHAT_ID, cancel), cancel);
    assert.equal(userSessions.get(ADMIN_CHAT_ID), undefined);
    assert.equal(screens.at(-1).edited, true);
    screens = [];
    await handleSupportReplyCommand(context('/reply', 1));
    await handleSupportReplyCommand(context('/reply Alice Hello', 1));
    await handleReplyPicker(context('', 1, cancel), cancel);
    assert.equal(await handleAdminSupportReply(context('Hello', 1), 'Hello'), false);
    const group = context('/reply'); group.chat = { type: 'group', id: -1 };
    await handleSupportReplyCommand(group);
    assert.equal(screens.length, 0);
    assert.equal(sent.length, 0);
});

test('/cancel closes a selected recipient step without delivering the next text', async () => {
    mock.method(UserService, 'dismissConsentPrompt', async () => {});
    await handleSupportReplyCommand(context());
    const target = buttons()[0].callback_data;
    await handleReplyPicker(context('', ADMIN_CHAT_ID, target), target);
    await handleCancel(context('/cancel'));
    assert.equal(userSessions.get(ADMIN_CHAT_ID), undefined);
    assert.equal(await handleAdminSupportReply(context('Normal chat'), 'Normal chat'), false);
    assert.equal(sent.length, 0);
});

test('stale picker and newly blocked recipient cannot send, and HTML names are escaped', async () => {
    users[0].firstName = '<Alice>';
    await handleSupportReplyCommand(context());
    const old = buttons().find(b => b.text.includes('<Alice>')).callback_data;
    await handleSupportReplyCommand(context());
    await handleReplyPicker(context('', ADMIN_CHAT_ID, old), old);
    assert.match(screens.at(-1).text, /expired/);
    await handleSupportReplyCommand(context());
    const current = buttons().find(b => b.text.includes('<Alice>')).callback_data;
    await handleReplyPicker(context('', ADMIN_CHAT_ID, current), current);
    assert.match(screens.at(-1).text, /&lt;Alice&gt;/);
    users[0].blockedAt = new Date();
    await handleAdminSupportReply(context('Hello'), 'Hello');
    assert.equal(sent.length, 0);
    assert.equal(tickets.length, 0);
});

test('name lookup escapes regex metacharacters and invalid reply length creates no ticket', async () => {
    users[0].firstName = 'A+B';
    await handleSupportReplyCommand(context('/reply A+B Hello'));
    assert.equal(sent[0].chat.id, 1);
    await handleSupportReplyCommand(context('/reply Bob ' + 'x'.repeat(3001)));
    assert.equal(tickets.length, 1);
    assert.match(screens.at(-1).text, /3000 characters/);
});
