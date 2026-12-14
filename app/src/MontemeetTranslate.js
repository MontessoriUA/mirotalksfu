'use strict';

// Montemeet: синхронный перевод голосом — второй, тихий канал через сервер
// (вариант Б из Montemeet/app-spec/TRANSLATE.md §6).
//
// Как устроено. Говорящий отправляет копию своего звука по уже существующему
// соединению socket.io. Сервер держит сессию с поставщиком перевода и отдаёт
// результат ТОЛЬКО тем участникам, чей язык отличается от языка говорящего.
// Медиасервер при этом не трогается вовсе: ни новых дорожек, ни PlainTransport.
//
// Ключи поставщика остаются здесь, на сервере, и в браузер не попадают.
//
// События от клиента:
//   translateJoin  { lang }   участник объявляет свой язык и включает перевод
//   translateAudio { audio }  кусок его речи, base64 PCM16 16 кГц моно
//   translateLeave {}         выключить
// События клиенту:
//   translateState { on, reason, lang, peers }
//   translateText  { from, kind, text }   kind: 'heard' — что услышали у говорящего,
//                                         'translated' — перевод текстом
//   translateVoice { from, audio }        перевод голосом, base64 PCM16 24 кГц
//
// Ключи .env (без TRANSLATE_URL и TRANSLATE_KEY модуль молчит и ничего не меняет):
//   TRANSLATE_URL         адрес поставщика, например
//                         wss://ap-southeast-1.maas.qwencloudapi.com/api-ws/v1/realtime
//   TRANSLATE_MODEL       qwen3.8-livetranslate-flash-realtime
//   TRANSLATE_KEY         ключ поставщика
//   TRANSLATE_ROOMS       комнаты, где перевод разрешён (через запятую)
//   TRANSLATE_LANGS       какие языки разрешаем, по умолчанию ru,zh,en
//   TRANSLATE_MAX_SEC     предохранитель: сколько секунд звука на комнату за
//                         урок, по умолчанию 1800 (полчаса речи ≈ $1,4)
//   TRANSLATE_GLOSSARY    путь к файлу с глоссариями (phrases.json или свой)
//
// Задержка и цена — замеры в TRANSLATE.md §10.1: до первого переведённого
// голоса около 3,4 с на русский→китайский и 1,5 с обратно, урок ≈ $0,74.

const fs = require('fs');
const path = require('path');
const { WebSocket } = require('ws');
const montemeetProfiles = require('./MontemeetProfiles'); // голос перевода по полу педагога
const { TempoPacer } = require('./MontemeetTempo'); // подвижный темп голоса перевода (09.12)

