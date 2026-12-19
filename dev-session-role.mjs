// Montemeet dev: педагог по сессии кабинета (урок Виктории 13.12).
//
// Педагог, вошедший через «Войти через Google» (сессия кабинета mm_session, с 10.12), без прокси-куки и без
// пропуска в комнату коллеги входил туда студентом: пропуск кабинет выдаёт ответом на /whoami — уже после
// подключения сокета. Теперь сервер встреч узнаёт педагога по самой сессии:
//
//   свой          — педагог своей комнаты с сессией → ведущий, via=session;
//   коллега       — педагог другой комнаты с сессией → ведущий в чужом уроке (решение Ивана 27.11);
//   гость         — без сессии → студент (зал ожидания, если включён);
//   не школа      — сессия личной почты, даже если она числится за педагогом в базе → студент;
//   чужая подпись — подделанная сессия → студент;
//   удалённый     — сессия, выданная до удаления аккаунта → студент.
//
// Запуск: node dev-session-role.mjs
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const HERE = import.meta.dirname;
const PORT = 3047;
const BASE = `https://localhost:${PORT}`;
const SECRET = 'dev-session-role-secret';
const API_KEY = 'dev-session-role-key';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-session-role-'));
const REG = path.join(dir, 'profiles.json');

const reg = JSON.parse(fs.readFileSync(path.join(HERE, 'montemeet-profiles.json'), 'utf-8'));
reg.rooms = { '*': 'default', 'role-viktoria': 'anchored-group', 'role-hanna': 'music', 'role-gmail': 'music' };
reg.presenters = { 'role-viktoria': 'Вікторія', 'role-hanna': 'Ганна', 'role-gmail': 'Gmail Teacher' };
reg.presenterEmails = { 'role-viktoria': 'v@montessori.ua', 'role-hanna': 'h@montessori.ua', 'role-gmail': 'g.teacher@gmail.com' };
reg.admins = [];
reg.roomOverrides = { 'role-viktoria': { lobby: true }, 'role-hanna': { blurSelf: true } };
delete reg.allowRooms;
fs.writeFileSync(REG, JSON.stringify(reg));

function session(email, { issuedAt = Date.now(), key = SECRET } = {}) {
    const body = Buffer.from(JSON.stringify({ e: email, i: issuedAt, x: Date.now() + 86400000, v: 1 })).toString('base64url');
    return `${body}.${crypto.createHmac('sha256', key).update('mm-app-session.' + body).digest('base64url')}`;
}

const sfu = spawn(process.execPath, ['app/src/Server.js'], {
    cwd: HERE,
    env: {
        ...process.env,
        DOTENV_CONFIG_QUIET: 'true',
        SERVER_LISTEN_PORT: String(PORT),
        SERVER_HOST_URL: BASE,
        SFU_MIN_PORT: '44200',
        SFU_MAX_PORT: '44250',
        API_KEY_SECRET: API_KEY,
        MONTEMEET_GRANT_SECRET: SECRET,
        MONTEMEET_PROFILES_PATH: REG,
        MONTEMEET_EVENTS_DIR: path.join(dir, 'events'),
        MONTEMEET_JOURNAL_FILE: path.join(dir, 'journal.ndjson'),
        MONTEMEET_VISITS_FILE: path.join(dir, 'visits.ndjson'),
    },
    stdio: 'ignore',
});
for (let i = 0; i < 60; i++) {
    try {
        if ((await fetch(`${BASE}/config`)).ok) break;
    } catch {
        /* поднимается */
    }
    await delay(500);
}

// сырое соединение socket.io с кукой в рукопожатии — как у браузера
function connect(cookie) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(BASE.replace('https', 'wss') + '/socket.io/?EIO=4&transport=websocket', {
            rejectUnauthorized: false,
            headers: cookie ? { cookie } : {},
        });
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

async function enter(room, name, cookie) {
    const c = await connect(cookie);
    await c.ask('createRoom', { room_id: room });
    const joined = await c.ask('join', {
        room_id: room,
        peer_info: { peer_name: name, peer_id: 'x', peer_uuid: 'u-' + name, peer_audio: false, peer_video: false },
    });
    return { c, joined };
}

