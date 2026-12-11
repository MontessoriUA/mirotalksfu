// Montemeet dev: комнаты только «наши» (записка моба 11.12).
//
//   страница — /join/<чужая> → 404 «Урок по этой ссылке не найден», без камеры; /join/<Своя> с заглавными → к своей
//              строчными; прямая ссылка /join?room=<чужая> → 404; своя и служебная — обычный вход;
//   сокет    — createRoom чужой → unknown_room (приложение и обходы страницы);
//   отказ    — комнату убрали из реестра, пока человек был на экране входа: понятное окно, не «ошибка входа»;
//   выключено — правило есть, проверка выключена: чужая комната открывается как раньше.
//
// Запуск: OUT=/папка node dev-rooms-guard.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const HERE = import.meta.dirname;
const PORT = 3045;
const BASE = `https://localhost:${PORT}`;
const OUT = process.env.OUT || os.tmpdir();
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-rooms-guard-'));
const REG = path.join(dir, 'profiles.json');
const base = JSON.parse(fs.readFileSync(path.join(HERE, 'montemeet-profiles.json'), 'utf-8'));
// ключ подписи тестовых комнат — сверочный из записки моба, не боевой
const KEY = path.join(dir, 'rooms.key');
fs.writeFileSync(KEY, '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f\n');
function registry({ enforce = true, extraRoom = true, prefixes = ['lev-'] } = {}) {
    const reg = structuredClone(base);
    reg.rooms = { '*': 'default', 'guard-teacher': 'anchored-group', ...(extraRoom ? { 'guard-gone': 'anchored-group' } : {}) };
    reg.allowRooms = { enforce, exact: ['app-review'], prefixes };
    fs.writeFileSync(REG, JSON.stringify(reg));
    const t = new Date(Date.now() + Math.floor(Math.random() * 1e6));
    fs.utimesSync(REG, t, t);
}
registry();

const sfu = spawn(process.execPath, ['app/src/Server.js'], {
    cwd: HERE,
    env: {
        ...process.env,
        DOTENV_CONFIG_QUIET: 'true',
        SERVER_LISTEN_PORT: String(PORT),
        SERVER_HOST_URL: BASE,
        SFU_MIN_PORT: '44100',
        SFU_MAX_PORT: '44150',
        MONTEMEET_PROFILES_PATH: REG,
        MONTEMEET_ROOMS_KEY_FILE: KEY,
        MONTEMEET_EVENTS_DIR: path.join(dir, 'events'),
        MONTEMEET_JOURNAL_FILE: path.join(dir, 'journal.ndjson'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
sfu.stdout.on('data', (b) => (log += b));
sfu.stderr.on('data', (b) => (log += b));
for (let i = 0; i < 60; i++) {
    try {
        if ((await fetch(`${BASE}/config`)).ok) break;
    } catch {
        /* поднимается */
    }
    await delay(500);
}
const get = async (p) => {
    const r = await fetch(BASE + p, { redirect: 'manual', headers: { cookie: 'mm_lang=ru' } });
    return { status: r.status, location: r.headers.get('location'), text: await r.text() };
};
const r = {};
const browser = await puppeteer.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    acceptInsecureCerts: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio', '--ignore-certificate-errors'],
});
async function open(room, q = '') {
    const p = await (await browser.createBrowserContext()).newPage();
    await p.setViewport({ width: 1280, height: 800 });
    await p.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36');
    await p.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE }, { name: 'mm_lang', value: 'ru', url: BASE });
    await p.goto(`${BASE}/join/${room}${q}`, { waitUntil: 'networkidle2', timeout: 45000 });
    return p;
}
try {
    // ---- страница
    const unknown = await get('/join/party-room');
    r.чужая404 = unknown.status === 404 && unknown.text.includes('Урок по этой ссылке не найден');
    const upper = await get('/join/Guard-Teacher?notify=0');
    r.заглавныеКСвоей = upper.status === 302 && upper.location === '/join/guard-teacher?notify=0';
    const direct = await get('/join?room=party-room&name=X');
    r.прямаяСсылка404 = direct.status === 404;
    r.своя200 = (await get('/join/guard-teacher')).status === 200;
    r.служебная200 = (await get('/join/app-review')).status === 200;
    r.бот200 = (await get('/join/lev-guard-bot')).status === 200;
    // подписанные тестовые комнаты (записка моба 11.12): без приставки lev- в правиле
    registry({ prefixes: [] });
    await delay(300);
    r.подписанная200 = (await get('/join/lev-store-545f68889163')).status === 200;
    const signedUpper = await get('/join/LEV-STORE-545F68889163?notify=0');
    r.подписаннаяЗаглавныеКСтрочным = signedUpper.status === 302 && signedUpper.location === '/join/lev-store-545f68889163?notify=0';
    r.безПодписи404 = (await get('/join/lev-store')).status === 404 && (await get('/join/lev-store-545f68889164')).status === 404;
    registry();
    await delay(300);

    const p404 = await open('party-room');
    r.страницаБезКамеры = await p404.evaluate(() => !document.getElementById('usernameInput') && document.title.includes('не найден'));
    await p404.screenshot({ path: path.join(OUT, 'room-not-found.png') });
    await p404.close();

    // ---- сокет: createRoom чужой → unknown_room
    const own = await open('guard-teacher', '?name=Zal&audio=0&video=0&notify=0');
    await delay(5000);
    r.сокетОтказ = await own.evaluate(async () => {
        try {
            await rc.socket.request('createRoom', { room_id: 'party-room-2' });
            return 'создана';
        } catch (e) {
            return String(e);
        }
    });
    await own.close();

    // ---- отказ после экрана входа: комнату убрали из реестра, пока человек выбирал камеру
    const gone = await open('guard-gone');
    await delay(3000);
    registry({ extraRoom: false });
    await delay(500);
    await gone.evaluate(() => {
        const i = document.getElementById('usernameInput');
        if (i) i.value = 'Маша';
        document.querySelector('.swal2-confirm')?.click();
    });
    await delay(4000);
    r.окноНеНайден = await gone.evaluate(() => document.querySelector('.swal2-title')?.textContent || '');
    await gone.screenshot({ path: path.join(OUT, 'room-gone.png') });
    await gone.close();

    // ---- выключено: правило есть, проверка выключена — чужая открывается, в журнале пометка
    registry({ enforce: false });
    await delay(300);
    r.выключеноПускает = (await get('/join/party-room')).status === 200;
    const loose = await open('party-room-3', '?name=Guest&audio=0&video=0&notify=0');
    await delay(5000);
    r.выключеноВошёл = await loose.evaluate(() => !!(typeof rc !== 'undefined' && rc && rc._isConnected));
    await loose.close();
    r.журналОтметил = /unknown room allowed \(guard off\)/.test(log) && /unknown room refused/.test(log);

    r.верно =
        r.чужая404 &&
        r.заглавныеКСвоей &&
        r.прямаяСсылка404 &&
        r.своя200 &&
        r.служебная200 &&
        r.бот200 &&
        r.подписанная200 &&
        r.подписаннаяЗаглавныеКСтрочным &&
        r.безПодписи404 &&
        r.страницаБезКамеры &&
        r.сокетОтказ === 'unknown_room' &&
        r.окноНеНайден === 'Урок по этой ссылке не найден' &&
        r.выключеноПускает &&
        r.выключеноВошёл &&
        r.журналОтметил;
} finally {
    console.log(JSON.stringify(r, null, 1));
    await browser.close();
    sfu.kill('SIGTERM');
}
process.exit(r.верно ? 0 : 1);
