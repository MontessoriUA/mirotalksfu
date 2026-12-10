// Montemeet dev: кабинет студента сквозь — сервер встреч + кабинет + браузер (записка моба 10.12).
//
//   предпросмотр — без входа: кнопка «Войти через Google» ведёт на /mm/signin с возвратом в урок;
//                  с сессией: строка «Вы вошли через Google: имя», имя аккаунта — в пустое поле;
//   посещение    — студент с сессией вошёл: в кабинете (/me) живое посещение с педагогом и именем
//                  на уроке; вышел — закрытое; гость и педагог не пишутся; почты в файле нет;
//   журнал       — у входа студента пометка acct;
//   удаление     — DELETE /account стирает посещения на сервере встреч.
//
// Запуск: node dev-student-visits.mjs (кабинет берётся из ../Montemeet/cabinet)
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const HERE = import.meta.dirname;
const CABINET = path.join(HERE, '../Montemeet/cabinet');
const PORT = 3041;
const CAB = 3942;
const ISS_PORT = 3943;
const BASE = `https://localhost:${PORT}`;
const ROOM = 'visit-room';
const SECRET = 'dev-student-visits-secret';
const API_KEY = 'dev-student-visits-key';
const ISS = `http://127.0.0.1:${ISS_PORT}`;
const AUD = 'dev-web-client';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-student-visits-'));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// издатель токенов
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
const iss = http.createServer((req, res) => res.end(JSON.stringify({ keys: [jwk] })));
await new Promise((ok) => iss.listen(ISS_PORT, '127.0.0.1', ok));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function idToken(email, name) {
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64({ iss: ISS, aud: AUD, sub: email, email, email_verified: true, name, iat: now, exp: now + 600 })}`;
    return `${body}.${crypto.sign('sha256', Buffer.from(body), privateKey).toString('base64url')}`;
}

// кабинет: педагог visit-room
const template = JSON.parse(fs.readFileSync(path.join(CABINET, 'data/cabinet-data.template.json'), 'utf-8'));
fs.writeFileSync(
    path.join(dir, 'data.json'),
    JSON.stringify({
        ...template,
        globals: { ...template.globals, meetBase: BASE },
        directions: [{ id: 9, name: 'Английский', nameUk: 'Англійська', nameEn: 'English', roomType: 'anchored-group', priority: 1 }],
        teachers: [
            {
                email: 'teacher@montessori.ua',
                name: 'Teacher',
                room: ROOM,
                type: 'anchored-group',
                roomType: null,
                directionId: null,
                crmDirections: [9],
                admin: false,
                settings: { lobby: false, blurSelf: false },
            },
        ],
    })
);
const common = { MONTEMEET_GRANT_SECRET: SECRET, MONTEMEET_PROFILES_PATH: path.join(dir, 'profiles.json'), DOTENV_CONFIG_QUIET: 'true' };
const cab = spawn(process.execPath, ['server.js'], {
    cwd: CABINET,
    env: {
        ...process.env,
        ...common,
        CABINET_PORT: String(CAB),
        CABINET_HOST: '127.0.0.1',
        CABINET_DATA_PATH: path.join(dir, 'data.json'),
        MEET_API_BASE: BASE,
        MEET_API_KEY: API_KEY,
        MC_DB_HOST: '',
        DEV_ADMIN_EMAIL: '',
        MONTEMEET_GOOGLE_CLIENT_ID: 'dev-google-client',
        MONTEMEET_GOOGLE_CLIENT_SECRET: 'dev-google-secret',
        MONTEMEET_STUDENT_SIGNIN: 'on',
        MONTEMEET_DEV_ID_ISSUER: `${ISS}|${ISS}/jwks|${AUD}`,
        CABINET_INSECURE_COOKIE: '1',
    },
    stdio: 'ignore',
});
const sfu = spawn(process.execPath, ['app/src/Server.js'], {
    cwd: HERE,
    env: {
        ...process.env,
        ...common,
        SERVER_LISTEN_PORT: String(PORT),
        SERVER_HOST_URL: BASE,
        SFU_MIN_PORT: '44000',
        SFU_MAX_PORT: '44050',
        API_KEY_SECRET: API_KEY,
        MONTEMEET_VISITS_FILE: path.join(dir, 'visits.ndjson'),
        MONTEMEET_EVENTS_DIR: path.join(dir, 'events'),
        MONTEMEET_JOURNAL_FILE: path.join(dir, 'journal.ndjson'),
    },
    stdio: 'ignore',
});
const cabCall = async (method, url, { token, body } = {}) => {
    const r = await fetch(`http://127.0.0.1:${CAB}${url}`, {
        method,
        headers: { ...(token ? { authorization: `MM ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, json: await r.json().catch(() => null) };
};
for (let i = 0; i < 80; i++) {
    try {
        if ((await fetch(`${BASE}/config`)).ok && (await fetch(`http://127.0.0.1:${CAB}/`)).ok) break;
    } catch {
        /* поднимаются */
    }
    await delay(500);
}
const r = {};
const browser = await puppeteer.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    acceptInsecureCerts: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio', '--ignore-certificate-errors'],
});
try {
    // реестр: кабинет перерисовывает его при записи — педагог сохраняет направление
    const t = await cabCall('POST', '/cabinet/app/v1/session/google', { body: { idToken: idToken('teacher@montessori.ua', 'Teacher') } });
    await cabCall('PATCH', '/cabinet/app/v1/room', { token: t.json.token, body: { directionId: 9 } });
    await delay(1500);
    r.реестрВключилВход = JSON.parse(fs.readFileSync(common.MONTEMEET_PROFILES_PATH, 'utf-8')).studentSignIn === true;

    const s = await cabCall('POST', '/cabinet/app/v1/session/google', { body: { idToken: idToken('mama@gmail.com', 'Олена Мама') } });
    const mama = s.json.token;

    async function open(name, cookies = [], { join = true } = {}) {
        const p = await (await browser.createBrowserContext()).newPage();
        await p.setViewport({ width: 1280, height: 800 });
        await p.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36');
        await p.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE }, { name: 'mm_lang', value: 'ru', url: BASE }, ...cookies.map((c) => ({ ...c, url: BASE })));
        const q = join ? `?name=${encodeURIComponent(name)}&audio=1&video=1&notify=0` : '';
        await p.goto(`${BASE}/join/${ROOM}${q}`, { waitUntil: 'networkidle2', timeout: 45000 });
        await delay(join ? 6000 : 5000);
        return p;
    }

    // ---- предпросмотр
    const guestPre = await open('', [], { join: false });
    r.кнопкаВойти = await guestPre.evaluate(() => document.getElementById('montemeetStudentSignIn')?.textContent || null);
    await guestPre.setRequestInterception(true);
    let signinUrl = null;
    guestPre.on('request', (q) => {
        if (q.url().includes('/mm/signin')) {
            signinUrl = q.url();
            q.abort();
        } else q.continue();
    });
    await guestPre.evaluate(() => document.getElementById('montemeetStudentSignIn').click());
    await delay(1000);
    r.кнопкаВедётНаВход = !!signinUrl && new URL(signinUrl).searchParams.get('back') === `/join/${ROOM}`;
    const acct = encodeURIComponent(JSON.stringify({ n: 'Олена Мама' }));
    const signedPre = await open('', [{ name: 'mm_session', value: encodeURIComponent(mama) }, { name: 'mm_acct', value: acct }], { join: false });
    r.строкаВошли = await signedPre.evaluate(() => document.getElementById('montemeetStudentSignIn')?.textContent || null);
    r.имяАккаунтаВПоле = await signedPre.evaluate(() => document.getElementById('usernameInput')?.value || null);
    await signedPre.screenshot({ path: path.join(process.env.OUT || os.tmpdir(), 'student-prejoin.png') });
    await guestPre.close();
    await signedPre.close();

    // ---- урок: педагог (по пропуску), студент с сессией, гость
    const tp = await open('Teacher');
    const sp = await open('Маша', [{ name: 'mm_session', value: encodeURIComponent(mama) }]);
    const gp = await open('Гость');
    await delay(2500);
    const live = await cabCall('GET', '/cabinet/app/v1/me', { token: mama });
    const v0 = live.json?.visits?.[0];
    r.живоеПосещение = !!v0 && v0.live && v0.peerName === 'Маша' && v0.teacher === 'Teacher' && v0.direction === 'Англійська';
    r.всегоПосещений = live.json?.visits?.length;
    r.моиУроки = live.json?.lessons?.map((l) => `${l.room}:${l.teacher}`).join(',');
    await sp.close();
    await delay(2500);
    const after = await cabCall('GET', '/cabinet/app/v1/me', { token: mama });
    const v1 = after.json?.visits?.[0];
    r.закрытоеПосещение = !!v1 && !v1.live && !!v1.endedAt && v1.minutes >= 1;
    const file = fs.readFileSync(path.join(dir, 'visits.ndjson'), 'utf-8');
    r.строкВФайле = file.trim().split('\n').filter(Boolean).length;
    r.почтыВФайлеНет = !/gmail|montessori/i.test(file);
    const events = fs.readdirSync(path.join(dir, 'events')).map((f) => fs.readFileSync(path.join(dir, 'events', f), 'utf-8')).join('');
    const joins = events.split('\n').filter((l) => l.includes('"ev":"join"')).map((l) => JSON.parse(l));
    r.пометкаВЖурнале = joins.filter((j) => j.acct).map((j) => j.peer).join(',');
    // ---- удаление
    const del = await cabCall('DELETE', '/cabinet/app/v1/account', { token: mama });
    r.удаление = del.status === 200 && del.json?.visitsRemoved >= 1;
    r.файлПослеУдаления = fs.readFileSync(path.join(dir, 'visits.ndjson'), 'utf-8').split('\n').filter((l) => l.includes('"a"')).length;
    await tp.close();
    await gp.close();

    r.верно =
        r.реестрВключилВход &&
        r.кнопкаВойти === 'Войти через Google' &&
        r.кнопкаВедётНаВход &&
        /Вы вошли через Google: Олена Мама/.test(r.строкаВошли || '') &&
        r.имяАккаунтаВПоле === 'Олена Мама' &&
        r.живоеПосещение &&
        r.всегоПосещений === 1 &&
        r.закрытоеПосещение &&
        r.строкВФайле === 1 &&
        r.почтыВФайлеНет &&
        r.пометкаВЖурнале === 'Маша' &&
        r.удаление &&
        r.файлПослеУдаления === 0;
} finally {
    console.log(JSON.stringify(r, null, 1));
    await browser.close();
    sfu.kill('SIGTERM');
    cab.kill('SIGTERM');
    iss.close();
}
process.exit(r.верно ? 0 : 1);
