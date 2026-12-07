// Montemeet dev: голоса перевода, свои слова и язык панели (Иван, 07.12).
//
//   gender  — своего голоса нет: у педагога выбран голос по его полу из справочника (в реестре 'm' — мужской),
//             у студента — женский; старый общий ключ памяти «как говорящий» больше ничего не ломает;
//   clone   — записанный голос есть: выбран он;
//   student — педагог выбрал студенту мужской голос: устройство студента запомнило, студент вошёл снова —
//             сервер взял голос с его устройства, и панель педагога его показывает;
//   each    — голос каждому студенту в списке участников: у Б мужской, у А остался женский; устройство Б запомнило;
//   mine    — «что услышал переводчик» — своей полоской над субтитрами собеседника, субтитры не сдвигаются;
//   labels  — подписи панели на языке интерфейса (uk, en), названия языков — тоже.
// Снимки — в OUT.
//
// Запуск: OUT=/папка node dev-translate-voices.mjs [gender|clone|student|each|mine|labels]
import fs from 'node:fs';
import os from 'node:os';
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
const PORT = 3027;
const BASE = `https://localhost:${PORT}`;
const ROOM = 'spec-lesson';
const OUT = process.env.OUT || os.tmpdir();
const HERE = import.meta.dirname;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
const MODEL = 'qwen3.8-livetranslate-flash-realtime';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// реестр — копия рабочего с полом педагога и, если нужно, записанным голосом
function registry({ clone }) {
    const reg = JSON.parse(fs.readFileSync(path.join(HERE, 'montemeet-profiles.json'), 'utf-8'));
    reg.presenterVoice = { [ROOM]: 'm' };
    reg.presenterVoiceId = clone ? { [ROOM]: { id: 'stand-voice', model: MODEL } } : {};
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mm-voices-')), 'profiles.json');
    fs.writeFileSync(file, JSON.stringify(reg));
    return file;
}

