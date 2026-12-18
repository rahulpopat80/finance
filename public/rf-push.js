// =============================================================================
// Rahul Finance — Client Web Push (FCM) Controller
// Registers EVERY signed-in device with Firebase Cloud Messaging so alerts
// arrive whether the webapp is open, minimized, or completely closed.
// Automatically unregisters devices on Sign Out.
// =============================================================================
(function () {
    'use strict';

    const STORAGE_TOKEN_KEY = 'rf_fcm_device_token_v1';
    const STORAGE_DEVICE_ID_KEY = 'rf_fcm_device_id_v1';
    const STORAGE_FCM_DISABLED_KEY = 'rf_fcm_disabled_v1';
    const STORAGE_SOUND_KEY = 'rf_aio_sound_enabled_v1';
    const RECENT_ALERT_TTL_MS = 12000;

    const pushState = {
        initialized: false,
        supported: false,
        vapidKey: '',
        serverConfigured: false,
        activeDevices: 0,
        permission: typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
        token: '',
        fcmDisabled: false,
        busy: false,
        messaging: null,
        recentAlerts: new Map()
    };

    function readFcmDisabledPref() {
        try {
            return localStorage.getItem(STORAGE_FCM_DISABLED_KEY) === '1';
        } catch (_) {
            return false;
        }
    }

    function writeFcmDisabledPref(disabled) {
        pushState.fcmDisabled = Boolean(disabled);
        try {
            if (pushState.fcmDisabled) {
                localStorage.setItem(STORAGE_FCM_DISABLED_KEY, '1');
            } else {
                localStorage.removeItem(STORAGE_FCM_DISABLED_KEY);
            }
        } catch (_) {}
    }

    function readSoundEnabledPref() {
        try {
            const raw = localStorage.getItem(STORAGE_SOUND_KEY);
            return raw !== '0' && raw !== 'false';
        } catch (_) {
            return true;
        }
    }

    function writeSoundEnabledPref(enabled) {
        try {
            localStorage.setItem(STORAGE_SOUND_KEY, enabled ? '1' : '0');
        } catch (_) {}
    }

    function syncSoundUi() {
        const enabled = readSoundEnabledPref();
        const topSoundBtn = document.getElementById('topbar-sound-toggle');
        if (topSoundBtn) {
            topSoundBtn.classList.toggle('active', enabled);
            topSoundBtn.classList.toggle('is-sound-off', !enabled);
            topSoundBtn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
            topSoundBtn.innerHTML = enabled
                ? '<i class="fa-solid fa-volume-high" aria-hidden="true"></i><span id="topbar-sound-label">Sound ON</span>'
                : '<i class="fa-solid fa-volume-xmark" aria-hidden="true"></i><span id="topbar-sound-label">Sound OFF</span>';
        }
        const modalSoundBtn = document.getElementById('rf-push-sound-btn');
        if (modalSoundBtn) {
            modalSoundBtn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
            modalSoundBtn.textContent = enabled ? 'Sound: ON' : 'Sound: OFF';
            modalSoundBtn.classList.toggle('btn-primary', enabled);
            modalSoundBtn.classList.toggle('btn-secondary', !enabled);
        }
    }

    function setSoundEnabled(enabled, { silent = false } = {}) {
        const next = Boolean(enabled);
        writeSoundEnabledPref(next);
        syncSoundUi();
        try {
            window.dispatchEvent(new CustomEvent('rf:sound-changed', { detail: { enabled: next } }));
        } catch (_) {}
        if (!silent) {
            notifyToast(
                next ? 'Notification & signal sounds turned ON.' : 'Notification & signal sounds muted (Sound OFF).',
                'info'
            );
        }
        return next;
    }

    function toggleSound() {
        return setSoundEnabled(!readSoundEnabledPref());
    }

    window.RfSound = {
        isEnabled: readSoundEnabledPref,
        setEnabled: setSoundEnabled,
        toggle: toggleSound,
        syncUi: syncSoundUi
    };

    function getOrCreateDeviceId() {
        try {
            let id = localStorage.getItem(STORAGE_DEVICE_ID_KEY);
            if (!id) {
                id = 'rfdev_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
                localStorage.setItem(STORAGE_DEVICE_ID_KEY, id);
            }
            return id;
        } catch (_) {
            return 'rfdev_session';
        }
    }

    function detectDeviceLabel() {
        const ua = navigator.userAgent || '';
        const isStandalone = window.matchMedia?.('(display-mode: standalone)')?.matches || navigator.standalone === true;
        let os = 'Desktop';
        if (/iphone|ipad|ipod/i.test(ua)) os = 'iPhone/iPad';
        else if (/android/i.test(ua)) os = 'Android';
        else if (/macintosh|mac os/i.test(ua)) os = 'Mac';
        else if (/windows/i.test(ua)) os = 'Windows';
        else if (/linux/i.test(ua)) os = 'Linux';

        let browser = 'Browser';
        if (/edg\//i.test(ua)) browser = 'Edge';
        else if (/chrome|crios/i.test(ua)) browser = 'Chrome';
        else if (/safari/i.test(ua) && !/chrome/i.test(ua)) browser = 'Safari';
        else if (/firefox/i.test(ua)) browser = 'Firefox';

        return `${os} ${browser}${isStandalone ? ' (PWA)' : ''}`;
    }

    function isIosWithoutPwa() {
        const ua = (navigator.userAgent || '').toLowerCase();
        const isIos = /iphone|ipad|ipod/.test(ua);
        const isStandalone = window.matchMedia?.('(display-mode: standalone)')?.matches || navigator.standalone === true;
        return isIos && !isStandalone;
    }

    function getCurrentAuthSession() {
        if (window.RfAuthAdmin && typeof window.RfAuthAdmin.getSession === 'function') {
            return window.RfAuthAdmin.getSession();
        }
        try {
            const raw = sessionStorage.getItem('rf_auth_session_v2') || localStorage.getItem('rf_google_session_v2');
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && parsed.loggedIn) return parsed;
            }
        } catch (_) {}
        return null;
    }

    async function buildAuthHeaders() {
        const headers = {
            'Content-Type': 'application/json',
            'X-Requested-With': 'RahulFinanceTerminal'
        };
        const sess = getCurrentAuthSession();
        if (sess && sess.loggedIn) {
            headers['X-RF-Session'] = 'signed-in';
        }
        try {
            const auth = window.rfFirebase?.auth || (window.firebase?.auth ? window.firebase.auth() : null);
            const fbUser = auth?.currentUser;
            if (fbUser && typeof fbUser.getIdToken === 'function') {
                const idToken = await fbUser.getIdToken();
                if (idToken) {
                    headers.Authorization = `Bearer ${idToken}`;
                }
            }
        } catch (_) {}
        return headers;
    }

    function notifyToast(msg, type = 'info', clickData = null) {
        if (clickData && typeof clickData === 'object' && typeof window.appendNotificationMsgLog === 'function') {
            window.appendNotificationMsgLog(clickData);
        }
        let toastMsg = msg;
        if (clickData && typeof clickData === 'object' && window.RfAiChartsEngine?.parseStructuredNotificationScriptParts) {
            const parts = window.RfAiChartsEngine.parseStructuredNotificationScriptParts(clickData);
            if (parts && parts.pipeText) {
                const resBadge = window.RfAiChartsEngine.formatStandardNotifResultBadge?.(clickData.resultText || clickData.status || clickData.title, clickData);
                const prefix = (resBadge && resBadge !== 'OPEN') ? `${resBadge.toUpperCase()} · ` : '';
                const bodyStr = String(clickData.body || '').trim();
                toastMsg = `${prefix}${parts.pipeText}${bodyStr ? ' — ' + bodyStr : ''}`;
            }
        }
        if (typeof window.showNotification === 'function') {
            const el = window.showNotification(toastMsg, type);
            if (el && clickData && typeof clickData === 'object') {
                el.style.cursor = 'pointer';
                el.title = 'Click to open Fullscreen Chart';
                el.addEventListener('click', () => handleDeepLinkData(clickData));
            }
        }
    }

    function isDuplicateRecentAlert(key) {
        const now = Date.now();
        for (const [k, ts] of pushState.recentAlerts.entries()) {
            if (now - ts > RECENT_ALERT_TTL_MS) pushState.recentAlerts.delete(k);
        }
        if (pushState.recentAlerts.has(key)) return true;
        pushState.recentAlerts.set(key, now);
        return false;
    }

    const pendingPushSyncQueue = [];
    let pushSyncFlushTimer = null;

    function isAiDigitalListPayload(data) {
        if (!data || typeof data !== 'object') return false;
        if (String(data.tabTarget || '').toLowerCase() === 'ai-digital-list') return true;
        const src = String(data.source || data.module || '').toLowerCase();
        return (
            src.includes('ai_charts') || src.includes('ai charts') ||
            src.includes('ai_digital') || src.includes('ai digital') ||
            src.includes('candle_chart') || src.includes('candle chart')
        );
    }

    function tryDeliverPushSignalToUi(data) {
        if (!data || typeof data !== 'object') return true;
        if (String(data.type || '').toUpperCase() === 'RF_TEST_PUSH') return true;
        if (isAiDigitalListPayload(data)) {
            if (typeof window.ingestExternalLedgerSignal === 'function') {
                window.ingestExternalLedgerSignal(data);
                return true;
            }
            return false;
        }
        const mod = String(data.module || '').toUpperCase();
        if (mod === 'MCX' || mod === 'INDEX' || mod === 'NSE' || String(data.tabTarget || '').toLowerCase() === 'all-in-one') {
            if (window.RahulAllInOneTerminal && typeof window.RahulAllInOneTerminal.ingestExternalSignal === 'function') {
                window.RahulAllInOneTerminal.ingestExternalSignal(data);
                return true;
            }
            return false;
        }
        return true;
    }

    function flushPendingPushSyncQueue(attempt = 0) {
        if (pendingPushSyncQueue.length === 0) return;
        const remaining = [];
        for (const item of pendingPushSyncQueue) {
            const notifLogged = typeof window.appendNotificationMsgLog === 'function'
                ? (window.appendNotificationMsgLog(item), true)
                : false;
            const uiDelivered = tryDeliverPushSignalToUi(item);
            if (!notifLogged || !uiDelivered) {
                remaining.push(item);
            }
        }
        pendingPushSyncQueue.length = 0;
        pendingPushSyncQueue.push(...remaining);
        if (pendingPushSyncQueue.length > 0 && attempt < 40) {
            pushSyncFlushTimer = setTimeout(() => flushPendingPushSyncQueue(attempt + 1), 300);
        }
    }

    function routeIncomingPushSignalToLogs(data) {
        if (!data || typeof data !== 'object') return false;
        const notifLogged = typeof window.appendNotificationMsgLog === 'function'
            ? (window.appendNotificationMsgLog(data), true)
            : false;
        const uiDelivered = tryDeliverPushSignalToUi(data);
        if (notifLogged && uiDelivered) return true;
        pendingPushSyncQueue.push(data);
        if (pendingPushSyncQueue.length > 120) pendingPushSyncQueue.shift();
        if (!pushSyncFlushTimer) {
            pushSyncFlushTimer = setTimeout(() => {
                pushSyncFlushTimer = null;
                flushPendingPushSyncQueue(0);
            }, 250);
        }
        return false;
    }

    async function syncRecentServerSignals() {
        try {
            await replayCachedSwPushInbox();
        } catch (_) {}
        const sess = getCurrentAuthSession();
        if (!sess || !sess.loggedIn) return;
        try {
            const headers = await buildAuthHeaders();
            const res = await fetch('/api/push/recent-signals', {
                method: 'GET',
                headers,
                cache: 'no-store'
            });
            if (!res.ok) return;
            const json = await res.json();
            if (json && json.ok && Array.isArray(json.signals)) {
                // Process oldest-to-newest so newest ends up on top after sorting
                for (let i = json.signals.length - 1; i >= 0; i--) {
                    routeIncomingPushSignalToLogs(json.signals[i]);
                }
            }
        } catch (_) {}
    }

    function detectStockSymbolFallback(sym) {
        if (typeof window.aidIsStockSymbol === 'function') {
            return window.aidIsStockSymbol(sym);
        }
        const s = String(sym || '').toUpperCase().replace(/\.NS$|\.BO$/i, '').replace(/\s+/g, '').trim();
        if (!s) return false;
        return !['NIFTY', 'NIFTY50', 'SENSEX', 'BANKNIFTY', 'GOLD', 'GOLDM', 'SILVER', 'SILVERM', 'FINNIFTY', 'MIDCPNIFTY'].includes(s);
    }

    function normalizeSourceForAid(rawSrc) {
        const lower = String(rawSrc || '').toLowerCase();
        if (lower.includes('candle')) return 'candle_chart_basic';
        if (lower.includes('charts')) return 'ai_charts';
        return 'ai_digital';
    }

    function launchAidFullscreenWithRetry(data, attempt = 0) {
        const sym = String(data.symbolCode || data.symbol || data.scriptName || 'NIFTY').trim();
        const src = normalizeSourceForAid(data.source || data.module);
        const sigId = String(data.rawSigId || data.sigId || data.signalId || '').trim();
        const sigSec = Number(data.signalTimeSec || data.candleTime) || 0;
        const interval = String(data.interval || '5m').toLowerCase();
        if (typeof window.openAidChartFullscreenForScript === 'function') {
            window.openAidChartFullscreenForScript(sym, {
                source: src,
                sigId,
                signalTimeSec: sigSec,
                interval
            });
            return true;
        }
        if (attempt < 20) {
            setTimeout(() => launchAidFullscreenWithRetry(data, attempt + 1), 250);
        }
        return false;
    }

    function launchAioFullscreenWithRetry(data, attempt = 0) {
        const aio = window.RahulAllInOneTerminal;
        if (aio && typeof aio.openFullscreenForSignal === 'function') {
            aio.openFullscreenForSignal(data);
            return true;
        }
        if (attempt < 20) {
            setTimeout(() => launchAioFullscreenWithRetry(data, attempt + 1), 250);
        }
        return false;
    }

    function handleDeepLinkData(data) {
        if (!data || typeof data !== 'object') return;
        routeIncomingPushSignalToLogs(data);
        const openFs = String(data.openFs ?? '1') !== '0';

        if (isAiDigitalListPayload(data)) {
            const symForCat = String(data.symbolCode || data.symbol || data.scriptName || '');
            const isStock = detectStockSymbolFallback(symForCat);
            if (typeof window.setAidListCategory === 'function') {
                window.setAidListCategory(isStock ? 'stocks' : 'indices', { skipAutoScan: true, skipPaneSync: true });
            }
            const listTabBtn = document.getElementById('tab-ai-digital-list');
            if (listTabBtn) listTabBtn.click();
            if (typeof window.renderAiDigitalListTable === 'function') {
                window.renderAiDigitalListTable({ skipAutoScan: true, skipPaneSync: true });
            }
            if (openFs && symForCat) {
                launchAidFullscreenWithRetry(data, 0);
            }
            return;
        }

        const tabId = String(data.tabId || '').toLowerCase();
        const aioTabBtn = document.getElementById('tab-all-in-one');
        if (aioTabBtn) aioTabBtn.click();
        if (openFs && (data.symbolCode || data.symbol || ['mcx', 'index', 'nse'].includes(tabId))) {
            launchAioFullscreenWithRetry(data, 0);
            return;
        }
        if (window.RahulAllInOneTerminal && typeof window.RahulAllInOneTerminal.switchTab === 'function') {
            const validTab = ['mcx', 'index', 'nse', 'log'].includes(tabId) ? tabId : 'log';
            window.RahulAllInOneTerminal.switchTab(validTab);
        }
    }

    async function replayCachedSwPushInbox() {
        if (typeof caches === 'undefined') return null;
        let pendingClick = null;
        try {
            const cache = await caches.open('rf-push-inbox-v1');
            const inboxResp = await cache.match('/_rf_push_inbox.json');
            if (inboxResp) {
                const list = await inboxResp.json();
                if (Array.isArray(list)) {
                    for (let i = list.length - 1; i >= 0; i--) {
                        routeIncomingPushSignalToLogs(list[i]);
                    }
                }
            }
            const clickResp = await cache.match('/_rf_last_click.json');
            if (clickResp) {
                pendingClick = await clickResp.json();
                await cache.delete('/_rf_last_click.json');
            }
        } catch (_) {}
        return pendingClick;
    }

    async function applyInitialDeepLinkFromUrl() {
        try {
            const cachedClick = await replayCachedSwPushInbox();
            const params = new URLSearchParams(window.location.search);
            const tab = params.get('tab');
            const aioTab = params.get('aioTab');
            if (tab === 'ai-digital-list') {
                setTimeout(() => {
                    handleDeepLinkData({
                        ...(cachedClick || {}),
                        tabTarget: 'ai-digital-list',
                        source: params.get('src') || cachedClick?.source || 'ai_charts',
                        symbolCode: params.get('sym') || cachedClick?.symbolCode || '',
                        openFs: params.get('openFs') || cachedClick?.openFs || '1',
                        sigId: params.get('sigId') || cachedClick?.sigId || '',
                        signalTimeSec: params.get('sigSec') || cachedClick?.signalTimeSec || '',
                        interval: params.get('tf') || cachedClick?.interval || '5m'
                    });
                }, 450);
            } else if (tab === 'all-in-one' && aioTab) {
                setTimeout(() => {
                    handleDeepLinkData({
                        ...(cachedClick || {}),
                        tabId: aioTab,
                        symbolCode: params.get('sym') || cachedClick?.symbolCode || '',
                        sigId: params.get('sigId') || cachedClick?.sigId || '',
                        openFs: params.get('openFs') || cachedClick?.openFs || '1'
                    });
                }, 450);
            } else if (cachedClick) {
                setTimeout(() => handleDeepLinkData(cachedClick), 450);
            }
        } catch (_) {}
    }

    async function fetchPushConfig() {
        try {
            const res = await fetch('/api/push/config', { cache: 'no-store' });
            if (!res.ok) return null;
            const cfg = await res.json();
            pushState.vapidKey = String(cfg.vapidKey || '').trim();
            pushState.serverConfigured = Boolean(cfg.serverConfigured);
            pushState.activeDevices = Number(cfg.activeDevices) || 0;
            return cfg;
        } catch (_) {
            return null;
        }
    }

    async function getActiveServiceWorkerRegistration() {
        if (!('serviceWorker' in navigator)) return null;
        try {
            if (window.__rfSwRegistration) return window.__rfSwRegistration;
            const existing = await navigator.serviceWorker.getRegistration('/');
            if (existing) {
                window.__rfSwRegistration = existing;
                return existing;
            }
            const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
            window.__rfSwRegistration = reg;
            return reg;
        } catch (_) {
            try {
                return await navigator.serviceWorker.ready;
            } catch (_) {
                return null;
            }
        }
    }

    function getFirebaseMessagingInstance() {
        if (pushState.messaging) return pushState.messaging;
        try {
            if (window.firebase && typeof window.firebase.messaging === 'function') {
                if (typeof window.firebase.messaging.isSupported === 'function' && !window.firebase.messaging.isSupported()) {
                    return null;
                }
                pushState.messaging = window.firebase.messaging();
                pushState.messaging.onMessage((payload) => {
                    const notif = payload?.notification || {};
                    const data = payload?.data || {};
                    const title = String(notif.title || data.title || 'Rahul Finance Alert');
                    const body = String(notif.body || data.body || '');
                    const enrichedData = { ...data, title, body };
                    routeIncomingPushSignalToLogs(enrichedData);
                    const dedupeKey = String(data.tag || data.signalId || `${title}|${body}`);
                    if (isDuplicateRecentAlert(dedupeKey)) return;
                    notifyToast(`${title}${body ? ' — ' + body : ''}`, 'success', enrichedData);
                });
                return pushState.messaging;
            }
        } catch (_) {}
        return null;
    }

    async function registerDeviceTokenWithServer(token) {
        const sess = getCurrentAuthSession();
        if (!sess || !sess.loggedIn || !token) return false;
        try {
            const headers = await buildAuthHeaders();
            const res = await fetch('/api/push/register', {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    token,
                    deviceId: getOrCreateDeviceId(),
                    deviceLabel: detectDeviceLabel(),
                    platform: navigator.platform || 'web',
                    authMode: sess.authMode || 'password',
                    email: sess.email || '',
                    uid: sess.uid || ''
                })
            });
            if (!res.ok) return false;
            const json = await res.json();
            if (json && json.ok) {
                pushState.token = token;
                pushState.activeDevices = Number(json.activeDevices) || pushState.activeDevices;
                pushState.serverConfigured = Boolean(json.serverConfigured);
                try {
                    localStorage.setItem(STORAGE_TOKEN_KEY, token);
                } catch (_) {}
                updatePushUi();
                return true;
            }
        } catch (_) {}
        return false;
    }

    async function obtainAndRegisterToken({ promptPermission = false } = {}) {
        if (pushState.busy) return { ok: false, reason: 'busy' };
        if (readFcmDisabledPref()) {
            pushState.fcmDisabled = true;
            updatePushUi();
            return { ok: false, reason: 'disabled_by_user' };
        }
        if (typeof Notification === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
            pushState.supported = false;
            updatePushUi();
            return { ok: false, reason: 'unsupported' };
        }

        const sess = getCurrentAuthSession();
        if (!sess || !sess.loggedIn) {
            return { ok: false, reason: 'not_signed_in' };
        }

        pushState.busy = true;
        updatePushUi();

        try {
            if (!pushState.vapidKey) {
                await fetchPushConfig();
            }
            if (!pushState.vapidKey) {
                return { ok: false, reason: 'missing_vapid' };
            }

            let perm = Notification.permission;
            if (perm === 'default' && promptPermission) {
                perm = await Notification.requestPermission();
            }
            pushState.permission = perm;
            if (perm !== 'granted') {
                updatePushUi();
                return { ok: false, reason: perm };
            }

            const swReg = await getActiveServiceWorkerRegistration();
            const messaging = getFirebaseMessagingInstance();
            if (!swReg || !messaging) {
                return { ok: false, reason: 'sdk_unavailable' };
            }

            const token = await messaging.getToken({
                vapidKey: pushState.vapidKey,
                serviceWorkerRegistration: swReg
            });
            if (!token) {
                return { ok: false, reason: 'no_token' };
            }

            const saved = await registerDeviceTokenWithServer(token);
            return { ok: saved, token };
        } catch (err) {
            console.warn('[RfPush] Token registration failed:', err?.message || err);
            return { ok: false, reason: err?.message || 'error' };
        } finally {
            pushState.busy = false;
            updatePushUi();
        }
    }

    async function enableNotificationsFromUserGesture() {
        if (isIosWithoutPwa()) {
            notifyToast('On iPhone/iPad: tap Share -> Add to Home Screen first, then open the installed app to enable closed-app alerts.', 'warning');
            const iosModal = document.getElementById('ios-pwa-install-modal');
            if (iosModal) iosModal.classList.remove('hidden');
            return;
        }
        writeFcmDisabledPref(false);
        const res = await obtainAndRegisterToken({ promptPermission: true });
        if (res.ok) {
            notifyToast('FCM Push Notifications enabled on this device!', 'success');
        } else if (res.reason === 'denied') {
            notifyToast('Notifications are blocked in your browser settings. Please allow notifications for this site.', 'error');
        } else if (res.reason === 'not_signed_in') {
            notifyToast('Please sign in first to register this device for push alerts.', 'warning');
        } else if (res.reason === 'unsupported') {
            notifyToast('This browser does not support background Web Push notifications.', 'warning');
        } else {
            notifyToast('Could not activate FCM push right now. In-app alerts remain active.', 'warning');
        }
    }

    async function disableNotificationsFromUserGesture() {
        if (pushState.busy) return { ok: false, reason: 'busy' };
        pushState.busy = true;
        writeFcmDisabledPref(true);
        updatePushUi();

        let token = pushState.token;
        if (!token) {
            try {
                token = localStorage.getItem(STORAGE_TOKEN_KEY) || '';
            } catch (_) {}
        }
        pushState.token = '';
        try {
            localStorage.removeItem(STORAGE_TOKEN_KEY);
        } catch (_) {}

        try {
            const messaging = getFirebaseMessagingInstance();
            if (messaging && typeof messaging.deleteToken === 'function') {
                await messaging.deleteToken();
            }
        } catch (_) {}

        if (token) {
            try {
                const res = await fetch('/api/push/unregister', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token })
                });
                if (res.ok) {
                    const json = await res.json().catch(() => ({}));
                    if (Number.isFinite(Number(json.activeDevices))) {
                        pushState.activeDevices = Number(json.activeDevices);
                    }
                }
            } catch (_) {}
        }

        pushState.busy = false;
        updatePushUi();
        notifyToast('FCM Push Notifications turned OFF. Small in-app notifications remain active.', 'info');
        return { ok: true };
    }

    async function toggleFcmNotifications() {
        const perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
        const isFcmActive = !readFcmDisabledPref() && perm === 'granted' && Boolean(pushState.token);
        if (isFcmActive) {
            return disableNotificationsFromUserGesture();
        }
        return enableNotificationsFromUserGesture();
    }

    async function sendTestNotification() {
        if (readFcmDisabledPref()) {
            notifyToast('FCM Push is turned OFF on this device. Turn On FCM first to test closed-app push.', 'warning');
            return;
        }
        const sess = getCurrentAuthSession();
        if (!sess || !sess.loggedIn) {
            notifyToast('Please sign in first to send a test push notification.', 'warning');
            return;
        }
        if (Notification.permission === 'default') {
            await obtainAndRegisterToken({ promptPermission: true });
        }
        const testBtn = document.getElementById('rf-push-test-btn');
        if (testBtn) testBtn.disabled = true;
        try {
            const headers = await buildAuthHeaders();
            const res = await fetch('/api/push/test', {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    scope: 'all',
                    token: pushState.token || '',
                    email: sess.email || '',
                    uid: sess.uid || ''
                })
            });
            const json = await res.json().catch(() => ({}));
            if (res.ok && json.ok) {
                pushState.activeDevices = Number(json.totalDevices) || pushState.activeDevices;
                updatePushUi();
                if (json.sentCount > 0) {
                    notifyToast(`Push notification sent to ${json.sentCount} signed-in device(s)!`, 'success');
                } else {
                    notifyToast(json.message || 'No signed-in devices registered yet. Click Enable FCM Alerts first.', 'warning');
                }
            } else if (json && json.serverConfigured === false) {
                notifyToast('Push server setup is pending. Complete server credentials setup to send notifications.', 'warning');
            } else {
                notifyToast(json?.error || 'Test push notification failed.', 'error');
            }
        } catch (_) {
            notifyToast('Network error sending test push notification.', 'error');
        } finally {
            if (testBtn) testBtn.disabled = false;
        }
    }

    async function handleSignOut() {
        let token = pushState.token;
        if (!token) {
            try {
                token = localStorage.getItem(STORAGE_TOKEN_KEY) || '';
            } catch (_) {}
        }
        pushState.token = '';
        try {
            localStorage.removeItem(STORAGE_TOKEN_KEY);
        } catch (_) {}
        if (token) {
            try {
                await fetch('/api/push/unregister', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token })
                });
            } catch (_) {}
        }
        updatePushUi();
    }

    async function handleSignIn(session) {
        if (!session || !session.loggedIn) return;
        await fetchPushConfig();
        syncRecentServerSignals();
        if (readFcmDisabledPref()) {
            pushState.fcmDisabled = true;
            updatePushUi();
            return;
        }
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            await obtainAndRegisterToken({ promptPermission: false });
        } else {
            updatePushUi();
        }
    }

    async function relayLiveSignal(signal, eventType = 'NEW') {
        if (!signal || !signal.id) return;
        if (typeof window.appendNotificationMsgLog === 'function') {
            window.appendNotificationMsgLog({ ...signal, eventType });
        }
        const sess = getCurrentAuthSession();
        if (!sess || !sess.loggedIn) return;
        try {
            const headers = await buildAuthHeaders();
            await fetch('/api/push/notify-signal', {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    signal,
                    eventType,
                    email: sess.email || '',
                    uid: sess.uid || ''
                })
            });
        } catch (_) {}
    }

    function updatePushUi() {
        const perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
        pushState.permission = perm;
        pushState.fcmDisabled = readFcmDisabledPref();
        const isActive = !pushState.fcmDisabled && perm === 'granted' && Boolean(pushState.token);

        const topBtn = document.getElementById('topbar-push-btn');
        const topLabel = document.getElementById('topbar-push-label');
        if (topBtn) {
            topBtn.classList.toggle('is-push-active', isActive);
            topBtn.classList.toggle('is-push-off', pushState.fcmDisabled);
            topBtn.classList.toggle('is-push-denied', !pushState.fcmDisabled && perm === 'denied');
            topBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
            if (topLabel) {
                topLabel.textContent = pushState.busy
                    ? 'Updating...'
                    : (pushState.fcmDisabled
                        ? 'FCM OFF'
                        : (isActive ? 'FCM ON' : (perm === 'denied' ? 'FCM Blocked' : 'Enable FCM')));
            }
        }

        const badge = document.getElementById('rf-push-status-pill');
        const meta = document.getElementById('rf-push-meta-text');
        const enableBtn = document.getElementById('rf-push-enable-btn');
        const disableBtn = document.getElementById('rf-push-disable-btn');
        const iosNote = document.getElementById('rf-push-ios-note');

        if (badge) {
            badge.classList.remove('is-active', 'is-warn', 'is-denied');
            if (pushState.fcmDisabled) {
                badge.textContent = 'Turned Off (In-App Only)';
                badge.classList.add('is-warn');
            } else if (isActive && pushState.serverConfigured) {
                badge.textContent = 'Active (Closed-App Ready)';
                badge.classList.add('is-active');
            } else if (isActive && !pushState.serverConfigured) {
                badge.textContent = 'Device Ready · Server Pending';
                badge.classList.add('is-warn');
            } else if (perm === 'denied') {
                badge.textContent = 'Blocked in Browser';
                badge.classList.add('is-denied');
            } else if (perm === 'unsupported') {
                badge.textContent = 'Unsupported Browser';
                badge.classList.add('is-denied');
            } else {
                badge.textContent = 'Not Enabled on This Device';
                badge.classList.add('is-warn');
            }
        }

        if (meta) {
            const devCount = pushState.activeDevices;
            const countTxt = devCount === 1 ? '1 signed-in device registered' : `${devCount} signed-in devices registered`;
            if (pushState.fcmDisabled) {
                meta.textContent = `FCM is turned OFF on this device (${countTxt}). Small in-app notifications still appear while open.`;
            } else {
                meta.textContent = pushState.serverConfigured
                    ? `${countTxt} · 24x7 server monitor delivers FCM alerts even when app is closed.`
                    : `${countTxt} · Complete server push setup to activate closed-app alert delivery.`;
            }
        }

        if (enableBtn) {
            enableBtn.disabled = pushState.busy;
            enableBtn.textContent = pushState.fcmDisabled
                ? 'Turn On FCM Alerts'
                : (isActive ? 'Refresh FCM Token' : 'Enable FCM Alerts');
        }

        if (disableBtn) {
            disableBtn.disabled = pushState.busy || pushState.fcmDisabled;
            disableBtn.textContent = pushState.fcmDisabled ? 'FCM Already OFF' : 'Turn Off FCM';
        }

        if (iosNote) {
            iosNote.classList.toggle('hidden', !isIosWithoutPwa());
        }

        syncSoundUi();
    }

    function wireUiControls() {
        const topBtn = document.getElementById('topbar-push-btn');
        if (topBtn && !topBtn.dataset.wired) {
            topBtn.dataset.wired = '1';
            topBtn.addEventListener('click', toggleFcmNotifications);
        }

        const topSoundBtn = document.getElementById('topbar-sound-toggle');
        if (topSoundBtn && !topSoundBtn.dataset.wired) {
            topSoundBtn.dataset.wired = '1';
            topSoundBtn.addEventListener('click', toggleSound);
        }

        const enableBtn = document.getElementById('rf-push-enable-btn');
        if (enableBtn && !enableBtn.dataset.wired) {
            enableBtn.dataset.wired = '1';
            enableBtn.addEventListener('click', enableNotificationsFromUserGesture);
        }

        const disableBtn = document.getElementById('rf-push-disable-btn');
        if (disableBtn && !disableBtn.dataset.wired) {
            disableBtn.dataset.wired = '1';
            disableBtn.addEventListener('click', disableNotificationsFromUserGesture);
        }

        const modalSoundBtn = document.getElementById('rf-push-sound-btn');
        if (modalSoundBtn && !modalSoundBtn.dataset.wired) {
            modalSoundBtn.dataset.wired = '1';
            modalSoundBtn.addEventListener('click', toggleSound);
        }

        const testBtn = document.getElementById('rf-push-test-btn');
        if (testBtn && !testBtn.dataset.wired) {
            testBtn.dataset.wired = '1';
            testBtn.addEventListener('click', sendTestNotification);
        }

        if ('serviceWorker' in navigator) {
            navigator.serviceWorker.addEventListener('message', (event) => {
                const msg = event.data || {};
                if (msg.type === 'RF_PUSH_RECEIVED') {
                    const mergedPayload = {
                        ...(msg.data || {}),
                        title: String(msg.title || msg.data?.title || ''),
                        body: String(msg.body || msg.data?.body || '')
                    };
                    routeIncomingPushSignalToLogs(mergedPayload);
                    const dedupeKey = String(mergedPayload.tag || mergedPayload.signalId || `${mergedPayload.title}|${mergedPayload.body}`);
                    if (!isDuplicateRecentAlert(dedupeKey)) {
                        notifyToast(`${mergedPayload.title}${mergedPayload.body ? ' — ' + mergedPayload.body : ''}`, 'success', mergedPayload);
                    }
                } else if (msg.type === 'RF_PUSH_NOTIFICATION_CLICK') {
                    handleDeepLinkData(msg.data || {});
                }
            });
        }
    }

    async function initPushController() {
        if (pushState.initialized) return;
        pushState.initialized = true;
        pushState.supported = typeof Notification !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window;
        pushState.fcmDisabled = readFcmDisabledPref();
        try {
            pushState.token = pushState.fcmDisabled ? '' : (localStorage.getItem(STORAGE_TOKEN_KEY) || '');
        } catch (_) {}

        wireUiControls();
        syncSoundUi();
        await fetchPushConfig();
        updatePushUi();

        const sess = getCurrentAuthSession();
        if (sess && sess.loggedIn) {
            syncRecentServerSignals();
            if (!pushState.fcmDisabled && pushState.supported && Notification.permission === 'granted') {
                obtainAndRegisterToken({ promptPermission: false });
            }
        }

        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
                syncRecentServerSignals();
            }
        });
        window.setInterval(syncRecentServerSignals, 4 * 1000);

        applyInitialDeepLinkFromUrl();
    }

    window.RfPush = {
        init: initPushController,
        enable: enableNotificationsFromUserGesture,
        disable: disableNotificationsFromUserGesture,
        toggleFcm: toggleFcmNotifications,
        isFcmEnabled: () => !readFcmDisabledPref(),
        sendTestNotification,
        relayLiveSignal,
        routeIncomingPushSignalToLogs,
        handleDeepLinkData,
        syncRecentServerSignals,
        replayCachedSwPushInbox,
        handleSignIn,
        handleSignOut,
        refreshStatus: async () => {
            await fetchPushConfig();
            updatePushUi();
        },
        getState: () => ({
            supported: pushState.supported,
            permission: pushState.permission,
            serverConfigured: pushState.serverConfigured,
            activeDevices: pushState.activeDevices,
            registered: Boolean(pushState.token),
            fcmEnabled: !readFcmDisabledPref()
        })
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initPushController);
    } else {
        setTimeout(initPushController, 0);
    }
})();
