'use strict';

// Montemeet (07.12): «звук прежде всего». Микрофон переводчику доходит рывками — ступень вниз (видео говорящего
// уступает); 30 с ровно — ступень обратно (решение Ивана).

const assert = require('assert');
const { EaseGuard } = require('../app/src/MontemeetTranslate');

function setup() {
    let t = 0;
    const g = new EaseGuard(() => t);
    const steps = [];
    // мс подаём кусками по 100 мс; late(i) — опоздание куска, мс
    const run = (ms, late) => {
        for (let i = 0; i < ms / 100; i++) {
            t += 100;
            g.add(50 + (typeof late === 'function' ? late(i) : late));
            const lv = g.step();
            if (lv !== null) steps.push([t, lv]);
        }
    };
    return { g, run, steps };
}

describe('Montemeet: звук прежде всего', () => {
    it('ровный поток — ступень не меняется', () => {
        const { g, run } = setup();
        run(60000, (i) => (i % 7) * 10); // дрожание до 60 мс
        assert.strictEqual(g.level, 0);
    });

    it('редкий опоздавший кусок — не повод', () => {
        const { g, run } = setup();
        run(60000, (i) => (i % 50 === 0 ? 800 : 0)); // раз в 5 с
        assert.strictEqual(g.level, 0);
    });

    it('рывки — ступень вниз раз в 5 с до третьей; 30 с ровно — по ступени обратно', () => {
        const { g, run, steps } = setup();
        run(10000, 0);
        // забитый канал: куски копятся по 0,9 с и уходят пачкой
        run(20000, (i) => (i % 10) * 100);
        assert.strictEqual(g.level, 3);
        assert.deepStrictEqual(
            steps.map(([, lv]) => lv),
            [1, 2, 3]
        );
        run(29000, 0);
        assert.strictEqual(g.level, 3, 'меньше 30 с ровно — держим');
        run(2000, 0);
        assert.strictEqual(g.level, 2);
        run(31000, 0);
        assert.strictEqual(g.level, 1);
    });
});
