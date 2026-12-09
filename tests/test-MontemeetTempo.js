'use strict';

// Montemeet (09.12): подвижный темп голоса перевода на сервере (записка моба ВЕБУ-09.12 §2.3).

const assert = require('assert');
const { Wsola, TempoPacer, RATE } = require('../app/src/MontemeetTempo');

const tone = (f, seconds, amp = 0.4) => {
    const x = new Float32Array(Math.round(seconds * RATE));
    for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin((2 * Math.PI * f * i) / RATE);
    return x;
};
// «речь»: тон плывёт 120–260 Гц с гармониками и слогами по 200 мс
const speechy = (seconds) => {
    const x = new Float32Array(Math.round(seconds * RATE));
    let ph = 0;
    for (let i = 0; i < x.length; i++) {
        const t = i / RATE;
        const f0 = 190 + 70 * Math.sin(2 * Math.PI * 0.7 * t);
        ph += (2 * Math.PI * f0) / RATE;
        const env = 0.35 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 5 * t));
        x[i] = env * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.25 * Math.sin(3 * ph));
    }
    return x;
};
const run = (x, alpha, chunk = 6720) => {
    const w = new Wsola();
    const parts = [];
    for (let i = 0; i < x.length; i += chunk) parts.push(w.push(x.subarray(i, i + chunk), alpha));
    parts.push(w.flush());
    let n = 0;
    for (const p of parts) n += p.length;
    const y = new Float32Array(n);
    let o = 0;
    for (const p of parts) {
        y.set(p, o);
        o += p.length;
    }
    return y;
};
const zeroCrossHz = (y, from, to) => {
    let z = 0;
    for (let i = from + 1; i < to; i++) if ((y[i - 1] < 0) !== (y[i] < 0)) z++;
    return (z / 2) / ((to - from) / RATE);
};

describe('Montemeet: подвижный темп — растяжка без смены высоты', () => {
    it('темп 1 — звук не меняется', () => {
        const x = speechy(3);
        const y = run(x, 1);
        assert.ok(Math.abs(y.length - x.length) <= 2, `длина ${y.length} против ${x.length}`);
        let e = 0;
        let s = 0;
        for (let i = 0; i < x.length; i++) {
            e += (y[i] - x[i]) ** 2;
            s += x[i] ** 2;
        }
        const db = 10 * Math.log10(e / s);
        assert.ok(db < -40, 'отклонение ' + db.toFixed(1) + ' дБ');
    });

    it('темп 1,2 — короче в 1,2 раза, высота та же', () => {
        const x = tone(440, 3);
        const y = run(x, 1.2);
        const want = x.length / 1.2;
        assert.ok(Math.abs(y.length - want) < RATE * 0.06, `длина ${(y.length / RATE).toFixed(2)} с, ждали ${(want / RATE).toFixed(2)}`);
        const hz = zeroCrossHz(y, 2400, y.length - 2400);
        assert.ok(Math.abs(hz - 440) < 440 * 0.02, 'тон ' + hz.toFixed(1) + ' Гц');
    });

    it('по кускам и целиком — одно и то же', () => {
        const x = speechy(2);
        const a = run(x, 1.15, x.length);
        const b = run(x, 1.15, 6720);
        const c = run(x, 1.15, 999);
        assert.strictEqual(a.length, b.length);
        assert.strictEqual(a.length, c.length);
        let max = 0;
        for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i] - b[i]), Math.abs(a[i] - c[i]));
        assert.ok(max < 1e-6, 'расхождение ' + max);
    });

    it('без щелчков: тон на темпе 1,2 не прыгает', () => {
        const y = run(tone(300, 2, 0.5), 1.2);
        const limit = 0.5 * ((2 * Math.PI * 300) / RATE) * 1.6;
        let worst = 0;
        for (let i = 1; i < y.length - 1; i++) worst = Math.max(worst, Math.abs(y[i] - y[i - 1]));
        assert.ok(worst < limit, `скачок ${worst.toFixed(4)} при пределе ${limit.toFixed(4)}`);
    });
});

describe('Montemeet: подвижный темп — по запасу у слушателя', () => {
    const chunkOf = (seconds) => Buffer.alloc(Math.round(seconds * RATE) * 2, 0);
    const voice = (seconds) => {
        const x = speechy(seconds);
        const b = Buffer.alloc(x.length * 2);
        for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.round(x[i] * 32767), i * 2);
        return b;
    };

    it('голос идёт впритык — темп 1; пачкой с запасом — до 1,2, и выход короче входа', () => {
        let t = 0;
        let outS = 0;
        const p = new TempoPacer((b) => (outS += b.length / 2 / RATE), { now: () => t });
        // впритык: кусок 280 мс раз в 280 мс
        for (let k = 0; k < 10; k++) {
            p.push(voice(0.28));
            t += 280;
        }
        assert.ok(p.alpha < 1.02, 'темп ' + p.alpha.toFixed(3));
        // пачкой: 20 кусков по 280 мс за 1 с
        for (let k = 0; k < 20; k++) {
            p.push(voice(0.28));
            t += 50;
        }
        assert.ok(p.alpha > 1.15, 'темп ' + p.alpha.toFixed(3));
        p.flush();
        assert.ok(outS < 30 * 0.28 - 0.5, `выход ${outS.toFixed(2)} с из ${(30 * 0.28).toFixed(2)}`);
        assert.ok(p.stats.alphaMax <= 1.2 + 1e-9);
        p.stop();
        void chunkOf;
    });
});
