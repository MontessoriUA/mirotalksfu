'use strict';

// Montemeet (14.12): имена участников — словарём переводчику. Урок Виктории 13.12: ученика «Baz» распознавание
// слышало как «Bass/Pass», перевод выходил «Основание». Живой замер: со словарём { Baz: 'Баз' } — «Баз»; имя-слово
// «Will» → «Уилл», а «I will» остаётся «я …».

const assert = require('assert');
const { namePhrases } = require('../app/src/MontemeetTranslate');

const ROOM = ['Baz', 'Вікторія Шевченко', 'Ганна Росенко', 'Emma', 'Guest123', 'Фёдор'];

describe('Montemeet: имена участников в словаре переводчика', () => {
    it('английская речь → русский: латинские имена кириллицей, кириллические — как в комнате', () => {
        const p = namePhrases(ROOM, 'en', 'ru');
        assert.strictEqual(p.Baz, 'Баз');
        assert.strictEqual(p.Emma, 'Эмма');
        assert.strictEqual(p.Viktoria, 'Вікторія');
        assert.strictEqual(p.Hanna, 'Ганна');
        assert.strictEqual(p.Fyodor, 'Фёдор');
    });
    it('русская речь → английский: и по-русски распознанное украинское имя', () => {
        const p = namePhrases(ROOM, 'ru', 'en');
        assert.strictEqual(p['Баз'], 'Baz');
        assert.strictEqual(p['Вікторія'], 'Viktoria');
        assert.strictEqual(p['Виктория'], 'Viktoria');
        assert.strictEqual(p['Ганна'], 'Hanna');
        assert.strictEqual(p['Шевченко'], 'Shevchenko');
    });
    it('украинский: і вместо и; китайскому — латиницей, как написано', () => {
        assert.strictEqual(namePhrases(['Will'], 'en', 'uk').Will, 'Уілл');
        assert.strictEqual(namePhrases(['Baz'], 'en', 'zh').Baz, 'Baz');
        assert.strictEqual(namePhrases(['Ганна'], 'ru', 'zh')['Ганна'], 'Hanna');
    });
    it('мусор не попадает: цифры, одна буква, тот же язык', () => {
        const p = namePhrases(['Guest123', 'A', 'Baz'], 'en', 'ru');
        assert.deepStrictEqual(Object.keys(p), ['Baz']);
        assert.deepStrictEqual(namePhrases(['Baz'], 'ru', 'ru'), {});
    });
});
