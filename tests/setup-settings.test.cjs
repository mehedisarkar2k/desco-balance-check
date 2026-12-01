require('./fixtures.cjs');
const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { User } = require('../dist/models/User');
const { UserService } = require('../dist/services/UserService');
const { userSessions, handleStart, handleUpdate } = require('../dist/handlers/commands');
const { handleNumberStep } = require('../dist/handlers/onboarding');
const { handleCallbackQuery } = require('../dist/handlers/callbacks');
const { handleTextMessage } = require('../dist/handlers/textMessages');
const { handleDelete } = require('../dist/handlers/privacy');
const { handleLeave } = require('../dist/handlers/support');
const { showHome } = require('../dist/handlers/menu');
const { BOT_COMMANDS } = require('../dist/botCommands');
const { autoRegisterMiddleware } = require('../dist/middleware/autoRegister');
const scheduler = require('../dist/scheduler');
const store = require('../dist/descoStore');
const tickets = require('../dist/services/SupportTicketService');
const desco = require('../dist/desco');
const { takePendingConsent } = require('../dist/services/ConsentService');
let user, verifications, writes, removed;
const id = 781;
function ctx(data, edit = false) {
    const messages = [], edits = [];
    return { from: { id }, chat: { id, type: 'private' }, callbackQuery: data ? { data } : undefined,
        updateType: data ? 'callback_query' : 'message', messages, edits,
        reply: async (text, extra) => { messages.push({ text, extra }); }, answerCbQuery: async () => {},
        ...(edit ? { editMessageText: async (text, extra) => { edits.push({ text, extra }); } } : {}),
    };
}
async function tap(data) { const c = ctx(data); await handleCallbackQuery(c); return c; }
function apply(update) {
    writes.push(update);
    Object.assign(user, update.$set ?? {});
    for (const key of Object.keys(update.$unset ?? {})) delete user[key];
    for (const [key, value] of Object.entries(update)) if (!key.startsWith('$')) user[key] = value;
}
beforeEach(() => {
    userSessions.clear(); takePendingConsent(id); removed = false; writes = []; verifications = [];
    user = { telegramId: id, firstName: 'Test', lastName: 'Private', username: 'private', language: 'en',
        accountNo: '87654321', notificationTimes: ['08:00'], threshold: 250, thresholdDays: 5,
        isSubscribed: false, hourlyNotificationEnabled: false, descoConsentAt: new Date() };
    mock.method(UserService, 'getUser', async () => removed ? null : user);
    mock.method(User, 'updateOne', async (_, update) => { apply(update); return { modifiedCount: 1 }; });
    mock.method(User, 'findOneAndUpdate', async (_, update) => { apply(update); return user; });
    mock.method(User, 'deleteOne', async () => { removed = true; return { deletedCount: 1 }; });
    mock.method(scheduler, 'refreshSchedules', async () => {});
    mock.method(store, 'deleteSnapshotsFor', async () => {});
    mock.method(tickets, 'deleteTicketsFor', async () => {});
    mock.method(desco, 'verifyDescoNumber', async params => { verifications.push(params); return 'found'; });
});
afterEach(() => { mock.restoreAll(); userSessions.clear(); takePendingConsent(id); });

test('welcome, consent, ForceReply, verified review, defaults and home form one setup journey', async () => {
    delete user.accountNo; delete user.descoConsentAt;
    const start = ctx(); await handleStart(start);
    assert.match(start.messages[0].text, /Welcome/);
    assert.equal(verifications.length, 0);
    await tap('setup_begin');
    const entry = await tap('desco_consent_continue');
    assert.equal(entry.messages.at(-1).extra.reply_markup.force_reply, true);
    assert.equal(entry.messages.at(-1).extra.reply_markup.input_field_placeholder, 'Account or meter number…');
    await handleNumberStep(ctx(), 'setup_number', '12345678');
    assert.equal(user.accountNo, undefined);
    await tap('number_accept');
    const draft = userSessions.get(id);
    assert.deepEqual(draft.times, ['09:00']); assert.equal(draft.threshold, 100); assert.equal(draft.days, 3);
    assert.equal(user.accountNo, undefined);
    const saved = await tap('setup_save');
    assert.equal(user.accountNo, '12345678'); assert.deepEqual(user.notificationTimes, ['09:00']);
    assert.equal(user.threshold, 100); assert.equal(user.thresholdDays, 3);
    assert.equal(user.isSubscribed, true); assert.equal(user.hourlyNotificationEnabled, true);
    assert.match(saved.messages[0].text, /all set/);
    assert.equal(saved.messages[0].extra.reply_markup.inline_keyboard.flat().length, 6);
});

