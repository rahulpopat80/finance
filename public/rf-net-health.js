// =============================================================================
// Global Always-Visible Connectivity Health Beacon (Green Blink = Live, Red Blink = Offline/Slow)
// Works across ALL tabs, scrolled pages, CSS fullscreen, and Native Fullscreen.
// =============================================================================
(function (root) {
    'use strict';

    const DEFAULT_SLOW_THRESHOLD_MS = 1500;
    const PROBE_TIMEOUT_MS = 4500;
    const PROBE_INTERVAL_MS = (typeof location !== 'undefined' && /\.workers\.dev$/i.test(location.hostname)) ? 15000 : 6000;
    const FAST_CONFIRM_DELAY_MS = 600;
    const WS_ALIVE_WINDOW_MS = 4500;

    function evaluateConnectivityHealth(input = {}) {
        const online = input.online !== false;
        const lastProbeOk = input.lastProbeOk !== false;
        const lastRttMs = Number(input.lastRttMs);
        const hasRtt = Number.isFinite(lastRttMs) && lastRttMs >= 0;
        const consecutiveFailures = Number(input.consecutiveFailures) || 0;
        const effectiveType = String(input.effectiveType || '').toLowerCase().trim();
        const connectionRttMs = Number(input.connectionRttMs);
        const slowThresholdMs = Number.isFinite(Number(input.slowThresholdMs)) && Number(input.slowThresholdMs) > 0
            ? Number(input.slowThresholdMs)
            : DEFAULT_SLOW_THRESHOLD_MS;

        if (!online) {
            return {
                status: 'bad',
                reason: 'OFFLINE',
                label: 'OFFLINE',
                rttText: 'No Net',
                detail: 'ઇન્ટરનેટ કનેક્ટિવિટી બંધ છે (Offline)',
                rttMs: null
            };
        }

        if (!lastProbeOk || consecutiveFailures >= 1) {
            return {
                status: 'bad',
                reason: 'PROBE_FAILED',
                label: 'NO SIGNAL',
                rttText: 'Retry',
                detail: 'સર્વર કનેક્ટિવિટી મળી રહી નથી (Connection Issue)',
                rttMs: hasRtt ? Math.round(lastRttMs) : null
            };
        }

        if (hasRtt && lastRttMs >= slowThresholdMs) {
            const rounded = Math.round(lastRttMs);
            return {
                status: 'bad',
                reason: 'SLOW_LATENCY',
                label: 'SLOW',
                rttText: `${rounded}ms`,
                detail: `કનેક્ટિવિટી સ્લો છે (${rounded}ms)`,
                rttMs: rounded
            };
        }

        if (
            effectiveType === 'slow-2g' ||
            effectiveType === '2g' ||
            (Number.isFinite(connectionRttMs) && connectionRttMs >= slowThresholdMs)
        ) {
            const rounded = hasRtt
                ? Math.round(lastRttMs)
                : (Number.isFinite(connectionRttMs) ? Math.round(connectionRttMs) : null);
            return {
                status: 'bad',
                reason: 'SLOW_NETWORK',
                label: 'SLOW',
                rttText: rounded != null ? `${rounded}ms` : 'Slow',
                detail: 'નેટવર્ક સ્પીડ સ્લો છે (Slow Connection)',
                rttMs: rounded
            };
        }

        const rounded = hasRtt ? Math.round(lastRttMs) : null;
        return {
            status: 'good',
            reason: 'ONLINE',
            label: 'LIVE',
            rttText: rounded != null ? `${rounded}ms` : 'OK',
            detail: rounded != null
                ? `કનેક્ટિવિટી પ્રોપર ચાલુ છે (${rounded}ms)`
                : 'કનેક્ટિવિટી પ્રોપર ચાલુ છે (Healthy)',
            rttMs: rounded
        };
    }

    /**
     * Stabilizes raw probe state using dedicated WebSocket liveness + 2-probe confirmation
     * so transient 1-probe HTTP queueing spikes (e.g. 1942ms while option-chain/chart requests burst)
     * do not falsely flash red "SLOW" or "NO SIGNAL".
     */
    function resolveStabilizedHealthInput(raw = {}, nowMs = Date.now()) {
        const online = raw.online !== false;
        const slowThresholdMs = Number.isFinite(Number(raw.slowThresholdMs)) && Number(raw.slowThresholdMs) > 0
            ? Number(raw.slowThresholdMs)
            : DEFAULT_SLOW_THRESHOLD_MS;
        const wsLastTickAt = Number(raw.wsLastTickAt) || 0;
        const wsLastPongAt = Number(raw.wsLastPongAt) || 0;
        const lastWsAt = Math.max(wsLastTickAt, wsLastPongAt);
        const wsAlive = lastWsAt > 0 && (nowMs - lastWsAt) <= WS_ALIVE_WINDOW_MS;
        const wsRttMs = Number(raw.wsRttMs);
        const hasFastWsRtt = wsAlive && Number.isFinite(wsRttMs) && wsRttMs > 0 && wsRttMs < slowThresholdMs;

        const lastGoodAt = Number(raw.lastHealthyAt) || 0;
        const lastHealthyRtt = Number.isFinite(Number(raw.lastHealthyRttMs)) && Number(raw.lastHealthyRttMs) > 0
            ? Number(raw.lastHealthyRttMs)
            : null;
        const hadRecentGood = lastGoodAt > 0 && (nowMs - lastGoodAt) <= 12000;

        let lastProbeOk = raw.lastProbeOk !== false;
        let consecutiveFailures = Number(raw.consecutiveFailures) || 0;
        let lastRttMs = Number.isFinite(Number(raw.lastRttMs)) && Number(raw.lastRttMs) >= 0
            ? Number(raw.lastRttMs)
            : null;
        const consecutiveSlow = Number(raw.consecutiveSlow) || 0;

        if (!online) {
            return {
                online: false,
                lastProbeOk: false,
                consecutiveFailures,
                lastRttMs: null,
                effectiveType: raw.effectiveType || '',
                connectionRttMs: raw.connectionRttMs,
                slowThresholdMs,
                needsFastConfirm: false
            };
        }

        let needsFastConfirm = false;

        // If HTTP probe failed/aborted, prefer active WebSocket stream or confirm via second probe before showing NO SIGNAL
        if (!lastProbeOk || consecutiveFailures >= 1) {
            if (wsAlive) {
                lastProbeOk = true;
                consecutiveFailures = 0;
                lastRttMs = hasFastWsRtt ? wsRttMs : (lastHealthyRtt ?? null);
                needsFastConfirm = true;
            } else if (consecutiveFailures < 2 && hadRecentGood) {
                lastProbeOk = true;
                consecutiveFailures = 0;
                lastRttMs = lastHealthyRtt;
                needsFastConfirm = true;
            }
            return {
                online: true,
                lastProbeOk,
                consecutiveFailures,
                lastRttMs,
                effectiveType: raw.effectiveType || '',
                connectionRttMs: raw.connectionRttMs,
                slowThresholdMs,
                needsFastConfirm
            };
        }

        // Smooth isolated slow HTTP RTT spikes when WS stream is responsive or previous probe was fast
        if (lastRttMs != null && lastRttMs >= slowThresholdMs) {
            if (hasFastWsRtt) {
                lastRttMs = wsRttMs;
                needsFastConfirm = true;
            } else if (consecutiveSlow < 2 && (wsAlive || (lastHealthyRtt != null && hadRecentGood))) {
                lastRttMs = lastHealthyRtt != null ? lastHealthyRtt : 120;
                needsFastConfirm = true;
            }
        }

        return {
            online: true,
            lastProbeOk: true,
            consecutiveFailures: 0,
            lastRttMs,
            effectiveType: raw.effectiveType || '',
            connectionRttMs: raw.connectionRttMs,
            slowThresholdMs,
            needsFastConfirm
        };
    }

    const exported = {
        DEFAULT_SLOW_THRESHOLD_MS,
        evaluateConnectivityHealth,
        resolveStabilizedHealthInput
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = exported;
    }

    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return;
    }

    const state = {
        online: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
        lastProbeOk: true,
        lastRttMs: null,
        lastHealthyRttMs: null,
        lastHealthyAt: 0,
        consecutiveFailures: 0,
        consecutiveSlow: 0,
        wsLastTickAt: 0,
        wsLastPongAt: 0,
        wsRttMs: null,
        lastEvaluation: evaluateConnectivityHealth({
            online: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
            lastProbeOk: true
        }),
        probeInFlight: false,
        timerId: null,
        confirmTimerId: null
    };

    function getNetworkInfoSnapshot() {
        try {
            const conn = navigator?.connection || navigator?.mozConnection || navigator?.webkitConnection;
            if (!conn) return { effectiveType: '', connectionRttMs: NaN };
            return {
                effectiveType: String(conn.effectiveType || ''),
                connectionRttMs: Number(conn.rtt)
            };
        } catch (_) {
            return { effectiveType: '', connectionRttMs: NaN };
        }
    }

    function ensureBeaconElement() {
        let el = document.getElementById('rf-net-health-beacon');
        if (!el) {
            el = document.createElement('button');
            el.type = 'button';
            el.id = 'rf-net-health-beacon';
            el.className = 'rf-net-health-beacon is-good';
            el.setAttribute('role', 'status');
            el.setAttribute('aria-live', 'polite');
            el.setAttribute('data-health', 'good');
            el.setAttribute('data-reason', 'ONLINE');
            el.innerHTML = `
                <span class="rf-nh-led" aria-hidden="true"></span>
                <span class="rf-nh-text">LIVE</span>
                <span class="rf-nh-rtt">OK</span>
            `;
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                checkNow();
            });
        }
        const fsEl = document.fullscreenElement;
        const host = (fsEl && fsEl !== document.documentElement && fsEl !== document.body) ? fsEl : document.body;
        if (host && el.parentElement !== host) {
            host.appendChild(el);
        }
        return el;
    }

    function scheduleFastConfirmCheck(delayMs = FAST_CONFIRM_DELAY_MS) {
        if (state.confirmTimerId) return;
        state.confirmTimerId = setTimeout(() => {
            state.confirmTimerId = null;
            if (document.visibilityState === 'hidden') return;
            checkNow();
        }, delayMs);
    }

    function renderBeacon() {
        const netInfo = getNetworkInfoSnapshot();
        const stabilized = resolveStabilizedHealthInput({
            online: state.online,
            lastProbeOk: state.lastProbeOk,
            lastRttMs: state.lastRttMs,
            lastHealthyRttMs: state.lastHealthyRttMs,
            lastHealthyAt: state.lastHealthyAt,
            consecutiveFailures: state.consecutiveFailures,
            consecutiveSlow: state.consecutiveSlow,
            wsLastTickAt: state.wsLastTickAt,
            wsLastPongAt: state.wsLastPongAt,
            wsRttMs: state.wsRttMs,
            effectiveType: netInfo.effectiveType,
            connectionRttMs: netInfo.connectionRttMs
        });
        const evalRes = evaluateConnectivityHealth(stabilized);
        state.lastEvaluation = evalRes;

        if (stabilized.needsFastConfirm) {
            scheduleFastConfirmCheck();
        }

        const el = ensureBeaconElement();
        if (!el) return evalRes;

        const isGood = evalRes.status === 'good';
        el.classList.toggle('is-good', isGood);
        el.classList.toggle('is-bad', !isGood);
        el.setAttribute('data-health', evalRes.status);
        el.setAttribute('data-reason', evalRes.reason);
        el.title = `${evalRes.detail} — Click to re-check`;
        el.setAttribute('aria-label', `Connectivity ${evalRes.label}: ${evalRes.detail}`);

        const textEl = el.querySelector('.rf-nh-text');
        const rttEl = el.querySelector('.rf-nh-rtt');
        if (textEl) textEl.textContent = evalRes.label;
        if (rttEl) rttEl.textContent = evalRes.rttText;

        return evalRes;
    }

    function reportWsTick(tsMs = Date.now()) {
        state.wsLastTickAt = Number(tsMs) || Date.now();
        if (state.consecutiveFailures > 0 || state.consecutiveSlow > 0) {
            state.consecutiveFailures = 0;
            state.lastProbeOk = true;
            renderBeacon();
        }
    }

    function reportWsPong(msg = {}) {
        const now = Date.now();
        state.wsLastPongAt = now;
        const sentTs = Number(msg?.ts);
        if (Number.isFinite(sentTs) && sentTs > 0) {
            const rtt = Math.max(1, Math.min(30000, now - sentTs));
            state.wsRttMs = rtt;
            if (rtt < DEFAULT_SLOW_THRESHOLD_MS) {
                state.lastHealthyRttMs = rtt;
                state.lastHealthyAt = now;
                state.consecutiveSlow = 0;
            }
        }
        state.lastProbeOk = true;
        state.consecutiveFailures = 0;
        renderBeacon();
    }

    async function checkNow() {
        state.online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
        if (!state.online) {
            state.lastProbeOk = false;
            state.lastRttMs = null;
            return renderBeacon();
        }

        // Trigger ultra-fast zero-queue WebSocket ping in parallel when stream is open
        try { window.RfTerminalUI?.pingMarketStream?.(); } catch (_) {}

        if (state.probeInFlight) return state.lastEvaluation;

        state.probeInFlight = true;
        const start = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timeoutId = controller ? setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS) : null;

        try {
            const res = await fetch(`/api/health?_t=${Date.now()}`, {
                method: 'GET',
                cache: 'no-store',
                priority: 'high',
                signal: controller ? controller.signal : undefined
            });
            const end = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
            const rtt = Math.max(1, end - start);
            if (res && res.ok) {
                state.lastProbeOk = true;
                state.consecutiveFailures = 0;
                state.lastRttMs = rtt;
                if (rtt < DEFAULT_SLOW_THRESHOLD_MS) {
                    state.consecutiveSlow = 0;
                    state.lastHealthyRttMs = rtt;
                    state.lastHealthyAt = Date.now();
                } else {
                    state.consecutiveSlow += 1;
                }
            } else {
                state.lastProbeOk = false;
                state.consecutiveFailures += 1;
                state.lastRttMs = rtt;
            }
        } catch (_) {
            const end = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
            state.lastProbeOk = false;
            state.consecutiveFailures += 1;
            state.lastRttMs = Math.max(1, end - start);
        } finally {
            if (timeoutId) clearTimeout(timeoutId);
            state.probeInFlight = false;
        }

        return renderBeacon();
    }

    function init() {
        if (!document.body) return;
        ensureBeaconElement();
        renderBeacon();
        checkNow();

        window.addEventListener('offline', () => {
            state.online = false;
            state.lastProbeOk = false;
            state.lastRttMs = null;
            state.consecutiveSlow = 0;
            renderBeacon();
        });

        window.addEventListener('online', () => {
            state.online = true;
            state.consecutiveFailures = 0;
            state.consecutiveSlow = 0;
            renderBeacon();
            checkNow();
        });

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                state.consecutiveFailures = 0;
                state.consecutiveSlow = 0;
                checkNow();
            }
        });

        document.addEventListener('fullscreenchange', () => {
            ensureBeaconElement();
        });

        try {
            const conn = navigator?.connection || navigator?.mozConnection || navigator?.webkitConnection;
            if (conn && typeof conn.addEventListener === 'function') {
                conn.addEventListener('change', () => {
                    renderBeacon();
                    checkNow();
                });
            }
        } catch (_) {}

        if (state.timerId) clearInterval(state.timerId);
        state.timerId = setInterval(() => {
            if (document.visibilityState === 'hidden') return;
            if (state.lastHealthyAt > 0 && (Date.now() - state.lastHealthyAt) < Math.max(PROBE_INTERVAL_MS - 1000, 12000)) {
                renderBeacon();
                return;
            }
            checkNow();
        }, PROBE_INTERVAL_MS);
    }

    function reportHttpHealthy(rttMs = 120) {
        state.online = true;
        state.lastProbeOk = true;
        state.consecutiveFailures = 0;
        state.consecutiveSlow = 0;
        state.lastHealthyAt = Date.now();
        if (Number.isFinite(Number(rttMs)) && Number(rttMs) > 0) {
            state.lastRttMs = Number(rttMs);
            state.lastHealthyRttMs = Number(rttMs);
        }
        renderBeacon();
    }

    root.RfNetHealth = {
        ...exported,
        checkNow,
        reportWsTick,
        reportWsPong,
        reportHttpHealthy,
        getState: () => ({ ...state, evaluation: state.lastEvaluation })
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})(typeof window !== 'undefined' ? window : globalThis);
