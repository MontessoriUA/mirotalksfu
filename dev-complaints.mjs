// Montemeet dev: жалобы с урока сквозь — сервер встреч + кабинет (записка десктопа 25.12).
//
//   приём      — вошедший в урок жалуется: ok, запись на диске; кривая — bad; не вошедший — bad; шестая за 10 минут
//                — limit; текста и цитаты в журнале службы нет;
//   кабинет    — администратор видит жалобу (причина, цитата «зі слів скаржника», педагог комнаты), отмечает
//                «розглянуто» — сервер встреч помнит, кто и когда; педагогу без прав администратора страница закрыта.
//
// Запуск: node dev-complaints.mjs (кабинет — из ../Montemeet/cabinet)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const HERE = import.meta.dirname;
const CABINET = path.join(HERE, '../Montemeet/cabinet');
const PORT = 3051;
const CAB = 3952;
const BASE = `https://localhost:${PORT}`;
const API_KEY = 'dev-complaints-key';
const ROOM = 'cmp-room';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-complaints-'));
const FILE = path.join(dir, 'complaints.ndjson');

const reg = JSON.parse(fs.readFileSync(path.join(HERE, 'montemeet-profiles.json'), 'utf-8'));
reg.rooms = { '*': 'default', [ROOM]: 'anchored-group' };
reg.presenters = { [ROOM]: 'Вікторія' };
reg.presenterEmails = { [ROOM]: 'v@montessori.ua' };
reg.roomOverrides = {};
reg.allowRooms = { enforce: true, exact: [], prefixes: [] };
fs.writeFileSync(path.join(dir, 'profiles.json'), JSON.stringify(reg));

const template = JSON.parse(fs.readFileSync(path.join(CABINET, 'data/cabinet-data.template.json'), 'utf-8'));
const teacher = (email, room, name, admin) => ({
    email, name, room, type: 'anchored-group', roomType: null, directionId: null, crmDirections: [], admin,
    settings: { lobby: false, blurSelf: false },
});
fs.writeFileSync(
    path.join(dir, 'data.json'),
    JSON.stringify({
        ...template,
        globals: { ...template.globals, meetBase: BASE },
        teachers: [teacher('v@montessori.ua', ROOM, 'Вікторія Шевченко', false), teacher('admin@montessori.ua', 'admin-room', 'Адмін Школи', true)],
    })
);

