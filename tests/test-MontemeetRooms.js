'use strict';

// Montemeet (11.12): комнаты только «наши» — педагогов и школы (ключи rooms реестра) и служебные (allowRooms:
// точные имена и приставки). Пока проверка выключена — незнакомая комната пускается.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

describe('Montemeet: комнаты только «наши»', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-rooms-'));
    const file = path.join(tmp, 'profiles.json');
    const keyFile = path.join(tmp, 'rooms.key');
    const was = process.env.MONTEMEET_PROFILES_PATH;
    const wasKey = process.env.MONTEMEET_ROOMS_KEY_FILE;
    const setKey = (hex) => {
        fs.writeFileSync(keyFile, hex + '\n');
        const t = new Date(Date.now() + Math.random() * 100000);
        fs.utimesSync(keyFile, t, t);
    };
    let profiles;
    const write = (allowRooms) => {
        fs.writeFileSync(
            file,
            JSON.stringify({ profiles: { default: {} }, rooms: { '*': 'default', 'anna-music': 'music' }, allowRooms })
        );
        // кэш реестра — по mtime: сдвигаем, чтобы перечитался
        const t = new Date(Date.now() + Math.random() * 100000);
        fs.utimesSync(file, t, t);
    };
    before(() => {
        process.env.MONTEMEET_PROFILES_PATH = file;
        process.env.MONTEMEET_ROOMS_KEY_FILE = keyFile;
        delete require.cache[require.resolve('../app/src/MontemeetProfiles')];
        profiles = require('../app/src/MontemeetProfiles');
    });
    after(() => {
        if (was === undefined) delete process.env.MONTEMEET_PROFILES_PATH;
        else process.env.MONTEMEET_PROFILES_PATH = was;
        if (wasKey === undefined) delete process.env.MONTEMEET_ROOMS_KEY_FILE;
        else process.env.MONTEMEET_ROOMS_KEY_FILE = wasKey;
        delete require.cache[require.resolve('../app/src/MontemeetProfiles')];
    });

    it('проверка включена: педагог, служебная и бот — да; чужое и «*» — нет', () => {
        write({ enforce: true, exact: ['app-review'], prefixes: ['lev-'] });
        const ok = (r) => profiles.roomAccess(r).allowed;
        assert.deepStrictEqual(
            ['anna-music', 'app-review', 'lev-ios-1', 'party-room', '*', 'lev', 'app-review-2', ''].map(ok),
            [true, true, true, false, false, false, false, false]
        );
        assert.deepStrictEqual(profiles.roomAccess('party-room'), { known: false, enforce: true, allowed: false });
    });

    it('проверка выключена или правила нет — пускаем всех, но знаем, кто незнаком', () => {
        write({ enforce: false, exact: [], prefixes: [] });
        assert.deepStrictEqual(profiles.roomAccess('party-room'), { known: false, enforce: false, allowed: true });
        write(undefined);
        assert.deepStrictEqual(profiles.roomAccess('party-room'), { known: false, enforce: false, allowed: true });
        assert.strictEqual(profiles.roomAccess('anna-music').known, true);
    });

    it('новая комната в реестре — доступна сразу, без перезапуска', () => {
        write({ enforce: true, exact: [], prefixes: [] });
        assert.strictEqual(profiles.roomAccess('new-teacher').allowed, false);
        const reg = JSON.parse(fs.readFileSync(file, 'utf-8'));
        reg.rooms['new-teacher'] = 'music';
        fs.writeFileSync(file, JSON.stringify(reg));
        const t = new Date(Date.now() + 200000);
        fs.utimesSync(file, t, t);
        assert.strictEqual(profiles.roomAccess('new-teacher').allowed, true);
    });

    // сверка с мобом (записка 11.12): ключ 00..1f — только для сверки, не боевой
    const TEST_KEY = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

    it('подписанная тестовая комната: подпись сходится с мобом; угадать по приставке нельзя', () => {
        write({ enforce: true, exact: [], prefixes: [] });
        setKey(TEST_KEY);
        const ok = (r) => profiles.roomAccess(r).allowed;
        assert.deepStrictEqual(
            [
                'lev-store-545f68889163',
                'lev-ios-zvuk-2011b0f73406',
                'LEV-STORE-545F68889163', // заглавные — та же комната (ссылка ведёт на строчные)
                'lev-store',
                'lev-party-545f68889163', // чужая основа со списанным хвостом
                'lev-store-545f68889164', // битый хвост
                'lev-store-545f6888916', // короткий хвост
                'store-545f68889163', // основа не с lev-
            ].map(ok),
            [true, true, true, false, false, false, false, false]
        );
    });

    it('ключа нет или он кривой — подписанные закрыты; смена ключа закрывает старые без перезапуска', () => {
        write({ enforce: true, exact: [], prefixes: [] });
        setKey('не ключ');
        assert.strictEqual(profiles.roomAccess('lev-store-545f68889163').allowed, false);
        fs.rmSync(keyFile);
        assert.strictEqual(profiles.roomAccess('lev-store-545f68889163').allowed, false);
        setKey(TEST_KEY);
        assert.strictEqual(profiles.roomAccess('lev-store-545f68889163').allowed, true);
        setKey('f'.repeat(64));
        assert.strictEqual(profiles.roomAccess('lev-store-545f68889163').allowed, false);
    });
});
