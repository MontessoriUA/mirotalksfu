'use strict';

// Montemeet (10.12): посещения по аккаунту — кабинет студента. Пишем только вошедшего через Google
// студента в комнате кабинета; обрыв с возвратом — одно посещение; разные дети под одним аккаунтом —
// разные посещения; удаление аккаунта стирает строки и отсекает выданные раньше сессии.

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SECRET = 'test-visits-secret';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-visits-'));
process.env.MONTEMEET_GRANT_SECRET = SECRET;
process.env.MONTEMEET_VISITS_FILE = path.join(dir, 'visits.ndjson');

const profiles = require('../app/src/MontemeetProfiles');
profiles.isManagedRoom = (room) => room !== 'stock-room';
profiles.forRoom = (room) => ({ name: 'anchored-group', presenterName: `Педагог ${room}` });
const account = require('../app/src/MontemeetAccount');
const visits = require('../app/src/MontemeetVisits');

function session(email, { name = 'Мама', issuedAt = Date.now(), prefix = 'mm-app-session.' } = {}) {
    const body = Buffer.from(JSON.stringify({ e: email, n: name, i: issuedAt, x: Date.now() + 86400000, v: 1 })).toString(
        'base64url'
    );
    return `${body}.${crypto.createHmac('sha256', SECRET).update(prefix + body).digest('base64url')}`;
}

const roomList = new Map();
let sid = 0;
function joined(room, name, { token, presenter = false, viaAuth = false } = {}) {
    if (!roomList.has(room)) roomList.set(room, { peers: new Map() });
    const id = `s${++sid}`;
    roomList.get(room).peers.set(id, { peer_info: { peer_name: name, peer_presenter: presenter } });
    const socket = {
        id,
        room_id: room,
        handshake: viaAuth
            ? { auth: { mmSession: token }, headers: {} }
            : { headers: { cookie: token ? `a=1; mm_session=${encodeURIComponent(token)}; b=2` : 'a=1' } },
        on() {},
    };
    visits._test.openVisit(socket);
    return socket;
}

describe('Montemeet: посещения по аккаунту', () => {
    before(() => visits.start({ io: { on() {} }, roomList, log: { error() {} } }));
    beforeEach(() => {
        fs.writeFileSync(process.env.MONTEMEET_VISITS_FILE, '');
        visits._test.open.clear();
        visits._test.prune();
    });

    const tag = (email) => account.tagOf(email);

    it('вошедший студент: живое посещение, после выхода — строка без почты', () => {
        const s = joined('anna', 'Маша', { token: session('Parent@Gmail.com') });
        let v = visits.read(tag('parent@gmail.com'));
        assert.strictEqual(v.length, 1);
        assert.deepStrictEqual(
            [v[0].room, v[0].name, v[0].teacher, v[0].type, v[0].live, v[0].endedAt],
            ['anna', 'Маша', 'Педагог anna', 'anchored-group', true, null]
        );
        visits._test.closeVisit(s);
        v = visits.read(tag('parent@gmail.com'));
        assert.strictEqual(v[0].live, false);
        assert.ok(v[0].endedAt);
        const text = fs.readFileSync(process.env.MONTEMEET_VISITS_FILE, 'utf-8');
        assert.ok(!/gmail/i.test(text), 'в файле нет почты');
    });

    it('не пишем: ведущего, без сессии, чужую подпись, пропуск вместо сессии, комнату не кабинета', () => {
        joined('anna', 'Педагог', { token: session('t@montessori.ua'), presenter: true });
        joined('anna', 'Гость');
        joined('anna', 'Чужой', { token: session('x@gmail.com').replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')) });
        joined('anna', 'Пропуск', { token: session('y@gmail.com', { prefix: '' }) });
        joined('stock-room', 'Сток', { token: session('z@gmail.com') });
        for (const e of ['t@montessori.ua', 'x@gmail.com', 'y@gmail.com', 'z@gmail.com'])
            assert.strictEqual(visits.read(tag(e)).length, 0, e);
        assert.strictEqual(visits._test.open.size, 0);
    });

    it('сессия из рукопожатия приложения (auth.mmSession) — тоже аккаунт', () => {
        joined('anna', 'Петя', { token: session('app@gmail.com'), viaAuth: true });
        assert.strictEqual(visits.read(tag('app@gmail.com')).length, 1);
    });

    it('обрыв с возвратом за 5 минут — одно посещение; другой ребёнок — отдельное', () => {
        const a = tag('p@gmail.com');
        const t0 = Date.now() - 3 * 3600000;
        const iso = (ms) => new Date(ms).toISOString();
        const line = (n, s, e) => JSON.stringify({ a, r: 'anna', n, p: 'П', ty: 'x', s: iso(s), e: iso(e) });
        fs.writeFileSync(
            process.env.MONTEMEET_VISITS_FILE,
            [
                line('Маша', t0, t0 + 20 * 60000),
                line('Маша', t0 + 22 * 60000, t0 + 45 * 60000), // обрыв на 2 минуты
                line('Ваня', t0 + 60 * 60000, t0 + 90 * 60000), // брат после неё
            ].join('\n') + '\n'
        );
        const v = visits.read(a);
        assert.deepStrictEqual(
            v.map((x) => [x.name, x.minutes]),
            [
                ['Ваня', 30],
                ['Маша', 45],
            ]
        );
    });

    it('удаление: строки и идущие уроки стёрты, старые сессии больше не пишут, новые — пишут', () => {
        const old = session('del@gmail.com', { issuedAt: Date.now() - 1000 });
        const s = joined('anna', 'Маша', { token: old });
        visits._test.closeVisit(s);
        joined('anna', 'Маша', { token: old });
        assert.ok(visits.read(tag('del@gmail.com')).length >= 1);
        assert.ok(visits.forget(tag('del@gmail.com')) >= 2);
        assert.strictEqual(visits.read(tag('del@gmail.com')).length, 0);
        joined('anna', 'Маша', { token: old });
        assert.strictEqual(visits.read(tag('del@gmail.com')).length, 0, 'выданная до удаления сессия не пишет');
        joined('anna', 'Маша', { token: session('del@gmail.com', { issuedAt: Date.now() + 5 }) });
        assert.strictEqual(visits.read(tag('del@gmail.com')).length, 1, 'новый вход — новая история');
        assert.strictEqual(visits.forget('нет'), -1);
    });

    it('срок хранения: старше MONTEMEET_VISITS_DAYS — выбрасываем', () => {
        const a = tag('old@gmail.com');
        const iso = (d) => new Date(Date.now() - d * 86400000).toISOString();
        fs.writeFileSync(
            process.env.MONTEMEET_VISITS_FILE,
            [
                JSON.stringify({ a, r: 'anna', n: 'М', s: iso(400), e: iso(400) }),
                JSON.stringify({ a, r: 'anna', n: 'М', s: iso(10), e: iso(10) }),
            ].join('\n') + '\n'
        );
        visits._test.prune();
        assert.strictEqual(visits.read(a).length, 1);
        process.env.MONTEMEET_VISITS_DAYS = '5';
        try {
            assert.strictEqual(visits.read(a).length, 0);
        } finally {
            delete process.env.MONTEMEET_VISITS_DAYS;
        }
    });
});
