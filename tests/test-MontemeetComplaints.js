'use strict';

// Montemeet (25.12): жалобы с урока — «Поскаржитися» (записка десктопа). Поля проверяем и обрезаем, предел 5 за
// 10 минут на сокет, ok — когда запись на диске; администратор видит новые сверху и отмечает «рассмотрено».

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mm-complaints-')), 'complaints.ndjson');
process.env.MONTEMEET_COMPLAINTS_FILE = file;
const c = require('../app/src/MontemeetComplaints');

const peer = { name: 'Маша', presenter: false };
const msg = { about: 'message', who: 'Петя', reason: 'abuse', text: 'обзывается', quote: 'ты дурак' };

describe('Montemeet: жалобы с урока', () => {
    beforeEach(() => fs.writeFileSync(file, ''));

    it('поля: неизвестные about/reason, «другое» без слов, не строки — отказ; длины и управляющие символы — режем', () => {
        assert.strictEqual(c.sanitize({ ...msg, about: 'room' }).error, 'bad');
        assert.strictEqual(c.sanitize({ ...msg, reason: 'boring' }).error, 'bad');
        assert.strictEqual(c.sanitize({ about: 'lesson', reason: 'other' }).error, 'bad');
        assert.strictEqual(c.sanitize({ ...msg, text: { x: 1 } }).error, 'bad');
        assert.strictEqual(c.sanitize(null).error, 'bad');
        const r = c.sanitize({ about: 'lesson', who: 'кто-то', reason: 'other', text: 'а'.repeat(900) + '\u0007', file: 'f'.repeat(300) }).rec;
        assert.strictEqual(r.who, '', 'у «урока» адресата нет');
        assert.strictEqual(r.text.length, 500);
        assert.ok(!/\u0007/.test(r.text));
        assert.strictEqual(r.file.length, 120);
    });

    it('принята — на диске: комната, время, имя и роль — от сервера, клиентские не берём', () => {
        const r = c.submit({ data: { ...msg, room: 'чужая', from: 'Админ', role: 'teacher' }, room: 'anna', peer, account: 'mama@gmail.com' });
        assert.ok(r.ok && /^[0-9a-f]{16}$/.test(r.id));
        const saved = JSON.parse(fs.readFileSync(file, 'utf-8').trim());
        assert.deepStrictEqual(
            [saved.room, saved.from, saved.role, saved.account, saved.about, saved.who, saved.reason, saved.quote],
            ['anna', 'Маша', 'student', 'mama@gmail.com', 'message', 'Петя', 'abuse', 'ты дурак']
        );
    });

    it('предел: 5 за 10 минут, шестая — limit; через 10 минут — снова можно', () => {
        let hits = [];
        const t0 = Date.now();
        for (let i = 0; i < 5; i++) {
            const r = c.submit({ data: msg, room: 'anna', peer, hits, now: t0 + i });
            assert.ok(r.ok);
            hits = r.hits;
        }
        const sixth = c.submit({ data: msg, room: 'anna', peer, hits, now: t0 + 10 });
        assert.strictEqual(sixth.error, 'limit');
        assert.ok(c.submit({ data: msg, room: 'anna', peer, hits: sixth.hits, now: t0 + 10 * 60 * 1000 + 100 }).ok);
    });

    it('кабинет: новые сверху, «рассмотрено» — отдельной строкой; кривой или чужой id — отказ', () => {
        const a = c.submit({ data: msg, room: 'anna', peer, now: Date.now() - 2000 });
        const b = c.submit({ data: { about: 'lesson', reason: 'content', text: 'странное видео' }, room: 'anna', peer, now: Date.now() - 1000 });
        assert.deepStrictEqual(c.list().map((x) => x.id), [b.id, a.id]);
        assert.ok(c.markReviewed(a.id, 'admin@montessori.ua').ok);
        const items = c.list();
        assert.strictEqual(items.find((x) => x.id === a.id).reviewed.by, 'admin@montessori.ua');
        assert.strictEqual(items.find((x) => x.id === b.id).reviewed, null);
        assert.strictEqual(c.markReviewed('не id').error, 'bad');
        assert.strictEqual(c.markReviewed('0123456789abcdef').error, 'not_found');
    });

    it('срок хранения: старше MONTEMEET_COMPLAINTS_DAYS — выбрасываем вместе с отметкой', () => {
        const old = c.submit({ data: msg, room: 'anna', peer, now: Date.now() - 400 * 86400000 });
        c.markReviewed(old.id, 'x');
        const fresh = c.submit({ data: msg, room: 'anna', peer });
        c.prune();
        const lines = fs.readFileSync(file, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
        assert.deepStrictEqual(lines.map((l) => l.id || l.reviewedId), [fresh.id]);
    });
});