const list = (v) =>
    String(v || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

const url = () => String(process.env.TRANSLATE_URL || '').trim();
const key = () => String(process.env.TRANSLATE_KEY || '').trim();
const model = () => String(process.env.TRANSLATE_MODEL || 'qwen3.8-livetranslate-flash-realtime').trim();
// Комнаты с переводом: сначала настройка кабинета, потом переменная окружения.
// Звёздочка означает «все комнаты, которыми ведает кабинет» — то есть комнаты
// педагогов. Именно все, а не вообще любые: в случайной комнате, заведённой по
// ссылке, перевод включаться не должен (Иван, 25.11: «распространить на все
// комнаты педагогов, нам для тестирования»).
const rooms = () =>
    new Set(list(montemeetProfiles.translateRooms() || process.env.TRANSLATE_ROOMS).map((s) => s.toLowerCase()));
// Языки, у которых поставщик умеет и голос, а не только текст (§3.1 TRANSLATE.md)
const VOICE_LANGS = 'zh,en,ru,ar,de,fr,es,pt,id,it,ko,th,vi,ja,tr,hi,ms,nl,ur,nb,sv,da,he,fi,pl,is,cs,fil,fa';
// Список языков задаёт админка (глобальные настройки кабинета); дальше —
// переменная окружения, и только потом всё, в чём модель умеет говорить.
// Раньше список жил лишь в .env, и правка требовала захода на сервер.
const langs = () => new Set(list(montemeetProfiles.translateLangs() || process.env.TRANSLATE_LANGS || VOICE_LANGS));
// Предел на время перевода. По умолчанию его НЕТ: перевод принудительно не
// рубим (решение Ивана 25.11). Прежние полчаса на комнату выходили боком —
// педагог может сидеть в комнате весь день, впуская и выпуская студентов, и
// счётчик копился за день. А если язык окажется не тот, педагог со студентом
// это заметят сами, посмеются и поправят. Значение в TRANSLATE_MAX_SEC
// остаётся на случай, если предел когда-нибудь понадобится; 0 или пусто —
// без ограничения. Само время мы по-прежнему считаем и пишем в состояние:
// расход видно, просто он ничего не обрывает.
const maxSec = () => Number(process.env.TRANSLATE_MAX_SEC || 0);
const overLimit = (sec) => {
    const limit = maxSec();
    return limit > 0 && sec > limit;
};

const enabled = () => url().length > 0 && key().length > 0;
const allowedRoom = (roomId) => {
    const id = String(roomId || '').toLowerCase();
    const set = rooms();
    if (set.has('*')) return montemeetProfiles.isManagedRoom(roomId);
    return set.has(id);
};

// Глоссарий у поставщика односторонний («источник → перевод»), поэтому для
// каждого направления свой. Без обратного термины остаются иероглифами прямо в
// русском тексте — проверено замером (TRANSLATE.md §10.1a).
let glossaries = null;
// Глоссарии лежат папкой: common.json — общая музыкальная терминология, и по
// файлу на инструмент (piano, guitar, violin). В каждом — пары «русский термин
// → перевод» для ru-en и ru-zh: педагоги ведут на русском (Иван, 25.11).
// Обратные направления строим инверсией здесь же, вручную их не держим, чтобы
// не расходились; при совпадении перевода выигрывает первый термин.
//
// Зачем вообще: замеры 23.11 показали, что без глоссария поставщик переводит
// «колодочка» как «琴码» (подставка) — указание меняется на противоположное, а
// «Ганон» становится «пушкой». С глоссарием из 56 терминов сошлось 55.
const GLOSSARY_DIR =
    process.env.TRANSLATE_GLOSSARY_DIR || path.join(__dirname, '../../../Montemeet/app-spec/translate-glossary');

const DIRECTIONS_FILE = 'directions.json';

// Папку перечитываем, когда в ней что-то поменялось (смотрим не чаще раза в
// 30 с): раньше словари читались один раз, и новый файл ждал перезапуска
// конференции.
let glossariesSig = '';
let glossariesCheckedAt = 0;
function glossaryDirSig() {
    try {
        return fs
            .readdirSync(GLOSSARY_DIR)
            .filter((f) => f.endsWith('.json'))
            .sort()
            .map((f) => `${f}:${fs.statSync(path.join(GLOSSARY_DIR, f)).mtimeMs}`)
            .join('|');
    } catch {
        return '';
    }
}

function loadGlossaries(log) {
    const now = Date.now();
    if (glossaries !== null && now - glossariesCheckedAt < 30000) return glossaries;
    glossariesCheckedAt = now;
    const sig = glossaryDirSig();
    if (glossaries !== null && sig === glossariesSig) return glossaries;
    glossariesSig = sig;
    glossaries = { subjects: {}, titles: {}, match: {}, byDirection: {}, withSubjects: {} };
    let files = [];
    try {
        files = fs.readdirSync(GLOSSARY_DIR).filter((f) => f.endsWith('.json'));
    } catch (err) {
        log?.warn('[Translate] папка глоссариев не прочитана', { dir: GLOSSARY_DIR, error: err.message });
        return glossaries;
    }
    for (const file of files.sort()) {
        const key = file.replace(/\.json$/, '');
        try {
            const spec = JSON.parse(fs.readFileSync(path.join(GLOSSARY_DIR, file), 'utf8'));
            // Карта направлений — не словарь терминов, а указание, какие
            // словари брать в комнате этого типа.
            if (file === DIRECTIONS_FILE) {
                for (const [dir, list] of Object.entries(spec)) {
                    if (Array.isArray(list)) glossaries.byDirection[dir] = list;
                }
                if (spec.withSubjects && typeof spec.withSubjects === 'object') {
                    for (const [dir, list] of Object.entries(spec.withSubjects)) {
                        if (Array.isArray(list)) glossaries.withSubjects[dir] = list;
                    }
                }
                continue;
            }
            glossaries.subjects[key] = spec.pairs || {};
            glossaries.titles[key] = spec.title || key;
            glossaries.match[key] = Array.isArray(spec.match) ? spec.match : [];
        } catch (err) {
            log?.warn('[Translate] глоссарий не прочитан', { file, error: err.message });
        }
    }
    log?.info('[Translate] глоссарии загружены', {
        наборы: Object.keys(glossaries.subjects),
        направления: Object.keys(glossaries.byDirection),
    });
    return glossaries;
}

const normSubject = (x) =>
    String(x || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .trim();

// Какие наборы терминов берём в комнате. Главное — предметы педагога (кабинет
// знает их по урокам за год, 07.12): тип комнаты у математики, ИЗО, языков и
// дошкольного один и тот же, и по нему словарь не выбрать. Набор берётся, если
// название предмета совпадает с одним из его «match» или содержит его
// («классическая гитара» — «гитара»). Порядок — по предметам, самый частый
// первым: при совпадении ключа выигрывает раньше взятый. К ним — базовые наборы
// направления (withSubjects в directions.json: музыке — общий).
//
// Предметы неизвестны или ни один не узнан — как раньше: по направлению
// (оно же тип комнаты) из directions.json; направления нет в карте — только
// общий набор.
function setsFor(direction, subjects, log) {
    const all = loadGlossaries(log);
    const subj = (subjects || []).map(normSubject).filter(Boolean);
    const matched = [];
    for (const s of subj) {
        for (const [key, names] of Object.entries(all.match)) {
            if (matched.includes(key)) continue;
            if (names.some((m) => (m = normSubject(m)) && (s === m || s.includes(m)))) matched.push(key);
        }
    }
    if (matched.length) {
        const base = all.withSubjects[String(direction || '')] || [];
        return [...new Set([...base, ...matched])];
    }
    const named = all.byDirection[String(direction || '')];
    if (Array.isArray(named)) return named;
    return all.subjects.common ? ['common'] : [];
}

// Словарь для пары языков «откуда → куда» в комнате этого направления и с
// этими предметами педагога.
function glossaryFor(fromLang, toLang, direction, log, subjects) {
    const all = loadGlossaries(log);
    if (!fromLang || !toLang || fromLang === toLang) return null;

    const out = {};
    for (const key of setsFor(direction, subjects, log)) {
        const pairs = key && all.subjects[key];
        if (!pairs) continue;
        const direct = pairs[`${fromLang}-${toLang}`];
        if (direct) {
            for (const [term, translated] of Object.entries(direct)) if (!(term in out)) out[term] = translated;
            continue;
        }
        // обратного направления в файле нет — строим из прямого
        const back = pairs[`${toLang}-${fromLang}`];
        if (!back) continue;
        for (const [term, translated] of Object.entries(back)) {
            if (!(translated in out)) out[translated] = term;
        }
    }
    const n = Object.keys(out).length;
    return n ? out : null;
}

// Имена участников — в словарь переводчика (урок Виктории 13.12: ученика «Baz»
// распознавание слышало как «Bass/Pass», и перевод выходил «Основание»,
// «Проход»). Живой замер 14.12: со словарём { Baz: 'Баз' } распознаётся «Baz»
// и переводится «Баз»; имя-слово «Will» → «Уилл», а «I will» остаётся «я …» —
// обычную речь словарь имён не портит. Имя пишется так, как его ждёт каждая
// сторона: латиницей для английского (и прочих латинских), кириллицей для
// русского и украинского; китайскому — как написано.
const CYR_LANGS = new Set(['ru', 'uk', 'be', 'bg', 'sr', 'mk', 'kk']);
const NONLATIN_LANGS = new Set(['zh', 'ja', 'ko', 'ar', 'he', 'th', 'hi']);
const UK_TO_LAT = {
    а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ye', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'yi',
    й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh',
    ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ь: '', ю: 'yu', я: 'ya', "'": '', '’': '',
};
const RU_TO_LAT = { ...UK_TO_LAT, г: 'g', и: 'i', ё: 'yo', ъ: '', ы: 'y', э: 'e' };
function cyrToLat(word) {
    // школа украинская: по умолчанию украинские правила (Ганна → Hanna); русские —
    // только при чисто русских буквах (Фёдор, Эмма)
    const uk = !/[ёъыэ]/i.test(word);
    const map = uk ? UK_TO_LAT : RU_TO_LAT;
    let s = word.toLowerCase().replace(/ія$/, 'ia').replace(/ия$/, 'ia'); // Вікторія → Viktoria, Мария → Maria
    s = [...s].map((ch) => (ch in map ? map[ch] : ch)).join('');
    return s.charAt(0).toUpperCase() + s.slice(1);
}
const LAT_DIGRAPHS = [
    ['shch', 'щ'], ['sch', 'ш'], ['sh', 'ш'], ['ch', 'ч'], ['zh', 'ж'], ['kh', 'х'], ['ts', 'ц'], ['th', 'т'],
    ['ph', 'ф'], ['ck', 'к'], ['ya', 'я'], ['yu', 'ю'], ['yo', 'ё'], ['ee', 'и'], ['oo', 'у'], ['qu', 'кв'],
];
const LAT_ONE = {
    a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х', i: 'и', j: 'дж', k: 'к', l: 'л', m: 'м',
    n: 'н', o: 'о', p: 'п', q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'у', x: 'кс', y: 'и', z: 'з',
};
function latToCyr(word, lang) {
    const w = word.toLowerCase();
    let out = '';
    for (let i = 0; i < w.length; ) {
        const dg = LAT_DIGRAPHS.find(([l]) => w.startsWith(l, i));
        if (dg) {
            out += dg[1];
            i += dg[0].length;
            continue;
        }
        const ch = w[i];
        const next = w[i + 1] || '';
        if (ch === 'c') out += /[eiy]/.test(next) ? 'с' : 'к';
        else if (ch === 'e' && i === 0) out += 'э';
        else if (ch === 'y' && /[aeiou]/.test(next)) out += 'й';
        else out += ch in LAT_ONE ? LAT_ONE[ch] : ch;
        i++;
    }
    if (lang === 'uk') out = out.replace(/и/g, 'і').replace(/^э/, 'е');
    return out.charAt(0).toUpperCase() + out.slice(1);
}
// { как сказано на языке говорящего: как написать на языке слушателя }
function namePhrases(names, source, target) {
    const out = {};
    if (!target || source === target) return out;
    const formFor = (lang, lat, cyr) =>
        CYR_LANGS.has(lang) ? cyr : NONLATIN_LANGS.has(lang) ? null : lat;
    const words = new Set();
    for (const n of names || []) {
        for (const w of String(n || '').split(/[\s,.;:()«»"]+/)) {
            if (w.length >= 2 && w.length <= 30 && /^[\p{L}'’-]+$/u.test(w)) words.add(w);
        }
    }
    for (const w of [...words].slice(0, 40)) {
        const isLat = /^[A-Za-z'’-]+$/.test(w);
        const isCyr = /^[\u0400-\u04ff'’-]+$/.test(w);
        if (!isLat && !isCyr) continue;
        const lat = isLat ? w : cyrToLat(w);
        const cyr = isCyr ? w : latToCyr(w, target === 'uk' ? 'uk' : 'ru');
        const to = NONLATIN_LANGS.has(target) ? (isLat ? w : lat) : formFor(target, lat, cyr);
        if (!to) continue;
        // как прозвучит у говорящего: язык неизвестен — обе письменности
        const from = source ? [formFor(source, lat, isCyr ? w : latToCyr(w, source === 'uk' ? 'uk' : 'ru'))] : [lat, cyr];
        // украинское имя в русской речи распознаётся по-русски: Вікторія → Виктория
        if (source === 'ru' && isCyr && /[іїє]/i.test(w)) from.push(w.replace(/і/g, 'и').replace(/ї/g, 'и').replace(/є/g, 'е').replace(/І/g, 'И'));
        for (const f of from) if (f && !(f in out)) out[f] = to;
    }
    return out;
}

// На каком языке сказано — по письменности. Этого хватает: кириллица,
// иероглифы и латиница различаются надёжно, а английский с французским нам
// различать не нужно — они оба латиница и оба «не русский, не китайский».
//
// Зачем. Если говорящий перешёл на язык слушателя, переводить нечего, но
// поставщик всё равно может озвучить фразу заново, и она дублирует живую речь
// (заход 24.11: Иван объявил себя англоговорящим, перешёл на русский — и
// переводчик повторил его по-русски поверх). У Qwen для этого есть
// same_language_skip_options, но версия 3.8 его не поддерживает; у OpenAI
// такое поведение встроено.
function scriptOf(text) {
    const t = String(text || '');
    if (/[\u4e00-\u9fff]/.test(t)) return 'zh';
    if (/[\u0400-\u04ff]/.test(t)) return 'ru';
    if (/[A-Za-z]/.test(t)) return 'latin';
    return null;
}

const scriptForTarget = (target) => (target === 'zh' ? 'zh' : target === 'ru' ? 'ru' : 'latin');

// Письменность фразы — по большинству букв, а не по первой попавшейся. Раньше
// решал каждый распознанный кусочек: одно английское слово («OK», название) в
// русской речи — и сервер считал, что педагог перешёл на язык студента, и глушил
// голос перевода, пока не придёт снова кириллица (урок Виктории Шевченко 07.12:
// «сказано latin» посреди русской речи). Букв мало или перевеса нет — не решаем.
const SCRIPT_MIN_LETTERS = 8;
const SCRIPT_MAJORITY = 0.65;
function majorityScript(text) {
    const t = String(text || '');
    const n = {
        zh: (t.match(/[\u4e00-\u9fff]/g) || []).length * 2, // иероглиф — как два знака
        ru: (t.match(/[\u0400-\u04ff]/g) || []).length,
        latin: (t.match(/[A-Za-z]/g) || []).length,
    };
    const total = n.zh + n.ru + n.latin;
    if (total < SCRIPT_MIN_LETTERS) return null;
    const [best, count] = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
    return count / total >= SCRIPT_MAJORITY ? best : null;
}

// ---------- звук без слов: инструмент ----------
//
// Оригинал говорящего у слушателя, которому его переводят голосом, всегда
// приглушён, и громко звучит, только если это не речь — инструмент (Иван,
// 07.12: «идти от обратного: всегда занижаем, а если НЕ речь — стабильно
// нормальный уровень»). Раньше было наоборот: громко, пока поставщик не
// заметит речь, — и начало каждой фразы звучало в полную силу.
//
// «Не речь» — звук, который держится 2,5 с почти без перерыва, когда детектор
// речи поставщика молчит и ни одного слова не распознано. Щелчок, шорох,
// стук — короткие и до 2,5 с сплошного звука не дотягивают, громкость из-за
// них не прыгает. Ждать одних слов мало: поставщик отдаёт их к концу фразы, и
// фраза в 2,5 с успевала сойти за инструмент (стенд 07.12). А его детектор
// речи на ноты не срабатывает (стенд: 0,7 с на первой ноте и тишина всю
// игру) — по нему и отличаем. Обратно — как только распознано слово или 2 с
// тишины (инструмент замолчал).
const TONE_DB = -42; // громче — звук есть (кусок 100 мс)
const TONE_WIN = 25; // окно 2,5 с
const TONE_ACTIVE = 21; // из них со звуком — не меньше 84 %
const TONE_WORDS_MS = 2500; // и ни одного слова за окно
const TONE_VAD_QUIET_MS = 1500; // детектор речи молчит не меньше
const TONE_VAD_STUCK_MS = 6000; // «речь» так долго и ни одного слова в ней — ложная тревога
const TONE_WARM_MS = 2000; // сессия только открылась — детектор ещё не слышал начала
const TONE_QUIET = 20; // 2 с тишины — инструмент замолчал
// Играл и заговорил: слова поставщик отдаёт через 2 с и позже, а его детектор
// речи на ноте срабатывает лишь мельком (стенд: 0,7 с). Держится дольше —
// это речь, уводим вниз, не дожидаясь слов.
const TONE_VAD_SPEECH_MS = 1200;

class ToneWatch {
    constructor(now = Date.now) {
        this.now = now;
        this.win = [];
        this.music = false;
        this.wordsAt = 0;
        this.quietRun = 0;
        this.toldAt = 0;
        this.vadOn = false;
        this.vadAt = 0;
        this.sessionAt = 0;
    }
    // детектор речи поставщика: 'start' | 'stop'
    vad(state) {
        if (state !== 'start' && state !== 'stop') return;
        this.vadOn = state === 'start';
        this.vadAt = this.now();
    }
    // открылась сессия поставщика для этого говорящего
    opened() {
        this.sessionAt = this.now();
    }
    // распознаны слова — это речь; вернёт true, если состояние сменилось
    words() {
        this.wordsAt = this.now();
        if (!this.music) return false;
        this.music = false;
        return true;
    }
    // очередной кусок звука; db — его уровень, dBFS
    chunk(db) {
        const active = db > TONE_DB;
        this.win.push(active);
        if (this.win.length > TONE_WIN) this.win.shift();
        this.quietRun = active ? 0 : this.quietRun + 1;
        const now = this.now();
        if (this.music) {
            const speaking = this.vadOn && now - this.vadAt >= TONE_VAD_SPEECH_MS && now - this.vadAt <= TONE_VAD_STUCK_MS;
            if (this.quietRun < TONE_QUIET && !speaking) return false;
            this.music = false;
            return true;
        }
        if (this.win.length < TONE_WIN || now - this.wordsAt < TONE_WORDS_MS) return false;
        if (now - this.sessionAt < TONE_WARM_MS) return false;
        // залип — только если в этой «речи» не прозвучало ни слова: монолог в
        // 9 с поставщик держит одной речью, и без этого он сходил за инструмент
        const vadStuck = this.vadOn && now - this.vadAt > TONE_VAD_STUCK_MS && this.wordsAt < this.vadAt;
        if ((this.vadOn && !vadStuck) || (!this.vadOn && now - this.vadAt < TONE_VAD_QUIET_MS)) return false;
        if (this.win.filter(Boolean).length < TONE_ACTIVE) return false;
        this.music = true;
        return true;
    }
}

// ---------- звук прежде всего ----------
//
// Решение Ивана 07.12: «приоритет у нас на звук, и перевод к нему относится.
// Если не хватает — уменьшаем частоту кадров демонстрации; когда её нет —
// снижаем качество своего видео». Звук урока идёт WebRTC, и браузер его бережёт
// сам; а микрофон переводчику — отдельным TCP-каналом, о котором WebRTC не знает:
// забитый видео канал отдаёт его рывками. По опозданию кусков (t) видно, хватает
// ли канала. Раз в 5 с: 90 % кусков за 5 с опоздали на 250 мс и больше — ступень
// вниз (потолок видео говорящего ниже, показ экрана — реже кадры); 30 с ровно
// (меньше 120 мс) — ступень обратно.
const EASE_CAPS = [null, 2500000, 1200000, 600000]; // потолок отправки видео; null — обычный
const EASE_FPS = [null, 5, 2, 1]; // кадров в секунду у показа экрана; null — как было
const EASE_LATE_MS = 250;
const EASE_CLEAN_MS = 120;
const EASE_BACK_MS = 30000;

class EaseGuard {
    constructor(now = Date.now) {
        this.now = now;
        this.level = 0;
        this.samples = []; // [когда пришёл, задержка]
        this.cleanSince = now();
        this.lastStep = now();
    }
    // задержка куска: приход минус снятие (часы клиента и сервера разные — считаем от наименьшей)
    add(delay) {
        const t = this.now();
        this.samples.push([t, delay]);
        while (this.samples.length && t - this.samples[0][0] > 120000) this.samples.shift();
    }
    // раз в 5 с; вернёт новую ступень, если она сменилась, иначе null
    step() {
        const t = this.now();
        if (t - this.lastStep < 5000) return null;
        this.lastStep = t;
        const recent = this.samples.filter(([at]) => t - at <= 5000).map(([, d]) => d);
        if (recent.length < 20) return null;
        let base = Infinity;
        for (const [, d] of this.samples) if (d < base) base = d;
        const late = recent.map((d) => d - base).sort((a, b) => a - b);
        const p90 = late[Math.floor(late.length * 0.9)];
        if (p90 >= EASE_LATE_MS) {
            this.cleanSince = t;
            if (this.level >= EASE_CAPS.length - 1) return null;
            this.level++;
            return this.level;
        }
        if (p90 >= EASE_CLEAN_MS) {
            this.cleanSince = t;
            return null;
        }
        if (this.level > 0 && t - this.cleanSince >= EASE_BACK_MS) {
            this.level--;
            this.cleanSince = t;
            return this.level;
        }
        return null;
    }
}

// ---------- голос перевода полегче: 16 кГц ----------
//
// Голос перевода приходит от поставщика PCM16 24 кГц; в base64 это ~510 кбит/с
// на один голос — втрое больше голоса участника в Opus. На слабой сети TCP с
// таким потоком сам даёт рывки поверх поставщика (записка моба ВЕБУ-08.12 §3;
// Иван: «увеличивать задержку из-за несжатого потока — непозволительная
// роскошь»). Клиент, который это умеет, просит в translateJoin voiceRate 16000
// и voiceBin: голос ему — 16 кГц двоичным, вдвое легче. Голосу 16 кГц хватает.
//
// Перевод частоты 24 → 16 кГц: на каждые 1,5 входных отсчёта — один выходной,
// окно-синк с отсечкой 7,6 кГц (выше — уже было бы наложение) и окном Блэкмана,
// по 16 отсчётов в обе стороны. Состояние живёт между кусками — на стыках нет
// щелчков.
const DOWN_K = 16;
const DOWN_FC = 7600 / 24000;
function downKernel(frac) {
    const h = new Float32Array(2 * DOWN_K);
    for (let j = 0; j < 2 * DOWN_K; j++) {
        const t = j - (DOWN_K - 1) - frac; // от −K+1 до K
        const x = 2 * DOWN_FC * t;
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
        const w = 0.42 + 0.5 * Math.cos((Math.PI * t) / DOWN_K) + 0.08 * Math.cos((2 * Math.PI * t) / DOWN_K);
        h[j] = 2 * DOWN_FC * sinc * Math.max(0, w);
    }
    return h;
}
const DOWN_KERNELS = [downKernel(0), downKernel(0.5)];

class Down16 {
    constructor() {
        this.hist = new Float32Array(0);
        this.pos = 0; // где во входе следующий выходной отсчёт
    }
    // buf — PCM16 LE 24 кГц; вернёт PCM16 LE 16 кГц
    push(buf) {
        const n = buf.length >> 1;
        const x = new Float32Array(this.hist.length + n);
        x.set(this.hist);
        for (let i = 0; i < n; i++) x[this.hist.length + i] = buf.readInt16LE(i * 2) / 32768;
        const out = [];
        while (this.pos + DOWN_K < x.length) {
            const i0 = Math.floor(this.pos);
            const h = DOWN_KERNELS[this.pos - i0 >= 0.25 ? 1 : 0];
            let y = 0;
            for (let j = 0; j < 2 * DOWN_K; j++) {
                const idx = i0 - (DOWN_K - 1) + j;
                if (idx >= 0) y += x[idx] * h[j];
            }
            out.push(y);
            this.pos += 1.5;
        }
        const drop = Math.max(0, Math.floor(this.pos) - DOWN_K);
        this.hist = x.slice(drop);
        this.pos -= drop;
        const res = Buffer.alloc(out.length * 2);
        for (let i = 0; i < out.length; i++) res.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(out[i] * 32767))), i * 2);
        return res;
    }
}

// Уровень куска PCM16 (base64), dBFS
function dbOfPcm(b64) {
    try {
        const buf = Buffer.from(b64, 'base64');
        const n = buf.length >> 1;
        if (!n) return -120;
        let sum = 0;
        for (let i = 0; i < n; i++) {
            const v = buf.readInt16LE(i * 2) / 32768;
            sum += v * v;
        }
        return 10 * Math.log10(sum / n + 1e-12);
    } catch {
        return -120;
    }
}

// ---------- сессия с поставщиком ----------
//
// Одна на пару «говорящий → целевой язык». Держится открытой, пока участник в
// комнате: соединение само по себе не тарифицируется, а тишину поставщик
// отфильтровывает своим определением речи (TRANSLATE.md §3.1).

// Голос перевода. Автоподбора по полу говорящего у поставщика нет, зато есть
// клонирование: он снимает голос с речи говорящего и говорит похожим — значит
// и пол совпадает сам. Доплаты за это нет, тарификация прежняя, по токенам.
// Пока клон не готов, звучит голос по умолчанию.
//
// Клон копирует и акцент: английская речь с русским акцентом так же прозвучит
// и в переводе (Иван, 24.11). Это свойство клонирования, а не сбой, — кому
// мешает, выбирает женский или мужской голос.
const VOICES = { female: 'Tina', male: 'Andre' };

// Ход разговора и скорость голоса — по замеру 27.11 на живых записях Ивана
// (TRANSLATE.md §10.4), решение Ивана: «1.15 — естественно звучит».
//
// server_vad вместо speaker_detection (умолчание поставщика для 3.8):
// первый звук стабильно на секунду раньше (2,4 против 3,4 с в девяти прогонах
// из девяти), и нет фиксированного порога 0,5, ниже которого звук «не доходит
// до модели» — по документации, — а с ним и тихое начало фразы. Распознавать
// говорящих нам незачем: у каждого говорящего своя сессия.
//
// speech_rate в документации 3.8 нет, но поставщик его принимает и применяет.
// Без него голос перевода длиннее самой речи: на монологе 42 с — 53 с, и
// студент дослушивает педагога через 12–17 с после того, как тот замолчал;
// с 1,15 — 40,6 с, через 3–4 с. Дальше 1,15 речь уже не ускоряется (1,25 дал
// ту же длину), а 1,2 на китайском «звучит как молотящий робот» (Иван).
//
// Оба — переменными окружения, чтобы откатить без выкладки кода.
const TURN = () => {
    const t = String(process.env.TRANSLATE_TURN || 'server_vad').trim();
    return t === 'speaker_detection' ? t : 'server_vad';
};
// Перебивание у поставщика (interrupt_response) — выключено (решение Ивана 07.12:
// «дети будут перебивать просто так, а потерять половину предложения будет
// обидно»). У каждого говорящего своя сессия, и чужая речь в неё попадает разве
// что из динамика сквозь эхоподавление — тогда перебивание обрывало бы перевод
// самого педагога. Пользы от него в нашей схеме нет. TRANSLATE_INTERRUPT=true —
// вернуть.
const INTERRUPT = () => String(process.env.TRANSLATE_INTERRUPT || '').trim() === 'true';
// Подвижный темп (записка моба ВЕБУ-09.12 §2.3, решение Ивана 09.12): у поставщика
// просим 1,0 (голос почти без дыр), ускоряем сами до 1,2 без смены высоты, пока голос
// идёт с запасом (MontemeetTempo.js). TRANSLATE_TEMPO=adaptive — включить; по
// умолчанию выключено: как было, 1,15 у поставщика. Включать — после прогонов на стенде
// и прослушивания (Иван).
const TEMPO = () => String(process.env.TRANSLATE_TEMPO || '').trim() === 'adaptive';
const SPEECH_RATE = () => {
    const v = Number(process.env.TRANSLATE_SPEECH_RATE || 1.15);
    return Number.isFinite(v) && v >= 0.5 && v <= 2 ? v : 1.15;
};

// Выравнивание громкости голоса перевода. Готовый голос педагога у поставщика
// звучит на 5–10 дБ тише штатных: средняя громкость речи −24…−25 дБFS против
// −15 у Tina и −20 у Andre (записи зонда 01.12, montemeet-app
// samples/live-01.12/golos). Иван, 07.12: «голос-дубль заметно тише обычного».
// Выравниваем здесь, на сервере, — так ровно звучит и в вебе, и в приложении.
// Своя подстройка у каждой сессии (у неё один голос): громкость речи копим
// по окнам 50 мс, где звучит речь, и тянем к цели; пики — мягким ограничителем.
const VOICE_TARGET_DB = -17; // между Tina и Andre
const VOICE_WIN = 1200; // 50 мс при 24 кГц
const VOICE_SPEECH_DB = -45; // тише — пауза, в оценку не берём
const VOICE_GAIN_MIN = 0.5;
const VOICE_GAIN_MAX = 4; // +12 дБ — больше не тянем: так поднимется и шум
const VOICE_KNEE = 0.89; // −1 дБFS: выше — мягкое ограничение

function makeLeveler() {
    const target = Math.pow(10, VOICE_TARGET_DB / 10); // мощность
    const speechFloor = Math.pow(10, VOICE_SPEECH_DB / 10);
    let power = null; // накопленная мощность речи
    let gain = 1;
    return function level(b64) {
        const buf = Buffer.from(b64, 'base64');
        const n = buf.length >> 1;
        if (!n) return b64;
        const x = new Float32Array(n);
        for (let i = 0; i < n; i++) x[i] = buf.readInt16LE(i * 2) / 32768;
        let sum = 0;
        let cnt = 0;
        for (let i = 0; i + VOICE_WIN <= n; i += VOICE_WIN) {
            let e = 0;
            for (let j = i; j < i + VOICE_WIN; j++) e += x[j] * x[j];
            e /= VOICE_WIN;
            if (e > speechFloor) {
                sum += e;
                cnt++;
            }
        }
        if (cnt) {
            const p = sum / cnt;
            // первые куски задают уровень сразу — иначе начало прозвучит тихо
            power = power === null ? p : power * 0.85 + p * 0.15;
            const want = Math.min(VOICE_GAIN_MAX, Math.max(VOICE_GAIN_MIN, Math.sqrt(target / power)));
            gain = power === p ? want : gain + (want - gain) * 0.3;
        }
        if (Math.abs(gain - 1) < 0.02) return b64;
        const out = Buffer.alloc(n * 2);
        for (let i = 0; i < n; i++) {
            let y = x[i] * gain;
            const a = Math.abs(y);
            if (a > VOICE_KNEE) y = Math.sign(y) * (VOICE_KNEE + (1 - VOICE_KNEE) * Math.tanh((a - VOICE_KNEE) / (1 - VOICE_KNEE)));
            out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(y * 32767))), i * 2);
        }
        return out.toString('base64');
    };
}

class Session {
    constructor({
        roomId,
        fromId,
        fromName,
        source,
        target,
        direction,
        subjects,
        names,
        voice,
        readyVoice,
        textOnly,
        log,
        onText,
        onVoice,
        onFail,
        onSpeech,
        onWords,
        onScript,
    }) {
        this.voice = voice || 'clone';
        // Только текст, без голоса: речь студента студенту (решение Ивана
        // 01.12). Поставщик это умеет — зонд 01.12, TRANSLATE.md §12.2а:
        // втрое дешевле и не занимает очередь голоса у слушателя.
        this.textOnly = !!textOnly;
        this.roomId = roomId;
        this.fromId = fromId;
        this.fromName = fromName;
        this.target = target;
        this.source = source || null; // язык говорящего — нужен для глоссария
        this.direction = direction || null; // направление комнаты: от него словарь
        this.subjects = Array.isArray(subjects) ? subjects : []; // предметы педагога — главное для словаря
        this.names = Array.isArray(names) ? names : []; // имена в комнате — тоже в словарь
        this.readyVoice = readyVoice || null; // заранее созданный голос { id, model }
        this.log = log;
        this.onText = onText;
        this.onVoice = onVoice;
        this.onFail = onFail;
        // Поставщик сам замечает начало речи — задолго до перевода. По этому
        // знаку слушатель приглушает оригинал с начала фразы (Иван, 07.12).
        this.onSpeech = onSpeech;
        this.onWords = onWords; // любые распознанные слова — речь, а не инструмент
        this.onScript = onScript; // сменилась письменность речи: (говорит ли на языке слушателя)
        this.level = makeLeveler();
        // подвижный темп: выход растяжки — в onVoice с временем прихода исходного куска
        this.pacer = TEMPO() && !textOnly ? new TempoPacer((buf, at) => this.onVoice?.(buf.toString('base64'), at)) : null;
        this.heardInTurn = false;

        this.ws = null;
        this.ready = false;
        this.closed = false;
        this.queued = [];
        this.sentSec = 0;
        this.openedAt = 0;
        this.reopenAt = 0;
        this.open();
    }

    open() {
        if (this.closed) return;
        // Не чаще раза в 5 с: у поставщика предел на число подключений в минуту
        const now = Date.now();
        if (now < this.reopenAt) return;
        this.reopenAt = now + 5000;
        this.openedAt = now;
        this.ready = false;

        let ws;
        try {
            ws = new WebSocket(`${url()}?model=${model()}`, { headers: { Authorization: `Bearer ${key()}` } });
        } catch (err) {
            this.log?.warn('[Translate] не удалось открыть сессию', { error: err.message });
            return;
        }
        this.ws = ws;

        ws.on('open', () => {
            const translation = { language: this.target };
            // имена участников — поверх словаря предмета: ученик «Base» — имя, не «основание»
            const g = {
                ...(glossaryFor(this.source, this.target, this.direction, this.log, this.subjects) || {}),
                ...namePhrases(this.names, this.source, this.target),
            };
            if (Object.keys(g).length) translation.corpus = { phrases: g };

            const session = {
                output_modalities: this.textOnly ? ['text'] : ['text', 'audio'],
                translation,
                audio: { input: { turn_detection: { type: TURN(), interrupt_response: INTERRUPT() } } },
            };
            if (this.textOnly) {
                // голоса нет — ни скорости, ни выбора голоса не нужно
            } else if (TEMPO()) {
                // подвижный темп: поставщику — естественная скорость, ускоряем сами
            } else if (SPEECH_RATE() !== 1) session.speech_rate = SPEECH_RATE();
            if (this.textOnly) {
                // см. выше
            } else if (this.voice === 'clone' && this.readyVoice && this.readyVoice.model === model()) {
                // Готовый голос: снимать образец на уроке не нужно, и задержки
                // от этого нет. Модель сверяем: голос привязан к ней, и после
                // смены модели старый не подойдёт (26.11).
                //
                // Идентификатор — в audio.output.voice, а не в session.voice
                // (заход 01.12: Иван слышал вместо своего голоса женский Tina).
                // С 27.11 в настройке есть audio (ход разговора), и поставщик
                // заполняет audio.output.voice своим умолчанием Tina — оно и
                // звучит, а session.voice молча пропускается. Зонд 01.12
                // (montemeet-app tools/golos_klon_zond.cjs): id в session.voice —
                // подтверждение «output.voice: Tina», тон 300 Гц, как у Tina;
                // id в audio.output.voice — подтверждён он, тон 175 Гц.
                session.enable_voice_clone = true;
                session.voice_clone_options = { frequency: 'never' };
                session.audio.output = { voice: this.readyVoice.id };
            } else if (this.voice === 'clone') {
                // Голос снимается с речи говорящего один раз, в начале сессии.
                // Сначала стояло 'always' — снимать перед каждым ответом; на
                // живом уроке это дало лишние паузы перед каждой фразой и срывы
                // воспроизведения (Иван, 24.11): поставщик успевает снять
                // образец, и только потом говорит. 'once' — его же значение по
                // умолчанию, и голос остаётся тем же на весь разговор.
                session.enable_voice_clone = true;
                session.voice_clone_options = { frequency: 'once' };
                session.voice = 'default'; // при клонировании обязан быть такой
            } else if (VOICES[this.voice]) {
                // audio уже несёт настройку хода разговора — не затирать
                session.audio.output = { voice: VOICES[this.voice] };
            }
            ws.send(JSON.stringify({ type: 'session.update', session }));

            // Ответа ждём с оглядкой на часы. Поставщик может держать
            // соединение открытым и не прислать session.updated вовсе —
            // например, не понравилось поле в настройке. Тогда ready остаётся
            // false, закрытия нет, переоткрытия нет: тишина и пустые субтитры
            // до конца урока (разбор 25.11). Восемь секунд — с запасом: первый
            // голос приходит через 1,5-3,5 с (TRANSLATE.md §10.1).
            clearTimeout(this.readyTimer);
            this.readyTimer = setTimeout(() => {
                if (this.ready || this.closed) return;
                this.log?.warn('[Translate] поставщик не подтвердил настройку — переоткрываю', { room: this.roomId });
                try {
                    ws.close();
                } catch (e) {
                    /* уже закрыт */
                }
            }, 8000);
        });

        ws.on('message', (buf) => {
            let m;
            try {
                m = JSON.parse(buf.toString());
            } catch {
                return;
            }
            switch (m.type) {
                case 'session.updated': {
                    clearTimeout(this.readyTimer);
                    this.ready = true;
                    // Голос поставщик не проверяет и не отвергает — смотрим, какой
                    // он подтвердил. Готовый голос не встал — пишем: на слух это
                    // «женский вместо своего» (01.12).
                    const echoed = m.session?.audio?.output?.voice;
                    if (this.voice === 'clone' && this.readyVoice && echoed !== this.readyVoice.id) {
                        this.log?.warn('[Translate] поставщик не взял готовый голос', {
                            room: this.roomId,
                            from: this.fromName,
                            'звучит': echoed || '?',
                        });
                    }
                    for (const chunk of this.queued.splice(0, this.queued.length)) this.push(chunk);
                    break;
                }
                case 'input_audio_buffer.speech_started':
                    this.heardInTurn = false;
                    this.turnText = '';
                    this.onSpeech?.('start');
                    break;
                case 'input_audio_buffer.speech_stopped':
                    this.onSpeech?.('stop');
                    break;
                case 'conversation.item.input_audio_transcription.delta':
                    // первые распознанные слова фразы — речь точно есть, перевод будет
                    if (!this.heardInTurn && (m.delta || m.transcript)) {
                        this.heardInTurn = true;
                        this.onSpeech?.('text');
                    }
                // fallthrough
                case 'conversation.item.input_audio_transcription.completed': {
                    const text = m.transcript || m.delta || '';
                    if (!text) break;
                    this.onWords?.();
                    // текст фразы целиком: кусочки копим, «готово» приходит полным
                    this.turnText = m.type.endsWith('completed') ? text : (this.turnText || '') + text;
                    if (this.turnText.length > 300) this.turnText = this.turnText.slice(-300);
                    const said = majorityScript(this.turnText);
                    if (said && said !== this.heardScript) {
                        this.heardScript = said;
                        this.log?.info('[Translate] язык говорящего', {
                            room: this.roomId,
                            target: this.target,
                            сказано: said,
                            дублировать: said === scriptForTarget(this.target) ? 'нет' : 'переводим',
                        });
                        this.onScript?.(this.sameAsTarget());
                    }
                    if (m.type.endsWith('completed')) this.onText?.('heard', text);
                    break;
                }
                case 'response.audio_transcript.delta':
                // в сессии «только текст» перевод приходит этим событием, а не
                // audio_transcript (зонд 01.12)
                case 'response.text.delta':
                    if (m.delta && !this.sameAsTarget()) this.onText?.('translated', m.delta);
                    break;
                case 'response.audio.delta':
                    if (m.delta && !this.sameAsTarget()) {
                        // at — когда кусок пришёл от поставщика (записка моба 09.12 §2.1):
                        // по промежуткам at клиент отличит дыру у поставщика от дыры в пути
                        const at = Date.now();
                        const leveled = this.level(m.delta);
                        if (this.pacer) this.pacer.push(Buffer.from(leveled, 'base64'), at);
                        else this.onVoice?.(leveled, at);
                    }
                    break;
                case 'error':
                    this.log?.warn('[Translate] ошибка сессии', {
                        room: this.roomId,
                        target: this.target,
                        message: m.error?.message,
                    });
                    break;
                default:
                    break;
            }
        });

        // Обрыв — обычное дело: поставщик рвёт соединение, когда накопилось
        // много звука без смыслового результата. На музыкальном уроке с паузами
        // это основной сценарий, поэтому просто открываем заново (§3.1).
        const reopen = () => {
            if (this.closed) return;
            this.ready = false;
            this.ws = null;
            // Ждём ровно столько, сколько осталось до разрешённой попытки.
            // Фиксированная секунда упиралась в ограничение по частоте и
            // возвращалась, ничего не перепланировав: сессия числилась живой,
            // звук копился и выбрасывался, перевод замолкал до конца урока
            // (разбор 25.11). Нижняя граница обязательна — иначе забьём
            // поставщика и получим запрет по частоте подключений.
            setTimeout(() => this.open(), Math.max(1000, this.reopenAt - Date.now()));
        };
        ws.on('close', reopen);
        ws.on('error', (err) => {
            this.log?.warn('[Translate] сессия отвалилась', { room: this.roomId, error: err.message });
            try {
                ws.close();
            } catch {
                /* уже закрыт */
            }
        });
    }

    // Говорят ли уже на языке слушателя. Пока ничего не услышали — переводим:
    // лучше лишняя фраза, чем проглоченная.
    sameAsTarget() {
        return this.heardScript !== null && this.heardScript === scriptForTarget(this.target);
    }

    push(b64) {
        if (this.closed) return;
        if (!this.ready || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
            // Копим немного, пока сессия поднимается: иначе теряется начало фразы
            if (this.queued.length < 50) this.queued.push(b64);
            return;
        }
        this.sentSec += Buffer.byteLength(b64, 'base64') / 2 / 16000 || 0;
        if (overLimit(this.sentSec)) {
            this.onFail?.('limit');
            this.stop();
            return;
        }
        try {
            this.ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: b64 }));
        } catch (err) {
            this.log?.warn('[Translate] не отправилось', { error: err.message });
        }
    }

    stop() {
        if (this.closed) return;
        this.closed = true;
        if (this.pacer) {
            this.pacer.stop();
            const st = this.pacer.stats;
            if (st.inS > 0) {
                this.log?.info('[Translate] подвижный темп', {
                    room: this.roomId,
                    'голос, с': Math.round(st.inS * 10) / 10,
                    'после растяжки, с': Math.round(st.outS * 10) / 10,
                    'темп наибольший': Math.round(st.alphaMax * 100) / 100,
                    'процессор, мс': Math.round(st.cpuMs),
                });
            }
        }
        clearTimeout(this.readyTimer);
        const ws = this.ws;
        this.ws = null;
        if (!ws) return;
        try {
            // Закрывать сокет сразу нельзя: поставщик не узнает, что звук
            // кончился, и остаток перевода пропадёт.
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'session.finish' }));
            setTimeout(() => {
                try {
                    ws.close();
                } catch {
                    /* уже закрыт */
                }
            }, 500);
        } catch {
            /* уже закрыт */
        }
    }
}

