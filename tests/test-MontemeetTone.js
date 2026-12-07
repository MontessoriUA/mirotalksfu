'use strict';

// Montemeet (07.12): «звук без слов» — инструмент. Оригинал говорящего у слушателя всегда приглушён, громко — только
// инструмент (Иван). Щелчки и шорохи громкость не поднимают; слово или 2 с тишины — обратно.

const assert = require('assert');
const { ToneWatch, dbOfPcm, majorityScript } = require('../app/src/MontemeetTranslate');

function setup() {
    let t = 0;
    const w = new ToneWatch(() => t);
    const run = (ms, db, { wordsEvery = 0 } = {}) => {
        const changes = [];
        for (let i = 0; i < ms / 100; i++) {
            t += 100;
            if (wordsEvery && (t % wordsEvery) < 100 && w.words()) changes.push([t, w.music]);
            if (w.chunk(typeof db === 'function' ? db(i) : db)) changes.push([t, w.music]);
        }
        return changes;
    };
    return { w, run, at: () => t };
}

describe('Montemeet: звук без слов', () => {
    it('тишина и щелчки — не инструмент', () => {
        const { w, run } = setup();
        run(5000, -70);
        // щелчок раз в 700 мс, шорох по 300 мс раз в секунду
        run(10000, (i) => (i % 7 === 0 ? -10 : -70));
        run(10000, (i) => (i % 10 < 3 ? -30 : -70));
        assert.strictEqual(w.music, false);
    });

    it('тихий сплошной шум ниже порога — не инструмент', () => {
        const { w, run } = setup();
        run(10000, -50);
        assert.strictEqual(w.music, false);
    });

    it('речь со словами — не инструмент, даже сплошная', () => {
        const { w, run } = setup();
        run(15000, -20, { wordsEvery: 800 });
        assert.strictEqual(w.music, false);
    });

    it('сплошной звук без слов 2,5 с — инструмент; слово — обратно', () => {
        const { w, run } = setup();
        const ch = run(4000, -18);
        assert.strictEqual(w.music, true);
        assert.ok(ch[0][0] >= 2500 && ch[0][0] <= 2600, 'не раньше 2,5 с: ' + ch[0][0]);
        assert.strictEqual(w.words(), true);
        assert.strictEqual(w.music, false);
        // после слова 2,5 с снова не включается
        run(2000, -18);
        assert.strictEqual(w.music, false);
    });

    it('инструмент с короткими паузами держится, 2 с тишины — обратно', () => {
        const { w, run } = setup();
        run(3000, -18);
        assert.strictEqual(w.music, true);
        run(6000, (i) => (i % 10 >= 2 ? -18 : -70)); // паузы по 200 мс в начале каждой секунды
        assert.strictEqual(w.music, true);
        run(1900, -70);
        assert.strictEqual(w.music, true, 'меньше 2 с тишины — ещё играет');
        run(200, -70);
        assert.strictEqual(w.music, false);
    });

    it('детектор речи поставщика слышит речь — не инструмент, даже без слов', () => {
        const { w, run } = setup();
        w.vad('start');
        run(5000, -20);
        assert.strictEqual(w.music, false);
        w.vad('stop');
        run(1400, -20);
        assert.strictEqual(w.music, false, 'после конца речи ждём 1,5 с');
        run(300, -20);
        assert.strictEqual(w.music, true);
    });

    it('детектор залип на «речи» без слов дольше 6 с — ложная тревога', () => {
        const { w, run } = setup();
        run(100, -70);
        w.vad('start');
        run(5800, -18);
        assert.strictEqual(w.music, false);
        run(400, -18);
        assert.strictEqual(w.music, true);
    });

    it('длинный монолог: «речь» дольше 6 с, слова в ней были — не инструмент', () => {
        const { w, run } = setup();
        run(100, -70);
        w.vad('start');
        run(2000, -18);
        w.words();
        run(8000, -18);
        assert.strictEqual(w.music, false);
    });

    it('сессия только открылась — 2 с не решаем', () => {
        const { w, run } = setup();
        run(1000, -70);
        w.opened();
        run(1900, -18);
        assert.strictEqual(w.music, false);
        run(700, -18);
        assert.strictEqual(w.music, true);
    });

    it('играл и заговорил: детектор речи держится 1,2 с — обратно вниз, не дожидаясь слов', () => {
        const { w, run } = setup();
        run(3000, -18);
        assert.strictEqual(w.music, true);
        w.vad('start');
        run(700, -18);
        w.vad('stop'); // мельком на ноте — не речь
        run(1000, -18);
        assert.strictEqual(w.music, true);
        w.vad('start');
        run(1100, -18);
        assert.strictEqual(w.music, true);
        run(200, -18);
        assert.strictEqual(w.music, false);
    });

    it('уровень куска PCM16', () => {
        const full = Buffer.alloc(3200);
        for (let i = 0; i < 1600; i++) full.writeInt16LE(i % 2 ? 16384 : -16384, i * 2);
        assert.ok(Math.abs(dbOfPcm(full.toString('base64')) - -6.02) < 0.1);
        assert.ok(dbOfPcm(Buffer.alloc(3200).toString('base64')) < -100);
    });

    it('письменность фразы — по большинству букв: английское слово в русской речи её не меняет', () => {
        assert.strictEqual(majorityScript('OK'), null, 'мало букв — не решаем');
        assert.strictEqual(majorityScript('Давай откроем Zoom и посмотрим задачу номер пять'), 'ru');
        assert.strictEqual(majorityScript('Let us open the book on page five'), 'latin');
        assert.strictEqual(majorityScript('Сейчас OK, now listen carefully please'), 'latin');
        assert.strictEqual(majorityScript('我们打开书第五页'), 'zh');
        assert.strictEqual(majorityScript('мама mama мама mama'), null, 'поровну — не решаем');
    });
});
