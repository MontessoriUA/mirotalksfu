// Montemeet dev: впуск из зала ожидания (встреча Ивана 07.12, урок у Ганны Росенко 25.11).
//
// Сервер слал впущенному «впущен» дважды, и браузер дважды входил: два микрофона, две камеры, у педагога голос
// студента двумя потоками, а камера педагога у студента — на брошенном транспорте, невидимая. Стенд: свой сервер
// (рабочая копия), комната с залом ожидания, педагог впускает студента; проверяем, сколько потоков отдаёт студент,
// сколько педагог от него принимает и идут ли у студента кадры камеры педагога.
//
// Запуск: node dev-lobby-admit.mjs
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

process.env.DOTENV_CONFIG_QUIET = 'true';
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const PORT = 3020;
const BASE = `https://localhost:${PORT}`;
const ROOM = 'spec-lobby';
const HERE = import.meta.dirname;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(process.execPath, ['app/src/Server.js'], {
    cwd: HERE,
    env: { ...process.env, SERVER_LISTEN_PORT: String(PORT), SERVER_HOST_URL: BASE, SFU_MIN_PORT: '42000', SFU_MAX_PORT: '42050' },
    stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
child.stdout.on('data', (d) => (out += d));
child.stderr.on('data', (d) => (out += d));
for (let i = 0; i < 60; i++) {
    try {
        if ((await fetch(`${BASE}/config`)).ok) break;
    } catch {
        /* ещё не поднялся */
    }
    await delay(500);
}

const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    acceptInsecureCerts: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio', '--ignore-certificate-errors'],
});
async function open(name) {
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.setUserAgent(UA);
    await page.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE });
    await page.goto(`${BASE}/join/${ROOM}?name=${encodeURIComponent(name)}&audio=1&video=1&notify=0`, {
        waitUntil: 'networkidle2',
        timeout: 45000,
    });
    return page;
}
const results = {};
try {
    const t = await open('Teacher');
    // педагог перед впуском сидит один (прогон 07.12: 17 минут) — ALONE_MS
    await delay(Number(process.env.ALONE_MS || 3000));
    const s = await open('Pupil');
    await delay(4000);
    // педагог впускает всех ожидающих
    await t.evaluate(() => rc.lobbyAcceptAll?.());
    await delay(9000);
    const pupil = await s.evaluate(() => {
        const kinds = [...rc.producers.values()].map((p) => p.kind);
        const vids = [...document.querySelectorAll('video')].filter((v) => v.srcObject && v.id !== rc.localVideoStream?.id);
        const remote = vids.filter((v) => !v.muted || v.closest('.Camera')).map((v) => ({ w: v.videoWidth, t: v.currentTime }));
        return { audio: kinds.filter((k) => k === 'audio').length, video: kinds.filter((k) => k === 'video').length, remote };
    });
    await delay(1500);
    const later = await s.evaluate(() =>
        [...document.querySelectorAll('video')].filter((v) => v.srcObject).map((v) => ({ id: v.id, w: v.videoWidth, t: v.currentTime }))
    );
    const teacherFromPupil = await t.evaluate(() => [...rc.consumers.values()].filter((c) => c.kind === 'audio').length);
    results.студентОтдаётМикрофонов = pupil.audio;
    results.студентОтдаётКамер = pupil.video;
    results.педагогПринимаетЗвуков = teacherFromPupil;
    // кадры камеры педагога у студента: есть видео с размером, и время идёт
    results.камераПедагогаУСтудентаИдёт = later.some((v) => v.w > 0 && pupil.remote.some((r) => r.w === v.w) && v.t > 0);
    results.видео = later;
} finally {
    console.log(JSON.stringify(results, null, 1));
    await browser.close();
    child.kill('SIGTERM');
}
