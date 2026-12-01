require('./fixtures.cjs');
const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const http = require('node:http');
const { once } = require('node:events');
const { Duplex } = require('node:stream');
const { User } = require('../dist/models/User');
const { UserService } = require('../dist/services/UserService');
const { bot } = require('../dist/bot');
const desco = require('../dist/desco');
const scheduler = require('../dist/scheduler');
const usage = require('../dist/utils/usage');
const { report } = require('./fixtures.cjs');
const { validateInitData } = require('../dist/miniapp/initData');
const { loadFormState, saveForm } = require('../dist/miniapp/form');
const { handleMiniAppRequest } = require('../dist/miniapp/routes');
const { userSessions } = require('../dist/handlers/guidedSession');
const { showWelcome } = require('../dist/handlers/setup');
const id = 781;
const token = process.env.TELEGRAM_BOT_TOKEN;
let user, writes, verifications, messages, refreshes, creates;
function signed(fields = {}, signingToken = token) {
    const params = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)),
        user: JSON.stringify({ id, first_name: 'Test', language_code: 'bn' }), ...fields });
    const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
    const secret = createHmac('sha256', 'WebAppData').update(signingToken).digest();
    params.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
    return params.toString();
}
function input(overrides = {}) {
    return { number: '12345678', times: ['09:00', '20:00'], threshold: 100, days: 3, language: 'bn', consent: true, ...overrides };
}
function apply(query, update) {
    assert.equal(query.telegramId, id);
    writes.push(update);
    Object.assign(user, update.$set ?? {});
    for (const key of Object.keys(update.$unset ?? {})) delete user[key];
    for (const [key, value] of Object.entries(update)) if (!key.startsWith('$')) user[key] = value;
}
beforeEach(() => {
    writes = []; verifications = []; messages = []; refreshes = 0; creates = [];
    user = { telegramId: id, accountNo: '87654321', notificationTimes: ['08:00'], isSubscribed: false,
        threshold: 250, thresholdDays: 5, language: 'en', hourlyNotificationEnabled: false };
    mock.method(UserService, 'getUser', async userId => { assert.equal(userId, id); return user; });
    mock.method(UserService, 'findOrCreate', async (userId, identity) => {
        assert.equal(userId, id); creates.push(identity); user = { telegramId: userId, ...identity }; return user;
    });
    mock.method(User, 'updateOne', async (query, update) => { apply(query, update); return { modifiedCount: 1 }; });
    mock.method(User, 'findOneAndUpdate', async (query, update) => { apply(query, update); return user; });
    mock.method(desco, 'verifyDescoNumber', async params => { verifications.push(params); return 'found'; });
    mock.method(scheduler, 'refreshSchedules', async () => { refreshes++; });
    mock.method(bot.telegram, 'sendMessage', async (chatId, text, extra) => { messages.push({ chatId, text, extra }); });
    mock.method(usage, 'getBalanceReport', async () => { const result = report(); result.report.usage = null; return result; });
    userSessions.clear();
});
afterEach(() => { mock.restoreAll(); userSessions.clear(); });

test('initData accepts a signed user and rejects forged, incomplete, old, and malformed data', () => {
    assert.deepEqual(validateInitData(signed(), token), { id, firstName: 'Test', languageCode: 'bn' });
    const tampered = new URLSearchParams(signed()); tampered.set('user', JSON.stringify({ id: 99 }));
    assert.equal(validateInitData(tampered.toString(), token), null);
    assert.equal(validateInitData(signed(), 'wrong-token'), null);
    const missing = new URLSearchParams(signed()); missing.delete('hash');
    assert.equal(validateInitData(missing.toString(), token), null);
    assert.equal(validateInitData(signed({ auth_date: String(Math.floor(Date.now() / 1000) - 3601) }), token), null);
    assert.equal(validateInitData(signed({ user: '{bad json' }), token), null);
});

test('consent must be strictly true before any DESCO call or write', async () => {
    for (const consent of [false, undefined, 'true', 1]) {
        assert.deepEqual(await saveForm({ id }, input({ consent })), { ok: false, error: 'consent_required' });
    }
    assert.equal(verifications.length, 0); assert.equal(writes.length, 0);
});

