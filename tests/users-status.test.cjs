require('./fixtures.cjs');
const { test, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { userStatus } = require('../dist/utils/releaseNotice');
const { userListEntry, userListLine, buildUsersPages, userStatusCounts } = require('../dist/utils/userList');
const { cardPage } = require('../dist/utils/cardPages');
const { handleUsers } = require('../dist/handlers/users');
const { autoRegisterMiddleware } = require('../dist/middleware/autoRegister');
const { executeTool, declarationsForRole } = require('../dist/ai/tools');
const { User } = require('../dist/models/User');
const { UserService } = require('../dist/services/UserService');
const { ADMIN_CHAT_ID } = require('../dist/bot');
const consent = require('../dist/services/ConsentService');
const stamp = new Date('2026-11-30T20:00:00Z'); // 1 Dec in Dhaka
const base = { telegramId: 12, firstName: 'A < B & C', username: 'alice', updatedAt: stamp,
    accountNo: '987654321012', meterNo: '876543210123', notificationTimes: ['08:00', '16:00'], isSubscribed: true, language: 'bn' };
const audience = [
    { ...base, blockedAt: stamp, dataDeletedAt: stamp, descoConsentAt: stamp },
    { ...base, telegramId: 13, dataDeletedAt: stamp, descoConsentAt: stamp },
    { ...base, telegramId: 14, accountNo: undefined, meterNo: undefined },
    { ...base, telegramId: 15, consentAskedAt: stamp },
    { ...base, telegramId: 16, descoConsentAt: stamp },
];
function context(id = ADMIN_CHAT_ID, type = 'private') {
    const replies = [];
    return { from: { id }, chat: { id, type }, updateType: 'message', message: { text: '/users' }, replies,
        reply: async (text, extra) => { replies.push({ text, extra }); } };
}
afterEach(() => mock.restoreAll());

test('one status follows blocked, deleted, new, consent, active precedence', () => {
    assert.deepEqual(audience.map(userStatus), ['blocked', 'deleted', 'new', 'consent', 'active']);
    assert.equal(userStatus({ ...base, accountNo: undefined }), 'consent');
    assert.equal(userStatus({ ...base, accountNo: undefined, meterNo: undefined, descoConsentAt: stamp }), 'new');
    const old = process.env.DESCO_ACCOUNT_NO;
    process.env.DESCO_ACCOUNT_NO = base.accountNo;
    try { assert.equal(userStatus({ ...base, telegramId: ADMIN_CHAT_ID }), 'active'); }
    finally { if (old === undefined) delete process.env.DESCO_ACCOUNT_NO; else process.env.DESCO_ACCOUNT_NO = old; }
});

test('each line shows only status details, escaped identity and Dhaka last active date', () => {
    for (const user of audience) {
        const entry = userListEntry(user), line = userListLine(entry);
        assert.match(line, /A &lt; B &amp; C · @alice · ID \d+/);
        assert.match(line, /last active 1 Dec$/);
        assert.ok(!line.includes(base.accountNo)); assert.ok(!line.includes(base.meterNo));
        if (entry.status === 'active') assert.match(line, /account \+ meter · 🔔 08:00, 16:00 · bn/);
        else { assert.doesNotMatch(line, /08:00|both| · bn/); }
        if (entry.status === 'consent') assert.match(line, /asked 1 Dec/);
        else assert.doesNotMatch(line, /asked/);
    }
    const active = { ...base, descoConsentAt: stamp, username: undefined, language: undefined };
    assert.match(userListLine(userListEntry({ ...active, isSubscribed: false })), /reminders off · en/);
    assert.equal(userListEntry({ ...active, meterNo: undefined }).accountKind, 'account');
    assert.equal(userListEntry({ ...active, accountNo: undefined }).accountKind, 'meter');
    assert.equal(userListEntry({ ...active, notificationTimes: [] }).remindersOn, false);
    assert.doesNotMatch(userListLine(userListEntry(active)), /@/);
});

test('/users restricts queries to the admin private chat and sends an HTML card', async () => {
    let queries = 0;
    mock.method(User, 'find', () => { queries++; return { sort() { return this; }, select: async () => audience }; });
    for (const ctx of [context(42), context(ADMIN_CHAT_ID, 'group'), { ...context(), chat: { id: 42, type: 'private' } }]) {
        await handleUsers(ctx); assert.equal(ctx.replies.length, 0);
    }
    assert.equal(queries, 0);
    const ctx = context(); await handleUsers(ctx);
    assert.equal(queries, 1); assert.equal(ctx.replies.length, 1);
    assert.equal(ctx.replies[0].extra.parse_mode, 'HTML');
    assert.match(ctx.replies[0].text, /Users · 5</);
    const labels = ['✅ Active', '⏳ Needs consent', '🆕 Never set up', '🗑 Deleted (kept for updates)', '🚫 Blocked'];
    assert.ok(ctx.replies[0].text.includes('✅ 1 · ⏳ 1 · 🆕 1 · 🗑 1 · 🚫 1'));
    const positions = labels.map(label => ctx.replies[0].text.indexOf(`<b>${label}`));
    assert.deepEqual([...positions].sort((a,b) => a-b), positions);
});

test('/users skips the admin consent gate including bot command suffix', async () => {
    mock.method(UserService, 'findOrCreate', async () => base);
    let checked = 0, continued = 0;
    mock.method(consent, 'ensureContextConsent', async () => { checked++; return false; });
    const ctx = context(); ctx.message.text = '/users@desco_bot';
    await autoRegisterMiddleware(ctx, async () => { continued++; });
    assert.equal(checked, 0); assert.equal(continued, 1);
    await autoRegisterMiddleware(context(42), async () => { continued++; });
    assert.equal(checked, 1); assert.equal(continued, 1);
});

test('long cards paginate with complete HTML groups and owner-bound previous/next buttons', async () => {
    const users = Array.from({ length: 180 }, (_, i) => ({ ...audience[i % 5], telegramId: 1000 + i,
        firstName: '<&>'.repeat(21), username: 'long_username' }));
    const entries = users.map(userListEntry), pages = buildUsersPages(entries);
    assert.ok(pages.length > 1);
    for (const page of pages) {
        assert.ok(page.length <= 4096);
        assert.match(page, /Users · 180</);
        assert.equal((page.match(/<blockquote expandable>/g) || []).length, (page.match(/<\/blockquote>/g) || []).length);
    }
    for (const user of users) assert.equal(pages.filter(p => p.includes(`ID ${user.telegramId} ·`)).length, 1);
    mock.method(User, 'find', () => ({ sort() { return this; }, select: async () => users }));
    const ctx = context(); await handleUsers(ctx);
    const next = ctx.replies[0].extra.reply_markup.inline_keyboard.flat().find(b => b.text.includes('›'));
    assert.ok(next);
    assert.equal(cardPage(42, next.callback_data), null);
    const second = cardPage(ADMIN_CHAT_ID, next.callback_data);
    assert.equal(second.text, pages[1]);
    assert.ok(second.rows.flat().some(b => b.text.includes('‹')));
    assert.match(buildUsersPages([])[0], /Users · 0</);
});

test('list_users exposes the shared allowlisted fields and counts without numbers', async () => {
    mock.method(UserService, 'getUser', async () => null);
    mock.method(User, 'find', () => ({ sort() { return this; }, limit() { return this; }, select: async () => audience }));
    const result = await executeTool('list_users', {}, { role: 'admin', userId: ADMIN_CHAT_ID });
    assert.deepEqual(result, { users: audience.map(userListEntry), total: 5, counts: userStatusCounts(audience.map(userListEntry)) });
    assert.deepEqual(Object.keys(result.users[0]).sort(), ['telegramId', 'username', 'firstName', 'status', 'accountKind', 'remindersOn', 'reminderTimes', 'language', 'lastActive', 'consentAskedAt'].sort());
    assert.ok(!JSON.stringify(result).includes(base.accountNo)); assert.ok(!JSON.stringify(result).includes(base.meterNo));
    assert.match(declarationsForRole('admin').find(t => t.name === 'list_users').description, /grouped/);
    const denied = await executeTool('list_users', {}, { role: 'user', userId: 42 });
    assert.match(denied.error, /administrator/);
});
