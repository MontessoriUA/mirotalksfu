'use strict';

/*
 * Montemeet: room profile registry.
 *
 * Maps room names to presets that the client applies as defaults
 * (audio capture constraints, Opus params; layout presets come later).
 * Data lives in montemeet-profiles.json at the repo root (see the
 * .template.json next to it); the file is re-read when its mtime changes,
 * so the future host cabinet can edit it without a server restart.
 */

const fs = require('fs');
const path = require('path');
const Logger = require('./Logger');

const log = new Logger('MontemeetProfiles');

const PROFILES_PATH = process.env.MONTEMEET_PROFILES_PATH || path.join(__dirname, '../../montemeet-profiles.json');

const BUILTIN = {
    profiles: {
        music: {
            audio: {
                echoCancellation: true,
                autoGainControl: false,
                noiseSuppression: false,
                opusDtx: false,
                opusMaxAverageBitrate: 128000,
            },
        },
        default: { audio: null },
    },
    rooms: {},
};

let cache = { mtimeMs: -1, data: null };

function load() {
    try {
        const stat = fs.statSync(PROFILES_PATH);
        if (!cache.data || stat.mtimeMs !== cache.mtimeMs) {
            cache = { mtimeMs: stat.mtimeMs, data: JSON.parse(fs.readFileSync(PROFILES_PATH, 'utf-8')) };
            log.info('Room profiles loaded', { path: PROFILES_PATH, rooms: Object.keys(cache.data.rooms || {}) });
        }
    } catch (err) {
        if (!cache.data) {
            cache = { mtimeMs: -1, data: BUILTIN };
            log.warn('No readable montemeet-profiles.json, using built-in defaults', { path: PROFILES_PATH });
        }
    }
    return cache.data;
}

function forRoom(roomId) {
    const {
        profiles = {},
        rooms = {},
        presenters = {},
        roomOverrides = {},
        devicePriority = null,
        googleClientId = null,
        studentSignIn = false,
        style = null,
        lessonPolicies = {},
    } = load() || {};
    const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

    const profileName = has(rooms, roomId) ? rooms[roomId] : has(rooms, '*') ? rooms['*'] : 'default';
    const profile = has(profiles, profileName) ? profiles[profileName] : null;

    return {
        name: profile ? profileName : 'default',
        audio: (profile && profile.audio) || null,
        layout: (profile && profile.layout) || null,
        roles: (profile && profile.roles) || null,
        // deterministic presenter: the room's teacher by NAME (cabinet-managed)
        presenterName: has(presenters, roomId) ? presenters[roomId] : null,
        // per-room teacher switches (client cares about blurSelf; the rest is applied server-side)
        overrides: has(roomOverrides, roomId) ? roomOverrides[roomId] : null,
        devicePriority, // installation-wide (e.g. SplitCam on school computers)
        googleClientId: googleClientId || null, // One Tap name prefill (optional)
        // вход через Google на предпросмотре — кабинет студента (10.12); включает кабинет
        studentSignIn: !!studentSignIn,
        style: style || null, // conference appearance, forced identically on everyone
        // Запись урока. Остальные политики школы применяются на сервере флагами
        // модератора, а этой соответствующего флага в стоке нет — поэтому её
        // отдаём клиенту, и он прячет кнопку записи (Иван, 2026-08-19).
        recordingOff: !!lessonPolicies.recordingOff,
    };
}

// cabinet policy -> stock room moderator flag(s); the stock client already
// exempts the presenter from moderator rules and from the lobby
const POLICY_TO_MODERATOR = {
    startMutedAll: ['audio_start_muted'],
    startHiddenAll: ['video_start_hidden'],
    privacyAll: ['video_start_privacy'],
    cantUnmute: ['audio_cant_unmute'],
    cantUnhide: ['video_cant_unhide'],
    screenShareStudentsOff: ['screen_cant_share'],
    chatPrivateOff: ['chat_cant_privately'],
    chatPublicOff: ['chat_cant_publicly'],
    aiOff: ['chat_cant_chatgpt', 'chat_cant_deep_seek'],
    pollsOff: ['polls_cant_create'],
    mediaShareOff: ['media_cant_sharing'],
};

