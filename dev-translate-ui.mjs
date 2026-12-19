// Montemeet dev: интерфейс «перевода одному» в браузере (решения Ивана 01.12, TRANSLATE.md §12).
//
// Поднимает свой сервер (как dev-translate-room.mjs: рабочая копия, настоящий поставщик, комната spec-lesson
// или spec-concert) и три браузера: педагог и два студента. Проверяет панель педагога («Кому: всем /
// выбранным», кнопка «Участники и языки»), метки языка у студентов в списке участников и что выбор в метке
// доходит до студента. Снимки — в OUT.
//
// Запуск: OUT=/папка node dev-translate-ui.mjs [lesson|concert]
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

process.env.DOTENV_CONFIG_QUIET = 'true';
try {
    process.loadEnvFile(path.join(import.meta.dirname, '.env'));
} catch {
    /* .env может не быть */
}
const MODE = process.argv[2] || 'lesson';
const PORT = 3017;
const BASE = `https://localhost:${PORT}`;
const ROOM = MODE === 'concert' ? 'spec-concert' : 'spec-lesson';
const TEACHER = MODE === 'concert' ? 'Zal' : 'Teacher';
const OUT = process.env.OUT || '/tmp';
const HERE = import.meta.dirname;
const PHRASES = path.resolve(HERE, '..', 'Montemeet', 'app-spec', 'translate-phrases');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// MM_TRANSLATE_MOCK=1 — без ключа и без денег: заглушка поставщика (dev-translate-mock.mjs, 20.12)
const MOCK =
    process.env.MM_TRANSLATE_MOCK === '1'
        ? await (await import('./dev-translate-mock.mjs')).startMock({ port: 3397, log: () => {} })
        : null;

