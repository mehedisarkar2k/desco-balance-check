require('./fixtures.cjs');
const { test, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { estimatePendingRecharge, descoTime } = require('../dist/domain/pendingRecharge');
const { formatBalanceMessage, formatLowBalanceAlert, formatBalanceDetails, balanceIsLow } = require('../dist/utils/balanceCard');
const { balanceActions, balanceAction, balanceKeyboardForText } = require('../dist/utils/balanceActions');
const desco = require('../dist/desco');
const usage = require('../dist/utils/usage');
const store = require('../dist/descoStore');
const options = { language: 'en', thresholdTaka: 300, thresholdDays: 3 };
const at = new Date('2026-12-01T10:00:00+06:00');
const data = { balance: 275.89, readingTime: '2026-12-01', currentMonthTaka: 23.56 };
const recharge = { orderID: 'one', rechargeDate: '2026-12-01 09:41:00.0', totalAmount: 1500,
    energyAmount: 1267.68, chargeAmount: 232.32, orderStatus: 'Execution Successful', rechargeOperator: 'test',
    chargeItems: [{ name: 'Demand Charge', amount: 168 }, { name: 'Meter rent', amount: 40 }] };
function report(recharges = [recharge], balance = data.balance) {
    const pendingRecharge = estimatePendingRecharge(balance, data.readingTime, recharges, 34.77, at);
    return { data: { ...data, balance }, checkedAt: at, latestRecharge: recharges[0] ?? null, pendingRecharge,
        usage: { takaPerDay: 34.77, kwhPerDay: 5, daysRemaining: pendingRecharge.recharges.length ? pendingRecharge.daysRemaining : balance / 34.77,
            runoutDate: new Date(at.getTime() + 44 * 86400000), tariffAware: false, sampleDays: 14 },
        rows: [], recharges, terms: {}, pending: null };
}
afterEach(() => { mock.restoreAll(); mock.timers.reset(); });

test('pending recharge uses Dhaka time, strict reading boundary, and sums successful credits', () => {
    assert.equal(descoTime('2026-12-01'), Date.parse('2026-11-30T18:00:00Z'));
    assert.equal(descoTime('2026-12-01 09:41:00.0'), Date.parse('2026-12-01T03:41:00Z'));
    const records = [recharge,
        { ...recharge, orderID: 'two', energyAmount: 100 },
        { ...recharge, orderID: 'boundary', rechargeDate: '2026-12-01 00:00:00.0' },
        { ...recharge, orderID: 'prior', rechargeDate: '2026-11-30 23:59:59.9' },
        { ...recharge, orderID: 'failed', orderStatus: 'Execution Failed' },
        { ...recharge, orderID: 'future', rechargeDate: '2026-12-01 10:01:00.0' }];
    const estimate = estimatePendingRecharge(data.balance, data.readingTime, records, 34.77, at);
    assert.equal(estimate.recharges.length, 2);
    assert.equal(estimate.pendingCredit, 1367.68);
    assert.equal(records.length, 6);
    assert.equal(estimatePendingRecharge(data.balance, '2026-12-01T09:42:00+06:00', [recharge], 34.77, at).recharges.length, 0);
});

test('real recharge subtracts 10 hours of use: 275.89 + 1267.68 - 14.4875 = 1529.0825', () => {
    const estimate = report().pendingRecharge;
    assert.ok(Math.abs(estimate.estimatedUse - 14.4875) < 1e-9);
    assert.ok(Math.abs(estimate.expected - 1529.0825) < 1e-9);
    assert.equal(Math.round(estimate.daysRemaining), 44);
});

test('pending recharge cancels a low reading alert; no recharge and failed recharge do not', () => {
    const pending = report();
    assert.equal(balanceIsLow(pending.data, pending.usage, options, pending), false);
    for (const records of [[], [{ ...recharge, orderStatus: 'Failed' }]]) {
        const r = report(records);
        assert.equal(r.pendingRecharge.pendingCredit, 0);
        assert.equal(balanceIsLow(r.data, r.usage, options, r), true);
        const text = formatBalanceMessage(r.data, r.usage, options, undefined, null, r);
        assert.doesNotMatch(text, /Expected|not in balance yet/);
        assert.match(text, /Low balance/);
    }
});

test('all balance variants include reading, checked and recharge times, days first, and one estimate', () => {
    mock.timers.enable({ apis: ['Date'], now: at });
    const r = report();
    for (const text of [
        formatBalanceMessage(r.data, r.usage, options, 'Daily balance', null, r),
        formatLowBalanceAlert(r.data, r.usage, options, null, r),
        formatBalanceMessage(r.data, r.usage, options, undefined, null, r, true),
    ]) {
        assert.match(text, /<b>≈44 days left<\/b> incl\. today's recharge/);
        assert.ok(text.indexOf('days left') < text.indexOf('275.89 BDT'));
        assert.match(text, /Expected ≈ 1,529 BDT \(<i>estimate<\/i>\) · after charges and today's use/);
        assert.equal((text.match(/days left/g) ?? []).length, 1);
        assert.match(text, /Reading: 1 Dec 00:00 \(DESCO daily\)/);
        assert.match(text, /Checked: 10:00 today/);
        assert.match(text, /Last recharge: 1,500 BDT · 1 Dec 09:41/);
        assert.doesNotMatch(text, /⚠️|<code>|<span>/);
        assert.match(text, /recharge is on its way/);
    }
    assert.match(formatBalanceMessage(r.data, r.usage, { ...options, language: 'bn' }, undefined, null, r), /দিন বাকি.*আজকের রিচার্জসহ/);
    const old = { ...r, checkedAt: new Date('2026-11-30T10:00:00+06:00') };
    assert.match(formatBalanceMessage(r.data, r.usage, options, undefined, null, old), /Checked: 30 Nov 10:00/);
});

test('Details shows every charge and the expected calculation; Back returns the exact card, restricted to owner', () => {
    const r = report();
    const heading = 'DESCO balance';
    const keys = balanceActions(123, r, options, heading);
    const callback = keys.inline_keyboard[1][0].callback_data;
    const details = balanceAction(123, callback);
    assert.match(details.text, /Recharge total: 1,500.00 BDT/);
    assert.match(details.text, /− Demand Charge: 168.00 BDT/);
    assert.match(details.text, /− Meter rent: 40.00 BDT/);
    assert.match(details.text, /Energy credit: 1,267.68 BDT/);
    assert.match(details.text, /Estimated use since reading: 14.49 BDT/);
    assert.match(details.text, /Expected: 1,529.08 BDT/);
    const back = balanceAction(123, details.reply_markup.inline_keyboard[0][0].callback_data);
    assert.equal(back.text, formatBalanceMessage(r.data, r.usage, options, heading, null, r));
    assert.equal(balanceAction(456, callback), null);
    assert.deepEqual(balanceKeyboardForText(123, back.text), keys);
    assert.match(formatBalanceDetails(report([]), 'en'), /No recharge pending/);
});

test('getBalanceReport exposes original fetch time and latest successful recharge, and uses expected runway', async () => {
    mock.timers.enable({ apis: ['Date'], now: at });
    const checkedAt = new Date('2026-12-01T09:50:00+06:00');
    const reading = store.markFetched({ ...data }, checkedAt);
    mock.method(desco, 'fetchBalance', async () => ({ success: true, data: reading }));
    mock.method(desco, 'fetchRechargeHistory', async () => [
        { ...recharge, rechargeDate: '2026-12-01 09:59:00.0', orderStatus: 'Failed' }, recharge]);
    mock.method(desco, 'fetchDailyConsumption', async () => [
        { date: '2026-11-29', consumedTaka: 100, consumedUnit: 10 },
        { date: '2026-11-30', consumedTaka: 134.77, consumedUnit: 15 }]);
    const { report: r } = await usage.getBalanceReport({ accountNo: 'fixture' });
    assert.equal(r.checkedAt, checkedAt);
    assert.equal(r.latestRecharge, recharge);
    assert.ok(Math.abs(r.pendingRecharge.expected - 1529.0825) < 1e-6);
    assert.equal(r.usage.daysRemaining, r.pendingRecharge.expected / r.usage.takaPerDay);
});

test('saved home report reads snapshots without DESCO and preserves checked time', async () => {
    mock.timers.enable({ apis: ['Date'], now: at });
    mock.method(desco, 'fetchBalance', () => { throw Error('Live call forbidden'); });
    mock.method(store, 'readSnapshot', async key => ({ fetchedAt: at, payload: key.startsWith('balance:') ? { data: { ...data } } : key.startsWith('recharges:') ? [recharge] : [] }));
    const r = await usage.getSavedBalanceReport({ accountNo: 'fixture' });
    assert.equal(r.checkedAt.getTime(), at.getTime());
    assert.equal(r.latestRecharge.totalAmount, 1500);
});

test('scheduled low balance sends one card with actions; pending recharge suppresses hourly alert', async () => {
    const { checkAndNotifyUser } = require('../dist/scheduler');
    const { bot } = require('../dist/bot');
    const { UserService } = require('../dist/services/UserService');
    const times = require('../dist/utils/times');
    const sent = [];
    const user = { telegramId: 123, accountNo: 'fixture', language: 'en', descoConsentAt: at,
        threshold: 300, thresholdDays: 3, lastLowAlertReadingDate: '2026-12-01' };
    mock.method(bot.telegram, 'sendMessage', async (...args) => { sent.push(args); return {}; });
    mock.method(UserService, 'setLastLowAlertReadingDate', async () => {});
    mock.method(UserService, 'claimLowAlert', async () => true);
    mock.method(times, 'hourInBillingZone', () => 10);
    mock.method(usage, 'getBalanceReport', async () => ({ success: true, report: report([]) }));
    await checkAndNotifyUser(user);
    assert.equal(sent.length, 1);
    assert.match(sent[0][1], /Low balance/);
    assert.ok(sent[0][2].reply_markup.inline_keyboard.flat().some(b => b.text === 'Details'));
    sent.length = 0;
    mock.method(usage, 'getBalanceReport', async () => ({ success: true, report: report() }));
    await checkAndNotifyUser(user, true);
    assert.equal(sent.length, 0);
    await checkAndNotifyUser(user);
    assert.equal(sent.length, 1);
    assert.match(sent[0][1], /recharge is on its way/);
    assert.doesNotMatch(sent[0][1], /⚠️/);
});

test('balance fetch marks fresh, fallback and live results with their original fetch timestamps', async () => {
    mock.timers.enable({ apis: ['Date'], now: at });
    const slots = require('../dist/desco/slots');
    const portal = require('../dist/desco/portalClient');
    const fetchedAt = new Date(at.getTime() - 60000);
    const snapshot = { fetchedAt, payload: { data: { ...data }, prefix: 'portal' } };
    mock.method(store, 'readSnapshot', async () => snapshot);
    mock.method(slots, 'withLinkedAccount', async (_params, work) => work({ status: 'ACTIVE', accountId: 'fixture' }));
    mock.method(portal, 'portalRequest', async () => { throw Error('Fixture outage'); });
    let result = await desco.fetchBalance({ accountNo: 'fixture' });
    assert.equal(store.fetchedAtOf(result.data).getTime(), fetchedAt.getTime());
    snapshot.fetchedAt = new Date(at.getTime() - 86400000);
    result = await desco.fetchBalance({ accountNo: 'fixture' });
    assert.equal(store.fetchedAtOf(result.data).getTime(), snapshot.fetchedAt.getTime());
    assert.equal(store.staleAsOf(result.data).getTime(), snapshot.fetchedAt.getTime());
    mock.method(store, 'readSnapshot', async () => null);
    mock.method(store, 'writeSnapshot', async () => {});
    mock.method(portal, 'portalRequest', async () => ({ ...data, readingTime: '2026-12-01T00:00:00+06:00' }));
    result = await desco.fetchBalance({ accountNo: 'fixture' });
    assert.equal(store.fetchedAtOf(result.data).getTime(), at.getTime());
    assert.equal(result.data.readingTime, '2026-12-01T00:00:00+06:00');
});

test('Details and Back callbacks edit the same message; home shows compact time facts from saved data', async () => {
    mock.timers.enable({ apis: ['Date'], now: at });
    const { handleCallbackQuery } = require('../dist/handlers/callbacks');
    const { showHome } = require('../dist/handlers/menu');
    const { UserService } = require('../dist/services/UserService');
    const r = report();
    const user = { telegramId: 123, accountNo: 'fixture', language: 'en', descoConsentAt: at, threshold: 300, thresholdDays: 3 };
    mock.method(UserService, 'getUser', async () => user);
    mock.method(usage, 'getSavedBalanceReport', async () => r);
    const keys = balanceActions(123, r, options);
    const edits = [];
    const ctx = { from: { id: 123 }, chat: { id: 123, type: 'private' }, callbackQuery: { data: keys.inline_keyboard[1][0].callback_data },
        answerCbQuery: async () => {}, editMessageText: async (text, extra) => edits.push({ text, extra }),
        reply: async () => { throw Error('Must edit same message'); } };
    await handleCallbackQuery(ctx);
    assert.match(edits[0].text, /Recharge total/);
    ctx.callbackQuery.data = edits[0].extra.reply_markup.inline_keyboard[0][0].callback_data;
    await handleCallbackQuery(ctx);
    assert.equal(edits[1].text, formatBalanceMessage(r.data, r.usage, options, undefined, null, r));
    await showHome(ctx);
    assert.match(edits[2].text, /Reading: 1 Dec 00:00 \(DESCO daily\) · Checked: 10:00 today · Last recharge: 1,500 BDT · 1 Dec 09:41/);
});


test('every balance card starts with its title and healthy pending recharges do not show cancellation', () => {
    const healthy = report([recharge], 2000);
    const text = formatBalanceMessage(healthy.data, healthy.usage, options, undefined, null, healthy);
    assert.match(text, /^<b>🔋 DESCO balance<\/b>/);
    assert.doesNotMatch(text, /recharge is on its way|warning cancelled/);
    assert.match(formatBalanceMessage(healthy.data, healthy.usage, { ...options, language: 'bn' }, undefined, null, healthy), /^<b>🔋 ডেসকো ব্যালেন্স<\/b>/);
    assert.match(formatBalanceMessage(healthy.data, healthy.usage, options, '🔔 Daily balance', null, healthy), /^<b>🔔 Daily balance<\/b>/);
    const low = report();
    assert.match(formatBalanceMessage(low.data, low.usage, options, undefined, null, low), /Your recharge is on its way.*warning cancelled/);
});
