'use strict';

// Montemeet: чей аккаунт Google за участником — для истории посещений кабинета
// студента (записка моба 10.12, решение Ивана: «Мои уроки» и история — на
// сервере, вместе с вебом).
//
// Сессию выдаёт кабинет (cabinet/lib/appSession.js): подписанная почта со сроком.
// Веб несёт её в куке `mm_session` (HttpOnly — со страницы не прочитать), приложение
// — в рукопожатии сокета (`auth.mmSession`) или той же кукой. Здесь подпись только
// сверяем: тем же секретом, что пропуск педагога, но с другой приставкой, так что
// пропуск за сессию не выдать, и наоборот.
//
// ПРАВ СЕССИЯ НЕ ДАЁТ. Роль в комнате решают реестр, пропуск и вход через прокси,
// как и раньше; аккаунт нужен только затем, чтобы записать посещение на него.

const crypto = require('crypto');

const PREFIX = 'mm-app-session.';
const COOKIE = 'mm_session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

function secret() {
    return process.env.MONTEMEET_GRANT_SECRET || '';
}

function readCookie(cookieHeader, name) {
    for (const part of String(cookieHeader || '').split(';')) {
        const eq = part.indexOf('=');
        if (eq < 0) continue;
        if (part.slice(0, eq).trim() === name) {
            try {
                return decodeURIComponent(part.slice(eq + 1).trim());
            } catch (e) {
                return null;
            }
        }
    }
    return null;
}

// { email, name, issuedAt, expiresAt } или null
function readSession(token) {
    const key = secret();
    if (!key || typeof token !== 'string' || token.length > 2048) return null;
    const dot = token.lastIndexOf('.');
    if (dot < 1) return null;
    const body = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const want = crypto
        .createHmac('sha256', key)
        .update(PREFIX + body)
        .digest('base64url');
    if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
    let p;
    try {
        p = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8'));
    } catch (e) {
        return null;
    }
    if (!p || typeof p.e !== 'string' || !p.e || !(p.x > Date.now())) return null;
    return {
        email: p.e.toLowerCase(),
        name: typeof p.n === 'string' ? p.n.slice(0, 80) : '',
        // сессии до 10.12 срока выдачи не несли — считаем от конца срока
        issuedAt: Number.isFinite(p.i) ? p.i : p.x - SESSION_MS,
        expiresAt: p.x,
    };
}

// Сессия из заголовка Cookie обычного запроса (страница урока: /profile/:room)
function fromCookieHeader(cookieHeader) {
    const token = readCookie(cookieHeader, COOKIE);
    return token ? readSession(token) : null;
}

function fromSocket(socket) {
    const hs = socket?.handshake || {};
    const fromAuth = hs.auth && typeof hs.auth.mmSession === 'string' ? hs.auth.mmSession : null;
    const token = fromAuth || readCookie(hs.headers?.cookie, COOKIE);
    return token ? readSession(token) : null;
}

// Метка аккаунта для хранения: почты в файлах посещений нет, только метка.
// Кабинет считает её так же (cabinet/lib/appSession.js, accountTag).
function tagOf(email) {
    const key = secret();
    if (!key || !email) return null;
    return crypto
        .createHmac('sha256', key)
        .update('mm-acct.' + String(email).toLowerCase())
        .digest('base64url')
        .slice(0, 22);
}

// Педагогом по сессии может быть только почта школы — как у oauth2-proxy и в
// кабинете (MONTEMEET_TEACHER_DOMAINS, точное совпадение домена).
function teacherDomainOk(email) {
    const domains = String(process.env.MONTEMEET_TEACHER_DOMAINS || 'montessori.ua')
        .split(',')
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean);
    const at = String(email || '').lastIndexOf('@');
    return at > 0 && domains.includes(String(email).slice(at + 1).toLowerCase());
}

module.exports = { readSession, fromSocket, fromCookieHeader, tagOf, teacherDomainOk, COOKIE };
