'use strict';

// Montemeet: журнал событий комнат.
//
// Жалобу «меня не было слышно» по прежним логам разобрать было нельзя: сервер на
// рабочем уровне не пишет ни входов, ни того, кто что передаёт. На уроке Олены
// Ступак (06.09.2026) это стоило целого вечера догадок по логам nginx — и ответа
// так и не дало (Иван, 2026-09-11). Здесь ровно то, чего не хватило, по нашим
// комнатам: кто вошёл, с какого устройства и в какой роли; когда включил и
// выключил микрофон и камеру; кто чей поток получает и в каком качестве; обрывы,
// зал ожидания, «завершить для всех»; и что сообщило о себе само устройство
// (public/js/MontemeetDiag.js). Раз в 30 секунд — сводка звука по комнате: кто
// сколько говорил, насколько громко и с каким битрейтом шёл поток.
//
// Как и журнал сессий, в стоковые обработчики не вмешивается: состояние снимается
// опросом того, что сервер и так держит (участники, их транспорты, продюсеры,
// консьюмеры), а события сокета — собственными слушателями рядом со стоковыми.
//
// Файлы — по дню (NDJSON), старше 30 дней удаляются сами: чтение одного урока не
// тянет месяц записей, а на сервере не нужно настраивать ротацию.

const fs = require('fs');
const path = require('path');
const profiles = require('./MontemeetProfiles');
const turn = require('./MontemeetTurn');
const account = require('./MontemeetAccount');

const DIR =
    process.env.MONTEMEET_EVENTS_DIR ||
    (process.env.MONTEMEET_JOURNAL_FILE
        ? path.join(path.dirname(process.env.MONTEMEET_JOURNAL_FILE), 'events')
        : path.join(__dirname, '../../montemeet-events'));
const KEEP_DAYS = 30;
const POLL_MS = 2000;
const AUDIO_EVERY_MS = 30000;
const JOIN_SETTLE_MS = 1500; // стоковый вход асинхронный — даём ему закончить
const POOR_SCORE = 3; // оценка качества mediasoup 0..10: ниже — поток рвётся
const OK_SCORE = 7;
const DIAG_PER_MINUTE = 60;
// Сколько ждём, пока транспорт, который клиент начал соединять, так и не
// соединился, прежде чем записать сбой. У ICE-lite mediasoup нет состояния
// failed: несоединившийся транспорт просто остаётся в new. На проде путь от
// входа до соединения — медиана 1,6 с, 90 % укладываются в 6,5 с, и это вместе
// с загрузкой медиа; единственный вход по TCP соединился за 0,3 с (журнал
// 11–15.09). 20 с — втрое больше медленного случая и меньше 35 с, после
// которых сервер сам закрывает потерявшийся транспорт (iceConsentTimeout)
// (Иван, 2026-09-17)
const ICE_FAILED_MS = 20000;

const MEDIA = { audioType: 'mic', videoType: 'cam', screenType: 'screen', audioTab: 'pcsound' };

// Сколько опросов подряд поток должен молчать, прежде чем мы скажем об этом
// хозяину. Опрос раз в две секунды, значит три опроса — шесть секунд. Меньше
// нельзя: случайная просадка передёрнет исправный микрофон посреди фразы.
const SILENT_POLLS = 3;
const SILENT_KBPS = 1; // ниже этого поток считаем молчащим
let ioRef = null;
// звук компьютера веб шлёт типом `audioType`, как микрофон, — различаем по `appData.pcsound` (12.10)
const mediaOf = (p) => (p.appData?.pcsound ? 'pcsound' : MEDIA[p.appData?.mediaType] || p.kind);

// Когда клиент начал соединять транспорт (connectTransport): transportId -> { at, sid }.
// Отсчёт сбоя идёт от этой минуты, а не от создания: принимающий транспорт
// создаётся при входе, но соединяется, только когда есть что принимать, и у
// педагога, который ждёт класс в одиночестве, простаивает сколько угодно.
const connecting = new Map();

let roomList = null;
let logger = console;
const rooms = new Map(); // roomId -> состояние, которое мы видели в прошлый опрос

// ---------- запись ----------

let stream = null;
let streamDay = null;

function dayOf(ms) {
    return new Date(ms).toLocaleDateString('sv'); // YYYY-MM-DD по времени сервера
}

