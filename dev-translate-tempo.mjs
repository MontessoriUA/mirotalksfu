// Montemeet dev: подвижный темп голоса перевода против нынешних 1,15 (записка моба ВЕБУ-09.12 §2.3; Иван: «только с
// прогонами на стенде после реализации»).
//
// Свой сервер (рабочая копия), настоящий поставщик. Педагог говорит запись в живом темпе (кусками по 100 мс),
// слушатель с другим языком ловит голос перевода как клиент. Два режима сервера:
//   now   — как сейчас: speech_rate 1,15 у поставщика;
//   tempo — TRANSLATE_TEMPO=adaptive: у поставщика 1,0, ускоряем сами до 1,2 без смены высоты, пока голос идёт с
//           запасом (app/src/MontemeetTempo.js).
// Голоса: female (Tina), male (Andre). Записи: фразы урока (~25 с) и монолог 42 с (замер 27.11).
// По каждому прогону:
//   обрывы120 — обрывов посреди звука при запасе 120 мс (кусок пришёл позже, чем доиграл прошлый, а тот кончился
//               на звуке громче −35 дБ);
//   нуженЗапас — наименьший постоянный запас, при котором таких обрывов нет;
//   отставание — когда слушатель дослушивает (запас 120 мс) после конца речи;
//   голос — сколько секунд голоса пришло; процессор — сколько ушло на растяжку (журнал сервера).
// Записи полученного голоса — в OUT (WAV, 24 кГц), на слух.
//
// Запуск: OUT=/папка RUNS=3 node dev-translate-tempo.mjs [now,tempo] [female,male] [phrases,mono]
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';

process.env.DOTENV_CONFIG_QUIET = 'true';
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
try {
    process.loadEnvFile(path.join(import.meta.dirname, '.env'));
} catch {
    /* .env может не быть */
}
const PORT = 3035;
const BASE = `https://localhost:${PORT}`;
const ROOM = 'spec-lesson';
const HERE = import.meta.dirname;
const OUT = process.env.OUT || '';
const RUNS = Number(process.env.RUNS || 3);
const MODES = (process.argv[2] || 'now,tempo').split(',');
const VOICES = (process.argv[3] || 'female,male').split(',');
const RECS = (process.argv[4] || 'phrases,mono').split(',');
const PH = path.resolve(HERE, '..', 'Montemeet', 'app-spec', 'translate-phrases', 'audio', '16k-live');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function pcmOf(file) {
    const b = fs.readFileSync(path.join(PH, file + '.wav'));
    let pos = 12;
    while (pos + 8 <= b.length) {
        const name = b.toString('ascii', pos, pos + 4);
        const size = b.readUInt32LE(pos + 4);
        if (name === 'data') return b.subarray(pos + 8, pos + 8 + size);
        pos += 8 + size + (size % 2);
    }
    throw new Error('нет звука: ' + file);
}
const REC = {
    // фразы урока с паузами по 0,6 с — около 25 с
    phrases: () => {
        const parts = [];
        for (const f of ['lesson-01', 'lesson-02', 'lesson-03', 'lesson-04', 'lesson-05', 'lesson-06', 'piano-01', 'piano-02', 'piano-03']) {
            parts.push(pcmOf(f), Buffer.alloc(16000 * 2 * 0.6));
        }
        return Buffer.concat(parts);
    },
    mono: () => pcmOf('mono-ru'),
};

// ---------- сырое соединение engine.io ----------
function open() {
    const url = BASE.replace(/^http/, 'ws') + '/socket.io/?EIO=4&transport=websocket';
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(url, { rejectUnauthorized: false });
        const acks = new Map();
        const events = [];
        let next = 0;
        let sid = null;
        const api = {
            get sid() {
                return sid;
            },
            events,
            emit(event, data, wantAck = false) {
                const args = data === undefined ? [event] : [event, data];
                if (!wantAck) return ws.send('42' + JSON.stringify(args));
                const id = next++;
                ws.send('42' + id + JSON.stringify(args));
                return new Promise((res) => {
                    acks.set(id, res);
                    setTimeout(() => acks.has(id) && (acks.delete(id), res(null)), 8000);
                });
            },
            close: () => ws.close(),
        };
        ws.on('message', (buf) => {
            const s = buf.toString();
            if (s === '2') return ws.send('3');
            if (s.startsWith('0')) return ws.send('40');
            if (s.startsWith('40')) {
                sid = JSON.parse(s.slice(2)).sid;
                return resolve(api);
            }
            const ack = s.match(/^43(\d+)(\[.*)$/s);
            if (ack && acks.has(Number(ack[1]))) {
                const res = acks.get(Number(ack[1]));
                acks.delete(Number(ack[1]));
                return res(JSON.parse(ack[2])[0]);
            }
            const ev = s.match(/^42(\[.*)$/s);
            if (ev) {
                const [name, data] = JSON.parse(ev[1]);
                events.push({ name, data, at: Date.now() });
            }
        });
        ws.on('error', reject);
    });
}
async function join(name) {
    const c = await open();
    await c.emit('createRoom', { room_id: ROOM }, true);
    await c.emit('join', { room_id: ROOM, peer_info: { peer_name: name, peer_id: c.sid, peer_uuid: 'tempo-' + name, peer_audio: false, peer_video: false } }, true);
    return c;
}

