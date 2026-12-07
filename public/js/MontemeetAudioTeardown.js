'use strict';

/*
 * Montemeet: уборка звука при выходе из урока (07.12).
 *
 * Иван, 24.11 и снова 07.12: «по окончании встречи идёт зависший звук —
 * репитом, дребезгом». 24.11 при выходе стали первым делом глушить элементы
 * <audio> и <video>, но звуковые контексты страницы (перевод, индикатор
 * микрофона, выравнивание звука компьютера) так и оставались работать до
 * самого ухода со страницы. Safari, закрывая страницу с работающим звуковым
 * контекстом, может гонять последний кусочек звука по кругу — это и слышно как
 * «репит с дребезгом».
 *
 * Здесь: запоминаем каждый звуковой контекст страницы и закрываем все — при
 * выходе из урока (RoomClient.montemeetSilenceAll) и на уходе со страницы.
 * Подключён без defer, выше остальных: контексты создаются и до входа.
 */

(function () {
    const live = new Set();
    function wrap(name) {
        const Orig = window[name];
        if (typeof Orig !== 'function' || Orig.__mm) return;
        // Не класс-наследник, а обёртка: конструктор, вернувший объект, отдаёт
        // его как есть — new AudioContext() даёт настоящий контекст, instanceof
        // работает через общий prototype.
        const Wrapped = function (...args) {
            const ctx = new Orig(...args);
            live.add(ctx);
            return ctx;
        };
        Wrapped.prototype = Orig.prototype;
        Wrapped.__mm = true;
        try {
            Object.setPrototypeOf(Wrapped, Orig);
        } catch (e) {
            /* статических свойств нет — не беда */
        }
        window[name] = Wrapped;
    }
    try {
        wrap('AudioContext');
        wrap('webkitAudioContext');
    } catch (e) {
        /* что бы ни случилось — страница работает как раньше */
    }

    const states = () => [...live].map((c) => c.state);
    function closeAll() {
        const was = states();
        for (const c of live) {
            try {
                if (c.state !== 'closed') c.close();
            } catch (e) {
                /* уже закрыт */
            }
        }
        live.clear();
        return was;
    }

    window.MontemeetAudio = { states, closeAll };
    window.addEventListener('pagehide', () => closeAll());
})();
