require('./fixtures.cjs');
const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { User } = require('../dist/models/User');
const { Announcement } = require('../dist/models/Announcement');
const { UserService } = require('../dist/services/UserService');
const { bot, ADMIN_CHAT_ID } = require('../dist/bot');
const { CHANGELOG, formatRelease } = require('../dist/changelog');
const { buildV3Notice, releaseUserType } = require('../dist/utils/releaseNotice');
const { offerVersionAnnouncement, sendPendingAnnouncement, dismissPendingAnnouncement } = require('../dist/utils/announcer');
const { broadcast } = require('../dist/services/BroadcastService');
const { handleCallbackQuery } = require('../dist/handlers/callbacks');
const { userSessions } = require('../dist/handlers/guidedSession');
function report() {
    return { success: true, report: {
        data: { balance: 100, currentMonthTaka: 0, readingTime: '2026-12-01' },
        usage: null, pending: null, rows: [], recharges: [],
    } };
}
const { balanceAction } = require('../dist/utils/balanceActions');
const usage = require('../dist/utils/usage');
const desco = require('../dist/desco');

const users = {
    consent: { telegramId: 10, accountNo: '12345678' },
    new: { telegramId: 11 },
    deleted: { telegramId: 12, dataDeletedAt: new Date() },
    ready: { telegramId: 13, meterNo: '000000000001', descoConsentAt: new Date() },
};
const expected = {
    en: {
        consent: ['✅ Continue', '🗑 Delete my data'],
        new: ['⚙️ Set up account', '❓ Where do I find my number?'],
        deleted: ['🔄 Set up again', '🔕 Stop updates'],
        ready: ['🏠 Home', '🔋 Balance'],
    },
    bn: {
        consent: ['✅ চালিয়ে যান', '🗑 তথ্য মুছুন'],
        new: ['⚙️ অ্যাকাউন্ট সেটআপ', '❓ নম্বর কোথায় পাব?'],
        deleted: ['🔄 আবার সেটআপ', '🔕 আপডেট বন্ধ'],
        ready: ['🏠 হোম', '🔋 ব্যালেন্স'],
    },
};
const actions = {
    consent: ['release_consent_continue', 'delete_data'],
    new: ['release_setup', 'release_number_help'],
    deleted: ['return_setup', 'release_stop_updates'],
    ready: ['home', 'home_balance'],
};
const buttons = notice => notice.reply_markup.inline_keyboard.flat();
const instantTimers = () => mock.method(global, 'setTimeout', callback => { queueMicrotask(callback); return { unref() {} }; });
function ctx(id, data) {
    const replies = [];
    return { from: { id }, chat: { id, type: 'private' }, callbackQuery: { data },
        answerCbQuery: async () => {}, reply: async (text, extra) => { replies.push({ text, extra }); }, replies };
}
beforeEach(() => { mock.method(usage, 'getBalanceReport', async () => ({ success: false, error: 'offline' })); });
afterEach(() => { mock.restoreAll(); userSessions.clear(); dismissPendingAnnouncement(); });

test('release detects all four audiences, meter-only consent, and admin exemption', () => {
    for (const [type, user] of Object.entries(users)) assert.equal(releaseUserType(user), type);
    assert.equal(releaseUserType({ telegramId: 15, meterNo: '000000000001' }), 'consent');
    const previous = process.env.DESCO_ACCOUNT_NO;
    process.env.DESCO_ACCOUNT_NO = '12345678';
    try { assert.equal(releaseUserType({ telegramId: ADMIN_CHAT_ID, accountNo: '12345678' }), 'ready'); }
    finally {
        if (previous === undefined) delete process.env.DESCO_ACCOUNT_NO;
        else process.env.DESCO_ACCOUNT_NO = previous;
    }
});

