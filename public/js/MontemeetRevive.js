'use strict';

/*
 * Montemeet: оживление собственной дорожки, когда она умерла.
 *
 * Заход 24.11 (Иван): «при подключениях продолжаются проблемы — то собеседник
 * не видит мою камеру, то звук. Встречается при каждом третьем заходе».
 * Лечилось всегда одинаково: выключить и снова включить устройство.
 *
 * Что происходит. Продюсер у нас остаётся живым, а дорожка под ним — нет:
 * трек уходит в ended или надолго в muted. Серверу при этом по-прежнему видно
 * «микрофон включён», и в журнале ровно так и было: mic: "on", heard: 0 —
 * звука нет, и никто об этом не узнаёт. Стоковая сверка (reconcileConsumers)
 * этого не лечит: она про ПРИЁМ и ходит раз в тридцать секунд.
 *
 * Лечим ПО СОБЫТИЮ, а не по часам (замечание Ивана 24.11: «если мы ловим
 * нездоровое состояние — тогда и надо передёргивать, а не раз в»). У дорожки
 * есть ended, mute и unmute: на ended реагируем сразу, на mute даём полторы
 * секунды — он бывает мгновенным при смене устройства и проходит сам.
 *
 * Опрос остаётся ровно для одного: подписаться на события новых дорожек.
 * Лечение из него не вызывается никогда.
 *
 * Это лечение симптома, и мы это знаем. Первопричина пока не найдена: в
 * мобильном приложении такого не наблюдается, значит дело не в сети и не в
 * сервере, а в том, как браузер держит захват. Поэтому каждый случай пишем в
 * журнал вместе с обстановкой — скрыта ли вкладка, давно ли менялся список
 * устройств, какое устройство было в дорожке; по этим записям и будем искать
 * причину.
 */

