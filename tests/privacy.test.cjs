require('./fixtures.cjs');
const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { User } = require('../dist/models/User');
const { DescoSnapshot } = require('../dist/models/DescoSnapshot');
const { SupportTicket } = require('../dist/models/SupportTicket');
const { UserService } = require('../dist/services/UserService');
const { bot, ADMIN_CHAT_ID } = require('../dist/bot');
const { autoRegisterMiddleware } = require('../dist/middleware/autoRegister');
const { needsDescoConsent } = require('../dist/services/ConsentService');
const { handleNumberStep } = require('../dist/handlers/onboarding');
const { handleCallbackQuery } = require('../dist/handlers/callbacks');
const { handleDelete, handlePrivacyCallback } = require('../dist/handlers/privacy');
const { handleMe, handleUpdate, userSessions } = require('../dist/handlers/commands');
const { performBalanceCheck, performOverview, performRechargeHistory } = require('../dist/utils/balanceChecker');
const { getSession, appendHistory, supportTranscript, resetSession } = require('../dist/ai/session');
const { executeTool } = require('../dist/ai/tools');
const { BOT_COMMANDS } = require('../dist/botCommands');
const desco = require('../dist/desco');
const usage = require('../dist/utils/usage');
const overview = require('../dist/utils/overview');
const realReports = { balance: usage.getBalanceReport, overview: overview.getOverview, recharges: overview.getRecharges };
const cron = require('node-cron');
const times = require('../dist/utils/times');

let user, reads, sent, snapshotsDeleted, ticketsDeleted, scheduled;
const id = 123;
function context(text = '', data, sender = id) {
    const replies = [];
    return { from: { id: sender }, chat: { id: sender, type: 'private' }, updateType: data ? 'callback_query' : 'message',
        message: data ? undefined : { text }, callbackQuery: data ? { data } : undefined,
        reply: async (text, extra) => replies.push({ text, extra }), replies, answerCbQuery: async () => {},
    };
}
function buttons(reply) { return reply.extra.reply_markup.inline_keyboard.flat(); }
function update(fields) {
    Object.assign(user, fields.$set ?? {});
    for (const key of Object.keys(fields.$unset ?? {})) delete user[key];
    for (const [key, value] of Object.entries(fields)) if (!key.startsWith('$')) user[key] = value;
}
beforeEach(() => {
    userSessions.clear(); resetSession(id);
    user = { telegramId: id, firstName: 'Test', lastName: 'User', username: 'tester', language: 'en',
        accountNo: '12345678', meterNo: '000000000001', isSubscribed: true, hourlyNotificationEnabled: true,
        notificationTimes: ['09:00'], threshold: 100, thresholdDays: 3 };
    reads = 0; sent = []; snapshotsDeleted = []; ticketsDeleted = []; scheduled = [];
    mock.method(UserService, 'getUser', async target => target === user.telegramId ? user : null);
    mock.method(UserService, 'findOrCreate', async () => user);
    mock.method(User, 'updateOne', async (filter, fields) => {
        if (filter.descoConsentAt?.$exists === false && user.descoConsentAt) return { modifiedCount: 0 };
        if (filter.consentAskedAt?.$exists === false && user.consentAskedAt) return { modifiedCount: 0 };
        update(fields); return { modifiedCount: 1 };
    });
    mock.method(User, 'findOneAndUpdate', async (filter, fields) => { update(fields); return user; });
    mock.method(UserService, 'getSubscribedUsers', async () => user.isSubscribed ? [user] : []);
    mock.method(UserService, 'getUsersByNotificationTime', async () => user.isSubscribed ? [user] : []);
    mock.method(UserService, 'getUsersWithHourlyNotifications', async () => user.hourlyNotificationEnabled ? [user] : []);
    mock.method(DescoSnapshot, 'deleteMany', async filter => { snapshotsDeleted.push(filter); return { deletedCount: 6 }; });
    mock.method(SupportTicket, 'deleteMany', async filter => { ticketsDeleted.push(filter); return { deletedCount: 1 }; });
    mock.method(bot.telegram, 'sendMessage', async (...args) => { sent.push(args); return {}; });
    mock.method(cron, 'schedule', (expression, work) => {
        const task = { stop: () => {}, on: () => {} }; scheduled.push({ expression, work }); return task;
    });
    mock.method(times, 'hourInBillingZone', () => 9);
    mock.method(usage, 'getBalanceReport', async () => { reads++; return { success: false }; });
    mock.method(overview, 'getOverview', async () => { reads++; return { success: false }; });
    mock.method(overview, 'getRecharges', async () => { reads++; return { success: false }; });
    mock.method(desco, 'verifyDescoNumber', async () => { reads++; return 'found'; });
});
afterEach(() => { mock.restoreAll(); mock.timers.reset(); userSessions.clear(); resetSession(id); });