// ---------- участники и комнаты ----------

const roomsState = new Map(); // roomId -> { peers: Map(socketId -> {lang, name}), sessions: Map(key -> Session), sec }

function stateOf(roomId) {
    if (!roomsState.has(roomId)) {
        // Голос держим отдельно для речи педагога и для речи студента: это разные
        // люди, и одинаковый голос на обе стороны путает — слушателю не понятно,
        // кого ему сейчас переводят (Иван, 24.11).
        //
        // Умолчание для педагога — 'clone', и с 27.11 оно значит «у каждого
        // педагога свой голос»: записанный заранее, если есть, иначе готовый по
        // его полу (voiceFor ниже). Голос — по аккаунту, а не по комнате (записка
        // моба ВЕБУ-27.11 §2): педагог в чужой комнате звучит собой, а при двух
        // педагогах у каждого свой. Клона со снятием образца на ходу здесь нет —
        // он стоит почти двух лишних секунд на первой фразе (24.11, 26.11).
        // Явный выбор ведущим женского или мужского — для всех педагогов.
        roomsState.set(roomId, {
            peers: new Map(),
            sessions: new Map(),
            sec: 0,
            voices: { teacher: 'clone', student: 'female' },
            // Ведущий перевода — тот ведущий, кто его включил (записка моба
            // ВЕБУ-27.11 §4, решение Ивана: второй педагог получает выбор
            // первого, а правки в своей панели — только себе). Его выбор языков
            // помним, чтобы раздать его и тем, кто войдёт позже.
            lead: null, // socket.id
            leadName: '',
            teacherLang: '',
            studentLang: '',
            // Язык, который студент выбрал себе сам, — по имени, чтобы пережил
            // переподключение. Раньше любая правка педагога в панели (язык
            // студента, голос) раздавала всем студентам общий язык и затирала
            // выбранный (найдено 01.12). Пустая строка — «без перевода».
            own: new Map(), // имя -> язык
            // Что сервер назначил студенту последним: браузер, приняв язык от
            // педагога, сам присылает translateJoin с ним же — по этому и
            // отличаем «принял назначенное» от «выбрал своё».
            assigned: new Map(), // имя -> язык
            // Голос перевода студента — тот, что педагог выбрал ему раньше и
            // что запомнило его устройство (Иван, 07.12: «студент позже будет
            // снова входить на урок с этого же устройства — подставлять ему
            // выбранный голос»). Браузер студента сообщает его сам
            // (translateMyVoice). Нет записи — общий голос студентов.
            voiceOf: new Map(), // имя -> 'female' | 'male'
            // В каком виде слать голос перевода этому слушателю (translateJoin
            // voiceRate / voiceBin, 08.12): id сокета -> { rate, bin }.
            voiceFmt: new Map(),
            // Кому переводить: всем студентам или выбранным (решение Ивана
            // 01.12). «Выбранным» — только тем, кому педагог поставил язык в
            // списке участников. На концерте умолчание «выбранным»: язык нужен
            // одному-двум гостям, а не всему залу, и микрофоны выступающих
            // переводчику ни к чему.
            mode: montemeetProfiles.forRoom(roomId)?.roles === 'concert' ? 'selected' : 'all',
        });
    }
    return roomsState.get(roomId);
}