// at — когда событие случилось, если записываем его позже (вход пишется, когда
// сток его закончил, а время у него — момент входа)
function write(roomId, rec, at) {
    try {
        const now = at || Date.now();
        const day = dayOf(Date.now());
        if (day !== streamDay) {
            if (stream) stream.end();
            stream = fs.createWriteStream(path.join(DIR, `${day}.ndjson`), { flags: 'a' });
            stream.on('error', (err) => logger.error('Montemeet events write failed', err.message));
            streamDay = day;
        }
        // время и комната — всегда серверные: повторное присваивание оставляет
        // ключи первыми в строке, но значения берёт наши, что бы ни пришло в rec
        const own = { t: new Date(now).toISOString(), room: roomId };
        stream.write(JSON.stringify(Object.assign({}, own, rec, own)) + '\n');
    } catch (err) {
        logger.error('Montemeet events write failed', err.message);
    }
}

function prune() {
    try {
        const oldest = dayOf(Date.now() - KEEP_DAYS * 86400000);
        for (const name of fs.readdirSync(DIR)) {
            const m = /^(\d{4}-\d{2}-\d{2})\.ndjson$/.exec(name);
            if (m && m[1] < oldest) fs.rmSync(path.join(DIR, name), { force: true });
        }
    } catch (err) {
        logger.error('Montemeet events prune failed', err.message);
    }
}

// ---------- мелочи ----------

// адрес без последнего октета: сменил ли человек сеть (Wi-Fi → мобильный),
// видно и так, а точный адрес журналу ни к чему
function maskIp(ip) {
    const s = String(ip || '').replace(/^::ffff:/, '');
    if (/^\d+\.\d+\.\d+\.\d+$/.test(s)) return s.replace(/\.\d+$/, '.x');
    if (s.includes(':')) return s.split(':').slice(0, 4).join(':') + '::';
    return s || null;
}

function short(id) {
    return id ? String(id).slice(0, 6) : null;
}

function peerName(peer) {
    return peer?.peer_name || peer?.peer_info?.peer_name || '?';
}

function socketIp(socket) {
    const fwd = socket.handshake?.headers?.['x-forwarded-for'];
    // Последний адрес — его дописал наш nginx; первый клиент может подставить сам (09.10).
    const last = fwd
        ? String(fwd)
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean)
              .pop()
        : '';
    return last || socket.handshake?.address;
}

function bestScore(scores) {
    // у продюсера — по оценке на каждую кодировку (simulcast), берём лучшую
    if (!Array.isArray(scores) || !scores.length) return null;
    return Math.max(...scores.map((s) => s.score));
}

function managed(roomId) {
    try {
        return !!roomId && profiles.isManagedRoom(roomId);
    } catch (e) {
        return false;
    }
}

// ---------- сокет: то, чего в состоянии сервера не видно ----------

// действия, на которые у стока есть право только у ведущего: чужие он молча
// отбрасывает — и журналу незачем их записывать
function teacherOf(socket) {
    const peer = roomList.get(socket.room_id)?.peers?.get(socket.id);
    return peer?.peer_info?.peer_presenter ? peer : null;
}