test('each type has the approved localized copy and button layout; missing language defaults to English', () => {
    const typeLines = {
        en: {
            consent: '<b>One tap to turn it back on.</b> The bot links your account only while reading it and never sees your name or address.',
            new: '<b>Set up in under a minute.</b> All it needs is your account or meter number.',
            deleted: 'Your data was deleted as you asked. <b>Come back any time</b> with just your account number.',
            ready: 'Everything is ready. Your latest balance is below.',
        },
        bn: {
            consent: '<b>চালু করতে এক ট্যাপ।</b> বট শুধু ব্যালেন্স পড়ার সময় আপনার অ্যাকাউন্ট যুক্ত করে, আপনার নাম বা ঠিকানা কখনো দেখে না।',
            new: '<b>এক মিনিটে সেটআপ।</b> শুধু আপনার অ্যাকাউন্ট বা মিটার নম্বর লাগবে।',
            deleted: 'আপনার অনুরোধে তথ্য মুছে ফেলা হয়েছে। <b>যেকোনো সময় ফিরে আসুন</b>, শুধু অ্যাকাউন্ট নম্বর দিয়ে।',
            ready: 'সব প্রস্তুত। আপনার সর্বশেষ ব্যালেন্স নিচে।',
        },
    };
    for (const language of ['en', 'bn']) {
        for (const [type, user] of Object.entries(users)) {
            const notice = buildV3Notice({ ...user, language });
            assert.deepEqual(buttons(notice).map(b => b.text), expected[language][type]);
            assert.deepEqual(buttons(notice).map(b => b.callback_data), actions[type]);
            assert.deepEqual(notice.reply_markup.inline_keyboard.map(row => row.length), type === 'new' ? [1, 1] : [2]);
            assert.ok(notice.text.includes(typeLines[language][type]));
            assert.equal((notice.text.match(/<blockquote expandable>/g) ?? []).length, 1);
            assert.match(notice.text, /By Thirteen Labs Studio/);
            assert.ok(notice.text.includes(language === 'bn' ? '<b>নতুন কী</b>' : "<b>What's new</b>"));
        }
    }
    assert.deepEqual(buildV3Notice(users.consent), buildV3Notice({ ...users.consent, language: 'en' }));
    assert.equal(CHANGELOG['3.0.0'].notes, undefined);
    assert.match(formatRelease('2.1.0', CHANGELOG['2.1.0']), /🎉 DESCO Bot updated · v2.1.0/);
    assert.match(formatRelease('2.1.0', CHANGELOG['2.1.0']), /By Thirteen Labs Studio.*Say hello/);
});

test('type-1 English message matches the approved complete copy', () => {
    assert.equal(buildV3Notice(users.consent).text, `<b>🔋 DESCO Bot is back</b>
DESCO changed its system, so the bot paused for a while. It works again, with a cleaner look.

<b>One tap to turn it back on.</b> The bot links your account only while reading it and never sees your name or address.

<blockquote expandable><b>What's new</b>
🏠 Home menu with one-tap buttons
🔋 Days left first, with reading and recharge times
⚡ Today's recharge shown before DESCO adds it
📏 Estimates skip days with no use
⚙️ Settings and Delete my data in one place</blockquote>
By Thirteen Labs Studio · <a href="https://www.mehedisarkar.com/contact">Say hello</a>`);
});