// Перевод в комнате ведёт кто-то другой, и он ещё в переводе.
function leadOther(st, socketId) {
    return !!st.lead && st.lead !== socketId && st.peers.has(st.lead);
}

// Что можно выбрать каждой стороне. «Голос говорящего» студенту не предлагаем
// (Иван, 26.11): его образца заранее никто не записывал, и поставщик снимал бы
// его на уроке — задержка на каждой фразе. Панели его уже не показывают, а
// сервер не принимает — на случай старого клиента.
const VOICE_CHOICES = { teacher: ['clone', 'female', 'male'], student: ['female', 'male'] };

// Голос, которым переводится речь студента: запомненный его устройством, иначе общий.
function studentVoiceOf(st, name) {
    return st.voiceOf.get(name) || st.voices.student;
}
// Что показать педагогу в панели как голос студента: если у всех студентов
// один голос — его; разные или студентов нет — общий.
function shownStudentVoice(st, names) {
    const set = new Set(names.map((n) => studentVoiceOf(st, n)));
    return set.size === 1 ? [...set][0] : st.voices.student;
}

// Голос педагога-говорящего: его комната — по почте входа, нет почты — комната,
// где идёт урок (как раньше). Записанный голос годится, только если он под ту
// же модель, что в сессии.
function voiceFor(email, roomId) {
    const own = montemeetProfiles.roomOfEmail(email) || roomId;
    const ready = montemeetProfiles.presenterVoiceId(own);
    return {
        ready: ready && ready.id && ready.model === model() ? ready : null,
        gender: montemeetProfiles.presenterVoice(own) || 'female',
    };
}

