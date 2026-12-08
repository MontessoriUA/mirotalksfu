// Montemeet dev: как доходит звук перевода (урок Виктории Шевченко 07.12: у студента голос перевода «то появлялся,
// то внезапно на полуслоге пропадал»; педагог показывала экран).
//
//   bin    — микрофон педагога (запись русской фразы вместо устройства) уходит переводчику двоичным, студент
//            получает перевод;
//   jitter — студенту подаём голос перевода, оборванный на звуке: запас воспроизведения растёт, провал попадает
//            в сводку за включение (translate-gate: under, jitterS).
// Свой сервер (рабочая копия), настоящий поставщик.
//
// Запуск: node dev-translate-flow.mjs [bin|jitter]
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
const PORT = 3033;
const BASE = `https://localhost:${PORT}`;
const ROOM = 'spec-lesson';
const HERE = import.meta.dirname;
const PHRASE = path.resolve(HERE, '..', 'Montemeet', 'app-spec', 'translate-phrases', 'audio', '16k-live', 'mono-ru.wav');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const mode = process.argv[2] || 'bin';

const child = spawn(process.execPath, ['app/src/Server.js'], {
    cwd: HERE,
    env: {
        ...process.env,
        SERVER_LISTEN_PORT: String(PORT),
        SERVER_HOST_URL: BASE,
        SFU_MIN_PORT: '43300',
        SFU_MAX_PORT: '43350',
        TRANSLATE_URL: 'wss://ap-southeast-1.maas.qwencloudapi.com/api-ws/v1/realtime',
        TRANSLATE_MODEL: 'qwen3.8-livetranslate-flash-realtime',
        TRANSLATE_KEY: process.env.TRANSLATE_QWEN_KEY || '',
        TRANSLATE_ROOMS: ROOM,
    },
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
const args = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio', '--ignore-certificate-errors'];
// у педагога вместо микрофона — запись речи
const teacherBrowser = await puppeteer.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    acceptInsecureCerts: true,
    // запись вместо микрофона: звуковая служба Chrome в песочнице файл не читает — молчит
    args: [...args, `--use-file-for-fake-audio-capture=${PHRASE}`, '--disable-features=AudioServiceSandbox,AudioServiceOutOfProcess'],
});
const pupilBrowser = await puppeteer.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    acceptInsecureCerts: true,
    args,
});
async function open(browser, name, before) {
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.setUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36'
    );
    await page.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE });
    if (before) await page.evaluateOnNewDocument(before);
    await page.goto(`${BASE}/join/${ROOM}?name=${name}&audio=1&video=0&notify=0`, { waitUntil: 'networkidle2', timeout: 45000 });
    await delay(4000);
    return page;
}
const enableAll = (t) =>
    t.evaluate(() => {
        document.getElementById('mmTrBtn').click();
        document.getElementById('mmTrLangTeacher').value = 'ru';
        document.getElementById('mmTrLangStudent').value = 'en';
        const on = document.getElementById('mmTrOn');
        on.checked = true;
        on.dispatchEvent(new Event('change'));
    });