test('preview counts type and stored language, and only admin Send broadcasts personalized notices', async () => {
    instantTimers();
    const audience = Object.values(users).flatMap(user => ['en', 'bn'].map((language, i) => ({ ...user, telegramId: user.telegramId * 10 + i, language })));
    const sent = [], claims = [];
    mock.method(User, 'find', filter => {
        assert.deepEqual(filter, { blockedAt: { $exists: false } });
        return { select: async () => audience };
    });
    mock.method(Announcement, 'countDocuments', async () => 0);
    mock.method(Announcement, 'create', async value => { claims.push(value); return value; });
    mock.method(Announcement, 'updateOne', async () => ({}));
    mock.method(bot.telegram, 'sendMessage', async (id, text, extra) => { sent.push({ id, text, extra }); return {}; });
    mock.method(UserService, 'getUser', async id => ({ telegramId: id, descoConsentAt: new Date() }));
    await offerVersionAnnouncement(bot);
    assert.equal(claims.length, 0);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, ADMIN_CHAT_ID);
    assert.match(sent[0].text, /8 recipients/);
    for (const label of ['Needs consent', 'Never set up', 'Deleted data', 'Ready']) assert.ok(sent[0].text.includes(`${label}: EN 1 · BN 1`));
    assert.ok(sent[0].text.includes(buildV3Notice(users.consent).text));
    assert.match(sent[0].text, /Ready: notice with 🏠 Home · 🔋 Balance, followed by a balance card/);
    assert.deepEqual(sent[0].extra.reply_markup.inline_keyboard.flat().map(b => b.callback_data), ['announce_send', 'announce_dismiss']);
    await handleCallbackQuery(ctx(12345, 'announce_send'));
    assert.equal(sent.length, 1); assert.equal(claims.length, 0);
    await handleCallbackQuery(ctx(ADMIN_CHAT_ID, 'announce_send'));
    assert.deepEqual(claims, [{ version: '3.0.0' }]);
    assert.equal(sent.length, 9);
    for (const user of audience) {
        const delivery = sent.find(message => message.id === user.telegramId);
        assert.equal(delivery.text, buildV3Notice(user).text);
        assert.deepEqual(delivery.extra.reply_markup, buildV3Notice(user).reply_markup);
    }
    await sendPendingAnnouncement(bot);
    assert.equal(sent.length, 9);
});

test('Dismiss sends no broadcast and already-announced versions have no preview', async () => {
    mock.method(User, 'find', () => ({ select: async () => [] }));
    const sent = [];
    mock.method(bot.telegram, 'sendMessage', async (...args) => { sent.push(args); });
    mock.method(Announcement, 'countDocuments', async () => 0);
    await offerVersionAnnouncement(bot);
    dismissPendingAnnouncement();
    await sendPendingAnnouncement(bot);
    assert.equal(sent.length, 1);
    mock.method(Announcement, 'countDocuments', async () => 1);
    await offerVersionAnnouncement(bot);
    assert.equal(sent.length, 1);
});

test('notice Continue edits the notice without buttons then sends the Balance card as a new message', async () => {
    const user = { ...users.consent };
    mock.method(UserService, 'getUser', async () => user);
    mock.method(User, 'updateOne', async (filter, update) => {
        assert.equal(filter.telegramId, user.telegramId);
        user.descoConsentAt = update.descoConsentAt;
        return { modifiedCount: 1 };
    });
    mock.method(usage, 'getBalanceReport', async () => { assert.ok(user.descoConsentAt); return report(); });
    mock.method(desco, 'verifyDescoNumber', async () => { throw new Error('No live DESCO calls'); });
    const context = ctx(user.telegramId, 'release_consent_continue');
    const edits = [];
    context.editMessageText = async (text, extra) => { edits.push({ text, extra }); };
    assert.equal(userSessions.size, 0);
    await handleCallbackQuery(context);
    assert.ok(user.descoConsentAt instanceof Date);
    assert.equal(edits.length, 1);
    assert.equal(edits[0].text, "✅ <b>You're all set.</b> Here is your balance today.");
    assert.deepEqual(edits[0].extra.reply_markup.inline_keyboard, []);
    assert.equal(context.replies.length, 1);
    assert.match(context.replies[0].text, /DESCO balance/);
    assertBalanceButtons(context.replies[0].extra.reply_markup, user.telegramId);
    const regular = ctx(user.telegramId, 'home_balance');
    await handleCallbackQuery(regular);
    assert.equal(regular.replies[0].text, context.replies[0].text);
});

test('notice Stop updates removes remaining user without session state and confirms in one line', async () => {
    for (const language of ['en', 'bn']) {
        const user = { ...users.deleted, language };
        mock.method(UserService, 'getUser', async () => user);
        const deleted = [];
        mock.method(User, 'deleteOne', async filter => { deleted.push(filter); return { deletedCount: 1 }; });
        const context = ctx(user.telegramId, 'release_stop_updates');
        await handleCallbackQuery(context);
        assert.deepEqual(deleted, [{ telegramId: user.telegramId }]);
        assert.equal(context.replies.length, 1);
        assert.equal(context.replies[0].text.includes('\n'), false);
        assert.match(context.replies[0].text, language === 'bn' ? /আপডেট বন্ধ/ : /Updates stopped/);
    }
});