test('invalid lengths and letters never reach verification or persistence', async () => {
    for (const input of ['1234567', '123456', '123456789012345', '1234AB78', '1234 5678', '1234-5678']) {
        const c = ctx(); await handleNumberStep(c, 'setup_number', input);
        assert.match(c.messages[0].text, /digits|letters/);
    }
    assert.equal(verifications.length, 0); assert.equal(writes.length, 0);
});

test('8 digits are accounts; 9–14 digits are meters, including Bangla digits', async () => {
    for (const [input, expected] of [ ['১২৩৪৫৬৭৮', { accountNo: '12345678' }], ['123456789', { meterNo: '123456789' }], ['12345678901234', { meterNo: '12345678901234' }] ]) {
        await handleNumberStep(ctx(), 'setup_number', input);
        assert.deepEqual(verifications.at(-1), expected);
        assert.equal(user.accountNo, '87654321');
    }
});

for (const outcome of ['not_found', 'unreachable']) test(`number change keeps old number on ${outcome} and retry`, async () => {
    await tap('settings_number');
    assert.equal(verifications.length, 0);
    assert.equal(userSessions.get(id).step, 'desco_consent');
    await tap('desco_consent_continue');
    mock.method(desco, 'verifyDescoNumber', async () => outcome);
    const c = ctx(); await handleNumberStep(c, 'update_number', '12345678');
    assert.equal(user.accountNo, '87654321');
    assert.match(c.messages.at(-1).text, outcome === 'unreachable' ? /not answering/ : /not found/);
    await tap('number_accept'); assert.equal(user.accountNo, '87654321');
    await tap('cancel'); assert.equal(user.accountNo, '87654321');
});

test('replacement is saved only on confirmation and preserves preferences', async () => {
    await tap('settings_number'); await tap('desco_consent_continue');
    await handleNumberStep(ctx(), 'update_number', '123456789');
    assert.equal(user.accountNo, '87654321'); assert.equal(user.meterNo, undefined);
    const saved = await tap('number_accept');
    assert.equal(user.accountNo, undefined); assert.equal(user.meterNo, '123456789');
    assert.deepEqual(user.notificationTimes, ['08:00']); assert.equal(user.threshold, 250);
    assert.match(saved.messages[0].text, /new number is saved/); assert.match(saved.messages[0].text, /••••6789/);
});

test('Cancel during a slow verification discards its late result', async () => {
    let finish;
    mock.method(desco, 'verifyDescoNumber', () => new Promise(resolve => { finish = resolve; }));
    const c = ctx(); const pending = handleNumberStep(c, 'setup_number', '12345678');
    while (!finish) await new Promise(resolve => setImmediate(resolve));
    await tap('cancel'); finish('found'); await pending;
    assert.equal(user.accountNo, '87654321'); assert.equal(userSessions.get(id), undefined);
    assert.equal(c.messages.length, 1);
});

test('times, alert and language changes require review and confirmation then return to settings', async () => {
    await tap('settings_times'); await tap('time_20:00');
    assert.deepEqual(user.notificationTimes, ['08:00']);
    await tap('settings_review'); await tap('settings_confirm');
    assert.deepEqual(user.notificationTimes, ['08:00', '20:00']);
    assert.equal(user.isSubscribed, true);
    await tap('settings_alert'); await tap('alert_bdt_100'); await tap('alert_days_3');
    assert.equal(user.threshold, 250);
    await tap('settings_review'); await tap('settings_confirm');
    assert.equal(user.threshold, 100); assert.equal(user.thresholdDays, 3);
    await tap('settings_language'); await tap('language_bn');
    assert.equal(user.language, 'en'); await tap('settings_review');
    const c = await tap('settings_confirm'); assert.equal(user.language, 'bn');
    assert.match(c.messages[0].text, /সেটিংস/);
});

