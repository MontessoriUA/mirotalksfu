// Montemeet dev: устройство пропало посреди урока (Иван, 07.12: в Safari оборвался «Внешний микрофон», оживление
// попросило его же по точному id — OverconstrainedError и окно «Доступ запрещён», микрофон остался выключенным).
//
//   mic-same   — микрофон вернулся под новым id: переходим на него же, молча;
//   mic-other  — микрофона нет: переходим на другой настоящий с подсказкой; вернулся — молча обратно на свой;
//   cam-same   — камера вернулась под новым id: на неё же, молча;
//   cam-none   — камеры нет, заменить нечем: подсказка вместо окна ошибки; вернулась — включается сама.
//
// Устройства headless-браузер не выдёргивает — в странице подменяем перечень и захват: у каждого устройства свой
// «видимый» id, который можно убрать или сменить.
//
// Запуск: node dev-device-lost.mjs [mic-same|mic-other|cam-same|cam-none]
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

process.env.DOTENV_CONFIG_QUIET = 'true';
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const PORT = 3029;
const BASE = `https://localhost:${PORT}`;
const HERE = import.meta.dirname;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(process.execPath, ['app/src/Server.js'], {
    cwd: HERE,
    env: { ...process.env, SERVER_LISTEN_PORT: String(PORT), SERVER_HOST_URL: BASE, SFU_MIN_PORT: '42900', SFU_MAX_PORT: '42950' },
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

// Подмена в странице: __map[вид][название] = видимый id (null — устройства нет). Захват по видимому id идёт на
// настоящее устройство с тем же названием; по id, которого нет, — OverconstrainedError, как в Safari.
function shim() {
    window.__map = { audio: {}, video: {} };
    const md = navigator.mediaDevices;
    const realEnum = md.enumerateDevices.bind(md);
    const realGum = md.getUserMedia.bind(md);
    const keyOf = (kind) => (kind === 'audioinput' ? 'audio' : kind === 'videoinput' ? 'video' : null);
    md.enumerateDevices = async () => {
        const out = [];
        for (const d of await realEnum()) {
            const key = keyOf(d.kind);
            if (!key || !(d.label in window.__map[key])) {
                out.push(d);
                continue;
            }
            const id = window.__map[key][d.label];
            if (id) out.push({ kind: d.kind, deviceId: id, label: d.label, groupId: d.groupId, toJSON: () => ({}) });
        }
        return out;
    };
    md.getUserMedia = async (c) => {
        let next = c;
        for (const key of ['audio', 'video']) {
            const v = c?.[key];
            const id = v && typeof v === 'object' ? (v.deviceId?.exact ?? v.deviceId) : null;
            if (typeof id !== 'string' || !id.startsWith('alias-')) continue;
            const label = Object.keys(window.__map[key]).find((l) => window.__map[key][l] === id);
            if (!label) {
                const e = new Error('Constraints cannot be satisfied by available devices');
                Object.defineProperty(e, 'name', { value: 'OverconstrainedError' });
                e.constraint = 'deviceId';
                throw e;
            }
            const real = (await realEnum()).find((d) => keyOf(d.kind) === key && d.label === label);
            next = { ...next, [key]: { ...v, deviceId: { exact: real.deviceId } } };
        }
        return realGum(next);
    };
}

const page = await (await browser.createBrowserContext()).newPage();
await page.setViewport({ width: 1280, height: 800 });
await page.setUserAgent(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36'
);
await page.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE });
await page.evaluateOnNewDocument(shim);

const state = () =>
    page.evaluate(() => ({
        окно: [...document.querySelectorAll('.swal2-popup:not(.swal2-toast)')].map((e) => e.innerText.replace(/\s+/g, ' ').slice(0, 60)).join(' | ') || 'нет',
        подсказка: [...document.querySelectorAll('.swal2-toast')].map((e) => e.innerText.replace(/\s+/g, ' ').slice(0, 80)).join(' | ') || 'нет',
        мик: [...rc.producers.values()].some((x) => x.kind === 'audio' && x.track?.readyState === 'live'),
        кам: [...rc.producers.values()].some((x) => x.kind === 'video' && x.track?.readyState === 'live' && x.appData?.mediaType !== 'screenType'),
        выбранМик: document.getElementById('microphoneSelect').value,
        выбранаКам: document.getElementById('videoSelect').value,
    }));
