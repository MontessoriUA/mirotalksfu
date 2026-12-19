// Montemeet dev translate room: перевод внутри комнаты, а не в обход неё.
//
// Проверяет второй, тихий канал (app/src/MontemeetTranslate.js, вариант Б из
// Montemeet/app-spec/TRANSLATE.md §6): участник отдаёт копию своего звука, а
// перевод приходит ТОЛЬКО тому, у кого язык другой.
//
// Сценарии:
//   off        — поставщик не настроен: событий перевода нет вовсе, комната
//                работает как раньше;
//   room       — комната не в списке разрешённых: перевод не включается;
//   pair       — ведущий и студент с разными языками: говорящему возвращается
//                «что услышали», слушателю — перевод текстом и голосом;
//   student-text — студенту студента только текст, ведущему голос (01.12);
//   keep-own   — свой язык студента не затирается правкой педагога (01.12);
//   for-all    — ведущий включает перевод обоим, студент такого права не имеет;
//   same-lang  — у обоих один язык: сессия не открывается и деньги не тратятся;
//   same-speech — говорящий перешёл на язык слушателя: перевод не дублирует
//             его живую речь;
//   lobby      — ожидающему в зале перевод не дают.
//   tone       — оригинал по каждому говорящему (07.12): речь педагога — не «инструмент»; ноты без слов —
//                «инструмент» (громко), тишина — обратно; студент заговорил на языке педагога — педагогу
//                «на твоём языке» (не глушить). Ходит к поставщику, как pair.
//
// Сценарий pair ходит к настоящему поставщику и тратит несколько секунд звука
// (доли цента). Остальные денег не стоят.
//
// Скрипт сам поднимает сервер со своим набором переменных. Нужен ключ:
//   TRANSLATE_QWEN_KEY в .env стенда.
//
// Запуск: node dev-translate-room.mjs [off|room|pair|same-lang|lobby]

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';

process.env.DOTENV_CONFIG_QUIET = 'true';
try {
    process.loadEnvFile(path.join(import.meta.dirname, '.env'));
} catch {
    /* .env может не быть */
}

// По умолчанию поднимаем свой сервер. Против боевого — MM_TEST_BASE и
// MM_TEST_ROOM (там сценарии off/room/lobby пропускаются: чужие настройки не
// трогаем, проверяем только сквозной перевод).
const PORT = 3016;
const EXTERNAL = String(process.env.MM_TEST_BASE || '').trim();
const BASE = EXTERNAL || `https://localhost:${PORT}`;
const ROOM = String(process.env.MM_TEST_ROOM || 'spec-lesson').trim();
// Имя ведущего задаёт реестр комнат, и в разных комнатах оно разное:
// на стенде spec-lesson это Teacher, на боевом montemeet-test — Zal.
const PRESENTER = String(process.env.MM_TEST_PRESENTER || 'Teacher').trim();
const TIMEOUT = 8000;
const HERE = import.meta.dirname;
const PHRASES = process.env.TRANSLATE_PHRASES || path.resolve(HERE, '..', 'Montemeet', 'app-spec', 'translate-phrases');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- сырое соединение engine.io ----------

function open() {
    const url = BASE.replace(/^http/, 'ws') + '/socket.io/?EIO=4&transport=websocket';
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(url, { rejectUnauthorized: false });
        const acks = new Map();
        const events = [];
        const waiters = [];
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
                return new Promise((res, rej) => {
                    acks.set(id, res);
                    setTimeout(() => acks.has(id) && (acks.delete(id), rej(new Error('ответа нет'))), TIMEOUT);
                });
            },
            // ждём событие с именем name не дольше ms
            wait(name, ms = 12000) {
                const found = events.find((e) => e.name === name);
                if (found) return Promise.resolve(found.data);
                return new Promise((res) => {
                    const w = { name, res };
                    waiters.push(w);
                    setTimeout(() => {
                        const i = waiters.indexOf(w);
                        if (i >= 0) waiters.splice(i, 1);
                        res(null);
                    }, ms);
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
                for (let i = waiters.length - 1; i >= 0; i--) {
                    if (waiters[i].name === name) {
                        waiters[i].res(data);
                        waiters.splice(i, 1);
                    }
                }
            }
        });
        ws.on('error', reject);
        setTimeout(() => reject(new Error('нет рукопожатия')), TIMEOUT);
    });
}

async function join(room, name) {
    const c = await open();
    await c.emit('createRoom', { room_id: room }, true);
    const joined = await c.emit(
        'join',
        {
            room_id: room,
            peer_info: {
                peer_name: name,
                peer_id: c.sid,
                peer_uuid: 'tr-' + name,
                peer_audio: false,
                peer_video: false,
            },
        },
        true
    );
    return { c, joined };
}

// ---------- сервер ----------

