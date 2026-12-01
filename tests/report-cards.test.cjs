require('./fixtures.cjs');
const { test, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { overviewScreen, rechargeScreen, reportAction, reportKeyboardForText } = require('../dist/utils/reportActions');
const { saveCardPages, cardPage } = require('../dist/utils/cardPages');
const { maskNumber } = require('../dist/utils/html');
const { summarizePeriod } = require('../dist/utils/overview');
const { sanitizeTelegramHtml } = require('../dist/ai/telegramHtml');
const { handleCallbackQuery } = require('../dist/handlers/callbacks');
const { UserService } = require('../dist/services/UserService');
const entries = Array.from({ length: 26 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, taka: i + 1, kwh: (i + 1) / 2, spanDays: 1, slabChange: i === 12 }));
const payments = Array.from({ length: 13 }, (_, i) => ({ orderID: String(i), rechargeDate: `2026-11-${String(28 - i).padStart(2, '0')} 09:00:00`, totalAmount: 500 + i, energyAmount: 400 + i, chargeAmount: 100, orderStatus: i === 12 ? 'Failed <retry>' : 'Execution Successful', rechargeOperator: 'Cash & Pay' }));
const overview = { requestedDays: 30, balance: { balance: 275.89, currentMonthTaka: 23.56, readingTime: '2026-12-01' }, usage: null, period: summarizePeriod(entries), daily: null, recharges: payments };
function callback(screen, label) { return screen.rows.flat().find(b => b.text.includes(label))?.callback_data; }
function valid(screen) {
    assert.ok(screen.text.length < 4096);
    assert.ok(screen.rows.every(row => row.length <= 3));
    assert.equal(sanitizeTelegramHtml(screen.text), screen.text.trim());
}
afterEach(() => { mock.restoreAll(); mock.timers.reset(); });

test('daily pages retain all rows and notes, and Back returns the exact summary', () => {
    const summary = overviewScreen(123, overview, 'en');
    valid(summary);
    assert.match(summary.text, /Reading:.*\nChecked:.*\nLast recharge:/);
    assert.doesNotMatch(summary.text, /<pre>/);
    let screen = reportAction(123, callback(summary, 'Daily table'));
    const seen = [];
    let count = 0;
    while (screen) {
        valid(screen); count++;
        seen.push(screen.text);
        const next = callback(screen, 'Next');
        if (!next) break;
        screen = reportAction(123, next);
    }
    assert.equal(count, 3);
    for (const row of entries) assert.equal(seen.filter(text => text.split("\n").some(line => line.replace("<pre>", "").startsWith(`${Number(row.date.slice(-2))} Nov `.padEnd(10)))).length, 1);
    assert.match(seen[1], /† The slab changed/);
    assert.equal(reportAction(123, callback(screen, 'Summary')).text, summary.text);
    assert.match(reportAction(123, callback(screen, 'Previous')).text, /Page 2\/3/);
});

test('payment pagination exposes older payments without altering confirmed totals', () => {
    let screen = rechargeScreen(123, payments, 365, 'en');
    const seen = [];
    do {
        valid(screen); seen.push(screen.text);
        assert.match(screen.text, /6,?066\.00 BDT/);
        const next = callback(screen, 'Next');
        if (!next) break;
        screen = reportAction(123, next);
    } while (true);
    assert.equal(seen.length, 3);
    assert.match(seen[2], /Failed &lt;retry&gt;/);
    assert.match(seen[0], /Cash &amp; Pay/);
    for (const payment of payments) assert.equal(seen.filter(text => text.includes(`· ${payment.totalAmount.toFixed(2)} BDT</b>`)).length, 1);
});

test('report callbacks edit the same message, restrict the owner, and expire safely', async () => {
    mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T04:00:00Z') });
    mock.method(UserService, 'getUser', async () => ({ telegramId: 123, descoConsentAt: new Date(), language: 'bn' }));
    const screen = rechargeScreen(123, payments, 365, 'bn');
    assert.match(screen.text, /রিচার্জ/);
    const data = callback(screen, 'পরের');
    assert.equal(reportAction(999, data), null);
    assert.equal(reportAction(123, data.replace(/:1$/, ':-1')), null);
    const edited = [];
    const ctx = { from: { id: 123 }, chat: { id: 123, type: 'private' }, callbackQuery: { data }, answerCbQuery: async () => {}, editMessageText: async (text, extra) => edited.push({ text, extra }), reply: async () => { throw Error('Navigation must edit'); } };
    await handleCallbackQuery(ctx);
    assert.match(edited[0].text, /পৃষ্ঠা 2\/3/);
    assert.deepEqual(reportKeyboardForText(123, screen.text), { inline_keyboard: screen.rows });
    mock.timers.tick(86400001);
    assert.equal(reportAction(123, data), null);
});

test('masking exposes at most the last four digits and handles absent identifiers', () => {
    assert.equal(maskNumber('123456789012'), '••••9012');
    assert.equal(maskNumber('12345678'), '••••5678');
    assert.equal(maskNumber(), 'N/A');
});

test('transcript pages keep markup intact and are restricted to the admin who opened them', () => {
    const first = saveCardPages(42, ['<b>Ticket</b>', '<blockquote expandable>A &amp; B</blockquote>'], []);
    const data = callback(first, 'Next');
    assert.equal(cardPage(123, data), null);
    const second = cardPage(42, data);
    valid(second);
    assert.equal(second.text, '<blockquote expandable>A &amp; B</blockquote>');
    assert.equal(cardPage(42, callback(second, 'Previous')).text, first.text);
});


test('simulation explanations stay valid Telegram HTML and preserve balance time facts', () => {
    const { renderSimulationCard } = require('../dist/ai/rechargeCard');
    for (const language of ['en', 'bn']) {
        const text = renderSimulationCard({ language, today: '2026-12-01', amountBDT: 500,
            rechargeOn: '2026-12-01', away: null, balanceBDT: 275.89,
            balanceTimeFacts: 'Reading: 1 Dec 00:00\nChecked: 10:00 today\nLast recharge: 500 BDT · 1 Dec 09:00',
            before: [], after: [], balanceBeforeRecharge: 275.89, charges: { months: ['2026-12'], totalBDT: 100 },
            vatBDT: 20, powerBDT: 380, runsOutOn: '2026-12-15', runsOutWithout: '2026-12-08',
            runsOutBeforeRecharge: null, dayUnspecified: false, showBreakdown: true,
            slabs: { thresholds: [75], rates: [5, 9] }, kwhPerDay: 5, usageWindowDays: 14,
            savedCopyAsOf: null });
        assert.equal(sanitizeTelegramHtml(text), text.trim());
        assert.match(text, /Reading:.*\nChecked:.*\nLast recharge:/);
        assert.match(text, /<blockquote expandable>/);
    }
});

test('assistant HTML uses only the approved tag set without style attributes', () => {
    assert.equal(sanitizeTelegramHtml('<strong>Title</strong><span style="color:red">text</span><span class="tg-spoiler">secret</span>'), '<b>Title</b>text<tg-spoiler>secret</tg-spoiler>');
});
