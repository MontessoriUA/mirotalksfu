'use strict';

// Montemeet (08.12): голос перевода 24 → 16 кГц для клиентов, что просят voiceRate 16000 (записка моба ВЕБУ-08.12 §3).

const assert = require('assert');
const { Down16 } = require('../app/src/MontemeetTranslate');

const tone = (f, seconds, rate, amp = 0.5) => {
    const n = Math.round(seconds * rate);
    const b = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * 32767 * Math.sin((2 * Math.PI * f * i) / rate)), i * 2);
    return b;
};
const samples = (buf) => {
    const out = new Float32Array(buf.length >> 1);
    for (let i = 0; i < out.length; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
    return out;
};
const rms = (x) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);
// кусками по 250 мс, как от поставщика
const run = (buf) => {
    const d = new Down16();
    const parts = [];
    for (let i = 0; i < buf.length; i += 12000) parts.push(d.push(buf.subarray(i, i + 12000)));
    return samples(Buffer.concat(parts));
};

describe('Montemeet: голос перевода 16 кГц', () => {
    it('длина — две трети, тон 1 кГц цел: отклонение от идеала ниже −40 дБ', () => {
        const y = run(tone(1000, 1, 24000));
        assert.ok(Math.abs(y.length - 16000) <= 20, 'отсчётов ' + y.length);
        // сравниваем с идеальной синусоидой 16 кГц, подобрав сдвиг (задержка фильтра)
        const ideal = samples(tone(1000, 1.2, 16000));
        let best = Infinity;
        for (let lag = 0; lag < 40; lag++) {
            let e = 0;
            let m = 0;
            for (let i = 200; i < y.length - 200; i++) {
                const d = y[i] - ideal[i - lag + 20];
                e += d * d;
                m++;
            }
            best = Math.min(best, Math.sqrt(e / m));
        }
        const db = 20 * Math.log10(best / rms(ideal));
        assert.ok(db < -40, 'отклонение ' + db.toFixed(1) + ' дБ');
    });

    it('тон 10 кГц (выше 8 кГц) не просачивается наложением', () => {
        const y = run(tone(10000, 1, 24000));
        const db = 20 * Math.log10(rms(y.subarray(100)) / 0.3536);
        assert.ok(db < -40, 'осталось ' + db.toFixed(1) + ' дБ');
    });

    it('стыки кусков без щелчков: кусками и целиком — одно и то же', () => {
        const src = tone(440, 1, 24000);
        const whole = samples(new Down16().push(src));
        const parts = run(src);
        let max = 0;
        for (let i = 0; i < Math.min(whole.length, parts.length); i++) max = Math.max(max, Math.abs(whole[i] - parts[i]));
        assert.ok(max < 1e-3, 'расхождение ' + max);
    });
});
