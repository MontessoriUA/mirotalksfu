// Montemeet dev: снимки веба на планшете (iPad) — записка моба ВЕБУ-ПЛАНШЕТ (30.11).
//
// Комната montemeet-smoke: педагог «Zal» (ведущий по имени), два ученика с компьютеров и планшет —
// iPad (Safari-строка «Macintosh» + касания), который бывает то учеником, то педагогом. Снимки —
// в вертикальной и в альбомной. LOCAL=1 подменяет /js/*.js и /css/*.css страницы файлами из
// рабочей копии — смотреть правку до выкладки.
//
// Usage: LOCAL=1 OUT=/папка/снимков node dev-tablet-shots.mjs [group-student|group-teacher|prejoin|solo] [base]
import fs from 'fs';
import path from 'path';
import puppeteer from 'puppeteer-core';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MODE = process.argv[2] || 'group-student';
const BASE = process.argv[3] || 'https://meet.montessori.ua';
const ROOM = process.env.ROOM || 'montemeet-smoke';
const OUT = process.env.OUT || '/tmp';
const LOCAL = process.env.LOCAL === '1';
const PUB = new URL('./public/', import.meta.url).pathname;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
const IPAD_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5.2 Safari/605.1.15';
const PORTRAIT = { width: 820, height: 1180 };
const LANDSCAPE = { width: 1180, height: 820 };
const flags = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--ignore-certificate-errors'];
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, acceptInsecureCerts: true, args: flags });

async function open(name, { tablet = false, size = PORTRAIT, join = true } = {}) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setUserAgent(tablet ? IPAD_UA : UA);
    await page.setViewport(tablet ? { ...size, hasTouch: true, isMobile: false } : { width: 1280, height: 800 });
    if (tablet) {
        const cdp = await page.createCDPSession();
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'pointer', value: 'coarse' }, { name: 'hover', value: 'none' }] });
    }
    if (LOCAL) {
        await page.setRequestInterception(true);
        page.on('request', (req) => {
            const m = /^\/(js|css)\/([A-Za-z0-9_.-]+\.(js|css))$/.exec(new URL(req.url()).pathname);
            const file = m && path.join(PUB, m[1], m[2]);
            if (file && fs.existsSync(file)) req.respond({ status: 200, contentType: m[3] === 'css' ? 'text/css' : 'application/javascript', body: fs.readFileSync(file) });
            else req.continue();
        });
    }
    const q = join ? `?name=${encodeURIComponent(name)}&audio=0&video=1&notify=0` : '';
    await page.goto(`${BASE}/join/${ROOM}${q}`, { waitUntil: 'networkidle2', timeout: 45000 });
    return { name, page, ctx };
}
async function shot(p, file, size) {
    if (size) {
        await p.page.setViewport({ ...size, hasTouch: true, isMobile: false });
        await p.page.evaluate(() => window.dispatchEvent(new Event('resize')));
        await delay(2500);
    }
    // касание в пустое место — сток показывает панель кнопок по касанию
    if (process.env.BAR === '1') {
        const vp = p.page.viewport();
        await p.page.touchscreen.tap(Math.round(vp.width / 2), Math.round(vp.height * 0.08));
        await delay(900);
    }
    await p.page.screenshot({ path: path.join(OUT, file) });
    const bar = await p.page.evaluate(() => {
        const bb = document.getElementById('bottomButtons');
        if (!bb) return null;
        const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
        const btns = [...bb.querySelectorAll('button')].filter((b) => vis(b) && !b.closest('#exitMenu') && !b.closest('.dropdown-menu')).sort((x, y) => x.getBoundingClientRect().left - y.getBoundingClientRect().left);
        const rows = new Set(btns.map((b) => Math.round(b.getBoundingClientRect().top / 10)));
        return { рядов: rows.size, кнопки: btns.map((b) => b.id || b.className.split(' ')[0]).join(' ') };
    });
    console.log('снимок', file, bar ? JSON.stringify(bar) : '');
}

