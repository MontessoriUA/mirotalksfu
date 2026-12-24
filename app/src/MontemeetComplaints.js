'use strict';

// Montemeet: жалобы с урока — «Поскаржитися» (записка десктопа 25.12).
//
// Зачем. У пользовательского содержимого (чат, файлы) должны быть правила и
// способ пожаловаться прямо в приложении, и жалобу кто-то должен рассматривать
// (Microsoft Store 7.20, п. 11.12; так же у Apple и Google). mmDiag для этого не
// годится: строки по 80 знаков, 30 дней, только комнаты кабинета, без ответа.
//
// Как. Клиент шлёт mmComplaint { about, who, reason, text, quote, file } с
// подтверждением; ok — только когда запись уже на диске. Комнату, время, имя и
// роль пожаловавшегося ставит сервер — от клиента их не берём; принимаем только
// от вошедшего в комнату. Предел — 5 за 10 минут на сокет. Хранится отдельно от
// журнала событий (MONTEMEET_COMPLAINTS_FILE, по умолчанию рядом с журналом
// уроков), срок — MONTEMEET_COMPLAINTS_DAYS (год). Текст жалобы и цитату в обычные
// логи не пишем. Читает их администратор в кабинете (страница «Скарги»), он же
// отмечает «рассмотрено». Педагогу комнаты ничего не шлём и в комнату ничего не
// рассылаем: жаловаться могут и на него.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const FILE =
    process.env.MONTEMEET_COMPLAINTS_FILE ||
    (process.env.MONTEMEET_JOURNAL_FILE
        ? path.join(path.dirname(process.env.MONTEMEET_JOURNAL_FILE), 'montemeet-complaints.ndjson')
        : path.join(__dirname, '../../montemeet-complaints.ndjson'));
const DAY_MS = 86400000;
const keepDays = () => {
    const n = Number(process.env.MONTEMEET_COMPLAINTS_DAYS);
    return Number.isFinite(n) && n > 0 ? n : 365;
};
const LIMIT = 5;
const LIMIT_WINDOW_MS = 10 * 60 * 1000;

const ABOUT = new Set(['message', 'person', 'lesson']);
const REASON = new Set(['abuse', 'content', 'spam', 'other']);

// строка: убрать управляющие символы, обрезать
function clean(v, max) {
    if (v === undefined || v === null) return '';
    if (typeof v !== 'string') return null;
    return v
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .trim()
        .slice(0, max);
}

// { rec } или { error: 'bad' }
function sanitize(data) {
    if (!data || typeof data !== 'object') return { error: 'bad' };
    if (!ABOUT.has(data.about) || !REASON.has(data.reason)) return { error: 'bad' };
    const who = clean(data.who, 60);
    const text = clean(data.text, 500);
    const quote = clean(data.quote, 500);
    const file = clean(data.file, 120);
    if ([who, text, quote, file].includes(null)) return { error: 'bad' };
    // «другое» без единого слова рассматривать нечего
    if (data.reason === 'other' && !text) return { error: 'bad' };
    return { rec: { about: data.about, who: data.about === 'lesson' ? '' : who, reason: data.reason, text, quote, file } };
}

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
            /* битая строка */
        }
    }
    return out;
}

function append(rec) {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.appendFileSync(FILE, JSON.stringify(rec) + '\n');
}

// Принять жалобу: { ok, id } или { error } — 'bad' | 'limit' | 'failed'
function submit({ data, room, peer, account, hits, now = Date.now() }) {
    const s = sanitize(data);
    if (s.error) return s;
    const recent = (hits || []).filter((t) => t > now - LIMIT_WINDOW_MS);
    if (recent.length >= LIMIT) return { error: 'limit', hits: recent };
    const id = crypto.randomBytes(8).toString('hex');
    const rec = {
        id,
        t: new Date(now).toISOString(),
        room,
        from: String(peer?.name || '?').slice(0, 60),
        role: peer?.presenter ? 'teacher' : 'student',
        // вошедший через Google/Apple — почта, чтобы администратор мог ответить
        account: account || null,
        ...s.rec,
    };
    try {
        append(rec);
    } catch (e) {
        return { error: 'failed' };
    }
    recent.push(now);
    return { ok: true, id, hits: recent };
}

// Для кабинета: жалобы за срок хранения, новые сверху, с отметкой рассмотрения
function list({ days } = {}) {
    const since = Date.now() - Math.min(Number(days) > 0 ? Number(days) : keepDays(), keepDays()) * DAY_MS;
    const reviewed = new Map();
    const items = [];
    for (const r of readLines()) {
        if (r.reviewedId) reviewed.set(r.reviewedId, { at: r.at, by: r.by || '' });
        else if (r.id && Date.parse(r.t) >= since) items.push(r);
    }
    // новые сверху; в одну и ту же миллисекунду — позже записанная выше
    return items
        .map((r, i) => ({ ...r, reviewed: reviewed.get(r.id) || null, _i: i }))
        .sort((a, b) => (a.t < b.t ? 1 : a.t > b.t ? -1 : b._i - a._i))
        .map(({ _i, ...r }) => r);
}

// Отметить «рассмотрено» — отдельной строкой: файл только дописывается
function markReviewed(id, by) {
    if (!/^[0-9a-f]{16}$/.test(String(id || ''))) return { error: 'bad' };
    if (!readLines().some((r) => r.id === id)) return { error: 'not_found' };
    try {
        append({ reviewedId: id, at: new Date().toISOString(), by: String(by || '').slice(0, 120) });
    } catch (e) {
        return { error: 'failed' };
    }
    return { ok: true };
}

// Срок хранения: старше — выбрасываем (жалоба и её отметка вместе)
function prune() {
    try {
        const all = readLines();
        const oldest = Date.now() - keepDays() * DAY_MS;
        const gone = new Set(all.filter((r) => r.id && Date.parse(r.t) < oldest).map((r) => r.id));
        if (!gone.size) return;
        const keep = all.filter((r) => !gone.has(r.id) && !gone.has(r.reviewedId));
        const tmp = FILE + '.tmp';
        fs.writeFileSync(tmp, keep.map((r) => JSON.stringify(r)).join('\n') + (keep.length ? '\n' : ''));
        fs.renameSync(tmp, FILE);
    } catch (e) {
        /* в следующий раз */
    }
}

module.exports = { submit, list, markReviewed, prune, sanitize, LIMIT, FILE };