// Голос перевода по полу педагога — его ставит кабинет из справочника школы
// (поле presenterVoice: 'f' | 'm'). Нужен как умолчание: клон звучит
// естественнее, но снятие образца стоит до десяти секунд задержки на фразу
// (Иван, 24.11). Нет записи — пусть решает конференция.
// Языки перевода из админки: строка кодов через запятую. Пусто — конференция
// решает сама (все, в которых модель умеет говорить).
function translateLangs() {
    const { translateLangs: list = '' } = load() || {};
    return String(list || '').trim();
}

// Комнаты с переводом из админки: строка через запятую либо «*» — все комнаты,
// которыми ведает кабинет. Пусто — решает переменная окружения.
function translateRooms() {
    const { translateRooms: list = '' } = load() || {};
    return String(list || '').trim();
}

// Заранее созданный голос педагога: { id, model }. Его кладёт кабинет после
// того, как поставщик принял образец. Нет записи — снимаем голос на уроке или
// берём готовый по полу.
function presenterVoiceId(roomId) {
    const { presenterVoiceId: byRoom = {} } = load() || {};
    const v = Object.prototype.hasOwnProperty.call(byRoom, roomId) ? byRoom[roomId] : null;
    return v && v.id ? v : null;
}

// Предметы педагога этой комнаты — по его урокам за год (кабинет, 07.12): по
// ним выбирается словарь перевода. Нет записи — пустой список.
function subjectsOf(roomId) {
    const { roomSubjects: byRoom = {} } = load() || {};
    const v = Object.prototype.hasOwnProperty.call(byRoom, roomId) ? byRoom[roomId] : null;
    return Array.isArray(v) ? v.map((x) => String(x)) : [];
}

function presenterVoice(roomId) {
    const { presenterVoice: byRoom = {} } = load() || {};
    const v = Object.prototype.hasOwnProperty.call(byRoom, roomId) ? byRoom[roomId] : null;
    return v === 'f' ? 'female' : v === 'm' ? 'male' : null;
}

function isLessonRoom(roomId) {
    const { profiles = {}, rooms = {} } = load() || {};
    const profileName = Object.prototype.hasOwnProperty.call(rooms, roomId) ? rooms[roomId] : null;
    const profile = profileName ? profiles[profileName] : null;
    return !!(profile && profile.roles === 'lesson');
}

