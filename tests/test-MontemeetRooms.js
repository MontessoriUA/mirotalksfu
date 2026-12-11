'use strict';

// Montemeet (11.12): комнаты только «наши» — педагогов и школы (ключи rooms реестра) и служебные (allowRooms:
// точные имена и приставки). Пока проверка выключена — незнакомая комната пускается.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

describe('Montemeet: комнаты только «наши»', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mm-rooms-')), 'profiles.json');
    const was = process.env.MONTEMEET_PROFILES_PATH;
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
        delete require.cache[require.resolve('../app/src/MontemeetProfiles')];
        profiles = require('../app/src/MontemeetProfiles');
    });
    after(() => {
        if (was === undefined) delete process.env.MONTEMEET_PROFILES_PATH;
        else process.env.MONTEMEET_PROFILES_PATH = was;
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
});
