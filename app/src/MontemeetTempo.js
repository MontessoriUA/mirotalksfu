'use strict';

/*
 * Montemeet: подвижный темп голоса перевода на сервере (записка моба ВЕБУ-09.12 §2.3, решение Ивана 09.12).
 *
 * Голос перевода рвётся посреди фразы, и рвёт его сам поставщик: на скорости 1,15 голос договаривает кусок
 * быстрее, чем готов следующий кусок перевода; на 1,0 тот же голос почти ровный (зонд моба 09.12: Tina 1,15 —
 * нужен запас до 2,6 с, Tina 1,0 — до 0,34 с). Но просто 1,0 возвращает отставание 12–17 с на монологе 42 с, от
 * которого ушли 27.11. Поэтому у поставщика просим 1,0, а ускоряем голос сами — без смены высоты, и только когда
 * он идёт с запасом: запас большой — до 1,2, запаса почти нет — 1,0. Дыры прикрыты естественным темпом, а
 * отставание к концу монолога — как при 1,15.
 *
 * Wsola — растяжка во времени без смены высоты (WSOLA: окно 30 мс, шаг 15 мс, поиск совпадения ±10 мс).
 * Состояние — между кусками: на стыках нет щелчков. Хвост, которого не хватило на окно, отдаём, когда куски
 * перестали идти (flush): конец фразы не задерживается.
 *
 * TempoPacer — темп по запасу у слушателя: сервер ведёт ту же модель воспроизведения, что у клиента (куски
 * встык, при пустой очереди — с запасом 120 мс), и видит, на сколько голос опережает звучание.
 */

const RATE = 24000;
const N = 720; // окно 30 мс
const HS = 360; // шаг выхода 15 мс (перекрытие 50 %)
const D = 240; // поиск совпадения ±10 мс
const OV = N - HS; // перекрытие
// окно Ханна (периодическое): при перекрытии 50 % в сумме даёт ровно 1
const WIN = (() => {
    const w = new Float32Array(N);
    for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    return w;
})();

class Wsola {
    constructor() {
        this.reset();
    }
    reset() {
        this.buf = new Float32Array(0); // вход, ещё нужный
        this.base = 0; // абсолютный номер buf[0]
        this.ideal = 0; // где во входе следующее окно по темпу
        this.prev = null; // откуда взято прошлое окно
        this.ola = new Float32Array(N); // хвост перекрытия
        this.started = false;
    }
    get pending() {
        return this.buf.length;
    }
    // x — отсчёты (Float32), alpha — темп (1 — как есть, 1,2 — на 20 % быстрее); вернёт готовый выход
    push(x, alpha = 1) {
        const merged = new Float32Array(this.buf.length + x.length);
        merged.set(this.buf);
        merged.set(x, this.buf.length);
        this.buf = merged;
        const out = [];
        const end = this.base + this.buf.length;
        while (this.ideal + D + N <= end) {
            let p = this.ideal;
            if (this.prev !== null) {
                // ищем окно, которое лучше всего продолжает прошлое: естественное продолжение — prev + HS.
                // Сходство нормированное — громкость кандидата не перевешивает. Окно ровно на месте по темпу
                // (ideal) — опорное: другие должны быть заметно лучше, иначе у периодического звука окно,
                // сдвинутое на период, сходило бы за равное, и на темпе 1 звук бы менялся.
                const nat = this.prev + HS;
                const score = (c) => {
                    let sc = 0;
                    let e = 1e-9;
                    for (let i = 0; i < OV; i += 2) {
                        const v = this.at(c + i);
                        sc += v * this.at(nat + i);
                        e += v * v;
                    }
                    return sc / Math.sqrt(e);
                };
                let best = score(p) * 1.002 + 1e-9;
                const lo = Math.max(this.base, this.ideal - D);
                const hi = this.ideal + D;
                let found = p;
                for (let c = lo; c <= hi; c += 4) {
                    const sc = score(c);
                    if (sc > best) {
                        best = sc;
                        found = c;
                    }
                }
                if (found !== p) {
                    // уточняем вокруг найденного с шагом 1
                    for (let c = Math.max(lo, found - 3); c <= Math.min(hi, found + 3); c++) {
                        const sc = score(c);
                        if (sc > best) {
                            best = sc;
                            found = c;
                        }
                    }
                    p = found;
                }
            }
            // первое окно — без нарастания: иначе начало каждой фразы на 15 мс глуше
            const first = this.prev === null;
            for (let i = 0; i < N; i++) this.ola[i] += (first && i < HS ? 1 : WIN[i]) * this.at(p + i);
            out.push(this.ola.slice(0, HS));
            this.ola.copyWithin(0, HS);
            this.ola.fill(0, N - HS);
            this.prev = p;
            this.ideal += Math.max(1, alpha) * HS;
            this.started = true;
            // ненужное слева отрезаем
            const keepFrom = Math.min(Math.floor(this.ideal) - D, this.prev + HS) - 2;
            if (keepFrom > this.base) {
                this.buf = this.buf.slice(keepFrom - this.base);
                this.base = keepFrom;
            }
            this.ideal = Math.round(this.ideal);
        }
        return concat(out);
    }
    at(i) {
        const j = i - this.base;
        return j >= 0 && j < this.buf.length ? this.buf[j] : 0;
    }
    // куски кончились: отдаём всё, что осталось, — хвост перекрытия и вход после прошлого окна
    flush() {
        if (!this.started) {
            const rest = this.buf.slice(Math.max(0, this.ideal - this.base));
            this.reset();
            return rest;
        }
        const from = this.prev + HS; // естественное продолжение прошлого окна
        const end = this.base + this.buf.length;
        const len = Math.max(0, end - from);
        const out = new Float32Array(Math.max(OV, len));
        for (let i = 0; i < out.length; i++) {
            const x = from + i < end ? this.at(from + i) : 0;
            // в перекрытии: убывающая половина уже в ola, добавляем возрастающую
            out[i] = i < OV ? this.ola[i] + WIN[i] * x : x;
        }
        this.reset();
        return len < OV ? out.slice(0, Math.max(len, 0)) : out;
    }
}

