// Montemeet dev: доска и панель (Иван, 09.12).
//
//   доска      — педагог открыл: у студента открылась сразу, без штриха; крестик у студента спрятан, кнопкой
//                закрыть нельзя; педагог закрыл — у студента закрылась; вошедший позже, пока открыта, — получил её;
//   нажатые    — кнопка доски и настроек «нажатая», пока открыто;
//   окна       — без проявления (animation none);
//   чат        — пузырь без размытия фона и без подскока;
//   цвет       — доска тёмно-синяя, как в приложении;
//   порядок    — на компьютере как у приложения: … участники, файл, показ экрана …;
//   панель     — переход у кнопок без фона (не мигают прозрачными);
//   миниатюра  — в окне отправки файла картинка видна сразу.
// Снимки — в OUT.
//
// Запуск: OUT=/папка node dev-board-and-bar.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

process.env.DOTENV_CONFIG_QUIET = 'true';
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const PORT = 3039;
const BASE = `https://localhost:${PORT}`;
const ROOM = 'spec-lesson';
const HERE = import.meta.dirname;
const OUT = process.env.OUT || os.tmpdir();
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(process.execPath, ['app/src/Server.js'], {
    cwd: HERE,
    env: { ...process.env, SERVER_LISTEN_PORT: String(PORT), SERVER_HOST_URL: BASE, SFU_MIN_PORT: '43900', SFU_MAX_PORT: '43950' },
    stdio: 'ignore',
});
for (let i = 0; i < 60; i++) {
    try {
        if ((await fetch(`${BASE}/config`)).ok) break;
    } catch {
        /* ещё не поднялся */
    }
    await delay(500);
}
const browser = await puppeteer.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    acceptInsecureCerts: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio', '--ignore-certificate-errors'],
});
async function open(name) {
    const p = await (await browser.createBrowserContext()).newPage();
    await p.setViewport({ width: 1440, height: 900 });
    await p.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36');
    await p.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE }, { name: 'mm_lang', value: 'ru', url: BASE });
    await p.goto(`${BASE}/join/${ROOM}?name=${name}&audio=1&video=1&notify=0`, { waitUntil: 'networkidle2', timeout: 45000 });
    await delay(5000);
    return p;
}
const wbOpen = (p) => p.evaluate(() => typeof wbIsOpen !== 'undefined' && !!wbIsOpen);
const r = {};
try {
    const t = await open('Teacher');
    const s = await open('PupilA');

    // ---- доска ----
    await t.evaluate(() => (document.getElementById('montemeetWhiteboardBtn') || document.getElementById('whiteboardButton')).click());
    await delay(2500);
    r.доскаУСтудентаОткрылась = await wbOpen(s);
    r.крестикУСтудентаСпрятан = await s.evaluate(() => getComputedStyle(document.getElementById('whiteboardCloseBtn')).display === 'none');
    await s.evaluate(() => toggleWhiteboard());
    await delay(500);
    r.студентНеЗакрыл = await wbOpen(s);
    r.кнопкаДоскиНажата = await t.evaluate(
        () => !!(document.getElementById('montemeetWhiteboardBtn') || document.getElementById('whiteboardButton'))?.classList.contains('is-active')
    );
    r.доскаТёмноСиняя = await t.evaluate(() => /rgb\(14, 14, 20\)/.test(getComputedStyle(document.getElementById('whiteboard')).backgroundImage));
    await t.screenshot({ path: path.join(OUT, 'board-teacher.png') });
    // вошедший позже
    const b = await open('PupilB');
    await delay(2500);
    r.вошедшемуПозжеОткрылась = await wbOpen(b);
    // педагог закрыл крестиком
    await t.evaluate(() => document.getElementById('whiteboardCloseBtn').click());
    await delay(2000);
    r.педагогЗакрыл_уСтудентаЗакрылась = !(await wbOpen(s)) && !(await wbOpen(b));
    r.кнопкаДоскиОтжата = await t.evaluate(
        () => !(document.getElementById('montemeetWhiteboardBtn') || document.getElementById('whiteboardButton'))?.classList.contains('is-active')
    );

    // ---- окна, нажатые, чат, панель, порядок ----
    await t.evaluate(() => document.getElementById('settingsButton').click());
    await delay(600);
    r.настройкиБезПроявления = await t.evaluate(() => getComputedStyle(document.getElementById('mySettings')).animationName === 'none');
    r.кнопкаНастроекНажата = await t.evaluate(() => document.getElementById('settingsButton').classList.contains('is-active'));
    await t.evaluate(() => document.getElementById('settingsButton').click());
    await delay(400);
    r.переходКнопокБезФона = await t.evaluate(() => !/background|all/.test(getComputedStyle(document.querySelector('#bottomButtons button')).transitionProperty));
    // чат: сообщение и его пузырь
    await s.evaluate(() => document.getElementById('chatButton').click());
    await t.evaluate(() => document.getElementById('chatButton').click());
    await delay(600);
    await t.type('#chatMessage', 'Привет');
    await t.keyboard.press('Enter');
    await delay(1500);
    r.пузырьБезРазмытия = await s.evaluate(() => {
        const m = document.querySelector('.chat .chat-history .message');
        return !!m && getComputedStyle(m).backdropFilter === 'none';
    });
    // порядок на компьютере: панель на компьютере прячется без мыши — шевелим
    await t.evaluate(() => document.getElementById('chatButton').click());
    await t.mouse.move(700, 860);
    await delay(300);
    await t.mouse.move(720, 870);
    await delay(500);
    r.порядок = await t.evaluate(() => {
        const ids = ['startAudioSplit', 'startVideoSplit', 'chatButton', 'participantsButton', 'montemeetFileShareBtn', 'startScreenButton', 'settingsSplit', 'exitDropdown'];
        return ids
            .map((id) => [id, document.getElementById(id)])
            .filter(([, el]) => el && el.getBoundingClientRect().width > 0)
            .sort((a, b) => a[1].getBoundingClientRect().left - b[1].getBoundingClientRect().left)
            .map(([id]) => id)
            .join(' → ');
    });
    r.показЭкранаПослеФайла = await t.evaluate(() => {
        const x = (id) => document.getElementById(id)?.getBoundingClientRect().left ?? -1;
        return x('startScreenButton') > x('montemeetFileShareBtn') && x('montemeetFileShareBtn') > x('participantsButton');
    });
    await t.screenshot({ path: path.join(OUT, 'bar-teacher.png') });

    // ---- миниатюра файла ----
    const png = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mm-thumb-')), 'photo.png');
    // яркая картинка 96×64: синий → оранжевый
    {
        const zlib = await import('node:zlib');
        const w = 96;
        const h = 64;
        const raw = Buffer.alloc((w * 3 + 1) * h);
        for (let y = 0; y < h; y++) {
            raw[y * (w * 3 + 1)] = 0;
            for (let x = 0; x < w; x++) {
                const o = y * (w * 3 + 1) + 1 + x * 3;
                raw[o] = Math.round((255 * x) / w);
                raw[o + 1] = Math.round((160 * y) / h);
                raw[o + 2] = 255 - Math.round((255 * x) / w);
            }
        }
        const crc = (b) => {
            let c = ~0;
            for (const v of b) {
                c ^= v;
                for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
            }
            return ~c >>> 0;
        };
        const chunk = (type, data) => {
            const len = Buffer.alloc(4);
            len.writeUInt32BE(data.length);
            const td = Buffer.concat([Buffer.from(type), data]);
            const c = Buffer.alloc(4);
            c.writeUInt32BE(crc(td));
            return Buffer.concat([len, td, c]);
        };
        const ihdr = Buffer.alloc(13);
        ihdr.writeUInt32BE(w, 0);
        ihdr.writeUInt32BE(h, 4);
        ihdr[8] = 8;
        ihdr[9] = 2;
        fs.writeFileSync(
            png,
            Buffer.concat([
                Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
                chunk('IHDR', ihdr),
                chunk('IDAT', zlib.deflateSync(raw)),
                chunk('IEND', Buffer.alloc(0)),
            ])
        );
    }
    await t.evaluate(() => {
        rc.selectFileToShare('all', true); // окно ждёт выбора — не ждём его
    });
    await delay(800);
    const input = await t.$('.swal2-file');
    await input.uploadFile(png);
    await delay(800);
    r.миниатюраКартинки = await t.evaluate(() => !!document.querySelector('#mirotalkFilePreview .mm-thumb img'));
    await t.screenshot({ path: path.join(OUT, 'file-thumb.png') });

    r.верно =
        r.доскаУСтудентаОткрылась &&
        r.крестикУСтудентаСпрятан &&
        r.студентНеЗакрыл &&
        r.кнопкаДоскиНажата &&
        r.доскаТёмноСиняя &&
        r.вошедшемуПозжеОткрылась &&
        r.педагогЗакрыл_уСтудентаЗакрылась &&
        r.кнопкаДоскиОтжата &&
        r.настройкиБезПроявления &&
        r.кнопкаНастроекНажата &&
        r.переходКнопокБезФона &&
        r.пузырьБезРазмытия &&
        r.показЭкранаПослеФайла &&
        r.миниатюраКартинки;
} finally {
    console.log(JSON.stringify(r, null, 1));
    await browser.close();
    child.kill('SIGTERM');
}
process.exit(r.верно ? 0 : 1);