test('first setup waits for Continue before verification or saving, then resumes setup', async () => {
    delete user.accountNo; delete user.meterNo;
    const ctx = context('12345678');
    await handleNumberStep(ctx, 'setup_number', '12345678');
    assert.equal(reads, 0); assert.equal(user.accountNo, undefined);
    assert.deepEqual(buttons(ctx.replies[0]).map(b => b.text), ['Continue', 'Cancel']);
    mock.method(usage, 'getBalanceReport', async () => { reads++; return { success: true, report: {
        data: { balance: 100, currentMonthTaka: 0, readingTime: '2026-12-01' }, usage: null, pending: null,
    } }; });
    await handleCallbackQuery(context('', 'desco_consent_continue'));
    assert.equal(reads, 1); assert.equal(user.accountNo, undefined);
    await handleCallbackQuery(context('', 'number_accept'));
    assert.equal(user.accountNo, undefined);
    await handleCallbackQuery(context('', 'setup_save'));
    assert.equal(user.accountNo, '12345678');
    assert.ok(user.descoConsentAt instanceof Date);
    assert.equal(user.isSubscribed, true);
    assert.equal(userSessions.get(id), undefined);
});

test('Cancel stops first setup without verification, consent or saving', async () => {
    delete user.accountNo; delete user.meterNo;
    await handleNumberStep(context(), 'setup_number', '12345678');
    await handleCallbackQuery(context('', 'cancel'));
    assert.equal(reads, 0); assert.equal(user.accountNo, undefined); assert.equal(user.descoConsentAt, undefined);
    assert.equal(userSessions.get(id), undefined);
});

test('the next command and text show consent in the reply language without running their handlers', async () => {
    for (const text of ['/balance', '/usage', 'amar balance koto', 'What is my usage?']) {
        const ctx = context(text);
        let called = false;
        await autoRegisterMiddleware(ctx, async () => { called = true; reads++; });
        assert.equal(called, false); assert.equal(reads, 0);
        const bn = text === 'amar balance koto';
        if (bn) assert.match(ctx.replies[0].text, /ব্যালেন্স/);
        else assert.match(ctx.replies[0].text, /briefly links/);
        assert.equal(buttons(ctx.replies[0])[1].callback_data, 'cancel');
    }
    assert.ok(user.consentAskedAt instanceof Date);
    const continued = context('', 'desco_consent_continue');
    await handleCallbackQuery(continued);
    assert.equal(reads, 1); // Resume the exact deferred middleware continuation.
    let called = false;
    await autoRegisterMiddleware(context('/balance'), async () => { called = true; });
    assert.equal(called, true);
});

test('saved-account callbacks, balance helpers and chat tools cannot read without consent', async () => {
    for (const data of ['use_saved', 'usage_7', 'recharges_30']) {
        const ctx = context('', data);
        await handleCallbackQuery(ctx);
        assert.match(ctx.replies[0].text, /briefly links/);
    }
    await performBalanceCheck(context(), { accountNo: user.accountNo });
    await performOverview(context(), { accountNo: user.accountNo }, 7);
    await performRechargeHistory(context(), { accountNo: user.accountNo }, 30);
    const result = await executeTool('get_balance', {}, { userId: id, role: 'user', accountNo: user.accountNo, session: getSession(id).session });
    assert.match(result.error, /consent/);
    assert.equal(reads, 0);
});

