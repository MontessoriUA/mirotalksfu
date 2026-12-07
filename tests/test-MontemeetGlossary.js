'use strict';

// Montemeet (07.12): словарь перевода выбирается по предметам педагога (кабинет кладёт их в реестр по урокам за
// год), а не только по типу комнаты: тип у математики, ИЗО, языков и дошкольного один и тот же. Первая часть —
// сам выбор на маленькой папке-образце, вторая — настоящая папка словарей: всё читается, ключи ru-en и ru-zh
// совпадают, ни один набор предметов не превышает предел поставщика (1000 фраз на сессию).

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REAL_DIR = path.join(__dirname, '../../Montemeet/app-spec/translate-glossary');

function fixtureDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-glossary-'));
    const put = (name, spec) => fs.writeFileSync(path.join(dir, name), JSON.stringify(spec));
    put('directions.json', {
        music: ['common', 'piano', 'guitar'],
        'anchored-group': [],
        withSubjects: { music: ['common'], 'anchored-group': [] },
    });
    put('common.json', { match: [], pairs: { 'ru-en': { нота: 'note', ключ: 'clef' } } });
    put('piano.json', { match: ['фортепиано'], pairs: { 'ru-en': { клавиша: 'key', ключ: 'piano key' } } });
    put('guitar.json', { match: ['гитара'], pairs: { 'ru-en': { лад: 'fret' } } });
    put('math.json', {
        match: ['математика', 'алгебра'],
        pairs: { 'ru-en': { 'квадратный корень': 'square root' }, 'ru-zh': { 'квадратный корень': '平方根' } },
    });
    put('languages.json', { match: ['английский язык'], pairs: { 'ru-en': { 'корень слова': 'word root' } } });
    return dir;
}

describe('Montemeet: словарь перевода по предметам педагога', () => {
    let T;
    let dir;
    before(() => {
        dir = fixtureDir();
        process.env.TRANSLATE_GLOSSARY_DIR = dir;
        delete require.cache[require.resolve('../app/src/MontemeetTranslate')];
        T = require('../app/src/MontemeetTranslate');
    });
    after(() => {
        delete process.env.TRANSLATE_GLOSSARY_DIR;
        delete require.cache[require.resolve('../app/src/MontemeetTranslate')];
    });

    it('предметы неизвестны — как раньше, по типу комнаты', () => {
        assert.deepStrictEqual(T.setsFor('music', []), ['common', 'piano', 'guitar']);
        assert.deepStrictEqual(T.setsFor('anchored-group', []), []);
    });

    it('математика в комнате anchored-group — словарь математики', () => {
        assert.deepStrictEqual(T.setsFor('anchored-group', ['Математика']), ['math']);
        const g = T.glossaryFor('ru', 'zh', 'anchored-group', null, ['Математика']);
        assert.strictEqual(g['квадратный корень'], '平方根');
    });

    it('у музыки — общий плюс инструмент педагога, а не все инструменты', () => {
        assert.deepStrictEqual(T.setsFor('music', ['Фортепиано']), ['common', 'piano']);
        // «классическая гитара» содержит «гитара»
        assert.deepStrictEqual(T.setsFor('music', ['Классическая гитара']), ['common', 'guitar']);
    });

    it('несколько предметов — по частоте; при совпадении ключа выигрывает взятый раньше', () => {
        assert.deepStrictEqual(T.setsFor('anchored-group', ['Английский язык', 'Математика']), ['languages', 'math']);
        // «ключ» есть и в общем, и у фортепиано: общий взят раньше
        assert.strictEqual(T.glossaryFor('ru', 'en', 'music', null, ['Фортепиано']).ключ, 'clef');
    });

    it('незнакомый предмет — запасной путь по типу комнаты', () => {
        assert.deepStrictEqual(T.setsFor('music', ['Раннее музыкальное развитие']), ['common', 'piano', 'guitar']);
    });

    it('обратное направление строится из прямого', () => {
        const g = T.glossaryFor('zh', 'ru', 'anchored-group', null, ['Алгебра']);
        assert.strictEqual(g['平方根'], 'квадратный корень');
    });

    it('новый файл в папке подхватывается без перезапуска', function () {
        this.timeout(5000);
        fs.writeFileSync(
            path.join(dir, 'physics.json'),
            JSON.stringify({ match: ['физика'], pairs: { 'ru-en': { 'сила тока': 'electric current' } } })
        );
        // проверка папки не чаще раза в 30 с — подводим часы
        const realNow = Date.now;
        Date.now = () => realNow() + 31000;
        try {
            assert.deepStrictEqual(T.setsFor('anchored-group', ['Физика']), ['physics']);
        } finally {
            Date.now = realNow;
        }
    });
});

describe('Montemeet: настоящие словари перевода', () => {
    const files = fs.existsSync(REAL_DIR) ? fs.readdirSync(REAL_DIR).filter((f) => f.endsWith('.json')) : [];

    it('папка словарей на месте', () => {
        assert.ok(files.length > 1, REAL_DIR);
    });

    for (const file of files.filter((f) => f !== 'directions.json')) {
        it(`${file}: читается, ключи ru-en и ru-zh совпадают`, () => {
            const spec = JSON.parse(fs.readFileSync(path.join(REAL_DIR, file), 'utf8'));
            const en = Object.keys(spec.pairs?.['ru-en'] || {});
            const zh = Object.keys(spec.pairs?.['ru-zh'] || {});
            assert.ok(en.length > 0, 'пусто');
            const diff = en.filter((k) => !zh.includes(k)).concat(zh.filter((k) => !en.includes(k)));
            assert.deepStrictEqual(diff, [], 'ключи расходятся');
            assert.ok(Array.isArray(spec.match), 'нет match');
        });
    }

    it('карта направлений называет только существующие словари', () => {
        const d = JSON.parse(fs.readFileSync(path.join(REAL_DIR, 'directions.json'), 'utf8'));
        const have = new Set(files.map((f) => f.replace(/\.json$/, '')));
        const named = [
            ...Object.values(d).filter(Array.isArray),
            ...Object.values(d.withSubjects || {}).filter(Array.isArray),
        ].flat();
        assert.deepStrictEqual(
            named.filter((k) => !have.has(k)),
            []
        );
    });

    it('урок не превышает предел поставщика — 1000 фраз на сессию', () => {
        // Худший случай урока: общий набор и четыре самых больших словаря предметов
        // (у педагога школы предметов больше трёх не встречается — база, 07.12) и
        // запасной путь музыки — все инструменты сразу.
        const size = (f) =>
            Object.keys(JSON.parse(fs.readFileSync(path.join(REAL_DIR, f), 'utf8')).pairs?.['ru-en'] || {}).length;
        const sizes = files.filter((f) => f !== 'directions.json' && f !== 'common.json').map(size).sort((a, b) => b - a);
        const common = files.includes('common.json') ? size('common.json') : 0;
        const worst = common + sizes.slice(0, 4).reduce((a, b) => a + b, 0);
        assert.ok(worst < 1000, `худший урок — ${worst} фраз`);
        const d = JSON.parse(fs.readFileSync(path.join(REAL_DIR, 'directions.json'), 'utf8'));
        for (const [dir, list] of Object.entries(d)) {
            if (!Array.isArray(list)) continue;
            const n = list.reduce((a, k) => a + (files.includes(k + '.json') ? size(k + '.json') : 0), 0);
            assert.ok(n < 1000, `${dir} — ${n} фраз`);
        }
    });
});