function attachSocket(socket) {
    socket.on('join', (data) => {
        socket._mmLeft = false;
        const at = Date.now();
        setTimeout(() => logJoin(socket, data, at), JOIN_SETTLE_MS);
    });

    socket.on('exitRoom', () => logLeave(socket, 'exit'));
    socket.on('disconnect', (reason) => logLeave(socket, reason));

    socket.on('connectTransport', (data) => {
        const id = data?.transport_id;
        if (typeof id !== 'string' || id.length > 64 || connecting.has(id)) return;
        connecting.set(id, { at: Date.now(), sid: socket.id });
    });
    socket.on('disconnect', () => {
        for (const [id, c] of connecting) if (c.sid === socket.id) connecting.delete(id);
    });

    socket.on('cmd', (data) => {
        if (data?.type !== 'ejectAll' || !managed(socket.room_id)) return;
        const teacher = teacherOf(socket);
        if (teacher) write(socket.room_id, { ev: 'end-for-all', peer: peerName(teacher) });
    });

    socket.on('peerAction', (data) => {
        if (!data?.action || !managed(socket.room_id)) return;
        const teacher = teacherOf(socket);
        if (!teacher) return;
        const target = roomList.get(socket.room_id)?.peers?.get(data.peer_id);
        write(socket.room_id, {
            ev: 'peer-action',
            action: String(data.action).slice(0, 20),
            peer: peerName(teacher),
            to: target ? peerName(target) : String(data.to_peer_name || '?').slice(0, 60),
        });
    });

    socket.on('roomLobby', (data) => {
        if (!managed(socket.room_id)) return;
        const status = String(data?.lobby_status || '');
        if (status !== 'accept' && status !== 'reject') return;
        const teacher = teacherOf(socket);
        if (!teacher) return;
        const room = roomList.get(socket.room_id);
        const ids = Array.isArray(data.peers_id) ? data.peers_id : [data.peer_id];
        write(socket.room_id, {
            ev: status === 'accept' ? 'lobby-accept' : 'lobby-reject',
            peer: peerName(teacher),
            to: ids.map((id) => peerName(room?.peers?.get(id))).slice(0, 20),
        });
    });

    // что сообщает о себе само устройство (MontemeetDiag): только известные виды
    // и только простые значения — журнал не должен становиться чужим блокнотом
    let budget = DIAG_PER_MINUTE;
    const refill = setInterval(() => (budget = DIAG_PER_MINUTE), 60000);
    if (refill.unref) refill.unref();
    socket.on('disconnect', () => clearInterval(refill));
    socket.on('mmDiag', (data) => {
        if (!managed(socket.room_id) || budget <= 0) return;
        budget--;
        const rec = sanitizeDiag(data);
        if (!rec) return;
        const peer = roomList.get(socket.room_id)?.peers?.get(socket.id);
        const own = { ev: 'device', peer: peerName(peer) };
        write(socket.room_id, Object.assign({}, own, rec, own));
    });
}

const DIAG_TYPES = new Set([
    'info', // как устройство себя определило
    'gum-error', // браузер не дал микрофон/камеру
    'gum-fallback', // занятое устройство подменили свободным
    'track', // система заглушила или отпустила захват (iOS при уходе в фон)
    'visibility', // вкладка скрыта / вернулась
    'autoplay-blocked', // браузер не дал играть звук без касания
    // от приложения; набор полей задаёт само приложение, сервер его не проверяет
    // (Иван, 2026-09-17)
    'audio-route', // куда идёт звук: динамик, наушник, Bluetooth — и кто переключил
    'audio-core', // здоровье звукового ядра: перезапуски, пропуски, включённые обработки
    // ворота перевода в вебе: сняты или возвращены по замеру утечки, и сводка
    // за включение — сколько своего звука пришлось на время перевода и сколько
    // всё-таки дошло до переводчика (27.11)
    'translate-gate',
    // что звучало в момент выхода из урока (07.12: ищем «зависший звук с
    // дребезгом») — веб слал, а сервер отбрасывал (записка десктопа 20.12, В-14)
    'leave-audio',
]);

// Поля записи, которые ставит сам сервер: время и комнату — write(), вид и
// участника — обработчик mmDiag, вид сообщения — здесь же (type → what). Клиент
// подложил бы в журнал чужую комнату или чужое имя, поэтому такие ключи от него
// не берём — ни в каком регистре (Иван, 2026-09-17)
const SERVER_FIELDS = new Set(['t', 'room', 'ev', 'peer', 'what', 'type']);

function sanitizeDiag(data) {
    if (!data || typeof data !== 'object' || !DIAG_TYPES.has(data.type)) return null;
    const out = { what: data.type };
    let n = 0;
    for (const [k, v] of Object.entries(data)) {
        if (SERVER_FIELDS.has(k.toLowerCase()) || n >= 10 || !/^[a-z]{1,16}$/i.test(k)) continue;
        if (typeof v === 'string') out[k] = v.slice(0, 80);
        else if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
        else continue;
        n++;
    }
    return out;
}

function logJoin(socket, data, at) {
    const roomId = socket.room_id;
    if (!managed(roomId)) return;
    const peer = roomList.get(roomId)?.peers?.get(socket.id);
    const info = peer?.peer_info || data?.peer_info || {};
    const teacher = !!peer?.peer_info?.peer_presenter;
    const dev = info.is_mobile_device
        ? 'phone'
        : info.is_tablet_device
          ? 'tablet'
          : info.is_desktop_device
            ? 'computer'
            : null;
    write(
        roomId,
        {
            ev: peer ? 'join' : 'join-failed',
            peer: info.peer_name || '?',
            role: peer ? (teacher ? 'teacher' : 'student') : null,
            via: teacher ? roleSource(socket, roomId, info) : undefined,
            lobby: peer ? !!peer.peer_lobby : undefined,
            dev,
            os: [info.os_name, info.os_version].filter(Boolean).join(' ') || null,
            br: [info.browser_name, info.browser_version].filter(Boolean).join(' ') || null,
            mic: !!info.peer_audio,
            cam: !!info.peer_video,
            net: maskIp(socketIp(socket)),
            sid: short(socket.id),
            uuid: short(info.peer_uuid),
            // вошёл через Google (кабинет студента): посещение записано на аккаунт
            acct: peer && account.fromSocket(socket) ? true : undefined,
        },
        at
    );
}

