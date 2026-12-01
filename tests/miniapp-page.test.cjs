require('./fixtures.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { miniAppPage } = require('../dist/miniapp/page');

function element(dataset = {}) {
    return { dataset, value: '', textContent: '', checked: false, disabled: false, children: [], attributes: {}, listeners: {},
        style: { setProperty() {} },
        setAttribute(key, value) { this.attributes[key] = value; },
        addEventListener(name, listener) { this.listeners[name] = listener; },
        append(child) { this.children.push(child); },
        replaceChildren() { this.children = []; },
    };
}
async function page(consented = false) {
    const ids = ['number', 'number-error', 'times', 'custom-time', 'add-time', 'threshold', 'amount', 'consent', 'status', 'save', 'cancel', 'form', 'fields'];
    const elements = Object.fromEntries(ids.map(id => [id, element()]));
    elements.threshold.value = '100';
    const days = [3, 5, 0].map(value => element({ days: String(value) }));
    const languages = ['en', 'bn'].map(value => element({ language: value }));
    const labels = [...miniAppPage.matchAll(/data-text="([^"]+)"/g)].map(match => element({ text: match[1] }));
    const document = { documentElement: element(), getElementById: id => elements[id], createElement: () => element(),
        querySelectorAll: selector => ({ '[data-text]': labels, '[data-days]': days, '[data-language]': languages })[selector] };
    let closeCount = 0;
    const calls = [];
    let saveResponse = async () => ({ ok: true, json: async () => ({ ok: true }) });
    const app = { initData: 'signed-test', initDataUnsafe: { user: {} }, themeParams: {}, MainButton: { hide() {} },
        ready() {}, expand() {}, onEvent() {}, close() { closeCount++; } };
    const fetch = async (url, options) => {
        calls.push({ url, body: JSON.parse(options.body) });
        if (url.endsWith('save')) return saveResponse();
        return { ok: true, json: async () => ({ language: 'en', number: '', times: ['09:00'], subscribed: true, threshold: 100, days: 3, consented }) };
    };
    const script = miniAppPage.match(/<script>([\s\S]*)<\/script>/)[1];
    vm.runInNewContext(script, { document, window: { Telegram: { WebApp: app } }, fetch });
    await new Promise(resolve => setImmediate(resolve));
    return { elements, days, languages, labels, calls, closed: () => closeCount,
        respond: handler => { saveResponse = handler; },
        submit: () => elements.form.listeners.submit({ preventDefault() {} }),
    };
}

test('page requires consent and valid digits, translates form, and enforces six reminder times', async () => {
    const ui = await page();
    const e = ui.elements;
    assert.equal(e.consent.checked, false); assert.equal(e.save.disabled, true);
    e.number.listeners.blur(); assert.match(e['number-error'].textContent, /Enter/);
    for (const [value, error] of [['1234567', /8 digits/], ['abc12345', /digits only/]]) {
        e.number.value = value; e.number.listeners.input(); assert.match(e['number-error'].textContent, error);
    }
    e.number.value = '১২৩৪৫৬৭৮'; e.number.listeners.input(); assert.equal(e.save.disabled, true);
    e.consent.checked = true; e.consent.listeners.change(); assert.equal(e.save.disabled, false);
    ui.languages[1].listeners.click();
    assert.equal(ui.labels.find(label => label.dataset.text === 'save').textContent, 'সেভ করুন');
    assert.match(ui.labels.find(label => label.dataset.text === 'consent').textContent, /ব্যালেন্স/);
    for (const time of ['01:00', '02:00', '03:00', '04:00', '05:00', '06:00']) {
        e['custom-time'].value = time; e['add-time'].listeners.click();
    }
    assert.match(e.status.textContent, /৬/);
    await ui.submit();
    assert.equal(ui.calls.at(-1).body.times.length, 6); assert.equal(ui.closed(), 1);
});

test('page carries prior consent, preserves choices on failed verification, and closes after successful retry', async () => {
    const ui = await page(true);
    const e = ui.elements;
    assert.equal(e.consent.checked, true);
    e.number.value = '12345678'; e.number.listeners.input();
    e.threshold.value = '200'; e.threshold.listeners.input();
    ui.days[1].listeners.click();
    for (const error of ['not_found', 'unreachable']) {
        let finish;
        ui.respond(() => new Promise(resolve => { finish = resolve; }));
        const pending = ui.submit();
        assert.match(e.status.textContent, /Checking your number with DESCO/);
        assert.equal(e.fields.disabled, true); assert.equal(e.save.disabled, true);
        finish({ ok: false, json: async () => ({ error }) }); await pending;
        assert.match(e.status.textContent, error === 'not_found' ? /Number not found/ : /DESCO is not answering/);
        assert.equal(e.number.value, '12345678'); assert.equal(e.threshold.value, '200');
        assert.equal(e.consent.checked, true); assert.equal(ui.days[1].attributes['aria-pressed'], 'true');
        assert.equal(e.fields.disabled, false); assert.equal(e.save.disabled, false); assert.equal(ui.closed(), 0);
    }
    ui.respond(async () => ({ ok: true, json: async () => ({ ok: true }) }));
    await ui.submit();
    assert.equal(ui.closed(), 1);
    assert.deepEqual(ui.calls.at(-1).body, { number: '12345678', times: ['09:00'], threshold: 200, days: 5, language: 'en', consent: true, initData: 'signed-test' });
});