test('custom settings validate whole inputs, keep drafts until confirmation, and Cancel keeps old values', async () => {
    await tap('settings_times'); await tap('settings_custom_times');
    const c = ctx(); c.message = { text: '24:00' }; await handleTextMessage(c);
    assert.match(c.messages[0].text, /HH:MM/);
    c.message.text = '০৯:০০, ২০:০০'; await handleTextMessage(c);
    assert.deepEqual(user.notificationTimes, ['08:00']);
    await tap('cancel'); assert.deepEqual(user.notificationTimes, ['08:00']);
    await tap('settings_alert'); await tap('settings_custom_days');
    c.message.text = '5abc'; await handleTextMessage(c);
    assert.match(c.messages.at(-1).text, /0–60/);
    c.message.text = '60'; await handleTextMessage(c);
    await tap('settings_review'); await tap('settings_confirm'); assert.equal(user.thresholdDays, 60);
});

test('setup Change edits draft defaults without writing until Use these', async () => {
    delete user.accountNo;
    await handleNumberStep(ctx(), 'setup_number', '12345678'); await tap('number_accept');
    await tap('setup_change'); await tap('settings_times'); await tap('time_20:00');
    await tap('settings_review'); await tap('settings_confirm');
    assert.equal(user.accountNo, undefined); assert.deepEqual(user.notificationTimes, ['08:00']);
    await tap('setup_save'); assert.deepEqual(user.notificationTimes, ['09:00', '20:00']);
});

test('settings and home edit their navigation message and mask the number', async () => {
    const c = ctx('settings', true); await handleCallbackQuery(c);
    assert.equal(c.messages.length, 0); assert.match(c.edits[0].text, /••••4321/);
    assert.ok(!c.edits[0].text.includes('87654321'));
    await showHome(c, 'Saved summary'); assert.match(c.edits[1].text, /^Saved summary/);
    assert.deepEqual(c.edits[1].extra.reply_markup.inline_keyboard.flat().map(b => b.text), ['Balance', 'Usage', 'Recharges', 'Recharge plan', 'Settings', 'Help']);
});

test('returning after deletion gets a short welcome followed by fresh consent', async () => {
    delete user.accountNo; delete user.descoConsentAt; user.dataDeletedAt = new Date();
    const c = ctx(); await handleStart(c); assert.match(c.messages[0].text, /Welcome back/);
    assert.ok(!c.messages[0].text.includes('warn you before'));
    await tap('setup_begin'); assert.equal(userSessions.get(id).step, 'desco_consent');
    assert.equal(verifications.length, 0);
});

test('/leave is the deletion alias and the command menu has one delete entry', async () => {
    assert.equal(handleLeave, handleDelete);
    assert.equal(BOT_COMMANDS.filter(c => ['leave', 'delete'].includes(c.command)).length, 1);
    const c = ctx(); await handleLeave(c);
    assert.deepEqual(c.messages[0].extra.reply_markup.inline_keyboard.flat().map(b => b.text), ['Delete, keep me updated', 'Delete everything', 'Cancel']);
});

test('Delete everything removes the User after cleaning account data', async () => {
    let snapshots = 0, support = 0;
    mock.method(store, 'deleteSnapshotsFor', async () => { assert.equal(removed, false); snapshots++; });
    mock.method(tickets, 'deleteTicketsFor', async () => { assert.equal(removed, false); support++; });
    await handleDelete(ctx()); await tap('delete_everything_confirm');
    assert.equal(removed, true); assert.equal(snapshots, 1); assert.equal(support, 1);
    assert.equal(userSessions.get(id), undefined);
});

test('retained contact identity does not repopulate username or lastName on interaction', async () => {
    await handleDelete(ctx()); await tap('delete_data_confirm');
    assert.equal(user.username, undefined); assert.equal(user.lastName, undefined);
    mock.method(User, 'findOne', async () => user); user.save = async () => {};
    await UserService.findOrCreate(id, { firstName: 'New name', username: 'new', lastName: 'Private again' });
    assert.equal(user.firstName, 'New name'); assert.equal(user.username, undefined); assert.equal(user.lastName, undefined);
});

test('existing-user consent resumes the exact pending request and cancellation discards it', async () => {
    delete user.descoConsentAt;
    mock.method(UserService, 'findOrCreate', async () => user);
    let continued = 0;
    const c = ctx(); c.message = { text: 'show my usage for 15 days' };
    await autoRegisterMiddleware(c, async () => { continued++; }); assert.equal(continued, 0);
    await tap('desco_consent_continue'); assert.equal(continued, 1);
    delete user.descoConsentAt;
    await autoRegisterMiddleware(c, async () => { continued++; });
    await tap('cancel'); await tap('desco_consent_continue'); assert.equal(continued, 1);
    assert.equal(user.descoConsentAt, undefined);
});

