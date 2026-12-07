// Montemeet dev: приглушение оригинала по каждому говорящему (Иван, 07.12, прогон с Сергеем).
//
// «Всегда занижаем; а если НЕ речь — стабильно нормальный уровень». Свой сервер (рабочая копия, настоящий
// поставщик), педагог и два студента. Педагог включает перевод всем из панели. Меряем громкость элементов <audio>:
//   у студента А: педагог — сразу тихо; «инструмент» (translateTone music) — плавно громко, обратно — тихо;
//                 педагог заговорил на языке А (mine) — громко; студент Б — громко всегда (студенту студента
//                 перевод только текстом, глушить нечего);
//   у педагога:   студент А — тихо; заговорил на языке педагога (mine) — громко.
// translateTone подаём в страницу сами — распознавание инструмента и языка проверяет dev-translate-room.mjs tone.
//
// Запуск: node dev-translate-duck.mjs
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

process.env.DOTENV_CONFIG_QUIET = 'true';
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
try {
    process.loadEnvFile(path.join(import.meta.dirname, '.env'));
} catch {
    /* .env может не быть */
}
const PORT = 3030;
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
        SFU_MIN_PORT: '43000',
        SFU_MAX_PORT: '43050',
        TRANSLATE_URL: 'wss://ap-southeast-1.maas.qwencloudapi.com/api-ws/v1/realtime',
        TRANSLATE_MODEL: 'qwen3.8-livetranslate-flash-realtime',
        TRANSLATE_KEY: process.env.TRANSLATE_QWEN_KEY || '',
        TRANSLATE_ROOMS: ROOM,
    },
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
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.setUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36'
    );
    await page.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE });
    await page.goto(`${BASE}/join/${ROOM}?name=${name}&audio=1&video=0&notify=0`, { waitUntil: 'networkidle2', timeout: 45000 });
    await delay(4000);
    // свой микрофон — в ноль: иначе пищалка фальшивого устройства включает «приглушение под свою речь»
    await page.evaluate(() => rc.localAudioStream?.getAudioTracks().forEach((t) => (t.enabled = false)));
    return page;
}
const idOf = (p) => p.evaluate(() => rc.socket.id);
const vol = (p, id) =>
    p.evaluate(
        (id) => {
            const el = [...document.querySelectorAll('audio')].find((a) => (a.getAttribute('volumeBar') || '').startsWith(id + '___'));
            return el ? Math.round(el.volume * 100) / 100 : null;
        },
        id
    );
const feed = (p, d) => p.evaluate((d) => rc.socket.listeners('translateTone').forEach((f) => f(d)), d);

const r = {};
try {
    const t = await open('Teacher');
    const a = await open('PupilA');
    const b = await open('PupilB');
    const [tid, aid, bid] = [await idOf(t), await idOf(a), await idOf(b)];
    // педагог включает перевод всем: русский — английский
    await t.evaluate(() => {
        document.getElementById('mmTrBtn').click();
        document.getElementById('mmTrLangTeacher').value = 'ru';
        document.getElementById('mmTrLangStudent').value = 'en';
        const on = document.getElementById('mmTrOn');
        on.checked = true;
        on.dispatchEvent(new Event('change'));
    });
    await delay(6000);
    r.педагогУА = await vol(a, tid);
    r.студентБУА = await vol(a, bid);
    r.студентАУПедагога = await vol(t, aid);

    await feed(a, { id: tid, music: true });
    await delay(500);
    r.инструментЧерез05 = await vol(a, tid);
    await delay(1300);
    r.инструментЧерез18 = await vol(a, tid);
    await feed(a, { id: tid, music: false });
    await delay(600);
    r.послеИнструмента = await vol(a, tid);
    await feed(a, { id: tid, mine: true });
    await delay(1800);
    r.педагогНаЯзыкеА = await vol(a, tid);
    await feed(t, { id: aid, mine: true });
    await delay(1800);
    r.студентНаЯзыкеПедагога = await vol(t, aid);

    const low = (v) => v !== null && v <= 0.06;
    const high = (v) => v !== null && v >= 0.95;
    r.верно =
        low(r.педагогУА) &&
        high(r.студентБУА) &&
        low(r.студентАУПедагога) &&
        r.инструментЧерез05 > 0.1 &&
        r.инструментЧерез05 < 0.9 &&
        high(r.инструментЧерез18) &&
        low(r.послеИнструмента) &&
        high(r.педагогНаЯзыкеА) &&
        high(r.студентНаЯзыкеПедагога);
} finally {
    console.log(JSON.stringify(r, null, 1));
    await browser.close();
    child.kill('SIGTERM');
}
process.exit(r.верно ? 0 : 1);