// откуда у педагога роль — от этого зависит, переживёт ли он переподключение
function roleSource(socket, roomId, info) {
    try {
        const headers = socket.handshake?.headers || {};
        if (profiles.isPresenterEmail(roomId, headers['x-forwarded-email'])) return 'sso';
        if (profiles.isPresenterEmail(roomId, profiles.emailFromGrant(headers.cookie, roomId))) return 'pass';
        // сессия кабинета (вход «Войти через Google», 13.12) — только почта школы
        const acc = account.fromSocket(socket);
        if (acc && account.teacherDomainOk(acc.email) && profiles.isPresenterEmail(roomId, acc.email)) return 'session';
        if (info.peer_token) return 'token';
        return 'name';
    } catch (e) {
        return null;
    }
}

function logLeave(socket, how) {
    if (socket._mmLeft || !managed(socket.room_id)) return;
    socket._mmLeft = true;
    const peer = roomList.get(socket.room_id)?.peers?.get(socket.id);
    const seen = rooms.get(socket.room_id)?.peers?.get(socket.id);
    if (!peer && !seen) return; // не вошёл — нечего и закрывать
    // 'exit' — человек сам вышел; 'transport close' — закрыл вкладку или пропала
    // сеть; 'ping timeout' — связь пропала молча; 'server namespace disconnect' —
    // выгнали
    write(socket.room_id, { ev: 'leave', peer: peer ? peerName(peer) : seen.name, how: String(how).slice(0, 40) });
}

// ---------- опрос состояния ----------

function roomState(roomId) {
    let rs = rooms.get(roomId);
    if (!rs) {
        rs = { peers: new Map(), levels: new Map(), levelObs: null, audioAt: Date.now() };
        rooms.set(roomId, rs);
        write(roomId, { ev: 'room-open' });
    }
    return rs;
}

// громкость по продюсерам: наблюдатель комнаты шлёт её для тех, кто громче -70 дБ, — копим «сколько
// секунд был слышен» и пик. Такт — 250 мс: Room.js просит 100, но mediasoup поднимает всё, что меньше
// 250, до 250 (worker/src/RTC/AudioLevelObserver.cpp). До 14.11 такты делились на 10, и «heard» было
// занижено в 2,5 раза (аудит 30.10, Н41).
const LEVEL_TICK_S = 0.25;
function hookLevels(room, rs) {
    const obs = room.audioLevelObserver;
    if (!obs || rs.levelObs === obs) return;
    rs.levelObs = obs;
    obs.on('volumes', (volumes) => {
        for (const { producer, volume } of volumes || []) {
            const a = rs.levels.get(producer.id) || { ticks: 0, max: -127 };
            a.ticks++;
            if (volume > a.max) a.max = volume;
            rs.levels.set(producer.id, a);
        }
    });
}

function ownerOf(room, producerId) {
    for (const peer of room.peers.values()) {
        const p = peer.producers?.get(producerId);
        if (p) return { name: peerName(peer), media: mediaOf(p) };
    }
    return { name: '?', media: null };
}

function poll() {
    for (const [roomId, room] of roomList.entries()) {
        if (!room || !room.peers || !managed(roomId)) continue;
        try {
            pollRoom(roomId, room);
        } catch (err) {
            logger.error('Montemeet events poll failed', { roomId, error: err.message });
        }
    }
    for (const roomId of rooms.keys()) {
        if (!roomList.has(roomId)) {
            rooms.delete(roomId);
            write(roomId, { ev: 'room-close' });
        }
    }
}

