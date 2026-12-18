// =========================================================================
// Rahul Finance — AI Charts Multi-Screen / Cascade Terminal & Option Chain
// Supports NIFTY 50, BANK NIFTY, SENSEX, SILVER, GOLD & All NSE Scripts
// with Expiry Selection, Full Call/Put Option Chain, 25-50 Pt AI Confluence
// Signals (Immutable Entry/Target/SL), Target Hit (Dark Green) / SL Hit
// (Dark Red) Color States, Zero-Candle Overlap, Leader Lines & Hover Zoom.
// =========================================================================
(function () {
    'use strict';

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fmtNum(val, decimals = 2) {
        const n = Number(val);
        if (!Number.isFinite(n)) return '--';
        return n.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    }

    function fmtEntry010(val, decimals = 2) {
        const Engine = window.RfAiChartsEngine;
        if (Engine && typeof Engine.formatEntryPrice010 === 'function') {
            return Engine.formatEntryPrice010(val, decimals);
        }
        const n = Number(val);
        if (!Number.isFinite(n)) return '--';
        if (decimals === 0) return fmtNum(Math.round(n + 1e-9), 0);
        const r = Math.round((n + 1e-9) * 10) / 10;
        return fmtNum(r, 2);
    }

    function fmtSlInt(val) {
        const Engine = window.RfAiChartsEngine;
        if (Engine && typeof Engine.formatStopLossInt === 'function') {
            return Engine.formatStopLossInt(val);
        }
        const n = Number(val);
        if (!Number.isFinite(n)) return '--';
        return fmtNum(Math.round(n + 1e-9), 0);
    }

    function resolveMonthlyTargetExpiryIso(sym) {
        const Engine = window.RfAiChartsEngine;
        const clean = String(sym || '').trim().toUpperCase();
        if (Engine && typeof Engine.resolveCurrentMonthOptionExpiry === 'function') {
            return Engine.resolveCurrentMonthOptionExpiry(null, clean, clean) || '';
        }
        const Digital = window.RfAiDigitalEngine;
        if (Digital && typeof Digital.resolveLedgerNearestExpiryMeta === 'function') {
            return Digital.resolveLedgerNearestExpiryMeta(clean, null, null, Date.now(), { strictNearest: true })?.expiry || '';
        }
        return '';
    }

    async function fetchMonthlyOptionChain(sym, explicitExpiry = '', cacheBust = null) {
        const clean = String(sym || '').trim().toUpperCase();
        if (!clean) return null;
        const Engine = window.RfAiChartsEngine;
        const parseIso = (v) => (Engine && typeof Engine.parseExpiryToIso === 'function')
            ? Engine.parseExpiryToIso(v)
            : String(v || '').trim();
        const targetIso = parseIso(explicitExpiry) || resolveMonthlyTargetExpiryIso(clean);
        const bustQs = cacheBust ? `&_t=${encodeURIComponent(cacheBust)}` : '';
        const url = targetIso
            ? `/api/option-chain?symbol=${encodeURIComponent(clean)}&expiry=${encodeURIComponent(targetIso)}&full=1${bustQs}`
            : `/api/option-chain?symbol=${encodeURIComponent(clean)}&full=1${bustQs}`;
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const tid = controller ? setTimeout(() => controller.abort(), 4000) : null;
        let res;
        try {
            res = await fetch(url, { cache: 'no-store', signal: controller ? controller.signal : undefined });
        } finally {
            if (tid) clearTimeout(tid);
        }
        if (!res.ok) return null;
        let data = await res.json();
        if (!data || !Array.isArray(data.rows) || data.rows.length === 0) return data || null;

        // If default or stale expiry returned, retry target/nearest active expiry from expiries[] (weekly for Indices, monthly for MCX/Stocks)
        const gotIso = parseIso(data.expiry || data.activeExpiry || '');
        const isUsd = String(data.currency || '').toUpperCase() === 'USD';
        const isIndexSym = /^(NIFTY|NIFTY50|SENSEX|BANKNIFTY|FINNIFTY|MIDCPNIFTY|BANKEX)$/i.test(clean);
        if (!isUsd && Array.isArray(data.expiries) && data.expiries.length > 0 && targetIso && gotIso !== targetIso) {
            const targetMonth = targetIso.slice(0, 7);
            const activeExps = data.expiries.map(parseIso).filter(Boolean).sort((a, b) => a.localeCompare(b));
            let retryIso = activeExps.includes(targetIso) ? targetIso : '';
            if (!retryIso && !explicitExpiry) {
                if (isIndexSym) {
                    retryIso = activeExps[0] || '';
                } else {
                    const sameMonth = activeExps.filter(iso => iso.slice(0, 7) === targetMonth);
                    if (sameMonth.length > 0) retryIso = sameMonth[sameMonth.length - 1];
                }
            }
            if (retryIso && retryIso !== gotIso) {
                const retryRes = await fetch(`/api/option-chain?symbol=${encodeURIComponent(clean)}&expiry=${encodeURIComponent(retryIso)}&full=1${bustQs}`, { cache: 'no-store' });
                if (retryRes.ok) {
                    const retryData = await retryRes.json();
                    if (retryData && Array.isArray(retryData.rows) && retryData.rows.length > 0) {
                        data = retryData;
                    }
                }
            }
        }
        return data;
    }

    const DEFAULT_SCRIPTS = [
        { oc: 'NIFTY', chart: '^NSEI', label: 'NIFTY 50' },
        { oc: 'BANKNIFTY', chart: '^NSEBANK', label: 'BANK NIFTY' },
        { oc: 'SENSEX', chart: '^BSESN', label: 'SENSEX' },
        { oc: 'GOLD', chart: 'GOLD_INR', label: 'GOLD (₹/10g)' },
        { oc: 'GOLDM', chart: 'GOLDM_INR', label: 'GOLD MINI (₹/10g)' },
        { oc: 'SILVER', chart: 'SILVER_INR', label: 'SILVER (₹/kg)' },
        { oc: 'SILVERM', chart: 'SILVERM_INR', label: 'SILVER MINI (₹/kg)' },
        { oc: 'RELIANCE', chart: 'RELIANCE.NS', label: 'RELIANCE' },
        { oc: 'HDFCBANK', chart: 'HDFCBANK.NS', label: 'HDFCBANK' },
        { oc: 'TCS', chart: 'TCS.NS', label: 'TCS' },
        { oc: 'ICICIBANK', chart: 'ICICIBANK.NS', label: 'ICICIBANK' },
        { oc: 'SBIN', chart: 'SBIN.NS', label: 'SBIN' },
        { oc: 'INFY', chart: 'INFY.NS', label: 'INFY' }
    ];

    const VALID_TFS = ['1m', '3m', '5m', '10m', '15m', '1h', '1d'];
    const CANDLE_CFG_STORAGE_KEY = 'rf_candle_ind_cfg_v2';

    const STANDARD_INDICATOR_META = [
        { key: 'emaCross', labelKey: 'aic_ind_ema', shortLabel: 'EMA(20,60)', colors: ['#22c55e', '#ef4444'] },
        { key: 'supertrend', labelKey: 'aic_ind_st', shortLabel: 'ST(7,2)', colors: ['#10b981', '#f43f5e'] },
        { key: 'vwap', labelKey: 'aic_ind_vwap', shortLabel: 'VWAP', colors: ['#facc15'] },
        { key: 'bb', labelKey: 'aic_ind_bb', shortLabel: 'BB(20,2)', colors: ['#38bdf8', '#f59e0b'] },
        { key: 'pivot', labelKey: 'aic_ind_pivot', shortLabel: 'Pivot', colors: ['#eab308'] },
        { key: 'volume', labelKey: 'aic_ind_vol', shortLabel: 'Vol', colors: ['#22c55e', '#ef4444'] }
    ];

    const CANDLE_BASIC_INDICATOR_META = [
        ...STANDARD_INDICATOR_META,
        { key: 'adx', labelKey: 'ccb_ind_adx', shortLabel: 'ADX(14 >22)', colors: ['#fbbf24'] }
    ];

    const DIGITAL_INDICATOR_META = [
        { key: 'vwap', labelKey: 'aid_ind_vwap', shortLabel: 'VWAP', colors: ['#facc15'] },
        { key: 'ema921', labelKey: 'aid_ind_ema921', shortLabel: 'EMA(9,21)', colors: ['#22d3ee', '#c084fc'] },
        { key: 'squeeze', labelKey: 'aid_ind_squeeze', shortLabel: 'BB+KC Squeeze', colors: ['#38bdf8', '#f472b6'] },
        { key: 'adxRsi', labelKey: 'aid_ind_adx_rsi', shortLabel: 'ADX(14)+RSI(14)', colors: ['#fbbf24', '#a855f7'] },
        { key: 'volume', labelKey: 'aid_ind_vol', shortLabel: 'VOL(1.5x)', colors: ['#22d3ee', '#f59e0b'] }
    ];

    function createAiWorkspace(wsConfig = {}) {
    const idPrefix = String(wsConfig.idPrefix || 'aic');
    const tabContentId = String(wsConfig.tabContentId || 'ai-charts-tab-content');
    const bodyFsClass = String(wsConfig.bodyFsClass || `${idPrefix}-grid-fullscreen`);
    const isDigital = wsConfig.mode === 'digital';
    const isCandleBasic = wsConfig.mode === 'candle_basic';
    const workspaceSource = isDigital ? 'ai_digital' : (isCandleBasic ? 'candle_chart_basic' : 'ai_charts');
    const INDICATORS_STORAGE_KEY = isDigital
        ? 'rf_ai_digital_indicators_v1'
        : (isCandleBasic ? 'rf_ccb_indicators_v1' : 'rf_ai_charts_indicators_v1');
    const PANE_INDICATORS_STORAGE_KEY = isDigital
        ? 'rf_ai_digital_pane_inds_v1'
        : (isCandleBasic ? 'rf_ccb_pane_inds_v1' : 'rf_ai_charts_pane_inds_v1');
    const SHOW_LINES_STORAGE_KEY = isDigital
        ? 'rf_ai_digital_show_ind_lines_v1'
        : (isCandleBasic ? 'rf_ccb_show_ind_lines_v1' : 'rf_ai_charts_show_ind_lines_v1');
    const INDICATOR_META = isDigital
        ? DIGITAL_INDICATOR_META
        : (isCandleBasic ? CANDLE_BASIC_INDICATOR_META : STANDARD_INDICATOR_META);
    const OPTIONAL_IND_KEYS = INDICATOR_META.map(m => m.key);

    function elId(suffix) {
        return `${idPrefix}-${suffix}`;
    }

    function getRootEl() {
        return document.getElementById(tabContentId);
    }

    function scopeQueryAll(selector) {
        const rootEl = getRootEl();
        return rootEl ? rootEl.querySelectorAll(selector) : [];
    }

    function loadOptionalIndicators() {
        const defaults = {};
        if (isCandleBasic) {
            const saved = readSavedCandleIndicators();
            OPTIONAL_IND_KEYS.forEach(k => { defaults[k] = saved[k] !== false; });
        } else {
            OPTIONAL_IND_KEYS.forEach(k => { defaults[k] = isDigital; });
        }
        try {
            const raw = localStorage.getItem(INDICATORS_STORAGE_KEY);
            if (!raw) return defaults;
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                OPTIONAL_IND_KEYS.forEach(k => {
                    if (typeof parsed[k] === 'boolean') defaults[k] = parsed[k];
                });
            }
        } catch (_) {}
        return defaults;
    }

    function saveOptionalIndicators(indMap) {
        try {
            const payload = {};
            OPTIONAL_IND_KEYS.forEach(k => {
                payload[k] = Boolean(indMap && indMap[k]);
            });
            localStorage.setItem(INDICATORS_STORAGE_KEY, JSON.stringify(payload));
        } catch (_) {}
    }

    function loadShowOverlayLines() {
        const defaultVal = !isCandleBasic;
        try {
            const raw = localStorage.getItem(SHOW_LINES_STORAGE_KEY);
            if (raw === 'true') return true;
            if (raw === 'false') return false;
        } catch (_) {}
        return defaultVal;
    }

    function saveShowOverlayLines(val) {
        try {
            localStorage.setItem(SHOW_LINES_STORAGE_KEY, val ? 'true' : 'false');
        } catch (_) {}
    }

    function loadPaneCustomIndicatorsMap() {
        try {
            const raw = localStorage.getItem(PANE_INDICATORS_STORAGE_KEY);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return (parsed && typeof parsed === 'object') ? parsed : {};
        } catch (_) {
            return {};
        }
    }

    function savePaneCustomIndicatorsMap() {
        try {
            const out = {};
            state.panes.forEach((p, idx) => {
                if (p && p.customIndicators && typeof p.customIndicators === 'object') {
                    const clean = {};
                    OPTIONAL_IND_KEYS.forEach(k => {
                        clean[k] = Boolean(p.customIndicators[k]);
                    });
                    out[String(p.slotIndex ?? idx)] = clean;
                }
            });
            localStorage.setItem(PANE_INDICATORS_STORAGE_KEY, JSON.stringify(out));
        } catch (_) {}
    }

    function readSavedCandleIndicators() {
        if (isDigital) {
            return { vwap: true, ema921: true, squeeze: true, adxRsi: true, volume: true };
        }
        const fallbackAll = isCandleBasic
            ? { emaCross: true, supertrend: true, vwap: true, bb: true, pivot: true, volume: true, adx: true }
            : { emaCross: true, supertrend: true, vwap: true, bb: true, pivot: true, volume: true };
        try {
            const Engine = window.RfAiChartsEngine;
            if (Engine?.extractSavedCandleIndicatorSelection) {
                const liveState = window.candleTabState?.indicators;
                const liveCfg = window.candleTabState?.indicatorConfig;
                const withAdx = (base, srcObj) => {
                    if (!isCandleBasic) return base;
                    const adxEntry = srcObj?.adx;
                    const adxEnabled = typeof adxEntry === 'boolean'
                        ? adxEntry
                        : (adxEntry && typeof adxEntry === 'object' && typeof adxEntry.enabled === 'boolean'
                            ? adxEntry.enabled
                            : true);
                    return { ...base, adx: adxEnabled };
                };
                if (window.candleTabState?.initialized && liveState && typeof liveState === 'object') {
                    return withAdx(Engine.extractSavedCandleIndicatorSelection(liveState), liveState);
                }
                const raw = localStorage.getItem(CANDLE_CFG_STORAGE_KEY);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === 'object') {
                        return withAdx(Engine.extractSavedCandleIndicatorSelection(parsed), parsed);
                    }
                }
                if (liveState && typeof liveState === 'object') {
                    return withAdx(Engine.extractSavedCandleIndicatorSelection(liveState), liveState);
                }
                if (liveCfg && typeof liveCfg === 'object') {
                    return withAdx(Engine.extractSavedCandleIndicatorSelection(liveCfg), liveCfg);
                }
            }
        } catch (_) {}
        return fallbackAll;
    }

    const state = {
        initialized: false,
        active: false,
        layout: 'single', // 'single' | 'split' | 'grid' | 'cascade'
        showOptionChain: false,
        minProfitPts: 50,
        maxProfitPts: 100,
        indicators: loadOptionalIndicators(),
        showOverlayLines: loadShowOverlayLines(),
        catalog: [],
        catalogLoaded: false,
        ocSymbol: 'NIFTY',
        ocExpiry: '',
        ocRange: '12',
        ocLastData: null,
        ocCacheBySymbol: new Map(), // ocSym -> latest Option Chain API payload
        ocInFlightBySymbol: new Map(), // ocSym -> Promise
        ocFetchInFlight: false,
        ocSeq: 0,
        ocPollTimer: null,
        chartTickTimer: null,
        chartHistoryTimer: null,
        tickPollInFlight: false,
        latestStreamMap: null,
        marketStatesBySym: {},
        gridFullscreen: false,
        gridInitializedOnce: false,
        panes: [], // Array of PaneState
        activePaneId: null,
        maximizedPaneId: null,
        nextPaneSeq: 1,
        topZIndex: 20,
        pinnedOptionByPane: new Map() // paneId -> { symbol, expiry, strike, optType, ltp, iv, oi }
    };

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function tr(key, params) {
        if (window.RfI18n && typeof window.RfI18n.t === 'function') {
            return window.RfI18n.t(key, params);
        }
        return key;
    }

    function ocToChartSymbol(ocSym) {
        const clean = String(ocSym || 'NIFTY').trim().toUpperCase();
        if (clean === 'NIFTY' || clean === 'NIFTY50' || clean === '^NSEI') return '^NSEI';
        if (clean === 'BANKNIFTY' || clean === '^NSEBANK') return '^NSEBANK';
        if (clean === 'SENSEX' || clean === '^BSESN') return '^BSESN';
        if (clean === 'GOLD' || clean === 'GOLD_INR') return 'GOLD_INR';
        if (clean === 'GOLDM' || clean === 'GOLDM_INR' || clean === 'GOLDMINI' || clean === 'GOLD MINI') return 'GOLDM_INR';
        if (clean === 'SILVER' || clean === 'SILVER_INR') return 'SILVER_INR';
        if (clean === 'SILVERM' || clean === 'SILVERM_INR' || clean === 'SILVERMINI' || clean === 'SILVER MINI') return 'SILVERM_INR';
        if (clean === 'FINNIFTY') return 'NIFTY_FIN_SERVICE.NS';
        if (clean === 'MIDCPNIFTY') return 'NIFTY_MID_SELECT.NS';
        if (clean === 'NASDAQ' || clean === '^IXIC') return '^IXIC';
        if (clean === 'HANGSENG' || clean === '^HSI') return '^HSI';
        if (clean.endsWith('.NS') || clean.endsWith('.BO') || clean.startsWith('^') || clean.includes('=')) {
            return clean;
        }
        return `${clean}.NS`;
    }

    function chartToOcSymbol(chartSym) {
        const clean = String(chartSym || '^NSEI').trim().toUpperCase();
        if (clean === '^NSEI' || clean === 'NIFTY50') return 'NIFTY';
        if (clean === '^NSEBANK') return 'BANKNIFTY';
        if (clean === '^BSESN') return 'SENSEX';
        if (clean === 'GOLD_INR' || clean === 'GC=F') return 'GOLD';
        if (clean === 'GOLDM_INR' || clean === 'GOLDM') return 'GOLDM';
        if (clean === 'SILVER_INR' || clean === 'SI=F') return 'SILVER';
        if (clean === 'SILVERM_INR' || clean === 'SILVERM') return 'SILVERM';
        if (clean === '^IXIC') return 'NASDAQ';
        if (clean === '^HSI') return 'HANGSENG';
        return clean.replace(/\.(NS|BO)$/i, '');
    }

    function getMcxExpiryKeyForChartSym(chartSym) {
        const s = String(chartSym || '').toUpperCase();
        if (s === 'GOLD_INR') return 'gold';
        if (s === 'GOLDM_INR') return 'goldMini';
        if (s === 'SILVER_INR') return 'silver';
        if (s === 'SILVERM_INR') return 'silverMini';
        return '';
    }

    function getScriptDisplayLabel(ocSym) {
        const clean = String(ocSym || 'NIFTY').toUpperCase();
        const found = DEFAULT_SCRIPTS.find(s => s.oc === clean);
        if (found) return found.label;
        const cat = state.catalog.find(c => String(c.symbol).toUpperCase() === clean);
        return cat ? `${clean}` : clean;
    }

    function isLightTheme() {
        return document.documentElement.getAttribute('data-theme') === 'light';
    }

    function getDecimalsForChart(chartSym) {
        if (window.RfAiChartsEngine?.getPrecisionForSymbol) {
            return window.RfAiChartsEngine.getPrecisionForSymbol(chartSym);
        }
        const s = String(chartSym || '').toUpperCase();
        if (s === 'GOLD_INR' || s === 'GOLDM_INR' || s === 'SILVER_INR' || s === 'SILVERM_INR') return 0;
        return 2;
    }

    function fmtCompactOi(val) {
        const n = Number(val);
        if (!Number.isFinite(n) || n === 0) return '-';
        if (Math.abs(n) >= 1e5) return `${(n / 1e5).toFixed(2)}L`;
        if (Math.abs(n) >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
        return String(Math.round(n));
    }

    function fmtTimeShort(unixSec) {
        const sec = Number(unixSec);
        if (!Number.isFinite(sec) || sec <= 0) return '--';
        const d = new Date(sec * 1000);
        return d.toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
            timeZone: 'Asia/Kolkata'
        }).toUpperCase();
    }

    function fmtHoverDateTime(unixSec, interval) {
        const sec = Number(unixSec);
        if (!Number.isFinite(sec) || sec <= 0) return '--';
        const d = new Date(sec * 1000);
        const datePart = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' });
        if (interval === '1d') return datePart;
        const timePart = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
        return `${datePart} ${timePart}`;
    }

    function formatSignalResultLabel(sig) {
        if (!sig) return isDigital ? 'OPEN' : tr('aic_res_active');
        if (sig.status === 'TARGET_HIT') {
            const lvl = Number(sig.targetHitLevel) || (sig.tgt2Hit ? 2 : 1);
            return lvl >= 2 ? tr('aic_res_tgt2_achieved') : tr('aic_res_tgt1_achieved');
        }
        if (sig.status === 'SL_HIT') return tr('aic_res_sl_triggered');
        return isDigital ? 'OPEN' : tr('aic_res_active');
    }

    function syncToolbarProfitBandInputs(chartSymbol) {
        const Engine = window.RfAiChartsEngine;
        if (!Engine || typeof Engine.getEffectiveProfitBand !== 'function') return;
        const band = Engine.getEffectiveProfitBand(chartSymbol, state.minProfitPts, state.maxProfitPts);
        const minInp = document.getElementById(elId('min-pts'));
        const maxInp = document.getElementById(elId('max-pts'));
        if (minInp && Number.isFinite(band?.minProfitPts)) minInp.value = String(band.minProfitPts);
        if (maxInp && Number.isFinite(band?.maxProfitPts)) maxInp.value = String(band.maxProfitPts);
    }

    // =========================================================================
    // Catalog Loading & Universal Script Search (NIFTY, BANKNIFTY, SENSEX,
    // GOLD, SILVER + All NSE Stocks)
    // =========================================================================
    async function loadScriptsCatalog(query = '') {
        try {
            const url = query
                ? `/api/option-chain?action=scripts&q=${encodeURIComponent(query)}`
                : '/api/option-chain?action=scripts';
            const res = await fetch(url);
            if (!res.ok) return;
            const data = await res.json();
            const indices = Array.isArray(data.indices) ? data.indices : [];
            const commodities = Array.isArray(data.commodities) ? data.commodities : [];
            const stocks = Array.isArray(data.stocks) ? data.stocks : [];
            state.catalog = [...indices, ...commodities, ...stocks];

            const datalist = document.getElementById(elId('scripts-datalist'));
            if (datalist) {
                datalist.innerHTML = state.catalog.map(item =>
                    `<option value="${escapeHtml(item.symbol)}">${escapeHtml(item.name || item.symbol)}</option>`
                ).join('');
            }

            const withLot = (label, sym) => {
                const fn = window.RfOptionLotSize?.appendTag || window.RfAiChartsEngine?.appendLotSizeTag;
                return typeof fn === 'function' ? fn(label, sym) : label;
            };

            const sel = document.getElementById(elId('oc-symbol-select'));
            if (sel && !state.catalogLoaded) {
                state.catalogLoaded = true;
                const cur = state.ocSymbol || 'NIFTY';
                let html = '';
                if (indices.length) {
                    html += '<optgroup label="Indices (સૂચકાંક)">' +
                        indices.map(i => `<option value="${escapeHtml(i.symbol)}">${escapeHtml(withLot(`${i.symbol} — ${i.name || i.symbol}`, i.symbol))}</option>`).join('') +
                        '</optgroup>';
                }
                if (commodities.length) {
                    html += '<optgroup label="Commodities (સોનું / ચાંદી)">' +
                        commodities.map(c => `<option value="${escapeHtml(c.symbol)}">${escapeHtml(withLot(`${c.symbol} — ${c.name || c.symbol}`, c.symbol))}</option>`).join('') +
                        '</optgroup>';
                }
                if (stocks.length) {
                    html += '<optgroup label="All NSE Scripts (તમામ NSE સ્ક્રીપ્ટ)">' +
                        stocks.map(s => `<option value="${escapeHtml(s.symbol)}">${escapeHtml(withLot(`${s.symbol} — ${s.name || s.symbol}`, s.symbol))}</option>`).join('') +
                        '</optgroup>';
                }
                if (html) {
                    sel.innerHTML = html;
                    ensureSelectOption(sel, cur);
                }
                // Refresh per-pane dropdowns too
                state.panes.forEach(p => syncPaneSymbolSelect(p));
            }
        } catch (err) {
            console.warn('[AI Charts] Catalog fetch error:', err?.message || err);
        }
    }

    function ensureSelectOption(selectEl, sym) {
        if (!selectEl || !sym) return;
        const clean = String(sym).trim().toUpperCase();
        const exists = Array.from(selectEl.options).some(o => o.value.toUpperCase() === clean);
        if (!exists) {
            const opt = document.createElement('option');
            opt.value = clean;
            const fn = window.RfOptionLotSize?.appendTag || window.RfAiChartsEngine?.appendLotSizeTag;
            opt.textContent = typeof fn === 'function' ? fn(clean, clean) : clean;
            selectEl.insertBefore(opt, selectEl.firstChild);
        }
        selectEl.value = clean;
    }

    function buildPaneSelectOptionsHtml(selectedOcSym) {
        const clean = String(selectedOcSym || 'NIFTY').toUpperCase();
        const seen = new Set();
        const opts = [];
        const withLot = (label, sym) => {
            const fn = window.RfOptionLotSize?.appendTag || window.RfAiChartsEngine?.appendLotSizeTag;
            return typeof fn === 'function' ? fn(label, sym) : label;
        };
        const add = (val, label) => {
            const k = String(val).toUpperCase();
            if (seen.has(k)) return;
            seen.add(k);
            opts.push(`<option value="${escapeHtml(k)}"${k === clean ? ' selected' : ''}>${escapeHtml(withLot(label, k))}</option>`);
        };
        DEFAULT_SCRIPTS.forEach(s => add(s.oc, `${s.label} (${s.oc})`));
        state.catalog.forEach(item => add(item.symbol, `${item.symbol}`));
        if (!seen.has(clean)) add(clean, clean);
        return opts.join('');
    }

    function syncPaneSymbolSelect(pane) {
        if (!pane || !pane.el) return;
        const sel = pane.el.querySelector('.aic-pane-sym-select');
        if (!sel) return;
        sel.innerHTML = buildPaneSelectOptionsHtml(pane.ocSymbol);
        ensureSelectOption(sel, pane.ocSymbol);
    }

    function getPaneOptionChainData(pane) {
        if (!pane) return null;
        const sym = String(pane.ocSymbol || '').trim().toUpperCase();
        if (!sym) return null;
        const cached = state.ocCacheBySymbol.get(sym);
        if (cached && Array.isArray(cached.rows) && cached.rows.length > 0) return cached;
        if (state.ocLastData && String(state.ocLastData.symbol || '').toUpperCase() === sym) {
            return state.ocLastData;
        }
        return null;
    }

    function refreshPanesAfterOptionChainUpdate(sym, data) {
        if (!sym || !data) return;
        const cleanSym = String(sym).trim().toUpperCase();
        const Engine = window.RfAiChartsEngine;
        const nextExp = (Engine && typeof Engine.resolveCurrentMonthOptionExpiry === 'function')
            ? Engine.resolveCurrentMonthOptionExpiry(data, '', cleanSym)
            : String(data.expiry || data.activeExpiry || '');
        state.panes.forEach(p => {
            if (!p || p.ocSymbol !== cleanSym) return;
            const expiryChanged = Boolean(p.ocSyncedExpiry && nextExp && p.ocSyncedExpiry !== nextExp);
            const firstSync = !p.ocSyncedExpiry;
            if (expiryChanged) {
                p.lockedOptEntryBySigId?.clear();
                p.customOptionStrike = null;
            }
            p.ocSyncedExpiry = nextExp || 'live';
            // Always pre-stamp closed candles FIRST with this Option Chain snapshot so signal windows read the exact same stamped OHLC as Hover HUD
            preStampPaneClosedCandles(p, data);
            const hasStalePreOcCard = Array.isArray(p.signalRecords) && p.signalRecords.some(rec => rec?.el?.dataset?.optLive === '0');
            if (firstSync || expiryChanged || hasStalePreOcCard) {
                p.ocReadyVersion = (p.ocReadyVersion || 0) + 1;
                p.lastSignalSig = '';
                p.lastHudRenderKey = '';
                if (p.lastAnalysis) {
                    const dec = getDecimalsForChart(p.chartSymbol);
                    updatePaneHeaderAndStrip(p, p.lastAnalysis, dec);
                    syncPaneSignalWindowsDom(p, p.lastAnalysis.signals, dec);
                }
            }
            // Always tick the side-by-side Call/Put price series axis live on every Option Chain update
            schedulePaneOptionAxisRender(p);
        });
    }

    async function ensurePaneOptionChain(pane, forceRefresh = false) {
        if (!pane) return null;
        const sym = String(pane.ocSymbol || '').trim().toUpperCase();
        if (!sym) return null;
        const existing = state.ocCacheBySymbol.get(sym);
        if (!forceRefresh && existing && Array.isArray(existing.rows) && existing.rows.length > 0) {
            if (!pane.ocSyncedExpiry) {
                refreshPanesAfterOptionChainUpdate(sym, existing);
            }
            return existing;
        }
        if (state.ocInFlightBySymbol.has(sym)) {
            return state.ocInFlightBySymbol.get(sym);
        }
        const promise = (async () => {
            try {
                // Always fetch the current-month monthly Option Chain matching chart suggestions & scanner
                const data = await fetchMonthlyOptionChain(sym);
                if (data && Array.isArray(data.rows) && data.rows.length > 0) {
                    state.ocCacheBySymbol.set(sym, data);
                    refreshPanesAfterOptionChainUpdate(sym, data);
                    if (typeof window.__rfPublishLiveOptionChain === 'function') {
                        window.__rfPublishLiveOptionChain(sym, data);
                    }
                    return data;
                }
            } catch (_) {
                return null;
            } finally {
                state.ocInFlightBySymbol.delete(sym);
            }
            return null;
        })();
        state.ocInFlightBySymbol.set(sym, promise);
        return promise;
    }

    function getSignalOptionPlan(pane, sig) {
        const Engine = window.RfAiChartsEngine;
        if (!Engine || typeof Engine.buildOptionSuggestionPlan !== 'function' || !sig) {
            return null;
        }
        const ocData = getPaneOptionChainData(pane);
        const isBuySignal = sig.direction === 'BUY';
        const sigCandle = pane?.candleByTime?.get(sig.signalTime);
        const candleClose = sigCandle ? Number(sigCandle.close) : null;
        const chartSym = pane?.chartSymbol || sig.symbol || '^NSEI';
        const ocSym = pane?.ocSymbol || '';

        // Ensure the signal candle's exact ATM Option OHLC is resolved/stamped identically to Hover HUD
        // using the exact same shared pane.stampedCandleOptByTime store & liveSpot/isClosedBar logic.
        let stampedOhlc = null;
        if (sigCandle && pane && typeof Engine.resolveStampedCandleAtmOptionOhlc === 'function') {
            const stampCtx = getPaneCandleStampContext(pane, ocData);
            const lastBar = pane.candles?.length > 0 ? pane.candles[pane.candles.length - 1] : null;
            const mState = String(pane.marketState || state.marketStatesBySym?.[chartSym] || '').toUpperCase();
            const isClosedBar = mState === 'CLOSED' || !lastBar || Number(sig.signalTime) < Number(lastBar.time);
            const liveSpot = (Number.isFinite(Number(pane.livePrice)) && Number(pane.livePrice) > 0)
                ? Number(pane.livePrice)
                : (lastBar ? Number(lastBar.close) : candleClose);
            const resolved = Engine.resolveStampedCandleAtmOptionOhlc({
                bar: sigCandle,
                barTimeSec: sig.signalTime,
                stampMap: stampCtx?.map || null,
                stampStorageKey: stampCtx?.key || '',
                ocData,
                chartSymbol: chartSym,
                liveSpot,
                ocSymbol: ocSym,
                isClosedBar,
                persist: isClosedBar
            });
            stampedOhlc = resolved?.stampedOhlc || null;
        }

        const candLeg = stampedOhlc ? (isBuySignal ? stampedOhlc.ce : stampedOhlc.pe) : null;
        const rawLocked = pane?.lockedOptEntryBySigId?.get(sig.id);
        const lockedMeta = rawLocked && typeof rawLocked === 'object'
            ? rawLocked
            : (Number.isFinite(Number(rawLocked)) ? { entry: Number(rawLocked), atmStrike: 0, isLiveOc: true, fromStamped: false } : null);

        let lockedEntry = lockedMeta?.entry;
        const forcedAtmStrike = stampedOhlc?.atmStrike || null;

        // Guarantee 100% parity: Suggestion Window Entry Price & Strike ALWAYS equal the stamped candle Close & ATM strike!
        if (candLeg && Number.isFinite(Number(candLeg.close)) && Number(candLeg.close) > 0) {
            lockedEntry = candLeg.close;
        }

        const DigitalApi = window.RfAiDigitalEngine;
        const cleanOcSym = getScriptCodeForChart(ocSym || chartSym);
        let authRecord = null;
        if (DigitalApi && typeof DigitalApi.matchSignalWithLedgerRecord === 'function') {
            if (pane?.clickedFocusPlan) {
                const cSym = getScriptCodeForChart(pane.clickedFocusPlan.scriptCode || pane.clickedFocusPlan.symbolCode || pane.clickedFocusPlan.symbol || cleanOcSym);
                if ((!cSym || cSym === cleanOcSym) && DigitalApi.matchSignalWithLedgerRecord(sig, pane.clickedFocusPlan, workspaceSource)) {
                    authRecord = pane.clickedFocusPlan;
                }
            }
            if (!authRecord && typeof getAiDigitalMasterLedger === 'function') {
                const ledger = getAiDigitalMasterLedger();
                if (Array.isArray(ledger) && ledger.length > 0) {
                    authRecord = ledger.find(r =>
                        r &&
                        getScriptCodeForChart(r.scriptCode || r.symbol) === cleanOcSym &&
                        DigitalApi.matchSignalWithLedgerRecord(sig, r, workspaceSource) &&
                        !(typeof DigitalApi.isCorruptedCrossExpiryOptionRecord === 'function' && DigitalApi.isCorruptedCrossExpiryOptionRecord(r))
                    ) || null;
                }
            }
            if (!authRecord && typeof window.__rfGetNotificationMsgLog === 'function') {
                const notifs = window.__rfGetNotificationMsgLog();
                if (Array.isArray(notifs) && notifs.length > 0) {
                    authRecord = notifs.find(r =>
                        r &&
                        getScriptCodeForChart(r.symbolCode || r.symbol || r.scriptName) === cleanOcSym &&
                        DigitalApi.matchSignalWithLedgerRecord(sig, r, workspaceSource) &&
                        !(typeof DigitalApi.isCorruptedCrossExpiryOptionRecord === 'function' && DigitalApi.isCorruptedCrossExpiryOptionRecord(r))
                    ) || null;
                }
            }
        }

        let plan = Engine.buildOptionSuggestionPlan(
            sig,
            ocData,
            chartSym,
            ocSym,
            lockedEntry,
            candleClose,
            forcedAtmStrike
        );
        if (authRecord && DigitalApi && typeof DigitalApi.buildLockedOptionPlanFromRecord === 'function') {
            const parseRecMoney = (val) => {
                if (typeof val === 'number' && Number.isFinite(val)) return val;
                const n = Number(String(val ?? '').replace(/[₹,\s]/g, ''));
                return Number.isFinite(n) ? n : NaN;
            };
            const recEntryNum = parseRecMoney(authRecord.optEntry ?? authRecord.entry);
            const hasLiveCandLeg = Boolean(candLeg && stampedOhlc?.isLiveOc && Number.isFinite(Number(candLeg.low)) && Number.isFinite(Number(candLeg.high)) && Number.isFinite(Number(candLeg.close)) && Number(candLeg.close) > 0);
            const candTol = hasLiveCandLeg ? Math.max(0.25, Number(candLeg.close) * 0.01) : 0;
            const isOutOfCandleRange = Boolean(
                hasLiveCandLeg &&
                Number.isFinite(recEntryNum) &&
                (recEntryNum < Number(candLeg.low) - candTol || recEntryNum > Number(candLeg.high) + candTol)
            );
            const isPreOcStaleRecord = Boolean(hasLiveCandLeg && authRecord.isLiveOc === false);
            if (isOutOfCandleRange || isPreOcStaleRecord) {
                if (plan && typeof window.__rfRepairOutOfRangeRecord === 'function') {
                    window.__rfRepairOutOfRangeRecord(authRecord, plan, sig, cleanOcSym || chartSym, workspaceSource);
                }
            } else {
                plan = DigitalApi.buildLockedOptionPlanFromRecord(authRecord, plan, chartSym);
            }
        }
        if (plan && pane?.lockedOptEntryBySigId) {
            const shouldLock = Boolean(plan.isLockedRecordPlan || (stampedOhlc ? stampedOhlc.isLiveOc : plan.isLiveOc));
            if (shouldLock) {
                pane.lockedOptEntryBySigId.set(sig.id, {
                    entry: plan.optEntry,
                    atmStrike: plan.atmStrike,
                    isLiveOc: Boolean(plan.isLockedRecordPlan || (stampedOhlc ? stampedOhlc.isLiveOc : plan.isLiveOc)),
                    fromStamped: Boolean(stampedOhlc)
                });
            }
        }
        return plan;
    }

    // =========================================================================
    // Live Call / Put Option Chain Panel with Expiry Date Selection
    // =========================================================================
    async function fetchAiOptionChain(forceSym, forceExpiry) {
        const isExplicit = forceSym !== undefined || forceExpiry !== undefined;
        if (state.ocFetchInFlight && !isExplicit) return;
        const sym = String(forceSym ?? state.ocSymbol ?? 'NIFTY').trim().toUpperCase();
        const exp = forceExpiry !== undefined ? String(forceExpiry || '') : String(state.ocExpiry || '');

        const mySeq = ++state.ocSeq;
        state.ocFetchInFlight = true;
        const statusEl = document.getElementById(elId('oc-status'));
        if (isExplicit && statusEl) {
            statusEl.textContent = tr('aic_oc_loading', { sym });
        }

        try {
            const url = `/api/option-chain?symbol=${encodeURIComponent(sym)}&expiry=${encodeURIComponent(exp)}&full=1`;
            const res = await fetch(url, { cache: 'no-store' });
            const data = await res.json();
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
            if (mySeq !== state.ocSeq) return;
            state.ocLastData = data;
            if (data && Array.isArray(data.rows) && data.rows.length > 0) {
                const Engine = window.RfAiChartsEngine;
                const nearestExpIso = (Engine && typeof Engine.resolveCurrentMonthOptionExpiry === 'function')
                    ? Engine.resolveCurrentMonthOptionExpiry(data, sym, sym)
                    : '';
                const fetchedExpIso = (Engine && typeof Engine.parseExpiryToIso === 'function')
                    ? Engine.parseExpiryToIso(data.expiry || data.activeExpiry || '')
                    : String(data.expiry || data.activeExpiry || '').trim();
                const isNearestChain = !exp || !nearestExpIso || !fetchedExpIso || fetchedExpIso === nearestExpIso;
                if (isNearestChain) {
                    state.ocCacheBySymbol.set(sym, data);
                    refreshPanesAfterOptionChainUpdate(sym, data);
                    if (typeof window.__rfPublishLiveOptionChain === 'function') {
                        window.__rfPublishLiveOptionChain(sym, data);
                    }
                }
            }
            renderAiOptionChain(data);
        } catch (err) {
            if (mySeq !== state.ocSeq) return;
            if (statusEl) {
                statusEl.textContent = `${sym} Option Chain unavailable (${err?.message || 'retrying'})`;
            }
        } finally {
            if (mySeq === state.ocSeq) state.ocFetchInFlight = false;
        }
    }

    function renderAiOptionChain(data) {
        if (!data) return;
        const expirySel = document.getElementById(elId('expiry-select'));
        const rawExpiries = Array.isArray(data.expiries)
            ? data.expiries
            : (Array.isArray(data.expiryDates) ? data.expiryDates : []);
        const activeExpiry = data.expiry || data.activeExpiry || rawExpiries[0] || '';
        const expiries = rawExpiries.length > 0
            ? rawExpiries
            : (activeExpiry ? [activeExpiry] : []);

        if (expirySel && expiries.length > 0) {
            const sig = `${data.symbol}|${expiries.join(',')}`;
            if (expirySel.dataset.sig !== sig) {
                expirySel.dataset.sig = sig;
                expirySel.innerHTML = expiries.map(d =>
                    `<option value="${escapeHtml(d)}"${d === activeExpiry ? ' selected' : ''}>${escapeHtml(d)}</option>`
                ).join('');
            }
            if (activeExpiry) {
                expirySel.value = activeExpiry;
                state.ocExpiry = activeExpiry;
            }
        }

        const spotEl = document.getElementById(elId('oc-spot'));
        const atmEl = document.getElementById(elId('oc-atm'));
        const pcrEl = document.getElementById(elId('oc-pcr'));
        const statusEl = document.getElementById(elId('oc-status'));
        const currencyPrefix = data.currency === 'USD' ? '$' : '₹';
        const mcxInr = data.mcxInr && Number.isFinite(Number(data.mcxInr.price)) && Number(data.mcxInr.price) > 0
            ? data.mcxInr
            : null;

        const isUsdEtfFallback = data.currency === 'USD' && Boolean(mcxInr);

        if (spotEl) {
            if (isUsdEtfFallback) {
                spotEl.textContent = `₹${fmtNum(mcxInr.price, 0)}`;
                spotEl.title = `MCX ${mcxInr.contractSymbol || data.symbol} Exp ${mcxInr.expiry || '--'} (/${mcxInr.unit || '10g'}) · ETF Ref ${currencyPrefix}${fmtNum(data.spotPrice, 2)}`;
            } else if (mcxInr) {
                spotEl.textContent = `₹${fmtNum(data.spotPrice, 0)}`;
                spotEl.title = `MCX ${mcxInr.contractSymbol || data.symbol} Exp ${activeExpiry || mcxInr.expiry || '--'} (/${mcxInr.unit || 'kg'})`;
            } else {
                spotEl.textContent = `${currencyPrefix}${fmtNum(data.spotPrice, 2)}`;
                spotEl.title = '';
            }
        }
        if (atmEl) atmEl.textContent = fmtNum(data.atmStrike, 0);

        let pcrVal = Number(data.pcr ?? data.summary?.pcr);
        if (!Number.isFinite(pcrVal) || pcrVal <= 0) {
            const ceOiAll = Number(data.summary?.totalCeOiAll || 0);
            const peOiAll = Number(data.summary?.totalPeOiAll || 0);
            if (ceOiAll > 0 && peOiAll > 0) {
                pcrVal = peOiAll / ceOiAll;
            }
        }
        if (pcrEl) {
            pcrEl.textContent = Number.isFinite(pcrVal) && pcrVal > 0 ? pcrVal.toFixed(2) : '--';
            pcrEl.className = 'aic-oc-metric-val ' + (pcrVal >= 1.1 ? 'is-bull' : (pcrVal > 0 && pcrVal <= 0.8 ? 'is-bear' : ''));
        }
        if (statusEl) {
            if (isUsdEtfFallback) {
                statusEl.textContent = `${data.symbol} MCX Exp ${mcxInr.expiry || '--'} · ETF ${currencyPrefix}${fmtNum(data.spotPrice, 2)} (Opt Exp ${activeExpiry || '--'})`;
            } else {
                statusEl.textContent = `${data.symbol} · Exp ${activeExpiry || '--'} · ${data.source || 'Live'}`;
            }
        }

        const rows = Array.isArray(data.rows) ? data.rows : [];
        const tbody = document.getElementById(elId('oc-tbody'));
        if (!tbody) return;

        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="9" class="aic-oc-empty">${escapeHtml(tr('aic_oc_empty'))}</td></tr>`;
            return;
        }

        // Slice rows around ATM based on selected strike window
        let displayRows = rows;
        const rangeMode = state.ocRange || '12';
        if (rangeMode !== 'all') {
            const half = Math.max(6, Number(rangeMode) || 12);
            const atmIdx = rows.findIndex(r => r.isAtm);
            const center = atmIdx >= 0 ? atmIdx : Math.floor(rows.length / 2);
            displayRows = rows.slice(Math.max(0, center - half), Math.min(rows.length, center + half + 1));
        }

        const symUpper = String(data.symbol || state.ocSymbol || 'NIFTY').toUpperCase();
        const html = displayRows.map(r => {
            const isAtm = Boolean(r.isAtm);
            const ceItm = r.callMoneyness === 'ITM';
            const peItm = r.putMoneyness === 'ITM';
            return `<tr class="${isAtm ? 'aic-atm-row' : ''}">` +
                `<td class="aic-num ${ceItm ? 'aic-itm-ce' : ''}">${fmtCompactOi(r.ceOi)}</td>` +
                `<td class="aic-num ${ceItm ? 'aic-itm-ce' : ''}">${fmtCompactOi(r.ceVolume)}</td>` +
                `<td class="aic-num ${ceItm ? 'aic-itm-ce' : ''}">${r.ceIv > 0 ? r.ceIv.toFixed(1) + '%' : '-'}</td>` +
                `<td class="aic-num aic-ltp-cell is-ce ${ceItm ? 'aic-itm-ce' : ''}" data-aic-opt="CE" data-sym="${escapeHtml(symUpper)}" data-strike="${r.strike}" data-ltp="${r.ceLtp}" data-iv="${r.ceIv || 0}" data-oi="${r.ceOi || 0}" title="Click to pin ${symUpper} ${r.strike} CE on AI Chart">` +
                    `<button type="button" class="aic-ltp-btn is-ce">${fmtNum(r.ceLtp, 2)}</button>` +
                `</td>` +
                `<td class="aic-strike-cell ${isAtm ? 'is-atm' : ''}">${fmtNum(r.strike, 0)}${isAtm ? '<span class="aic-atm-tag">ATM</span>' : ''}</td>` +
                `<td class="aic-num aic-ltp-cell is-pe ${peItm ? 'aic-itm-pe' : ''}" data-aic-opt="PE" data-sym="${escapeHtml(symUpper)}" data-strike="${r.strike}" data-ltp="${r.peLtp}" data-iv="${r.peIv || 0}" data-oi="${r.peOi || 0}" title="Click to pin ${symUpper} ${r.strike} PE on AI Chart">` +
                    `<button type="button" class="aic-ltp-btn is-pe">${fmtNum(r.peLtp, 2)}</button>` +
                `</td>` +
                `<td class="aic-num ${peItm ? 'aic-itm-pe' : ''}">${r.peIv > 0 ? r.peIv.toFixed(1) + '%' : '-'}</td>` +
                `<td class="aic-num ${peItm ? 'aic-itm-pe' : ''}">${fmtCompactOi(r.peVolume)}</td>` +
                `<td class="aic-num ${peItm ? 'aic-itm-pe' : ''}">${fmtCompactOi(r.peOi)}</td>` +
                `</tr>`;
        }).join('');

        tbody.innerHTML = html;

        // Also update pinned strike LTP on any open pane if matching
        state.panes.forEach(pane => {
            const pinned = state.pinnedOptionByPane.get(pane.id);
            if (!pinned || pinned.symbol !== symUpper) return;
            const matchRow = rows.find(r => Number(r.strike) === Number(pinned.strike));
            if (matchRow) {
                pinned.ltp = pinned.optType === 'CE' ? matchRow.ceLtp : matchRow.peLtp;
                pinned.iv = pinned.optType === 'CE' ? matchRow.ceIv : matchRow.peIv;
                pinned.oi = pinned.optType === 'CE' ? matchRow.ceOi : matchRow.peOi;
                updatePanePinnedStrikeBadge(pane);
            }
        });
    }

    function selectOptionChainScript(rawSym, syncActivePane = false) {
        const clean = String(rawSym || '').trim().toUpperCase().replace(/[^A-Z0-9&.-]/g, '');
        if (!clean) return;
        state.ocSymbol = clean;
        state.ocExpiry = '';
        const sel = document.getElementById(elId('oc-symbol-select'));
        if (sel) ensureSelectOption(sel, clean);
        const expSel = document.getElementById(elId('expiry-select'));
        if (expSel) expSel.dataset.sig = '';

        scopeQueryAll('.aic-quick-chip').forEach(btn => {
            btn.classList.toggle('active', String(btn.dataset.aicSym || '').toUpperCase() === clean);
        });

        fetchAiOptionChain(clean, '');

        if (syncActivePane) {
            const activePane = getActivePane();
            if (activePane && activePane.ocSymbol !== clean) {
                changePaneSymbol(activePane, clean);
            }
        }
    }

    // =========================================================================
    // Multi-Screen / Cascade Chart Pane Management
    // =========================================================================
    function getActivePane() {
        if (state.activePaneId) {
            const found = state.panes.find(p => p.id === state.activePaneId);
            if (found) return found;
        }
        return state.panes[0] || null;
    }

    function focusPane(pane) {
        if (!pane) return;
        state.activePaneId = pane.id;
        state.topZIndex += 1;
        state.panes.forEach(p => {
            if (!p.el) return;
            p.el.classList.toggle('is-focused', p.id === pane.id);
        });
        if (state.layout === 'cascade' && pane.el) {
            pane.el.style.zIndex = String(state.topZIndex);
        }
        syncToolbarProfitBandInputs(pane.chartSymbol);
        if (typeof wsConfig.onActivePaneUpdated === 'function') {
            wsConfig.onActivePaneUpdated(pane, pane.lastAnalysis || null, { reason: 'focus' });
        }
    }

    function getEffectivePaneIndicators(pane) {
        if (isDigital) {
            const DigitalEngine = window.RfAiDigitalEngine;
            if (DigitalEngine && typeof DigitalEngine.normalizeDigitalIndicators === 'function') {
                return DigitalEngine.normalizeDigitalIndicators(pane?.customIndicators || null, state.indicators);
            }
            const src = (pane?.customIndicators && typeof pane.customIndicators === 'object')
                ? pane.customIndicators
                : state.indicators;
            const out = {};
            OPTIONAL_IND_KEYS.forEach(k => { out[k] = src[k] !== false; });
            return out;
        }
        const Engine = window.RfAiChartsEngine;
        let out;
        if (Engine && typeof Engine.resolvePaneIndicators === 'function') {
            out = Engine.resolvePaneIndicators(state.indicators, pane?.customIndicators || null);
        } else {
            const src = (pane?.customIndicators && typeof pane.customIndicators === 'object')
                ? pane.customIndicators
                : state.indicators;
            out = {};
            OPTIONAL_IND_KEYS.forEach(k => { out[k] = Boolean(src && src[k]); });
        }
        if (isCandleBasic) {
            const customAdx = pane?.customIndicators && typeof pane.customIndicators.adx === 'boolean'
                ? pane.customIndicators.adx
                : null;
            out.adx = customAdx !== null ? customAdx : (state.indicators?.adx !== false);
        }
        return out;
    }

    function getMetaDisplayForPane(item, chartSymbol = '^NSEI') {
        if (!item) return { label: '', shortLabel: '' };
        if (isCandleBasic && item.key === 'supertrend') {
            const segSt = window.RfAiChartsEngine?.getSegmentSupertrendConfig?.(chartSymbol);
            const len = segSt?.length || 7;
            const fac = segSt?.factor || 2;
            const labelBase = tr(item.labelKey);
            const label = String(labelBase || '').replace(/\(\s*\d+\s*,\s*[\d.]+\s*\)/, `(${len},${fac})`);
            return {
                label: label || `SUPER TREND (${len},${fac})`,
                shortLabel: `ST(${len},${fac})`
            };
        }
        return {
            label: tr(item.labelKey),
            shortLabel: item.shortLabel
        };
    }

    function buildPaneIndPopoverRowsHtml(flags, chartSymbol = '^NSEI') {
        return INDICATOR_META.map(item => {
            const checked = Boolean(flags && flags[item.key]);
            const swatchCls = item.colors.length > 1 ? 'aic-ind-swatch is-dual' : 'aic-ind-swatch';
            const dots = item.colors.map(c => `<i style="background:${c}"></i>`).join('');
            const disp = getMetaDisplayForPane(item, chartSymbol);
            return `<label class="aic-pane-ind-item${checked ? ' is-active' : ''}">` +
                `<input type="checkbox" class="aic-pane-ind-cb" data-pane-ind="${item.key}"${checked ? ' checked' : ''}>` +
                `<span class="${swatchCls}">${dots}</span>` +
                `<span class="aic-pane-ind-name">${escapeHtml(disp.label)}</span>` +
                `</label>`;
        }).join('');
    }

    function isPaneOverlayLinesVisible(pane) {
        if (pane && typeof pane.showOverlayLines === 'boolean') {
            return pane.showOverlayLines;
        }
        return Boolean(state.showOverlayLines);
    }

    function syncWorkspaceOverlayVisButtonsUi() {
        const on = Boolean(state.showOverlayLines);
        const btnIds = [elId('toggle-ind-vis-btn'), elId('fs-toggle-ind-vis-btn')];
        btnIds.forEach(btnId => {
            const btn = document.getElementById(btnId);
            if (!btn) return;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            btn.title = on
                ? 'ચાર્ટ પર ઇન્ડિકેટર લાઇન્સ બંધ કરો (ગણતરી ચાલુ રહેશે)'
                : 'ચાર્ટ પર ઇન્ડિકેટર લાઇન્સ (BB Upper/Mid/Lower વગેરે) બતાવો';
            btn.innerHTML = on
                ? '<i class="fa-solid fa-eye" aria-hidden="true"></i><span>ચાર્ટ લાઇન્સ: ON</span>'
                : '<i class="fa-solid fa-eye-slash" aria-hidden="true"></i><span>ચાર્ટ લાઇન્સ: OFF</span>';
        });
    }

    function setWorkspaceOverlayLinesVisible(visible) {
        state.showOverlayLines = Boolean(visible);
        saveShowOverlayLines(state.showOverlayLines);
        state.panes.forEach(p => {
            if (p) p.showOverlayLines = null;
        });
        syncWorkspaceOverlayVisButtonsUi();
        state.panes.forEach(p => {
            if (p && p.chart && p.candles.length > 0) {
                syncPaneOptionalOverlays(p, p.lastAnalysis || null);
                schedulePaneOverlayReposition(p);
            } else if (p) {
                syncPaneIndicatorControlsUi(p);
            }
        });
    }

    function setPaneOverlayLinesVisible(pane, visible) {
        if (!pane) return;
        const next = Boolean(visible);
        pane.showOverlayLines = next;
        if (state.panes.length <= 1) {
            state.showOverlayLines = next;
            saveShowOverlayLines(next);
            syncWorkspaceOverlayVisButtonsUi();
        }
        syncPaneIndicatorControlsUi(pane);
        if (pane.chart && pane.candles.length > 0) {
            syncPaneOptionalOverlays(pane, pane.lastAnalysis || null);
            schedulePaneOverlayReposition(pane);
        }
    }

    function syncPaneIndicatorControlsUi(pane) {
        if (!pane || !pane.el) return;
        const flags = getEffectivePaneIndicators(pane);
        const activeList = INDICATOR_META.filter(m => flags[m.key]);
        const count = activeList.length;
        const linesVisible = isPaneOverlayLinesVisible(pane);

        const visBtn = pane.el.querySelector('.aic-btn-ind-vis');
        if (visBtn) {
            visBtn.classList.toggle('active', linesVisible);
            visBtn.setAttribute('aria-pressed', linesVisible ? 'true' : 'false');
            visBtn.title = linesVisible
                ? 'ચાર્ટ પર ઇન્ડિકેટર લાઇન્સ છુપાવો (ગણતરી ચાલુ રહેશે)'
                : 'ચાર્ટ પર ઇન્ડિકેટર લાઇન્સ (Bollinger Upper/Mid/Lower વગેરે) બતાવો';
            visBtn.innerHTML = linesVisible
                ? '<i class="fa-solid fa-eye" aria-hidden="true"></i><span>Lines</span>'
                : '<i class="fa-solid fa-eye-slash" aria-hidden="true"></i><span>Lines</span>';
        }

        const btn = pane.el.querySelector('.aic-btn-ind');
        if (btn) {
            btn.classList.toggle('active', count > 0);
            const lbl = btn.querySelector('.aic-btn-ind-lbl');
            if (lbl) lbl.textContent = tr('aic_ind_btn');
            const badge = btn.querySelector('.aic-ind-count');
            if (badge) {
                badge.textContent = String(count);
                badge.classList.toggle('hidden', count === 0);
            }
        }

        const stripEl = pane.el.querySelector('.aic-ind-chip.is-ai-formula');
        if (stripEl) {
            if (count > 0) {
                const names = activeList.map(m => getMetaDisplayForPane(m, pane.chartSymbol).shortLabel).join(' · ');
                stripEl.textContent = linesVisible ? names : `${names} (લાઇન્સ બંધ · ક્લિક કરી જુઓ)`;
            } else {
                stripEl.textContent = tr('aic_ind_none_active');
            }
            stripEl.classList.toggle('has-active', count > 0);
            stripEl.classList.toggle('is-lines-hidden', count > 0 && !linesVisible);
        }

        const pop = pane.el.querySelector('.aic-pane-ind-popover');
        if (pop) {
            const titleEl = pop.querySelector('.aic-pane-ind-title');
            if (titleEl) titleEl.textContent = tr('aic_ind_pane_title');
            const modeTag = pop.querySelector('.aic-pane-ind-mode');
            if (modeTag) {
                const isCustom = Boolean(pane.customIndicators);
                modeTag.textContent = tr(isCustom ? 'aic_ind_custom_tag' : 'aic_ind_global_tag');
                modeTag.classList.toggle('is-custom', isCustom);
            }
            const visCb = pop.querySelector('.aic-pane-ind-vis-cb');
            if (visCb) {
                visCb.checked = linesVisible;
                const visRow = visCb.closest('.aic-pane-ind-vis-row');
                if (visRow) visRow.classList.toggle('is-on', linesVisible);
            }
            pop.querySelectorAll('.aic-pane-ind-cb[data-pane-ind]').forEach(cb => {
                const key = cb.dataset.paneInd;
                const on = Boolean(flags[key]);
                cb.checked = on;
                const row = cb.closest('.aic-pane-ind-item');
                if (row) row.classList.toggle('is-active', on);
                const nameEl = row?.querySelector('.aic-pane-ind-name');
                const meta = INDICATOR_META.find(m => m.key === key);
                if (nameEl && meta) nameEl.textContent = getMetaDisplayForPane(meta, pane.chartSymbol).label;
            });
            const myBtn = pop.querySelector('.aic-pane-ind-mypicks');
            if (myBtn) myBtn.textContent = tr('aic_ind_my_picks');
            const allBtn = pop.querySelector('.aic-pane-ind-all');
            if (allBtn) {
                const allOn = count === OPTIONAL_IND_KEYS.length;
                allBtn.textContent = tr(allOn ? 'aic_ind_all_off' : 'aic_ind_all_on');
                allBtn.classList.toggle('is-clear', allOn);
            }
            const applyBtn = pop.querySelector('.aic-pane-ind-apply-all');
            if (applyBtn) applyBtn.textContent = tr('aic_ind_apply_all');
        }
    }

    function createPane(ocSymbol = 'NIFTY', interval = '5m') {
        const slotIndex = state.panes.length;
        const id = `${idPrefix}-pane-${state.nextPaneSeq++}`;
        const cleanOc = String(ocSymbol || 'NIFTY').trim().toUpperCase();
        const chartSymbol = ocToChartSymbol(cleanOc);
        const savedPaneMap = loadPaneCustomIndicatorsMap();
        const savedSlot = savedPaneMap[String(slotIndex)];
        let initialCustom = null;
        if (savedSlot && typeof savedSlot === 'object') {
            if (isDigital) {
                initialCustom = window.RfAiDigitalEngine?.normalizeDigitalIndicators
                    ? window.RfAiDigitalEngine.normalizeDigitalIndicators(savedSlot, state.indicators)
                    : { ...state.indicators, ...savedSlot };
            } else {
                initialCustom = window.RfAiChartsEngine?.normalizeOptionalIndicators
                    ? window.RfAiChartsEngine.normalizeOptionalIndicators(savedSlot, state.indicators)
                    : { ...state.indicators, ...savedSlot };
                if (isCandleBasic) {
                    initialCustom.adx = typeof savedSlot.adx === 'boolean'
                        ? savedSlot.adx
                        : (state.indicators.adx !== false);
                }
            }
        }

        const pane = {
            id,
            slotIndex,
            ocSymbol: cleanOc,
            chartSymbol,
            interval: VALID_TFS.includes(interval) ? interval : '5m',
            candles: [],
            candleByTime: new Map(),
            livePrice: null,
            prevClose: null,
            lastAnalysis: null,
            customIndicators: initialCustom,
            showOverlayLines: null,
            el: null,
            chartHost: null,
            chart: null,
            series: {},
            markersPlugin: null,
            adxPane: null,
            pivotLines: [],
            overlayLayer: null,
            ohlcHud: null,
            leaderSvg: null,
            stArrowsSvg: null,
            st72Markers: [],
            signalRecords: [],
            lastSignalSig: '',
            hoveredSigId: '',
            repositionRaf: 0,
            resizeObserver: null,
            loading: false,
            loadSeq: 0,
            didInitialFit: false,
            lastTickAt: 0,
            lastWsTickAt: 0,
            cascadePos: null,
            lockedOptEntryBySigId: new Map(),
            ocReadyVersion: 0,
            ocSyncedExpiry: '',
            showOptionAxis: true,
            customOptionStrike: null,
            optAxisEl: null,
            optAxisPlotEl: null,
            optAxisTicksEl: null,
            optAxisLiveRowEl: null,
            optAxisLiveCeEl: null,
            optAxisLivePeEl: null,
            optAxisChRowEl: null,
            optAxisChCeEl: null,
            optAxisChPeEl: null,
            optAxisFootEl: null,
            optAxisStrikeSel: null,
            optAxisStrikeSig: '',
            optAxisRaf: 0,
            lastCrosshairY: null,
            lastCrosshairPrice: null,
            stampedCandleOptKey: '',
            stampedCandleOptByTime: new Map(),
            lastHudRenderKey: '',
            marketState: ''
        };

        const stage = document.getElementById(elId('workspace-stage'));
        if (!stage) return pane;

        const initFlags = getEffectivePaneIndicators(pane);

        const el = document.createElement('article');
        el.className = 'aic-chart-window';
        el.id = id;
        el.dataset.paneId = id;
        el.innerHTML = `
            <header class="aic-win-header">
                <div class="aic-win-header-left">
                    <span class="aic-win-drag-grip" title="Drag window in Cascade mode">⋮⋮</span>
                    <select class="aic-pane-sym-select" aria-label="Select Script">${buildPaneSelectOptionsHtml(cleanOc)}</select>
                    <select class="aic-pane-tf-select" aria-label="Select Timeframe">
                        ${VALID_TFS.map(tf => `<option value="${tf}"${tf === pane.interval ? ' selected' : ''}>${tf.toUpperCase()}</option>`).join('')}
                    </select>
                    <div class="aic-win-price-group">
                        <strong class="aic-win-ltp">--</strong>
                        <span class="aic-win-chg">--</span>
                        <span class="aic-win-live-pulse" title="Real-time Live Feed">● LIVE</span>
                    </div>
                </div>
                <div class="aic-win-header-right">
                    <span class="aic-win-pinned-opt hidden"></span>
                    <div class="aic-win-score-strip" title="AI Signals Outcome Summary">
                        <span class="aic-sc-hit">✓ 0</span>
                        <span class="aic-sc-sl">✕ 0</span>
                        <span class="aic-sc-act">● 0</span>
                    </div>
                    <button type="button" class="aic-win-btn aic-btn-ind-vis${state.showOverlayLines ? ' active' : ''}" title="ચાર્ટ પર ઇન્ડિકેટર લાઇન્સ (BB Upper/Mid/Lower વગેરે) બતાવો / છુપાવો" aria-pressed="${state.showOverlayLines ? 'true' : 'false'}">
                        <i class="fa-solid ${state.showOverlayLines ? 'fa-eye' : 'fa-eye-slash'}" aria-hidden="true"></i><span>Lines</span>
                    </button>
                    <button type="button" class="aic-win-btn aic-btn-ind" title="Select Indicators on this Chart Screen" aria-expanded="false">
                        <span class="aic-btn-ind-lbl">${escapeHtml(tr('aic_ind_btn'))}</span>
                        <em class="aic-ind-count hidden">0</em>
                    </button>
                    <button type="button" class="aic-win-btn aic-btn-opt-axis active" title="Toggle live Call (CE) & Put (PE) price series beside price axis">CE/PE</button>
                    <button type="button" class="aic-win-btn aic-btn-oc-sync" title="Load Option Chain for this script">OC</button>
                    <button type="button" class="aic-win-btn aic-btn-fit" title="Reset Zoom">⟲</button>
                    <button type="button" class="aic-win-btn aic-btn-max" title="Maximize / Restore">□</button>
                    <button type="button" class="aic-win-btn aic-btn-close" title="Close Chart">×</button>
                </div>
            </header>
            <div class="aic-win-ind-strip">
                <span class="aic-ind-chip is-ai-master">${isDigital ? 'AI DIGITAL (5M): --' : (isCandleBasic ? 'Candle Chart Basic (5M): --' : 'AI Expert (5M): --')}</span>
                <button type="button" class="aic-ind-chip is-ai-formula" title="Click to add or customize indicators on this chart">${escapeHtml(tr('aic_ind_none_active'))}</button>
                ${isDigital ? '<span class="aic-ind-chip aid-gate-strip">VWAP · EMA9/21 · TTM SQZ · ADX>22 · RSI</span>' : ''}
                <span class="aic-ind-chip is-ai-winrate">Win: --</span>
                <span class="aic-ind-chip is-rule">${escapeHtml(tr('aic_rule_target', { min: state.minProfitPts, max: state.maxProfitPts }))}</span>
            </div>
            <div class="aic-win-chart-body">
                <div class="aic-pane-ind-popover hidden" role="dialog" aria-label="Chart Screen Indicators">
                    <div class="aic-pane-ind-head">
                        <div class="aic-pane-ind-head-l">
                            <strong class="aic-pane-ind-title">${escapeHtml(tr('aic_ind_pane_title'))}</strong>
                            <span class="aic-pane-ind-mode">${escapeHtml(tr(initialCustom ? 'aic_ind_custom_tag' : 'aic_ind_global_tag'))}</span>
                        </div>
                        <button type="button" class="aic-pane-ind-close" title="Close">×</button>
                    </div>
                    <label class="aic-pane-ind-vis-row${state.showOverlayLines ? ' is-on' : ''}">
                        <input type="checkbox" class="aic-pane-ind-vis-cb"${state.showOverlayLines ? ' checked' : ''}>
                        <span class="aic-pane-ind-vis-copy">
                            <strong>ચાર્ટ પર ઇન્ડિકેટર લાઇન્સ બતાવો</strong>
                            <small>બધા ઇન્ડિકેટરની ગણતરી (BB / ST / EMA / VWAP) હંમેશા ચાલુ રહેશે</small>
                        </span>
                    </label>
                    <div class="aic-pane-ind-list">${buildPaneIndPopoverRowsHtml(initFlags, chartSymbol)}</div>
                    <div class="aic-pane-ind-foot">
                        <button type="button" class="aic-pane-ind-act aic-pane-ind-mypicks">${escapeHtml(tr('aic_ind_my_picks'))}</button>
                        <button type="button" class="aic-pane-ind-act aic-pane-ind-all">${escapeHtml(tr('aic_ind_all_on'))}</button>
                        <button type="button" class="aic-pane-ind-act is-primary aic-pane-ind-apply-all">${escapeHtml(tr('aic_ind_apply_all'))}</button>
                    </div>
                </div>
                <div class="aic-win-chart-host">
                    <div class="aic-win-loading">${escapeHtml(tr('aic_chart_loading', { sym: getScriptDisplayLabel(cleanOc), tf: pane.interval.toUpperCase() }))}</div>
                </div>
                <aside class="aic-opt-axis" data-testid="aic-opt-axis" aria-label="Call and Put Live Price Series">
                    <div class="aic-opt-axis-plot">
                        <div class="aic-opt-axis-cols">
                            <span class="aic-opt-col-h is-ce">CE</span>
                            <span class="aic-opt-col-h is-pe">PE</span>
                        </div>
                        <div class="aic-opt-axis-ticks"></div>
                        <div class="aic-opt-live-row hidden">
                            <span class="aic-opt-badge is-ce">--</span>
                            <span class="aic-opt-badge is-pe">--</span>
                        </div>
                        <div class="aic-opt-ch-row hidden">
                            <span class="aic-opt-ch-badge is-ce">--</span>
                            <span class="aic-opt-ch-badge is-pe">--</span>
                        </div>
                    </div>
                    <div class="aic-opt-axis-foot">
                        <select class="aic-opt-strike-select" aria-label="Option Strike for CE/PE Price Series" title="Select Strike (Auto ATM)">
                            <option value="">ATM</option>
                        </select>
                    </div>
                </aside>
            </div>
            <footer class="aic-win-ledger">
                <span class="aic-ledger-empty">${escapeHtml(tr('aic_ledger_scanning', { min: state.minProfitPts, max: state.maxProfitPts }))}</span>
            </footer>
        `;

        pane.el = el;
        pane.chartHost = el.querySelector('.aic-win-chart-host');
        pane.optAxisEl = el.querySelector('.aic-opt-axis');
        pane.optAxisPlotEl = el.querySelector('.aic-opt-axis-plot');
        pane.optAxisTicksEl = el.querySelector('.aic-opt-axis-ticks');
        pane.optAxisLiveRowEl = el.querySelector('.aic-opt-live-row');
        pane.optAxisLiveCeEl = el.querySelector('.aic-opt-live-row .aic-opt-badge.is-ce');
        pane.optAxisLivePeEl = el.querySelector('.aic-opt-live-row .aic-opt-badge.is-pe');
        pane.optAxisChRowEl = el.querySelector('.aic-opt-ch-row');
        pane.optAxisChCeEl = el.querySelector('.aic-opt-ch-row .aic-opt-ch-badge.is-ce');
        pane.optAxisChPeEl = el.querySelector('.aic-opt-ch-row .aic-opt-ch-badge.is-pe');
        pane.optAxisFootEl = el.querySelector('.aic-opt-axis-foot');
        pane.optAxisStrikeSel = el.querySelector('.aic-opt-strike-select');
        stage.appendChild(el);
        state.panes.push(pane);

        wirePaneEvents(pane);
        syncPaneIndicatorControlsUi(pane);
        focusPane(pane);
        applyLayoutGeometry();
        loadPaneData(pane, true);
        ensurePaneOptionChain(pane);
        return pane;
    }

    function wirePaneEvents(pane) {
        const el = pane.el;
        if (!el) return;

        el.addEventListener('mousedown', () => focusPane(pane));

        const symSel = el.querySelector('.aic-pane-sym-select');
        if (symSel) {
            symSel.addEventListener('change', () => {
                changePaneSymbol(pane, symSel.value);
            });
        }

        const tfSel = el.querySelector('.aic-pane-tf-select');
        if (tfSel) {
            tfSel.addEventListener('change', () => {
                pane.interval = VALID_TFS.includes(tfSel.value) ? tfSel.value : '5m';
                pane.lastSignalSig = '';
                pane.lastLedgerSyncSig = '';
                pane.hasRecordedInitialLedger = false;
                pane.didInitialFit = false;
                loadPaneData(pane, true);
            });
        }

        const closeAllOtherPopovers = (exceptPaneId = null) => {
            state.panes.forEach(other => {
                if (!other || !other.el || other.id === exceptPaneId) return;
                const p = other.el.querySelector('.aic-pane-ind-popover');
                const b = other.el.querySelector('.aic-btn-ind');
                if (p) p.classList.add('hidden');
                if (b) b.setAttribute('aria-expanded', 'false');
            });
        };

        const togglePaneIndPopover = (forceOpen) => {
            const pop = el.querySelector('.aic-pane-ind-popover');
            const indBtn = el.querySelector('.aic-btn-ind');
            if (!pop) return;
            const willOpen = typeof forceOpen === 'boolean' ? forceOpen : pop.classList.contains('hidden');
            if (willOpen) closeAllOtherPopovers(pane.id);
            pop.classList.toggle('hidden', !willOpen);
            if (indBtn) indBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        };

        el.querySelector('.aic-btn-ind-vis')?.addEventListener('click', (e) => {
            e.stopPropagation();
            focusPane(pane);
            setPaneOverlayLinesVisible(pane, !isPaneOverlayLinesVisible(pane));
        });

        el.querySelector('.aic-btn-ind')?.addEventListener('click', (e) => {
            e.stopPropagation();
            focusPane(pane);
            togglePaneIndPopover();
        });

        el.querySelector('.aic-ind-chip.is-ai-formula')?.addEventListener('click', (e) => {
            e.stopPropagation();
            focusPane(pane);
            togglePaneIndPopover();
        });

        const pop = el.querySelector('.aic-pane-ind-popover');
        if (pop) {
            pop.addEventListener('click', (e) => e.stopPropagation());
            pop.addEventListener('dblclick', (e) => e.stopPropagation());
            pop.querySelector('.aic-pane-ind-close')?.addEventListener('click', () => {
                togglePaneIndPopover(false);
            });
            pop.querySelector('.aic-pane-ind-vis-cb')?.addEventListener('change', (e) => {
                setPaneOverlayLinesVisible(pane, Boolean(e.target.checked));
            });
            pop.querySelectorAll('.aic-pane-ind-cb[data-pane-ind]').forEach(cb => {
                cb.addEventListener('change', () => {
                    setPaneIndicator(pane, cb.dataset.paneInd, cb.checked);
                });
            });
            pop.querySelector('.aic-pane-ind-mypicks')?.addEventListener('click', () => {
                const picked = readSavedCandleIndicators();
                pane.customIndicators = { ...picked };
                pane.showOverlayLines = true;
                savePaneCustomIndicatorsMap();
                syncPaneIndicatorControlsUi(pane);
                if (pane.chart && pane.candles.length > 0) {
                    syncPaneOptionalOverlays(pane, pane.lastAnalysis || null);
                    schedulePaneOverlayReposition(pane);
                }
            });
            pop.querySelector('.aic-pane-ind-all')?.addEventListener('click', () => {
                const cur = getEffectivePaneIndicators(pane);
                const allOn = OPTIONAL_IND_KEYS.every(k => Boolean(cur[k]));
                const nextMap = {};
                OPTIONAL_IND_KEYS.forEach(k => { nextMap[k] = !allOn; });
                pane.customIndicators = nextMap;
                if (!allOn) pane.showOverlayLines = true;
                savePaneCustomIndicatorsMap();
                syncPaneIndicatorControlsUi(pane);
                if (pane.chart && pane.candles.length > 0) {
                    syncPaneOptionalOverlays(pane, pane.lastAnalysis || null);
                    schedulePaneOverlayReposition(pane);
                }
            });
            pop.querySelector('.aic-pane-ind-apply-all')?.addEventListener('click', () => {
                const cur = getEffectivePaneIndicators(pane);
                OPTIONAL_IND_KEYS.forEach(k => { state.indicators[k] = Boolean(cur[k]); });
                const paneVis = isPaneOverlayLinesVisible(pane);
                state.showOverlayLines = paneVis;
                saveShowOverlayLines(paneVis);
                state.panes.forEach(p => {
                    p.customIndicators = null;
                    p.showOverlayLines = null;
                });
                savePaneCustomIndicatorsMap();
                syncWorkspaceOverlayVisButtonsUi();
                applyOptionalIndicatorsToAllPanes();
                togglePaneIndPopover(false);
            });
        }

        const optAxisBtn = el.querySelector('.aic-btn-opt-axis');
        if (optAxisBtn) {
            optAxisBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                pane.showOptionAxis = !pane.showOptionAxis;
                optAxisBtn.classList.toggle('active', pane.showOptionAxis);
                if (pane.optAxisEl) pane.optAxisEl.classList.toggle('hidden', !pane.showOptionAxis);
                setTimeout(() => {
                    resizeAllPaneCharts();
                    schedulePaneOptionAxisRender(pane);
                }, 20);
            });
        }

        if (pane.optAxisStrikeSel) {
            pane.optAxisStrikeSel.addEventListener('change', (e) => {
                e.stopPropagation();
                const val = Number(pane.optAxisStrikeSel.value);
                pane.customOptionStrike = (Number.isFinite(val) && val > 0) ? val : null;
                renderPaneOptionPriceAxis(pane);
            });
        }

        el.querySelector('.aic-btn-oc-sync')?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (!state.showOptionChain) {
                state.showOptionChain = true;
                syncOptionChainDrawerState();
            }
            selectOptionChainScript(pane.ocSymbol, false);
        });

        el.querySelector('.aic-btn-fit')?.addEventListener('click', (e) => {
            e.stopPropagation();
            try { pane.chart?.timeScale()?.fitContent(); } catch (_) {}
            schedulePaneOverlayReposition(pane);
        });

        el.querySelector('.aic-btn-max')?.addEventListener('click', (e) => {
            e.stopPropagation();
            state.maximizedPaneId = (state.maximizedPaneId === pane.id) ? null : pane.id;
            applyLayoutGeometry();
            setTimeout(() => resizeAllPaneCharts(), 80);
            setTimeout(() => resizeAllPaneCharts(), 240);
        });

        // Double-click any chart in Grid (2x2) — normal OR fullscreen — to open that single chart in fullscreen (1x1)
        el.addEventListener('dblclick', (e) => {
            if (e.target.closest('button, select, input, a, .aic-pane-ind-popover, .rf-ai-win-card, .aic-opt-axis-foot')) return;
            if (state.layout !== 'grid') return;
            e.preventDefault();
            e.stopPropagation();
            focusPane(pane);
            if (state.gridFullscreen && state.maximizedPaneId === pane.id) {
                state.maximizedPaneId = null;
                if (!state.wasGridFsBeforeDblClick) {
                    toggleGridFullscreen(false);
                } else {
                    updateFullscreenUiLabels();
                    applyLayoutGeometry();
                }
                return;
            }
            state.wasGridFsBeforeDblClick = Boolean(state.gridFullscreen);
            state.maximizedPaneId = pane.id;
            if (!state.gridFullscreen) {
                toggleGridFullscreen(true, { preserveMaximized: true });
            } else {
                updateFullscreenUiLabels();
                applyLayoutGeometry();
            }
        });

        el.querySelector('.aic-btn-close')?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (state.panes.length <= 1) return;
            closePane(pane.id);
        });

        // Cascade Dragging via Header Bar
        const header = el.querySelector('.aic-win-header');
        if (header) {
            header.addEventListener('pointerdown', (ev) => {
                if (state.layout !== 'cascade' || state.maximizedPaneId) return;
                if (ev.target.closest('select, button, input')) return;
                ev.preventDefault();
                focusPane(pane);
                const stage = document.getElementById(elId('workspace-stage'));
                if (!stage) return;
                const stageRect = stage.getBoundingClientRect();
                const startX = ev.clientX;
                const startY = ev.clientY;
                const initLeft = el.offsetLeft;
                const initTop = el.offsetTop;
                el.classList.add('is-dragging');

                const onMove = (mEv) => {
                    const dx = mEv.clientX - startX;
                    const dy = mEv.clientY - startY;
                    const maxLeft = Math.max(0, stageRect.width - 180);
                    const maxTop = Math.max(0, stageRect.height - 90);
                    const nextLeft = Math.max(0, Math.min(maxLeft, initLeft + dx));
                    const nextTop = Math.max(0, Math.min(maxTop, initTop + dy));
                    el.style.left = `${Math.round(nextLeft)}px`;
                    el.style.top = `${Math.round(nextTop)}px`;
                    pane.cascadePos = { left: Math.round(nextLeft), top: Math.round(nextTop) };
                };
                const onUp = () => {
                    el.classList.remove('is-dragging');
                    window.removeEventListener('pointermove', onMove);
                    window.removeEventListener('pointerup', onUp);
                };
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', onUp);
            });
        }
    }

    function changePaneSymbol(pane, newOcSym) {
        if (!pane) return;
        const cleanOc = String(newOcSym || 'NIFTY').trim().toUpperCase();
        pane.ocSymbol = cleanOc;
        pane.chartSymbol = ocToChartSymbol(cleanOc);
        pane.lastSignalSig = '';
        pane.didInitialFit = false;
        pane.lastTickAt = 0;
        pane.lastWsTickAt = 0;
        pane.candles = [];
        pane.candleByTime = new Map();
        pane.lockedOptEntryBySigId?.clear();
        pane.clickedFocusPlan = null;
        pane.ocSyncedExpiry = '';
        pane.ocReadyVersion = (pane.ocReadyVersion || 0) + 1;
        pane.hasRecordedInitialLedger = false;
        pane.lastLedgerSyncSig = '';
        pane.customOptionStrike = null;
        pane.optAxisStrikeSig = '';
        pane.lastCrosshairY = null;
        pane.lastCrosshairPrice = null;
        pane.stampedCandleOptKey = '';
        pane.stampedCandleOptByTime = new Map();
        pane.lastHudRenderKey = '';
        pane.marketState = '';
        if (pane.optAxisTicksEl) pane.optAxisTicksEl.innerHTML = '';
        if (pane.optAxisLiveRowEl) pane.optAxisLiveRowEl.classList.add('hidden');
        if (pane.optAxisChRowEl) pane.optAxisChRowEl.classList.add('hidden');
        state.pinnedOptionByPane.delete(pane.id);
        updatePanePinnedStrikeBadge(pane);
        syncPaneSymbolSelect(pane);
        if (pane.id === state.activePaneId) {
            syncToolbarProfitBandInputs(pane.chartSymbol);
        }
        destroyPaneChart(pane);
        loadPaneData(pane, true);
        ensurePaneOptionChain(pane);
    }

    function updatePanePinnedStrikeBadge(pane) {
        if (!pane?.el) return;
        const badge = pane.el.querySelector('.aic-win-pinned-opt');
        if (!badge) return;
        const p = state.pinnedOptionByPane.get(pane.id);
        if (!p) {
            badge.classList.add('hidden');
            badge.textContent = '';
            return;
        }
        badge.classList.remove('hidden');
        badge.className = `aic-win-pinned-opt ${p.optType === 'CE' ? 'is-ce' : 'is-pe'}`;
        const pinLot = window.RfOptionLotSize?.resolve?.(p.symbol, getPaneOptionChainData(pane)) || 0;
        const pinLotTxt = pinLot > 0 ? ` (Lot = ${pinLot})` : '';
        badge.innerHTML = `${escapeHtml(p.symbol)} ${fmtNum(p.strike, 0)} ${p.optType}${escapeHtml(pinLotTxt)} · ₹${fmtNum(p.ltp, 2)} <button type="button" class="aic-unpin-btn" title="Unpin">×</button>`;
        badge.querySelector('.aic-unpin-btn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            state.pinnedOptionByPane.delete(pane.id);
            pane.customOptionStrike = null;
            updatePanePinnedStrikeBadge(pane);
            schedulePaneOptionAxisRender(pane);
        });
    }

    function destroyPaneChart(pane) {
        if (!pane) return;
        try { if (pane.repositionRaf) cancelAnimationFrame(pane.repositionRaf); } catch (_) {}
        pane.repositionRaf = 0;
        try { if (pane.optAxisRaf) cancelAnimationFrame(pane.optAxisRaf); } catch (_) {}
        pane.optAxisRaf = 0;
        try { if (pane.resizeRaf) cancelAnimationFrame(pane.resizeRaf); } catch (_) {}
        pane.resizeRaf = 0;
        try { pane.resizeObserver?.disconnect(); } catch (_) {}
        pane.resizeObserver = null;
        try { pane.chart?.remove(); } catch (_) {}
        pane.chart = null;
        pane.volPane = null;
        pane.adxRsiPane = null;
        pane.adxPane = null;
        pane.series = {};
        pane.markersPlugin = null;
        pane.pivotLines = [];
        pane.overlayLayer = null;
        pane.ohlcHud = null;
        pane.leaderSvg = null;
        pane.stArrowsSvg = null;
        pane.st72Markers = [];
        pane.signalRecords = [];
        pane.lastSignalSig = '';
        pane.didInitialFit = false;
    }

    function closePane(paneId) {
        const idx = state.panes.findIndex(p => p.id === paneId);
        if (idx < 0) return;
        const pane = state.panes[idx];
        destroyPaneChart(pane);
        state.pinnedOptionByPane.delete(pane.id);
        try { pane.el?.remove(); } catch (_) {}
        state.panes.splice(idx, 1);
        if (state.maximizedPaneId === paneId) state.maximizedPaneId = null;
        if (state.activePaneId === paneId) {
            state.activePaneId = state.panes[0]?.id || null;
        }
        applyLayoutGeometry();
    }

    function arrangeCascadeWindows() {
        const stage = document.getElementById(elId('workspace-stage'));
        if (!stage) return;
        const stageW = Math.max(820, stage.clientWidth || 1140);
        const stageH = Math.max(640, stage.clientHeight || 700);
        const count = state.panes.length;
        const stepX = Math.min(54, Math.max(36, Math.floor((stageW * 0.24) / Math.max(1, count - 1))));
        const stepY = Math.min(46, Math.max(36, Math.floor((stageH * 0.24) / Math.max(1, count - 1))));
        const winW = Math.max(560, Math.round(stageW - stepX * Math.max(1, count - 1) - 24));
        const winH = Math.max(430, Math.round(stageH - stepY * Math.max(1, count - 1) - 24));

        state.panes.forEach((p, i) => {
            const left = 12 + i * stepX;
            const top = 12 + i * stepY;
            p.cascadePos = { left, top, width: winW, height: winH };
            if (p.el) {
                p.el.style.left = `${left}px`;
                p.el.style.top = `${top}px`;
                p.el.style.width = `${winW}px`;
                p.el.style.height = `${winH}px`;
                p.el.style.zIndex = String(10 + i);
            }
        });
        state.topZIndex = 10 + count;
        if (state.panes.length > 0) {
            focusPane(state.panes[state.panes.length - 1]);
        }
        requestAnimationFrame(() => resizeAllPaneCharts());
        setTimeout(() => resizeAllPaneCharts(), 140);
    }

    function updateFullscreenUiLabels() {
        const prefix = isDigital ? 'aid' : (isCandleBasic ? 'ccb' : 'aic');
        const btnKeyMap = {
            single: 'aic_single_fs_btn',
            split: 'aic_split_fs_btn',
            grid: 'aic_grid_fs_btn',
            cascade: 'aic_cascade_fs_btn'
        };
        const titleKeyMap = {
            single: `${prefix}_single_fs_title`,
            split: `${prefix}_split_fs_title`,
            grid: `${prefix}_grid_fs_title`,
            cascade: `${prefix}_cascade_fs_title`
        };
        const mode = btnKeyMap[state.layout] ? state.layout : 'single';
        const fsBtn = document.getElementById(elId('grid-fs-btn'));
        if (fsBtn) {
            const key = btnKeyMap[mode];
            fsBtn.setAttribute('data-i18n', key);
            fsBtn.textContent = tr(key);
            fsBtn.classList.remove('hidden');
            fsBtn.classList.toggle('active', state.gridFullscreen);
        }
        const fsBar = document.getElementById(elId('grid-fs-bar'));
        const fsTitle = fsBar ? fsBar.querySelector('.aic-grid-fs-title') : null;
        if (fsTitle) {
            if (state.gridFullscreen && state.maximizedPaneId) {
                const maxPane = state.panes.find(p => p && p.id === state.maximizedPaneId);
                const symLabel = maxPane ? (maxPane.label || maxPane.ocSymbol || '') : '';
                fsTitle.textContent = symLabel ? `${symLabel} — Full Screen (Double-click for 2×2 Grid)` : tr(titleKeyMap.single);
            } else {
                const titleKey = titleKeyMap[mode];
                fsTitle.setAttribute('data-i18n', titleKey);
                fsTitle.textContent = tr(titleKey);
            }
        }
    }

    function toggleGridFullscreen(forceState, opts = {}) {
        const next = typeof forceState === 'boolean' ? forceState : !state.gridFullscreen;
        state.gridFullscreen = next;
        if (!next || !opts.preserveMaximized) {
            state.maximizedPaneId = null;
        }
        if (!next) {
            state.wasGridFsBeforeDblClick = false;
        }

        if (!next && window.__aidReturnToNotificationOnExit) {
            window.__aidReturnToNotificationOnExit = false;
            const notifTab = document.getElementById('tab-notification-msg');
            if (notifTab) notifTab.click();
        } else if (!next && window.__aidReturnToListOnExit) {
            window.__aidReturnToListOnExit = false;
            const tabList = document.getElementById('tab-ai-digital-list');
            if (tabList) tabList.click();
        }

        if (typeof document !== 'undefined') {
            document.body.classList.toggle(bodyFsClass, next);
            const fsBar = document.getElementById(elId('grid-fs-bar'));
            if (fsBar) fsBar.classList.toggle('hidden', !next);
            updateFullscreenUiLabels();

            try {
                if (next && !document.fullscreenElement && document.documentElement.requestFullscreen) {
                    const p = document.documentElement.requestFullscreen();
                    if (p && typeof p.then === 'function') {
                        p.then(() => { state.nativeFullscreenEntered = true; }).catch(() => { state.nativeFullscreenEntered = false; });
                    }
                } else if (!next) {
                    state.nativeFullscreenEntered = false;
                    if (document.fullscreenElement && document.exitFullscreen) {
                        const p = document.exitFullscreen();
                        if (p && typeof p.catch === 'function') p.catch(() => {});
                    }
                }
            } catch (_) {
                state.nativeFullscreenEntered = false;
            }
        }

        applyLayoutGeometry();
        if (state.layout === 'cascade') {
            requestAnimationFrame(() => arrangeCascadeWindows());
            setTimeout(() => arrangeCascadeWindows(), 140);
            setTimeout(() => arrangeCascadeWindows(), 320);
        } else {
            requestAnimationFrame(() => resizeAllPaneCharts());
            setTimeout(() => resizeAllPaneCharts(), 120);
            setTimeout(() => resizeAllPaneCharts(), 320);
        }
    }

    function setLayout(mode) {
        const valid = ['single', 'split', 'grid', 'cascade'];
        if (!valid.includes(mode)) return;
        state.layout = mode;
        state.maximizedPaneId = null;

        // Keep Option Chain collapsed in multi-screen & cascade; in single mode keep user's choice (OFF by default)
        if (mode === 'grid' || mode === 'cascade') {
            state.showOptionChain = false;
        }
        syncOptionChainDrawerState();

        // Auto-populate Grid (2x2) with Sensex (Top-Left), Nifty 50 (Top-Right), Silver Mini (Bottom-Left), Gold Mini (Bottom-Right)
        const stage = document.getElementById(elId('workspace-stage'));
        const gridDefaultSyms = window.RfAiChartsEngine?.GRID_DEFAULT_SYMBOLS || ['SENSEX', 'NIFTY', 'SILVERM', 'GOLDM'];
        const presets = ['SENSEX', 'NIFTY', 'SILVERM', 'GOLDM', 'BANKNIFTY', 'SILVER', 'GOLD', 'RELIANCE'];

        if (mode === 'grid' && !state.gridInitializedOnce && state.panes.length < 4) {
            state.gridInitializedOnce = true;
            const pool = [...state.panes];
            const ordered = [];
            for (let i = 0; i < gridDefaultSyms.length; i++) {
                const targetSym = gridDefaultSyms[i];
                const matchIdx = pool.findIndex(p => p && p.ocSymbol === targetSym);
                if (matchIdx >= 0) {
                    ordered.push(pool.splice(matchIdx, 1)[0]);
                } else {
                    ordered.push(null);
                }
            }
            // Remove leftover single/split panes that are not part of the 4-card default quad
            for (let j = 0; j < pool.length; j++) {
                const extra = pool[j];
                if (!extra) continue;
                destroyPaneChart(extra);
                state.pinnedOptionByPane.delete(extra.id);
                try { extra.el?.remove(); } catch (_) {}
            }
            for (let i = 0; i < gridDefaultSyms.length; i++) {
                if (!ordered[i]) {
                    ordered[i] = createPane(gridDefaultSyms[i], '5m');
                }
            }
            state.panes = ordered;
            if (stage) {
                ordered.forEach((p, idx) => {
                    if (!p) return;
                    p.slotIndex = idx;
                    if (p.el) stage.appendChild(p.el);
                });
            }
            if (!ordered.some(p => p && p.id === state.activePaneId) && ordered[0]) {
                focusPane(ordered[0]);
            }
            ordered.forEach(p => {
                if (p && p.candles.length === 0 && !p.loading) {
                    loadPaneData(p, true);
                    ensurePaneOptionChain(p);
                }
            });
        } else {
            if (mode === 'grid') state.gridInitializedOnce = true;
            const desiredMin = mode === 'single' ? 1 : (mode === 'split' ? 2 : 4);
            while (state.panes.length < desiredMin) {
                const used = new Set(state.panes.map(p => p.ocSymbol));
                const nextSym = presets.find(s => !used.has(s)) || presets[state.panes.length % presets.length];
                createPane(nextSym, '5m');
            }
        }

        scopeQueryAll('.aic-layout-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.aicLayout === mode);
        });
        const arrangeBtn = document.getElementById(elId('arrange-cascade-btn'));
        if (arrangeBtn) arrangeBtn.classList.toggle('hidden', mode !== 'cascade');
        updateFullscreenUiLabels();

        applyLayoutGeometry();
        if (mode === 'cascade') {
            requestAnimationFrame(() => arrangeCascadeWindows());
        }
    }

    function applyLayoutGeometry() {
        const stage = document.getElementById(elId('workspace-stage'));
        if (!stage) return;
        stage.dataset.layout = state.maximizedPaneId ? 'single' : state.layout;

        // Determine the exact 2 visible panes when in Split (2) layout so extra panes from Grid/Cascade never crowd Split
        let splitVisibleIds = null;
        if (!state.maximizedPaneId && state.layout === 'split' && state.panes.length > 2) {
            const active = getActivePane() || state.panes[0];
            const companion = state.panes.find(p => p.id !== active.id) || state.panes[1];
            splitVisibleIds = new Set([active.id, companion?.id].filter(Boolean));
        }

        state.panes.forEach((p, idx) => {
            if (!p.el) return;
            const isMax = state.maximizedPaneId === p.id;
            const hideOther = Boolean(state.maximizedPaneId && !isMax);
            const hideInSingle = !state.maximizedPaneId && state.layout === 'single' && idx > 0 && p.id !== state.activePaneId;
            const hideInSplit = Boolean(splitVisibleIds && !splitVisibleIds.has(p.id));
            p.el.classList.toggle('hidden', hideOther || hideInSingle || hideInSplit);
            p.el.classList.toggle('is-maximized', isMax);

            const closeBtn = p.el.querySelector('.aic-btn-close');
            if (closeBtn) closeBtn.disabled = state.panes.length <= 1;

            if (state.layout !== 'cascade' || isMax) {
                p.el.style.left = '';
                p.el.style.top = '';
                p.el.style.width = '';
                p.el.style.height = '';
                p.el.style.zIndex = '';
            } else if (!p.cascadePos) {
                arrangeCascadeWindows();
            } else {
                p.el.style.left = `${p.cascadePos.left}px`;
                p.el.style.top = `${p.cascadePos.top}px`;
                if (p.cascadePos.width) p.el.style.width = `${p.cascadePos.width}px`;
                if (p.cascadePos.height) p.el.style.height = `${p.cascadePos.height}px`;
            }
        });

        // If single mode and activePaneId was hidden, ensure at least active pane is visible
        if (!state.maximizedPaneId && state.layout === 'single') {
            const active = getActivePane();
            state.panes.forEach(p => {
                if (p.el) p.el.classList.toggle('hidden', p.id !== active?.id);
            });
        }

        requestAnimationFrame(() => resizeAllPaneCharts());
        setTimeout(() => resizeAllPaneCharts(), 120);
        setTimeout(() => resizeAllPaneCharts(), 320);
    }

    function resizeAllPaneCharts() {
        state.panes.forEach(p => {
            if (!p.chart || !p.chartHost || p.el?.classList.contains('hidden')) return;
            const w = Math.floor(p.chartHost.clientWidth || 0);
            const h = Math.floor(p.chartHost.clientHeight || 0);
            if (w > 80 && h > 80) {
                try { p.chart.applyOptions({ width: w, height: h }); } catch (_) {}
                // Reposition after Lightweight Charts finishes its internal async canvas & price-scale layout
                requestAnimationFrame(() => {
                    schedulePaneOverlayReposition(p);
                });
            }
        });
    }

    function syncOptionChainDrawerState() {
        const body = document.getElementById(elId('main-grid'));
        const btn = document.getElementById(elId('toggle-oc-btn'));
        if (body) body.classList.toggle('is-oc-hidden', !state.showOptionChain);
        if (btn) btn.classList.toggle('active', state.showOptionChain);
        setTimeout(resizeAllPaneCharts, 40);
        setTimeout(resizeAllPaneCharts, 180);
    }

    // =========================================================================
    // Fetching Live Candles & Rendering AI Chart + Immutable Signal Windows
    // =========================================================================
    async function loadPaneData(pane, isFullLoad = false) {
        if (!pane || (!isFullLoad && pane.loading)) return;
        const mySeq = ++pane.loadSeq;
        pane.loading = true;
        const loadEl = pane.chartHost?.querySelector('.aic-win-loading');
        if (isFullLoad && loadEl) {
            loadEl.textContent = tr('aic_chart_loading', { sym: getScriptDisplayLabel(pane.ocSymbol), tf: pane.interval.toUpperCase() });
            loadEl.classList.remove('hidden');
        }

        try {
            const expKey = getMcxExpiryKeyForChartSym(pane.chartSymbol);
            const selExp = expKey ? String(window.__rfHeaderSelectedExpiries?.[expKey] || '').trim() : '';
            const todayIstIso = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
            const expQs = (/^\d{4}-\d{2}-\d{2}$/.test(selExp) && selExp >= todayIstIso) ? `&expiry=${encodeURIComponent(selExp)}` : '';
            const url = `/api/yahoo?symbol=${encodeURIComponent(pane.chartSymbol)}&interval=${encodeURIComponent(pane.interval)}${expQs}`;
            const res = await fetch(url, { cache: 'no-store' });
            const data = await res.json();
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
            if (mySeq !== pane.loadSeq) return;

            const rawCandles = Array.isArray(data.candles) ? data.candles : [];
            const baseSanitized = (window.RfTvCharts && typeof window.RfTvCharts.sanitizeCandlesForTv === 'function')
                ? window.RfTvCharts.sanitizeCandlesForTv(rawCandles)
                : rawCandles.filter(c => c && Number.isFinite(c.time) && c.close > 0);

            if (baseSanitized.length === 0) {
                if (loadEl) {
                    loadEl.textContent = tr('aic_chart_no_data', { sym: pane.ocSymbol });
                    loadEl.classList.remove('hidden');
                }
                return;
            }

            // Reconcile fetched historical bars with live-accumulated real-time candles so
            // 25s background sync NEVER erases real-time forming highs/lows or newly rolled bars!
            const sanitized = (window.RfAiChartsEngine?.reconcileHistoryWithLiveCandles)
                ? window.RfAiChartsEngine.reconcileHistoryWithLiveCandles(
                    baseSanitized,
                    (!isFullLoad && Array.isArray(pane.candles)) ? pane.candles : [],
                    pane.interval
                )
                : baseSanitized;

            const wasNearRightEdge = isPaneNearRealtimeEdge(pane);

            // Patch latest real-time live tick (from WS stream or data.livePrice) so Gold/Silver never lag behind MCX Live
            const streamItem = state.latestStreamMap?.[pane.chartSymbol];
            const streamPrice = Number(streamItem?.price);
            const apiLivePrice = Number(data.livePrice);
            const effectiveLive = (Number.isFinite(streamPrice) && streamPrice > 0)
                ? streamPrice
                : (Number.isFinite(apiLivePrice) && apiLivePrice > 0 ? apiLivePrice : sanitized[sanitized.length - 1].close);
            const streamPrev = Number(streamItem?.prevClose);
            const streamChg = Number(streamItem?.change);
            const apiPrev = Number(data.prevClose);
            const effectivePrev = (Number.isFinite(streamPrev) && streamPrev > 0)
                ? streamPrev
                : ((Number.isFinite(streamPrice) && streamPrice > 0 && Number.isFinite(streamChg))
                    ? (streamPrice - streamChg)
                    : (Number.isFinite(apiPrev) && apiPrev > 0 ? apiPrev : sanitized[0].open));

            if (window.RfAiChartsEngine?.mergeLiveTickIntoAiCandles && Number.isFinite(effectiveLive) && effectiveLive > 0) {
                const mState = streamItem?.marketState || data.marketState || null;
                const liveEpoch = String(mState || '').toUpperCase() === 'OPEN'
                    ? Math.floor(Date.now() / 1000)
                    : (Number(streamItem?.epoch || streamItem?.liveTime || data.liveTime) || Math.floor(Date.now() / 1000));
                window.RfAiChartsEngine.mergeLiveTickIntoAiCandles(sanitized, pane.interval, {
                    livePrice: effectiveLive,
                    liveTime: liveEpoch,
                    marketState: mState
                });
            }

            pane.candles = sanitized;
            pane.candleByTime = new Map();
            for (let i = 0; i < sanitized.length; i++) {
                pane.candleByTime.set(sanitized[i].time, sanitized[i]);
            }
            pane.livePrice = effectiveLive;
            pane.prevClose = effectivePrev;
            pane.expiry = streamItem?.expiry || data.expiry || pane.expiry || '';
            pane.marketState = String(streamItem?.marketState || data.marketState || pane.marketState || '').toUpperCase();
            if (pane.marketState) state.marketStatesBySym[pane.chartSymbol] = pane.marketState;
            pane.lastTickAt = Date.now();

            if (loadEl) loadEl.classList.add('hidden');
            preStampPaneClosedCandles(pane);
            renderOrUpdatePaneChart(pane);
            if (!isFullLoad && wasNearRightEdge && pane.chart) {
                try { pane.chart.timeScale().scrollToRealTime(); } catch (_) {}
            }
        } catch (err) {
            if (mySeq !== pane.loadSeq) return;
            if (loadEl && !pane.chart) {
                loadEl.textContent = `Chart error: ${err?.message || 'retrying...'}`;
                loadEl.classList.remove('hidden');
            }
        } finally {
            if (mySeq === pane.loadSeq) pane.loading = false;
        }
    }

    function updatePanePriceReadout(pane) {
        if (!pane?.el) return;
        const decimals = getDecimalsForChart(pane.chartSymbol);
        const ltpEl = pane.el.querySelector('.aic-win-ltp');
        const chgEl = pane.el.querySelector('.aic-win-chg');
        const pulseEl = pane.el.querySelector('.aic-win-live-pulse');
        const lp = pane.livePrice;
        const pc = pane.prevClose;
        const curPrefix = (pane.chartSymbol === 'GC=F' || pane.chartSymbol === 'SI=F') ? '$' : '₹';

        if (ltpEl && Number.isFinite(lp) && lp > 0) {
            ltpEl.textContent = `${curPrefix}${fmtNum(lp, decimals)}`;
        }
        if (chgEl && Number.isFinite(lp) && Number.isFinite(pc) && pc > 0) {
            const diff = lp - pc;
            const pct = (diff / pc) * 100;
            chgEl.textContent = `${diff >= 0 ? '+' : ''}${fmtNum(diff, decimals)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
            chgEl.className = `aic-win-chg ${diff >= 0 ? 'is-up' : 'is-down'}`;
        }
        if (pulseEl) {
            const nowStr = new Date().toLocaleTimeString('en-IN', { hour12: false, timeZone: 'Asia/Kolkata' });
            const isMcxMetal = Boolean(getMcxExpiryKeyForChartSym(pane.chartSymbol));
            const expPrefix = (isMcxMetal && pane.expiry) ? `Exp ${pane.expiry} · ` : '';
            pulseEl.textContent = `${expPrefix}● ${nowStr}`;
        }
    }

    function isPaneNearRealtimeEdge(pane) {
        if (!pane || !pane.chart) return true;
        try {
            const pos = pane.chart.timeScale().scrollPosition();
            return !Number.isFinite(pos) || pos >= -2.5;
        } catch (_) {
            return true;
        }
    }

    function applyLiveTickToPane(pane, tickData, isWsSource = false) {
        const Engine = window.RfAiChartsEngine;
        if (!pane || !Engine || !pane.chart || !pane.series?.candles || !Array.isArray(pane.candles) || pane.candles.length === 0) {
            return;
        }
        const livePrice = Number(tickData?.livePrice);
        if (!Number.isFinite(livePrice) || livePrice <= 0) return;

        const prevClose = Number(tickData?.prevClose);
        pane.livePrice = livePrice;
        if (Number.isFinite(prevClose) && prevClose > 0) {
            pane.prevClose = prevClose;
        }
        pane.lastTickAt = Date.now();
        if (isWsSource) pane.lastWsTickAt = pane.lastTickAt;

        const wasNearRightEdge = isPaneNearRealtimeEdge(pane);
        const merged = Engine.mergeLiveTickIntoAiCandles(pane.candles, pane.interval, tickData);
        updatePanePriceReadout(pane);

        if (!merged || !merged.bar) return;

        const bar = merged.bar;
        pane.candleByTime.set(bar.time, bar);

        const paneIndFlags = getEffectivePaneIndicators(pane);
        try {
            pane.series.candles.update({
                time: bar.time,
                open: bar.open,
                high: bar.high,
                low: bar.low,
                close: bar.close
            });
            if (paneIndFlags.volume && pane.series.volume) {
                pane.series.volume.update({
                    time: bar.time,
                    value: Math.max(0, Number(bar.volume) || 0),
                    color: bar.close >= bar.open ? 'rgba(34, 197, 94, 0.55)' : 'rgba(239, 68, 68, 0.55)'
                });
            }
        } catch (_) {
            // Fallback full redraw if upstream timestamp ever shifted out of order
            try {
                pane.series.candles.setData(pane.candles.map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })));
            } catch (_e2) {}
        }

        // Track & lock live bar ATM CE/PE OHLC monotonically without altering already closed candle stamps
        if (typeof Engine.resolveStampedCandleAtmOptionOhlc === 'function') {
            const chainData = getPaneOptionChainData(pane);
            const ctx = getPaneCandleStampContext(pane, chainData);
            if (ctx) {
                if (merged.rolledNewBar && pane.candles.length >= 2) {
                    const prevClosedBar = pane.candles[pane.candles.length - 2];
                    if (prevClosedBar) {
                        Engine.resolveStampedCandleAtmOptionOhlc({
                            bar: prevClosedBar,
                            barTimeSec: prevClosedBar.time,
                            stampMap: ctx.map,
                            stampStorageKey: ctx.key,
                            ocData: chainData,
                            chartSymbol: pane.chartSymbol,
                            liveSpot: livePrice,
                            ocSymbol: pane.ocSymbol,
                            isClosedBar: true,
                            persist: true
                        });
                    }
                }
                Engine.resolveStampedCandleAtmOptionOhlc({
                    bar,
                    barTimeSec: bar.time,
                    stampMap: ctx.map,
                    stampStorageKey: ctx.key,
                    ocData: chainData,
                    chartSymbol: pane.chartSymbol,
                    liveSpot: livePrice,
                    ocSymbol: pane.ocSymbol,
                    isClosedBar: String(tickData?.marketState || pane.marketState || '').toUpperCase() === 'CLOSED',
                    persist: false
                });
            }
        }

        // Check if any ACTIVE signal just crossed Tgt 1 or SL 2, or if a Tgt 1 signal just crossed Tgt 2 live on this tick
        let liveOutcomeChanged = false;
        const activeSigs = pane.lastAnalysis?.signals;
        if (Array.isArray(activeSigs)) {
            for (let i = 0; i < activeSigs.length; i++) {
                const s = activeSigs[i];
                const isBuy = s.direction === 'BUY';
                if (s.status === 'ACTIVE') {
                    const t1 = Number(s.tgt1 ?? s.target);
                    const s2 = Number(s.sl ?? s.sl1 ?? s.sl2);
                    if ((isBuy && (livePrice >= t1 || livePrice <= s2)) || (!isBuy && (livePrice <= t1 || livePrice >= s2))) {
                        liveOutcomeChanged = true;
                        break;
                    }
                } else if (s.status === 'TARGET_HIT' && !s.tgt2Hit && Number(s.targetHitLevel) < 2) {
                    const t2 = Number(s.tgt2 ?? s.target);
                    if ((isBuy && livePrice >= t2) || (!isBuy && livePrice <= t2)) {
                        liveOutcomeChanged = true;
                        break;
                    }
                }
            }
        }

        if (merged.rolledNewBar || liveOutcomeChanged) {
            renderOrUpdatePaneChart(pane);
            if (state.active && merged.rolledNewBar && wasNearRightEdge) {
                try { pane.chart.timeScale().scrollToRealTime(); } catch (_) {}
            }
        } else if (state.active) {
            const hasPriceOverlay = isDigital
                ? (paneIndFlags.vwap || paneIndFlags.ema921 || paneIndFlags.squeeze || paneIndFlags.adxRsi)
                : (paneIndFlags.emaCross || paneIndFlags.supertrend || paneIndFlags.vwap || paneIndFlags.bb || paneIndFlags.pivot || paneIndFlags.adx);
            if (hasPriceOverlay && merged.changed) {
                const nowMs = Date.now();
                if (!pane.lastOverlayTickRefreshAt || (nowMs - pane.lastOverlayTickRefreshAt >= 2000)) {
                    pane.lastOverlayTickRefreshAt = nowMs;
                    syncPaneOptionalOverlays(pane, null);
                }
            }
            schedulePaneOverlayReposition(pane);
        }

        if (pane.id === state.activePaneId && typeof wsConfig.onActivePaneUpdated === 'function') {
            const nowMs = Date.now();
            const fullSyncDue = Boolean(merged.rolledNewBar) || !pane._lastProPanelTickSyncAt || (nowMs - pane._lastProPanelTickSyncAt >= 1200);
            if (fullSyncDue) pane._lastProPanelTickSyncAt = nowMs;
            wsConfig.onActivePaneUpdated(pane, pane.lastAnalysis || null, { tickOnly: !fullSyncDue });
        }
    }

    function applyLiveMarketStream(d, streamMap) {
        if (!streamMap || typeof streamMap !== 'object') return;
        state.latestStreamMap = streamMap;

        const nowSec = Math.floor(Date.now() / 1000);
        // Live-sync AI Option Chain spot readout every 500ms/1s with the exact stream price
        const ocSpotEl = state.active ? document.getElementById(elId('oc-spot')) : null;
        if (ocSpotEl && state.ocSymbol) {
            const ocChartSym = ocToChartSymbol(state.ocSymbol);
            const ocItem = streamMap[ocChartSym];
            if (ocItem && Number.isFinite(Number(ocItem.price)) && Number(ocItem.price) > 0) {
                const isMcx = Boolean(getMcxExpiryKeyForChartSym(ocChartSym));
                const dec = isMcx ? 0 : 2;
                const pfx = (ocChartSym === 'GC=F' || ocChartSym === 'SI=F') ? '$' : '₹';
                ocSpotEl.textContent = `${pfx}${fmtNum(Number(ocItem.price), dec)}`;
            }
        }

        for (let i = 0; i < state.panes.length; i++) {
            const pane = state.panes[i];
            if (!pane || pane.loading || !pane.el || pane.el.classList.contains('hidden')) continue;
            const item = streamMap[pane.chartSymbol];
            if (!item || !Number.isFinite(Number(item.price)) || Number(item.price) <= 0) continue;

            if (item.expiry) pane.expiry = item.expiry;
            if (item.marketState) {
                pane.marketState = String(item.marketState).toUpperCase();
                state.marketStatesBySym[pane.chartSymbol] = pane.marketState;
            }
            const price = Number(item.price);
            const chg = Number(item.change || 0);
            const prevClose = Number.isFinite(Number(item.prevClose)) && Number(item.prevClose) > 0
                ? Number(item.prevClose)
                : (price - chg);
            const itemEpoch = Number(item.epoch || item.liveTime);

            applyLiveTickToPane(pane, {
                livePrice: price,
                prevClose,
                liveTime: (Number.isFinite(itemEpoch) && itemEpoch > 1e8) ? Math.floor(itemEpoch) : nowSec,
                marketState: item.marketState || null
            }, true);
        }
    }

    async function pollVisiblePanesFastTicks1s() {
        if (!state.active || state.tickPollInFlight) return;
        const now = Date.now();
        const eligiblePanes = state.panes.filter(p =>
            p && !p.loading && p.chart && p.candles.length > 0 &&
            p.el && !p.el.classList.contains('hidden') &&
            (now - (p.lastWsTickAt || 0) >= 1200)
        );
        if (eligiblePanes.length === 0) return;

        state.tickPollInFlight = true;
        try {
            const uniqueSyms = Array.from(new Set(eligiblePanes.map(p => p.chartSymbol)));
            const results = new Map();
            await Promise.allSettled(uniqueSyms.map(async (sym) => {
                const expKey = getMcxExpiryKeyForChartSym(sym);
                const selExp = expKey ? String(window.__rfHeaderSelectedExpiries?.[expKey] || '').trim() : '';
                const todayIstIso = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
                const expQs = (/^\d{4}-\d{2}-\d{2}$/.test(selExp) && selExp >= todayIstIso) ? `&expiry=${encodeURIComponent(selExp)}` : '';
                const res = await fetch(`/api/yahoo?symbol=${encodeURIComponent(sym)}&tick=1${expQs}`, { cache: 'no-store' });
                if (res.ok) {
                    const tickJson = await res.json();
                    if (tickJson && Number.isFinite(Number(tickJson.livePrice)) && Number(tickJson.livePrice) > 0) {
                        results.set(sym, tickJson);
                    }
                }
            }));

            for (let i = 0; i < eligiblePanes.length; i++) {
                const pane = eligiblePanes[i];
                const tick = results.get(pane.chartSymbol);
                if (tick && !pane.loading) {
                    applyLiveTickToPane(pane, tick, false);
                }
            }
        } catch (_) {
        } finally {
            state.tickPollInFlight = false;
        }
    }

    function renderOrUpdatePaneChart(pane) {
        const LWC = window.LightweightCharts;
        const Engine = isDigital ? window.RfAiDigitalEngine : window.RfAiChartsEngine;
        if (!LWC || !Engine || !pane.chartHost || pane.candles.length === 0) return;

        const decimals = getDecimalsForChart(pane.chartSymbol);
        const minMove = decimals === 0 ? 1 : (decimals === 3 ? 0.001 : 0.01);
        const analysis = isDigital
            ? Engine.generateAiDigitalSignals(pane.candles, {
                symbol: pane.chartSymbol,
                interval: pane.interval,
                minProfitPts: state.minProfitPts,
                maxProfitPts: state.maxProfitPts,
                decimals,
                livePrice: pane.livePrice,
                excludeLastBar: true
            })
            : (isCandleBasic && typeof Engine.generateCandleChartBasicSignals === 'function')
                ? Engine.generateCandleChartBasicSignals(pane.candles, {
                    symbol: pane.chartSymbol,
                    interval: pane.interval,
                    minProfitPts: state.minProfitPts,
                    maxProfitPts: state.maxProfitPts,
                    decimals,
                    livePrice: pane.livePrice,
                    excludeLastBar: true,
                    indicatorConfig: window.candleTabState?.indicatorConfig || null
                })
                : Engine.generateAiChartSignals(pane.candles, {
                    symbol: pane.chartSymbol,
                    interval: pane.interval,
                    minProfitPts: state.minProfitPts,
                    maxProfitPts: state.maxProfitPts,
                    decimals,
                    livePrice: pane.livePrice,
                    excludeLastBar: true
                });
        pane.lastAnalysis = analysis;

        updatePaneHeaderAndStrip(pane, analysis, decimals);
        if (pane.id === state.activePaneId && typeof wsConfig.onActivePaneUpdated === 'function') {
            wsConfig.onActivePaneUpdated(pane, analysis, { reason: 'render' });
        }

        const candles = pane.candles;
        const light = isLightTheme();

        if (!pane.chart) {
            const w = Math.max(300, pane.chartHost.clientWidth || 640);
            const h = Math.max(260, pane.chartHost.clientHeight || 420);
            pane.chartHost.innerHTML = '';

            const chart = LWC.createChart(pane.chartHost, {
                width: w,
                height: h,
                layout: {
                    background: { type: LWC.ColorType.Solid, color: light ? '#ffffff' : '#090f1d' },
                    textColor: light ? '#64748b' : '#94a3b8',
                    fontFamily: "'JetBrains Mono', 'Plus Jakarta Sans', monospace",
                    fontSize: 11,
                    panes: {
                        separatorColor: light ? 'rgba(15,23,42,0.12)' : 'rgba(148,163,184,0.16)',
                        enableResize: true
                    }
                },
                grid: {
                    vertLines: { color: light ? 'rgba(15,23,42,0.06)' : 'rgba(148,163,184,0.07)' },
                    horzLines: { color: light ? 'rgba(15,23,42,0.06)' : 'rgba(148,163,184,0.07)' }
                },
                crosshair: {
                    mode: LWC.CrosshairMode.Normal,
                    vertLine: { color: '#38bdf8', width: 1, style: LWC.LineStyle.Dashed },
                    horzLine: { color: '#38bdf8', width: 1, style: LWC.LineStyle.Dashed }
                },
                rightPriceScale: {
                    borderColor: light ? 'rgba(15,23,42,0.12)' : 'rgba(148,163,184,0.18)',
                    scaleMargins: { top: 0.30, bottom: 0.30 }
                },
                timeScale: {
                    borderColor: light ? 'rgba(15,23,42,0.12)' : 'rgba(148,163,184,0.18)',
                    timeVisible: true,
                    secondsVisible: false,
                    rightOffset: 6,
                    barSpacing: 8,
                    minBarSpacing: 2.5,
                    tickMarkFormatter: (time, tickMarkType) => {
                        const sec = typeof time === 'number' ? time : Number(time);
                        if (!Number.isFinite(sec)) return '';
                        const d = new Date(sec * 1000);
                        // Show IST Indian Standard Time on X-axis (matching live header clock)
                        if (pane.interval === '1d' || tickMarkType <= 2) {
                            return d.toLocaleDateString('en-IN', {
                                timeZone: 'Asia/Kolkata',
                                day: '2-digit',
                                month: 'short'
                            });
                        }
                        return d.toLocaleTimeString('en-IN', {
                            timeZone: 'Asia/Kolkata',
                            hour: '2-digit',
                            minute: '2-digit',
                            hour12: false
                        });
                    }
                },
                localization: {
                    timeFormatter: (unixSec) => {
                        const d = new Date(Number(unixSec) * 1000);
                        if (pane.interval === '1d') {
                            return d.toLocaleDateString('en-IN', {
                                timeZone: 'Asia/Kolkata',
                                day: '2-digit',
                                month: 'short',
                                year: '2-digit'
                            });
                        }
                        const dt = d.toLocaleDateString('en-IN', {
                            timeZone: 'Asia/Kolkata',
                            day: '2-digit',
                            month: 'short'
                        });
                        const tm = d.toLocaleTimeString('en-IN', {
                            timeZone: 'Asia/Kolkata',
                            hour: '2-digit',
                            minute: '2-digit',
                            hour12: false
                        });
                        return `${dt} ${tm}`;
                    }
                }
            });

            const candleSeries = chart.addSeries(LWC.CandlestickSeries, {
                upColor: '#22c55e',
                downColor: '#ef4444',
                wickUpColor: '#16a34a',
                wickDownColor: '#dc2626',
                borderVisible: false,
                priceFormat: { type: 'price', precision: decimals, minMove }
            }, 0);

            const paneFlags = getEffectivePaneIndicators(pane);

            // Indicator Overlays (Strict 5 Strategy Indicators in AI DIGITAL vs Optional Indicators in AI Charts)
            let createdSeries = { candles: candleSeries, volume: null };
            if (isDigital) {
                const vwapSeries = chart.addSeries(LWC.LineSeries, {
                    color: light ? '#d97706' : '#facc15',
                    lineWidth: 2,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(paneFlags.vwap)
                }, 0);
                const ema9Series = chart.addSeries(LWC.LineSeries, {
                    color: '#22d3ee',
                    lineWidth: 2,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(paneFlags.ema921)
                }, 0);
                const ema21Series = chart.addSeries(LWC.LineSeries, {
                    color: '#c084fc',
                    lineWidth: 2,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(paneFlags.ema921)
                }, 0);
                const bbUpperSeries = chart.addSeries(LWC.LineSeries, {
                    color: light ? '#0284c7' : '#38bdf8',
                    lineWidth: 1.5,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(paneFlags.squeeze),
                    title: 'BB Upper'
                }, 0);
                const bbMiddleSeries = chart.addSeries(LWC.LineSeries, {
                    color: '#f59e0b',
                    lineWidth: 1.5,
                    lineStyle: LWC.LineStyle.Dashed,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(paneFlags.squeeze),
                    title: 'BB Mid'
                }, 0);
                const bbLowerSeries = chart.addSeries(LWC.LineSeries, {
                    color: light ? '#0284c7' : '#38bdf8',
                    lineWidth: 2,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(paneFlags.squeeze),
                    title: 'BB Lower'
                }, 0);
                const kcUpperSeries = chart.addSeries(LWC.LineSeries, {
                    color: '#f472b6',
                    lineWidth: 1.5,
                    lineStyle: LWC.LineStyle.Dotted,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(paneFlags.squeeze),
                    title: 'KC Upper'
                }, 0);
                const kcLowerSeries = chart.addSeries(LWC.LineSeries, {
                    color: '#f472b6',
                    lineWidth: 1.5,
                    lineStyle: LWC.LineStyle.Dotted,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(paneFlags.squeeze),
                    title: 'KC Lower'
                }, 0);
                createdSeries = {
                    candles: candleSeries,
                    vwap: vwapSeries,
                    ema9: ema9Series,
                    ema21: ema21Series,
                    bbUpper: bbUpperSeries,
                    bbMiddle: bbMiddleSeries,
                    bbLower: bbLowerSeries,
                    kcUpper: kcUpperSeries,
                    kcLower: kcLowerSeries,
                    adx: null,
                    rsi: null,
                    volume: null
                };
            } else {
                const initShowLines = isPaneOverlayLinesVisible(pane);
                const ema20Series = chart.addSeries(LWC.LineSeries, {
                    color: '#22c55e',
                    lineWidth: 2,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(initShowLines && paneFlags.emaCross),
                    title: 'EMA 20'
                }, 0);
                const ema60Series = chart.addSeries(LWC.LineSeries, {
                    color: '#ef4444',
                    lineWidth: 2,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(initShowLines && paneFlags.emaCross),
                    title: 'EMA 60'
                }, 0);
                const stUpSeries = chart.addSeries(LWC.LineSeries, {
                    color: '#10b981',
                    lineWidth: 2,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(initShowLines && paneFlags.supertrend),
                    title: 'ST Bull'
                }, 0);
                const stDownSeries = chart.addSeries(LWC.LineSeries, {
                    color: '#f43f5e',
                    lineWidth: 2,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(initShowLines && paneFlags.supertrend),
                    title: 'ST Bear'
                }, 0);
                const vwapSeries = chart.addSeries(LWC.LineSeries, {
                    color: light ? '#d97706' : '#facc15',
                    lineWidth: 2,
                    lineStyle: LWC.LineStyle.Solid,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(initShowLines && paneFlags.vwap),
                    title: 'VWAP'
                }, 0);
                const bbUpperSeries = chart.addSeries(LWC.LineSeries, {
                    color: light ? '#0284c7' : '#38bdf8',
                    lineWidth: 2,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(initShowLines && paneFlags.bb),
                    title: 'BB Upper'
                }, 0);
                const bbMiddleSeries = chart.addSeries(LWC.LineSeries, {
                    color: '#f59e0b',
                    lineWidth: 1.5,
                    lineStyle: LWC.LineStyle.Dashed,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(initShowLines && paneFlags.bb),
                    title: 'BB Mid'
                }, 0);
                const bbLowerSeries = chart.addSeries(LWC.LineSeries, {
                    color: light ? '#0284c7' : '#38bdf8',
                    lineWidth: 2,
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: false,
                    visible: Boolean(initShowLines && paneFlags.bb),
                    title: 'BB Lower'
                }, 0);
                createdSeries = {
                    candles: candleSeries,
                    ema20: ema20Series,
                    ema60: ema60Series,
                    stUp: stUpSeries,
                    stDown: stDownSeries,
                    vwap: vwapSeries,
                    bbUpper: bbUpperSeries,
                    bbMiddle: bbMiddleSeries,
                    bbLower: bbLowerSeries,
                    adx: null,
                    volume: null
                };
            }

            const stArrowsSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            stArrowsSvg.setAttribute('class', 'rf-st72-arrows-svg');
            stArrowsSvg.setAttribute('aria-hidden', 'true');
            pane.chartHost.appendChild(stArrowsSvg);

            const overlayLayer = document.createElement('div');
            overlayLayer.className = 'rf-ai-win-layer';
            pane.chartHost.appendChild(overlayLayer);

            const ohlcHud = document.createElement('div');
            ohlcHud.className = 'aic-ohlc-hud';
            ohlcHud.setAttribute('aria-live', 'off');
            pane.chartHost.appendChild(ohlcHud);

            pane.chart = chart;
            pane.volPane = null;
            pane.adxRsiPane = null;
            pane.adxPane = null;
            pane.series = createdSeries;
            pane.markersPlugin = null;
            pane.pivotLines = [];
            pane.stArrowsSvg = stArrowsSvg;
            pane.st72Markers = [];
            pane.overlayLayer = overlayLayer;
            pane.ohlcHud = ohlcHud;
            if (isCandleBasic) {
                try {
                    chart.priceScale('right').applyOptions({
                        scaleMargins: { top: 0.16, bottom: 0.08 }
                    });
                } catch (_) {}
            }

            try {
                chart.timeScale().subscribeVisibleTimeRangeChange(() => schedulePaneOverlayReposition(pane));
                chart.timeScale().subscribeVisibleLogicalRangeChange(() => schedulePaneOverlayReposition(pane));
                chart.subscribeCrosshairMove((param) => {
                    updatePaneOhlcHud(pane, param);
                    updatePaneOptionAxisCrosshair(pane, param);
                });
            } catch (_) {}

            pane.chartHost.addEventListener('mouseleave', () => {
                if (pane.ohlcHud) pane.ohlcHud.classList.remove('is-visible');
                pane.lastHudRenderKey = '';
                pane.lastCrosshairY = null;
                pane.lastCrosshairPrice = null;
                if (pane.optAxisChRowEl) pane.optAxisChRowEl.classList.add('hidden');
            });

            // Keep parallel CE/PE price axis locked pixel-for-pixel during vertical price-scale drag, wheel zoom, or reset
            const syncOptAxisOnInteract = () => schedulePaneOptionAxisRender(pane);
            pane.chartHost.addEventListener('wheel', syncOptAxisOnInteract, { passive: true });
            pane.chartHost.addEventListener('pointerup', syncOptAxisOnInteract);
            pane.chartHost.addEventListener('dblclick', syncOptAxisOnInteract);
            pane.chartHost.addEventListener('pointermove', (ev) => {
                if (ev.buttons > 0) schedulePaneOptionAxisRender(pane);
            }, { passive: true });

            const ro = new ResizeObserver(() => {
                if (!pane.chart || !pane.chartHost || pane.resizeRaf) return;
                pane.resizeRaf = requestAnimationFrame(() => {
                    pane.resizeRaf = 0;
                    if (!pane.chart || !pane.chartHost) return;
                    const cw = Math.floor(pane.chartHost.clientWidth || 0);
                    const ch = Math.floor(pane.chartHost.clientHeight || 0);
                    if (cw > 120 && ch > 120) {
                        try { pane.chart.applyOptions({ width: cw, height: ch }); } catch (_) {}
                        requestAnimationFrame(() => schedulePaneOverlayReposition(pane));
                    }
                });
            });
            ro.observe(pane.chartHost);
            pane.resizeObserver = ro;
        }

        // Apply candlestick data + optional indicator overlays + crisp above-candle SuperTrend (7,2) SVG arrows
        pane.series.candles.setData(candles.map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })));
        if (isCandleBasic) {
            pane.st72Markers = Array.isArray(analysis.st72Markers) && analysis.st72Markers.length > 0
                ? analysis.st72Markers
                : [];
            // Clear Lightweight Charts built-in markers so large arrows never cover/overlap candle wicks or bodies;
            // crisp high-contrast SVG arrows are rendered strictly ABOVE each exact candle by renderPaneSt72ArrowsSvg().
            if (pane.markersPlugin && typeof pane.markersPlugin.setMarkers === 'function') {
                try { pane.markersPlugin.setMarkers([]); } catch (_) {}
            }
        } else {
            pane.st72Markers = [];
            if (pane.markersPlugin && typeof pane.markersPlugin.setMarkers === 'function') {
                try { pane.markersPlugin.setMarkers([]); } catch (_) {}
            }
        }
        syncPaneOptionalOverlays(pane, analysis);

        if (!pane.didInitialFit) {
            pane.didInitialFit = true;
            const maxBars = 85;
            if (candles.length > maxBars) {
                try {
                    // Use logical range with +6 rightOffset so real-time candles stay visible and never clip off-screen!
                    pane.chart.timeScale().setVisibleLogicalRange({
                        from: Math.max(0, candles.length - maxBars),
                        to: candles.length - 1 + 6
                    });
                } catch (_) {
                    pane.chart.timeScale().fitContent();
                }
            } else {
                pane.chart.timeScale().fitContent();
            }
        }

        syncPaneSignalWindowsDom(pane, analysis.signals, decimals);
        if (isCandleBasic && pane.overlayLayer) {
            pane.overlayLayer.classList.remove('hidden');
        }
        schedulePaneOverlayReposition(pane);
    }

    function getPaneCandleStampContext(pane, ocData) {
        const Engine = window.RfAiChartsEngine;
        if (!pane || !Engine || typeof Engine.buildCandleOptStampCacheKey !== 'function') return null;
        const exp = (typeof Engine.resolveCurrentMonthOptionExpiry === 'function')
            ? Engine.resolveCurrentMonthOptionExpiry(ocData, pane.chartSymbol, pane.ocSymbol)
            : String(ocData?.expiry || ocData?.activeExpiry || pane.ocSyncedExpiry || '').trim();
        const key = Engine.buildCandleOptStampCacheKey({
            chartSymbol: pane.chartSymbol,
            interval: pane.interval,
            expiry: exp
        });
        if (!pane.stampedCandleOptByTime || pane.stampedCandleOptKey !== key) {
            pane.stampedCandleOptKey = key;
            pane.stampedCandleOptByTime = Engine.loadCandleOptionStampMap(key);
        }
        return { key, map: pane.stampedCandleOptByTime };
    }

    function preStampPaneClosedCandles(pane, ocData = null) {
        const Engine = window.RfAiChartsEngine;
        if (!pane || !Engine || typeof Engine.resolveStampedCandleAtmOptionOhlc !== 'function') return;
        const bars = Array.isArray(pane.candles) ? pane.candles : [];
        if (bars.length === 0) return;
        const chainData = ocData || getPaneOptionChainData(pane);
        const ctx = getPaneCandleStampContext(pane, chainData);
        if (!ctx) return;
        const lastBar = bars[bars.length - 1];
        const lastBarTime = Number(lastBar?.time);
        const mState = String(pane.marketState || state.marketStatesBySym?.[pane.chartSymbol] || '').toUpperCase();
        const isMarketClosed = mState === 'CLOSED';
        const liveSpot = (Number.isFinite(Number(pane.livePrice)) && Number(pane.livePrice) > 0)
            ? Number(pane.livePrice)
            : Number(lastBar?.close);
        let didAny = false;
        for (let i = 0; i < bars.length; i++) {
            const b = bars[i];
            const bTime = Number(b?.time);
            const isClosedBar = isMarketClosed || (Number.isFinite(lastBarTime) && bTime < lastBarTime);
            const res = Engine.resolveStampedCandleAtmOptionOhlc({
                bar: b,
                barTimeSec: bTime,
                stampMap: ctx.map,
                stampStorageKey: ctx.key,
                ocData: chainData,
                chartSymbol: pane.chartSymbol,
                liveSpot,
                ocSymbol: pane.ocSymbol,
                isClosedBar,
                persist: false
            });
            if (res && res.didStamp) didAny = true;
        }
        if (didAny && typeof Engine.saveCandleOptionStampMap === 'function') {
            Engine.saveCandleOptionStampMap(ctx.key, ctx.map);
        }
    }

    function updatePaneOhlcHud(pane, param) {
        const hud = pane?.ohlcHud;
        if (!hud) return;
        if (!param || !param.time || !param.point || param.point.x < 0 || param.point.y < 0) {
            hud.classList.remove('is-visible');
            pane.lastHudRenderKey = '';
            return;
        }
        const seriesBar = param.seriesData && pane.series?.candles ? param.seriesData.get(pane.series.candles) : null;
        const tSec = typeof param.time === 'number' ? param.time : Number(param.time);
        const storedBar = Number.isFinite(tSec) && pane.candleByTime ? pane.candleByTime.get(tSec) : null;
        const bar = storedBar || (
            (seriesBar && Number.isFinite(Number(seriesBar.open)) && Number.isFinite(Number(seriesBar.close)))
                ? seriesBar
                : null
        );

        if (!bar || !Number.isFinite(Number(bar.open)) || !Number.isFinite(Number(bar.high)) || !Number.isFinite(Number(bar.low)) || !Number.isFinite(Number(bar.close))) {
            hud.classList.remove('is-visible');
            pane.lastHudRenderKey = '';
            return;
        }

        const decimals = getDecimalsForChart(pane.chartSymbol);
        const o = Number(bar.open);
        const h = Number(bar.high);
        const l = Number(bar.low);
        const c = Number(bar.close);
        const diff = c - o;
        const pct = o > 0 ? (diff / o) * 100 : 0;
        const upCls = diff >= 0 ? 'is-up' : 'is-down';
        const sign = diff >= 0 ? '+' : '';
        const timeStr = fmtHoverDateTime(tSec, pane.interval);

        const Engine = window.RfAiChartsEngine;
        let atmOhlc = null;
        if (Engine && (typeof Engine.resolveStampedCandleAtmOptionOhlc === 'function' || typeof Engine.computeCandleAtmOptionOhlc === 'function')) {
            const ocData = getPaneOptionChainData(pane);
            const lastBar = Array.isArray(pane.candles) && pane.candles.length ? pane.candles[pane.candles.length - 1] : null;
            const mState = String(pane.marketState || state.marketStatesBySym?.[pane.chartSymbol] || '').toUpperCase();
            const isClosedBar = mState === 'CLOSED' || !lastBar || tSec < Number(lastBar.time);
            const liveSpot = (Number.isFinite(Number(pane.livePrice)) && Number(pane.livePrice) > 0)
                ? Number(pane.livePrice)
                : (lastBar ? Number(lastBar.close) : null);

            if (typeof Engine.resolveStampedCandleAtmOptionOhlc === 'function') {
                const ctx = getPaneCandleStampContext(pane, ocData);
                const resolved = Engine.resolveStampedCandleAtmOptionOhlc({
                    bar: { open: o, high: h, low: l, close: c },
                    barTimeSec: tSec,
                    stampMap: ctx?.map || null,
                    stampStorageKey: ctx?.key || '',
                    ocData,
                    chartSymbol: pane.chartSymbol,
                    liveSpot,
                    ocSymbol: pane.ocSymbol,
                    isClosedBar,
                    persist: isClosedBar
                });
                atmOhlc = resolved?.stampedOhlc || null;
            } else {
                atmOhlc = Engine.computeCandleAtmOptionOhlc(
                    { open: o, high: h, low: l, close: c },
                    ocData,
                    pane.chartSymbol,
                    liveSpot,
                    pane.ocSymbol
                );
            }
        }

        const renderKey = `${tSec}|${o}|${h}|${l}|${c}|${atmOhlc ? `${atmOhlc.atmStrike}|${atmOhlc.ce.open}|${atmOhlc.ce.high}|${atmOhlc.ce.low}|${atmOhlc.ce.close}|${atmOhlc.pe.open}|${atmOhlc.pe.high}|${atmOhlc.pe.low}|${atmOhlc.pe.close}` : 'noopt'}`;
        if (pane.lastHudRenderKey === renderKey && hud.classList.contains('is-visible')) {
            return;
        }
        pane.lastHudRenderKey = renderKey;

        let atmOptHtml = '';
        if (atmOhlc && atmOhlc.ce && atmOhlc.pe) {
            const od = atmOhlc.optDecimals;
            const ceCls = atmOhlc.ce.diff >= 0 ? 'is-up' : 'is-down';
            const peCls = atmOhlc.pe.diff >= 0 ? 'is-up' : 'is-down';
            const ceSign = atmOhlc.ce.diff >= 0 ? '+' : '';
            const peSign = atmOhlc.pe.diff >= 0 ? '+' : '';
            const expTag = atmOhlc.expiryTag ? `<span class="aic-ohlc-exp-badge">${escapeHtml(atmOhlc.expiryTag)}</span>` : '';
            const hudLot = Number(atmOhlc.lotSize) || window.RfOptionLotSize?.resolve?.(pane.ocSymbol || pane.chartSymbol, getPaneOptionChainData(pane)) || 0;
            const hudLotTag = hudLot > 0 ? ` · Lot = ${hudLot}` : '';
            atmOptHtml = `
                <div class="aic-ohlc-opt-block">
                    <div class="aic-ohlc-opt-row is-ce">
                        <span class="aic-ohlc-opt-tag is-ce">ATM ${escapeHtml(atmOhlc.strikeFormatted)} CE${escapeHtml(hudLotTag)}</span>
                        <span class="aic-ohlc-item"><em>O</em><strong>₹${fmtNum(atmOhlc.ce.open, od)}</strong></span>
                        <span class="aic-ohlc-item"><em>H</em><strong>₹${fmtNum(atmOhlc.ce.high, od)}</strong></span>
                        <span class="aic-ohlc-item"><em>L</em><strong>₹${fmtNum(atmOhlc.ce.low, od)}</strong></span>
                        <span class="aic-ohlc-item"><em>C</em><strong class="${ceCls}">₹${fmtNum(atmOhlc.ce.close, od)}</strong></span>
                        <span class="aic-ohlc-chg ${ceCls}">${ceSign}${fmtNum(atmOhlc.ce.diff, od)}</span>
                        ${expTag}
                    </div>
                    <div class="aic-ohlc-opt-row is-pe">
                        <span class="aic-ohlc-opt-tag is-pe">ATM ${escapeHtml(atmOhlc.strikeFormatted)} PE${escapeHtml(hudLotTag)}</span>
                        <span class="aic-ohlc-item"><em>O</em><strong>₹${fmtNum(atmOhlc.pe.open, od)}</strong></span>
                        <span class="aic-ohlc-item"><em>H</em><strong>₹${fmtNum(atmOhlc.pe.high, od)}</strong></span>
                        <span class="aic-ohlc-item"><em>L</em><strong>₹${fmtNum(atmOhlc.pe.low, od)}</strong></span>
                        <span class="aic-ohlc-item"><em>C</em><strong class="${peCls}">₹${fmtNum(atmOhlc.pe.close, od)}</strong></span>
                        <span class="aic-ohlc-chg ${peCls}">${peSign}${fmtNum(atmOhlc.pe.diff, od)}</span>
                    </div>
                </div>
            `;
        }

        hud.innerHTML = `
            <div class="aic-ohlc-spot-row">
                <span class="aic-ohlc-time">${escapeHtml(timeStr)}</span>
                <span class="aic-ohlc-item"><em>O</em><strong>${fmtNum(o, decimals)}</strong></span>
                <span class="aic-ohlc-item"><em>H</em><strong>${fmtNum(h, decimals)}</strong></span>
                <span class="aic-ohlc-item"><em>L</em><strong>${fmtNum(l, decimals)}</strong></span>
                <span class="aic-ohlc-item"><em>C</em><strong class="${upCls}">${fmtNum(c, decimals)}</strong></span>
                <span class="aic-ohlc-chg ${upCls}">${sign}${fmtNum(diff, decimals)} <span class="aic-ohlc-pct">(${sign}${pct.toFixed(2)}%)</span></span>
            </div>
            ${atmOptHtml}
        `;
        hud.classList.add('is-visible');
    }

    function syncPaneOptionalOverlays(pane, analysis = null) {
        const LWC = window.LightweightCharts;
        const Engine = isDigital ? window.RfAiDigitalEngine : window.RfAiChartsEngine;
        if (!LWC || !Engine || !pane || !pane.chart || !pane.series || !Array.isArray(pane.candles) || pane.candles.length === 0) {
            return;
        }

        const flags = getEffectivePaneIndicators(pane);
        const data = isDigital
            ? (typeof Engine.buildDigitalIndicatorSeriesData === 'function'
                ? Engine.buildDigitalIndicatorSeriesData(pane.candles, analysis?.indicators || null, flags)
                : null)
            : (typeof Engine.buildOptionalIndicatorSeriesData === 'function'
                ? Engine.buildOptionalIndicatorSeriesData(pane.candles, analysis?.indicators || null, { ...flags, symbol: pane.chartSymbol })
                : null);
        if (!data) return;

        const applyLine = (series, visible, points) => {
            if (!series) return;
            try {
                series.applyOptions({ visible: Boolean(visible) });
                series.setData(visible ? points : []);
            } catch (_) {}
        };

        let subPaneToggled = false;
        const removeSubPaneSafely = (targetPaneObj) => {
            if (!targetPaneObj || typeof pane.chart.removePane !== 'function') return;
            try {
                const panes = typeof pane.chart.panes === 'function' ? pane.chart.panes() : [];
                const idx = panes.indexOf(targetPaneObj);
                if (idx > 0) pane.chart.removePane(idx);
            } catch (_) {}
        };

        const showLines = isPaneOverlayLinesVisible(pane);

        if (isDigital) {
            applyLine(pane.series.vwap, showLines && flags.vwap, data.vwap);
            applyLine(pane.series.ema9, showLines && flags.ema921, data.ema9);
            applyLine(pane.series.ema21, showLines && flags.ema921, data.ema21);
            applyLine(pane.series.bbUpper, showLines && flags.squeeze, data.bbUpper);
            applyLine(pane.series.bbMiddle, showLines && flags.squeeze, data.bbMiddle);
            applyLine(pane.series.bbLower, showLines && flags.squeeze, data.bbLower);
            applyLine(pane.series.kcUpper, showLines && flags.squeeze, data.kcUpper);
            applyLine(pane.series.kcLower, showLines && flags.squeeze, data.kcLower);

            // Dynamic ADX(14) + RSI(14) oscillator sub-pane
            const wantOscPane = Boolean(showLines && flags.adxRsi);
            if (wantOscPane && !pane.adxRsiPane) {
                try {
                    const oscPane = pane.chart.addPane();
                    const ch = pane.chartHost ? Math.max(260, pane.chartHost.clientHeight || 380) : 380;
                    try { oscPane.setHeight(Math.max(54, Math.round(ch * 0.16))); } catch (_) {}
                    const adxSeries = oscPane.addSeries(LWC.LineSeries, {
                        color: '#fbbf24',
                        lineWidth: 2,
                        priceLineVisible: false,
                        lastValueVisible: true,
                        title: 'ADX'
                    });
                    const rsiSeries = oscPane.addSeries(LWC.LineSeries, {
                        color: '#a855f7',
                        lineWidth: 1.5,
                        priceLineVisible: false,
                        lastValueVisible: true,
                        title: 'RSI'
                    });
                    try {
                        adxSeries.createPriceLine({ price: 22, color: 'rgba(251,191,36,0.55)', lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, axisLabelVisible: false, title: 'ADX 22' });
                        rsiSeries.createPriceLine({ price: 60, color: 'rgba(34,197,94,0.45)', lineWidth: 1, lineStyle: LWC.LineStyle.Dotted, axisLabelVisible: false, title: '60' });
                        rsiSeries.createPriceLine({ price: 40, color: 'rgba(239,68,68,0.45)', lineWidth: 1, lineStyle: LWC.LineStyle.Dotted, axisLabelVisible: false, title: '40' });
                    } catch (_) {}
                    pane.series.adx = adxSeries;
                    pane.series.rsi = rsiSeries;
                    pane.adxRsiPane = oscPane;
                    subPaneToggled = true;
                } catch (_) {}
            } else if (!wantOscPane && pane.adxRsiPane) {
                try {
                    const prevRange = pane.chart.timeScale().getVisibleLogicalRange();
                    try { if (pane.series.adx) pane.chart.removeSeries(pane.series.adx); } catch (_) {}
                    try { if (pane.series.rsi) pane.chart.removeSeries(pane.series.rsi); } catch (_) {}
                    removeSubPaneSafely(pane.adxRsiPane);
                    pane.series.adx = null;
                    pane.series.rsi = null;
                    pane.adxRsiPane = null;
                    subPaneToggled = true;
                    if (prevRange) {
                        try { pane.chart.timeScale().setVisibleLogicalRange(prevRange); } catch (_) {}
                    }
                } catch (_) {}
            }
            if (wantOscPane && pane.series.adx && pane.series.rsi) {
                try {
                    pane.series.adx.setData(data.adx);
                    pane.series.rsi.setData(data.rsi);
                } catch (_) {}
            }
        } else {
            // Indicator calculations ALWAYS stay active for signals & Suggestion Window;
            // visual overlay lines (including Bollinger Upper/Middle/Lower Bands) can be shown/hidden on demand.
            applyLine(pane.series.ema20, showLines && flags.emaCross, data.ema20);
            applyLine(pane.series.ema60, showLines && flags.emaCross, data.ema60);
            applyLine(pane.series.stUp, showLines && flags.supertrend, data.stUp);
            applyLine(pane.series.stDown, showLines && flags.supertrend, data.stDown);
            applyLine(pane.series.vwap, showLines && flags.vwap, data.vwap);
            applyLine(pane.series.bbUpper, showLines && flags.bb, data.bbUpper);
            applyLine(pane.series.bbMiddle, showLines && flags.bb, data.bbMiddle);
            applyLine(pane.series.bbLower, showLines && flags.bb, data.bbLower);

            // Sync Pivot Table price lines (P / R1-R3 / S1-S3) on candle series
            if (Array.isArray(pane.pivotLines) && pane.pivotLines.length > 0 && pane.series.candles) {
                pane.pivotLines.forEach(pl => {
                    try { pane.series.candles.removePriceLine(pl); } catch (_) {}
                });
                pane.pivotLines = [];
            }
            if (showLines && flags.pivot && Array.isArray(data.pivots) && data.pivots.length > 0 && pane.series.candles) {
                data.pivots.forEach(pDef => {
                    try {
                        const pl = pane.series.candles.createPriceLine({
                            price: pDef.price,
                            color: pDef.color,
                            lineWidth: pDef.width || 1,
                            lineStyle: pDef.style === 'solid' ? LWC.LineStyle.Solid : LWC.LineStyle.Dashed,
                            axisLabelVisible: true,
                            title: pDef.title
                        });
                        pane.pivotLines.push(pl);
                    } catch (_) {}
                });
            }

            // Optional ADX(14) sub-pane when visible & enabled (e.g. Candle Chart Terminal)
            const wantAdxPane = Boolean(showLines && flags.adx && Array.isArray(data.adx) && data.adx.length > 0);
            if (wantAdxPane && !pane.adxPane) {
                try {
                    const adxPane = pane.chart.addPane();
                    const ch = pane.chartHost ? Math.max(260, pane.chartHost.clientHeight || 380) : 380;
                    try { adxPane.setHeight(Math.max(48, Math.round(ch * 0.14))); } catch (_) {}
                    const adxSeries = adxPane.addSeries(LWC.LineSeries, {
                        color: '#fbbf24',
                        lineWidth: 2,
                        priceLineVisible: false,
                        lastValueVisible: true,
                        title: 'ADX(14)'
                    });
                    try {
                        adxSeries.createPriceLine({ price: 22, color: 'rgba(251,191,36,0.55)', lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, axisLabelVisible: false, title: '22' });
                    } catch (_) {}
                    pane.series.adx = adxSeries;
                    pane.adxPane = adxPane;
                    subPaneToggled = true;
                } catch (_) {}
            } else if (!wantAdxPane && pane.adxPane) {
                try {
                    const prevRange = pane.chart.timeScale().getVisibleLogicalRange();
                    try { if (pane.series.adx) pane.chart.removeSeries(pane.series.adx); } catch (_) {}
                    removeSubPaneSafely(pane.adxPane);
                    pane.series.adx = null;
                    pane.adxPane = null;
                    subPaneToggled = true;
                    if (prevRange) {
                        try { pane.chart.timeScale().setVisibleLogicalRange(prevRange); } catch (_) {}
                    }
                } catch (_) {}
            }
            if (wantAdxPane && pane.series.adx) {
                try {
                    pane.series.adx.setData(data.adx);
                } catch (_) {}
            }
        }

        // Dynamic Volume sub-pane (visible whenever overlay lines are ON & volume flag is enabled)
        const hasVol = pane.candles.some(c => Number(c.volume) > 0);
        const wantVolPane = Boolean(showLines && flags.volume && hasVol);

        if (wantVolPane && !pane.series.volume) {
            try {
                const volPane = pane.chart.addPane();
                const ch = pane.chartHost ? Math.max(260, pane.chartHost.clientHeight || 380) : 380;
                try { volPane.setHeight(Math.max(44, Math.round(ch * 0.14))); } catch (_) {}
                pane.series.volume = volPane.addSeries(LWC.HistogramSeries, {
                    priceFormat: { type: 'volume' },
                    priceLineVisible: false,
                    lastValueVisible: false
                });
                pane.volPane = volPane;
                subPaneToggled = true;
            } catch (_) {}
        } else if (!wantVolPane && pane.series.volume) {
            try {
                const prevRange = pane.chart.timeScale().getVisibleLogicalRange();
                try { pane.chart.removeSeries(pane.series.volume); } catch (_) {}
                removeSubPaneSafely(pane.volPane);
                pane.series.volume = null;
                pane.volPane = null;
                subPaneToggled = true;
                if (prevRange) {
                    try { pane.chart.timeScale().setVisibleLogicalRange(prevRange); } catch (_) {}
                }
            } catch (_) {}
        }

        if (wantVolPane && pane.series.volume) {
            try {
                pane.series.volume.setData(data.volume);
            } catch (_) {}
        }

        syncPaneIndicatorControlsUi(pane);

        if (subPaneToggled) {
            requestAnimationFrame(() => schedulePaneOverlayReposition(pane));
        }
    }

    function syncOptionalIndicatorControlsUi() {
        scopeQueryAll('.aic-ind-toggle[data-aic-ind]').forEach(cb => {
            const key = cb.dataset.aicInd;
            const enabled = Boolean(state.indicators[key]);
            cb.checked = enabled;
            const wrap = cb.closest('.aic-ind-toggle-chip');
            if (wrap) wrap.classList.toggle('is-active', enabled);
        });
        const allOn = OPTIONAL_IND_KEYS.every(k => Boolean(state.indicators[k]));
        [elId('ind-toggle-all-btn'), elId('fs-toggle-all-btn')].forEach(btnId => {
            const allBtn = document.getElementById(btnId);
            if (!allBtn) return;
            allBtn.classList.toggle('is-clear', allOn);
            allBtn.dataset.i18n = allOn ? 'aic_ind_all_off' : 'aic_ind_all_on';
            allBtn.textContent = tr(allOn ? 'aic_ind_all_off' : 'aic_ind_all_on');
        });
        [elId('ind-my-picks-btn'), elId('fs-my-picks-btn')].forEach(btnId => {
            const mpBtn = document.getElementById(btnId);
            if (mpBtn) mpBtn.textContent = tr('aic_ind_my_picks');
        });
        state.panes.forEach(p => syncPaneIndicatorControlsUi(p));
    }

    function applyOptionalIndicatorsToAllPanes() {
        saveOptionalIndicators(state.indicators);
        savePaneCustomIndicatorsMap();
        syncOptionalIndicatorControlsUi();
        state.panes.forEach(p => {
            if (p && p.chart && p.candles.length > 0) {
                syncPaneOptionalOverlays(p, p.lastAnalysis || null);
                schedulePaneOverlayReposition(p);
            }
        });
    }

    function setOptionalIndicator(key, enabled) {
        if (!OPTIONAL_IND_KEYS.includes(key)) return;
        const val = Boolean(enabled);
        state.indicators[key] = val;
        // If user turns an indicator ON while visual lines were hidden, automatically reveal chart lines
        if (val && !state.showOverlayLines) {
            state.showOverlayLines = true;
            saveShowOverlayLines(true);
            syncWorkspaceOverlayVisButtonsUi();
        }
        // Keep customized panes responsive to global / fullscreen indicator toggles too
        state.panes.forEach(p => {
            if (p && p.customIndicators && typeof p.customIndicators === 'object') {
                p.customIndicators[key] = val;
            }
            if (val && p && p.showOverlayLines === false) {
                p.showOverlayLines = true;
            }
        });
        applyOptionalIndicatorsToAllPanes();
    }

    function setPaneIndicator(pane, key, enabled) {
        if (!pane || !OPTIONAL_IND_KEYS.includes(key)) return;
        if (!pane.customIndicators || typeof pane.customIndicators !== 'object') {
            pane.customIndicators = getEffectivePaneIndicators(pane);
        }
        const val = Boolean(enabled);
        pane.customIndicators[key] = val;
        // Auto-reveal visual lines on this pane when user explicitly turns an indicator ON
        if (val && !isPaneOverlayLinesVisible(pane)) {
            pane.showOverlayLines = true;
            if (state.panes.length <= 1) {
                state.showOverlayLines = true;
                saveShowOverlayLines(true);
                syncWorkspaceOverlayVisButtonsUi();
            }
        }
        savePaneCustomIndicatorsMap();
        syncPaneIndicatorControlsUi(pane);
        if (pane.chart && pane.candles.length > 0) {
            syncPaneOptionalOverlays(pane, pane.lastAnalysis || null);
            schedulePaneOverlayReposition(pane);
        }
    }

    function setAllOptionalIndicators(enabled) {
        const val = Boolean(enabled);
        OPTIONAL_IND_KEYS.forEach(k => { state.indicators[k] = val; });
        if (val && !state.showOverlayLines) {
            state.showOverlayLines = true;
            saveShowOverlayLines(true);
            syncWorkspaceOverlayVisButtonsUi();
        }
        state.panes.forEach(p => {
            p.customIndicators = null;
            if (val) p.showOverlayLines = null;
        });
        applyOptionalIndicatorsToAllPanes();
    }

    function applyMySavedIndicators() {
        const picked = readSavedCandleIndicators();
        OPTIONAL_IND_KEYS.forEach(k => { state.indicators[k] = Boolean(picked[k]); });
        state.showOverlayLines = true;
        saveShowOverlayLines(true);
        syncWorkspaceOverlayVisButtonsUi();
        state.panes.forEach(p => {
            p.customIndicators = null;
            p.showOverlayLines = null;
        });
        applyOptionalIndicatorsToAllPanes();
    }

    function updatePaneHeaderAndStrip(pane, analysis, decimals) {
        if (!pane?.el) return;
        updatePanePriceReadout(pane);

        const st = analysis.stats;
        const hitEl = pane.el.querySelector('.aic-sc-hit');
        const slEl = pane.el.querySelector('.aic-sc-sl');
        const actEl = pane.el.querySelector('.aic-sc-act');
        if (hitEl) hitEl.textContent = `✓ ${st.targetHit}`;
        if (slEl) slEl.textContent = `✕ ${st.slHit}`;
        if (actEl) actEl.textContent = `● ${st.active}`;

        const bias = analysis.compositeBias || { direction: 'NEUTRAL', strengthTier: 'Neutral', score: 0 };
        const masterEl = pane.el.querySelector('.aic-ind-chip.is-ai-master');
        const winRateEl = pane.el.querySelector('.aic-ind-chip.is-ai-winrate');
        const ruleEl = pane.el.querySelector('.aic-ind-chip.is-rule');
        const gateEl = pane.el.querySelector('.aid-gate-strip');

        if (masterEl) {
            masterEl.textContent = isDigital
                ? `AI DIGITAL (${pane.interval.toUpperCase()}): ${bias.strengthTier}`
                : (isCandleBasic
                    ? `Candle Chart Basic (${pane.interval.toUpperCase()}): ${bias.strengthTier}`
                    : `AI Expert (${pane.interval.toUpperCase()}): ${bias.strengthTier}`);
            masterEl.className = 'aic-ind-chip is-ai-master ' +
                (bias.direction === 'BUY' ? 'is-bull' : (bias.direction === 'SELL' ? 'is-bear' : 'is-neutral'));
        }
        if (isDigital && gateEl && analysis.snapshot) {
            const sn = analysis.snapshot;
            const adxTxt = sn.adx !== null ? `ADX ${sn.adx}${sn.adxRising ? '↑' : ''}` : 'ADX --';
            const rsiTxt = sn.rsi !== null ? `RSI ${sn.rsi}` : 'RSI --';
            const sqzTxt = sn.squeezeState === 'UP' ? 'SQZ↑' : (sn.squeezeState === 'DOWN' ? 'SQZ↓' : (sn.squeezeState === 'SQUEEZE' ? 'SQZ ON' : 'SQZ'));
            const extraTxt = sn.volSpikeRequired
                ? (sn.volRatio !== null ? `Vol ${sn.volRatio}x(≥1.5x)` : 'Vol≥1.5x')
                : (sn.isIndex ? 'ATR SL' : '');
            gateEl.textContent = `VWAP ${sn.vwapBias} · EMA ${sn.emaBias} · ${sqzTxt} · ${adxTxt} · ${rsiTxt}${extraTxt ? ' · ' + extraTxt : ''}`;
            gateEl.className = 'aic-ind-chip aid-gate-strip ' + (sn.allPassed ? 'is-pass' : '');
        }
        if (winRateEl) {
            const resolved = st.targetHit + st.slHit;
            winRateEl.textContent = resolved > 0 ? `Win: ${st.winRate}% (${st.targetHit}/${resolved})` : 'Win: --';
            winRateEl.className = 'aic-ind-chip is-ai-winrate ' + (resolved > 0 && st.winRate >= 65 ? 'is-bull' : '');
        }
        const bandMin = analysis.effectiveBand?.minProfitPts ?? state.minProfitPts;
        const bandMax = analysis.effectiveBand?.maxProfitPts ?? state.maxProfitPts;
        if (ruleEl) ruleEl.textContent = tr('aic_rule_target', { min: bandMin, max: bandMax });

        // Update bottom signal ledger
        const ledger = pane.el.querySelector('.aic-win-ledger');
        if (ledger) {
            const sigs = analysis.signals || [];
            if (sigs.length === 0) {
                const emptyKey = isDigital ? 'aid_ledger_empty' : 'aic_ledger_empty';
                ledger.innerHTML = `<span class="aic-ledger-empty">${escapeHtml(tr(emptyKey, { min: bandMin, max: bandMax }))}</span>`;
            } else {
                const recent = sigs.slice(-4).reverse();
                ledger.innerHTML = recent.map(s => {
                    const cls = s.status === 'TARGET_HIT' ? 'is-target-hit' : (s.status === 'SL_HIT' ? 'is-sl-hit' : 'is-active');
                    const resultText = formatSignalResultLabel(s);
                    let tierLabel = s.strengthTier || (s.direction === 'BUY' ? 'Mid Buy' : 'Mid Sell');
                    if (tierLabel === 'Avg Buy') tierLabel = 'Low Buy';
                    if (tierLabel === 'Avg Sell') tierLabel = 'Low Sell';
                    const plan = getSignalOptionPlan(pane, s);
                    const pDec = plan ? plan.optDecimals : decimals;
                    const pfx = plan ? '₹' : '';
                    const optBadge = plan
                        ? ` · <b>${escapeHtml(plan.contractLabel)}${plan.expiryTag ? ' ' + escapeHtml(plan.expiryTag) : ''}</b>`
                        : '';
                    const entryV = plan ? plan.optEntry : s.entry;
                    const t1 = plan ? plan.optTgt1 : (s.tgt1 ?? s.target);
                    const t2 = plan ? plan.optTgt2 : (s.tgt2 ?? s.target);
                    const s1 = plan ? (plan.optSl ?? plan.optSl1 ?? plan.optSl2) : (s.sl ?? s.sl1 ?? s.sl2);
                    return `<span class="aic-ledger-item ${cls}">` +
                        `<b>${escapeHtml(tierLabel)}</b>${optBadge} ${fmtTimeShort(s.signalTime)} · Entry: ${pfx}${fmtEntry010(entryV, pDec)} · Tgt 1/2: ${pfx}${fmtNum(t1, pDec)}/${pfx}${fmtNum(t2, pDec)} · SL: ${pfx}${fmtSlInt(s1)} · Result: <em>${escapeHtml(resultText)}</em>` +
                        `</span>`;
                }).join('');
            }
        }
    }

    // =========================================================================
    // Immutable Signal Windows (Strong/Mid/Low Buy/Sell + ATM Call/Put Option
    // Contract from Segment Option Chain + Large Green Up / Red Down Arrow +
    // AM/PM Time + Option Entry Price + Standout Points Targeted + Tgt 1/2 +
    // Sl 1/2 + Results: Target 1 / Target 2 Achieved [Green] / SL [Red])
    // =========================================================================
    function createAiSignalCardElement(pane, sig, decimals, precomputedPlan = null) {
        const card = document.createElement('div');
        const isBuy = sig.direction === 'BUY';
        const statusCls = sig.status === 'TARGET_HIT'
            ? 'is-target-hit'
            : (sig.status === 'SL_HIT' ? 'is-sl-hit' : 'is-active');
        const tierCls = sig.tierLevel ? `is-tier-${sig.tierLevel}` : 'is-tier-mid';

        card.className = `rf-ai-win-card ${isBuy ? 'is-buy' : 'is-sell'} ${statusCls} ${tierCls}`;
        card.dataset.sigId = String(sig.id || '');

        let tierLabel = sig.strengthTier || (isBuy ? 'Mid Buy' : 'Mid Sell');
        if (tierLabel === 'Avg Buy') tierLabel = 'Low Buy';
        if (tierLabel === 'Avg Sell') tierLabel = 'Low Sell';
        if (window.RfI18n && typeof window.RfI18n.translateText === 'function') {
            tierLabel = window.RfI18n.translateText(tierLabel);
        }

        const plan = precomputedPlan || getSignalOptionPlan(pane, sig);
        const pDec = plan ? plan.optDecimals : decimals;
        const pfx = plan ? '₹' : '';

        const entry = plan ? plan.optEntry : Number(sig.entry);
        const t1 = plan ? plan.optTgt1 : Number(sig.tgt1 ?? sig.target);
        const t2 = plan ? plan.optTgt2 : Number(sig.tgt2 ?? sig.target);
        const s1 = plan ? Number(plan.optSl ?? plan.optSl1 ?? plan.optSl2) : Number(sig.sl ?? sig.sl1 ?? sig.sl2);
        const pts1 = plan ? plan.optPts1 : (Number.isFinite(sig.profitPts) ? Math.round(sig.profitPts) : Math.round(Math.abs(t1 - entry)));
        const pts2 = plan ? plan.optPts2 : (Number.isFinite(sig.profitPts2) ? Math.round(sig.profitPts2) : Math.round(Math.abs(t2 - entry)));
        const ptsText = pts2 > pts1
            ? `${pts1}–${pts2} ${tr('aic_pts_unit')}`
            : `${pts1} ${tr('aic_pts_unit')}`;

        if (plan) {
            card.dataset.optContract = plan.contractLabel;
            card.dataset.optType = plan.optType;
            card.dataset.optExpiry = plan.expiryTag || plan.expiry || '';
            card.dataset.optLive = plan.isLiveOc ? '1' : '0';
        }

        const resultLabel = formatSignalResultLabel(sig);
        const sigTimeStr = fmtTimeShort(sig.signalTime);

        const arrowSvg = isBuy
            ? `<svg class="rf-ai-dir-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3L21 14H15.5V21H8.5V14H3L12 3Z" fill="currentColor"/></svg>`
            : `<svg class="rf-ai-dir-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21L3 10H8.5V3H15.5V10H21L12 21Z" fill="currentColor"/></svg>`;

        const sigIdStr = String(sig.id || '');
        const ccbMasterId = sigIdStr.startsWith('CCB_') ? sigIdStr : `CCB_${sigIdStr}`;
        const aicMasterId = sigIdStr.startsWith('AIC_') ? sigIdStr : `AIC_${sigIdStr}`;
        const isMasterCard = Boolean(
            sig.isMasterCall ||
            (window.__aidMasterCallIds && (
                window.__aidMasterCallIds.has(sigIdStr) ||
                (isCandleBasic && window.__aidMasterCallIds.has(ccbMasterId)) ||
                (!isDigital && !isCandleBasic && window.__aidMasterCallIds.has(aicMasterId))
            ))
        );
        if (isMasterCard) {
            card.classList.add('is-master-call');
        }
        const masterChipHtml = isMasterCard
            ? `<span class="rf-ai-master-chip" title="Master Call — Highest Profit Point Potential & AI Charts All-Indicators Confluence">★ MASTER CALL</span>`
            : '';
        const possVal = Number.isFinite(Number(sig.possibilityPct)) ? Math.round(Number(sig.possibilityPct)) : (sig.strengthScore || sig.confidence || 75);

        const badgeDate = sig.dateStr || (sig.signalTime ? new Date(sig.signalTime * 1000).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');
        const expTagText = String(plan?.expiryTag || sig.expiryTag || '').trim();
        const expPillText = expTagText ? `EXP: ${expTagText}` : badgeDate;
        const optBarHtml = plan
            ? `<div class="rf-ai-win-optbar">` +
                `<span class="rf-ai-opt-tag ${isBuy ? 'is-ce' : 'is-pe'}">${escapeHtml(isBuy ? tr('aic_sig_atm_call') : tr('aic_sig_atm_put'))}${expPillText ? `<em class="rf-ai-opt-exp" title="Target Expiry">${escapeHtml(expPillText)}</em>` : ''}</span>` +
                `<strong class="rf-ai-opt-contract">${escapeHtml(plan.contractLabel)}</strong>` +
                `${masterChipHtml}` +
              `</div>`
            : (masterChipHtml ? `<div class="rf-ai-win-optbar">${masterChipHtml}</div>` : '');

        const fmtWinPrice = (v) => fmtNum(v, pDec);
        const inner = document.createElement('div');
        inner.className = 'rf-ai-win-inner';
        inner.innerHTML = `
            <div class="rf-ai-win-head">
                <span class="rf-ai-win-dir">
                    <span class="rf-ai-dir-arrow ${isBuy ? 'is-buy' : 'is-sell'}" data-arrow-dir="${isBuy ? 'up' : 'down'}" aria-hidden="true">${arrowSvg}</span>
                    <span class="rf-ai-win-title">${escapeHtml(tierLabel)}</span>
                </span>
                <span class="rf-ai-win-head-meta">
                    <span class="rf-ai-win-time" title="${escapeHtml(tr('aic_sig_time'))}">${escapeHtml(sigTimeStr)}</span>
                    <span class="rf-ai-win-status" title="Target Possibility (%)">${possVal}%</span>
                </span>
            </div>
            ${optBarHtml}
            <div class="rf-ai-win-sec is-entry-sec rf-ai-win-pair-flex">
                <div class="rf-ai-win-row is-entry"><span>${escapeHtml(tr('aic_sig_entry_price'))}:</span><strong>${pfx}${fmtEntry010(entry, pDec)}</strong></div>
                <div class="rf-ai-win-row is-pts"><span>${escapeHtml(tr('aic_sig_pts_targeted'))}:</span><strong>${escapeHtml(ptsText)}</strong></div>
            </div>
            <div class="rf-ai-win-sec rf-ai-win-tgt-sl-grid">
                <div class="rf-ai-win-col is-tgt-col">
                    <div class="rf-ai-win-row is-target"><span>${escapeHtml(tr('aic_sig_tgt1'))}:</span><strong>${pfx}${fmtWinPrice(t1)}</strong></div>
                    <div class="rf-ai-win-row is-target"><span>${escapeHtml(tr('aic_sig_tgt2'))}:</span><strong>${pfx}${fmtWinPrice(t2)}</strong></div>
                </div>
                <div class="rf-ai-win-col is-sl-col">
                    <div class="rf-ai-win-row is-sl"><span>${escapeHtml(tr('aic_sig_sl'))}:</span><strong>${pfx}${fmtSlInt(s1)}</strong></div>
                </div>
            </div>
            <div class="rf-ai-win-sec is-result-sec">
                <div class="rf-ai-win-row is-result"><span>${escapeHtml(tr('aic_sig_results'))}:</span><strong class="rf-ai-win-res-val">${escapeHtml(resultLabel)}</strong></div>
            </div>
        `;
        card.appendChild(inner);

        // Enable smooth moving/dragging suggestion cards anywhere inside the chart pane with both lines staying attached
        card.addEventListener('pointerdown', (ev) => {
            if (ev.target.closest('select, button, input')) return;
            ev.preventDefault();
            ev.stopPropagation();
            const startX = ev.clientX;
            const startY = ev.clientY;
            const savedPos = pane.customCardPosBySigId?.get(sig.id);
            const currentTransform = card.style.transform || '';
            const match = currentTransform.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/);
            const initLeft = savedPos ? savedPos.left : (match ? parseFloat(match[1]) : card.offsetLeft);
            const initTop = savedPos ? savedPos.top : (match ? parseFloat(match[2]) : card.offsetTop);
            card.classList.add('is-dragging');
            try { card.setPointerCapture(ev.pointerId); } catch (_) {}

            const onMove = (mEv) => {
                const dx = mEv.clientX - startX;
                const dy = mEv.clientY - startY;
                const layerW = Math.max(200, pane.overlayLayer?.clientWidth || pane.chartHost?.clientWidth || 600);
                const layerH = Math.max(160, pane.overlayLayer?.clientHeight || pane.chartHost?.clientHeight || 380);
                const cW = card.offsetWidth || 184;
                const cH = card.offsetHeight || 120;
                const maxL = Math.max(4, layerW - cW - 4);
                const maxT = Math.max(4, layerH - cH - 4);
                const nextLeft = Math.max(4, Math.min(maxL, Math.round(initLeft + dx)));
                const nextTop = Math.max(4, Math.min(maxT, Math.round(initTop + dy)));
                const scaleMatch = (card.style.transform || '').match(/scale\([^)]+\)/);
                const scaleSuffix = scaleMatch ? ` ${scaleMatch[0]}` : '';
                card.style.transform = `translate3d(${nextLeft}px, ${nextTop}px, 0)${scaleSuffix}`;
                if (!pane.customCardPosBySigId) pane.customCardPosBySigId = new Map();
                pane.customCardPosBySigId.set(sig.id, { left: nextLeft, top: nextTop });
                schedulePaneOverlayReposition(pane);
            };
            const onUp = () => {
                card.classList.remove('is-dragging');
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', onUp);
                window.removeEventListener('pointercancel', onUp);
                schedulePaneOverlayReposition(pane);
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
            window.addEventListener('pointercancel', onUp);
        });

        return card;
    }

    function syncPaneSignalWindowsDom(pane, signals, decimals) {
        if (!pane || !pane.overlayLayer) return;
        const list = Array.isArray(signals) ? signals : [];
        let visible = list.length > 60 ? list.slice(-60) : list.slice();
        const DigitalApi = window.RfAiDigitalEngine;
        const lang = window.RfI18n?.getLang?.() || 'en';
        const ocVer = pane.ocReadyVersion || 0;

        // Guarantee any explicitly focused/clicked signal from NOTIFICATION MSG or AI DIGITAL LIST stays included
        if ((pane.pendingFocusSignal || pane.clickedFocusPlan) && list.length > 0) {
            const focusRec = pane.clickedFocusPlan || pane.pendingFocusSignal;
            const focusSigId = String(pane.pendingFocusSignal?.sigId || focusRec?.rawSigId || focusRec?.sigId || focusRec?.id || '').replace(/^aid_(?:ai_charts|ai_digital|candle_chart_basic)_/i, '').replace(/^(?:AIC_|AID_|CCB_)/, '');
            const focusSec = Number(pane.pendingFocusSignal?.signalTimeSec || focusRec?.signalTimeSec || focusRec?.candleTime || 0) || 0;
            const inVisible = visible.some(s =>
                (focusSigId && String(s.id || '').replace(/^(?:AIC_|AID_|CCB_)/, '') === focusSigId) ||
                (focusSec > 1e8 && Math.abs((Number(s.signalTime) || 0) - focusSec) <= 90)
            );
            if (!inVisible) {
                const extra = list.find(s =>
                    (focusSigId && String(s.id || '').replace(/^(?:AIC_|AID_|CCB_)/, '') === focusSigId) ||
                    (focusSec > 1e8 && Math.abs((Number(s.signalTime) || 0) - focusSec) <= 300)
                );
                if (extra) visible.unshift(extra);
            }
        }

        // Reconcile terminal status from clicked notification/ledger record onto matched signal clone
        if (pane.clickedFocusPlan && DigitalApi && typeof DigitalApi.matchSignalWithLedgerRecord === 'function') {
            const sameCandleClickRec = Boolean(
                Number(pane.clickedFocusPlan.outcomeTimeSec) > 0 &&
                Number(pane.clickedFocusPlan.signalTimeSec) > 0 &&
                Number(pane.clickedFocusPlan.outcomeTimeSec) <= Number(pane.clickedFocusPlan.signalTimeSec)
            );
            const statusOv = (!sameCandleClickRec && typeof DigitalApi.resolveRecordSignalStatusOverride === 'function')
                ? DigitalApi.resolveRecordSignalStatusOverride(pane.clickedFocusPlan)
                : null;
            if (statusOv) {
                visible = visible.map(s => {
                    if (!DigitalApi.matchSignalWithLedgerRecord(s, pane.clickedFocusPlan, workspaceSource)) return s;
                    const hasNextCandle = Array.isArray(pane.candles) && pane.candles.some(c => Number(c?.time) > Number(s.signalTime));
                    if (!hasNextCandle) return s;
                    const curLvl = Number(s.targetHitLevel) || (s.tgt2Hit ? 2 : 0);
                    const nextLvl = Number(statusOv.targetHitLevel) || 0;
                    if (s.status === 'ACTIVE' || (statusOv.status === 'TARGET_HIT' && nextLvl > curLvl)) {
                        return { ...s, ...statusOv };
                    }
                    return s;
                });
            }
        }

        const planBySigId = new Map();
        const sigHashParts = [];
        for (let i = 0; i < visible.length; i++) {
            const s = visible[i];
            const plan = getSignalOptionPlan(pane, s);
            if (plan) planBySigId.set(s.id, plan);
            const planKey = plan
                ? `${plan.contractLabel}|${plan.optEntry}|${plan.optTgt1}|${plan.optTgt2}|${plan.optSl1}|${plan.optSl2}|${plan.expiryTag || ''}|${plan.isLiveOc ? 1 : 0}`
                : 'noplan';
            sigHashParts.push(`${s.id}:${s.status}:${s.targetHitLevel || (s.tgt2Hit ? 2 : 0)}:${s.outcomeTime || ''}:${planKey}`);
        }
        const sigHash = `${lang}||e${aidLedgerResetEpoch}||tf${pane.interval || '5m'}||oc${ocVer}||${list.length}||` + sigHashParts.join('|');

        // Enrich AI Charts signals with live Possibility (%) & AI CHARTS indicator score for unified ledger parity
        // Note: generateAiChartSignals returns Object.freeze() signal objects — clone instead of mutating in place.
        if (!isDigital && visible.length > 0 && DigitalApi && typeof DigitalApi.computeSignalTargetPossibility === 'function' && pane.candles.length > 0) {
            const aiInd = typeof DigitalApi.computeAiChartsIndicatorArrays === 'function'
                ? DigitalApi.computeAiChartsIndicatorArrays(pane.candles)
                : null;
            const curSpot = (Number.isFinite(Number(pane.livePrice)) && Number(pane.livePrice) > 0)
                ? Number(pane.livePrice)
                : Number(pane.candles[pane.candles.length - 1]?.close || 0);
            visible = visible.map(s => {
                const conf = typeof DigitalApi.evaluateAiChartsConfluenceForSignal === 'function'
                    ? DigitalApi.evaluateAiChartsConfluenceForSignal(s, pane.candles, aiInd, curSpot)
                    : { score: 70, alignedCount: 5, totalCount: 8 };
                const pRes = DigitalApi.computeSignalTargetPossibility({
                    sig: s,
                    candles: pane.candles,
                    ind: null,
                    aiChartsConfluence: conf,
                    currentPrice: curSpot
                });
                return {
                    ...s,
                    possibilityPct: pRes.possibilityPct,
                    aiChartsScore: conf.score,
                    aiChartsAligned: conf.alignedCount,
                    aiChartsTotal: conf.totalCount
                };
            });
        }

        // Always keep AI DIGITAL LIST & NOTIFICATION MSG synced with BOTH AI DIGITAL, AI CHARTS & Candle Chart Basic Suggestion Windows
        if (visible.length > 0 && pane.lastLedgerSyncSig !== sigHash) {
            pane.lastLedgerSyncSig = sigHash;
            recordAiDigitalSignalsForLedger(
                pane.ocSymbol || pane.chartSymbol,
                visible,
                planBySigId,
                {
                    source: workspaceSource,
                    interval: pane.interval || '5m',
                    decimals,
                    silent: !pane.hasRecordedInitialLedger,
                    syncPaneSuggestions: true,
                    candles: pane.candles,
                    clickedFocusPlan: pane.clickedFocusPlan,
                    pendingFocusSignal: pane.pendingFocusSignal
                }
            );
            pane.hasRecordedInitialLedger = true;
        }

        if (pane.lastSignalSig === sigHash) {
            schedulePaneOverlayReposition(pane);
            if (pane.pendingFocusSignal) applyPendingFocusSignal(pane);
            return;
        }
        pane.lastSignalSig = sigHash;
        pane.overlayLayer.innerHTML = '';
        pane.signalRecords = [];

        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('class', 'rf-rahul-leader-svg rf-ai-leader-svg');
        svg.setAttribute('aria-hidden', 'true');
        pane.overlayLayer.appendChild(svg);
        pane.leaderSvg = svg;

        const frag = document.createDocumentFragment();
        visible.forEach(s => {
            const el = createAiSignalCardElement(pane, s, decimals, planBySigId.get(s.id) || null);
            const sid = String(s.id || '');
            el.addEventListener('mouseenter', () => {
                pane.hoveredSigId = sid;
                if (pane.leaderSvg && sid) {
                    pane.leaderSvg.querySelectorAll('.rf-leader-group').forEach(g => {
                        g.classList.toggle('is-active', g.getAttribute('data-stamp-id') === sid);
                    });
                }
            });
            el.addEventListener('mouseleave', () => {
                if (pane.hoveredSigId === sid) pane.hoveredSigId = '';
                if (pane.leaderSvg) {
                    pane.leaderSvg.querySelectorAll('.rf-leader-group.is-active').forEach(g => g.classList.remove('is-active'));
                }
            });
            frag.appendChild(el);
            pane.signalRecords.push({ sig: s, el });
        });
        pane.overlayLayer.appendChild(frag);
        schedulePaneOverlayReposition(pane);
        if (pane.pendingFocusSignal) {
            applyPendingFocusSignal(pane);
        }
    }

    function applyPendingFocusSignal(pane) {
        const req = pane?.pendingFocusSignal;
        if (!req || !pane.chart || !Array.isArray(pane.candles) || pane.candles.length === 0) return;
        if (Date.now() - (req.requestedAt || 0) > 15000) {
            pane.pendingFocusSignal = null;
            return;
        }
        // Wait until the pane has switched to the target symbol before consuming pendingFocusSignal
        if (req.targetSymbol && String(pane.ocSymbol || '').toUpperCase() !== String(req.targetSymbol).toUpperCase()) {
            return;
        }
        const targetSigId = String(req.sigId || '').replace(/^aid_(?:ai_charts|ai_digital|candle_chart_basic)_/i, '').replace(/^(?:AIC_|AID_|CCB_)/, '');
        const targetSec = Number(req.signalTimeSec) || 0;

        // Find matching signal record in this pane
        let matchedRec = null;
        const recs = Array.isArray(pane.signalRecords) ? pane.signalRecords : [];
        if (targetSigId) {
            matchedRec = recs.find(r => String(r?.sig?.id || '').replace(/^(?:AIC_|AID_|CCB_)/, '') === targetSigId) || null;
        }
        if (!matchedRec && targetSec > 0) {
            let bestDiff = Infinity;
            for (let i = 0; i < recs.length; i++) {
                const diff = Math.abs((Number(recs[i]?.sig?.signalTime) || 0) - targetSec);
                if (diff <= 300 && diff < bestDiff) {
                    bestDiff = diff;
                    matchedRec = recs[i];
                }
            }
        }

        const focusTime = Number(matchedRec?.sig?.signalTime) || targetSec;
        const outTime = Number(matchedRec?.sig?.outcomeTime) || 0;
        const findNearestIdx = (tSec) => {
            if (!(tSec > 0)) return { idx: -1, diff: Infinity };
            let idx = -1;
            let bestDiff = Infinity;
            for (let i = 0; i < pane.candles.length; i++) {
                const d = Math.abs((Number(pane.candles[i]?.time) || 0) - tSec);
                if (d < bestDiff) {
                    bestDiff = d;
                    idx = i;
                }
            }
            return { idx, diff: bestDiff };
        };
        const entryPos = findNearestIdx(focusTime);
        if (entryPos.idx >= 0 && entryPos.diff <= 1800) {
            const outPos = outTime > 0 ? findNearestIdx(outTime) : { idx: -1, diff: Infinity };
            try {
                const total = pane.candles.length;
                const minIdx = entryPos.idx;
                const maxIdx = (outPos.idx >= entryPos.idx && outPos.diff <= 1800) ? outPos.idx : entryPos.idx;
                const from = Math.max(0, minIdx - 24);
                const to = Math.min(total + 6, Math.max(from + 65, Math.max(minIdx + 36, maxIdx + 14)));
                pane.chart.timeScale().setVisibleLogicalRange({ from, to });
            } catch (_) {}
        }

        if (matchedRec && matchedRec.el) {
            pane.overlayLayer?.querySelectorAll('.rf-ai-win-card.is-focused-sig').forEach(c => c.classList.remove('is-focused-sig'));
            matchedRec.el.classList.add('is-focused-sig');
            const focusedEl = matchedRec.el;
            setTimeout(() => focusedEl.classList.remove('is-focused-sig'), 4200);
            pane.pendingFocusSignal = null;
            schedulePaneOverlayReposition(pane);
        } else if (recs.length > 0 && focusTime > 0) {
            pane.pendingFocusSignal = null;
            schedulePaneOverlayReposition(pane);
        }
    }

    function focusSignalOnPane(pane, opts = {}) {
        if (!pane) return;
        const sigId = String(opts.sigId || '').trim();
        const signalTimeSec = Number(opts.signalTimeSec) || 0;
        const targetSymbol = String(opts.targetSymbol || '').trim().toUpperCase();
        if (opts.lockedRecord && typeof opts.lockedRecord === 'object') {
            pane.clickedFocusPlan = opts.lockedRecord;
        }
        if (!sigId && !signalTimeSec) return;
        pane.pendingFocusSignal = { sigId, signalTimeSec, targetSymbol, requestedAt: Date.now() };
        if (opts.lockedRecord && pane.lastAnalysis && (!targetSymbol || String(pane.ocSymbol || '').toUpperCase() === targetSymbol)) {
            pane.lastSignalSig = '';
            syncPaneSignalWindowsDom(pane, pane.lastAnalysis.signals, getDecimalsForChart(pane.chartSymbol));
        }
        applyPendingFocusSignal(pane);
    }

    function formatOptAxisPrice(val, optDecimals) {
        const n = Number(val);
        if (!Number.isFinite(n) || n < 0) return '--';
        if (optDecimals === 0) return String(Math.round(n));
        if (n >= 1000) return String(Math.round(n));
        if (n >= 100) return n.toFixed(1);
        return n.toFixed(2);
    }

    function schedulePaneOptionAxisRender(pane) {
        if (!pane || !pane.showOptionAxis || pane.optAxisRaf) return;
        pane.optAxisRaf = requestAnimationFrame(() => {
            pane.optAxisRaf = 0;
            renderPaneOptionPriceAxis(pane);
        });
    }

    function renderPaneOptionPriceAxis(pane) {
        const Engine = window.RfAiChartsEngine;
        if (!pane || !pane.optAxisEl || !pane.optAxisPlotEl || !pane.optAxisTicksEl || !pane.chart || !pane.series?.candles) {
            return;
        }
        if (!pane.showOptionAxis || pane.el?.classList.contains('hidden')) return;
        if (!Engine || typeof Engine.buildOptionPriceScaleTicks !== 'function') return;

        const hostH = Math.max(120, Math.floor(pane.chartHost?.clientHeight || 360));
        let paneH = Math.max(100, hostH - 28);
        try {
            if (typeof pane.chart.paneSize === 'function') {
                const ps = pane.chart.paneSize(0);
                if (ps && ps.height > 80) paneH = Math.floor(ps.height);
            }
        } catch (_) {}

        pane.optAxisPlotEl.style.height = `${paneH}px`;
        if (pane.optAxisFootEl) {
            const footH = Math.max(24, hostH - paneH);
            pane.optAxisFootEl.style.height = `${footH}px`;
        }

        const cs = pane.series.candles;
        const ocData = getPaneOptionChainData(pane);
        const liveSpot = (Number.isFinite(Number(pane.livePrice)) && Number(pane.livePrice) > 0)
            ? Number(pane.livePrice)
            : (pane.candles.length > 0 ? Number(pane.candles[pane.candles.length - 1].close) : null);

        const scaleData = Engine.buildOptionPriceScaleTicks({
            paneHeight: paneH,
            priceToY: (p) => cs.priceToCoordinate(p),
            yToPrice: (y) => cs.coordinateToPrice(y),
            liveSpot,
            crosshairY: pane.lastCrosshairY,
            crosshairPrice: pane.lastCrosshairPrice,
            ocData,
            chartSymbol: pane.chartSymbol,
            customStrike: pane.customOptionStrike
        });

        const dec = scaleData.optDecimals;
        const expTag = scaleData.expiryTag || '';
        const atmLabel = scaleData.atmStrike > 0 ? Math.round(scaleData.atmStrike).toLocaleString('en-IN') : '--';
        const activeLabel = scaleData.activeStrike > 0 ? Math.round(scaleData.activeStrike).toLocaleString('en-IN') : atmLabel;

        // Populate bottom strike selector cleanly (only rebuild DOM when strike list or expiry changes)
        if (pane.optAxisStrikeSel) {
            const strikes = Array.isArray(scaleData.nearbyStrikes) ? scaleData.nearbyStrikes : [];
            const sig = `${pane.ocSymbol}|${expTag}|${scaleData.atmStrike}|${strikes.join(',')}`;
            if (pane.optAxisStrikeSig !== sig) {
                pane.optAxisStrikeSig = sig;
                const autoOpt = `<option value="">ATM ${escapeHtml(atmLabel)}</option>`;
                const strikeOpts = strikes.map(st => {
                    const stNum = Math.round(st);
                    const isAtm = stNum === Math.round(scaleData.atmStrike);
                    return `<option value="${stNum}">${stNum.toLocaleString('en-IN')}${isAtm ? ' ATM' : ''}</option>`;
                }).join('');
                pane.optAxisStrikeSel.innerHTML = autoOpt + strikeOpts;
            }
            const wantVal = (pane.customOptionStrike && strikes.some(s => Math.round(s) === Math.round(pane.customOptionStrike)))
                ? String(Math.round(pane.customOptionStrike))
                : '';
            if (pane.optAxisStrikeSel.value !== wantVal) {
                pane.optAxisStrikeSel.value = wantVal;
            }
            pane.optAxisStrikeSel.title = `${pane.ocSymbol} ${activeLabel} CE / PE${expTag ? ' · Exp ' + expTag : ''}`;
        }

        // Render aligned horizontal CE | PE price ladder rows (hide ticks occluded by live/crosshair badges, matching TradingView)
        const liveY = scaleData.liveRow ? Number(scaleData.liveRow.y) : null;
        const chY = scaleData.crosshairRow ? Number(scaleData.crosshairRow.y) : null;
        const visibleTicks = scaleData.ticks.filter(t => {
            if (liveY !== null && Math.abs(t.y - liveY) < 16) return false;
            if (chY !== null && Math.abs(t.y - chY) < 16) return false;
            return true;
        });
        const ticksHtml = visibleTicks.map(t =>
            `<div class="aic-opt-tick-row" style="top:${t.y}px">` +
                `<span class="aic-opt-tick-ce">${formatOptAxisPrice(t.ce, dec)}</span>` +
                `<span class="aic-opt-tick-pe">${formatOptAxisPrice(t.pe, dec)}</span>` +
            `</div>`
        ).join('');
        pane.optAxisTicksEl.innerHTML = ticksHtml;

        // Render live CE (green) & PE (red) badges aligned horizontally with Lightweight Charts' live price badge
        if (pane.optAxisLiveRowEl && pane.optAxisLiveCeEl && pane.optAxisLivePeEl) {
            if (scaleData.liveRow) {
                pane.optAxisLiveRowEl.classList.remove('hidden');
                pane.optAxisLiveRowEl.style.top = `${scaleData.liveRow.y}px`;
                pane.optAxisLiveCeEl.textContent = formatOptAxisPrice(scaleData.liveRow.ce, dec);
                pane.optAxisLivePeEl.textContent = formatOptAxisPrice(scaleData.liveRow.pe, dec);
                pane.optAxisLiveRowEl.title = `Live ${pane.ocSymbol} ${activeLabel}${expTag ? ' (' + expTag + ')' : ''} — CE: ₹${fmtNum(scaleData.liveRow.ce, dec)} | PE: ₹${fmtNum(scaleData.liveRow.pe, dec)}`;
            } else {
                pane.optAxisLiveRowEl.classList.add('hidden');
            }
        }

        // Render synchronized crosshair CE & PE badges if pointer is over chart
        if (pane.optAxisChRowEl && pane.optAxisChCeEl && pane.optAxisChPeEl) {
            if (scaleData.crosshairRow) {
                pane.optAxisChRowEl.classList.remove('hidden');
                pane.optAxisChRowEl.style.top = `${scaleData.crosshairRow.y}px`;
                pane.optAxisChCeEl.textContent = formatOptAxisPrice(scaleData.crosshairRow.ce, dec);
                pane.optAxisChPeEl.textContent = formatOptAxisPrice(scaleData.crosshairRow.pe, dec);
            } else {
                pane.optAxisChRowEl.classList.add('hidden');
            }
        }
    }

    function updatePaneOptionAxisCrosshair(pane, param) {
        if (!pane || !pane.optAxisChRowEl || !pane.showOptionAxis || !pane.series?.candles) return;
        const Engine = window.RfAiChartsEngine;
        if (!Engine || typeof Engine.computeOptionPricesForSpotLevel !== 'function') return;

        if (!param || !param.point || !Number.isFinite(param.point.y) || param.point.x < 0 || param.point.y < 0) {
            pane.lastCrosshairY = null;
            pane.lastCrosshairPrice = null;
            pane.optAxisChRowEl.classList.add('hidden');
            return;
        }

        let paneH = Math.max(100, (pane.chartHost?.clientHeight || 360) - 28);
        try {
            if (typeof pane.chart?.paneSize === 'function') {
                const ps = pane.chart.paneSize(0);
                if (ps && ps.height > 80) paneH = Math.floor(ps.height);
            }
        } catch (_) {}

        const y = Number(param.point.y);
        if (y < 4 || y > paneH - 4) {
            pane.lastCrosshairY = null;
            pane.lastCrosshairPrice = null;
            pane.optAxisChRowEl.classList.add('hidden');
            return;
        }

        let priceAtY = null;
        try {
            priceAtY = Number(pane.series.candles.coordinateToPrice(y));
        } catch (_) {}

        if (!Number.isFinite(priceAtY) || priceAtY <= 0) {
            pane.optAxisChRowEl.classList.add('hidden');
            return;
        }

        pane.lastCrosshairY = y;
        pane.lastCrosshairPrice = priceAtY;

        const ocData = getPaneOptionChainData(pane);
        const liveSpot = (Number.isFinite(Number(pane.livePrice)) && Number(pane.livePrice) > 0)
            ? Number(pane.livePrice)
            : (pane.candles.length > 0 ? Number(pane.candles[pane.candles.length - 1].close) : priceAtY);

        const res = Engine.computeOptionPricesForSpotLevel(
            priceAtY,
            ocData,
            pane.chartSymbol,
            liveSpot,
            pane.customOptionStrike
        );

        if (res && res.ce !== null && res.pe !== null) {
            pane.optAxisChRowEl.classList.remove('hidden');
            pane.optAxisChRowEl.style.top = `${y.toFixed(1)}px`;
            if (pane.optAxisChCeEl) pane.optAxisChCeEl.textContent = formatOptAxisPrice(res.ce, res.optDecimals);
            if (pane.optAxisChPeEl) pane.optAxisChPeEl.textContent = formatOptAxisPrice(res.pe, res.optDecimals);
        } else {
            pane.optAxisChRowEl.classList.add('hidden');
        }
    }

    function schedulePaneOverlayReposition(pane) {
        if (!pane || pane.repositionRaf) return;
        pane.repositionRaf = requestAnimationFrame(() => {
            pane.repositionRaf = 0;
            repositionPaneSignalWindows(pane);
            renderPaneOptionPriceAxis(pane);
        });
    }

    function buildAiLeaderSvg(connectors) {
        if (!Array.isArray(connectors) || connectors.length === 0) return '';
        const light = isLightTheme();
        const halo = light ? 'rgba(248, 250, 252, 0.90)' : 'rgba(9, 15, 29, 0.84)';
        const badgeBg = light ? '#f8fafc' : '#0b1120';
        let out = '';
        for (let i = 0; i < connectors.length; i++) {
            const c = connectors[i];
            const dx = c.x2 - c.x1;
            const dy = c.y2 - c.y1;
            const dist = Math.hypot(dx, dy);
            if (dist < 4) continue;
            const ux = dx / dist;
            const uy = dy / dist;
            const tipBack = Math.min(6.2, dist * 0.45);
            const endX = (c.x2 - ux * tipBack).toFixed(1);
            const endY = (c.y2 - uy * tipBack).toFixed(1);
            const arrowLen = 7.4;
            const arrowHalfW = 3.5;
            const baseX = c.x2 - ux * arrowLen;
            const baseY = c.y2 - uy * arrowLen;
            const px = -uy;
            const py = ux;
            const p1x = c.x2.toFixed(1);
            const p1y = c.y2.toFixed(1);
            const p2x = (baseX + px * arrowHalfW).toFixed(1);
            const p2y = (baseY + py * arrowHalfW).toFixed(1);
            const p3x = (baseX - px * arrowHalfW).toFixed(1);
            const p3y = (baseY - py * arrowHalfW).toFixed(1);
            const sidAttr = c.stampId ? ` data-stamp-id="${escapeHtml(c.stampId)}"` : '';

            const isOutcome = c.role === 'outcome';
            const dashAttr = isOutcome ? ' stroke-dasharray="5 3"' : '';
            const roleClass = isOutcome ? ' is-outcome-leader' : ' is-entry-leader';
            const outerR = isOutcome ? 4.8 : 3.4;

            let badgeMarkup = '';
            if (isOutcome && c.tagLabel && dist >= 40) {
                const mx = (c.x1 + c.x2) / 2;
                const my = (c.y1 + c.y2) / 2;
                const tw = c.tagLabel.length > 2 ? 22 : 18;
                const bx = (mx - tw / 2).toFixed(1);
                const by = (my - 6.5).toFixed(1);
                badgeMarkup =
                    `<rect class="rf-leader-pill" x="${bx}" y="${by}" width="${tw}" height="13" rx="3.5" fill="${badgeBg}" stroke="${c.color}" stroke-width="1" />` +
                    `<text x="${mx.toFixed(1)}" y="${(my + 3).toFixed(1)}" text-anchor="middle" font-family="'JetBrains Mono', monospace" font-size="8.5" font-weight="800" fill="${c.color}">${escapeHtml(c.tagLabel)}</text>`;
            }

            out += `<g class="rf-leader-group${roleClass}"${sidAttr}>` +
                `<line class="rf-leader-halo" x1="${c.x1}" y1="${c.y1}" x2="${endX}" y2="${endY}" stroke="${halo}" stroke-width="3.4" stroke-linecap="round"${dashAttr} />` +
                `<line class="rf-leader-shaft" x1="${c.x1}" y1="${c.y1}" x2="${endX}" y2="${endY}" stroke="${c.color}" stroke-width="${isOutcome ? '1.7' : '1.5'}" stroke-opacity="0.96" stroke-linecap="round"${dashAttr} />` +
                `<polygon class="rf-leader-tip" points="${p1x},${p1y} ${p2x},${p2y} ${p3x},${p3y}" fill="${c.color}" stroke="${halo}" stroke-width="0.7" stroke-linejoin="round" />` +
                `<circle cx="${c.x1}" cy="${c.y1}" r="2.6" fill="${c.color}" stroke="${halo}" stroke-width="0.9" />` +
                `<circle cx="${p1x}" cy="${p1y}" r="${outerR}" fill="none" stroke="${c.color}" stroke-width="1.25" stroke-opacity="0.86" />` +
                (isOutcome ? `<circle cx="${p1x}" cy="${p1y}" r="2.1" fill="${c.color}" />` : '') +
                badgeMarkup +
                `</g>`;
        }
        return out;
    }

    function findExactOrNearestCandle(allCandles, candleByTime, targetTimeSec) {
        const t = Number(targetTimeSec);
        if (!Number.isFinite(t) || t <= 0 || !Array.isArray(allCandles) || allCandles.length === 0) return null;
        if (candleByTime && candleByTime.has(t)) return candleByTime.get(t);
        // Binary search for exact/enclosing or nearest bar within 2 intervals
        let lo = 0;
        let hi = allCandles.length - 1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const mt = Number(allCandles[mid].time);
            if (mt === t) return allCandles[mid];
            if (mt < t) lo = mid + 1;
            else hi = mid - 1;
        }
        const candA = hi >= 0 ? allCandles[hi] : null;
        const candB = lo < allCandles.length ? allCandles[lo] : null;
        let stepSec = 300;
        if (allCandles.length >= 2) {
            const diff = Math.abs(Number(allCandles[allCandles.length - 1].time) - Number(allCandles[allCandles.length - 2].time));
            if (Number.isFinite(diff) && diff >= 30 && diff <= 86400) stepSec = diff;
        }
        if (candA && candB) {
            // If target timestamp falls inside candA's bucket [candA.time, candB.time), snap to candA
            if (t >= candA.time && t < candB.time && (t - candA.time) <= stepSec) return candA;
            const da = Math.abs(t - candA.time);
            const db = Math.abs(candB.time - t);
            const best = da <= db ? candA : candB;
            return Math.min(da, db) <= stepSec * 2.5 ? best : null;
        }
        const single = candA || candB;
        return single && Math.abs(t - single.time) <= stepSec * 2.5 ? single : null;
    }

    function renderPaneSt72ArrowsSvg(pane, paneW, paneH) {
        if (!pane || !pane.stArrowsSvg) return;
        const list = isCandleBasic && Array.isArray(pane.st72Markers) ? pane.st72Markers : [];
        pane.stArrowsSvg.setAttribute('width', String(paneW));
        pane.stArrowsSvg.setAttribute('height', String(paneH));
        pane.stArrowsSvg.setAttribute('viewBox', `0 0 ${paneW} ${paneH}`);
        if (list.length === 0 || !pane.chart || !pane.series?.candles) {
            pane.stArrowsSvg.innerHTML = '';
            return;
        }

        const ts = pane.chart.timeScale();
        const cs = pane.series.candles;
        const allCandles = pane.candles || [];
        const light = isLightTheme();
        const strokeHalo = light ? '#f8fafc' : '#060b14';
        let svgMarkup = '';

        for (let i = 0; i < list.length; i++) {
            const m = list[i];
            if (!m || !Number.isFinite(Number(m.time))) continue;
            const candle = findExactOrNearestCandle(allCandles, pane.candleByTime, m.time);
            if (!candle) continue;
            let cx = null;
            let highY = null;
            try {
                cx = ts.timeToCoordinate(candle.time);
                highY = cs.priceToCoordinate(candle.high);
            } catch (_) {
                continue;
            }
            if (cx === null || !Number.isFinite(cx) || cx < 6 || cx > paneW - 6) continue;
            if (highY === null || !Number.isFinite(highY)) continue;

            const isUp = m.shape === 'arrowUp';
            const fill = isUp ? '#22c55e' : '#ef4444';
            // Always place the entire arrow strictly ABOVE the candle's highest wick with >=12px clear gap
            // so the complete candle body & wicks stay 100% visible and unobstructed.
            const arrowH = 22;
            const headW = 9.5;
            const stemW = 3.6;
            const gapAboveWick = 12;
            const bottomY = Math.max(arrowH + 6, Math.min(paneH - 12, highY - gapAboveWick));
            const topY = bottomY - arrowH;

            let arrowPath = '';
            if (isUp) {
                // Bold Upward Green Arrow sitting strictly above the candle
                const neckY = topY + 11.5;
                arrowPath = `M ${cx.toFixed(1)} ${topY.toFixed(1)} L ${(cx + headW).toFixed(1)} ${neckY.toFixed(1)} L ${(cx + stemW).toFixed(1)} ${neckY.toFixed(1)} L ${(cx + stemW).toFixed(1)} ${bottomY.toFixed(1)} L ${(cx - stemW).toFixed(1)} ${bottomY.toFixed(1)} L ${(cx - stemW).toFixed(1)} ${neckY.toFixed(1)} L ${(cx - headW).toFixed(1)} ${neckY.toFixed(1)} Z`;
            } else {
                // Bold Downward Red Arrow sitting strictly above the candle
                const neckY = bottomY - 11.5;
                arrowPath = `M ${cx.toFixed(1)} ${bottomY.toFixed(1)} L ${(cx + headW).toFixed(1)} ${neckY.toFixed(1)} L ${(cx + stemW).toFixed(1)} ${neckY.toFixed(1)} L ${(cx + stemW).toFixed(1)} ${topY.toFixed(1)} L ${(cx - stemW).toFixed(1)} ${topY.toFixed(1)} L ${(cx - stemW).toFixed(1)} ${neckY.toFixed(1)} L ${(cx - headW).toFixed(1)} ${neckY.toFixed(1)} Z`;
            }

            svgMarkup += `<g class="rf-st72-arrow-item" data-st-dir="${isUp ? 'BUY' : 'SELL'}">` +
                `<path d="${arrowPath}" fill="${fill}" stroke="${strokeHalo}" stroke-width="1.6" stroke-linejoin="round" />` +
                `</g>`;
        }

        pane.stArrowsSvg.innerHTML = svgMarkup;
    }

    function repositionPaneSignalWindows(pane) {
        if (!pane || !pane.overlayLayer || !pane.chart || !pane.series?.candles) return;

        const hostW = Math.max(200, pane.chartHost?.clientWidth || 600);
        let paneW = hostW - 60;
        let paneH = Math.max(160, (pane.chartHost?.clientHeight || 380) - 30);
        try {
            if (typeof pane.chart.paneSize === 'function') {
                const ps = pane.chart.paneSize(0);
                if (ps && ps.width > 80 && ps.height > 80) {
                    paneW = ps.width;
                    paneH = ps.height;
                }
            }
        } catch (_) {}

        // Always keep crisp SuperTrend (7,2) above-candle arrows synced even when there are 0 suggestion cards
        renderPaneSt72ArrowsSvg(pane, paneW, paneH);

        const recs = pane.signalRecords;
        if (!Array.isArray(recs) || recs.length === 0) {
            if (pane.leaderSvg) pane.leaderSvg.innerHTML = '';
            return;
        }

        pane.overlayLayer.style.width = `${paneW}px`;
        pane.overlayLayer.style.height = `${paneH}px`;
        pane.overlayLayer.classList.toggle('is-compact-pane', paneH < 340 || paneW < 460);
        pane.overlayLayer.classList.toggle('is-ultra-compact-pane', paneH < 230 || paneW < 340);
        if (pane.leaderSvg) {
            pane.leaderSvg.setAttribute('width', String(paneW));
            pane.leaderSvg.setAttribute('height', String(paneH));
            pane.leaderSvg.setAttribute('viewBox', `0 0 ${paneW} ${paneH}`);
        }

        const ts = pane.chart.timeScale();
        const cs = pane.series.candles;
        const allCandles = pane.candles || [];

        // Build screen-space candle obstacles so cards avoid candles whenever space allows
        const candleObstacles = [];
        const idxByTime = new Map();
        const visXs = [];
        for (let i = 0; i < allCandles.length; i++) {
            const c = allCandles[i];
            idxByTime.set(c.time, i);
            let cx = null;
            let topY = null;
            let botY = null;
            try {
                cx = ts.timeToCoordinate(c.time);
                if (cx === null || !Number.isFinite(cx) || cx < -30 || cx > paneW + 30) continue;
                topY = cs.priceToCoordinate(c.high);
                botY = cs.priceToCoordinate(c.low);
            } catch (_) {
                continue;
            }
            if (!Number.isFinite(topY) || !Number.isFinite(botY)) continue;
            visXs.push(cx);
            candleObstacles.push({
                idx: i,
                time: c.time,
                x: cx,
                topY: Math.min(topY, botY),
                bottomY: Math.max(topY, botY),
                halfW: 4
            });
        }
        if (visXs.length >= 2) {
            const diffs = [];
            for (let i = 1; i < visXs.length; i++) {
                const d = Math.abs(visXs[i] - visXs[i - 1]);
                if (d > 0.5 && d < 80) diffs.push(d);
            }
            if (diffs.length > 0) {
                diffs.sort((a, b) => a - b);
                const halfW = Math.max(3, Math.min(12, diffs[Math.floor(diffs.length / 2)] * 0.44));
                for (let i = 0; i < candleObstacles.length; i++) candleObstacles[i].halfW = halfW;
            }
        }

        const solver = window.RfTvCharts?.computeStampCardPlacement;
        const resolver = window.RfAiChartsEngine?.resolveAiSignalCardPlacements;

        // Measure all candidate cards cleanly in one batch (without flash) so placement has exact dimensions
        const items = recs.map((rec) => {
            const el = rec.el;
            const s = rec.sig;
            const candle = findExactOrNearestCandle(allCandles, pane.candleByTime, s.signalTime);
            const resolvedSigTime = candle ? candle.time : s.signalTime;
            const anchorIdx = idxByTime.has(resolvedSigTime) ? idxByTime.get(resolvedSigTime) : -1;

            let x = null;
            let entryY = null;
            let highY = null;
            let lowY = null;
            try {
                x = ts.timeToCoordinate(resolvedSigTime);
                const rawEntry = Number(s.entry);
                const spotEntry = (candle && Number.isFinite(rawEntry) && rawEntry >= candle.low * 0.96 && rawEntry <= candle.high * 1.04)
                    ? rawEntry
                    : (candle ? Number(candle.close) : rawEntry);
                entryY = Number.isFinite(spotEntry) ? cs.priceToCoordinate(spotEntry) : null;
                highY = candle ? cs.priceToCoordinate(candle.high) : entryY;
                lowY = candle ? cs.priceToCoordinate(candle.low) : entryY;
            } catch (_) {
                x = null;
            }

            el.style.visibility = 'hidden';
            el.style.display = 'block';
            const cardW = el.offsetWidth || 184;
            const cardH = el.offsetHeight || 120;

            return {
                id: s.id || '',
                isCall: s.direction === 'BUY',
                x,
                highY,
                lowY,
                entryY,
                anchorIdx,
                cardW,
                cardH
            };
        });

        const placements = typeof resolver === 'function'
            ? resolver({ items, paneW, paneH, candleObstacles, solver })
            : [];

        const placedMap = new Map();
        placements.forEach(p => placedMap.set(p.index, p));

        const connectors = [];
        for (let i = 0; i < recs.length; i++) {
            const rec = recs[i];
            const el = rec.el;
            const s = rec.sig;
            const placed = placedMap.get(i);

            if (!placed) {
                el.style.display = 'none';
                el.style.visibility = '';
                delete el.dataset.pinnedFallback;
                continue;
            }

            el.style.display = 'block';
            el.style.visibility = '';
            const customPos = pane.customCardPosBySigId?.get(s.id);
            const finalLeft = customPos ? customPos.left : placed.left;
            const finalTop = customPos ? customPos.top : placed.top;
            const scaleVal = placed.scale < 0.995 ? placed.scale : 1;
            const scaleStr = scaleVal < 0.995 ? ` scale(${scaleVal})` : '';
            el.style.transformOrigin = scaleVal < 0.995 ? 'top left' : '';
            el.style.transform = `translate3d(${Math.round(finalLeft)}px, ${Math.round(finalTop)}px, 0)${scaleStr}`;
            if (el.firstElementChild && placed.transformOrigin) {
                el.firstElementChild.style.transformOrigin = placed.transformOrigin;
            }
            if (placed.isPinnedFallback) {
                el.dataset.pinnedFallback = '1';
            } else {
                delete el.dataset.pinnedFallback;
            }

            const boxW = placed.effW || Math.round((el.offsetWidth || 184) * scaleVal);
            const boxH = placed.effH || Math.round((el.offsetHeight || 120) * scaleVal);
            const outcomeBuilder = window.RfAiChartsEngine?.computeOutcomeLeaderConnector;
            const isCall = s.direction === 'BUY';
            const entryColor = isCall ? '#38bdf8' : '#f59e0b';
            const eCandle = findExactOrNearestCandle(allCandles, pane.candleByTime, s.signalTime);
            const resolvedEntryTime = eCandle ? eCandle.time : s.signalTime;

            let entryX = null;
            let entryHighY = null;
            let entryLowY = null;
            let entryPriceY = null;
            try {
                entryX = ts.timeToCoordinate(resolvedEntryTime);
                const rawEPrice = Number(s.entry);
                const validSpotEntry = (eCandle && Number.isFinite(rawEPrice) && rawEPrice >= eCandle.low * 0.96 && rawEPrice <= eCandle.high * 1.04)
                    ? rawEPrice
                    : (eCandle ? Number(eCandle.close) : rawEPrice);
                entryPriceY = Number.isFinite(validSpotEntry) ? cs.priceToCoordinate(validSpotEntry) : null;
                entryHighY = eCandle ? cs.priceToCoordinate(eCandle.high) : entryPriceY;
                entryLowY = eCandle ? cs.priceToCoordinate(eCandle.low) : entryPriceY;
            } catch (_) {
                entryX = null;
            }

            // LINE 1 (ENTRY CANDLE): Strictly attached to the exact signal-creation candle (never clamps to wrong edge bar)
            if (typeof outcomeBuilder === 'function' && entryX !== null && Number.isFinite(entryX)) {
                const entryConn = outcomeBuilder({
                    boxLeft: finalLeft,
                    boxTop: finalTop,
                    boxW,
                    boxH,
                    outX: entryX,
                    outHighY: entryHighY,
                    outLowY: entryLowY,
                    outPriceY: entryPriceY,
                    paneW,
                    paneH,
                    clampOffscreen: false
                });
                if (entryConn) {
                    connectors.push({
                        ...entryConn,
                        role: 'entry',
                        tagLabel: 'ENTRY',
                        stampId: s.id || '',
                        color: (s.status === 'ACTIVE') ? (isCall ? '#10b981' : '#ef4444') : entryColor
                    });
                }
            }

            // LINE 2 (TARGET / STOP-LOSS CANDLE — or LIVE TRACKING CANDLE while running):
            // Strictly attached to the exact outcome candle (validating spot scale vs option premium scale!)
            if (typeof outcomeBuilder === 'function') {
                const isOutcomeResolved = (s.status === 'TARGET_HIT' || s.status === 'SL_HIT');
                let outCandle = (Number.isFinite(Number(s.outcomeTime)) && Number(s.outcomeTime) > 1e8)
                    ? findExactOrNearestCandle(allCandles, pane.candleByTime, s.outcomeTime)
                    : null;
                if (outCandle && eCandle && outCandle.time <= eCandle.time) {
                    outCandle = null;
                }

                // If resolved but outcome candle wasn't explicitly resolved, chronologically find the EXACT candle AFTER entry that hit TGT/SL
                if (isOutcomeResolved && !outCandle && allCandles.length > 0) {
                    const Engine = window.RfAiChartsEngine;
                    const hasOptTargets = Number.isFinite(Number(s.optTgt1)) && Number.isFinite(Number(s.optSl ?? s.optSl1 ?? s.optSl2)) && !s.isSyntheticPreOcOpt;
                    const ocForOut = typeof getPaneOptionChainData === 'function' ? getPaneOptionChainData(pane) : null;
                    const isT2Target = s.status === 'TARGET_HIT' && (s.tgt2Hit || Number(s.targetHitLevel) >= 2);
                    const spotTgt = isT2Target && Number.isFinite(Number(s.tgt2)) ? Number(s.tgt2) : Number(s.tgt1 ?? s.target);
                    const spotSl = Number.isFinite(Number(s.sl)) ? Number(s.sl) : Number(s.sl1 ?? s.sl2);
                    const optTgt = isT2Target && Number.isFinite(Number(s.optTgt2)) ? Number(s.optTgt2) : Number(s.optTgt1);
                    const optSl = Number(s.optSl ?? s.optSl1 ?? s.optSl2);
                    const minTime = eCandle ? eCandle.time : Number(s.signalTime || 0);

                    for (let ci = 0; ci < allCandles.length; ci++) {
                        const bc = allCandles[ci];
                        if (!bc || bc.time <= minTime) continue;
                        if (hasOptTargets && ocForOut && Engine && typeof Engine.computeCandleAtmOptionOhlc === 'function') {
                            const ohlc = Engine.computeCandleAtmOptionOhlc(bc, ocForOut, s.symbol || pane.chartSymbol || '^NSEI', bc.close, pane.ocSymbol || '');
                            if (ohlc) {
                                const leg = isCall ? ohlc.ce : ohlc.pe;
                                if (s.status === 'TARGET_HIT' && Number.isFinite(optTgt) && leg.high >= optTgt) {
                                    outCandle = bc;
                                    break;
                                }
                                if (s.status === 'SL_HIT' && Number.isFinite(optSl) && leg.low <= optSl) {
                                    outCandle = bc;
                                    break;
                                }
                            }
                        } else {
                            if (s.status === 'TARGET_HIT' && Number.isFinite(spotTgt) && ((isCall && bc.high >= spotTgt) || (!isCall && bc.low <= spotTgt))) {
                                outCandle = bc;
                                break;
                            }
                            if (s.status === 'SL_HIT' && Number.isFinite(spotSl) && ((isCall && bc.low <= spotSl) || (!isCall && bc.high >= spotSl))) {
                                outCandle = bc;
                                break;
                            }
                        }
                    }
                    if (!outCandle) {
                        const lastC = allCandles[allCandles.length - 1];
                        if (lastC && (!eCandle || lastC.time > eCandle.time)) outCandle = lastC;
                    }
                } else if (!isOutcomeResolved && allCandles.length > 0) {
                    // While signal is ACTIVE/RUNNING, keep Line 2 attached to a subsequent forming candle only
                    const lastC = allCandles[allCandles.length - 1];
                    if (lastC && (!eCandle || lastC.time > eCandle.time)) {
                        outCandle = lastC;
                    }
                }

                if (outCandle) {
                    let outX = null;
                    let outHighY = null;
                    let outLowY = null;
                    let outPriceY = null;
                    try {
                        outX = ts.timeToCoordinate(outCandle.time);
                        const candSpot = Number(s.outcomeSpotPrice);
                        const candRaw = Number(s.outcomePrice);
                        const inCandleRange = (v) => Number.isFinite(v) && v >= outCandle.low * 0.98 && v <= outCandle.high * 1.02;
                        const exactOutSpot = inCandleRange(candSpot)
                            ? candSpot
                            : (inCandleRange(candRaw)
                                ? candRaw
                                : (s.status === 'TARGET_HIT'
                                    ? (isCall ? Number(outCandle.high) : Number(outCandle.low))
                                    : (s.status === 'SL_HIT'
                                        ? (isCall ? Number(outCandle.low) : Number(outCandle.high))
                                        : Number(outCandle.close))));
                        outPriceY = Number.isFinite(exactOutSpot) ? cs.priceToCoordinate(exactOutSpot) : null;
                        outHighY = cs.priceToCoordinate(outCandle.high);
                        outLowY = cs.priceToCoordinate(outCandle.low);
                    } catch (_) {
                        outX = null;
                    }
                    if (outX !== null && Number.isFinite(outX)) {
                        const outConn = outcomeBuilder({
                            boxLeft: finalLeft,
                            boxTop: finalTop,
                            boxW,
                            boxH,
                            outX,
                            outHighY,
                            outLowY,
                            outPriceY,
                            entryX,
                            paneW,
                            paneH,
                            clampOffscreen: false
                        });
                        if (outConn) {
                            const isT2 = s.status === 'TARGET_HIT' && (s.tgt2Hit || Number(s.targetHitLevel) >= 2);
                            const tagLabel = s.status === 'TARGET_HIT' ? (isT2 ? 'T2' : 'T1') : (s.status === 'SL_HIT' ? 'SL' : 'LIVE');
                            const lightMode = isLightTheme();
                            const outColor = s.status === 'TARGET_HIT'
                                ? (lightMode ? '#16a34a' : '#22c55e')
                                : (s.status === 'SL_HIT'
                                    ? (lightMode ? '#dc2626' : '#f87171')
                                    : (lightMode ? '#0284c7' : '#38bdf8'));
                            connectors.push({
                                ...outConn,
                                role: 'outcome',
                                tagLabel,
                                stampId: s.id || '',
                                color: outColor
                            });
                        }
                    }
                }
            }
        }

        if (pane.leaderSvg) {
            pane.leaderSvg.innerHTML = buildAiLeaderSvg(connectors);
            if (pane.hoveredSigId) {
                const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(pane.hoveredSigId) : pane.hoveredSigId;
                pane.leaderSvg.querySelectorAll(`.rf-leader-group[data-stamp-id="${esc}"]`).forEach(g => g.classList.add('is-active'));
            }
        }
    }

    // =========================================================================
    // Polling Lifecycle & Tab Initialization
    // =========================================================================
    function startPolling() {
        stopPolling();
        let ocAxisCycle = 0;
        state.ocPollTimer = setInterval(() => {
            if (!state.active) return;
            ocAxisCycle += 1;
            if (state.showOptionChain && !state.gridFullscreen) {
                fetchAiOptionChain();
            }
            // Keep every visible pane's side-by-side CE/PE Option Price Axis synced with live Option Chain every 3s
            if (ocAxisCycle % 3 === 0) {
                const seen = new Set();
                if (state.showOptionChain && !state.gridFullscreen && state.ocSymbol) {
                    seen.add(String(state.ocSymbol).toUpperCase());
                }
                state.panes.forEach(p => {
                    if (!p || !p.showOptionAxis || !p.el || p.el.classList.contains('hidden')) return;
                    const sym = String(p.ocSymbol || '').trim().toUpperCase();
                    if (!sym || seen.has(sym)) return;
                    seen.add(sym);
                    ensurePaneOptionChain(p, true);
                });
            }
        }, 1000);
        // 1-second real-time tick polling for stocks & fallback for any pane not ticking via 2x/s WS
        state.chartTickTimer = setInterval(() => {
            if (!state.active) return;
            pollVisiblePanesFastTicks1s();
        }, 1000);
        // Calm 25-second full-bar & Option Chain expiry rollover synchronization
        state.chartHistoryTimer = setInterval(() => {
            if (!state.active) return;
            const refreshedOcSyms = new Set();
            state.panes.forEach(p => {
                if (p.el && !p.el.classList.contains('hidden')) {
                    loadPaneData(p, false);
                    const ocSym = String(p.ocSymbol || '').trim().toUpperCase();
                    if (ocSym && !refreshedOcSyms.has(ocSym)) {
                        refreshedOcSyms.add(ocSym);
                        ensurePaneOptionChain(p, true);
                    }
                }
            });
        }, 25000);
    }

    function stopPolling() {
        if (state.ocPollTimer) { clearInterval(state.ocPollTimer); state.ocPollTimer = null; }
        if (state.chartTickTimer) { clearInterval(state.chartTickTimer); state.chartTickTimer = null; }
        if (state.chartHistoryTimer) { clearInterval(state.chartHistoryTimer); state.chartHistoryTimer = null; }
    }

    function wireTopControls() {
        // Quick script buttons
        scopeQueryAll('.aic-quick-chip').forEach(btn => {
            btn.addEventListener('click', () => {
                const sym = btn.dataset.aicSym;
                if (sym) selectOptionChainScript(sym, true);
            });
        });

        // Script select dropdown
        document.getElementById(elId('oc-symbol-select'))?.addEventListener('change', (e) => {
            selectOptionChainScript(e.target.value, true);
        });

        // Custom NSE search input
        let searchTimer = null;
        const searchInput = document.getElementById(elId('script-search'));
        if (searchInput) {
            searchInput.addEventListener('input', () => {
                const q = searchInput.value.trim();
                clearTimeout(searchTimer);
                if (q.length >= 2) {
                    searchTimer = setTimeout(() => loadScriptsCatalog(q), 240);
                }
            });
            searchInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    const q = searchInput.value.trim().toUpperCase();
                    if (q) {
                        selectOptionChainScript(q, true);
                        searchInput.value = '';
                    }
                }
            });
        }
        document.getElementById(elId('script-go-btn'))?.addEventListener('click', () => {
            const q = searchInput?.value?.trim().toUpperCase();
            if (q) {
                selectOptionChainScript(q, true);
                searchInput.value = '';
            }
        });

        // Expiry date select
        document.getElementById(elId('expiry-select'))?.addEventListener('change', (e) => {
            state.ocExpiry = e.target.value || '';
            state.panes.forEach(p => {
                if (p && p.ocSymbol === state.ocSymbol) {
                    p.lockedOptEntryBySigId?.clear();
                    p.ocSyncedExpiry = '';
                }
            });
            fetchAiOptionChain(state.ocSymbol, state.ocExpiry);
        });

        // Strike window range select
        document.getElementById(elId('oc-range-select'))?.addEventListener('change', (e) => {
            state.ocRange = e.target.value || '12';
            if (state.ocLastData) renderAiOptionChain(state.ocLastData);
        });

        // Profit filter Min / Max points
        const minInp = document.getElementById(elId('min-pts'));
        const maxInp = document.getElementById(elId('max-pts'));
        const applyPtsFilter = () => {
            const minV = Math.max(5, Math.min(1000, Number(minInp?.value) || 50));
            const maxV = Math.max(minV, Math.min(1000, Number(maxInp?.value) || 100));
            state.minProfitPts = minV;
            state.maxProfitPts = maxV;
            if (minInp) minInp.value = String(minV);
            if (maxInp) maxInp.value = String(maxV);
            state.panes.forEach(p => {
                p.lastSignalSig = '';
                renderOrUpdatePaneChart(p);
            });
        };
        minInp?.addEventListener('change', applyPtsFilter);
        maxInp?.addEventListener('change', applyPtsFilter);

        // Layout mode buttons: Single / Split / Grid / Cascade
        scopeQueryAll('.aic-layout-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                setLayout(btn.dataset.aicLayout);
            });
            btn.addEventListener('dblclick', (e) => {
                e.preventDefault();
                e.stopPropagation();
                setLayout(btn.dataset.aicLayout);
                toggleGridFullscreen(true);
            });
        });

        // Double-click anywhere on ANY AI Chart layout -> Full Screen
        document.getElementById(elId('workspace-stage'))?.addEventListener('dblclick', (e) => {
            if (e.target.closest('select, button, input, option, .aic-pane-ind-popover, .rf-ai-win-card, .aic-opt-axis-foot')) return;
            e.preventDefault();
            toggleGridFullscreen();
        });

        // Fullscreen toolbar & exit buttons + ESC key handler
        document.getElementById(elId('grid-fs-btn'))?.addEventListener('click', () => {
            toggleGridFullscreen();
        });
        document.getElementById(elId('grid-fs-exit-btn'))?.addEventListener('click', () => {
            toggleGridFullscreen(false);
        });
        document.getElementById(elId('grid-fs-close-btn'))?.addEventListener('click', () => {
            closeCurrentAidFullscreenTab(workspaceSource);
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && state.active && state.gridFullscreen) {
                toggleGridFullscreen(false);
            }
        });
        document.addEventListener('fullscreenchange', () => {
            if (!document.fullscreenElement && state.gridFullscreen) {
                if (state.nativeFullscreenEntered) {
                    toggleGridFullscreen(false);
                } else {
                    setTimeout(resizeAllPaneCharts, 80);
                }
            }
        });

        // Add Chart Screen button
        document.getElementById(elId('add-chart-btn'))?.addEventListener('click', () => {
            if (state.panes.length >= 6) return;
            const presets = ['SENSEX', 'NIFTY', 'SILVERM', 'GOLDM', 'BANKNIFTY', 'SILVER', 'GOLD', 'RELIANCE'];
            const used = new Set(state.panes.map(p => p.ocSymbol));
            const nextSym = presets.find(s => !used.has(s)) || state.ocSymbol || 'NIFTY';
            if (state.layout === 'single') {
                state.layout = 'split';
                scopeQueryAll('.aic-layout-btn').forEach(btn => {
                    btn.classList.toggle('active', btn.dataset.aicLayout === 'split');
                });
                updateFullscreenUiLabels();
            } else if (state.layout === 'split' && state.panes.length >= 2) {
                state.layout = 'grid';
                scopeQueryAll('.aic-layout-btn').forEach(btn => {
                    btn.classList.toggle('active', btn.dataset.aicLayout === 'grid');
                });
                updateFullscreenUiLabels();
            }
            createPane(nextSym, '5m');
            if (state.layout === 'cascade') arrangeCascadeWindows();
        });

        // Arrange Cascade button
        document.getElementById(elId('arrange-cascade-btn'))?.addEventListener('click', () => {
            arrangeCascadeWindows();
        });

        // Toggle Option Chain Drawer
        document.getElementById(elId('toggle-oc-btn'))?.addEventListener('click', () => {
            state.showOptionChain = !state.showOptionChain;
            syncOptionChainDrawerState();
            if (state.showOptionChain) fetchAiOptionChain();
        });

        // Indicator Checkboxes
        scopeQueryAll('.aic-ind-toggle[data-aic-ind]').forEach(cb => {
            cb.addEventListener('change', () => {
                setOptionalIndicator(cb.dataset.aicInd, cb.checked);
            });
        });
        [elId('ind-toggle-all-btn'), elId('fs-toggle-all-btn')].forEach(btnId => {
            document.getElementById(btnId)?.addEventListener('click', () => {
                const allCurrentlyOn = OPTIONAL_IND_KEYS.every(k => Boolean(state.indicators[k]));
                setAllOptionalIndicators(!allCurrentlyOn);
            });
        });
        [elId('ind-my-picks-btn'), elId('fs-my-picks-btn')].forEach(btnId => {
            document.getElementById(btnId)?.addEventListener('click', () => {
                applyMySavedIndicators();
            });
        });
        [elId('toggle-ind-vis-btn'), elId('fs-toggle-ind-vis-btn')].forEach(btnId => {
            document.getElementById(btnId)?.addEventListener('click', () => {
                setWorkspaceOverlayLinesVisible(!state.showOverlayLines);
            });
        });
        syncWorkspaceOverlayVisButtonsUi();
        document.addEventListener('click', (e) => {
            if (!state.active) return;
            if (e.target.closest('.aic-pane-ind-popover, .aic-btn-ind, .aic-ind-chip.is-ai-formula')) return;
            state.panes.forEach(p => {
                const pop = p.el?.querySelector('.aic-pane-ind-popover');
                const btn = p.el?.querySelector('.aic-btn-ind');
                if (pop && !pop.classList.contains('hidden')) {
                    pop.classList.add('hidden');
                    if (btn) btn.setAttribute('aria-expanded', 'false');
                }
            });
        });
        syncOptionalIndicatorControlsUi();

        // Click on CE/PE LTP inside Option Chain table -> pin strike on active chart & sync script
        document.getElementById(elId('oc-tbody'))?.addEventListener('click', (e) => {
            const cell = e.target.closest('.aic-ltp-cell');
            if (!cell) return;
            const sym = String(cell.dataset.sym || state.ocSymbol || 'NIFTY').toUpperCase();
            const strike = Number(cell.dataset.strike);
            const optType = cell.dataset.aicOpt === 'PE' ? 'PE' : 'CE';
            const ltp = Number(cell.dataset.ltp) || 0;
            const iv = Number(cell.dataset.iv) || 0;
            const oi = Number(cell.dataset.oi) || 0;

            const activePane = getActivePane();
            if (activePane) {
                if (activePane.ocSymbol !== sym) {
                    changePaneSymbol(activePane, sym);
                }
                state.pinnedOptionByPane.set(activePane.id, {
                    symbol: sym,
                    expiry: state.ocExpiry,
                    strike,
                    optType,
                    ltp,
                    iv,
                    oi
                });
                if (Number.isFinite(strike) && strike > 0) {
                    activePane.customOptionStrike = strike;
                }
                updatePanePinnedStrikeBadge(activePane);
                schedulePaneOptionAxisRender(activePane);
                focusPane(activePane);
            }
        });
    }

    function initTab() {
        state.active = true;
        if (!state.initialized) {
            state.initialized = true;
            wireTopControls();
            loadScriptsCatalog();
            if (state.panes.length === 0) {
                if (isDigital) {
                    setLayout('grid');
                } else if (isCandleBasic) {
                    const initSym = chartToOcSymbol(window.candleTabState?.symbol || '^NSEI');
                    const initTf = VALID_TFS.includes(window.candleTabState?.interval) ? window.candleTabState.interval : '5m';
                    createPane(initSym, initTf);
                } else {
                    createPane('NIFTY', '5m');
                }
            }
            syncOptionChainDrawerState();
            updateFullscreenUiLabels();
            if (window.RfI18n && typeof window.RfI18n.onChange === 'function') {
                window.RfI18n.onChange(() => {
                    updateFullscreenUiLabels();
                    syncOptionalIndicatorControlsUi();
                    state.panes.forEach(p => {
                        if (p.candles.length > 0) {
                            p.lastSignalSig = '';
                            renderOrUpdatePaneChart(p);
                        }
                    });
                    if (state.ocLastData) renderAiOptionChain(state.ocLastData);
                });
            }
        }
        fetchAiOptionChain();
        state.panes.forEach(p => {
            if (p.candles.length === 0) loadPaneData(p, true);
        });
        startPolling();
        setTimeout(resizeAllPaneCharts, 80);
    }

    function pauseTab() {
        state.active = false;
        if (state.gridFullscreen) toggleGridFullscreen(false);
        stopPolling();
    }

    function syncSelectedMcxExpiry(key, expiry) {
        const keyMap = {
            gold: 'GOLD_INR',
            goldMini: 'GOLDM_INR',
            silver: 'SILVER_INR',
            silverMini: 'SILVERM_INR'
        };
        const targetChartSym = keyMap[key] || '';
        if (!targetChartSym || !state.active) return;
        for (let i = 0; i < state.panes.length; i++) {
            const pane = state.panes[i];
            if (!pane || pane.chartSymbol !== targetChartSym) continue;
            if (expiry) pane.expiry = String(expiry);
            if (pane.el && !pane.el.classList.contains('hidden')) {
                loadPaneData(pane, true);
            }
        }
    }

    function primeOptionChainCache(sym, data) {
        const cleanSym = String(sym || '').trim().toUpperCase();
        if (!cleanSym || !data || !Array.isArray(data.rows) || data.rows.length === 0) return;
        state.ocCacheBySymbol.set(cleanSym, data);
    }

    function syncPanesToLedger(silent = true) {
        const src = workspaceSource;
        const DigitalApi = window.RfAiDigitalEngine;
        for (let i = 0; i < state.panes.length; i++) {
            const p = state.panes[i];
            if (!p || !Array.isArray(p.candles) || p.candles.length === 0) continue;
            const rawSigs = Array.isArray(p.lastAnalysis?.signals) ? p.lastAnalysis.signals : [];
            if (rawSigs.length === 0) continue;
            let visible = rawSigs.length > 60 ? rawSigs.slice(-60) : rawSigs;
            const planMap = new Map();
            for (let j = 0; j < visible.length; j++) {
                const s = visible[j];
                const plan = getSignalOptionPlan(p, s);
                if (plan) planMap.set(s.id, plan);
            }
            if (!isDigital && DigitalApi && typeof DigitalApi.computeSignalTargetPossibility === 'function') {
                const aiInd = typeof DigitalApi.computeAiChartsIndicatorArrays === 'function'
                    ? DigitalApi.computeAiChartsIndicatorArrays(p.candles)
                    : null;
                const curSpot = (Number.isFinite(Number(p.livePrice)) && Number(p.livePrice) > 0)
                    ? Number(p.livePrice)
                    : Number(p.candles[p.candles.length - 1]?.close || 0);
                visible = visible.map(s => {
                    const conf = typeof DigitalApi.evaluateAiChartsConfluenceForSignal === 'function'
                        ? DigitalApi.evaluateAiChartsConfluenceForSignal(s, p.candles, aiInd, curSpot)
                        : { score: 70, alignedCount: 5, totalCount: 8 };
                    const pRes = DigitalApi.computeSignalTargetPossibility({
                        sig: s,
                        candles: p.candles,
                        ind: null,
                        aiChartsConfluence: conf,
                        currentPrice: curSpot
                    });
                    return {
                        ...s,
                        possibilityPct: pRes.possibilityPct,
                        aiChartsScore: conf.score,
                        aiChartsAligned: conf.alignedCount,
                        aiChartsTotal: conf.totalCount
                    };
                });
            }
            recordAiDigitalSignalsForLedger(p.ocSymbol || p.chartSymbol, visible, planMap, {
                source: src,
                interval: p.interval || '5m',
                decimals: getDecimalsForChart(p.chartSymbol),
                silent,
                skipRender: true,
                syncPaneSuggestions: true,
                candles: p.candles,
                clickedFocusPlan: p.clickedFocusPlan,
                pendingFocusSignal: p.pendingFocusSignal
            });
        }
    }

    function reloadPaneWithConfig() {
        state.panes.forEach(p => {
            if (!p) return;
            p.lastSignalSig = '';
            p.lastLedgerSyncSig = '';
            if (p.overlayLayer) {
                const showWindows = !isCandleBasic || window.candleTabState?.indicators?.rahulSetup !== false;
                p.overlayLayer.classList.toggle('hidden', !showWindows);
            }
            if (p.candles && p.candles.length > 0) {
                renderOrUpdatePaneChart(p);
                schedulePaneOverlayReposition(p);
            }
        });
    }

    function setActivePaneSymbolInterval(chartSym, interval, forceReload = false) {
        if (!state.initialized) initTab();
        const ocSym = chartToOcSymbol(chartSym || '^NSEI');
        const cleanTf = VALID_TFS.includes(String(interval || '').toLowerCase())
            ? String(interval).toLowerCase()
            : '5m';
        let pane = getActivePane();
        if (!pane) {
            pane = createPane(ocSym, cleanTf);
            return pane;
        }
        const symChanged = pane.ocSymbol !== ocSym;
        const tfChanged = pane.interval !== cleanTf;
        if (symChanged) {
            pane.interval = cleanTf;
            const tfSel = pane.el?.querySelector('.aic-pane-tf-select');
            if (tfSel) tfSel.value = cleanTf;
            changePaneSymbol(pane, ocSym);
            selectOptionChainScript(ocSym, false);
        } else if (tfChanged || forceReload || !pane.candles || pane.candles.length === 0) {
            pane.interval = cleanTf;
            const tfSel = pane.el?.querySelector('.aic-pane-tf-select');
            if (tfSel) tfSel.value = cleanTf;
            pane.lastSignalSig = '';
            pane.lastLedgerSyncSig = '';
            pane.hasRecordedInitialLedger = false;
            pane.didInitialFit = false;
            loadPaneData(pane, true);
        } else if (typeof wsConfig.onActivePaneUpdated === 'function') {
            wsConfig.onActivePaneUpdated(pane, pane.lastAnalysis || null, { reason: 'sync' });
        }
        return pane;
    }

    function syncGlobalIndicatorFromCandleBar(key, enabled) {
        if (key === 'rahulSetup') {
            state.panes.forEach(p => {
                if (p?.overlayLayer) {
                    p.overlayLayer.classList.toggle('hidden', !enabled);
                }
            });
            return;
        }
        const mapped = key === 'vol' ? 'volume' : key;
        if (OPTIONAL_IND_KEYS.includes(mapped)) {
            setOptionalIndicator(mapped, enabled);
        }
    }

    function enablePaneOptionAxis(pane, enabled = true, optStrike = null) {
        if (!pane) return;
        pane.showOptionAxis = Boolean(enabled);
        if (Number.isFinite(Number(optStrike)) && Number(optStrike) > 0) {
            pane.customOptionStrike = Number(optStrike);
        }
        const optAxisBtn = pane.el?.querySelector('.aic-btn-opt-axis');
        if (optAxisBtn) optAxisBtn.classList.toggle('active', pane.showOptionAxis);
        if (pane.optAxisEl) pane.optAxisEl.classList.toggle('hidden', !pane.showOptionAxis);
        setTimeout(() => {
            resizeAllPaneCharts();
            schedulePaneOptionAxisRender(pane);
        }, 20);
    }

    return {
        init: initTab,
        pause: pauseTab,
        setLayout,
        toggleGridFullscreen,
        setOptionalIndicator,
        setPaneIndicator,
        setAllOptionalIndicators,
        applyMySavedIndicators,
        setWorkspaceOverlayLinesVisible,
        setPaneOverlayLinesVisible,
        applyLiveMarketStream,
        syncSelectedMcxExpiry,
        createPane,
        arrangeCascadeWindows,
        selectOptionChainScript,
        changePaneSymbol,
        ensurePaneOptionChain,
        enablePaneOptionAxis,
        primeOptionChainCache,
        focusPane,
        focusSignalOnPane,
        syncPanesToLedger,
        reloadPaneWithConfig,
        setActivePaneSymbolInterval,
        syncGlobalIndicatorFromCandleBar,
        getActivePane,
        getState: () => state
    };
    }

    // =========================================================================
    // AI DIGITAL LIST Master Ledger & Real-Time Live OC Sync / Alerts
    // =========================================================================
    const AID_LIST_STORAGE_KEY = 'rf_ai_digital_master_ledger_v2';
    const AID_LIST_LEGACY_KEY = 'rf_ai_digital_master_ledger_v1';
    const APP_SESSION_OPENED_MS = Date.now();
    const APP_SESSION_OPENED_SEC = Math.floor(APP_SESSION_OPENED_MS / 1000);
    window.__rfAppOpenedAtSec = APP_SESSION_OPENED_SEC;
    let aidLedgerResetEpoch = 0;
    let aidInMemoryLedger = null;
    const notifiedAidEventKeys = new Set();
    const aidLiveOcCache = new Map();
    const aidLiveOcFetchedAt = new Map();
    const aidLiveSpotCache = new Map();
    let aidLiveLtpRefreshInFlight = false;

    function resolveOcDataExpiryIso(ocData) {
        if (!ocData) return '';
        const Eng = window.RfAiChartsEngine;
        if (Eng && typeof Eng.parseExpiryToIso === 'function') {
            return Eng.parseExpiryToIso(ocData.expiry || ocData.activeExpiry || '');
        }
        const api = aidLedgerApi();
        if (api && typeof api.resolveLedgerNearestExpiryMeta === 'function') {
            const raw = String(ocData.expiry || ocData.activeExpiry || '').trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
        }
        return String(ocData.expiry || ocData.activeExpiry || '').trim();
    }

    function storeAidLiveOcCache(code, data) {
        if (!code || !data || !Array.isArray(data.rows) || data.rows.length === 0) return;
        const expIso = resolveOcDataExpiryIso(data);
        const now = Date.now();
        if (expIso) {
            aidLiveOcCache.set(`${code}::${expIso}`, data);
            aidLiveOcFetchedAt.set(`${code}::${expIso}`, now);
        }
        const targetIso = resolveMonthlyTargetExpiryIso(code);
        const isUsd = String(data.currency || '').toUpperCase() === 'USD';
        const isTargetMonthly = !targetIso || !expIso || isUsd || Math.abs(Date.parse(expIso) - Date.parse(targetIso)) <= 3 * 86400000;
        if (isTargetMonthly || !aidLiveOcCache.has(code)) {
            aidLiveOcCache.set(code, data);
            aidLiveOcFetchedAt.set(code, now);
        }
    }

    function getLiveOcForLedgerScript(scriptCode, expiryIso = '') {
        const code = getScriptCodeForChart(scriptCode);
        const Eng = window.RfAiChartsEngine;
        const expNorm = (Eng && typeof Eng.parseExpiryToIso === 'function')
            ? Eng.parseExpiryToIso(expiryIso)
            : String(expiryIso || '').trim();
        if (expNorm) {
            const exact = aidLiveOcCache.get(`${code}::${expNorm}`);
            if (exact && Array.isArray(exact.rows) && exact.rows.length > 0) return exact;
        }
        const direct = aidLiveOcCache.get(code);
        if (direct && Array.isArray(direct.rows) && direct.rows.length > 0) return direct;
        const digOc = window.RfAiDigital?.getState?.()?.ocCacheBySymbol?.get(code);
        if (digOc && Array.isArray(digOc.rows) && digOc.rows.length > 0) return digOc;
        const chtOc = window.RfAiCharts?.getState?.()?.ocCacheBySymbol?.get(code);
        if (chtOc && Array.isArray(chtOc.rows) && chtOc.rows.length > 0) return chtOc;
        const ccbOc = window.RfCandleBasic?.getState?.()?.ocCacheBySymbol?.get(code);
        if (ccbOc && Array.isArray(ccbOc.rows) && ccbOc.rows.length > 0) return ccbOc;
        return null;
    }

    function applyLiveOcPricesToAidListRows(onlyCode = null) {
        const tbody = document.getElementById('aid-list-tbody');
        if (!tbody) return;
        const api = aidLedgerApi();
        if (!api || typeof api.resolveLedgerItemLiveLtp !== 'function') return;
        const Eng = window.RfAiChartsEngine;
        const selector = onlyCode
            ? `tr[data-aid-sym="${String(onlyCode).replace(/"/g, '\\"')}"]`
            : 'tr[data-aid-sym]';
        let ledger = null;
        let ledgerMutated = false;
        const notifStatusPayloads = [];
        tbody.querySelectorAll(selector).forEach(tr => {
            const code = tr.getAttribute('data-aid-sym');
            const rowExp = tr.getAttribute('data-aid-expiry') || '';
            const ocData = getLiveOcForLedgerScript(code, rowExp);
            if (!ocData) return;
            const spotVal = aidLiveSpotCache.get(code) || null;
            const sigIdAttr = tr.getAttribute('data-aid-sig-id') || '';
            const sigSecAttr = Number(tr.getAttribute('data-aid-sec')) || 0;
            const itemProxy = {
                symbol: code,
                expiryTag: rowExp,
                entry: tr.getAttribute('data-aid-entry') || '',
                contractLabel: tr.getAttribute('data-aid-contract') || '',
                direction: tr.getAttribute('data-aid-dir') || 'BUY',
                optStrike: Number(tr.getAttribute('data-aid-strike')) || 0,
                optType: tr.getAttribute('data-aid-opttype') || 'CE',
                optDecimals: Number(tr.getAttribute('data-aid-optdec'))
            };
            const resolved = api.resolveLedgerItemLiveLtp(itemProxy, ocData, spotVal);
            const valEl = tr.querySelector('.aid-ltp-val');
            if (valEl && resolved.text) {
                const ltpCell = tr.querySelector('.aid-ltp-cell');
                if (ltpCell && resolved.fromOc && resolved.matchedStrike) {
                    ltpCell.title = `${code} ${resolved.matchedStrike} ${resolved.optType} · Live Option Chain LTP`;
                }
                if (valEl.textContent !== resolved.text) {
                    valEl.textContent = resolved.text;
                    valEl.classList.remove('is-tick');
                    void valEl.offsetWidth;
                    valEl.classList.add('is-tick');
                }
            }
            if (resolved && Number.isFinite(Number(resolved.ltp)) && Number(resolved.ltp) > 0 && Eng && typeof Eng.evaluateNotifOutcomeFromLivePrice === 'function') {
                if (ledger === null) ledger = getAiDigitalMasterLedger();
                const normSig = normalizeNotifSigId(sigIdAttr);
                const recIdx = ledger.findIndex(r =>
                    r &&
                    ((normSig && (normalizeNotifSigId(r.sigId) === normSig || normalizeNotifSigId(r.id) === normSig)) ||
                     (getScriptCodeForChart(r.scriptCode || r.symbol) === code && sigSecAttr > 1e8 && Math.abs((Number(r.signalTimeSec) || 0) - sigSecAttr) <= 90))
                );
                if (recIdx >= 0) {
                    const rec = ledger[recIdx];
                    const isCorruptRec = Boolean(typeof api.isCorruptedCrossExpiryOptionRecord === 'function' && api.isCorruptedCrossExpiryOptionRecord(rec));
                    const evalRes = Eng.evaluateNotifOutcomeFromLivePrice(rec, Number(resolved.ltp), {
                        expiryMismatch: Boolean(resolved.expiryMismatch),
                        isCorrupted: isCorruptRec
                    });
                    if (evalRes && evalRes.upgraded) {
                        const isTgt = evalRes.badge.startsWith('Tgt');
                        const isT2 = evalRes.badge === 'Tgt 2 Hit';
                        const nextStatus = isTgt ? 'TARGET_HIT' : 'SL_HIT';
                        const nextResultText = isTgt ? (isT2 ? 'Target 2 Achieved' : 'Target 1 Achieved') : 'SL Hit';
                        const nextBadgeCls = isTgt ? 'is-target' : 'is-sl';
                        const updatedRec = {
                            ...rec,
                            liveLtp: Number(resolved.ltp),
                            status: nextStatus,
                            resultText: nextResultText,
                            badgeClass: nextBadgeCls,
                            tgt2Hit: isT2 || Boolean(rec.tgt2Hit),
                            targetHitLevel: isT2 ? 2 : (isTgt ? 1 : (Number(rec.targetHitLevel) || 0)),
                            slHitLevel: isTgt ? (Number(rec.slHitLevel) || 0) : 1,
                            outcomeTimeSec: Number(rec.outcomeTimeSec) > 1e8 ? Number(rec.outcomeTimeSec) : Math.floor(Date.now() / 1000)
                        };
                        ledger[recIdx] = updatedRec;
                        ledgerMutated = true;
                        const badgeEl = tr.querySelector('.aid-badge-result');
                        if (badgeEl) {
                            badgeEl.textContent = nextResultText;
                            badgeEl.className = `aid-badge-result ${nextBadgeCls}`;
                        }
                        if (typeof buildNotifPayloadFromLedgerRecord === 'function') {
                            notifStatusPayloads.push(buildNotifPayloadFromLedgerRecord(updatedRec, normalizeChartTabSource(updatedRec.source), updatedRec.interval || '5m', 'STATUS'));
                        }
                    }
                }
            }
        });
        if (ledgerMutated && Array.isArray(ledger)) {
            saveAiDigitalMasterLedger(ledger);
            if (notifStatusPayloads.length > 0 && typeof upsertNotificationMsgLogBatch === 'function') {
                upsertNotificationMsgLogBatch(notifStatusPayloads);
            }
        }
    }

    window.__rfPublishLiveOptionChain = function publishLiveOptionChain(rawSym, data) {
        if (!data || !Array.isArray(data.rows) || data.rows.length === 0) return;
        const code = getScriptCodeForChart(rawSym || data.symbol);
        if (!code) return;
        storeAidLiveOcCache(code, data);
        if (Number.isFinite(Number(data.spotPrice)) && Number(data.spotPrice) > 0) {
            aidLiveSpotCache.set(code, Number(data.spotPrice));
        }
        const listPane = document.getElementById('ai-digital-list-tab-content');
        if (listPane && !listPane.classList.contains('hidden')) {
            applyLiveOcPricesToAidListRows(code);
        }
        const notifPane = document.getElementById('notification-msg-tab-content');
        if (notifPane && !notifPane.classList.contains('hidden') && typeof window.applyLiveLtpToNotificationRows === 'function') {
            window.applyLiveLtpToNotificationRows(code);
        }
    };

    const AID_SCAN_INDICES = ['NIFTY', 'SENSEX', 'BANKNIFTY', 'GOLDM', 'SILVERM'];
    const AID_SCAN_STOCKS = [
        'RELIANCE', 'HDFCBANK', 'ICICIBANK', 'SBIN', 'TCS', 'INFY',
        'AXISBANK', 'KOTAKBANK', 'BAJFINANCE', 'BHARTIARTL', 'LT',
        'ITC', 'MARUTI', 'SUNPHARMA', 'HCLTECH', 'M&M'
    ];

    function aidLedgerApi() {
        return window.RfAiDigitalEngine || null;
    }

    function parseEntryTimestamp(item) {
        const api = aidLedgerApi();
        if (api && typeof api.parseLedgerEntryTimestamp === 'function') {
            return api.parseLedgerEntryTimestamp(item);
        }
        if (!item) return 0;
        if (Number.isFinite(Number(item.signalTimeSec)) && Number(item.signalTimeSec) > 1e8) {
            return Math.round(Number(item.signalTimeSec) * 1000);
        }
        if (item.dateStr && item.timeStr) {
            const cleanTime = String(item.timeStr).replace(/\s*(am|pm)$/i, (_, ap) => ` ${ap.toUpperCase()}`).trim();
            const parsed = Date.parse(`${item.dateStr} ${cleanTime} GMT+0530`);
            if (Number.isFinite(parsed) && parsed > 0) return parsed;
        }
        if (Number.isFinite(item.createdAt) && item.createdAt > 0) return item.createdAt;
        if (Number.isFinite(item.timestamp) && item.timestamp > 0) return item.timestamp;
        return 0;
    }

    function extractCleanBaseSymbolFallback(rawSym) {
        let s = String(rawSym || '').toUpperCase().trim();
        if (!s) return '';
        if (s.includes(':')) s = s.slice(s.lastIndexOf(':') + 1).trim();
        s = s.replace(/\([^)]*\)/g, ' ');
        s = s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ');
        s = s.replace(/\b\d{1,2}[A-Z]{3}\d{2,4}\b/g, ' ');
        s = s.replace(/\b\d+(?:\.\d+)?\s*(?:CE|PE|CALL|PUT)\b/g, ' ');
        s = s.replace(/\b(?:CE|PE|CALL|PUT|FUT|OPT)\b/g, ' ');
        s = s.replace(/\s+/g, ' ').trim();
        if (/^(\^?NSEI|NIFTY\s*50|NIFTY50|NIFTY)\b/.test(s)) return 'NIFTY 50';
        if (/^(\^?BSESN|SENSEX)\b/.test(s)) return 'SENSEX';
        if (/^(\^?NSEBANK|BANK\s*NIFTY|BANKNIFTY)\b/.test(s)) return 'BANK NIFTY';
        if (/^(GOLDM_INR|GOLDM|GOLD\s*MINI)\b/.test(s)) return 'GOLD MINI';
        if (/^(GOLD_INR|GOLD)\b/.test(s)) return 'GOLD';
        if (/^(SILVERM_INR|SILVERM|SILVER\s*MINI)\b/.test(s)) return 'SILVER MINI';
        if (/^(SILVER_INR|SILVER)\b/.test(s)) return 'SILVER';
        const firstToken = s.split(/\s+/)[0] || s;
        return firstToken.replace(/\.NS$|\.BO$/i, '').replace(/^\^/, '').trim();
    }

    function getStandardDisplaySymbol(rawSym) {
        const api = aidLedgerApi();
        if (api && typeof api.getStandardDisplaySymbol === 'function') {
            return api.getStandardDisplaySymbol(rawSym);
        }
        const s = extractCleanBaseSymbolFallback(rawSym);
        if (s === 'NIFTY 50' || s === 'NIFTY') return 'NIFTY 50';
        if (s === 'SENSEX') return 'SENSEX';
        if (s === 'BANK NIFTY' || s === 'BANKNIFTY') return 'BANK NIFTY';
        if (s === 'GOLD') return 'GOLD';
        if (s === 'GOLD MINI' || s === 'GOLDM') return 'GOLD MINI';
        if (s === 'SILVER') return 'SILVER';
        if (s === 'SILVER MINI' || s === 'SILVERM') return 'SILVER MINI';
        return s;
    }

    function getScriptCodeForChart(rawSym) {
        const api = aidLedgerApi();
        if (api && typeof api.getScriptCodeForChart === 'function') {
            return api.getScriptCodeForChart(rawSym);
        }
        const s = extractCleanBaseSymbolFallback(rawSym);
        if (s === 'NIFTY 50' || s === 'NIFTY') return 'NIFTY';
        if (s === 'SENSEX') return 'SENSEX';
        if (s === 'BANK NIFTY' || s === 'BANKNIFTY') return 'BANKNIFTY';
        if (s === 'GOLD') return 'GOLD';
        if (s === 'GOLD MINI' || s === 'GOLDM') return 'GOLDM';
        if (s === 'SILVER') return 'SILVER';
        if (s === 'SILVER MINI' || s === 'SILVERM') return 'SILVERM';
        return s;
    }

    function isStockSymbol(sym) {
        const api = aidLedgerApi();
        if (api && typeof api.isStockSymbol === 'function') {
            return api.isStockSymbol(sym);
        }
        const code = getScriptCodeForChart(sym);
        return !['NIFTY', 'BANKNIFTY', 'SENSEX', 'GOLD', 'GOLDM', 'SILVER', 'SILVERM'].includes(code);
    }

    function aidOcToChartSymbol(ocSym) {
        const clean = String(ocSym || 'NIFTY').trim().toUpperCase();
        const found = DEFAULT_SCRIPTS.find(s => s.oc === clean);
        if (found) return found.chart;
        if (clean.startsWith('^') || clean.endsWith('.NS') || clean.endsWith('.BO') || clean.endsWith('_INR')) return clean;
        return `${clean}.NS`;
    }

    function aidMcxExpiryKey(chartSym) {
        const s = String(chartSym || '').toUpperCase();
        if (s === 'GOLD_INR') return 'gold';
        if (s === 'GOLDM_INR') return 'goldMini';
        if (s === 'SILVER_INR') return 'silver';
        if (s === 'SILVERM_INR') return 'silverMini';
        return '';
    }

    function pruneStaleLocalStorageCachesForLedger() {
        if (typeof localStorage === 'undefined') return;
        try {
            const stampKeys = [];
            const oldSignalKeys = [];
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (!k) continue;
                if (k.startsWith('rf_ai_candle_opt_stamp_v1_')) stampKeys.push(k);
                else if (k.startsWith('rf_ai_chart_signals_') || k.startsWith('rf_ai_digital_signals_')) oldSignalKeys.push(k);
            }
            stampKeys.forEach(k => { try { localStorage.removeItem(k); } catch (_) {} });
            oldSignalKeys.slice(0, Math.ceil(oldSignalKeys.length / 2)).forEach(k => { try { localStorage.removeItem(k); } catch (_) {} });
        } catch (_) {}
    }

    function writeLedgerJsonQuotaSafe(validList) {
        const list = Array.isArray(validList) ? validList : [];
        if (typeof localStorage === 'undefined') return;
        const caps = [650, 350, 150, 60];
        for (let i = 0; i < caps.length; i++) {
            try {
                localStorage.setItem(AID_LIST_STORAGE_KEY, JSON.stringify(list.slice(0, caps[i])));
                return;
            } catch (_) {
                if (i === 0) pruneStaleLocalStorageCachesForLedger();
            }
        }
    }

    function getAiDigitalMasterLedger() {
        if (Array.isArray(aidInMemoryLedger)) {
            return aidInMemoryLedger.slice();
        }
        if (typeof localStorage === 'undefined') {
            aidInMemoryLedger = [];
            return [];
        }
        try {
            // Remove legacy v1 cache that contained hardcoded fake seeds & pre-OC synthetic prices
            if (localStorage.getItem(AID_LIST_LEGACY_KEY)) {
                try { localStorage.removeItem(AID_LIST_LEGACY_KEY); } catch (_) {}
            }
            const raw = localStorage.getItem(AID_LIST_STORAGE_KEY);
            if (!raw) {
                aidInMemoryLedger = [];
                return [];
            }
            let parsed = [];
            try { parsed = JSON.parse(raw); } catch (_) { parsed = []; }
            if (!Array.isArray(parsed) || parsed.length === 0) {
                aidInMemoryLedger = [];
                return [];
            }

            const api = aidLedgerApi();
            if (api && typeof api.mergeAiDigitalLedgerRecords === 'function') {
                const { ledger, mutated } = api.mergeAiDigitalLedgerRecords(parsed, []);
                aidInMemoryLedger = ledger.slice(0, 650);
                if (mutated) {
                    writeLedgerJsonQuotaSafe(aidInMemoryLedger);
                }
                return aidInMemoryLedger.slice();
            }
            const now = Date.now();
            const maxAgeMs = 100 * 24 * 60 * 60 * 1000;
            aidInMemoryLedger = parsed
                .filter(it => it && !String(it.id || '').startsWith('seed_aid_') && (now - parseEntryTimestamp(it) <= maxAgeMs))
                .sort((a, b) => parseEntryTimestamp(b) - parseEntryTimestamp(a))
                .slice(0, 650);
            return aidInMemoryLedger.slice();
        } catch (_) {
            aidInMemoryLedger = [];
            return [];
        }
    }

    function saveAiDigitalMasterLedger(items) {
        const now = Date.now();
        const maxAgeMs = 100 * 24 * 60 * 60 * 1000;
        const valid = (Array.isArray(items) ? items : [])
            .filter(item => item && !String(item.id || '').startsWith('seed_aid_') && (now - parseEntryTimestamp(item) <= maxAgeMs));
        valid.sort((a, b) => parseEntryTimestamp(b) - parseEntryTimestamp(a));
        const capped = valid.slice(0, 650);
        aidInMemoryLedger = capped;
        writeLedgerJsonQuotaSafe(capped);
    }

    function playAidBeep() {
        try {
            const soundEnabled = window.RfSound && typeof window.RfSound.isEnabled === 'function'
                ? window.RfSound.isEnabled()
                : localStorage.getItem('rf_aio_sound_enabled_v1') !== '0';
            if (!soundEnabled) return;
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            const ctx = new AudioCtx();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(880, ctx.currentTime);
            osc.frequency.exponentialRampToValueAtTime(1760, ctx.currentTime + 0.12);
            gain.gain.setValueAtTime(0.25, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.25);
        } catch (_) {}
    }

    const openAidChartTabs = []; // [{ key: 'ai_charts:RELIANCE', code: 'RELIANCE', source: 'ai_charts', label: 'RELIANCE', sigId: '', signalTimeSec: 0 }]
    let activeAidChartTabKey = null;

    function normalizeChartTabSource(src) {
        const s = String(src || '').trim().toLowerCase();
        if (s === 'candle_chart_basic' || s === 'candle chart basic' || s === 'candle_basic' || s === 'candlebasic' || s === 'ccb') {
            return 'candle_chart_basic';
        }
        return (s === 'ai_charts' || s === 'aicharts' || s === 'ai charts' || s === 'standard' || s === 'aic')
            ? 'ai_charts'
            : 'ai_digital';
    }

    function getSourceTagShort(src) {
        const n = normalizeChartTabSource(src);
        if (n === 'candle_chart_basic') return 'BASIC';
        return n === 'ai_charts' ? 'CHARTS' : 'DIGITAL';
    }

    function getSourceBadgeLabel(src) {
        const n = normalizeChartTabSource(src);
        if (n === 'candle_chart_basic') return 'Candle Chart Basic';
        return n === 'ai_charts' ? 'AI CHARTS' : 'AI DIGITAL';
    }

    function getSourceBadgeClass(src) {
        const n = normalizeChartTabSource(src);
        if (n === 'candle_chart_basic') return 'is-candle-basic';
        return n === 'ai_charts' ? 'is-charts' : 'is-digital';
    }

    function getWorkspaceForSource(src) {
        const n = normalizeChartTabSource(src);
        if (n === 'candle_chart_basic') return window.RfCandleBasic;
        return n === 'ai_charts' ? window.RfAiCharts : window.RfAiDigital;
    }

    function getNavTabIdForSource(src) {
        const n = normalizeChartTabSource(src);
        if (n === 'candle_chart_basic') return 'tab-candle-chart';
        return n === 'ai_charts' ? 'tab-ai-charts' : 'tab-ai-digital';
    }

    function makeChartTabKey(code, source) {
        return `${normalizeChartTabSource(source)}:${getScriptCodeForChart(code)}`;
    }

    function renderAidChartTabsUi() {
        const fsStrips = [
            document.getElementById('aid-fs-tab-strip'),
            document.getElementById('aic-fs-tab-strip'),
            document.getElementById('ccb-fs-tab-strip')
        ].filter(Boolean);
        const listBar = document.getElementById('aid-open-tabs-bar');

        fsStrips.forEach(fsStrip => {
            const listChip = `<button type="button" class="aid-fs-tab-chip is-list-btn" data-aid-go-list="1" title="Switch directly to AI DIGITAL LIST (Alt+Shift)"><i class="fa-solid fa-list-ul"></i> AI DIGITAL LIST <span class="aid-fs-tab-kbd">Alt+Shift</span></button>`;
            const chartChips = openAidChartTabs.map(tab => {
                const isAct = tab.key === activeAidChartTabKey;
                const srcTag = getSourceTagShort(tab.source);
                return `<div class="aid-fs-tab-chip ${isAct ? 'is-active' : ''}" role="tab" aria-selected="${isAct ? 'true' : 'false'}" data-aid-tab-key="${escapeHtml(tab.key)}" data-aid-tab-code="${escapeHtml(tab.code)}">` +
                    `<span class="aid-fs-tab-label">${escapeHtml(tab.label)}</span>` +
                    `<span class="aid-fs-tab-src">${srcTag}</span>` +
                    `<button type="button" class="aid-fs-tab-x" data-aid-tab-close="${escapeHtml(tab.key)}" aria-label="Close ${escapeHtml(tab.label)} chart" title="Close tab">×</button>` +
                    `</div>`;
            }).join('');
            fsStrip.innerHTML = listChip + chartChips;

            fsStrip.querySelector('[data-aid-go-list]')?.addEventListener('click', () => {
                switchDirectlyToAiDigitalList();
            });
            fsStrip.querySelectorAll('[data-aid-tab-key]').forEach(el => {
                el.addEventListener('click', (ev) => {
                    if (ev.target.closest('[data-aid-tab-close]')) return;
                    const key = el.getAttribute('data-aid-tab-key');
                    const tab = openAidChartTabs.find(t => t.key === key);
                    if (tab) {
                        openAidChartFullscreenForScript(tab.code, {
                            source: tab.source,
                            sigId: tab.sigId,
                            signalTimeSec: tab.signalTimeSec
                        });
                    }
                });
            });
            fsStrip.querySelectorAll('[data-aid-tab-close]').forEach(btn => {
                btn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const key = btn.getAttribute('data-aid-tab-close');
                    if (key) closeAidFullscreenTab(key);
                });
            });
        });

        if (listBar) {
            if (openAidChartTabs.length === 0) {
                listBar.classList.add('hidden');
                listBar.innerHTML = '';
            } else {
                listBar.classList.remove('hidden');
                const chips = openAidChartTabs.map(tab => {
                    const isAct = tab.key === activeAidChartTabKey;
                    const srcTag = getSourceTagShort(tab.source);
                    return `<div class="aid-fs-tab-chip ${isAct ? 'is-active' : ''}" role="tab" data-aid-tab-key="${escapeHtml(tab.key)}" data-aid-tab-code="${escapeHtml(tab.code)}">` +
                        `<i class="fa-solid fa-chart-line"></i>` +
                        `<span class="aid-fs-tab-label">${escapeHtml(tab.label)}</span>` +
                        `<span class="aid-fs-tab-src">${srcTag}</span>` +
                        `<button type="button" class="aid-fs-tab-x" data-aid-tab-close="${escapeHtml(tab.key)}" aria-label="Close ${escapeHtml(tab.label)} chart" title="Close tab">×</button>` +
                        `</div>`;
                }).join('');
                listBar.innerHTML = `<span class="aid-open-tabs-label"><i class="fa-solid fa-window-restore"></i> Open Chart Tabs:</span>${chips}`;

                listBar.querySelectorAll('[data-aid-tab-key]').forEach(el => {
                    el.addEventListener('click', (ev) => {
                        if (ev.target.closest('[data-aid-tab-close]')) return;
                        const key = el.getAttribute('data-aid-tab-key');
                        const tab = openAidChartTabs.find(t => t.key === key);
                        if (tab) {
                            openAidChartFullscreenForScript(tab.code, {
                                source: tab.source,
                                sigId: tab.sigId,
                                signalTimeSec: tab.signalTimeSec
                            });
                        }
                    });
                });
                listBar.querySelectorAll('[data-aid-tab-close]').forEach(btn => {
                    btn.addEventListener('click', (ev) => {
                        ev.stopPropagation();
                        const key = btn.getAttribute('data-aid-tab-close');
                        if (key) closeAidFullscreenTab(key, { stayOnList: true });
                    });
                });
            }
        }
    }

    function switchDirectlyToAiDigitalList() {
        const workspaces = [window.RfAiDigital, window.RfAiCharts, window.RfCandleBasic];
        window.__aidReturnToListOnExit = false;
        workspaces.forEach(ws => {
            if (ws && typeof ws.getState === 'function' && ws.getState()?.gridFullscreen) {
                ws.toggleGridFullscreen(false);
            }
        });
        const tabList = document.getElementById('tab-ai-digital-list');
        if (tabList) tabList.click();
        renderAidChartTabsUi();
    }
    window.switchDirectlyToAiDigitalList = switchDirectlyToAiDigitalList;

    function closeAidFullscreenTab(keyOrCode, opts = {}) {
        let idx = openAidChartTabs.findIndex(t => t.key === keyOrCode);
        if (idx < 0) {
            const clean = getScriptCodeForChart(keyOrCode);
            idx = openAidChartTabs.findIndex(t => t.code === clean);
        }
        const removed = idx >= 0 ? openAidChartTabs.splice(idx, 1)[0] : null;

        if (opts.stayOnList) {
            if (removed && activeAidChartTabKey === removed.key) {
                activeAidChartTabKey = openAidChartTabs[openAidChartTabs.length - 1]?.key || null;
            }
            renderAidChartTabsUi();
            return;
        }

        if (openAidChartTabs.length > 0) {
            const nextTab = openAidChartTabs[Math.min(Math.max(0, idx), openAidChartTabs.length - 1)] || openAidChartTabs[0];
            activeAidChartTabKey = nextTab.key;
            renderAidChartTabsUi();
            openAidChartFullscreenForScript(nextTab.code, {
                source: nextTab.source,
                sigId: nextTab.sigId,
                signalTimeSec: nextTab.signalTimeSec
            });
        } else {
            activeAidChartTabKey = null;
            renderAidChartTabsUi();
            const ws = getWorkspaceForSource(removed?.source);
            if (ws && typeof ws.toggleGridFullscreen === 'function' && ws.getState?.()?.gridFullscreen) {
                window.__aidReturnToListOnExit = true;
                ws.toggleGridFullscreen(false);
            } else {
                switchDirectlyToAiDigitalList();
            }
        }
    }

    function closeCurrentAidFullscreenTab(currentSource = 'ai_digital') {
        const normSrc = normalizeChartTabSource(currentSource);
        const ws = getWorkspaceForSource(normSrc);
        const activePane = ws?.getActivePane ? ws.getActivePane() : null;
        const paneKey = activePane ? makeChartTabKey(activePane.ocSymbol, normSrc) : null;
        const targetKey = (activeAidChartTabKey && openAidChartTabs.some(t => t.key === activeAidChartTabKey))
            ? activeAidChartTabKey
            : (paneKey && openAidChartTabs.some(t => t.key === paneKey) ? paneKey : null);
        if (targetKey) {
            closeAidFullscreenTab(targetKey);
        } else {
            activeAidChartTabKey = null;
            renderAidChartTabsUi();
            if (ws && typeof ws.toggleGridFullscreen === 'function') {
                ws.toggleGridFullscreen(false);
            }
        }
    }

    function openAidChartFullscreenForScript(rawSymbol, opts = {}) {
        const source = normalizeChartTabSource(opts.source);
        const targetCode = getScriptCodeForChart(rawSymbol || 'NIFTY');
        const displayLabel = getStandardDisplaySymbol(targetCode);
        const tabKey = makeChartTabKey(targetCode, source);
        const sigId = String(opts.sigId || '').trim();
        const signalTimeSec = Number(opts.signalTimeSec) || 0;

        const existingTab = openAidChartTabs.find(t => t.key === tabKey);
        if (existingTab) {
            if (sigId) existingTab.sigId = sigId;
            if (signalTimeSec) existingTab.signalTimeSec = signalTimeSec;
        } else {
            openAidChartTabs.push({ key: tabKey, code: targetCode, source, label: displayLabel, sigId, signalTimeSec });
            if (openAidChartTabs.length > 8) openAidChartTabs.shift();
        }
        activeAidChartTabKey = tabKey;
        renderAidChartTabsUi();

        // Exit fullscreen on any other workspace before switching if needed
        const targetWs = getWorkspaceForSource(source);
        const returnToNotif = opts.returnTo === 'notification';
        window.__aidReturnToListOnExit = false;
        window.__aidReturnToNotificationOnExit = false;
        [window.RfAiDigital, window.RfAiCharts, window.RfCandleBasic].forEach(otherWs => {
            if (otherWs && otherWs !== targetWs && typeof otherWs.getState === 'function' && otherWs.getState()?.gridFullscreen) {
                otherWs.toggleGridFullscreen(false);
            }
        });

        window.__aidReturnToNotificationOnExit = returnToNotif;
        window.__aidReturnToListOnExit = !returnToNotif;
        const tabEl = document.getElementById(getNavTabIdForSource(source));
        if (tabEl) tabEl.click();

        setTimeout(() => {
            const ws = getWorkspaceForSource(source);
            if (!ws) return;
            const wsState = typeof ws.getState === 'function' ? ws.getState() : null;
            const panes = Array.isArray(wsState?.panes) ? wsState.panes : [];
            const matching = panes.find(pane => pane && pane.ocSymbol === targetCode);
            const p = matching || panes[0] || (typeof ws.getActivePane === 'function' ? ws.getActivePane() : null);
            if (p && typeof ws.focusPane === 'function') {
                ws.focusPane(p);
            }
            if (typeof ws.setLayout === 'function') {
                ws.setLayout('single');
            }
            if (typeof ws.selectOptionChainScript === 'function') {
                ws.selectOptionChainScript(targetCode, false);
            }
            const reqInterval = opts.interval && VALID_TFS.includes(String(opts.interval).toLowerCase())
                ? String(opts.interval).toLowerCase()
                : '';
            if (p && reqInterval && p.interval !== reqInterval) {
                p.interval = reqInterval;
                const tfSel = p.el?.querySelector('.aic-pane-tf-select');
                if (tfSel) tfSel.value = reqInterval;
                p.lastSignalSig = '';
                p.didInitialFit = false;
            }
            const needsLoad = Boolean(p && (p.ocSymbol !== targetCode || !p.candles || p.candles.length === 0 || (reqInterval && p.interval === reqInterval && p.lastSignalSig === '')));
            if (p && needsLoad && typeof ws.changePaneSymbol === 'function') {
                ws.changePaneSymbol(p, targetCode);
            } else if (p && typeof ws.ensurePaneOptionChain === 'function') {
                ws.ensurePaneOptionChain(p, true);
            }
            if (p && typeof ws.focusSignalOnPane === 'function' && (sigId || signalTimeSec || opts.lockedRecord)) {
                ws.focusSignalOnPane(p, {
                    sigId,
                    signalTimeSec,
                    targetSymbol: targetCode,
                    lockedRecord: opts.lockedRecord || null
                });
                if (!needsLoad && (sigId || signalTimeSec)) {
                    setTimeout(() => ws.focusSignalOnPane(p, {
                        sigId,
                        signalTimeSec,
                        targetSymbol: targetCode,
                        lockedRecord: opts.lockedRecord || null
                    }), 220);
                }
            }
            // Always show the right-side Call/Put Option Price scale & live option chain in fullscreen
            if (p && typeof ws.enablePaneOptionAxis === 'function') {
                ws.enablePaneOptionAxis(p, true, opts.optStrike || null);
            }
            if (p && typeof ws.ensurePaneOptionChain === 'function') {
                ws.ensurePaneOptionChain(p, true);
            }
            if (typeof ws.toggleGridFullscreen === 'function') {
                ws.toggleGridFullscreen(true);
            }
            renderAidChartTabsUi();
        }, 180);
    }
    window.openAidChartFullscreenForScript = openAidChartFullscreenForScript;

    function requestAidNotificationPermissionOnce() {
        try {
            if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
                Notification.requestPermission().catch(() => {});
            }
        } catch (_) {}
    }

    function showAidNotificationToast(title, message, symbol, opts = {}) {
        const source = normalizeChartTabSource(opts.source);
        const srcBadge = getSourceBadgeLabel(source);
        if (!opts.alreadyLogged && typeof window.appendNotificationMsgLog === 'function') {
            const eng = window.RfAiChartsEngine;
            const inferredRes = (eng && typeof eng.formatStandardNotifResultBadge === 'function')
                ? eng.formatStandardNotifResultBadge(opts.resultText || opts.status || title, opts)
                : (() => {
                    const titleUpper = String(title || '').toUpperCase();
                    if (titleUpper.includes('TARGET') || titleUpper.includes('TGT')) {
                        return /\b(?:TGT|TARGET)\s*2\b/.test(titleUpper) ? 'Tgt 2 Hit' : 'Tgt 1 Hit';
                    }
                    if (titleUpper.includes('STOP LOSS') || titleUpper.includes('SL HIT') || /\bSL\s*[12]?\b/.test(titleUpper)) {
                        return 'SL Hit';
                    }
                    return 'OPEN';
                })();
            window.appendNotificationMsgLog({
                id: opts.sigId || `toast_${source}_${symbol}_${Date.now()}`,
                sigId: opts.sigId || '',
                source,
                module: srcBadge,
                symbol: symbol || '',
                symbolCode: symbol || '',
                title: String(title || ''),
                body: String(message || ''),
                signalTimeSec: Number(opts.signalTimeSec) || Math.floor(Date.now() / 1000),
                interval: opts.interval || '5m',
                status: opts.status || inferredRes,
                resultText: inferredRes,
                eventType: inferredRes !== 'OPEN' ? 'STATUS' : 'NEW'
            });
        }
        playAidBeep();
        // Fire OS desktop notification when FCM/system notifications are enabled
        try {
            const fcmAllowed = (!window.RfPush || typeof window.RfPush.isFcmEnabled !== 'function')
                ? localStorage.getItem('rf_fcm_disabled_v1') !== '1'
                : window.RfPush.isFcmEnabled();
            if (fcmAllowed && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                const n = new Notification(title, {
                    body: message,
                    tag: `${source}_${symbol}_${opts.sigId || Date.now()}`
                });
                n.onclick = () => {
                    try { window.focus(); } catch (_) {}
                    openAidChartFullscreenForScript(symbol, {
                        source,
                        sigId: opts.sigId,
                        signalTimeSec: opts.signalTimeSec,
                        interval: opts.interval
                    });
                };
            }
        } catch (_) {}

        let container = document.getElementById('aid-toast-container');
        if (!container) {
            container = document.createElement('div');
            container.id = 'aid-toast-container';
            container.className = 'aid-toast-container';
            document.body.appendChild(container);
        }
        // Prevent stacked toast overload — keep at most 3 live popups visible simultaneously
        while (container.children.length >= 3) {
            container.firstElementChild?.remove();
        }
        const toast = document.createElement('div');
        toast.className = 'aid-toast-item';
        toast.dataset.aidToastSource = source;
        toast.innerHTML = `
            <div class="aid-toast-head">
                <strong><i class="fa-solid fa-bell"></i> ${escapeHtml(title)}</strong>
                <span class="aid-toast-sym">${escapeHtml(symbol)} · ${srcBadge}</span>
            </div>
            <div class="aid-toast-body">${escapeHtml(message)}</div>
        `;
        toast.addEventListener('click', () => {
            toast.remove();
            openAidChartFullscreenForScript(symbol, {
                source,
                sigId: opts.sigId,
                signalTimeSec: opts.signalTimeSec,
                interval: opts.interval
            });
        });
        container.appendChild(toast);
        setTimeout(() => {
            toast.classList.add('is-fadeout');
            setTimeout(() => toast.remove(), 400);
        }, 7000);
    }
    window.showAidNotificationToast = showAidNotificationToast;

    function buildNotifPayloadFromLedgerRecord(rec, recSrc, recTf, evType = 'NEW') {
        const eng = window.RfAiChartsEngine;
        const srcLabel = getSourceBadgeLabel(recSrc);
        const optSide = (rec.optType === 'CE' || rec.optType === 'PE') ? rec.optType : (rec.direction === 'SELL' ? 'PE' : 'CE');
        const sideLabel = optSide === 'PE' ? 'BUY PUT (PE)' : 'BUY CALL (CE)';
        const baseContract = rec.contractLabel ? String(rec.contractLabel).trim() : `${rec.symbol} ${optSide}`;
        const notifSym = (rec.expiryTag && !baseContract.toUpperCase().includes(String(rec.expiryTag).toUpperCase()))
            ? `${baseContract} (${rec.expiryTag})`
            : baseContract;
        const numEntry = parseExternalLedgerNum(rec.entry);
        const numLtp = Number.isFinite(Number(rec.liveLtp)) && Number(rec.liveLtp) > 0 ? Number(rec.liveLtp) : numEntry;
        const numT1 = parseExternalLedgerNum(rec.tgt1);
        const numT2 = parseExternalLedgerNum(rec.tgt2);
        const numS1 = parseExternalLedgerNum(rec.sl1);
        const numS2 = parseExternalLedgerNum(rec.sl2);
        const lotSize = Number(rec.lotSize) > 0
            ? Math.round(Number(rec.lotSize))
            : (eng?.resolveOptionLotSize?.(rec.scriptCode || rec.symbol) || 0);

        const stdBadge = (eng && typeof eng.formatStandardNotifResultBadge === 'function')
            ? eng.formatStandardNotifResultBadge(rec.resultText || rec.status, rec)
            : (rec.status === 'TARGET_HIT' ? 'Tgt 1 Hit' : (rec.status === 'SL_HIT' ? 'SL Hit' : 'OPEN'));
        const isHit = stdBadge !== 'OPEN';
        const effectiveEv = isHit ? 'STATUS' : evType;

        const titleMeta = {
            ...rec,
            source: recSrc,
            moduleName: srcLabel,
            lotSize,
            symbolCode: rec.scriptCode || rec.symbol,
            actionLabel: sideLabel
        };
        const title = isHit
            ? ((eng && typeof eng.formatStandardHitNotificationTitle === 'function')
                ? (eng.formatStandardHitNotificationTitle(stdBadge, notifSym, titleMeta) || `${sideLabel} : ${notifSym} (${srcLabel.toUpperCase()})`)
                : `${stdBadge.toUpperCase()} : ${notifSym} (${srcLabel.toUpperCase()})`)
            : ((eng && typeof eng.formatStandardActionNotificationTitle === 'function')
                ? eng.formatStandardActionNotificationTitle(sideLabel, notifSym, titleMeta)
                : `${sideLabel} : ${notifSym} (${srcLabel.toUpperCase()})`);

        const statusCode = stdBadge === 'Tgt 2 Hit'
            ? 'TGT 2 HIT'
            : (stdBadge === 'Tgt 1 Hit'
                ? 'TGT 1 HIT'
                : (stdBadge.startsWith('SL') ? 'SL HIT' : 'RUNNING'));

        const recDec = rec.optDecimals ?? 2;
        const roundedEntryDisp = Number.isFinite(numEntry) ? `₹${fmtEntry010(numEntry, recDec)}` : rec.entry;
        const roundedSlDisp = Number.isFinite(numS1) ? `₹${fmtSlInt(numS1)}` : (rec.sl1 || '--');
        const body = isHit
            ? `Entry ${roundedEntryDisp} · Tgt1 ${rec.tgt1} · Tgt2 ${rec.tgt2} · SL ${roundedSlDisp} · ${stdBadge}`
            : `Entry ${roundedEntryDisp} · Tgt1 ${rec.tgt1} · Tgt2 ${rec.tgt2} · SL ${roundedSlDisp} · Target: ${rec.pointsTargeted} · AI ${rec.possibilityPct ?? '--'}%`;

        return {
            id: `aid_${recSrc}_${rec.id}`,
            rawSigId: rec.sigId || rec.id,
            sigId: rec.sigId || rec.id,
            source: recSrc,
            module: srcLabel,
            moduleName: srcLabel,
            tabId: 'ai-digital-list',
            interval: recTf,
            symbolCode: rec.scriptCode || rec.symbol,
            symbol: rec.symbol,
            scriptName: notifSym,
            expiry: rec.expiry || '',
            expiryTag: rec.expiryTag || '',
            contractLabel: rec.contractLabel || baseContract,
            optStrike: rec.optStrike || 0,
            optType: optSide,
            optDecimals: rec.optDecimals ?? 2,
            lotSize,
            spotEntry: Number.isFinite(Number(rec.spotEntry)) && Number(rec.spotEntry) > 0 ? Number(rec.spotEntry) : undefined,
            actionLabel: sideLabel,
            direction: rec.direction,
            entry: Number.isFinite(numEntry) ? numEntry : rec.entry,
            liveLtp: Number.isFinite(numLtp) ? numLtp : rec.entry,
            tgt1: Number.isFinite(numT1) ? numT1 : rec.tgt1,
            tgt2: Number.isFinite(numT2) ? numT2 : (Number.isFinite(numT1) ? numT1 : rec.tgt1),
            sl1: Number.isFinite(numS1) ? numS1 : rec.sl1,
            sl2: Number.isFinite(numS2) ? numS2 : (Number.isFinite(numS1) ? numS1 : rec.sl1),
            pointsTargeted: rec.pointsTargeted || '',
            possibilityPct: rec.possibilityPct,
            status: statusCode,
            resultText: stdBadge,
            dateStr: rec.dateStr || '',
            timeStr: rec.timeStr || '',
            title,
            body,
            eventType: effectiveEv,
            signalTimeSec: Number(rec.signalTimeSec) || Math.floor(Date.now() / 1000),
            timestampMs: (Number(rec.signalTimeSec) || Math.floor(Date.now() / 1000)) * 1000
        };
    }

    function recordAiDigitalSignalsForLedger(symbol, signals, planMap, opts = {}) {
        if (!Array.isArray(signals) || signals.length === 0) return;
        const api = aidLedgerApi();
        const existingLedger = getAiDigitalMasterLedger();
        const silent = Boolean(opts.silent);
        const source = normalizeChartTabSource(opts.source);
        const interval = String(opts.interval || '5m').toLowerCase();
        const liveOc = opts.ocData || getLiveOcForLedgerScript(symbol);

        const incomingRecords = [];
        for (const s of signals) {
            const plan = planMap?.get(s.id) || null;
            if (api && typeof api.buildAiDigitalLedgerRecord === 'function') {
                const rec = api.buildAiDigitalLedgerRecord(symbol, s, plan, {
                    source,
                    interval,
                    decimals: opts.decimals,
                    ocData: liveOc,
                    allowOutOfSession: Boolean(opts.syncPaneSuggestions)
                });
                if (rec) incomingRecords.push(rec);
            }
        }
        if (incomingRecords.length === 0) return;

        const merged = (api && typeof api.mergeAiDigitalLedgerRecords === 'function')
            ? api.mergeAiDigitalLedgerRecords(existingLedger, incomingRecords, { ocData: liveOc })
            : { ledger: existingLedger, mutated: false, notifications: [] };

        if (merged.mutated) {
            saveAiDigitalMasterLedger(merged.ledger);
            if (typeof syncRepairedNotificationEntriesFromLedger === 'function') {
                syncRepairedNotificationEntriesFromLedger(merged.ledger);
            }
            if (!opts.skipRender && typeof window.renderAiDigitalListTable === 'function') {
                window.renderAiDigitalListTable({ skipAutoScan: true, skipPaneSync: true });
            }
        }

        // Universal Suggestion Window -> NOTIFICATION MSG & Lifetime Module Success Rate Meter Sync:
        // Whenever Suggestion Windows appear in ANY chart tab (AI DIGITAL, AI CHARTS, Candle Chart Basic)
        // or a live NEW/STATUS/OPEN event occurs (even on silent baseline scans), record them into
        // NOTIFICATION MSG & Lifetime Meter immediately, independent of popup-toast gating.
        const mergedById = new Map();
        if (Array.isArray(merged.ledger)) {
            for (const lr of merged.ledger) {
                if (lr && lr.id) mergedById.set(lr.id, lr);
            }
        }
        const toSyncMap = new Map();
        const todayIstKey = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
        if (Array.isArray(merged.notifications) && merged.notifications.length > 0) {
            for (const notif of merged.notifications) {
                const rec = notif?.record;
                if (!rec || !rec.id) continue;
                const recDay = Number(rec.signalTimeSec) > 1e8
                    ? new Date((Number(rec.signalTimeSec) * 1000) + 19800000).toISOString().slice(0, 10)
                    : '';
                if (opts.syncPaneSuggestions || notif.type === 'STATUS' || rec.status === 'ACTIVE' || recDay === todayIstKey) {
                    toSyncMap.set(rec.id, { rec: mergedById.get(rec.id) || rec, evType: notif.type || 'NEW' });
                }
            }
        }

        // Always ensure every active OPEN Suggestion Window & today IST signal in incomingRecords enters NOTIFICATION MSG immediately
        const paneCandles = Array.isArray(opts.candles) ? opts.candles : [];
        const fitStartIdx = Math.max(0, paneCandles.length - 85);
        const minViewportSec = paneCandles.length > 0 ? Number(paneCandles[fitStartIdx]?.time || 0) : 0;
        const lastBarSec = paneCandles.length > 0 ? Number(paneCandles[paneCandles.length - 1]?.time || 0) : 0;
        const latestIstDay = lastBarSec > 1e8
            ? new Date((lastBarSec * 1000) + 19800000).toISOString().slice(0, 10)
            : '';
        const focusId = String(opts.pendingFocusSignal?.sigId || opts.clickedFocusPlan?.rawSigId || opts.clickedFocusPlan?.sigId || '').trim();
        let pickedAny = false;
        for (const inc of incomingRecords) {
            const authRec = mergedById.get(inc.id) || inc;
            const sec = Number(authRec.signalTimeSec || 0);
            const recDay = sec > 1e8 ? new Date((sec * 1000) + 19800000).toISOString().slice(0, 10) : '';
            const isFocus = Boolean(focusId && (String(authRec.sigId || '') === focusId || String(authRec.id || '') === focusId));
            if (
                authRec.status === 'ACTIVE' ||
                recDay === todayIstKey ||
                (opts.syncPaneSuggestions && ((minViewportSec > 0 && sec >= minViewportSec) || (latestIstDay && recDay === latestIstDay) || isFocus))
            ) {
                toSyncMap.set(authRec.id, { rec: authRec, evType: authRec.status === 'ACTIVE' ? 'NEW' : 'STATUS' });
                pickedAny = true;
            }
        }
        if (opts.syncPaneSuggestions && !pickedAny) {
            const fallbackSlice = incomingRecords.slice(-2);
            for (const inc of fallbackSlice) {
                const authRec = mergedById.get(inc.id) || inc;
                toSyncMap.set(authRec.id, { rec: authRec, evType: authRec.status === 'ACTIVE' ? 'NEW' : 'STATUS' });
            }
        }

        if (toSyncMap.size > 0) {
            const syncPayloads = [];
            for (const { rec, evType } of toSyncMap.values()) {
                const recSrc = normalizeChartTabSource(rec.source || source);
                const recTf = String(rec.interval || interval || '5m').toLowerCase();
                syncPayloads.push(buildNotifPayloadFromLedgerRecord(rec, recSrc, recTf, evType));
            }
            if (typeof upsertNotificationMsgLogBatch === 'function') {
                upsertNotificationMsgLogBatch(syncPayloads);
            } else if (typeof window.appendNotificationMsgLog === 'function') {
                for (const p of syncPayloads) window.appendNotificationMsgLog(p);
            }
        }

        let didLiveNotify = false;
        if (!silent && Array.isArray(merged.notifications) && merged.notifications.length > 0) {
            const nowSec = Math.floor(Date.now() / 1000);
            for (const notif of merged.notifications) {
                const rec = notif.record;
                if (!rec) continue;
                const recSrc = normalizeChartTabSource(rec.source || source);
                const recTf = String(rec.interval || interval || '5m').toLowerCase();

                // STRICT RULE: Only pop up NEW suggestions (or Target/SL hits) formed AFTER the app was opened.
                // Pre-existing / historical entries from earlier today or previous days NEVER burst as popups!
                const allowNotify = (api && typeof api.shouldEmitLiveLedgerNotification === 'function')
                    ? api.shouldEmitLiveLedgerNotification(notif, {
                        appOpenedAtSec: APP_SESSION_OPENED_SEC,
                        nowSec,
                        interval: recTf,
                        source: recSrc,
                        silent,
                        forceNotify: Boolean(opts.forceNotify)
                    })
                    : Boolean(opts.forceNotify);
                if (!allowNotify) continue;
                // Gate weak <72% NEW alerts so low-conviction traps (e.g. 60% NIFTY 50) do not fire popups
                if (notif.type === 'NEW' && !opts.forceNotify && Number.isFinite(Number(rec.possibilityPct)) && Number(rec.possibilityPct) < 72) {
                    continue;
                }

                const evKey = `${notif.type}|${recSrc}|${rec.id}|${rec.status}`;
                if (!opts.forceNotify && notifiedAidEventKeys.has(evKey)) continue;
                notifiedAidEventKeys.add(evKey);
                didLiveNotify = true;

                // Guarantee notified record is present in the authoritative ledger immediately
                const curLedger = getAiDigitalMasterLedger();
                if (!curLedger.some(it => it && it.id === rec.id)) {
                    saveAiDigitalMasterLedger([rec, ...curLedger]);
                }

                const payload = buildNotifPayloadFromLedgerRecord(rec, recSrc, recTf, notif.type);
                if (typeof window.appendNotificationMsgLog === 'function') {
                    window.appendNotificationMsgLog(payload);
                }
                showAidNotificationToast(
                    payload.title,
                    payload.body,
                    rec.symbol,
                    {
                        source: recSrc,
                        sigId: rec.sigId,
                        signalTimeSec: rec.signalTimeSec,
                        interval: recTf,
                        lotSize: payload.lotSize,
                        status: payload.status,
                        resultText: payload.resultText,
                        alreadyLogged: true
                    }
                );
                if (window.RfPush && typeof window.RfPush.relayLiveSignal === 'function') {
                    window.RfPush.relayLiveSignal(payload, notif.type === 'STATUS' ? 'STATUS' : 'NEW');
                }
            }
        }

        if (didLiveNotify && typeof window.renderAiDigitalListTable === 'function') {
            window.renderAiDigitalListTable({ skipAutoScan: true, skipPaneSync: true });
        }
    }
    window.recordAiDigitalSignalsForLedger = recordAiDigitalSignalsForLedger;

    function parseExternalLedgerNum(val) {
        if (typeof val === 'number' && Number.isFinite(val)) return val;
        const cleaned = String(val ?? '').replace(/[₹,\s]/g, '');
        const n = Number(cleaned);
        return Number.isFinite(n) ? n : NaN;
    }

    function ingestExternalLedgerSignal(rawData) {
        if (!rawData || typeof rawData !== 'object') return false;
        if (typeof window.appendNotificationMsgLog === 'function') {
            window.appendNotificationMsgLog(rawData);
        }
        const api = aidLedgerApi();
        const rawMod = String(rawData.source || rawData.module || '').trim();
        const lower = rawMod.toLowerCase();
        const isLedgerSource = (
            String(rawData.tabTarget || '').toLowerCase() === 'ai-digital-list' ||
            lower.includes('ai_charts') || lower.includes('ai charts') ||
            lower.includes('ai_digital') || lower.includes('ai digital') ||
            lower.includes('candle_chart_basic') || lower.includes('candle chart')
        );
        if (!isLedgerSource) return false;

        const source = normalizeChartTabSource(rawMod);
        const symbolInput = rawData.symbol || rawData.symbolCode || rawData.scriptName || 'NIFTY';
        const displaySym = getStandardDisplaySymbol(symbolInput);
        const scriptCode = getScriptCodeForChart(rawData.symbolCode || displaySym);
        const sec = Number(rawData.signalTimeSec) > 1e8
            ? Math.round(Number(rawData.signalTimeSec))
            : (Number(rawData.timestampMs) > 1e11 ? Math.round(Number(rawData.timestampMs) / 1000) : Math.floor(Date.now() / 1000));
        const interval = String(rawData.interval || '5m').toLowerCase();
        const direction = String(rawData.direction || rawData.actionLabel || 'BUY').toUpperCase().includes('SELL') || String(rawData.optType || '').toUpperCase() === 'PE'
            ? 'SELL'
            : 'BUY';
        const optType = (rawData.optType === 'CE' || rawData.optType === 'PE') ? rawData.optType : (direction === 'SELL' ? 'PE' : 'CE');

        const entryRaw = parseExternalLedgerNum(rawData.entry);
        const t1Num = parseExternalLedgerNum(rawData.tgt1 ?? rawData.target1 ?? rawData.entry);
        const t2Num = parseExternalLedgerNum(rawData.tgt2 ?? rawData.target2 ?? t1Num);
        const s1Raw = parseExternalLedgerNum(rawData.sl ?? rawData.sl1 ?? rawData.sl2 ?? rawData.entry);
        const dec = Number.isFinite(Number(rawData.optDecimals)) ? Number(rawData.optDecimals) : (String(rawData.entry || '').includes('.') ? 2 : 0);
        const entryNum = Number.isFinite(entryRaw)
            ? (dec === 0 ? Math.round(entryRaw + 1e-9) : (api?.roundEntryPrice010 ? api.roundEntryPrice010(entryRaw) : Math.round((entryRaw + 1e-9) * 10) / 10))
            : NaN;
        const s1Num = Number.isFinite(s1Raw)
            ? (api?.roundStopLossInt ? api.roundStopLossInt(s1Raw) : Math.round(s1Raw + 1e-9))
            : NaN;
        const fmt = (n, raw, customDec = dec) => {
            if (!Number.isFinite(n)) return String(raw || '--');
            return `₹${api?.formatLedgerNumber ? api.formatLedgerNumber(n, customDec) : n.toFixed(customDec)}`;
        };

        const rawSigId = String(rawData.rawSigId || rawData.sigId || rawData.signalId || rawData.id || '').replace(/^aid_(?:ai_charts|ai_digital|candle_chart_basic)_/i, '');
        const srcPrefix = source === 'candle_chart_basic' ? 'CCB' : (source === 'ai_charts' ? 'AIC' : 'AID');
        const id = rawSigId
            ? (source === 'ai_digital' ? rawSigId : (rawSigId.startsWith(`${srcPrefix}_`) ? rawSigId : `${srcPrefix}_${rawSigId}`))
            : `${srcPrefix}_${scriptCode}_${sec}_${direction}`;

        const rawStatus = String(rawData.status || 'ACTIVE').toUpperCase();
        const normStatus = rawStatus.includes('TGT') || rawStatus === 'TARGET_HIT'
            ? 'TARGET_HIT'
            : (rawStatus.includes('SL') || rawStatus === 'SL_HIT' ? 'SL_HIT' : 'ACTIVE');
        const resultText = normStatus === 'SL_HIT'
            ? 'SL Hit'
            : String(rawData.resultText || (normStatus === 'TARGET_HIT' ? 'Target 1 Achieved' : 'OPEN'));
        const badgeClass = normStatus === 'TARGET_HIT' ? 'is-target' : (normStatus === 'SL_HIT' ? 'is-sl' : 'is-open');

        const d = new Date(sec * 1000);
        const dateStr = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
        const timeStr = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toUpperCase();
        const liveOc = getLiveOcForLedgerScript(scriptCode);
        const expMeta = (api && typeof api.resolveLedgerNearestExpiryMeta === 'function')
            ? api.resolveLedgerNearestExpiryMeta(displaySym, liveOc, { expiry: rawData.expiry, expiryTag: rawData.expiryTag }, sec * 1000, { strictNearest: true })
            : { expiry: String(rawData.expiry || ''), expiryTag: String(rawData.expiryTag || '') };

        const incomingRec = {
            id,
            sigId: rawSigId || id,
            source,
            sourceLabel: getSourceBadgeLabel(source),
            interval,
            ledgerV: 4,
            signalTimeSec: sec,
            outcomeTimeSec: 0,
            timestamp: sec * 1000,
            createdAt: sec * 1000,
            dateStr,
            timeStr,
            symbol: displaySym,
            scriptCode,
            category: isStockSymbol(displaySym) ? 'stock' : 'index',
            direction,
            expiry: expMeta.expiry || String(rawData.expiry || ''),
            expiryTag: expMeta.expiryTag || String(rawData.expiryTag || ''),
            contractLabel: String(rawData.contractLabel || ''),
            optStrike: Number(rawData.optStrike) || 0,
            optType,
            optDecimals: dec,
            liveLtp: parseExternalLedgerNum(rawData.liveLtp) || entryNum || 0,
            isLiveOc: Boolean(rawData.contractLabel || Number(rawData.optStrike)),
            pointsTargeted: String(rawData.pointsTargeted || (Number.isFinite(t1Num) && Number.isFinite(entryNum) ? `${Math.round(Math.abs(t1Num - entryNum))} pts` : '--')),
            entry: fmt(entryNum, rawData.entry, dec === 0 ? 0 : 2),
            tgt1: fmt(t1Num, rawData.tgt1, dec),
            tgt2: fmt(t2Num, rawData.tgt2, dec),
            sl1: fmt(s1Num, rawData.sl1, 0),
            sl2: fmt(s1Num, rawData.sl1, 0),
            status: normStatus,
            resultText,
            badgeClass,
            possibilityPct: Number.isFinite(Number(rawData.possibilityPct)) ? Math.round(Number(rawData.possibilityPct)) : 74
        };

        const existingLedger = getAiDigitalMasterLedger();
        const merged = (api && typeof api.mergeAiDigitalLedgerRecords === 'function')
            ? api.mergeAiDigitalLedgerRecords(existingLedger, [incomingRec], { ocData: liveOc })
            : { ledger: [incomingRec, ...existingLedger.filter(it => it && it.id !== incomingRec.id)], mutated: true };

        saveAiDigitalMasterLedger(merged.ledger);
        if (typeof window.renderAiDigitalListTable === 'function') {
            window.renderAiDigitalListTable({ skipAutoScan: true, skipPaneSync: true });
        }
        return true;
    }
    window.ingestExternalLedgerSignal = ingestExternalLedgerSignal;

    const aidScanState = {
        indices: { inFlight: false, lastCompletedAt: 0, baselineDone: false },
        stocks: { inFlight: false, lastCompletedAt: 0, baselineDone: false }
    };

    function buildPlansMapForSignals(signals, {
        sanitized,
        candleByTime,
        lastBar,
        mState,
        stampMap,
        stampKey,
        ocData,
        chartSym,
        effectiveLive,
        cleanOc,
        SharedEngine
    }) {
        const planMap = new Map();
        for (let i = 0; i < signals.length; i++) {
            const sig = signals[i];
            const sigCandle = candleByTime.get(sig.signalTime) || null;
            let stampedOhlc = null;
            if (sigCandle && typeof SharedEngine.resolveStampedCandleAtmOptionOhlc === 'function') {
                const isClosedBar = mState === 'CLOSED' || !lastBar || Number(sig.signalTime) < Number(lastBar.time);
                const resolved = SharedEngine.resolveStampedCandleAtmOptionOhlc({
                    bar: sigCandle,
                    barTimeSec: sig.signalTime,
                    stampMap,
                    stampStorageKey: stampKey,
                    ocData,
                    chartSymbol: chartSym,
                    liveSpot: effectiveLive,
                    ocSymbol: cleanOc,
                    isClosedBar,
                    persist: isClosedBar
                });
                stampedOhlc = resolved?.stampedOhlc || null;
            }
            const candLeg = stampedOhlc ? (sig.direction === 'BUY' ? stampedOhlc.ce : stampedOhlc.pe) : null;
            const lockedEntry = (candLeg && Number.isFinite(Number(candLeg.close)) && Number(candLeg.close) > 0)
                ? candLeg.close
                : undefined;
            const forcedAtmStrike = stampedOhlc?.atmStrike || null;
            const plan = SharedEngine.buildOptionSuggestionPlan(
                sig,
                ocData,
                chartSym,
                cleanOc,
                lockedEntry,
                sigCandle ? Number(sigCandle.close) : null,
                forcedAtmStrike
            );
            if (plan) planMap.set(sig.id, plan);
        }
        return planMap;
    }

    async function scanSingleScriptForAidLedger(ocSym, scanOpts = {}) {
        const DigitalEngine = window.RfAiDigitalEngine;
        const SharedEngine = window.RfAiChartsEngine;
        if (!DigitalEngine || !SharedEngine) return;

        const cleanOc = String(ocSym || '').trim().toUpperCase();
        const chartSym = aidOcToChartSymbol(cleanOc);

        const cachedOc = aidLiveOcCache.get(cleanOc);
        const cachedOcAgeMs = Date.now() - (aidLiveOcFetchedAt.get(cleanOc) || 0);
        const reuseCachedOc = Boolean(cachedOc && Array.isArray(cachedOc.rows) && cachedOc.rows.length > 0 && cachedOcAgeMs < 20000);
        const [yRes, parsedOc] = await Promise.all([
            fetch(`/api/yahoo?symbol=${encodeURIComponent(chartSym)}&interval=5m`, { cache: 'no-store' }),
            reuseCachedOc ? Promise.resolve(cachedOc) : fetchMonthlyOptionChain(cleanOc).catch(() => null)
        ]);
        if (!yRes.ok) return;
        const yData = await yRes.json();
        let ocData = null;
        if (parsedOc && Array.isArray(parsedOc.rows) && parsedOc.rows.length > 0) {
            ocData = parsedOc;
            storeAidLiveOcCache(cleanOc, ocData);
            if (Number.isFinite(Number(ocData.spotPrice)) && Number(ocData.spotPrice) > 0) {
                aidLiveSpotCache.set(cleanOc, Number(ocData.spotPrice));
            }
            if (window.RfAiDigital && typeof window.RfAiDigital.primeOptionChainCache === 'function') {
                window.RfAiDigital.primeOptionChainCache(cleanOc, ocData);
            }
            if (window.RfAiCharts && typeof window.RfAiCharts.primeOptionChainCache === 'function') {
                window.RfAiCharts.primeOptionChainCache(cleanOc, ocData);
            }
            if (window.RfCandleBasic && typeof window.RfCandleBasic.primeOptionChainCache === 'function') {
                window.RfCandleBasic.primeOptionChainCache(cleanOc, ocData);
            }
        }

        const rawCandles = Array.isArray(yData?.candles) ? yData.candles : [];
        const sanitized = (window.RfTvCharts && typeof window.RfTvCharts.sanitizeCandlesForTv === 'function')
            ? window.RfTvCharts.sanitizeCandlesForTv(rawCandles)
            : rawCandles.filter(c => c && Number.isFinite(c.time) && c.close > 0);
        if (sanitized.length === 0) return;

        const apiLive = Number(yData?.livePrice);
        const effectiveLive = (Number.isFinite(apiLive) && apiLive > 0)
            ? apiLive
            : Number(sanitized[sanitized.length - 1].close);
        const mState = String(yData?.marketState || '').toUpperCase();

        if (typeof SharedEngine.mergeLiveTickIntoAiCandles === 'function' && Number.isFinite(effectiveLive) && effectiveLive > 0) {
            aidLiveSpotCache.set(cleanOc, Number(effectiveLive));
            const liveEpoch = mState === 'OPEN'
                ? Math.floor(Date.now() / 1000)
                : (Number(yData?.liveTime) || Math.floor(Date.now() / 1000));
            SharedEngine.mergeLiveTickIntoAiCandles(sanitized, '5m', {
                livePrice: effectiveLive,
                liveTime: liveEpoch,
                marketState: mState || null
            });
        }

        const decimals = typeof SharedEngine.getPrecisionForSymbol === 'function'
            ? SharedEngine.getPrecisionForSymbol(chartSym)
            : ((chartSym === 'GOLD_INR' || chartSym === 'GOLDM_INR' || chartSym === 'SILVER_INR' || chartSym === 'SILVERM_INR') ? 0 : 2);

        const aidState = window.RfAiDigital?.getState ? window.RfAiDigital.getState() : null;
        const aicState = window.RfAiCharts?.getState ? window.RfAiCharts.getState() : null;
        const minProfitPts = aidState?.minProfitPts || 50;
        const maxProfitPts = aidState?.maxProfitPts || 100;
        const aicMinPts = aicState?.minProfitPts || 50;
        const aicMaxPts = aicState?.maxProfitPts || 100;

        // Pre-stamp closed candles identically to preStampPaneClosedCandles so chart Suggestion Windows match 100%
        const exp = (typeof SharedEngine.resolveCurrentMonthOptionExpiry === 'function')
            ? SharedEngine.resolveCurrentMonthOptionExpiry(ocData, chartSym, cleanOc)
            : String(ocData?.expiry || ocData?.activeExpiry || '').trim();
        let stampKey = '';
        let stampMap = null;
        if (typeof SharedEngine.buildCandleOptStampCacheKey === 'function' && typeof SharedEngine.resolveStampedCandleAtmOptionOhlc === 'function') {
            stampKey = SharedEngine.buildCandleOptStampCacheKey({ chartSymbol: chartSym, interval: '5m', expiry: exp });
            stampMap = SharedEngine.loadCandleOptionStampMap(stampKey);
            const lastBar = sanitized[sanitized.length - 1];
            const lastBarTime = Number(lastBar?.time);
            const isMarketClosed = mState === 'CLOSED';
            let didAny = false;
            for (let i = 0; i < sanitized.length; i++) {
                const b = sanitized[i];
                const bTime = Number(b?.time);
                const isClosedBar = isMarketClosed || (Number.isFinite(lastBarTime) && bTime < lastBarTime);
                const res = SharedEngine.resolveStampedCandleAtmOptionOhlc({
                    bar: b,
                    barTimeSec: bTime,
                    stampMap,
                    stampStorageKey: stampKey,
                    ocData,
                    chartSymbol: chartSym,
                    liveSpot: effectiveLive,
                    ocSymbol: cleanOc,
                    isClosedBar,
                    persist: false
                });
                if (res && res.didStamp) didAny = true;
            }
            if (didAny && typeof SharedEngine.saveCandleOptionStampMap === 'function') {
                SharedEngine.saveCandleOptionStampMap(stampKey, stampMap);
            }
        }

        const candleByTime = new Map();
        for (let i = 0; i < sanitized.length; i++) candleByTime.set(sanitized[i].time, sanitized[i]);
        const lastBar = sanitized[sanitized.length - 1];
        const planCtx = {
            sanitized,
            candleByTime,
            lastBar,
            mState,
            stampMap,
            stampKey,
            ocData,
            chartSym,
            effectiveLive,
            cleanOc,
            SharedEngine
        };
        const silent = scanOpts.silent !== undefined ? Boolean(scanOpts.silent) : true;

        // 1) Scan & Record AI DIGITAL signals
        try {
            const digitalAnalysis = DigitalEngine.generateAiDigitalSignals(sanitized, {
                symbol: chartSym,
                interval: '5m',
                minProfitPts,
                maxProfitPts,
                decimals,
                livePrice: effectiveLive,
                excludeLastBar: true
            });
            const digitalSignals = Array.isArray(digitalAnalysis?.signals) ? digitalAnalysis.signals : [];
            if (digitalSignals.length > 0) {
                const digitalPlanMap = buildPlansMapForSignals(digitalSignals, planCtx);
                recordAiDigitalSignalsForLedger(cleanOc, digitalSignals, digitalPlanMap, {
                    source: 'ai_digital',
                    decimals,
                    ocData,
                    silent
                });
            }
        } catch (err) {
            console.warn('[AID Ledger] AI DIGITAL scan skipped for', cleanOc, err);
        }

        // 2) Scan & Record AI CHARTS signals on the exact same live candles & OC
        // Note: generateAiChartSignals returns Object.freeze() signal objects — clone instead of mutating in place.
        if (typeof SharedEngine.generateAiChartSignals === 'function') {
            try {
                const chartsAnalysis = SharedEngine.generateAiChartSignals(sanitized, {
                    symbol: chartSym,
                    interval: '5m',
                    minProfitPts: aicMinPts,
                    maxProfitPts: aicMaxPts,
                    decimals,
                    livePrice: effectiveLive,
                    excludeLastBar: true
                });
                const rawChartSignals = Array.isArray(chartsAnalysis?.signals) ? chartsAnalysis.signals : [];
                const slicedChartSignals = rawChartSignals.length > 60 ? rawChartSignals.slice(-60) : rawChartSignals;
                if (slicedChartSignals.length > 0) {
                    const aiInd = typeof DigitalEngine.computeAiChartsIndicatorArrays === 'function'
                        ? DigitalEngine.computeAiChartsIndicatorArrays(sanitized)
                        : null;
                    const chartSignals = slicedChartSignals.map(s => {
                        const conf = typeof DigitalEngine.evaluateAiChartsConfluenceForSignal === 'function'
                            ? DigitalEngine.evaluateAiChartsConfluenceForSignal(s, sanitized, aiInd, effectiveLive)
                            : { score: 70, alignedCount: 5, totalCount: 8 };
                        const pRes = typeof DigitalEngine.computeSignalTargetPossibility === 'function'
                            ? DigitalEngine.computeSignalTargetPossibility({
                                sig: s,
                                candles: sanitized,
                                ind: null,
                                aiChartsConfluence: conf,
                                currentPrice: effectiveLive
                            })
                            : { possibilityPct: s.status === 'TARGET_HIT' ? 100 : (s.status === 'SL_HIT' ? 0 : 72) };
                        return {
                            ...s,
                            possibilityPct: pRes.possibilityPct,
                            aiChartsScore: conf.score,
                            aiChartsAligned: conf.alignedCount,
                            aiChartsTotal: conf.totalCount
                        };
                    });
                    const chartPlanMap = buildPlansMapForSignals(chartSignals, planCtx);
                    recordAiDigitalSignalsForLedger(cleanOc, chartSignals, chartPlanMap, {
                        source: 'ai_charts',
                        decimals,
                        ocData,
                        silent
                    });
                }
            } catch (err) {
                console.warn('[AID Ledger] AI CHARTS scan skipped for', cleanOc, err);
            }
        }

        // 3) Scan & Record Candle Chart Basic signals on the exact same live candles & OC
        if (typeof SharedEngine.generateCandleChartBasicSignals === 'function') {
            try {
                const ccbState = window.RfCandleBasic?.getState ? window.RfCandleBasic.getState() : null;
                const ccbMinPts = ccbState?.minProfitPts || aicMinPts;
                const ccbMaxPts = ccbState?.maxProfitPts || aicMaxPts;
                const ccbAnalysis = SharedEngine.generateCandleChartBasicSignals(sanitized, {
                    symbol: chartSym,
                    interval: '5m',
                    minProfitPts: ccbMinPts,
                    maxProfitPts: ccbMaxPts,
                    decimals,
                    livePrice: effectiveLive,
                    excludeLastBar: true,
                    indicatorConfig: window.candleTabState?.indicatorConfig || null
                });
                const rawCcbSignals = Array.isArray(ccbAnalysis?.signals) ? ccbAnalysis.signals : [];
                const slicedCcbSignals = rawCcbSignals.length > 60 ? rawCcbSignals.slice(-60) : rawCcbSignals;
                if (slicedCcbSignals.length > 0) {
                    const aiInd = typeof DigitalEngine.computeAiChartsIndicatorArrays === 'function'
                        ? DigitalEngine.computeAiChartsIndicatorArrays(sanitized)
                        : null;
                    const ccbSignals = slicedCcbSignals.map(s => {
                        const conf = typeof DigitalEngine.evaluateAiChartsConfluenceForSignal === 'function'
                            ? DigitalEngine.evaluateAiChartsConfluenceForSignal(s, sanitized, aiInd, effectiveLive)
                            : { score: 70, alignedCount: 5, totalCount: 8 };
                        const pRes = typeof DigitalEngine.computeSignalTargetPossibility === 'function'
                            ? DigitalEngine.computeSignalTargetPossibility({
                                sig: s,
                                candles: sanitized,
                                ind: null,
                                aiChartsConfluence: conf,
                                currentPrice: effectiveLive
                            })
                            : { possibilityPct: s.status === 'TARGET_HIT' ? 100 : (s.status === 'SL_HIT' ? 0 : 72) };
                        return {
                            ...s,
                            possibilityPct: pRes.possibilityPct,
                            aiChartsScore: conf.score,
                            aiChartsAligned: conf.alignedCount,
                            aiChartsTotal: conf.totalCount
                        };
                    });
                    const ccbPlanMap = buildPlansMapForSignals(ccbSignals, planCtx);
                    recordAiDigitalSignalsForLedger(cleanOc, ccbSignals, ccbPlanMap, {
                        source: 'candle_chart_basic',
                        decimals,
                        ocData,
                        silent
                    });
                }
            } catch (err) {
                console.warn('[AID Ledger] Candle Chart Basic scan skipped for', cleanOc, err);
            }
        }
    }

    async function scanAiDigitalScriptsForLedger(category = 'indices', force = false, scanOpts = {}) {
        const cat = category === 'stocks' ? 'stocks' : 'indices';
        const st = aidScanState[cat];
        if (!st || st.inFlight) return;
        const now = Date.now();
        if (!force && st.lastCompletedAt > 0 && (now - st.lastCompletedAt) < 4500) return;

        st.inFlight = true;
        renderAiDigitalListTable({ skipAutoScan: true });

        // First scan after page load is silent (historical backfill); subsequent live scans notify on NEW/STATUS
        const silent = scanOpts.silent !== undefined ? Boolean(scanOpts.silent) : !st.baselineDone;
        const list = cat === 'stocks' ? AID_SCAN_STOCKS : AID_SCAN_INDICES;
        const batchSize = 2;
        try {
            for (let i = 0; i < list.length; i += batchSize) {
                const batch = list.slice(i, i + batchSize);
                await Promise.allSettled(batch.map(sym => scanSingleScriptForAidLedger(sym, { silent })));
            }
            st.lastCompletedAt = Date.now();
            st.baselineDone = true;
        } finally {
            st.inFlight = false;
            renderAiDigitalListTable({ skipAutoScan: true });
        }
    }
    window.scanAiDigitalScriptsForLedger = scanAiDigitalScriptsForLedger;

    let activeAidCategory = 'indices'; // 'indices' or 'stocks'
    let activeAidSourceFilter = 'all'; // 'all' | 'ai_digital' | 'ai_charts' | 'candle_chart_basic'

    function setAidListCategory(cat, opts = {}) {
        const nextCat = (cat === 'stocks' || cat === 'stock') ? 'stocks' : 'indices';
        activeAidCategory = nextCat;
        document.querySelectorAll('.aid-list-tab-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.aidCat === nextCat);
        });
        if (!opts.skipRender) {
            renderAiDigitalListTable({ skipAutoScan: Boolean(opts.skipAutoScan), skipPaneSync: Boolean(opts.skipPaneSync) });
        }
        return nextCat;
    }
    window.setAidListCategory = setAidListCategory;
    window.aidIsStockSymbol = isStockSymbol;

    function renderAiDigitalListTable(opts = {}) {
        const tbody = document.getElementById('aid-list-tbody');
        const statsBanner = document.getElementById('aid-stats-banner');
        if (!tbody) return;

        // Immediately sync any currently loaded AI Charts / AI DIGITAL / Candle Chart Basic workspace panes (silently)
        // so suggestions visible on open chart screens are guaranteed to appear in AI DIGITAL LIST.
        if (!opts.skipPaneSync) {
            try { window.RfAiCharts?.syncPanesToLedger?.(true); } catch (_) {}
            try { window.RfAiDigital?.syncPanesToLedger?.(true); } catch (_) {}
            try { window.RfCandleBasic?.syncPanesToLedger?.(true); } catch (_) {}
        }

        const api = aidLedgerApi();
        const ledger = getAiDigitalMasterLedger();
        const sessionItems = ledger.filter(item => {
            const tsSec = Math.floor(parseEntryTimestamp(item) / 1000);
            const itemSrc = normalizeChartTabSource(item.source);
            const itemTf = String(item.interval || '5m').toLowerCase();
            if (api && typeof api.isWithinLedgerSessionWindow === 'function') {
                return api.isWithinLedgerSessionWindow(tsSec, item.symbol, itemSrc, itemTf);
            }
            if (api && typeof api.isWithinAiDigitalSessionWindow === 'function') {
                return api.isWithinAiDigitalSessionWindow(tsSec, item.symbol, itemTf);
            }
            return true;
        });

        // Show live Indices & Stocks counts on category tabs so Stocks alerts (e.g. MARUTI) are immediately discoverable
        const idxTotalCount = sessionItems.filter(it => !(it.category === 'stock' || isStockSymbol(it.symbol))).length;
        const stkTotalCount = sessionItems.filter(it => (it.category === 'stock' || isStockSymbol(it.symbol))).length;
        document.querySelectorAll('.aid-list-tab-btn').forEach(btn => {
            const c = btn.dataset.aidCat;
            if (c === 'indices') {
                btn.textContent = `Indices & Bullions (Sensex, Nifty, Gold/Silver Mini · 9:30 AM–11:30 PM) (${idxTotalCount})`;
            } else if (c === 'stocks') {
                btn.textContent = `NSE Equities / Stocks (Reliance, Maruti, HDFC · 9:30 AM–3:30 PM) (${stkTotalCount})`;
            }
        });

        const catItems = sessionItems.filter(item => {
            const isStock = item.category === 'stock' || isStockSymbol(item.symbol);
            return activeAidCategory === 'stocks' ? isStock : !isStock;
        }).sort((a, b) => {
            const diff = parseEntryTimestamp(b) - parseEntryTimestamp(a);
            if (diff !== 0) return diff;
            return String(b.id || '').localeCompare(String(a.id || ''));
        });

        // Update source filter counts (All / AI DIGITAL / AI CHARTS / Candle Chart Basic)
        const countAll = catItems.length;
        const countDigital = catItems.filter(i => normalizeChartTabSource(i.source) === 'ai_digital').length;
        const countCharts = catItems.filter(i => normalizeChartTabSource(i.source) === 'ai_charts').length;
        const countCandleBasic = catItems.filter(i => normalizeChartTabSource(i.source) === 'candle_chart_basic').length;
        const cntAllEl = document.getElementById('aid-src-cnt-all');
        const cntDigEl = document.getElementById('aid-src-cnt-digital');
        const cntChtEl = document.getElementById('aid-src-cnt-charts');
        const cntCcbEl = document.getElementById('aid-src-cnt-candle');
        if (cntAllEl) cntAllEl.textContent = String(countAll);
        if (cntDigEl) cntDigEl.textContent = String(countDigital);
        if (cntChtEl) cntChtEl.textContent = String(countCharts);
        if (cntCcbEl) cntCcbEl.textContent = String(countCandleBasic);

        const filteredRaw = activeAidSourceFilter === 'all'
            ? catItems
            : catItems.filter(item => normalizeChartTabSource(item.source) === activeAidSourceFilter);

        // Rank Master Call(s) within the active category using AI CHARTS all-indicator confluence + profit potential + market movement
        const filtered = (api && typeof api.applyMasterCallRanking === 'function')
            ? api.applyMasterCallRanking(filteredRaw)
            : filteredRaw;

        // Share Master Call IDs globally so full-screen chart suggestion cards show the ★ MASTER CALL ribbon too
        if (!window.__aidMasterCallIds) window.__aidMasterCallIds = new Set();
        filtered.forEach(item => {
            const idKey = String(item.id || '');
            const rawIdKey = String(item.sigId || '');
            if (item.isMasterCall) {
                if (idKey) window.__aidMasterCallIds.add(idKey);
                if (rawIdKey) window.__aidMasterCallIds.add(rawIdKey);
            } else {
                if (idKey) window.__aidMasterCallIds.delete(idKey);
                if (rawIdKey) window.__aidMasterCallIds.delete(rawIdKey);
            }
        });

        const total = filtered.length;
        const openCount = filtered.filter(i => i.status === 'ACTIVE').length;
        const wins = filtered.filter(i => i.status === 'TARGET_HIT').length;
        const losses = filtered.filter(i => i.status === 'SL_HIT').length;
        const masterCount = filtered.filter(i => i.isMasterCall).length;
        const winRate = (total > 0 && (wins + losses) > 0) ? ((wins / (wins + losses)) * 100).toFixed(1) : '0.0';

        if (statsBanner) {
            statsBanner.innerHTML = `
                <div class="aid-stat-item"><span>Total Signals:</span> <strong class="aid-stat-val">${total}</strong></div>
                <div class="aid-stat-item"><span>Open:</span> <strong class="aid-stat-val is-open">${openCount}</strong></div>
                <div class="aid-stat-item"><span>Target Success (Wins):</span> <strong class="aid-stat-val is-win">${wins}</strong></div>
                <div class="aid-stat-item"><span>Stop Loss (Failures):</span> <strong class="aid-stat-val is-loss">${losses}</strong></div>
                <div class="aid-stat-item"><span>Success Ratio (Win Rate):</span> <strong class="aid-stat-val">${winRate}%</strong></div>
                <div class="aid-stat-item"><span>★ Master Call:</span> <strong class="aid-stat-val is-master">${masterCount}</strong></div>
            `;
        }

        const catState = aidScanState[activeAidCategory];
        const missingSecondarySrc = countCharts === 0 || countCandleBasic === 0;
        if (!opts.skipAutoScan && catState && !catState.inFlight && (countAll === 0 || missingSecondarySrc || (Date.now() - catState.lastCompletedAt) >= 4500)) {
            scanAiDigitalScriptsForLedger(activeAidCategory, missingSecondarySrc);
        }
        // Also ensure NSE Stocks (e.g. MARUTI) scan in background on first load so Stocks tab stays populated
        if (!opts.skipAutoScan && activeAidCategory === 'indices' && aidScanState.stocks && !aidScanState.stocks.baselineDone && !aidScanState.stocks.inFlight) {
            setTimeout(() => {
                if (!aidScanState.stocks.baselineDone && !aidScanState.stocks.inFlight) {
                    scanAiDigitalScriptsForLedger('stocks', false, { silent: true });
                }
            }, 100);
        }

        if (filtered.length === 0) {
            const emptySrcLabel = activeAidSourceFilter === 'all'
                ? 'AI DIGITAL / AI CHARTS / Candle Chart Basic'
                : getSourceBadgeLabel(activeAidSourceFilter);
            const msg = catState?.inFlight
                ? `Scanning live AI DIGITAL, AI CHARTS & Candle Chart Basic signals & Option Chain prices for ${activeAidCategory === 'stocks' ? 'NSE Equities / Stocks' : 'Indices & Bullions'}...`
                : `No ${emptySrcLabel} signals recorded yet for ${activeAidCategory === 'stocks' ? 'NSE Equities / Stocks' : 'Indices & Bullions'}. Click Refresh to scan live Option Chain signals.`;
            tbody.innerHTML = `<tr><td colspan="11" class="aid-list-empty">${escapeHtml(msg)}</td></tr>`;
            return;
        }

        renderAidChartTabsUi();
        const nowMs = Date.now();
        const isFresh24h = (item) => {
            if (api && typeof api.isLedgerEntryFresh24h === 'function') {
                return api.isLedgerEntryFresh24h(item, nowMs);
            }
            const ts = parseEntryTimestamp(item);
            return Number.isFinite(ts) && ts > 0 && (nowMs - ts) < 24 * 60 * 60 * 1000;
        };

        const staleOcScripts = new Set();
        const ocFreshLimitMs = 2500;
        const engCharts = window.RfAiChartsEngine;
        const aidUpdatedById = new Map();
        const aidStatusNotifs = [];

        const rowsHtml = filtered.map(item => {
            const displaySym = getStandardDisplaySymbol(item.symbol);
            const scriptCode = getScriptCodeForChart(item.symbol);
            const itemSource = normalizeChartTabSource(item.source);
            const itemInterval = String(item.interval || '5m').toLowerCase();
            const srcBadgeCls = getSourceBadgeClass(itemSource);
            const srcBadgeText = getSourceBadgeLabel(itemSource);
            const sigIdAttr = String(item.sigId || item.id || '');
            const sigSecAttr = String(Math.floor(parseEntryTimestamp(item) / 1000));

            const ocData = getLiveOcForLedgerScript(scriptCode);
            const fetchedAt = aidLiveOcFetchedAt.get(scriptCode) || 0;
            if (!ocData || (nowMs - fetchedAt) > ocFreshLimitMs) {
                staleOcScripts.add(scriptCode);
            }
            const spotVal = aidLiveSpotCache.get(scriptCode) || null;
            const ltpRes = (api && typeof api.resolveLedgerItemLiveLtp === 'function')
                ? api.resolveLedgerItemLiveLtp(item, ocData, spotVal)
                : { text: item.entry || '--', isLive: false };
            if (ltpRes && Number.isFinite(Number(ltpRes.ltp)) && Number(ltpRes.ltp) > 0 && engCharts && typeof engCharts.evaluateNotifOutcomeFromLivePrice === 'function') {
                const isCorruptItem = Boolean(api && typeof api.isCorruptedCrossExpiryOptionRecord === 'function' && api.isCorruptedCrossExpiryOptionRecord(item));
                const evalRes = engCharts.evaluateNotifOutcomeFromLivePrice(item, Number(ltpRes.ltp), {
                    expiryMismatch: Boolean(ltpRes.expiryMismatch),
                    isCorrupted: isCorruptItem
                });
                if (evalRes && evalRes.upgraded) {
                    const isTgt = evalRes.badge.startsWith('Tgt');
                    const isT2 = evalRes.badge === 'Tgt 2 Hit';
                    item.liveLtp = Number(ltpRes.ltp);
                    item.status = isTgt ? 'TARGET_HIT' : 'SL_HIT';
                    item.resultText = isTgt ? (isT2 ? 'Target 2 Achieved' : 'Target 1 Achieved') : 'SL Hit';
                    item.badgeClass = isTgt ? 'is-target' : 'is-sl';
                    item.tgt2Hit = isT2 || Boolean(item.tgt2Hit);
                    item.targetHitLevel = isT2 ? 2 : (isTgt ? 1 : (Number(item.targetHitLevel) || 0));
                    item.slHitLevel = isTgt ? (Number(item.slHitLevel) || 0) : 1;
                    if (!(Number(item.outcomeTimeSec) > 1e8)) item.outcomeTimeSec = Math.floor(nowMs / 1000);
                    aidUpdatedById.set(item.id, item);
                    aidStatusNotifs.push(buildNotifPayloadFromLedgerRecord(item, itemSource, itemInterval, 'STATUS'));
                }
            }
            const parsedContract = (api && typeof api.parseContractStrikeAndType === 'function')
                ? api.parseContractStrikeAndType(item.contractLabel, item.direction)
                : { strike: item.optStrike || null, optType: item.optType || (item.direction === 'SELL' ? 'PE' : 'CE') };
            const cpMeta = (api && typeof api.resolveLedgerCallPutMeta === 'function')
                ? api.resolveLedgerCallPutMeta(item)
                : ((parsedContract.optType === 'PE' || String(item.direction || '').toUpperCase() === 'SELL')
                    ? { isPut: true, optType: 'PE', side: 'PUT', arrow: '▼', cls: 'is-put' }
                    : { isPut: false, optType: 'CE', side: 'CALL', arrow: '▲', cls: 'is-call' });
            const rowStrike = Number(item.optStrike) || parsedContract.strike || 0;
            const rowOptType = item.optType || cpMeta.optType || 'CE';
            const rowOptDec = Number.isFinite(Number(item.optDecimals)) ? Number(item.optDecimals) : (String(item.entry || '').includes('.') ? 2 : 0);
            const expMeta = (api && typeof api.resolveLedgerNearestExpiryMeta === 'function')
                ? api.resolveLedgerNearestExpiryMeta(displaySym, ocData, item)
                : { expiry: String(item.expiry || ''), expiryTag: String(item.expiryTag || '') };
            const rowExpiryTag = item.expiryTag || expMeta.expiryTag || '';
            const stdScriptLabel = (api && typeof api.formatStandardLedgerScriptName === 'function')
                ? api.formatStandardLedgerScriptName({
                    ...item,
                    symbol: displaySym,
                    scriptCode,
                    expiryTag: rowExpiryTag,
                    optStrike: rowStrike,
                    optType: rowOptType
                }, rowExpiryTag)
                : `${displaySym.replace(/\s+/g, '')}${rowExpiryTag ? ' ' + rowExpiryTag : ''}${rowStrike ? ' ' + Math.round(rowStrike) : ''} ${rowOptType}`.trim();
            const ltpTitle = `${stdScriptLabel} · Live Option Chain LTP`;

            const isNew = isFresh24h(item);
            const isMaster = Boolean(item.isMasterCall);
            const rowClasses = [];
            if (isNew) rowClasses.push('aid-row-new');
            if (isMaster) rowClasses.push('aid-row-master');
            const newTag = isNew ? '<span class="aid-new-dot">NEW</span>' : '';
            const srcTag = `<span class="aid-src-badge ${srcBadgeCls}">${srcBadgeText}</span>`;
            const masterTag = isMaster
                ? `<span class="aid-master-badge" title="Master Call — Highest profit point potential with strong AI CHARTS all-indicator confluence">★ MASTER CALL</span>`
                : '';
            const dirArrowHtml = `<span class="aid-dir-arrow ${cpMeta.cls}" data-opt-side="${cpMeta.optType}" title="${cpMeta.isPut ? 'PUT (PE) Signal' : 'CALL (CE) Signal'}" aria-label="${cpMeta.side} (${cpMeta.optType})">${cpMeta.arrow}</span>`;

            const resText = item.status === 'ACTIVE' ? 'OPEN' : String(item.resultText || 'OPEN');
            const resBadgeCls = item.status === 'ACTIVE' ? 'is-open' : String(item.badgeClass || 'is-open');

            const poss = Number.isFinite(Number(item.possibilityPct))
                ? Math.max(0, Math.min(100, Math.round(Number(item.possibilityPct))))
                : (item.status === 'TARGET_HIT' ? 100 : (item.status === 'SL_HIT' ? 0 : 72));
            const possTier = item.status === 'TARGET_HIT'
                ? 'is-hit'
                : (item.status === 'SL_HIT' ? 'is-sl' : (poss >= 75 ? 'is-high' : (poss >= 55 ? 'is-mid' : 'is-low')));
            const possTooltip = item.aiChartsAligned
                ? `Target Possibility: ${poss}% · AI CHARTS Indicators Aligned: ${item.aiChartsAligned}/${item.aiChartsTotal || 8}`
                : `Target Possibility: ${poss}% (Live Market & Indicator Confluence)`;

            return `
            <tr class="${rowClasses.join(' ')}" data-aid-sym="${escapeHtml(scriptCode)}" data-aid-expiry="${escapeHtml(rowExpiryTag)}" data-aid-source="${escapeHtml(itemSource)}" data-aid-interval="${escapeHtml(itemInterval)}" data-aid-sig-id="${escapeHtml(sigIdAttr)}" data-aid-sec="${escapeHtml(sigSecAttr)}" data-aid-ts="${escapeHtml(String(parseEntryTimestamp(item)))}" data-aid-master="${isMaster ? '1' : '0'}" data-aid-strike="${escapeHtml(String(rowStrike))}" data-aid-opttype="${escapeHtml(rowOptType)}" data-aid-optdec="${escapeHtml(String(rowOptDec))}" data-aid-contract="${escapeHtml(String(stdScriptLabel))}" data-aid-entry="${escapeHtml(String(item.entry || ''))}" data-aid-dir="${escapeHtml(String(item.direction || 'BUY'))}">
                <td>${escapeHtml(item.dateStr)}${newTag}</td>
                <td>${escapeHtml(item.timeStr)}</td>
                <td class="aid-script-cell"><span class="aid-script-wrap">${dirArrowHtml}<strong>${escapeHtml(stdScriptLabel)}</strong>${srcTag}${masterTag}</span></td>
                <td><span style="color: #fbbf24; font-weight: 650;">${escapeHtml(item.pointsTargeted)}</span></td>
                <td>${escapeHtml(item.entry)}</td>
                <td class="aid-ltp-cell" title="${escapeHtml(ltpTitle)}">
                    <span class="aid-ltp-wrap">
                        <span class="aid-ltp-val">${escapeHtml(ltpRes.text)}</span>
                        <span class="aid-ltp-dot" aria-hidden="true"></span>
                    </span>
                </td>
                <td>${escapeHtml(item.tgt1)}</td>
                <td>${escapeHtml(item.tgt2)}</td>
                <td>${escapeHtml(item.sl1)}</td>
                <td><span class="aid-badge-result ${escapeHtml(resBadgeCls)}">${escapeHtml(resText)}</span></td>
                <td>
                    <div class="aid-poss-cell ${possTier}" title="${escapeHtml(possTooltip)}">
                        <span class="aid-poss-val">${poss}%</span>
                        <span class="aid-poss-bar"><span class="aid-poss-fill" style="width:${poss}%"></span></span>
                    </div>
                </td>
            </tr>
        `;
        }).join('');
        tbody.innerHTML = rowsHtml;
        if (aidUpdatedById.size > 0) {
            const nextLedger = ledger.map(rec => (rec && aidUpdatedById.has(rec.id) ? { ...rec, ...aidUpdatedById.get(rec.id) } : rec));
            saveAiDigitalMasterLedger(nextLedger);
            if (aidStatusNotifs.length > 0 && typeof upsertNotificationMsgLogBatch === 'function') {
                upsertNotificationMsgLogBatch(aidStatusNotifs);
            }
        }

        tbody.querySelectorAll('tr[data-aid-sym]').forEach(tr => {
            tr.addEventListener('click', () => {
                requestAidNotificationPermissionOnce();
                const scriptCode = tr.getAttribute('data-aid-sym') || 'NIFTY';
                const source = tr.getAttribute('data-aid-source') || 'ai_digital';
                const interval = tr.getAttribute('data-aid-interval') || '5m';
                const sigId = tr.getAttribute('data-aid-sig-id') || '';
                const signalTimeSec = Number(tr.getAttribute('data-aid-sec')) || 0;
                const optStrike = Number(tr.getAttribute('data-aid-strike')) || 0;
                const ledger = getAiDigitalMasterLedger();
                const normClickId = String(sigId).replace(/^aid_(?:ai_charts|ai_digital|candle_chart_basic)_/i, '').replace(/^(?:AIC_|AID_|CCB_)/, '');
                const lockedRecord = ledger.find(it =>
                    it &&
                    (String(it.id || '').replace(/^(?:AIC_|AID_|CCB_)/, '') === normClickId ||
                     String(it.sigId || '').replace(/^(?:AIC_|AID_|CCB_)/, '') === normClickId ||
                     (getScriptCodeForChart(it.scriptCode || it.symbol) === scriptCode && Math.abs((Number(it.signalTimeSec) || 0) - signalTimeSec) <= 90))
                ) || null;
                openAidChartFullscreenForScript(scriptCode, { source, interval, sigId, signalTimeSec, optStrike, lockedRecord });
            });
        });

        if (staleOcScripts.size > 0) {
            refreshVisibleAidListLivePrices(Array.from(staleOcScripts));
        }
    }
    window.renderAiDigitalListTable = renderAiDigitalListTable;

    async function refreshVisibleAidListLivePrices(explicitSyms = null) {
        if (aidLiveLtpRefreshInFlight) return;
        const tbody = document.getElementById('aid-list-tbody');
        if (!tbody) return;
        const rows = Array.from(tbody.querySelectorAll('tr[data-aid-sym]'));
        if (rows.length === 0) return;

        const syms = Array.isArray(explicitSyms) && explicitSyms.length > 0
            ? explicitSyms
            : Array.from(new Set(rows.map(r => r.getAttribute('data-aid-sym')).filter(Boolean)));
        if (syms.length === 0) return;

        aidLiveLtpRefreshInFlight = true;
        try {
            const batchSize = 6;
            const bust = Date.now();
            for (let i = 0; i < syms.length; i += batchSize) {
                const batch = syms.slice(i, i + batchSize);
                await Promise.allSettled(batch.map(async (code) => {
                    try {
                        const data = await fetchMonthlyOptionChain(code, '', bust);
                        if (data && Array.isArray(data.rows) && data.rows.length > 0) {
                            storeAidLiveOcCache(code, data);
                            if (Number.isFinite(Number(data.spotPrice)) && Number(data.spotPrice) > 0) {
                                aidLiveSpotCache.set(code, Number(data.spotPrice));
                            }
                            window.RfAiDigital?.primeOptionChainCache?.(code, data);
                            window.RfAiCharts?.primeOptionChainCache?.(code, data);
                            window.RfCandleBasic?.primeOptionChainCache?.(code, data);
                            // Stream-update matching rows immediately without waiting for other symbols
                            applyLiveOcPricesToAidListRows(code);
                        }
                    } catch (_) {}
                }));
            }
        } finally {
            aidLiveLtpRefreshInFlight = false;
        }
    }
    window.refreshVisibleAidListLivePrices = refreshVisibleAidListLivePrices;

    // Fast Live Option Chain LTP ticker for AI DIGITAL LIST while tab is open (refreshes every 2.5s in place)
    setInterval(() => {
        if (document.visibilityState === 'hidden') return;
        const listPane = document.getElementById('ai-digital-list-tab-content');
        if (!listPane || listPane.classList.contains('hidden')) return;
        if (sessionStorage.getItem('isLoggedIn') !== 'true') return;
        refreshVisibleAidListLivePrices();
    }, 2500);

    // Global ALT+SHIFT shortcut -> jump directly to AI DIGITAL LIST (keeping fullscreen chart tabs open)
    window.addEventListener('keydown', (e) => {
        if (e.repeat || e.ctrlKey || e.metaKey) return;
        const isAltShift = (e.key === 'Shift' && e.altKey) || (e.key === 'Alt' && e.shiftKey);
        if (!isAltShift) return;
        e.preventDefault();
        switchDirectlyToAiDigitalList();
    });

    // Auto-expire 24h highlight background without requiring a manual page reload
    setInterval(() => {
        const listPane = document.getElementById('ai-digital-list-tab-content');
        if (!listPane || listPane.classList.contains('hidden')) return;
        const nowMs = Date.now();
        document.querySelectorAll('#aid-list-tbody tr.aid-row-new[data-aid-ts]').forEach(tr => {
            const ts = Number(tr.getAttribute('data-aid-ts'));
            if (Number.isFinite(ts) && ts > 0 && (nowMs - ts) >= 24 * 60 * 60 * 1000) {
                tr.classList.remove('aid-row-new');
                tr.querySelector('.aid-new-dot')?.remove();
            }
        });
    }, 60000);

    // Background live watcher & immediate startup scan across AI DIGITAL, AI CHARTS & Candle Chart Basic
    function startBackgroundNotifLedgerScan() {
        try {
            if (sessionStorage.getItem('isLoggedIn') !== 'true') return;
            if (!aidScanState.indices.inFlight && !aidScanState.indices.baselineDone) {
                scanAiDigitalScriptsForLedger('indices', true, { silent: true });
            }
            setTimeout(() => {
                try {
                    if (sessionStorage.getItem('isLoggedIn') !== 'true') return;
                    if (!aidScanState.stocks.inFlight && !aidScanState.stocks.baselineDone) {
                        scanAiDigitalScriptsForLedger('stocks', true, { silent: true });
                    }
                } catch (_) {}
            }, 200);
        } catch (_) {}
    }
    window.startBackgroundNotifLedgerScan = startBackgroundNotifLedgerScan;

    setInterval(() => {
        try {
            if (document.visibilityState === 'hidden') return;
            if (sessionStorage.getItem('isLoggedIn') !== 'true') return;
            const api = aidLedgerApi();
            const nowMs = Date.now();
            const nowSec = Math.floor(nowMs / 1000);
            if (!aidScanState.indices.baselineDone && !aidScanState.indices.inFlight) {
                scanAiDigitalScriptsForLedger('indices', true, { silent: true });
            } else if ((nowMs - (aidScanState.indices.lastCompletedAt || 0)) >= 20000 && api && typeof api.isWithinLedgerSessionWindow === 'function' && api.isWithinLedgerSessionWindow(nowSec, 'NIFTY', 'ai_charts', '5m')) {
                scanAiDigitalScriptsForLedger('indices', true, { silent: !aidScanState.indices.baselineDone });
            }
            if (!aidScanState.stocks.baselineDone && !aidScanState.stocks.inFlight) {
                scanAiDigitalScriptsForLedger('stocks', true, { silent: true });
            } else if ((nowMs - (aidScanState.stocks.lastCompletedAt || 0)) >= 60000 && api && typeof api.isWithinLedgerSessionWindow === 'function' && api.isWithinLedgerSessionWindow(nowSec, 'RELIANCE', 'ai_charts', '5m')) {
                scanAiDigitalScriptsForLedger('stocks', true, { silent: !aidScanState.stocks.baselineDone });
            }
        } catch (_) {}
    }, 5000);

    document.addEventListener('DOMContentLoaded', () => {
        renderAiDigitalListTable();
        ['tab-candle-chart', 'tab-ai-charts', 'tab-ai-digital', 'tab-ai-digital-list'].forEach(id => {
            document.getElementById(id)?.addEventListener('click', () => {
                requestAidNotificationPermissionOnce();
            });
        });
        document.querySelectorAll('.aid-list-tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                requestAidNotificationPermissionOnce();
                document.querySelectorAll('.aid-list-tab-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                activeAidCategory = btn.dataset.aidCat === 'stocks' ? 'stocks' : 'indices';
                renderAiDigitalListTable();
            });
        });
        document.querySelectorAll('.aid-src-filter-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('.aid-src-filter-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                const val = String(btn.dataset.aidSrc || 'all');
                activeAidSourceFilter = (val === 'ai_digital' || val === 'ai_charts' || val === 'candle_chart_basic') ? val : 'all';
                renderAiDigitalListTable({ skipAutoScan: true, skipPaneSync: true });
            });
        });
        document.getElementById('aid-list-refresh-btn')?.addEventListener('click', () => {
            requestAidNotificationPermissionOnce();
            scanAiDigitalScriptsForLedger(activeAidCategory, true, { silent: false });
        });
        document.getElementById('aid-list-clear-btn')?.addEventListener('click', () => {
            aidInMemoryLedger = [];
            localStorage.removeItem(AID_LIST_STORAGE_KEY);
            localStorage.removeItem(AID_LIST_LEGACY_KEY);
            aidLedgerResetEpoch += 1;
            aidScanState.indices.lastCompletedAt = 0;
            aidScanState.indices.baselineDone = false;
            aidScanState.stocks.lastCompletedAt = 0;
            aidScanState.stocks.baselineDone = false;
            renderAiDigitalListTable({ skipAutoScan: true, skipPaneSync: true });
        });
        window.addEventListener('storage', (e) => {
            if (e.key === AID_LIST_STORAGE_KEY) {
                aidInMemoryLedger = null;
                renderAiDigitalListTable({ skipAutoScan: true, skipPaneSync: true });
            }
        });
    });

    window.RfAiCharts = createAiWorkspace({
        idPrefix: 'aic',
        tabContentId: 'ai-charts-tab-content',
        bodyFsClass: 'aic-grid-fullscreen',
        mode: 'standard'
    });
    window.RfAiDigital = createAiWorkspace({
        idPrefix: 'aid',
        tabContentId: 'ai-digital-tab-content',
        bodyFsClass: 'aid-grid-fullscreen',
        mode: 'digital'
    });
    window.RfCandleBasic = createAiWorkspace({
        idPrefix: 'ccb',
        tabContentId: 'candle-chart-tab-content',
        bodyFsClass: 'ccb-grid-fullscreen',
        mode: 'candle_basic',
        onActivePaneUpdated: (pane, analysis, meta) => {
            if (typeof window.__rfSyncCandleProPanelsFromPane === 'function') {
                window.__rfSyncCandleProPanelsFromPane(pane, analysis, meta);
            }
        }
    });
    window.initAiChartsTab = window.RfAiCharts.init;
    window.initAiDigitalTab = window.RfAiDigital.init;
    window.initCandleBasicWorkspace = window.RfCandleBasic.init;

    const NOTIFICATION_LOG_STORAGE_KEY = 'rf_notification_msg_log_v1';
    const CONTRACT_OVER_STORAGE_KEY = 'rf_notif_contract_over_v1';
    const PINNED_NOTIF_STORAGE_KEY = 'rf_notif_pinned_entries_v1';
    const LIFETIME_ACCURACY_STORAGE_KEY = 'rf_notification_lifetime_accuracy_v1';
    const NOTIFICATION_LOG_MAX_ROWS = 100;
    const CONTRACT_OVER_MAX_ROWS = 500;

    let notificationMsgLog = [];
    let contractOverMsgLog = [];
    let pinnedNotifMap = {};
    const pinnedKeysSet = new Set();
    let lifetimeAccuracyStore = (window.RfAiChartsEngine && typeof window.RfAiChartsEngine.createEmptyLifetimeAccuracyStore === 'function')
        ? window.RfAiChartsEngine.createEmptyLifetimeAccuracyStore()
        : { version: 1, archived: {}, signals: {} };

    window.__rfNotificationMap = new Map();
    window.__rfGetNotificationMsgLog = () => [...notificationMsgLog, ...contractOverMsgLog];
    window.__rfGetContractOverMsgLog = () => contractOverMsgLog;

    function getNotifPinKey(row) {
        const eng = window.RfAiChartsEngine;
        if (eng && typeof eng.buildLifetimeSignalKey === 'function') {
            return eng.buildLifetimeSignalKey(row, getModuleDisplayName(row || {}));
        }
        return String(row?.normId || row?.sigId || row?.id || '').trim();
    }

    function syncPinnedKeysSetFromMap() {
        pinnedKeysSet.clear();
        for (const [k, v] of Object.entries(pinnedNotifMap || {})) {
            if (!k || !v) continue;
            pinnedKeysSet.add(k);
            const r = v.row || v;
            const nid = String(r?.normId || r?.sigId || r?.id || '').trim();
            if (nid) pinnedKeysSet.add(nid);
        }
    }

    function savePinnedNotifMap() {
        try {
            localStorage.setItem(PINNED_NOTIF_STORAGE_KEY, JSON.stringify(pinnedNotifMap || {}));
        } catch (_) {}
    }

    function saveActiveAndContractOverLogs() {
        try {
            localStorage.setItem(NOTIFICATION_LOG_STORAGE_KEY, JSON.stringify(notificationMsgLog));
        } catch (_) {}
        try {
            localStorage.setItem(CONTRACT_OVER_STORAGE_KEY, JSON.stringify(contractOverMsgLog));
        } catch (_) {}
    }

    function isNotifEntryPinned(row) {
        const eng = window.RfAiChartsEngine;
        if (eng && typeof eng.isNotificationEntryPinned === 'function') {
            return eng.isNotificationEntryPinned(row, pinnedKeysSet);
        }
        return Boolean(row?.isPinned);
    }

    // Load persisted pinned map before loading active & Contract Over logs
    try {
        const rawPins = localStorage.getItem(PINNED_NOTIF_STORAGE_KEY);
        if (rawPins) {
            const parsedPins = JSON.parse(rawPins);
            if (parsedPins && typeof parsedPins === 'object' && !Array.isArray(parsedPins)) {
                pinnedNotifMap = parsedPins;
                syncPinnedKeysSetFromMap();
            }
        }
    } catch (_) {}

    function formatNotifStandardResult(rawVal, extra = {}) {
        const eng = window.RfAiChartsEngine;
        if (eng && typeof eng.formatStandardNotifResultBadge === 'function') {
            return eng.formatStandardNotifResultBadge(rawVal, extra);
        }
        const u = String(rawVal || '').toUpperCase().trim();
        if (u.includes('TGT 2') || u.includes('TARGET 2')) return 'Tgt 2 Hit';
        if (u.includes('TGT') || u.includes('TARGET')) return 'Tgt 1 Hit';
        if (u.includes('SL') || u.includes('STOP')) return 'SL Hit';
        return 'OPEN';
    }

    function formatNotifStandardTitle(resultBadge, contractDisplay, actionLabel, extraMeta = {}) {
        const eng = window.RfAiChartsEngine;
        let display = String(contractDisplay || '').trim();
        if (eng && typeof eng.isExpiryDateTodayIst === 'function' && eng.isExpiryDateTodayIst(display) && !/EXP\.?\s*TODAY/i.test(display)) {
            display = `${display} | Exp. Today`;
        }
        if (eng && typeof eng.formatStandardActionNotificationTitle === 'function') {
            return eng.formatStandardActionNotificationTitle(
                resultBadge && resultBadge !== 'OPEN' ? resultBadge : actionLabel,
                display,
                { actionLabel, ...extraMeta }
            );
        }
        const hitTitle = (eng && typeof eng.formatStandardHitNotificationTitle === 'function')
            ? eng.formatStandardHitNotificationTitle(resultBadge, display, extraMeta)
            : null;
        if (hitTitle) return hitTitle;
        return `${actionLabel}: ${display}`;
    }

    function saveLifetimeAccuracyStore() {
        try {
            localStorage.setItem(LIFETIME_ACCURACY_STORAGE_KEY, JSON.stringify(lifetimeAccuracyStore));
        } catch (_) {}
    }

    function recordEntriesInLifetimeAccuracy(entries) {
        const eng = window.RfAiChartsEngine;
        if (!eng || typeof eng.recordSignalsInLifetimeAccuracyStore !== 'function') return false;
        const res = eng.recordSignalsInLifetimeAccuracyStore(lifetimeAccuracyStore, entries);
        lifetimeAccuracyStore = res.store;
        if (res.mutated) {
            saveLifetimeAccuracyStore();
        }
        return res.mutated;
    }

    function pruneDuplicateNotificationsAndMeter(extraRemovedSigKeys = []) {
        const eng = window.RfAiChartsEngine;
        if (!eng) return false;
        const combined = [...notificationMsgLog, ...contractOverMsgLog];
        let didDedupe = false;
        let removedSigKeys = Array.isArray(extraRemovedSigKeys) ? extraRemovedSigKeys.slice() : [];
        if (typeof eng.partitionNotificationEntriesByContractStatus === 'function' && combined.length > 0) {
            const part = eng.partitionNotificationEntriesByContractStatus(notificationMsgLog, contractOverMsgLog, pinnedKeysSet, {
                maxEntryDiff: 50,
                maxActiveRows: NOTIFICATION_LOG_MAX_ROWS,
                maxArchiveRows: CONTRACT_OVER_MAX_ROWS
            });
            if (part.active.length !== notificationMsgLog.length || part.contractOver.length !== contractOverMsgLog.length || part.mutated) {
                notificationMsgLog = part.active;
                contractOverMsgLog = part.contractOver;
                didDedupe = true;
            }
            if (Array.isArray(part.removedSigKeys) && part.removedSigKeys.length > 0) {
                removedSigKeys = removedSigKeys.concat(part.removedSigKeys);
            }
        } else if (typeof eng.deduplicateNotificationEntries === 'function' && notificationMsgLog.length > 0) {
            const res = eng.deduplicateNotificationEntries(notificationMsgLog, { maxEntryDiff: 50, pinnedKeys: pinnedKeysSet });
            if (res.mutated) {
                notificationMsgLog = res.kept;
                didDedupe = true;
            }
            if (Array.isArray(res.removedSigKeys) && res.removedSigKeys.length > 0) {
                removedSigKeys = removedSigKeys.concat(res.removedSigKeys);
            }
        }
        let lifePruned = false;
        if (typeof eng.pruneLifetimeAccuracyDuplicates === 'function') {
            const allRows = [...notificationMsgLog, ...contractOverMsgLog];
            const pruneRes = eng.pruneLifetimeAccuracyDuplicates(lifetimeAccuracyStore, allRows, removedSigKeys, { maxEntryDiff: 50 });
            lifetimeAccuracyStore = pruneRes.store;
            lifePruned = Boolean(pruneRes.mutated);
        }
        if (didDedupe) {
            saveActiveAndContractOverLogs();
        }
        if (lifePruned) {
            saveLifetimeAccuracyStore();
        }
        return didDedupe || lifePruned;
    }

    function partitionAndPersistNotifications() {
        const eng = window.RfAiChartsEngine;
        // Re-inject any pinned snapshot missing from active/archive lists so pinned rows can never be lost
        const currentCombined = [...notificationMsgLog, ...contractOverMsgLog];
        for (const [pKey, pRec] of Object.entries(pinnedNotifMap || {})) {
            const pRow = pRec && (pRec.row || pRec);
            if (!pRow || typeof pRow !== 'object') continue;
            const exists = currentCombined.some(x => getNotifPinKey(x) === pKey || isSameNotificationEntry(x, pRow));
            if (!exists) {
                notificationMsgLog.unshift({
                    ...pRow,
                    isPinned: true,
                    pinnedAt: Number(pRec.pinnedAt || pRow.pinnedAt || Date.now())
                });
            }
        }

        let removedSigKeys = [];
        let allKept = [...notificationMsgLog, ...contractOverMsgLog];
        if (eng && typeof eng.partitionNotificationEntriesByContractStatus === 'function') {
            const res = eng.partitionNotificationEntriesByContractStatus(notificationMsgLog, contractOverMsgLog, pinnedKeysSet, {
                maxEntryDiff: 50,
                maxActiveRows: NOTIFICATION_LOG_MAX_ROWS,
                maxArchiveRows: CONTRACT_OVER_MAX_ROWS
            });
            notificationMsgLog = res.active;
            contractOverMsgLog = res.contractOver;
            removedSigKeys = res.removedSigKeys || [];
            allKept = res.allKept || [...notificationMsgLog, ...contractOverMsgLog];
        } else {
            const nextActive = [];
            const nextOver = [];
            for (const r of currentCombined) {
                if (!r) continue;
                const pinned = isNotifEntryPinned(r);
                const closed = formatNotifStandardResult(r.resultText || r.status || r.title, r) !== 'OPEN';
                if (pinned || !closed) nextActive.push({ ...r, isPinned: pinned });
                else nextOver.push({ ...r, isPinned: false });
            }
            notificationMsgLog = nextActive.slice(0, NOTIFICATION_LOG_MAX_ROWS);
            contractOverMsgLog = nextOver.slice(0, CONTRACT_OVER_MAX_ROWS);
        }

        // Refresh saved snapshots for currently pinned entries
        let pinsUpdated = false;
        for (const row of notificationMsgLog) {
            if (!row || !row.isPinned) continue;
            const k = getNotifPinKey(row);
            if (k) {
                pinnedKeysSet.add(k);
                pinnedNotifMap[k] = {
                    pinnedAt: Number(row.pinnedAt || pinnedNotifMap[k]?.pinnedAt || Date.now()),
                    row: { ...row, isPinned: true }
                };
                pinsUpdated = true;
            }
        }
        if (pinsUpdated) {
            syncPinnedKeysSetFromMap();
            savePinnedNotifMap();
        }

        if (eng && typeof eng.pruneLifetimeAccuracyDuplicates === 'function') {
            const pruneRes = eng.pruneLifetimeAccuracyDuplicates(lifetimeAccuracyStore, allKept, removedSigKeys, { maxEntryDiff: 50 });
            lifetimeAccuracyStore = pruneRes.store;
            if (pruneRes.mutated) saveLifetimeAccuracyStore();
        }
        if (allKept.length > 0) {
            recordEntriesInLifetimeAccuracy(allKept);
        }
        saveActiveAndContractOverLogs();
        return { active: notificationMsgLog, contractOver: contractOverMsgLog, allKept, removedSigKeys };
    }

    try {
        const rawLife = localStorage.getItem(LIFETIME_ACCURACY_STORAGE_KEY);
        if (rawLife) {
            const parsedLife = JSON.parse(rawLife);
            if (parsedLife && typeof parsedLife === 'object') {
                const eng = window.RfAiChartsEngine;
                lifetimeAccuracyStore = (eng && typeof eng.recordSignalsInLifetimeAccuracyStore === 'function')
                    ? eng.recordSignalsInLifetimeAccuracyStore(parsedLife, []).store
                    : parsedLife;
            }
        }
    } catch (_) {}

    function getModuleDisplayName(item) {
        if (item.moduleName) {
            const m = String(item.moduleName);
            if (m === 'Candle Chart Basic' || m === 'AI CHARTS' || m === 'AI DIGITAL' || m === 'All-in-One Terminal') {
                return m;
            }
        }
        const src = String(item.source || item.module || item.tabId || '').toLowerCase();
        if (src.includes('candle') || src.includes('ccb') || src.includes('basic')) return 'Candle Chart Basic';
        if (src.includes('charts') || src.includes('aic')) return 'AI CHARTS';
        if (src.includes('digital') || src.includes('aid')) return 'AI DIGITAL';
        if (src.includes('mcx') || src.includes('index') || src.includes('nse') || src.includes('aio') || src.includes('all') || src.includes('terminal')) return 'All-in-One Terminal';
        return 'All-in-One Terminal';
    }

    function normalizeNotifSigId(rawId) {
        return String(rawId || '')
            .trim()
            .replace(/^aid_(?:ai_charts|ai_digital|candle_chart_basic)_/i, '')
            .replace(/^(?:AIC_|AID_|CCB_)/i, '')
            .trim();
    }

    function isValidPriceVal(val) {
        if (val === null || val === undefined) return false;
        const s = String(val).trim();
        if (!s || s === '--' || s === '₹--' || s === 'NaN' || s === 'undefined') return false;
        const n = parseExternalLedgerNum(s);
        return Number.isFinite(n) && n > 0;
    }

    function formatNotifRupee(val, dec = 2) {
        if (!isValidPriceVal(val)) return '--';
        const n = parseExternalLedgerNum(val);
        if (!Number.isFinite(n) || n <= 0) return String(val);
        const api = aidLedgerApi();
        const d = Number.isFinite(Number(dec)) ? Number(dec) : 2;
        return `₹${api?.formatLedgerNumber ? api.formatLedgerNumber(n, d) : fmtNum(n, d)}`;
    }

    function formatNotifEntryRupee(val, dec = 2) {
        if (!isValidPriceVal(val)) return '--';
        const n = parseExternalLedgerNum(val);
        if (!Number.isFinite(n) || n <= 0) return String(val);
        const d = Number.isFinite(Number(dec)) ? Number(dec) : 2;
        return `₹${fmtEntry010(n, d)}`;
    }

    function formatNotifSlRupee(val) {
        if (!isValidPriceVal(val)) return '--';
        const n = parseExternalLedgerNum(val);
        if (!Number.isFinite(n) || n <= 0) return String(val);
        return `₹${fmtSlInt(n)}`;
    }

    function parsePricesFromNotifBody(bodyStr) {
        const b = String(bodyStr || '');
        const extract = (re) => {
            const m = b.match(re);
            if (!m || !m[1]) return NaN;
            const n = parseExternalLedgerNum(m[1]);
            return Number.isFinite(n) && n > 0 ? n : NaN;
        };
        return {
            entry: extract(/Entry\s*₹?\s*([0-9,]+(?:\.[0-9]+)?)/i),
            tgt1: extract(/Tgt\s*1?\s*₹?\s*([0-9,]+(?:\.[0-9]+)?)/i),
            tgt2: extract(/Tgt\s*2\s*₹?\s*([0-9,]+(?:\.[0-9]+)?)/i),
            sl1: extract(/SL\s*1?\s*₹?\s*([0-9,]+(?:\.[0-9]+)?)/i),
            sl2: extract(/SL\s*2\s*₹?\s*([0-9,]+(?:\.[0-9]+)?)/i),
            liveLtp: extract(/LTP\s*₹?\s*([0-9,]+(?:\.[0-9]+)?)/i)
        };
    }

    function findLiveHydrationRecord(moduleName, normId, scriptCode, direction, sec) {
        if (moduleName === 'All-in-One Terminal') {
            const list = window.RahulAllInOneTerminal?.getMasterSignals?.();
            if (Array.isArray(list) && list.length > 0) {
                if (normId) {
                    const byId = list.find(s => normalizeNotifSigId(s?.id) === normId);
                    if (byId) return byId;
                }
                const bySym = list.find(s =>
                    getScriptCodeForChart(s?.symbolCode || s?.scriptName) === scriptCode &&
                    (!sec || Math.abs((Number(s?.candleTime) || 0) - sec) <= 600)
                );
                if (bySym) return bySym;
            }
            return null;
        }
        const ledger = getAiDigitalMasterLedger();
        if (!Array.isArray(ledger) || ledger.length === 0) return null;
        const targetSrc = moduleName === 'Candle Chart Basic' ? 'candle_chart_basic' : (moduleName === 'AI CHARTS' ? 'ai_charts' : 'ai_digital');
        if (normId) {
            const byId = ledger.find(r =>
                r &&
                (normalizeNotifSigId(r.sigId) === normId || normalizeNotifSigId(r.id) === normId) &&
                (!r.source || normalizeChartTabSource(r.source) === targetSrc)
            );
            if (byId) return byId;
        }
        return ledger.find(r =>
            r &&
            normalizeChartTabSource(r.source) === targetSrc &&
            getScriptCodeForChart(r.scriptCode || r.symbol) === scriptCode &&
            (!direction || !r.direction || String(r.direction).toUpperCase() === String(direction).toUpperCase()) &&
            (!sec || Math.abs((Number(r.signalTimeSec) || 0) - sec) <= 600)
        ) || null;
    }

    function normalizeNotificationEntry(rawData, existingMatch = null) {
        const moduleName = getModuleDisplayName(rawData);
        const rawSymInput = rawData.symbolCode || rawData.symbol || rawData.scriptName || rawData.contractLabel || existingMatch?.symbolCode || existingMatch?.symbol || 'NIFTY';
        const scriptCode = getScriptCodeForChart(rawSymInput) || 'NIFTY';
        const displaySym = getStandardDisplaySymbol(scriptCode) || scriptCode;
        const rawId = String(rawData.rawSigId || rawData.sigId || rawData.signalId || rawData.id || existingMatch?.sigId || existingMatch?.id || '').trim();
        const normId = normalizeNotifSigId(rawId);

        const secRaw = Number(rawData.signalTimeSec || rawData.candleTime || (rawData.timestampMs ? rawData.timestampMs / 1000 : 0) || rawData.time || 0);
        const sec = secRaw > 1e8 ? Math.round(secRaw) : (Number(existingMatch?.signalTimeSec) > 1e8 ? Math.round(Number(existingMatch.signalTimeSec)) : Math.floor(Date.now() / 1000));
        const d = new Date(sec * 1000);
        const dateStr = String(rawData.dateStr || existingMatch?.dateStr || d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })).trim();
        const engTime = window.RfAiChartsEngine;
        const timeStr = (engTime && typeof engTime.formatUniformNotificationTime === 'function')
            ? engTime.formatUniformNotificationTime({ signalTimeSec: sec, timeStr: rawData.timeStr || existingMatch?.timeStr || '' }).clockText
            : String(rawData.timeStr || existingMatch?.timeStr || d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toUpperCase()).replace(/\bIST\b/gi, '').trim();

        const dirProbe = `${rawData.optType || ''} ${rawData.actionLabel || ''} ${rawData.direction || ''} ${rawData.title || ''} ${rawData.contractLabel || ''} ${rawData.scriptName || ''}`.toUpperCase();
        const optType = (rawData.optType === 'CE' || rawData.optType === 'PE')
            ? rawData.optType
            : (/\b(PE|PUT|SELL)\b/.test(dirProbe) ? 'PE' : (/\b(CE|CALL|BUY)\b/.test(dirProbe) ? 'CE' : (existingMatch?.optType || 'CE')));
        const direction = optType === 'PE' ? 'SELL' : 'BUY';
        const actionLabel = optType === 'PE' ? 'BUY PUT (PE)' : 'BUY CALL (CE)';

        const hydrated = findLiveHydrationRecord(moduleName, normId, scriptCode, direction, sec);
        const bodyParsed = parsePricesFromNotifBody(rawData.body || existingMatch?.body || '');

        const pickVal = (...vals) => {
            for (const v of vals) {
                if (isValidPriceVal(v)) return v;
            }
            return '';
        };

        const dec = Number.isFinite(Number(rawData.optDecimals ?? rawData.decimals))
            ? Number(rawData.optDecimals ?? rawData.decimals)
            : (Number.isFinite(Number(hydrated?.optDecimals ?? hydrated?.decimals)) ? Number(hydrated.optDecimals ?? hydrated.decimals) : 2);

        const entryRaw = pickVal(rawData.entry, rawData.optEntry, bodyParsed.entry, hydrated?.entry, existingMatch?.entry);
        const tgt1Raw = pickVal(rawData.tgt1, rawData.target1, rawData.optTgt1, rawData.target, bodyParsed.tgt1, hydrated?.tgt1, existingMatch?.tgt1);
        const tgt2Raw = pickVal(rawData.tgt2, rawData.target2, rawData.optTgt2, bodyParsed.tgt2, hydrated?.tgt2, existingMatch?.tgt2, tgt1Raw);
        const sl1Raw = pickVal(rawData.sl1, rawData.optSl1, rawData.sl, bodyParsed.sl1, hydrated?.sl1, existingMatch?.sl1);
        const sl2Raw = pickVal(rawData.sl2, rawData.optSl2, bodyParsed.sl2, hydrated?.sl2, existingMatch?.sl2, sl1Raw);
        const rawLtpNum = parseExternalLedgerNum(rawData.liveLtp);
        const extLtpNum = parseExternalLedgerNum(existingMatch?.liveLtp);
        const entryNum = parseExternalLedgerNum(entryRaw);
        const keepExistingMovedLtp = Boolean(
            Number.isFinite(extLtpNum) &&
            extLtpNum > 0 &&
            Number.isFinite(entryNum) &&
            Math.abs(extLtpNum - entryNum) > 0.001 &&
            (!Number.isFinite(rawLtpNum) || Math.abs(rawLtpNum - entryNum) <= 0.001)
        );
        const ltpRaw = keepExistingMovedLtp
            ? existingMatch.liveLtp
            : pickVal(rawData.liveLtp, bodyParsed.liveLtp, hydrated?.liveLtp, existingMatch?.liveLtp, entryRaw);

        const entry = formatNotifEntryRupee(entryRaw, dec);
        const tgt1 = formatNotifRupee(tgt1Raw, dec);
        const tgt2 = formatNotifRupee(tgt2Raw, dec);
        const sl1 = formatNotifSlRupee(sl1Raw);
        const sl2 = sl1;
        const liveLtp = formatNotifRupee(ltpRaw, dec);

        const statusPriority = (txt) => {
            const badge = formatNotifStandardResult(txt);
            if (badge === 'Tgt 2 Hit') return 5;
            if (badge === 'Tgt 1 Hit') return 4;
            if (badge === 'SL Hit' || badge === 'SL 2 Hit' || badge === 'SL 1 Hit') return 2;
            return 1;
        };

        const titleUpper = String(rawData.title || '').toUpperCase();
        const inferredFromTitle = formatNotifStandardResult(titleUpper);

        const statusCandidates = [
            rawData.resultText,
            rawData.status,
            inferredFromTitle !== 'OPEN' ? inferredFromTitle : '',
            hydrated?.resultText,
            hydrated?.status,
            existingMatch?.resultText,
            existingMatch?.status
        ].map(v => String(v || '').trim()).filter(Boolean);

        let bestStatus = statusCandidates[0] || 'OPEN';
        let bestPrio = statusPriority(bestStatus);
        for (const cand of statusCandidates) {
            const p = statusPriority(cand);
            if (p > bestPrio) {
                bestStatus = cand;
                bestPrio = p;
            }
        }
        const resultText = formatNotifStandardResult(bestStatus, {
            tgt2Hit: Boolean(rawData.tgt2Hit || hydrated?.tgt2Hit || existingMatch?.tgt2Hit),
            targetHitLevel: Math.max(Number(rawData.targetHitLevel) || 0, Number(hydrated?.targetHitLevel) || 0, Number(existingMatch?.targetHitLevel) || 0),
            sl2Hit: Boolean(rawData.sl2Hit || hydrated?.sl2Hit || existingMatch?.sl2Hit),
            slHitLevel: Math.max(Number(rawData.slHitLevel) || 0, Number(hydrated?.slHitLevel) || 0, Number(existingMatch?.slHitLevel) || 0)
        });

        const api = window.RfAiDigitalEngine;
        const hydratedClean = Boolean(
            hydrated &&
            isValidPriceVal(hydrated.entry) &&
            !(api && typeof api.isCorruptedCrossExpiryOptionRecord === 'function' && api.isCorruptedCrossExpiryOptionRecord(hydrated))
        );
        const existingCorrupt = Boolean(
            existingMatch &&
            api &&
            typeof api.isCorruptedCrossExpiryOptionRecord === 'function' &&
            api.isCorruptedCrossExpiryOptionRecord(existingMatch)
        );
        const rawCorrupt = Boolean(
            api &&
            typeof api.isCorruptedCrossExpiryOptionRecord === 'function' &&
            api.isCorruptedCrossExpiryOptionRecord({
                ...rawData,
                entry,
                tgt1,
                tgt2,
                liveLtp,
                optStrike: rawData.optStrike || hydrated?.optStrike || existingMatch?.optStrike,
                signalTimeSec: sec
            })
        );
        const useRepairedHydrated = Boolean(hydratedClean && (existingCorrupt || rawCorrupt));

        // Lock original snapshot values when updating an existing notification entry (only Live LTP & Result change),
        // unless the cached snapshot was corrupted by a cross-expiry 0-DTE price and a valid hydrated record exists.
        const lockedEntry = useRepairedHydrated ? formatNotifEntryRupee(hydrated.entry, dec) : (existingMatch && isValidPriceVal(existingMatch.entry) ? formatNotifEntryRupee(existingMatch.entry, dec) : entry);
        const lockedTgt1 = useRepairedHydrated ? formatNotifRupee(hydrated.tgt1, dec) : (existingMatch && isValidPriceVal(existingMatch.tgt1) ? existingMatch.tgt1 : tgt1);
        const lockedTgt2 = useRepairedHydrated ? formatNotifRupee(hydrated.tgt2 || hydrated.tgt1, dec) : (existingMatch && isValidPriceVal(existingMatch.tgt2) ? existingMatch.tgt2 : tgt2);
        const lockedSl1 = useRepairedHydrated ? formatNotifSlRupee(hydrated.sl1) : (existingMatch && isValidPriceVal(existingMatch.sl1) ? formatNotifSlRupee(existingMatch.sl1) : sl1);
        const lockedSl2 = lockedSl1;

        const defaultExpMeta = (api && typeof api.resolveLedgerNearestExpiryMeta === 'function')
            ? api.resolveLedgerNearestExpiryMeta(displaySym, null, rawData, sec * 1000, { strictNearest: true })
            : { expiry: '', expiryTag: '' };
        const expiryTag = String(defaultExpMeta.expiryTag || rawData.expiryTag || rawData.expiryToken || hydrated?.expiryTag || hydrated?.expiryToken || existingMatch?.expiryTag || '').trim();
        const rawContract = String(rawData.contractLabel || rawData.scriptName || hydrated?.contractLabel || hydrated?.scriptName || existingMatch?.contractLabel || existingMatch?.scriptName || '').trim();
        const resolvedStrike = Number(rawData.optStrike || hydrated?.optStrike || existingMatch?.optStrike) || (api?.parseContractStrikeAndType?.(rawContract, direction)?.strike || 0);
        const contractDisplay = (api && typeof api.formatStandardLedgerScriptName === 'function')
            ? api.formatStandardLedgerScriptName({
                symbol: displaySym,
                scriptCode,
                expiryTag,
                optStrike: resolvedStrike,
                optType,
                direction,
                contractLabel: rawContract
            }, expiryTag)
            : (rawContract || `${displaySym.replace(/\s+/g, '')}${expiryTag ? ' ' + expiryTag : ''}${resolvedStrike ? ' ' + Math.round(resolvedStrike) : ''} ${optType}`);

        const parseChanceNum = (val) => {
            const n = Number(val);
            return Number.isFinite(n) && n >= 1 && n <= 99 ? Math.round(n) : null;
        };
        const bodyChanceMatch = String(rawData.body || existingMatch?.body || '').match(/\bAI\s*(\d{1,2})\s*%/i);
        let possPct = parseChanceNum(existingMatch?.possibilityPct)
            ?? parseChanceNum(rawData.possibilityPct)
            ?? parseChanceNum(hydrated?.possibilityPct)
            ?? (bodyChanceMatch ? parseChanceNum(bodyChanceMatch[1]) : null);
        if (possPct === null) {
            const eN = parseExternalLedgerNum(lockedEntry);
            const tN = parseExternalLedgerNum(lockedTgt1);
            const sN = parseExternalLedgerNum(lockedSl1);
            if (Number.isFinite(eN) && eN > 0 && Number.isFinite(tN) && tN > eN && Number.isFinite(sN) && sN > 0 && sN < eN) {
                const rr = (tN - eN) / Math.max(0.01, eN - sN);
                possPct = Math.max(62, Math.min(86, Math.round(68 + Math.min(2.5, rr) * 5.5)));
            }
        }

        const resolvedLotSize = (() => {
            const rawL = Number(rawData.lotSize || hydrated?.lotSize || existingMatch?.lotSize || 0);
            if (Number.isFinite(rawL) && rawL > 0) return Math.round(rawL);
            const lotM = String(contractDisplay || rawContract || '').match(/LOT\s*=\s*(\d+)/i);
            if (lotM && Number(lotM[1]) > 0) return Number(lotM[1]);
            const engLot = window.RfAiChartsEngine?.resolveOptionLotSize?.(scriptCode);
            return Number.isFinite(Number(engLot)) && Number(engLot) > 0 ? Math.round(Number(engLot)) : 0;
        })();

        const preLiveLtpNum = parseExternalLedgerNum(liveLtp);
        const liveEval = (Number.isFinite(preLiveLtpNum) && preLiveLtpNum > 0 && engTime && typeof engTime.evaluateNotifOutcomeFromLivePrice === 'function')
            ? engTime.evaluateNotifOutcomeFromLivePrice({
                ...rawData,
                entry: lockedEntry,
                tgt1: lockedTgt1,
                tgt2: lockedTgt2,
                sl1: lockedSl1,
                sl2: lockedSl2,
                optType,
                optStrike: resolvedStrike,
                contractLabel: contractDisplay,
                status: resultText,
                resultText
            }, preLiveLtpNum, { isCorrupted: Boolean(rawCorrupt || existingCorrupt) })
            : null;
        const effectiveResultText = (liveEval && liveEval.upgraded && liveEval.badge) ? liveEval.badge : resultText;
        const effTgt2Hit = effectiveResultText === 'Tgt 2 Hit' || Boolean(rawData.tgt2Hit || hydrated?.tgt2Hit || existingMatch?.tgt2Hit);
        const effTargetHitLevel = effTgt2Hit ? 2 : (effectiveResultText === 'Tgt 1 Hit' ? 1 : Math.max(Number(rawData.targetHitLevel) || 0, Number(hydrated?.targetHitLevel) || 0, Number(existingMatch?.targetHitLevel) || 0));
        const effSlHitLevel = effectiveResultText.startsWith('SL') ? 1 : Math.max(Number(rawData.slHitLevel) || 0, Number(hydrated?.slHitLevel) || 0, Number(existingMatch?.slHitLevel) || 0);

        const notifTitle = formatNotifStandardTitle(effectiveResultText, contractDisplay, actionLabel, {
            moduleName,
            source: rawData.source || existingMatch?.source || '',
            lotSize: resolvedLotSize,
            expiryTag,
            symbolCode: scriptCode
        });

        const builtBodyParts = [
            lockedEntry !== '--' ? `Entry ${lockedEntry}` : '',
            lockedTgt1 !== '--' ? `Tgt1 ${lockedTgt1}` : '',
            lockedTgt2 !== '--' && lockedTgt2 !== lockedTgt1 ? `Tgt2 ${lockedTgt2}` : '',
            lockedSl1 !== '--' ? `SL ${lockedSl1}` : '',
            possPct ? `AI ${possPct}%` : '',
            effectiveResultText ? `Result: ${effectiveResultText}` : ''
        ].filter(Boolean);
        const notifBody = builtBodyParts.length > 0 ? builtBodyParts.join(' · ') : String(rawData.body || existingMatch?.body || '').trim();

        const aioModCandidate = String(rawData.aioModule || rawData.module || hydrated?.module || existingMatch?.aioModule || '').toUpperCase().trim();
        const aioModule = ['MCX', 'INDEX', 'NSE'].includes(aioModCandidate)
            ? aioModCandidate
            : (['GOLD', 'GOLDM', 'SILVER', 'SILVERM'].includes(scriptCode)
                ? 'MCX'
                : (['NIFTY', 'BANKNIFTY', 'SENSEX', 'FINNIFTY', 'MIDCPNIFTY'].includes(scriptCode) ? 'INDEX' : 'NSE'));

        const prevResultUp = String(existingMatch?.resultText || existingMatch?.status || '').toUpperCase().trim();
        const isStatusUpgrade = Boolean(
            (existingMatch && statusPriority(effectiveResultText) > statusPriority(prevResultUp)) ||
            (liveEval && liveEval.upgraded)
        );
        const incomingNotifTs = Number(rawData.dispatchedAtMs || rawData.lastNotifiedAt || rawData.sentAt || 0);
        const baseNotifTs = Number(existingMatch?.lastNotifiedAt || existingMatch?.loggedAt || (sec * 1000) || Date.now());
        const lastNotifiedAt = isStatusUpgrade
            ? Math.max(Date.now(), incomingNotifTs || 0)
            : (existingMatch ? Math.max(baseNotifTs, incomingNotifTs || 0) : (incomingNotifTs > 1e11 ? incomingNotifTs : Math.max(sec * 1000, Date.now())));

        return {
            ...(existingMatch || {}),
            ...rawData,
            id: rawId || `notif_${moduleName}_${scriptCode}_${sec}`,
            sigId: rawId || normId || '',
            normId,
            source: rawData.source || existingMatch?.source || (moduleName === 'Candle Chart Basic' ? 'candle_chart_basic' : (moduleName === 'AI CHARTS' ? 'ai_charts' : (moduleName === 'AI DIGITAL' ? 'ai_digital' : aioModule))),
            aioModule,
            module: moduleName === 'All-in-One Terminal' ? aioModule : (rawData.module || moduleName),
            moduleName,
            tabId: rawData.tabId || existingMatch?.tabId || (moduleName === 'All-in-One Terminal' ? aioModule.toLowerCase() : 'ai-digital-list'),
            symbol: displaySym,
            symbolCode: scriptCode,
            scriptName: contractDisplay,
            contractLabel: contractDisplay,
            expiryTag,
            optType,
            optStrike: resolvedStrike,
            optDecimals: dec,
            lotSize: resolvedLotSize,
            spotEntry: Number.isFinite(Number(rawData.spotEntry)) && Number(rawData.spotEntry) > 0
                ? Number(rawData.spotEntry)
                : (Number.isFinite(Number(hydrated?.spotEntry)) && Number(hydrated.spotEntry) > 0
                    ? Number(hydrated.spotEntry)
                    : (Number.isFinite(Number(existingMatch?.spotEntry)) && Number(existingMatch.spotEntry) > 0 ? Number(existingMatch.spotEntry) : undefined)),
            interval: String(rawData.interval || hydrated?.interval || existingMatch?.interval || '5m').toLowerCase(),
            signalTimeSec: Number(existingMatch?.signalTimeSec) > 1e8 ? Number(existingMatch.signalTimeSec) : sec,
            dateStr: existingMatch?.dateStr || dateStr,
            timeStr,
            direction,
            actionLabel,
            entry: lockedEntry,
            liveLtp,
            tgt1: lockedTgt1,
            tgt2: lockedTgt2,
            sl1: lockedSl1,
            sl2: lockedSl2,
            possibilityPct: possPct,
            tgt2Hit: effTgt2Hit,
            targetHitLevel: effTargetHitLevel,
            slHitLevel: effSlHitLevel,
            outcomeTimeSec: effectiveResultText !== 'OPEN'
                ? (Number(rawData.outcomeTimeSec || hydrated?.outcomeTimeSec || existingMatch?.outcomeTimeSec) > 1e8
                    ? Number(rawData.outcomeTimeSec || hydrated?.outcomeTimeSec || existingMatch?.outcomeTimeSec)
                    : Math.floor(Date.now() / 1000))
                : 0,
            status: effectiveResultText,
            resultText: effectiveResultText,
            badgeClass: effectiveResultText.startsWith('Tgt') ? 'is-target' : (effectiveResultText.startsWith('SL') ? 'is-sl' : 'is-open'),
            title: notifTitle,
            body: notifBody,
            lastNotifiedAt,
            loggedAt: existingMatch?.loggedAt || Date.now()
        };
    }

    function isSameNotificationEntry(existing, candidate) {
        if (!existing || !candidate) return false;
        const modA = getModuleDisplayName(existing);
        const modB = getModuleDisplayName(candidate);
        if (modA !== modB) return false;

        const idA = normalizeNotifSigId(existing.rawSigId || existing.sigId || existing.signalId || existing.id);
        const idB = normalizeNotifSigId(candidate.rawSigId || candidate.sigId || candidate.signalId || candidate.id);
        if (idA && idB && idA === idB) return true;

        const codeA = getScriptCodeForChart(existing.symbolCode || existing.symbol || existing.scriptName);
        const codeB = getScriptCodeForChart(candidate.symbolCode || candidate.symbol || candidate.scriptName);
        if (!codeA || codeA !== codeB) return false;

        const dirA = String(existing.optType || existing.direction || '').toUpperCase();
        const dirB = String(candidate.optType || candidate.direction || '').toUpperCase();
        if (dirA && dirB && dirA !== dirB) return false;

        const secA = Number(existing.signalTimeSec || existing.candleTime || 0);
        const secB = Number(candidate.signalTimeSec || candidate.candleTime || 0);
        if (secA > 1e8 && secB > 1e8 && Math.abs(secA - secB) <= 90) return true;

        const dateA = String(existing.dateStr || '').trim().toUpperCase();
        const dateB = String(candidate.dateStr || '').trim().toUpperCase();
        const timeA = String(existing.timeStr || '').trim().slice(0, 5);
        const timeB = String(candidate.timeStr || '').trim().slice(0, 5);
        if (dateA && dateB && dateA === dateB && timeA && timeB && timeA === timeB) return true;

        return false;
    }

    // Load, deduplicate (exact + cluster <= ₹50 diff), preserve pinned entries, & partition closed entries into persistent Contract Over tab
    try {
        const loadNormalizedArray = (storageKey) => {
            const raw = localStorage.getItem(storageKey);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return [];
            const deduped = [];
            for (let i = parsed.length - 1; i >= 0; i--) {
                const row = parsed[i];
                if (!row || typeof row !== 'object') continue;
                const idx = deduped.findIndex(x => isSameNotificationEntry(x, row));
                const merged = normalizeNotificationEntry(row, idx >= 0 ? deduped[idx] : null);
                if (isNotifEntryPinned(merged)) {
                    merged.isPinned = true;
                    merged.pinnedAt = Number(merged.pinnedAt || row.pinnedAt || Date.now());
                }
                if (idx >= 0) deduped.splice(idx, 1);
                deduped.unshift(merged);
            }
            return deduped;
        };
        notificationMsgLog = loadNormalizedArray(NOTIFICATION_LOG_STORAGE_KEY);
        contractOverMsgLog = loadNormalizedArray(CONTRACT_OVER_STORAGE_KEY);
        partitionAndPersistNotifications();
    } catch (_) {}

    function sortNotificationMsgLogInPlace(targetList = null) {
        const eng = window.RfAiChartsEngine;
        const list = Array.isArray(targetList) ? targetList : notificationMsgLog;
        if (eng && typeof eng.compareNotificationEntries === 'function') {
            list.sort(eng.compareNotificationEntries);
            return;
        }
        list.sort((a, b) => {
            const pinA = Boolean(a?.isPinned);
            const pinB = Boolean(b?.isPinned);
            if (pinA !== pinB) return pinA ? -1 : 1;
            const isOpenA = formatNotifStandardResult(a?.resultText || a?.status || a?.title, a) === 'OPEN';
            const isOpenB = formatNotifStandardResult(b?.resultText || b?.status || b?.title, b) === 'OPEN';
            if (isOpenA !== isOpenB) return isOpenA ? -1 : 1;
            const ta = Number(a.signalTimeSec || a.candleTime || 0) * 1000 || Number(a.loggedAt || a.lastNotifiedAt || 0);
            const tb = Number(b.signalTimeSec || b.candleTime || 0) * 1000 || Number(b.loggedAt || b.lastNotifiedAt || 0);
            if (tb !== ta) return tb - ta;
            return String(b.id || '').localeCompare(String(a.id || ''));
        });
    }

    function upsertNotificationMsgLogBatch(rawList) {
        if (!Array.isArray(rawList) || rawList.length === 0) return;
        const upsertedItems = [];
        let anyMaterialChange = false;
        for (const rawData of rawList) {
            if (!rawData || typeof rawData !== 'object') continue;
            if (String(rawData.type || '').toUpperCase() === 'RF_TEST_PUSH') continue;
            const probeCandidate = normalizeNotificationEntry(rawData, null);
            const activeMatch = notificationMsgLog.find(x => isSameNotificationEntry(x, probeCandidate));
            const archiveMatch = !activeMatch ? contractOverMsgLog.find(x => isSameNotificationEntry(x, probeCandidate)) : null;
            const existingMatch = activeMatch || archiveMatch || null;
            const entryItem = existingMatch ? normalizeNotificationEntry(rawData, existingMatch) : probeCandidate;
            if (isNotifEntryPinned(existingMatch || entryItem)) {
                entryItem.isPinned = true;
                entryItem.pinnedAt = Number(existingMatch?.pinnedAt || entryItem.pinnedAt || Date.now());
            } else {
                entryItem.isPinned = false;
            }
            if (!existingMatch) {
                anyMaterialChange = true;
            } else if (
                existingMatch.resultText !== entryItem.resultText ||
                existingMatch.status !== entryItem.status ||
                existingMatch.liveLtp !== entryItem.liveLtp ||
                existingMatch.entry !== entryItem.entry ||
                existingMatch.tgt1 !== entryItem.tgt1 ||
                existingMatch.sl1 !== entryItem.sl1 ||
                existingMatch.title !== entryItem.title ||
                Boolean(existingMatch.isPinned) !== Boolean(entryItem.isPinned) ||
                Number(existingMatch.lotSize || 0) !== Number(entryItem.lotSize || 0)
            ) {
                anyMaterialChange = true;
            }
            notificationMsgLog = notificationMsgLog.filter(x => !isSameNotificationEntry(x, entryItem));
            contractOverMsgLog = contractOverMsgLog.filter(x => !isSameNotificationEntry(x, entryItem));
            const isClosed = formatNotifStandardResult(entryItem.resultText || entryItem.status || entryItem.title, entryItem) !== 'OPEN';
            if (entryItem.isPinned || !isClosed) {
                notificationMsgLog.push(entryItem);
            } else {
                contractOverMsgLog.push(entryItem);
            }
            upsertedItems.push(entryItem);
        }
        if (upsertedItems.length === 0) return;

        const prevActiveLen = notificationMsgLog.length;
        const prevOverLen = contractOverMsgLog.length;
        const part = partitionAndPersistNotifications();
        if (part.active.length !== prevActiveLen || part.contractOver.length !== prevOverLen) {
            anyMaterialChange = true;
        }
        if (!anyMaterialChange) return;

        if (typeof window.renderNotificationMsgTable === 'function') {
            window.renderNotificationMsgTable({ skipTabSync: true });
        } else if (typeof window.renderNotificationAccuracyMeter === 'function') {
            window.renderNotificationAccuracyMeter();
        }
    }

    function appendNotificationMsgLog(rawData) {
        if (!rawData || typeof rawData !== 'object') return;
        upsertNotificationMsgLogBatch([rawData]);
    }
    window.appendNotificationMsgLog = appendNotificationMsgLog;

    function syncRepairedNotificationEntriesFromLedger(ledgerList = null) {
        const api = aidLedgerApi();
        if (!api || typeof api.isCorruptedCrossExpiryOptionRecord !== 'function' || !Array.isArray(notificationMsgLog) || notificationMsgLog.length === 0) {
            return;
        }
        const ledger = Array.isArray(ledgerList) ? ledgerList : getAiDigitalMasterLedger();
        if (!Array.isArray(ledger) || ledger.length === 0) return;

        let didHeal = false;
        for (let i = 0; i < notificationMsgLog.length; i++) {
            const it = notificationMsgLog[i];
            if (!it || !api.isCorruptedCrossExpiryOptionRecord(it)) continue;
            const mod = it.moduleName || getModuleDisplayName(it);
            const code = getScriptCodeForChart(it.symbolCode || it.symbol || it.scriptName);
            const sec = Number(it.signalTimeSec || it.candleTime || 0);
            const normId = normalizeNotifSigId(it.rawSigId || it.sigId || it.id);
            const hydrated = findLiveHydrationRecord(mod, normId, code, it.direction, sec);
            if (!hydrated || api.isCorruptedCrossExpiryOptionRecord(hydrated) || !isValidPriceVal(hydrated.entry)) {
                continue;
            }
            const dec = Number.isFinite(Number(hydrated.optDecimals)) ? Number(hydrated.optDecimals) : (Number(it.optDecimals) || 2);
            const stdResult = formatNotifStandardResult(hydrated.resultText || hydrated.status || it.resultText, hydrated);
            notificationMsgLog[i] = normalizeNotificationEntry({
                ...it,
                entry: hydrated.entry,
                tgt1: hydrated.tgt1,
                tgt2: hydrated.tgt2,
                sl1: hydrated.sl1,
                sl2: hydrated.sl2,
                liveLtp: hydrated.liveLtp,
                optStrike: hydrated.optStrike || it.optStrike,
                contractLabel: hydrated.contractLabel || it.contractLabel,
                expiry: hydrated.expiry || it.expiry,
                expiryTag: hydrated.expiryTag || it.expiryTag,
                status: stdResult,
                resultText: stdResult,
                optDecimals: dec
            }, null);
            didHeal = true;
        }
        if (didHeal) {
            recordEntriesInLifetimeAccuracy(notificationMsgLog);
            try {
                localStorage.setItem(NOTIFICATION_LOG_STORAGE_KEY, JSON.stringify(notificationMsgLog));
            } catch (_) {}
            if (typeof window.renderNotificationMsgTable === 'function') {
                window.renderNotificationMsgTable();
            }
        }
    }

    const repairedOutOfRangeKeys = new Set();
    window.__rfRepairOutOfRangeRecord = function repairOutOfRangeRecord(authRecord, plan, sig, symHint, source) {
        const api = aidLedgerApi();
        if (!api || !authRecord || !plan || !sig) return;
        const rKey = `${sig.id || ''}|${plan.optEntry}|${plan.contractLabel}|${sig.status || ''}`;
        if (repairedOutOfRangeKeys.has(rKey)) return;
        repairedOutOfRangeKeys.add(rKey);

        const pDec = Number.isFinite(Number(plan.optDecimals)) ? Number(plan.optDecimals) : 2;
        const fmtR = (v) => `₹${api.formatLedgerNumber ? api.formatLedgerNumber(v, pDec) : Number(v).toFixed(pDec)}`;
        const fmtEntryR = (v) => `₹${fmtEntry010(v, pDec)}`;
        const fmtSlR = (v) => `₹${fmtSlInt(v)}`;
        const planSlVal = plan.optSl ?? plan.optSl1 ?? plan.optSl2;
        const pts1 = Math.round(Number(plan.optPts1) || Math.abs(plan.optTgt1 - plan.optEntry));
        const pts2 = Math.round(Number(plan.optPts2) || Math.abs(plan.optTgt2 - plan.optEntry));
        const ptsTxt = pts2 > pts1 ? `${pts1}–${pts2} pts` : `${pts1} pts`;
        const badSameCandle = (r) => Boolean(r && r.status !== 'ACTIVE' && Number(r.outcomeTimeSec) > 0 && Number(r.signalTimeSec) > 0 && Number(r.outcomeTimeSec) <= Number(r.signalTimeSec));

        const ledger = getAiDigitalMasterLedger();
        if (Array.isArray(ledger) && ledger.length > 0) {
            let lMut = false;
            const nextLedger = ledger.map(r => {
                if (!r || !api.matchSignalWithLedgerRecord(sig, r, source)) return r;
                lMut = true;
                const resetOpen = badSameCandle(r) && sig.status === 'ACTIVE';
                return {
                    ...r,
                    entry: fmtEntryR(plan.optEntry),
                    tgt1: fmtR(plan.optTgt1),
                    tgt2: fmtR(plan.optTgt2),
                    sl1: fmtSlR(planSlVal),
                    sl2: fmtSlR(planSlVal),
                    pointsTargeted: ptsTxt,
                    optStrike: plan.atmStrike || r.optStrike,
                    contractLabel: plan.contractLabel || r.contractLabel,
                    expiry: plan.expiry || r.expiry,
                    expiryTag: plan.expiryTag || r.expiryTag,
                    liveLtp: Number(plan.liveAtmPrice) > 0 ? Number(plan.liveAtmPrice) : plan.optEntry,
                    isLiveOc: true,
                    ...(resetOpen ? { status: 'ACTIVE', resultText: 'OPEN', badgeClass: 'is-open', outcomeTimeSec: 0 } : {})
                };
            });
            if (lMut) {
                saveAiDigitalMasterLedger(nextLedger);
                if (typeof window.renderAiDigitalListTable === 'function') {
                    window.renderAiDigitalListTable({ skipAutoScan: true, skipPaneSync: true });
                }
            }
        }

        if (Array.isArray(notificationMsgLog) && notificationMsgLog.length > 0) {
            let nMut = false;
            for (let i = 0; i < notificationMsgLog.length; i++) {
                const it = notificationMsgLog[i];
                if (!it || !api.matchSignalWithLedgerRecord(sig, it, source)) continue;
                const resetOpen = badSameCandle(it) && sig.status === 'ACTIVE';
                const stdRes = resetOpen ? 'OPEN' : formatNotifStandardResult(it.resultText || it.status, it);
                notificationMsgLog[i] = normalizeNotificationEntry({
                    ...it,
                    entry: fmtEntryR(plan.optEntry),
                    tgt1: fmtR(plan.optTgt1),
                    tgt2: fmtR(plan.optTgt2),
                    sl1: fmtSlR(planSlVal),
                    sl2: fmtSlR(planSlVal),
                    optStrike: plan.atmStrike || it.optStrike,
                    contractLabel: plan.contractLabel || it.contractLabel,
                    expiry: plan.expiry || it.expiry,
                    expiryTag: plan.expiryTag || it.expiryTag,
                    liveLtp: Number(plan.liveAtmPrice) > 0 ? Number(plan.liveAtmPrice) : plan.optEntry,
                    isLiveOc: true,
                    status: stdRes,
                    resultText: stdRes,
                    ...(resetOpen ? { outcomeTimeSec: 0 } : {})
                }, null);
                nMut = true;
            }
            if (nMut) {
                try {
                    localStorage.setItem(NOTIFICATION_LOG_STORAGE_KEY, JSON.stringify(notificationMsgLog));
                } catch (_) {}
                if (typeof window.renderNotificationMsgTable === 'function') {
                    window.renderNotificationMsgTable();
                }
            }
        }
    };

    function openNotificationMsgFullscreen(item) {
        if (!item || typeof item !== 'object') return;
        const mod = getModuleDisplayName(item).toLowerCase();
        if (mod.includes('all-in-one') || mod.includes('terminal')) {
            const aioBtn = document.getElementById('tab-all-in-one');
            if (aioBtn) aioBtn.click();
            if (window.RahulAllInOneTerminal && typeof window.RahulAllInOneTerminal.openFullscreenForSignal === 'function') {
                window.RahulAllInOneTerminal.openFullscreenForSignal(item, { returnToNotification: true });
            }
            return;
        }
        const sym = getScriptCodeForChart(item.symbolCode || item.symbol || item.scriptName || item.contractLabel || 'NIFTY') || 'NIFTY';
        const rawSource = String(item.source || item.module || '').toLowerCase();
        const src = rawSource.includes('candle') || mod.includes('candle')
            ? 'candle_chart_basic'
            : (rawSource.includes('charts') || mod.includes('charts') ? 'ai_charts' : 'ai_digital');
        const sigId = String(item.rawSigId || item.sigId || item.id || '').trim();
        const sigSec = Number(item.signalTimeSec || item.candleTime || (item.timestampMs ? item.timestampMs / 1000 : 0)) || 0;
        const interval = String(item.interval || '5m').toLowerCase();
        const optStrike = Number(item.optStrike) || 0;

        if (typeof window.openAidChartFullscreenForScript === 'function') {
            window.openAidChartFullscreenForScript(sym, {
                source: src,
                sigId,
                signalTimeSec: sigSec,
                interval,
                optStrike,
                lockedRecord: item,
                returnTo: 'notification'
            });
        }
    }
    window.openNotificationMsgFullscreen = openNotificationMsgFullscreen;

    function getBestLiveOcForNotification(code, expiryIso = '') {
        const direct = getLiveOcForLedgerScript(code, expiryIso);
        if (direct && Array.isArray(direct.rows) && direct.rows.length > 0) return direct;
        const aioOcMap = window.RahulAllInOneTerminal?.getOptionChainCache?.();
        if (aioOcMap && typeof aioOcMap === 'object') {
            const aioOc = aioOcMap[code] || aioOcMap[String(code || '').toUpperCase()];
            if (aioOc && Array.isArray(aioOc.rows) && aioOc.rows.length > 0) return aioOc;
        }
        return null;
    }

    function getBestLiveSpotForNotification(code) {
        const clean = String(code || '').toUpperCase().trim();
        if (!clean) return null;
        const cached = aidLiveSpotCache.get(clean);
        if (Number.isFinite(Number(cached)) && Number(cached) > 0) return Number(cached);
        const aioSpot = window.RahulAllInOneTerminal?.getLiveSpot?.(clean);
        if (Number.isFinite(Number(aioSpot)) && Number(aioSpot) > 0) return Number(aioSpot);
        for (const ws of [window.RfAiCharts, window.RfAiDigital, window.RfCandleBasic]) {
            const panes = ws?.getState?.()?.panes;
            if (!Array.isArray(panes)) continue;
            for (const p of panes) {
                if (!p) continue;
                const pCode = getScriptCodeForChart(p.ocSymbol || p.chartSymbol);
                if (pCode !== clean) continue;
                const lp = Number(p.livePrice || p.candles?.[p.candles.length - 1]?.close);
                if (Number.isFinite(lp) && lp > 0) return lp;
            }
        }
        return null;
    }

    function syncNotifOutcomeBackToSourceLedger(it, stdStatus, liveNum = null) {
        if (!it || !stdStatus || stdStatus === 'OPEN') return;
        const isTgt = stdStatus.startsWith('Tgt');
        const isT2 = stdStatus === 'Tgt 2 Hit';
        const modName = it.moduleName || getModuleDisplayName(it);

        if (modName !== 'All-in-One Terminal') {
            const ledger = getAiDigitalMasterLedger();
            if (Array.isArray(ledger) && ledger.length > 0) {
                const targetSrc = modName === 'Candle Chart Basic'
                    ? 'candle_chart_basic'
                    : (modName === 'AI CHARTS' ? 'ai_charts' : 'ai_digital');
                const normId = normalizeNotifSigId(it.rawSigId || it.sigId || it.id);
                const code = getScriptCodeForChart(it.symbolCode || it.symbol || it.scriptName);
                const sec = Number(it.signalTimeSec || it.candleTime || 0);
                let lMut = false;
                const nextLedger = ledger.map(r => {
                    if (!r) return r;
                    if (r.source && normalizeChartTabSource(r.source) !== targetSrc) return r;
                    const idMatch = normId && (normalizeNotifSigId(r.sigId) === normId || normalizeNotifSigId(r.id) === normId);
                    const timeMatch = code && getScriptCodeForChart(r.scriptCode || r.symbol) === code && sec > 1e8 && Math.abs((Number(r.signalTimeSec) || 0) - sec) <= 90;
                    if (!idMatch && !timeMatch) return r;
                    const curStd = formatNotifStandardResult(r.resultText || r.status, r);
                    const rank = (b) => b === 'Tgt 2 Hit' ? 5 : (b === 'Tgt 1 Hit' ? 4 : ((b === 'SL Hit' || b === 'SL 2 Hit' || b === 'SL 1 Hit') ? 2 : 1));
                    if (rank(stdStatus) <= rank(curStd)) return r;
                    lMut = true;
                    return {
                        ...r,
                        liveLtp: (Number.isFinite(Number(liveNum)) && Number(liveNum) > 0) ? Number(liveNum) : r.liveLtp,
                        status: isTgt ? 'TARGET_HIT' : 'SL_HIT',
                        resultText: isTgt ? (isT2 ? 'Target 2 Achieved' : 'Target 1 Achieved') : 'SL Hit',
                        badgeClass: isTgt ? 'is-target' : 'is-sl',
                        tgt2Hit: isT2 || Boolean(r.tgt2Hit),
                        targetHitLevel: isT2 ? 2 : (isTgt ? 1 : (Number(r.targetHitLevel) || 0)),
                        slHitLevel: isTgt ? (Number(r.slHitLevel) || 0) : 1,
                        outcomeTimeSec: Number(r.outcomeTimeSec) > 1e8 ? Number(r.outcomeTimeSec) : Math.floor(Date.now() / 1000)
                    };
                });
                if (lMut) {
                    saveAiDigitalMasterLedger(nextLedger);
                }
            }
        } else {
            const list = window.RahulAllInOneTerminal?.getMasterSignals?.();
            if (Array.isArray(list) && list.length > 0) {
                const normId = normalizeNotifSigId(it.rawSigId || it.sigId || it.id);
                const match = list.find(s => normId && normalizeNotifSigId(s?.id) === normId);
                if (match) {
                    const curStd = formatNotifStandardResult(match.status, match);
                    const rank = (b) => b === 'Tgt 2 Hit' ? 5 : (b === 'Tgt 1 Hit' ? 4 : ((b === 'SL Hit' || b === 'SL 2 Hit' || b === 'SL 1 Hit') ? 2 : 1));
                    if (rank(stdStatus) > rank(curStd)) {
                        match.status = isTgt ? (isT2 ? 'TGT 2 HIT' : 'TGT 1 HIT') : 'SL HIT';
                        if (isT2 || !isTgt) match.resultLocked = true;
                        if (Number.isFinite(Number(liveNum)) && Number(liveNum) > 0) match.liveLtp = Number(liveNum);
                    }
                }
            }
        }
    }

    function finalizeNotifLiveLtpResult(it, rawOut, isCorruptLtp = false) {
        const Eng = window.RfAiChartsEngine;
        const out = {
            num: rawOut?.num ?? NaN,
            text: rawOut?.text || String(it.entry || '--'),
            status: rawOut?.status || '',
            expiryMismatch: Boolean(rawOut?.expiryMismatch)
        };
        if (Eng && typeof Eng.evaluateNotifOutcomeFromLivePrice === 'function' && Number.isFinite(out.num) && out.num > 0) {
            const evalRes = Eng.evaluateNotifOutcomeFromLivePrice(it, out.num, {
                expiryMismatch: out.expiryMismatch,
                isCorrupted: isCorruptLtp
            });
            if (evalRes && evalRes.upgraded && evalRes.badge) {
                const rank = (b) => b === 'Tgt 2 Hit' ? 5 : (b === 'Tgt 1 Hit' ? 4 : ((b === 'SL Hit' || b === 'SL 2 Hit' || b === 'SL 1 Hit') ? 2 : 1));
                const curOutStd = formatNotifStandardResult(out.status || 'OPEN', it);
                if (rank(evalRes.badge) > rank(curOutStd)) {
                    out.status = evalRes.badge;
                }
            }
        }
        return out;
    }

    function resolveNotificationRowLiveLtp(it) {
        const code = getScriptCodeForChart(it.symbolCode || it.symbol || it.scriptName || 'NIFTY') || 'NIFTY';
        const dec = Number.isFinite(Number(it.optDecimals)) ? Number(it.optDecimals) : 2;
        const api = aidLedgerApi();
        const Eng = window.RfAiChartsEngine;
        const AioEng = window.RahulAioEngine;
        const fmt = (n) => `₹${api?.formatLedgerNumber ? api.formatLedgerNumber(n, dec) : fmtNum(n, dec)}`;
        const rowExpIso = (Eng && typeof Eng.parseExpiryToIso === 'function')
            ? Eng.parseExpiryToIso(it.expiry || it.expiryTag || '')
            : String(it.expiry || it.expiryTag || '').trim();
        const ocData = getBestLiveOcForNotification(code, rowExpIso);
        const spotVal = getBestLiveSpotForNotification(code);
        const entryNum = parseExternalLedgerNum(it.entry);
        const isCorruptLtp = Boolean(api && typeof api.isCorruptedCrossExpiryOptionRecord === 'function' && api.isCorruptedCrossExpiryOptionRecord(it));

        // 1) Check All-in-One live master signals or AI Digital ledger for exact live LTP & status
        let liveStatus = '';
        let hydratedLtp = NaN;
        let spotEntryNum = Number(it.spotEntry) || NaN;
        if (it.moduleName === 'All-in-One Terminal') {
            const list = window.RahulAllInOneTerminal?.getMasterSignals?.();
            if (Array.isArray(list) && list.length > 0) {
                const normId = normalizeNotifSigId(it.sigId || it.id);
                const match = list.find(s =>
                    (normId && normalizeNotifSigId(s?.id) === normId) ||
                    (getScriptCodeForChart(s?.symbolCode || s?.scriptName) === code &&
                     Number(s?.optStrike || 0) === Number(it.optStrike || 0) &&
                     String(s?.optType || '').toUpperCase() === String(it.optType || '').toUpperCase())
                );
                if (match) {
                    liveStatus = match.status || '';
                    if (Number.isFinite(Number(match.spotEntry)) && Number(match.spotEntry) > 0) {
                        spotEntryNum = Number(match.spotEntry);
                    }
                    const mLtp = Number(match.liveLtp);
                    if (Number.isFinite(mLtp) && mLtp > 0 && (Math.abs(mLtp - entryNum) > 0.001 || !ocData)) {
                        return finalizeNotifLiveLtpResult(it, { num: mLtp, text: fmt(mLtp), status: liveStatus }, isCorruptLtp);
                    }
                }
            }
        } else {
            const hydrated = findLiveHydrationRecord(it.moduleName, normalizeNotifSigId(it.sigId || it.id), code, it.direction, Number(it.signalTimeSec || 0));
            if (hydrated) {
                liveStatus = hydrated.resultText || hydrated.status || '';
                const hLtp = parseExternalLedgerNum(hydrated.liveLtp);
                if (Number.isFinite(hLtp) && hLtp > 0) hydratedLtp = hLtp;
                if (!Number.isFinite(spotEntryNum) && Number.isFinite(Number(hydrated.spotEntry)) && Number(hydrated.spotEntry) > 0) {
                    spotEntryNum = Number(hydrated.spotEntry);
                }
            }
        }

        // 2) Resolve directly from matching-expiry live Option Chain + real-time Greek delta spot move
        let resolvedExpiryMismatch = false;
        if (api && typeof api.resolveLedgerItemLiveLtp === 'function') {
            const resolved = api.resolveLedgerItemLiveLtp({
                symbol: code,
                expiry: it.expiry || rowExpIso || '',
                expiryTag: it.expiryTag || '',
                signalTimeSec: Number(it.signalTimeSec) || 0,
                entry: it.entry || '',
                tgt1: it.tgt1 || '',
                liveLtp: (Number.isFinite(hydratedLtp) && hydratedLtp > 0) ? hydratedLtp : (it.liveLtp || ''),
                contractLabel: it.contractLabel || it.scriptName || '',
                direction: it.direction || 'BUY',
                optStrike: Number(it.optStrike) || 0,
                optType: it.optType || 'CE',
                optDecimals: dec
            }, ocData, spotVal);
            resolvedExpiryMismatch = Boolean(resolved?.expiryMismatch);
            if (resolved && resolved.fromOc && Number.isFinite(resolved.ltp) && resolved.ltp > 0) {
                if (spotVal > 0 && Number(ocData?.spotPrice) > 0 && AioEng && typeof AioEng.computeLiveAtmOptionLtp === 'function') {
                    const deltaAdjusted = AioEng.computeLiveAtmOptionLtp({
                        ocData,
                        optStrike: resolved.matchedStrike || Number(it.optStrike) || null,
                        optType: resolved.optType || it.optType || 'CE',
                        liveSpot: spotVal,
                        fallbackEntry: resolved.ltp,
                        fallbackSpotEntry: Number(ocData.spotPrice)
                    });
                    if (Number.isFinite(deltaAdjusted) && deltaAdjusted > 0) {
                        return finalizeNotifLiveLtpResult(it, { num: deltaAdjusted, text: fmt(deltaAdjusted), status: liveStatus, expiryMismatch: false }, isCorruptLtp);
                    }
                }
                return finalizeNotifLiveLtpResult(it, { num: resolved.ltp, text: resolved.text || fmt(resolved.ltp), status: liveStatus, expiryMismatch: false }, isCorruptLtp);
            }
            if (resolved && resolved.isLive && Number.isFinite(resolved.ltp) && resolved.ltp > 0) {
                return finalizeNotifLiveLtpResult(it, { num: resolved.ltp, text: resolved.text || fmt(resolved.ltp), status: liveStatus, expiryMismatch: resolvedExpiryMismatch }, isCorruptLtp);
            }
        }

        // 3) Real-time Greek delta fallback when OC isn't loaded yet (e.g. GOLDM/SILVERM pre-OC or initial render)
        const isSpotScaleSane = spotVal > 0 && Number.isFinite(spotEntryNum) && spotEntryNum > 0 && (Math.abs(spotVal - spotEntryNum) / spotEntryNum) < 0.25;
        if (isSpotScaleSane && Number.isFinite(entryNum) && entryNum > 0 && AioEng && typeof AioEng.computeLiveAtmOptionLtp === 'function') {
            const deltaEst = AioEng.computeLiveAtmOptionLtp({
                ocData: null,
                optStrike: Number(it.optStrike) || null,
                optType: it.optType || 'CE',
                liveSpot: spotVal,
                fallbackEntry: entryNum,
                fallbackSpotEntry: spotEntryNum
            });
            if (Number.isFinite(deltaEst) && deltaEst > 0) {
                return finalizeNotifLiveLtpResult(it, { num: deltaEst, text: fmt(deltaEst), status: liveStatus, expiryMismatch: false }, isCorruptLtp);
            }
        }

        const storedOrHydrated = (!isCorruptLtp && Number.isFinite(hydratedLtp) && hydratedLtp > 0)
            ? hydratedLtp
            : (isCorruptLtp ? entryNum : (parseExternalLedgerNum(it.liveLtp) || entryNum));
        return finalizeNotifLiveLtpResult(it, {
            num: Number.isFinite(storedOrHydrated) && storedOrHydrated > 0 ? storedOrHydrated : NaN,
            text: Number.isFinite(storedOrHydrated) && storedOrHydrated > 0 ? fmt(storedOrHydrated) : String(it.entry || '--'),
            status: liveStatus,
            expiryMismatch: resolvedExpiryMismatch
        }, isCorruptLtp);
    }

    let notifLastAgoSyncMs = 0;

    function applyLiveLtpToNotificationRows(onlyCode = null) {
        const tbody = document.getElementById('notification-msg-tbody');
        if (!tbody) return;
        const selector = onlyCode
            ? `tr[data-notif-sym="${String(onlyCode).replace(/"/g, '\\"')}"]`
            : 'tr[data-notif-key]';
        const nowMs = Date.now();
        const shouldRefreshAgo = !onlyCode && (nowMs - notifLastAgoSyncMs >= 5000);
        if (shouldRefreshAgo) notifLastAgoSyncMs = nowMs;
        const eng = window.RfAiChartsEngine;

        let anyStatusUpdated = false;
        let anyLtpChanged = false;
        tbody.querySelectorAll(selector).forEach(tr => {
            const key = tr.getAttribute('data-notif-key');
            const it = window.__rfNotificationMap?.get(key);
            if (!it) return;
            if (shouldRefreshAgo && eng && typeof eng.formatRelativeElapsedTime === 'function') {
                const timeTd = tr.querySelector('.notif-time-cell');
                const ts = Number(timeTd?.getAttribute('data-notif-ts') || 0);
                const agoEl = timeTd?.querySelector('.notif-time-ago');
                if (agoEl && Number.isFinite(ts) && ts > 1e11) {
                    const nextAgo = `(${eng.formatRelativeElapsedTime(ts, nowMs)})`;
                    if (agoEl.textContent !== nextAgo) agoEl.textContent = nextAgo;
                }
            }
            const res = resolveNotificationRowLiveLtp(it);
            const valEl = tr.querySelector('.notif-ltp-val');
            if (valEl && res.text && res.text !== '--') {
                const prevNum = parseExternalLedgerNum(valEl.textContent);
                if (valEl.textContent !== res.text) {
                    valEl.textContent = res.text;
                    it.liveLtp = res.text;
                    anyLtpChanged = true;
                    valEl.classList.remove('is-tick', 'flash-up', 'flash-down');
                    void valEl.offsetWidth;
                    valEl.classList.add('is-tick');
                    if (Number.isFinite(prevNum) && Number.isFinite(res.num)) {
                        if (res.num > prevNum) valEl.classList.add('flash-up');
                        else if (res.num < prevNum) valEl.classList.add('flash-down');
                    }
                }
            }
            if (res.status) {
                const stdStatus = formatNotifStandardResult(res.status, it);
                const rank = (b) => b === 'Tgt 2 Hit' ? 5 : (b === 'Tgt 1 Hit' ? 4 : ((b === 'SL Hit' || b === 'SL 2 Hit' || b === 'SL 1 Hit') ? 2 : 1));
                const curStd = formatNotifStandardResult(it.resultText || it.status, it);
                if (rank(stdStatus) > rank(curStd)) {
                    const badgeEl = tr.querySelector('.aid-res-badge');
                    const cls = stdStatus.startsWith('Tgt') ? 'is-target' : (stdStatus.startsWith('SL') ? 'is-sl' : 'is-open');
                    if (badgeEl) {
                        badgeEl.textContent = stdStatus;
                        badgeEl.className = `aid-res-badge ${cls}`;
                    }
                    it.resultText = stdStatus;
                    it.status = stdStatus;
                    it.badgeClass = cls;
                    it.tgt2Hit = stdStatus === 'Tgt 2 Hit' || Boolean(it.tgt2Hit);
                    it.targetHitLevel = stdStatus === 'Tgt 2 Hit' ? 2 : (stdStatus === 'Tgt 1 Hit' ? 1 : (Number(it.targetHitLevel) || 0));
                    it.slHitLevel = stdStatus.startsWith('SL') ? 1 : (Number(it.slHitLevel) || 0);
                    if (!(Number(it.outcomeTimeSec) > 1e8)) it.outcomeTimeSec = Math.floor(nowMs / 1000);
                    it.title = formatNotifStandardTitle(
                        stdStatus,
                        it.contractLabel || it.scriptName || it.symbol,
                        it.actionLabel || (it.optType === 'PE' ? 'BUY PUT (PE)' : 'BUY CALL (CE)'),
                        { moduleName: it.moduleName, source: it.source, lotSize: it.lotSize, expiryTag: it.expiryTag, symbolCode: it.symbolCode }
                    );
                    syncNotifOutcomeBackToSourceLedger(it, stdStatus, res.num);
                    recordEntriesInLifetimeAccuracy([it]);
                    anyStatusUpdated = true;
                }
            }
            const plTd = tr.querySelector('.notif-pl-cell');
            const plSpan = tr.querySelector('.notif-pl-val');
            if (plSpan && eng && typeof eng.computeNotificationOneLotPL === 'function') {
                const plRes = eng.computeNotificationOneLotPL(it, Number.isFinite(res.num) ? res.num : null);
                if (plSpan.textContent !== plRes.formatted) {
                    plSpan.textContent = plRes.formatted;
                    anyLtpChanged = true;
                }
                const nextCls = `notif-pl-val ${plRes.statusClass}`;
                if (plSpan.className !== nextCls) plSpan.className = nextCls;
                if (plTd && plRes.tooltip && plTd.title !== plRes.tooltip) plTd.title = plRes.tooltip;
            }
        });
        if (anyStatusUpdated) {
            partitionAndPersistNotifications();
            // Re-render full table so unpinned closed positions move automatically to Contract Over while pinned stay on top
            renderNotificationMsgTable({ skipTabSync: true });
        } else if (anyLtpChanged) {
            syncNotificationVisiblePlTotalFromDom();
            renderNotificationAccuracyMeter();
        }
    }
    window.applyLiveLtpToNotificationRows = applyLiveLtpToNotificationRows;

    window.updateNotificationRowLiveLtp = function updateNotificationRowLiveLtp(sig) {
        if (!sig) return;
        const notifPane = document.getElementById('notification-msg-tab-content');
        if (!notifPane || notifPane.classList.contains('hidden')) return;
        const code = getScriptCodeForChart(sig.symbolCode || sig.symbol || sig.scriptName);
        if (code) applyLiveLtpToNotificationRows(code);
    };

    let notifLastMarketPayload = null;
    let notifLastMarketTickMs = 0;
    let notifLiveMarketFetchInFlight = false;
    const notifFsLastPriceMap = new Map();

    const NOTIF_FS_CARD_DEFS = [
        { fsKey: 'nifty', headerKey: 'nifty', valId: 'nifty-val', chgId: 'nifty-chg', stateId: 'nifty-state', decimals: 2, prefix: '', pickRaw: d => d?.nifty },
        { fsKey: 'sensex', headerKey: 'sensex', valId: 'sensex-val', chgId: 'sensex-chg', stateId: 'sensex-state', decimals: 2, prefix: '', pickRaw: d => d?.sensex },
        { fsKey: 'banknifty', headerKey: 'banknifty', valId: 'banknifty-val', chgId: 'banknifty-chg', stateId: 'banknifty-state', decimals: 2, prefix: '', pickRaw: d => d?.banknifty || d?.bankNifty || d?.globalIndices?.['^NSEBANK'] },
        { fsKey: 'silverm', headerKey: 'silverMini', valId: 'silver-mini-val', chgId: 'silver-mini-chg', stateId: 'silver-mini-state', decimals: 2, prefix: '₹', pickRaw: d => d?.silverMini || d?.silverInr || d?.silver },
        { fsKey: 'goldm', headerKey: 'goldMini', valId: 'gold-mini-val', chgId: 'gold-mini-chg', stateId: 'gold-mini-state', decimals: 2, prefix: '₹', pickRaw: d => d?.goldMini || d?.goldInr || d?.gold }
    ];

    function syncNotifFsExpirySelect(fsKey, headerKey, rawItem) {
        const fsSel = document.getElementById(`notif-fs-${fsKey}-expiry-select`);
        if (!fsSel) return null;
        const headerSel = document.getElementById(`${headerKey}-expiry-select`);
        const fsRow = fsSel.closest('.index-expiry-row');

        if (headerSel && headerSel.options && headerSel.options.length > 0) {
            const headerRowHidden = Boolean(headerSel.closest('.index-expiry-row')?.classList.contains('hidden'));
            const sig = Array.from(headerSel.options).map(o => `${o.value}|${o.textContent}`).join(';');
            if (fsSel.dataset.contractsKey !== sig) {
                fsSel.dataset.contractsKey = sig;
                const frag = document.createDocumentFragment();
                Array.from(headerSel.options).forEach(o => {
                    frag.appendChild(new Option(o.textContent, o.value));
                });
                fsSel.replaceChildren(frag);
            }
            if (headerSel.value && fsSel.value !== headerSel.value) {
                fsSel.value = headerSel.value;
            }
            if (fsRow) fsRow.classList.toggle('hidden', headerRowHidden);
            return fsSel.value || headerSel.value || '';
        }

        const contracts = Array.isArray(rawItem?.contracts) ? rawItem.contracts : [];
        if (contracts.length > 0) {
            if (fsRow) fsRow.classList.remove('hidden');
            const sig = contracts.map(c => `${c.id}|${c.label}`).join(';');
            if (fsSel.dataset.contractsKey !== sig) {
                fsSel.dataset.contractsKey = sig;
                const frag = document.createDocumentFragment();
                contracts.forEach(c => {
                    frag.appendChild(new Option(String(c.label ?? c.id), String(c.id)));
                });
                fsSel.replaceChildren(frag);
            }
            const savedObj = window.__rfHeaderSelectedExpiries?.[headerKey];
            const savedId = typeof savedObj === 'object' && savedObj !== null ? String(savedObj.id || '') : String(savedObj || '');
            const matched = savedId ? contracts.find(c => String(c.id) === savedId) : null;
            const targetId = String((matched || contracts[0])?.id || '');
            if (targetId && fsSel.value !== targetId) fsSel.value = targetId;
            return fsSel.value;
        }

        if (fsRow) fsRow.classList.add('hidden');
        return '';
    }

    function resolveNotifFsActiveContract(rawNode, selectedExpiryId) {
        if (!rawNode || typeof rawNode !== 'object') return null;
        const contracts = Array.isArray(rawNode.contracts) ? rawNode.contracts : [];
        if (contracts.length > 0) {
            const matched = selectedExpiryId
                ? contracts.find(c => String(c?.id) === String(selectedExpiryId) || String(c?.expiry) === String(selectedExpiryId))
                : null;
            const chosen = matched || contracts.find(c => Number.isFinite(Number(c?.price)) && Number(c.price) > 0) || contracts[0];
            if (chosen) {
                return { ...rawNode, ...chosen };
            }
        }
        if (Number.isFinite(Number(rawNode.price)) && Number(rawNode.price) > 0) return rawNode;
        return null;
    }

    function applyNotifFsStateBadge(stateEl, item, fallbackStateId) {
        if (!stateEl) return;
        if (item && (item.marketState !== undefined || item.isOpen !== undefined)) {
            const st = String(item.marketState || (item.isOpen ? 'OPEN' : 'CLOSED')).toUpperCase();
            if (st === 'OPEN') {
                stateEl.textContent = 'OPEN';
                stateEl.className = 'index-state st-open';
            } else if (st === 'PARITY') {
                stateEl.textContent = 'SPOT PARITY';
                stateEl.className = 'index-state st-parity';
            } else {
                stateEl.textContent = st;
                stateEl.className = 'index-state st-closed';
            }
            return;
        }
        if (fallbackStateId) {
            const srcState = document.getElementById(fallbackStateId);
            if (srcState && srcState.textContent) {
                stateEl.textContent = srcState.textContent;
                stateEl.className = srcState.className || 'index-state';
            }
        }
    }

    function applyNotifFsTickerCard(def, rawNode) {
        const { fsKey, headerKey, valId, chgId, stateId, decimals, prefix } = def;
        const valEl = document.getElementById(`notif-fs-${fsKey}-val`);
        const chgEl = document.getElementById(`notif-fs-${fsKey}-chg`);
        const stateEl = document.getElementById(`notif-fs-${fsKey}-state`);
        if (!valEl || !chgEl) return;

        const selectedExpiryId = syncNotifFsExpirySelect(fsKey, headerKey, rawNode);
        const dataObj = resolveNotifFsActiveContract(rawNode, selectedExpiryId);
        applyNotifFsStateBadge(stateEl, dataObj, stateId);

        const priceNum = Number(dataObj?.price);
        if (Number.isFinite(priceNum) && priceNum > 0) {
            const fmtOpts = { minimumFractionDigits: decimals, maximumFractionDigits: decimals };
            const formattedVal = `${prefix}${priceNum.toLocaleString('en-IN', fmtOpts)}`;
            const chg = Number(dataObj?.change ?? 0);
            const chgPct = Number(dataObj?.changePercent ?? dataObj?.changePct ?? dataObj?.pChange ?? 0);
            const sign = chg >= 0 ? '+' : '-';
            const pctSign = chg >= 0 ? '+' : '-';
            const chgFormatted = Math.abs(chg).toLocaleString('en-IN', fmtOpts);
            const chgText = `${sign}${chgFormatted} (${pctSign}${Math.abs(chgPct).toFixed(2)}%)`;

            if (valEl.textContent !== formattedVal) valEl.textContent = formattedVal;
            if (chgEl.textContent !== chgText) chgEl.textContent = chgText;
            chgEl.style.color = chg >= 0 ? 'var(--success-color)' : 'var(--danger-color)';

            const prev = notifFsLastPriceMap.get(fsKey);
            if (Number.isFinite(prev) && Math.abs(priceNum - prev) > 1e-6) {
                valEl.classList.remove('rf-ribbon-tick-up', 'rf-ribbon-tick-down');
                void valEl.offsetWidth;
                valEl.classList.add(priceNum > prev ? 'rf-ribbon-tick-up' : 'rf-ribbon-tick-down');
            }
            notifFsLastPriceMap.set(fsKey, priceNum);
            return;
        }

        const srcVal = document.getElementById(valId);
        const srcChg = document.getElementById(chgId);
        if (srcVal && srcVal.textContent && srcVal.textContent !== '--' && srcVal.textContent !== '—') {
            if (valEl.textContent !== srcVal.textContent) valEl.textContent = srcVal.textContent;
        }
        if (srcChg && srcChg.textContent && srcChg.textContent !== '--' && srcChg.textContent !== '-') {
            if (chgEl.textContent !== srcChg.textContent) chgEl.textContent = srcChg.textContent;
            const chgTxt = srcChg.textContent.trim();
            chgEl.style.color = srcChg.style.color || (chgTxt.startsWith('-') ? 'var(--danger-color)' : 'var(--success-color)');
        }
    }

    function updateNotificationFullscreenLiveIndices(payload = null) {
        const notifPane = document.getElementById('notification-msg-tab-content');
        if (!notifPane || notifPane.classList.contains('hidden') || !notifPane.classList.contains('is-notif-fullscreen')) {
            return;
        }
        const d = payload || notifLastMarketPayload || null;
        for (const def of NOTIF_FS_CARD_DEFS) {
            applyNotifFsTickerCard(def, d ? def.pickRaw(d) : null);
        }
    }
    window.updateNotificationFullscreenLiveIndices = updateNotificationFullscreenLiveIndices;

    window.onLiveMarketTickForNotifications = function onLiveMarketTickForNotifications(d) {
        if (!d || typeof d !== 'object') return;
        notifLastMarketPayload = d;
        notifLastMarketTickMs = Date.now();
        const mapPair = (code, obj) => {
            const p = Number(obj?.price);
            if (Number.isFinite(p) && p > 0) aidLiveSpotCache.set(code, p);
        };
        mapPair('NIFTY', d.nifty);
        mapPair('SENSEX', d.sensex);
        mapPair('BANKNIFTY', d.banknifty || d.bankNifty || d.globalIndices?.['^NSEBANK']);
        mapPair('GOLD', d.goldInr || d.gold);
        mapPair('GOLDM', d.goldMini || d.goldInr || d.gold);
        mapPair('SILVER', d.silverInr || d.silver);
        mapPair('SILVERM', d.silverMini || d.silverInr || d.silver);
        const notifPane = document.getElementById('notification-msg-tab-content');
        if (notifPane && !notifPane.classList.contains('hidden')) {
            applyLiveLtpToNotificationRows();
            updateNotificationFullscreenLiveIndices(d);
        }
    };

    let notifLiveOcRefreshInFlight = false;
    let notifLastOcFetchMs = 0;

    async function refreshVisibleNotificationLivePrices(explicitSyms = null) {
        if (document.visibilityState === 'hidden') return;
        if (notifLiveOcRefreshInFlight) return;
        const notifPane = document.getElementById('notification-msg-tab-content');
        if (!notifPane || notifPane.classList.contains('hidden')) return;
        const tbody = document.getElementById('notification-msg-tbody');
        const rows = tbody ? Array.from(tbody.querySelectorAll('tr[data-notif-sym]')) : [];
        const hasOpenActive = Array.isArray(notificationMsgLog) && notificationMsgLog.length > 0;
        if (rows.length === 0 && !hasOpenActive) return;

        const targets = [];
        const seenKeys = new Set();
        if (Array.isArray(explicitSyms) && explicitSyms.length > 0) {
            for (const c of explicitSyms) {
                const code = String(c || '').trim().toUpperCase();
                if (!code || seenKeys.has(code)) continue;
                seenKeys.add(code);
                targets.push({ code, expIso: '' });
            }
        } else {
            const Eng = window.RfAiChartsEngine;
            for (const r of rows) {
                const key = r.getAttribute('data-notif-key');
                const code = String(r.getAttribute('data-notif-sym') || '').trim().toUpperCase();
                const it = key ? window.__rfNotificationMap?.get(key) : null;
                const expIso = (Eng && typeof Eng.parseExpiryToIso === 'function')
                    ? Eng.parseExpiryToIso(it?.expiry || it?.expiryTag || '')
                    : '';
                const tk = `${code}::${expIso}`;
                if (!code || seenKeys.has(tk)) continue;
                seenKeys.add(tk);
                targets.push({ code, expIso });
                if (targets.length >= 16) break;
            }
            if (targets.length < 16 && hasOpenActive) {
                for (const it of notificationMsgLog) {
                    if (!it) continue;
                    const code = getScriptCodeForChart(it.symbolCode || it.symbol || it.scriptName || '');
                    const expIso = (Eng && typeof Eng.parseExpiryToIso === 'function')
                        ? Eng.parseExpiryToIso(it.expiry || it.expiryTag || '')
                        : '';
                    const tk = `${code}::${expIso}`;
                    if (!code || seenKeys.has(tk)) continue;
                    seenKeys.add(tk);
                    targets.push({ code, expIso });
                    if (targets.length >= 16) break;
                }
            }
        }
        if (targets.length === 0) return;

        notifLiveOcRefreshInFlight = true;
        notifLastOcFetchMs = Date.now();
        try {
            const chunkSize = 5;
            const bust = Date.now();
            const chunks = [];
            for (let i = 0; i < targets.length; i += chunkSize) {
                chunks.push(targets.slice(i, i + chunkSize));
            }
            await Promise.allSettled(chunks.map(async (group) => {
                const specs = group.map(({ code, expIso }) => {
                    const resolvedExp = expIso || resolveMonthlyTargetExpiryIso(code) || '';
                    return { code, expIso: resolvedExp, key: `${code}|${resolvedExp}` };
                });
                const queryVal = specs.map(s => s.key).join(',');
                const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                const tid = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;
                try {
                    const res = await fetch(`/api/option-chain?symbols=${encodeURIComponent(queryVal)}&full=1&_t=${bust}`, {
                        cache: 'no-store',
                        signal: ctrl ? ctrl.signal : undefined
                    });
                    if (res.ok) {
                        const json = await res.json();
                        const results = json && typeof json.results === 'object' ? json.results : null;
                        if (results) {
                            window.RfNetHealth?.reportHttpHealthy?.();
                            for (const sp of specs) {
                                const data = results[sp.key];
                                if (data && Array.isArray(data.rows) && data.rows.length > 0) {
                                    storeAidLiveOcCache(sp.code, data);
                                    if (Number.isFinite(Number(data.spotPrice)) && Number(data.spotPrice) > 0) {
                                        aidLiveSpotCache.set(sp.code, Number(data.spotPrice));
                                    }
                                    applyLiveLtpToNotificationRows(sp.code);
                                }
                            }
                            return;
                        }
                    }
                } catch (_) {
                    // Fallback below if batch endpoint unavailable
                } finally {
                    if (tid) clearTimeout(tid);
                }
                await Promise.allSettled(group.map(async ({ code, expIso }) => {
                    try {
                        const data = await fetchMonthlyOptionChain(code, expIso, bust);
                        if (data && Array.isArray(data.rows) && data.rows.length > 0) {
                            storeAidLiveOcCache(code, data);
                            if (Number.isFinite(Number(data.spotPrice)) && Number(data.spotPrice) > 0) {
                                aidLiveSpotCache.set(code, Number(data.spotPrice));
                            }
                            applyLiveLtpToNotificationRows(code);
                        }
                    } catch (_) {}
                }));
            }));
            notifLastOcFetchMs = Date.now();
        } finally {
            notifLiveOcRefreshInFlight = false;
        }
    }
    window.refreshVisibleNotificationLivePrices = refreshVisibleNotificationLivePrices;

    // 2 to 3 updates per second (~380ms cadence) for Live LTP & Fullscreen Live Index Strip while visible
    setInterval(() => {
        if (document.visibilityState === 'hidden') return;
        const notifPane = document.getElementById('notification-msg-tab-content');
        if (!notifPane || notifPane.classList.contains('hidden')) return;
        if (sessionStorage.getItem('isLoggedIn') !== 'true') return;
        applyLiveLtpToNotificationRows();
        const isWorkersHost = typeof location !== 'undefined' && /\.workers\.dev$/i.test(location.hostname);
        if (notifPane.classList.contains('is-notif-fullscreen')) {
            updateNotificationFullscreenLiveIndices(notifLastMarketPayload);
            const wsActive = Boolean(window.RfTerminalUI?.isMarketStreamWsActive?.());
            const lmCooldown = isWorkersHost ? 1600 : 800;
            if (!wsActive && !notifLiveMarketFetchInFlight && (Date.now() - notifLastMarketTickMs) >= lmCooldown) {
                notifLiveMarketFetchInFlight = true;
                fetch('/api/live-market', { cache: 'no-store' })
                    .then(r => (r.ok ? r.json() : null))
                    .then(d => {
                        if (d && typeof d === 'object') {
                            notifLastMarketPayload = d;
                            notifLastMarketTickMs = Date.now();
                            if (typeof window.applyLiveMarketPayload === 'function') {
                                window.applyLiveMarketPayload(d);
                            } else {
                                updateNotificationFullscreenLiveIndices(d);
                            }
                        }
                    })
                    .catch(() => {})
                    .finally(() => { notifLiveMarketFetchInFlight = false; });
            }
        }
        const ocPollMs = isWorkersHost ? 2000 : 800;
        if ((Date.now() - notifLastOcFetchMs) >= ocPollMs) {
            refreshVisibleNotificationLivePrices();
        }
    }, 380);

    const NOTIFICATION_MODULE_KEYS = [
        'All-in-One Terminal',
        'Candle Chart Basic',
        'AI DIGITAL',
        'AI CHARTS'
    ];
    const notificationSelectedModules = new Set();
    let notificationViewMode = 'active'; // 'active' (ALL / live + pinned) | 'contract_over' (Target/SL Hit archived) | 'tips_count' (4-Segment Script Success vs Unsuccess Table)

    function setNotificationViewMode(mode) {
        if (mode === 'contract_over') notificationViewMode = 'contract_over';
        else if (mode === 'tips_count') notificationViewMode = 'tips_count';
        else notificationViewMode = 'active';
        renderNotificationMsgTable({ skipTabSync: notificationViewMode === 'contract_over' });
        if (notificationViewMode !== 'tips_count') {
            refreshVisibleNotificationLivePrices();
        }
    }

    function toggleNotificationModuleFilter(modKey) {
        if (!modKey || modKey === 'ALL') {
            notificationSelectedModules.clear();
            notificationViewMode = 'active';
        } else if (NOTIFICATION_MODULE_KEYS.includes(modKey)) {
            if (notificationViewMode === 'tips_count') {
                notificationViewMode = 'active';
                notificationSelectedModules.clear();
                notificationSelectedModules.add(modKey);
            } else {
                if (notificationSelectedModules.has(modKey)) {
                    notificationSelectedModules.delete(modKey);
                } else {
                    notificationSelectedModules.add(modKey);
                }
                if (notificationSelectedModules.size >= NOTIFICATION_MODULE_KEYS.length) {
                    notificationSelectedModules.clear();
                }
            }
        }
        renderNotificationMsgTable();
        refreshVisibleNotificationLivePrices();
    }

    function syncNotificationFilterButtonsUI() {
        const bar = document.getElementById('notification-module-filters');
        if (!bar) return;
        const isContractOver = notificationViewMode === 'contract_over';
        const isTipsCount = notificationViewMode === 'tips_count';
        const isAll = !isContractOver && !isTipsCount && notificationSelectedModules.size === 0;
        const activeCountByKey = new Map();
        const overCountByKey = new Map();
        for (const it of notificationMsgLog) {
            const mod = it?.moduleName || getModuleDisplayName(it || {});
            activeCountByKey.set(mod, (activeCountByKey.get(mod) || 0) + 1);
        }
        for (const it of contractOverMsgLog) {
            const mod = it?.moduleName || getModuleDisplayName(it || {});
            overCountByKey.set(mod, (overCountByKey.get(mod) || 0) + 1);
        }
        const sourceCounts = isContractOver ? overCountByKey : activeCountByKey;

        bar.querySelectorAll('.notif-filter-btn[data-notif-mod]').forEach(btn => {
            const key = btn.getAttribute('data-notif-mod');
            const active = key === 'ALL' ? isAll : (!isTipsCount && notificationSelectedModules.has(key));
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            const cntEl = btn.querySelector('.notif-filter-count');
            if (cntEl) {
                cntEl.textContent = String(key === 'ALL' ? notificationMsgLog.length : (sourceCounts.get(key) || 0));
            }
        });

        const contractOverBtn = bar.querySelector('.notif-filter-btn[data-notif-view="contract_over"]');
        if (contractOverBtn) {
            contractOverBtn.classList.toggle('is-active', isContractOver);
            contractOverBtn.setAttribute('aria-pressed', isContractOver ? 'true' : 'false');
            const coCnt = contractOverBtn.querySelector('[data-notif-count="CONTRACT_OVER"]') || contractOverBtn.querySelector('.notif-filter-count');
            if (coCnt) {
                coCnt.textContent = String(contractOverMsgLog.length);
            }
        }

        const tipsCountBtn = bar.querySelector('.notif-filter-btn[data-notif-view="tips_count"]');
        if (tipsCountBtn) {
            tipsCountBtn.classList.toggle('is-active', isTipsCount);
            tipsCountBtn.setAttribute('aria-pressed', isTipsCount ? 'true' : 'false');
        }

        const coPlPanel = document.getElementById('notification-contract-over-pl-panel');
        const tableWrap = document.getElementById('notification-msg-table-wrap');
        const tipsPanel = document.getElementById('notification-tips-count-panel');
        if (coPlPanel) coPlPanel.classList.toggle('hidden', !isContractOver);
        if (tableWrap) tableWrap.classList.toggle('hidden', isTipsCount);
        if (tipsPanel) tipsPanel.classList.toggle('hidden', !isTipsCount);
    }

    function buildSemiGaugeSvg(pct, hasResolved) {
        const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
        const r = 44;
        const cx = 60;
        const cy = 56;
        const arcLen = Math.PI * r; // ~138.23
        const filledLen = hasResolved ? (arcLen * clamped) / 100 : 0;
        const color = !hasResolved
            ? '#64748b'
            : (clamped >= 65 ? '#10b981' : (clamped >= 45 ? '#f59e0b' : '#ef4444'));
        // Angle from -180deg (left, 0%) to 0deg (right, 100%)
        const angleRad = Math.PI - (clamped / 100) * Math.PI;
        const nx = cx + Math.cos(angleRad) * 34;
        const ny = cy - Math.sin(angleRad) * 34;
        const pctLabel = hasResolved ? `${clamped}%` : '—';

        return `
            <svg class="notif-meter-svg" viewBox="0 0 120 68" aria-hidden="true">
                <path d="M 16 56 A 44 44 0 0 1 104 56" fill="none" stroke="rgba(148,163,184,0.22)" stroke-width="8" stroke-linecap="round" />
                ${filledLen > 0.5 ? `<path d="M 16 56 A 44 44 0 0 1 104 56" fill="none" stroke="${color}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${filledLen.toFixed(2)} ${arcLen.toFixed(2)}" />` : ''}
                ${hasResolved ? `<line x1="${cx}" y1="${cy}" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="${color}" stroke-width="2.4" stroke-linecap="round" /><circle cx="${cx}" cy="${cy}" r="3.8" fill="${color}" />` : `<circle cx="${cx}" cy="${cy}" r="3.2" fill="#64748b" />`}
                <text x="60" y="47" text-anchor="middle" class="notif-meter-pct" fill="${color}">${pctLabel}</text>
            </svg>
        `;
    }

    function formatNotifMeterRupee(amount, kind = 'net') {
        const val = Number(amount);
        if (!Number.isFinite(val)) return '₹0';
        const abs = Math.abs(val);
        const hasFrac = Math.abs(abs - Math.round(abs)) >= 0.005;
        const numStr = abs.toLocaleString('en-IN', {
            minimumFractionDigits: hasFrac ? 2 : 0,
            maximumFractionDigits: hasFrac ? 2 : 0
        });
        if (kind === 'profit') {
            return val > 0.004 ? `+₹${numStr}` : '₹0';
        }
        if (kind === 'loss') {
            return val > 0.004 ? `-₹${numStr}` : '₹0';
        }
        if (val > 0.004) return `+₹${numStr}`;
        if (val < -0.004) return `-₹${numStr}`;
        return '₹0';
    }

    function renderNotificationAccuracyMeter() {
        const grid = document.getElementById('notification-meter-grid');
        const leaderEl = document.getElementById('notification-top-performer');
        const overallEl = document.getElementById('notification-meter-overall');
        const Engine = window.RfAiChartsEngine;

        // Ensure active & Contract Over tables + lifetime store have duplicates pruned before computing meter stats
        const allNotifRows = [...notificationMsgLog, ...contractOverMsgLog];
        pruneDuplicateNotificationsAndMeter();
        if (allNotifRows.length > 0) {
            recordEntriesInLifetimeAccuracy(allNotifRows);
        }

        const stats = (Engine && typeof Engine.computeLifetimeModuleAccuracy === 'function')
            ? Engine.computeLifetimeModuleAccuracy(lifetimeAccuracyStore, allNotifRows)
            : ((Engine && typeof Engine.computeNotificationModuleAccuracy === 'function')
                ? Engine.computeNotificationModuleAccuracy(allNotifRows)
                : { modules: [], leader: null, overall: { total: 0, tgtCount: 0, slCount: 0, openCount: 0, resolvedCount: 0, totalProfit: 0, profitCount: 0, totalLoss: 0, lossCount: 0, netPl: 0, successPct: 0 } });

        syncNotificationFilterButtonsUI();

        if (leaderEl) {
            if (stats.leader) {
                leaderEl.textContent = `સૌથી સફળ: ${stats.leader.label} (${stats.leader.successPct}% · TGT ${stats.leader.tgtCount}/${stats.leader.resolvedCount})`;
            } else {
                leaderEl.textContent = 'સૌથી સફળ: Target/SL રીઝલ્ટ આવતાં જ ટકાવારી દેખાશે';
            }
        }
        if (overallEl) {
            const ov = stats.overall;
            const ovPct = ov.resolvedCount > 0 ? ` · ${ov.successPct}%` : '';
            const ovNet = Number.isFinite(Number(ov.netPl)) ? ` · Net ${formatNotifMeterRupee(ov.netPl, 'net')}` : '';
            overallEl.textContent = `Lifetime · Total ${ov.total} · TGT ${ov.tgtCount} · SL ${ov.slCount}${ovPct}${ovNet}`;
        }
        if (grid) {
            const sigParts = [];
            let cardsHtml = '';
            for (let i = 0; i < stats.modules.length; i++) {
                const m = stats.modules[i];
                const isSelected = notificationSelectedModules.has(m.key);
                const totProf = Number(m.totalProfit) || 0;
                const totLoss = Number(m.totalLoss) || 0;
                const netPl = Number(m.netPl) || 0;
                const pCount = Number(m.profitCount) || 0;
                const lCount = Number(m.lossCount) || 0;

                const totProfTxt = formatNotifMeterRupee(totProf, 'profit');
                const totLossTxt = formatNotifMeterRupee(totLoss, 'loss');
                const netPlTxt = formatNotifMeterRupee(netPl, 'net');

                const totProfCls = totProf > 0.004 ? 'is-profit' : 'is-flat';
                const totLossCls = totLoss > 0.004 ? 'is-loss' : 'is-flat';
                const netPlCls = netPl > 0.004 ? 'is-profit' : (netPl < -0.004 ? 'is-loss' : 'is-flat');

                sigParts.push(`${m.key}:${m.tgtCount}:${m.slCount}:${m.openCount}:${m.total}:${m.successPct}:${m.isLeader ? 1 : 0}:${isSelected ? 1 : 0}:${totProf}:${totLoss}`);

                cardsHtml += `
                    <button type="button" class="notif-meter-card${m.isLeader ? ' is-leader' : ''}${isSelected ? ' is-selected' : ''}" data-notif-meter-mod="${escapeHtml(m.key)}" title="Click to toggle ${escapeHtml(m.label)} filter">
                        <div class="notif-meter-card-top">
                            <span class="notif-meter-name">${escapeHtml(m.label)}</span>
                            ${m.isLeader ? '<span class="notif-meter-top-mark">★ TOP</span>' : ''}
                        </div>
                        <div class="notif-meter-gauge-wrap">
                            ${buildSemiGaugeSvg(m.successPct, m.hasResolved)}
                        </div>
                        <div class="notif-meter-meta">
                            <span class="is-tgt">TGT ${m.tgtCount}</span> · <span class="is-sl">SL ${m.slCount}</span> · Open ${m.openCount} · Life ${m.total}
                        </div>
                        <div class="notif-meter-pl-grid" aria-label="${escapeHtml(m.label)} 1 Lot Profit and Loss Summary">
                            <div class="notif-meter-pl-stat" title="1 Lot કુલ પ્રોફિટ (${pCount} એન્ટ્રી)">
                                <span class="notif-meter-pl-lbl">કુલ પ્રોફિટ</span>
                                <span class="notif-meter-pl-val ${totProfCls}">${escapeHtml(totProfTxt)}</span>
                            </div>
                            <div class="notif-meter-pl-stat" title="1 Lot કુલ લોસ (${lCount} એન્ટ્રી)">
                                <span class="notif-meter-pl-lbl">કુલ લોસ</span>
                                <span class="notif-meter-pl-val ${totLossCls}">${escapeHtml(totLossTxt)}</span>
                            </div>
                            <div class="notif-meter-pl-net" title="1 Lot નેટ P/L (કુલ પ્રોફિટ - કુલ લોસ)">
                                <span class="notif-meter-pl-lbl">Net (1 Lot)</span>
                                <span class="notif-meter-pl-val ${netPlCls}">${escapeHtml(netPlTxt)}</span>
                            </div>
                        </div>
                    </button>
                `;
            }
            const nextSig = sigParts.join('|');
            if (grid.dataset.meterRenderSig !== nextSig) {
                grid.dataset.meterRenderSig = nextSig;
                grid.innerHTML = cardsHtml;
            }
        }
        renderNotificationContractOverModuleSummary();
        renderNotificationScriptLeaderboard(allNotifRows);
    }
    window.renderNotificationAccuracyMeter = renderNotificationAccuracyMeter;

    function renderNotificationContractOverModuleSummary() {
        const panel = document.getElementById('notification-contract-over-pl-panel');
        const grid = document.getElementById('notification-contract-over-pl-grid');
        const overallEl = document.getElementById('notification-co-pl-overall');
        if (!panel || !grid) return;
        const Engine = window.RfAiChartsEngine;
        const summary = (Engine && typeof Engine.computeContractOverModulePlBreakdown === 'function')
            ? Engine.computeContractOverModulePlBreakdown(contractOverMsgLog)
            : { modules: [], overall: { total: 0, tgtCount: 0, slCount: 0, totalProfit: 0, profitCount: 0, totalLoss: 0, lossCount: 0, netPl: 0 } };

        if (overallEl) {
            const ov = summary.overall || {};
            const ovProfTxt = formatNotifMeterRupee(ov.totalProfit || 0, 'profit');
            const ovLossTxt = formatNotifMeterRupee(ov.totalLoss || 0, 'loss');
            const ovNetVal = Number(ov.netPl) || 0;
            const ovNetTxt = formatNotifMeterRupee(ovNetVal, 'net');
            const ovNetCls = ovNetVal > 0.004 ? 'is-profit' : (ovNetVal < -0.004 ? 'is-loss' : 'is-flat');
            const ovSig = `${ov.total || 0}:${ov.tgtCount || 0}:${ov.slCount || 0}:${ovProfTxt}:${ovLossTxt}:${ovNetTxt}`;
            if (overallEl.dataset.coOvSig !== ovSig) {
                overallEl.dataset.coOvSig = ovSig;
                overallEl.innerHTML = `કુલ ${ov.total || 0} એન્ટ્રી · TGT ${ov.tgtCount || 0} · SL ${ov.slCount || 0} · <span class="is-profit">પ્રોફિટ: ${escapeHtml(ovProfTxt)}</span> · <span class="is-loss">લોસ: ${escapeHtml(ovLossTxt)}</span> · <span class="notif-co-ov-net ${ovNetCls}">Net: ${escapeHtml(ovNetTxt)}</span>`;
            }
        }

        const sigParts = [];
        let cardsHtml = '';
        for (let i = 0; i < (summary.modules || []).length; i++) {
            const m = summary.modules[i];
            const isSelected = notificationSelectedModules.has(m.key);
            const totProf = Number(m.totalProfit) || 0;
            const totLoss = Number(m.totalLoss) || 0;
            const netPl = Number(m.netPl) || 0;
            const pCount = Number(m.profitCount) || 0;
            const lCount = Number(m.lossCount) || 0;

            const totProfTxt = formatNotifMeterRupee(totProf, 'profit');
            const totLossTxt = formatNotifMeterRupee(totLoss, 'loss');
            const netPlTxt = formatNotifMeterRupee(netPl, 'net');

            const totProfCls = totProf > 0.004 ? 'is-profit' : 'is-flat';
            const totLossCls = totLoss > 0.004 ? 'is-loss' : 'is-flat';
            const netPlCls = netPl > 0.004 ? 'is-profit' : (netPl < -0.004 ? 'is-loss' : 'is-flat');

            sigParts.push(`${m.key}:${m.total}:${m.tgtCount}:${m.slCount}:${totProf}:${totLoss}:${isSelected ? 1 : 0}`);

            cardsHtml += `
                <button type="button" class="notif-co-pl-card${isSelected ? ' is-selected' : ''}" data-notif-co-mod="${escapeHtml(m.key)}" title="Contract Over માં ${escapeHtml(m.label)} ફિલ્ટર કરવા ક્લિક કરો">
                    <div class="notif-co-pl-card-top">
                        <span class="notif-co-pl-name">${escapeHtml(m.label)}</span>
                        <span class="notif-co-pl-counts"><span class="is-tgt">TGT ${m.tgtCount}</span> · <span class="is-sl">SL ${m.slCount}</span> · ${m.total}</span>
                    </div>
                    <div class="notif-meter-pl-grid notif-co-pl-grid-inner" aria-label="${escapeHtml(m.label)} Contract Over Profit and Loss">
                        <div class="notif-meter-pl-stat" title="1 Lot કુલ પ્રોફિટ (${pCount} એન્ટ્રી)">
                            <span class="notif-meter-pl-lbl">કુલ પ્રોફિટ (${pCount})</span>
                            <span class="notif-meter-pl-val ${totProfCls}">${escapeHtml(totProfTxt)}</span>
                        </div>
                        <div class="notif-meter-pl-stat" title="1 Lot કુલ લોસ (${lCount} એન્ટ્રી)">
                            <span class="notif-meter-pl-lbl">કુલ લોસ (${lCount})</span>
                            <span class="notif-meter-pl-val ${totLossCls}">${escapeHtml(totLossTxt)}</span>
                        </div>
                        <div class="notif-meter-pl-net" title="1 Lot નેટ P/L (કુલ પ્રોફિટ - કુલ લોસ)">
                            <span class="notif-meter-pl-lbl">Net (1 Lot)</span>
                            <span class="notif-meter-pl-val ${netPlCls}">${escapeHtml(netPlTxt)}</span>
                        </div>
                    </div>
                </button>
            `;
        }

        const nextSig = sigParts.join('|');
        if (grid.dataset.coPlRenderSig !== nextSig) {
            grid.dataset.coPlRenderSig = nextSig;
            grid.innerHTML = cardsHtml;
        }
    }
    window.renderNotificationContractOverModuleSummary = renderNotificationContractOverModuleSummary;

    function renderNotificationScriptLeaderboard(allNotifRows = null) {
        const container = document.getElementById('notification-script-leaderboard');
        if (!container) return;
        const Engine = window.RfAiChartsEngine;
        const rowsList = Array.isArray(allNotifRows) ? allNotifRows : [...notificationMsgLog, ...contractOverMsgLog];
        const lb = (Engine && typeof Engine.computeModuleScriptLeaderboard === 'function')
            ? Engine.computeModuleScriptLeaderboard(lifetimeAccuracyStore, rowsList)
            : { modules: [] };

        const sigParts = [];
        let html = '';
        for (const mod of lb.modules || []) {
            const rowSigs = (mod.rows || []).map(r => `${r.script}:${r.tgtCount}:${r.slCount}:${r.openCount}`).join(',');
            sigParts.push(`${mod.key}=[${rowSigs}]`);

            let rowsHtml = '';
            if (!mod.rows || mod.rows.length === 0) {
                rowsHtml = '<tr><td colspan="3" class="notif-script-lb-empty">હજુ સુધી કોઈ ડેટા નથી</td></tr>';
            } else {
                for (let idx = 0; idx < mod.rows.length; idx++) {
                    const r = mod.rows[idx];
                    const isTop = idx === 0 && r.tgtCount > 0;
                    const tipTitle = `${r.script} = ${r.tgtCount}, ${r.slCount}${r.openCount > 0 ? ` · Open ${r.openCount}` : ''}${r.resolvedCount > 0 ? ` (${r.successPct}%)` : ''}`;
                    rowsHtml += `
                        <tr class="${isTop ? 'is-top-script' : ''}" title="${escapeHtml(tipTitle)}">
                            <td class="notif-script-lb-script-name">${isTop ? '★ ' : ''}${escapeHtml(r.script)}</td>
                            <td class="is-num notif-script-lb-ok">${r.tgtCount}</td>
                            <td class="is-num notif-script-lb-fail">${r.slCount}</td>
                        </tr>
                    `;
                }
            }

            html += `
                <div class="notif-script-lb-card" data-lb-mod="${escapeHtml(mod.key)}">
                    <div class="notif-script-lb-card-head">
                        <span class="notif-script-lb-mod">${escapeHtml(mod.label)}</span>
                        <span class="notif-script-lb-mod-totals" title="કુલ Success / Unsuccess">
                            <span class="is-ok">${mod.totalTgt}</span> / <span class="is-fail">${mod.totalSl}</span>
                        </span>
                    </div>
                    <div class="notif-script-lb-scroll">
                        <table class="notif-script-lb-tbl" aria-label="${escapeHtml(mod.label)} Script Success Count">
                            <colgroup>
                                <col style="width: 54%;">
                                <col style="width: 23%;">
                                <col style="width: 23%;">
                            </colgroup>
                            <thead>
                                <tr>
                                    <th>SCRIPT NAME</th>
                                    <th class="is-num" title="Success Tips (Target Hit)">SUCCESS TIPS</th>
                                    <th class="is-num" title="Unsuccess Tips (Stop Loss Hit)">UNSUCCESS TIPS</th>
                                </tr>
                            </thead>
                            <tbody>${rowsHtml}</tbody>
                        </table>
                    </div>
                </div>
            `;
        }
        let totalResolvedTips = 0;
        for (const mod of lb.modules || []) {
            totalResolvedTips += (Number(mod.totalTgt) || 0) + (Number(mod.totalSl) || 0);
        }
        const tipsCntEl = document.querySelector('#notification-module-filters [data-notif-count="TIPS_COUNT"]');
        if (tipsCntEl) {
            tipsCntEl.textContent = String(totalResolvedTips);
        }

        const nextSig = sigParts.join('|');
        if (container.dataset.lbRenderSig === nextSig) return;
        container.dataset.lbRenderSig = nextSig;
        container.innerHTML = html;
    }
    window.renderNotificationScriptLeaderboard = renderNotificationScriptLeaderboard;

    function updateNotificationVisiblePlTotal(entries, liveLtpMap = null) {
        const countEl = document.getElementById('notif-pl-total-count');
        const valEl = document.getElementById('notif-pl-total-val');
        const metaEl = document.getElementById('notif-pl-total-meta');
        if (!valEl) return;
        const Engine = window.RfAiChartsEngine;
        const list = Array.isArray(entries) ? entries : [];
        const summary = (Engine && typeof Engine.computeVisibleNotificationsPlSummary === 'function')
            ? Engine.computeVisibleNotificationsPlSummary(list, liveLtpMap)
            : { totalPl: 0, totalProfit: 0, totalLoss: 0, countedRows: 0, profitRows: 0, lossRows: 0, statusClass: 'is-flat', formatted: '₹0' };

        if (countEl) {
            countEl.textContent = String(list.length);
        }
        if (valEl.textContent !== summary.formatted) {
            valEl.textContent = summary.formatted;
        }
        const nextCls = `notif-pl-val ${summary.statusClass}`;
        if (valEl.className !== nextCls) {
            valEl.className = nextCls;
        }
        if (metaEl) {
            if (summary.countedRows > 0) {
                const profTxt = formatNotifMeterRupee(summary.totalProfit, 'profit');
                const lossTxt = formatNotifMeterRupee(summary.totalLoss, 'loss');
                metaEl.innerHTML = `<span class="is-profit">પ્રોફિટ: ${escapeHtml(profTxt)}</span> · <span class="is-loss">લોસ: ${escapeHtml(lossTxt)}</span>`;
            } else {
                metaEl.textContent = '';
            }
        }
    }

    function syncNotificationVisiblePlTotalFromDom() {
        const tbody = document.getElementById('notification-msg-tbody');
        if (!tbody) return;
        const rows = [];
        const liveMap = new Map();
        tbody.querySelectorAll('tr[data-notif-key]').forEach(tr => {
            const key = tr.getAttribute('data-notif-key');
            const it = key ? window.__rfNotificationMap?.get(key) : null;
            if (!it) return;
            rows.push(it);
            const ltpText = tr.querySelector('.notif-ltp-val')?.textContent || '';
            const ltpNum = parseExternalLedgerNum(ltpText);
            if (Number.isFinite(ltpNum) && ltpNum > 0) {
                liveMap.set(it, ltpNum);
            }
        });
        updateNotificationVisiblePlTotal(rows, liveMap);
    }

    function buildNotifStructuredScriptHtml(it, nowMs = Date.now()) {
        const eng = window.RfAiChartsEngine;
        const parts = (eng && typeof eng.parseStructuredNotificationScriptParts === 'function')
            ? eng.parseStructuredNotificationScriptParts(it, nowMs)
            : {
                sideLabel: (String(it?.optType || '').toUpperCase() === 'PE' ? 'PUT' : 'CALL'),
                symbol: String(it?.symbolCode || it?.symbol || 'SCRIPT').toUpperCase(),
                expiryTag: String(it?.expiryTag || '').toUpperCase(),
                strike: Number(it?.optStrike) > 0 ? String(Math.round(Number(it.optStrike))) : '',
                lotText: '',
                isExpiryToday: false,
                pipeText: String(it?.contractLabel || it?.scriptName || it?.symbol || '--')
            };

        const sep = '<span class="notif-pipe" aria-hidden="true">|</span>';
        const cells = [
            `<span class="notif-seg notif-seg-side ${parts.sideLabel === 'CALL' ? 'is-call' : 'is-put'}">${escapeHtml(parts.sideLabel)}</span>`,
            sep,
            `<span class="notif-seg notif-seg-sym" title="${escapeHtml(parts.symbol)}">${escapeHtml(parts.symbol)}</span>`,
            sep,
            `<span class="notif-seg notif-seg-exp">${escapeHtml(parts.expiryTag || '--')}</span>`,
            sep,
            `<span class="notif-seg notif-seg-strike">${escapeHtml(parts.strike || '--')}</span>`,
            sep,
            `<span class="notif-seg notif-seg-lot">${escapeHtml(parts.lotText || '--')}</span>`
        ];
        if (parts.isExpiryToday) {
            cells.push(sep);
            cells.push('<span class="notif-seg notif-seg-exp-today">Exp. Today</span>');
        }
        return `<div class="notif-pipe-line${parts.isExpiryToday ? ' has-exp-today' : ''}" title="${escapeHtml(parts.pipeText)}">${cells.join('')}</div>`;
    }

    let isSyncingAllTabsToNotif = false;

    function syncAllTabSuggestionsToNotifLog() {
        if (isSyncingAllTabsToNotif) return;
        isSyncingAllTabsToNotif = true;
        try {
            // 1) Sync all open workspace panes (AI CHARTS, AI DIGITAL, Candle Chart Basic)
            try { window.RfAiCharts?.syncPanesToLedger?.(true); } catch (_) {}
            try { window.RfAiDigital?.syncPanesToLedger?.(true); } catch (_) {}
            try { window.RfCandleBasic?.syncPanesToLedger?.(true); } catch (_) {}

            // 2) Sync All-in-One Terminal signals (or hydrate today's persisted locked signals if not initialized yet)
            if (window.RahulAllInOneTerminal && typeof window.RahulAllInOneTerminal.syncAllSignalsToNotifLog === 'function') {
                try { window.RahulAllInOneTerminal.syncAllSignalsToNotifLog(); } catch (_) {}
            } else {
                try {
                    const todayKey = 'rf_aio_locked_signals_v8_' + new Date(Date.now() + 19800000).toISOString().slice(0, 10);
                    const rawAio = localStorage.getItem(todayKey);
                    if (rawAio) {
                        const parsedAio = JSON.parse(rawAio);
                        const engCharts = window.RfAiChartsEngine;
                        const batch = [];
                        for (const sig of Object.values(parsedAio || {})) {
                            if (!sig || !sig.id) continue;
                            const effStatus = sig.status || 'RUNNING';
                            const lotSize = Number(sig.lotSize) > 0
                                ? Math.round(Number(sig.lotSize))
                                : (engCharts?.resolveOptionLotSize?.(sig.symbolCode || sig.scriptName) || 0);
                            const meta = { ...sig, moduleName: 'All-in-One Terminal', lotSize };
                            const contract = String(sig.scriptName || sig.contractLabel || sig.symbolCode || '').trim();
                            const isTerm = Boolean(sig.resultLocked || /TGT|SL/i.test(effStatus));
                            const title = (isTerm && engCharts?.formatStandardHitNotificationTitle?.(effStatus, contract, meta))
                                || engCharts?.formatStandardActionNotificationTitle?.(sig.optType === 'PE' ? 'BUY PUT (PE)' : 'BUY CALL (CE)', contract, meta)
                                || `${sig.optType === 'PE' ? 'BUY PUT (PE)' : 'BUY CALL (CE)'} : ${contract} (ALL-IN-ONE TERMINAL)`;
                            batch.push({
                                ...sig,
                                sigId: sig.id,
                                lotSize,
                                moduleName: 'All-in-One Terminal',
                                aioModule: sig.module,
                                signalTimeSec: sig.candleTime,
                                status: effStatus,
                                resultText: effStatus,
                                title
                            });
                        }
                        if (batch.length > 0) upsertNotificationMsgLogBatch(batch);
                    }
                } catch (_) {}
            }

            // 3) Sync every OPEN (ACTIVE) & today IST entry already inside AI DIGITAL LIST master ledger
            const ledger = getAiDigitalMasterLedger();
            if (Array.isArray(ledger) && ledger.length > 0) {
                const todayIstKey = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
                const payloads = [];
                for (const rec of ledger) {
                    if (!rec || !rec.id) continue;
                    const recSec = Number(rec.signalTimeSec || 0);
                    const recDay = recSec > 1e8 ? new Date((recSec * 1000) + 19800000).toISOString().slice(0, 10) : '';
                    if (rec.status === 'ACTIVE' || recDay === todayIstKey) {
                        const recSrc = normalizeChartTabSource(rec.source || 'ai_digital');
                        const recTf = String(rec.interval || '5m').toLowerCase();
                        payloads.push(buildNotifPayloadFromLedgerRecord(rec, recSrc, recTf, rec.status === 'ACTIVE' ? 'NEW' : 'STATUS'));
                    }
                }
                if (payloads.length > 0) {
                    upsertNotificationMsgLogBatch(payloads);
                }
            }
        } finally {
            isSyncingAllTabsToNotif = false;
        }
    }
    window.syncAllTabSuggestionsToNotifLog = syncAllTabSuggestionsToNotifLog;

    function toggleNotificationEntryPin(notifKey) {
        const it = window.__rfNotificationMap?.get(notifKey);
        if (!it) return;
        const pinKey = getNotifPinKey(it);
        const normId = String(it.normId || it.sigId || it.id || '').trim();
        const currentlyPinned = isNotifEntryPinned(it);
        const nextPinned = !currentlyPinned;
        const nextPinnedAt = nextPinned ? Date.now() : 0;

        if (nextPinned) {
            if (pinKey) {
                pinnedNotifMap[pinKey] = {
                    pinnedAt: nextPinnedAt,
                    row: { ...it, isPinned: true, pinnedAt: nextPinnedAt }
                };
            }
        } else {
            if (pinKey) delete pinnedNotifMap[pinKey];
            if (normId) delete pinnedNotifMap[normId];
            for (const [k, rec] of Object.entries(pinnedNotifMap)) {
                const r = rec && (rec.row || rec);
                if (k === pinKey || (r && isSameNotificationEntry(r, it))) {
                    delete pinnedNotifMap[k];
                }
            }
        }
        syncPinnedKeysSetFromMap();
        savePinnedNotifMap();

        const updatePinnedFlag = (arr) => arr.map(row => {
            if (!row) return row;
            if (row === it || getNotifPinKey(row) === pinKey || isSameNotificationEntry(row, it)) {
                return { ...row, isPinned: nextPinned, pinnedAt: nextPinnedAt };
            }
            return row;
        });
        notificationMsgLog = updatePinnedFlag(notificationMsgLog);
        contractOverMsgLog = updatePinnedFlag(contractOverMsgLog);

        partitionAndPersistNotifications();
        renderNotificationMsgTable({ skipTabSync: true });
    }

    function renderNotificationMsgTable(opts = {}) {
        const tbody = document.getElementById('notification-msg-tbody');
        if (!tbody) return;
        if (!opts.skipTabSync) {
            syncAllTabSuggestionsToNotifLog();
        }
        window.__rfNotificationMap.clear();

        const rankStatus = (b) => b === 'Tgt 2 Hit' ? 5 : (b === 'Tgt 1 Hit' ? 4 : ((b === 'SL Hit' || b === 'SL 2 Hit' || b === 'SL 1 Hit') ? 2 : 1));
        for (let i = 0; i < notificationMsgLog.length; i++) {
            let item = normalizeNotificationEntry(notificationMsgLog[i], notificationMsgLog[i]);
            if (isNotifEntryPinned(item)) {
                item.isPinned = true;
            }
            const preLtpObj = resolveNotificationRowLiveLtp(item);
            if (preLtpObj.text && preLtpObj.text !== '--' && formatNotifStandardResult(item.resultText || item.status, item) === 'OPEN') {
                item.liveLtp = preLtpObj.text;
            }
            if (preLtpObj.status) {
                const curStd = formatNotifStandardResult(item.resultText || item.status, item);
                const nextStd = formatNotifStandardResult(preLtpObj.status, item);
                if (rankStatus(nextStd) > rankStatus(curStd)) {
                    const cls = nextStd.startsWith('Tgt') ? 'is-target' : (nextStd.startsWith('SL') ? 'is-sl' : 'is-open');
                    item.resultText = nextStd;
                    item.status = nextStd;
                    item.badgeClass = cls;
                    item.tgt2Hit = nextStd === 'Tgt 2 Hit' || Boolean(item.tgt2Hit);
                    item.targetHitLevel = nextStd === 'Tgt 2 Hit' ? 2 : (nextStd === 'Tgt 1 Hit' ? 1 : (Number(item.targetHitLevel) || 0));
                    item.slHitLevel = nextStd.startsWith('SL') ? 1 : (Number(item.slHitLevel) || 0);
                    if (!(Number(item.outcomeTimeSec) > 1e8)) item.outcomeTimeSec = Math.floor(Date.now() / 1000);
                    item.title = formatNotifStandardTitle(
                        nextStd,
                        item.contractLabel || item.scriptName || item.symbol,
                        item.actionLabel || (item.optType === 'PE' ? 'BUY PUT (PE)' : 'BUY CALL (CE)'),
                        { moduleName: item.moduleName, source: item.source, lotSize: item.lotSize, expiryTag: item.expiryTag, symbolCode: item.symbolCode }
                    );
                    syncNotifOutcomeBackToSourceLedger(item, nextStd, preLtpObj.num);
                }
            }
            notificationMsgLog[i] = item;
        }
        for (let i = 0; i < contractOverMsgLog.length; i++) {
            contractOverMsgLog[i] = normalizeNotificationEntry(contractOverMsgLog[i], contractOverMsgLog[i]);
            if (isNotifEntryPinned(contractOverMsgLog[i])) {
                contractOverMsgLog[i].isPinned = true;
            }
        }
        partitionAndPersistNotifications();
        sortNotificationMsgLogInPlace(notificationMsgLog);
        sortNotificationMsgLogInPlace(contractOverMsgLog);

        renderNotificationAccuracyMeter();

        const isContractOverView = notificationViewMode === 'contract_over';
        const baseList = isContractOverView ? contractOverMsgLog : notificationMsgLog;

        if (!baseList || baseList.length === 0) {
            let emptyHtml = '';
            if (isContractOverView) {
                emptyHtml = 'હજુ સુધી કોઈ Contract Over (ટાર્ગેટ / સ્ટોપલોસ હીટ) એન્ટ્રી નથી...';
            } else if (contractOverMsgLog.length > 0) {
                emptyHtml = `<div class="notif-empty-action-wrap"><span>હાલમાં કોઈ Open એન્ટ્રી નથી — ${contractOverMsgLog.length} પૂર્ણ થયેલી એન્ટ્રીઓ Contract Over ટેબમાં સેવ છે.</span><button type="button" class="aid-list-btn notif-switch-contract-over-btn" data-notif-jump-over="1">Contract Over જુઓ (${contractOverMsgLog.length})</button></div>`;
            } else {
                emptyHtml = 'No notifications generated yet...';
            }
            tbody.innerHTML = `<tr><td colspan="12" class="aid-list-empty">${emptyHtml}</td></tr>`;
            updateNotificationVisiblePlTotal([]);
            return;
        }

        const filteredEntries = notificationSelectedModules.size === 0
            ? baseList
            : baseList.filter(it => notificationSelectedModules.has(it.moduleName || getModuleDisplayName(it)));

        if (filteredEntries.length === 0) {
            const activeNames = Array.from(notificationSelectedModules).join(', ');
            const matchingOverCount = !isContractOverView
                ? contractOverMsgLog.filter(it => notificationSelectedModules.has(it.moduleName || getModuleDisplayName(it))).length
                : 0;
            const emptyFilterHtml = matchingOverCount > 0
                ? `<div class="notif-empty-action-wrap"><span>પસંદ કરેલ મોડ્યુલ (${escapeHtml(activeNames)}) માં હાલ કોઈ Open એન્ટ્રી નથી — ${matchingOverCount} એન્ટ્રીઓ Contract Over માં છે.</span><button type="button" class="aid-list-btn notif-switch-contract-over-btn" data-notif-jump-over="1">Contract Over જુઓ (${matchingOverCount})</button></div>`
                : `પસંદ કરેલ મોડ્યુલ (${escapeHtml(activeNames)}) માટે હજુ સુધી કોઈ નોટિફિકેશન નથી...`;
            tbody.innerHTML = `<tr><td colspan="12" class="aid-list-empty">${emptyFilterHtml}</td></tr>`;
            updateNotificationVisiblePlTotal([]);
            return;
        }

        const nowMs = Date.now();
        const eng = window.RfAiChartsEngine;
        const visibleLiveLtpMap = new Map();

        let html = '';
        for (let i = 0; i < filteredEntries.length; i++) {
            const it = filteredEntries[i];
            const notifKey = `notif_${i}_${it.id || Date.now()}`;
            window.__rfNotificationMap.set(notifKey, it);

            const mod = it.moduleName || 'All-in-One Terminal';
            const badgeClass = mod.includes('Candle') ? 'is-candle-basic' : (mod.includes('CHARTS') ? 'is-charts' : (mod.includes('DIGITAL') ? 'is-digital' : 'is-aio'));
            const ltpObj = resolveNotificationRowLiveLtp(it);
            const liveLtpText = ltpObj.text || it.liveLtp || it.entry || '--';
            if (ltpObj.status) {
                const curStd = formatNotifStandardResult(it.resultText || it.status, it);
                const nextStd = formatNotifStandardResult(ltpObj.status, it);
                if (rankStatus(nextStd) > rankStatus(curStd)) {
                    it.resultText = nextStd;
                    it.status = nextStd;
                    it.badgeClass = nextStd.startsWith('Tgt') ? 'is-target' : (nextStd.startsWith('SL') ? 'is-sl' : 'is-open');
                    syncNotifOutcomeBackToSourceLedger(it, nextStd, ltpObj.num);
                }
            }
            const stdResult = formatNotifStandardResult(it.resultText || it.status, it);
            if (stdResult === 'OPEN' && ltpObj.text && ltpObj.text !== '--') {
                it.liveLtp = ltpObj.text;
            }
            const resClass = stdResult.startsWith('Tgt')
                ? 'is-target'
                : (stdResult.startsWith('SL') ? 'is-sl' : 'is-open');
            const tgtDisplay = it.tgt2 && it.tgt2 !== '--' && it.tgt2 !== it.tgt1
                ? `${it.tgt1} / ${it.tgt2}`
                : (it.tgt1 || '--');
            const slDisplay = it.sl1 || it.sl || '--';
            const plInfo = (eng && typeof eng.computeNotificationOneLotPL === 'function')
                ? eng.computeNotificationOneLotPL(it, Number.isFinite(ltpObj.num) ? ltpObj.num : null)
                : { formatted: '--', statusClass: 'is-flat', tooltip: '' };
            if (Number.isFinite(ltpObj.num) && ltpObj.num > 0) {
                visibleLiveLtpMap.set(it, ltpObj.num);
            }
            const symCode = getScriptCodeForChart(it.symbolCode || it.symbol || it.scriptName || 'NIFTY') || 'NIFTY';
            const chanceNum = Number(it.possibilityPct);
            const hasChance = Number.isFinite(chanceNum) && chanceNum >= 1 && chanceNum <= 99;
            const chanceLabel = hasChance ? `${Math.round(chanceNum)}%` : '--';
            const chanceCls = !hasChance ? 'is-na' : (chanceNum >= 75 ? 'is-high' : (chanceNum >= 60 ? 'is-mid' : 'is-low'));

            const timeInfo = (eng && typeof eng.formatUniformNotificationTime === 'function')
                ? eng.formatUniformNotificationTime(it, nowMs)
                : { clockText: String(it.timeStr || '--').replace(/\bIST\b/gi, '').trim(), agoText: '', tsMs: Number(it.signalTimeSec || 0) * 1000 };

            const scriptPipeHtml = buildNotifStructuredScriptHtml(it, nowMs);
            const isPinned = isNotifEntryPinned(it);
            const pinTitle = isPinned
                ? 'Pinned — સૌથી ઉપર રહેશે અને ડિલીટ કે Contract Over માં નહીં જાય (અનપિન કરવા ક્લિક કરો)'
                : 'ટિક કરો — આ એન્ટ્રી સૌથી ઉપર પિન રાખવા અને ડિલીટથી બચાવવા';

            html += `
                <tr class="notification-row clickable-row${isPinned ? ' is-notif-pinned' : ''}" style="cursor: pointer;" data-notif-key="${notifKey}" data-notif-sym="${escapeHtml(symCode)}" data-notif-strike="${escapeHtml(String(it.optStrike || 0))}" data-notif-opttype="${escapeHtml(String(it.optType || 'CE'))}" title="Click to open Fullscreen Call/Put Chart (ESC to return)">
                    <td class="notif-date-cell">${escapeHtml(it.dateStr || '--')}</td>
                    <td class="notif-time-cell" data-notif-ts="${escapeHtml(String(timeInfo.tsMs || 0))}">
                        <span class="notif-time-clock">${escapeHtml(timeInfo.clockText)}</span>${timeInfo.agoText ? ` <span class="notif-time-ago">(${escapeHtml(timeInfo.agoText)})</span>` : ''}
                    </td>
                    <td><span class="aid-src-badge ${badgeClass}">${escapeHtml(mod)}</span></td>
                    <td class="notif-msg-cell">${scriptPipeHtml}</td>
                    <td class="notif-pin-cell" title="${escapeHtml(pinTitle)}">
                        <label class="notif-pin-label" title="${escapeHtml(pinTitle)}">
                            <input type="checkbox" class="notif-pin-checkbox" data-notif-pin-key="${notifKey}" ${isPinned ? 'checked' : ''} aria-label="Pin ${escapeHtml(it.contractLabel || it.scriptName || symCode)}">
                        </label>
                    </td>
                    <td><strong>${escapeHtml(String(it.entry || '--'))}</strong></td>
                    <td class="aid-ltp-cell notif-ltp-cell" title="${escapeHtml(it.contractLabel || it.scriptName || symCode)} · Live LTP (2-3x/sec)">
                        <span class="aid-ltp-wrap">
                            <span class="aid-ltp-val notif-ltp-val">${escapeHtml(String(liveLtpText))}</span>
                            <span class="aid-ltp-dot" aria-hidden="true"></span>
                        </span>
                    </td>
                    <td class="notif-pl-cell" title="${escapeHtml(plInfo.tooltip || '1 Lot P/L')}"><span class="notif-pl-val ${plInfo.statusClass}">${escapeHtml(plInfo.formatted || '--')}</span></td>
                    <td class="notif-col-tgt">${escapeHtml(String(tgtDisplay))}</td>
                    <td class="notif-col-sl">${escapeHtml(String(slDisplay))}</td>
                    <td><span class="aid-res-badge ${resClass}">${escapeHtml(stdResult)}</span></td>
                    <td class="notif-chance-cell"><span class="notif-chance-val ${chanceCls}">${escapeHtml(chanceLabel)}</span></td>
                </tr>
            `;
        }
        tbody.innerHTML = html;
        updateNotificationVisiblePlTotal(filteredEntries, visibleLiveLtpMap);
        if (!isContractOverView && !notifLiveOcRefreshInFlight && filteredEntries.some(x => x && formatNotifStandardResult(x.resultText || x.status, x) === 'OPEN' && Math.abs(parseExternalLedgerNum(x.liveLtp) - parseExternalLedgerNum(x.entry)) <= 0.01)) {
            setTimeout(() => { try { refreshVisibleNotificationLivePrices(); } catch (_) {} }, 50);
        }
    }
    window.renderNotificationMsgTable = renderNotificationMsgTable;

    document.addEventListener('change', (e) => {
        const pinCheckbox = e.target.closest('.notif-pin-checkbox[data-notif-pin-key]');
        if (pinCheckbox) {
            e.stopPropagation();
            const key = pinCheckbox.getAttribute('data-notif-pin-key');
            toggleNotificationEntryPin(key);
            return;
        }
        const fsExpirySel = e.target.closest('.index-expiry-select[data-notif-fs-expiry-key]');
        if (fsExpirySel) {
            e.stopPropagation();
            const headerKey = fsExpirySel.getAttribute('data-notif-fs-expiry-key');
            const headerSel = headerKey ? document.getElementById(`${headerKey}-expiry-select`) : null;
            if (headerSel) {
                headerSel.value = fsExpirySel.value;
                headerSel.dispatchEvent(new Event('change', { bubbles: true }));
            } else if (headerKey && window.__rfHeaderSelectedExpiries) {
                const istDay = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
                window.__rfHeaderSelectedExpiries[headerKey] = { id: fsExpirySel.value, day: istDay };
                try { localStorage.setItem('rf_header_expiries_v3', JSON.stringify(window.__rfHeaderSelectedExpiries)); } catch (_) {}
            }
            updateNotificationFullscreenLiveIndices(notifLastMarketPayload);
        }
    });

    document.addEventListener('click', (e) => {
        if (e.target.closest('.notif-pin-cell, .notif-pin-checkbox, .notif-pin-label')) {
            e.stopPropagation();
            return;
        }
        const jumpOverBtn = e.target.closest('.notif-switch-contract-over-btn[data-notif-jump-over]');
        if (jumpOverBtn) {
            setNotificationViewMode('contract_over');
            return;
        }
        const viewBtn = e.target.closest('.notif-filter-btn[data-notif-view]');
        if (viewBtn) {
            setNotificationViewMode(viewBtn.getAttribute('data-notif-view'));
            return;
        }
        const filterBtn = e.target.closest('.notif-filter-btn[data-notif-mod]');
        if (filterBtn) {
            toggleNotificationModuleFilter(filterBtn.getAttribute('data-notif-mod'));
            return;
        }
        const meterCard = e.target.closest('.notif-meter-card[data-notif-meter-mod]');
        if (meterCard) {
            toggleNotificationModuleFilter(meterCard.getAttribute('data-notif-meter-mod'));
            return;
        }
        const coModCard = e.target.closest('.notif-co-pl-card[data-notif-co-mod]');
        if (coModCard) {
            toggleNotificationModuleFilter(coModCard.getAttribute('data-notif-co-mod'));
            return;
        }
        const row = e.target.closest('[data-notif-key]');
        if (row) {
            const key = row.getAttribute('data-notif-key');
            const it = window.__rfNotificationMap?.get(key);
            if (it) {
                openNotificationMsgFullscreen(it);
            }
        }
    });

    function setNotificationMsgFullscreen(forceState) {
        const notifTab = document.getElementById('notification-msg-tab-content');
        const fsBtn = document.getElementById('notification-fullscreen-btn');
        if (!notifTab) return false;
        const next = typeof forceState === 'boolean'
            ? forceState
            : !notifTab.classList.contains('is-notif-fullscreen');
        notifTab.classList.toggle('is-notif-fullscreen', next);
        document.body.classList.toggle('notif-msg-fullscreen-active', next);
        if (fsBtn) {
            fsBtn.classList.toggle('is-active', next);
            fsBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
            fsBtn.setAttribute('title', next ? 'Minimize to Normal View (ESC)' : 'Maximize to Full Screen (Entries Only)');
            fsBtn.innerHTML = next
                ? '<i class="fa-solid fa-compress"></i> <span>Minimize</span>'
                : '<i class="fa-solid fa-expand"></i> <span>Maximize</span>';
        }
        if (next) {
            updateNotificationFullscreenLiveIndices(notifLastMarketPayload);
        }
        return next;
    }

    function toggleNotificationMsgFullscreen() {
        return setNotificationMsgFullscreen();
    }
    window.setNotificationMsgFullscreen = setNotificationMsgFullscreen;
    window.toggleNotificationMsgFullscreen = toggleNotificationMsgFullscreen;

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        const notifTab = document.getElementById('notification-msg-tab-content');
        if (!notifTab || !notifTab.classList.contains('is-notif-fullscreen') || notifTab.classList.contains('hidden')) return;
        const anyChartFs = document.body.classList.contains('aic-grid-fullscreen')
            || document.body.classList.contains('aid-grid-fullscreen')
            || document.body.classList.contains('ccb-grid-fullscreen')
            || Boolean(document.querySelector('.aio-nse-fs-modal:not(.hidden)'));
        if (anyChartFs) return;
        setNotificationMsgFullscreen(false);
    });

    document.addEventListener('DOMContentLoaded', () => {
        const fsBtn = document.getElementById('notification-fullscreen-btn');
        if (fsBtn) {
            fsBtn.addEventListener('click', () => {
                toggleNotificationMsgFullscreen();
            });
        }
        const refBtn = document.getElementById('notification-refresh-btn');
        if (refBtn) {
            refBtn.addEventListener('click', () => {
                try { window.RfPush?.syncRecentServerSignals?.(); } catch (_) {}
                syncAllTabSuggestionsToNotifLog();
                startBackgroundNotifLedgerScan();
                renderNotificationMsgTable({ skipTabSync: true });
                refreshVisibleNotificationLivePrices();
            });
        }
        const clrBtn = document.getElementById('notification-clear-btn');
        if (clrBtn) {
            clrBtn.addEventListener('click', () => {
                // Clear only unpinned active entries; pinned entries, Contract Over archive & Lifetime Meter remain preserved permanently
                notificationMsgLog = notificationMsgLog.filter(it => isNotifEntryPinned(it));
                saveActiveAndContractOverLogs();
                renderNotificationMsgTable({ skipTabSync: true });
            });
        }
        const lbToggleBtn = document.getElementById('notification-script-lb-toggle');
        if (lbToggleBtn) {
            lbToggleBtn.addEventListener('click', () => {
                const wrap = document.getElementById('notification-script-leaderboard-wrap');
                if (!wrap) return;
                const collapsed = wrap.classList.toggle('is-collapsed');
                lbToggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
                lbToggleBtn.textContent = collapsed ? 'ખોલો' : 'સંકેલો';
            });
        }
        renderNotificationMsgTable();
    });
})();