async function startServer(mode) {
    const env = {
        ...process.env,
        SERVER_LISTEN_PORT: String(PORT),
        SERVER_HOST_URL: BASE,
        SFU_MIN_PORT: '43500',
        SFU_MAX_PORT: '43550',
        TRANSLATE_URL: 'wss://ap-southeast-1.maas.qwencloudapi.com/api-ws/v1/realtime',
        TRANSLATE_MODEL: 'qwen3.8-livetranslate-flash-realtime',
        TRANSLATE_KEY: process.env.TRANSLATE_QWEN_KEY || '',
        TRANSLATE_ROOMS: ROOM,
        TRANSLATE_SPEECH_RATE: '1.15',
        TRANSLATE_TEMPO: mode === 'tempo' ? 'adaptive' : '',
    };
    const child = spawn(process.execPath, ['app/src/Server.js'], { cwd: HERE, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    for (let i = 0; i < 60; i++) {
        try {
            if ((await fetch(`${BASE}/config`)).ok) break;
        } catch {
            /* ещё не поднялся */
        }
        await delay(500);
    }
    return { child, log: () => log.replace(/\x1b\[[0-9;]*m/g, '') };
}

// ---------- воспроизведение, как у клиента ----------
const tailDb = (buf) => {
    const n = buf.length >> 1;
    const k = Math.min(n, 480); // последние 20 мс
    let e = 0;
    for (let i = n - k; i < n; i++) e += (buf.readInt16LE(i * 2) / 32768) ** 2;
    return 10 * Math.log10(e / Math.max(1, k) + 1e-12);
};
// squeeze — как клиент (public/js/MontemeetTranslate.js squeezeGaps): когда очередь впереди больше чем на
// 0,6 с, паузы тише −45 дБ длиннее 0,3 с ужимаются до 0,3 с
function playback(chunks, jitterMs, squeeze = false) {
    let playEnd = 0;
    let holes = 0;
    let anyUnder = 0;
    let prevTail = -120;
    let quiet = 0; // тишина в конце поставленного, отсчётов
    for (const c of chunks) {
        let ms = c.ms;
        if (playEnd < c.at + 50) quiet = 0;
        if (squeeze && playEnd - c.at > 600) {
            const rate = c.rate;
            const win = Math.round(rate / 100);
            const keep = Math.round(0.3 * rate);
            const n = c.buf.length >> 1;
            let dropped = 0;
            for (let i = 0; i < n; i += win) {
                const end = Math.min(i + win, n);
                let e = 0;
                for (let j = i; j < end; j++) e += (c.buf.readInt16LE(j * 2) / 32768) ** 2;
                if (Math.sqrt(e / (end - i)) < 0.0056) {
                    if (quiet >= keep) dropped += end - i;
                    quiet += end - i;
                } else quiet = 0;
            }
            ms -= (dropped / rate) * 1000;
        }
        if (playEnd < c.at + 50) {
            if (playEnd > 0) {
                anyUnder++;
                if (prevTail > -35) holes++;
            }
            playEnd = c.at + jitterMs + ms;
        } else playEnd += ms;
        prevTail = c.tail;
    }
    return { holes, anyUnder, playEnd };
}

function wav(buf, file) {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0);
    h.writeUInt32LE(36 + buf.length, 4);
    h.write('WAVE', 8);
    h.write('fmt ', 12);
    h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20);
    h.writeUInt16LE(1, 22);
    h.writeUInt32LE(24000, 24);
    h.writeUInt32LE(48000, 28);
    h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34);
    h.write('data', 36);
    h.writeUInt32LE(buf.length, 40);
    fs.writeFileSync(file, Buffer.concat([h, buf]));
}

