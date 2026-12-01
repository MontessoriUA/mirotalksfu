// Montemeet dev: опись нижней панели кнопок веба на сенсорных устройствах (аудит 01.12).
//
// Для каждого типа комнаты (тестовые комнаты реестра) и каждого устройства — педагог и студент
// на этом устройстве плюс третий участник с компьютера (кнопка вида появляется от трёх). Печатает
// видимые кнопки панели по рядам (слева направо) и пункты меню у стрелки настроек.
//
// Устройства эмулируются строкой браузера, размером и касаниями — как их видит сток MiroTalk:
// iPhone и Android-телефон — «мобильные», iPad (Safari зовётся «Macintosh») — «компьютер с
// касаниями», Android-планшет — «планшет». Поддержку показа экрана эмуляция не передаёт: Chrome на
// маке её имеет всегда.
//
// Usage: node dev-bar-audit.mjs [комната ...]   (по умолчанию — все четыре типа)
//        DEVICES=ipad,phone-ios node dev-bar-audit.mjs montemeet-smoke
import fs from 'fs';
import path from 'path';
import puppeteer from 'puppeteer-core';
// LOCAL=1 — /js/*.js и /css/*.css страницы подменяются файлами рабочей копии: проверить правку до выкладки
const LOCAL = process.env.LOCAL === '1';
const PUB = new URL('./public/', import.meta.url).pathname;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'https://meet.montessori.ua';
const UA_DESK =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
const DEVICES = {
    'phone-ios': {
        ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
        P: { width: 390, height: 844 },
        L: { width: 844, height: 390 },
        mobile: true,
        platform: 'iPhone',
    },
    'phone-android': {
        ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36',
        P: { width: 412, height: 915 },
        L: { width: 915, height: 412 },
        mobile: true,
        platform: 'Linux armv8l',
    },
    ipad: {
        ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5.2 Safari/605.1.15',
        P: { width: 820, height: 1180 },
        L: { width: 1180, height: 820 },
        mobile: false,
        platform: 'MacIntel', // iPad в Safari зовётся маком
    },
    'tablet-android': {
        // Chrome на Android-планшете по умолчанию просит «версию для компьютера» и
        // зовётся Linux (журнал nginx, сентябрь) — сток считает его компьютером
        ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
        P: { width: 800, height: 1280 },
        L: { width: 1280, height: 800 },
        mobile: false,
        platform: 'Linux armv8l',
    },
};
// тестовые комнаты реестра Бориса и их ведущие (по имени)
const ROOMS = {
    'montemeet-smoke': { type: 'music', teacher: 'Zal' },
    'montemeet-group': { type: 'anchored-group', teacher: 'Teacher' },
    'montemeet-dance': { type: 'dance', teacher: 'Teacher' },
    'montemeet-concert': { type: 'concert', teacher: 'Zal' },
};
const rooms = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(ROOMS);
const devices = (process.env.DEVICES || Object.keys(DEVICES).join(',')).split(',');
const flags = [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
    '--ignore-certificate-errors',
];
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, acceptInsecureCerts: true, args: flags });

async function open(room, name, dev) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    const d = dev && DEVICES[dev];
    if (process.env.ERRORS === '1')
        page.on('console', (m) => {
            const t = m.text();
            if (m.type() === 'error' && !/ICE candidate/.test(t)) console.error(`  [${name}/${dev || 'desk'}] ${t.slice(0, 300)}`);
        });
    await page.setUserAgent(d ? d.ua : UA_DESK);
    await page.setViewport(
        d
            ? { ...d.P, hasTouch: true, isMobile: d.mobile, deviceScaleFactor: d.mobile ? 2 : 1 }
            : { width: 1280, height: 800 },
    );
    if (d) {
        const cdp = await page.createCDPSession();
        // Платформа — вместе со строкой браузера: Chrome стенда живёт на маке, и
        // mediasoup-client, увидев «MacIntel» и касания, принимает Android за iPad
        // и не узнаёт браузер («device not supported»). На настоящем Android
        // платформа — Linux (поймано описью 01.12).
        if (d.platform) await cdp.send('Emulation.setUserAgentOverride', { userAgent: d.ua, platform: d.platform });
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        await cdp.send('Emulation.setEmulatedMedia', {
            features: [
                { name: 'pointer', value: 'coarse' },
                { name: 'hover', value: 'none' },
            ],
        });
    }
    if (LOCAL) {
        await page.setRequestInterception(true);
        page.on('request', (req) => {
            const m = /^\/(js|css)\/([A-Za-z0-9_.-]+\.(js|css))$/.exec(new URL(req.url()).pathname);
            const file = m && path.join(PUB, m[1], m[2]);
            if (file && fs.existsSync(file))
                req.respond({
                    status: 200,
                    contentType: m[3] === 'css' ? 'text/css' : 'application/javascript',
                    body: fs.readFileSync(file),
                });
            else req.continue();
        });
    }
    await page.goto(`${BASE}/join/${room}?name=${encodeURIComponent(name)}&audio=0&video=1&notify=0`, {
        waitUntil: 'networkidle2',
        timeout: 45000,
    });
    return { page, ctx, dev: d };
}

