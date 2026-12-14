'use strict';

// Montemeet: посещения уроков по аккаунту — «История посещений» и «Мои уроки»
// кабинета студента (записка моба 10.12, решение Ивана: хранить на сервере).
//
// Пишем только тех, кто вошёл через Google (сессия кабинета, MontemeetAccount),
// только в комнатах кабинета и только не ведущего: педагогу история посещений
// собственных уроков ни к чему. Под одним аккаунтом бывают разные дети
// (родительский телефон), поэтому в посещении — имя, под которым был в уроке.
//
// Хранение — одна строка NDJSON на посещение, без почты: вместо неё метка
// аккаунта (HMAC). Пишется при выходе; идущий урок держим в памяти и отдаём
// «живым». Удаление аккаунта переписывает файл без его строк и оставляет
// пометку «забыт с такого-то времени»: сессии, выданные раньше, больше не пишут
// (на другом устройстве человек мог ещё не выйти). Срок хранения —
// MONTEMEET_VISITS_DAYS (по умолчанию год — учебный год с запасом).

const fs = require('fs');
const path = require('path');
const profiles = require('./MontemeetProfiles');
const account = require('./MontemeetAccount');

const FILE =
    process.env.MONTEMEET_VISITS_FILE ||
    (process.env.MONTEMEET_JOURNAL_FILE
        ? path.join(path.dirname(process.env.MONTEMEET_JOURNAL_FILE), 'montemeet-visits.ndjson')
        : path.join(__dirname, '../../montemeet-visits.ndjson'));
const DAY_MS = 86400000;
const keepDays = () => {
    const n = Number(process.env.MONTEMEET_VISITS_DAYS);
    return Number.isFinite(n) && n > 0 ? n : 365;
};
// пометку «забыт» держим дольше срока сессии — дольше она ничего не отсекает
const FORGET_KEEP_MS = 31 * DAY_MS;
// вернулся в ту же комнату под тем же именем быстрее — тот же урок (как в приложении)
const SAME_VISIT_GAP_MS = 5 * 60 * 1000;
const JOIN_SETTLE_MS = 1500; // стоковый вход асинхронный — даём ему закончить
const TAG_RE = /^[A-Za-z0-9_-]{10,64}$/;

let roomList = null;
let logger = console;
const open = new Map(); // socket.id -> { a, r, n, p, ty, s }
const forgotten = new Map(); // метка -> с какого времени забыт, мс

// ---------- файл ----------

function readLines() {
    let text = '';
    try {
        text = fs.readFileSync(FILE, 'utf-8');
    } catch (e) {
        return [];
    }
    const out = [];
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
            out.push(JSON.parse(line));
        } catch (e) {
            /* битая строка — пропускаем */
        }
    }
    return out;
}

function writeLines(recs) {
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, recs.map((r) => JSON.stringify(r)).join('\n') + (recs.length ? '\n' : ''));
    fs.renameSync(tmp, FILE);
}

function append(rec) {
    try {
        fs.appendFileSync(FILE, JSON.stringify(rec) + '\n');
    } catch (err) {
        logger.error('Montemeet visits write failed', err.message);
    }
}

function loadForgotten(recs) {
    forgotten.clear();
    for (const r of recs) {
        if (r && r.f && r.at) {
            const at = Date.parse(r.at);
            if (Number.isFinite(at) && at > (forgotten.get(r.f) || 0)) forgotten.set(r.f, at);
        }
    }
}

function prune() {
    try {
        const recs = readLines();
        const oldest = Date.now() - keepDays() * DAY_MS;
        const keep = recs.filter((r) => {
            if (r.f) return Date.parse(r.at) > Date.now() - FORGET_KEEP_MS;
            return Date.parse(r.e) >= oldest;
        });
        if (keep.length !== recs.length) writeLines(keep);
        loadForgotten(keep);
    } catch (err) {
        logger.error('Montemeet visits prune failed', err.message);
    }
}

// ---------- урок ----------

function openVisit(socket) {
    try {
        const roomId = socket.room_id;
        if (!roomId || open.has(socket.id) || !profiles.isManagedRoom(roomId)) return;
        const peer = roomList?.get(roomId)?.peers?.get(socket.id);
        if (!peer || peer.peer_info?.peer_presenter) return;
        const acc = account.fromSocket(socket);
        if (!acc) return;
        const a = account.tagOf(acc.email);
        if (!a || (forgotten.get(a) || 0) >= acc.issuedAt) return;
        const room = profiles.forRoom(roomId);
        open.set(socket.id, {
            a,
            r: roomId,
            n: String(peer.peer_info?.peer_name || '').slice(0, 60),
            p: room.presenterName || null,
            ty: room.name || null,
            s: Date.now(),
        });
    } catch (err) {
        logger.error('Montemeet visits open failed', err.message);
    }
}