const r = {};
try {
    // педагог своей комнаты уже в уроке — чтобы зал ожидания работал как на уроке
    const own = await enter('role-viktoria', 'Вікторія', `mm_session=${encodeURIComponent(session('v@montessori.ua'))}`);
    await delay(500);
    const cases = [
        ['коллега', 'Ганна Росенко', session('h@montessori.ua')],
        ['гость', 'Baz', null],
        ['неШкола', 'Gmail Teacher', session('g.teacher@gmail.com')],
        ['чужаяПодпись', 'Fake', session('h@montessori.ua', { key: 'другой-секрет' })],
    ];
    const conns = [own.c];
    for (const [label, name, tok] of cases) {
        const x = await enter('role-viktoria', name, tok ? `a=1; mm_session=${encodeURIComponent(tok)}` : null);
        conns.push(x.c);
        r[label] = x.joined === 'isLobby' ? 'зал ожидания' : x.joined?.error ? `ошибка ${x.joined.error}` : 'вошёл';
        // метка аккаунта (peer_account) — тем же путём, что роль (20.12)
        if (label === 'коллега') {
            const me = JSON.parse(x.joined?.peers || '[]').find(([, p]) => p?.peer_info?.peer_name === name)?.[1];
            r.меткаАккаунтаКоллеги = !!me?.peer_info?.peer_account;
        }
    }
    await delay(2500); // журнал пишет вход через 1,5 с
    const events = fs
        .readdirSync(path.join(dir, 'events'))
        .map((f) => fs.readFileSync(path.join(dir, 'events', f), 'utf-8'))
        .join('')
        .split('\n')
        .filter((l) => l.includes('"ev":"join"'))
        .map((l) => JSON.parse(l));
    const role = (peer) => {
        const e = events.find((x) => x.peer === peer);
        return e ? `${e.role}${e.via ? '/' + e.via : ''}` : 'нет записи';
    };
    r.ролиПоЖурналу = {
        свой: role('Вікторія'),
        коллега: role('Ганна Росенко'),
        гость: role('Baz'),
        неШкола: role('Gmail Teacher'),
        чужаяПодпись: role('Fake'),
    };
    for (const c of conns) c.close();

    // свои настройки педагога (myOverrides) — по сессии кабинета тоже (20.12)
    const prof = async (cookie) =>
        (await fetch(`${BASE}/profile/role-viktoria`, { headers: cookie ? { cookie } : {} })).json();
    r.своиНастройкиПоСессии = (await prof(`mm_session=${encodeURIComponent(session('h@montessori.ua'))}`)).myOverrides?.blurSelf === true;
    r.безСессииСвоихНет = !(await prof(null)).myOverrides;
    r.личнойПочтеСвоихНет = !(await prof(`mm_session=${encodeURIComponent(session('g.teacher@gmail.com'))}`)).myOverrides;

    // удалённый аккаунт: сессия выдана до удаления → не в счёт
    await fetch(`${BASE}/api/v1/montemeet/visits?account=${encodeURIComponent(
        crypto.createHmac('sha256', SECRET).update('mm-acct.h@montessori.ua').digest('base64url').slice(0, 22)
    )}`, { method: 'DELETE', headers: { authorization: API_KEY } });
    const old = await enter('role-viktoria', 'Ганна после удаления', `mm_session=${encodeURIComponent(session('h@montessori.ua', { issuedAt: Date.now() - 60000 }))}`);
    r.удалённый = old.joined === 'isLobby' ? 'зал ожидания' : 'вошёл';
    old.c.close();

    r.верно =
        r.ролиПоЖурналу.свой === 'teacher/session' &&
        r.коллега === 'вошёл' &&
        r.ролиПоЖурналу.коллега === 'teacher/session' &&
        r.гость === 'зал ожидания' &&
        r.неШкола === 'зал ожидания' &&
        r.чужаяПодпись === 'зал ожидания' &&
        r.удалённый === 'зал ожидания' &&
        r.меткаАккаунтаКоллеги &&
        r.своиНастройкиПоСессии &&
        r.безСессииСвоихНет &&
        r.личнойПочтеСвоихНет;
} finally {
    console.log(JSON.stringify(r, null, 1));
    sfu.kill('SIGTERM');
}
process.exit(r.верно ? 0 : 1);