const r = {};
try {
    if (mode === 'bin') {
        // что уходит переводчику: перехватываем emit страницы педагога
        const spy = () => {
            window.__sent = { bin: 0, b64: 0, t: 0 };
            const iv = setInterval(() => {
                try {
                    if (typeof rc === 'undefined' || !rc?.socket || rc.socket.__spy) return;
                    const orig = rc.socket.emit.bind(rc.socket);
                    rc.socket.emit = (ev, d, ...rest) => {
                        if (ev === 'translateAudio') {
                            if (d?.audio instanceof ArrayBuffer) {
                                window.__sent.bin++;
                                const x = new Int16Array(d.audio);
                                let e = 0;
                                for (const v of x) e += (v / 32768) ** 2;
                                window.__sent.maxDb = Math.max(window.__sent.maxDb ?? -120, Math.round(10 * Math.log10(e / x.length + 1e-12)));
                            }
                            else if (typeof d?.audio === 'string') window.__sent.b64++;
                            if (typeof d?.t === 'number') window.__sent.t++;
                        }
                        return orig(ev, d, ...rest);
                    };
                    rc.socket.__spy = true;
                    clearInterval(iv);
                } catch {
                    /* ещё нет */
                }
            }, 50);
        };
        const t = await open(teacherBrowser, 'Teacher', spy);
        const s = await open(pupilBrowser, 'PupilA');
        await s.evaluate(() => {
            window.__texts = [];
            window.__voice = { n: 0, rate: {}, bin: 0, bytes: 0 };
            window.__errs = [];
            rc.socket.on('translateText', (d) => window.__texts.push(d.text));
            // голос перевода: в каком виде приходит (08.12: 16 кГц двоичным, если просили)
            rc.socket.on('translateVoice', (d) => {
                const v = window.__voice;
                v.n++;
                v.rate[d.rate || 'нет'] = (v.rate[d.rate || 'нет'] || 0) + 1;
                if (d.audio instanceof ArrayBuffer) {
                    v.bin++;
                    v.bytes += d.audio.byteLength;
                } else v.bytes += String(d.audio || '').length;
            });
            const orig = console.log;
            console.log = (...a) => {
                if (/не удалось проиграть/.test(a.join(' '))) window.__errs.push(a.join(' '));
                return orig(...a);
            };
        });
        await enableAll(t);
        await delay(25000);
        r.ушлоДвоичным = (await t.evaluate(() => window.__sent)).bin;
        r.ушлоBase64 = (await t.evaluate(() => window.__sent)).b64;
        r.соВременем = (await t.evaluate(() => window.__sent)).t;
        r.громкостьМаксДб = (await t.evaluate(() => window.__sent)).maxDb;
        r.переводСтуденту = (await s.evaluate(() => window.__texts.join(''))).slice(0, 120);
        r.голосСтуденту = await s.evaluate(() => window.__voice);
        r.ошибкиВоспроизведения = await s.evaluate(() => window.__errs);
        r.верно =
            r.ушлоДвоичным > 50 &&
            r.ушлоBase64 === 0 &&
            /[a-z]{3}/i.test(r.переводСтуденту) &&
            r.голосСтуденту.n > 10 &&
            r.голосСтуденту.bin === r.голосСтуденту.n &&
            r.голосСтуденту.rate['16000'] === r.голосСтуденту.n &&
            r.ошибкиВоспроизведения.length === 0;
        if (!r.верно) console.log(log.replace(/\x1b\[[0-9;]*m/g, '').split('\n').filter((l) => /Translate|error|Error/.test(l)).slice(0, 25).join('\n'));
    } else {
        // у педагога — штатная пищалка: настоящий перевод не должен мешаться с поданным
        const t = await open(pupilBrowser, 'Teacher');
        const s = await open(pupilBrowser, 'PupilA', () => {
            window.__diag = [];
            const iv = setInterval(() => {
                if (typeof MontemeetDiag === 'undefined' || MontemeetDiag.__spy) return;
                const orig = MontemeetDiag.report;
                MontemeetDiag.report = (type, data) => {
                    window.__diag.push({ type, ...data });
                    return orig(type, data);
                };
                MontemeetDiag.__spy = true;
                clearInterval(iv);
            }, 50);
        });
        await enableAll(t);
        await delay(5000);
        // голос перевода: тон кусками по 250 мс, пачкой; посреди — стоп на 700 мс, кусок перед ним кончается на звуке
        await s.evaluate(async () => {
            const chunk = () => {
                const n = 6000; // 250 мс при 24 кГц
                const b = new Uint8Array(n * 2);
                const v = new DataView(b.buffer);
                for (let i = 0; i < n; i++) v.setInt16(i * 2, Math.round(Math.sin((2 * Math.PI * 220 * i) / 24000) * 12000), true);
                let s = '';
                for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
                return btoa(s);
            };
            const feed = () => rc.socket.listeners('translateVoice').forEach((f) => f({ from: 'Teacher', audio: chunk() }));
            const wait = (ms) => new Promise((res) => setTimeout(res, ms));
            for (let k = 0; k < 6; k++) {
                feed();
                await wait(40);
            }
            await wait(2200); // пачка (1,5 с) доиграла, следующей нет — обрыв на звуке
            for (let k = 0; k < 6; k++) {
                feed();
                await wait(40);
            }
            await wait(2500);
        });
        await t.evaluate(() => {
            const on = document.getElementById('mmTrOn');
            on.checked = false;
            on.dispatchEvent(new Event('change'));
        });
        await delay(3000);
        const sum = (await s.evaluate(() => window.__diag)).find((d) => d.type === 'translate-gate' && d.summary);
        r.сводка = sum || null;
        r.верно = !!sum && sum.under >= 1 && sum.jitterS >= 0.3;
    }
} finally {
    console.log(mode, JSON.stringify(r, null, 1));
    await teacherBrowser.close();
    await pupilBrowser.close();
    child.kill('SIGTERM');
}
process.exit(r.верно ? 0 : 1);
