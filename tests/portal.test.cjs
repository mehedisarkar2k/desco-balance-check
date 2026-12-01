require('./fixtures.cjs');
const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const fixture = name => require(`./fixtures/portal/${name}.json`);
let desco, slots, client, calls, linked, handler, logins, nextId;
function response(config, data, status = 200, headers = {}) {
    return { config, data, status, headers, statusText: String(status) };
}
beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout'] });
    for (const path of ['../dist/desco', '../dist/desco/slots', '../dist/desco/portalClient']) delete require.cache[require.resolve(path)];
    desco = require('../dist/desco'); slots = require('../dist/desco/slots'); client = require('../dist/desco/portalClient');
    process.env.DESCO_USERNAME = 'fixture-user'; process.env.DESCO_PASSWORD = 'fixture-password';
    nextId = 100000; calls = []; linked = structuredClone(fixture('accounts').accounts); logins = 0; handler = undefined;
    mock.method(axios, 'request', async config => {
        calls.push(config);
        const url = new URL(config.url), path = url.pathname.replace('/api', '');
        assert.equal(config.timeout, 30000);
        assert.ok(config.signal instanceof AbortSignal);
        assert.notEqual(config.httpsAgent.options.rejectUnauthorized, false);
        if (path === '/auth/csrf') return response(config, {}, 200, { 'set-cookie': ['XSRF-TOKEN=csrf%3Dvalue; Path=/'] });
        if (config.method !== 'GET') assert.equal(config.headers['X-XSRF-TOKEN'], 'csrf%3Dvalue');
        if (path === '/auth/login') {
            assert.deepEqual(config.data, { username: 'fixture-user', password: 'fixture-password' });
            assert.match(config.headers.Cookie, /XSRF-TOKEN=csrf%3Dvalue/);
            logins++;
            return response(config, { authenticated: true }, 200, { 'set-cookie': [`SESSION=session-${logins}; Path=/; HttpOnly`] });
        }
        assert.match(config.headers.Cookie, /SESSION=session-\d/);
        if (handler) { const result = await handler(config, path, url); if (result) return result; }
        if (path === '/accounts' && config.method === 'GET') return response(config, {
            ...fixture('accounts'), accounts: linked, canAddAccount: linked.length < 20,
            remainingAccountSlots: Math.max(0, 20 - linked.length),
        });
        if (path === '/accounts/link') {
            const account = { ...fixture('link'), accountId: nextId++, ...config.data };
            linked.push(account); return response(config, account, 201);
        }
        const unlink = path.match(/^\/accounts\/(\d+)\/link$/);
        if (unlink && config.method === 'DELETE') {
            linked = linked.filter(a => String(a.accountId) !== unlink[1]); return response(config, '', 204);
        }
        const name = path.endsWith('/balance') ? 'balance' : path.endsWith('/usage/daily') ? 'daily' :
            path.endsWith('/usage/monthly') ? 'monthly' : path.endsWith('/transactions') ? 'transactions' :
            path.endsWith('/summary') ? 'summary' : null;
        assert.ok(name, `Unexpected HTTP call: ${path}`);
        if (name === 'transactions') { assert.ok(url.searchParams.get('dateFrom')); assert.ok(url.searchParams.get('dateTo')); }
        return response(config, structuredClone(fixture(name)));
    });
});
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });

test('CSRF, cookies, one shared login and actual outbound request count', async () => {
    const result = await desco.countDescoCalls(() => Promise.all([
        client.portalRequest('GET', '/accounts'), client.portalRequest('GET', '/accounts'),
    ]));
    assert.equal(logins, 1); assert.equal(result.calls, 4);
});

