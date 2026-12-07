// Montemeet dev: лимит сессии в браузере (решение Ивана 07.12; app/src/MontemeetSessionLimit.js,
// public/js/MontemeetSession.js).
//
// Свой сервер (рабочая копия) с короткими пределами вместо часа и 12 часов и настоящие страницы урока:
//   stay  — один в комнате: вопрос «Остаться?», нажали «Остаться» — остаётся;
//   leave — один в комнате, не ответил: причина на экране и выход со страницы урока;
//   total — двое, сессия «12 часов»: предупреждение обоим, потом выход обоим;
//   hung  — участник, который команду выхода не исполняет (сырое соединение): сервер отключает его сам.
// Снимки — в OUT.
//
// Запуск: OUT=/папка node dev-session-limit.mjs [stay|leave|total|hung]
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { WebSocket } from 'ws';

process.env.DOTENV_CONFIG_QUIET = 'true';
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const PORT = 3019;
const BASE = `https://localhost:${PORT}`;
const ROOM = 'spec-lesson';
const OUT = process.env.OUT || '/tmp';
const HERE = import.meta.dirname;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer(limits) {
    const env = {
        ...process.env,
        SERVER_LISTEN_PORT: String(PORT),
        SERVER_HOST_URL: BASE,
        SFU_MIN_PORT: '41900',
        SFU_MAX_PORT: '41950',
        MONTEMEET_LIMIT_SCAN_MS: '1000',
        MONTEMEET_LIMIT_FORCE_SEC: '3',
        ...limits,
    };
    const child = spawn(process.execPath, ['app/src/Server.js'], { cwd: HERE, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const started = Date.now();
    while (Date.now() - started < 30000) {
        try {
            if ((await fetch(`${BASE}/config`)).ok) return { child, log: () => out };
        } catch {
            /* ещё не поднялся */
        }
        await delay(500);
    }
    child.kill('SIGKILL');
    throw new Error('сервер не поднялся: ' + out.slice(-400));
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
    await page.setUserAgent(UA); // «HeadlessChrome» mediasoup-client не узнаёт
    await page.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE }); // тихой пробе здесь некуда уходить
    await page.goto(`${BASE}/join/${ROOM}?name=${encodeURIComponent(name)}&audio=0&video=1&notify=0`, {
        waitUntil: 'networkidle2',
        timeout: 45000,
    });
    return page;
}
const swal = (p) => p.evaluate(() => document.querySelector('.swal2-popup')?.innerText?.replace(/\s+/g, ' ').trim() || '');
const inRoom = (p) => p.evaluate(() => /\/join\//.test(location.pathname) && !!document.getElementById('bottomButtons'));
const results = {};
const mode = process.argv[2] || 'stay';
let server;
try {
    if (mode === 'stay' || mode === 'leave') {
        server = await startServer({ MONTEMEET_ALONE_MIN: '0.2', MONTEMEET_ALONE_GRACE_SEC: '12' });
        const a = await open('Teacher');
        let text = '';
        for (let i = 0; i < 30 && !/кімнаті|комнате|room/i.test(text); i++) {
            await delay(1000);
            text = await swal(a);
        }
        results.вопрос = text;
        await a.screenshot({ path: path.join(OUT, `limit-${mode}-ask.png`) });
        if (mode === 'stay') {
            await a.evaluate(() => document.querySelector('.swal2-confirm')?.click());
            await delay(15000);
            results.остался = await inRoom(a);
            results.журнал = /остаётся в комнате один/.test(server.log());
        } else {
            let why = '';
            for (let i = 0; i < 20 && !/завершено|завершён|ended/i.test(why); i++) {
                await delay(1000);
                why = await swal(a);
            }
            results.причина = why;
            await a.screenshot({ path: path.join(OUT, 'limit-leave-why.png') });
            await delay(9000);
            results.вышел = !(await inRoom(a));
        }
    } else if (mode === 'total') {
        server = await startServer({ MONTEMEET_SESSION_MAX_MIN: '0.6', MONTEMEET_SESSION_WARN_MIN: '0.3' });
        const a = await open('Teacher');
        const b = await open('PupilA');
        let warn = '';
        for (let i = 0; i < 40 && !/12/.test(warn); i++) {
            await delay(1000);
            warn = await swal(b);
        }
        results.предупреждение = warn;
        await b.screenshot({ path: path.join(OUT, 'limit-total-warn.png') });
        // предел 36 с от начала сессии, причина на экране до 8 с, потом уход со страницы
        let bothOut = false;
        for (let i = 0; i < 45 && !bothOut; i++) {
            await delay(1000);
            if (i === 20) results.наЭкране = await swal(a);
            bothOut = !(await inRoom(a)) && !(await inRoom(b));
        }
        results.вышлиОба = bothOut;
        results.журнал = /сессия комнаты дольше предела/.test(server.log());
    } else if (mode === 'hung') {
        server = await startServer({ MONTEMEET_ALONE_MIN: '0.1', MONTEMEET_ALONE_GRACE_SEC: '4' });
        // сырое соединение: входит и молчит — ни на вопрос, ни на команду выхода не отвечает
        const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/socket.io/?EIO=4&transport=websocket', {
            rejectUnauthorized: false,
        });
        let sid = '';
        let closed = false;
        const got = [];
        ws.on('close', () => (closed = true));
        ws.on('message', (buf) => {
            const s = buf.toString();
            if (s === '2') return ws.send('3');
            if (s.startsWith('0')) return ws.send('40');
            if (s.startsWith('40')) {
                sid = JSON.parse(s.slice(2)).sid;
                ws.send('420' + JSON.stringify(['createRoom', { room_id: ROOM }]));
                ws.send(
                    '421' +
                        JSON.stringify([
                            'join',
                            { room_id: ROOM, peer_info: { peer_name: 'Hung', peer_id: sid, peer_uuid: 'hung-1', peer_audio: false, peer_video: false } },
                        ])
                );
                return;
            }
            const ev = s.match(/^42(\[.*)$/s);
            if (ev) got.push(JSON.parse(ev[1])[0]);
        });
        for (let i = 0; i < 40 && !closed; i++) await delay(1000);
        results.спросили = got.includes('mmSessionCheck');
        results.командаВыхода = got.includes('cmd');
        results.отключён = closed;
        results.журнал = /не вышел сам — отключаю/.test(server.log());
    }
} finally {
    console.log(JSON.stringify(results, null, 1));
    await browser.close();
    server?.child.kill('SIGTERM');
}
