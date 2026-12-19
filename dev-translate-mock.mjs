// Montemeet dev: заглушка поставщика синхронного перевода — без ключа и без денег
// (записка десктопа 20.12, В-13).
//
// Зачем. Кнопка 文A, панель перевода и субтитры появляются, только если сервер
// встреч настроен на перевод; стенды перевода ходили к настоящему поставщику.
// Заглушка — локальный WebSocket-сервер, который говорит на тех же диалектах:
//   qwen   — то, на чём говорит сервер встреч (app/src/MontemeetTranslate.js):
//            session.update / input_audio_buffer.append (16 кГц) / session.finish;
//            в ответ session.created / session.updated, начало и конец речи,
//            «что услышали» (conversation.item.input_audio_transcription.*),
//            перевод текстом (response.audio_transcript.delta, а в сессии «только
//            текст» — response.text.delta) и голосом (response.audio.delta, 24 кГц);
//   openai — зонд dev-translate.mjs openai: session.input_audio_buffer.append
//            (24 кГц), session.input_transcript / output_transcript /
//            output_audio .delta, session.close.
// Диалект — по первому сообщению.
//
// Как «переводит». Фразы режет по уровню звука: громче −45 dBFS — речь, тишина
// 0,7 с — конец фразы. «Услышанное» пишется НЕ письменностью языка слушателя (иначе
// сервер решит, что говорящий перешёл на язык слушателя, и промолчит), перевод —
// письменностью слушателя: «mock phrase 3» → «заглушка перевода, фраза 3». Голос
// перевода (MOCK_VOICE): echo — сама фраза, пересэмплированная в 24 кГц (по
// умолчанию: слышно, что перевод пришёл и когда), tone — короткий тон, silence —
// тишина нужной длины.
//
// Запуск:
//   node dev-translate-mock.mjs                 # ws://127.0.0.1:3399
//   MOCK_PORT=3400 MOCK_VOICE=tone node dev-translate-mock.mjs
// Сервер встреч с заглушкой:
//   TRANSLATE_URL=ws://127.0.0.1:3399/realtime TRANSLATE_KEY=mock TRANSLATE_ROOMS='*' node app/src/Server.js
// Стенд перевода с заглушкой (поднимает её сам): MM_TRANSLATE_MOCK=1 node dev-translate-room.mjs
// Как модуль: import { startMock } from './dev-translate-mock.mjs' → { url, close(), stats }.
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const SPEECH_DB = -45;
const END_SILENCE_MS = 700;
const MIN_PHRASE_MS = 300;

const dbOf = (pcm) => {
    let sum = 0;
    const n = Math.floor(pcm.length / 2);
    for (let i = 0; i < n; i++) {
        const v = pcm.readInt16LE(i * 2) / 32768;
        sum += v * v;
    }
    return n ? 10 * Math.log10(sum / n + 1e-12) : -120;
};

// линейная пересэмплировка PCM16 моно
function resample(pcm, from, to) {
    if (from === to) return pcm;
    const n = Math.floor(pcm.length / 2);
    const m = Math.floor((n * to) / from);
    const out = Buffer.alloc(m * 2);
    for (let j = 0; j < m; j++) {
        const x = (j * from) / to;
        const i = Math.floor(x);
        const f = x - i;
        const a = pcm.readInt16LE(Math.min(i, n - 1) * 2);
        const b = pcm.readInt16LE(Math.min(i + 1, n - 1) * 2);
        out.writeInt16LE(Math.round(a + (b - a) * f), j * 2);
    }
    return out;
}

function tone(ms, rate) {
    const n = Math.floor((rate * ms) / 1000);
    const out = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) out.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 6000), i * 2);
    return out;
}

const CYR = new Set(['ru', 'uk', 'be', 'bg', 'sr', 'kk']);
const scriptOf = (lang) => (CYR.has(lang) ? 'cyr' : lang === 'zh' || lang === 'ja' || lang === 'ko' ? 'cjk' : 'lat');
// «услышали» — письменностью, отличной от языка слушателя; не короче 8 букв (majorityScript)
const heardText = (target, n) => (scriptOf(target) === 'lat' ? `заглушка, фраза ${n}` : `mock phrase ${n}`);
const translatedText = (target, n) =>
    scriptOf(target) === 'cyr' ? `заглушка перевода, фраза ${n}` : scriptOf(target) === 'cjk' ? `模拟翻译 第${n}句` : `mock translation, phrase ${n}`;