test('stale Continue and Stop updates cannot restore deleted data or delete a reconfigured account', async () => {
    const changed = [];
    mock.method(UserService, 'acceptDescoConsent', async () => changed.push('consent'));
    mock.method(UserService, 'deleteUser', async () => changed.push('deleted'));
    mock.method(UserService, 'getUser', async () => users.deleted);
    await handleCallbackQuery(ctx(users.deleted.telegramId, 'release_consent_continue'));
    mock.method(UserService, 'getUser', async () => users.ready);
    await handleCallbackQuery(ctx(users.ready.telegramId, 'release_stop_updates'));
    assert.deepEqual(changed, []);
});

test('notice setup, number help, returning setup, and delete open existing screens without prior sessions', async () => {
    let user = { ...users.new };
    mock.method(UserService, 'getUser', async () => user);
    for (const [action, copy] of [
        ['release_setup', /briefly links/],
        ['release_number_help', /meter card or recharge SMS/],
        ['return_setup', /Welcome back/],
        ['delete_data', /Delete.*data/i],
    ]) {
        userSessions.clear();
        if (action === 'return_setup') user = { ...users.deleted };
        const context = ctx(user.telegramId, action);
        await handleCallbackQuery(context);
        assert.match(context.replies[0].text, copy);
    }
});

test('personalized broadcast retries 429 with the same buttons and marks blocked users', async () => {
    instantTimers();
    mock.method(User, 'find', () => ({ select: async () => [users.consent, users.new] }));
    const attempts = [], marked = [];
    mock.method(User, 'updateOne', async (filter, update) => { marked.push({ filter, update }); });
    mock.method(bot.telegram, 'sendMessage', async (id, text, extra) => {
        attempts.push({ id, text, extra });
        if (attempts.length === 1) throw { response: { error_code: 429, parameters: { retry_after: 0 } } };
        if (id === users.new.telegramId) throw { response: { error_code: 403 } };
    });
    assert.deepEqual(await broadcast(bot, buildV3Notice), { sent: 1, blocked: 1, failed: 0 });
    assert.deepEqual(attempts[0], attempts[1]);
    assert.deepEqual(marked[0].filter, { telegramId: users.new.telegramId });
    assert.ok(marked[0].update.blockedAt instanceof Date);
});

function assertBalanceButtons(markup, id) {
    const actions = markup.inline_keyboard.flat();
    assert.deepEqual(actions.map(b => b.text), ['↻ Check again', '💡 Recharge plan', 'Details', '‹ Home']);
    assert.deepEqual(actions.filter(b => !b.callback_data.startsWith('balance_details:')).map(b => b.callback_data), ['home_balance', 'home_plan', 'home']);
    assert.ok(balanceAction(id, actions[2].callback_data));
}

test('ready recipients get notice followed immediately by their balance card, with both sends paced', async () => {
    const gaps = [];
    mock.method(global, 'setTimeout', (callback, ms) => { gaps.push(ms); queueMicrotask(callback); return { unref() {} }; });
    const audience = [{ ...users.ready, threshold: 250, thresholdDays: 5 }, users.new];
    mock.method(User, 'find', () => ({ select: async () => audience }));
    mock.method(usage, 'getBalanceReport', async params => {
        assert.deepEqual(params, { accountNo: undefined, meterNo: users.ready.meterNo });
        return report();
    });
    const sent = [];
    mock.method(bot.telegram, 'sendMessage', async (id, text, extra) => { sent.push({ id, text, extra }); });
    assert.deepEqual(await broadcast(bot, buildV3Notice), { sent: 2, blocked: 0, failed: 0 });
    assert.deepEqual(sent.map(m => m.id), [users.ready.telegramId, users.ready.telegramId, users.new.telegramId]);
    assert.equal(sent[0].text, buildV3Notice(users.ready).text);
    assertBalanceButtons(sent[1].extra.reply_markup, users.ready.telegramId);
    assert.deepEqual(gaps, [50, 50, 50]);
});