async function startServer(extra) {
    if (EXTERNAL) return null; // работаем против уже запущенного сервера
    const env = {
        ...process.env,
        SERVER_LISTEN_PORT: String(PORT),
        SERVER_HOST_URL: BASE,
        SFU_MIN_PORT: '41400',
        SFU_MAX_PORT: '41500',
        TRANSLATE_URL: '',
        TRANSLATE_KEY: '',
        TRANSLATE_ROOMS: '',
        TRANSLATE_GLOSSARY: '',
        ...extra,
    };
    const child = spawn(process.execPath, ['app/src/Server.js'], { cwd: HERE, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.logText = () => out.replace(/\x1b\[[0-9;]*m/g, ''); // журнал сервера — для сценариев, что смотрят в него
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

async function stopServer(child) {
    if (!child || child.exitCode !== null) return;
    child.kill('SIGTERM');
    for (let i = 0; i < 20 && child.exitCode === null; i++) await delay(250);
    if (child.exitCode === null) child.kill('SIGKILL');
}

// MM_TRANSLATE_MOCK=1 — без ключа и без денег: заглушка поставщика (dev-translate-mock.mjs, 20.12)
const MOCK =
    process.env.MM_TRANSLATE_MOCK === '1' && !EXTERNAL
        ? await (await import('./dev-translate-mock.mjs')).startMock({ port: 3398, log: () => {} })
        : null;
if (MOCK) console.log(`заглушка перевода: ${MOCK.url}\n`);
const live = {
    TRANSLATE_URL: MOCK ? MOCK.url : process.env.TRANSLATE_QWEN_URL || 'wss://ap-southeast-1.maas.qwencloudapi.com/api-ws/v1/realtime',
    TRANSLATE_MODEL: process.env.TRANSLATE_QWEN_MODEL || 'qwen3.8-livetranslate-flash-realtime',
    TRANSLATE_KEY: MOCK ? 'mock' : process.env.TRANSLATE_QWEN_KEY || '',
    TRANSLATE_ROOMS: ROOM,
    TRANSLATE_GLOSSARY: path.join(PHRASES, 'phrases.json'),
};

const results = [];
const check = (scenario, checks) => {
    const pass = Object.values(checks).every(Boolean);
    results.push({ scenario, pass, checks });
    console.log(`${pass ? '+' : '—'} ${scenario}`, JSON.stringify(checks));
};

// ---------- звук для проверки ----------

function pcmChunks(id = 'piano-03') {
    const file = path.join(PHRASES, 'audio', '16k-live', `${id}.wav`);
    const fallback = path.join(PHRASES, 'audio', '16k', `${id}.wav`);
    const use = fs.existsSync(file) ? file : fallback;
    const b = fs.readFileSync(use);
    let pos = 12;
    let pcm = null;
    while (pos + 8 <= b.length) {
        const name = b.toString('ascii', pos, pos + 4);
        const size = b.readUInt32LE(pos + 4);
        if (name === 'data') {
            pcm = b.subarray(pos + 8, Math.min(pos + 8 + size, b.length));
            break;
        }
        pos += 8 + size + (size % 2);
    }
    if (!pcm) throw new Error('нет звука для проверки: ' + use);
    const frame = 3200; // 100 мс при 16 кГц
    const out = [];
    for (let i = 0; i < pcm.length; i += frame) out.push(pcm.subarray(i, i + frame).toString('base64'));
    return out;
}

// ---------- сценарии ----------

async function off() {
    const server = await startServer({});
    try {
        const { c } = await join(ROOM, 'TrOff');
        const ans = await c.emit('translateJoin', { lang: 'ru' }, true).catch(() => 'нет ответа');
        await delay(500);
        check('off', {
            serverAlive: true,
            noHandler: ans === 'нет ответа',
            noState: !c.events.some((e) => e.name.startsWith('translate')),
        });
        c.close();
    } finally {
        await stopServer(server);
    }
}

async function room() {
    const server = await startServer({ ...live, TRANSLATE_ROOMS: 'другая-комната' });
    try {
        const { c } = await join(ROOM, 'TrRoom');
        const ans = await c.emit('translateJoin', { lang: 'ru' }, true).catch(() => 'нет ответа');
        check('room', { notAllowed: ans === 'нет ответа' });
        c.close();
    } finally {
        await stopServer(server);
    }
}

async function pair() {
    if (!live.TRANSLATE_KEY) {
        check('pair', { ключЕсть: false });
        console.error('    нет TRANSLATE_QWEN_KEY в .env — сценарий пропущен');
        return;
    }
    const server = await startServer(live);
    try {
        // Говорит ведущий: с 01.12 студенту студента перевод идёт только
        // текстом, голос — от ведущего и ведущему (сценарий student-text).
        const a = await join(ROOM, PRESENTER);
        const b = await join(ROOM, 'TrZh');
        // третий — с другим языком: у речи ведущего две сессии, а «что
        // услышали» ему должно приходить одно, не по разу на язык (07.12)
        const e = await join(ROOM, 'TrEn');
        const ra = await a.c.emit('translateJoin', { lang: 'ru' }, true);
        const rb = await b.c.emit('translateJoin', { lang: 'zh' }, true);
        await e.c.emit('translateJoin', { lang: 'en' }, true);

        const chunks = pcmChunks();
        for (const ch of chunks) {
            a.c.emit('translateAudio', { audio: ch });
            await delay(100);
        }
        // Тишину шлём непрерывно, как это делает живой микрофон: поставщик
        // закрывает фразу по тишине, и без потока он её не закроет вовсе.
        const silence = Buffer.alloc(3200).toString('base64');
        const keepAlive = setInterval(() => a.c.emit('translateAudio', { audio: silence }), 100);

        const text = await b.c.wait('translateText', 14000);
        const voice = await b.c.wait('translateVoice', 14000);
        // «Что услышали» приходит в конце фразы, позже первого куска перевода,
        // поэтому ждём отдельно, а не смотрим накопленное.
        const findHeard = () => a.c.events.find((e) => e.name === 'translateText' && e.data?.kind === 'heard');
        for (let i = 0; i < 60 && !findHeard(); i++) await delay(200);
        const heardBySpeaker = findHeard();
        await delay(2500); // вторая сессия закрыла бы ту же фразу чуть позже
        const heardTexts = a.c.events.filter((x) => x.name === 'translateText' && x.data?.kind === 'heard').map((x) => x.data.text);
        const speakerGotVoice = a.c.events.some((x) => x.name === 'translateVoice');

        clearInterval(keepAlive);
        check('pair', {
            обаВключились: ra?.ok === true && rb?.ok === true,
            слушательПолучилТекст: !!text,
            слушательПолучилГолос: !!voice,
            говорящемуВернулиУслышанное: !!heardBySpeaker,
            услышанноеБезПовторов: new Set(heardTexts).size === heardTexts.length,
            говорящемуНеШлютГолос: !speakerGotVoice,
        });
        if (text) console.log(`    слушателю: ${text.kind} «${String(text.text).slice(0, 60)}»`);
        if (heardBySpeaker) console.log(`    говорящему: услышано «${String(heardBySpeaker.data.text).slice(0, 60)}»`);
        a.c.close();
        b.c.close();
        e.c.close();
    } finally {
        await stopServer(server);
    }
}

// Говорящий перешёл на язык слушателя: переводить нечего, и дублировать его
// живую речь нельзя (заход 24.11). У Qwen своего выключателя для этого нет —
// глушим сами, по письменности транскрипта.
async function sameSpeech() {
    if (!live.TRANSLATE_KEY) {
        check('same-speech', { ключЕсть: false });
        return;
    }
    const server = await startServer(live);
    try {
        const a = await join(ROOM, 'TrEn');
        const b = await join(ROOM, 'TrRu2');
        // A объявил себя англоговорящим, но говорит по-русски — как Иван,
        // когда переключился на язык собеседницы
        await a.c.emit('translateJoin', { lang: 'en' }, true);
        await b.c.emit('translateJoin', { lang: 'ru' }, true);

        const chunks = pcmChunks('piano-03'); // русская фраза
        for (const ch of chunks) {
            a.c.emit('translateAudio', { audio: ch });
            await delay(100);
        }
        const silence = Buffer.alloc(3200).toString('base64');
        const keepAlive = setInterval(() => a.c.emit('translateAudio', { audio: silence }), 100);
        await delay(12000);
        clearInterval(keepAlive);

        // Проверяем только одно: живую речь не дублируют. Транскрипт тут
        // требовать нельзя — на чистой речи целевого языка поставщик молчит
        // сам и не присылает вообще ничего (замер 24.11).
        check('same-speech', {
            слушателюНеДублируют:
                !b.c.events.some((e) => e.name === 'translateVoice') &&
                !b.c.events.some((e) => e.name === 'translateText' && e.data?.kind === 'translated'),
        });
        console.log('    события говорящего:', a.c.events.map((e) => e.name + (e.data?.kind ? '/' + e.data.kind : '')).join(', ') || 'нет');
        console.log('    события слушателя: ', b.c.events.map((e) => e.name + (e.data?.kind ? '/' + e.data.kind : '')).join(', ') || 'нет');
        a.c.close();
        b.c.close();
    } finally {
        await stopServer(server);
    }
}

// Ведущий включает перевод за всех: студенту приходит команда подняться с
// назначенным языком. Заход 24.11: параметр обработчика затенил функцию
// разрешённых языков («langs is not a function»), и перевод не включался вовсе.
async function forAll() {
    const server = await startServer(live);
    try {
        const t = await join(ROOM, PRESENTER); // ведущий по реестру комнаты
        const s = await join(ROOM, 'Pupil');
        // Шлём ровно то же, что браузер: свой язык и язык остальных. Кому что
        // назначить, решает сервер по списку комнаты — клиент на момент
        // нажатия ещё никого не знает.
        const r = await t.c.emit('translateForAll', { on: true, me: 'ru', others: 'zh' }, true);
        const turnOn = await s.c.wait('translateTurnOn', 4000);
        const voiceOk = await t.c.emit('translateVoiceMode', { voice: 'male' }, true);
        const voiceBad = await t.c.emit('translateVoiceMode', { voice: 'шёпот' }, true);
        const voiceDenied = await s.c
            .emit('translateVoiceMode', { voice: 'female' }, true)
            .catch(() => ({ error: 'нет ответа' }));
        const denied = await s.c
            .emit('translateForAll', { on: false }, true)
            .catch(() => ({ error: 'нет ответа' }));

        check('for-all', {
            ведущемуРазрешили: r?.ok === true,
            студентуПришлаКоманда: !!turnOn,
            языкНазначенВерно: turnOn?.lang === 'zh',
            студентуВключатьЗаВсехНельзя: !!denied?.error,
            назначеноДвоим: r?.set === 2,
            голосМеняется: voiceOk?.ok === true && voiceOk.voice === 'male',
            выдуманныйГолосНеПринят: !!voiceBad?.error,
            студентуГолосМенятьНельзя: !!voiceDenied?.error,
        });
        t.c.close();
        s.c.close();
    } finally {
        await stopServer(server);
    }
}

// Студенту студента — только текст (решение Ивана 01.12). Ведущий слушает по-
// английски, студент А говорит по-русски, студент Б слушает по-китайски: ведущему
// перевод голосом, Б — текстом без голоса. Ходит к поставщику (доли цента).
async function studentText() {
    const server = await startServer(live);
    try {
        const t = await join(ROOM, PRESENTER);
        const a = await join(ROOM, 'PupilA');
        const b = await join(ROOM, 'PupilB');
        await t.c.emit('translateForAll', { on: true, me: 'en', others: 'ru' }, true);
        await b.c.emit('translateJoin', { lang: 'zh' }, true); // Б выбрал себе китайский
        await delay(500);
        const chunks = pcmChunks();
        for (const ch of chunks) {
            a.c.emit('translateAudio', { audio: ch });
            await delay(100);
        }
        // тишина в конце — поставщик закрывает фразу
        const quiet = Buffer.alloc(3200).toString('base64');
        for (let i = 0; i < 25; i++) {
            a.c.emit('translateAudio', { audio: quiet });
            await delay(100);
        }
        await delay(6000);
        const got = (c, name, kind) =>
            c.events.filter((e) => e.name === name && (!kind || e.data?.kind === kind)).length;
        check('student-text', {
            ведущемуГолос: got(t.c, 'translateVoice') > 0,
            ведущемуТекст: got(t.c, 'translateText', 'translated') > 0,
            студентуТекст: got(b.c, 'translateText', 'translated') > 0,
            студентуБезГолоса: got(b.c, 'translateVoice') === 0,
        });
        t.c.close();
        a.c.close();
        b.c.close();
    } finally {
        await stopServer(server);
    }
}

// Свой язык студента не затирается правкой педагога (найдено 01.12): педагог
// меняет общий язык студента — у выбравшего себе свой остаётся свой. Вернулся к
// общему — снова идёт за педагогом. Денег не стоит.
async function keepOwn() {
    const server = await startServer(live);
    try {
        const t = await join(ROOM, PRESENTER);
        const a = await join(ROOM, 'PupilA');
        const b = await join(ROOM, 'PupilB');
        await t.c.emit('translateForAll', { on: true, me: 'ru', others: 'en' }, true);
        // браузер, приняв язык от педагога, сам подтверждает его translateJoin
        await a.c.emit('translateJoin', { lang: 'en' }, true);
        await b.c.emit('translateJoin', { lang: 'en' }, true);
        await b.c.emit('translateJoin', { lang: 'zh' }, true); // Б выбрал себе китайский
        a.c.events.length = 0;
        b.c.events.length = 0;
        await t.c.emit('translateForAll', { on: true, me: 'ru', others: 'de' }, true);
        const aOn = await a.c.wait('translateTurnOn', 3000);
        const bState = await b.c.wait('translateState', 3000);
        await delay(300);
        const bOn = b.c.events.filter((e) => e.name === 'translateTurnOn').map((e) => e.data?.lang);
        // Б вернулся к общему — следующая правка педагога снова его ведёт
        await b.c.emit('translateJoin', { lang: 'de' }, true);
        b.c.events.length = 0;
        await t.c.emit('translateForAll', { on: true, me: 'ru', others: 'fr' }, true);
        const bOn2 = await b.c.wait('translateTurnOn', 3000);
        check('keep-own', {
            общийСменилсяУА: aOn?.lang === 'de',
            уБОстался: bOn.every((l) => l === 'zh') && bState?.lang === 'zh',
            вернувшийсяИдётЗаПедагогом: bOn2?.lang === 'fr',
        });
        t.c.close();
        a.c.close();
        b.c.close();
    } finally {
        await stopServer(server);
    }
}

// «Выбранным» (решение Ивана 01.12): педагог ставит язык одному студенту в списке
// участников, включает перевод — перевод получает только он. Педагогу приходит
// список студентов с языками. Денег не стоит.
async function selected() {
    const server = await startServer(live);
    try {
        const t = await join(ROOM, PRESENTER);
        const a = await join(ROOM, 'PupilA');
        const b = await join(ROOM, 'PupilB');
        await delay(1200);
        const mode = await t.c.emit('translateMode', { mode: 'selected' }, true);
        const forB = await t.c.emit('translateFor', { id: b.c.sid, lang: 'zh' }, true);
        const denied = await a.c.emit('translateFor', { id: a.c.sid, lang: 'en' }, true).catch(() => ({ error: 'нет' }));
        const r = await t.c.emit('translateForAll', { on: true, me: 'ru', others: 'en' }, true);
        const bOn = await b.c.wait('translateTurnOn', 3000);
        await delay(800);
        const aOn = a.c.events.some((e) => e.name === 'translateTurnOn');
        const choices = t.c.events.filter((e) => e.name === 'translateChoices').pop()?.data;
        const of = (name) => choices?.people?.find((p) => p.name === name);
        check('selected', {
            режимПринят: mode?.ok === true && choices?.mode === 'selected',
            языкОдномуПринят: forB?.ok === true,
            студентуСтавитьНельзя: !!denied?.error,
            включилось: r?.ok === true,
            выбранномуПеревод: bOn?.lang === 'zh',
            невыбранномуНет: !aOn,
            педагогВидитЯзыки: of('PupilB')?.lang === 'zh' && of('PupilA')?.lang === '',
        });
        t.c.close();
        a.c.close();
        b.c.close();
    } finally {
        await stopServer(server);
    }
}

// Язык одному при идущем переводе «всем»: педагог снимает студенту перевод —
// тот выходит из перевода и узнаёт об этом; ставит снова — включается. Включение
// заново после выключения сохраняет выбор. Денег не стоит.
async function forOne() {
    const server = await startServer(live);
    try {
        const t = await join(ROOM, PRESENTER);
        const a = await join(ROOM, 'PupilA');
        await t.c.emit('translateForAll', { on: true, me: 'ru', others: 'en' }, true);
        await a.c.wait('translateTurnOn', 3000);
        a.c.events.length = 0;
        await t.c.emit('translateFor', { id: a.c.sid, lang: '' }, true);
        const off = await a.c.wait('translateState', 3000);
        a.c.events.length = 0;
        await t.c.emit('translateFor', { id: a.c.sid, lang: 'de' }, true);
        const back = await a.c.wait('translateTurnOn', 3000);
        // выключили и включили снова — у студента его язык, а не общий
        await t.c.emit('translateForAll', { on: false }, true);
        a.c.events.length = 0;
        await t.c.emit('translateForAll', { on: true, me: 'ru', others: 'en' }, true);
        const again = await a.c.wait('translateTurnOn', 3000);
        check('for-one', {
            сняли: off?.on === false,
            поставилиСнова: back?.lang === 'de',
            послеВыключенияСвой: again?.lang === 'de',
        });
        t.c.close();
        a.c.close();
    } finally {
        await stopServer(server);
    }
}

// На концерте умолчание — «выбранным»: язык нужен одному-двум гостям, а не всему
// залу. Денег не стоит.
async function concertDefault() {
    const server = await startServer({ ...live, TRANSLATE_ROOMS: 'spec-concert' });
    try {
        const z = await join('spec-concert', 'Zal');
        const g = await join('spec-concert', 'Guest1');
        await delay(1500);
        const choices = z.c.events.filter((e) => e.name === 'translateChoices').pop()?.data;
        const r = await z.c.emit('translateForAll', { on: true, me: 'uk', others: 'en' }, true).catch(() => null);
        await delay(800);
        check('concert-default', {
            режимВыбранным: choices?.mode === 'selected',
            гостюБезВыбораНеВключили: !g.c.events.some((e) => e.name === 'translateTurnOn'),
            залВключил: r?.ok === true || !!r?.error,
        });
        z.c.close();
        g.c.close();
    } finally {
        await stopServer(server);
    }
}

// Опустела комната — урок кончился: «выбранным» и языки студентов не переживают
// его (прогон 05.12: «выбранным» осталось от прошлого урока). Денег не стоит.
async function resetOnEmpty() {
    const server = await startServer(live);
    try {
        const t = await join(ROOM, PRESENTER);
        const a = await join(ROOM, 'PupilA');
        await delay(1000);
        await t.c.emit('translateMode', { mode: 'selected' }, true);
        await t.c.emit('translateFor', { id: a.c.sid, lang: 'zh' }, true);
        a.c.close(); // последним уходит студент — он не в переводе
        await delay(300);
        t.c.close();
        await delay(2500);
        const t2 = await join(ROOM, PRESENTER);
        const a2 = await join(ROOM, 'PupilA');
        await delay(1500);
        const choices = t2.c.events.filter((e) => e.name === 'translateChoices').pop()?.data;
        check('reset-on-empty', {
            режимСнова: choices?.mode === 'all',
            языкСтудентаЗабыт: choices?.people?.find((p) => p.name === 'PupilA')?.own === false,
        });
        t2.c.close();
        a2.c.close();
    } finally {
        await stopServer(server);
    }
}

// Вышел кнопкой «Выйти» — перевод у остальных не гаснет (урок Виктории 13.12).
// Стоковый выход обнуляет у сокета номер комнаты, и проверка «комната опустела»
// через 0,8 с находила пустоту: состояние перевода комнаты стиралось, сессии
// всех закрывались. Видно по настройкам: «выбранным» и язык студента должны
// пережить уход третьего.
async function exitKeeps() {
    const server = await startServer(live);
    try {
        const t = await join(ROOM, PRESENTER);
        const a = await join(ROOM, 'PupilA');
        await delay(800);
        await t.c.emit('translateMode', { mode: 'selected' }, true);
        await t.c.emit('translateFor', { id: a.c.sid, lang: 'zh' }, true);
        const g = await join(ROOM, 'Guest');
        await delay(500);
        await g.c.emit('exitRoom', {}, true).catch(() => null);
        g.c.close();
        await delay(2000);
        const before = t.c.events.length;
        const p = await join(ROOM, 'PupilB');
        await delay(1500);
        const choices = t.c.events.slice(before).filter((e) => e.name === 'translateChoices').pop()?.data;
        check('exit-keeps', {
            режимУцелел: choices?.mode === 'selected',
            языкСтудентаУцелел: choices?.people?.find((x) => x.name === 'PupilA')?.lang === 'zh',
        });
        t.c.close();
        a.c.close();
        p.c.close();
    } finally {
        await stopServer(server);
    }
}

// Знак «началась речь» (07.12): слушатель, которому перевод придёт голосом,
// узнаёт о начале фразы раньше, чем приходит перевод, — и приглушает оригинал с
// начала. И голос перевода выровнен по громкости. Ходит к поставщику.
async function speechSignal() {
    const server = await startServer(live);
    try {
        const t = await join(ROOM, PRESENTER);
        const s = await join(ROOM, 'TrZh');
        await t.c.emit('translateJoin', { lang: 'ru' }, true);
        await s.c.emit('translateJoin', { lang: 'zh' }, true);
        for (const ch of pcmChunks()) {
            t.c.emit('translateAudio', { audio: ch });
            await delay(100);
        }
        const quiet = Buffer.alloc(3200).toString('base64');
        for (let i = 0; i < 30; i++) {
            t.c.emit('translateAudio', { audio: quiet });
            await delay(100);
        }
        await delay(5000);
        const first = (name, pred = () => true) => s.c.events.find((e) => e.name === name && pred(e.data));
        const started = first('translateSpeech', (d) => d.state === 'start');
        const text = first('translateSpeech', (d) => d.state === 'text');
        const voice = first('translateVoice');
        // громкость речи в голосе перевода
        let sum = 0;
        let cnt = 0;
        for (const e of s.c.events.filter((x) => x.name === 'translateVoice')) {
            const b = Buffer.from(e.data.audio, 'base64');
            for (let i = 0; i + 2400 <= b.length; i += 2400) {
                let en = 0;
                for (let j = i; j < i + 2400; j += 2) en += (b.readInt16LE(j) / 32768) ** 2;
                en /= 1200;
                if (en > 10 ** -4.5) {
                    sum += en;
                    cnt++;
                }
            }
        }
        const db = cnt ? 10 * Math.log10(sum / cnt) : -99;
        check('speech-signal', {
            началоРечи: !!started,
            словаРаспознаны: !!text,
            раньшеПеревода: !!started && !!voice && started.at < voice.at,
            громкостьРовная: db > -21 && db < -13,
            говорящемуЗнакаНет: !t.c.events.some((e) => e.name === 'translateSpeech'),
        });
        if (started && voice) console.log(`    знак раньше перевода на ${((voice.at - started.at) / 1000).toFixed(1)} с; громкость речи перевода ${db.toFixed(1)} дБFS`);
        t.c.close();
        s.c.close();
    } finally {
        await stopServer(server);
    }
}

// Ноты без слов, 16 кГц PCM16, кусками по 100 мс: мелодия из тонов с обертонами, по 400 мс на ноту
function musicChunks(seconds = 6) {
    const rate = 16000;
    const notes = [262, 330, 392, 523, 392, 330, 294, 349, 440, 349, 294, 247];
    const pcm = Buffer.alloc(seconds * rate * 2);
    for (let i = 0; i < seconds * rate; i++) {
        const t = i / rate;
        const f = notes[Math.floor(t / 0.4) % notes.length];
        const within = (t % 0.4) / 0.4;
        const env = Math.min(1, within * 20) * (1 - 0.5 * within);
        const v = 0.22 * env * (Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(4 * Math.PI * f * t) + 0.2 * Math.sin(6 * Math.PI * f * t));
        pcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), i * 2);
    }
    const out = [];
    for (let i = 0; i < pcm.length; i += 3200) out.push(pcm.subarray(i, i + 3200).toString('base64'));
    return out;
}

async function tone() {
    if (!live.TRANSLATE_KEY) {
        check('tone', { ключЕсть: false });
        return;
    }
    const server = await startServer(live);
    const silence = Buffer.alloc(3200).toString('base64');
    const send = async (c, chunks) => {
        for (const ch of chunks) {
            c.emit('translateAudio', { audio: ch });
            await delay(100);
        }
    };
    const tonesOf = (c) => c.events.filter((e) => e.name === 'translateTone').map((e) => e.data);
    try {
        const t = await join(ROOM, PRESENTER);
        const s = await join(ROOM, 'TrEn');
        await t.c.emit('translateJoin', { lang: 'ru' }, true);
        await s.c.emit('translateJoin', { lang: 'en' }, true);

        // 1. педагог говорит — «инструмента» у студента быть не должно
        const tS = Date.now();
        // монолог: три фразы подряд без пауз
        await send(t.c, [...pcmChunks('piano-03'), ...pcmChunks('piano-01'), ...pcmChunks('piano-02')]);
        if (process.env.TONE_DEBUG) {
            console.log('    речь:', s.c.events.filter((e) => /translate(Speech|Tone)/.test(e.name)).map((e) => `${e.at - tS}мс ${e.name} ${JSON.stringify(e.data).slice(0, 60)}`).join('\n          '));
        }
        await send(t.c, Array(25).fill(silence));
        const afterSpeech = tonesOf(s.c).filter((d) => d.music === true).length;

        // 2. педагог играет ноты 6 с — «инструмент»; потом 2,5 с тишины — обратно
        s.c.events.length = 0;
        const t0 = Date.now();
        let musicAt = null;
        const watch = setInterval(() => {
            if (musicAt === null && tonesOf(s.c).some((d) => d.music === true)) musicAt = Date.now() - t0;
        }, 50);
        await send(t.c, musicChunks(6));
        await send(t.c, Array(28).fill(silence));
        clearInterval(watch);
        if (process.env.TONE_DEBUG) {
            console.log('    ноты:', s.c.events.filter((e) => /translate(Speech|Tone)/.test(e.name)).map((e) => `${e.at - t0}мс ${e.name} ${JSON.stringify(e.data).slice(0, 60)}`).join('\n          '));
        }
        const seq = tonesOf(s.c).map((d) => d.music);

        // 2а. играл и сразу заговорил — вниз, не дожидаясь конца фразы
        s.c.events.length = 0;
        await send(t.c, musicChunks(4));
        const tSpeak = Date.now();
        await send(t.c, [...pcmChunks('piano-01'), ...pcmChunks('piano-02')]);
        await send(t.c, Array(25).fill(silence));
        const downAt = s.c.events.find((e) => e.name === 'translateTone' && e.data?.music === false && e.at >= tSpeak);
        const speakDownMs = downAt ? downAt.at - tSpeak : null;

        // 3. студент говорит по-русски — педагогу «на твоём языке»
        t.c.events.length = 0;
        await send(s.c, pcmChunks());
        await send(s.c, Array(25).fill(silence));
        const mine = tonesOf(t.c).filter((d) => typeof d.mine === 'boolean');

        check('tone', {
            речьНеИнструмент: afterSpeech === 0,
            нотыИнструмент: musicAt !== null && musicAt < 4500,
            тишинаОбратно: seq.length > 1 && seq[seq.length - 1] === false,
            заговорилПослеИгрыВниз: speakDownMs !== null && speakDownMs < 3000,
            студентНаЯзыкеПедагога: mine.some((d) => d.mine === true),
        });
        console.log(
            `    «инструмент» через ${musicAt} мс после начала нот; ход: ${seq.join(' → ')}; ` +
                `заговорил после игры — вниз через ${speakDownMs} мс; педагогу: ${JSON.stringify(mine).slice(0, 80)}`
        );
        t.c.close();
        s.c.close();
    } finally {
        await stopServer(server);
    }
}

// Как ровно доходит голос перевода до слушателя (урок Виктории Шевченко 07.12: «голос то появлялся, то
// внезапно на полуслоге пропадал»). Педагог говорит монолог 42 с в реальном времени; слушатель ловит куски
// голоса и проигрывает их, как браузер: встык, при пустой очереди — с запасом. Считаем провалы внутри фразы.
async function voiceFlow() {
    if (!live.TRANSLATE_KEY && !EXTERNAL) {
        check('voice-flow', { ключЕсть: false });
        return;
    }
    const server = await startServer(live);
    try {
        const t = await join(ROOM, PRESENTER);
        const s = await join(ROOM, 'TrEn');
        await t.c.emit('translateJoin', { lang: 'ru' }, true);
        await s.c.emit('translateJoin', { lang: 'en' }, true);
        const silence = Buffer.alloc(3200).toString('base64');
        for (const ch of pcmChunks('mono-ru')) {
            t.c.emit('translateAudio', { audio: ch });
            await delay(100);
        }
        for (let i = 0; i < 80; i++) {
            t.c.emit('translateAudio', { audio: silence });
            await delay(100);
        }
        const voice = s.c.events
            .filter((e) => e.name === 'translateVoice' && e.data?.audio)
            .map((e) => [e.at, Buffer.from(e.data.audio, 'base64').length / 2 / 24000]);
        const out = {};
        for (const J of [0.12, 0.3, 0.6]) {
            let playAt = 0;
            let holes = 0;
            let holeS = 0;
            let lastAt = 0;
            const first = voice[0]?.[0] || 0;
            for (const [at, d] of voice) {
                const now = (at - first) / 1000;
                if (playAt < now + 0.05) {
                    // провал внутри речи: предыдущий кусок пришёл недавно (не пауза между фразами)
                    if (playAt > 0 && now - lastAt < 1.5) {
                        holes++;
                        holeS += now + J - playAt;
                    }
                    playAt = now + J;
                }
                playAt += d;
                lastAt = now;
            }
            out[`запас${J}`] = `${holes} провалов, ${holeS.toFixed(1)} с`;
        }
        // На чём обрывается пачка перед паузой: громкость последних 40 мс куска и первых 40 мс следующего.
        // Громко — голос пропадает посреди слога.
        const raw = s.c.events.filter((e) => e.name === 'translateVoice' && e.data?.audio).map((e) => Buffer.from(e.data.audio, 'base64'));
        const dbOf = (buf, fromEnd) => {
            const n = Math.min(960, buf.length >> 1);
            const start = fromEnd ? (buf.length >> 1) - n : 0;
            let sum = 0;
            for (let i = 0; i < n; i++) {
                const v = buf.readInt16LE((start + i) * 2) / 32768;
                sum += v * v;
            }
            return Math.round(10 * Math.log10(sum / Math.max(1, n) + 1e-12));
        };
        const cuts = [];
        for (let i = 0; i + 1 < voice.length; i++) {
            const gap = voice[i + 1][0] - voice[i][0];
            if (gap > 400) cuts.push(`${gap}мс: конец ${dbOf(raw[i], true)} дБ, начало ${dbOf(raw[i + 1], false)} дБ`);
        }
        console.log('    паузы в голосе:\n      ' + cuts.join('\n      '));
        const gaps = voice.slice(1).map((v, i) => v[0] - voice[i][0]).sort((a, b) => a - b);
        const voiceS = voice.reduce((a, v) => a + v[1], 0);
        check('voice-flow', { голосПришёл: voiceS > 20 });
        console.log(
            `    голоса ${voiceS.toFixed(1)} с, кусков ${voice.length}; между кусками мс: медиана ${gaps[gaps.length >> 1]}, ` +
                `95% ${gaps[Math.floor(gaps.length * 0.95)]}, макс ${gaps[gaps.length - 1]}; ${JSON.stringify(out)}`
        );
        t.c.close();
        s.c.close();
    } finally {
        await stopServer(server);
    }
}

// Микрофон говорящего доходит рывками (07.12): сервер пишет об этом в журнал. Один участник, слушателей
// нет — сессия поставщика не открывается, денег не стоит. Куски с временем снятия; каждые 3 с — задержка 0,9 с.
async function flowJitter() {
    const server = await startServer({ ...live, TRANSLATE_KEY: live.TRANSLATE_KEY || 'stand' });
    try {
        const t = await join(ROOM, PRESENTER);
        await t.c.emit('translateJoin', { lang: 'ru' }, true);
        const silence = Buffer.alloc(3200).toString('base64');
        const held = [];
        for (let i = 0; i < 330; i++) {
            const piece = { audio: silence, t: Date.now() };
            if (i % 30 >= 21) held.push(piece); // 0,9 с копим — как забитый канал
            else {
                for (const h of held.splice(0)) t.c.emit('translateAudio', h);
                t.c.emit('translateAudio', piece);
            }
            await delay(100);
        }
        await delay(500);
        const warned = /микрофон говорящего доходит рывками/.test(server?.logText?.() || '');
        check('flow-jitter', { вЖурнале: warned });
        t.c.close();
    } finally {
        await stopServer(server);
    }
}

async function sameLang() {
    const server = await startServer(live);
    try {
        const a = await join(ROOM, 'TrOne');
        const b = await join(ROOM, 'TrTwo');
        await a.c.emit('translateJoin', { lang: 'ru' }, true);
        await b.c.emit('translateJoin', { lang: 'ru' }, true);
        const chunks = pcmChunks();
        for (const ch of chunks.slice(0, 10)) {
            a.c.emit('translateAudio', { audio: ch });
            await delay(100);
        }
        await delay(2500);
        check('same-lang', {
            переводНеШлют: !b.c.events.some((e) => e.name === 'translateText' || e.name === 'translateVoice'),
        });
        a.c.close();
        b.c.close();
    } finally {
        await stopServer(server);
    }
}

async function lobby() {
    const server = await startServer({ ...live, TRANSLATE_ROOMS: 'spec-lobby' });
    try {
        const { c, joined } = await join('spec-lobby', 'TrWait');
        const ans = await c.emit('translateJoin', { lang: 'ru' }, true).catch(() => 'нет ответа');
        check('lobby', {
            вЗалеОжидания: joined === 'isLobby' || joined === 'lobby' || joined?.error === 'In lobby',
            переводНеДают: ans === 'нет ответа' || !!ans?.error,
        });
        c.close();
    } finally {
        await stopServer(server);
    }
}

// ---------- запуск ----------

const all = {
    off,
    room,
    pair,
    'for-all': forAll,
    'same-lang': sameLang,
    'same-speech': sameSpeech,
    lobby,
    'student-text': studentText,
    'keep-own': keepOwn,
    selected,
    'for-one': forOne,
    'concert-default': concertDefault,
    'reset-on-empty': resetOnEmpty,
    'exit-keeps': exitKeeps,
    'speech-signal': speechSignal,
    tone,
    'voice-flow': voiceFlow,
    'flow-jitter': flowJitter,
};
const only = process.argv[2];
if (only && !all[only]) {
    console.error('Сценарии: ' + Object.keys(all).join(', '));
    process.exit(2);
}

// с заглушкой эти два без настоящего поставщика смысла не имеют: она не различает
// язык речи (same-speech) и речь от музыки (tone)
const NEEDS_PROVIDER = new Set(['same-speech', 'tone']);
const plan = only
    ? [only]
    : EXTERNAL
      ? ['pair', 'for-all', 'same-speech']
      : Object.keys(all).filter((n) => !(MOCK && NEEDS_PROVIDER.has(n)));
if (MOCK && !only) console.log(`пропущены с заглушкой (нужен настоящий поставщик): ${[...NEEDS_PROVIDER].join(', ')}\n`);
if (EXTERNAL) console.log(`против боевого: ${BASE}, комната ${ROOM} — только сценарий pair\n`);
for (const name of plan) {
    try {
        await all[name]();
    } catch (err) {
        check(name, { ошибка: false });
        console.error('   ', err.message);
    }
}

if (MOCK) await MOCK.close();
const failed = results.filter((r) => !r.pass);
console.log(`\nсценариев: ${results.length} | прошли: ${results.length - failed.length}`);
process.exit(failed.length ? 1 : 0);