async function readBar(p) {
    return p.page.evaluate(async () => {
        const bb = document.getElementById('bottomButtons');
        if (!bb) return { нет: 'панели нет' };
        const vis = (el) => {
            const r = el.getBoundingClientRect();
            // убранное с глаз за край экрана (кнопки, ушедшие в «ещё» на телефоне) — не видно
            return (
                r.width > 2 &&
                r.height > 2 &&
                r.right > 0 &&
                getComputedStyle(el).visibility !== 'hidden' &&
                getComputedStyle(el).opacity !== '0'
            );
        };
        const btns = [...bb.querySelectorAll('button')]
            .filter((b) => vis(b) && !b.closest('#exitMenu') && !b.closest('.dropdown-menu') && !b.closest('[id$="Menu"]'))
            .map((b) => ({ id: b.id || b.className.split(' ')[0], r: b.getBoundingClientRect() }));
        const rowsMap = new Map();
        for (const b of btns) {
            const key = Math.round(b.r.top / 20);
            if (!rowsMap.has(key)) rowsMap.set(key, []);
            rowsMap.get(key).push(b);
        }
        const rows = [...rowsMap.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([, list]) => list.sort((x, y) => x.r.left - y.r.left).map((b) => b.id));
        // меню у стрелки настроек
        let menu = null;
        const tog = document.getElementById('settingsExtraToggle');
        if (tog && vis(tog)) {
            tog.click();
            await new Promise((r) => setTimeout(r, 500));
            const m = document.getElementById('settingsExtraMenu') || tog.parentElement.querySelector('.dropdown-menu, [id$="Menu"]');
            if (m) {
                menu = [...m.querySelectorAll('button, a, [role="menuitem"]')]
                    .filter(vis)
                    .map((x) => x.id || x.textContent.trim().slice(0, 30));
            }
            tog.click();
            await new Promise((r) => setTimeout(r, 300));
        }
        // меню «ещё» на телефоне (с 01.12)
        let more = null;
        const moreBtn = document.getElementById('montemeetMoreBtn');
        if (moreBtn && vis(moreBtn)) {
            moreBtn.click();
            await new Promise((r) => setTimeout(r, 300));
            more = [...document.querySelectorAll('#montemeetMoreMenu button')].map((b) => b.dataset.for);
            moreBtn.click();
        }
        const flags = {
            mobile: typeof isMobileDevice !== 'undefined' ? isMobileDevice : '?',
            tablet: typeof isTabletDevice !== 'undefined' ? isTabletDevice : '?',
            desktop: typeof isDesktopDevice !== 'undefined' ? isDesktopDevice : '?',
            displayMedia: !!navigator.mediaDevices?.getDisplayMedia,
            body: document.body.className,
        };
        // вошёл ли вообще: без входа на странице стоковая панель, и опись врёт
        const joined = /montemeet-(lesson|concert)|montemeet-teacher|montemeet-student/.test(document.body.className) || !document.querySelector('.swal2-popup');
        return { рядов: rows.length, rows, menu, more, flags, joined };
    });
}

async function setOrient(p, o) {
    await p.page.setViewport({ ...p.dev[o], hasTouch: true, isMobile: p.dev.mobile, deviceScaleFactor: p.dev.mobile ? 2 : 1 });
    await p.page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await delay(2000);
}

try {
    for (const room of rooms) {
        const { type, teacher } = ROOMS[room];
        for (const dev of devices) {
            const t = await open(room, teacher, dev);
            await delay(2500);
            const s = await open(room, 'Ученик Два', dev);
            const x = await open(room, 'Ученик Три', null);
            await delay(9000);
            for (const o of ['P', 'L']) {
                for (const [role, p] of [
                    ['педагог', t],
                    ['студент', s],
                ]) {
                    await setOrient(p, o);
                    const bar = await readBar(p);
                    console.log(JSON.stringify({ type, room, dev, o, role, ...bar }));
                }
            }
            for (const p of [x, s, t]) await p.ctx.close();
            await delay(1500);
        }
    }
} finally {
    await browser.close();
}