export function startMock({ port = Number(process.env.MOCK_PORT) || 3399, voice = process.env.MOCK_VOICE || 'echo', log = console.log } = {}) {
    const stats = { sessions: 0, phrases: 0, dialects: {} };
    const server = http.createServer((req, res) => {
        res.writeHead(426, { 'content-type': 'text/plain' });
        res.end('заглушка перевода: нужен WebSocket\n');
    });
    const wss = new WebSocketServer({ server });

    wss.on('connection', (ws, req) => {
        stats.sessions++;
        const st = { dialect: null, target: 'en', textOnly: false, voice: 'female', rate: 16000, n: 0 };
        let phrase = []; // куски речи текущей фразы
        let speaking = false;
        let speechMs = 0;
        let quietMs = 0;
        const send = (o) => ws.readyState === 1 && ws.send(JSON.stringify(o));

        send({ type: 'session.created', session: { id: 'mock-' + stats.sessions } });

        function finishPhrase() {
            const pcm = Buffer.concat(phrase);
            phrase = [];
            speaking = false;
            if (speechMs < MIN_PHRASE_MS) return;
            const n = ++st.n;
            stats.phrases++;
            const heard = heardText(st.target, n);
            const said = translatedText(st.target, n);
            const outRate = 24000;
            const out =
                voice === 'tone' ? tone(400, outRate) : voice === 'silence' ? Buffer.alloc(Math.floor((outRate * speechMs) / 1000) * 2) : resample(pcm, st.rate, outRate);
            const chunk = (outRate * 2) / 10; // 100 мс
            if (st.dialect === 'openai') {
                send({ type: 'session.input_transcript.delta', delta: heard });
                for (const w of said.split(' ')) send({ type: 'session.output_transcript.delta', delta: w + ' ' });
                for (let o = 0; o < out.length; o += chunk) send({ type: 'session.output_audio.delta', delta: out.subarray(o, o + chunk).toString('base64') });
            } else {
                send({ type: 'input_audio_buffer.speech_stopped' });
                send({ type: 'conversation.item.input_audio_transcription.completed', transcript: heard });
                const textEv = st.textOnly ? 'response.text.delta' : 'response.audio_transcript.delta';
                for (const w of said.split(' ')) send({ type: textEv, delta: w + ' ' });
                if (!st.textOnly) {
                    for (let o = 0; o < out.length; o += chunk) send({ type: 'response.audio.delta', delta: out.subarray(o, o + chunk).toString('base64') });
                }
                send({ type: 'response.done', response: { usage: { input_tokens: 0, output_tokens: 0 } } });
            }
            log(`[мок] ${st.dialect} → ${st.target}: фраза ${n}, ${(speechMs / 1000).toFixed(1)} с${st.textOnly ? ', только текст' : ''}`);
            speechMs = 0;
        }

        function audio(b64) {
            const pcm = Buffer.from(String(b64 || ''), 'base64');
            if (!pcm.length) return;
            const ms = (pcm.length / 2 / st.rate) * 1000;
            const loud = dbOf(pcm) > SPEECH_DB;
            if (loud) {
                if (!speaking) {
                    speaking = true;
                    if (st.dialect !== 'openai') {
                        send({ type: 'input_audio_buffer.speech_started' });
                        // первые «распознанные» слова — сервер по ним знает, что речь есть
                        send({ type: 'conversation.item.input_audio_transcription.delta', delta: heardText(st.target, st.n + 1).split(' ')[0] + ' ' });
                    }
                }
                quietMs = 0;
                speechMs += ms;
                phrase.push(pcm);
            } else if (speaking) {
                phrase.push(pcm);
                quietMs += ms;
                if (quietMs >= END_SILENCE_MS) finishPhrase();
            }
        }

        ws.on('message', (buf) => {
            let m;
            try {
                m = JSON.parse(buf.toString());
            } catch {
                return;
            }
            if (!st.dialect) {
                st.dialect = String(m.type || '').startsWith('session.input_audio') || m.session?.audio?.output?.language ? 'openai' : 'qwen';
                if (/translations/.test(req.url || '')) st.dialect = 'openai';
                stats.dialects[st.dialect] = (stats.dialects[st.dialect] || 0) + 1;
                st.rate = st.dialect === 'openai' ? 24000 : 16000;
            }
            switch (m.type) {
                case 'session.update': {
                    const s = m.session || {};
                    st.target = s.translation?.language || s.audio?.output?.language || st.target;
                    st.textOnly = Array.isArray(s.output_modalities) && !s.output_modalities.includes('audio');
                    st.voice = s.audio?.output?.voice || s.voice || st.voice;
                    // настройку подтверждаем; голос — какой просили (сервер сверяет готовый голос)
                    send({ type: 'session.updated', session: { ...s, audio: { ...(s.audio || {}), output: { ...(s.audio?.output || {}), voice: st.voice } } } });
                    break;
                }
                case 'input_audio_buffer.append':
                case 'session.input_audio_buffer.append':
                    audio(m.audio);
                    break;
                case 'session.finish':
                case 'session.close':
                    if (speaking) finishPhrase();
                    send({ type: st.dialect === 'openai' ? 'session.closed' : 'session.finished' });
                    setTimeout(() => ws.close(), 50);
                    break;
                default:
                    break;
            }
        });
        ws.on('close', () => {
            if (speaking && phrase.length) phrase = [];
        });
    });

    return new Promise((resolve) => {
        server.listen(port, '127.0.0.1', () =>
            resolve({
                url: `ws://127.0.0.1:${port}/realtime`,
                stats,
                close: () => new Promise((r) => {
                    for (const c of wss.clients) c.terminate();
                    wss.close();
                    server.close(() => r());
                }),
            })
        );
    });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const m = await startMock();
    console.log(`заглушка перевода: ${m.url} (голос: ${process.env.MOCK_VOICE || 'echo'}) — Ctrl+C, чтобы остановить`);
}
