// Montemeet dev: видео собеседника стоит на заставке (прогон Ивана с Сергеем 07.12: камера педагога у студента не
// показалась, пока педагог её не передёрнул; сервер видел живой поток).
//
// Свой сервер, педагог с камерой и студент. У студента первый входящий видеопоток доходит пакетами, но кадры из
// него выбрасываются (кодированные потоки WebRTC) — картинка не собирается, как в прогоне. Сторож получателя
// (MontemeetRevive.js) должен попросить опорный кадр, затем передёрнуть камеру педагога — и картинка появляется.
//
// Запуск: node dev-recv-stuck.mjs
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

process.env.DOTENV_CONFIG_QUIET = 'true';
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const PORT = 3031;
const BASE = `https://localhost:${PORT}`;
const ROOM = 'spec-lesson';
const HERE = import.meta.dirname;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(process.execPath, ['app/src/Server.js'], {
    cwd: HERE,
    env: { ...process.env, SERVER_LISTEN_PORT: String(PORT), SERVER_HOST_URL: BASE, SFU_MIN_PORT: '43100', SFU_MAX_PORT: '43150' },
    stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));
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

// У студента: кадры первого входящего видео выбрасываем — пакеты идут, картинки нет
function dropFirstVideo() {
    const Orig = window.RTCPeerConnection;
    let videoSeen = 0;
    window.__dropped = 0;
    function Wrapped(cfg = {}, ...rest) {
        const pc = new Orig({ ...cfg, encodedInsertableStreams: true }, ...rest);
        pc.addEventListener('track', (e) => {
            const { readable, writable } = e.receiver.createEncodedStreams();
            const drop = e.track.kind === 'video' && videoSeen++ === 0;
            readable
                .pipeThrough(
                    new TransformStream({
                        transform(frame, ctl) {
                            if (drop) {
                                window.__dropped++;
                                return;
                            }
                            ctl.enqueue(frame);
                        },
                    })
                )
                .pipeTo(writable);
        });
        return pc;
    }
    Wrapped.prototype = Orig.prototype;
    Object.setPrototypeOf(Wrapped, Orig);
    window.RTCPeerConnection = Wrapped;
}

async function open(name, query, before) {
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.setUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36'
    );
    await page.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE });
    if (before) await page.evaluateOnNewDocument(before);
    await page.goto(`${BASE}/join/${ROOM}?name=${name}&${query}&notify=0`, { waitUntil: 'networkidle2', timeout: 45000 });
    return page;
}

const r = {};
try {
    const t = await open('Teacher', 'audio=0&video=1');
    await delay(4000);
    const s = await open('Pupil', 'audio=0&video=0', dropFirstVideo);
    // видно ли педагога у студента: видео с картинкой и погасшей заставкой
    const seen = () =>
        s.evaluate(() =>
            [...rc.consumers.values()]
                .filter((c) => c.kind === 'video')
                .some((c) => {
                    const el = document.getElementById(c.id);
                    const loader = document.getElementById(c.id + '__loader');
                    return el && el.videoWidth > 0 && (!loader || getComputedStyle(loader).display === 'none');
                })
        );
    const t0 = Date.now();
    let at = null;
    for (let i = 0; i < 40 && at === null; i++) {
        await delay(1000);
        if (await seen()) at = Math.round((Date.now() - t0) / 1000);
    }
    r.кадровВыброшено = await s.evaluate(() => window.__dropped);
    r.педагогВиденЧерез = at;
    const plain = log.replace(/\x1b\[[0-9;]*m/g, ''); // журнал цветной
    const steps = [...plain.matchAll(/приём видео застрял[\s\S]{0,200}?'?шаг'?: '(\w+)'/g)].map((m) => m[1]);
    r.шаги = steps;
    r.верно = r.кадровВыброшено > 0 && at !== null && steps.includes('keyframe') && steps.includes('restart');
} finally {
    console.log(JSON.stringify(r, null, 1));
    await browser.close();
    child.kill('SIGTERM');
}
process.exit(r.верно ? 0 : 1);