// Комнату ведёт кабинет — и урок, и концерт. Оговорки «клиент не навязывает
// комнате свой localStorage» были писаны только про уроки, и концерт оставался
// стоковым: педагог, открывая комнату, сам же гасил зал ожидания, который
// только что поставили в кабинете (Иван, 2026-08-14).
// Комнаты только «наши» (записка моба 11.12): приложение уходит в App Store, и
// заводить комнату с любым именем по первому запросу больше нельзя — иначе
// любой проводит на нашем сервере свои созвоны. Своя — комната педагога или
// школы (ключи `rooms` реестра, кроме «*») либо служебная из `allowRooms`
// (точные имена и приставки — стенды и боты). Правило пишет кабинет; сервер
// проверяет имя без запроса к нему, файл перечитывается по mtime — новая
// комната педагога доступна сразу. Пока `allowRooms.enforce` не включён,
// незнакомая комната пускается (только запись в журнал) — чтобы включить, не
// отрезав никого.
//
// Тестовые комнаты (боты, снимки, пробы приложения) — с подписью в имени
// (записка моба 11.12): «lev-<основа>-<12 hex>», где хвост — первые 12 знаков
// HMAC-SHA256 основы ключом из MONTEMEET_ROOMS_KEY_FILE (64 hex, в HMAC идут
// байты). Приставку угадать легко, подпись — нет. Ключ перечитывается по mtime:
// смена ключа закрывает все подписанные комнаты разом, без перезапуска.
const ROOMS_KEY_FILE = process.env.MONTEMEET_ROOMS_KEY_FILE || '/etc/montemeet/rooms.key';
const roomsKeyCache = { mtimeMs: -1, key: null };
function roomsKey() {
    try {
        const st = fs.statSync(ROOMS_KEY_FILE);
        if (st.mtimeMs !== roomsKeyCache.mtimeMs) {
            const hex = fs.readFileSync(ROOMS_KEY_FILE, 'utf-8').trim();
            roomsKeyCache.key = /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, 'hex') : null;
            roomsKeyCache.mtimeMs = st.mtimeMs;
            if (!roomsKeyCache.key) log.warn('Montemeet rooms key: not 64 hex chars — signed rooms off');
        }
    } catch (e) {
        roomsKeyCache.key = null;
        roomsKeyCache.mtimeMs = -1;
    }
    return roomsKeyCache.key;
}
function signedRoom(roomId) {
    const id = String(roomId || '').toLowerCase();
    const dash = id.lastIndexOf('-');
    if (dash < 0) return false;
    const base = id.slice(0, dash);
    const tail = id.slice(dash + 1);
    if (!/^lev-[a-z0-9-]+$/.test(base) || !/^[0-9a-f]{12}$/.test(tail)) return false;
    const key = roomsKey();
    if (!key) return false;
    const want = crypto.createHmac('sha256', key).update(base).digest('hex').slice(0, 12);
    return crypto.timingSafeEqual(Buffer.from(tail), Buffer.from(want));
}

// → { known, enforce, allowed }
function roomAccess(roomId) {
    const { rooms = {}, allowRooms = null } = load() || {};
    const id = String(roomId || '');
    const guard = allowRooms && typeof allowRooms === 'object' ? allowRooms : {};
    const known =
        (id !== '*' && Object.prototype.hasOwnProperty.call(rooms, id)) ||
        (Array.isArray(guard.exact) && guard.exact.includes(id)) ||
        (Array.isArray(guard.prefixes) && guard.prefixes.some((p) => typeof p === 'string' && p && id.startsWith(p))) ||
        signedRoom(id);
    const enforce = !!guard.enforce;
    return { known: !!known, enforce, allowed: !!known || !enforce };
}

function isManagedRoom(roomId) {
    const { profiles = {}, rooms = {} } = load() || {};
    if (!Object.prototype.hasOwnProperty.call(rooms, roomId)) return false;
    const profile = profiles[rooms[roomId]];
    return !!(profile && profile.roles);
}

// seed a freshly created Room with cabinet policies + the teacher's switches.
// Unmanaged rooms stay stock.
function applyToRoom(room, roomId) {
    const { roomOverrides = {}, lessonPolicies = {} } = load() || {};
    const lesson = isLessonRoom(roomId);
    const ov = roomOverrides[roomId];
    if (!lesson && !ov) return false;

    // Общешкольные политики — только урокам: у концерта свои правила.
    if (lesson) {
        for (const [policy, flags] of Object.entries(POLICY_TO_MODERATOR)) {
            if (lessonPolicies[policy]) for (const flag of flags) room._moderator[flag] = true;
        }
    }
    // Переключатели самой комнаты — любой комнате из кабинета. Раньше их гасил
    // ранний выход для не-уроков, и зал ожидания на концерте молча не включался,
    // хотя в кабинете галочка стояла (Иван, 2026-08-14).
    if (ov) {
        if (ov.startMuted) room._moderator.audio_start_muted = true;
        if (ov.startHidden) room._moderator.video_start_hidden = true;
        if (ov.lobby) room._isLobbyEnabled = true;
    }
    room._mmPolicyStamp = stamp();
    log.debug('Montemeet room policies applied', { roomId, moderator: room._moderator, lobby: room._isLobbyEnabled });
    return true;
}