test('concurrent 401s share one re-login and each call retries only once', async () => {
    let denied = 0;
    handler = (config, path) => {
        if (path === '/accounts' && config.headers.Cookie.includes('SESSION=session-1')) {
            denied++; return response(config, { errorCode: 'AUTHENTICATION_REQUIRED' }, 401);
        }
    };
    await Promise.all([client.portalRequest('GET', '/accounts'), client.portalRequest('GET', '/accounts')]);
    assert.equal(denied, 2); assert.equal(logins, 2);
    handler = config => response(config, { errorCode: 'AUTHENTICATION_REQUIRED' }, 401);
    await assert.rejects(client.portalRequest('GET', '/accounts'), { status: 401 });
    assert.equal(logins, 3);
});

test('public mappings use cumulative readings, preserve order IDs, and never cache or return tokens', async () => {
    const saved = [];
    const store = require('../dist/descoStore');
    mock.method(store, 'writeSnapshot', async (...args) => saved.push(args));
    const params = { accountNo: '12345678' };
    const balance = await desco.fetchBalance(params);
    assert.deepEqual(balance.data, { balance: 275.89, currentMonthTaka: 23.5667, readingTime: '2026-12-01' });
    const daily = await desco.fetchDailyConsumption(params, '2026-11-01', '2026-11-30');
    assert.deepEqual(daily[0], { date: '2026-11-01', consumedTaka: 40.9755, consumedUnit: 2723.5 });
    const monthly = await desco.fetchMonthlyConsumption(params, 24);
    assert.ok(monthly.some(row => row.month === '2026-11' && row.consumedUnit === 127.27));
    const recharges = await desco.fetchRechargeHistory(params, '2026-10-01', '2026-12-01');
    assert.equal(recharges[0].orderID, '000000009408');
    assert.deepEqual(recharges[0].chargeItems[0], { name: 'Demand Charge', amount: 168 });
    const info = await desco.fetchCustomerInfo(params);
    assert.equal(info.SDName, 'Kallyanpur'); assert.equal(info.sanctionLoad, 4);
    assert.doesNotMatch(JSON.stringify(info), /customerName|installationAddress|Test Customer|House 1/);
    assert.doesNotMatch(JSON.stringify([balance, daily, monthly, recharges, saved]), /token|customerName|installationAddress/);
    assert.equal((await desco.fetchBalance()).success, false);
});

const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };

test('one link serves concurrent and sequential reads, unlinking only after the renewed linger', async () => {
    linked = [];
    const params = { accountNo: 'shared' };
    await Promise.all([slots.withLinkedAccount(params, async () => 1), slots.withLinkedAccount(params, async () => 2)]);
    mock.timers.tick(59000); await flush();
    await slots.withLinkedAccount(params, async () => 3);
    mock.timers.tick(59999); await flush();
    assert.equal(calls.filter(c => c.url.endsWith('/accounts/link')).length, 1);
    assert.equal(calls.filter(c => c.method === 'DELETE').length, 0);
    mock.timers.tick(1); await flush();
    assert.equal(calls.filter(c => c.method === 'DELETE').length, 1);
    assert.equal(linked.length, 0);
});

test('slot limit unlinks leftovers, preserves a held lease and retries once', async () => {
    linked = [{ ...fixture('link'), accountId: 9, accountNo: 'leftover' }];
    await slots.withLinkedAccount({ accountNo: 'held' }, async () => 1);
    let attempts = 0;
    handler = (config, path) => {
        if (path === '/accounts/link' && config.data.accountNo === 'new' && ++attempts === 1)
            return response(config, { errorCode: 'LINKED_ACCOUNT_LIMIT_REACHED' }, 409);
    };
    await slots.withLinkedAccount({ accountNo: 'new' }, async () => 1);
    assert.equal(attempts, 2);
    assert.deepEqual(calls.filter(c => c.method === 'DELETE').map(c => new URL(c.url).pathname), ['/api/accounts/9/link']);
    assert.ok(linked.some(a => a.accountNo === 'held'));
    handler = (config, path) => path === '/accounts/link' ? response(config, { errorCode: 'LINKED_ACCOUNT_LIMIT_REACHED' }, 409) : undefined;
    const before = calls.filter(c => c.url.endsWith('/accounts/link')).length;
    await assert.rejects(slots.withLinkedAccount({ accountNo: 'still-full' }, async () => 1), { errorCode: 'LINKED_ACCOUNT_LIMIT_REACHED' });
    assert.equal(calls.filter(c => c.url.endsWith('/accounts/link')).length - before, 2);
});