async function startServer() {
    const env = {
        ...process.env,
        SERVER_LISTEN_PORT: String(PORT),
        SERVER_HOST_URL: BASE,
        SFU_MIN_PORT: '41600',
        SFU_MAX_PORT: '41700',
        TRANSLATE_URL: MOCK ? MOCK.url : process.env.TRANSLATE_QWEN_URL || 'wss://ap-southeast-1.maas.qwencloudapi.com/api-ws/v1/realtime',
        TRANSLATE_MODEL: process.env.TRANSLATE_QWEN_MODEL || 'qwen3.8-livetranslate-flash-realtime',
        TRANSLATE_KEY: MOCK ? 'mock' : process.env.TRANSLATE_QWEN_KEY || '',
        TRANSLATE_ROOMS: ROOM,
        TRANSLATE_GLOSSARY: path.join(PHRASES, 'phrases.json'),
    };
    const child = spawn(process.execPath, ['app/src/Server.js'], { cwd: HERE, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => {
        out += d;
        if (process.env.DEBUG && /Translate|Error|TypeError/.test(String(d)))
            console.log('  [сервер]', String(d).replace(/\x1b\[[0-9;]*m/g, '').slice(0, 300).replace(/\n/g, ' '));
    });
    child.stderr.on('data', (d) => {
        out += d;
        if (process.env.DEBUG) console.log('  [сервер!]', String(d).slice(0, 300).replace(/\n/g, ' '));
    });
    const started = Date.now();
    while (Date.now() - started < 30000) {
        try {
            const res = await fetch(`${BASE}/config`);
            if (res.ok) return child;
        } catch {
            /* ещё не поднялся */
        }
        if (child.exitCode !== null) break;
        await delay(500);
    }
    child.kill('SIGKILL');
    throw new Error('сервер не поднялся: ' + out.slice(-400));
}

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const server = await startServer();
const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    acceptInsecureCerts: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio', '--ignore-certificate-errors'],
});
// PHONE=1 — педагог с телефона (iPhone): список участников открывается из меню «ещё»
async function open(name, phone = false) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    if (phone) {
        const ua =
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
        const cdp = await page.createCDPSession();
        await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua, platform: 'iPhone' });
        await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
        await cdp.send('Emulation.setEmulatedMedia', {
            features: [
                { name: 'pointer', value: 'coarse' },
                { name: 'hover', value: 'none' },
            ],
        });
        await page.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE });
        await page.goto(`${BASE}/join/${ROOM}?name=${encodeURIComponent(name)}&audio=1&video=1&notify=0`, {
            waitUntil: 'networkidle2',
            timeout: 45000,
        });
        return page;
    }
    if (process.env.DEBUG)
        page.on('console', (m) => {
            if ((m.type() === 'error' && !/ICE|favicon/.test(m.text())) || /перевод|Translate|translate/.test(m.text()))
                console.log(`  [${name}] ${m.text().slice(0, 200)}`);
        });
    await page.setViewport({ width: 1280, height: 800 });
    // «HeadlessChrome» mediasoup-client не узнаёт — вход срывается
    await page.setUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36'
    );
    // тихая проба входа (MontemeetSso.js) уводит на /mm/sso — его отвечает кабинет, а здесь кабинета нет
    await page.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE });
    await page.goto(`${BASE}/join/${ROOM}?name=${encodeURIComponent(name)}&audio=1&video=1&notify=0`, {
        waitUntil: 'networkidle2',
        timeout: 45000,
    });
    return page;
}
const results = {};
try {
    const t = await open(TEACHER, process.env.PHONE === '1');
    await delay(2500);
    const a = await open('PupilA');
    const b = await open('PupilB');
    await delay(8000);

    // OLDFLOW=1 — только включить «всем» и посмотреть, включился ли студент (сверка со старым кодом)
    if (process.env.OLDFLOW) {
        for (const p of [a, b])
            await p.evaluate(() => {
                window.__ev = [];
                socket.onAny((e, d) => /translate/i.test(e) && window.__ev.push(e + ' ' + JSON.stringify(d).slice(0, 60)));
            });
        await t.evaluate(() => document.getElementById('mmTrBtn')?.click());
        await delay(400);
        await t.evaluate(() => {
            const sw = document.getElementById('mmTrOn');
            sw.checked = true;
            sw.dispatchEvent(new Event('change'));
        });
        await delay(5000);
        console.log('старый ход: Б получил', await b.evaluate(() => window.__ev.join(' | ')));
        console.log('педагог:', await t.evaluate(() => document.getElementById('mmTrNote')?.textContent));
        throw new Error('конец сверки');
    }
    // панель перевода педагога
    await t.evaluate(() => document.getElementById('mmTrBtn')?.click());
    await delay(600);
    const panel = await t.evaluate(() => ({
        whom: !document.getElementById('mmTrWhomRow')?.hidden,
        people: !document.getElementById('mmTrPeopleBtn')?.hidden,
        mode: document.querySelector('#mmTrWhomRow [aria-pressed="true"]')?.dataset.mode,
    }));
    results.панельКому = panel.whom && panel.people;
    if (process.env.DEBUG)
        console.log(
            await t.evaluate(() => ({
                btn: !!document.getElementById('mmTrBtn'),
                btnHidden: document.getElementById('mmTrBtn')?.hidden,
                panel: !!document.getElementById('mmTrPanel'),
                row: document.getElementById('mmTrWhomRow')?.outerHTML?.slice(0, 200),
                body: document.body.className,
            }))
        );
    results.умолчание = panel.mode;
    await t.screenshot({ path: path.join(OUT, `tr-ui-${MODE}-panel.png`) });

    // «выбранным» (на концерте уже)
    if (panel.mode !== 'selected') {
        await t.evaluate(() => document.querySelector('#mmTrWhomRow [data-mode="selected"]').click());
        await delay(800);
    }
    results.режимВыбранным = await t.evaluate(
        () => document.querySelector('#mmTrWhomRow [aria-pressed="true"]')?.dataset.mode === 'selected'
    );

    // в список участников из панели
    await t.evaluate(() => document.getElementById('mmTrPeopleBtn').click());
    await delay(1500);
    if (process.env.DEBUG)
        console.log(
            'окно списка:',
            await t.evaluate(() => {
                const c = document.getElementById('chatRoom');
                const r = c?.getBoundingClientRect();
                return {
                    cls: c?.className,
                    w: Math.round(r?.width || 0),
                    btn: getComputedStyle(document.getElementById('mmTrBtn')).display,
                    body: document.body.className,
                };
            })
        );
    const chips = await t.evaluate(() =>
        [...document.querySelectorAll('#participantsList > li .mmTrChip')].map((c) => ({
            who: c.closest('li').dataset.toName,
            text: c.querySelector('.mmTrChipText').textContent,
        }))
    );
    results.меткиУСтудентов = chips.length === 2 && chips.every((c) => c.text === 'без перекладу');
    results.меток = chips.map((c) => `${c.who}:${c.text}`).join(' ');

    // Б — китайский
    await t.evaluate(() => {
        const li = [...document.querySelectorAll('#participantsList > li')].find((l) => l.dataset.toName === 'PupilB');
        const sel = li.querySelector('.mmTrChip select');
        sel.value = 'zh';
        sel.dispatchEvent(new Event('change'));
    });
    await delay(1200);
    results.меткаБ = await t.evaluate(() => {
        const li = [...document.querySelectorAll('#participantsList > li')].find((l) => l.dataset.toName === 'PupilB');
        return li?.querySelector('.mmTrChipText')?.textContent;
    });
    await t.screenshot({ path: path.join(OUT, `tr-ui-${MODE}${process.env.PHONE === '1' ? '-phone' : ''}-list.png`) });
    // для сравнения — строка без метки
    if (process.env.NOCHIP) {
        await t.evaluate(() => document.querySelectorAll('.mmTrChip').forEach((c) => (c.style.display = 'none')));
        await t.screenshot({ path: path.join(OUT, `tr-ui-${MODE}-list-nochip.png`) });
        await t.evaluate(() => document.querySelectorAll('.mmTrChip').forEach((c) => (c.style.display = '')));
    }

    if (process.env.DEBUG)
        for (const p of [a, b])
            await p.evaluate(() => {
                window.__ev = [];
                socket.onAny((e, d) => /translate/i.test(e) && window.__ev.push(e + ' ' + JSON.stringify(d).slice(0, 80)));
            });
    // включаем перевод
    await t.evaluate(() => document.getElementById('mmTrBtn')?.click());
    await delay(400);
    await t.evaluate(() => {
        const sw = document.getElementById('mmTrOn');
        sw.checked = true;
        sw.dispatchEvent(new Event('change'));
    });
    await delay(5000);
    const stateOf = (p) =>
        p.evaluate(() => ({
            on: document.getElementById('mmTrBtn')?.dataset.on,
            lang: document.getElementById('mmTrLangStudent')?.value,
        }));
    const sa = await stateOf(a);
    const sb = await stateOf(b);
    results.выбранномуВключили = sb.on === '1' && sb.lang === 'zh';
    if (process.env.DEBUG) {
        console.log('A', JSON.stringify(sa), 'B', JSON.stringify(sb));
        console.log('события Б:', await b.evaluate(() => window.__ev.join(' | ')));
        console.log('педагог:', await t.evaluate(() => document.getElementById('mmTrNote')?.textContent));
    }
    results.невыбранномуНет = sa.on !== '1';
    await b.screenshot({ path: path.join(OUT, `tr-ui-${MODE}-pupilB.png`) });

    // после включения метки показывают, кто слушает
    const after = await t.evaluate(() =>
        [...document.querySelectorAll('#participantsList > li .mmTrChip')].map(
            (c) => `${c.closest('li').dataset.toName}:${c.querySelector('.mmTrChipText').textContent}`
        )
    );
    results.меткиПослеВключения = after.join(' ');
    // кнопки микрофона, камеры и экрана стоят там же, где в стоке — сразу под
    // статусом (Иван, 05.12: съехали вниз)
    results.кнопкиНаМесте = await t.evaluate(() =>
        [...document.querySelectorAll('#participantsList > li')]
            .filter((li) => li.querySelector('.mmTrChip'))
            .every((li) => {
                const status = li.querySelector('.chat-peer-status-text, .about .status');
                const btn = li.querySelector('.about-buttons button, .about-buttons i');
                if (!status || !btn) return false;
                return btn.getBoundingClientRect().top - status.getBoundingClientRect().bottom < 24;
            })
    );
    // метка — в одной строке с кнопками микрофона, камеры и экрана (Иван, 05.12)
    results.меткиВСтрокеКнопок = await t.evaluate(() =>
        [...document.querySelectorAll('#participantsList > li .mmTrChip')].every((c) => {
            const btn = c.parentElement.querySelector('button, i');
            if (!btn) return false;
            const a = btn.getBoundingClientRect();
            const b = c.getBoundingClientRect();
            return Math.abs(a.top + a.height / 2 - (b.top + b.height / 2)) < 8;
        })
    );
} finally {
    console.log(JSON.stringify(results, null, 1));
    await browser.close();
    server.kill('SIGTERM');
    if (MOCK) await MOCK.close();
}