test('validates every field on the server', async () => {
    for (const fields of [
        { number: '' }, { number: '1234567' }, { number: '123456789012345' }, { number: 'abcd5678' }, { number: 12345678 },
        { times: ['24:00'] }, { times: ['08:60'] }, { times: ['abc'] }, { times: [900] }, { times: '09:00' },
        { times: Array(7).fill('09:00') }, { threshold: 9 }, { threshold: 501 }, { threshold: 10.5 }, { threshold: '100' },
        { days: 4 }, { days: '3' }, { language: 'fr' },
    ]) {
        const result = await saveForm({ id }, input(fields));
        assert.equal(result.ok, false, JSON.stringify(fields)); assert.equal(result.error, 'invalid'); assert.ok(result.field);
    }
    assert.equal((await saveForm({ id }, null)).error, 'invalid');
    assert.equal(verifications.length, 0); assert.equal(writes.length, 0);
});

for (const outcome of ['not_found', 'unreachable', 'throw']) test(`${outcome} leaves the old number and all preferences untouched`, async () => {
    const previous = structuredClone(user);
    mock.method(desco, 'verifyDescoNumber', async () => { if (outcome === 'throw') throw new Error('test outage'); return outcome; });
    const result = await saveForm({ id }, input());
    assert.deepEqual(result, { ok: false, error: outcome === 'throw' ? 'unreachable' : outcome });
    // Only the consent for this read is recorded; number and preferences stay as they were.
    const { descoConsentAt, ...rest } = user;
    assert.ok(descoConsentAt instanceof Date);
    const { descoConsentAt: _, ...before } = previous;
    assert.deepEqual(rest, before); assert.equal(writes.length, 1); assert.equal(creates.length, 0); assert.equal(messages.length, 0);
    user = null;
    await saveForm({ id }, input());
    assert.equal(user, null); assert.equal(creates.length, 0);
});

test('found saves normalized preferences and consent, refreshes schedules, clears draft, and sends balance', async () => {
    userSessions.set(id, { step: 'setup_number' });
    assert.deepEqual(await saveForm({ id }, input({ number: '১২৩৪৫৬৭৮', times: ['২০:০০', '9:00', '09:00'] })), { ok: true });
    assert.deepEqual(verifications, [{ accountNo: '12345678' }]);
    assert.equal(user.accountNo, '12345678'); assert.equal(user.meterNo, undefined);
    assert.deepEqual(user.notificationTimes, ['09:00', '20:00']); assert.equal(user.isSubscribed, true);
    assert.equal(user.threshold, 100); assert.equal(user.thresholdDays, 3); assert.equal(user.language, 'bn');
    assert.equal(user.hourlyNotificationEnabled, true); assert.ok(user.descoConsentAt instanceof Date);
    assert.equal(refreshes, 1); assert.equal(userSessions.get(id), undefined);
    assert.equal(messages.length, 2); assert.equal(messages[0].chatId, id); assert.match(messages[0].text, /সেটআপ/);
    assert.ok(messages[1].extra.reply_markup.inline_keyboard.length);
});

test('creates missing users with Telegram first name after successful verification', async () => {
    user = null;
    await saveForm({ id, firstName: 'Test' }, input({ number: '123456789', times: [] }));
    assert.deepEqual(creates, [{ firstName: 'Test' }]); assert.deepEqual(verifications, [{ meterNo: '123456789' }]);
    assert.equal(user.meterNo, '123456789'); assert.equal(user.accountNo, undefined);
    assert.deepEqual(user.notificationTimes, ['09:00']); assert.equal(user.isSubscribed, false);
});

test('same saved account or meter skips verification, empty times turn subscription off and preserve old times', async () => {
    await saveForm({ id }, input({ number: user.accountNo, times: [], days: 0, language: 'en' }));
    assert.equal(verifications.length, 0); assert.deepEqual(user.notificationTimes, ['08:00']);
    assert.equal(user.isSubscribed, false); assert.equal(user.thresholdDays, 0); assert.match(messages[0].text, /Daily updates off/);
    user.meterNo = '123456789';
    await saveForm({ id }, input({ number: user.meterNo }));
    assert.equal(verifications.length, 0); assert.equal(user.accountNo, '87654321');
});

test('concurrent save is busy and lock is released after verification failure', async () => {
    let finish;
    mock.method(desco, 'verifyDescoNumber', () => new Promise(resolve => { finish = resolve; }));
    const first = saveForm({ id }, input());
    while (!finish) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(await saveForm({ id }, input()), { ok: false, error: 'busy' });
    finish('not_found'); await first;
    mock.method(desco, 'verifyDescoNumber', async () => 'found');
    assert.deepEqual(await saveForm({ id }, input()), { ok: true });
});

test('chat delivery failure is logged without turning a completed save into a retry', async () => {
    const errors = [];
    mock.method(console, 'error', (...args) => errors.push(args));
    mock.method(bot.telegram, 'sendMessage', async () => { throw new Error('Telegram offline'); });
    assert.deepEqual(await saveForm({ id }, input()), { ok: true });
    assert.equal(user.accountNo, '12345678'); assert.equal(errors.length, 1);
});