// Кому нужен перевод речи этого участника и как. Переводим на каждый язык
// остальных, отличный от его. Голосом — если говорит ведущий или среди
// слушателей этого языка есть ведущий: перевод всегда в обе стороны, педагог
// слышит студента. Студенту студента — только текстом (решение Ивана 01.12):
// голос перевода у слушателя играется одной очередью, и перевод соседа вставал
// бы перед переводом педагога — главное для студента запаздывало.
function targetsFor(st, fromId) {
    const from = st.peers.get(fromId);
    if (!from) return [];
    const out = new Map(); // язык -> нужен ли голос
    for (const [id, p] of st.peers) {
        if (id === fromId || !p.lang || p.lang === from.lang) continue;
        out.set(p.lang, out.get(p.lang) || !!from.presenter || !!p.presenter);
    }
    return [...out].map(([lang, voice]) => ({ lang, voice, key: `${fromId}->${lang}${voice ? '' : '#text'}` }));
}

// Язык студента при раздаче ведущим: свой (выбрал сам или поставил ему педагог
// в списке участников), иначе — общий, если переводим всем, и никакого, если
// только выбранным. Пустой — «без перевода»: такого не включаем.
function studentLangOf(st, name, others) {
    if (st.own.has(name)) return st.own.get(name);
    return st.mode === 'all' ? others : '';
}

// Что видит педагог в списке участников: у каждого студента — язык, на который
// его переводят сейчас или переведут при включении, и режим «всем / выбранным».
// Шлём всем ведущим комнаты: метки в списке у второго педагога тоже нужны, пусть
// и только для показа.
function choicesFor(st, room) {
    const students = room.filter((p) => !p.presenter);
    return {
        mode: st.mode,
        studentLang: st.studentLang,
        on: !!st.lead && st.peers.has(st.lead),
        // голос студентов для значков панели (07.12)
        studentVoice: shownStudentVoice(st, students.map((p) => p.name)),
        people: students.map((p) => ({
            id: p.id,
            name: p.name,
            lang: st.peers.get(p.id)?.lang ?? studentLangOf(st, p.name, st.studentLang) ?? '',
            own: st.own.has(p.name),
            voice: studentVoiceOf(st, p.name),
        })),
    };
}
function broadcastChoices(io, roomId, room) {
    const st = roomsState.get(roomId);
    if (!st || !room) return;
    const payload = choicesFor(st, room);
    for (const p of room) if (p.presenter) io.to(p.id).emit('translateChoices', payload);
}

