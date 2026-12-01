export const formScript = String.raw`
(() => {
    const app = window.Telegram && window.Telegram.WebApp;
    const el = id => document.getElementById(id);
    let language = app && app.initDataUnsafe.user && app.initDataUnsafe.user.language_code === 'bn' ? 'bn' : 'en';
    let times = ['09:00'];
    let days = 3;
    let loaded = false;
    let saving = false;
    let touched = false;
    let status = 'loading';
    const ascii = value => value.replace(/[০-৯]/g, digit => String('০১২৩৪৫৬৭৮৯'.indexOf(digit)));
    const numberError = () => {
        const value = ascii(el('number').value.trim());
        if (!value) return 'blank';
        if (!/^\d+$/.test(value)) return 'digits';
        return /^\d{8,14}$/.test(value) ? '' : 'length';
    };
    function updateValidity() {
        const error = numberError();
        el('number-error').textContent = touched && error ? copy[language][error] : '';
        el('number').setAttribute('aria-invalid', String(touched && Boolean(error)));
        el('save').disabled = !loaded || saving || Boolean(error) || !el('consent').checked;
    }
    function renderTimes() {
        el('times').replaceChildren();
        const options = [...new Set(['08:00', '09:00', '20:00', ...times])].sort();
        for (const time of options) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = language === 'bn' ? time.replace(/\d/g, digit => '০১২৩৪৫৬৭৮৯'[Number(digit)]) : time;
            button.setAttribute('aria-pressed', String(times.includes(time)));
            button.addEventListener('click', () => {
                if (times.includes(time)) times = times.filter(value => value !== time);
                else if (times.length < 6) times = [...times, time].sort();
                else status = 'max';
                render();
            });
            el('times').append(button);
        }
    }
    function render() {
        document.documentElement.lang = language;
        document.title = 'DESCO · ' + copy[language].title;
        document.querySelectorAll('[data-text]').forEach(node => { node.textContent = copy[language][node.dataset.text]; });
        document.querySelectorAll('[data-days]').forEach(node => node.setAttribute('aria-pressed', String(Number(node.dataset.days) === days)));
        document.querySelectorAll('[data-language]').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.language === language)));
        el('amount').textContent = Number(el('threshold').value).toLocaleString(language === 'bn' ? 'bn-BD' : 'en-US') + ' ' + copy[language].currency;
        el('status').textContent = status ? copy[language][status] || copy[language].internal : '';
        renderTimes();
        updateValidity();
    }
    function applyTheme() {
        if (!app) return;
        for (const [key, value] of Object.entries(app.themeParams || {})) {
            document.documentElement.style.setProperty('--tg-theme-' + key.replace(/_/g, '-'), value);
        }
        document.documentElement.style.colorScheme = app.colorScheme || 'light';
    }
    async function request(path, fields = {}) {
        const response = await fetch('/app/api/' + path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...fields, initData: app ? app.initData : '' })
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'internal');
        return body;
    }
    el('number').addEventListener('input', () => { touched = true; updateValidity(); });
    el('number').addEventListener('blur', () => { touched = true; updateValidity(); });
    el('consent').addEventListener('change', updateValidity);
    el('threshold').addEventListener('input', render);
    document.querySelectorAll('[data-days]').forEach(node => node.addEventListener('click', () => { days = Number(node.dataset.days); render(); }));
    document.querySelectorAll('[data-language]').forEach(node => node.addEventListener('click', () => { language = node.dataset.language; render(); }));
    el('add-time').addEventListener('click', () => {
        const value = el('custom-time').value;
        if (!value || times.includes(value)) return;
        if (times.length >= 6) status = 'max';
        else { times = [...times, value].sort(); el('custom-time').value = ''; status = ''; }
        render();
    });
    el('cancel').addEventListener('click', () => { if (app) app.close(); });
    el('form').addEventListener('submit', async event => {
        event.preventDefault();
        touched = true;
        updateValidity();
        if (el('save').disabled) return;
        saving = true;
        status = 'checking';
        el('fields').disabled = true;
        el('cancel').disabled = true;
        render();
        try {
            await request('save', { number: el('number').value, times, threshold: Number(el('threshold').value), days, language, consent: el('consent').checked });
            if (app) app.close();
        } catch (error) {
            status = Object.hasOwn(copy[language], error.message) ? error.message : 'internal';
            saving = false;
            el('fields').disabled = false;
            el('cancel').disabled = false;
            render();
        }
    });
    async function load() {
        render();
        try {
            const state = await request('state');
            language = state.language;
            times = state.subscribed ? state.times : [];
            days = [0, 3, 5].includes(state.days) ? state.days : 3;
            el('number').value = state.number;
            el('threshold').value = String(state.threshold);
            el('consent').checked = state.consented === true;
            loaded = true;
            status = '';
            el('fields').disabled = false;
        } catch (error) {
            status = Object.hasOwn(copy[language], error.message) ? error.message : 'internal';
        }
        render();
    }
    if (app) {
        app.MainButton.hide();
        app.ready();
        app.expand();
        app.onEvent('themeChanged', applyTheme);
    }
    applyTheme();
    load();
})();
`;