// Комната живёт, пока в ней хоть кто-то есть, а настройки применялись ровно
// один раз — при её создании. Педагог ставил галочку в кабинете, заходил
// второй вкладкой (комната-то не опустела) и не находил ни зала ожидания, ни
// прочего: правка ждала, пока комната умрёт (Иван, 2026-08-14).
//
// Поэтому на каждом входе сверяем отметку времени реестра. Изменился реестр —
// применяем переключатели комнаты заново, и на этот раз в обе стороны: раз в
// кабинете только что тронули настройку, она и главнее. Между правками
// кабинета всё, что педагог переключил внутри урока, остаётся как есть.
function stamp() {
    load();
    return cache.mtimeMs;
}

function refreshRoom(room, roomId) {
    if (!room) return false;
    const now = stamp();
    if (room._mmPolicyStamp === now) return false;
    room._mmPolicyStamp = now;

    const { roomOverrides = {} } = load() || {};
    const ov = roomOverrides[roomId];
    if (!ov) return applyToRoom(room, roomId);

    applyToRoom(room, roomId);
    room._moderator.audio_start_muted = !!ov.startMuted;
    room._moderator.video_start_hidden = !!ov.startHidden;
    room._isLobbyEnabled = !!ov.lobby;
    log.debug('Montemeet room policies refreshed', { roomId, lobby: room._isLobbyEnabled });
    return true;
}

function endsOnTeacherLeave(roomId) {
    const { lessonPolicies = {} } = load() || {};
    return !!lessonPolicies.endOnTeacherLeave && isLessonRoom(roomId);
}

// The single link: one URL for everyone. The teacher is recognised by the email
// their SSO login puts in the request, so no separate secret address is needed.
// Deliberately NOT part of forRoom(): that object is served to every visitor at
// GET /profile/:roomId, and the teacher's address has no business being public.
function isPresenterEmail(roomId, email) {
    if (!email) return false;
    const { presenterEmails = {}, admins = [], rooms = {} } = load() || {};
    const who = String(email).trim().toLowerCase();
    // Админ школы — педагог в любой ИЗВЕСТНОЙ комнате: он заходит к коллегам
    // помочь, подменить, посмотреть, и понижать его там до участника незачем
    // (Иван, 2026-08-12). Список приходит из кабинета вместе с остальным
    // реестром, так что снятый админ теряет это в тот же миг.
    //
    // Оговорка про «известную» дорого досталась: билет с испорченным слагом увёл
    // админа в несуществующую комнату, и права там у него всё равно оказались —
    // из-за чего ошибка выглядела успешным входом (Иван, 2026-08-13).
    const known = Object.prototype.hasOwnProperty.call(rooms, roomId);
    if (known && admins.some((a) => String(a).toLowerCase() === who)) return true;
    const expected = presenterEmails[roomId];
    if (expected && expected.toLowerCase() === who) return true;
    // Любой педагог школы — ведущий в любой комнате-уроке (решение Ивана
    // 27.11). Педагоги подменяют коллег по чужой ссылке, отмечать замену никто
    // не будет, одноразовых ссылок на урок нет. «Педагог» — тот, за кем в
    // реестре числится своя комната. Только уроки: в концерте ведущий один —
    // «Зал», и педагог, вошедший зрителем под своим аккаунтом, вторым «залом»
    // стать не должен. Последствия Иван принял как норму: проходит без стука
    // мимо зала ожидания и замка, получает права ведущего, журнал пишет его
    // педагогом, «завершить для всех» работает у него тоже.
    if (known && isLessonRoom(roomId)) {
        for (const e of Object.values(presenterEmails)) {
            if (String(e).toLowerCase() === who) return true;
        }
    }
    return false;
}