function pollRoom(roomId, room) {
    const rs = roomState(roomId);
    hookLevels(room, rs);
    const present = new Set();

    for (const [sid, peer] of room.peers.entries()) {
        present.add(sid);
        const name = peerName(peer);
        let ps = rs.peers.get(sid);
        if (!ps) {
            ps = {
                name,
                lobby: !!peer.peer_lobby,
                mic: !!peer.peer_audio,
                cam: !!peer.peer_video,
                producers: new Map(),
                consumers: new Map(),
                transports: new Map(),
                rxPoor: false,
                rxLow: 0,
            };
            rs.peers.set(sid, ps);
        }

        if (ps.lobby && !peer.peer_lobby) write(roomId, { ev: 'lobby-admitted', peer: name });
        ps.lobby = !!peer.peer_lobby;

        // кнопки микрофона и камеры — так, как их видит сам человек
        const mic = !!peer.peer_audio;
        const cam = !!peer.peer_video;
        if (mic !== ps.mic) write(roomId, { ev: mic ? 'mic-on' : 'mic-off', peer: name });
        if (cam !== ps.cam) write(roomId, { ev: cam ? 'cam-on' : 'cam-off', peer: name });
        ps.mic = mic;
        ps.cam = cam;

        pollProducers(roomId, peer, ps, name, sid);
        pollConsumers(roomId, room, peer, ps, name);
        pollTransports(roomId, peer, ps, name);
    }

    for (const sid of rs.peers.keys()) if (!present.has(sid)) rs.peers.delete(sid);

    if (Date.now() - rs.audioAt >= AUDIO_EVERY_MS) {
        rs.audioAt = Date.now();
        summarizeAudio(roomId, room, rs);
    }
}

function pollProducers(roomId, peer, ps, name, sid) {
    const alive = new Set();
    for (const [pid, p] of peer.producers.entries()) {
        if (p.closed) continue;
        alive.add(pid);
        const media = mediaOf(p);
        const score = bestScore(p.score);
        let st = ps.producers.get(pid);
        if (!st) {
            st = { media, paused: p.paused, poor: false, low: 0, silent: 0, toldSilent: false };
            ps.producers.set(pid, st);
            write(roomId, { ev: 'send-start', peer: name, media, paused: p.paused || undefined });
        } else if (st.paused !== p.paused) {
            write(roomId, { ev: p.paused ? 'send-pause' : 'send-resume', peer: name, media });
            st.paused = p.paused;
        }
        // Поток идёт, но в нём ничего нет. Продюсер жив и не на паузе, а байты
        // не приходят: у собеседников замерла картинка или пропал звук, и
        // никто об этом не узнаёт — ни отправитель, ни получатель. Раньше мы
        // только писали это в журнал (mic: "on" при heard: 0). Теперь говорим
        // хозяину потока, и его клиент передёргивает дорожку сам (разбор
        // 25.11). Пауза — дело законное, её не трогаем.
        if (!p.paused) {
            p.getStats()
                .then((stats) => {
                    const rtp = (stats || []).find((x) => x.type === 'inbound-rtp');
                    if (!rtp || typeof rtp.bitrate !== 'number') return;
                    if (rtp.bitrate / 1000 >= SILENT_KBPS) {
                        st.silent = 0;
                        st.toldSilent = false;
                        return;
                    }
                    if (++st.silent < SILENT_POLLS || st.toldSilent) return;
                    st.toldSilent = true; // один раз на тишину, не в каждом опросе
                    write(roomId, { ev: 'send-silent', peer: name, media });
                    try {
                        ioRef?.to(sid).emit('montemeetSilent', { media });
                    } catch (e) {
                        /* сокет уже ушёл */
                    }
                })
                .catch(() => {});
        }

        // качество ОТ человека к серверу: два опроса подряд плохо — пишем
        if (score !== null && !p.paused) {
            if (score <= POOR_SCORE) {
                if (++st.low >= 2 && !st.poor) {
                    st.poor = true;
                    write(roomId, { ev: 'send-poor', peer: name, media, score });
                }
            } else {
                st.low = 0;
                if (st.poor && score >= OK_SCORE) {
                    st.poor = false;
                    write(roomId, { ev: 'send-ok', peer: name, media, score });
                }
            }
        }
    }
    for (const [pid, st] of ps.producers.entries()) {
        if (alive.has(pid)) continue;
        ps.producers.delete(pid);
        write(roomId, { ev: 'send-stop', peer: name, media: st.media });
    }
}