test('ACCOUNT_ALREADY_LINKED reuses the existing link', async () => {
    linked = [{ ...fixture('link'), accountId: 9, accountNo: 'existing' }];
    handler = (config, path) => path === '/accounts/link' ? response(config, { errorCode: 'ACCOUNT_ALREADY_LINKED' }, 409) : undefined;
    const id = await slots.withLinkedAccount({ accountNo: 'existing' }, async a => a.accountId);
    assert.equal(id, '9');
    assert.equal(calls.filter(c => c.url.endsWith('/accounts/link')).length, 1);
    mock.timers.tick(60000); await flush();
    assert.equal(linked.length, 0);
});

test('sweep unlinks all leftovers while preserving reads and their linger', async () => {
    linked = [{ ...fixture('link'), accountId: 9, accountNo: 'leftover' }];
    let finish, entered;
    const started = new Promise(resolve => { entered = resolve; });
    const reading = slots.withLinkedAccount({ accountNo: 'busy' }, async () => {
        entered(); await new Promise(resolve => { finish = resolve; });
    });
    await started;
    assert.equal(await slots.sweepLinkedAccounts(), 1);
    assert.equal(linked.length, 1);
    mock.timers.tick(120000); await flush();
    assert.equal(linked.length, 1);
    finish(); await reading;
    assert.equal(await slots.sweepLinkedAccounts(), 0);
    mock.timers.tick(60000); await flush();
    assert.equal(linked.length, 0);
    assert.equal(await slots.sweepLinkedAccounts(), 0);
});

test('verification links meter-only numbers, classifies refusal and infrastructure failures', async () => {
    linked = [];
    assert.equal(await desco.verifyDescoNumber({ meterNo: 'meter-only' }), 'found');
    assert.deepEqual(calls.find(c => c.url.endsWith('/accounts/link')).data, { meterNo: 'meter-only' });
    handler = (config, path) => path === '/accounts/link' ? response(config, { errorCode: 'ACCOUNT_LINK_AMBIGUOUS' }, 422) : undefined;
    assert.equal(await desco.verifyDescoNumber({ meterNo: 'refused' }), 'not_found');
    handler = (config, path) => path === '/accounts/link' ? response(config, { errorCode: 'UNKNOWN_NOT_FOUND_CODE' }, 404) : undefined;
    assert.equal(await desco.verifyDescoNumber({ accountNo: 'absent' }), 'not_found');
    handler = (config, path) => path === '/accounts/link' ? response(config, {}, 500) : undefined;
    assert.equal(await desco.verifyDescoNumber({ accountNo: 'server-error' }), 'unreachable');
    handler = () => { throw Object.assign(new Error('deadline'), { code: 'ERR_CANCELED' }); };
    assert.equal(await desco.verifyDescoNumber({ accountNo: 'timeout' }), 'unreachable');
});

test('portal read failure logs only its symbolic error code once and preserves saved-copy fallback', async () => {
    const warnings = [];
    mock.method(console, 'warn', (...args) => warnings.push(args));
    handler = (config, path) => path.endsWith('/balance') ? response(config, { errorCode: 'SERVICE_UNAVAILABLE', privateNumber: '12345678' }, 503) : undefined;
    const store = require('../dist/descoStore');
    mock.method(store, 'readSnapshot', async () => ({ fetchedAt: new Date(0), payload: { data: { balance: 50, readingTime: '2026-11-30', currentMonthTaka: 0 }, prefix: 'portal' } }));
    const result = await desco.fetchBalance({ accountNo: '12345678' });
    assert.equal(result.data.balance, 50);
    const errors = warnings.filter(args => args[0] === 'DESCO portal read failed:');
    assert.equal(errors.length, 1);
    assert.equal(errors[0][1], 'SERVICE_UNAVAILABLE');
    assert.equal(errors[0][2], 'step=balance');
    assert.match(errors[0][3], /^account=/);
    assert.doesNotMatch(errors[0].join(' '), /\d{6,}/);
    assert.doesNotMatch(JSON.stringify(errors), /12345678|privateNumber|503/);
});