test('state supplies defaults without writes and preserves saved preferences', async () => {
    assert.deepEqual(await loadFormState(id), { language: 'en', number: '87654321', times: ['08:00'], subscribed: false, threshold: 250, days: 5, consented: false });
    user = null;
    assert.deepEqual(await loadFormState(id, 'bn'), { language: 'bn', number: '', times: ['09:00'], subscribed: true, threshold: 100, days: 3, consented: false });
    assert.equal(writes.length, 0);
});

test('HTTP routes authenticate, ignore body identity, limit JSON, and map save failures', async () => {
    const server = http.createServer((req, res) => {
        handleMiniAppRequest(req, res).then(handled => { if (!handled) { res.writeHead(404); res.end(); } });
    });
    // Exercise Node's HTTP parser and response serialization without binding a port.
    async function request(path, method = 'GET', body = '', type = 'application/json') {
        let response = '';
        const socket = new Duplex({
            read() {},
            write(chunk, encoding, callback) { response += chunk.toString(); callback(); },
        });
        server.emit('connection', socket);
        const done = once(socket, 'finish');
        socket.push(`${method} ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Type: ${type}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
        await done;
        const payload = response.slice(response.indexOf('\r\n\r\n') + 4);
        // Node uses chunked encoding when a response has no Content-Length.
        const text = /transfer-encoding: chunked/i.test(response) ? payload.split('\r\n').slice(1, -3).join('\r\n') : payload;
        return { status: Number(response.split(' ')[1]), json: async () => JSON.parse(text), text: async () => text };
    }
    const post = (path, body, type) => request(path, 'POST', typeof body === 'string' ? body : JSON.stringify(body), type);
    try {
        assert.equal((await post('/app/api/state', { initData: 'bad' })).status, 401);
        assert.equal((await post('/app/api/save', { ...input(), initData: 'bad' })).status, 401);
        const state = await post('/app/api/state', { initData: signed(), userId: 999, id: 999, user: { id: 999 } });
        assert.equal(state.status, 200); assert.equal((await state.json()).number, user.accountNo);
        assert.equal((await post('/app/api/save', { ...input(), initData: signed(), userId: 999, id: 999 })).status, 200);
        assert.ok(messages.every(message => message.chatId === id));
        for (const [outcome, expected] of [['not_found', 422], ['unreachable', 503]]) {
            mock.method(desco, 'verifyDescoNumber', async () => outcome);
            assert.equal((await post('/app/api/save', { ...input({ number: '11111111' }), initData: signed() })).status, expected);
        }
        assert.equal((await post('/app/api/save', { ...input({ consent: false }), initData: signed() })).status, 403);
        assert.equal((await post('/app/api/save', { ...input({ number: '' }), initData: signed() })).status, 400);
        assert.equal((await post('/app/api/state', '{}', 'text/plain')).status, 400);
        assert.equal((await post('/app/api/state', { initData: signed(), padding: 'x'.repeat(16384) })).status, 400);
        assert.equal((await post('/app/api/state', '{')).status, 400);
        const page = await request('/app'); assert.equal(page.status, 200);
        const html = await page.text(); assert.match(html, /telegram-web-app.js/); assert.ok(!html.includes('innerHTML'));
        assert.equal((await request('/other')).status, 404);
    } finally { server.closeAllConnections(); }
});

test('welcome adds a localized Mini App button only with an HTTPS URL', async () => {
    const original = process.env.RENDER_EXTERNAL_URL;
    const replies = [];
    const ctx = { from: { id }, chat: { id }, reply: async (text, extra) => replies.push(extra) };
    try {
        for (const url of ['', 'http://example.test', 'https://example.test/']) {
            process.env.RENDER_EXTERNAL_URL = url;
            await showWelcome(ctx);
            const buttons = replies.at(-1).reply_markup.inline_keyboard.flat().filter(button => button.web_app);
            assert.equal(buttons.length, url.startsWith('https://') ? 1 : 0);
            if (buttons.length) assert.equal(buttons[0].web_app.url, 'https://example.test/app');
        }
        user.language = 'bn'; await showWelcome(ctx);
        assert.equal(replies.at(-1).reply_markup.inline_keyboard.flat().find(button => button.web_app).text, 'অ্যাকাউন্ট সেট আপ করুন');
    } finally {
        if (original === undefined) delete process.env.RENDER_EXTERNAL_URL;
        else process.env.RENDER_EXTERNAL_URL = original;
    }
});