function pollConsumers(roomId, room, peer, ps, name) {
    let worst = null;
    for (const [cid, c] of peer.consumers.entries()) {
        if (c.closed) continue;
        let st = ps.consumers.get(cid);
        if (!st) {
            const owner = ownerOf(room, c.producerId);
            st = { from: owner.name, media: owner.media, paused: c.paused };
            ps.consumers.set(cid, st);
            write(roomId, { ev: 'receive', peer: name, from: st.from, media: st.media });
        } else if (st.paused !== c.paused) {
            // пауза со стороны получателя: сток так глушит невидимые плитки
            write(roomId, {
                ev: c.paused ? 'receive-pause' : 'receive-resume',
                peer: name,
                from: st.from,
                media: st.media,
            });
            st.paused = c.paused;
        }
        // качество ОТ сервера к человеку — по звуку, он важнее всего
        const score = c.score?.score;
        if (c.kind === 'audio' && !c.paused && !c.producerPaused && typeof score === 'number') {
            worst = worst === null ? score : Math.min(worst, score);
        }
    }
    for (const cid of ps.consumers.keys()) if (!peer.consumers.has(cid)) ps.consumers.delete(cid);

    if (worst === null) return;
    if (worst <= POOR_SCORE) {
        if (++ps.rxLow >= 2 && !ps.rxPoor) {
            ps.rxPoor = true;
            write(roomId, { ev: 'receive-poor', peer: name, score: worst });
        }
    } else {
        ps.rxLow = 0;
        if (ps.rxPoor && worst >= OK_SCORE) {
            ps.rxPoor = false;
            write(roomId, { ev: 'receive-ok', peer: name, score: worst });
        }
    }
}

function pollTransports(roomId, peer, ps, name) {
    const recvIds = new Set([...peer.consumers.values()].map((c) => c.appData?.consumerTransportId).filter(Boolean));
    for (const [tid, t] of peer.transports.entries()) {
        if (t.closed) continue;
        const tuple = t.iceSelectedTuple;
        // через какой из наших адресов пришёл клиент (при нескольких линиях это
        // важно); адрес прослушивания «любой» ничего не говорит — его не пишем
        const local = tuple?.localAddress || tuple?.localIp || null;
        const now = {
            dir: recvIds.has(tid) ? 'recv' : 'send',
            ice: t.iceState,
            dtls: t.dtlsState,
            proto: tuple?.protocol || null,
            via: local && !/^(0\.0\.0\.0|::)$/.test(local) ? local : null,
            net: tuple ? maskIp(tuple.remoteIp) : null,
            // медиа пришло через наш ретранслятор, а не напрямую (TURN.md §7)
            relay: tuple && turn.isRelayed(tuple.remoteIp, tuple.remotePort) ? true : undefined,
        };
        const was = ps.transports.get(tid);
        // направление выясняется только с первым консьюмером — его смену не пишем
        const changed =
            !was || was.ice !== now.ice || was.dtls !== now.dtls || was.proto !== now.proto || was.net !== now.net;
        const started = connecting.get(tid);
        const seen = {
            ...now,
            // время создания — когда транспорт впервые попался опросу (точность
            // POLL_MS), но не позже, чем клиент начал его соединять
            born: was?.born ?? Math.min(Date.now(), started?.at ?? Infinity),
            // приём узнаётся по консьюмерам, а они уходят вместе с собеседником —
            // направление запоминаем, пока оно было видно
            knownDir: was?.knownDir || (recvIds.has(tid) ? 'recv' : null),
            failed: was?.failed ?? false,
        };
        ps.transports.set(tid, seen);
        if (now.ice === 'new' && !seen.failed && started && Date.now() - started.at >= ICE_FAILED_MS) {
            seen.failed = true;
            reportIceFailed(roomId, name, t, seen, started.at);
        }
        if (!changed || (!was && now.ice === 'new')) continue;
        write(roomId, { ev: 'link', peer: name, ...now });
    }
    for (const tid of ps.transports.keys()) {
        if (peer.transports.has(tid)) continue;
        ps.transports.delete(tid);
        connecting.delete(tid);
    }
}

