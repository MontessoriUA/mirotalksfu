'use strict';

// Montemeet: страница «Урок по этой ссылке не найден» (записка моба 11.12).
//
// Приложение уходит в App Store, и сервер больше не заводит комнату с любым
// именем: только комнаты педагогов, школы и служебные (реестр кабинета,
// MontemeetProfiles.roomAccess). Открывший ссылку на несуществующий урок видит
// эту страницу сразу, до вопросов про камеру и микрофон, — а не общее «не
// удалось войти» после.
//
// Язык — как у конференции: кука mm_lang (выбор на сайте), иначе язык браузера,
// иначе украинский.

const TEXT = {
    uk: {
        title: 'Урок за цим посиланням не знайдено',
        body: 'Перевірте посилання у педагога: можливо, у ньому помилка або урок перенесли в іншу кімнату.',
        home: 'На головну',
    },
    ru: {
        title: 'Урок по этой ссылке не найден',
        body: 'Проверьте ссылку у педагога: возможно, в ней ошибка или урок перенесли в другую комнату.',
        home: 'На главную',
    },
    en: {
        title: 'No lesson at this link',
        body: 'Please check the link with your teacher: it may contain a typo, or the lesson may have moved to another room.',
        home: 'Home page',
    },
};

function pickLang(req) {
    const m = /(?:^|;\s*)mm_lang=(uk|ru|en)(?:;|$)/.exec(String(req.headers.cookie || ''));
    if (m) return m[1];
    const al = String(req.headers['accept-language'] || '').toLowerCase();
    for (const part of al.split(',')) {
        const code = part.trim().slice(0, 2);
        if (TEXT[code]) return code;
    }
    return 'uk';
}

function page(req) {
    const lang = pickLang(req);
    const t = TEXT[lang];
    return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>${t.title} — Montessori Meet</title>
<style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px;
        box-sizing: border-box; background: #f2f4f7; color: #101828;
        font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; }
    .card { background: #fff; border-radius: 16px; padding: 36px 32px; max-width: 520px; width: 100%; text-align: center;
        box-shadow: rgba(16, 24, 40, 0.06) 0 1px 3px; }
    .logo { width: 48px; height: 48px; margin: 0 auto 14px; display: block; }
    h1 { font-size: 21px; font-weight: 800; margin: 0 0 10px; }
    p { font-size: 14.5px; line-height: 1.6; color: #475467; margin: 0; }
    a { display: inline-block; margin-top: 24px; background: #1da34a; color: #fff; border-radius: 10px; padding: 12px 22px;
        font-size: 14px; font-weight: 700; text-decoration: none; }
</style>
</head>
<body>
<div class="card">
    <img class="logo" src="/mm/montemeet-mark.svg" alt="Montessori Meet" onerror="this.remove()" />
    <h1>${t.title}</h1>
    <p>${t.body}</p>
    <a href="/">${t.home}</a>
</div>
</body>
</html>`;
}

module.exports = { page, TEXT };
