// Montemeet dev: подключили наушники посреди урока (встреча Ивана 07.12).
//
// 1. Новый настоящий микрофон и выход подхватываются сами (MontemeetRoles, checkDevices).
// 2. Смена устройств в комнате не запрашивает камеру и микрофон заново (стоковое обновление делало getUserMedia,
//    и Safari менял масштаб камеры).
// Наушники headless-браузер не подключит — подменяем в странице перечень устройств и шлём devicechange.
//
// Запуск: node dev-device-hotplug.mjs
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

process.env.DOTENV_CONFIG_QUIET = 'true';
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const PORT = 3021;
const BASE = `https://localhost:${PORT}`;
const HERE = import.meta.dirname;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(process.execPath, ['app/src/Server.js'], {
    cwd: HERE,
    env: { ...process.env, SERVER_LISTEN_PORT: String(PORT), SERVER_HOST_URL: BASE, SFU_MIN_PORT: '42100', SFU_MAX_PORT: '42150' },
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
const results = {};
try {
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.setUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36'
    );
    await page.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE });
    await page.goto(`${BASE}/join/spec-lesson?name=Teacher&audio=1&video=1&notify=0`, { waitUntil: 'networkidle2', timeout: 45000 });
    await delay(9000);
    results.доПодключения = await page.evaluate(() => document.getElementById('microphoneSelect')?.selectedOptions?.[0]?.textContent);
    await page.evaluate(() => {
        window.__gum = [];
        window.__ctp = [];
        const md = navigator.mediaDevices;
        const realGum = md.getUserMedia.bind(md);
        const realEnum0 = md.enumerateDevices.bind(md);
        md.getUserMedia = async (c) => {
            window.__gum.push(JSON.stringify(c));
            // «гарнитура» — подменная: захватываем вместо неё настоящий фальшивый микрофон
            if (c?.audio?.deviceId?.exact === 'headset-mic') {
                const real = (await realEnum0()).find((d) => d.kind === 'audioinput' && /Fake Audio Input 1/.test(d.label));
                c = { ...c, audio: { ...c.audio, deviceId: { exact: real.deviceId } } };
            }
            return realGum(c);
        };
        const realCtp = rc.closeThenProduce.bind(rc);
        rc.closeThenProduce = (type, id, swap) => {
            window.__ctp.push([type, id]);
            return realCtp(type, id, swap);
        };
        const realEnum = md.enumerateDevices.bind(md);
        md.enumerateDevices = async () => {
            const list = await realEnum();
            const plain = list.map((d) => ({ kind: d.kind, deviceId: d.deviceId, label: d.label, groupId: d.groupId }));
            return [
                { kind: 'audioinput', deviceId: 'headset-mic', label: 'Внешний микрофон', groupId: 'hs' },
                { kind: 'audiooutput', deviceId: 'headset-out', label: 'Внешние наушники', groupId: 'hs' },
                { kind: 'audioinput', deviceId: 'bh', label: 'BlackHole 2ch', groupId: 'bh' },
                ...plain,
            ];
        };
        md.dispatchEvent(new Event('devicechange'));
    });
    await delay(5000);
    const after = await page.evaluate(() => ({
        mic: document.getElementById('microphoneSelect')?.value,
        out: document.getElementById('speakerSelect')?.value,
        gum: window.__gum,
        ctp: window.__ctp,
        toast: [...document.querySelectorAll('.swal2-toast, .swal2-popup')].map((e) => e.innerText.replace(/\s+/g, ' ')).join(' | '),
    }));
    results.микрофонПереключён = after.mic === 'headset-mic';
    results.звукПереключён = after.out === 'headset-out';
    results.передачаНаНовыйМикрофон = after.ctp.some(([, id]) => id === 'headset-mic');
    results.виртуальныйНеВыбран = after.mic !== 'bh';
    // стоковое обновление спрашивало { video: true } и { audio: true } — их быть не должно
    results.камеруЗановоНеЗапрашивали = !after.gum.some((c) => c === '{"video":true}' || c === '{"audio":true}');
    results.запросы = after.gum;
    results.подсказка = after.toast;
} finally {
    console.log(JSON.stringify(results, null, 1));
    await browser.close();
    child.kill('SIGTERM');
}