(function () {
    const HOOK_EVERY_MS = 2000; // только подписка на новые дорожки
    const MUTE_PATIENCE_MS = 1500; // mute бывает мгновенным — даём ему пройти
    const COOLDOWN_MS = 10000;
    const MAX_TRIES = 3;

    const KINDS = { audioType: 'audio', videoType: 'video' };
    const state = {
        audioType: { lastFix: 0, tries: 0, timer: null },
        videoType: { lastFix: 0, tries: 0, timer: null },
    };
    let lastDeviceChange = 0;
    // Когда дорожка умирает в первые секунды после входа — это разговор двух
    // захватов: страница держит поток для экрана выбора устройств, а комната
    // берёт свой. В приложении такого нет, там захват один, — и первопричину
    // мы ищем именно здесь (Иван, 24.11).
    const openedAt = Date.now();

    const say = (data) => {
        try {
            if (typeof MontemeetDiag !== 'undefined') MontemeetDiag.report?.('track', data);
        } catch (e) {
            /* журнал не обязателен */
        }
    };

    try {
        navigator.mediaDevices?.addEventListener?.('devicechange', () => (lastDeviceChange = Date.now()));
    } catch (e) {
        /* браузер не умеет — не беда */
    }

    const client = () => (typeof rc !== 'undefined' && rc && rc.isConnected && rc.isConnected() ? rc : null);

    function trackOf(r, kind) {
        try {
            const id = r.producerLabel.get(kind);
            if (!id) return null;
            const p = r.producers.get(id);
            return p && p.track ? p.track : null;
        } catch (e) {
            return null;
        }
    }

    // Человек считает устройство включённым ровно тогда, когда живёт продюсер:
    // выключая микрофон или камеру, клиент его закрывает. Отдельных флагов для
    // этого у клиента нет, и выдумывать их не нужно.
    function revive(kind, why, track) {
        const r = client();
        if (!r) return;
        const st = state[kind];
        const now = Date.now();
        // предел не ради расписания, а против шторма: если устройство занято
        // другим приложением, бесконечное передёргивание только мешает
        if (now - st.lastFix < COOLDOWN_MS || st.tries >= MAX_TRIES) return;
        st.lastFix = now;
        st.tries++;

        say({
            kind: KINDS[kind],
            state: why,
            fix: st.tries,
            hidden: !!document.hidden,
            afterDev: lastDeviceChange ? Math.round((now - lastDeviceChange) / 1000) : null,
            sinceOpen: Math.round((now - openedAt) / 1000),
            device: String((track && track.label) || '').slice(0, 40),
        });

        try {
            // устройство берём то же, что выбрано: иначе produce возьмёт
            // умолчательное и может молча сменить микрофон
            const sel = document.getElementById(kind === 'audioType' ? 'microphoneSelect' : 'videoSelect');
            r.closeThenProduce(kind, sel && sel.value ? sel.value : null);
        } catch (e) {
            /* не вышло — следующий случай попробуем снова */
        }
    }

    function hook(kind, track) {
        if (!track || track.mmRevive) return;
        track.mmRevive = true;
        const st = state[kind];

        track.addEventListener('ended', () => revive(kind, 'ended', track));

        track.addEventListener('mute', () => {
            clearTimeout(st.timer);
            st.timer = setTimeout(() => {
                // в фоне система глушит захват законно — это не поломка
                if (track.muted && !document.hidden) revive(kind, 'muted', track);
            }, MUTE_PATIENCE_MS);
        });

        track.addEventListener('unmute', () => {
            clearTimeout(st.timer);
            st.tries = 0; // ожила сама — счётчик попыток обнуляем
        });
    }

    setInterval(() => {
        const r = client();
        if (!r) return;
        for (const kind of Object.keys(KINDS)) hook(kind, trackOf(r, kind));
    }, HOOK_EVERY_MS);

    // Сервер говорит, что наш поток идёт пустым. Это третий случай, которого
    // события дорожки не ловят: она живая, не заглушена, а байтов в ней нет —
    // у собеседников замирает картинка или пропадает звук, и узнать об этом
    // раньше было неоткуда, кроме как от них самих (разбор 25.11). Лечим тем
    // же передёргиванием, с тем же холодком и пределом попыток.
    const MEDIA_TO_KIND = { mic: 'audioType', cam: 'videoType' };
    const listen = setInterval(() => {
        const r = client();
        if (!r || !r.socket) return;
        clearInterval(listen);
        r.socket.on('montemeetSilent', ({ media } = {}) => {
            const kind = MEDIA_TO_KIND[media];
            if (!kind) return; // экран и звук компьютера не трогаем
            revive(kind, 'silent', trackOf(r, kind));
        });
    }, 1000);

    // ---------- приём: видео собеседника стоит на заставке ----------
    //
    // Прогон Ивана с Сергеем 07.12: камера педагога у студента не показалась,
    // пока педагог не выключил и не включил её. Сервер при этом видел живой
    // поток педагога, приём студенту был создан и включён — картинка просто
    // не собиралась: скорее всего, до студента не дошёл опорный кадр, без
    // которого видео не начинается. Своего события у этого нет — ни у
    // отправителя, ни у получателя; заметить можно только по стоковой
    // заставке, которая гаснет на первом показанном кадре.
    //
    // Сторож получателя: видео собеседника дольше 4 с на заставке — смотрим,
    // что приходит. Элемент на паузе — запускаем. Пакеты идут, а кадров нет —
    // просим сервер выслать опорный кадр (дважды). Не помогло или пакетов нет
    // вовсе — просим хозяина камеры передёрнуть её. Только для видимых плиток:
    // скрытую плитку браузер может и не показывать, и дёргать из-за неё чужую
    // камеру нельзя. Каждый шаг сервер пишет в журнал (recv-stuck).
    const STUCK_AGE_MS = 4000;
    const STUCK_RESTART_AGE_MS = 8000;
    const STUCK_STEP_MS = 3000;
    const watched = new Map(); // consumerId -> { at, packets, step, stepAt }
    async function recvStats(consumer) {
        const out = { packets: 0, decoded: 0 };
        try {
            const rep = await consumer.getStats();
            rep.forEach((x) => {
                if (x.type === 'inbound-rtp' && (x.kind === 'video' || x.mediaType === 'video')) {
                    out.packets += x.packetsReceived || 0;
                    out.decoded += x.framesDecoded || 0;
                }
            });
        } catch (e) {
            /* статистики нет — решаем по тому, что видно */
        }
        return out;
    }
    setInterval(async () => {
        const r = client();
        if (!r || !r.consumers || !r.socket) return;
        const now = Date.now();
        for (const [cid, c] of r.consumers) {
            if (!c || c.kind !== 'video' || c.closed) continue;
            let st = watched.get(cid);
            if (!st) {
                watched.set(cid, { at: now, packets: 0, step: 0, stepAt: 0 });
                continue;
            }
            if (st.done) continue;
            const loader = document.getElementById(cid + '__loader');
            const el = document.getElementById(cid);
            if (!loader || !el || getComputedStyle(loader).display === 'none') {
                st.done = true; // показалось — дальше не следим
                continue;
            }
            if (now - st.at < STUCK_AGE_MS || c.paused) continue;
            const shown = el.getBoundingClientRect().width > 0;
            if (el.paused) el.play().catch(() => {});
            const { packets, decoded } = await recvStats(c);
            const flowing = packets > st.packets;
            st.packets = packets;
            if (!shown || now - st.stepAt < STUCK_STEP_MS || st.step >= 3) continue;
            let step = null;
            if (flowing && decoded === 0 && st.step < 2) step = 'keyframe';
            else if (now - st.at >= STUCK_RESTART_AGE_MS) step = 'restart';
            if (!step) continue;
            st.step = step === 'restart' ? 3 : st.step + 1;
            st.stepAt = now;
            r.socket.emit(
                'mmRecvStuck',
                { consumerId: cid, step, packets, decoded, sec: Math.round((now - st.at) / 1000) },
                () => {}
            );
        }
        for (const cid of watched.keys()) if (!r.consumers.has(cid)) watched.delete(cid);
    }, 2000);
})();
