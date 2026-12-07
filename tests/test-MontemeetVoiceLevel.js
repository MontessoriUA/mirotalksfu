'use strict';

// Montemeet (07.12): голос перевода выравнивается по громкости на сервере — готовый голос педагога у поставщика
// на 5–10 дБ тише штатных (зонд 01.12: −24…−25 дБFS против −15 у Tina и −20 у Andre). Цель — около −17 дБFS.

const assert = require('assert');
const { makeLeveler } = require('../app/src/MontemeetTranslate');

const SR = 24000;
function tone(db, ms, freq = 220) {
    const n = Math.round((SR * ms) / 1000);
    const amp = Math.pow(10, db / 20) * Math.SQRT2; // синус: мощность = amp² / 2
    const b = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / SR) * amp * 32767), i * 2);
    return b.toString('base64');
}
function levelDb(b64) {
    const b = Buffer.from(b64, 'base64');
    let e = 0;
    let peak = 0;
    const n = b.length >> 1;
    for (let i = 0; i < n; i++) {
        const v = b.readInt16LE(i * 2) / 32768;
        e += v * v;
        peak = Math.max(peak, Math.abs(v));
    }
    return { db: 10 * Math.log10(e / n), peak };
}

describe('Montemeet: громкость голоса перевода', () => {
    it('тихий голос (как готовый голос педагога, −25 дБFS) поднимается к −17', () => {
        const level = makeLeveler();
        let last;
        for (let i = 0; i < 20; i++) last = levelDb(level(tone(-25, 200)));
        assert.ok(Math.abs(last.db - -17) < 1.5, `вышло ${last.db.toFixed(1)}`);
    });

    it('громкий голос (как Tina, −15 дБFS) опускается к −17', () => {
        const level = makeLeveler();
        let last;
        for (let i = 0; i < 20; i++) last = levelDb(level(tone(-15, 200)));
        assert.ok(Math.abs(last.db - -17) < 1.5, `вышло ${last.db.toFixed(1)}`);
    });

    it('уже с первого куска — без тихого начала', () => {
        const first = levelDb(makeLeveler()(tone(-25, 200)));
        assert.ok(first.db > -19, `первый кусок ${first.db.toFixed(1)}`);
    });

    it('пики не клипуют', () => {
        const level = makeLeveler();
        for (let i = 0; i < 10; i++) {
            const { peak } = levelDb(level(tone(-30, 200)));
            assert.ok(peak < 1, `пик ${peak}`);
        }
    });

    it('тишина остаётся тишиной и не сбивает уровень', () => {
        const level = makeLeveler();
        level(tone(-25, 200));
        const quiet = levelDb(level(tone(-70, 200)));
        assert.ok(quiet.db < -55, `тишина стала ${quiet.db.toFixed(1)}`);
    });
});
