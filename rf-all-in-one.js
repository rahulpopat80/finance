// =============================================================================
// Rahul All-in-One Trading Terminal — Unified Runtime Controller
// Integrates 4 live modules in a single persistent background state:
//   Tab 1: Rahul MCX Intraday (GOLDM & SILVERM 5m Scalping)
//   Tab 2: Rahul Index Intraday CE-PE (SENSEX, NIFTY 50, BANK NIFTY)
//   Tab 3: Rahul NSE Stock Intraday (High-Volume & Volatility Screener + ORB)
//   Tab 4: Master Signal Log (Live Tracker — 13 Columns, Pinning, 3 Ticks/Sec, CSV)
// =============================================================================
(function () {
    'use strict';

    const STORAGE_PINS_KEY = 'rf_aio_pinned_ids_v1';
    const STORAGE_SOUND_KEY = 'rf_aio_sound_enabled_v1';
    const STORAGE_LOCKED_SIGNALS_PREFIX = 'rf_aio_locked_signals_v8_';
    const TICK_INTERVAL_MS = 330; // ~3 ticks/sec (ONLY when exchange is OPEN)
    const OC_LIVE_POLL_MS = 5000; // Paced Option Chain anchor refresh (leaves Worker quota & connection slots free)
    const LIVE_POLL_MS = 30000;   // Periodic fallback live market anchor refresh

    const MCX_INSTRUMENTS = {
        GOLDM: {
            code: 'GOLDM',
            yahooSym: 'GOLDM_INR',
            fallbackSpot: 125215,
            expiry: '',
            expiryToken: '',
            contractName: 'GOLDM FUT',
            scenario: 'bull_tgt1',
            tickSize: 5
        },
        SILVERM: {
            code: 'SILVERM',
            yahooSym: 'SILVERM_INR',
            fallbackSpot: 151207,
            expiry: '',
            expiryToken: '',
            contractName: 'SILVERM FUT',
            scenario: 'bear_running',
            tickSize: 10
        }
    };

    const INDEX_INSTRUMENTS = {
        SENSEX: {
            code: 'SENSEX',
            yahooSym: '^BSESN',
            ocSym: 'SENSEX',
            fallbackSpot: 84620,
            scenario: 'bear_tgt1',
            tickSize: 0.25
        },
        NIFTY: {
            code: 'NIFTY',
            yahooSym: '^NSEI',
            ocSym: 'NIFTY',
            fallbackSpot: 24515,
            scenario: 'bull_running',
            tickSize: 0.15
        },
        BANKNIFTY: {
            code: 'BANKNIFTY',
            yahooSym: '^NSEBANK',
            ocSym: 'BANKNIFTY',
            fallbackSpot: 52380,
            scenario: 'bull_tgt2',
            tickSize: 0.25
        }
    };

    // High-volume & high-volatility NSE stock universe — 100% REAL 5m Yahoo Finance candles & derived live metrics
    const NSE_UNIVERSE = [
        { symbol: 'TMPV', yahooSym: 'TMPV.NS', price: 262.80, prevClose: 260.00, dailyVolume: 5860000, atr14Pct: 2.73, circuitBandPct: 10 },
        { symbol: 'ETERNAL', yahooSym: 'ETERNAL.NS', price: 405.30, prevClose: 400.00, dailyVolume: 14860000, atr14Pct: 2.77, circuitBandPct: 20 },
        { symbol: 'BAJFINANCE', yahooSym: 'BAJFINANCE.NS', price: 1103.50, prevClose: 1095.00, dailyVolume: 5360000, atr14Pct: 2.57, circuitBandPct: 10 },
        { symbol: 'SBIN', yahooSym: 'SBIN.NS', price: 1127.10, prevClose: 1120.00, dailyVolume: 10650000, atr14Pct: 1.58, circuitBandPct: 10 },
        { symbol: 'RELIANCE', yahooSym: 'RELIANCE.NS', price: 1283.70, prevClose: 1280.00, dailyVolume: 7330000, atr14Pct: 2.06, circuitBandPct: 10 },
        { symbol: 'BEL', yahooSym: 'BEL.NS', price: 424.40, prevClose: 420.00, dailyVolume: 9920000, atr14Pct: 1.93, circuitBandPct: 20 },
        { symbol: 'ADANIENT', yahooSym: 'ADANIENT.NS', price: 2466.00, prevClose: 2450.00, dailyVolume: 744000, atr14Pct: 2.38, circuitBandPct: 10 },
        { symbol: 'ICICIBANK', yahooSym: 'ICICIBANK.NS', price: 1678.40, prevClose: 1670.00, dailyVolume: 5890000, atr14Pct: 1.43, circuitBandPct: 10 },
        { symbol: 'AXISBANK', yahooSym: 'AXISBANK.NS', price: 1462.90, prevClose: 1455.00, dailyVolume: 3580000, atr14Pct: 2.04, circuitBandPct: 10 },
        { symbol: 'TATASTEEL', yahooSym: 'TATASTEEL.NS', price: 161.00, prevClose: 160.00, dailyVolume: 17880000, atr14Pct: 1.62, circuitBandPct: 10 },
        { symbol: 'INDUSINDBK', yahooSym: 'INDUSINDBK.NS', price: 986.00, prevClose: 980.00, dailyVolume: 2090000, atr14Pct: 2.21, circuitBandPct: 10 },
        { symbol: 'INFY', yahooSym: 'INFY.NS', price: 1189.20, prevClose: 1185.00, dailyVolume: 12820000, atr14Pct: 2.44, circuitBandPct: 10 },
        { symbol: 'HDFCBANK', yahooSym: 'HDFCBANK.NS', price: 875.00, prevClose: 870.00, dailyVolume: 12140000, atr14Pct: 1.75, circuitBandPct: 10 },
        { symbol: 'SUZLON', yahooSym: 'SUZLON.NS', price: 33.64, prevClose: 33.50, dailyVolume: 48870000, atr14Pct: 1.98, circuitBandPct: 5 },
        { symbol: 'IRFC', yahooSym: 'IRFC.NS', price: 78.50, prevClose: 78.00, dailyVolume: 14420000, atr14Pct: 2.33, circuitBandPct: 10 }
    ];

    const AIO_IND_VIS_STORAGE_KEY = 'rf_aio_indicator_vis_v1';

    function loadAioIndicatorVis() {
        const defaults = {
            showLines: true,
            bb: false,
            vwap: true,
            ema921: true,
            supertrend: true,
            pivots: true
        };
        try {
            const raw = localStorage.getItem(AIO_IND_VIS_STORAGE_KEY);
            if (!raw) return defaults;
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                Object.keys(defaults).forEach(k => {
                    if (typeof parsed[k] === 'boolean') defaults[k] = parsed[k];
                });
            }
        } catch (_) {}
        return defaults;
    }

    function saveAioIndicatorVis(vis) {
        try {
            localStorage.setItem(AIO_IND_VIS_STORAGE_KEY, JSON.stringify({
                showLines: Boolean(vis.showLines),
                bb: Boolean(vis.bb),
                vwap: Boolean(vis.vwap),
                ema921: Boolean(vis.ema921),
                supertrend: Boolean(vis.supertrend),
                pivots: Boolean(vis.pivots)
            }));
        } catch (_) {}
    }

    const state = {
        initialized: false,
        activeTab: 'mcx',
        mcxSym: 'GOLDM',
        indexSym: 'SENSEX',
        nseSym: 'TMPV',
        logFilter: 'ALL',
        nseSearch: '',
        nsePassedOnly: false,
        nseModalOpen: false,
        nseLoading: false,
        soundEnabled: true,
        indicatorVis: loadAioIndicatorVis(),
        lastRenderByTab: { mcx: null, index: null, nse: null },
        pinnedIds: new Set(),
        candlesByKey: Object.create(null),
        analysesByKey: Object.create(null),
        ocByIndex: Object.create(null),
        liveQuoteByKey: Object.create(null),
        nseMetaBySym: Object.create(null),
        nseFetchInFlight: Object.create(null),
        nseOcPending: new Set(),
        lockedSignalsStore: Object.create(null),
        masterSignals: [],
        signalsById: new Map(),
        activeSignalByTab: { mcx: null, index: null, nse: null },
        cardPosByTab: {
            mcx: { left: 18, top: 14 },
            index: { left: 18, top: 14 },
            nse: { left: 18, top: 14 }
        },
        cardMinimized: { mcx: false, index: false, nse: false },
        cardHidden: { mcx: false, index: false, nse: false },
        charts: { mcx: null, index: null, nse: null },
        rafByTab: { mcx: 0, index: 0, nse: 0 },
        tickTimer: null,
        ocPollTimer: null,
        pollTimer: null,
        ocRefreshInFlight: false,
        audioCtx: null,
        dragState: null,
        stageFs: { mcx: false, index: false }
    };

    function getHeaderSelectedMcxExpiry(symCode) {
        try {
            const sel = window.__rfHeaderSelectedExpiries;
            if (!sel) return '';
            const raw = symCode === 'GOLDM' ? sel.goldMini : (symCode === 'SILVERM' ? sel.silverMini : '');
            const val = (raw && typeof raw === 'object') ? raw.id : raw;
            return typeof val === 'string' && val && val !== 'auto' && val !== 'SPOT' && val !== 'FRONT' ? val : '';
        } catch (_) {
            return '';
        }
    }

    function applyMcxContractMeta(symCode, rawExpiry) {
        const cfg = MCX_INSTRUMENTS[symCode];
        if (!cfg) return;
        const eng = getEngine();
        const expStr = String(rawExpiry || cfg.expiry || '').trim();
        if (expStr) cfg.expiry = expStr;
        if (eng && typeof eng.formatMcxExpiryContract === 'function') {
            const fmt = eng.formatMcxExpiryContract(symCode, cfg.expiry);
            cfg.expiryToken = fmt.expiryToken;
            cfg.contractName = fmt.contractName;
        } else if (cfg.expiry) {
            cfg.contractName = `${symCode} ${cfg.expiry} FUT`;
        }
    }

    function getEngine() {
        return window.RahulAioEngine || null;
    }

    function getTodayIstKey() {
        const eng = getEngine();
        if (eng && typeof eng.getIstParts === 'function') {
            const p = eng.getIstParts(Date.now());
            return p.dayKey;
        }
        return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    }

    function loadLockedSignalsStore() {
        const todayKey = STORAGE_LOCKED_SIGNALS_PREFIX + getTodayIstKey();
        state.lockedSignalsStore = Object.create(null);
        try {
            // Prune stale previous-day & older-version (v3/v4/v5/v6) locked signal keys
            for (let i = localStorage.length - 1; i >= 0; i--) {
                const k = localStorage.key(i);
                if (k && (
                    k.startsWith('rf_aio_locked_signals_v3_') ||
                    k.startsWith('rf_aio_locked_signals_v4_') ||
                    k.startsWith('rf_aio_locked_signals_v5_') ||
                    k.startsWith('rf_aio_locked_signals_v6_') ||
                    k.startsWith('rf_aio_locked_signals_v7_') ||
                    (k.startsWith(STORAGE_LOCKED_SIGNALS_PREFIX) && k !== todayKey)
                )) {
                    localStorage.removeItem(k);
                }
            }
            const raw = localStorage.getItem(todayKey);
            if (raw) {
                const parsed = JSON.parse(raw);
                const eng = getEngine();
                const curMonthPrefix = getTodayIstKey().slice(0, 7);
                if (parsed && typeof parsed === 'object') {
                    for (const [k, v] of Object.entries(parsed)) {
                        if (!v || typeof v !== 'object' || !v.id || !v.isOptionPremium) continue;
                        // Reject any stale entry whose expiryToken belongs to a far future month/week while nearer active expiry applies
                        if (eng && typeof eng.parseAnyExpiryToIso === 'function' && typeof eng.computeScheduledNearestActiveOptionExpiry === 'function' && v.expiryToken) {
                            const persistedIso = eng.parseAnyExpiryToIso(v.expiryToken);
                            const vMod = v.module || 'INDEX';
                            const schedIso = eng.computeScheduledNearestActiveOptionExpiry(vMod, v.symbolCode || '');
                            if (persistedIso && schedIso) {
                                const isIdx = vMod === 'INDEX';
                                const isFarStale = isIdx
                                    ? (persistedIso > schedIso)
                                    : (schedIso.slice(0, 7) === curMonthPrefix && persistedIso.slice(0, 7) > schedIso.slice(0, 7));
                                if (isFarStale) continue;
                            }
                        }
                        if (eng && typeof eng.roundEntryPrice010 === 'function') {
                            v.entry = Number(v.decimals) === 0 ? Math.round(Number(v.entry)) : eng.roundEntryPrice010(v.entry);
                        }
                        if (eng && typeof eng.roundStopLossInt === 'function') {
                            const rSl = eng.roundStopLossInt(v.sl ?? v.sl1 ?? v.sl2);
                            if (Number.isFinite(rSl) && rSl > 0) {
                                v.sl = rSl;
                                v.sl1 = rSl;
                                v.sl2 = rSl;
                            }
                        }
                        const rawSt = String(v.status || 'RUNNING').toUpperCase();
                        if (rawSt.includes('SL')) {
                            v.status = 'SL HIT';
                            v.outcomeLabel = 'SL HIT';
                        }
                        state.lockedSignalsStore[k] = v;
                    }
                }
            }
        } catch (_) { /* ignore storage errors */ }
    }

    function saveLockedSignalsStore() {
        const todayKey = STORAGE_LOCKED_SIGNALS_PREFIX + getTodayIstKey();
        try {
            const payload = {};
            for (const sig of state.signalsById.values()) {
                if (!sig || !sig.id) continue;
                payload[sig.id] = {
                    id: sig.id,
                    module: sig.module,
                    tabId: sig.tabId,
                    symbolCode: sig.symbolCode,
                    scriptName: sig.scriptName,
                    actionLabel: sig.actionLabel,
                    direction: sig.direction,
                    isOptionPremium: Boolean(sig.isOptionPremium),
                    optType: sig.optType || null,
                    optStrike: sig.optStrike || null,
                    expiryToken: sig.expiryToken || '',
                    spotEntry: sig.spotEntry,
                    candleTime: sig.candleTime,
                    timestampMs: sig.timestampMs,
                    dateStr: sig.dateStr,
                    timeStr: sig.timeStr,
                    entry: sig.entry,
                    liveLtp: sig.liveLtp,
                    tgt1: sig.tgt1,
                    tgt2: sig.tgt2,
                    sl1: sig.sl1,
                    sl2: sig.sl2,
                    pointsTargeted: sig.pointsTargeted,
                    possibilityPct: sig.possibilityPct,
                    decimals: sig.decimals ?? 2,
                    status: sig.status,
                    outcomeLabel: sig.outcomeLabel || sig.status,
                    outcomeCandleTime: sig.outcomeCandleTime || null,
                    outcomePrice: sig.outcomePrice ?? null,
                    paramsLocked: true,
                    resultLocked: Boolean(sig.resultLocked),
                    lockedAt: sig.lockedAt || Date.now()
                };
            }
            state.lockedSignalsStore = payload;
            localStorage.setItem(todayKey, JSON.stringify(payload));
        } catch (_) { /* ignore quota errors */ }
    }

    function isModuleMarketOpen(moduleType, symbolCode = '') {
        const mod = String(moduleType || '').toUpperCase();
        const sym = String(symbolCode || '').toUpperCase();
        // 1) Respect authoritative live marketState from /api/live-market whenever present
        let quote = null;
        if (mod === 'MCX') {
            quote = state.liveQuoteByKey[`MCX:${sym}`] || state.liveQuoteByKey['MCX:GOLDM'] || state.liveQuoteByKey['MCX:SILVERM'];
        } else if (mod === 'INDEX') {
            quote = state.liveQuoteByKey[`INDEX:${sym}`] || state.liveQuoteByKey['INDEX:NIFTY'] || state.liveQuoteByKey['INDEX:SENSEX'];
        } else if (mod === 'NSE') {
            quote = state.liveQuoteByKey['INDEX:NIFTY'] || state.liveQuoteByKey['INDEX:SENSEX'];
        }
        const liveState = String(quote?.marketState || '').toUpperCase();
        if (liveState === 'CLOSED') return false;
        if (liveState === 'OPEN') return true;
        // 2) Fallback to strict IST exchange hours (MCX Mon-Fri 09:00-23:30; NSE/INDEX Mon-Fri 09:15-15:30)
        const eng = getEngine();
        if (eng && typeof eng.isSegmentMarketOpen === 'function') {
            return eng.isSegmentMarketOpen(mod);
        }
        return false;
    }

    function resolveLiveAtmOptionLtp(sig, liveSpotOverride = null) {
        const eng = getEngine();
        if (!eng || !sig) return null;
        const sym = String(sig.symbolCode || '').toUpperCase();
        const ocData = state.ocByIndex[sym] || null;
        const liveSpot = Number.isFinite(Number(liveSpotOverride)) && Number(liveSpotOverride) > 0
            ? Number(liveSpotOverride)
            : Number(
                sig.module === 'MCX'
                    ? state.liveQuoteByKey[`MCX:${sym}`]?.price
                    : (sig.module === 'INDEX' ? state.liveQuoteByKey[`INDEX:${sym}`]?.price : 0)
            );
        if (typeof eng.computeLiveAtmOptionLtp === 'function') {
            return eng.computeLiveAtmOptionLtp({
                ocData,
                optStrike: sig.optStrike,
                optType: sig.optType || (sig.direction === 'SELL' ? 'PE' : 'CE'),
                liveSpot: liveSpot > 0 ? liveSpot : null,
                fallbackEntry: sig.entry,
                fallbackSpotEntry: sig.spotEntry,
                moduleType: sig.module
            });
        }
        return null;
    }

    async function refreshOpenOptionChainsFast() {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        if (state.ocRefreshInFlight || state.masterSignals.length === 0) return;
        // Skip background AIO OC polling when AIO tab is hidden and no RUNNING signals exist
        const aioShell = document.getElementById('all-in-one-tab-content');
        const isAioVisible = Boolean(aioShell && !aioShell.classList.contains('hidden'));
        if (!isAioVisible) {
            const hasRunning = state.masterSignals.some(s => s && String(s.status || 'RUNNING').toUpperCase() === 'RUNNING');
            if (!hasRunning) return;
        }
        const symsToFetch = new Set();
        for (const sig of state.masterSignals) {
            if (!sig || !sig.symbolCode) continue;
            if (!isModuleMarketOpen(sig.module, sig.symbolCode)) continue;
            if (sig.module === 'MCX' || sig.module === 'INDEX') {
                symsToFetch.add(sig.symbolCode);
            } else if (sig.module === 'NSE' && (sig.symbolCode === state.nseSym || state.activeTab === 'log')) {
                // Keep NSE fan-out light (active stock + top 3 visible) when NSE is open
                if (symsToFetch.size < 6) symsToFetch.add(sig.symbolCode);
            }
        }
        if (symsToFetch.size === 0) return;
        state.ocRefreshInFlight = true;
        try {
            const symList = Array.from(symsToFetch);
            for (let i = 0; i < symList.length; i += 2) {
                const chunk = symList.slice(i, i + 2);
                await Promise.allSettled(chunk.map(s => fetchOptionChainSnapshot(s)));
            }
            syncAllSignalsToNotifLog();
        } finally {
            state.ocRefreshInFlight = false;
        }
    }

    function loadPersistedPrefs() {
        try {
            const rawPins = localStorage.getItem(STORAGE_PINS_KEY);
            if (rawPins) {
                const arr = JSON.parse(rawPins);
                if (Array.isArray(arr)) {
                    state.pinnedIds = new Set(arr.filter(Boolean));
                }
            }
        } catch (_) { /* ignore */ }
        try {
            const rawSound = localStorage.getItem(STORAGE_SOUND_KEY);
            if (rawSound !== null) {
                state.soundEnabled = rawSound !== '0' && rawSound !== 'false';
            }
        } catch (_) { /* ignore */ }
    }

    function savePinnedIds() {
        try {
            localStorage.setItem(STORAGE_PINS_KEY, JSON.stringify(Array.from(state.pinnedIds)));
        } catch (_) { /* ignore */ }
    }

    function saveSoundPref() {
        try {
            localStorage.setItem(STORAGE_SOUND_KEY, state.soundEnabled ? '1' : '0');
        } catch (_) { /* ignore */ }
    }

    function playChime(kind = 'signal') {
        if (!state.soundEnabled) return;
        try {
            const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
            if (!AudioContextCtor) return;
            if (!state.audioCtx) state.audioCtx = new AudioContextCtor();
            if (state.audioCtx.state === 'suspended') {
                state.audioCtx.resume().catch(() => {});
            }
            const ctx = state.audioCtx;
            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = kind === 'sl' ? 'sawtooth' : 'sine';
            if (kind === 'tgt') {
                osc.frequency.setValueAtTime(660, now);
                osc.frequency.exponentialRampToValueAtTime(990, now + 0.14);
            } else if (kind === 'sl') {
                osc.frequency.setValueAtTime(340, now);
                osc.frequency.exponentialRampToValueAtTime(220, now + 0.16);
            } else {
                osc.frequency.setValueAtTime(540, now);
                osc.frequency.exponentialRampToValueAtTime(760, now + 0.12);
            }
            gain.gain.setValueAtTime(0.0001, now);
            gain.gain.exponentialRampToValueAtTime(0.06, now + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now);
            osc.stop(now + 0.22);
        } catch (_) { /* audio optional */ }
    }

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fmtNum(val, decimals = 2) {
        const eng = getEngine();
        return eng ? eng.formatInrNum(val, decimals) : Number(val || 0).toFixed(decimals);
    }

    function fmtRounded(val) {
        const eng = getEngine();
        if (eng && typeof eng.formatRoundedPrice === 'function') {
            return eng.formatRoundedPrice(val);
        }
        const n = Number(val);
        return Number.isFinite(n) ? `${Math.round(n).toLocaleString('en-IN')}.00` : '--';
    }

    function fmtEntry010(val, decimals = 2) {
        const eng = getEngine();
        if (eng && typeof eng.formatEntryPrice010 === 'function') {
            return eng.formatEntryPrice010(val, decimals);
        }
        const n = Number(val);
        if (!Number.isFinite(n)) return '--';
        if (decimals === 0) return Math.round(n).toLocaleString('en-IN');
        const r = Math.round((n + 1e-9) * 10) / 10;
        return r.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function fmtSlInt(val) {
        const eng = getEngine();
        if (eng && typeof eng.formatStopLossInt === 'function') {
            return eng.formatStopLossInt(val);
        }
        const n = Number(val);
        if (!Number.isFinite(n)) return '--';
        return Math.round(n + 1e-9).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
    }

    function fmtVol(vol) {
        const v = Number(vol || 0);
        if (v >= 10000000) return `${(v / 10000000).toFixed(2)}Cr`;
        if (v >= 100000) return `${(v / 100000).toFixed(1)}L`;
        return `${Math.round(v / 1000)}K`;
    }

    function statusBadgeClass(status) {
        const s = String(status || 'RUNNING').toUpperCase();
        if (s.includes('TGT')) return 'is-tgt';
        if (s.includes('SL')) return 'is-sl';
        return 'is-running';
    }

    // =========================================================================
    // Live Data Fetchers (/api/yahoo, /api/option-chain, /api/live-market)
    // 100% REAL 5-Minute Exchange Candles — Zero Synthetic Candle Generation!
    // =========================================================================
    async function fetchYahoo5mCandles(symbol, expiry = '') {
        try {
            const expParam = expiry ? `&expiry=${encodeURIComponent(expiry)}` : '';
            const url = `/api/yahoo?symbol=${encodeURIComponent(symbol)}&interval=5m&range=5d${expParam}`;
            const res = await fetch(url, { cache: 'no-store' });
            if (!res.ok) return null;
            const json = await res.json();
            const yahooMeta = json?.chart?.result?.[0]?.meta || null;

            const out = [];
            if (Array.isArray(json?.candles) && json.candles.length >= 25) {
                // Prioritize already INR-scaled, outlier-sanitized candles from /api/yahoo.js
                for (let i = 0; i < json.candles.length; i++) {
                    const b = json.candles[i];
                    const t = Number(b?.time);
                    const o = Number(b?.open);
                    const h = Number(b?.high);
                    const l = Number(b?.low);
                    const c = Number(b?.close);
                    const v = Number(b?.volume) || 0;
                    if (Number.isFinite(t) && Number.isFinite(o) && Number.isFinite(h) && Number.isFinite(l) && Number.isFinite(c) && c > 0) {
                        out.push({ time: t, open: o, high: h, low: l, close: c, volume: v });
                    }
                }
            } else {
                const result = json?.chart?.result?.[0];
                if (!result) return null;
                const ts = result.timestamp || [];
                const q = result.indicators?.quote?.[0] || {};
                for (let i = 0; i < ts.length; i++) {
                    const o = Number(q.open?.[i]);
                    const h = Number(q.high?.[i]);
                    const l = Number(q.low?.[i]);
                    const c = Number(q.close?.[i]);
                    const v = Number(q.volume?.[i]) || 0;
                    if (Number.isFinite(o) && Number.isFinite(h) && Number.isFinite(l) && Number.isFinite(c) && c > 0) {
                        out.push({ time: Number(ts[i]), open: o, high: h, low: l, close: c, volume: v });
                    }
                }
            }

            if (out.length < 30) return null;
            return {
                candles: out.slice(-225),
                expiry: String(json?.expiry || expiry || '').trim(),
                livePrice: Number(json?.livePrice) > 0 ? Number(json.livePrice) : (Number(yahooMeta?.regularMarketPrice) > 0 ? Number(yahooMeta.regularMarketPrice) : null),
                marketState: String(json?.marketState || yahooMeta?.marketState || '').trim(),
                yahooMeta
            };
        } catch (_) {
            return null;
        }
    }

    async function fetchOptionChainSnapshot(ocSym) {
        try {
            const clean = String(ocSym || '').trim().toUpperCase();
            const sharedEng = window.RfAiChartsEngine;
            const aioEng = getEngine();
            const targetExp = (sharedEng && typeof sharedEng.resolveCurrentMonthOptionExpiry === 'function')
                ? sharedEng.resolveCurrentMonthOptionExpiry(null, clean, clean)
                : ((aioEng && typeof aioEng.resolveCurrentApplicableExpiry === 'function')
                    ? aioEng.resolveCurrentApplicableExpiry('INDEX', clean)
                    : '');
            const url = targetExp
                ? `/api/option-chain?symbol=${encodeURIComponent(clean)}&expiry=${encodeURIComponent(targetExp)}&full=1`
                : `/api/option-chain?symbol=${encodeURIComponent(clean)}&full=1`;
            const res = await fetch(url, { cache: 'no-store' });
            if (!res.ok) return null;
            let data = await res.json();
            if (data && Array.isArray(data.rows) && data.rows.length > 0) {
                const gotExp = String(data.expiry || '').trim();
                const isUsd = String(data.currency || '').toUpperCase() === 'USD';
                const isIndexSym = /^(NIFTY|NIFTY50|SENSEX|BANKNIFTY|FINNIFTY|MIDCPNIFTY|BANKEX)$/i.test(clean);
                if (!isUsd && targetExp && gotExp !== targetExp && Array.isArray(data.expiries)) {
                    const activeExps = data.expiries.map(e => String(e || '').trim()).filter(Boolean).sort();
                    let retryExp = activeExps.includes(targetExp) ? targetExp : '';
                    if (!retryExp) {
                        if (isIndexSym) {
                            retryExp = activeExps[0] || '';
                        } else {
                            const targetMo = targetExp.slice(0, 7);
                            const sameMo = activeExps.filter(e => e.slice(0, 7) === targetMo);
                            retryExp = sameMo[sameMo.length - 1] || '';
                        }
                    }
                    if (retryExp && retryExp !== gotExp) {
                        const r2 = await fetch(`/api/option-chain?symbol=${encodeURIComponent(clean)}&expiry=${encodeURIComponent(retryExp)}&full=1`, { cache: 'no-store' });
                        if (r2.ok) {
                            const d2 = await r2.json();
                            if (d2 && Array.isArray(d2.rows) && d2.rows.length > 0) data = d2;
                        }
                    }
                }
                state.ocByIndex[ocSym] = data;
                if (typeof window.__rfPublishLiveOptionChain === 'function') {
                    window.__rfPublishLiveOptionChain(clean, data);
                }
                return data;
            }
        } catch (_) { /* ignore */ }
        return state.ocByIndex[ocSym] || null;
    }

    function resolveMcxContractFromLivePayload(node, symCode) {
        if (!node || typeof node !== 'object') return null;
        const headerExp = getHeaderSelectedMcxExpiry(symCode);
        if (headerExp && Array.isArray(node.contracts)) {
            const match = node.contracts.find(c => String(c?.expiry || '').trim() === headerExp);
            if (match && Number(match.price) > 0) {
                return {
                    price: Number(match.price),
                    expiry: headerExp,
                    marketState: node.marketState || ''
                };
            }
        }
        const price = Number(node.price);
        const expiry = String(node.expiry || (Array.isArray(node.contracts) && node.contracts[0]?.expiry) || '').trim();
        return price > 0 ? { price, expiry, marketState: node.marketState || '' } : null;
    }

    async function fetchLiveMarketAnchors() {
        try {
            const res = await fetch('/api/live-market', { cache: 'no-store' });
            if (!res.ok) return;
            const data = await res.json();
            if (!data) return;

            const gm = resolveMcxContractFromLivePayload(data.goldMini, 'GOLDM');
            if (gm) {
                MCX_INSTRUMENTS.GOLDM.fallbackSpot = gm.price;
                if (gm.expiry) applyMcxContractMeta('GOLDM', gm.expiry);
                state.liveQuoteByKey['MCX:GOLDM'] = gm;
            }
            const sm = resolveMcxContractFromLivePayload(data.silverMini, 'SILVERM');
            if (sm) {
                MCX_INSTRUMENTS.SILVERM.fallbackSpot = sm.price;
                if (sm.expiry) applyMcxContractMeta('SILVERM', sm.expiry);
                state.liveQuoteByKey['MCX:SILVERM'] = sm;
            }
            if (Number(data.sensex?.price) > 0) {
                INDEX_INSTRUMENTS.SENSEX.fallbackSpot = Number(data.sensex.price);
                state.liveQuoteByKey['INDEX:SENSEX'] = { price: Number(data.sensex.price), marketState: data.sensex.marketState || '' };
            }
            if (Number(data.nifty?.price) > 0) {
                INDEX_INSTRUMENTS.NIFTY.fallbackSpot = Number(data.nifty.price);
                state.liveQuoteByKey['INDEX:NIFTY'] = { price: Number(data.nifty.price), marketState: data.nifty.marketState || '' };
            }
            const bnNode = data.banknifty || data.bankNifty || data.globalIndices?.['^NSEBANK'];
            if (Number(bnNode?.price) > 0) {
                INDEX_INSTRUMENTS.BANKNIFTY.fallbackSpot = Number(bnNode.price);
                state.liveQuoteByKey['INDEX:BANKNIFTY'] = { price: Number(bnNode.price), marketState: bnNode.marketState || '' };
            }
        } catch (_) { /* ignore */ }
    }

    // =========================================================================
    // Module Evaluators (Strict Confluence via RahulAioEngine — 100% ATM CE/PE)
    // =========================================================================
    async function loadMcxInstrument(symCode, forceFetch = false) {
        const eng = getEngine();
        if (!eng) return null;
        const cfg = MCX_INSTRUMENTS[symCode] || MCX_INSTRUMENTS.GOLDM;
        const key = `MCX:${cfg.code}`;
        const targetExpiry = getHeaderSelectedMcxExpiry(cfg.code) || cfg.expiry || '';
        if (targetExpiry) applyMcxContractMeta(cfg.code, targetExpiry);

        // Fetch live MCX Option Chain for authentic ATM CE/PE strike & premium
        const ocData = await fetchOptionChainSnapshot(cfg.code);

        let candles = (!forceFetch && state.candlesByKey[key]) ? state.candlesByKey[key] : null;
        let analysis = null;

        if (!candles) {
            const fetched = await fetchYahoo5mCandles(cfg.yahooSym, targetExpiry);
            if (fetched && fetched.candles && fetched.candles.length >= 30) {
                if (fetched.expiry) applyMcxContractMeta(cfg.code, fetched.expiry);
                if (fetched.livePrice && fetched.livePrice > 0) {
                    cfg.fallbackSpot = fetched.livePrice;
                    state.liveQuoteByKey[key] = {
                        price: fetched.livePrice,
                        expiry: cfg.expiry,
                        marketState: fetched.marketState || state.liveQuoteByKey[key]?.marketState || ''
                    };
                }

                let scaledCandles = fetched.candles;
                const rawLast = Number(scaledCandles[scaledCandles.length - 1].close) || 0;
                // Only convert if raw COMEX USD slipped through; /api/yahoo.js json.candles is already INR-scaled
                if (rawLast > 0 && rawLast < 20000 && cfg.fallbackSpot > 40000) {
                    const mult = cfg.fallbackSpot / rawLast;
                    scaledCandles = scaledCandles.map(bar => ({
                        time: bar.time,
                        open: Math.round(bar.open * mult),
                        high: Math.round(bar.high * mult),
                        low: Math.round(bar.low * mult),
                        close: Math.round(bar.close * mult),
                        volume: bar.volume
                    }));
                } else if (rawLast >= 40000 && !fetched.livePrice) {
                    cfg.fallbackSpot = Math.round(rawLast);
                }

                // Sync last bar cleanly with exact live spot if within ±1.5% (no fake spike)
                const liveAnchor = Number(state.liveQuoteByKey[key]?.price || cfg.fallbackSpot);
                const lastBar = scaledCandles[scaledCandles.length - 1];
                if (lastBar && liveAnchor > 0 && Math.abs(liveAnchor - lastBar.open) / Math.max(1, lastBar.open) <= 0.015) {
                    const roundedLive = Math.round(liveAnchor);
                    lastBar.close = roundedLive;
                    if (roundedLive > lastBar.high) lastBar.high = roundedLive;
                    if (roundedLive < lastBar.low) lastBar.low = roundedLive;
                }

                // ALWAYS preserve 100% authentic exchange candles — never replace with synthetic fallback charts
                candles = scaledCandles;
                analysis = eng.analyzeMcxIntraday(cfg.code, scaledCandles, {
                    contractName: cfg.contractName,
                    expiry: cfg.expiry,
                    optionExpiry: ocData?.expiry || '',
                    ocData
                });
            } else if (state.candlesByKey[key] && state.candlesByKey[key].length >= 30) {
                candles = state.candlesByKey[key];
                analysis = eng.analyzeMcxIntraday(cfg.code, candles, {
                    contractName: cfg.contractName,
                    expiry: cfg.expiry,
                    optionExpiry: ocData?.expiry || '',
                    ocData
                });
            } else {
                return null;
            }
            state.candlesByKey[key] = candles;
            state.analysesByKey[key] = analysis;
        } else {
            analysis = state.analysesByKey[key] || eng.analyzeMcxIntraday(cfg.code, candles, {
                contractName: cfg.contractName,
                expiry: cfg.expiry,
                optionExpiry: ocData?.expiry || '',
                ocData
            });
            state.analysesByKey[key] = analysis;
        }

        registerSignals(analysis.signals, candles);
        return { candles, analysis };
    }

    async function loadIndexInstrument(idxCode, forceFetch = false) {
        const eng = getEngine();
        if (!eng) return null;
        const cfg = INDEX_INSTRUMENTS[idxCode] || INDEX_INSTRUMENTS.SENSEX;
        const key = `INDEX:${cfg.code}`;

        const ocData = await fetchOptionChainSnapshot(cfg.ocSym);
        if (ocData && Number(ocData.spot) > 0) {
            cfg.fallbackSpot = Number(ocData.spot);
        }

        let candles = (!forceFetch && state.candlesByKey[key]) ? state.candlesByKey[key] : null;
        let analysis = null;

        if (!candles) {
            const fetched = await fetchYahoo5mCandles(cfg.yahooSym);
            const liveCandles = fetched?.candles || null;
            if (liveCandles && liveCandles.length >= 30) {
                cfg.fallbackSpot = Number(liveCandles[liveCandles.length - 1].close) || cfg.fallbackSpot;
                // ALWAYS preserve 100% authentic exchange candles — never replace with synthetic fallback charts
                candles = liveCandles;
                analysis = eng.analyzeIndexIntradayCePe(cfg.code, liveCandles, { ocData });
            } else if (state.candlesByKey[key] && state.candlesByKey[key].length >= 30) {
                candles = state.candlesByKey[key];
                analysis = eng.analyzeIndexIntradayCePe(cfg.code, candles, { ocData });
            } else {
                return null;
            }
            state.candlesByKey[key] = candles;
            state.analysesByKey[key] = analysis;
        } else {
            analysis = state.analysesByKey[key] || eng.analyzeIndexIntradayCePe(cfg.code, candles, { ocData });
            state.analysesByKey[key] = analysis;
        }

        registerSignals(analysis.signals, candles);
        return { candles, analysis };
    }

    function getLoadedNseStock(symCode) {
        const baseMeta = NSE_UNIVERSE.find(s => s.symbol === symCode) || NSE_UNIVERSE[0];
        const meta = state.nseMetaBySym[baseMeta.symbol] || baseMeta;
        const key = `NSE:${meta.symbol}`;
        const candles = state.candlesByKey[key];
        const analysis = state.analysesByKey[key];
        if (!candles || !analysis) return null;
        return { candles, analysis, meta };
    }

    async function loadNseStock(symCode, forceFetch = false) {
        const eng = getEngine();
        if (!eng) return null;
        const baseMeta = NSE_UNIVERSE.find(s => s.symbol === symCode) || NSE_UNIVERSE[0];
        const key = `NSE:${baseMeta.symbol}`;
        const ocData = state.ocByIndex[baseMeta.symbol] || null;

        if (!forceFetch && state.candlesByKey[key] && state.analysesByKey[key]) {
            const meta = state.nseMetaBySym[baseMeta.symbol] || baseMeta;
            return { candles: state.candlesByKey[key], analysis: state.analysesByKey[key], meta };
        }

        if (!forceFetch && state.nseFetchInFlight[key]) {
            return state.nseFetchInFlight[key];
        }

        const task = (async () => {
            try {
                const fetched = await fetchYahoo5mCandles(baseMeta.yahooSym);
                const liveCandles = fetched?.candles || null;
                let candles = null;
                let liveMeta = state.nseMetaBySym[baseMeta.symbol] || baseMeta;

                if (liveCandles && liveCandles.length >= 30) {
                    candles = liveCandles;
                    liveMeta = typeof eng.deriveNseStockMetricsFromCandles === 'function'
                        ? eng.deriveNseStockMetricsFromCandles(baseMeta, liveCandles, fetched.yahooMeta)
                        : baseMeta;
                    state.nseMetaBySym[baseMeta.symbol] = liveMeta;
                } else if (state.candlesByKey[key] && state.candlesByKey[key].length >= 30) {
                    candles = state.candlesByKey[key];
                } else {
                    return null;
                }

                const analysis = eng.analyzeNseStockIntraday(liveMeta, candles, { ocData });
                state.candlesByKey[key] = candles;
                state.analysesByKey[key] = analysis;
                registerSignals(analysis.signals, candles);
                return { candles, analysis, meta: liveMeta };
            } finally {
                delete state.nseFetchInFlight[key];
            }
        })();

        state.nseFetchInFlight[key] = task;
        return task;
    }

    async function refreshNseOptionChainForSymbol(symCode) {
        const sym = String(symCode || '').toUpperCase();
        if (!sym || state.nseOcPending.has(sym)) return;
        state.nseOcPending.add(sym);
        try {
            const ocData = await fetchOptionChainSnapshot(sym);
            if (!ocData) return;
            // Only update live LTP if NSE is OPEN (never mutate locked signal levels!)
            if (isModuleMarketOpen('NSE', sym)) {
                for (const sig of state.masterSignals) {
                    if (sig.module === 'NSE' && sig.symbolCode === sym && sig.isOptionPremium) {
                        const ocLtp = resolveLiveAtmOptionLtp(sig);
                        if (Number.isFinite(ocLtp) && ocLtp > 0) {
                            applySignalLivePriceUpdate(sig, ocLtp, { allowChartBarUpdate: false });
                        }
                    }
                }
            }
        } finally {
            state.nseOcPending.delete(sym);
        }
    }

    function buildAioNotificationTitle(sig, eventType = 'NEW', statusOverride = null) {
        const engCharts = window.RfAiChartsEngine;
        const contract = String(sig?.scriptName || sig?.contractLabel || sig?.symbolCode || '').trim();
        const meta = {
            ...sig,
            moduleName: 'All-in-One Terminal',
            aioModule: sig?.module || ''
        };
        const evUp = String(eventType || 'NEW').toUpperCase();
        if (evUp === 'STATUS' || statusOverride) {
            const st = statusOverride || sig?.status;
            if (engCharts && typeof engCharts.formatStandardHitNotificationTitle === 'function') {
                const hit = engCharts.formatStandardHitNotificationTitle(st, contract, meta);
                if (hit) return hit;
            }
        }
        if (engCharts && typeof engCharts.formatStandardActionNotificationTitle === 'function') {
            return engCharts.formatStandardActionNotificationTitle(
                sig?.optType === 'PE' ? 'BUY PUT (PE)' : 'BUY CALL (CE)',
                contract,
                meta
            );
        }
        const sideLbl = sig?.optType === 'PE' ? 'BUY PUT (PE)' : 'BUY CALL (CE)';
        return `${sideLbl} : ${contract} (ALL-IN-ONE TERMINAL)`;
    }

    function syncAioSignalToNotifLog(sig, eventType = 'NEW', statusOverride = null) {
        if (!sig || !sig.id || typeof window.appendNotificationMsgLog !== 'function') return;
        const d = sig.decimals ?? 2;
        const effStatus = statusOverride || sig.status || 'RUNNING';
        const engCharts = window.RfAiChartsEngine;
        const lotSize = Number(sig.lotSize) > 0
            ? Math.round(Number(sig.lotSize))
            : (engCharts?.resolveOptionLotSize?.(sig.symbolCode || sig.scriptName, state.ocByIndex?.[sig.symbolCode]) || 0);
        const title = buildAioNotificationTitle(sig, eventType, effStatus);
        const entryStr = fmtEntry010(sig.entry, d);
        const slStr = fmtSlInt(sig.sl ?? sig.sl1 ?? sig.sl2);
        const body = String(eventType || '').toUpperCase() === 'STATUS'
            ? `LTP ₹${fmtNum(sig.liveLtp ?? sig.entry, d)} · Entry ₹${entryStr} · Tgt1 ₹${fmtNum(sig.tgt1, d)} · Tgt2 ₹${fmtNum(sig.tgt2, d)} · SL ₹${slStr}`
            : `Entry ₹${entryStr} · Tgt1 ₹${fmtNum(sig.tgt1, d)} · Tgt2 ₹${fmtNum(sig.tgt2, d)} · SL ₹${slStr} · AI ${sig.possibilityPct}%`;
        sig._notifSyncedStatus = effStatus;
        window.appendNotificationMsgLog({
            ...sig,
            sigId: sig.id,
            lotSize,
            spotEntry: Number.isFinite(Number(sig.spotEntry)) ? Number(sig.spotEntry) : null,
            liveLtp: sig.liveLtp ?? sig.entry,
            aioModule: sig.module,
            moduleName: 'All-in-One Terminal',
            signalTimeSec: sig.candleTime,
            title,
            body,
            status: effStatus,
            resultText: effStatus
        });
    }

    function syncAllSignalsToNotifLog(forceAll = false) {
        if (typeof window.appendNotificationMsgLog !== 'function') return;
        const eng = getEngine();
        const isTerminal = (st) => Boolean(eng && typeof eng.isTerminalLockedStatus === 'function' && eng.isTerminalLockedStatus(st));
        const candidateById = new Map();
        if (state.lockedSignalsStore && typeof state.lockedSignalsStore === 'object') {
            for (const sig of Object.values(state.lockedSignalsStore)) {
                if (sig && sig.id) candidateById.set(sig.id, sig);
            }
        }
        for (const sig of state.signalsById.values()) {
            if (sig && sig.id) candidateById.set(sig.id, sig);
        }
        for (const tabKey of ['mcx', 'index', 'nse']) {
            const act = state.activeSignalByTab?.[tabKey];
            if (act && act.id) candidateById.set(act.id, state.signalsById.get(act.id) || act);
        }
        for (const sig of candidateById.values()) {
            const liveRef = state.signalsById.get(sig.id) || sig;
            const effStatus = liveRef.status || 'RUNNING';
            if (forceAll || !liveRef._notifSyncedStatus || liveRef._notifSyncedStatus !== effStatus || !isTerminal(effStatus)) {
                syncAioSignalToNotifLog(liveRef, isTerminal(effStatus) ? 'STATUS' : 'NEW', effStatus);
            }
        }
    }

    function registerSignals(newSignals, candles = null) {
        const eng = getEngine();
        if (!Array.isArray(newSignals) || newSignals.length === 0) return;
        let addedAny = false;
        const lastBarClose = Array.isArray(candles) && candles.length > 0
            ? Number(candles[candles.length - 1].close)
            : Number(newSignals[newSignals.length - 1]?.liveLtp || newSignals[newSignals.length - 1]?.entry);

        // Register latest 2 high-conviction AI Confluence signals per instrument PLUS any earlier OPEN (RUNNING) signal
        const startIdx = Math.max(0, newSignals.length - 2);
        for (let idx = 0; idx < newSignals.length; idx++) {
            const sig = newSignals[idx];
            if (!sig || !sig.id) continue;
            const isOpenSig = !(eng && typeof eng.isTerminalLockedStatus === 'function' && eng.isTerminalLockedStatus(sig.status));
            if (idx < startIdx && !isOpenSig) continue;

            const existing = state.signalsById.get(sig.id);
            let persisted = !existing ? state.lockedSignalsStore[sig.id] : null;
            if (persisted && eng && typeof eng.parseAnyExpiryToIso === 'function') {
                const pIso = eng.parseAnyExpiryToIso(persisted.expiryToken);
                const sIso = eng.parseAnyExpiryToIso(sig.expiryToken);
                if (pIso && sIso && pIso.slice(0, 7) > sIso.slice(0, 7)) {
                    persisted = null; // Discard stale far-month expiry lock (e.g. 05JAN2027 / 30JUN2027)
                }
            }

            if (existing) {
                // STRICT IMMUTABLE LOCK: Once issued, Entry, Targets, Stop Losses, Contract, Time & Locked Result NEVER mutate!
                if (Number.isFinite(lastBarClose) && lastBarClose > 0) {
                    existing.anchorClose = lastBarClose;
                }
                if (!existing._notifSyncedStatus || existing._notifSyncedStatus !== existing.status) {
                    const isTerm = Boolean(eng && typeof eng.isTerminalLockedStatus === 'function' && eng.isTerminalLockedStatus(existing.status));
                    syncAioSignalToNotifLog(existing, isTerm ? 'STATUS' : 'NEW');
                }
                newSignals[idx] = existing;
                continue;
            }

            if (persisted && persisted.isOptionPremium) {
                const restored = {
                    ...sig,
                    ...persisted,
                    anchorClose: Number.isFinite(lastBarClose) ? lastBarClose : persisted.liveLtp,
                    prevTickLtp: persisted.liveLtp,
                    tickDir: 0,
                    paramsLocked: true,
                    resultLocked: Boolean(persisted.resultLocked || (eng && eng.isTerminalLockedStatus(persisted.status)))
                };
                state.signalsById.set(sig.id, restored);
                newSignals[idx] = restored;
                addedAny = true;
                syncAioSignalToNotifLog(restored, restored.resultLocked ? 'STATUS' : 'NEW');
            } else {
                const lockedNew = {
                    ...sig,
                    anchorClose: Number.isFinite(lastBarClose) ? lastBarClose : sig.liveLtp,
                    prevTickLtp: sig.liveLtp,
                    tickDir: 0,
                    paramsLocked: true,
                    resultLocked: Boolean(sig.resultLocked || (eng && eng.isTerminalLockedStatus(sig.status))),
                    lockedAt: Date.now()
                };
                state.signalsById.set(sig.id, lockedNew);
                newSignals[idx] = lockedNew;
                addedAny = true;
                syncAioSignalToNotifLog(lockedNew, lockedNew.resultLocked ? 'STATUS' : 'NEW');
                if (idx === newSignals.length - 1) {
                    if (window.RfPush && typeof window.RfPush.relayLiveSignal === 'function') {
                        window.RfPush.relayLiveSignal(lockedNew, 'NEW');
                    }
                }
            }
        }

        if (addedAny) {
            state.masterSignals = Array.from(state.signalsById.values()).sort((a, b) => {
                const ta = Number(a.timestampMs || (Number(a.candleTime) ? Number(a.candleTime) * 1000 : 0) || 0);
                const tb = Number(b.timestampMs || (Number(b.candleTime) ? Number(b.candleTime) * 1000 : 0) || 0);
                if (tb !== ta) return tb - ta;
                const la = Number(a.lockedAt || 0);
                const lb = Number(b.lockedAt || 0);
                if (lb !== la) return lb - la;
                return String(b.id || '').localeCompare(String(a.id || ''));
            });
            saveLockedSignalsStore();
            updateTabCounts();
            renderMasterLog();
        }
    }

    function parseExternalAioNumber(val) {
        if (typeof val === 'number' && Number.isFinite(val)) return val;
        const cleaned = String(val ?? '').replace(/[₹,\s]/g, '');
        const n = Number(cleaned);
        return Number.isFinite(n) ? n : NaN;
    }

    function ingestExternalSignal(rawSignal, opts = {}) {
        if (!rawSignal || typeof rawSignal !== 'object') return false;
        const mod = String(rawSignal.aioModule || rawSignal.module || '').toUpperCase().trim();
        if (!opts.skipNotifLog && typeof window.appendNotificationMsgLog === 'function') {
            window.appendNotificationMsgLog({
                ...rawSignal,
                aioModule: ['MCX', 'INDEX', 'NSE'].includes(mod) ? mod : (rawSignal.aioModule || ''),
                moduleName: 'All-in-One Terminal'
            });
        }
        const eng = getEngine();
        if (mod !== 'MCX' && mod !== 'INDEX' && mod !== 'NSE') return false;

        const id = String(rawSignal.signalId || rawSignal.id || '').trim();
        if (!id) return false;

        const incomingStatus = String(rawSignal.status || 'RUNNING').toUpperCase().trim() || 'RUNNING';
        const incomingLiveLtp = parseExternalAioNumber(rawSignal.liveLtp ?? rawSignal.entry);
        const existing = state.signalsById.get(id);
        if (existing) {
            let changed = false;
            if (Number.isFinite(incomingLiveLtp) && incomingLiveLtp > 0) {
                existing.liveLtp = incomingLiveLtp;
            }
            if (incomingStatus && incomingStatus !== existing.status) {
                const lockedAlready = Boolean(existing.resultLocked || (eng && eng.isTerminalLockedStatus?.(existing.status)));
                if (!lockedAlready) {
                    existing.status = incomingStatus;
                    existing.outcomeLabel = incomingStatus;
                    if (eng && eng.isTerminalLockedStatus?.(incomingStatus)) {
                        existing.resultLocked = true;
                    }
                    changed = true;
                }
            }
            if (changed) {
                saveLockedSignalsStore();
                updateTabCounts();
                renderMasterLog();
            }
            return changed;
        }

        const symCode = String(rawSignal.symbolCode || rawSignal.symbol || '').toUpperCase().trim();
        const tabId = String(rawSignal.tabId || (mod === 'MCX' ? 'mcx' : (mod === 'INDEX' ? 'index' : 'nse'))).toLowerCase();
        const rawEntry = parseExternalAioNumber(rawSignal.entry);
        if (!Number.isFinite(rawEntry) || rawEntry <= 0) return false;

        const tgt1 = parseExternalAioNumber(rawSignal.tgt1 ?? rawSignal.target1);
        const tgt2 = parseExternalAioNumber(rawSignal.tgt2 ?? rawSignal.target2);
        const rawSl = parseExternalAioNumber(rawSignal.sl ?? rawSignal.sl1 ?? rawSignal.sl2);
        const ptsRaw = parseExternalAioNumber(rawSignal.pointsTargeted);
        const decimals = Number.isFinite(Number(rawSignal.decimals))
            ? Number(rawSignal.decimals)
            : (mod === 'MCX' && Math.abs(rawEntry - Math.round(rawEntry)) < 0.001 ? 0 : 2);
        const entry = decimals === 0
            ? Math.round(rawEntry)
            : (eng && typeof eng.roundEntryPrice010 === 'function' ? eng.roundEntryPrice010(rawEntry) : Math.round((rawEntry + 1e-9) * 10) / 10);
        const slRounded = Number.isFinite(rawSl)
            ? (eng && typeof eng.roundStopLossInt === 'function' ? eng.roundStopLossInt(rawSl) : Math.round(rawSl + 1e-9))
            : Math.round(entry + 1e-9);
        const tsMs = Number(rawSignal.timestampMs) > 1e11
            ? Number(rawSignal.timestampMs)
            : (Number(rawSignal.candleTime) > 1e8 ? Number(rawSignal.candleTime) * 1000 : Date.now());
        const candleTime = Number(rawSignal.candleTime) > 1e8 ? Number(rawSignal.candleTime) : Math.floor(tsMs / 1000);
        const ist = eng && typeof eng.getIstParts === 'function' ? eng.getIstParts(tsMs) : null;
        const optType = (rawSignal.optType === 'CE' || rawSignal.optType === 'PE')
            ? rawSignal.optType
            : (String(rawSignal.direction || rawSignal.actionLabel || '').toUpperCase().includes('PE') || String(rawSignal.direction || '').toUpperCase() === 'SELL' ? 'PE' : 'CE');
        const direction = optType === 'PE' ? 'SELL' : 'BUY';

        let expiryToken = String(rawSignal.expiryToken || '').trim();
        if (eng && typeof eng.computeScheduledNearestActiveOptionExpiry === 'function' && typeof eng.parseAnyExpiryToIso === 'function') {
            const schedIso = eng.computeScheduledNearestActiveOptionExpiry(mod, symCode, tsMs);
            const rawIso = expiryToken ? eng.parseAnyExpiryToIso(expiryToken) : '';
            const rawDiffDays = (rawIso && schedIso)
                ? Math.round((new Date(`${rawIso}T00:00:00Z`).getTime() - new Date(`${schedIso}T00:00:00Z`).getTime()) / 86400000)
                : 999;
            const keepRawIndexExp = Boolean(
                mod === 'INDEX' &&
                rawIso &&
                typeof eng.isExpiryDateActiveIst === 'function' &&
                eng.isExpiryDateActiveIst(rawIso, mod, tsMs) &&
                rawDiffDays >= 0 && rawDiffDays <= 7
            );
            if (schedIso && !keepRawIndexExp) {
                const d = new Date(`${schedIso}T00:00:00Z`);
                const mons = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
                expiryToken = `${String(d.getUTCDate()).padStart(2, '0')}${mons[d.getUTCMonth()]}${d.getUTCFullYear()}`;
            }
        }
        const displayTicker = (symCode === 'NIFTY' || symCode === 'NIFTY 50' || symCode === '^NSEI') ? 'NIFTY50' : symCode.replace(/\s+/g, '');
        const parsedStrike = Number.isFinite(Number(rawSignal.optStrike)) && Number(rawSignal.optStrike) > 0
            ? Math.round(Number(rawSignal.optStrike))
            : (() => {
                const m = String(rawSignal.scriptName || '').match(/([\d,]+)\s*(?:CE|PE)\b/i);
                const n = m ? Number(m[1].replace(/,/g, '')) : NaN;
                return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
            })();
        const formattedScriptName = [displayTicker, expiryToken, parsedStrike ? String(parsedStrike) : '', optType].filter(Boolean).join(' ')
            || String(rawSignal.scriptName || displayTicker || 'Signal').trim();

        const record = {
            id,
            module: mod,
            tabId: ['mcx', 'index', 'nse'].includes(tabId) ? tabId : (mod === 'MCX' ? 'mcx' : (mod === 'INDEX' ? 'index' : 'nse')),
            symbolCode: symCode === 'NIFTY50' ? 'NIFTY' : symCode,
            scriptName: formattedScriptName,
            actionLabel: String(rawSignal.actionLabel || `BUY ${optType}`),
            direction,
            isOptionPremium: rawSignal.isOptionPremium !== false,
            optType,
            optStrike: parsedStrike,
            expiryToken,
            spotEntry: Number.isFinite(Number(rawSignal.spotEntry)) ? Number(rawSignal.spotEntry) : null,
            candleTime,
            timestampMs: tsMs,
            dateStr: String(rawSignal.dateStr || ist?.dateStr || ''),
            timeStr: String(rawSignal.timeStr || ist?.timeStr || ''),
            entry,
            liveLtp: Number.isFinite(incomingLiveLtp) && incomingLiveLtp > 0 ? incomingLiveLtp : entry,
            prevTickLtp: entry,
            tickDir: 0,
            tgt1: Number.isFinite(tgt1) ? tgt1 : entry,
            tgt2: Number.isFinite(tgt2) ? tgt2 : (Number.isFinite(tgt1) ? tgt1 : entry),
            sl: slRounded,
            sl1: slRounded,
            sl2: slRounded,
            pointsTargeted: Number.isFinite(ptsRaw) ? ptsRaw : (Number.isFinite(tgt1) ? Math.abs(tgt1 - entry) : 0),
            possibilityPct: Number.isFinite(Number(rawSignal.possibilityPct)) ? Math.round(Number(rawSignal.possibilityPct)) : 75,
            decimals,
            status: incomingStatus,
            outcomeLabel: incomingStatus,
            paramsLocked: true,
            resultLocked: Boolean(eng && eng.isTerminalLockedStatus?.(incomingStatus)),
            lockedAt: Date.now()
        };

        state.signalsById.set(id, record);
        state.masterSignals = Array.from(state.signalsById.values()).sort((a, b) => {
            const ta = Number(a.timestampMs || (Number(a.candleTime) ? Number(a.candleTime) * 1000 : 0) || 0);
            const tb = Number(b.timestampMs || (Number(b.candleTime) ? Number(b.candleTime) * 1000 : 0) || 0);
            if (tb !== ta) return tb - ta;
            const la = Number(a.lockedAt || 0);
            const lb = Number(b.lockedAt || 0);
            if (lb !== la) return lb - la;
            return String(b.id || '').localeCompare(String(a.id || ''));
        });
        saveLockedSignalsStore();
        updateTabCounts();
        renderMasterLog();
        return true;
    }

    // =========================================================================
    // Lightweight Charts v5 Chart Manager (5-Min Candles + Exact Indicators)
    // =========================================================================
    function ensureChartInstance(tabKey) {
        const LWC = window.LightweightCharts;
        if (!LWC) return null;
        if (state.charts[tabKey]) return state.charts[tabKey];

        const container = document.getElementById(`aio-chart-${tabKey}`);
        if (!container) return null;

        const rect = container.getBoundingClientRect();
        const chart = LWC.createChart(container, {
            width: Math.max(320, Math.floor(rect.width || container.clientWidth || 900)),
            height: Math.max(320, Math.floor(rect.height || container.clientHeight || 490)),
            layout: {
                background: { type: LWC.ColorType.Solid, color: '#0B0E14' },
                textColor: '#94A3B8',
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: 11
            },
            grid: {
                vertLines: { color: 'rgba(30, 39, 56, 0.55)' },
                horzLines: { color: 'rgba(30, 39, 56, 0.55)' }
            },
            crosshair: {
                mode: LWC.CrosshairMode.Normal,
                vertLine: { color: 'rgba(0, 176, 255, 0.45)', width: 1, style: LWC.LineStyle.Dashed },
                horzLine: { color: 'rgba(0, 176, 255, 0.45)', width: 1, style: LWC.LineStyle.Dashed }
            },
            rightPriceScale: {
                borderColor: '#1E2738',
                scaleMargins: { top: 0.14, bottom: 0.12 }
            },
            timeScale: {
                borderColor: '#1E2738',
                timeVisible: true,
                secondsVisible: false,
                rightOffset: 6,
                tickMarkFormatter: (t, tickMarkType) => {
                    const eng = getEngine();
                    if (!eng) return String(t);
                    const p = eng.getIstParts(Number(t) * 1000);
                    // TickMarkType: 0=Year, 1=Month, 2=DayOfMonth, 3=Time, 4=TimeWithSeconds
                    if (tickMarkType <= 2) {
                        return `${p.dd}/${p.mm}`;
                    }
                    return p.timeStr.slice(0, 5);
                }
            },
            localization: {
                timeFormatter: (t) => {
                    const eng = getEngine();
                    if (!eng) return String(t);
                    const p = eng.getIstParts(Number(t) * 1000);
                    return `${p.dateStr.slice(0, 5)} ${p.timeStr.slice(0, 5)}`;
                }
            }
        });

        const candleSeries = chart.addSeries(LWC.CandlestickSeries, {
            upColor: '#00C853',
            downColor: '#FF3D00',
            borderUpColor: '#00E676',
            borderDownColor: '#FF5252',
            wickUpColor: '#00E676',
            wickDownColor: '#FF5252'
        });

        const vwapSeries = chart.addSeries(LWC.LineSeries, {
            color: '#FBBF24',
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: true,
            title: 'VWAP'
        });

        const ema9Series = chart.addSeries(LWC.LineSeries, {
            color: '#00B0FF',
            lineWidth: 1.75,
            priceLineVisible: false,
            lastValueVisible: false,
            title: 'EMA 9'
        });

        const ema21Series = chart.addSeries(LWC.LineSeries, {
            color: '#C084FC',
            lineWidth: 1.75,
            priceLineVisible: false,
            lastValueVisible: false,
            title: 'EMA 21'
        });

        const stUpSeries = chart.addSeries(LWC.LineSeries, {
            color: '#00E676',
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: false,
            title: 'ST(7,2) Bull'
        });
        const stDownSeries = chart.addSeries(LWC.LineSeries, {
            color: '#FF3D00',
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: false,
            title: 'ST(7,2) Bear'
        });

        const bbUpperSeries = chart.addSeries(LWC.LineSeries, {
            color: '#38BDF8',
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
            visible: Boolean(state.indicatorVis.showLines && state.indicatorVis.bb),
            title: 'BB Upper'
        });
        const bbMiddleSeries = chart.addSeries(LWC.LineSeries, {
            color: '#F59E0B',
            lineWidth: 1.5,
            lineStyle: LWC.LineStyle.Dashed,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
            visible: Boolean(state.indicatorVis.showLines && state.indicatorVis.bb),
            title: 'BB Mid'
        });
        const bbLowerSeries = chart.addSeries(LWC.LineSeries, {
            color: '#38BDF8',
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
            visible: Boolean(state.indicatorVis.showLines && state.indicatorVis.bb),
            title: 'BB Lower'
        });

        const inst = {
            chart,
            container,
            candleSeries,
            vwapSeries,
            ema9Series,
            ema21Series,
            stUpSeries,
            stDownSeries,
            bbUpperSeries,
            bbMiddleSeries,
            bbLowerSeries,
            priceLines: []
        };

        // Keep SVG connector lines synchronized on zoom / scroll / pan / resize
        chart.timeScale().subscribeVisibleTimeRangeChange(() => {
            scheduleConnectorRedraw(tabKey);
        });
        chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
            scheduleConnectorRedraw(tabKey);
        });

        // Show hovered candle's ATM Call (CE) & Put (PE) Open, High, Low, Close
        chart.subscribeCrosshairMove((param) => {
            updateCandleOhlcHud(tabKey, param);
        });

        if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(() => {
                if (!container.offsetParent) return;
                const w = Math.max(320, container.clientWidth);
                const h = Math.max(320, container.clientHeight);
                chart.applyOptions({ width: w, height: h });
                scheduleConnectorRedraw(tabKey);
            });
            ro.observe(container);
            inst.resizeObserver = ro;
        }

        state.charts[tabKey] = inst;
        return inst;
    }

    function updateCandleOhlcHud(tabKey, param) {
        const hud = document.getElementById(`aio-ohlc-hud-${tabKey}`);
        const stage = document.getElementById(`aio-stage-${tabKey}`);
        const eng = getEngine();
        if (!hud || !stage || !eng || typeof eng.computeCandleAtmOptionOhlc !== 'function') return;

        if (!param || !param.time || !param.point || param.point.x < 0 || param.point.y < 0) {
            hud.classList.add('hidden');
            return;
        }

        const candles = getActiveCandlesForTab(tabKey);
        if (!candles || candles.length === 0) {
            hud.classList.add('hidden');
            return;
        }

        const hoverTime = Number(param.time);
        let candle = candles.find(c => Number(c.time) === hoverTime);
        if (!candle) candle = findNearestCandle(candles, hoverTime);
        if (!candle) {
            hud.classList.add('hidden');
            return;
        }

        const moduleType = tabKey === 'mcx' ? 'MCX' : (tabKey === 'index' ? 'INDEX' : 'NSE');
        const symbolCode = tabKey === 'mcx' ? state.mcxSym : (tabKey === 'index' ? state.indexSym : state.nseSym);
        const ocKey = tabKey === 'index' ? (INDEX_INSTRUMENTS[symbolCode]?.ocSym || symbolCode) : symbolCode;
        const ocData = state.ocByIndex[ocKey] || null;
        const activeSig = state.activeSignalByTab[tabKey] || null;
        const liveSig = activeSig ? (state.signalsById.get(activeSig.id) || activeSig) : null;
        const expiryOverride = tabKey === 'mcx' ? (MCX_INSTRUMENTS[symbolCode]?.expiry || '') : '';

        const ohlc = eng.computeCandleAtmOptionOhlc({
            candle,
            signal: liveSig,
            ocData,
            moduleType,
            symbolCode,
            expiryOverride
        });
        if (!ohlc) {
            hud.classList.add('hidden');
            return;
        }

        const timeLabel = `${ohlc.istDate ? ohlc.istDate.slice(0, 5) + ' ' : ''}${ohlc.istTime || ''}`.trim();
        const isCeActive = ohlc.activeSide === 'CE';

        const renderSideRow = (side, data, isActive) => {
            const cls = side === 'CE' ? 'is-ce' : 'is-pe';
            const tag = side === 'CE' ? 'CALL (CE)' : 'PUT (PE)';
            return `
                <div class="aio-ohlc-hud-row ${cls}${isActive ? ' is-active-side' : ''}">
                    <span class="aio-ohlc-side-tag ${cls}">${tag}</span>
                    <div class="aio-ohlc-vals">
                        <span>O: <strong>₹${fmtRounded(data.open)}</strong></span>
                        <span class="is-hi">H: <strong>₹${fmtRounded(data.high)}</strong></span>
                        <span class="is-lo">L: <strong>₹${fmtRounded(data.low)}</strong></span>
                        <span>C: <strong>₹${fmtRounded(data.close)}</strong></span>
                    </div>
                </div>
            `;
        };

        hud.innerHTML = `
            <div class="aio-ohlc-hud-head">
                <span class="aio-ohlc-hud-time">${escapeHtml(timeLabel)}</span>
                <span class="aio-ohlc-hud-strike">${escapeHtml(symbolCode)} ATM ${escapeHtml(String(ohlc.strike))}${ohlc.expiryToken ? ' · ' + escapeHtml(ohlc.expiryToken) : ''}</span>
            </div>
            ${isCeActive
                ? renderSideRow('CE', ohlc.ce, true) + renderSideRow('PE', ohlc.pe, false)
                : renderSideRow('PE', ohlc.pe, true) + renderSideRow('CE', ohlc.ce, false)
            }
        `;
        hud.classList.remove('hidden');

        // Keep HUD clear of the hovered candle in the top-right corner
        if (param.point.y < 120 && param.point.x > stage.clientWidth * 0.52) {
            hud.style.top = 'auto';
            hud.style.bottom = '34px';
        } else {
            hud.style.top = '10px';
            hud.style.bottom = 'auto';
        }
    }

    function clearPriceLines(inst) {
        if (!inst || !inst.priceLines) return;
        for (const pl of inst.priceLines) {
            try { inst.candleSeries.removePriceLine(pl); } catch (_) { /* ignore */ }
        }
        inst.priceLines = [];
    }

    function addChartPriceLine(inst, price, color, title, lineStyle) {
        const LWC = window.LightweightCharts;
        if (!inst || !Number.isFinite(Number(price))) return;
        const pl = inst.candleSeries.createPriceLine({
            price: Number(price),
            color,
            lineWidth: 1,
            lineStyle: lineStyle ?? LWC.LineStyle.Dashed,
            axisLabelVisible: true,
            title
        });
        inst.priceLines.push(pl);
    }

    function computeAioBollingerBands(candles, period = 20, mult = 2) {
        if (!Array.isArray(candles) || candles.length === 0) {
            return { upper: [], middle: [], lower: [] };
        }
        if (window.RfAiChartsEngine && typeof window.RfAiChartsEngine.computeBollingerBands === 'function') {
            return window.RfAiChartsEngine.computeBollingerBands(candles, period, mult);
        }
        const n = candles.length;
        const upper = new Array(n).fill(null);
        const middle = new Array(n).fill(null);
        const lower = new Array(n).fill(null);
        for (let i = period - 1; i < n; i++) {
            let sum = 0;
            for (let j = i - period + 1; j <= i; j++) sum += Number(candles[j].close || 0);
            const mean = sum / period;
            let sq = 0;
            for (let j = i - period + 1; j <= i; j++) {
                const d = Number(candles[j].close || 0) - mean;
                sq += d * d;
            }
            const sd = Math.sqrt(sq / period);
            middle[i] = mean;
            upper[i] = mean + mult * sd;
            lower[i] = mean - mult * sd;
        }
        return { upper, middle, lower };
    }

    function applyAioIndicatorVisibility(tabKey) {
        const inst = state.charts[tabKey];
        const cached = state.lastRenderByTab[tabKey];
        const LWC = window.LightweightCharts;
        if (!inst || !cached || !cached.candles || !cached.analysis || !LWC) return;

        const { candles, analysis } = cached;
        const vis = state.indicatorVis;
        const masterOn = Boolean(vis.showLines);

        const mapSeries = (arr) => {
            const out = [];
            for (let i = 0; i < candles.length; i++) {
                const v = arr?.[i];
                if (Number.isFinite(v)) out.push({ time: candles[i].time, value: Number(v) });
            }
            return out;
        };

        const applyLine = (series, on, points) => {
            if (!series) return;
            try {
                series.applyOptions({ visible: Boolean(on) });
                series.setData(on ? points : []);
            } catch (_) {}
        };

        applyLine(inst.vwapSeries, masterOn && vis.vwap, mapSeries(analysis.indicators?.vwap));
        applyLine(inst.ema9Series, masterOn && vis.ema921, mapSeries(analysis.indicators?.ema9));
        applyLine(inst.ema21Series, masterOn && vis.ema921, mapSeries(analysis.indicators?.ema21));

        // Bollinger Bands (Upper, Middle, Lower)
        const showBb = Boolean(masterOn && vis.bb);
        if (showBb) {
            const bb = computeAioBollingerBands(candles, 20, 2);
            applyLine(inst.bbUpperSeries, true, mapSeries(bb.upper));
            applyLine(inst.bbMiddleSeries, true, mapSeries(bb.middle));
            applyLine(inst.bbLowerSeries, true, mapSeries(bb.lower));
        } else {
            applyLine(inst.bbUpperSeries, false, []);
            applyLine(inst.bbMiddleSeries, false, []);
            applyLine(inst.bbLowerSeries, false, []);
        }

        // SuperTrend (7,2) across MCX, INDEX & NSE
        const showSt = Boolean(masterOn && vis.supertrend);
        if (showSt && inst.stUpSeries && inst.stDownSeries) {
            let st = analysis.indicators?.supertrend;
            if ((!st || !Array.isArray(st.line)) && window.RfAiChartsEngine?.computeSupertrend) {
                st = window.RfAiChartsEngine.computeSupertrend(candles, 7, 2);
            }
            if (st && Array.isArray(st.line)) {
                const upData = [];
                const dnData = [];
                for (let i = 0; i < candles.length; i++) {
                    const v = st.line[i];
                    if (!Number.isFinite(v)) continue;
                    if (st.trend[i] === 1) {
                        upData.push({ time: candles[i].time, value: Number(v) });
                        dnData.push({ time: candles[i].time });
                    } else {
                        dnData.push({ time: candles[i].time, value: Number(v) });
                        upData.push({ time: candles[i].time });
                    }
                }
                applyLine(inst.stUpSeries, true, upData);
                applyLine(inst.stDownSeries, true, dnData);
            } else {
                applyLine(inst.stUpSeries, false, []);
                applyLine(inst.stDownSeries, false, []);
            }
        } else {
            applyLine(inst.stUpSeries, false, []);
            applyLine(inst.stDownSeries, false, []);
        }

        // Pivot / CPR / ORB price lines
        clearPriceLines(inst);
        if (masterOn && vis.pivots) {
            const piv = analysis.pivots;
            if (piv) {
                addChartPriceLine(inst, piv.P, 'rgba(251, 191, 36, 0.72)', 'Pivot P', LWC.LineStyle.Dotted);
                addChartPriceLine(inst, piv.R1, 'rgba(0, 230, 118, 0.45)', 'R1', LWC.LineStyle.SparseDotted);
                addChartPriceLine(inst, piv.S1, 'rgba(255, 82, 82, 0.45)', 'S1', LWC.LineStyle.SparseDotted);
                if (tabKey === 'index') {
                    addChartPriceLine(inst, piv.TC, 'rgba(56, 189, 248, 0.65)', 'CPR TC', LWC.LineStyle.Dashed);
                    addChartPriceLine(inst, piv.BC, 'rgba(56, 189, 248, 0.65)', 'CPR BC', LWC.LineStyle.Dashed);
                }
            }
            if (tabKey === 'nse' && analysis.orb) {
                addChartPriceLine(inst, analysis.orb.orbHigh, 'rgba(0, 200, 83, 0.78)', '15m ORB High', LWC.LineStyle.Dashed);
                addChartPriceLine(inst, analysis.orb.orbLow, 'rgba(255, 61, 0, 0.78)', '15m ORB Low', LWC.LineStyle.Dashed);
            }
        }
    }

    function syncAioIndicatorVisUi() {
        const vis = state.indicatorVis;
        const on = Boolean(vis.showLines);
        const activeCount = ['bb', 'vwap', 'ema921', 'supertrend', 'pivots'].filter(k => Boolean(vis[k])).length;

        document.querySelectorAll('[data-aio-ind-eye]').forEach(btn => {
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            btn.title = on
                ? 'ચાર્ટ પર ઇન્ડિકેટર લાઇન્સ બંધ કરો (ગણતરી ચાલુ રહેશે)'
                : 'ચાર્ટ પર ઇન્ડિકેટર લાઇન્સ (BB Upper/Mid/Lower વગેરે) બતાવો';
            btn.innerHTML = on
                ? '<i class="fa-solid fa-eye" aria-hidden="true"></i><span>Lines ON</span>'
                : '<i class="fa-solid fa-eye-slash" aria-hidden="true"></i><span>Lines OFF</span>';
        });

        document.querySelectorAll('[data-aio-ind-toggle]').forEach(btn => {
            btn.classList.toggle('active', on && activeCount > 0);
            const cnt = btn.querySelector('.aio-ind-cnt');
            if (cnt) cnt.textContent = String(activeCount);
        });

        document.querySelectorAll('.aio-ind-popover').forEach(pop => {
            const masterCb = pop.querySelector('.aio-ind-vis-master');
            if (masterCb) {
                masterCb.checked = on;
                const row = masterCb.closest('.aio-ind-vis-row');
                if (row) row.classList.toggle('is-on', on);
            }
            pop.querySelectorAll('input[data-aio-ind-key]').forEach(cb => {
                const k = cb.getAttribute('data-aio-ind-key');
                const checked = Boolean(vis[k]);
                cb.checked = checked;
                const lbl = cb.closest('.aio-ind-item');
                if (lbl) lbl.classList.toggle('is-active', checked);
            });
        });
    }

    function applyAllAioIndicatorVisibility() {
        saveAioIndicatorVis(state.indicatorVis);
        syncAioIndicatorVisUi();
        ['mcx', 'index', 'nse'].forEach(k => applyAioIndicatorVisibility(k));
    }

    function renderChartForTab(tabKey, candles, analysis) {
        const inst = ensureChartInstance(tabKey);
        if (!inst || !candles || candles.length === 0 || !analysis) return;

        state.lastRenderByTab[tabKey] = { candles, analysis };

        const w = Math.max(320, inst.container.clientWidth || 900);
        const h = Math.max(320, inst.container.clientHeight || 490);
        inst.chart.applyOptions({ width: w, height: h });

        inst.candleSeries.setData(candles.map(c => ({
            time: c.time,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close
        })));

        applyAioIndicatorVisibility(tabKey);

        inst.chart.timeScale().fitContent();
        // Focus nicely on today's intraday session so entry & outcome candles are clearly visible on the right
        if (candles.length > 48) {
            const fromIdx = Math.max(0, candles.length - 50);
            inst.chart.timeScale().setVisibleLogicalRange({ from: fromIdx, to: candles.length + 3 });
        }

        scheduleConnectorRedraw(tabKey);
    }

    // =========================================================================
    // Movable Floating Suggestion Window (Unified AI Charts .rf-ai-win-card
    // Look & Feel) + Dragging Anywhere + Dual Glowing SVG Lines
    // =========================================================================
    function formatAioResultText(status, isLocked = false) {
        const eng = getEngine();
        const s = String(status || 'RUNNING').toUpperCase();
        const locked = Boolean(isLocked || (eng && eng.isTerminalLockedStatus(s)));
        const lockTag = locked ? ' (Locked)' : '';
        if (s.includes('TGT 2')) return `Target 2 Achieved${lockTag}`;
        if (s.includes('TGT 1')) return `Target 1 Achieved${lockTag}`;
        if (s.includes('SL')) return `SL Hit${lockTag}`;
        return 'Running (Live)';
    }

    function getAioCardStatusClass(status) {
        const s = String(status || 'RUNNING').toUpperCase();
        if (s.includes('TGT')) return 'is-target-hit';
        if (s.includes('SL')) return 'is-sl-hit';
        return 'is-active';
    }

    function getAioContractTagParts(sig) {
        const isPe = sig.optType === 'PE' || sig.direction === 'SELL';
        const expMatch = String(sig.scriptName || '').match(/\b(\d{2}[A-Z]{3}\d{4}|\d{8})\b/);
        const expToken = sig.expiryToken || (expMatch ? expMatch[1] : '');
        return {
            badge: isPe ? 'ATM PUT (PE)' : 'ATM CALL (CE)',
            expToken,
            contractLabel: sig.scriptName
        };
    }

    function renderFloatingCard(tabKey, signal) {
        const card = document.getElementById(`aio-card-${tabKey}`);
        if (!card) return;
        state.activeSignalByTab[tabKey] = signal || null;

        if (!signal || state.cardHidden[tabKey]) {
            card.classList.add('hidden');
            clearSvgConnectors(tabKey);
            return;
        }

        const eng = getEngine();
        const liveSig = state.signalsById.get(signal.id) || signal;
        if (!liveSig._notifSyncedStatus || liveSig._notifSyncedStatus !== liveSig.status) {
            liveSig._notifSyncedStatus = liveSig.status;
            syncAioSignalToNotifLog(liveSig, (eng && typeof eng.isTerminalLockedStatus === 'function' && eng.isTerminalLockedStatus(liveSig.status)) ? 'STATUS' : 'NEW');
        }
        const isCallSide = liveSig.optType ? liveSig.optType === 'CE' : (liveSig.direction === 'BUY');
        const d = liveSig.decimals ?? 2;
        const minimized = Boolean(state.cardMinimized[tabKey]);
        const statusCls = getAioCardStatusClass(liveSig.status);
        const marketOpen = isModuleMarketOpen(liveSig.module, liveSig.symbolCode);

        card.className = `aio-floating-card rf-ai-win-card ${isCallSide ? 'is-buy' : 'is-sell'} ${statusCls} is-tier-strong${minimized ? ' is-minimized' : ''}`;
        const pos = state.cardPosByTab[tabKey] || { left: 18, top: 14 };
        card.style.left = `${pos.left}px`;
        card.style.top = `${pos.top}px`;

        const rEntry = Math.round(Number(liveSig.entry) || 0);
        const rTgt1 = Math.round(Number(liveSig.tgt1) || 0);
        const rTgt2 = Math.round(Number(liveSig.tgt2) || 0);
        const pts1 = Math.abs(rTgt1 - rEntry);
        const pts2 = Math.abs(rTgt2 - rEntry);
        const ptsText = pts2 > pts1 ? `${fmtNum(pts1, 0)}–${fmtNum(pts2, 0)} pts` : `${fmtNum(pts1, 0)} pts`;
        const pfx = '₹';
        const arrowSvg = isCallSide
            ? `<svg class="rf-ai-dir-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3L21 14H15.5V21H8.5V14H3L12 3Z" fill="currentColor"/></svg>`
            : `<svg class="rf-ai-dir-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21L3 10H8.5V3H15.5V10H21L12 21Z" fill="currentColor"/></svg>`;

        const { badge, expToken, contractLabel } = getAioContractTagParts(liveSig);
        const resultLabel = formatAioResultText(liveSig.status, liveSig.resultLocked);
        const shortTime = String(liveSig.timeStr || '').replace(/\s*IST$/i, '').slice(0, 5);
        const ltpLabel = marketOpen ? 'Live LTP (ATM):' : 'Live LTP (CLOSED):';

        const badgeDate = liveSig.dateStr || (liveSig.signalTimeSec ? new Date(liveSig.signalTimeSec * 1000).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');
        const expPillText = expToken ? `EXP: ${expToken}` : badgeDate;
        card.innerHTML = `
            <div class="rf-ai-win-inner" data-aio-drag-handle="${tabKey}" title="Drag anywhere to move suggestion window">
                <div class="rf-ai-win-head">
                    <span class="rf-ai-win-dir">
                        <span class="rf-ai-dir-arrow ${isCallSide ? 'is-buy' : 'is-sell'}" data-arrow-dir="${isCallSide ? 'up' : 'down'}" aria-hidden="true">${arrowSvg}</span>
                        <span class="rf-ai-win-title">${escapeHtml(liveSig.actionLabel)}</span>
                    </span>
                    <span class="rf-ai-win-head-meta">
                        <span class="rf-ai-win-time" title="Signal Time (IST)">${escapeHtml(shortTime)}</span>
                        <span class="rf-ai-win-status" title="AI Possibility (%)">${liveSig.possibilityPct}%</span>
                        <button type="button" class="aio-win-ctrl-btn" data-aio-min="${tabKey}" aria-label="${minimized ? 'Expand' : 'Minimize'} signal window" title="${minimized ? 'Expand' : 'Minimize'}">${minimized ? '+' : '−'}</button>
                        <button type="button" class="aio-win-ctrl-btn" data-aio-close="${tabKey}" aria-label="Close signal window" title="Close">×</button>
                    </span>
                </div>
                <div class="rf-ai-win-optbar">
                    <span class="rf-ai-opt-tag ${isCallSide ? 'is-ce' : 'is-pe'}">${escapeHtml(badge)}${expPillText ? `<em class="rf-ai-opt-exp" id="aio-card-exp-${tabKey}" title="Target Expiry &amp; Signal Date">${escapeHtml(expPillText)}</em>` : ''}</span>
                    <strong class="rf-ai-opt-contract" id="aio-card-contract-${tabKey}">${escapeHtml(contractLabel)}</strong>
                </div>
                <div class="rf-ai-win-sec is-entry-sec rf-ai-win-pair-flex">
                    <div class="rf-ai-win-row is-entry"><span>ATM Entry:</span><strong>${pfx}${fmtEntry010(liveSig.entry, d)}</strong></div>
                    <div class="rf-ai-win-row is-pts"><span>Points Targeted:</span><strong>${escapeHtml(ptsText)}</strong></div>
                </div>
                <div class="rf-ai-win-sec is-ltp-sec">
                    <div class="rf-ai-win-row is-aio-ltp-row">
                        <span>${ltpLabel}</span>
                        <strong class="aio-win-ltp-val${marketOpen ? '' : ' is-closed'}" id="aio-card-ltp-${tabKey}">${pfx}${fmtRounded(liveSig.liveLtp)}</strong>
                    </div>
                </div>
                <div class="rf-ai-win-sec rf-ai-win-tgt-sl-grid">
                    <div class="rf-ai-win-col is-tgt-col">
                        <div class="rf-ai-win-row is-target"><span>Target 1:</span><strong>${pfx}${fmtRounded(liveSig.tgt1)}</strong></div>
                        <div class="rf-ai-win-row is-target"><span>Target 2:</span><strong>${pfx}${fmtRounded(liveSig.tgt2)}</strong></div>
                    </div>
                    <div class="rf-ai-win-col is-sl-col">
                        <div class="rf-ai-win-row is-sl"><span>Stop Loss:</span><strong>${pfx}${fmtSlInt(liveSig.sl ?? liveSig.sl1 ?? liveSig.sl2)}</strong></div>
                    </div>
                </div>
                <div class="rf-ai-win-sec is-result-sec">
                    <div class="rf-ai-win-row is-result"><span>Result:</span><strong class="rf-ai-win-res-val" id="aio-card-status-${tabKey}">${escapeHtml(resultLabel)}</strong></div>
                </div>
            </div>
        `;

        // Bind minimize & close buttons
        const minBtn = card.querySelector(`[data-aio-min="${tabKey}"]`);
        if (minBtn) {
            minBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                state.cardMinimized[tabKey] = !state.cardMinimized[tabKey];
                renderFloatingCard(tabKey, liveSig);
            });
        }
        const closeBtn = card.querySelector(`[data-aio-close="${tabKey}"]`);
        if (closeBtn) {
            closeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                state.cardHidden[tabKey] = true;
                card.classList.add('hidden');
                clearSvgConnectors(tabKey);
            });
        }

        // Bind pointer drag anywhere on the card (mouse & touch), matching AI Charts
        const handle = card.querySelector(`[data-aio-drag-handle="${tabKey}"]`);
        if (handle) {
            handle.addEventListener('pointerdown', (e) => {
                if (e.target.closest('button, select, input')) return;
                const stage = document.getElementById(`aio-stage-${tabKey}`);
                if (!stage) return;
                e.preventDefault();
                card.classList.add('is-dragging');
                try { handle.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
                state.dragState = {
                    tabKey,
                    pointerId: e.pointerId,
                    startX: e.clientX,
                    startY: e.clientY,
                    origLeft: state.cardPosByTab[tabKey]?.left ?? 18,
                    origTop: state.cardPosByTab[tabKey]?.top ?? 14,
                    stageW: stage.clientWidth,
                    stageH: stage.clientHeight,
                    cardW: card.offsetWidth,
                    cardH: card.offsetHeight
                };
            });
        }

        scheduleConnectorRedraw(tabKey);
    }

    function bindGlobalDragListeners() {
        window.addEventListener('pointermove', (e) => {
            const ds = state.dragState;
            if (!ds) return;
            const card = document.getElementById(`aio-card-${ds.tabKey}`);
            const stage = document.getElementById(`aio-stage-${ds.tabKey}`);
            if (!card) return;
            const dx = e.clientX - ds.startX;
            const dy = e.clientY - ds.startY;
            const liveStageW = stage ? stage.clientWidth : ds.stageW;
            const liveStageH = stage ? stage.clientHeight : ds.stageH;
            const liveCardW = card.offsetWidth || ds.cardW;
            const liveCardH = card.offsetHeight || ds.cardH;
            const maxLeft = Math.max(6, liveStageW - liveCardW - 6);
            const maxTop = Math.max(6, liveStageH - liveCardH - 6);
            const nextLeft = Math.max(6, Math.min(maxLeft, Math.round(ds.origLeft + dx)));
            const nextTop = Math.max(6, Math.min(maxTop, Math.round(ds.origTop + dy)));
            state.cardPosByTab[ds.tabKey] = { left: nextLeft, top: nextTop };
            card.style.left = `${nextLeft}px`;
            card.style.top = `${nextTop}px`;
            drawSvgConnectors(ds.tabKey);
        });

        const endDrag = () => {
            const ds = state.dragState;
            if (!ds) return;
            const card = document.getElementById(`aio-card-${ds.tabKey}`);
            if (card) card.classList.remove('is-dragging');
            scheduleConnectorRedraw(ds.tabKey);
            state.dragState = null;
        };
        window.addEventListener('pointerup', endDrag);
        window.addEventListener('pointercancel', endDrag);
    }

    function clearSvgConnectors(tabKey) {
        const svg = document.getElementById(`aio-svg-${tabKey}`);
        if (svg) svg.innerHTML = '';
    }

    function scheduleConnectorRedraw(tabKey) {
        if (state.rafByTab[tabKey]) return;
        state.rafByTab[tabKey] = window.requestAnimationFrame(() => {
            state.rafByTab[tabKey] = 0;
            drawSvgConnectors(tabKey);
        });
    }

    function getActiveCandlesForTab(tabKey) {
        if (tabKey === 'mcx') return state.candlesByKey[`MCX:${state.mcxSym}`] || [];
        if (tabKey === 'index') return state.candlesByKey[`INDEX:${state.indexSym}`] || [];
        if (tabKey === 'nse') return state.candlesByKey[`NSE:${state.nseSym}`] || [];
        return [];
    }

    function findNearestCandle(candles, targetTime) {
        if (!candles.length) return null;
        const t = Number(targetTime);
        if (!Number.isFinite(t)) return candles[candles.length - 1];
        let best = candles[candles.length - 1];
        let bestDiff = Infinity;
        for (let i = 0; i < candles.length; i++) {
            const diff = Math.abs(candles[i].time - t);
            if (diff < bestDiff) {
                bestDiff = diff;
                best = candles[i];
            }
        }
        return best;
    }

    function drawSvgConnectors(tabKey) {
        const svg = document.getElementById(`aio-svg-${tabKey}`);
        const stage = document.getElementById(`aio-stage-${tabKey}`);
        const card = document.getElementById(`aio-card-${tabKey}`);
        const inst = state.charts[tabKey];
        const eng = getEngine();
        const rawSig = state.activeSignalByTab[tabKey];

        if (!svg || !stage || !card || !inst || !eng || !rawSig || card.classList.contains('hidden')) {
            if (svg) svg.innerHTML = '';
            return;
        }
        if (!stage.offsetParent) return;

        const sig = state.signalsById.get(rawSig.id) || rawSig;
        const candles = getActiveCandlesForTab(tabKey);
        if (!candles.length) return;

        const stageRect = stage.getBoundingClientRect();
        const cardRectRaw = card.getBoundingClientRect();
        const cardRect = {
            left: cardRectRaw.left - stageRect.left,
            top: cardRectRaw.top - stageRect.top,
            right: cardRectRaw.right - stageRect.left,
            bottom: cardRectRaw.bottom - stageRect.top,
            width: cardRectRaw.width,
            height: cardRectRaw.height
        };

        const stageW = stageRect.width;
        const stageH = stageRect.height;
        const plotMaxX = Math.max(80, stageW - 86); // Keep markers strictly inside candlestick plot area, left of price axis
        svg.setAttribute('viewBox', `0 0 ${Math.round(stageW)} ${Math.round(stageH)}`);

        const ts = inst.chart.timeScale();
        const cs = inst.candleSeries;

        // 1) LINE 1 (ORIGIN): Cyan/Blue (#00B0FF) -> Exact Entry Candle center
        const originBar = findNearestCandle(candles, sig.candleTime);
        const rawSpotEntry = Number(sig.spotEntry);
        const originPrice = (originBar && Number.isFinite(rawSpotEntry) && rawSpotEntry >= originBar.low * 0.96 && rawSpotEntry <= originBar.high * 1.04)
            ? rawSpotEntry
            : Number(originBar?.close ?? rawSpotEntry ?? sig.entry);
        let originX = originBar ? ts.timeToCoordinate(originBar.time) : null;
        let originY = originBar ? cs.priceToCoordinate(originPrice) : null;
        const originVisible = originBar !== null && originX !== null && Number.isFinite(originX) && originX >= 0 && originX <= plotMaxX && originY !== null && Number.isFinite(originY);
        if (originVisible) {
            originX = Math.max(8, Math.min(plotMaxX, originX));
            originY = Math.max(14, Math.min(stageH - 22, originY));
        }

        // 2) LINE 2 (OUTCOME): Running -> Live Candle (dashed cyan); TGT HIT -> Solid Green; SL HIT -> Solid Red
        const lastBar = candles[candles.length - 1];
        const statusStr = String(sig.status || 'RUNNING').toUpperCase();
        const isTgt = statusStr.includes('TGT') || statusStr.includes('TARGET');
        const isSl = statusStr.includes('SL');
        const isCallSig = sig.optType ? sig.optType === 'CE' : (sig.direction === 'BUY');

        let outcomeBar = (isTgt || isSl) && sig.outcomeCandleTime
            ? findNearestCandle(candles, sig.outcomeCandleTime)
            : null;
        if (outcomeBar && originBar && outcomeBar.time < originBar.time) {
            outcomeBar = null;
        }
        if ((isTgt || isSl) && !outcomeBar && candles.length > 0) {
            // Chronologically locate the EXACT FIRST candle after signal creation where Target or SL triggered
            const originIdx = originBar ? candles.findIndex(c => c.time >= originBar.time) : candles.findIndex(c => c.time >= (sig.candleTime || 0));
            const startIdx = originIdx >= 0 ? originIdx + 1 : 0;
            const originClose = Number(originBar?.close ?? sig.spotEntry ?? 0);
            const entryPrem = Number(sig.entry);
            const tgtTargetVal = statusStr.includes('2') && Number.isFinite(Number(sig.tgt2)) ? Number(sig.tgt2) : Number(sig.tgt1);
            const slTargetVal = Number(sig.sl ?? sig.sl1 ?? sig.sl2);
            const deltaApprox = 0.52;
            let matchedBar = null;
            for (let i = startIdx; i < candles.length; i++) {
                const b = candles[i];
                if (!b) continue;
                if (sig.isOptionPremium && Number.isFinite(entryPrem) && originClose > 0) {
                    const favSpotMove = isCallSig ? (b.high - originClose) : (originClose - b.low);
                    const advSpotMove = isCallSig ? (b.low - originClose) : (originClose - b.high);
                    const estHighPrem = entryPrem + favSpotMove * deltaApprox;
                    const estLowPrem = entryPrem + advSpotMove * deltaApprox;
                    if (isTgt && Number.isFinite(tgtTargetVal) && estHighPrem >= tgtTargetVal) {
                        matchedBar = b;
                        break;
                    }
                    if (isSl && Number.isFinite(slTargetVal) && estLowPrem <= slTargetVal) {
                        matchedBar = b;
                        break;
                    }
                } else {
                    if (isTgt && Number.isFinite(tgtTargetVal) && ((isCallSig && b.high >= tgtTargetVal) || (!isCallSig && b.low <= tgtTargetVal))) {
                        matchedBar = b;
                        break;
                    }
                    if (isSl && Number.isFinite(slTargetVal) && ((isCallSig && b.low <= slTargetVal) || (!isCallSig && b.high >= slTargetVal))) {
                        matchedBar = b;
                        break;
                    }
                }
            }
            if (!matchedBar) {
                let bestBar = lastBar;
                let bestExcursion = -Infinity;
                for (let i = startIdx; i < candles.length; i++) {
                    const b = candles[i];
                    const move = isTgt
                        ? (isCallSig ? (b.high - originClose) : (originClose - b.low))
                        : (isCallSig ? (originClose - b.low) : (b.high - originClose));
                    if (move > bestExcursion) {
                        bestExcursion = move;
                        bestBar = b;
                    }
                }
                matchedBar = bestBar || lastBar;
            }
            outcomeBar = matchedBar;
        }
        if (!outcomeBar) outcomeBar = lastBar;

        const rawOutcomePrice = Number(sig.outcomePrice);
        const outcomePriceInCandle = outcomeBar && !sig.isOptionPremium && Number.isFinite(rawOutcomePrice)
            && rawOutcomePrice >= outcomeBar.low * 0.98 && rawOutcomePrice <= outcomeBar.high * 1.02;
        const targetPrice = outcomePriceInCandle
            ? rawOutcomePrice
            : (isTgt
                ? (isCallSig ? Number(outcomeBar.high) : Number(outcomeBar.low))
                : (isSl
                    ? (isCallSig ? Number(outcomeBar.low) : Number(outcomeBar.high))
                    : Number(outcomeBar.close)));

        let outX = outcomeBar ? ts.timeToCoordinate(outcomeBar.time) : null;
        let outY = outcomeBar ? cs.priceToCoordinate(targetPrice) : null;
        const outcomeVisible = outcomeBar !== null && outX !== null && Number.isFinite(outX) && outX >= 0 && outX <= plotMaxX && outY !== null && Number.isFinite(outY);
        if (outcomeVisible) {
            outX = Math.max(8, Math.min(plotMaxX, outX));
            outY = Math.max(14, Math.min(stageH - 22, outY));
        }

        const outLineClass = isTgt ? 'aio-line-outcome-tgt' : (isSl ? 'aio-line-outcome-sl' : 'aio-line-outcome-active');
        const outColor = isTgt ? '#00E676' : (isSl ? '#FF1744' : '#00B0FF');
        const outTagText = isTgt ? 'TGT HIT' : (isSl ? 'SL HIT' : 'LIVE LTP');

        let markup = '';
        if (originVisible) {
            const a1 = eng.computeNearestCardAnchor(cardRect, originX, originY);
            const cp1x = (a1.x + originX) / 2;
            const d1 = `M ${a1.x.toFixed(1)} ${a1.y.toFixed(1)} C ${cp1x.toFixed(1)} ${a1.y.toFixed(1)}, ${cp1x.toFixed(1)} ${originY.toFixed(1)}, ${originX.toFixed(1)} ${originY.toFixed(1)}`;
            markup += `
                <path class="aio-line-origin" data-connector="origin" d="${d1}" />
                <circle cx="${a1.x.toFixed(1)}" cy="${a1.y.toFixed(1)}" r="3.5" fill="#00B0FF" />
                <circle class="aio-svg-pulse" cx="${originX.toFixed(1)}" cy="${originY.toFixed(1)}" r="7" fill="none" stroke="#00B0FF" stroke-width="1.6" />
                <circle cx="${originX.toFixed(1)}" cy="${originY.toFixed(1)}" r="4.5" fill="#00B0FF" stroke="#0B0E14" stroke-width="1.5" />
                <g transform="translate(${Math.max(8, originX - 24).toFixed(1)}, ${Math.min(stageH - 22, originY + 11).toFixed(1)})">
                    <rect width="48" height="17" rx="3" fill="#0D1726" stroke="#00B0FF" stroke-width="1" />
                    <text x="24" y="12" fill="#40C4FF" font-size="9.5" font-weight="800" font-family="JetBrains Mono, monospace" text-anchor="middle">ENTRY</text>
                </g>
            `;
        }

        if (outcomeVisible) {
            const a2 = eng.computeNearestCardAnchor(cardRect, outX, outY);
            const cp2x = (a2.x + outX) / 2;
            const d2 = `M ${a2.x.toFixed(1)} ${a2.y.toFixed(1)} C ${cp2x.toFixed(1)} ${a2.y.toFixed(1)}, ${cp2x.toFixed(1)} ${outY.toFixed(1)}, ${outX.toFixed(1)} ${outY.toFixed(1)}`;
            const tagW = isTgt || isSl ? 58 : 62;
            const tagX = (outX + 10 + tagW <= plotMaxX + 12) ? (outX + 10) : Math.max(8, outX - tagW - 10);
            const tagY = Math.max(12, outY - 11);
            markup += `
                <path class="${outLineClass}" data-connector="outcome" d="${d2}" />
                <circle cx="${a2.x.toFixed(1)}" cy="${a2.y.toFixed(1)}" r="3.5" fill="${outColor}" />
                <circle class="aio-svg-pulse" cx="${outX.toFixed(1)}" cy="${outY.toFixed(1)}" r="7.5" fill="none" stroke="${outColor}" stroke-width="1.7" />
                <circle cx="${outX.toFixed(1)}" cy="${outY.toFixed(1)}" r="4.8" fill="${outColor}" stroke="#0B0E14" stroke-width="1.5" />
                <g transform="translate(${tagX.toFixed(1)}, ${tagY.toFixed(1)})">
                    <rect width="${tagW}" height="18" rx="3" fill="#0D141F" stroke="${outColor}" stroke-width="1.1" />
                    <text x="${(tagW / 2).toFixed(1)}" y="12.5" fill="${outColor}" font-size="9.5" font-weight="800" font-family="JetBrains Mono, monospace" text-anchor="middle">${outTagText}</text>
                </g>
            `;
        }

        svg.innerHTML = markup;
    }

    // =========================================================================
    // Tab Renderers (Tab 1 MCX, Tab 2 Index CE-PE, Tab 3 NSE, Tab 4 Master Log)
    // =========================================================================
    function applySessionBadge(elId, badge) {
        const el = document.getElementById(elId);
        if (!el || !badge) return;
        el.textContent = badge.text;
        el.className = `aio-session-tag${badge.tier === 'prime' ? ' is-prime' : (badge.tier === 'warn' ? ' is-warn' : (badge.tier === 'danger' ? ' is-danger' : ''))}`;
    }

    function renderPivotsStrip(elId, pivots, decimals = 2, extraHtml = '') {
        const el = document.getElementById(elId);
        if (!el || !pivots) return;
        el.innerHTML = `
            <span>P: <strong>${fmtNum(pivots.P, decimals)}</strong></span>
            <span>R1: <strong class="aio-txt-green">${fmtNum(pivots.R1, decimals)}</strong></span>
            <span>R2: <strong class="aio-txt-green">${fmtNum(pivots.R2, decimals)}</strong></span>
            <span>R3: <strong class="aio-txt-green">${fmtNum(pivots.R3, decimals)}</strong></span>
            <span>S1: <strong class="aio-txt-red">${fmtNum(pivots.S1, decimals)}</strong></span>
            <span>S2: <strong class="aio-txt-red">${fmtNum(pivots.S2, decimals)}</strong></span>
            <span>S3: <strong class="aio-txt-red">${fmtNum(pivots.S3, decimals)}</strong></span>
            ${extraHtml}
        `;
    }

    async function renderMcxTab(forceFetch = false) {
        const res = await loadMcxInstrument(state.mcxSym, forceFetch);
        if (!res) return;
        const { candles, analysis } = res;
        const lat = analysis.latest;

        applySessionBadge('aio-mcx-session-badge', analysis.session);
        const spotEl = document.getElementById('aio-mcx-spot-readout');
        if (spotEl && lat) spotEl.textContent = `${analysis.contractName} · ₹${fmtNum(lat.close, 0)}`;

        const vwapEl = document.getElementById('aio-mcx-m-vwap');
        const emaEl = document.getElementById('aio-mcx-m-ema');
        const stEl = document.getElementById('aio-mcx-m-st');
        const pivEl = document.getElementById('aio-mcx-m-pivot');
        const atrEl = document.getElementById('aio-mcx-m-atr');
        const aiEl = document.getElementById('aio-mcx-m-ai');

        if (lat) {
            if (vwapEl) {
                vwapEl.textContent = `VWAP: ₹${fmtNum(lat.vwap, 0)}`;
                vwapEl.className = `aio-ind-metric ${lat.close > lat.vwap ? 'is-bull' : 'is-bear'}`;
            }
            if (emaEl) {
                emaEl.textContent = `EMA 9/21: ${fmtNum(lat.ema9, 0)} / ${fmtNum(lat.ema21, 0)}`;
                emaEl.className = `aio-ind-metric ${lat.ema9 > lat.ema21 ? 'is-bull' : 'is-bear'}`;
            }
            if (stEl) {
                stEl.textContent = `SuperTrend (7,2): ${lat.supertrendTrend === 1 ? 'GREEN' : 'RED'} (${fmtNum(lat.supertrendLine, 0)})`;
                stEl.className = `aio-ind-metric ${lat.supertrendTrend === 1 ? 'is-bull' : 'is-bear'}`;
            }
            if (pivEl && analysis.pivots) {
                pivEl.textContent = `Pivot P: ₹${fmtNum(analysis.pivots.P, 0)}`;
                pivEl.className = `aio-ind-metric ${lat.close > analysis.pivots.P ? 'is-bull' : 'is-bear'}`;
            }
            if (atrEl) {
                atrEl.textContent = `ATR(14): ${fmtNum(lat.atr14, 1)} (${analysis.symbolCode})`;
            }
            if (aiEl) {
                const rsiTxt = Number.isFinite(lat.rsi14) ? lat.rsi14.toFixed(0) : '--';
                const chopTxt = Number.isFinite(lat.chop14) ? lat.chop14.toFixed(0) : '--';
                const htfTxt = lat.htf15Trend === 1 ? '15m BULL' : (lat.htf15Trend === -1 ? '15m BEAR' : '15m NEUT');
                const trendClear = Number.isFinite(lat.chop14) && lat.chop14 <= 56;
                aiEl.textContent = `AI: RSI ${rsiTxt} · CHOP ${chopTxt} · ${htfTxt}`;
                aiEl.className = `aio-ind-metric ${trendClear ? (lat.htf15Trend === -1 ? 'is-bear' : 'is-bull') : ''}`;
            }
        }

        renderPivotsStrip('aio-mcx-pivots-strip', analysis.pivots, 0);
        renderChartForTab('mcx', candles, analysis);
        const primarySig = analysis.signals[analysis.signals.length - 1] || null;
        renderFloatingCard('mcx', primarySig);
    }

    async function renderIndexTab(forceFetch = false) {
        const res = await loadIndexInstrument(state.indexSym, forceFetch);
        if (!res) return;
        const { candles, analysis } = res;
        const lat = analysis.latest;
        const piv = analysis.pivots;
        const primarySig = analysis.signals[analysis.signals.length - 1] || null;

        applySessionBadge('aio-index-session-badge', analysis.session);
        const cprBadge = document.getElementById('aio-index-cpr-type');
        if (cprBadge && piv) {
            cprBadge.textContent = `CPR: ${piv.cprType} (${piv.cprWidthPct}%)`;
        }
        const spotEl = document.getElementById('aio-index-spot-readout');
        if (spotEl && lat) {
            spotEl.textContent = `${analysis.symbolCode} SPOT · ${fmtNum(lat.close, 2)}`;
        }

        const cprEl = document.getElementById('aio-idx-m-cpr');
        const vwapEl = document.getElementById('aio-idx-m-vwap');
        const emaEl = document.getElementById('aio-idx-m-ema');
        const adxEl = document.getElementById('aio-idx-m-adx');
        const aiEl = document.getElementById('aio-idx-m-ai');
        const atmEl = document.getElementById('aio-idx-m-atm');

        if (cprEl && piv) {
            cprEl.textContent = `TC/P/BC: ${fmtNum(piv.TC, 1)} / ${fmtNum(piv.P, 1)} / ${fmtNum(piv.BC, 1)}`;
        }
        if (lat) {
            if (vwapEl) {
                vwapEl.textContent = `VWAP: ${fmtNum(lat.vwap, 2)}`;
                vwapEl.className = `aio-ind-metric ${lat.close > lat.vwap ? 'is-bull' : 'is-bear'}`;
            }
            if (emaEl) {
                emaEl.textContent = `EMA 9/21: ${fmtNum(lat.ema9, 1)} / ${fmtNum(lat.ema21, 1)}`;
                emaEl.className = `aio-ind-metric ${lat.ema9 > lat.ema21 ? 'is-bull' : 'is-bear'}`;
            }
            if (adxEl) {
                const adxNum = Number(lat.adx14) || 0;
                adxEl.textContent = `ADX(14): ${adxNum.toFixed(1)} ${adxNum > 20 ? '(TRENDING)' : '(FLAT)'}`;
                adxEl.className = `aio-ind-metric ${adxNum > 20 ? 'is-bull' : 'is-bear'}`;
            }
            if (aiEl) {
                const rsiTxt = Number.isFinite(lat.rsi14) ? lat.rsi14.toFixed(0) : '--';
                const chopTxt = Number.isFinite(lat.chop14) ? lat.chop14.toFixed(0) : '--';
                const htfTxt = lat.htf15Trend === 1 ? '15m BULL' : (lat.htf15Trend === -1 ? '15m BEAR' : '15m NEUT');
                const trendClear = Number.isFinite(lat.chop14) && lat.chop14 <= 56;
                aiEl.textContent = `AI: RSI ${rsiTxt} · CHOP ${chopTxt} · ${htfTxt}`;
                aiEl.className = `aio-ind-metric ${trendClear ? (lat.htf15Trend === -1 ? 'is-bear' : 'is-bull') : ''}`;
            }
        }
        if (atmEl) {
            atmEl.textContent = primarySig ? `ATM Contract: ${primarySig.scriptName}` : 'ATM Contract: Waiting 100% AI Confluence';
            atmEl.className = `aio-ind-metric ${primarySig?.optType === 'CE' ? 'is-bull' : (primarySig?.optType === 'PE' ? 'is-bear' : '')}`;
        }

        renderPivotsStrip(
            'aio-index-pivots-strip',
            piv,
            2,
            piv ? `<span>TC: <strong>${fmtNum(piv.TC, 2)}</strong></span><span>BC: <strong>${fmtNum(piv.BC, 2)}</strong></span>` : ''
        );
        renderChartForTab('index', candles, analysis);
        renderFloatingCard('index', primarySig);
    }

    function renderNseScreenerTable() {
        const tbody = document.getElementById('aio-nse-screener-tbody');
        const countEl = document.getElementById('aio-nse-count-label');
        if (!tbody) return;

        const q = state.nseSearch.trim().toUpperCase();
        const rows = [];
        let sessionRef = null;
        for (const baseMeta of NSE_UNIVERSE) {
            const loaded = getLoadedNseStock(baseMeta.symbol);
            if (!loaded) continue;
            const { analysis, meta } = loaded;
            if (!sessionRef && analysis.session) sessionRef = analysis.session;
            if (q && !meta.symbol.includes(q)) continue;
            if (state.nsePassedOnly && !analysis.preScreen.passed) continue;
            rows.push({ meta, analysis });
        }

        if (sessionRef) applySessionBadge('aio-nse-session-badge', sessionRef);
        if (countEl) countEl.textContent = `${rows.length} / ${NSE_UNIVERSE.length} stocks`;

        if (rows.length === 0) {
            const msg = state.nseLoading
                ? 'Loading live 5-minute NSE candles from exchange…'
                : 'No NSE stocks match current filter.';
            tbody.innerHTML = `<tr><td colspan="11" class="aio-empty-row">${msg}</td></tr>`;
            return;
        }

        tbody.innerHTML = rows.map(({ meta, analysis }) => {
            const ps = analysis.preScreen;
            const lat = analysis.latest;
            const sig = analysis.signals[analysis.signals.length - 1];
            const liveSig = sig ? (state.signalsById.get(sig.id) || sig) : null;
            const spotVal = lat?.close ?? meta.price;
            const rvolVal = Number(lat?.rvol || 1).toFixed(2);
            const selected = meta.symbol === state.nseSym;

            let guardHtml = '';
            let optCellHtml = '<span style="color:#64748B;">—</span>';
            let entryHtml = '<span style="color:#64748B;">—</span>';
            let tgtHtml = '<span style="color:#64748B;">—</span>';
            let slHtml = '<span style="color:#64748B;">—</span>';

            if (liveSig) {
                const isCe = liveSig.optType ? liveSig.optType === 'CE' : liveSig.direction === 'BUY';
                const arrow = isCe
                    ? '<span class="aio-txt-green" aria-hidden="true">▲</span>'
                    : '<span class="aio-txt-red" aria-hidden="true">▼</span>';
                optCellHtml = `<span class="aio-nse-opt-cell">${arrow} ${escapeHtml(liveSig.scriptName)}</span>`;
                entryHtml = `<strong>₹${fmtEntry010(liveSig.entry, liveSig.decimals ?? 2)}</strong>`;
                tgtHtml = `<span class="aio-txt-green">₹${fmtRounded(liveSig.tgt1)} / ₹${fmtRounded(liveSig.tgt2)}</span>`;
                slHtml = `<span class="aio-txt-red">₹${fmtSlInt(liveSig.sl ?? liveSig.sl1 ?? liveSig.sl2)}</span>`;
            }

            if (!ps.passCircuit) {
                guardHtml = `<span class="aio-guard-warn">CIRCUIT ${ps.circuitBandPct}% BLOCK</span>`;
            } else if (!ps.passed) {
                guardHtml = `<span class="aio-guard-warn">${escapeHtml(ps.reasons[0] || 'FILTERED')}</span>`;
            } else if (liveSig) {
                const isCe = liveSig.optType ? liveSig.optType === 'CE' : liveSig.direction === 'BUY';
                guardHtml = `<span class="aio-status-badge ${isCe ? 'is-tgt' : 'is-sl'}">${isCe ? 'BUY CE' : 'BUY PE'} · ${liveSig.possibilityPct}%</span>`;
            } else {
                guardHtml = `<span class="aio-guard-ok">PASSED (${ps.minCircuitDistPct}% safe)</span>`;
            }

            const nseLot = window.RfOptionLotSize?.resolve?.(meta.symbol) || eng?.resolveOptionLotSize?.(meta.symbol) || 0;
            const nseLabel = nseLot > 0 ? `${meta.symbol} (Lot = ${nseLot})` : meta.symbol;
            return `
                <tr class="${selected ? 'is-selected' : ''}${!ps.passed ? ' is-flagged' : ''}" data-aio-nse-row="${escapeHtml(meta.symbol)}">
                    <td><strong>${escapeHtml(nseLabel)}</strong></td>
                    <td>${optCellHtml}</td>
                    <td>₹${fmtNum(spotVal, 2)}</td>
                    <td>${fmtVol(meta.dailyVolume)}</td>
                    <td>${Number(meta.atr14Pct).toFixed(2)}%</td>
                    <td>${rvolVal}x</td>
                    <td>${entryHtml}</td>
                    <td>${tgtHtml}</td>
                    <td>${slHtml}</td>
                    <td>${guardHtml}</td>
                    <td>
                        <button type="button" class="aio-open-chart-btn" data-aio-nse-open="${escapeHtml(meta.symbol)}" aria-label="Open ${escapeHtml(meta.symbol)} Fullscreen Chart">
                            <i class="fa-solid fa-expand" aria-hidden="true"></i>
                            <span>Chart</span>
                        </button>
                    </td>
                </tr>
            `;
        }).join('');

        tbody.querySelectorAll('tr[data-aio-nse-row]').forEach(tr => {
            tr.addEventListener('click', () => {
                const sym = tr.getAttribute('data-aio-nse-row');
                if (!sym) return;
                openNseFullscreenChart(sym);
            });
        });
    }

    async function renderNseFullscreenChartContent(forceRebuild = false) {
        const loaded = await loadNseStock(state.nseSym, forceRebuild);
        if (!loaded) return;
        const { candles, analysis } = loaded;
        const lat = analysis.latest;
        const primarySig = analysis.signals[analysis.signals.length - 1] || null;
        refreshNseOptionChainForSymbol(state.nseSym);

        const symEl = document.getElementById('aio-nse-fs-symbol');
        if (symEl) symEl.textContent = analysis.symbolCode;
        applySessionBadge('aio-nse-session-badge', analysis.session);
        applySessionBadge('aio-nse-fs-session-badge', analysis.session);
        const spotEl = document.getElementById('aio-nse-spot-readout');
        if (spotEl && lat) {
            spotEl.textContent = `${analysis.symbolCode} SPOT · ₹${fmtNum(lat.close, 2)}`;
        }

        const rvolEl = document.getElementById('aio-nse-m-rvol');
        const orbEl = document.getElementById('aio-nse-m-orb');
        const vwapEl = document.getElementById('aio-nse-m-vwap');
        const aiEl = document.getElementById('aio-nse-m-ai');
        if (rvolEl && lat) {
            const rv = Number(lat.rvol || 0);
            rvolEl.textContent = `RVOL: ${rv.toFixed(2)}x`;
            rvolEl.className = `aio-ind-metric ${rv >= 2.0 ? 'is-bull' : ''}`;
        }
        if (orbEl && analysis.orb) {
            orbEl.textContent = `15m ORB: ₹${fmtNum(analysis.orb.orbLow, 2)} – ₹${fmtNum(analysis.orb.orbHigh, 2)}`;
        }
        if (vwapEl && lat) {
            vwapEl.textContent = `VWAP: ₹${fmtNum(lat.vwap, 2)}`;
            vwapEl.className = `aio-ind-metric ${lat.close > lat.vwap ? 'is-bull' : 'is-bear'}`;
        }
        if (aiEl && lat) {
            const rsiTxt = Number.isFinite(lat.rsi14) ? lat.rsi14.toFixed(0) : '--';
            const chopTxt = Number.isFinite(lat.chop14) ? lat.chop14.toFixed(0) : '--';
            const adxTxt = Number.isFinite(lat.adx14) ? lat.adx14.toFixed(0) : '--';
            aiEl.textContent = `AI: ADX ${adxTxt} · RSI ${rsiTxt} · CHOP ${chopTxt}`;
            aiEl.className = `aio-ind-metric ${(Number(lat.adx14) >= 20 && Number(lat.chop14) <= 56) ? 'is-bull' : ''}`;
        }

        renderPivotsStrip(
            'aio-nse-pivots-strip',
            analysis.pivots,
            2,
            analysis.orb ? `<span>ORB H: <strong class="aio-txt-green">${fmtNum(analysis.orb.orbHigh, 2)}</strong></span><span>ORB L: <strong class="aio-txt-red">${fmtNum(analysis.orb.orbLow, 2)}</strong></span>` : ''
        );
        renderChartForTab('nse', candles, analysis);
        renderFloatingCard('nse', primarySig);
    }

    function openNseFullscreenChart(sym) {
        if (sym) state.nseSym = sym;
        state.nseModalOpen = true;
        state.cardHidden.nse = false;

        const modal = document.getElementById('aio-nse-chart-modal');
        if (modal) modal.classList.remove('hidden');
        renderNseScreenerTable();

        // Render after modal layout settles so LightweightCharts gets exact fullscreen dimensions
        window.requestAnimationFrame(async () => {
            await renderNseFullscreenChartContent(false);
            window.requestAnimationFrame(() => {
                const inst = state.charts.nse;
                if (inst && inst.container) {
                    const w = Math.max(320, inst.container.clientWidth);
                    const h = Math.max(320, inst.container.clientHeight);
                    inst.chart.applyOptions({ width: w, height: h });
                    scheduleConnectorRedraw('nse');
                }
            });
        });
    }

    function closeNseFullscreenChart(opts = {}) {
        const wasOpen = Boolean(state.nseModalOpen);
        state.nseModalOpen = false;
        const modal = document.getElementById('aio-nse-chart-modal');
        if (modal) modal.classList.add('hidden');
        const hud = document.getElementById('aio-ohlc-hud-nse');
        if (hud) hud.classList.add('hidden');
        renderNseScreenerTable();
        if (wasOpen && !opts.skipReturn && window.__aioReturnToNotificationOnExit) {
            window.__aioReturnToNotificationOnExit = false;
            const notifTab = document.getElementById('tab-notification-msg');
            if (notifTab) notifTab.click();
        }
    }

    async function renderNseTab(forceRebuild = false) {
        if (forceRebuild) {
            state.nseLoading = true;
            renderNseScreenerTable();
            await Promise.allSettled(NSE_UNIVERSE.map(meta => loadNseStock(meta.symbol, true)));
            state.nseLoading = false;
        }
        renderNseScreenerTable();
        if (state.nseModalOpen) {
            await renderNseFullscreenChartContent(false);
        }
    }

    // =========================================================================
    // Tab 4: Master Signal Log (Exact 13 Columns, Pinning, Filtering, CSV)
    // =========================================================================
    function updateTabCounts() {
        const all = state.masterSignals;
        const pinCnt = all.filter(s => state.pinnedIds.has(s.id)).length;
        const mcxCnt = all.filter(s => s.module === 'MCX').length;
        const idxCnt = all.filter(s => s.module === 'INDEX').length;
        const nseCnt = all.filter(s => s.module === 'NSE').length;

        const setTxt = (id, v) => {
            const el = document.getElementById(id);
            if (el) el.textContent = String(v);
        };
        setTxt('aio-log-tab-count', all.length);
        setTxt('aio-cnt-all', all.length);
        setTxt('aio-cnt-pinned', pinCnt);
        setTxt('aio-cnt-mcx', mcxCnt);
        setTxt('aio-cnt-index', idxCnt);
        setTxt('aio-cnt-nse', nseCnt);

        const eng = getEngine();
        const stats = (eng && typeof eng.computeMasterSignalStats === 'function')
            ? eng.computeMasterSignalStats(all)
            : { runningCount: 0, tgtCount: 0, slCount: 0, decidedCount: 0, winRatePct: 0 };
        setTxt('aio-sum-running', stats.runningCount);
        setTxt('aio-sum-tgt', stats.tgtCount);
        setTxt('aio-sum-sl', stats.slCount);
        const wrEl = document.getElementById('aio-sum-winrate');
        if (wrEl) {
            wrEl.textContent = stats.decidedCount > 0 ? `${stats.winRatePct.toFixed(1)}%` : '--';
            wrEl.className = stats.winRatePct >= 70 ? 'aio-txt-green' : (stats.winRatePct > 0 ? '' : '');
        }
    }

    function renderMasterLog() {
        const tbody = document.getElementById('aio-master-log-tbody');
        const eng = getEngine();
        if (!tbody || !eng) return;

        updateTabCounts();
        const visible = eng.filterMasterSignals(state.masterSignals, state.logFilter, state.pinnedIds);

        if (visible.length === 0) {
            tbody.innerHTML = '<tr><td colspan="12" class="aio-empty-row">No signals match the active filter.</td></tr>';
            return;
        }

        tbody.innerHTML = visible.map(sig => {
            const pinned = state.pinnedIds.has(sig.id);
            const d = sig.decimals ?? 2;
            const stCls = statusBadgeClass(sig.status);
            const possCls = sig.possibilityPct < 75 ? ' is-mid' : '';
            const isCall = sig.optType ? sig.optType === 'CE' : (sig.direction === 'BUY');
            const dirTag = isCall
                ? '<span class="aio-txt-green" aria-hidden="true">▲</span>'
                : '<span class="aio-txt-red" aria-hidden="true">▼</span>';
            const marketOpen = isModuleMarketOpen(sig.module, sig.symbolCode);
            const isLocked = Boolean(sig.resultLocked || eng.isTerminalLockedStatus(sig.status));

            return `
                <tr class="${pinned ? 'is-pinned' : ''}" data-aio-sig-row="${escapeHtml(sig.id)}" data-aio-tab="${escapeHtml(sig.tabId)}" data-aio-sym="${escapeHtml(sig.symbolCode)}">
                    <td class="aio-col-pin">
                        <input type="checkbox" class="aio-pin-cb" data-aio-pin-id="${escapeHtml(sig.id)}" ${pinned ? 'checked' : ''} aria-label="Pin ${escapeHtml(sig.scriptName)} to top" />
                    </td>
                    <td>${escapeHtml(sig.dateStr)}</td>
                    <td>${escapeHtml(sig.timeStr)}</td>
                    <td class="aio-col-script">${dirTag} ${escapeHtml(sig.scriptName)}</td>
                    <td>${fmtNum(sig.pointsTargeted, d)} pts</td>
                    <td>₹${fmtEntry010(sig.entry, d)}</td>
                    <td><span class="aio-ltp-tick${marketOpen ? '' : ' is-closed'}" data-aio-ltp-cell="${escapeHtml(sig.id)}">₹${fmtNum(sig.liveLtp, d)}</span>${marketOpen ? '' : '<span class="aio-closed-pill">CLOSED</span>'}</td>
                    <td class="aio-txt-green">₹${fmtNum(sig.tgt1, d)}</td>
                    <td class="aio-txt-green">₹${fmtNum(sig.tgt2, d)}</td>
                    <td class="aio-txt-red">₹${fmtSlInt(sig.sl ?? sig.sl1 ?? sig.sl2)}</td>
                    <td><span class="aio-status-badge ${stCls}" data-aio-status-cell="${escapeHtml(sig.id)}">${escapeHtml(sig.status)}${isLocked ? ' 🔒' : ''}</span></td>
                    <td>
                        <span class="aio-tbl-poss">
                            <span class="aio-tbl-poss-bar"><span class="aio-tbl-poss-fill${possCls}" style="width:${sig.possibilityPct}%"></span></span>
                            <span>${sig.possibilityPct}%</span>
                        </span>
                    </td>
                </tr>
            `;
        }).join('');

        // Bind Pin checkboxes (stopPropagation so row click doesn't switch tab)
        tbody.querySelectorAll('.aio-pin-cb').forEach(cb => {
            cb.addEventListener('click', (e) => e.stopPropagation());
            cb.addEventListener('change', (e) => {
                const id = cb.getAttribute('data-aio-pin-id');
                if (!id) return;
                if (e.target.checked) state.pinnedIds.add(id);
                else state.pinnedIds.delete(id);
                savePinnedIds();
                renderMasterLog();
            });
        });

        // Clicking a row jumps directly to its strategy tab & chart
        tbody.querySelectorAll('tr[data-aio-sig-row]').forEach(tr => {
            tr.addEventListener('click', () => {
                const tab = tr.getAttribute('data-aio-tab');
                const sym = tr.getAttribute('data-aio-sym');
                if (tab === 'mcx') {
                    state.mcxSym = sym;
                    state.cardHidden.mcx = false;
                    syncSegButtons('[data-aio-mcx-sym]', sym);
                } else if (tab === 'index') {
                    state.indexSym = sym;
                    state.cardHidden.index = false;
                    syncSegButtons('[data-aio-idx-sym]', sym);
                } else if (tab === 'nse') {
                    state.nseSym = sym;
                    state.cardHidden.nse = false;
                    switchTab('nse');
                    openNseFullscreenChart(sym);
                    return;
                }
                if (tab) switchTab(tab);
            });
        });
    }

    function exportMasterLogCsv() {
        const eng = getEngine();
        if (!eng) return;
        const csv = eng.buildMasterSignalsCsv(state.masterSignals, state.pinnedIds);
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `rahul-all-in-one-signals-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    // =========================================================================
    // Real-Time 3x/Sec Live Market Stream Sync + Zero-Drift Tick Engine
    // =========================================================================
    function applySignalLivePriceUpdate(sig, nextLtp, { allowChartBarUpdate = true } = {}) {
        const eng = getEngine();
        if (!eng || !sig || !Number.isFinite(nextLtp) || nextLtp <= 0) return { statusChanged: false, chartUpdated: false };

        // STRICT CLOSED-MARKET FREEZE: When a segment's exchange is CLOSED, LTP & Result NEVER change or flash!
        if (!isModuleMarketOpen(sig.module, sig.symbolCode)) {
            return { statusChanged: false, chartUpdated: false };
        }

        const d = sig.decimals ?? 2;
        const roundedLtp = eng.roundTo(nextLtp, d);
        const prevLtp = Number(sig.liveLtp) || Number(sig.entry);
        const tickDir = roundedLtp > prevLtp ? 1 : (roundedLtp < prevLtp ? -1 : 0);

        sig.prevTickLtp = prevLtp;
        sig.liveLtp = roundedLtp;
        sig.tickDir = tickDir;

        const oldStatus = sig.status;
        const newStatus = eng.evaluateLiveTickStatus(sig, roundedLtp, true);
        let statusChanged = false;
        if (newStatus !== oldStatus) {
            sig.status = newStatus;
            if (eng.isTerminalLockedStatus(newStatus)) {
                sig.resultLocked = true;
            }
            statusChanged = true;
            const candles = sig.module === 'MCX'
                ? state.candlesByKey[`MCX:${sig.symbolCode}`]
                : (sig.module === 'INDEX'
                    ? state.candlesByKey[`INDEX:${sig.symbolCode}`]
                    : state.candlesByKey[`NSE:${sig.symbolCode}`]);
            const lastBar = candles?.[candles.length - 1];
            if (lastBar) {
                sig.outcomeCandleTime = lastBar.time;
                sig.outcomePrice = sig.isOptionPremium ? lastBar.close : roundedLtp;
            }
            saveLockedSignalsStore();
            sig._notifSyncedStatus = newStatus;
            syncAioSignalToNotifLog(sig, 'STATUS', newStatus);
            if (window.RfPush && typeof window.RfPush.relayLiveSignal === 'function') {
                window.RfPush.relayLiveSignal(sig, 'STATUS');
            }
            if (newStatus.includes('TGT')) playChime('tgt');
            else if (newStatus.includes('SL')) playChime('sl');
        }

        const isLockedNow = Boolean(sig.resultLocked || eng.isTerminalLockedStatus(sig.status));

        // 1) Update Tab 4 Master Log cell in-place
        const ltpSpan = document.querySelector(`[data-aio-ltp-cell="${CSS.escape(sig.id)}"]`);
        if (ltpSpan) {
            ltpSpan.textContent = `₹${fmtNum(roundedLtp, d)}`;
            ltpSpan.classList.remove('is-closed');
            if (tickDir !== 0) {
                ltpSpan.classList.remove('flash-up', 'flash-down');
                void ltpSpan.offsetWidth;
                ltpSpan.classList.add(tickDir > 0 ? 'flash-up' : 'flash-down');
            }
        }
        if (statusChanged) {
            const stSpan = document.querySelector(`[data-aio-status-cell="${CSS.escape(sig.id)}"]`);
            if (stSpan) {
                stSpan.textContent = `${newStatus}${isLockedNow ? ' 🔒' : ''}`;
                stSpan.className = `aio-status-badge ${statusBadgeClass(newStatus)}`;
            }
        }
        if (typeof window.updateNotificationRowLiveLtp === 'function') {
            window.updateNotificationRowLiveLtp(sig);
        }

        // 2) Update active Floating Suggestion Window if matching
        let chartUpdated = false;
        for (const tabKey of ['mcx', 'index', 'nse']) {
            const activeSig = state.activeSignalByTab[tabKey];
            if (activeSig && activeSig.id === sig.id) {
                const cardEl = document.getElementById(`aio-card-${tabKey}`);
                const cardLtp = document.getElementById(`aio-card-ltp-${tabKey}`);
                if (cardLtp) {
                    cardLtp.textContent = `₹${fmtRounded(roundedLtp)}`;
                    cardLtp.classList.remove('is-closed');
                    if (tickDir !== 0) {
                        cardLtp.classList.remove('tick-up', 'tick-down');
                        cardLtp.classList.add(tickDir > 0 ? 'tick-up' : 'tick-down');
                    }
                }
                if (statusChanged) {
                    const cardSt = document.getElementById(`aio-card-status-${tabKey}`);
                    if (cardSt) cardSt.textContent = formatAioResultText(newStatus, isLockedNow);
                    if (cardEl) {
                        cardEl.classList.remove('is-active', 'is-target-hit', 'is-sl-hit');
                        cardEl.classList.add(getAioCardStatusClass(newStatus));
                    }
                    chartUpdated = true;
                }
                // Update live bar ONLY when explicitly allowed and within ±1.5% of bar open (no fake spikes)
                if (allowChartBarUpdate && tabKey === state.activeTab && !sig.isOptionPremium) {
                    const candles = getActiveCandlesForTab(tabKey);
                    const inst = state.charts[tabKey];
                    if (candles.length > 0 && inst) {
                        const lastBar = candles[candles.length - 1];
                        const driftPct = Math.abs(roundedLtp - lastBar.open) / Math.max(1, lastBar.open);
                        if (driftPct <= 0.015) {
                            lastBar.close = roundedLtp;
                            if (roundedLtp > lastBar.high) lastBar.high = roundedLtp;
                            if (roundedLtp < lastBar.low) lastBar.low = roundedLtp;
                            try {
                                inst.candleSeries.update({
                                    time: lastBar.time,
                                    open: lastBar.open,
                                    high: lastBar.high,
                                    low: lastBar.low,
                                    close: lastBar.close
                                });
                            } catch (_) { /* ignore */ }
                            chartUpdated = true;
                        }
                    }
                }
            }
        }
        return { statusChanged, chartUpdated };
    }

    function applyLiveMarketStream(d, aiStreamSnapshot) {
        if (!state.initialized) return;
        let summaryDirty = false;
        let activeSvgDirty = false;

        // 1) Sync MCX live quotes & ATM option premium delta (ONLY when MCX is OPEN!)
        const mcxUpdates = [
            { code: 'GOLDM', node: d?.goldMini, snap: aiStreamSnapshot?.GOLDM_INR },
            { code: 'SILVERM', node: d?.silverMini, snap: aiStreamSnapshot?.SILVERM_INR }
        ];
        for (const item of mcxUpdates) {
            const cfg = MCX_INSTRUMENTS[item.code];
            const resolved = resolveMcxContractFromLivePayload(item.node, item.code);
            const livePrice = Number(resolved?.price || item.snap?.price || 0);
            const liveExpiry = String(resolved?.expiry || item.snap?.expiry || '').trim();
            const liveState = String(item.node?.marketState || item.snap?.marketState || resolved?.marketState || '').toUpperCase();

            if (liveExpiry && liveExpiry !== cfg.expiry) {
                const prevExp = cfg.expiry;
                applyMcxContractMeta(item.code, liveExpiry);
                const analysis = state.analysesByKey[`MCX:${item.code}`];
                if (analysis) analysis.contractName = cfg.contractName;
                if (state.activeTab === 'mcx' && state.mcxSym === item.code && prevExp && prevExp !== liveExpiry) {
                    loadMcxInstrument(item.code, true).then(() => {
                        if (state.activeTab === 'mcx' && state.mcxSym === item.code) renderMcxTab(false);
                    });
                }
            }

            if (livePrice > 0) {
                const exactLive = Math.round(livePrice * 100) / 100;
                const roundedLive = Math.round(livePrice);
                cfg.fallbackSpot = exactLive;
                state.liveQuoteByKey[`MCX:${item.code}`] = {
                    price: exactLive,
                    expiry: cfg.expiry,
                    marketState: liveState
                };

                // Freeze chart & ATM option LTP completely if MCX is CLOSED
                if (!isModuleMarketOpen('MCX', item.code)) continue;

                if (state.activeTab === 'mcx' && state.mcxSym === item.code) {
                    const spotEl = document.getElementById('aio-mcx-spot-readout');
                    if (spotEl) spotEl.textContent = `${cfg.contractName} · ₹${fmtNum(roundedLive, 0)}`;
                    const candles = state.candlesByKey[`MCX:${item.code}`];
                    const inst = state.charts.mcx;
                    if (candles?.length > 0 && inst) {
                        const lastBar = candles[candles.length - 1];
                        if (Math.abs(roundedLive - lastBar.open) / Math.max(1, lastBar.open) <= 0.015) {
                            lastBar.close = roundedLive;
                            if (roundedLive > lastBar.high) lastBar.high = roundedLive;
                            if (roundedLive < lastBar.low) lastBar.low = roundedLive;
                            try {
                                inst.candleSeries.update({
                                    time: lastBar.time,
                                    open: lastBar.open,
                                    high: lastBar.high,
                                    low: lastBar.low,
                                    close: lastBar.close
                                });
                            } catch (_) { /* ignore */ }
                            activeSvgDirty = true;
                        }
                    }
                }

                // Update MCX ATM Option signal premium at 3x/sec strictly from real MCX Option Chain + live Greek Delta
                for (const sig of state.masterSignals) {
                    if (sig.module === 'MCX' && sig.symbolCode === item.code) {
                        const nextOptPrem = resolveLiveAtmOptionLtp(sig, exactLive);
                        if (Number.isFinite(nextOptPrem) && nextOptPrem > 0) {
                            const res = applySignalLivePriceUpdate(sig, nextOptPrem, { allowChartBarUpdate: false });
                            if (res.statusChanged) summaryDirty = true;
                            if (res.chartUpdated) activeSvgDirty = true;
                        }
                    }
                }
            }
        }

        // 2) Sync Index spot quotes (SENSEX, NIFTY, BANKNIFTY) & live option premium delta (ONLY when OPEN!)
        const bnNode = d?.banknifty || d?.bankNifty || d?.globalIndices?.['^NSEBANK'];
        const idxUpdates = [
            { code: 'SENSEX', price: Number(d?.sensex?.price || aiStreamSnapshot?.['^BSESN']?.price || 0), marketState: d?.sensex?.marketState || aiStreamSnapshot?.['^BSESN']?.marketState || '' },
            { code: 'NIFTY', price: Number(d?.nifty?.price || aiStreamSnapshot?.['^NSEI']?.price || 0), marketState: d?.nifty?.marketState || aiStreamSnapshot?.['^NSEI']?.marketState || '' },
            { code: 'BANKNIFTY', price: Number(bnNode?.price || aiStreamSnapshot?.['^NSEBANK']?.price || 0), marketState: bnNode?.marketState || aiStreamSnapshot?.['^NSEBANK']?.marketState || '' }
        ];
        for (const item of idxUpdates) {
            if (!(item.price > 0)) continue;
            const cfg = INDEX_INSTRUMENTS[item.code];
            cfg.fallbackSpot = item.price;
            state.liveQuoteByKey[`INDEX:${item.code}`] = {
                price: item.price,
                marketState: String(item.marketState || '').toUpperCase()
            };

            // Freeze chart & ATM option LTP completely when NSE/BSE Index market is CLOSED!
            if (!isModuleMarketOpen('INDEX', item.code)) continue;

            if (state.activeTab === 'index' && state.indexSym === item.code) {
                const spotEl = document.getElementById('aio-index-spot-readout');
                if (spotEl) spotEl.textContent = `${item.code} SPOT · ${fmtNum(item.price, 2)}`;
                const candles = state.candlesByKey[`INDEX:${item.code}`];
                const inst = state.charts.index;
                if (candles?.length > 0 && inst) {
                    const lastBar = candles[candles.length - 1];
                    if (Math.abs(item.price - lastBar.open) / Math.max(1, lastBar.open) <= 0.015) {
                        lastBar.close = item.price;
                        if (item.price > lastBar.high) lastBar.high = item.price;
                        if (item.price < lastBar.low) lastBar.low = item.price;
                        try {
                            inst.candleSeries.update({
                                time: lastBar.time,
                                open: lastBar.open,
                                high: lastBar.high,
                                low: lastBar.low,
                                close: lastBar.close
                            });
                        } catch (_) { /* ignore */ }
                        activeSvgDirty = true;
                    }
                }
            }

            // Update Index Option signal premium at 3x/sec strictly from live Option Chain + real Greek Delta
            for (const sig of state.masterSignals) {
                if (sig.module === 'INDEX' && sig.symbolCode === item.code && sig.isOptionPremium) {
                    const derivedPrem = resolveLiveAtmOptionLtp(sig, item.price);
                    if (Number.isFinite(derivedPrem) && derivedPrem > 0) {
                        const res = applySignalLivePriceUpdate(sig, derivedPrem, { allowChartBarUpdate: false });
                        if (res.statusChanged) summaryDirty = true;
                        if (res.chartUpdated) activeSvgDirty = true;
                    }
                }
            }
        }

        if (summaryDirty) updateTabCounts();
        if (activeSvgDirty && state.activeTab !== 'log') {
            scheduleConnectorRedraw(state.activeTab);
        }
    }

    function runLiveTickCycle() {
        const eng = getEngine();
        if (!eng || state.masterSignals.length === 0) return;

        let summaryDirty = false;
        let activeCardNeedsSvg = false;

        for (const sig of state.masterSignals) {
            // STRICT RULE: ZERO updates, ZERO synthetic random ticks on ANY closed market segment!
            if (!isModuleMarketOpen(sig.module, sig.symbolCode)) {
                continue;
            }

            const nextOptPrem = resolveLiveAtmOptionLtp(sig);
            if (Number.isFinite(nextOptPrem) && nextOptPrem > 0) {
                const res = applySignalLivePriceUpdate(sig, nextOptPrem, { allowChartBarUpdate: false });
                if (res.statusChanged) summaryDirty = true;
                if (res.chartUpdated) activeCardNeedsSvg = true;
            }
        }

        if (summaryDirty) updateTabCounts();
        if (activeCardNeedsSvg && state.activeTab !== 'log') {
            scheduleConnectorRedraw(state.activeTab);
        }
    }

    // =========================================================================
    // Tab Switching & UI Event Binding
    // =========================================================================
    function syncSegButtons(selector, activeVal) {
        document.querySelectorAll(selector).forEach(btn => {
            const val = btn.getAttribute('data-aio-mcx-sym') || btn.getAttribute('data-aio-idx-sym');
            btn.classList.toggle('active', val === activeVal);
        });
    }

    function syncStageFullscreenBtn(tabKey) {
        const isFs = Boolean(state.stageFs && state.stageFs[tabKey]);
        const btn = document.querySelector(`[data-aio-fs-toggle="${tabKey}"]`);
        if (btn) {
            btn.classList.toggle('active', isFs);
            btn.setAttribute('aria-pressed', isFs ? 'true' : 'false');
            btn.innerHTML = isFs
                ? '<i class="fa-solid fa-compress" aria-hidden="true"></i><span>Exit Full</span>'
                : '<i class="fa-solid fa-expand" aria-hidden="true"></i><span>Full Screen</span>';
        }
        const stage = document.getElementById(`aio-stage-${tabKey}`);
        if (stage) {
            let fsBar = stage.querySelector('.aio-stage-fs-controls');
            if (isFs && !fsBar) {
                fsBar = document.createElement('div');
                fsBar.className = 'aio-stage-fs-controls';

                const indBtn = document.createElement('button');
                indBtn.type = 'button';
                indBtn.className = 'aio-stage-fs-ind';
                indBtn.setAttribute('data-aio-ind-toggle', tabKey);
                indBtn.innerHTML = '<i class="fa-solid fa-sliders" aria-hidden="true"></i><span>Indicators</span><em class="aio-ind-cnt">4</em>';
                indBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    toggleAioIndPopover(tabKey);
                });

                const exitBtn = document.createElement('button');
                exitBtn.type = 'button';
                exitBtn.className = 'aio-stage-fs-exit';
                exitBtn.innerHTML = '<i class="fa-solid fa-compress" aria-hidden="true"></i><span>Exit Full Screen (ESC)</span>';
                exitBtn.addEventListener('click', () => toggleStageFullscreen(tabKey, false));

                fsBar.appendChild(indBtn);
                fsBar.appendChild(exitBtn);
                stage.appendChild(fsBar);
                syncAioIndicatorVisUi();
            } else if (!isFs && fsBar) {
                fsBar.remove();
            }
        }
    }

    function toggleAioIndPopover(tabKey, forceOpen = null) {
        const target = document.getElementById(`aio-ind-popover-${tabKey}`);
        document.querySelectorAll('.aio-ind-popover').forEach(p => {
            if (p !== target) p.classList.add('hidden');
        });
        if (!target) return;
        const willOpen = typeof forceOpen === 'boolean' ? forceOpen : target.classList.contains('hidden');
        target.classList.toggle('hidden', !willOpen);
        document.querySelectorAll(`[data-aio-ind-toggle="${tabKey}"]`).forEach(btn => {
            btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        });
    }

    function toggleStageFullscreen(tabKey, forceState = null, opts = {}) {
        if (tabKey !== 'mcx' && tabKey !== 'index') return false;
        const stage = document.getElementById(`aio-stage-${tabKey}`);
        if (!stage) return false;
        const wasFs = Boolean(state.stageFs[tabKey]);
        const nextFs = typeof forceState === 'boolean' ? forceState : !wasFs;
        state.stageFs[tabKey] = nextFs;
        stage.classList.toggle('aio-stage-fullscreen', nextFs);
        syncStageFullscreenBtn(tabKey);
        if (!nextFs && wasFs && !opts.skipReturn && window.__aioReturnToNotificationOnExit) {
            window.__aioReturnToNotificationOnExit = false;
            const notifTab = document.getElementById('tab-notification-msg');
            if (notifTab) notifTab.click();
            return nextFs;
        }
        window.requestAnimationFrame(() => {
            const inst = state.charts[tabKey];
            if (inst && inst.container) {
                const w = Math.max(320, inst.container.clientWidth || window.innerWidth);
                const h = Math.max(320, inst.container.clientHeight || (nextFs ? window.innerHeight - 20 : 490));
                inst.chart.applyOptions({ width: w, height: h });
            }
            scheduleConnectorRedraw(tabKey);
        });
        return nextFs;
    }

    function extractAioCleanSymbol(rawData = {}) {
        let s = String(rawData.symbolCode || rawData.symbol || rawData.scriptName || rawData.contractLabel || rawData.script || '').toUpperCase().trim();
        if (s.includes(':')) s = s.slice(s.lastIndexOf(':') + 1).trim();
        s = s.replace(/\([^)]*\)/g, ' ');
        s = s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ');
        s = s.replace(/\b\d{1,2}[A-Z]{3}\d{2,4}\b/g, ' ');
        s = s.replace(/\b\d+(?:\.\d+)?\s*(?:CE|PE|CALL|PUT)\b/g, ' ');
        s = s.replace(/\b(?:CE|PE|CALL|PUT|FUT|OPT)\b/g, ' ');
        s = s.replace(/\s+/g, ' ').trim();
        return s;
    }

    async function openFullscreenForSignal(rawData = {}, opts = {}) {
        const rawMod = String(rawData.aioModule || rawData.module || rawData.tabId || '').toUpperCase().trim();
        const rawSym = extractAioCleanSymbol(rawData);
        let tab = 'index';
        if (rawMod === 'MCX' || rawSym.includes('GOLD') || rawSym.includes('SILVER')) {
            tab = 'mcx';
        } else if (rawMod === 'NSE') {
            tab = 'nse';
        } else if (rawMod === 'INDEX' || rawSym.includes('NIFTY') || rawSym.includes('SENSEX') || rawSym.includes('BANK')) {
            tab = 'index';
        } else if (rawSym) {
            const firstTok = rawSym.replace(/\.NS$|\.BO$/i, '').split(/\s+/)[0];
            const matchNse = NSE_UNIVERSE.find(n => firstTok === n.symbol || rawSym.startsWith(n.symbol));
            if (matchNse) tab = 'nse';
        }

        if (rawData && (rawData.sigId || rawData.signalId || rawData.id)) {
            ingestExternalSignal(rawData, { skipNotifLog: true });
        }

        const lookupId = String(rawData.signalId || rawData.sigId || rawData.id || '').trim();
        const matchedSig = (lookupId && state.signalsById.get(lookupId)) || null;

        window.__aioReturnToNotificationOnExit = false;

        if (tab === 'mcx') {
            const targetSym = rawSym.includes('SILVER') ? 'SILVERM' : 'GOLDM';
            state.mcxSym = targetSym;
            state.cardHidden.mcx = false;
            state.cardMinimized.mcx = false;
            syncSegButtons('[data-aio-mcx-sym]', targetSym);
            switchTab('mcx', { skipReturn: true });
            await renderMcxTab(false);
            if (matchedSig && !state.activeSignalByTab.mcx) {
                renderFloatingCard('mcx', matchedSig);
            }
            if (opts.returnToNotification) window.__aioReturnToNotificationOnExit = true;
            toggleStageFullscreen('mcx', true);
            return true;
        }
        if (tab === 'index') {
            const targetSym = rawSym.includes('SENSEX') ? 'SENSEX' : (rawSym.includes('BANK') ? 'BANKNIFTY' : 'NIFTY');
            state.indexSym = targetSym;
            state.cardHidden.index = false;
            state.cardMinimized.index = false;
            syncSegButtons('[data-aio-idx-sym]', targetSym);
            switchTab('index', { skipReturn: true });
            await renderIndexTab(false);
            if (matchedSig && !state.activeSignalByTab.index) {
                renderFloatingCard('index', matchedSig);
            }
            if (opts.returnToNotification) window.__aioReturnToNotificationOnExit = true;
            toggleStageFullscreen('index', true);
            return true;
        }
        // NSE Stock
        const cleanStock = rawSym.replace(/\.NS$|\.BO$/i, '').split(/\s+/)[0] || state.nseSym;
        state.cardHidden.nse = false;
        state.cardMinimized.nse = false;
        switchTab('nse', { skipReturn: true });
        if (opts.returnToNotification) window.__aioReturnToNotificationOnExit = true;
        openNseFullscreenChart(cleanStock);
        return true;
    }

    function switchTab(tabKey, opts = {}) {
        const valid = ['mcx', 'index', 'nse', 'log'].includes(tabKey) ? tabKey : 'mcx';
        if (valid !== 'nse' && state.nseModalOpen) {
            closeNseFullscreenChart({ skipReturn: Boolean(opts.skipReturn) });
        }
        if (valid !== 'mcx' && state.stageFs.mcx) toggleStageFullscreen('mcx', false, { skipReturn: Boolean(opts.skipReturn) });
        if (valid !== 'index' && state.stageFs.index) toggleStageFullscreen('index', false, { skipReturn: Boolean(opts.skipReturn) });
        state.activeTab = valid;

        document.querySelectorAll('.aio-tab-btn[data-aio-tab]').forEach(btn => {
            const isAct = btn.getAttribute('data-aio-tab') === valid;
            btn.classList.toggle('active', isAct);
            btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
        });

        ['mcx', 'index', 'nse', 'log'].forEach(k => {
            const panel = document.getElementById(`aio-panel-${k}`);
            if (panel) panel.classList.toggle('hidden', k !== valid);
        });

        if (valid === 'mcx') renderMcxTab(false);
        else if (valid === 'index') renderIndexTab(false);
        else if (valid === 'nse') renderNseTab(false);
        else if (valid === 'log') renderMasterLog();
    }

    function bindUiControls() {
        // 4 Top Navigation Tabs
        document.querySelectorAll('.aio-tab-btn[data-aio-tab]').forEach(btn => {
            btn.addEventListener('click', () => {
                switchTab(btn.getAttribute('data-aio-tab'));
            });
        });

        // Sound Toggle (synchronized with Topbar & Settings Sound Toggle)
        const soundBtn = document.getElementById('aio-sound-toggle');
        const syncSoundBtn = () => {
            if (!soundBtn) return;
            soundBtn.classList.toggle('active', state.soundEnabled);
            soundBtn.setAttribute('aria-pressed', state.soundEnabled ? 'true' : 'false');
            soundBtn.innerHTML = state.soundEnabled
                ? '<i class="fa-solid fa-volume-high" aria-hidden="true"></i><span>Sound ON</span>'
                : '<i class="fa-solid fa-volume-xmark" aria-hidden="true"></i><span>Sound OFF</span>';
        };
        syncSoundBtn();
        if (soundBtn) {
            soundBtn.addEventListener('click', () => {
                state.soundEnabled = !state.soundEnabled;
                saveSoundPref();
                syncSoundBtn();
                if (window.RfSound && typeof window.RfSound.setEnabled === 'function') {
                    window.RfSound.setEnabled(state.soundEnabled, { silent: true });
                }
                if (state.soundEnabled) playChime('signal');
            });
        }
        window.addEventListener('rf:sound-changed', (ev) => {
            const next = Boolean(ev?.detail?.enabled);
            if (state.soundEnabled !== next) {
                state.soundEnabled = next;
                saveSoundPref();
                syncSoundBtn();
            }
        });

        // Tab 1 MCX Instrument Switcher
        document.querySelectorAll('[data-aio-mcx-sym]').forEach(btn => {
            btn.addEventListener('click', () => {
                const sym = btn.getAttribute('data-aio-mcx-sym');
                if (!sym) return;
                state.mcxSym = sym;
                state.cardHidden.mcx = false;
                syncSegButtons('[data-aio-mcx-sym]', sym);
                renderMcxTab(false);
            });
        });
        document.getElementById('aio-mcx-refresh-btn')?.addEventListener('click', () => renderMcxTab(true));

        // Tab 2 Index CE-PE Instrument Switcher
        document.querySelectorAll('[data-aio-idx-sym]').forEach(btn => {
            btn.addEventListener('click', () => {
                const sym = btn.getAttribute('data-aio-idx-sym');
                if (!sym) return;
                state.indexSym = sym;
                state.cardHidden.index = false;
                syncSegButtons('[data-aio-idx-sym]', sym);
                renderIndexTab(false);
            });
        });
        document.getElementById('aio-index-refresh-btn')?.addEventListener('click', () => renderIndexTab(true));

        // Tab 3 NSE Search, Pre-Screen Filter & Rescan
        const searchInput = document.getElementById('aio-nse-search');
        if (searchInput) {
            searchInput.addEventListener('input', () => {
                state.nseSearch = searchInput.value || '';
                renderNseScreenerTable();
            });
        }
        const passedBtn = document.getElementById('aio-nse-passed-toggle');
        if (passedBtn) {
            passedBtn.addEventListener('click', () => {
                state.nsePassedOnly = !state.nsePassedOnly;
                passedBtn.classList.toggle('active', state.nsePassedOnly);
                passedBtn.setAttribute('aria-pressed', state.nsePassedOnly ? 'true' : 'false');
                passedBtn.textContent = state.nsePassedOnly ? 'Pre-Screen Passed' : 'Showing All (incl. Guardrail)';
                renderNseScreenerTable();
            });
        }
        document.getElementById('aio-nse-refresh-btn')?.addEventListener('click', () => renderNseTab(true));
        document.getElementById('aio-nse-fs-refresh-btn')?.addEventListener('click', () => renderNseFullscreenChartContent(true));
        document.getElementById('aio-nse-modal-close-btn')?.addEventListener('click', () => closeNseFullscreenChart());
        document.querySelectorAll('[data-aio-fs-toggle]').forEach(btn => {
            btn.addEventListener('click', () => {
                const k = btn.getAttribute('data-aio-fs-toggle');
                if (k) toggleStageFullscreen(k);
            });
        });

        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (state.nseModalOpen) closeNseFullscreenChart();
                if (state.stageFs.mcx) toggleStageFullscreen('mcx', false);
                if (state.stageFs.index) toggleStageFullscreen('index', false);
            }
        });

        // All-in-One Indicator Visibility Controls (Eye Toggle + Indicator Popover)
        document.querySelectorAll('[data-aio-ind-eye]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                state.indicatorVis.showLines = !state.indicatorVis.showLines;
                applyAllAioIndicatorVisibility();
            });
        });
        document.querySelectorAll('[data-aio-ind-toggle]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const tabKey = btn.getAttribute('data-aio-ind-toggle');
                if (tabKey) toggleAioIndPopover(tabKey);
            });
        });
        document.querySelectorAll('.aio-ind-popover').forEach(pop => {
            pop.addEventListener('click', (e) => e.stopPropagation());
            pop.querySelector('.aio-ind-pop-close')?.addEventListener('click', () => {
                pop.classList.add('hidden');
            });
            pop.querySelector('.aio-ind-vis-master')?.addEventListener('change', (e) => {
                state.indicatorVis.showLines = Boolean(e.target.checked);
                applyAllAioIndicatorVisibility();
            });
            pop.querySelectorAll('input[data-aio-ind-key]').forEach(cb => {
                cb.addEventListener('change', () => {
                    const key = cb.getAttribute('data-aio-ind-key');
                    if (!key) return;
                    state.indicatorVis[key] = Boolean(cb.checked);
                    if (cb.checked && !state.indicatorVis.showLines) {
                        state.indicatorVis.showLines = true;
                    }
                    applyAllAioIndicatorVisibility();
                });
            });
            pop.querySelector('.aio-ind-all-on')?.addEventListener('click', () => {
                state.indicatorVis.showLines = true;
                state.indicatorVis.bb = true;
                state.indicatorVis.vwap = true;
                state.indicatorVis.ema921 = true;
                state.indicatorVis.supertrend = true;
                state.indicatorVis.pivots = true;
                applyAllAioIndicatorVisibility();
            });
            pop.querySelector('.aio-ind-clean')?.addEventListener('click', () => {
                state.indicatorVis.showLines = false;
                applyAllAioIndicatorVisibility();
            });
        });
        document.addEventListener('click', (e) => {
            if (e.target.closest('.aio-ind-popover, [data-aio-ind-toggle]')) return;
            document.querySelectorAll('.aio-ind-popover').forEach(p => p.classList.add('hidden'));
        });
        syncAioIndicatorVisUi();

        // Restore Floating Signal Window buttons
        document.querySelectorAll('[data-aio-restore-card]').forEach(btn => {
            btn.addEventListener('click', () => {
                const tab = btn.getAttribute('data-aio-restore-card');
                if (!tab) return;
                state.cardHidden[tab] = false;
                state.cardMinimized[tab] = false;
                if (state.activeSignalByTab[tab]) {
                    renderFloatingCard(tab, state.activeSignalByTab[tab]);
                }
            });
        });

        // Tab 4 Master Log Filters & Export CSV
        document.querySelectorAll('[data-aio-filter]').forEach(btn => {
            btn.addEventListener('click', () => {
                const key = btn.getAttribute('data-aio-filter') || 'ALL';
                state.logFilter = key;
                document.querySelectorAll('[data-aio-filter]').forEach(b => {
                    b.classList.toggle('active', b === btn);
                });
                renderMasterLog();
            });
        });
        document.getElementById('aio-export-csv-btn')?.addEventListener('click', exportMasterLogCsv);
    }

    // =========================================================================
    // Bootstrap & Public API
    // =========================================================================
    async function bootstrapAllModules() {
        await fetchLiveMarketAnchors();

        // 1) Pre-populate MCX & Index with 100% real 5m Yahoo Finance candles first so primary tabs render fast
        state.nseLoading = true;
        await Promise.allSettled([
            loadMcxInstrument('GOLDM', false),
            loadMcxInstrument('SILVERM', false),
            loadIndexInstrument('SENSEX', false),
            loadIndexInstrument('NIFTY', false),
            loadIndexInstrument('BANKNIFTY', false)
        ]);
        updateTabCounts();
        switchTab(state.activeTab);

        // 2) Fetch 100% real 5m Yahoo Finance candles for all NSE universe stocks in parallel (zero synthetic candles!)
        await Promise.allSettled(NSE_UNIVERSE.map(meta => loadNseStock(meta.symbol, false)));
        state.nseLoading = false;

        updateTabCounts();
        syncAllSignalsToNotifLog();
        if (state.activeTab === 'nse') {
            renderNseScreenerTable();
            if (state.nseModalOpen) await renderNseFullscreenChartContent(false);
        } else if (state.activeTab === 'log') {
            renderMasterLog();
        }
    }

    function init() {
        if (state.initialized) return;
        const shell = document.getElementById('all-in-one-tab-content');
        if (!shell) return;
        state.initialized = true;

        loadPersistedPrefs();
        loadLockedSignalsStore();
        syncAllSignalsToNotifLog();
        bindGlobalDragListeners();
        bindUiControls();
        bootstrapAllModules();

        // Re-measure chart & SVG connectors the moment #main-app is revealed after login
        const appContainer = document.getElementById('main-app') || document.getElementById('app-container');
        if (appContainer && typeof MutationObserver !== 'undefined') {
            const mo = new MutationObserver(() => {
                if (!appContainer.classList.contains('hidden')) {
                    setTimeout(() => onTabShown(), 60);
                }
            });
            mo.observe(appContainer, { attributes: true, attributeFilter: ['class'] });
        }

        // Start uninterrupted 330ms (~3 ticks/sec) ATM Option LTP tick engine (strictly skipped for CLOSED markets)
        if (!state.tickTimer) {
            state.tickTimer = window.setInterval(runLiveTickCycle, TICK_INTERVAL_MS);
        }
        // Fast 1.5s Option Chain anchor refresher across ALL open segments (works on Tab 1, 2, 3 AND Tab 4 Master Signal Log!)
        if (!state.ocPollTimer) {
            state.ocPollTimer = window.setInterval(refreshOpenOptionChainsFast, OC_LIVE_POLL_MS);
        }
        // Periodic fallback anchor refresh
        if (!state.pollTimer) {
            state.pollTimer = window.setInterval(() => {
                fetchLiveMarketAnchors();
            }, LIVE_POLL_MS);
        }
        // 20s 5m candle scan across open segments (5m bars don't close faster, prevents Worker quota exhaustion)
        if (!state.candleScanTimer) {
            state.candleScanTimer = window.setInterval(() => {
                if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
                refreshOpenMarketCandlesForSignals();
            }, 20000);
        }
    }

    async function refreshOpenMarketCandlesForSignals() {
        if (state.candleScanInFlight) return;
        const mcxOpen = isModuleMarketOpen('MCX', 'GOLDM');
        const idxOpen = isModuleMarketOpen('INDEX', 'NIFTY');
        if (!mcxOpen && !idxOpen) return;
        state.candleScanInFlight = true;
        try {
            const tasks = [];
            if (mcxOpen) {
                tasks.push(loadMcxInstrument('GOLDM', true));
                tasks.push(loadMcxInstrument('SILVERM', true));
            }
            if (idxOpen) {
                tasks.push(loadIndexInstrument('SENSEX', true));
                tasks.push(loadIndexInstrument('NIFTY', true));
                tasks.push(loadIndexInstrument('BANKNIFTY', true));
                for (const meta of NSE_UNIVERSE) {
                    tasks.push(loadNseStock(meta.symbol, true));
                }
            }
            await Promise.allSettled(tasks);
            updateTabCounts();
            syncAllSignalsToNotifLog();
            if (state.activeTab === 'mcx') renderMcxTab(false);
            else if (state.activeTab === 'index') renderIndexTab(false);
            else if (state.activeTab === 'nse') renderNseScreenerTable();
            else if (state.activeTab === 'log') renderMasterLog();
        } finally {
            state.candleScanInFlight = false;
        }
    }

    function onTabShown() {
        if (!state.initialized) {
            init();
            return;
        }
        // Resize active chart & redraw connectors when returning from another Rahul Finance tab
        if (state.activeTab !== 'log') {
            const inst = state.charts[state.activeTab];
            if (inst && inst.container) {
                const w = Math.max(320, inst.container.clientWidth || 900);
                const h = Math.max(320, inst.container.clientHeight || 490);
                inst.chart.applyOptions({ width: w, height: h });
            }
            scheduleConnectorRedraw(state.activeTab);
        } else {
            renderMasterLog();
        }
    }

    window.RahulAllInOneTerminal = {
        init,
        onTabShown,
        switchTab,
        toggleStageFullscreen,
        openFullscreenForSignal,
        applyLiveMarketStream,
        ingestExternalSignal,
        getMasterSignals: () => state.masterSignals,
        getOptionChainCache: () => state.ocByIndex,
        getLiveSpot: (symCode) => {
            const code = String(symCode || '').toUpperCase().trim();
            if (!code) return null;
            const mc = state.liveQuoteByKey?.[`MCX:${code}`]?.price;
            if (Number.isFinite(Number(mc)) && Number(mc) > 0) return Number(mc);
            const idx = state.liveQuoteByKey?.[`INDEX:${code}`]?.price;
            if (Number.isFinite(Number(idx)) && Number(idx) > 0) return Number(idx);
            const candles = state.candlesByKey?.[`NSE:${code}`] || state.candlesByKey?.[`INDEX:${code}`] || state.candlesByKey?.[`MCX:${code}`];
            const lastClose = candles && candles.length > 0 ? Number(candles[candles.length - 1]?.close) : NaN;
            return Number.isFinite(lastClose) && lastClose > 0 ? lastClose : null;
        },
        syncAllSignalsToNotifLog,
        exportCsv: exportMasterLogCsv,
        getActiveCandles: () => getActiveCandlesForTab(state.activeTab),
        getState: () => ({
            activeTab: state.activeTab,
            mcxSym: state.mcxSym,
            indexSym: state.indexSym,
            nseSym: state.nseSym,
            mcxContracts: {
                GOLDM: MCX_INSTRUMENTS.GOLDM.contractName,
                SILVERM: MCX_INSTRUMENTS.SILVERM.contractName
            },
            signalCount: state.masterSignals.length,
            pinnedCount: state.pinnedIds.size,
            soundEnabled: state.soundEnabled
        })
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
