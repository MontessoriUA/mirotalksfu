'use strict';

/*
 * Montemeet: лимит сессии — окна в вебе (решение Ивана 07.12; сервер —
 * app/src/MontemeetSessionLimit.js).
 *
 * Тестовая комната моба висела 22 часа: забытый участник один держит
 * соединение. Теперь сервер спрашивает того, кто в комнате один уже час:
 * «Остаться?» — и, если за 2 минуты ответа нет, выводит. А сессию комнаты
 * дольше 12 часов завершает для всех, предупредив за 5 минут.
 *
 * Здесь только окна: вопрос с обратным отсчётом (mmSessionCheck kind 'alone'
 * → «Остаться» шлёт mmSessionStay), предупреждение о 12 часах (kind 'total') и
 * понятная причина, когда сервер выводит по лимиту: та же команда, что
 * «Завершить для всех» (cmd ejectAll), но с reason 'limit-alone' или
 * 'limit-total' — без причины человек не понял бы, почему урок закрылся.
 */

(function () {
    const mmT = (s) => (typeof window.mmT === 'function' ? window.mmT(s) : s);
    let aloneOpen = false;
    let countdown = null;

    const fmt = (ms) => {
        const s = Math.max(0, Math.ceil(ms / 1000));
        return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    };

    function closeAlone() {
        clearInterval(countdown);
        countdown = null;
        if (aloneOpen && typeof Swal !== 'undefined' && Swal.isVisible()) Swal.close();
        aloneOpen = false;
    }

    function askAlone(sock, d) {
        if (typeof Swal === 'undefined') return;
        closeAlone();
        aloneOpen = true;
        // своё время против серверного: считаем остаток от получения
        const left0 = Math.max(0, Number(d.deadline) - Date.now()) || 120000;
        const until = Date.now() + left0;
        Swal.fire({
            allowOutsideClick: false,
            allowEscapeKey: false,
            background: typeof swalBackground !== 'undefined' ? swalBackground : undefined,
            position: 'center',
            icon: 'question',
            // «Вы один» — с родом; так — без него
            title: mmT('В комнате, кроме вас, никого уже час'),
            html:
                `<div>${mmT('Остаться в уроке?')}</div>` +
                `<div style="margin-top:10px;opacity:.75">${mmT('Без ответа урок для вас закончится через')} ` +
                `<b id="mmSessionLeft">${fmt(left0)}</b></div>`,
            showDenyButton: true,
            confirmButtonText: mmT('Остаться'),
            denyButtonText: mmT('Выйти'),
            confirmButtonColor: '#2f6df6',
            denyButtonColor: 'gray',
        }).then((r) => {
            const wasOpen = aloneOpen;
            closeAlone();
            if (!wasOpen) return;
            if (r.isConfirmed) {
                sock.emit('mmSessionStay', {}, () => {});
            } else if (r.isDenied && typeof leaveRoom === 'function') {
                leaveRoom(false);
            }
        });
        countdown = setInterval(() => {
            const el = document.getElementById('mmSessionLeft');
            if (el) el.textContent = fmt(until - Date.now());
        }, 1000);
    }

    function warnTotal(d) {
        if (typeof Swal === 'undefined') return;
        const left = Math.max(0, Number(d.deadline) - Date.now());
        Swal.fire({
            background: typeof swalBackground !== 'undefined' ? swalBackground : undefined,
            position: 'top',
            icon: 'warning',
            title: mmT('Урок идёт почти 12 часов'),
            text: `${mmT('Он завершится для всех через')} ${fmt(left)}`,
            confirmButtonText: 'OK',
        });
    }

    // Выход по лимиту: сначала причина, потом обычный выход (не дольше 8 с —
    // через 10 с сервер отключает сам).
    function wrapEject() {
        if (typeof rc === 'undefined' || !rc || rc.__mmLimitWrapped) return false;
        const orig = rc.handleEjectAllFromRoom.bind(rc);
        rc.handleEjectAllFromRoom = function (cmd) {
            const why =
                cmd?.reason === 'limit-alone'
                    ? mmT('Урок завершён: в комнате, кроме вас, никого не было больше часа')
                    : cmd?.reason === 'limit-total'
                      ? mmT('Урок завершён: он шёл 12 часов')
                      : '';
            if (!why || typeof Swal === 'undefined') return orig(cmd);
            closeAlone();
            let done = false;
            const go = () => {
                if (done) return;
                done = true;
                orig(cmd);
            };
            Swal.fire({
                allowOutsideClick: false,
                background: typeof swalBackground !== 'undefined' ? swalBackground : undefined,
                position: 'center',
                icon: 'info',
                title: why,
                confirmButtonText: 'OK',
            }).then(go);
            setTimeout(go, 8000);
        };
        rc.__mmLimitWrapped = true;
        return true;
    }

    let hooked = false;
    const timer = setInterval(() => {
        if (typeof socket === 'undefined' || !socket) return;
        if (!hooked) {
            hooked = true;
            socket.on('mmSessionCheck', (d = {}) => {
                if (d.kind === 'alone') return d.cancel ? closeAlone() : askAlone(socket, d);
                if (d.kind === 'total') warnTotal(d);
            });
        }
        if (wrapEject()) clearInterval(timer);
    }, 500);
})();
