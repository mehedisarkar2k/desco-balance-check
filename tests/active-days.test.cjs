const test = require('node:test');
const assert = require('node:assert/strict');
const { activeDeltas, forecastNote } = require('../dist/utils/usage');

const day = (date, kwh, taka = kwh * 8.5) => ({ date, kwh, taka, spanDays: 1 });

test('zero-use days are left out of the average and counted as skipped', () => {
    const window = [day('2026-11-16', 0), day('2026-11-17', 0), day('2026-11-18', 4), day('2026-11-19', 5)];
    const all = [day('2026-11-10', 3), day('2026-11-11', 4), day('2026-11-12', 4), day('2026-11-13', 5), day('2026-11-14', 3), ...window];
    const { deltas, skippedDays } = activeDeltas(window, all);
    assert.equal(deltas.every((d) => d.kwh > 0), true);
    assert.equal(deltas.length, 7);
    assert.equal(skippedDays, 2);
});

test('a window with enough active days is used as is', () => {
    const window = Array.from({ length: 10 }, (_, i) => day(`2026-11-${String(10 + i).padStart(2, '0')}`, i === 3 ? 0 : 4));
    const { deltas, skippedDays } = activeDeltas(window, window);
    assert.equal(deltas.length, 9);
    assert.equal(skippedDays, 1);
});

test('the forecast note says it is an estimate and names its basis', () => {
    const note = forecastNote('en', { activeDays: 7, skippedDays: 8 });
    assert.match(note, /Estimate, not exact/);
    assert.match(note, /based on 7 days of use \(8 days with no use skipped\)/);
    assert.match(forecastNote('bn', { activeDays: 7, skippedDays: 0 }), /৭|7 দিনের ব্যবহারের ভিত্তিতে/);
});