test('failed or throwing balance reads during broadcast send only notices and log the skipped cards', async () => {
    for (const throws of [false, true]) {
        instantTimers();
        mock.method(User, 'find', () => ({ select: async () => [users.ready, users.new] }));
        mock.method(usage, 'getBalanceReport', async () => { if (throws) throw new Error('offline'); return { success: false, error: 'offline' }; });
        const sent = [], logs = [];
        mock.method(console, 'error', (...args) => logs.push(args));
        mock.method(bot.telegram, 'sendMessage', async (id, text) => { sent.push({ id, text }); });
        assert.deepEqual(await broadcast(bot, buildV3Notice), { sent: 2, blocked: 0, failed: 0 });
        assert.deepEqual(sent.map(m => m.text), [buildV3Notice(users.ready).text, buildV3Notice(users.new).text]);
        assert.equal(logs.length, 1);
    }
});

test('Continue failure keeps the completed notice and sends the friendly error with Home', async () => {
    const user = { ...users.consent, language: 'bn' };
    mock.method(UserService, 'getUser', async () => user);
    mock.method(UserService, 'acceptDescoConsent', async () => { user.descoConsentAt = new Date(); });
    mock.method(bot.telegram, 'sendMessage', async () => ({}));
    const context = ctx(user.telegramId, 'release_consent_continue');
    const edits = [];
    context.editMessageText = async (text, extra) => edits.push({ text, extra });
    await handleCallbackQuery(context);
    assert.equal(edits[0].text, '✅ <b>সব প্রস্তুত।</b> আজকের ব্যালেন্স নিচে।');
    assert.deepEqual(edits[0].extra.reply_markup.inline_keyboard, []);
    assert.equal(context.replies.length, 1);
    assert.match(context.replies[0].text, /তথ্য আনা যায়নি/);
    assert.ok(context.replies[0].extra.reply_markup.inline_keyboard.flat().some(b => b.callback_data === 'home'));
});

test('Cancel from notice or consent deletion returns to the same prompt with Continue and Delete', async () => {
    for (const language of ['en', 'bn']) {
        for (const source of ['notice', 'consent']) {
            const user = { ...users.consent, language };
            mock.method(UserService, 'getUser', async () => user);
            const prompt = source === 'notice' ? buildV3Notice(user) : (() => {
                const p = require('../dist/utils/privacyText').consentMessage(language);
                return { text: p.text, reply_markup: p.extra.reply_markup };
            })();
            const deletion = ctx(user.telegramId, 'delete_data');
            deletion.callbackQuery.message = prompt;
            await handleCallbackQuery(deletion);
            assert.match(deletion.replies[0].text, language === 'bn' ? /মুছবেন/ : /Delete my data/);
            const cancelled = ctx(user.telegramId, 'cancel');
            await handleCallbackQuery(cancelled);
            assert.equal(cancelled.replies[0].text, prompt.text);
            assert.deepEqual(cancelled.replies[0].extra.reply_markup.inline_keyboard.flat().map(b => b.callback_data), ['release_consent_continue', 'delete_data']);
            assert.equal(user.descoConsentAt, undefined);
        }
    }
});

test('ready cards still follow a retried notice and card retries preserve the same Details button', async () => {
    instantTimers();
    mock.method(User, 'find', () => ({ select: async () => [users.ready] }));
    mock.method(usage, 'getBalanceReport', async () => report());
    const attempts = [];
    mock.method(bot.telegram, 'sendMessage', async (id, text, extra) => {
        attempts.push({ id, text, extra });
        if (attempts.length === 1 || attempts.length === 3) throw { response: { error_code: 429, parameters: { retry_after: 0 } } };
    });
    assert.deepEqual(await broadcast(bot, buildV3Notice), { sent: 1, blocked: 0, failed: 0 });
    assert.equal(attempts.length, 4);
    assert.deepEqual(attempts[0], attempts[1]);
    assert.deepEqual(attempts[2], attempts[3]);
    assertBalanceButtons(attempts[3].extra.reply_markup, users.ready.telegramId);
});