test('each home button dispatches to the existing handler', async () => {
    const commands = require('../dist/handlers/commands');
    const balance = require('../dist/utils/balanceChecker');
    const ai = require('../dist/ai');
    const calls = [];
    mock.method(balance, 'performBalanceCheck', async () => { calls.push('balance'); });
    mock.method(commands, 'handleUsage', async () => { calls.push('usage'); });
    mock.method(commands, 'handleRecharges', async () => { calls.push('recharges'); });
    mock.method(commands, 'handleHelp', async () => { calls.push('help'); });
    mock.method(ai, 'handleAiMessage', async (_, text) => { assert.match(text, /recharge/); calls.push('plan'); });
    for (const data of ['home_balance', 'home_usage', 'home_recharges', 'home_plan', 'home_help']) await tap(data);
    assert.deepEqual(calls, ['balance', 'usage', 'recharges', 'plan', 'help']);
    const c = await tap('settings'); assert.match(c.messages[0].text, /Settings/);
});

test('not-found and outage branches can recover by entering another verified number', async () => {
    await tap('settings_number'); await tap('desco_consent_continue');
    let outcome = 'unreachable';
    mock.method(desco, 'verifyDescoNumber', async () => outcome);
    await handleNumberStep(ctx(), 'update_number', '12345678');
    outcome = 'found';
    await tap('number_retry'); assert.equal(user.accountNo, '87654321');
    await tap('number_accept'); assert.equal(user.accountNo, '12345678');
});

test('consent resumes a saved callback without acknowledging the expired query a second time', async () => {
    delete user.descoConsentAt;
    const balance = require('../dist/utils/balanceChecker');
    let answers = 0, reads = 0;
    mock.method(balance, 'performBalanceCheck', async () => { reads++; });
    const c = ctx('home_balance'); c.answerCbQuery = async () => { if (++answers > 1) throw new Error('query is too old'); };
    await handleCallbackQuery(c); assert.equal(reads, 0);
    await tap('desco_consent_continue'); assert.equal(reads, 1); assert.equal(answers, 1);
});

test('adding a meter verifies both numbers, preserves the account and shows the balance', async () => {
    const balance = require('../dist/utils/balanceChecker');
    const cards = [];
    mock.method(balance, 'performBalanceCheck', async (_, params) => cards.push(params));
    await tap('number_add_meter');
    assert.equal(userSessions.get(id).step, 'add_meter_number');
    await handleNumberStep(ctx(), 'add_meter_number', '12345678');
    assert.equal(verifications.length, 0);
    const c = ctx(); c.message = { text: '১২৩৪৫৬৭৮৯' };
    await handleTextMessage(c);
    assert.deepEqual(verifications, [{ accountNo: '87654321', meterNo: '123456789' }]);
    assert.equal(user.accountNo, '87654321'); assert.equal(user.meterNo, '123456789');
    assert.deepEqual(writes, [{ $set: { meterNo: '123456789' } }]);
    assert.deepEqual(cards, [{ accountNo: '87654321', meterNo: '123456789' }]);
});

for (const outcome of ['not_found', 'unreachable']) test(`adding a meter keeps saved numbers on ${outcome} and offers recovery`, async () => {
    await tap('number_add_meter');
    mock.method(desco, 'verifyDescoNumber', async params => {
        assert.deepEqual(params, { accountNo: '87654321', meterNo: '123456789' }); return outcome;
    });
    const c = ctx(); await handleNumberStep(c, 'add_meter_number', '123456789');
    assert.equal(user.accountNo, '87654321'); assert.equal(user.meterNo, undefined); assert.equal(writes.length, 0);
    assert.match(c.messages.at(-1).text, outcome === 'unreachable' ? /DESCO is busy/ : /couldn’t find/);
    assert.deepEqual(c.messages.at(-1).extra.reply_markup.inline_keyboard.flat().map(b => b.text), ['Try again', '‹ Home', 'Support']);
    await tap('number_again'); assert.equal(userSessions.get(id).step, 'add_meter_number');
});
