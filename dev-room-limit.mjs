// Montemeet dev: лимит createRoom считает только создание новой комнаты (находка десктопа 23.12).
//
// Сток считал и вход в уже идущую комнату: клиент шлёт createRoom при каждом входе и перезаходе, и N+1-й вход за
// минуту с адреса получал на join «Room does not exist» даже в идущий урок.
//
//   входы     — 12 входов подряд с одного адреса в идущую комнату: все проходят;
//   создания  — новых комнат сверх лимита с одного адреса — отказ, как и прежде.
//
// Лимит на стенде — 5 в минуту (CREATE_ROOM_RATE_LIMIT_MAX). Запуск: node dev-room-limit.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const HERE = import.meta.dirname;
const PORT = 3049;
const BASE = `https://localhost:${PORT}`;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-room-limit-'));
const REG = path.join(dir, 'profiles.json');
const reg = JSON.parse(fs.readFileSync(path.join(HERE, 'montemeet-profiles.json'), 'utf-8'));
reg.rooms = { '*': 'default' };
for (const r of ['lim-lesson', 'lim-1', 'lim-2', 'lim-3', 'lim-4', 'lim-5']) reg.rooms[r] = 'anchored-group';
reg.allowRooms = { enforce: true, exact: [], prefixes: [] };
reg.roomOverrides = {};
fs.writeFileSync(REG, JSON.stringify(reg));

const sfu = spawn(process.execPath, ['app/src/Server.js'], {
    cwd: HERE,
    env: {
        ...process.env,
        DOTENV_CONFIG_QUIET: 'true',
        SERVER_LISTEN_PORT: String(PORT),
        SERVER_HOST_URL: BASE,
        SFU_MIN_PORT: '44300',
        SFU_MAX_PORT: '44350',
        CREATE_ROOM_RATE_LIMIT_MAX: '5',
        CREATE_ROOM_RATE_LIMIT_WINDOW_MINUTES: '1',
        MONTEMEET_PROFILES_PATH: REG,
        MONTEMEET_EVENTS_DIR: path.join(dir, 'events'),
        MONTEMEET_JOURNAL_FILE: path.join(dir, 'journal.ndjson'),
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
async function enter(room, name) {
    const c = await connect();
    const created = await c.ask('createRoom', { room_id: room });
    const joined = await c.ask('join', {
        room_id: room,
        peer_info: { peer_name: name, peer_id: 'x', peer_uuid: 'u-' + name, peer_audio: false, peer_video: false },
    });
    return { c, created, ok: !!joined && !joined.error && joined !== 'isLobby', error: joined?.error };
}

const r = {};
const conns = [];
try {
    // урок идёт — первым вошёл педагог (это и есть создание комнаты, №1)
    const t = await enter('lim-lesson', 'Teacher');
    conns.push(t.c);
    // 12 входов подряд в идущий урок с того же адреса — больше лимита
    let okJoins = 0;
    for (let i = 1; i <= 12; i++) {
        const x = await enter('lim-lesson', 'Pupil' + i);
        conns.push(x.c);
        if (x.ok) okJoins++;
    }
    r.входовВИдущийУрок = `${okJoins} из 12`;
    // новые комнаты: создание №2…№5 — проходят, №6 — отказ
    const made = [];
    for (const room of ['lim-1', 'lim-2', 'lim-3', 'lim-4', 'lim-5']) {
        const x = await enter(room, 'T-' + room);
        conns.push(x.c);
        made.push(x.ok ? 'да' : String(x.created?.error || x.error).slice(0, 20));
    }
    r.созданияНовых = made.join(', ');
    r.верно = okJoins === 12 && made.slice(0, 4).every((m) => m === 'да') && made[4].startsWith('Too many');
} finally {
    for (const c of conns) c.close();
    console.log(JSON.stringify(r, null, 1));
    sfu.kill('SIGTERM');
}
process.exit(r.верно ? 0 : 1);