function broadcastState(io, roomId) {
    const st = stateOf(roomId);
    // Признак ведущего в списке нужен студенту: по нему его панель показывает
    // язык педагога — выбрать его студент не может, но видеть должен, иначе
    // непонятно, на какой язык его переводят (Иван, 24.11).
    const peers = [...st.peers.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        lang: p.lang,
        presenter: !!p.presenter,
    }));
    for (const id of st.peers.keys()) {
        io.to(id).emit('translateState', {
            on: true,
            lang: st.peers.get(id).lang,
            peers,
            voices: {
                teacher: st.voices.teacher,
                student: shownStudentVoice(st, peers.filter((p) => !p.presenter).map((p) => p.name)),
            },
            spentSec: Math.round(st.sec),
            presenter: !!st.peers.get(id).presenter,
            // кто ведёт перевод и что он выбрал — панель второго педагога
            // показывает это, а не своё сохранённое
            lead: id === st.lead,
            leadName: st.leadName,
            teacherLang: st.teacherLang,
            studentLang: st.studentLang,
        });
    }
}

function register({ io, socket, roomId, peerName, log, isPresenter, peersInRoom, email, onEase }) {
    if (!enabled() || !allowedRoom(roomId)) return;

    // Сразу говорим устройству, что перевод в этой комнате есть, — чтобы оно не
    // гадало. Клиент до 24.11 выяснял это пробой `translateJoin` с повтором, и
    // тому, кого педагог впускал из зала ожидания позже 18 секунд, попытки уже
    // кончались: обработчики к нему приходили, а кнопка не появлялась (стенд
    // 24.11, после починки самой регистрации).
    try {
        socket.emit('mmTranslateReady', {
            presenter: !!isPresenter?.(),
            // какие языки сервер примет: панель показывала все, а сервер молча
            // отвергал лишние, и перевод оставался на прежнем языке — выглядело
            // как «немецкий даёт английский» (Иван, 24.11)
            langs: [...langs()],
            // Есть ли у педагога этой комнаты заранее созданный голос. Панель до
            // включения перевода о выборе сервера не знает — свой голос она шлёт
            // сама, из значков, — так что умолчание ей нужно сказать заранее,
            // иначе серверное останется неиспользованным.
            ownVoice: !!voiceFor(email?.(), roomId).ready,
            // Какой голос считает умолчанием сам сервер. Нужен панели, когда
            // своего голоса нет: кнопку «голос говорящего» она тогда прячет, а
            // если в памяти браузера остался прежний выбор «как говорящий» —
            // ставит вместо него этот (Иван, 26.11).
            voice: (() => {
                const chosen = stateOf(roomId).voices.teacher;
                if (chosen !== 'clone') return chosen;
                const v = voiceFor(email?.(), roomId);
                return v.ready ? 'clone' : v.gender;
            })(),
            // Звук переводчику можно слать двоичным, а не base64 (07.12): на
            // четверть меньше трафика. Клиент шлёт двоичный, только если сервер
            // это сказал — старому серверу двоичный не понять.
            bin: true,
        });
    } catch (e) {
        /* сокет уже ушёл — ничего страшного */
    }

    // Ведущим — кто в комнате и на каком языке; вошёл новый студент — и он в
    // списке. Чуть позже: комната должна успеть записать вошедшего.
    setTimeout(() => {
        try {
            broadcastChoices(io, roomId, peersInRoom?.() || []);
        } catch (e) {
            /* комнаты уже нет */
        }
    }, 800);

    // Перевод в комнате уже идёт — вошедшего включаем сразу, с выбором ведущего
    // перевода: педагогу — язык педагога, остальным — язык студента. Второй
    // педагог «при подключении получает выбор первого» (решение Ивана 27.11).
    // Раньше вошедший позже включения сидел без перевода, пока ведущий что-нибудь
    // не поменял в своей панели.
    try {
        const st = roomsState.get(roomId);
        if (st && st.lead && st.peers.has(st.lead) && !st.peers.has(socket.id)) {
            const lang = isPresenter?.() ? st.teacherLang : studentLangOf(st, peerName, st.studentLang);
            if (lang && langs().has(lang)) {
                if (!isPresenter?.()) st.assigned.set(peerName, lang);
                socket.emit('translateTurnOn', { lang });
            }
        }
    } catch (e) {
        /* сокет уже ушёл */
    }

    socket.on('translateJoin', ({ lang, voiceRate, voiceBin } = {}, cb) => {
        const want = String(lang || '').trim();
        // голос перевода полегче — если клиент умеет (записка моба ВЕБУ-08.12 §3)
        if (langs().has(want)) {
            stateOf(roomId).voiceFmt.set(socket.id, { rate: Number(voiceRate) === 16000 ? 16000 : 24000, bin: voiceBin === true });
        }
        if (!langs().has(want)) {
            // Пустой язык — это проба «есть ли перевод в комнате». Отвечаем и
            // заодно говорим, ведущий ли спрашивает: от этого зависит, покажет
            // ли ему браузер управление за всех.
            return cb?.({ error: 'язык не разрешён', presenter: !!isPresenter?.() });
        }
        const st = stateOf(roomId);
        // Студент выбрал не тот язык, что ему назначили, — это его выбор, и
        // следующая правка педагога его не затрёт. Вернулся к общему — снова
        // идёт за педагогом.
        if (!isPresenter?.()) {
            if (want === st.studentLang) st.own.delete(peerName);
            else if (st.assigned.get(peerName) !== want) st.own.set(peerName, want);
            st.assigned.set(peerName, want);
        }
        st.peers.set(socket.id, { lang: want, name: peerName, presenter: !!isPresenter?.() });
        log?.info('[Translate] участник включил перевод', { room: roomId, peer: peerName, lang: want });
        broadcastState(io, roomId);
        if (!isPresenter?.()) broadcastChoices(io, roomId, peersInRoom?.() || []);
        cb?.({ ok: true, lang: want });
    });

    // Инструмент или речь у этого говорящего — тем, кому его переводят голосом
    // (translateTone { music }). Пока звучит инструмент — каждые 5 с повтор:
    // слушатель мог войти посреди игры.
    const tone = new ToneWatch();
    const tellTone = (st) => {
        const me = st.peers.get(socket.id);
        if (!me) return;
        tone.toldAt = Date.now();
        for (const [id, p] of st.peers) {
            if (id === socket.id || !p.lang || p.lang === me.lang || !(me.presenter || p.presenter)) continue;
            io.to(id).emit('translateTone', { from: peerName, id: socket.id, music: tone.music });
        }
    };

    // Насколько ровно доходит микрофон говорящего (урок Виктории Шевченко 07.12:
    // у студента голос перевода то появлялся, то пропадал на полуслоге; педагог
    // при этом показывала экран). Звук переводчику идёт не через WebRTC, а
    // отдельным TCP-каналом, и забитый картинкой канал отдаёт его рывками.
    // Клиент ставит время снятия (t); задержка куска минус наименьшая за окно —
    // насколько он опоздал. Раз в 30 с — в журнал, если опаздывало заметно.
    const flow = { at: Date.now(), delays: [] };
    // ступень «звук прежде всего» этого говорящего (EaseGuard)
    const ease = new EaseGuard();
    const setEase = (level) => {
        ease.level = level;
        log?.info('[Translate] звук прежде всего', {
            room: roomId,
            peer: peerName,
            ступень: level,
            'потолок видео, бит/с': EASE_CAPS[level] || 'обычный',
            'кадров экрана': EASE_FPS[level] || 'как было',
        });
        try {
            onEase?.(EASE_CAPS[level]);
        } catch (e) {
            log?.warn('[Translate] потолок видео не сменился', { error: e.message });
        }
        io.to(socket.id).emit('mmEase', { level, fps: EASE_FPS[level] });
    };
    const noteFlow = () => {
        const d = flow.delays;
        flow.delays = [];
        flow.at = Date.now();
        if (d.length < 50) return;
        const min = Math.min(...d);
        const late = d.map((x) => x - min).sort((a, b) => a - b);
        const p95 = late[Math.floor(late.length * 0.95)];
        const max = late[late.length - 1];
        if (p95 < 250 && max < 600) return;
        log?.warn('[Translate] микрофон говорящего доходит рывками', {
            room: roomId,
            peer: peerName,
            кусков: d.length,
            'опоздание 95%, мс': p95,
            'опоздание макс, мс': max,
        });
    };

    socket.on('translateAudio', ({ audio: raw, t } = {}) => {
        if (!raw) return;
        // двоичный (новый веб) или base64 (приложение, старый веб)
        const audio = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) || raw instanceof ArrayBuffer ? Buffer.from(raw).toString('base64') : null;
        if (!audio) return;
        const st = stateOf(roomId);
        if (!st.peers.has(socket.id)) return;
        if (typeof t === 'number' && Number.isFinite(t)) {
            flow.delays.push(Date.now() - t);
            if (Date.now() - flow.at >= 30000) noteFlow();
            ease.add(Date.now() - t);
            const level = ease.step();
            if (level !== null) setEase(level);
        }
        if (tone.chunk(dbOfPcm(audio)) || (tone.music && Date.now() - tone.toldAt > 5000)) {
            if (tone.music !== tone.lastLogged) {
                tone.lastLogged = tone.music;
                log?.info('[Translate] звук говорящего', { room: roomId, peer: peerName, это: tone.music ? 'инструмент' : 'речь или тишина' });
            }
            tellTone(st);
        }
        if (overLimit(st.sec)) return;

        const targets = targetsFor(st, socket.id);
        const wanted = new Set(targets.map((t) => t.key));

        // Собеседник сменил язык — прежняя сессия больше не нужна. Раньше она
        // висела до таймаута поставщика («Response stream timeout», заход
        // 24.11) и зря занимала подключение. То же, когда сессия сменила вид:
        // на этот язык пришёл педагог — нужен голос, ушёл — хватит текста.
        for (const [k, session] of st.sessions) {
            if (!k.startsWith(`${socket.id}->`) || wanted.has(k)) continue;
            session.stop();
            st.sessions.delete(k);
            log?.info('[Translate] сессия больше не нужна, закрыта', { room: roomId, сессия: k.slice(k.indexOf('->') + 2) });
        }

        const fromPresenter = !!st.peers.get(socket.id)?.presenter;
        for (const { lang: target, voice: withVoice, key: sessionKey } of targets) {
            let session = st.sessions.get(sessionKey);
            if (!session) {
                // Голос этого педагога: «свой» — записанный заранее или по его
                // полу; явный выбор ведущим женского или мужского — для всех.
                const teacherVoice = (() => {
                    const chosen = st.voices.teacher;
                    if (chosen !== 'clone') return { voice: chosen, ready: null };
                    const v = voiceFor(email?.(), roomId);
                    return v.ready ? { voice: 'clone', ready: v.ready } : { voice: v.gender, ready: null };
                })();
                // Пишем, с каким языком и голосом открываем сессию: при
                // переключении языков педагог слышал английский вместо
                // выбранного (Иван, 24.11), а поставщик языки принимает —
                // проверено зондом. Значит смотреть надо на то, что просим мы.
                log?.info('[Translate] открываю сессию', {
                    room: roomId,
                    from: peerName,
                    'на язык': target,
                    голос: withVoice ? (isPresenter?.() ? teacherVoice.voice : studentVoiceOf(st, peerName)) : 'нет, только текст',
                    словари: setsFor(
                        montemeetProfiles.forRoom(roomId)?.name || null,
                        montemeetProfiles.subjectsOf(roomId),
                        log
                    ).join(', ') || 'нет',
                    ход: TURN(),
                    перебивание: INTERRUPT() ? 'да' : 'нет',
                    скорость: TEMPO() ? 'подвижная 1,0–1,2' : SPEECH_RATE(),
                });
                tone.opened();
                let down16 = new Down16(); // голос этой сессии в 16 кГц — для тех, кто просил
                session = new Session({
                    roomId,
                    fromId: socket.id,
                    fromName: peerName,
                    source: st.peers.get(socket.id)?.lang || null,
                    target,
                    // Направление комнаты — её профиль в реестре: кабинет
                    // выводит его из направления педагога, так что словарь
                    // определён заранее и выбирать на уроке нечего.
                    direction: montemeetProfiles.forRoom(roomId)?.name || null,
                    // Предметы педагога комнаты (по урокам за год) — по ним
                    // словарь: математике свой, ИЗО свой (07.12).
                    subjects: montemeetProfiles.subjectsOf(roomId),
                    // имена всех в комнате — словарём переводчику (урок Виктории 13.12)
                    names: (peersInRoom?.() || []).map((p) => p.name),
                    // готовый голос берём только для речи педагога: он его и
                    // записывал
                    readyVoice: isPresenter?.() ? teacherVoice.ready : null,
                    voice: isPresenter?.() ? teacherVoice.voice : studentVoiceOf(st, peerName),
                    textOnly: !withVoice,
                    log,
                    onText: (kind, text) => {
                        // Слушателям — только перевод. «Что услышали» уходило и
                        // им, и веб показал речь собеседника строкой «Вы» (Иван,
                        // 07.12); по протоколу оно только говорящему.
                        for (const [id, p] of st.peers) {
                            if (kind !== 'heard' && id !== socket.id && p.lang === target) {
                                io.to(id).emit('translateText', { from: peerName, kind, text });
                            }
                        }
                        // говорящему возвращаем только «что услышали»: по нему
                        // видно, правильно ли его разобрали. Сессий у его речи
                        // столько, сколько языков у слушателей, и каждая шлёт
                        // своё «услышали» — говорящему хватит одного: от первой
                        // его сессии (07.12, свои субтитры в панели).
                        if (kind === 'heard') {
                            const first = [...st.sessions.keys()].find((k) => k.startsWith(`${socket.id}->`));
                            if (!first || first === sessionKey) {
                                io.to(socket.id).emit('translateText', { from: peerName, kind, text });
                            }
                        }
                    },
                    // слова распознаны — это речь, не инструмент
                    onWords: () => {
                        if (tone.words()) tellTone(st);
                    },
                    // Говорит ли он сейчас на языке слушателя: тогда переводить
                    // нечего, и глушить его оригинал нельзя (Иван, 07.12: «
                    // приглушается собеседник, говорящий на языке педагога»).
                    onScript: (same) => {
                        for (const [id, p] of st.peers) {
                            if (id !== socket.id && p.lang === target) {
                                io.to(id).emit('translateTone', { from: peerName, id: socket.id, mine: same });
                            }
                        }
                    },
                    // Начало речи — тем, кому этот перевод придёт голосом; и
                    // детектору инструмента: пока поставщик слышит речь — не он.
                    onSpeech: (state) => {
                        tone.vad(state);
                        if (!withVoice) return;
                        for (const [id, p] of st.peers) {
                            if (id !== socket.id && p.lang === target && (fromPresenter || p.presenter)) {
                                io.to(id).emit('translateSpeech', { from: peerName, state });
                            }
                        }
                    },
                    onVoice: (b64, at) => {
                        // Голос — ведущим, а от ведущего — всем: студенту
                        // студента только текст, даже если сессия голосовая
                        // ради педагога того же языка.
                        // Каждому — в его виде: 24 кГц base64 (как было), а кто
                        // просил — 16 кГц и/или двоичным. Каждый вид считаем
                        // один раз на кусок.
                        const listeners = [];
                        for (const [id, p] of st.peers) {
                            if (id !== socket.id && p.lang === target && (fromPresenter || p.presenter)) {
                                listeners.push([id, st.voiceFmt.get(id) || { rate: 24000, bin: false }]);
                            }
                        }
                        if (!listeners.length) return;
                        const made = {};
                        const raw24 = () => (made.raw24 ||= Buffer.from(b64, 'base64'));
                        let raw16 = null;
                        if (listeners.some(([, f]) => f.rate === 16000)) raw16 = down16.push(raw24());
                        else down16 = new Down16(); // никому не нужно — следующий раз с чистого листа
                        for (const [id, f] of listeners) {
                            let audio;
                            if (f.rate === 16000) audio = f.bin ? raw16 : (made.b64_16 ||= raw16.toString('base64'));
                            else audio = f.bin ? raw24() : b64;
                            io.to(id).emit('translateVoice', { from: peerName, audio, rate: f.rate, at });
                        }
                    },
                    onFail: (reason) => {
                        log?.warn('[Translate] перевод выключен', { room: roomId, reason });
                        // Убираем сессии этого говорящего из карты: закрытая
                        // сессия оставалась в ней навсегда, новая не создавалась,
                        // и включить перевод обратно было нельзя, пока все не
                        // выйдут из комнаты (разбор 25.11).
                        for (const [k, s2] of st.sessions) {
                            if (!k.startsWith(`${socket.id}->`)) continue;
                            try {
                                s2.stop();
                            } catch (e) {
                                /* уже закрыта */
                            }
                            st.sessions.delete(k);
                        }
                        for (const id of st.peers.keys()) io.to(id).emit('translateState', { on: false, reason });
                    },
                });
                st.sessions.set(sessionKey, session);
            }
            session.push(audio);
        }
        st.sec += Buffer.byteLength(audio, 'base64') / 2 / 16000;
    });

    // Ведущий включает перевод за всех и выбирает язык каждому. На уроке у
    // педагога заняты руки, а студент может и не найти кнопку — поэтому всё
    // управление собрано у него (решение Ивана 24.11).
    // Параметр нарочно НЕ langs: так называется функция разрешённых языков
    // выше, и одноимённый параметр её затенял — «langs is not a function»,
    // перевод не включался вовсе (заход 24.11).
    // Ведущий выбирает голос перевода: клон говорящего, женский или мужской.
    socket.on('translateVoiceMode', ({ side = 'teacher', voice } = {}, cb) => {
        if (!isPresenter?.()) return cb?.({ error: 'только ведущий' });
        const which = side === 'student' ? 'student' : 'teacher';
        const want = String(voice || '').trim();
        if (!VOICE_CHOICES[which].includes(want)) return cb?.({ error: 'нет такого голоса' });
        const st = stateOf(roomId);
        if (leadOther(st, socket.id)) return cb?.({ error: `перевод ведёт ${st.leadName}`, leadName: st.leadName });
        if (st.voices[which] === want) return cb?.({ ok: true, side: which, voice: want });
        st.voices[which] = want;
        // Сессии переоткроются с новым голосом: сменить его на ходу поставщик
        // не обещает, настройку ждут до первого звука. Закрываем только те,
        // чья сторона изменилась, — чужой разговор рвать незачем.
        const presenterIds = new Set((peersInRoom?.() || []).filter((p) => p.presenter).map((p) => p.id));
        for (const [key, session] of st.sessions) {
            const fromId = key.slice(0, key.indexOf('->'));
            const sideOfSession = presenterIds.has(fromId) ? 'teacher' : 'student';
            if (sideOfSession !== which) continue;
            session.stop();
            st.sessions.delete(key);
        }
        // Голос студентов педагог выбрал сам — он и становится голосом
        // каждого, кто сейчас в комнате, и его устройство запоминает выбор до
        // следующего урока (translateMyVoice).
        if (which === 'student') {
            for (const p of (peersInRoom?.() || []).filter((x) => !x.presenter)) {
                st.voiceOf.set(p.name, want);
                io.to(p.id).emit('translateMyVoice', { voice: want });
            }
            broadcastChoices(io, roomId, peersInRoom?.() || []);
        }
        log?.info('[Translate] ведущий сменил голос перевода', { room: roomId, side: which, voice: want });
        cb?.({ ok: true, side: which, voice: want });
    });

    // Студент вошёл, и его устройство помнит голос, который педагог выбрал
    // ему раньше (07.12). Ведущим — не нужно: свой голос педагог выбирает сам.
    socket.on('translateMyVoice', ({ voice } = {}, cb) => {
        const want = String(voice || '').trim();
        if (isPresenter?.()) return cb?.({ error: 'только студент' });
        if (!VOICE_CHOICES.student.includes(want)) return cb?.({ error: 'нет такого голоса' });
        const st = stateOf(roomId);
        if (studentVoiceOf(st, peerName) !== want) {
            // его сессии переоткроются уже с этим голосом
            for (const [key, session] of st.sessions) {
                if (!key.startsWith(`${socket.id}->`)) continue;
                session.stop();
                st.sessions.delete(key);
            }
        }
        st.voiceOf.set(peerName, want);
        log?.info('[Translate] голос студента с его устройства', { room: roomId, peer: peerName, voice: want });
        broadcastChoices(io, roomId, peersInRoom?.() || []);
        cb?.({ ok: true, voice: want });
    });

    socket.on('translateForAll', ({ on = true, me = '', others = '', voice = '', langs: wanted = {} } = {}, cb) => {
        if (!isPresenter?.()) {
            log?.info('[Translate] не ведущий пытался включить перевод за всех', { room: roomId, peer: peerName });
            return cb?.({ error: 'только ведущий' });
        }
        const st = stateOf(roomId);
        // Перевод уже ведёт другой ведущий — его выбор не переписываем: раньше
        // панель второго педагога слала это на каждую правку и затирала выбор
        // первого (записка §4). Выключенный перевод включает любой ведущий.
        if (leadOther(st, socket.id)) {
            log?.info('[Translate] перевод ведёт другой ведущий', { room: roomId, peer: peerName, lead: st.leadName });
            return cb?.({ error: `перевод ведёт ${st.leadName}`, leadName: st.leadName });
        }
        if (voice && typeof voice === 'object') {
            for (const which of ['teacher', 'student']) {
                if (VOICE_CHOICES[which].includes(voice[which])) st.voices[which] = voice[which];
            }
        } else if (VOICE_CHOICES.student.includes(voice)) {
            st.voices.teacher = st.voices.student = voice; // прежний вид запроса
        }
        const known = wanted && typeof wanted === 'object' ? wanted : {};

        if (!on) {
            for (const [, s] of st.sessions) s.stop();
            st.sessions.clear();
            const ids = [...st.peers.keys()];
            st.peers.clear();
            for (const id of ids) io.to(id).emit('translateState', { on: false, reason: 'ведущий выключил' });
            st.lead = null;
            st.leadName = '';
            log?.info('[Translate] ведущий выключил перевод за всех', { room: roomId });
            broadcastChoices(io, roomId, peersInRoom?.() || []);
            return cb?.({ ok: true, on: false });
        }

        // Языки раздаём по списку комнаты, а не по тому, что прислал браузер:
        // на момент нажатия он ещё никого не знает — состояние перевода
        // приходит позже, и команда уходила одному себе (заход 24.11).
        st.lead = socket.id;
        st.leadName = peerName;
        if (langs().has(me)) st.teacherLang = me;
        if (langs().has(others)) st.studentLang = others;
        // Ведущим — язык педагога, остальным — язык студента. Раньше язык
        // педагога получал только включивший, и второй педагог слышал перевод
        // на язык студента (записка §4).
        const room = peersInRoom?.() || [];
        const plan = new Map();
        for (const p of room) {
            const teacherSide = p.id === socket.id || p.presenter;
            // студенту — его собственный выбор, если он есть, иначе общий
            const lang = teacherSide ? me : studentLangOf(st, p.name, others);
            if (!teacherSide && lang) st.assigned.set(p.name, lang);
            if (lang && langs().has(lang)) plan.set(p.id, { lang, name: p.name, presenter: !!p.presenter });
        }
        // то, что браузер прислал поимённо, имеет приоритет
        for (const [id, lang] of Object.entries(known)) {
            if (langs().has(lang)) plan.set(id, { lang, name: plan.get(id)?.name || '' });
        }

        let set = 0;
        for (const [id, { lang, name, presenter }] of plan) {
            const was = st.peers.get(id);
            st.peers.set(id, { lang, name: was?.name || name || '', presenter: !!(was?.presenter || presenter) });
            if (id !== socket.id) io.to(id).emit('translateTurnOn', { lang });
            set++;
        }
        // Студент, которому по новому плану перевод не положен (выбранным —
        // а он не выбран, или педагог поставил ему «без перевода»), выходит.
        for (const p of room) {
            if (p.presenter || plan.has(p.id) || !st.peers.has(p.id)) continue;
            dropListener(st, p.id, 'педагог выключил вам перевод');
        }
        broadcastState(io, roomId);
        broadcastChoices(io, roomId, room);
        log?.info('[Translate] ведущий включил перевод за всех', { room: roomId, участников: set });
        cb?.({ ok: true, on: true, set });
    });

    // Убрать студента из перевода: его сессии закрыть, ему сказать.
    function dropListener(st, id, reason) {
        st.peers.delete(id);
        for (const [k, s2] of st.sessions) {
            if (!k.startsWith(`${id}->`)) continue;
            s2.stop();
            st.sessions.delete(k);
        }
        io.to(id).emit('translateState', { on: false, reason });
    }

    // Кому переводить: всем или выбранным (решение Ивана 01.12). Меняет ведущий
    // перевода; при идущем переводе состав сразу пересобирается.
    socket.on('translateMode', ({ mode } = {}, cb) => {
        if (!isPresenter?.()) return cb?.({ error: 'только ведущий' });
        if (mode !== 'all' && mode !== 'selected') return cb?.({ error: 'нет такого режима' });
        const st = stateOf(roomId);
        if (leadOther(st, socket.id)) return cb?.({ error: `перевод ведёт ${st.leadName}`, leadName: st.leadName });
        st.mode = mode;
        const room = peersInRoom?.() || [];
        if (st.lead && st.peers.has(st.lead)) {
            for (const p of room) {
                if (p.presenter) continue;
                const lang = studentLangOf(st, p.name, st.studentLang);
                const was = st.peers.get(p.id);
                if (lang && langs().has(lang)) {
                    if (was?.lang === lang) continue;
                    st.assigned.set(p.name, lang);
                    st.peers.set(p.id, { lang, name: p.name, presenter: false });
                    io.to(p.id).emit('translateTurnOn', { lang });
                } else if (was) {
                    dropListener(st, p.id, 'педагог выключил вам перевод');
                }
            }
            broadcastState(io, roomId);
        }
        log?.info('[Translate] кому переводить', { room: roomId, режим: mode });
        broadcastChoices(io, roomId, room);
        cb?.({ ok: true, mode });
    });

    // Язык одному студенту — из списка участников (решение Ивана 01.12). Пустой
    // язык — «без перевода». Помнится по имени, как и выбор самого студента, и
    // действует и до включения перевода: включится — с ним.
    socket.on('translateFor', ({ id, lang } = {}, cb) => {
        if (!isPresenter?.()) return cb?.({ error: 'только ведущий' });
        const st = stateOf(roomId);
        if (leadOther(st, socket.id)) return cb?.({ error: `перевод ведёт ${st.leadName}`, leadName: st.leadName });
        const room = peersInRoom?.() || [];
        const who = room.find((p) => p.id === id);
        if (!who || who.presenter) return cb?.({ error: 'нет такого студента' });
        const want = String(lang || '').trim();
        if (want && !langs().has(want)) return cb?.({ error: 'язык не разрешён' });
        st.own.set(who.name, want);
        if (st.lead && st.peers.has(st.lead)) {
            if (want) {
                st.assigned.set(who.name, want);
                st.peers.set(who.id, { lang: want, name: who.name, presenter: false });
                io.to(who.id).emit('translateTurnOn', { lang: want });
            } else if (st.peers.has(who.id)) {
                dropListener(st, who.id, 'педагог выключил вам перевод');
            }
            broadcastState(io, roomId);
        }
        log?.info('[Translate] язык студенту', { room: roomId, кому: who.name, язык: want || 'без перевода' });
        broadcastChoices(io, roomId, room);
        cb?.({ ok: true, id: who.id, lang: want });
    });

    // Голос одному студенту — из списка участников (Иван, 07.12: «голос для
    // каждого участника — нужная функция»). Как и общий выбор, его запоминает
    // устройство студента (translateMyVoice) — на следующем уроке тот же голос.
    socket.on('translateVoiceFor', ({ id, voice } = {}, cb) => {
        if (!isPresenter?.()) return cb?.({ error: 'только ведущий' });
        const st = stateOf(roomId);
        if (leadOther(st, socket.id)) return cb?.({ error: `перевод ведёт ${st.leadName}`, leadName: st.leadName });
        const room = peersInRoom?.() || [];
        const who = room.find((p) => p.id === id);
        if (!who || who.presenter) return cb?.({ error: 'нет такого студента' });
        const want = String(voice || '').trim();
        if (!VOICE_CHOICES.student.includes(want)) return cb?.({ error: 'нет такого голоса' });
        if (studentVoiceOf(st, who.name) !== want) {
            // его речь пойдёт уже этим голосом: сессии переоткроются
            for (const [key, session] of st.sessions) {
                if (!key.startsWith(`${who.id}->`)) continue;
                session.stop();
                st.sessions.delete(key);
            }
        }
        st.voiceOf.set(who.name, want);
        io.to(who.id).emit('translateMyVoice', { voice: want });
        log?.info('[Translate] голос студенту', { room: roomId, кому: who.name, голос: want });
        broadcastChoices(io, roomId, room);
        cb?.({ ok: true, id: who.id, voice: want });
    });

    const leave = () => {
        // перевод у него кончился — видео больше нечего уступать
        if (ease.level > 0) setEase(0);
        const st = roomsState.get(roomId);
        if (!st || !st.peers.has(socket.id)) return;
        st.peers.delete(socket.id);
        st.voiceFmt.delete(socket.id);
        for (const [k, s] of st.sessions) {
            if (k.startsWith(`${socket.id}->`)) {
                s.stop();
                st.sessions.delete(k);
            }
        }
        if (st.lead === socket.id) {
            // Ведущий перевода ушёл — ведёт другой ведущий из участников
            // перевода; ведущих не осталось — никто, и первый, кто пришлёт
            // «включить за всех», станет им (записка §4).
            const next = [...st.peers.entries()].find(([, p]) => p.presenter);
            st.lead = next ? next[0] : null;
            st.leadName = next ? next[1].name : '';
            log?.info('[Translate] ведение перевода перешло', { room: roomId, от: peerName, к: st.leadName || 'никому' });
        }
        // Состояние комнаты забываем, только когда в ней никого не осталось:
        // иначе с ним пропадали бы языки, поставленные студентам, и режим
        // «выбранным» — например, когда педагог на минуту переподключился.
        const others = (peersInRoom?.() || []).filter((p) => p.id !== socket.id);
        if (st.peers.size === 0 && others.length === 0) roomsState.delete(roomId);
        else broadcastState(io, roomId);
        log?.info('[Translate] участник вышел', { room: roomId, peer: peerName });
    };

    socket.on('translateLeave', leave);
    socket.on('disconnect', leave);
    // ушёл студент — из списков ведущих его тоже убрать (комната удаляет его чуть
    // позже нашего обработчика)
    socket.on('disconnect', () => {
        setTimeout(() => {
            try {
                const room = peersInRoom?.() || [];
                // Комната опустела — урок кончился: языки студентов и режим
                // «выбранным» забываем, следующий урок начинается с умолчаний.
                // Раньше это зависело от того, был ли последний ушедший в
                // переводе, и «выбранным» могло пережить урок (прогон 05.12).
                if (room.length === 0) {
                    const st = roomsState.get(roomId);
                    if (st) for (const [, s2] of st.sessions) s2.stop();
                    roomsState.delete(roomId);
                    return;
                }
                broadcastChoices(io, roomId, room);
            } catch (e) {
                /* комнаты уже нет */
            }
        }, 800);
    });
}

module.exports = {
    enabled,
    allowedRoom,
    register,
    maxSec,
    langs,
    setsFor,
    glossaryFor,
    makeLeveler,
    ToneWatch,
    namePhrases,
    dbOfPcm,
    majorityScript,
    EaseGuard,
    Down16,
};