const setMap = (key, label, id, fire = false) =>
    page.evaluate(
        (key, label, id, fire) => {
            window.__map[key][label] = id;
            if (fire) navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
        },
        key,
        label,
        id,
        fire
    );
// как оживление дорожки: просит то же устройство по прежнему id
const revive = (type, id) => page.evaluate((type, id) => rc.closeThenProduce(type, id), type, id);
const closeToasts = () => page.evaluate(() => document.querySelectorAll('.swal2-toast').forEach((t) => t.remove()));

const results = {};
const mode = process.argv[2] || 'mic-same';
try {
    await page.goto(`${BASE}/join/spec-lesson?name=Teacher&audio=1&video=1&notify=0`, { waitUntil: 'networkidle2', timeout: 45000 });
    await delay(7000);
    const labels = await page.evaluate(async () =>
        (await navigator.mediaDevices.enumerateDevices()).map((d) => [d.kind, d.label])
    );
    const MIC = labels.find(([k, l]) => k === 'audioinput' && /Fake Audio Input 1/.test(l))?.[1];
    const CAM = labels.find(([k]) => k === 'videoinput')?.[1];
    const key = mode.startsWith('mic') ? 'audio' : 'video';
    const type = key === 'audio' ? 'audioType' : 'videoType';
    const DEV = key === 'audio' ? MIC : CAM;
    // своё устройство — под видимым id alias-1, урок идёт на нём
    await setMap(key, DEV, 'alias-1', true);
    await delay(1500);
    await page.evaluate(
        (sel) => {
            const el = document.getElementById(sel);
            el.value = 'alias-1';
            el.dispatchEvent(new Event('change'));
        },
        key === 'audio' ? 'microphoneSelect' : 'videoSelect'
    );
    await delay(3000);
    await closeToasts();
    results.доПропажи = await state();

    if (mode === 'mic-same' || mode === 'cam-same') {
        await setMap(key, DEV, 'alias-2'); // вернулось под новым id, события об этом ещё не было
        await revive(type, 'alias-1');
        await delay(3500);
        results.после = await state();
        const s = results.после;
        results.верно =
            s.окно === 'нет' && s.подсказка === 'нет' && (key === 'audio' ? s.мик && s.выбранМик === 'alias-2' : s.кам && s.выбранаКам === 'alias-2');
    } else if (mode === 'mic-other') {
        await setMap(key, DEV, null); // выдернули
        await revive(type, 'alias-1');
        await delay(3500);
        results.безСвоего = await state();
        await closeToasts();
        await setMap(key, DEV, 'alias-3', true); // вставили снова
        await delay(4000);
        results.вернулся = await state();
        const a = results.безСвоего;
        const b = results.вернулся;
        results.верно =
            a.окно === 'нет' && /перешли|перейшли/.test(a.подсказка) && a.мик && b.окно === 'нет' && b.подсказка === 'нет' && b.мик && b.выбранМик === 'alias-3';
    } else if (mode === 'cam-none') {
        await setMap(key, DEV, null); // камеры нет вовсе
        await revive(type, 'alias-1');
        await delay(3500);
        results.безКамеры = await state();
        await closeToasts();
        await setMap(key, DEV, 'alias-3', true);
        await delay(5000);
        results.вернулась = await state();
        const a = results.безКамеры;
        const b = results.вернулась;
        results.верно = a.окно === 'нет' && /появится|з’явиться/.test(a.подсказка) && !a.кам && b.окно === 'нет' && b.кам && b.выбранаКам === 'alias-3';
    }
} finally {
    console.log(mode, JSON.stringify(results, null, 1));
    await browser.close();
    child.kill('SIGTERM');
}
process.exit(results.верно ? 0 : 1);