// Медиа у человека не соединилось: закрыты порты, неверный объявленный адрес,
// сеть без UDP и TCP наружу. Одна запись на транспорт; если потом он всё же
// соединится, это покажет обычная запись link. Направление берём из того, что к
// транспорту уже привязано: соединение не случилось, но передача или приём на
// нём заведены. Пары кандидатов нет — proto, via и net пустые.
function reportIceFailed(roomId, name, t, seen, startedAt) {
    const at = Date.now();
    const rec = {
        ev: 'link',
        peer: name,
        dir: seen.knownDir,
        ice: 'failed',
        dtls: t.dtlsState,
        proto: null,
        via: null,
        net: null,
        age: Math.round((at - seen.born) / 1000), // секунд с создания транспорта
        wait: Math.round((at - startedAt) / 1000), // секунд с начала соединения
    };
    t.dump()
        .then((d) => {
            const sends = d.producerIds?.length || d.dataProducerIds?.length;
            const receives = d.consumerIds?.length || d.dataConsumerIds?.length;
            rec.dir = sends ? 'send' : receives ? 'recv' : rec.dir;
        })
        .catch(() => {})
        .finally(() => write(roomId, rec, at));
}

// сводка звука: кто слышен, сколько секунд за полминуты, пик и битрейт потока
function summarizeAudio(roomId, room, rs) {
    const levels = rs.levels;
    rs.levels = new Map();
    const jobs = [];
    const peers = {};
    for (const peer of room.peers.values()) {
        const name = peerName(peer);
        // звук компьютера идёт тем же типом audioType, что и микрофон (см. mediaOf): без этой проверки сводка
        // брала первый попавшийся и писала звук компьютера как микрофон педагога (аудит 30.10, Н41)
        const audio = [...peer.producers.values()].filter((p) => !p.closed && p.appData?.mediaType === 'audioType');
        const mic = audio.find((p) => !p.appData?.pcsound);
        const pc = audio.find((p) => p.appData?.pcsound);
        const entry = { mic: mic ? (mic.paused ? 'paused' : 'on') : 'none' };
        const track = (p, into) => {
            const lv = levels.get(p.id);
            into.heard = lv ? Math.round(lv.ticks * LEVEL_TICK_S * 10) / 10 : 0; // секунды громче -70 дБ
            if (lv) into.peak = lv.max;
            jobs.push(
                p
                    .getStats()
                    .then((stats) => {
                        const rtp = (stats || []).find((s) => s.type === 'inbound-rtp');
                        if (rtp && typeof rtp.bitrate === 'number') into.kbps = Math.round(rtp.bitrate / 1000);
                    })
                    .catch(() => {})
            );
        };
        if (mic) track(mic, entry);
        if (pc) {
            entry.pc = { state: pc.paused ? 'paused' : 'on' };
            track(pc, entry.pc);
        }
        const audioIn = [...peer.consumers.values()].filter((c) => !c.closed && c.kind === 'audio');
        if (audioIn.length) {
            entry.rx = audioIn.length;
            const scores = audioIn.map((c) => c.score?.score).filter((s) => typeof s === 'number');
            if (scores.length) entry.rxScore = Math.min(...scores);
        }
        peers[name] = entry;
    }
    if (!Object.keys(peers).length) return;
    const timeout = new Promise((r) => setTimeout(r, 1500));
    Promise.race([Promise.all(jobs), timeout]).then(() => write(roomId, { ev: 'audio', peers }));
}

// ---------- чтение ----------

// события за день (по времени сервера); room — только одной комнаты
function read({ day, room } = {}) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? day : dayOf(Date.now());
    let text = '';
    try {
        text = fs.readFileSync(path.join(DIR, `${d}.ndjson`), 'utf-8');
    } catch (err) {
        return [];
    }
    const out = [];
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
            const rec = JSON.parse(line);
            if (!room || rec.room === room) out.push(rec);
        } catch (err) {}
    }
    // вход записывается чуть позже, чем случился, — ставим его на место
    return out.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
}

function start({ io, roomList: list, log } = {}) {
    if (roomList || !io || !list) return;
    roomList = list;
    ioRef = io;
    if (log) logger = log;
    try {
        fs.mkdirSync(DIR, { recursive: true });
    } catch (err) {
        logger.error('Montemeet events dir failed', err.message);
        return;
    }
    prune();
    const pruneTimer = setInterval(prune, 6 * 3600000);
    if (pruneTimer.unref) pruneTimer.unref();
    io.on('connection', attachSocket);
    const timer = setInterval(poll, POLL_MS);
    if (timer.unref) timer.unref();
}

// Запись от других модулей Montemeet (лимит сессии, 07.12) — только по комнатам
// кабинета, как и всё остальное в журнале.
function note(roomId, rec) {
    if (managed(roomId)) write(roomId, rec);
}

module.exports = { start, read, note };