const immediateTimers = () => mock.method(global, 'setTimeout', (callback) => { queueMicrotask(callback); return { unref() {} }; });
test('scheduled reminders and hourly alerts send consent once and never read DESCO', async () => {
    immediateTimers();
    delete require.cache[require.resolve('../dist/scheduler')];
    await require('../dist/scheduler').startScheduler();
    const reminder = scheduled.find(s => s.expression === '00 09 * * *');
    const hourly = scheduled.find(s => s.expression === '15 * * * *');
    assert.ok(reminder); assert.ok(hourly);
    await Promise.all([reminder.work(), hourly.work()]);
    await reminder.work(); await hourly.work();
    assert.equal(reads, 0); assert.equal(sent.length, 1);
    assert.match(sent[0][1], /briefly links/);
    assert.equal(sent[0][2].reply_markup.inline_keyboard[0][0].callback_data, 'desco_consent_continue');
    assert.ok(user.consentAskedAt instanceof Date);
});

test('only the admin own default account is exempt', async () => {
    const before = process.env.DESCO_ACCOUNT_NO;
    process.env.DESCO_ACCOUNT_NO = '12345678';
    try {
        assert.equal(needsDescoConsent(user), true);
        user.telegramId = ADMIN_CHAT_ID;
        assert.equal(needsDescoConsent(user), false);
        user.accountNo = 'different'; assert.equal(needsDescoConsent(user), true);
        delete user.accountNo; assert.equal(needsDescoConsent(user), true);
    } finally {
        if (before === undefined) delete process.env.DESCO_ACCOUNT_NO; else process.env.DESCO_ACCOUNT_NO = before;
    }
});

test('/delete and settings expose deletion; confirmation lists the data and Cancel changes nothing', async () => {
    assert.ok(BOT_COMMANDS.some(command => command.command === 'delete'));
    user.descoConsentAt = new Date();
    for (const handler of [handleMe, handleUpdate]) {
        const ctx = context(); await handler(ctx);
        assert.ok(buttons(ctx.replies[0]).some(b => b.callback_data === 'delete_data' && b.text === 'Delete my data'));
    }
    const ctx = context('/delete');
    let passed = false;
    await autoRegisterMiddleware(ctx, async () => { passed = true; await handleDelete(ctx); });
    assert.equal(passed, true);
    for (const word of ['account', 'meter', 'readings', 'schedule', 'threshold', 'AI chat history', 'support tickets', 'Telegram ID and first name', 'service updates']) assert.ok(ctx.replies[0].text.includes(word));
    assert.deepEqual(buttons(ctx.replies[0]).map(b => b.text), ['Delete, keep me updated', 'Delete everything', 'Cancel']);
    await handleCallbackQuery(context('', 'cancel'));
    await handlePrivacyCallback(context(), 'delete_data_confirm');
    assert.equal(user.accountNo, '12345678');
    assert.equal(snapshotsDeleted.length, 0); assert.equal(ticketsDeleted.length, 0);
});

test('confirmed deletion clears account data, cached readings, AI history and tickets but keeps contact identity', async () => {
    user.descoConsentAt = new Date(); user.consentAskedAt = new Date(); user.supportCode = '123456';
    user.supportCodeExpiresAt = new Date(); user.lastLowAlertReadingDate = '2026-12-01';
    appendHistory(getSession(id).session, [{ role: 'user', parts: [{ text: 'My private question' }] }]);
    const ctx = context();
    await handlePrivacyCallback(ctx, 'delete_data');
    assert.equal(snapshotsDeleted.length, 0);
    await handlePrivacyCallback(ctx, 'delete_data_confirm');
    for (const field of ['accountNo', 'meterNo', 'threshold', 'thresholdDays', 'language', 'username', 'descoConsentAt', 'consentAskedAt', 'supportCode', 'supportCodeExpiresAt', 'lastLowAlertReadingDate']) assert.equal(user[field], undefined, field);
    assert.equal(user.telegramId, id); assert.equal(user.firstName, 'Test'); assert.equal(user.lastName, undefined);
    assert.equal(user.isSubscribed, false); assert.equal(user.hourlyNotificationEnabled, false);
    assert.deepEqual(user.notificationTimes, []); assert.ok(user.dataDeletedAt instanceof Date);
    assert.equal(snapshotsDeleted.length, 1); assert.deepEqual(ticketsDeleted, [{ telegramId: id }]);
    const regex = new RegExp(snapshotsDeleted[0].key.$regex);
    assert.ok(regex.test('balance:12345678:000000000001'));
    assert.equal(regex.test('balance:another:meter'), false);
    assert.deepEqual(supportTranscript(id), []); assert.equal(userSessions.get(id), undefined);
    assert.equal(ctx.replies.at(-1).text, 'Your data has been deleted. Only your Telegram ID and first name remain for service updates.');
    assert.deepEqual(buttons(ctx.replies.at(-1)), [{ text: '🔄 Set up again', callback_data: 'return_setup' }]);
    await handleCallbackQuery(context('', 'return_setup'));
    assert.equal(userSessions.get(id).step, 'setup_welcome');
    userSessions.clear();
    await handlePrivacyCallback(ctx, 'desco_consent_continue');
    assert.equal(user.descoConsentAt, undefined);
    // /start can set the deleted user up again, including a fresh consent prompt.
    await handleNumberStep(context(), 'setup_number', '87654321');
    mock.method(usage, 'getBalanceReport', async () => ({ success: true, report: {
        data: { balance: 100, currentMonthTaka: 0, readingTime: '2026-12-01' }, usage: null, pending: null,
    } }));
    await handlePrivacyCallback(context(), 'desco_consent_continue');
    assert.equal(user.accountNo, undefined);
    await handleCallbackQuery(context('', 'number_accept'));
    await handleCallbackQuery(context('', 'setup_save'));
    assert.equal(user.accountNo, '87654321'); assert.equal(user.dataDeletedAt, undefined);
});