function closeVisit(socket) {
    const v = open.get(socket.id);
    if (!v) return;
    open.delete(socket.id);
    // имя могли сменить в уроке — берём последнее
    const peer = roomList?.get(v.r)?.peers?.get(socket.id);
    const name = String(peer?.peer_info?.peer_name || v.n).slice(0, 60);
    append({ a: v.a, r: v.r, n: name, p: v.p, ty: v.ty, s: new Date(v.s).toISOString(), e: new Date().toISOString() });
}

function attachSocket(socket) {
    socket.on('join', () => setTimeout(() => openVisit(socket), JOIN_SETTLE_MS));
    socket.on('exitRoom', () => closeVisit(socket));
    socket.on('disconnect', () => closeVisit(socket));
}

// ---------- чтение и удаление ----------

function shape(v, live) {
    const s = Date.parse(v.s);
    const e = live ? Date.now() : Date.parse(v.e);
    return {
        room: v.r,
        name: v.n || '',
        teacher: v.p || null,
        type: v.ty || null,
        startedAt: new Date(s).toISOString(),
        endedAt: live ? null : new Date(e).toISOString(),
        minutes: Math.max(1, Math.round((e - s) / 60000)),
        live: !!live,
    };
}

// Посещения аккаунта, новые сверху; идущие — первыми. Обрыв с возвратом в ту же
// комнату под тем же именем в пределах пяти минут — одно посещение.
function read(tag, { days } = {}) {
    if (!TAG_RE.test(String(tag || ''))) return [];
    const since = Date.now() - Math.min(Number(days) > 0 ? Number(days) : keepDays(), keepDays()) * DAY_MS;
    const closed = readLines()
        .filter((r) => r && r.a === tag && r.s && r.e && Date.parse(r.e) >= since)
        .sort((x, y) => Date.parse(x.s) - Date.parse(y.s));
    const merged = [];
    for (const v of closed) {
        const last = merged[merged.length - 1];
        if (last && last.r === v.r && last.n === v.n && Date.parse(v.s) - Date.parse(last.e) < SAME_VISIT_GAP_MS) {
            if (Date.parse(v.e) > Date.parse(last.e)) last.e = v.e;
        } else merged.push({ ...v });
    }
    const out = merged.reverse().map((v) => shape(v, false));
    const live = [...open.values()]
        .filter((v) => v.a === tag)
        .sort((x, y) => y.s - x.s)
        .map((v) => {
            // идущий урок продолжает недавнее посещение той же комнаты — склеиваем
            const prev = out.find((c) => c.room === v.r && c.name === v.n);
            const startMs =
                prev && v.s - Date.parse(prev.endedAt) < SAME_VISIT_GAP_MS ? Date.parse(prev.startedAt) : v.s;
            if (startMs !== v.s) out.splice(out.indexOf(prev), 1);
            return shape({ ...v, s: new Date(startMs).toISOString() }, true);
        });
    return [...live, ...out];
}

// Забыть аккаунт: строки посещений — из файла, идущие уроки — из памяти, и
// пометка, чтобы выданные раньше сессии больше не писали.
function forget(tag) {
    if (!TAG_RE.test(String(tag || ''))) return -1;
    let removed = 0;
    try {
        const recs = readLines();
        const keep = recs.filter((r) => r.a !== tag && r.f !== tag);
        removed = recs.length - keep.length;
        keep.push({ f: tag, at: new Date().toISOString() });
        writeLines(keep);
        loadForgotten(keep);
    } catch (err) {
        logger.error('Montemeet visits forget failed', err.message);
        return -1;
    }
    for (const [sid, v] of open) {
        if (v.a === tag) {
            open.delete(sid);
            removed++;
        }
    }
    return removed;
}

function start({ io, roomList: list, log } = {}) {
    if (roomList || !io || !list) return;
    roomList = list;
    if (log) logger = log;
    try {
        fs.mkdirSync(path.dirname(FILE), { recursive: true });
    } catch (e) {
        /* есть */
    }
    prune();
    const timer = setInterval(prune, 6 * 3600000);
    if (timer.unref) timer.unref();
    io.on('connection', attachSocket);
}

// Сессия выдана до удаления аккаунта — не в счёт (ни для истории, ни для роли)
function forgottenSession(acc) {
    const a = acc && account.tagOf(acc.email);
    return !!a && (forgotten.get(a) || 0) >= acc.issuedAt;
}

module.exports = { start, read, forget, forgottenSession, FILE, _test: { openVisit, closeVisit, open, prune } };