test('legacy summary snapshots do not expose owner identity', async () => {
    const store = require('../dist/descoStore');
    const saved = [];
    mock.method(store, 'readSnapshot', async () => ({ fetchedAt: new Date(), payload: {
        customerName: 'Private owner', installationAddress: 'Private address', tariffSolution: 'LT-A', sanctionLoad: 4,
    } }));
    mock.method(store, 'writeSnapshot', async (...args) => saved.push(args));
    const info = await desco.fetchCustomerInfo({ accountNo: '12345678' });
    assert.equal(info.sanctionLoad, 4);
    assert.equal(saved.length, 1);
    assert.doesNotMatch(JSON.stringify([info, saved]), /Private|customerName|installationAddress/);
});

test('link sends both known numbers and retains single-number bodies', async () => {
    for (const params of [{ accountNo: '12341270', meterNo: '12345678901' }, { accountNo: '12345678' }, { meterNo: '987654321' }]) {
        await slots.withLinkedAccount(params, async () => {});
        assert.deepEqual(calls.filter(c => c.url.endsWith('/accounts/link')).at(-1).data, params);
    }
});

test('link refusal survives balance and recharge failures without leaking numbers, with saved balance fallback', async () => {
    const store = require('../dist/descoStore');
    const logs = [];
    mock.method(console, 'warn', (...args) => logs.push(args));
    mock.method(console, 'error', (...args) => logs.push(args));
    mock.method(store, 'readSnapshot', async () => null);
    handler = (config, path) => path === '/accounts/link' ? response(config, { errorCode: 'NOT_FOUND' }, 404) : undefined;
    const params = { accountNo: '12341270' };
    const result = await desco.fetchBalance(params);
    assert.equal(result.success, false); assert.equal(result.reason, 'link_refused');
    let reason;
    assert.equal(await desco.fetchRechargeHistory(params, '2026-11-01', '2026-12-01', undefined, value => { reason = value; }), null);
    assert.equal(reason, 'link_refused');
    assert.doesNotMatch(JSON.stringify(logs), /12341270|1270/);
    mock.method(store, 'readSnapshot', async () => ({ fetchedAt: new Date(0), payload: { data: { balance: 50, readingTime: '2026-11-30', currentMonthTaka: 0 }, prefix: 'portal' } }));
    const saved = await desco.fetchBalance(params);
    assert.equal(saved.success, true); assert.equal(saved.data.balance, 50); assert.equal(saved.reason, undefined);
});

test('capacity, existing-link, authentication, infrastructure and read refusals do not request a meter', async () => {
    mock.method(console, 'warn', () => {}); mock.method(console, 'error', () => {});
    for (const [status, code] of [[409, 'LINKED_ACCOUNT_LIMIT_REACHED'], [409, 'ACCOUNT_ALREADY_LINKED'], [401, 'AUTHENTICATION_REQUIRED'], [503, 'NOT_FOUND']]) {
        handler = (config, path) => path === '/accounts/link' ? response(config, { errorCode: code }, status) : undefined;
        assert.equal((await desco.fetchBalance({ accountNo: `${status}${code}` })).reason, undefined);
    }
    handler = (config, path) => path.endsWith('/balance') ? response(config, { errorCode: 'NOT_FOUND' }, 404) : undefined;
    assert.equal((await desco.fetchBalance({ accountNo: 'read-failure' })).reason, undefined);
});