test('Bangla consent, settings deletion button and deletion confirmation follow the stored language', async () => {
    user.language = 'bn';
    const ctx = context();
    await handlePrivacyCallback(ctx, 'delete_data');
    assert.match(ctx.replies[0].text, /মুছে/);
    assert.deepEqual(buttons(ctx.replies[0]).map(b => b.text), ['মুছুন, সেবার আপডেট দিন', 'সব তথ্য মুছুন', 'বাতিল']);
});

test('meter-only deletion removes the meter snapshots and leaves no reminders or alerts', async () => {
    delete user.accountNo;
    await handleDelete(context());
    await handlePrivacyCallback(context(), 'delete_data_confirm');
    const pattern = new RegExp(snapshotsDeleted[0].key.$regex);
    assert.ok(pattern.test('daily::000000000001'));
    assert.equal(pattern.test('daily:another:'), false);
    immediateTimers();
    delete require.cache[require.resolve('../dist/scheduler')];
    await require('../dist/scheduler').startScheduler();
    assert.equal(scheduled.some(s => s.expression === '00 09 * * *'), false);
    await scheduled.find(s => s.expression === '15 * * * *').work();
    assert.equal(reads, 0); assert.equal(sent.length, 0);
});

test('a cleanup failure can be retried without losing the saved account identifiers', async () => {
    let attempts = 0;
    mock.method(DescoSnapshot, 'deleteMany', async () => {
        if (++attempts === 1) throw new Error('database unavailable');
        return { deletedCount: 1 };
    });
    await handleDelete(context());
    await assert.rejects(handlePrivacyCallback(context(), 'delete_data_confirm'), /database unavailable/);
    assert.equal(user.accountNo, '12345678');
    assert.equal(user.isSubscribed, false); assert.equal(user.hourlyNotificationEnabled, false);
    await handlePrivacyCallback(context(), 'delete_data_confirm');
    assert.equal(attempts, 2); assert.equal(user.accountNo, undefined);
});