try {
    if (MODE === 'prejoin') {
        const t = await open('', { tablet: true, join: false });
        await delay(5000);
        if (process.env.STANDING === '1') {
            // стоячая камера, как у настоящего iPad в вертикальной: фальшивая отдаёт альбомный кадр
            await t.page.evaluate(() => {
                const v = document.getElementById('initVideo');
                Object.defineProperty(v, 'videoWidth', { get: () => 720 });
                Object.defineProperty(v, 'videoHeight', { get: () => 1280 });
            });
            await delay(800);
        }
        await shot(t, 'prejoin-P.png');
        await shot(t, 'prejoin-L.png', LANDSCAPE);
    } else if (MODE === 'pinch') {
        // щипок по крупному: свести — вписать целиком, развести — заполнить; двойной щелчок — переключить
        const z = await open('Zal');
        await delay(3000);
        const t = await open('Планшет', { tablet: true });
        await delay(10000);
        const cdp = await t.page.createCDPSession();
        const pinch = async (from, to) => {
            const cx = 410, cy = 600;
            const pts = (d) => [{ x: cx - d, y: cy, id: 1 }, { x: cx + d, y: cy, id: 2 }];
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(from) });
            for (let i = 1; i <= 6; i++) {
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(from + ((to - from) * i) / 6) });
                await delay(30);
            }
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await delay(500);
        };
        const fit = () => t.page.evaluate(() => ({ вписано: document.body.classList.contains('montemeet-fit-big'), fit: getComputedStyle(document.querySelector('#videoMediaContainer [focus-mode] video') || document.body).objectFit }));
        console.log('до жеста', JSON.stringify(await fit()));
        await pinch(200, 60);
        console.log('свёл пальцы', JSON.stringify(await fit()));
        await shot(t, 'pinch-fit-P.png');
        await pinch(60, 220);
        console.log('развёл', JSON.stringify(await fit()));
        await t.page.mouse.click(410, 600, { count: 2 });
        await delay(400);
        console.log('двойной щелчок', JSON.stringify(await fit()));
    } else if (MODE === 'dblclick-desk') {
        // компьютер: двойной щелчок по крупному «один на один»
        const z = await open('Zal');
        await delay(3000);
        const t = await open('Студент Комп');
        await delay(10000);
        const fit = () => t.page.evaluate(() => {
            const big = document.querySelector('#videoMediaContainer [focus-mode]');
            const v = big?.querySelector('video');
            const r = v?.getBoundingClientRect();
            const top = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
            return { крупное: !!big, вписано: document.body.classList.contains('montemeet-fit-big'), fit: v ? getComputedStyle(v).objectFit : null, сверху: top ? (top.id || top.tagName) : null, x: r ? Math.round(r.left + r.width / 2) : 0, y: r ? Math.round(r.top + r.height / 2) : 0 };
        });
        const st = await fit();
        console.log('до', JSON.stringify(st));
        await t.page.evaluate(() => {
            window.__ev = [];
            for (const n of ['mousedown', 'click', 'dblclick']) document.addEventListener(n, (e) => window.__ev.push(n + ':' + (e.target.id || e.target.tagName) + (e.defaultPrevented ? '!' : '')), true);
            window.__layout = typeof MontemeetLayout !== 'undefined' && typeof MontemeetLayout.fitBig;
        });
        await t.page.mouse.click(st.x, st.y, { count: 2 });
        await delay(500);
        console.log('двойной щелчок', JSON.stringify(await fit()), await t.page.evaluate(() => JSON.stringify({ события: window.__ev, модуль: window.__layout })));
        await t.page.mouse.click(st.x, st.y, { count: 2 });
        await delay(500);
        console.log('ещё раз', JSON.stringify(await fit()));
    } else if (MODE === 'menus') {
        // педагог на планшете (альбомная): кнопки плитки по касанию, меню выхода, меню у стрелки настроек
        const z = await open('Zal', { tablet: true, size: LANDSCAPE });
        await delay(3000);
        await open('Ученик Два');
        await open('Ученик Три');
        await delay(12000);
        const tapOn = async (sel) => {
            const r = await z.page.evaluate((q) => {
                const el = document.querySelector(q);
                if (!el) return null;
                const b = el.getBoundingClientRect();
                return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
            }, sel);
            if (r) await z.page.touchscreen.tap(r.x, r.y);
            await delay(900);
            return r;
        };
        await tapOn('#videoMediaContainer .Camera:not(.montemeet-self-pip) video');
        await z.page.screenshot({ path: path.join(OUT, 'menus-tile-L.png') });
        console.log('снимок menus-tile-L.png');
        await tapOn('#exitButton');
        await z.page.screenshot({ path: path.join(OUT, 'menus-exit-L.png') });
        console.log('снимок menus-exit-L.png');
        await z.page.keyboard.press('Escape');
        await tapOn('#videoPinMediaContainer video, #videoMediaContainer video');
        await tapOn('#settingsExtraToggle');
        await z.page.screenshot({ path: path.join(OUT, 'menus-extra-L.png') });
        console.log('снимок menus-extra-L.png');
    } else if (MODE === 'solo') {
        const z = await open('Zal');
        await delay(3000);
        const t = await open('Планшет', { tablet: true });
        await delay(10000);
        await shot(t, 'solo-S-P.png');
        await shot(t, 'solo-S-L.png', LANDSCAPE);
    } else {
        const teacherTablet = MODE === 'group-teacher';
        const z = await open('Zal', { tablet: teacherTablet });
        await delay(3000);
        const a = await open('Ученик Два');
        const b = await open('Ученик Три');
        await delay(2000);
        const t = teacherTablet ? z : await open('Планшет', { tablet: true });
        await delay(12000);
        const tag = teacherTablet ? 'T' : 'S';
        if (process.env.GRID === '1' && teacherTablet) {
            // вид «сетка»: жмём кнопку вида, пока под ней не окажется сетка
            for (let i = 0; i < 3; i++) {
                const grid = await t.page.evaluate(() => !document.querySelector('#videoPinMediaContainer video'));
                if (grid) break;
                await t.page.evaluate(() => document.getElementById('montemeetSpeakerViewBtn')?.click());
                await delay(2500);
            }
        }
        await shot(t, `grp-${tag}-P.png`);
        await shot(t, `grp-${tag}-L.png`, LANDSCAPE);
    }
} finally {
    await browser.close();
}
