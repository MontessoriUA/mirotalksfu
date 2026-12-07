// Montemeet dev: «звук прежде всего» (решение Ивана 07.12: «приоритет у нас на звук, и перевод к нему относится;
// если не хватает — уменьшаем частоту кадров демонстрации; когда её нет — снижаем качество своего видео»).
//
// Свой сервер, педагог один: показывает экран и включает перевод. Его микрофон переводчику задерживаем, как забитый
// канал (куски копятся по 0,9 с и уходят пачкой) — сервер ступенями снижает потолок его видео, показ экрана идёт
// реже кадрами. Задержку снимаем — через 30 с ровного потока ступень возвращается.
//
// Запуск: node dev-translate-ease.mjs
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

process.env.DOTENV_CONFIG_QUIET = 'true';
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const PORT = 3034;
const BASE = `https://localhost:${PORT}`;
const ROOM = 'spec-lesson';
const HERE = import.meta.dirname;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(process.execPath, ['app/src/Server.js'], {
    cwd: HERE,
    env: {
        ...process.env,
        SERVER_LISTEN_PORT: String(PORT),
        SERVER_HOST_URL: BASE,
        SFU_MIN_PORT: '43400',
        SFU_MAX_PORT: '43450',
        // поставщик не нужен: слушателей нет, сессий не открываем
        TRANSLATE_URL: 'wss://example.invalid/realtime',
        TRANSLATE_KEY: 'stand',
        TRANSLATE_ROOMS: ROOM,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));
const plain = () => log.replace(/\x1b\[[0-9;]*m/g, '');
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
    args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--mute-audio',
        '--ignore-certificate-errors',
        '--auto-select-desktop-capture-source=Entire screen',
        '--auto-accept-this-tab-capture',
    ],
});
const r = {};
try {
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.setUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36'
    );
    await page.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE });
    // забитый канал: куски микрофона переводчику копим и отдаём пачкой раз в 0,9 с, пока __choke
    await page.evaluateOnNewDocument(() => {
        window.__choke = false;
        const iv = setInterval(() => {
            try {
                if (typeof rc === 'undefined' || !rc?.socket || rc.socket.__choked) return;
                const orig = rc.socket.emit.bind(rc.socket);
                const held = [];
                rc.socket.emit = (ev, d, ...rest) => {
                    if (ev === 'translateAudio' && window.__choke) {
                        held.push([ev, d, ...rest]);
                        return rc.socket;
                    }
                    return orig(ev, d, ...rest);
                };
                setInterval(() => {
                    for (const a of held.splice(0)) orig(...a);
                }, 900);
                rc.socket.__choked = true;
                clearInterval(iv);
            } catch {
                /* ещё нет */
            }
        }, 50);
    });
    await page.goto(`${BASE}/join/${ROOM}?name=Teacher&audio=1&video=1&notify=0`, { waitUntil: 'networkidle2', timeout: 45000 });
    await delay(5000);
    // показ экрана
    await page.evaluate(() => rc.produce(RoomClient.mediaType.screen).catch((e) => (window.__screenErr = e.message)));
    await delay(3000);
    r.экранПоказан = await page.evaluate(() => !!rc.producerLabel.get('screenType'));
    // перевод себе: из панели
    await page.evaluate(() => {
        document.getElementById('mmTrBtn').click();
        document.getElementById('mmTrLangTeacher').value = 'ru';
        const on = document.getElementById('mmTrOn');
        on.checked = true;
        on.dispatchEvent(new Event('change'));
    });
    await delay(3000);
    const fps = () =>
        page.evaluate(() => {
            const id = rc.producerLabel.get('screenType');
            const p = id && rc.producers.get(id);
            return p?.rtpSender?.getParameters?.().encodings?.[0]?.maxFramerate ?? null;
        });
    await page.evaluate(() => (window.__choke = true));
    await delay(17000);
    r.ступениВниз = [...plain().matchAll(/звук прежде всего[\s\S]{0,120}?ступень'?: (\d)/g)].map((m) => +m[1]);
    r.потолки = [...plain().matchAll(/потолок транспорта отправки \{[^}]*bps: (\d+)/g)].map((m) => +m[1]).slice(-3);
    r.кадровЭкранаПриРывках = await fps();
    r.подсказка = await page.evaluate(() => [...document.querySelectorAll('.swal2-toast')].map((e) => e.innerText.trim()).join(' | '));
    await page.evaluate(() => (window.__choke = false));
    await delay(37000);
    r.ступениВсе = [...plain().matchAll(/звук прежде всего[\s\S]{0,120}?ступень'?: (\d)/g)].map((m) => +m[1]);
    r.кадровЭкранаПосле = await fps();
    r.верно =
        r.экранПоказан &&
        r.ступениВниз.includes(1) &&
        r.ступениВниз.includes(2) &&
        r.потолки.some((b) => b <= 1200000) &&
        r.кадровЭкранаПриРывках !== null &&
        r.кадровЭкранаПриРывках <= 2 &&
        r.ступениВсе.length > r.ступениВниз.length &&
        r.кадровЭкранаПосле > r.кадровЭкранаПриРывках;
} finally {
    console.log(JSON.stringify(r, null, 1));
    await browser.close();
    child.kill('SIGTERM');
}
process.exit(r.верно ? 0 : 1);