async function startServer(opts = {}) {
    const env = {
        ...process.env,
        SERVER_LISTEN_PORT: String(PORT),
        SERVER_HOST_URL: BASE,
        SFU_MIN_PORT: '42700',
        SFU_MAX_PORT: '42750',
        TRANSLATE_URL: 'wss://ap-southeast-1.maas.qwencloudapi.com/api-ws/v1/realtime',
        TRANSLATE_MODEL: MODEL,
        TRANSLATE_KEY: process.env.TRANSLATE_QWEN_KEY || 'stand',
        TRANSLATE_ROOMS: ROOM,
        MONTEMEET_PROFILES_PATH: registry(opts),
    };
    const child = spawn(process.execPath, ['app/src/Server.js'], { cwd: HERE, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    for (let i = 0; i < 60; i++) {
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
async function open(name, { ctx, lang = 'ru', before } = {}) {
    const context = ctx || (await browser.createBrowserContext());
    const page = await context.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.setUserAgent(UA);
    await page.setCookie({ name: 'mm_sso_tried', value: '1', url: BASE }, { name: 'mm_lang', value: lang, url: BASE });
    if (before) await page.evaluateOnNewDocument(before);
    await page.goto(`${BASE}/join/${ROOM}?name=${encodeURIComponent(name)}&audio=1&video=1&notify=0`, {
        waitUntil: 'networkidle2',
        timeout: 45000,
    });
    await page.waitForFunction(() => document.getElementById('mmTrBtn') && !document.getElementById('mmTrBtn').hidden, {
        timeout: 20000,
    });
    await delay(1500);
    return { page, context };
}
const pressed = (p, side) =>
    p.evaluate(
        (side) => document.querySelector(`#mmTrVoice${side} [aria-pressed="true"]`)?.dataset.v || 'ничего',
        side
    );

const results = {};
const mode = process.argv[2] || 'gender';
let server;
try {
    if (mode === 'gender' || mode === 'clone') {
        server = await startServer({ clone: mode === 'clone' });
        // прежний общий ключ «как говорящий» — у Ивана из-за него у студента не было выбрано ничего
        const { page } = await open('Teacher', { before: () => localStorage.setItem('mmTranslateVoice', 'clone') });
        results.педагог = await pressed(page, 'Teacher');
        results.студент = await pressed(page, 'Student');
        results.кнопкаСвоегоГолоса = await page.evaluate(
            () => !document.querySelector('#mmTrVoiceTeacher [data-v="clone"]').hidden
        );
        results.верно =
            results.студент === 'female' && (mode === 'clone' ? results.педагог === 'clone' : results.педагог === 'male');
        await page.evaluate(() => document.getElementById('mmTrBtn').click());
        await delay(400);
        await page.screenshot({ path: path.join(OUT, `voices-${mode}.png`) });
    } else if (mode === 'student') {
        server = await startServer({});
        const t = await open('Teacher');
        const s = await open('PupilA');
        await t.page.evaluate(() => {
            document.getElementById('mmTrBtn').click();
            document.querySelector('#mmTrVoiceStudent [data-v="male"]').click();
        });
        await delay(1500);
        results.устройствоСтудентаЗапомнило = await s.page.evaluate(() => localStorage.getItem('mmTranslateMyVoice'));
        // урок кончился: оба вышли, комната опустела — сервер всё забыл
        await s.page.close();
        await t.page.close();
        await delay(2500);
        // следующий урок: педагог входит (без студента у него женский), студент — с того же устройства
        const t2 = await open('Teacher');
        results.доВходаСтудента = await pressed(t2.page, 'Student');
        const again = await open('PupilA', { ctx: s.context });
        await delay(2000);
        t.page = t2.page;
        results.панельПедагогаПоказывает = await pressed(t.page, 'Student');
        results.журнал = /голос студента с его устройства[\s\S]{0,300}male/.test(server.log());
        results.верно =
            results.устройствоСтудентаЗапомнило === 'male' &&
            results.доВходаСтудента === 'female' &&
            results.панельПедагогаПоказывает === 'male' &&
            results.журнал;
        await t.page.screenshot({ path: path.join(OUT, 'voices-student.png') });
        await again.page.close();
    } else if (mode === 'each') {
        server = await startServer({});
        const t = await open('Teacher');
        const a = await open('PupilA');
        const b = await open('PupilB');
        await t.page.evaluate(() => document.getElementById('participantsButton')?.click());
        await delay(1500);
        const chips = () =>
            t.page.evaluate(() =>
                Object.fromEntries(
                    [...document.querySelectorAll('#participantsList > li')]
                        .filter((li) => li.querySelector('.mmTrVoiceChip'))
                        .map((li) => [li.innerText.split('\n')[0].trim(), li.querySelector('.mmTrVoiceChip').dataset.v])
                )
            );
        results.доВыбора = await chips();
        await t.page.evaluate(() => {
            const li = [...document.querySelectorAll('#participantsList > li')].find((x) => /PupilB/.test(x.innerText));
            li.querySelector('.mmTrVoiceChip').click();
        });
        await delay(1500);
        results.послеВыбора = await chips();
        results.устройствоБ = await b.page.evaluate(() => localStorage.getItem('mmTranslateMyVoice'));
        results.устройствоА = await a.page.evaluate(() => localStorage.getItem('mmTranslateMyVoice'));
        results.журнал = /голос студенту[\s\S]{0,200}PupilB[\s\S]{0,100}male/.test(server.log());
        await t.page.screenshot({ path: path.join(OUT, 'voices-each.png') });
        const vals = (o) => Object.entries(o).map(([k, v]) => (/PupilB/.test(k) ? 'B' : 'A') + ':' + v).sort().join(' ');
        results.верно =
            vals(results.доВыбора) === 'A:female B:female' &&
            vals(results.послеВыбора) === 'A:female B:male' &&
            results.устройствоБ === 'male' &&
            results.устройствоА === null &&
            results.журнал;
    } else if (mode === 'mine') {
        server = await startServer({});
        const { page } = await open('Teacher');
        const feed = (d) =>
            page.evaluate((d) => {
                for (const f of rc.socket.listeners('translateText')) f(d);
            }, d);
        await feed({ from: 'PupilA', kind: 'translated', text: 'Hello! I practised the scales every day this week.' });
        await delay(500);
        const box = () =>
            page.evaluate(() => {
                const r = document.querySelector('#mmTrSubs .mmTrSubsBox').getBoundingClientRect();
                const m = document.querySelector('#mmTrSubs .mmTrMine');
                return { top: Math.round(r.top), mine: getComputedStyle(m).opacity, mineText: m.innerText.replace(/\s+/g, ' ') };
            });
        const before = await box();
        await feed({ from: 'Teacher', kind: 'heard', text: 'Отлично, тогда сыграем гамму до мажор в две октавы.' });
        await delay(400);
        const after = await box();
        await page.screenshot({ path: path.join(OUT, 'voices-mine.png') });
        results.своиСловаВидны = after.mine === '1' && /до мажор/.test(after.mineText);
        results.субтитрыНеСдвинулись = before.top === after.top;
        await page.evaluate(() => {
            document.getElementById('mmTrBtn').click();
            document.getElementById('mmTrMineOn').click();
        });
        await feed({ from: 'Teacher', kind: 'heard', text: 'Ещё раз.' });
        await delay(400);
        results.выключилиНеВидны = (await box()).mine === '0';
        results.верно = results.своиСловаВидны && results.субтитрыНеСдвинулись && results.выключилиНеВидны;
    } else if (mode === 'labels') {
        server = await startServer({});
        const out = {};
        for (const lang of ['uk', 'en', 'ru']) {
            const { page, context } = await open('Teacher', { lang });
            await page.evaluate(() => document.getElementById('mmTrBtn').click());
            await delay(700);
            out[lang] = await page.evaluate(() => {
                const p = document.getElementById('mmTrPanel');
                const t = (sel) => p.querySelector(sel)?.textContent?.trim();
                return {
                    title: t('h4'),
                    whom: t('#mmTrWhomRow > span'),
                    people: t('#mmTrPeopleBtn'),
                    subs: p.querySelector('label[for="mmTrSubsOn"]')?.textContent,
                    mine: p.querySelector('label[for="mmTrMineOn"]')?.textContent,
                    teacherLang: p.querySelector('#mmTrLangTeacher').selectedOptions[0]?.textContent,
                };
            });
            await page.screenshot({ path: path.join(OUT, `voices-labels-${lang}.png`) });
            await context.close();
        }
        results.панель = out;
        results.верно =
            out.uk.title === 'Переклад голосом' &&
            out.uk.mine === 'Мої слова' &&
            out.uk.teacherLang === 'російська' &&
            out.en.title === 'Voice translation' &&
            out.en.subs === 'Subtitles' &&
            out.en.teacherLang === 'Russian' &&
            out.ru.title === 'Перевод голосом' &&
            out.ru.teacherLang === 'русский';
    }
} finally {
    console.log(mode, JSON.stringify(results, null, 1));
    await browser.close();
    server?.child.kill('SIGTERM');
}
process.exit(results.верно ? 0 : 1);
