'use strict';

// Montemeet: лимит сессии (решение Ивана 07.12).
//
// Зачем. Тестовая комната моба `lev-ios-zvuk` висела 22 часа, а потом ещё 890 минут: в ней один участник —
// забытый симулятор, который держит соединение. Такие «вечные» сессии занимают сервер, путают журнал и мешают
// перезапускать конференцию (мы перезапускаем её только при нуле подключений).
//
// Два правила:
//   1. Один в комнате дольше часа — участнику вопрос «Вы один в комнате уже час. Остаться?» (mmSessionCheck
//      { kind: 'alone' }). Ответил «Остаться» (mmSessionStay) — считаем час заново. Не ответил за 2 минуты —
//      выходит. Забытая вкладка и зависшее приложение не ответят; педагог, который ждёт студентов между уроками,
//      нажмёт «Остаться».
//   2. Сессия комнаты дольше 12 часов — завершается для всех; за 5 минут всем предупреждение (mmSessionCheck
//      { kind: 'total' }). Это на случай, когда зависли двое и первое правило не срабатывает.
//
// Как выводим. Той же командой, что «Завершить для всех» у педагога: cmd { type: 'ejectAll' } — её исполняют и
// веб, и приложение, отключив переподключение (иначе клиент вернулся бы сам). Причина — в поле reason
// ('limit-alone' | 'limit-total'): веб показывает её человеку. Зависший клиент команду не исполнит — через 10 с
// сервер отключает его сам.
//
// Участники зала ожидания не считаются: они ещё не в комнате.

const DEFAULTS = {
    aloneMs: 60 * 60 * 1000, // один в комнате — час
    graceMs: 2 * 60 * 1000, // на ответ «Остаться» — 2 минуты
    totalMs: 12 * 60 * 60 * 1000, // сессия комнаты — 12 часов
    totalWarnMs: 5 * 60 * 1000, // предупреждение — за 5 минут
    forceMs: 10 * 1000, // не исполнил команду выхода — отключаем через 10 с
    scanMs: 15 * 1000,
};

// Числа можно поменять переменными окружения (для стенда и на случай, если школа решит иначе).
function fromEnv(env = process.env) {
    const num = (name, mul, fallback) => {
        const v = Number(env[name]);
        return Number.isFinite(v) && v > 0 ? v * mul : fallback;
    };
    return {
        aloneMs: num('MONTEMEET_ALONE_MIN', 60000, DEFAULTS.aloneMs),
        graceMs: num('MONTEMEET_ALONE_GRACE_SEC', 1000, DEFAULTS.graceMs),
        totalMs: num('MONTEMEET_SESSION_MAX_MIN', 60000, DEFAULTS.totalMs),
        totalWarnMs: num('MONTEMEET_SESSION_WARN_MIN', 60000, DEFAULTS.totalWarnMs),
        forceMs: num('MONTEMEET_LIMIT_FORCE_SEC', 1000, DEFAULTS.forceMs),
        scanMs: num('MONTEMEET_LIMIT_SCAN_MS', 1, DEFAULTS.scanMs),
    };
}

class SessionLimit {
    constructor({ io, roomList, log, note, now, limits } = {}) {
        this.io = io;
        this.roomList = roomList;
        this.log = log;
        this.note = note || (() => {}); // запись в журнал комнат
        this.now = now || (() => Date.now());
        this.limits = { ...DEFAULTS, ...(limits || fromEnv()) };
        this.rooms = new Map(); // roomId -> { start, alonePeer, aloneSince, check, totalWarned }
        this.timer = null;
    }

    start() {
        if (this.timer) return;
        this.timer = setInterval(() => this.scan(), this.limits.scanMs);
        if (this.timer.unref) this.timer.unref();
    }

    // участники в комнате, без зала ожидания
    peersOf(room) {
        try {
            return [...room.getPeers().entries()].filter(([, p]) => !p.peer_lobby).map(([id]) => id);
        } catch {
            return [];
        }
    }

    scan() {
        const now = this.now();
        const L = this.limits;
        for (const [roomId] of this.rooms) if (!this.roomList.has(roomId)) this.rooms.delete(roomId);
        for (const [roomId, room] of this.roomList) {
            const peers = this.peersOf(room);
            if (!peers.length) {
                this.rooms.delete(roomId);
                continue;
            }
            let st = this.rooms.get(roomId);
            if (!st) {
                st = { start: now, alonePeer: null, aloneSince: 0, check: null, totalWarned: false };
                this.rooms.set(roomId, st);
            }

            // 2. Сессия комнаты дольше 12 часов
            const age = now - st.start;
            if (age >= L.totalMs) {
                this.log?.info('[Limit] сессия комнаты дольше предела — завершаю для всех', {
                    room: roomId,
                    минут: Math.round(age / 60000),
                    участников: peers.length,
                });
                this.note(roomId, { ev: 'session-limit', kind: 'total', minutes: Math.round(age / 60000) });
                for (const id of peers) this.eject(id, 'limit-total');
                this.rooms.delete(roomId);
                continue;
            }
            if (!st.totalWarned && age >= L.totalMs - L.totalWarnMs) {
                st.totalWarned = true;
                for (const id of peers) {
                    this.io.to(id).emit('mmSessionCheck', { kind: 'total', deadline: st.start + L.totalMs });
                }
                this.log?.info('[Limit] предупреждение: сессия скоро завершится', { room: roomId });
            }

            // 1. Один в комнате дольше часа
            if (peers.length !== 1) {
                if (st.check && st.alonePeer) this.io.to(st.alonePeer).emit('mmSessionCheck', { kind: 'alone', cancel: true });
                st.alonePeer = null;
                st.check = null;
                continue;
            }
            const [only] = peers;
            if (st.alonePeer !== only) {
                st.alonePeer = only;
                st.aloneSince = now;
                st.check = null;
                continue;
            }
            if (!st.check && now - st.aloneSince >= L.aloneMs) {
                st.check = { deadline: now + L.graceMs };
                this.io.to(only).emit('mmSessionCheck', {
                    kind: 'alone',
                    deadline: st.check.deadline,
                    minutes: Math.round((now - st.aloneSince) / 60000),
                });
                this.log?.info('[Limit] один в комнате — спрашиваю, остаётся ли', {
                    room: roomId,
                    минут: Math.round((now - st.aloneSince) / 60000),
                });
            } else if (st.check && now >= st.check.deadline) {
                this.log?.info('[Limit] один в комнате и не ответил — вывожу', { room: roomId });
                this.note(roomId, { ev: 'session-limit', kind: 'alone', minutes: Math.round((now - st.aloneSince) / 60000) });
                this.eject(only, 'limit-alone');
                st.alonePeer = null;
                st.check = null;
            }
        }
    }

    // «Остаться» — час считается заново
    stay(socket) {
        const st = this.rooms.get(socket.room_id);
        if (!st || st.alonePeer !== socket.id) return false;
        st.aloneSince = this.now();
        st.check = null;
        this.log?.info('[Limit] остаётся в комнате один', { room: socket.room_id });
        return true;
    }

    eject(socketId, reason) {
        this.io.to(socketId).emit('cmd', { type: 'ejectAll', reason, peer_name: 'Montemeet', broadcast: true });
        const t = setTimeout(() => {
            const s = this.io.sockets?.sockets?.get?.(socketId);
            if (s && s.connected) {
                this.log?.info('[Limit] не вышел сам — отключаю', { socket: socketId, reason });
                s.disconnect(true);
            }
        }, this.limits.forceMs);
        if (t.unref) t.unref();
    }
}

module.exports = { SessionLimit, DEFAULTS, fromEnv };