let sfuLog = '';
const sfu = spawn(process.execPath, ['app/src/Server.js'], {
    cwd: HERE,
    env: {
        ...process.env,
        DOTENV_CONFIG_QUIET: 'true',
        SERVER_LISTEN_PORT: String(PORT),
        SERVER_HOST_URL: BASE,
        SFU_MIN_PORT: '44400',
        SFU_MAX_PORT: '44450',
        API_KEY_SECRET: API_KEY,
        MONTEMEET_PROFILES_PATH: path.join(dir, 'profiles.json'),
        MONTEMEET_COMPLAINTS_FILE: FILE,
        MONTEMEET_EVENTS_DIR: path.join(dir, 'events'),
        MONTEMEET_JOURNAL_FILE: path.join(dir, 'journal.ndjson'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
});
sfu.stdout.on('data', (d) => (sfuLog += d));
sfu.stderr.on('data', (d) => (sfuLog += d));
const cab = spawn(process.execPath, ['server.js'], {
    cwd: CABINET,
    env: {
        ...process.env,
        CABINET_PORT: String(CAB),
        CABINET_HOST: '127.0.0.1',
        CABINET_DATA_PATH: path.join(dir, 'data.json'),
        MONTEMEET_PROFILES_PATH: path.join(dir, 'cabinet-profiles.json'),
        MEET_API_BASE: BASE,
        MEET_API_KEY: API_KEY,
        MC_DB_HOST: '',
        DEV_ADMIN_EMAIL: '',
    },
    stdio: 'ignore',
});
for (let i = 0; i < 80; i++) {
    try {
        if ((await fetch(`${BASE}/config`)).ok && (await fetch(`http://127.0.0.1:${CAB}/`)).ok) break;
    } catch {
        /* поднимаются */
    }
    await delay(500);
}

function connect() {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(BASE.replace('https', 'wss') + '/socket.io/?EIO=4&transport=websocket', { rejectUnauthorized: false });
        const acks = new Map();
        let n = 0;
        const api = {
            ask(ev, data) {
                const id = n++;
                ws.send('42' + id + JSON.stringify([ev, data]));
                return new Promise((res) => {
                    acks.set(id, res);
                    setTimeout(() => res(null), 8000);
                });
            },
            close: () => ws.close(),
        };
        ws.on('message', (b) => {
            const s = b.toString();
            if (s === '2') return ws.send('3');
            if (s.startsWith('0')) return ws.send('40');
            if (s.startsWith('40')) return resolve(api);
            const m = s.match(/^43(\d+)(\[.*)$/s);
            if (m && acks.has(Number(m[1]))) acks.get(Number(m[1]))(JSON.parse(m[2])[0]);
        });
        ws.on('error', reject);
    });
}
async function enter(name) {
    const c = await connect();
    await c.ask('createRoom', { room_id: ROOM });
    await c.ask('join', { room_id: ROOM, peer_info: { peer_name: name, peer_id: 'x', peer_uuid: 'u-' + name, peer_audio: false, peer_video: false } });
    return c;
}
const cabGet = async (p, email, method = 'GET') => {
    const r = await fetch(`http://127.0.0.1:${CAB}${p}`, { method, headers: { 'x-forwarded-email': email, cookie: 'mm_lang=uk' }, redirect: 'manual' });
    return { status: r.status, text: await r.text(), location: r.headers.get('location') };
};

const r = {};
const SECRET_TEXT = 'обзывает меня на каждом уроке';
const SECRET_QUOTE = 'ты дурак и всё такое';
try {
    const t = await enter('Вікторія');
    const s = await enter('Маша');
    const outsider = await connect();
    r.принята = await s.ask('mmComplaint', { about: 'message', who: 'Петя', reason: 'abuse', text: SECRET_TEXT, quote: SECRET_QUOTE, file: '' });
    r.кривая = await s.ask('mmComplaint', { about: 'room', reason: 'abuse' });
    r.невошедший = await outsider.ask('mmComplaint', { about: 'lesson', reason: 'content', text: 'x' });
    const more = [];
    for (let i = 0; i < 5; i++) more.push((await s.ask('mmComplaint', { about: 'lesson', reason: 'spam', text: 'ещё ' + i }))?.ok ? 'ok' : 'нет');
    r.пределНаШестой = (await s.ask('mmComplaint', { about: 'lesson', reason: 'spam', text: 'седьмая' }))?.error;
    r.послеПервой = more.join(',');
    const lines = fs.readFileSync(FILE, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    const first = lines[0];
    r.наДиске = first.room === ROOM && first.from === 'Маша' && first.role === 'student' && first.quote === SECRET_QUOTE;
    await delay(500);
    r.текстаВЖурналеНет = !sfuLog.includes(SECRET_TEXT) && !sfuLog.includes(SECRET_QUOTE) && /\[complaint\] принята/.test(sfuLog);

    // ---- кабинет
    const page = await cabGet('/admin/complaints', 'admin@montessori.ua');
    r.страницаАдмина = page.status === 200 && ['Образи, цькування', 'зі слів скаржника', SECRET_QUOTE, 'Вікторія Шевченко', 'Петя', 'Скарги'].every((x) => page.text.includes(x));
    const mark = await cabGet(`/admin/complaints/${first.id}/reviewed`, 'admin@montessori.ua', 'POST');
    r.отметка = mark.status === 302;
    const listed = await (await fetch(`${BASE}/api/v1/montemeet/complaints`, { headers: { authorization: API_KEY } })).json();
    const rev = listed.complaints.find((x) => x.id === first.id)?.reviewed;
    r.рассмотренаКемКогда = !!rev && rev.by === 'admin@montessori.ua';
    if (process.env.OUT) {
        const { default: puppeteer } = await import('puppeteer-core');
        const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
        const p = await b.newPage();
        await p.setViewport({ width: 1280, height: 900 });
        await p.setExtraHTTPHeaders({ 'x-forwarded-email': 'admin@montessori.ua' });
        await p.setCookie({ name: 'mm_lang', value: 'uk', url: `http://127.0.0.1:${CAB}` });
        await p.goto(`http://127.0.0.1:${CAB}/admin/complaints`, { waitUntil: 'networkidle2' });
        await p.screenshot({ path: path.join(process.env.OUT, 'complaints.png'), fullPage: true });
        await b.close();
    }
    r.педагогуЗакрыто = (await cabGet('/admin/complaints', 'v@montessori.ua')).status === 403;
    r.безКлючаAPIЗакрыто = (await fetch(`${BASE}/api/v1/montemeet/complaints`)).status === 403;
    for (const c of [t, s, outsider]) c.close();

    r.верно =
        r.принята?.ok === true &&
        r.кривая?.error === 'bad' &&
        r.невошедший?.error === 'bad' &&
        r.послеПервой === 'ok,ok,ok,ok,нет' &&
        r.пределНаШестой === 'limit' &&
        r.наДиске &&
        r.текстаВЖурналеНет &&
        r.страницаАдмина &&
        r.отметка &&
        r.рассмотренаКемКогда &&
        r.педагогуЗакрыто &&
        r.безКлючаAPIЗакрыто;
} finally {
    console.log(JSON.stringify(r, null, 1));
    sfu.kill('SIGTERM');
    cab.kill('SIGTERM');
}
process.exit(r.верно ? 0 : 1);