test('both localized deletion results offer working setup buttons, including an unknown user after full deletion', async () => {
    for (const language of ['en', 'bn']) {
        for (const everything of [false, true]) {
            user = { telegramId: id, firstName: 'Test', language, accountNo: '12345678', descoConsentAt: new Date() };
            let removed = false;
            mock.method(UserService, 'getUser', async () => removed ? null : user);
            mock.method(UserService, 'deleteUser', async () => { removed = true; });
            let created = 0;
            mock.method(UserService, 'findOrCreate', async target => {
                assert.equal(target, id); created++; removed = false;
                user = { telegramId: id, firstName: 'Test' }; return user;
            });
            await handleDelete(context());
            const result = context();
            await handlePrivacyCallback(result, everything ? 'delete_everything_confirm' : 'delete_data_confirm');
            const reply = result.replies[0];
            assert.equal(reply.text, everything
                ? (language === 'bn' ? 'আপনার সব তথ্য মুছে ফেলা হয়েছে।' : 'All your data has been deleted.')
                : (language === 'bn' ? 'আপনার তথ্য মুছে ফেলা হয়েছে। সেবার আপডেট জানাতে শুধু Telegram ID ও প্রথম নাম রাখা হয়েছে।' : 'Your data has been deleted. Only your Telegram ID and first name remain for service updates.'));
            assert.deepEqual(buttons(reply), [{ text: everything
                ? (language === 'bn' ? '⚙️ আবার শুরু করুন' : '⚙️ Start again')
                : (language === 'bn' ? '🔄 আবার সেটআপ' : '🔄 Set up again'), callback_data: everything ? 'restart_setup' : 'return_setup' }]);
            const restart = context('', buttons(reply)[0].callback_data);
            await handleCallbackQuery(restart);
            assert.equal(created, everything ? 1 : 0);
            assert.equal(userSessions.get(id).step, 'setup_welcome');
            assert.ok(buttons(restart.replies[0]).some(b => b.callback_data === 'setup_begin'));
            await handleCallbackQuery(context('', 'setup_begin'));
            assert.equal(userSessions.get(id).step, 'desco_consent');
            assert.equal(reads, 0);
        }
    }
});

test('membership updates never register users and only update existing blocked state', async () => {
    const creates = [], writes = [];
    mock.method(UserService, 'findOrCreate', async (...args) => creates.push(args));
    mock.method(User, 'updateOne', async (...args) => { writes.push(args); update(args[1]); return { modifiedCount: 1 }; });
    let next = 0;
    for (const status of ['kicked', 'member']) {
        const ctx = context(); delete ctx.message;
        ctx.updateType = 'my_chat_member'; ctx.myChatMember = { new_chat_member: { status } };
        await autoRegisterMiddleware(ctx, async () => { next++; });
        if (status === 'kicked') assert.ok(user.blockedAt instanceof Date);
        else assert.equal(user.blockedAt, undefined);
    }
    // No existing document is also a no-op, with no upsert or registration.
    mock.method(User, 'updateOne', async () => ({ modifiedCount: 0 }));
    const absent = context(); delete absent.message; absent.updateType = 'my_chat_member';
    absent.myChatMember = { new_chat_member: { status: 'kicked' } };
    await autoRegisterMiddleware(absent, async () => {});
    assert.equal(creates.length, 0); assert.equal(next, 2);
    assert.deepEqual(writes[0][0], { telegramId: id }); assert.ok(writes[0][1].blockedAt instanceof Date);
    assert.deepEqual(writes[1], [{ telegramId: id }, { $unset: { blockedAt: '' } }]);
    assert.equal(writes.some(args => args[2]?.upsert), false);
});

for (const language of ['en', 'bn']) test(`account-only link refusal shows masked meter prompt for all reports in ${language}`, async () => {
    user.language = language; user.accountNo = '12341270'; delete user.meterNo; user.descoConsentAt = new Date();
    const failure = { success: false, reason: 'link_refused' };
    // Exercise the actual report helpers, rather than mocking away reason propagation.
    mock.method(usage, 'getBalanceReport', realReports.balance);
    mock.method(overview, 'getOverview', realReports.overview);
    mock.method(overview, 'getRecharges', realReports.recharges);
    mock.method(desco, 'fetchBalance', async () => failure);
    mock.method(desco, 'fetchDailyConsumption', async () => null);
    mock.method(desco, 'fetchRechargeHistory', async (_, __, ___, ____, onFailure) => { onFailure?.('link_refused'); return null; });
    for (const run of [c => performBalanceCheck(c, { accountNo: user.accountNo }), c => performOverview(c, { accountNo: user.accountNo }, 7), c => performRechargeHistory(c, { accountNo: user.accountNo }, 30)]) {
        const ctx = context(); await run(ctx);
        assert.match(ctx.replies[0].text, /••••1270/); assert.ok(!ctx.replies[0].text.includes('12341270'));
        assert.deepEqual(buttons(ctx.replies[0]).map(b => b.callback_data), ['number_add_meter', 'home']);
        assert.match(sent.at(-1)[1], /needs meter number/);
        if (language === 'en') assert.match(ctx.replies[0].text, /account number alone/);
        else assert.match(ctx.replies[0].text, /মিটার নম্বর/);
    }
});
