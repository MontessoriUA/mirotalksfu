'use strict';

// Montemeet (07.12): лимит сессии — один в комнате дольше часа (вопрос «Остаться?», 2 минуты на ответ) и сессия
// комнаты дольше 12 часов (предупреждение за 5 минут). Часы подставные, сокеты и комнаты — заглушки.

const assert = require('assert');
const { SessionLimit, DEFAULTS } = require('../app/src/MontemeetSessionLimit');

const MIN = 60 * 1000;

function setup() {
    let t = 1_000_000;
    const sent = [];
    const sockets = new Map();
    const rooms = new Map();
    const io = {
        to: (id) => ({ emit: (ev, d) => sent.push({ id, ev, d }) }),
        sockets: { sockets },
    };
    const notes = [];
    const limit = new SessionLimit({
        io,
        roomList: rooms,
        note: (room, rec) => notes.push({ room, ...rec }),
        now: () => t,
        limits: { ...DEFAULTS, forceMs: 5 },
    });
    const put = (roomId, ids, lobby = []) => {
        const peers = new Map();
        for (const id of ids) {
            peers.set(id, { peer_lobby: false });
            if (!sockets.has(id)) sockets.set(id, { id, connected: true, disconnect() { this.connected = false; } });
        }
        for (const id of lobby) peers.set(id, { peer_lobby: true });
        rooms.set(roomId, { getPeers: () => peers });
    };
    const tick = (ms) => {
        t += ms;
        limit.scan();
    };
    const of = (id, ev) => sent.filter((s) => s.id === id && s.ev === ev);
    return { limit, put, tick, of, sent, sockets, rooms, notes };
}

describe('Montemeet: лимит сессии', () => {
    it('один в комнате час — вопрос; не ответил 2 минуты — выход, зависшего сервер отключает сам', async () => {
        const { limit, put, tick, of, sockets, notes } = setup();
        put('room', ['a']);
        limit.scan(); // заметили, что один
        tick(59 * MIN);
        assert.strictEqual(of('a', 'mmSessionCheck').length, 0, 'рано');
        tick(1 * MIN);
        const check = of('a', 'mmSessionCheck')[0];
        assert.ok(check && check.d.kind === 'alone' && check.d.deadline, 'вопрос «Остаться?»');
        tick(1 * MIN);
        assert.strictEqual(of('a', 'cmd').length, 0, 'ещё ждём ответа');
        tick(1 * MIN);
        const cmd = of('a', 'cmd')[0];
        assert.ok(cmd && cmd.d.type === 'ejectAll' && cmd.d.reason === 'limit-alone', 'выход той же командой, что «завершить для всех»');
        assert.strictEqual(notes[0]?.ev, 'session-limit');
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(sockets.get('a').connected, false, 'не вышел сам — отключён');
    });

    it('«Остаться» — час считается заново', () => {
        const { limit, put, tick, of } = setup();
        put('room', ['a']);
        limit.scan();
        tick(60 * MIN);
        assert.strictEqual(of('a', 'mmSessionCheck').length, 1);
        assert.strictEqual(limit.stay({ id: 'a', room_id: 'room' }), true);
        tick(3 * MIN);
        assert.strictEqual(of('a', 'cmd').length, 0, 'остался — не выводим');
        tick(57 * MIN);
        assert.strictEqual(of('a', 'mmSessionCheck').length, 2, 'через час — снова вопрос');
    });

    it('вдвоём — ничего; второй ушёл — час считается с его ухода; вопрос снимается, если кто-то пришёл', () => {
        const { limit, put, tick, of } = setup();
        put('room', ['a', 'b']);
        limit.scan();
        tick(90 * MIN);
        assert.strictEqual(of('a', 'mmSessionCheck').length, 0);
        put('room', ['a']);
        tick(1 * MIN);
        tick(59 * MIN);
        assert.strictEqual(of('a', 'mmSessionCheck').length, 0, 'один только 59 минут');
        tick(1 * MIN);
        assert.strictEqual(of('a', 'mmSessionCheck').length, 1);
        put('room', ['a', 'c']);
        tick(1 * MIN);
        const last = of('a', 'mmSessionCheck').pop();
        assert.strictEqual(last.d.cancel, true, 'пришёл студент — вопрос снят');
        tick(5 * MIN);
        assert.strictEqual(of('a', 'cmd').length, 0);
    });

    it('зал ожидания не считается: педагог и ждущий студент — педагог «один в комнате»', () => {
        const { limit, put, tick, of } = setup();
        put('room', ['t'], ['waiting']);
        limit.scan();
        tick(60 * MIN);
        assert.strictEqual(of('t', 'mmSessionCheck').length, 1);
        assert.strictEqual(of('waiting', 'mmSessionCheck').length, 0);
    });

    it('сессия комнаты 12 часов: за 5 минут предупреждение всем, в 12 часов — выход всем', () => {
        const { limit, put, tick, of } = setup();
        put('room', ['a', 'b']);
        limit.scan();
        tick(12 * 60 * MIN - 6 * MIN);
        assert.strictEqual(of('a', 'mmSessionCheck').length, 0);
        tick(1 * MIN);
        assert.strictEqual(of('a', 'mmSessionCheck')[0]?.d.kind, 'total');
        assert.strictEqual(of('b', 'mmSessionCheck')[0]?.d.kind, 'total');
        tick(5 * MIN);
        assert.strictEqual(of('a', 'cmd')[0]?.d.reason, 'limit-total');
        assert.strictEqual(of('b', 'cmd')[0]?.d.reason, 'limit-total');
    });

    it('опустела комната — сессия начинается заново', () => {
        const { limit, put, tick, of, rooms } = setup();
        put('room', ['a', 'b']);
        limit.scan();
        tick(11 * 60 * MIN);
        rooms.delete('room');
        tick(1 * MIN);
        put('room', ['a', 'b']);
        tick(1 * MIN);
        tick(2 * 60 * MIN);
        assert.strictEqual(of('a', 'cmd').length, 0, 'новая сессия — отсчёт заново');
    });
});