function concat(parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Float32Array(n);
    let o = 0;
    for (const p of parts) {
        out.set(p, o);
        o += p.length;
    }
    return out;
}

// ---------- темп по запасу у слушателя ----------

const JITTER_MS = 120; // как у клиента: запас перед началом
// Пороги — по прогонам 09.12: с 0,4 / 1,6 с средний темп выходил ~1,07, и монолог 42 с
// отставал на 2–4 с больше, чем при 1,15 у поставщика (голос на 1,0 приходит почти
// вровень с речью, запас в 1,6 с бывает редко).
const LEAD_SLOW_MS = 300; // запаса меньше — естественный темп
const LEAD_FAST_MS = 1000; // больше — наибольший
const ALPHA_MAX = 1.2;
const ALPHA_STEP = 0.03; // за кусок — плавно
const FLUSH_MS = 150; // кусков нет столько — отдаём хвост

class TempoPacer {
    // emit(pcm16Buffer, at) — отдать готовый кусок; at — когда пришёл исходный
    constructor(emit, { now = Date.now } = {}) {
        this.emit = emit;
        this.now = now;
        this.wsola = new Wsola();
        this.alpha = 1;
        this.playEnd = 0; // когда у слушателя доиграет отданное (модель клиента)
        this.timer = null;
        this.lastAt = 0;
        this.stats = { inS: 0, outS: 0, cpuMs: 0, alphaMax: 1 };
    }
    lead() {
        return this.playEnd - this.now();
    }
    // pcm16 24 кГц от поставщика (уже выровненный по громкости)
    push(buf, at = this.now()) {
        const t0 = process.hrtime.bigint();
        const n = buf.length >> 1;
        const x = new Float32Array(n);
        for (let i = 0; i < n; i++) x[i] = buf.readInt16LE(i * 2) / 32768;
        const lead = this.lead();
        const want = lead <= LEAD_SLOW_MS ? 1 : lead >= LEAD_FAST_MS ? ALPHA_MAX : 1 + ((lead - LEAD_SLOW_MS) / (LEAD_FAST_MS - LEAD_SLOW_MS)) * (ALPHA_MAX - 1);
        this.alpha += Math.max(-ALPHA_STEP * 3, Math.min(ALPHA_STEP, want - this.alpha)); // вниз быстрее
        this.stats.alphaMax = Math.max(this.stats.alphaMax, this.alpha);
        const y = this.wsola.push(x, this.alpha);
        this.stats.inS += n / RATE;
        this.stats.cpuMs += Number(process.hrtime.bigint() - t0) / 1e6;
        this.lastAt = at;
        this.out(y, at);
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flush(), FLUSH_MS);
        if (this.timer.unref) this.timer.unref();
    }
    flush() {
        clearTimeout(this.timer);
        this.timer = null;
        const y = this.wsola.flush();
        this.out(y, this.lastAt);
        this.alpha = 1;
    }
    out(y, at) {
        if (!y.length) return;
        const now = this.now();
        const d = (y.length / RATE) * 1000;
        this.playEnd = this.playEnd < now + 50 ? now + JITTER_MS + d : this.playEnd + d;
        this.stats.outS += y.length / RATE;
        const b = Buffer.alloc(y.length * 2);
        for (let i = 0; i < y.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(y[i] * 32767))), i * 2);
        this.emit(b, at);
    }
    stop() {
        clearTimeout(this.timer);
        this.timer = null;
    }
}

module.exports = { Wsola, TempoPacer, RATE };