// Метка аккаунта участника (записка моба ВЕБУ-27.11 §5): веб и приложение
// узнавали «два входа одного педагога» по имени без « (2)», и полные тёзки
// сливались в одного. Не почта, а короткая подпись почты секретом сервера: по
// ней почту не узнать, а одна и та же почта даёт одну и ту же метку. Нет почты
// или секрета — null, и стороны сравнивают по имени, как раньше.
function accountTag(email) {
    const secret = grantSecret();
    if (!email || !secret) return null;
    return crypto.createHmac('sha256', secret).update('account:' + String(email).trim().toLowerCase()).digest('base64url').slice(0, 12);
}

// Какой комнатой владеет почта — её голос и пол и есть голос этого педагога,
// в какой бы комнате он ни вёл (27.11). Нет такой — null.
function roomOfEmail(email) {
    if (!email) return null;
    const { presenterEmails = {} } = load() || {};
    const who = String(email).trim().toLowerCase();
    for (const [room, e] of Object.entries(presenterEmails)) {
        if (String(e).toLowerCase() === who) return room;
    }
    return null;
}

// Есть ли у комнаты SSO-владелец. Если есть, имя перестаёт быть пропуском в
// педагоги: вход по логину и по ссылке из кабинета никуда не делись, а
// назваться чужим именем больше не значит получить права.
function hasPresenterEmail(roomId) {
    const { presenterEmails = {} } = load() || {};
    return !!presenterEmails[roomId];
}

// Пропуск педагога от кабинета.
//
// Роль держалась на одном заголовке от SSO, который проставляется при каждом
// рукопожатии сокета. Стоит сессии на миг оказаться недействительной — при
// переподключении, после сна вкладки, по истечении сессии — и педагог посреди
// урока молча становился студентом (Иван, 2026-08-10, Safari).
//
// Кабинет и конференция живут на одном адресе, поэтому кабинет кладёт в куку
// подписанный пропуск: комната, почта и срок. Кука HttpOnly, в адресной строке
// её нет — ни прочитать со страницы, ни переслать одноклассникам. Почту из
// пропуска всё равно сверяем с реестром, так что снятый в кабинете педагог
// теряет права сразу, не дожидаясь конца срока.
const crypto = require('crypto');
const GRANT_COOKIE = 'mm_grant';

function grantSecret() {
    return process.env.MONTEMEET_GRANT_SECRET || '';
}

function readCookie(cookieHeader, name) {
    for (const part of String(cookieHeader || '').split(';')) {
        const eq = part.indexOf('=');
        if (eq < 0) continue;
        if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
    }
    return null;
}

function emailFromGrant(cookieHeader, roomId) {
    const secret = grantSecret();
    if (!secret) return null;
    const raw = readCookie(cookieHeader, GRANT_COOKIE);
    if (!raw) return null;
    const dot = raw.lastIndexOf('.');
    if (dot < 1) return null;
    const body = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    // сравнение постоянного времени: длины могут не совпасть, поэтому сначала они
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    let payload;
    try {
        payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8'));
    } catch (e) {
        return null;
    }
    if (!payload || !(payload.x > Date.now())) return null;
    // Пропуск бывает на несколько комнат сразу (27.11): с тех пор как ведущим
    // стал любой педагог в любом уроке, педагог открывает и чужие комнаты, а
    // кука одна на сайт — пропуск на одну комнату переписывался последней
    // открытой, и в своей он при переподключении становился участником.
    // Старый вид — одна комната строкой — читается как раньше.
    const rooms = Array.isArray(payload.r) ? payload.r : [payload.r];
    if (!rooms.includes(roomId)) return null;
    return payload.e || null;
}

module.exports = {
    accountTag,
    roomOfEmail,
    forRoom,
    presenterVoice,
    presenterVoiceId,
    subjectsOf,
    translateLangs,
    translateRooms,
    isManagedRoom,
    roomAccess,
    applyToRoom,
    refreshRoom,
    endsOnTeacherLeave,
    isLessonRoom,
    isPresenterEmail,
    hasPresenterEmail,
    emailFromGrant,
};
