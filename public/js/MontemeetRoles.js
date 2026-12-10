'use strict';

/*
 * Montemeet: role presets — trim the UI per the Appendix A decision table
 * (MASTERPLAN.md). First pass: the main toolbar. The settings panel and the
 * per-tile buttons get their polish at stage 2.5.
 *
 * Activated by profile.roles === 'lesson' (anchored rooms): the presenter is
 * the teacher, everyone else is a student. Students are freed from anything
 * administrative or service-like; the teacher loses the never-used clutter.
 * Applied idempotently on structural DOM changes (join flow timing varies).
 */

const MontemeetRoles = (() => {
    // translated at call time by MontemeetI18n (identity until it loads)
    const mmT = (s) => (typeof window.mmT === 'function' ? window.mmT(s) : s);

    // Телефон или планшет на iOS, iPadOS, Android. Браузеры там не умеют
    // показывать экран, а значит, и «звук компьютера» — он берётся через тот же
    // выбор экрана (caniuse, 01.12). В Chrome на Android сама функция есть, но
    // вызов отказывает, так что по её наличию такой браузер не отличить: на
    // Android-телефоне висела мёртвая «Звук компьютера», на Android-планшете —
    // ещё и «Показ экрана» (аудит панели 01.12). iPad в Safari зовётся маком,
    // Chrome на Android-планшете — компьютером Linux: их узнаём по касаниям без
    // мыши.
    const MOBILE_OS = (() => {
        try {
            const ua = navigator.userAgent || '';
            if (/Android|iPhone|iPad|iPod/i.test(ua)) return true;
            const touchOnly = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
            return touchOnly && navigator.maxTouchPoints > 1 && /Macintosh|X11; Linux/i.test(ua);
        } catch (e) {
            return false;
        }
    })();
    if (MOBILE_OS) document.body.classList.add('montemeet-mobile-os');
    const CAN_SHARE_AUDIO = (() => {
        try {
            const brands = navigator.userAgentData?.brands || [];
            if (brands.some((b) => /Chromium/i.test(b.brand))) return true;
            const ua = navigator.userAgent || '';
            return /Chrome\/|Chromium\/|Edg\//.test(ua) && !/Firefox\//.test(ua);
        } catch (e) {
            return false;
        }
    })();
    // Appendix A, «Основная панель»: hidden for BOTH roles at lessons
    const HIDE_BOTH = [
        'raiseHandButton',
        'pollButton',
        'speechRecButton',
        'breakoutRoomButton',
        'editorButton',
        'transcriptionButton',
        'documentPiPButton',
        'snapshotRoomButton',
        'emojiRoomButton',
        // из подменю шестерёнки: обмен файлами живёт кнопкой в самой панели, а
        // «скрыть себя», «во весь экран» и «о программе» на уроке не нужны
        // (Иван, 2026-08-19)
        'fileShareExtraButton',
        'hideMeButton',
        'fullScreenButton',
        'aboutButton',
    ];
    // additionally hidden for students
    // Запись — только педагогу: на сервере это уже запрещено (HOST_ONLY_RECORDING),
    // но кнопку студенту показывать всё равно незачем
    const HIDE_STUDENT = [
        ...HIDE_BOTH,
        'shareButton',
        'participantsButton',
        'whiteboardButton',
        'startRecButton',
        'stopRecButton',
        // после всех урезаний в подменю студенту не остаётся ни одного пункта —
        // прячем саму стрелку у шестерёнки (Иван, 2026-08-19)
        'settingsExtraDropdown',
    ];
    // concerts: no screen sharing and no chat for anyone (Ivan, 2026-08-05)
    const HIDE_CONCERT = [...HIDE_BOTH, 'startScreenButton', 'chatButton', 'whiteboardButton'];

    // Appendix A, settings/tile/chat sections — applied by overriding the
    // global BUTTONS object BEFORE tiles are built, so the buttons are simply
    // never created. Split: for everyone at lessons / student extras.
    const BUTTONS_LESSON_BOTH = {
        settings: {
            // Одним этим флагом сток гасит И вкладку записи в настройках, И саму
            // кнопку записи в подменю шестерёнки. Мы гасили вкладку — и заодно
            // молча лишили педагога записи (Иван, 2026-08-19). Вкладку прячем
            // отдельно, по имени, а кнопку оставляем.
            tabRecording: true,
            broadcastingButton: false,
            tabRTMPStreamingBtn: false,
            activeRooms: false,
            sendEmailInvitation: false,
            customNoiseSuppression: false,
            pushToTalk: false,
            tabModerator: false, // admin-level per Ivan — not even the teacher
            lockRoomButton: false,
            unlockRoomButton: false,
        },
        producerVideo: {
            videoPictureInPicture: false,
            videoMirrorButton: false,
            snapShotButton: false,
            drawingButton: false,
            fullScreenButton: false,
            focusVideoButton: false, // breaks the layout on the way back (Ivan)
        },
        consumerVideo: {
            sendMessageButton: false,
            sendFileButton: false,
            sendVideoButton: false,
            geolocationButton: false,
            drawingButton: false,
            videoPictureInPicture: false,
            videoMirrorButton: false,
            fullScreenButton: false,
            snapShotButton: false,
            focusVideoButton: false,
        },
        videoOff: {
            sendMessageButton: false,
            sendFileButton: false,
            sendVideoButton: false,
            geolocationButton: false,
        },
        chat: {
            chatMarkdownButton: false,
            chatSpeechStartButton: false, // "только эмодзи" из ввода
            chatMaxButton: false,
        },
        participantsList: {
            saveInfoButton: false,
            geoLocationButton: false,
        },
        whiteboard: {
            whiteboardLockButton: false,
        },
        popup: {
            // окно «Поделиться комнатой» с QR-кодом выскакивало первому вошедшему:
            // ссылку педагог берёт в кабинете, а студенту делиться незачем
            // (Иван, 2026-08-11)
            shareRoomPopup: false,
        },
    };
    const BUTTONS_LESSON_STUDENT = {
        settings: {
            micOptionsButton: false,
            tabNotificationsBtn: false,
            keyboardShortcuts: false,
        },
        consumerVideo: {
            videoPictureInPicture: false,
            videoMirrorButton: false,
            fullScreenButton: false,
            snapShotButton: false,
            focusVideoButton: false,
            muteVideoButton: false,
            muteAudioButton: false,
            audioVolumeInput: false,
        },
        videoOff: {
            muteAudioButton: false,
            audioVolumeInput: false,
        },
        chat: {
            chatPinButton: false,
            chatMaxButton: false,
            chatSaveButton: false,
        },
    };

    // Сервер присылает свой набор флагов кнопок, и слияние кладёт серверное
    // значение ПОВЕРХ нашего для каждого присланного ключа — а присылает он все
    // до единого. Наши урезания плиточных кнопок, чата и настроек молча
    // возвращались сразу после того, как мы их наложили (Иван, 2026-08-11).
    // Поэтому вклиниваемся в само слияние: наши значения ложатся последними, и
    // плитки строятся уже с ними, а не со стоковым набором.
    let studentButtonsOn = false;
    function guardButtons() {
        if (typeof mergeConfig !== 'function' || mergeConfig._mm) return;
        const stock = mergeConfig;
        mergeConfig = function (current, updated) {
            const merged = stock(current, updated);
            patchButtons(BUTTONS_LESSON_BOTH);
            if (studentButtonsOn) patchButtons(BUTTONS_LESSON_STUDENT);
            return merged;
        };
        mergeConfig._mm = true;
    }

    function patchButtons(patch) {
        if (typeof BUTTONS === 'undefined') return false;
        for (const [section, values] of Object.entries(patch)) {
            if (!BUTTONS[section]) BUTTONS[section] = {};
            Object.assign(BUTTONS[section], values);
        }
        return true;
    }

    // Settings tabs kept at lessons/concerts: video, audio, virtual background,
    // language. Everything else is admin-level or noise (Ivan, 2026-08-05).
    const HIDE_SETTINGS_TABS = [
        'tabRoomBtn',
        'tabRecordingBtn',
        'tabModeratorBtn',
        'tabNotificationsBtn',
        'tabProfileBtn',
        'tabShortcutsBtn',
        'tabAspectBtn',
        'tabStylingBtn',
        'tabVideoShareBtn',
        'tabVideoAIBtn',
        'tabRTMPStreamingBtn',
    ];
    // chat panel extras removed for everyone
    const HIDE_CHAT_EXTRAS = ['participantsRaiseHandBtn', 'chatSpeechStartButton', 'chatMaxButton'];

    // hide a settings row: a <tr> for switches, or the select + its .title label
    function hideSettingRow(id) {
        const el = document.getElementById(id);
        if (!el) return;
        const tr = el.closest('tr');
        if (tr) {
            tr.style.display = 'none';
            return;
        }
        el.style.display = 'none';
        let prev = el.previousElementSibling;
        while (prev && !(prev.classList && prev.classList.contains('title'))) {
            const next = prev.previousElementSibling;
            prev.style.display = 'none';
            prev = next;
        }
        if (prev) prev.style.display = 'none';
    }

    let defaultTabPicked = false;
    let panelSplitDone = false;
    let fileShareBtnDone = false;

    // Participants and chat live in one stock panel; the participants button
    // must open ONLY the list (Ivan, 2026-08-05). The stock code already has a
    // participants-only path gated by BUTTONS.main.chatButton — reuse it.
    // Panel split: the buttons get OUR handlers directly (a click before the
    // client is ready is queued and replayed — the stock handlers just threw
    // on a null client, eating the first clicks after page load).
    let pendingPanel = null; // 'chat' | 'participants'

    const plistEl = () => document.getElementById('plist');

    function rcReady() {
        return typeof rc !== 'undefined' && rc && typeof rc.toggleChat === 'function';
    }

    function markPanelOpen(open) {
        document.body.classList.toggle('montemeet-panel-open', !!open);
    }

    function showList() {
        markPanelOpen(true);
        const p = plistEl();
        p?.classList.remove('hidden');
        if (p) p.style.width = '100%';
        if (typeof elemDisplay === 'function') elemDisplay('chat', false);
        rc.isParticipantsOpen = true;
        rc.syncChatToolbarButtons?.();
    }

    function closePanel() {
        markPanelOpen(false);
        rc.isParticipantsOpen = false;
        plistEl()?.classList.add('hidden');
        if (rc.isChatOpen) rc.toggleChat(true);
        rc.syncChatToolbarButtons?.();
    }

    // open the stock chat with the toolbar flag muted so the fromParticipants
    // guard passes. The desktop auto-pin is deliberately LEFT ON: chat and the
    // participants list dock to the side instead of covering the room center
    // (Ivan, 2026-08-06). The fromUser-gated toggleShowParticipants override
    // keeps chatPin()'s plist side effect away from our split.
    async function openChatQuiet() {
        const savedBtn = BUTTONS.main.chatButton;
        BUTTONS.main.chatButton = false;
        try {
            await rc.toggleChat(true);
        } finally {
            BUTTONS.main.chatButton = savedBtn;
        }
    }

    function openChatSplit() {
        if (!rcReady()) {
            pendingPanel = 'chat';
            return;
        }
        pendingPanel = null;
        const p = plistEl();
        const chatAlone = rc.isChatOpen && p?.classList.contains('hidden');
        if (chatAlone) {
            markPanelOpen(false);
            rc.toggleChat(true); // second click closes
            return;
        }
        if (!rc.isChatOpen) openChatQuiet();
        p?.classList.add('hidden');
        if (p) p.style.width = '';
        if (typeof elemDisplay === 'function') elemDisplay('chat', true);
        markPanelOpen(true);
        rc.isParticipantsOpen = false;
        rc.syncChatToolbarButtons?.(); // иначе зелёной остаётся кнопка списка
    }

    async function toggleParticipantsSplit() {
        if (!rcReady()) {
            pendingPanel = 'participants';
            return;
        }
        pendingPanel = null;
        const listOpen = rc.isChatOpen && plistEl() && !plistEl().classList.contains('hidden');
        if (listOpen) {
            closePanel();
            return;
        }
        if (!rc.isChatOpen) await openChatQuiet();
        showList();
    }

    openChatSplit._mm = true;
    toggleParticipantsSplit._mm = true;

    // Занятое имя — не повод останавливать человека на пороге: сток открывает
    // модальное окно и отправляет менять имя вручную, мы просто добавляем номер
    // и заходим (Иван, 2026-08-09). Имя за нами не закреплено: два «Ваня» в
    // комнате — обычное дело, различать их должен номер, а не отказ во входе.
    // Перезагружать страницу с новым именем в адресе оказалось ненадёжно: имя
    // подтягивается ещё и из localStorage соседней вкладки, и попап всё равно
    // всплывал. Заходим иначе: правим имя на месте и повторяем сам join —
    // до входа в комнату ничего не построено, повтор ничего не ломает.
    // RoomClient объявлен как class на верхнем уровне скрипта, а такие имена
    // живут в лексическом окружении, а НЕ в window: проверка window.RoomClient
    // не срабатывала никогда, и перехват просто не ставился.
    const roomClientProto = () =>
        typeof RoomClient !== 'undefined' && RoomClient.prototype?.userNameAlreadyInRoom ? RoomClient.prototype : null;

    function autoRenameOnConflict() {
        const proto = roomClientProto();
        if (!proto) return;
        if (proto._mmRename) return;
        proto._mmRename = true;
        const stock = proto.userNameAlreadyInRoom;
        proto.userNameAlreadyInRoom = function () {
            const tries = (this._mmNameTry = (this._mmNameTry || 0) + 1);
            if (tries > 20) return stock.call(this); // не смогли подобрать — как в стоке
            const base = String(this.peer_name || this.peer_info?.peer_name || '').replace(/\s*\(\d+\)$/, '');
            const name = base + ' (' + (tries + 1) + ')';
            this.peer_name = name;
            if (this.peer_info) this.peer_info.peer_name = name;
            try {
                // Room.js держит имя ещё и в своей глобальной переменной —
                // без неё чат и запись подписывались бы прежним именем
                if (typeof peer_name !== 'undefined') peer_name = name;
            } catch (e) {
                /* переменной нет — не страшно */
            }
            // в localStorage остаётся исходное имя: номер — свойство этой
            // вкладки, а не человека, и в следующий раз подберётся заново
            return this.join({ room_id: this.room_id, peer_info: this.peer_info });
        };
    }

    // Чат и список участников лежат в одной стоковой панели, и любое открытие
    // чата — по кнопке, по своему же отправленному сообщению, по входящему —
    // показывает их рядом: чат ужимается по ширине, а список висит слева,
    // хотя его никто не звал (Иван, 2026-08-10). Список показываем только
    // тогда, когда его попросили кнопкой участников.
    function chatWithoutParticipants() {
        const proto = roomClientProto();
        if (!proto || proto._mmChatSolo) return;
        proto._mmChatSolo = true;
        const stock = proto.toggleChat;
        proto.toggleChat = async function (fromParticipants = false) {
            const res = await stock.call(this, fromParticipants);
            if (this.isChatOpen && !this.isParticipantsOpen) {
                const p = document.getElementById('plist');
                p?.classList.add('hidden');
                if (p) p.style.width = '';
            }
            return res;
        };
    }

    // Заявка из лобби показывалась дважды: всплывашкой «такой-то хочет
    // присоединиться» и тут же окном с кнопками пустить-не пустить. Окно
    // появляется и исчезает само и у всех педагогов сразу, а всплывашка висела
    // и после чужого решения — гасить её надёжно не вышло (Иван, 2026-08-10).
    // Убираем саму всплывашку: она ничего не добавляла к окну и звуку.
    const LOBBY_TOAST_RE = /wants to join the meeting/i;
    function dismissLobbyToast() {
        const proto = roomClientProto();
        if (!proto || proto._mmLobbyToast) return;
        proto._mmLobbyToast = true;
        const stockLog = proto.userLog;
        // сток зовёт userLog отдельной строкой после lobbyAddPear, поэтому
        // «тихий» флаг вокруг добавления в список ничего не давал: смотрим
        // на сам текст сообщения
        proto.userLog = function (icon, message, ...rest) {
            if (typeof message === 'string' && LOBBY_TOAST_RE.test(message)) return;
            return stockLog.call(this, icon, message, ...rest);
        };
    }

    // Любое выпадающее меню закрывается кликом мимо. Сток закрывает так только
    // меню выхода, остальные (выбор устройств, доп. настройки) висят открытыми,
    // пока не нажмёшь ту же стрелку (Иван, 2026-08-09).
    let outsideClickDone = false;
    function closeMenusOnOutsideClick() {
        if (outsideClickDone) return;
        outsideClickDone = true;
        const closeAll = (target, insideToo) => {
            for (const menu of document.querySelectorAll('.dropdown-menu, .navbar-dropdown-content')) {
                const open = !menu.classList.contains('hidden') && menu.offsetParent !== null;
                if (!open) continue;
                const holder = menu.closest('.dropdown') || menu.parentElement;
                const outside = holder && !holder.contains(target);
                // клик мимо закрывает всегда; клик по пункту меню — тоже, иначе
                // меню висит поверх того, что этим пунктом открыли (Иван, 2026-08-09)
                if (outside || (insideToo && menu.contains(target))) {
                    menu.classList.add('hidden');
                    menu.classList.remove('show');
                }
            }
        };
        document.addEventListener('pointerdown', (e) => closeAll(e.target, false), true);
        document.addEventListener('click', (e) => setTimeout(() => closeAll(e.target, true), 0), true);
    }

    // Смена камеры на телефоне падала с «устройство уже используется»: сток
    // закрывает продюсера и через секунду просит новую камеру, но андроид
    // отпускает её позже — а превью в видеоэлементе продолжает её держать.
    // Гасим ВСЕ живые видеодорожки, отцепляем их от элементов и ждём дольше.
    // Смена камеры на телефоне. Ключевое отличие от стока: камеру отпускаем
    // ЯВНО и до запроса новой — андроид не отдаёт устройство по факту закрытия
    // передачи, пока живы дорожки в элементах превью (Иван, 2026-08-09).
    let swapBusy = false;
    async function swapCameraSafely() {
        if (swapBusy) return;
        swapBusy = true;
        const btn = document.getElementById('swapCameraButton');
        const restore = () => {
            swapBusy = false;
            if (!btn) return;
            btn.disabled = false;
            btn.style.opacity = '';
            btn.blur(); // иначе на телефоне остаётся «нажатой»
        };
        if (btn) {
            btn.disabled = true;
            btn.style.opacity = '0.55';
        }

        const releaseCamera = () => {
            const seen = new Set();
            for (const el of document.querySelectorAll('video')) {
                const src = el.srcObject;
                if (!src || typeof src.getVideoTracks !== 'function') continue;
                // только СВОИ дорожки: чужие приходят от консьюмеров
                const own = el.id && rc.peer_id && el.id.includes(rc.peer_id);
                const preview = ['initVideo', 'myVideo', 'videoPreview', 'previewVideo'].includes(el.id);
                if (!own && !preview) continue;
                for (const t of src.getVideoTracks()) {
                    if (seen.has(t)) continue;
                    seen.add(t);
                    try {
                        t.stop();
                    } catch (e) {}
                }
                el.srcObject = null;
            }
            const prod = rc.producer instanceof Map ? rc.producer.get(RoomClient.mediaType.video) : null;
            try {
                prod?.track?.stop();
            } catch (e) {}
        };

        try {
            if (typeof isHideMeActive !== 'undefined' && isHideMeActive) rc.handleHideMe();
            releaseCamera();
            rc.closeProducer(RoomClient.mediaType.video, 'montemeet-swap');
            releaseCamera();
            await new Promise((r) => setTimeout(r, 1500));
            try {
                await rc.produce(RoomClient.mediaType.video, null, true);
            } catch (first) {
                console.warn('Montemeet: camera still busy, one more try', first?.name || first);
                releaseCamera();
                await new Promise((r) => setTimeout(r, 2500));
                // без повторного переворота: getCameraConstraints уже сменил сторону
                await rc.produce(RoomClient.mediaType.video, null, false);
            }
        } catch (err) {
            console.warn('Montemeet: swap camera failed', err);
            if (typeof userLog === 'function') {
                userLog(
                    'warning',
                    mmT('Камера занята другим приложением — закройте его и попробуйте снова'),
                    'top-end',
                    5000
                );
            }
        } finally {
            restore();
        }
    }

    // попап со ссылкой на комнату сразу, без системного окна обмена
    function openShareDirect() {
        if (typeof shareRoom === 'function') shareRoom(false);
    }

    function splitParticipantsFromChat() {
        // re-assert our handlers (the stock init may overwrite them at any point)
        const chatBtn = document.getElementById('chatButton');
        const partBtn = document.getElementById('participantsButton');
        if (chatBtn && chatBtn.onclick !== openChatSplit) chatBtn.onclick = openChatSplit;
        if (partBtn && partBtn.onclick !== toggleParticipantsSplit) partBtn.onclick = toggleParticipantsSplit;
        // chat is ALWAYS pinned to the side (Ivan, 2026-08-06): force the flag
        // over whatever localStorage restored, persist it, and hide the switch —
        // the header pin button is already off via BUTTONS.chat.chatPinButton
        if (typeof isChatPinEnabled !== 'undefined' && !isChatPinEnabled) {
            isChatPinEnabled = true;
            if (typeof localStorageSettings !== 'undefined' && typeof lS !== 'undefined') {
                localStorageSettings.chat_pin = true;
                lS.setSettings(localStorageSettings);
            }
        }
        hideSettingRow('switchChatPin');
        // «Поделиться»: стоковый обработчик зовёт системное окно обмена (на маке
        // это отдельный список действий поверх страницы) и показывает QR по
        // наведению. Нужен один клик → сразу наш попап со ссылкой.
        // Пере-навешиваем на каждом тике: стоковый handleButtons() переустанавливает
        // свои обработчики уже после нашей первой попытки.
        closeMenusOnOutsideClick();
        const swapBtn = document.getElementById('swapCameraButton');
        if (swapBtn && swapBtn.onclick !== swapCameraSafely) swapBtn.onclick = swapCameraSafely;
        const shareBtn = document.getElementById('shareButton');
        if (shareBtn && shareBtn.onclick !== openShareDirect) {
            shareBtn.onclick = openShareDirect;
            shareBtn.onmouseenter = null;
            shareBtn.onmouseleave = null;
        }
        if (rcReady()) {
            if (!panelSplitDone) {
                // the list's own X closes the whole panel (stock passes true);
                // chatPin()/chatUnpin() also call this as a no-arg side effect —
                // those must not touch our split
                rc.toggleShowParticipants = function (fromUser) {
                    if (fromUser) closePanel();
                };
                panelSplitDone = true;
            }
            if (pendingPanel === 'chat') openChatSplit();
            else if (pendingPanel === 'participants') toggleParticipantsSplit();
        }
    }

    // «Звук компьютера» (Q4): capture via the browser's screen picker, drop the
    // video track and produce ONLY the audio — Zoom-style computer sound.
    // Lessons only; dance rooms try to engage it right at join.
    let pcSoundBtnDone = false;

    function pcSoundActive() {
        return !!(typeof rc !== 'undefined' && rc && rc.producerLabel?.has(RoomClient.mediaType.audioTab));
    }

    function updatePcSoundBtn() {
        const btn = document.getElementById('montemeetPcSoundBtn');
        if (!btn) return;
        const on = pcSoundActive();
        btn.classList.toggle('montemeet-on', on); // CSS !important beats stock button colors
        btn.title = on
            ? mmT('Звук компьютера: транслируется (клик — выключить)')
            : mmT('Транслировать звук компьютера');
        if (on) btn.classList.remove('montemeet-attention');
    }

    async function togglePcSound() {
        try {
            if (pcSoundActive()) {
                rc.closeProducer(RoomClient.mediaType.audioTab);
                setTimeout(updatePcSoundBtn, 300);
                return;
            }
            // System audio also carries what THIS tab plays — the other participants. Sent back as
            // computer sound, it returned everyone's own sound ~0.2 s later; with a phone on speaker
            // the loop rang («позвякивание эха», live run 2026-10-27, live-44: Samsung's own output
            // came back to it only while sharing). restrictOwnAudio cuts this tab's audio out of the
            // capture; where it is unknown, system audio is not offered at all — only a tab's audio.
            const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
            const ownAudioCut = !!navigator.mediaDevices.getSupportedConstraints?.().restrictOwnAudio;
            if (ownAudioCut) audio.restrictOwnAudio = true;
            const stream = await navigator.mediaDevices.getDisplayMedia({
                video: true,
                audio,
                systemAudio: ownAudioCut ? 'include' : 'exclude', // include: Windows Chrome pre-ticks the box
                selfBrowserSurface: 'exclude', // the lesson tab itself is not offered
            });
            if (!stream.getAudioTracks().length) {
                stream.getTracks().forEach((t) => t.stop());
                if (typeof userLog === 'function') {
                    // macOS never yields SYSTEM audio to the browser — only a
                    // Chrome tab's own audio can be captured there
                    const isMac = /Mac/i.test(navigator.platform || navigator.userAgent);
                    userLog(
                        'warning',
                        isMac
                            ? mmT(
                                  'На macOS звук доступен только из вкладки Chrome: выберите ВКЛАДКУ с плеером и включите «Также предоставить доступ к аудио вкладки»'
                              )
                            : mmT('Отметьте галку «Предоставить доступ к системному звуку» в диалоге браузера'),
                        'top-end',
                        8000
                    );
                }
                return;
            }
            stream.getVideoTracks().forEach((t) => t.stop()); // sound only, no screen feed
            await rc.produceScreenAudio(stream);
            updatePcSoundBtn();
        } catch (e) {
            // NotAllowedError: dismissed picker or no gesture (dance auto-try) — stay off
            updatePcSoundBtn();
        }
    }

    function ensurePcSoundButton() {
        if (pcSoundBtnDone || MontemeetProfile.roles() !== 'lesson') return;
        if (!(typeof isPresenter !== 'undefined' && isPresenter)) return;
        // браузер без захвата экрана не даст и звук компьютера — кнопка была бы
        // мёртвой. Прежде судили по «телефон ли это», и на планшете она
        // оставалась: у Олены Ступак на iPad нажималась впустую (Иван, 2026-09-11)
        if (typeof navigator.mediaDevices?.getDisplayMedia !== 'function') return;
        // ...и есть, да не работает: Chrome на Android (аудит панели 01.12). На
        // танцах звук компьютера при входе с такого устройства не пробуем вовсе.
        if (MOBILE_OS) return;
        // Звук вкладки или экрана отдают только браузеры на Chromium (Chrome,
        // Edge, Яндекс). Safari и Firefox показывают выбор экрана, но звука в нём
        // нет — кнопка видна, а не работает (Иван, 07.12, Safari).
        if (!CAN_SHARE_AUDIO) return;
        const bar = document.getElementById('bottomButtons');
        if (!bar || typeof rc === 'undefined' || !rc) return;
        const btn = document.createElement('button');
        btn.id = 'montemeetPcSoundBtn';
        // note inside a monitor: taller screen + a small stand (Ivan, 2026-08-06)
        btn.innerHTML =
            '<svg viewBox="0 0 22 19" width="27" height="23" fill="currentColor"><rect x="1" y="1" width="20" height="14.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8.5 17h5l1 1.6h-7z"/><path d="M15.3 3.8 9.4 5.1v5a2.3 2.3 0 1 0 1.3 2.07V7.8l3.3-.73v2.6a2.3 2.3 0 1 0 1.3 2.07z"/></svg>';
        btn.addEventListener('click', togglePcSound);
        // На уроках ИЗО, языков и школы звук компьютера нужен редко — ему место
        // в меню у стрелки настроек, а не в панели (Иван, 07.12). Пункт меню — с
        // подписью, как остальные пункты там.
        const extraMenu = document.getElementById('settingsExtraMenu');
        if (MontemeetProfile.name() === 'anchored-group' && extraMenu) {
            btn.classList.add('montemeet-in-menu');
            btn.insertAdjacentHTML('beforeend', ` <span>${mmT('Звук компьютера')}</span>`);
            extraMenu.appendChild(btn);
        } else {
            const anchorBtn =
                document.getElementById('montemeetFileShareBtn') || document.getElementById('participantsButton');
            if (anchorBtn && anchorBtn.parentElement === bar) {
                bar.insertBefore(btn, anchorBtn.nextSibling);
            } else {
                bar.appendChild(btn);
            }
        }
        updatePcSoundBtn();
        if (MontemeetProfile.name() === 'dance') {
            // auto-engage at dance lessons; without a user gesture the browser
            // refuses — then the pulsing button invites one click
            btn.classList.add('montemeet-attention');
            togglePcSound();
        }
        pcSoundBtnDone = true;
    }

    // File sharing moves to the bottom toolbar at lessons (not at concerts)
    function ensureFileShareButton() {
        if (fileShareBtnDone || MontemeetProfile.roles() !== 'lesson') return;
        const bar = document.getElementById('bottomButtons');
        const stockBtn = document.getElementById('fileShareButton');
        if (!bar || !stockBtn) return;
        const btn = document.createElement('button');
        btn.id = 'montemeetFileShareBtn';
        btn.title = mmT('Отправить файл');
        btn.innerHTML = '<i class="fas fa-file-upload"></i>';
        btn.addEventListener('click', () => stockBtn.click());
        // right next to the participants button (Ivan, 2026-08-05)
        const anchorBtn = document.getElementById('participantsButton');
        if (anchorBtn && anchorBtn.parentElement === bar) {
            bar.insertBefore(btn, anchorBtn.nextSibling);
        } else {
            bar.appendChild(btn);
        }
        fileShareBtnDone = true;
    }

    // Доска — отдельной кнопкой в панели у педагога ИЗО, языков и школы (Иван,
    // 07.12): там она нужна на каждом уроке, а из меню у стрелки настроек её
    // приходилось доставать. Это комнаты типа anchored-group; на музыке и
    // танцах доска остаётся в меню. На телефоне её нет вовсе (Иван, 01.12).
    let whiteboardBtnDone = false;
    function ensureWhiteboardButton() {
        if (whiteboardBtnDone || MontemeetProfile.name() !== 'anchored-group') return;
        if (!(typeof isPresenter !== 'undefined' && isPresenter)) return;
        if (typeof isMobileDevice !== 'undefined' && isMobileDevice) return;
        const bar = document.getElementById('bottomButtons');
        const stockBtn = document.getElementById('whiteboardButton');
        if (!bar || !stockBtn) return;
        const btn = document.createElement('button');
        btn.id = 'montemeetWhiteboardBtn';
        btn.title = mmT('Доска');
        btn.innerHTML = '<i class="fas fa-chalkboard-teacher"></i>';
        btn.addEventListener('click', () => stockBtn.click());
        const anchorBtn = document.getElementById('montemeetFileShareBtn') || document.getElementById('participantsButton');
        if (anchorBtn && anchorBtn.parentElement === bar) bar.insertBefore(btn, anchorBtn.nextSibling);
        else bar.appendChild(btn);
        document.body.classList.add('montemeet-wb-bar'); // и убрать её из меню у стрелки
        whiteboardBtnDone = true;
    }

    // Подсказки у наших кнопок — такие же, как у стоковых (Иван, 07.12: у
    // «файла» и «звука компьютера» их не было). Мы ставим кнопкам title, а сток
    // показывает подсказки tippy — переносим title в tippy, и заново, когда наш
    // код его меняет (звук компьютера, вид). Как у стока — не на телефоне.
    const ARROW_TIPS = [
        ['startAudioDeviceMenuButton', 'Микрофон и динамики'],
        ['startVideoDeviceMenuButton', 'Выбор камеры'],
        ['settingsExtraToggle', 'Ещё возможности'],
    ];
    function tipOurButtons() {
        if (typeof isMobileDevice !== 'undefined' && isMobileDevice) return;
        if (typeof tippy !== 'function') return;
        const bar = document.getElementById('bottomButtons');
        if (!bar) return;
        // стрелки у стоковых кнопок подсказок не имели вовсе
        for (const [id, text] of ARROW_TIPS) {
            const el = document.getElementById(id);
            if (!el || el._tippy) continue;
            try {
                tippy(el, { content: mmT(text), placement: 'top' });
                el.setAttribute('aria-label', mmT(text));
            } catch (e) {
                /* без подсказки — не беда */
            }
        }
        for (const btn of bar.querySelectorAll('button[id^="montemeet"]')) {
            if (btn.closest('#settingsExtraMenu')) continue; // у пункта меню своя подпись
            const t = btn.getAttribute('title');
            if (!t) continue;
            btn.removeAttribute('title');
            btn.setAttribute('aria-label', t);
            try {
                if (btn._tippy) btn._tippy.setContent(t);
                else tippy(btn, { content: t, placement: 'top' });
            } catch (e) {
                btn.setAttribute('title', t); // без подсказок — хотя бы родная
            }
        }
    }

    function apply() {
        if (typeof rc === 'undefined' || !rc) return;
        const preset = MontemeetProfile.roles();
        const teacher = typeof isPresenter !== 'undefined' && isPresenter;
        // body role classes drive the race-proof CSS trims (Montemeet.css)
        document.body.classList.toggle('montemeet-lesson', preset === 'lesson');
        document.body.classList.toggle('montemeet-concert', preset === 'concert');
        document.body.classList.toggle('montemeet-teacher', teacher);
        document.body.classList.toggle('montemeet-student', !teacher);
        const list = preset === 'concert' ? HIDE_CONCERT : teacher ? HIDE_BOTH : HIDE_STUDENT;
        for (const id of [...list, ...HIDE_SETTINGS_TABS, ...HIDE_CHAT_EXTRAS]) {
            const el = document.getElementById(id);
            if (el && el.style.display !== 'none') el.style.display = 'none';
            // обёртка split-btn остаётся в потоке и ловит нажатия своей стрелкой
            const wrap = el?.closest('.split-btn');
            if (
                wrap &&
                ![...wrap.querySelectorAll('button')].some(
                    (b) => b.style.display !== 'none' && !b.classList.contains('hidden')
                )
            ) {
                wrap.style.display = 'none';
            }
        }
        markLoneSplitButtons();
        hideSettingRow('switchDominantSpeakerFocus');
        hideSettingRow('switchPushToTalk');
        hideSettingRow('videoQuality');
        hideSettingRow('videoFps');
        hideSettingRow('screenFps');
        // not changeable anyway: switching it mid-share throws getDisplayMedia
        // "must be called from a user gesture" (Ivan, 2026-08-06)
        hideSettingRow('screenQuality');
        // orphan divider left at the bottom of the audio tab after the trims
        const audioTab = document.getElementById('tabAudioDevices');
        const lastHr = audioTab ? [...audioTab.querySelectorAll('hr')].pop() : null;
        if (lastHr) lastHr.style.display = 'none';
        if (!defaultTabPicked) {
            // the hidden Room tab was the default — land on the video tab instead
            document.getElementById('tabVideoDevicesBtn')?.click();
            defaultTabPicked = true;
        }
        splitParticipantsFromChat();
        muteSpeech();
        applyRecording();
        ensureFileShareButton();
        ensureWhiteboardButton();
        ensurePcSoundButton();
        tipOurButtons();
        updatePcSoundBtn();
        ensureUnhideButtons(teacher);
    }

    // Teacher's «размывать мой фон по умолчанию» (cabinet switch): a one-time
    // seed of the stock virtual-background low blur. The teacher's OWN saved
    // choice always wins — once virtualBackgroundSettings exists (including an
    // explicit "no effect"), the default never fires again. Students unaffected.
    // Returns true when done (or not applicable) so the poll can stop.
    let blurHintShown = false;
    function ensureBlurDefault() {
        try {
            // свои настройки педагога важнее комнатных: урок он может вести и в
            // чужой комнате (Иван, 07.12)
            const ov = MontemeetProfile.mine?.() || (MontemeetProfile.overrides ? MontemeetProfile.overrides() : null);
            if (!ov || !ov.blurSelf) return true;
            // Размытие стока держится на MediaStreamTrackProcessor — он есть только в
            // браузерах на Chromium. В Safari кнопки эффектов нет, и размытие молча
            // не включалось (Иван, 07.12) — говорим об этом один раз.
            if (typeof isMediaStreamTrackAndTransformerSupported !== 'undefined' && !isMediaStreamTrackAndTransformerSupported) {
                if (typeof isPresenter !== 'undefined' && isPresenter && !blurHintShown) {
                    blurHintShown = true;
                    if (typeof userLog === 'function')
                        userLog('info', mmT('Размытие фона в этом браузере недоступно — оно работает в Chrome и Edge'), 'top-end', 8000);
                }
                return true;
            }
            if (localStorage.getItem('virtualBackgroundSettings')) return true;
            if (typeof rc === 'undefined' || !rc || !rc.producerExist) return false;
            if (!rc.producerExist(mediaType.video)) return false; // wait for the camera producer
            if (!(typeof isPresenter !== 'undefined' && isPresenter)) return true;
            rc.applyVirtualBackground(10);
            return true;
        } catch (e) {
            return true;
        }
    }

    // Кнопка со спрятанной стрелкой перестаёт быть половинкой пары: помечаем
    // её, чтобы CSS вернул скругление справа (Иван, 2026-08-19).
    function markLoneSplitButtons() {
        for (const wrap of document.querySelectorAll('#bottomButtons .split-btn')) {
            const toggle = wrap.querySelector('.device-dropdown-toggle');
            const holder = toggle?.closest('.dropdown') || toggle;
            const shown =
                !!toggle &&
                !toggle.classList.contains('hidden') &&
                getComputedStyle(toggle).display !== 'none' &&
                (!holder || getComputedStyle(holder).display !== 'none');
            wrap.classList.toggle('montemeet-lone', !shown);
        }
    }

    // Синтезированная речь — нигде и никогда.
    //
    // Сток проговаривает вслух уведомления о действиях в комнате и входящие
    // сообщения чата. На уроке это лишний голос поверх занятия, да ещё
    // по-английски (Иван, 2026-08-19). Глушим все три точки входа сразу — и те,
    // что зависят от настройки, и те, что от неё не зависят вовсе.
    function muteSpeech() {
        const proto = roomClientProto();
        if (!proto || proto._mmNoSpeech) return;
        for (const name of ['speechText', 'speechMessage', 'speechElementText']) {
            if (typeof proto[name] === 'function') proto[name] = function () {};
        }
        proto._mmNoSpeech = true;
        if (typeof rc !== 'undefined' && rc) rc.speechInMessages = false;
        // на всякий случай: если сток заговорит в обход своих же методов
        try {
            if (window.speechSynthesis && !window.speechSynthesis._mmNoSpeech) {
                window.speechSynthesis.speak = function () {};
                window.speechSynthesis._mmNoSpeech = true;
            }
        } catch (e) {
            /* браузер не даёт переопределить — молчим */
        }
    }

    // Запись урока: школьный запрет и путь без лишнего вопроса.
    //
    // Сток на каждое нажатие спрашивает «камеру или экран». Педагогу нужен
    // экран — там урок целиком: раскладка, доска, демонстрация. Вопрос убираем,
    // сразу открывается выбор окна (его показывает сам браузер, обойти нельзя).
    //
    // Запрет школы прячет кнопку у всех, включая педагога: ставится галочкой
    // в общих настройках кабинета (Иван, 2026-08-19).
    function applyRecording() {
        try {
            applyRecordingInner();
        } catch (e) {
            // Не роняем весь общий проход из-за записи: рядом в нём стоят чат,
            // кнопки и звук компьютера (Иван, 2026-08-19).
            console.warn('Montemeet: настройка записи не удалась —', e);
        }
    }

    function applyRecordingInner() {
        // Сводка после остановки («Locally Recording Info», размер, кодеки) педагогу
        // не нужна: файл и так уходит в загрузки, а попап на английском поверх
        // урока только мешает (Иван, 2026-08-19). У стока для этого свой рубильник.
        if (typeof recShowInfo !== 'undefined' && recShowInfo) recShowInfo = false;
        const off = MontemeetProfile.recordingOff && MontemeetProfile.recordingOff();
        if (off) {
            for (const id of ['startRecButton', 'stopRecButton']) {
                const el = document.getElementById(id);
                if (el && el.style.display !== 'none') el.style.display = 'none';
            }
            return;
        }
        // Кнопку возвращаем явно: сток решает её судьбу в handleButtons, а наши
        // флаги приезжают к нему когда придётся — и кнопка то есть, то нет
        // (Иван, 2026-08-19). Студенту она скрыта списком ролей.
        const start = document.getElementById('startRecButton');
        const recording = typeof rc !== 'undefined' && rc && typeof rc.isRecording === 'function' && rc.isRecording();
        const teacher = typeof isPresenter !== 'undefined' && isPresenter;
        if (start && teacher && !recording) {
            start.classList.remove('hidden');
            if (start.style.display === 'none') start.style.display = '';
        }
        const proto = roomClientProto();
        if (!proto || proto._mmRecOne || typeof proto.recordingOptions !== 'function') return;
        proto.recordingOptions = function (options, audioMixerTracks) {
            return this.startDesktopRecording(options, audioMixerTracks);
        };
        proto._mmRecOne = true;
    }

    // The teacher can re-enable a participant's camera right from the avatar
    // tile (Ivan, 2026-08-06) — a hidden camera has no video tile, and the
    // stock videoOff button set has no camera control at all.
    function ensureUnhideButtons(teacher) {
        if (!teacher || MontemeetProfile.roles() !== 'lesson') return;
        for (const tile of document.querySelectorAll('[id$="__videoOff"]')) {
            const peerId = tile.id.replace(/__videoOff$/, '');
            if (!peerId || peerId === rc.peer_id) continue;
            if (document.getElementById(peerId + '__mmUnhide')) continue;
            const bar = tile.querySelector('[id$="__vb"]') || tile;
            const btn = document.createElement('button');
            btn.id = peerId + '__mmUnhide';
            btn.title = mmT('Включить камеру участнику');
            // stock buttons carry the FA class ON the button itself — the tile
            // bar's hover show/hide only works for that pattern
            btn.className = 'fas fa-video-slash red';
            btn.addEventListener('click', () => rc.peerAction('me', peerId + '___pVideo', 'unhide'));
            // right next to the mic mute/unmute button (Ivan, 2026-08-06)
            const audioBtn = bar.querySelector('[id$="__audio"]');
            if (audioBtn) {
                audioBtn.insertAdjacentElement('afterend', btn);
            } else {
                bar.insertBefore(btn, bar.firstChild);
            }
        }
    }

    (async () => {
        try {
            await MontemeetProfile.ready;
            const preset = MontemeetProfile.roles();
            if (!['lesson', 'concert'].includes(preset)) return;

            // role-independent BUTTONS overrides — as early as BUTTONS exists, so
            // tiles are built without the trimmed buttons at all (concerts included)
            // Накладываем ПОВТОРНО, а не один раз: сервер отдаёт свой набор
            // флагов и перезаписывает им наш уже после первого прохода — так
            // возвращалось рекламное окно «Поделиться комнатой» (Иван,
            // 2026-08-11).
            const early = setInterval(() => {
                guardButtons();
                if (typeof BUTTONS !== 'undefined') patchButtons(BUTTONS_LESSON_BOTH);
                // Это окно показывается первому вошедшему ещё и по отдельному
                // флагу, который серверного набора не касается: гасим и его,
                // вместе с сохранённой настройкой «делиться при входе».
                try {
                    if (notify !== false) notify = false;
                } catch (e) {
                    /* Room.js ещё не выполнился */
                }
                try {
                    if (localStorageSettings && localStorageSettings.share_on_join) {
                        localStorageSettings.share_on_join = false;
                        lS.setSettings(localStorageSettings);
                    }
                } catch (e) {
                    /* настроек ещё нет */
                }
            }, 150);
            setTimeout(() => clearInterval(early), 20000);
            // pre-join popup: keep refresh / camera / mic / emoji / exit only
            // (Ivan, 2026-08-06: the eye, screen and mirror buttons go away)
            const initTrim = setInterval(() => {
                const eye = document.getElementById('initAudioVideoButton');
                if (!eye) return;
                for (const id of [
                    'initAudioVideoButton',
                    'initStartScreenButton',
                    'initVideoMirrorButton',
                    'initVirtualBackgroundButton',
                ]) {
                    const el = document.getElementById(id);
                    if (el) el.style.display = 'none';
                }
                clearInterval(initTrim);
            }, 100);
            setTimeout(() => clearInterval(initTrim), 20000);

            // the panel split must be in place before the FIRST click on the
            // chat/participants buttons. A capture-phase interceptor queues
            // clicks that arrive before the client exists (the stock handler
            // would throw on the null client and eat them); the poll installs
            // our handlers and replays the queued click once the client is up.
            document.addEventListener(
                'click',
                (e) => {
                    const btn = e.target.closest('#chatButton, #participantsButton');
                    if (!btn || rcReady()) return;
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    pendingPanel = btn.id === 'chatButton' ? 'chat' : 'participants';
                },
                true
            );
            // keep re-asserting for the whole warm-up window: the stock
            // roomIsReady() -> handleButtons() re-binds these onclick handlers
            // AFTER the client exists, which used to steal the buttons back
            // (Ivan: "чат открывается со 2-3-4 клика")
            const splitPoll = setInterval(splitParticipantsFromChat, 150);
            setTimeout(() => clearInterval(splitPoll), 45000);
            if (preset === 'lesson') {
                const blurPoll = setInterval(() => {
                    if (ensureBlurDefault()) clearInterval(blurPoll);
                }, 500);
                setTimeout(() => clearInterval(blurPoll), 30000);
                // the student extras wait until the role is settled (own tile built)
                const studentPoll = setInterval(() => {
                    if (
                        typeof rc !== 'undefined' &&
                        rc &&
                        rc.peer_id &&
                        document.querySelector('#videoMediaContainer .Camera')
                    ) {
                        if (!(typeof isPresenter !== 'undefined' && isPresenter)) {
                            studentButtonsOn = true;
                            patchButtons(BUTTONS_LESSON_STUDENT);
                        }
                        clearInterval(studentPoll);
                    }
                }, 150);
                setTimeout(() => clearInterval(studentPoll), 30000);
            }

            const target = document.getElementById('videoMediaContainer');
            if (!target) return;
            let t = null;
            new MutationObserver(() => {
                clearTimeout(t);
                t = setTimeout(apply, 900);
            }).observe(target, { childList: true });
        } catch (e) {
            /* no profile -> stock behavior */
        }
    })();

    // «Оставить отзыв» при выходе нам не нужен ни в каком виде
    function disableSurvey() {
        try {
            if (typeof survey !== 'undefined' && survey) survey.enabled = false;
            window.survey = { enabled: false, url: '' };
        } catch (e) {}
    }
    disableSurvey();
    document.addEventListener('DOMContentLoaded', disableSurvey);

    // «Завершить для всех» — только после вопроса.
    //
    // В меню выхода педагога этот пункт стоит вплотную к обычному «Выйти», и на
    // планшете его легко задеть пальцем: 06.09.2026 из урока Олены Ступак разом
    // вылетели все — и студентка, и второе устройство самой Олены (Иван,
    // 2026-09-11). Сам пункт оставляем: закрыть комнату педагогу бывает нужно.
    // Нажатие ловим раньше стока и переспрашиваем.
    document.addEventListener(
        'click',
        (e) => {
            const btn = e.target && e.target.closest ? e.target.closest('#exitLeaveAllBtn') : null;
            if (!btn || !MontemeetProfile.roles()) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            document.getElementById('exitMenu')?.classList.add('hidden');
            const concert = MontemeetProfile.roles() === 'concert';
            Swal.fire({
                background: typeof swalBackground !== 'undefined' ? swalBackground : undefined,
                position: 'center',
                icon: 'warning',
                title: mmT(concert ? 'Завершить концерт для всех?' : 'Завершить урок для всех?'),
                text: mmT('Все участники выйдут из комнаты.'),
                showDenyButton: true,
                confirmButtonText: mmT('Завершить'),
                denyButtonText: mmT('Отмена'),
                showClass: { popup: 'animate__animated animate__fadeInDown' },
                hideClass: { popup: 'animate__animated animate__fadeOutUp' },
            }).then((r) => {
                if (r.isConfirmed && typeof handleExitLeaveForAll === 'function') handleExitLeaveForAll();
            });
        },
        true
    );

    // Наушники, воткнутые посреди урока, в списке микрофонов не появлялись.
    // Стоковый обработчик смены устройств живёт внутри настройки быстрых
    // выпадающих меню: на телефоне она не выполняется вовсе, а на компьютере
    // требует, чтобы на месте были все её кнопки (Иван, 2026-08-11). Ставим
    // свой, независимый — и трогаем только то, что действительно поменялось:
    // перечитывать камеру ради воткнутой гарнитуры незачем, лишний захват
    // камеры посреди урока — это ровно тот путь, на котором она отваливалась.
    let deviceWatchDone = false;
    let deviceSnapshot = null;
    const deviceMark = (d) => d.deviceId + '|' + d.label;
    const deviceSnap = (list) => ({
        audio: list
            .filter((d) => d.kind === 'audioinput' || d.kind === 'audiooutput')
            .map(deviceMark)
            .sort()
            .join(','),
        video: list
            .filter((d) => d.kind === 'videoinput')
            .map(deviceMark)
            .sort()
            .join(','),
    });

    // Подключили наушники с микрофоном — переходим на них сами (Иван, 07.12:
    // «автоматически не определяет подключённый внешний микрофон»). Так делают
    // Zoom и Meet: только что вставленное устройство и есть то, чем человек
    // хочет говорить. Виртуальные (BlackHole, SplitCam, запись системного звука
    // и т. п.) — не в счёт: они появляются сами, вместе с программами.
    const VIRTUAL_DEVICE = /blackhole|splitcam|virtual|loopback|aggregate|soundflower|system audio|zoomaudio|teams audio|vb-audio|cable|voicemeeter|krisp|obs|ndi|camo|ecamm/i;
    const PSEUDO_ID = new Set(['default', 'communications', '']);
    let realIn = null; // id настоящих микрофонов в прошлый раз
    let realOut = null; // и выходов
    let realCam = null; // и камер
    // Своё устройство пропало посреди урока (MontemeetDevices.js пишет, какое) —
    // вернулось, и мы молча переходим на него же; если из-за пропажи захват
    // остался выключенным — включаем (Иван, 07.12: «на тот же, что и ранее, и
    // незаметно»). Ждём не дольше 15 минут: потом это уже другой урок.
    const LOST_WAIT_MS = 15 * 60 * 1000;
    function returnLost(list, key, fresh) {
        const lost = window.MontemeetLostDevice?.[key];
        if (!lost || Date.now() - lost.at > LOST_WAIT_MS) return false;
        const dev = list.find((d) => fresh.has(d.deviceId) && d.label === lost.label);
        if (!dev) return false;
        window.MontemeetLostDevice[key] = null;
        const type = key === 'audio' ? 'audioType' : 'videoType';
        const selIds = key === 'audio' ? ['microphoneSelect', 'initMicrophoneSelect'] : ['videoSelect', 'initVideoSelect'];
        for (const id of selIds) {
            const el = document.getElementById(id);
            if (el && [...el.options].some((o) => o.value === dev.deviceId)) el.value = dev.deviceId;
        }
        const r = typeof rc !== 'undefined' ? rc : null;
        const live = !!r?.producerLabel?.get(type);
        // идёт другое устройство — пересаживаем; выключено пропажей — включаем;
        // выключил сам человек (после пропажи нажал «выключить») — не трогаем
        if (live || lost.off) r?.closeThenProduce?.(type, dev.deviceId);
        try {
            if (typeof MontemeetDiag !== 'undefined') MontemeetDiag.report('gum-fallback', { kind: key, name: 'returned', same: 1 });
        } catch (e) {
            /* журнал не обязателен */
        }
        return true;
    }
    const realOf = (list, kind) =>
        new Set(
            list
                .filter((d) => d.kind === kind && !PSEUDO_ID.has(d.deviceId) && !VIRTUAL_DEVICE.test(d.label || ''))
                .map((d) => d.deviceId)
        );
    function pickNewDevice(selectIds, deviceId, label, what) {
        let switched = false;
        for (const id of selectIds) {
            const el = document.getElementById(id);
            if (!el || el.value === deviceId || ![...el.options].some((o) => o.value === deviceId)) continue;
            el.value = deviceId;
            // как будто выбрал человек: наш сторож запомнит, сток переключит
            el.dispatchEvent(new Event('change'));
            switched = true;
        }
        if (switched && typeof userLog === 'function') userLog('info', `${mmT(what)}: ${label}`, 'top-end', 4000);
        return switched;
    }

    // Перечитать список и, если состав или подписи изменились, пересобрать поля
    async function checkDevices() {
        let list;
        try {
            list = await navigator.mediaDevices.enumerateDevices();
        } catch (e) {
            return;
        }
        const now = deviceSnap(list);
        const was = deviceSnapshot;
        deviceSnapshot = now;
        const inNow = realOf(list, 'audioinput');
        const outNow = realOf(list, 'audiooutput');
        // камеры — все, и виртуальные: возвращаем только ту, что пропала, по названию
        const camNow = new Set(list.filter((d) => d.kind === 'videoinput' && d.deviceId).map((d) => d.deviceId));
        const inWas = realIn;
        const outWas = realOut;
        const camWas = realCam;
        realIn = inNow;
        realOut = outNow;
        realCam = camNow;
        if (!was) return;
        if (was.audio !== now.audio) await rebuildDeviceSelects('audio');
        if (was.video !== now.video) await rebuildDeviceSelects('video');
        // Новое устройство подхватываем только в комнате. На экране входа человек
        // выбирает устройства сам, а наша подсказка — всплывашка того же Swal, что
        // и окно предпросмотра: она его закрывала, и вход вставал на пустом экране
        // (Иван 09.12: Safari, второй вход в свою комнату — «мелькнул предпросмотр,
        // пустой экран, «Звук: Динамики iMac»»). И список до разрешения на
        // микрофон — без названий и id: первый полный после него — точка отсчёта,
        // а не «всё подключили только что».
        const inRoom = typeof rc !== 'undefined' && rc && rc.producerLabel && rc.producerLabel.size > 0;
        if (!inRoom) return;
        if (inWas && inWas.size === 0) return;
        // новые настоящие устройства — после пересборки списков, иначе их там нет
        const freshOf = (now, before) => new Set([...now].filter((id) => !before.has(id)));
        if (inWas) {
            const freshIds = freshOf(inNow, inWas);
            // вернулось своё — молча; новое чужое — как раньше, с подсказкой
            if (!returnLost(list, 'audio', freshIds)) {
                const fresh = list.find((d) => d.kind === 'audioinput' && freshIds.has(d.deviceId));
                if (fresh) pickNewDevice(['microphoneSelect', 'initMicrophoneSelect'], fresh.deviceId, fresh.label, 'Микрофон');
            }
        }
        if (camWas) returnLost(list, 'video', freshOf(camNow, camWas));
        if (outWas && typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype) {
            const fresh = list.find((d) => d.kind === 'audiooutput' && outNow.has(d.deviceId) && !outWas.has(d.deviceId));
            if (fresh) pickNewDevice(['speakerSelect', 'initSpeakerSelect'], fresh.deviceId, fresh.label, 'Звук');
        }
    }

    // Стоковое обновление при смене устройств заново запрашивает камеру и
    // микрофон — getUserMedia посреди урока. Safari при этом перенастраивает
    // захват камеры на умолчания, и картинка меняет масштаб (Иван, 07.12:
    // «вставил наушники — изменился масштаб камеры»; в журнале камера тут же
    // пересоздалась). В комнате поля пересобираем сами, из одного перечня, без
    // захвата; на экране входа — как было: там кнопка «обновить» и есть просьба
    // перезапросить.
    // Подсказки (userLog) не закрывают окна. Подсказка стока — всплывашка того же
    // Swal, что и окно входа с предпросмотром, ввод имени, вопросы урока: Swal
    // держит одно окно, и подсказка его закрывала. 09.12 так встал вход Ивана в
    // свою комнату из Safari — «мелькнул предпросмотр, пустой экран, «Звук:
    // Динамики iMac»», и дальше ничего. Пока открыто окно, подсказки ждут и
    // показываются после него (последние три, не старше 20 с).
    function deferToastsBehindModals() {
        if (typeof userLog !== 'function' || userLog._mmDefer) return;
        const stock = userLog;
        const queue = [];
        let timer = null;
        const modalOpen = () => {
            const el = document.querySelector('.swal2-popup:not(.swal2-toast)');
            return !!el && el.getBoundingClientRect().width > 0;
        };
        const drain = () => {
            if (modalOpen()) return;
            clearInterval(timer);
            timer = null;
            const fresh = queue.splice(0).filter((q) => Date.now() - q.at < 20000).slice(-3);
            fresh.forEach((q, i) => setTimeout(() => stock.apply(null, q.args), i * 1200));
        };
        const wrapped = function (...args) {
            if (!modalOpen()) return stock.apply(this, args);
            queue.push({ args, at: Date.now() });
            if (!timer) timer = setInterval(drain, 500);
        };
        wrapped._mmDefer = true;
        userLog = wrapped; // глобальная функция стока — подменяем на месте
    }

    // ---------- доска: у всех сразу, закрывает педагог (Иван, 09.12) ----------
    //
    // Сток рассылает закрытие доски, а открытие — нет: у остальных она
    // появлялась только с первым штрихом (приём холста открывает её сам).
    // Теперь ведущий открыл — холст тут же уходит всем, и у них она открывается;
    // закрыл любым способом (крестиком или кнопкой) — закрывается у всех.
    // Доску, которую открыл педагог, студент не закрывает: крестик у него
    // спрятан, а кнопкой — ничего. Вошедшему позже, пока доска открыта, холст
    // отправляем сами.
    let wbRemote = false; // открыта у меня потому, что её открыл педагог
    let wbTeacherClosing = false;
    let wbPeers = 0;
    const wbPresenter = () => typeof isPresenter !== 'undefined' && !!isPresenter;
    function wrapWhiteboard() {
        if (typeof toggleWhiteboard !== 'function' || toggleWhiteboard._mm) return;
        const stockToggle = toggleWhiteboard;
        const wrapped = function () {
            if (typeof wbIsOpen !== 'undefined' && wbIsOpen && wbRemote && !wbPresenter() && !wbTeacherClosing) {
                if (typeof userLog === 'function') userLog('info', mmT('Доску закроет педагог'), 'top-end', 3000);
                return;
            }
            const was = wbIsOpen;
            stockToggle();
            if (wbPresenter() && was !== wbIsOpen) {
                try {
                    if (wbIsOpen) wbCanvasToJson();
                    else if (typeof whiteboardAction === 'function') whiteboardAction(getWhiteboardAction('close'));
                } catch (e) {
                    /* клиента ещё нет — некому рассылать */
                }
            }
            if (!wbIsOpen) wbRemote = false;
        };
        wrapped._mm = true;
        toggleWhiteboard = wrapped; // глобальная функция стока — подменяем на месте
        if (typeof JsonToWbCanvas === 'function' && !JsonToWbCanvas._mm) {
            const stockJson = JsonToWbCanvas;
            const json = function (...a) {
                const was = typeof wbIsOpen !== 'undefined' && wbIsOpen;
                const r = stockJson.apply(this, a);
                if (!was && wbIsOpen && !wbPresenter()) wbRemote = true;
                return r;
            };
            json._mm = true;
            JsonToWbCanvas = json;
        }
        if (typeof whiteboardAction === 'function' && !whiteboardAction._mm) {
            const stockAction = whiteboardAction;
            const action = function (data, emit = true) {
                // закрытие от педагога — его и закрывающая кнопка студента не держит
                if (!emit && data?.action === 'close') wbTeacherClosing = true;
                try {
                    return stockAction.call(this, data, emit);
                } finally {
                    wbTeacherClosing = false;
                }
            };
            action._mm = true;
            whiteboardAction = action;
        }
    }
    // «Нажатые» кнопки панели и всё, что зависит от того, открыта ли доска
    function syncPressedButtons() {
        const open = typeof wbIsOpen !== 'undefined' && !!wbIsOpen;
        for (const id of ['montemeetWhiteboardBtn', 'whiteboardButton']) {
            document.getElementById(id)?.classList.toggle('is-active', open);
        }
        const r = typeof rc !== 'undefined' ? rc : null;
        document.getElementById('settingsButton')?.classList.toggle('is-active', !!r?.isMySettingsOpen);
        document.getElementById('lowerHandButton')?.classList.add('is-active'); // видна — значит, рука поднята
        const pc = document.getElementById('montemeetPcSoundBtn');
        if (pc) pc.classList.toggle('is-active', pc.classList.contains('montemeet-on'));
        // крестик доски студенту, когда её открыл педагог, не нужен
        const close = document.getElementById('whiteboardCloseBtn');
        if (close) close.style.display = open && wbRemote && !wbPresenter() ? 'none' : '';
        // вошёл кто-то, пока доска у ведущего открыта, — холст ему (и всем) ещё раз
        const count = typeof participantsCount !== 'undefined' ? Number(participantsCount) || 0 : 0;
        if (open && wbPresenter()) {
            const n = count;
            if (n > wbPeers) {
                try {
                    wbCanvasToJson();
                } catch (e) {
                    /* не вышло — со следующим штрихом дойдёт */
                }
            }
            wbPeers = n;
        } else if (!open) {
            wbPeers = count;
        }
    }

    function tameStockDeviceRefresh() {
        if (typeof refreshMyAudioVideoDevices !== 'function' || refreshMyAudioVideoDevices._mm) return;
        const stock = refreshMyAudioVideoDevices;
        const quiet = async () => {
            const inRoom = typeof rc !== 'undefined' && rc && rc.producerLabel && rc.producerLabel.size > 0;
            if (!inRoom) return stock();
            await rebuildDeviceSelects('audio');
            await rebuildDeviceSelects('video');
        };
        quiet._mm = true;
        refreshMyAudioVideoDevices = quiet; // глобальная функция стока — подменяем на месте
    }
    // Выключенный микрофон на экране входа блокировал ОБА списка — и микрофонов,
    // и динамиков. Выбрать наушники, входя с выключенным микрофоном, было
    // нельзя, а динамики к микрофону и вовсе отношения не имеют (Иван,
    // 2026-08-11). Выбор здесь ничего не открывает, он только запоминается, так
    // что запирать его не за чем.
    function unlockInitSelects() {
        for (const id of ['initMicrophoneSelect', 'initSpeakerSelect']) {
            const el = document.getElementById(id);
            if (el && el.disabled) el.disabled = false;
        }
        if (typeof checkInitAudio !== 'function' || checkInitAudio._mm) return;
        const stock = checkInitAudio;
        checkInitAudio = function (allowed) {
            const r = stock(allowed);
            for (const id of ['initMicrophoneSelect', 'initSpeakerSelect']) {
                const el = document.getElementById(id);
                if (el) el.disabled = false;
            }
            return r;
        };
        checkInitAudio._mm = true;
    }

    function watchDeviceChanges() {
        if (deviceWatchDone || !navigator.mediaDevices?.enumerateDevices) return;
        deviceWatchDone = true;
        navigator.mediaDevices
            .enumerateDevices()
            .then((l) => {
                deviceSnapshot = deviceSnap(l);
                realIn = realOf(l, 'audioinput');
                realOut = realOf(l, 'audiooutput');
            })
            .catch(() => {});
        let timer = null;
        // событие о смене устройств приходит не во всех браузерах и не на всякую
        // смену: на маке подключение гарнитуры часто только переносит на неё
        // «устройство по умолчанию», и события может не быть вовсе
        navigator.mediaDevices.addEventListener?.('devicechange', () => {
            clearTimeout(timer);
            // системе нужно время доделать переключение, телефону — больше
            timer = setTimeout(checkDevices, 900);
        });
        // поэтому не полагаемся на него: раз в несколько секунд смотрим сами.
        // Перечитывание списка ничего не захватывает и разрешений не просит,
        // поэтому стоит дёшево; на скрытой вкладке не тратимся вовсе.
        keepDeviceChoice();
        deferToastsBehindModals();
        setInterval(() => {
            wrapWhiteboard();
            syncPressedButtons();
        }, 400);
        setInterval(() => {
            deferToastsBehindModals(); // обёртку перевода (MontemeetI18n) могли поставить позже — оборачиваем снова
            tameStockDeviceRefresh();
            keepDeviceChoice(); // поля появляются не сразу
            unlockInitSelects();
            syncSelectsToLiveCamera();
            offerTeacherSignIn();
            if (document.visibilityState === 'visible') checkDevices();
        }, 3000);
    }

    // Пересобираем поля выбора САМИ, из одного лишь перечня устройств.
    //
    // Стоковое обновление сначала заново запрашивает микрофон, и это дважды
    // подводит. В Safari такой запрос посреди звонка не проходит: флаг «звук
    // разрешён» гаснет, а вместе с ним навсегда отключаются и все последующие
    // обновления — список так и остаётся тем, что был на входе (Иван,
    // 2026-08-11). А ещё сток восстанавливает выбор по НОМЕРУ строки: стоит
    // списку измениться — и номер показывает уже на другое устройство.
    // Перечень устройств никакого захвата не требует и разрешений не просит.
    async function rebuildDeviceSelects(kind) {
        if (typeof addChild !== 'function') return;
        let devices;
        try {
            devices = await navigator.mediaDevices.enumerateDevices();
        } catch (e) {
            return;
        }
        const groups =
            kind === 'audio'
                ? [
                      ['audioinput', ['microphoneSelect', 'initMicrophoneSelect']],
                      ['audiooutput', ['speakerSelect', 'initSpeakerSelect']],
                  ]
                : [['videoinput', ['videoSelect', 'initVideoSelect']]];
        for (const [devKind, ids] of groups) {
            const els = ids.map((id) => document.getElementById(id)).filter(Boolean);
            if (!els.length) continue;
            let list = devices.filter((d) => d.kind === devKind);
            if (devKind === 'videoinput' && typeof mmDedupeCameras === 'function') list = mmDedupeCameras(devices);
            if (!list.length) continue;
            for (const el of els) {
                const chosen = el.value;
                // Порядок сохраняем прежний: уже знакомые устройства остаются на
                // своих местах, новые дописываются в конец. Система выдаёт их в
                // произвольном порядке и любит поднимать активное наверх — от
                // этого список перетасовывался на глазах (Иван, 2026-08-11).
                const seen = [...el.options].map((o) => o.value);
                const ordered = [
                    ...seen.map((v) => list.find((d) => d.deviceId === v)).filter(Boolean),
                    ...list.filter((d) => !seen.includes(d.deviceId)),
                ];
                // Собираем пункты отдельно и подменяем разом: если чистить живое
                // поле, между очисткой и восстановлением выбора оно на миг пустое
                // — и меню, построенное в этот момент, ставит галочку не туда.
                const spare = document.createElement('select');
                for (const d of ordered) await addChild(d, [spare]);
                el.replaceChildren(...spare.children);
                // выбор держим за устройством, а не за номером строки
                if ([...el.options].some((o) => o.value === chosen)) el.value = chosen;
            }
        }
    }

    // Выбор держится за УСТРОЙСТВОМ, кто бы список ни пересобрал.
    //
    // Стоковое обновление запоминает номер строки и возвращает его после
    // пересборки. Система же выдаёт устройства в произвольном порядке и любит
    // поднимать активное наверх — и тот же номер показывает уже на другую
    // камеру. Отсюда и расхождение: в настройках выбрана одна, галочка в
    // выпадающем списке стоит на другой (Иван, 2026-08-11). Бороться с
    // перестановками бесполезно, они системные; поэтому запоминаем сам выбор и
    // возвращаем его на место каждый раз, когда список поменялся.
    const stickyChoice = new Map(); // поле -> выбранное устройство
    const INIT_TWIN = {
        initVideoSelect: 'videoSelect',
        initMicrophoneSelect: 'microphoneSelect',
        initSpeakerSelect: 'speakerSelect',
    };
    const DEVICE_SELECTS = [
        'videoSelect',
        'microphoneSelect',
        'speakerSelect',
        'initVideoSelect',
        'initMicrophoneSelect',
        'initSpeakerSelect',
    ];
    function keepDeviceChoice() {
        for (const id of DEVICE_SELECTS) {
            const el = document.getElementById(id);
            if (!el || el.dataset.mmSticky) continue;
            el.dataset.mmSticky = '1';
            if (el.value) stickyChoice.set(id, el.value);
            // выбор человека — единственный источник правды
            el.addEventListener('change', () => {
                if (el.value) stickyChoice.set(id, el.value);
                // выбор на экране входа сток переносит в комнатное поле по
                // НОМЕРУ строки и молча — запоминаем и его, иначе наш сторож
                // вернёт то, что было до выбора
                const twin = INIT_TWIN[id];
                const other = twin && document.getElementById(twin);
                if (other?.value) stickyChoice.set(twin, other.value);
            });
            new MutationObserver(() => {
                const want = stickyChoice.get(id);
                if (!want || el.value === want) return;
                if ([...el.options].some((o) => o.value === want)) el.value = want;
            }).observe(el, { childList: true });
        }
    }

    // Что реально снимает камера — знает только сама дорожка.
    //
    // Списки переставляются, номера строк уезжают, обновления приходят от кого
    // угодно. Поэтому не пытаемся уследить за каждым, а приводим поля к
    // действительности: спрашиваем у работающей дорожки её устройство и
    // показываем в настройках и в меню именно его. Тогда картинка и подпись
    // расходиться не могут (Иван, 2026-08-11).
    function syncSelectsToLiveCamera() {
        if (typeof rc === 'undefined' || !rc?.producerLabel || typeof RoomClient === 'undefined') return;
        const producerId = rc.producerLabel.get(RoomClient.mediaType?.video);
        const track = producerId && rc.producers?.get?.(producerId)?.track;
        const deviceId = track?.readyState === 'live' ? track.getSettings?.().deviceId : null;
        if (!deviceId) return;
        // микрофона это не касается: там есть строка «по умолчанию», и человек
        // выбирает именно её, а дорожка вернёт конкретное устройство
        for (const sid of ['videoSelect', 'initVideoSelect']) {
            const el = document.getElementById(sid);
            if (!el || el.value === deviceId) continue;
            if (![...el.options].some((o) => o.value === deviceId)) continue;
            el.value = deviceId;
            stickyChoice.set(sid, deviceId);
        }
    }

    // Смена камеры из выпадающего меню посылает синтетическое событие, а сток
    // сбрасывает выбранное разрешение только для «доверенного». Новая камера
    // открывалась с разрешением предыдущей — кадр выходил обрезанным и
    // приближённым (Иван, 2026-08-11). Перехватываем на погружении, до
    // стокового обработчика, иначе сбрасывать уже поздно.
    let qualityResetDone = false;
    function resetQualityOnCameraPick() {
        if (qualityResetDone) return;
        qualityResetDone = true;
        document.addEventListener(
            'change',
            (e) => {
                if (e.target?.id !== 'videoSelect') return;
                const q = document.getElementById('videoQuality');
                if (q) q.selectedIndex = 0;
            },
            true
        );
    }
    resetQualityOnCameraPick();

    // список нужен свежим ровно в тот момент, когда его открывают — не ждём
    // очередного круга опроса
    function refreshDevicesOnDemand() {
        document.addEventListener(
            'click',
            (e) => {
                if (e.target.closest?.('#settingsButton, .device-dropdown-toggle, #tabDevicesBtn, #tabAudioBtn')) {
                    checkDevices();
                }
            },
            true
        );
    }
    watchDeviceChanges();
    refreshDevicesOnDemand();

    // Старые ссылки ещё носят имя в адресе, и скопированная из адресной строки
    // такая ссылка приводит студента в комнату под чужим именем. Имя к этому
    // моменту уже прочитано, поэтому просто убираем его из адреса — дальше
    // копировать нечего (Иван, 2026-08-11).
    function stripNameFromUrl() {
        try {
            const url = new URL(location.href);
            if (!url.searchParams.has('name')) return;
            url.searchParams.delete('name');
            history.replaceState(history.state, '', url.toString());
        } catch (e) {
            /* адрес трогать не обязательно */
        }
    }
    document.addEventListener('DOMContentLoaded', stripNameFromUrl);

    // ---------- вход педагога прямо из комнаты ----------
    //
    // Ссылка у педагога и студента одна и та же, и педагог заходит с любой
    // машины: из класса, из дому, с чужого компьютера. Просить его сперва
    // открыть кабинет — лишний шаг, который он забудет. Поэтому на экране
    // входа спрашиваем кабинет «кто я тут», и если это педагог своей комнаты —
    // просто подставляем имя. Если он не вошёл, показываем одну неброскую
    // кнопку; вход открывается ОТДЕЛЬНЫМ ОКНОМ, а не перебросом страницы,
    // чтобы не терять уже настроенные камеру и микрофон (Иван, 2026-08-11).
    const SIGNIN_LABEL = 'Я педагог — войти';
    // Кнопка выключена (Иван, 2026-08-12). Педагог приходит по ссылке из
    // расписания, а оно уже знает, кто он, и передаёт это билетом — просить его
    // входить ещё раз незачем. Прятать кнопку по совпадению имени с педагогом
    // комнаты мы отвергли: Катя Иванова у доски и Катя Иванова за партой —
    // обычное дело, и студентка увидела бы её без всякой причины. Сам код
    // оставлен: если путь через расписание где-то не сложится, включается
    // одной строкой.
    const SHOW_TEACHER_SIGNIN = false;
    let whoamiAsked = false;

    function roomIdNow() {
        try {
            return new URL(location.href).searchParams.get('room') || location.pathname.substring(6);
        } catch (e) {
            return '';
        }
    }

    async function whoami() {
        try {
            const r = await fetch('/whoami?room=' + encodeURIComponent(roomIdNow()), { credentials: 'same-origin' });
            return r.ok ? await r.json() : null;
        } catch (e) {
            return null;
        }
    }

    const nameInput = () => document.getElementById('usernameInput');

    function fillName(name) {
        const input = nameInput();
        if (!input || !name) return false;
        input.value = name;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
    }

    function joinNow() {
        // та же кнопка «Join meeting», что нажал бы человек
        document.querySelector('.swal2-confirm')?.click();
    }

    // та же иконка, что на кнопке входа в кабинете
    const GOOGLE_ICON =
        '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">' +
        '<path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1z"/>' +
        '<path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z"/>' +
        '<path fill="#FBBC05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.18a11 11 0 0 0 0 9.88l3.66-2.84z"/>' +
        '<path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15A11 11 0 0 0 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/></svg>';

    function addSignInButton() {
        if (!SHOW_TEACHER_SIGNIN) return;
        const actions = document.querySelector('.swal2-actions');
        if (!actions || !nameInput() || document.getElementById('montemeetSignIn')) return;
        const btn = document.createElement('button');
        btn.id = 'montemeetSignIn';
        btn.type = 'button';
        // swal2-styled даёт ту же высоту и отступы, что у «Присоединиться»
        btn.className = 'swal2-styled montemeet-signin';
        btn.innerHTML = GOOGLE_ICON + '<span></span>';
        btn.querySelector('span').textContent = mmT(SIGNIN_LABEL);
        btn.addEventListener('click', () => startSignIn(btn));
        // слева от «Присоединиться» (Иван, 2026-08-11)
        actions.insertBefore(btn, actions.firstChild);
    }

    function startSignIn(btn) {
        const w = window.open(
            '/oauth2/start?rd=%2Fsigned-in',
            'montemeet-signin',
            'width=520,height=680,menubar=no,toolbar=no'
        );
        btn.disabled = true;
        const started = Date.now();
        const tick = setInterval(async () => {
            const gone = !w || w.closed;
            const who = await whoami();
            if (who?.signedIn && who.name) {
                clearInterval(tick);
                try {
                    w?.close();
                } catch (e) {
                    /* окно уже закрыто */
                }
                btn.remove();
                // Связь с сервером устанавливается ПРИ ЗАГРУЗКЕ страницы, а не
                // при входе в комнату: к моменту входа в аккаунт сокет уже
                // подключён анонимно, и сервер по-прежнему видит гостя — педагог
                // попадал в зал ожидания собственного урока (Иван, 2026-08-11).
                // Поэтому перезагружаем: кабинет уже выдал имя и пропуск, так что
                // страница вернётся сразу в комнату и уже педагогом.
                if (who.owns) {
                    location.reload();
                    return;
                }
                // не своя комната: пропуска нет, входим участником под своим именем
                fillName(who.name);
                joinNow();
                return;
            }
            // окно закрыли, ничего не выбрав, или прошло слишком много времени
            if ((gone && Date.now() - started > 3000) || Date.now() - started > 120000) {
                clearInterval(tick);
                btn.disabled = false;
            }
        }, 1500);
    }

    // ---------- вход студента через Google (кабинет студента, записка моба 10.12) ----------
    //
    // Студенту, пришедшему по ссылке прямо в урок, — кнопка быстрого входа: заход
    // запишется в его историю посещений («Мои уроки» и «История» в кабинете
    // студента и в приложении). Вход — переходом к Google и обратно на эту же
    // страницу (кабинет, /mm/signin): сокет урока подключается при загрузке, и
    // аккаунт он должен нести уже с первого подключения. Включает кабинет
    // (реестр, studentSignIn). Педагогу, которого кабинет узнал, кнопка не нужна.
    let teacherHere = false;

    // имя аккаунта: кабинет кладёт его в читаемую куку рядом с сессией (прав не даёт)
    function studentAccount() {
        const m = /(?:^|;\s*)mm_acct=([^;]*)/.exec(document.cookie);
        if (!m) return null;
        try {
            return JSON.parse(decodeURIComponent(m[1])) || {};
        } catch (e) {
            return {};
        }
    }

    function addStudentSignIn() {
        if (teacherHere || typeof MontemeetProfile === 'undefined' || !MontemeetProfile.get()?.studentSignIn) return;
        const actions = document.querySelector('.swal2-actions');
        const input = nameInput();
        if (!actions || !input || document.getElementById('montemeetStudentSignIn')) return;
        const back = location.pathname + location.search;
        const acc = studentAccount();
        if (acc) {
            // вошёл: имя аккаунта — подсказкой в пустое поле (на уроке оно своё:
            // под родительским аккаунтом бывают разные дети), и строка «вы вошли»
            if (!input.value && acc.n) fillName(acc.n);
            const line = document.createElement('div');
            line.id = 'montemeetStudentSignIn';
            line.className = 'montemeet-student-line';
            const who = document.createElement('span');
            who.textContent = mmT('Вы вошли через Google') + (acc.n ? ': ' + acc.n : '');
            const out = document.createElement('a');
            out.href = '/mm/signout?back=' + encodeURIComponent(back);
            out.textContent = mmT('Выйти из аккаунта');
            line.append(who, ' · ', out);
            input.insertAdjacentElement('afterend', line);
            return;
        }
        const btn = document.createElement('button');
        btn.id = 'montemeetStudentSignIn';
        btn.type = 'button';
        btn.className = 'swal2-styled montemeet-signin';
        btn.innerHTML = GOOGLE_ICON + '<span></span>';
        btn.querySelector('span').textContent = mmT('Войти через Google');
        btn.addEventListener('click', () => {
            btn.disabled = true;
            location.href = '/mm/signin?back=' + encodeURIComponent(back);
        });
        // слева от «Присоединиться», как кнопка входа педагога (Иван, 2026-08-11)
        actions.insertBefore(btn, actions.firstChild);
    }

    // экран входа появляется не сразу — ловим его на общем проходе
    async function offerTeacherSignIn() {
        if (!nameInput()) return;
        if (whoamiAsked) {
            addSignInButton();
            addStudentSignIn();
            return;
        }
        whoamiAsked = true;
        const who = await whoami();
        if (!nameInput()) return;
        // уже вошёл: имя подставим, а нажать «войти» человек решит сам
        if (who?.signedIn && who.name) {
            teacherHere = !!who.teacher;
            fillName(who.name);
            addStudentSignIn();
            return;
        }
        addSignInButton();
        addStudentSignIn();
    }

    // перехваты, которые обязаны существовать ДО входа в комнату
    function patchRoomClient() {
        autoRenameOnConflict();
        chatWithoutParticipants();
        dismissLobbyToast();
    }
    (function waitForRoomClient(tries = 0) {
        patchRoomClient();
        if (roomClientProto()?._mmRename || tries > 200) return;
        setTimeout(() => waitForRoomClient(tries + 1), 20);
    })();
    document.addEventListener('DOMContentLoaded', patchRoomClient);

    // Кнопки на чужой плитке — два уточнения (Иван, 2026-08-14).
    //
    // «Отключить» на плитке ДЕМОНСТРАЦИИ экрана выгоняло студента из встречи
    // целиком, хотя педагог ждал, что прекратится только показ. Сток умеет
    // останавливать демонстрацию отдельным действием — его туда и ставим, а бан
    // с отключением с этой плитки убираем: на обычной плитке того же студента
    // и в списке участников они на месте.
    //
    // Свои же копии: педагог, вошедший со второго устройства, видел на себе
    // «Заблокировать» и «Отключить». Забанить себя посреди урока — не то, что
    // должно быть возможно по случайному касанию. Микрофон, камера, зеркало
    // остаются. Список участников намеренно не трогаем: если тёзка окажется
    // настоящим человеком, вывести его по-прежнему есть откуда.
    const isTwin = (peerId) =>
        typeof MontemeetLayout !== 'undefined' && !!MontemeetLayout.isMyTwin && MontemeetLayout.isMyTwin(peerId);

    // Прятать строку меню приходится классом: у стока на .navbar-dropdown-item
    // висит `display: flex !important`, и инлайновый display он перебивает —
    // строки оставались на экране, хотя код их «скрыл» (Иван, 2026-08-14).
    function hideDropdownRow(box, suffix) {
        box.querySelector(`[id$="${suffix}"]`)?.closest('.navbar-dropdown-item')?.classList.add('montemeet-row-off');
    }

    function addStopShareRow(box, peerId) {
        if (box.querySelector('.montemeet-stop-share')) return;
        if (typeof rc === 'undefined' || !rc?.createDropdownItem) return;
        const btn = document.createElement('button');
        btn.id = 'montemeetStopShare___' + peerId;
        btn.innerHTML = '<i class="fas fa-circle-stop"></i>';
        btn.addEventListener('click', () => rc.peerAction('me', peerId + '___pScreen', 'stop'));
        const item = rc.createDropdownItem(btn, mmT('Остановить показ'), box, 'red');
        item.classList.add('montemeet-stop-share');
        box.appendChild(item);
    }

    function groomPeerTiles() {
        if (typeof rc === 'undefined' || !rc) return;
        const teacher = typeof isPresenter !== 'undefined' && isPresenter;
        for (const box of document.querySelectorAll('.navbar-dropdown-content[id$="_videoExpandContent"]')) {
            const m = box.id.match(/^(.*)_(screen|video)__videoExpandContent$/);
            if (!m) continue;
            const [, peerId, kind] = m;
            const screen = kind === 'screen';
            const twin = isTwin(peerId);
            if (!screen && !twin) continue;
            hideDropdownRow(box, '___ban');
            hideDropdownRow(box, '___kickOut');
            if (screen && !twin && teacher) addStopShareRow(box, peerId);
        }
    }

    // На сенсорных устройствах без мыши панель и подписи не прячутся вовсе
    // (Иван, 01.12): навести на них нечем, и спрятанная панель для пальца —
    // это панель, которую надо сперва найти. Включаем стоковое «кнопки всегда
    // видны» — только в памяти, без сохранения, — а сам переключатель в
    // настройках там прячем: выключать нечего.
    const TOUCH_ONLY = (() => {
        try {
            return window.matchMedia('(hover: none) and (pointer: coarse)').matches;
        } catch (e) {
            return false;
        }
    })();
    if (TOUCH_ONLY) document.body.classList.add('montemeet-touch');
    function keepBarOnTouch() {
        if (!TOUCH_ONLY) return;
        try {
            if (typeof isButtonsBarOver !== 'undefined' && !isButtonsBarOver) isButtonsBarOver = true;
            if (typeof isKeepButtonsVisible !== 'undefined') isKeepButtonsVisible = true;
            if (typeof localStorageSettings !== 'undefined' && localStorageSettings && !localStorageSettings.keep_buttons_visible)
                localStorageSettings.keep_buttons_visible = true;
            const bar = document.getElementById('bottomButtons');
            // открытый чат или список на узком экране прячет панель сам — не мешаем
            if (bar && bar.style.display === 'none' && !document.body.classList.contains('montemeet-panel-open')) {
                bar.style.display = 'flex';
                if (typeof toggleClassElements === 'function') toggleClassElements('username', 'flex');
                if (typeof isButtonsVisible !== 'undefined') isButtonsVisible = true;
            }
            const sw = document.getElementById('switchKeepButtonsVisible');
            const row = sw?.closest('tr');
            if (row && row.style.display !== 'none') row.style.display = 'none';
            // Сколько места снизу занимает панель: на планшете — один ряд, на
            // телефоне — два, и подпись имени, поднятая на ряд, ложилась на
            // кнопки (стенд 01.12). Подписи и сетка берут отступ отсюда.
            if (bar && bar.style.display !== 'none') {
                const r = bar.getBoundingClientRect();
                if (r.height > 0) {
                    const space = Math.max(0, Math.ceil(window.innerHeight - r.top)) + 8 + 'px';
                    const root = document.documentElement.style;
                    if (root.getPropertyValue('--mm-bar-space') !== space) root.setProperty('--mm-bar-space', space);
                }
            }
        } catch (e) {
            /* сток ещё не поднялся — следующий тик */
        }
    }

    // Телефон — как приложение (решение Ивана 04.10 для приложения, для веба —
    // 01.12): один ряд — микрофон, камера, смена камеры, [вид], «ещё», выход.
    // Остальное уходит в меню «ещё» в том же порядке, что у приложения: чат,
    // участники, файл, заставка, «Поделиться», запись, настройки. Доски на
    // телефоне нет (Иван, 01.12: нужна на планшете, на смартфоне — нет).
    //
    // Сами кнопки остаются на месте, только убраны с глаз (Montemeet.css,
    // body.montemeet-phone-bar): их обработчики, значки и всё, что сток и мы
    // с ними делаем, работает как прежде, а пункт меню просто нажимает кнопку.
    // Есть ли пункт у этой роли — решает сама кнопка: спрятанная стоком или
    // ролью (класс hidden, display: none) в меню не попадает.
    const MORE_ITEMS = [
        { id: 'chatButton', icon: 'fas fa-comments', label: 'Чат', badge: 'chatUnreadBadge' },
        { id: 'participantsButton', icon: 'fas fa-users', label: 'Участники', badge: 'participantsCountBadge' },
        { id: 'montemeetFileShareBtn', icon: 'fas fa-file-upload', label: 'Отправить файл' },
        { id: 'montemeetSplashBtn', icon: 'fas fa-image', label: 'Заставка сцены', splash: true },
        { id: 'shareButton', icon: 'fas fa-share-alt', label: 'Поделиться комнатой' },
        { id: 'startRecButton', icon: 'fas fa-record-vinyl', label: 'Начать запись' },
        { id: 'stopRecButton', icon: 'fas fa-record-vinyl', label: 'Остановить запись' },
        { id: 'settingsButton', icon: 'fas fa-cogs', label: 'Настройки' },
    ];
    const isPhone = () => typeof isMobileDevice !== 'undefined' && !!isMobileDevice;

    function moreAvailable(item) {
        const el = document.getElementById(item.id);
        if (!el || el.classList.contains('hidden')) return null;
        if (getComputedStyle(el).display === 'none') return null;
        return el;
    }

    function closeMoreMenu() {
        const menu = document.getElementById('montemeetMoreMenu');
        if (menu) menu.hidden = true;
        document.getElementById('montemeetMoreBtn')?.setAttribute('aria-expanded', 'false');
    }

    function openMoreMenu() {
        let menu = document.getElementById('montemeetMoreMenu');
        if (!menu) {
            menu = document.createElement('div');
            menu.id = 'montemeetMoreMenu';
            menu.setAttribute('role', 'menu');
            menu.hidden = true;
            document.body.appendChild(menu);
            // касание мимо меню закрывает его; по самой кнопке «ещё» — её дело
            document.addEventListener(
                'pointerdown',
                (e) => {
                    if (menu.hidden) return;
                    if (menu.contains(e.target) || e.target.closest?.('#montemeetMoreBtn')) return;
                    closeMoreMenu();
                },
                true,
            );
        }
        menu.innerHTML = '';
        for (const item of MORE_ITEMS) {
            const el = moreAvailable(item);
            if (!el) continue;
            const row = document.createElement('button');
            row.type = 'button';
            row.setAttribute('role', 'menuitem');
            row.dataset.for = item.id;
            const icon = document.createElement('i');
            icon.className = item.icon;
            const text = document.createElement('span');
            text.textContent = mmT(item.label);
            row.append(icon, text);
            const badgeText = item.badge ? (document.getElementById(item.badge)?.textContent || '').trim() : '';
            const badgeShown = item.badge && !document.getElementById(item.badge)?.classList.contains('hidden');
            if (badgeText && badgeShown) {
                const b = document.createElement('em');
                b.textContent = badgeText;
                if (item.id === 'chatButton') b.className = 'mm-unread';
                row.appendChild(b);
            }
            if (item.splash) {
                // заставка убрана вручную — пункт перечёркнут, как и кнопка
                row.classList.toggle('mm-off', el.classList.contains('montemeet-slashed'));
            }
            row.addEventListener('click', () => {
                closeMoreMenu();
                el.click();
            });
            menu.appendChild(row);
        }
        menu.hidden = false;
        document.getElementById('montemeetMoreBtn')?.setAttribute('aria-expanded', 'true');
    }

    function phoneBar() {
        const bar = document.getElementById('bottomButtons');
        if (!bar) return;
        const phone = isPhone();
        document.body.classList.toggle('montemeet-phone-bar', phone);
        if (!phone) return;
        let btn = document.getElementById('montemeetMoreBtn');
        if (!btn) {
            btn = document.createElement('button');
            btn.id = 'montemeetMoreBtn';
            btn.type = 'button';
            btn.setAttribute('aria-haspopup', 'menu');
            btn.setAttribute('aria-expanded', 'false');
            btn.title = mmT('Ещё');
            btn.innerHTML = '<i class="fas fa-ellipsis"></i><span class="mm-dot" hidden></span>';
            btn.addEventListener('click', () => {
                const menu = document.getElementById('montemeetMoreMenu');
                if (menu && !menu.hidden) closeMoreMenu();
                else openMoreMenu();
            });
            bar.appendChild(btn);
        }
        // непрочитанное в чате — точка на «ещё», как в приложении
        const unread = document.getElementById('chatUnreadBadge');
        const dot = btn.querySelector('.mm-dot');
        const has = !!unread && !unread.classList.contains('hidden') && !!unread.textContent.trim();
        if (dot && dot.hidden === has) dot.hidden = !has;
    }

    // Смена камеры — и на планшетах (Иван, 01.12): у iPad и Android-планшета
    // две камеры, а сток показывает кнопку только телефонам. Меняет так же —
    // переворотом facingMode (RoomClient.getCameraConstraints).
    function tabletSwapCamera() {
        if (!MOBILE_OS || isPhone()) return;
        if (typeof BUTTONS !== 'undefined' && BUTTONS?.main?.swapCameraButton === false) return;
        const sw = document.getElementById('swapCameraButton');
        if (sw && sw.classList.contains('hidden')) sw.classList.remove('hidden');
    }

    // Превью своей камеры перед входом — в соотношении сторон самой камеры
    // (записка моба ВЕБУ-ПЛАНШЕТ §3, решение Ивана 30.11): в вертикальной камера
    // стоячая, и превью должно быть стоячим, а не полоской. Соотношение знает
    // только видео — отдаём его стилю переменной; размеры считает CSS.
    function syncPrejoinRatio() {
        if (!TOUCH_ONLY) return;
        const v = document.getElementById('initVideo');
        if (!v || !v.videoWidth || !v.videoHeight) return;
        const r = (v.videoWidth / v.videoHeight).toFixed(4);
        if (v.style.getPropertyValue('--mm-prev-ratio') !== r) v.style.setProperty('--mm-prev-ratio', r);
    }

    // Панель кнопок то показывается, то прячется. Отмечаем её состояние на body:
    // по нему CSS поднимает своё превью над панелью и — главное — запрещает
    // нажатия по невидимой панели, иначе тап по пустому месту внизу экрана
    // выключал камеру (Иван, 2026-08-09).
    setInterval(() => {
        keepBarOnTouch();
        tipOurButtons(); // заголовок кнопки мог смениться — подсказка вслед
        try {
            if (typeof rc !== 'undefined' && rc) ensureWhiteboardButton();
        } catch (e) {
            /* профиль ещё не пришёл */
        }
        phoneBar();
        tabletSwapCamera();
        syncPrejoinRatio();
        groomPeerTiles();
        // Панель чата закрывают и стоковым крестиком, а класс «панель открыта»
        // снимал только наш обработчик — после этого вёрстка прятала нижний
        // тулбар навсегда, и тапы по экрану переставали его вызывать
        // (Иван, 2026-08-10). Держим класс и признак по факту.
        if (typeof rc !== 'undefined' && rc) {
            const shown = document.getElementById('chatRoom')?.classList.contains('show');
            if (rc.isChatOpen && shown === false) rc.isChatOpen = false;
            const listOpen = !!rc.isParticipantsOpen && !document.getElementById('plist')?.classList.contains('hidden');
            markPanelOpen(!!rc.isChatOpen || listOpen);
        }
        if (!document.getElementById('bottomButtons')) return;
        document.body.classList.toggle('montemeet-bar-visible', !barHidden());
    }, 250);

    // Нажатие по пустому месту внизу экрана поднимает скрытый тулбар — и это же
    // нажатие успевает попасть по кнопке, которая только что под курсором (или
    // под пальцем) появилась. Запрет нажатий на скрытой панели снимался опросом
    // раз в четверть секунды, а между нажатием и кликом проходит меньше — в эту
    // щель оно и проскакивало (Иван, 2026-08-14). Смотрим на состояние панели в
    // момент нажатия и глушим ровно тот клик, который её и вызвал. Правило общее
    // для мыши и пальца: и там, и там панель появляется под указателем.
    function barHidden() {
        const bar = document.getElementById('bottomButtons');
        if (!bar) return true;
        const cs = getComputedStyle(bar);
        return cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) <= 0.05;
    }

    let tapStartedHidden = false;
    const rememberBar = () => {
        tapStartedHidden = barHidden();
    };
    document.addEventListener('pointerdown', rememberBar, true);
    document.addEventListener('touchstart', rememberBar, true);
    document.addEventListener(
        'click',
        (e) => {
            const wasHidden = tapStartedHidden;
            tapStartedHidden = false;
            if (!e.isTrusted) return;
            const bar = document.getElementById('bottomButtons');
            if (!bar?.contains(e.target)) return;
            // Полупрозрачная кнопка не нажимается: панель ещё проявляется, и
            // человек в неё не целился. Анимацию мы сняли совсем, но условие
            // оставляем — вернётся плавность, вернётся и защита.
            const halfThere = Number(getComputedStyle(bar).opacity) < 0.9;
            if (!wasHidden && !halfThere) return;
            e.preventDefault();
            e.stopImmediatePropagation();
        },
        true
    );

    // Камера, пережившая уход из вкладки. Браузер глушит захват в неактивной
    // вкладке; дорожка заканчивается, и сток по событию trackended просто
    // закрывает продюсера. Со стороны это выглядит так: видео замирает, потом
    // гаснет совсем и возвращается лишь спустя время — когда обрыв сокета
    // доводит дело до перезагрузки страницы (Иван, 2026-08-14). Вернулись во
    // вкладку — поднимаем камеру сами, без перезагрузки.
    const VIDEO_TYPE = (() => {
        try {
            return RoomClient.mediaType.video;
        } catch (e) {
            return 'videoType';
        }
    })();

    function videoTrack() {
        try {
            if (!rc?.producerExist(VIDEO_TYPE)) return null;
            return rc.producers?.get(rc.producerLabel.get(VIDEO_TYPE))?.track ?? null;
        } catch (e) {
            return null;
        }
    }

    // Камера считается живой, пока дорожка не кончилась и отдаёт кадры.
    function cameraLive() {
        const track = videoTrack();
        return !!track && track.readyState !== 'ended' && !track.muted;
    }

    let cameraWasOn = false; // камера работала, когда вкладку свернули
    let reviving = false;

    async function reviveCamera(why) {
        if (reviving) return;
        if (typeof rc === 'undefined' || !rc || !rc.socket?.connected) return;
        reviving = true;
        try {
            const deviceId = document.getElementById('videoSelect')?.value || null;
            if (rc.producerExist(VIDEO_TYPE)) {
                console.log('Montemeet: камера замерла (' + why + '), перезапускаем дорожку');
                rc.closeThenProduce(VIDEO_TYPE, deviceId);
            } else {
                console.log('Montemeet: камера закрылась (' + why + '), включаем заново');
                await rc.produce(VIDEO_TYPE, deviceId);
            }
        } catch (e) {
            console.warn('Montemeet: поднять камеру не удалось', e);
        } finally {
            setTimeout(() => {
                reviving = false;
            }, 5000);
        }
    }

    // Замершая камера. Вмешиваемся только когда она мертва СТОЙКО: браузер
    // поднимает muted и на мгновение — например, возвращая захват из фона, — а
    // лишний перезапуск дёргает раскладку у всех, кто на нас смотрит. Пять
    // секунд подряд, и только тогда (Иван, 2026-08-14). Пока крутится
    // прелоадер, картинка ещё может вернуться сама — вот эти секунды мы ей и
    // даём. Осознанно выключенную камеру не трогаем никогда: продюсера в этом
    // случае нет вовсе, а мы чиним только существующий, но замерший.
    const CAMERA_DEAD_MS = 5000;
    let deadSince = 0;
    setInterval(() => {
        if (document.visibilityState !== 'visible' || typeof rc === 'undefined' || !rc?.socket?.connected) {
            deadSince = 0;
            return;
        }
        const track = videoTrack();
        if (!track || cameraLive()) {
            deadSince = 0;
            return;
        }
        if (!deadSince) deadSince = Date.now();
        else if (Date.now() - deadSince >= CAMERA_DEAD_MS) {
            deadSince = 0;
            reviveCamera('замерла надолго');
        }
    }, 1000);

    // Переключились в другое приложение и вернулись — браузер успел заморозить
    // вкладку и порвать связь. Сток показывает баннер и ждёт нажатия; пробуем
    // переподключиться сами (Иван, 2026-08-09), а заодно поднять камеру.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') {
            cameraWasOn = cameraLive();
            return;
        }
        setTimeout(() => {
            try {
                if (typeof rc === 'undefined' || !rc || !rc.socket) return;
                if (!rc.socket.connected) {
                    console.log('Montemeet: соединение потеряно за время в фоне, переподключаемся');
                    rc.socket.connect();
                    return; // переподключение само поднимет комнату
                }
                // камеру закрыли, пока нас не было, — включаем обратно;
                // замершую (но живую) чинит наблюдатель выше, выждав своё
                if (cameraWasOn && !rc.producerExist(VIDEO_TYPE)) reviveCamera('пропала за время в фоне');
            } catch (e) {}
        }, 800);
    });

    // ------------------------------------------------------------------
    // Notification noise filter (Ivan, 2026-08-06): a student must not get a
    // toast for the teacher's routine actions — whiteboard open/close/lock,
    // editor, shared video, follow-me, moderator switches, other students'
    // raised hands. Important ones (mute/eject/lobby/files/recording consent)
    // pass through untouched. Installed on DOMContentLoaded so these wrappers
    // sit OUTSIDE the i18n ones and match the raw stock strings.
    // служебный шум, не нужный никому и никогда: блокировка экрана срабатывает
    // на телефоне при каждом гашении экрана и переключении приложения, и сток
    // рапортует о каждом таком событии попапом (Иван, 2026-08-09)
    // служебный шум, не нужный никому и никогда: блокировка экрана срабатывает
    // на телефоне при каждом гашении экрана и переключении приложения, и сток
    // рапортует о каждом таком событии попапом (Иван, 2026-08-09)
    const NOISE_ALWAYS_RE = [/Wake Lock/i];

    // Эхо чужого входа. Клиент педагога на входе рассылает по комнате текущие
    // настройки (Rules.js), и все остальные получают сообщения про запись,
    // зал ожидания и вещание — ни к чьему действию это не относится, а запись
    // у нас вообще не используется (Иван, 2026-08-14, «высветился какой-то
    // попап»). Гасим именно ЭХО: своё собственное подтверждение тот, кто
    // щёлкнул переключатель, по-прежнему видит.
    const ECHO_ACTIONS = new Set([
        'hostOnlyRecordingOn',
        'hostOnlyRecordingOff',
        'lobbyOn',
        'lobbyOff',
        'globalLobbyOn',
        'globalLobbyOff',
        'broadcasting',
    ]);

    const NOISE_RE = [
        /whiteboard action:/,
        /\b(open|close) editor\b/,
        /(cleared|locked|unlocked) the editor/,
        /(opened|closed) the video/,
        /Everyone Follows Me/,
        /has raised the hand/,
    ];
    const MOD_MSG_TYPES = new Set([
        'audio_cant_unmute',
        'video_cant_unhide',
        'screen_cant_share',
        'chat_cant_privately',
        'chat_cant_publicly',
        'chat_cant_chatgpt',
        'media_cant_sharing',
        'polls_cant_create',
    ]);

    function mmStudentInLesson() {
        try {
            if (MontemeetProfile.roles() !== 'lesson') return false;
        } catch (e) {
            return false;
        }
        return !(typeof isPresenter !== 'undefined' && isPresenter);
    }

    function noisyForStudent(message) {
        if (typeof message !== 'string') return false;
        if (NOISE_ALWAYS_RE.some((re) => re.test(message))) return true;
        return mmStudentInLesson() && NOISE_RE.some((re) => re.test(message));
    }

    document.addEventListener('DOMContentLoaded', () => {
        if (typeof window.userLog === 'function') {
            const orig = window.userLog;
            window.userLog = (icon, message, ...rest) => {
                if (noisyForStudent(message)) return;
                return orig(icon, message, ...rest);
            };
        }
        // на window класса нет — эта проверка молчала, и фильтр шума для
        // студента не ставился вовсе (найдено 2026-08-14)
        const proto = roomClientProto();
        if (proto) {
            if (typeof proto.userLog === 'function') {
                const orig = proto.userLog;
                proto.userLog = function (icon, message, ...rest) {
                    if (noisyForStudent(message)) return;
                    return orig.call(this, icon, message, ...rest);
                };
            }
            // emit === false — сообщение пришло по сокету, то есть это чужое
            // действие, а не наше
            if (typeof proto.roomAction === 'function') {
                const orig = proto.roomAction;
                proto.roomAction = function (action, emit = true, ...rest) {
                    if (emit === false && typeof action === 'string' && ECHO_ACTIONS.has(action)) return;
                    return orig.call(this, action, emit, ...rest);
                };
            }
            // moderator policy toasts arrive on every presenter (re)join push —
            // kill the whole call (sound('switch') included) for students
            if (typeof proto.roomMessage === 'function') {
                const orig = proto.roomMessage;
                proto.roomMessage = function (type, ...rest) {
                    if (MOD_MSG_TYPES.has(type) && mmStudentInLesson()) return;
                    return orig.call(this, type, ...rest);
                };
            }
        }
    });

    return { apply };
})();