const rows = [];
for (const mode of MODES) {
    const server = await startServer(mode);
    try {
        for (const voice of VOICES) {
            for (const rec of RECS) {
                for (let run = 1; run <= RUNS; run++) {
                    const t = await join('Teacher');
                    const s = await join('TrEn');
                    await t.emit('translateJoin', { lang: 'ru' }, true);
                    await s.emit('translateJoin', { lang: 'en' }, true);
                    await t.emit('translateVoiceMode', { side: 'teacher', voice }, true);
                    const pcm = REC[rec]();
                    for (let i = 0; i < pcm.length; i += 3200) {
                        t.emit('translateAudio', { audio: pcm.subarray(i, i + 3200).toString('base64'), t: Date.now() });
                        await delay(100);
                    }
                    const speechEnd = Date.now();
                    const silence = Buffer.alloc(3200).toString('base64');
                    for (let i = 0; i < 120; i++) {
                        t.emit('translateAudio', { audio: silence, t: Date.now() });
                        await delay(100);
                    }
                    const chunks = s.events
                        .filter((e) => e.name === 'translateVoice' && e.data?.audio)
                        .map((e) => {
                            const buf = Buffer.from(e.data.audio, 'base64');
                            const rate = e.data.rate || 24000;
                            return { at: e.at, ms: (buf.length / 2 / rate) * 1000, tail: tailDb(buf), buf, rate };
                        });
                    const p120 = playback(chunks, 120);
                    const sq = playback(chunks, 120, true);
                    let need = null;
                    for (let j = 0; j <= 4000; j += 50) {
                        if (playback(chunks, j).holes === 0) {
                            need = j;
                            break;
                        }
                    }
                    const voiceS = chunks.reduce((a, c) => a + c.ms, 0) / 1000;
                    const row = {
                        режим: mode,
                        голос: voice,
                        запись: rec,
                        прогон: run,
                        обрывы120: p120.holes,
                        провалы120: p120.anyUnder,
                        нуженЗапас: need === null ? '>4' : need / 1000,
                        отставание: Math.round((p120.playEnd - speechEnd) / 100) / 10,
                        отставаниеСжатие: Math.round((sq.playEnd - speechEnd) / 100) / 10,
                        обрывыСжатие: sq.holes,
                        голосС: Math.round(voiceS * 10) / 10,
                        речьС: Math.round((pcm.length / 32000) * 10) / 10,
                    };
                    rows.push(row);
                    console.log(JSON.stringify(row));
                    if (OUT && run === 1) wav(Buffer.concat(chunks.map((c) => c.buf)), path.join(OUT, `tempo-${mode}-${voice}-${rec}.wav`));
                    t.close();
                    s.close();
                    await delay(3000);
                }
            }
        }
        await delay(1500);
        const cpu = [...server.log().matchAll(/подвижный темп \{[\s\S]*?голос, с'?: ([\d.]+)[\s\S]*?после растяжки, с'?: ([\d.]+)[\s\S]*?темп наибольший'?: ([\d.]+)[\s\S]*?процессор, мс'?: (\d+)/g)].map((m) => ({
            голосС: +m[1],
            послеС: +m[2],
            темпМакс: +m[3],
            процессорМс: +m[4],
        }));
        if (cpu.length) console.log('растяжка на сервере:', JSON.stringify(cpu));
    } finally {
        server.child.kill('SIGTERM');
        await delay(1500);
    }
}

// сводка: по режиму, голосу и записи — среднее и разброс
console.log('\nСВОДКА');
const key = (r) => `${r.режим} ${r.голос} ${r.запись}`;
const groups = new Map();
for (const r of rows) {
    if (!groups.has(key(r))) groups.set(key(r), []);
    groups.get(key(r)).push(r);
}
for (const [k, g] of groups) {
    const list = (f) => g.map((r) => r[f]).join(' / ');
    const avg = (f) => (g.reduce((a, r) => a + (+r[f] || 0), 0) / g.length).toFixed(1);
    console.log(
        `${k}: обрывы120 ${list('обрывы120')} | нужен запас ${list('нуженЗапас')} с | отставание ${list('отставание')} (ср. ${avg('отставание')}) с | ` +
            `со сжатием пауз ${list('отставаниеСжатие')} (ср. ${avg('отставаниеСжатие')}) с, обрывы ${list('обрывыСжатие')} | голос ${list('голосС')} с из ${g[0].речьС}`
    );
}
