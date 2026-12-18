// =========================================================================
// Rahul Finance — TradingView Lightweight Charts v5 + Apache ECharts Engine
// Custom Indicators: EMA Cross (20/60), Supertrend (7,2 + Big BUY/SELL),
// VWAP (H+L+C)/3, Bollinger Bands (20,2,SMA/EMA), Volume, Pivot Table,
// Interactive 2-Point Trend Line Drawing Tool.
// =========================================================================
(function () {
    'use strict';

    const tvChartInstances = new Map();   // containerId -> stateObj
    const echartsInstances = new Map();   // containerId -> rec
    const lockedRahulStampsCache = new Map(); // cacheKey -> Map<stampId, frozenStamp>
    const TRENDLINES_STORAGE_KEY = 'rf_chart_trendlines_v1';

    function isLightTheme() {
        return document.documentElement.getAttribute('data-theme') === 'light';
    }

    function getThemePalette() {
        const light = isLightTheme();
        return {
            light,
            bg: light ? '#ffffff' : '#090f1d',
            surface: light ? '#f8fafc' : '#0d1526',
            text: light ? '#0f172a' : '#e2e8f0',
            textMuted: light ? '#64748b' : '#94a3b8',
            grid: light ? 'rgba(15, 23, 42, 0.06)' : 'rgba(148, 163, 184, 0.08)',
            border: light ? 'rgba(15, 23, 42, 0.12)' : 'rgba(148, 163, 184, 0.18)',
            crosshair: light ? '#2563eb' : '#38bdf8',
            up: '#16a34a',
            upFill: '#22c55e',
            down: '#dc2626',
            downFill: '#ef4444'
        };
    }

    function hexToRgba(hex, alpha = 0.55) {
        const h = String(hex || '').replace('#', '').trim();
        if (h.length === 3) {
            const r = parseInt(h[0] + h[0], 16);
            const g = parseInt(h[1] + h[1], 16);
            const b = parseInt(h[2] + h[2], 16);
            return `rgba(${r}, ${g}, ${b}, ${alpha})`;
        }
        if (h.length === 6) {
            const r = parseInt(h.slice(0, 2), 16);
            const g = parseInt(h.slice(2, 4), 16);
            const b = parseInt(h.slice(4, 6), 16);
            return `rgba(${r}, ${g}, ${b}, ${alpha})`;
        }
        return hex || `rgba(34, 197, 94, ${alpha})`;
    }

    function getDefaultConfig(rawCfg = null, legacyInd = null) {
        const defaults = {
            emaCross: {
                enabled: true,
                shortLength: 20,
                longLength: 60,
                shortColor: '#22c55e',
                shortWidth: 2,
                longColor: '#ef4444',
                longWidth: 2
            },
            supertrend: {
                enabled: true,
                length: 7,
                factor: 2,
                upColor: '#22c55e',
                downColor: '#ef4444',
                width: 2,
                showSignals: true
            },
            vwap: {
                enabled: true,
                source: 'hlc3',
                color: '#facc15',
                width: 2
            },
            bb: {
                enabled: true,
                length: 20,
                mult: 2,
                maType: 'SMA',
                upperColor: '#38bdf8',
                upperWidth: 1.5,
                basisColor: '#f59e0b',
                basisWidth: 1.5,
                lowerColor: '#38bdf8',
                lowerWidth: 1.5
            },
            vol: {
                enabled: true,
                upColor: '#22c55e',
                downColor: '#ef4444',
                heightPct: 16
            },
            pivot: {
                enabled: true,
                type: 'Standard',
                timeframe: 'Auto',
                pColor: '#facc15',
                rColor: '#ef4444',
                sColor: '#22c55e',
                width: 1
            },
            rahulSetup: {
                enabled: true,
                signalMode: 'allSupertrend',
                maxCandlePts: 75,
                startTimeMin: 570,
                endTimeMin: 900,
                buyColor: '#10b981',
                sellColor: '#ef4444'
            }
        };

        const src = rawCfg && typeof rawCfg === 'object' ? rawCfg : {};
        const merged = {
            emaCross: { ...defaults.emaCross, ...(src.emaCross || {}) },
            supertrend: { ...defaults.supertrend, ...(src.supertrend || {}) },
            vwap: { ...defaults.vwap, ...(src.vwap || {}) },
            bb: { ...defaults.bb, ...(src.bb || {}) },
            vol: { ...defaults.vol, ...(src.vol || {}) },
            pivot: { ...defaults.pivot, ...(src.pivot || {}) },
            rahulSetup: { ...defaults.rahulSetup, ...(src.rahulSetup || {}) }
        };

        if (legacyInd && typeof legacyInd === 'object') {
            if (legacyInd.emaCross !== undefined) merged.emaCross.enabled = Boolean(legacyInd.emaCross);
            if (legacyInd.supertrend !== undefined) merged.supertrend.enabled = Boolean(legacyInd.supertrend);
            if (legacyInd.vwap !== undefined) merged.vwap.enabled = Boolean(legacyInd.vwap);
            if (legacyInd.bb !== undefined) merged.bb.enabled = Boolean(legacyInd.bb);
            if (legacyInd.vol !== undefined) merged.vol.enabled = Boolean(legacyInd.vol);
            if (legacyInd.pivot !== undefined) merged.pivot.enabled = Boolean(legacyInd.pivot);
            if (legacyInd.rahulSetup !== undefined) merged.rahulSetup.enabled = Boolean(legacyInd.rahulSetup);
        }

        // Clamp numeric inputs safely
        merged.emaCross.shortLength = Math.max(2, Math.min(200, Math.round(Number(merged.emaCross.shortLength) || 20)));
        merged.emaCross.longLength = Math.max(3, Math.min(400, Math.round(Number(merged.emaCross.longLength) || 60)));
        merged.emaCross.shortWidth = Math.max(1, Math.min(6, Number(merged.emaCross.shortWidth) || 2));
        merged.emaCross.longWidth = Math.max(1, Math.min(6, Number(merged.emaCross.longWidth) || 2));

        merged.supertrend.length = Math.max(2, Math.min(100, Math.round(Number(merged.supertrend.length) || 7)));
        merged.supertrend.factor = Math.max(0.5, Math.min(15, Number(merged.supertrend.factor) || 2));
        merged.supertrend.width = Math.max(1, Math.min(6, Number(merged.supertrend.width) || 2));

        merged.vwap.source = ['hlc3', 'hl2', 'ohlc4', 'close'].includes(merged.vwap.source) ? merged.vwap.source : 'hlc3';
        merged.vwap.width = Math.max(1, Math.min(6, Number(merged.vwap.width) || 2));

        merged.bb.length = Math.max(2, Math.min(200, Math.round(Number(merged.bb.length) || 20)));
        merged.bb.mult = Math.max(0.5, Math.min(6, Number(merged.bb.mult) || 2));
        merged.bb.maType = merged.bb.maType === 'EMA' ? 'EMA' : 'SMA';
        merged.bb.upperWidth = Math.max(1, Math.min(6, Number(merged.bb.upperWidth) || 1.5));
        merged.bb.basisWidth = Math.max(1, Math.min(6, Number(merged.bb.basisWidth) || 1.5));
        merged.bb.lowerWidth = Math.max(1, Math.min(6, Number(merged.bb.lowerWidth) || 1.5));

        merged.vol.heightPct = Math.max(8, Math.min(35, Math.round(Number(merged.vol.heightPct) || 16)));

        merged.pivot.type = ['Standard', 'Fibonacci', 'Camarilla'].includes(merged.pivot.type) ? merged.pivot.type : 'Standard';
        merged.pivot.timeframe = ['Auto', 'Daily', 'Weekly'].includes(merged.pivot.timeframe) ? merged.pivot.timeframe : 'Auto';
        merged.pivot.width = Math.max(1, Math.min(5, Number(merged.pivot.width) || 1));

        merged.rahulSetup.signalMode = merged.rahulSetup.signalMode === 'strict5m' ? 'strict5m' : 'allSupertrend';
        merged.rahulSetup.maxCandlePts = Math.max(5, Math.min(5000, Number(merged.rahulSetup.maxCandlePts) || 75));
        merged.rahulSetup.startTimeMin = Math.max(0, Math.min(1439, Math.round(Number(merged.rahulSetup.startTimeMin ?? 570))));
        merged.rahulSetup.endTimeMin = Math.max(1, Math.min(1440, Math.round(Number(merged.rahulSetup.endTimeMin ?? 900))));

        return merged;
    }

    function buildStructureKey(options, cfg, showVol, light) {
        return JSON.stringify([
            options.symbol || '^NSEI',
            options.interval || '5m',
            light,
            showVol,
            cfg
        ]);
    }

    function computeLocalMedian(nums) {
        if (!nums.length) return NaN;
        const sorted = nums.slice().sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    }

    function sanitizeCandlesForTv(rawCandles) {
        if (!Array.isArray(rawCandles) || rawCandles.length === 0) return [];
        const byTime = new Map();
        for (let i = 0; i < rawCandles.length; i++) {
            const c = rawCandles[i];
            if (!c) continue;
            const t = Math.floor(Number(c.time));
            const o = Number(c.open);
            const h = Number(c.high);
            const l = Number(c.low);
            const cl = Number(c.close);
            const v = Number(c.volume || 0);
            if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(o) || o <= 0 || !Number.isFinite(h) || h <= 0 || !Number.isFinite(l) || l <= 0 || !Number.isFinite(cl) || cl <= 0) {
                continue;
            }
            byTime.set(t, {
                time: t,
                open: o,
                high: Math.max(h, o, cl),
                low: Math.min(l, o, cl),
                close: cl,
                volume: Number.isFinite(v) && v >= 0 ? v : 0,
                label: c.label || ''
            });
        }
        const sorted = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
        if (sorted.length < 4) return sorted;

        // Guard against corrupt single-bar unit/spike glitches (e.g. USD 45 vs INR 158,763)
        const cleaned = [];
        const n = sorted.length;
        for (let i = 0; i < n; i++) {
            const cur = sorted[i];
            const winStart = Math.max(0, i - 5);
            const winEnd = Math.min(n - 1, i + 5);
            const neighbors = [];
            for (let j = winStart; j <= winEnd; j++) {
                if (j !== i) neighbors.push(sorted[j].close);
            }
            const med = computeLocalMedian(neighbors);
            if (!Number.isFinite(med) || med <= 0) {
                cleaned.push(cur);
                continue;
            }
            const openRatio = cur.open / med;
            const closeRatio = cur.close / med;
            const openOk = openRatio >= 0.35 && openRatio <= 3.0;
            const closeOk = closeRatio >= 0.35 && closeRatio <= 3.0;
            if (!openOk && !closeOk) continue;

            const o = openOk ? cur.open : cur.close;
            const cl = closeOk ? cur.close : cur.open;
            const bodyRef = (o + cl) / 2;
            let h = cur.high;
            let l = cur.low;
            if ((h / bodyRef) > 2.2 || (h / bodyRef) < 0.5) h = Math.max(o, cl);
            if ((l / bodyRef) < 0.45 || (l / bodyRef) > 2.0) l = Math.min(o, cl);

            cleaned.push({
                ...cur,
                open: o,
                high: Math.max(h, o, cl),
                low: Math.min(l, o, cl),
                close: cl
            });
        }

        if (cleaned.length < 5) return cleaned;

        // Intraday giant body & freak wick glitch guard
        const spacings = [];
        for (let i = 1; i < Math.min(cleaned.length, 30); i++) {
            const dt = cleaned[i].time - cleaned[i - 1].time;
            if (dt > 0) spacings.push(dt);
        }
        const medSpacing = computeLocalMedian(spacings);
        const isIntraday = !Number.isFinite(medSpacing) || medSpacing < 86400;
        if (isIntraday) {
            const m = cleaned.length;
            const maxContGap = Number.isFinite(medSpacing) && medSpacing > 0 ? medSpacing * 4 : 1800;

            // Pass 1: Repair disconnected opens & giant glitched bodies across all bars first
            for (let i = 0; i < m; i++) {
                const cur = cleaned[i];
                const prev = i > 0 ? cleaned[i - 1] : null;
                const next = i + 1 < m ? cleaned[i + 1] : null;
                const winStart = Math.max(0, i - 10);
                const winEnd = Math.min(m - 1, i + 10);
                const ranges = [];
                for (let j = winStart; j <= winEnd; j++) {
                    if (j === i) continue;
                    const r = cleaned[j].high - cleaned[j].low;
                    if (Number.isFinite(r) && r > 0) ranges.push(r);
                }
                const refP = (prev && prev.close > 0) ? prev.close : ((cur.open + cur.close) / 2);
                const rawMed = computeLocalMedian(ranges);
                const medRange = Number.isFinite(rawMed) && rawMed > 0
                    ? Math.max(rawMed, refP * 0.0004)
                    : refP * 0.0012;
                if (medRange / refP > 0.025) continue;

                const isPrevCont = Boolean(prev && (cur.time - prev.time) > 0 && (cur.time - prev.time) <= maxContGap);
                const isNextCont = Boolean(next && (next.time - cur.time) > 0 && (next.time - cur.time) <= maxContGap);
                const maxOpenGap = Math.max(medRange * 3.2, refP * 0.0045);
                const maxBodyJump = Math.max(medRange * 4.8, refP * 0.009);
                if (isPrevCont) {
                    const openJump = Math.abs(cur.open - prev.close);
                    const closeJump = Math.abs(cur.close - prev.close);
                    if (openJump > maxOpenGap && closeJump <= Math.max(medRange * 3.0, refP * 0.0045)) {
                        const openWasLow = cur.open < cur.close;
                        cur.open = prev.close;
                        if (openWasLow && cur.low < Math.min(cur.open, cur.close) - medRange * 1.5) {
                            cur.low = Math.min(cur.open, cur.close);
                        }
                        if (!openWasLow && cur.high > Math.max(cur.open, cur.close) + medRange * 1.5) {
                            cur.high = Math.max(cur.open, cur.close);
                        }
                    } else if (closeJump > maxBodyJump && openJump <= maxOpenGap) {
                        const nextReverted = isNextCont && Math.abs(next.close - prev.close) <= maxOpenGap;
                        const extremeLast = (i === m - 1) && closeJump > Math.max(medRange * 6.0, refP * 0.015);
                        if (nextReverted || extremeLast) {
                            const closeWasHigh = cur.close > cur.open;
                            cur.close = cur.open;
                            if (closeWasHigh) cur.high = Math.max(cur.open, cur.close);
                            else cur.low = Math.min(cur.open, cur.close);
                        }
                    } else if (openJump > maxBodyJump && closeJump > maxBodyJump && isNextCont) {
                        if (Math.abs(next.close - prev.close) <= maxOpenGap) {
                            cur.open = prev.close;
                            cur.close = (prev.close + next.open) / 2;
                            cur.high = Math.max(cur.open, cur.close);
                            cur.low = Math.min(cur.open, cur.close);
                        }
                    }
                }
                cur.high = Math.max(cur.high, cur.open, cur.close);
                cur.low = Math.min(cur.low, cur.open, cur.close);
            }

            // Pass 2: Freak wick clamp using neighbor BODY confirmation (runs after all bodies are repaired)
            for (let i = 0; i < m; i++) {
                const cur = cleaned[i];
                const prev = i > 0 ? cleaned[i - 1] : null;
                const next = i + 1 < m ? cleaned[i + 1] : null;
                const bodyTop = Math.max(cur.open, cur.close);
                const bodyBot = Math.min(cur.open, cur.close);
                const bodyRef = (cur.open + cur.close) / 2;
                const body = Math.max(0, bodyTop - bodyBot);

                const winStart = Math.max(0, i - 10);
                const winEnd = Math.min(m - 1, i + 10);
                const ranges = [];
                for (let j = winStart; j <= winEnd; j++) {
                    if (j === i) continue;
                    const r = cleaned[j].high - cleaned[j].low;
                    if (Number.isFinite(r) && r > 0) ranges.push(r);
                }
                const rawMed = computeLocalMedian(ranges);
                const medRange = Number.isFinite(rawMed) && rawMed > 0
                    ? Math.max(rawMed, bodyRef * 0.0004)
                    : bodyRef * 0.0012;
                if (medRange / bodyRef > 0.025) continue;

                const maxNormalWick = Math.max(medRange * 3.0, body * 3.5, bodyRef * 0.0025);
                const clampCap = Math.max(medRange * 1.25, body * 1.0, bodyRef * 0.001);
                const upperWick = cur.high - bodyTop;
                if (upperWick > maxNormalWick) {
                    const conf = bodyTop + upperWick * 0.40;
                    const prevConf = prev && Math.max(prev.open, prev.close) >= conf;
                    const nextConf = next && Math.max(next.open, next.close) >= conf;
                    if (!prevConf && !nextConf) {
                        cur.high = bodyTop + Math.min(upperWick, clampCap);
                    }
                }
                const lowerWick = bodyBot - cur.low;
                if (lowerWick > maxNormalWick) {
                    const conf = bodyBot - lowerWick * 0.40;
                    const prevConf = prev && Math.min(prev.open, prev.close) <= conf;
                    const nextConf = next && Math.min(next.open, next.close) <= conf;
                    if (!prevConf && !nextConf) {
                        cur.low = Math.max(bodyRef * 0.5, bodyBot - Math.min(lowerWick, clampCap));
                    }
                }
            }
        }
        return cleaned;
    }

    // Fallback Math Implementations if app.js globals aren't ready yet
    function localEma(values, period) {
        const out = new Array(values.length).fill(null);
        if (values.length < period || period <= 0) return out;
        const k = 2 / (period + 1);
        let sum = 0;
        for (let i = 0; i < period; i++) sum += values[i];
        let ema = sum / period;
        out[period - 1] = ema;
        for (let i = period; i < values.length; i++) {
            ema = (values[i] - ema) * k + ema;
            out[i] = ema;
        }
        return out;
    }

    function localBB(candles, period = 20, mult = 2, maType = 'SMA') {
        const upper = new Array(candles.length).fill(null);
        const middle = new Array(candles.length).fill(null);
        const lower = new Array(candles.length).fill(null);
        const closes = candles.map(c => c.close);
        const emaArr = maType === 'EMA' ? localEma(closes, period) : null;
        for (let i = period - 1; i < candles.length; i++) {
            let sum = 0;
            for (let j = i - period + 1; j <= i; j++) sum += candles[j].close;
            const sma = sum / period;
            const basis = maType === 'EMA' && emaArr && emaArr[i] !== null ? emaArr[i] : sma;
            let sq = 0;
            for (let j = i - period + 1; j <= i; j++) {
                const d = candles[j].close - basis;
                sq += d * d;
            }
            const std = Math.sqrt(sq / period);
            middle[i] = basis;
            upper[i] = basis + mult * std;
            lower[i] = basis - mult * std;
        }
        return { upper, middle, lower };
    }

    function localSupertrend(candles, length = 7, factor = 2) {
        const n = candles.length;
        const line = new Array(n).fill(null);
        const dir = new Array(n).fill(1);
        const signals = [];
        if (n < 2) return { line, dir, signals };

        const tr = new Array(n).fill(0);
        for (let i = 0; i < n; i++) {
            const c = candles[i];
            const prevClose = i > 0 ? candles[i - 1].close : c.close;
            tr[i] = Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
        }

        // Wilder ATR
        const atr = new Array(n).fill(null);
        const p = Math.max(1, Math.min(length, n));
        let sum = 0;
        for (let i = 0; i < p; i++) sum += tr[i];
        atr[p - 1] = sum / p;
        for (let i = p; i < n; i++) {
            atr[i] = ((atr[i - 1] * (p - 1)) + tr[i]) / p;
        }

        const fUpper = new Array(n).fill(0);
        const fLower = new Array(n).fill(0);

        for (let i = p - 1; i < n; i++) {
            const hl2 = (candles[i].high + candles[i].low) / 2;
            const basicUpper = hl2 + factor * atr[i];
            const basicLower = hl2 - factor * atr[i];

            if (i === p - 1) {
                fUpper[i] = basicUpper;
                fLower[i] = basicLower;
                dir[i] = candles[i].close >= hl2 ? 1 : -1;
                line[i] = dir[i] === 1 ? fLower[i] : fUpper[i];
                continue;
            }

            fUpper[i] = (basicUpper < fUpper[i - 1] || candles[i - 1].close > fUpper[i - 1]) ? basicUpper : fUpper[i - 1];
            fLower[i] = (basicLower > fLower[i - 1] || candles[i - 1].close < fLower[i - 1]) ? basicLower : fLower[i - 1];

            let curDir = dir[i - 1];
            if (curDir === 1) {
                if (candles[i].close < fLower[i]) curDir = -1;
            } else {
                if (candles[i].close > fUpper[i]) curDir = 1;
            }

            dir[i] = curDir;
            line[i] = curDir === 1 ? fLower[i] : fUpper[i];

            if (curDir !== dir[i - 1]) {
                signals.push({
                    index: i,
                    time: candles[i].time,
                    type: curDir === 1 ? 'BUY' : 'SELL',
                    price: candles[i].close,
                    stopLevel: line[i],
                    label: candles[i].label || ''
                });
            }
        }
        return { line, dir, signals };
    }

    function localVwap(candles, source = 'hlc3') {
        const out = new Array(candles.length).fill(null);
        let curDayKey = null;
        let cumPV = 0;
        let cumV = 0;
        let cumP = 0;
        let count = 0;
        for (let i = 0; i < candles.length; i++) {
            const c = candles[i];
            const dayKey = Math.floor((c.time + 19800) / 86400);
            if (dayKey !== curDayKey) {
                curDayKey = dayKey;
                cumPV = 0;
                cumV = 0;
                cumP = 0;
                count = 0;
            }
            let srcPrice;
            if (source === 'hl2') srcPrice = (c.high + c.low) / 2;
            else if (source === 'ohlc4') srcPrice = (c.open + c.high + c.low + c.close) / 4;
            else if (source === 'close') srcPrice = c.close;
            else srcPrice = (c.high + c.low + c.close) / 3;

            const vol = Number(c.volume || 0);
            cumP += srcPrice;
            count += 1;
            if (vol > 0) {
                cumPV += srcPrice * vol;
                cumV += vol;
            }
            out[i] = cumV > 0 ? cumPV / cumV : cumP / Math.max(1, count);
        }
        return out;
    }

    function localPivots(candles, type = 'Standard', timeframe = 'Auto') {
        if (!candles || candles.length === 0) return null;
        const last = candles[candles.length - 1];
        const curDay = Math.floor((last.time + 19800) / 86400);
        const prevCandles = timeframe === 'Weekly'
            ? candles.slice(Math.max(0, candles.length - 60), Math.max(1, candles.length - 12))
            : candles.filter(c => Math.floor((c.time + 19800) / 86400) < curDay);

        let srcBars = prevCandles;
        if (srcBars.length > 0 && timeframe !== 'Weekly') {
            const prevDay = Math.floor((srcBars[srcBars.length - 1].time + 19800) / 86400);
            const oneDayBars = srcBars.filter(c => Math.floor((c.time + 19800) / 86400) === prevDay);
            if (oneDayBars.length > 0) srcBars = oneDayBars;
        }
        if (srcBars.length === 0) {
            srcBars = candles.slice(0, Math.max(1, candles.length - 1));
        }

        let H = -Infinity, L = Infinity, C = srcBars[srcBars.length - 1].close;
        for (const b of srcBars) {
            if (b.high > H) H = b.high;
            if (b.low < L) L = b.low;
        }
        if (!Number.isFinite(H) || !Number.isFinite(L)) return null;
        const R = Math.max(0.0001, H - L);
        const P = (H + L + C) / 3;

        if (type === 'Fibonacci') {
            return {
                type, P,
                R1: P + 0.382 * R, R2: P + 0.618 * R, R3: P + 1.0 * R,
                S1: P - 0.382 * R, S2: P - 0.618 * R, S3: P - 1.0 * R
            };
        }
        if (type === 'Camarilla') {
            return {
                type, P,
                R1: C + R * 1.1 / 12, R2: C + R * 1.1 / 6, R3: C + R * 1.1 / 4,
                S1: C - R * 1.1 / 12, S2: C - R * 1.1 / 6, S3: C - R * 1.1 / 4
            };
        }
        return {
            type: 'Standard', P,
            R1: 2 * P - L, R2: P + R, R3: H + 2 * (P - L),
            S1: 2 * P - H, S2: P - R, S3: L - 2 * (H - P)
        };
    }

    const istHourMinFormatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    });

    function getIstMinutesOfDay(unixSec) {
        const d = new Date(Number(unixSec) * 1000);
        if (!Number.isFinite(d.getTime())) return -1;
        const parts = istHourMinFormatter.formatToParts(d);
        let h = 0;
        let m = 0;
        for (let i = 0; i < parts.length; i++) {
            if (parts[i].type === 'hour') h = Number(parts[i].value);
            else if (parts[i].type === 'minute') m = Number(parts[i].value);
        }
        if (h === 24) h = 0;
        return h * 60 + m;
    }

    /**
     * RAHUL'S INDICATOR (5-Min Timeframe Strategy)
     * Logic: Supertrend (7, 2) + EMA Cross (20, 60) + Confirmation Candle Breakout
     * Output: Static Entry, Target (1:1, 1:2) & Stop-Loss Stamp Window on Chart
     */
    function calculateRahulsIndicator(candles, ema20Array, ema60Array, supertrendArray, opts = {}) {
        const markers = [];      // Buy/Sell markers
        const staticStamps = []; // Fixed Static Stamp Windows

        if (!Array.isArray(candles) || candles.length < 3) {
            return { markers, staticStamps };
        }

        // Normalize supertrendArray if caller passed { line, dir } instead of [{ time, value, direction }]
        let stNormalized = supertrendArray;
        if (supertrendArray && !Array.isArray(supertrendArray) && Array.isArray(supertrendArray.line) && Array.isArray(supertrendArray.dir)) {
            stNormalized = candles.map((c, idx) => ({
                time: c.time,
                value: supertrendArray.line[idx],
                direction: supertrendArray.dir[idx]
            }));
        }
        if (!Array.isArray(stNormalized)) {
            return { markers, staticStamps };
        }

        const n = candles.length;
        const closes = candles.map(c => Number(c.close) || 0);
        const signalMode = opts.signalMode === 'strict5m' ? 'strict5m' : 'allSupertrend';
        const maxCandlePts = Number.isFinite(Number(opts.maxCandlePts)) && Number(opts.maxCandlePts) > 0
            ? Number(opts.maxCandlePts)
            : 75;
        const startMin = Number.isFinite(Number(opts.startTimeMin)) ? Number(opts.startTimeMin) : 570;
        const endMin = Number.isFinite(Number(opts.endTimeMin)) ? Number(opts.endTimeMin) : 900;
        const buyColor = opts.buyColor || '#10b981';
        const sellColor = opts.sellColor || '#ef4444';
        const decDigits = Number.isFinite(Number(opts.decimals)) ? Number(opts.decimals) : 2;
        const interval = String(opts.interval || '5m').toLowerCase();
        const isIntraday = !['1d', '1y', '1wk', '1mo'].includes(interval);
        const symUpper = String(opts.symbol || '').trim().toUpperCase();
        const isGoldOrSilverInr = symUpper === 'GOLD_INR' || symUpper === 'SILVER_INR' || symUpper === 'GOLD' || symUpper === 'SILVER'
            || symUpper === 'GOLDM_INR' || symUpper === 'SILVERM_INR' || symUpper === 'GOLDM' || symUpper === 'SILVERM'
            || symUpper === 'GOLD (₹)' || symUpper === 'SILVER (₹)' || symUpper === 'GOLD MINI (₹)' || symUpper === 'SILVER MINI (₹)';
        const isSensexBand = symUpper === '^BSESN' || symUpper === 'SENSEX';
        const isNiftyBankBand = symUpper === '^NSEI' || symUpper === 'NIFTY' || symUpper === 'NIFTY 50' || symUpper === 'NIFTY50'
            || symUpper === '^NSEBANK' || symUpper === 'BANKNIFTY' || symUpper === 'BANK NIFTY';
        const isIndexSymbol = isSensexBand || isNiftyBankBand;
        const minCommodityPts = 500;
        const maxCommodityPts = 1000;
        const minSensexPts = 300;
        const maxSensexPts = 500;
        const minIndexPts = 50;
        const maxIndexPts = 100;

        // Always maintain EMA(20), EMA(60), VWAP, RSI(14), ATR(14), ATR Baseline(20), ER(10) & Volume SMA(20)
        // for strict 3-category Confluence (Trend + Momentum + Volume) and Sideways/Volatility filtering.
        const effEma20 = (Array.isArray(ema20Array) && ema20Array.length === n) ? ema20Array : localEma(closes, 20);
        const effEma60 = (Array.isArray(ema60Array) && ema60Array.length === n) ? ema60Array : localEma(closes, 60);
        const effVwap = localVwap(candles, 'hlc3');

        const localAtr14 = new Array(n).fill(null);
        const localAtrAvg20 = new Array(n).fill(null);
        let trSum = 0;
        for (let i = 0; i < n; i++) {
            const c = candles[i];
            const prevClose = i > 0 ? candles[i - 1].close : c.open;
            const tr = Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
            if (i < 14) {
                trSum += tr;
                if (i === 13) localAtr14[i] = trSum / 14;
            } else {
                localAtr14[i] = ((localAtr14[i - 1] * 13) + tr) / 14;
            }
        }
        for (let i = 0; i < n; i++) {
            let aSum = 0;
            let aCnt = 0;
            for (let j = Math.max(0, i - 19); j <= i; j++) {
                if (Number.isFinite(localAtr14[j]) && localAtr14[j] > 0) {
                    aSum += localAtr14[j];
                    aCnt++;
                }
            }
            if (aCnt >= 8) localAtrAvg20[i] = aSum / aCnt;
        }

        const localRsi14 = new Array(n).fill(null);
        if (n > 14) {
            let gSum = 0;
            let lSum = 0;
            for (let i = 1; i <= 14; i++) {
                const diff = closes[i] - closes[i - 1];
                if (diff >= 0) gSum += diff;
                else lSum -= diff;
            }
            let avgG = gSum / 14;
            let avgL = lSum / 14;
            localRsi14[14] = avgL === 0 ? 100 : (100 - 100 / (1 + avgG / avgL));
            for (let i = 15; i < n; i++) {
                const diff = closes[i] - closes[i - 1];
                avgG = (avgG * 13 + (diff > 0 ? diff : 0)) / 14;
                avgL = (avgL * 13 + (diff < 0 ? -diff : 0)) / 14;
                localRsi14[i] = avgL === 0 ? 100 : (100 - 100 / (1 + avgG / avgL));
            }
        }

        const localEr10 = new Array(n).fill(null);
        for (let i = 10; i < n; i++) {
            const netChg = Math.abs(closes[i] - closes[i - 10]);
            let path = 0;
            for (let j = i - 9; j <= i; j++) path += Math.abs(closes[j] - closes[j - 1]);
            localEr10[i] = path > 0 ? (netChg / path) : 0;
        }

        const localVolSma20 = new Array(n).fill(null);
        {
            let vSum = 0;
            for (let i = 0; i < n; i++) {
                vSum += Math.max(0, Number(candles[i].volume) || 0);
                if (i >= 20) vSum -= Math.max(0, Number(candles[i - 20].volume) || 0);
                if (i >= 19) localVolSma20[i] = vSum / 20;
            }
        }

        const checkBreakout = (barIdx, isCallDir, lookback = 3) => {
            if (barIdx < 2 || !candles[barIdx]) return false;
            let maxC = -Infinity;
            let minC = Infinity;
            for (let j = Math.max(0, barIdx - lookback); j < barIdx; j++) {
                const cl = Number(candles[j]?.close);
                if (Number.isFinite(cl)) {
                    if (cl > maxC) maxC = cl;
                    if (cl < minC) minC = cl;
                }
            }
            if (!Number.isFinite(maxC) || !Number.isFinite(minC) || maxC <= minC) return true;
            return isCallDir ? (candles[barIdx].close > maxC) : (candles[barIdx].close < minC);
        };

        const passesConfluenceAndBreakout = (barIdx, isCallDir) => {
            const c = candles[barIdx];
            const st = stNormalized[barIdx];
            if (!c || !st || !Number.isFinite(st.value)) return false;

            // Rule 1: Time & Volatility Filter
            const tMin = getIstMinutesOfDay(c.time);
            if (isIndexSymbol && isIntraday && tMin >= 690 && tMin < 810) return false; // 11:30 AM – 1:30 PM IST Chop Block
            const barRange = Math.max(1e-6, c.high - c.low);
            const effAtr = (Number.isFinite(localAtr14[barIdx]) && localAtr14[barIdx] > 0) ? localAtr14[barIdx] : barRange;
            const atrBase = localAtrAvg20[barIdx];
            if (Number.isFinite(atrBase) && atrBase > 0 && effAtr < atrBase * 0.72) return false;
            const erVal = localEr10[barIdx];
            if (Number.isFinite(erVal) && erVal < 0.20) return false;

            // Rule 2 Category 1 — Trend (Supertrend + VWAP + EMA20/60)
            const vw = effVwap[barIdx];
            const e20 = effEma20[barIdx];
            const e60 = effEma60[barIdx];
            if (isCallDir) {
                if (st.direction !== 1 || c.close <= st.value) return false;
                if (Number.isFinite(vw) && c.close <= vw) return false;
                if (Number.isFinite(e20) && c.close < e20) return false;
                if (Number.isFinite(e20) && Number.isFinite(e60) && e20 < e60 && c.close <= e60) return false;
            } else {
                if (st.direction !== -1 || c.close >= st.value) return false;
                if (Number.isFinite(vw) && c.close >= vw) return false;
                if (Number.isFinite(e20) && c.close > e20) return false;
                if (Number.isFinite(e20) && Number.isFinite(e60) && e20 > e60 && c.close >= e60) return false;
            }

            // Rule 2 Category 2 — Momentum (Directional close + RSI(14))
            const closePos = (c.close - c.low) / barRange;
            const rsiVal = localRsi14[barIdx];
            if (isCallDir) {
                if (c.close <= c.open || closePos < 0.52) return false;
                if (Number.isFinite(rsiVal) && rsiVal < 50) return false;
            } else {
                if (c.close >= c.open || closePos > 0.48) return false;
                if (Number.isFinite(rsiVal) && rsiVal > 50) return false;
            }

            // Rule 2 Category 3 — Volume / Institutional Participation
            const vAvg = localVolSma20[barIdx];
            const curVol = Number(c.volume) || 0;
            const hasRealVol = Number.isFinite(vAvg) && vAvg > 0 && curVol > 0;
            const bodyRatio = Math.abs(c.close - c.open) / barRange;
            if (hasRealVol) {
                if (curVol / vAvg < 1.0) return false;
            } else {
                if (bodyRatio < 0.40 || barRange < effAtr * 0.75) return false;
            }

            // Rule 3 — Option Greeks (Delta & Gamma): Breakout ONLY, NOT counter-trend reversal
            return checkBreakout(barIdx, isCallDir, 3);
        };

        const resolveCommodityTargets = (isCallDir, entryPrice, rawRisk, barIdx) => {
            if (isGoldOrSilverInr) {
                const atrVal = Number(localAtr14[barIdx]) || 0;
                const potentialPts = Math.max(atrVal * 2.8, rawRisk * 2.2);
                if (atrVal < 160 || potentialPts < minCommodityPts) return null;
                const t1Pts = Math.round(Math.min(750, Math.max(minCommodityPts, atrVal * 2.4)));
                const t2Pts = Math.round(Math.min(maxCommodityPts, Math.max(t1Pts + 200, atrVal * 3.8)));
                return {
                    t1: Number((isCallDir ? (entryPrice + t1Pts) : (entryPrice - t1Pts)).toFixed(decDigits)),
                    t2: Number((isCallDir ? (entryPrice + t2Pts) : (entryPrice - t2Pts)).toFixed(decDigits))
                };
            }
            if (isSensexBand) {
                const atrVal = Number(localAtr14[barIdx]) || 0;
                const potentialPts = Math.max(atrVal * 2.6, rawRisk * 2.1);
                if (atrVal < 75 || potentialPts < minSensexPts) return null;
                const t1Pts = Number(Math.min(400, Math.max(minSensexPts, atrVal * 2.2)).toFixed(decDigits));
                const t2Pts = Number(Math.min(maxSensexPts, Math.max(t1Pts + 80, atrVal * 3.2)).toFixed(decDigits));
                return {
                    t1: Number((isCallDir ? (entryPrice + t1Pts) : (entryPrice - t1Pts)).toFixed(decDigits)),
                    t2: Number((isCallDir ? (entryPrice + t2Pts) : (entryPrice - t2Pts)).toFixed(decDigits))
                };
            }
            if (isNiftyBankBand) {
                const atrVal = Number(localAtr14[barIdx]) || 0;
                const potentialPts = Math.max(atrVal * 2.6, rawRisk * 2.0);
                if (atrVal < 15 || potentialPts < minIndexPts) return null;
                const t1Pts = Number(Math.min(75, Math.max(minIndexPts, atrVal * 1.8)).toFixed(decDigits));
                const t2Pts = Number(Math.min(maxIndexPts, Math.max(t1Pts + 15, atrVal * 2.8)).toFixed(decDigits));
                return {
                    t1: Number((isCallDir ? (entryPrice + t1Pts) : (entryPrice - t1Pts)).toFixed(decDigits)),
                    t2: Number((isCallDir ? (entryPrice + t2Pts) : (entryPrice - t2Pts)).toFixed(decDigits))
                };
            }
            if (rawRisk <= 0) return null;
            return {
                t1: Number((isCallDir ? (entryPrice + rawRisk) : (entryPrice - rawRisk)).toFixed(decDigits)),
                t2: Number((isCallDir ? (entryPrice + rawRisk * 2) : (entryPrice - rawRisk * 2)).toFixed(decDigits))
            };
        };

        // Rule 4: Zero Repainting — signals fire strictly on Candle Close by default (excludeLastBar !== false)
        const excludeLastBar = opts.excludeLastBar !== false;
        const maxSignalIdx = excludeLastBar ? candles.length - 2 : candles.length - 1;
        const maxConfirmIdx = excludeLastBar ? candles.length - 2 : candles.length - 1;

        for (let idx = 1; idx <= maxSignalIdx; idx++) {
            const sigCandle = candles[idx];
            const sigST = stNormalized[idx];
            const prevST = stNormalized[idx - 1];
            if (!sigCandle || !sigST || !prevST) continue;
            if (!Number.isFinite(sigST.value)) continue;

            const isBullishFlip = (prevST.direction === -1 && sigST.direction === 1);
            const isBearishFlip = (prevST.direction === 1 && sigST.direction === -1);
            if (!isBullishFlip && !isBearishFlip) continue;

            const ema20 = effEma20[idx];
            const ema60 = effEma60[idx];
            const hasEma = Number.isFinite(ema20) && Number.isFinite(ema60);
            const isEmaBullish = hasEma && (ema20 > ema60);
            const isEmaBearish = hasEma && (ema20 < ema60);

            const timeInMinutes = getIstMinutesOfDay(sigCandle.time);
            const isMarketTimeValid = (timeInMinutes >= startMin && timeInMinutes <= endMin);
            const candleSize = sigCandle.high - sigCandle.low;
            const isSizeValid = (candleSize > 0 && candleSize <= maxCandlePts);

            if (signalMode === 'strict5m') {
                if (!hasEma || !isMarketTimeValid || !isSizeValid) continue;
                const nextCandle = (idx + 1 <= maxConfirmIdx) ? candles[idx + 1] : null;
                if (!nextCandle) continue;

                if (isBullishFlip && isEmaBullish && passesConfluenceAndBreakout(idx, true)) {
                    markers.push({
                        time: sigCandle.time,
                        position: 'aboveBar',
                        color: buyColor,
                        shape: 'arrowUp',
                        size: 2,
                        text: 'BUY'
                    });
                    if (nextCandle.high > sigCandle.high) {
                        const entryPrice = Number(sigCandle.high.toFixed(decDigits));
                        const stopLoss = Number(sigST.value.toFixed(decDigits));
                        const risk = entryPrice - stopLoss;
                        const tgts = resolveCommodityTargets(true, entryPrice, risk, idx);
                        if (risk > 0 && tgts) {
                            const target1 = tgts.t1;
                            const target2 = tgts.t2;
                            staticStamps.push({
                                id: `STAMP_CALL_${sigCandle.time}`,
                                time: nextCandle.time,
                                signalTime: sigCandle.time,
                                price: entryPrice,
                                type: 'CALL BUY',
                                is5mSetup: true,
                                color: buyColor,
                                entry: entryPrice,
                                sl: stopLoss,
                                t1: target1,
                                t2: target2,
                                labelText: `🟢 CALL BUY\nEntry: ${entryPrice}\nT1: ${target1} | T2: ${target2}\nSL: ${stopLoss}`
                            });
                        }
                    }
                } else if (isBearishFlip && isEmaBearish && passesConfluenceAndBreakout(idx, false)) {
                    markers.push({
                        time: sigCandle.time,
                        position: 'aboveBar',
                        color: sellColor,
                        shape: 'arrowDown',
                        size: 2,
                        text: 'SELL'
                    });
                    if (nextCandle.low < sigCandle.low) {
                        const entryPrice = Number(sigCandle.low.toFixed(decDigits));
                        const stopLoss = Number(sigST.value.toFixed(decDigits));
                        const risk = stopLoss - entryPrice;
                        const tgts = resolveCommodityTargets(false, entryPrice, risk, idx);
                        if (risk > 0 && tgts) {
                            const target1 = tgts.t1;
                            const target2 = tgts.t2;
                            staticStamps.push({
                                id: `STAMP_PUT_${sigCandle.time}`,
                                time: nextCandle.time,
                                signalTime: sigCandle.time,
                                price: entryPrice,
                                type: 'PUT BUY',
                                is5mSetup: true,
                                color: sellColor,
                                entry: entryPrice,
                                sl: stopLoss,
                                t1: target1,
                                t2: target2,
                                labelText: `🔴 PUT BUY\nEntry: ${entryPrice}\nT1: ${target1} | T2: ${target2}\nSL: ${stopLoss}`
                            });
                        }
                    }
                }
                continue;
            }

            // ALL SUPERTREND BREAKOUT MODE:
            // Wait until Trend + Momentum + Volume + Breakout confirm cleanly (avoid premature V-bottom reversals)
            const isCallDir = isBullishFlip;
            let confirmedIdx = -1;
            const searchEnd = Math.min(idx + 14, maxSignalIdx);
            for (let k = idx; k <= searchEnd; k++) {
                if (stNormalized[k]?.direction !== (isCallDir ? 1 : -1)) break;
                if (passesConfluenceAndBreakout(k, isCallDir)) {
                    const cBar = candles[k];
                    const stBar = stNormalized[k];
                    const rawTestEntry = cBar.close;
                    const testSl = stBar.value;
                    const testRisk = isCallDir ? (rawTestEntry - testSl) : (testSl - rawTestEntry);
                    if (testRisk > 0 && resolveCommodityTargets(isCallDir, rawTestEntry, testRisk, k)) {
                        confirmedIdx = k;
                        break;
                    }
                }
            }
            if (confirmedIdx < 0) continue;

            const confCandle = candles[confirmedIdx];
            const confST = stNormalized[confirmedIdx];
            const confE20 = effEma20[confirmedIdx];
            const confE60 = effEma60[confirmedIdx];
            const confEmaBull = Number.isFinite(confE20) && Number.isFinite(confE60) && confE20 > confE60;
            const confEmaBear = Number.isFinite(confE20) && Number.isFinite(confE60) && confE20 < confE60;
            const confMin = getIstMinutesOfDay(confCandle.time);
            const confTimeValid = confMin >= startMin && confMin <= endMin;
            const confSizeValid = (confCandle.high - confCandle.low) > 0 && (confCandle.high - confCandle.low) <= maxCandlePts;

            if (isCallDir) {
                markers.push({
                    time: confCandle.time,
                    position: 'aboveBar',
                    color: buyColor,
                    shape: 'arrowUp',
                    size: 2,
                    text: 'BUY'
                });

                let confirmCandle = null;
                for (let k = confirmedIdx + 1; k <= Math.min(confirmedIdx + 3, maxConfirmIdx); k++) {
                    if (stNormalized[k]?.direction !== 1) break;
                    if (candles[k].high > confCandle.high) {
                        confirmCandle = candles[k];
                        break;
                    }
                }
                const rawEntry = confirmCandle ? confCandle.high : confCandle.close;
                const anchorTime = confirmCandle ? confirmCandle.time : confCandle.time;
                const entryPrice = Number(rawEntry.toFixed(decDigits));
                const stopLoss = Number(confST.value.toFixed(decDigits));
                const risk = entryPrice - stopLoss;
                const tgts = resolveCommodityTargets(true, entryPrice, risk, confirmedIdx);

                if (risk > 0 && tgts) {
                    const target1 = tgts.t1;
                    const target2 = tgts.t2;
                    const is5mSetup = Boolean(confEmaBull && confTimeValid && confSizeValid);
                    staticStamps.push({
                        id: `STAMP_CALL_${confCandle.time}`,
                        time: anchorTime,
                        signalTime: confCandle.time,
                        price: entryPrice,
                        type: 'CALL BUY',
                        is5mSetup,
                        color: buyColor,
                        entry: entryPrice,
                        sl: stopLoss,
                        t1: target1,
                        t2: target2,
                        labelText: `🟢 CALL BUY${is5mSetup ? ' ★' : ''}\nEntry: ${entryPrice}\nT1: ${target1} | T2: ${target2}\nSL: ${stopLoss}`
                    });
                }
            } else {
                markers.push({
                    time: confCandle.time,
                    position: 'aboveBar',
                    color: sellColor,
                    shape: 'arrowDown',
                    size: 2,
                    text: 'SELL'
                });

                let confirmCandle = null;
                for (let k = confirmedIdx + 1; k <= Math.min(confirmedIdx + 3, maxConfirmIdx); k++) {
                    if (stNormalized[k]?.direction !== -1) break;
                    if (candles[k].low < confCandle.low) {
                        confirmCandle = candles[k];
                        break;
                    }
                }
                const rawEntry = confirmCandle ? confCandle.low : confCandle.close;
                const anchorTime = confirmCandle ? confirmCandle.time : confCandle.time;
                const entryPrice = Number(rawEntry.toFixed(decDigits));
                const stopLoss = Number(confST.value.toFixed(decDigits));
                const risk = stopLoss - entryPrice;
                const tgts = resolveCommodityTargets(false, entryPrice, risk, confirmedIdx);

                if (risk > 0 && tgts) {
                    const target1 = tgts.t1;
                    const target2 = tgts.t2;
                    const is5mSetup = Boolean(confEmaBear && confTimeValid && confSizeValid);
                    staticStamps.push({
                        id: `STAMP_PUT_${confCandle.time}`,
                        time: anchorTime,
                        signalTime: confCandle.time,
                        price: entryPrice,
                        type: 'PUT BUY',
                        is5mSetup,
                        color: sellColor,
                        entry: entryPrice,
                        sl: stopLoss,
                        t1: target1,
                        t2: target2,
                        labelText: `🔴 PUT BUY${is5mSetup ? ' ★' : ''}\nEntry: ${entryPrice}\nT1: ${target1} | T2: ${target2}\nSL: ${stopLoss}`
                    });
                }
            }
        }

        return { markers, staticStamps };
    }

    function evaluateCandleStampStatus(stamp, candles) {
        if (!stamp || !Array.isArray(candles) || candles.length === 0) return 'ACTIVE';
        const isCall = stamp.type === 'CALL BUY';
        const t1 = Number(stamp.t1);
        const sl = Number(stamp.sl);
        const anchorTime = Number(stamp.time || stamp.signalTime);
        if (!Number.isFinite(t1) || !Number.isFinite(sl) || !Number.isFinite(anchorTime)) return 'ACTIVE';

        for (let i = 0; i < candles.length; i++) {
            const c = candles[i];
            if (!c || Number(c.time) <= anchorTime) continue;
            const hi = Number(c.high);
            const lo = Number(c.low);
            if (isCall) {
                const hitT = Number.isFinite(hi) && hi >= t1;
                const hitS = Number.isFinite(lo) && lo <= sl;
                if (hitT && hitS) return (c.close >= stamp.entry) ? 'TARGET_HIT' : 'SL_HIT';
                if (hitT) return 'TARGET_HIT';
                if (hitS) return 'SL_HIT';
            } else {
                const hitT = Number.isFinite(lo) && lo <= t1;
                const hitS = Number.isFinite(hi) && hi >= sl;
                if (hitT && hitS) return (c.close <= stamp.entry) ? 'TARGET_HIT' : 'SL_HIT';
                if (hitT) return 'TARGET_HIT';
                if (hitS) return 'SL_HIT';
            }
        }
        return 'ACTIVE';
    }

    function lockHistoricalRahulStamps(symbol, interval, cfg, rawResult, candles) {
        const rahulCfg = cfg?.rahulSetup || {};
        const stCfg = cfg?.supertrend || {};
        const key = `${String(symbol || '^NSEI').toUpperCase()}|${String(interval || '5m')}|${rahulCfg.signalMode || 'allSupertrend'}|${stCfg.length || 7}|${stCfg.factor || 2}|${rahulCfg.maxCandlePts}|${rahulCfg.startTimeMin}|${rahulCfg.endTimeMin}`;
        let stampMap = lockedRahulStampsCache.get(key);
        if (!stampMap) {
            stampMap = new Map();
            lockedRahulStampsCache.set(key, stampMap);
        }

        const lockedStamps = (rawResult?.staticStamps || []).map(st => {
            let base = stampMap.get(st.id);
            if (!base) {
                base = Object.freeze({ ...st });
                stampMap.set(st.id, base);
            }
            const status = evaluateCandleStampStatus(base, candles);
            if (status === base.status) return base;
            return Object.freeze({ ...base, status });
        });

        return {
            markers: rawResult?.markers || [],
            staticStamps: lockedStamps
        };
    }

    function computeChartAnalysisAndSeries(candles, options = {}) {
        const cfg = getDefaultConfig(options.indicatorConfig, options.indicators);
        const closes = candles.map(c => c.close);

        const emaShort = typeof window.computeEMAValues === 'function'
            ? window.computeEMAValues(closes, cfg.emaCross.shortLength)
            : localEma(closes, cfg.emaCross.shortLength);
        const emaLong = typeof window.computeEMAValues === 'function'
            ? window.computeEMAValues(closes, cfg.emaCross.longLength)
            : localEma(closes, cfg.emaCross.longLength);

        const supertrend = typeof window.computeSupertrend === 'function'
            ? window.computeSupertrend(candles, cfg.supertrend.length, cfg.supertrend.factor)
            : localSupertrend(candles, cfg.supertrend.length, cfg.supertrend.factor);

        const isAllStMode = cfg.rahulSetup.signalMode !== 'strict5m';
        const rahulEma20 = (cfg.emaCross.shortLength === 20)
            ? emaShort
            : (typeof window.computeEMAValues === 'function' ? window.computeEMAValues(closes, 20) : localEma(closes, 20));
        const rahulEma60 = (cfg.emaCross.longLength === 60)
            ? emaLong
            : (typeof window.computeEMAValues === 'function' ? window.computeEMAValues(closes, 60) : localEma(closes, 60));
        const rahulSTObj = isAllStMode
            ? supertrend
            : ((cfg.supertrend.length === 7 && Number(cfg.supertrend.factor) === 2)
                ? supertrend
                : (typeof window.computeSupertrend === 'function' ? window.computeSupertrend(candles, 7, 2) : localSupertrend(candles, 7, 2)));
        const rahulSTArray = candles.map((c, idx) => ({
            time: c.time,
            value: rahulSTObj.line?.[idx] ?? null,
            direction: rahulSTObj.dir?.[idx] ?? 1
        }));
        const rawRahul = cfg.rahulSetup.enabled
            ? calculateRahulsIndicator(candles, rahulEma20, rahulEma60, rahulSTArray, {
                ...cfg.rahulSetup,
                symbol: options.symbol,
                interval: options.interval,
                decimals: getPrecisionForSymbol(options.symbol).precision,
                excludeLastBar: true
            })
            : { markers: [], staticStamps: [] };
        const rahulSetup = lockHistoricalRahulStamps(options.symbol, options.interval, cfg, rawRahul, candles);

        const vwap = typeof window.computeSessionVWAP === 'function'
            ? window.computeSessionVWAP(candles, cfg.vwap.source)
            : localVwap(candles, cfg.vwap.source);

        const bb = typeof window.computeBollingerBands === 'function'
            ? window.computeBollingerBands(candles, cfg.bb.length, cfg.bb.mult, cfg.bb.maType)
            : localBB(candles, cfg.bb.length, cfg.bb.mult, cfg.bb.maType);

        const pivots = typeof window.computePivotPoints === 'function'
            ? window.computePivotPoints(candles, cfg.pivot.type, cfg.pivot.timeframe)
            : localPivots(candles, cfg.pivot.type, cfg.pivot.timeframe);

        const volAvg = typeof window.computeVolumeSma === 'function'
            ? window.computeVolumeSma(candles, 20)
            : [];

        let patternAnalysis = null;
        if (typeof window.detectCandlestickPatterns === 'function') {
            patternAnalysis = window.detectCandlestickPatterns(candles, bb, volAvg);
        }

        let tradeSignal = null;
        if (typeof window.computeTechnicalTradeSignal === 'function') {
            tradeSignal = window.computeTechnicalTradeSignal(
                candles,
                bb,
                emaShort,
                emaLong,
                vwap,
                supertrend,
                volAvg,
                pivots,
                patternAnalysis,
                cfg
            );
        }

        const lastIdx = candles.length - 1;
        const hasRealVolume = candles.some(c => Number(c.volume) > 0);
        const lastStDir = supertrend.dir?.[lastIdx] ?? 1;
        const lastStVal = supertrend.line?.[lastIdx] ?? null;
        const lastSignal = supertrend.signals?.length ? supertrend.signals[supertrend.signals.length - 1] : null;

        const analysis = {
            ...(patternAnalysis || {}),
            tradeSignal,
            pivotLevels: pivots,
            supertrendSignals: supertrend.signals || [],
            rahulSetup,
            config: cfg,
            indicators: {
                emaShort: emaShort[lastIdx] ?? null,
                emaLong: emaLong[lastIdx] ?? null,
                emaShortLength: cfg.emaCross.shortLength,
                emaLongLength: cfg.emaCross.longLength,
                supertrendVal: lastStVal,
                supertrendDir: lastStDir,
                supertrendLastSignal: lastSignal,
                vwap: vwap[lastIdx] ?? null,
                vwapSource: cfg.vwap.source,
                bbUpper: bb.upper?.[lastIdx] ?? null,
                bbMid: bb.middle?.[lastIdx] ?? null,
                bbLower: bb.lower?.[lastIdx] ?? null,
                bbLength: cfg.bb.length,
                bbMult: cfg.bb.mult,
                bbMaType: cfg.bb.maType,
                hasRealVolume
            }
        };

        return { cfg, bb, emaShort, emaLong, supertrend, rahulSetup, vwap, pivots, volAvg, patternAnalysis, tradeSignal, analysis };
    }

    function toLinePoints(candles, values) {
        const out = [];
        for (let i = 0; i < candles.length; i++) {
            const val = values[i];
            if (val !== null && val !== undefined && Number.isFinite(Number(val))) {
                out.push({ time: candles[i].time, value: Number(val) });
            }
        }
        return out;
    }

    function toSupertrendSplitData(candles, st) {
        const upData = [];
        const downData = [];
        const lines = st?.line || [];
        const dirs = st?.dir || [];
        for (let i = 0; i < candles.length; i++) {
            const t = candles[i].time;
            const v = lines[i];
            if (v === null || v === undefined || !Number.isFinite(Number(v))) {
                upData.push({ time: t });
                downData.push({ time: t });
            } else if (dirs[i] === 1) {
                upData.push({ time: t, value: Number(v) });
                downData.push({ time: t });
            } else {
                upData.push({ time: t });
                downData.push({ time: t, value: Number(v) });
            }
        }
        return { upData, downData };
    }

    function buildSupertrendMarkers(st, cfg) {
        if (!cfg.supertrend.enabled || !cfg.supertrend.showSignals) return [];
        const sigs = Array.isArray(st?.signals) ? st.signals : [];
        return sigs.map(s => ({
            time: s.time,
            position: s.type === 'BUY' ? 'belowBar' : 'aboveBar',
            color: s.type === 'BUY' ? (cfg.supertrend.upColor || '#22c55e') : (cfg.supertrend.downColor || '#ef4444'),
            shape: s.type === 'BUY' ? 'arrowUp' : 'arrowDown',
            size: 2,
            text: s.type === 'BUY' ? 'BUY' : 'SELL'
        }));
    }

    function buildCombinedMarkers(computed, cfg) {
        const stMarkers = buildSupertrendMarkers(computed.supertrend, cfg);
        const rahulMarkers = (cfg.rahulSetup?.enabled && Array.isArray(computed.rahulSetup?.markers))
            ? computed.rahulSetup.markers
            : [];

        if (rahulMarkers.length === 0) {
            return stMarkers.slice().sort((a, b) => a.time - b.time);
        }

        const setupTimes = new Set(
            (computed.rahulSetup?.staticStamps || [])
                .filter(s => s && s.is5mSetup)
                .map(s => s.signalTime || s.time)
        );

        // Deduplicate on exact same (time, text) with compact non-overlapping BUY / SELL labels
        const map = new Map();
        stMarkers.forEach(m => {
            map.set(`${m.time}|${m.text}`, m);
        });
        rahulMarkers.forEach(m => {
            const key = `${m.time}|${m.text}`;
            const isStar = setupTimes.has(m.time);
            map.set(key, {
                ...m,
                size: 2,
                text: isStar ? `${m.text} ★` : m.text
            });
        });

        return Array.from(map.values()).sort((a, b) => a.time - b.time);
    }

    function formatStampNum(val, symbol) {
        const n = Number(val);
        if (!Number.isFinite(n)) return '--';
        const fmt = symbol ? getPrecisionForSymbol(symbol) : null;
        const dec = fmt ? fmt.precision : (Math.abs(n) < 100 ? 3 : 2);
        return n.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    }

    function createStampCardElement(stamp, symbol) {
        const card = document.createElement('div');
        const isCall = stamp.type === 'CALL BUY';
        const status = stamp.status || 'ACTIVE';
        const statusCls = status === 'TARGET_HIT'
            ? 'is-target-hit'
            : (status === 'SL_HIT' ? 'is-sl-hit' : 'is-active');
        const accent = status === 'TARGET_HIT'
            ? '#34d399'
            : (status === 'SL_HIT' ? '#f87171' : (stamp.color || (isCall ? '#10b981' : '#ef4444')));
        card.className = `rf-rahul-stamp-card ${isCall ? 'is-call' : 'is-put'} ${statusCls}`;
        card.dataset.stampId = String(stamp.id || '');
        card.style.setProperty('--rf-stamp-accent', accent);

        const inner = document.createElement('div');
        inner.className = 'rf-rahul-stamp-inner';
        inner.style.borderColor = accent;

        const head = document.createElement('div');
        head.className = 'rf-rahul-stamp-head';
        head.innerHTML = `<span class="rf-rahul-stamp-arrow">${isCall ? '▲' : '▼'}</span><span class="rf-rahul-stamp-title">${isCall ? 'CALL BUY' : 'PUT BUY'}</span>${stamp.is5mSetup ? '<span class="rf-rahul-stamp-star">★ 5M</span>' : ''}`;
        inner.appendChild(head);

        const r1 = document.createElement('div');
        r1.className = 'rf-rahul-stamp-row is-entry';
        r1.innerHTML = `<span>Entry</span><strong>${formatStampNum(stamp.entry, symbol)}</strong>`;
        inner.appendChild(r1);

        const r2 = document.createElement('div');
        r2.className = 'rf-rahul-stamp-row is-targets';
        r2.innerHTML = `<span>T1</span><strong>${formatStampNum(stamp.t1, symbol)}</strong><em>|</em><span>T2</span><strong>${formatStampNum(stamp.t2, symbol)}</strong>`;
        inner.appendChild(r2);

        const r3 = document.createElement('div');
        r3.className = 'rf-rahul-stamp-row is-sl';
        r3.innerHTML = `<span>SL</span><strong>${formatStampNum(stamp.sl, symbol)}</strong>`;
        inner.appendChild(r3);

        if (status === 'TARGET_HIT' || status === 'SL_HIT') {
            const trFn = (typeof window !== 'undefined' && window.RfI18n?.t) ? window.RfI18n.t : null;
            const resText = status === 'TARGET_HIT'
                ? (trFn ? trFn('aic_res_target_achieved') : 'Target Achieved')
                : (trFn ? trFn('aic_res_sl_triggered') : 'Stop Loss Triggered');
            const r4 = document.createElement('div');
            r4.className = 'rf-rahul-stamp-row is-result';
            r4.innerHTML = `<span>Result</span><strong>${resText}</strong>`;
            inner.appendChild(r4);
        }

        card.appendChild(inner);
        return card;
    }

    /**
     * Pure placement solver for indicator callout cards & directional leader lines.
     * Strictly guarantees:
     *  1. Cards stay 100% inside the chart pane area (never cross pane edges).
     *  2. Cards sit cleanly above or below candles and NEVER touch or overlap ANY
     *     visible candle — with enforced clearance around the ±5 left/right neighbor
     *     candles and every candle beneath the card's horizontal footprint.
     *  3. Cards never overlap each other and always keep a thin directional leader
     *     line pointing straight to their attached candle.
     */
    function computeStampCardPlacement({
        x,
        highY,
        lowY,
        entryY,
        anchorIdx = -1,
        cardW,
        cardH,
        paneW,
        paneH,
        isCall,
        placedBoxes = [],
        candleObstacles = [],
        markerClearGap = 40
    }) {
        const marginX = 8;
        const clearGap = Number.isFinite(Number(markerClearGap)) ? Math.max(4, Number(markerClearGap)) : 40;
        const marginY = clearGap < 20 ? 6 : 8;
        const candlePadX = 6;        // Horizontal breathing clearance around candles
        const candlePadY = clearGap < 20 ? 10 : 12; // Vertical clearance so cards never graze candle wicks
        const neighborRadius = 5;    // Enforce 5 candles left & 5 candles right clearance

        if (paneW < cardW + marginX * 2 || paneH < cardH + marginY * 2) {
            return null;
        }

        const anchorHighY = Number.isFinite(highY) ? highY : entryY;
        const anchorLowY = Number.isFinite(lowY) ? lowY : entryY;
        const clampX = (cx) => Math.max(marginX, Math.min(paneW - cardW - marginX, Math.round(cx)));

        const obstacles = Array.isArray(candleObstacles) ? candleObstacles : [];

        // Compute the vertical high/low envelope of the ±5 neighbor candles around the attached candle
        let neighborMinHighY = anchorHighY;
        let neighborMaxLowY = anchorLowY;
        if (obstacles.length > 0 && Number.isFinite(anchorIdx) && anchorIdx >= 0) {
            for (let i = 0; i < obstacles.length; i++) {
                const ob = obstacles[i];
                if (Math.abs(ob.idx - anchorIdx) <= neighborRadius) {
                    if (ob.topY < neighborMinHighY) neighborMinHighY = ob.topY;
                    if (ob.bottomY > neighborMaxLowY) neighborMaxLowY = ob.bottomY;
                }
            }
        }

        const overlapsPlacedCard = (cx, cy) => placedBoxes.some(b =>
            cx < b.left + b.w + 7 && cx + cardW + 7 > b.left &&
            cy < b.top + b.h + 7 && cy + cardH + 7 > b.top
        );

        // Strict AABB check against EVERY visible candle (body + wicks) plus ±5 neighbor halo
        const collidesWithCandles = (cx, cy) => {
            const boxRight = cx + cardW;
            const boxBottom = cy + cardH;
            for (let i = 0; i < obstacles.length; i++) {
                const ob = obstacles[i];
                const isNeighbor = Number.isFinite(anchorIdx) && anchorIdx >= 0 && Math.abs(ob.idx - anchorIdx) <= neighborRadius;
                const padX = isNeighbor ? (candlePadX + 2) : candlePadX;
                const padY = isNeighbor ? (candlePadY + 2) : candlePadY;
                const obLeft = ob.x - (ob.halfW || 4) - padX;
                const obRight = ob.x + (ob.halfW || 4) + padX;
                if (cx < obRight && boxRight > obLeft) {
                    const obTop = ob.topY - padY;
                    const obBottom = ob.bottomY + padY;
                    if (cy < obBottom && boxBottom > obTop) {
                        return true;
                    }
                }
            }
            return false;
        };

        // Compute tightest clean Y above or below all candles beneath a candidate left position
        const getFootprintEnvelope = (tryLeft) => {
            let minTop = neighborMinHighY;
            let maxBot = neighborMaxLowY;
            const spanLeft = tryLeft - candlePadX;
            const spanRight = tryLeft + cardW + candlePadX;
            for (let i = 0; i < obstacles.length; i++) {
                const ob = obstacles[i];
                const hw = ob.halfW || 4;
                if (ob.x + hw >= spanLeft && ob.x - hw <= spanRight) {
                    if (ob.topY < minTop) minTop = ob.topY;
                    if (ob.bottomY > maxBot) maxBot = ob.bottomY;
                }
            }
            return { minTop, maxBot };
        };

        const baseLeft = clampX(x - cardW / 2);
        const preferredBelow = isCall;
        const primaryOffsets = [0, -24, 24, -48, 48, -76, 76];
        const wideOffsets = [-108, 108, -144, 144];
        const tierSteps = [0, 14, 28, cardH + 8, cardH + 24, (cardH + 8) * 2];

        const tryFindOnSide = (sideIsBelow, xOffsets) => {
            const seen = new Set();
            // Prefer lowest vertical tier first across small horizontal offsets so cards stay closest to candles
            for (let tIdx = 0; tIdx < tierSteps.length; tIdx++) {
                const tier = tierSteps[tIdx];
                for (let xIdx = 0; xIdx < xOffsets.length; xIdx++) {
                    const tryLeft = clampX(baseLeft + xOffsets[xIdx]);
                    const env = getFootprintEnvelope(tryLeft);
                    let rawTop;
                    if (sideIsBelow) {
                        const clearTop = Math.max(anchorLowY + clearGap, env.maxBot + candlePadY);
                        rawTop = Math.round(clearTop + tier);
                    } else {
                        const clearBottom = Math.min(anchorHighY - clearGap, env.minTop - candlePadY);
                        rawTop = Math.round(clearBottom - cardH - tier);
                    }

                    if (rawTop < marginY || rawTop + cardH > paneH - marginY) continue;
                    const key = `${tryLeft}|${rawTop}`;
                    if (seen.has(key)) continue;
                    seen.add(key);

                    if (!overlapsPlacedCard(tryLeft, rawTop) && !collidesWithCandles(tryLeft, rawTop)) {
                        return { left: tryLeft, top: rawTop, isCardBelow: sideIsBelow };
                    }
                }
            }
            return null;
        };

        // Compact-pane edge-band scan: checks clean sky (top margin) & floor (bottom margin) strictly without touching any candle
        const tryFindInEdgeBands = () => {
            const bandOffsets = [0, -28, 28, -60, 60, -96, 96, -136, 136, -180, 180];
            const topEdge = marginY;
            const botEdge = Math.max(marginY, Math.round(paneH - cardH - marginY));
            const bands = preferredBelow
                ? [{ y: botEdge, below: true }, { y: topEdge, below: false }]
                : [{ y: topEdge, below: false }, { y: botEdge, below: true }];
            for (let bIdx = 0; bIdx < bands.length; bIdx++) {
                const { y: bandY, below } = bands[bIdx];
                if (bandY < marginY || bandY + cardH > paneH - marginY) continue;
                for (let xIdx = 0; xIdx < bandOffsets.length; xIdx++) {
                    const tryLeft = clampX(baseLeft + bandOffsets[xIdx]);
                    if (!overlapsPlacedCard(tryLeft, bandY) && !collidesWithCandles(tryLeft, bandY)) {
                        return { left: tryLeft, top: bandY, isCardBelow: below };
                    }
                }
            }
            return null;
        };

        // 1. Preferred side near exact candle, 2. Opposite side near exact candle, 3. Wider clean open-sky/floor slots, 4. Edge-band scan
        const chosen =
            tryFindOnSide(preferredBelow, primaryOffsets) ||
            tryFindOnSide(!preferredBelow, primaryOffsets) ||
            tryFindOnSide(preferredBelow, wideOffsets) ||
            tryFindOnSide(!preferredBelow, wideOffsets) ||
            tryFindInEdgeBands();

        if (!chosen) return null;

        // Compute thin directional leader line from card edge straight to the exact attached candle tip
        const targetY = chosen.isCardBelow
            ? Math.max(marginY + 2, Math.min(paneH - marginY - 2, anchorLowY + 2))
            : Math.max(marginY + 2, Math.min(paneH - marginY - 2, anchorHighY - 2));
        const fromX = Math.max(chosen.left + 12, Math.min(chosen.left + cardW - 12, x));
        const fromY = chosen.isCardBelow ? chosen.top : (chosen.top + cardH);

        // Smart hover transform-origin so smooth hover enlargement never clips outside chart edges
        const originX = chosen.left <= marginX + 18
            ? 'left'
            : (chosen.left + cardW >= paneW - marginX - 18 ? 'right' : 'center');
        const originY = chosen.top <= marginY + 18
            ? 'top'
            : (chosen.top + cardH >= paneH - marginY - 18 ? 'bottom' : 'center');

        return {
            left: chosen.left,
            top: chosen.top,
            isCardBelow: chosen.isCardBelow,
            transformOrigin: `${originX} ${originY}`,
            line: {
                x1: Number(fromX.toFixed(1)),
                y1: Number(fromY.toFixed(1)),
                x2: Number(x.toFixed(1)),
                y2: Number(targetY.toFixed(1))
            }
        };
    }

    function buildLeaderSvgMarkup(connectors, paneW, paneH) {
        if (!Array.isArray(connectors) || connectors.length === 0) return '';
        const isLight = isLightTheme();
        const haloColor = isLight ? 'rgba(248, 250, 252, 0.85)' : 'rgba(9, 15, 29, 0.78)';
        let out = '';
        for (let i = 0; i < connectors.length; i++) {
            const c = connectors[i];
            const dx = c.x2 - c.x1;
            const dy = c.y2 - c.y1;
            const dist = Math.hypot(dx, dy);
            if (dist < 4) continue;

            const ux = dx / dist;
            const uy = dy / dist;
            // Shorten shaft slightly so crisp arrowhead tip lands cleanly at (x2, y2)
            const tipBack = Math.min(6.2, dist * 0.45);
            const shaftEndX = (c.x2 - ux * tipBack).toFixed(1);
            const shaftEndY = (c.y2 - uy * tipBack).toFixed(1);

            // Crisp directional arrowhead triangle pointing directly at the candle tip
            const arrowLen = 7.2;
            const arrowHalfW = 3.4;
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
            const sidAttr = c.stampId ? ` data-stamp-id="${String(c.stampId).replace(/"/g, '&quot;')}"` : '';

            out += `<g class="rf-leader-group"${sidAttr}>` +
                `<line class="rf-leader-halo" x1="${c.x1}" y1="${c.y1}" x2="${shaftEndX}" y2="${shaftEndY}" stroke="${haloColor}" stroke-width="3.2" stroke-linecap="round" />` +
                `<line class="rf-leader-shaft" x1="${c.x1}" y1="${c.y1}" x2="${shaftEndX}" y2="${shaftEndY}" stroke="${c.color}" stroke-width="1.45" stroke-opacity="0.96" stroke-linecap="round" />` +
                `<polygon class="rf-leader-tip" points="${p1x},${p1y} ${p2x},${p2y} ${p3x},${p3y}" fill="${c.color}" stroke="${haloColor}" stroke-width="0.7" stroke-linejoin="round" />` +
                `<circle cx="${c.x1}" cy="${c.y1}" r="2.5" fill="${c.color}" stroke="${haloColor}" stroke-width="0.9" />` +
                `<circle cx="${p1x}" cy="${p1y}" r="3.4" fill="none" stroke="${c.color}" stroke-width="1.1" stroke-opacity="0.68" />` +
                `</g>`;
        }
        return out;
    }

    function repositionRahulStamps(stateObj) {
        if (!stateObj || !stateObj.stampLayer || !stateObj.chart || !stateObj.candleSeries) return;
        const cards = stateObj.stampRecords;
        if (!Array.isArray(cards) || cards.length === 0) {
            if (stateObj.leaderSvg) stateObj.leaderSvg.innerHTML = '';
            return;
        }

        const containerW = Math.max(200, stateObj.container?.clientWidth || 720);
        let paneW = containerW - 64;
        let paneH = Math.max(160, (stateObj.container?.clientHeight || 480) - 32);
        try {
            if (typeof stateObj.chart.paneSize === 'function') {
                const ps = stateObj.chart.paneSize(0);
                if (ps && ps.width > 80 && ps.height > 80) {
                    paneW = ps.width;
                    paneH = ps.height;
                }
            }
        } catch (_) {}

        // Clip overlay layer strictly to Pane 0 (main candlestick pane) so cards/lines never overlap Volume pane
        stateObj.stampLayer.style.width = `${paneW}px`;
        stateObj.stampLayer.style.height = `${paneH}px`;
        if (stateObj.leaderSvg) {
            stateObj.leaderSvg.setAttribute('width', String(paneW));
            stateObj.leaderSvg.setAttribute('height', String(paneH));
            stateObj.leaderSvg.setAttribute('viewBox', `0 0 ${paneW} ${paneH}`);
        }

        const ts = stateObj.chart.timeScale();
        const cs = stateObj.candleSeries;
        const candleMap = stateObj.candleByTime;
        const allCandles = Array.isArray(stateObj.candles) ? stateObj.candles : [];

        // Build exact screen-space bounding boxes for every visible candle (body + wicks)
        const candleObstacles = [];
        const candleIdxByTime = new Map();
        const visibleXs = [];
        for (let idx = 0; idx < allCandles.length; idx++) {
            const c = allCandles[idx];
            if (!c) continue;
            candleIdxByTime.set(c.time, idx);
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
            visibleXs.push(cx);
            candleObstacles.push({
                idx,
                time: c.time,
                x: cx,
                topY: Math.min(topY, botY),
                bottomY: Math.max(topY, botY),
                halfW: 4
            });
        }
        // Derive actual candle half-width from visible bar spacing
        if (visibleXs.length >= 2) {
            const diffs = [];
            for (let i = 1; i < visibleXs.length; i++) {
                const d = Math.abs(visibleXs[i] - visibleXs[i - 1]);
                if (d > 0.5 && d < 80) diffs.push(d);
            }
            if (diffs.length > 0) {
                diffs.sort((a, b) => a - b);
                const barStep = diffs[Math.floor(diffs.length / 2)];
                const halfW = Math.max(3, Math.min(12, barStep * 0.44));
                for (let i = 0; i < candleObstacles.length; i++) {
                    candleObstacles[i].halfW = halfW;
                }
            }
        }

        const placedBoxes = [];
        const connectors = [];

        // Iterate newest (rightmost) -> oldest (leftmost) so latest signals always get prime closest-to-candle placement
        for (let i = cards.length - 1; i >= 0; i--) {
            const rec = cards[i];
            const el = rec.el;
            const st = rec.stamp;
            const candle = candleMap?.get(st.time) || candleMap?.get(st.signalTime) || null;
            const anchorTime = candle ? candle.time : st.time;
            const anchorIdx = candleIdxByTime.has(anchorTime) ? candleIdxByTime.get(anchorTime) : -1;

            let x = null;
            let entryY = null;
            let highY = null;
            let lowY = null;
            try {
                x = ts.timeToCoordinate(anchorTime);
                entryY = cs.priceToCoordinate(st.price);
                highY = candle ? cs.priceToCoordinate(candle.high) : entryY;
                lowY = candle ? cs.priceToCoordinate(candle.low) : entryY;
            } catch (_) {
                x = null;
                entryY = null;
            }

            if (
                x === null || entryY === null ||
                !Number.isFinite(x) || !Number.isFinite(entryY) ||
                x < 8 || x > paneW - 8 ||
                entryY < -20 || entryY > paneH + 20
            ) {
                el.style.display = 'none';
                continue;
            }

            el.style.display = 'block';
            const cardW = el.offsetWidth || 140;
            const cardH = el.offsetHeight || 56;
            const isCall = st.type === 'CALL BUY';

            const placed = computeStampCardPlacement({
                x,
                highY,
                lowY,
                entryY,
                anchorIdx,
                cardW,
                cardH,
                paneW,
                paneH,
                isCall,
                placedBoxes,
                candleObstacles
            });

            const customPos = stateObj.customStampPosById?.get(String(st.id || ''));
            if (!placed && !customPos) {
                el.style.display = 'none';
                continue;
            }

            const finalLeft = customPos ? customPos.left : placed.left;
            const finalTop = customPos ? customPos.top : placed.top;

            placedBoxes.push({ left: finalLeft, top: finalTop, w: cardW, h: cardH });
            el.style.transform = `translate3d(${Math.round(finalLeft)}px, ${Math.round(finalTop)}px, 0)`;
            const innerEl = el.firstElementChild;
            if (innerEl && placed?.transformOrigin) {
                innerEl.style.transformOrigin = placed.transformOrigin;
            }

            const edgeBuilder = window.RfAiChartsEngine?.computeOutcomeLeaderConnector;
            // LINE 1 (ENTRY CANDLE): Always connected dynamically from the moved card's nearest edge to the signal-creation candle
            const entryLine = typeof edgeBuilder === 'function'
                ? edgeBuilder({
                    boxLeft: finalLeft,
                    boxTop: finalTop,
                    boxW: cardW,
                    boxH: cardH,
                    outX: x,
                    outHighY: highY,
                    outLowY: lowY,
                    outPriceY: entryY,
                    paneW,
                    paneH,
                    clampOffscreen: true
                })
                : placed?.line;
            if (entryLine) {
                connectors.push({
                    ...entryLine,
                    stampId: st.id || '',
                    color: st.color || (isCall ? '#10b981' : '#ef4444')
                });
            }

            // LINE 2 (TARGET / STOP-LOSS CANDLE — or LIVE candle while ACTIVE): Always connected to the card
            if (typeof edgeBuilder === 'function' && allCandles.length > 0) {
                const stStatus = String(st.status || 'ACTIVE').toUpperCase();
                let outBar = null;
                let outPrice = null;
                if (Number.isFinite(Number(st.outcomeTime)) && Number(st.outcomeTime) > 1e8) {
                    outBar = candleMap?.get(Number(st.outcomeTime)) || null;
                    outPrice = Number.isFinite(Number(st.outcomePrice)) ? Number(st.outcomePrice) : (outBar ? outBar.close : null);
                } else if (stStatus === 'TARGET_HIT' || stStatus === 'SL_HIT') {
                    const t1Val = Number(st.t1);
                    const slVal = Number(st.sl);
                    for (let ci = 0; ci < allCandles.length; ci++) {
                        const bc = allCandles[ci];
                        if (!bc || bc.time <= anchorTime) continue;
                        if (stStatus === 'TARGET_HIT' && Number.isFinite(t1Val)) {
                            if ((isCall && bc.high >= t1Val) || (!isCall && bc.low <= t1Val)) {
                                outBar = bc;
                                outPrice = t1Val;
                                break;
                            }
                        } else if (stStatus === 'SL_HIT' && Number.isFinite(slVal)) {
                            if ((isCall && bc.low <= slVal) || (!isCall && bc.high >= slVal)) {
                                outBar = bc;
                                outPrice = slVal;
                                break;
                            }
                        }
                    }
                    if (!outBar) {
                        outBar = allCandles[allCandles.length - 1];
                        outPrice = outBar?.close;
                    }
                } else {
                    const lastC = allCandles[allCandles.length - 1];
                    if (lastC && lastC.time !== anchorTime) {
                        outBar = lastC;
                        outPrice = lastC.close;
                    }
                }
                if (outBar) {
                    let ox = null;
                    let ohY = null;
                    let olY = null;
                    let opY = null;
                    try {
                        ox = ts.timeToCoordinate(outBar.time);
                        opY = Number.isFinite(outPrice) ? cs.priceToCoordinate(outPrice) : cs.priceToCoordinate(outBar.close);
                        ohY = cs.priceToCoordinate(outBar.high);
                        olY = cs.priceToCoordinate(outBar.low);
                    } catch (_) { ox = null; }
                    const outConn = edgeBuilder({
                        boxLeft: finalLeft,
                        boxTop: finalTop,
                        boxW: cardW,
                        boxH: cardH,
                        outX: ox,
                        outHighY: ohY,
                        outLowY: olY,
                        outPriceY: opY,
                        entryX: x,
                        paneW,
                        paneH,
                        clampOffscreen: true
                    });
                    if (outConn) {
                        connectors.push({
                            ...outConn,
                            stampId: st.id || '',
                            color: stStatus === 'TARGET_HIT' ? '#22c55e' : (stStatus === 'SL_HIT' ? '#f87171' : '#38bdf8')
                        });
                    }
                }
            }
        }

        if (stateObj.leaderSvg) {
            stateObj.leaderSvg.innerHTML = buildLeaderSvgMarkup(connectors, paneW, paneH);
            if (stateObj.hoveredStampId) {
                const activeG = stateObj.leaderSvg.querySelector(`.rf-leader-group[data-stamp-id="${CSS.escape ? CSS.escape(stateObj.hoveredStampId) : stateObj.hoveredStampId}"]`);
                if (activeG) activeG.classList.add('is-active');
            }
        }
    }

    function scheduleStampReposition(stateObj) {
        if (!stateObj) return;
        if (stateObj.stampRaf) return;
        stateObj.stampRaf = requestAnimationFrame(() => {
            stateObj.stampRaf = 0;
            repositionRahulStamps(stateObj);
        });
    }

    function syncRahulStampsDom(stateObj, rahulSetup, enabled) {
        if (!stateObj || !stateObj.stampLayer) return;
        const stamps = (enabled && Array.isArray(rahulSetup?.staticStamps)) ? rahulSetup.staticStamps : [];
        const sym = stateObj.options?.symbol || '';
        const lang = (typeof window !== 'undefined' && window.RfI18n?.getLang) ? window.RfI18n.getLang() : 'en';
        const sig = enabled
            ? `${lang}|${sym}|${stamps.map(s => `${s.id}:${s.status || 'ACTIVE'}`).join(',')}|${stateObj.cfg?.rahulSetup?.buyColor || ''}|${stateObj.cfg?.rahulSetup?.sellColor || ''}`
            : 'DISABLED';

        // Do NOT mutate locked DOM nodes when 2x/sec ticks don't create any new completed breakout stamp,
        // but DO reposition so cards & leader lines track live Y-axis auto-scale smoothly!
        if (stateObj.lastStampSignature === sig) {
            if (enabled && stamps.length > 0) {
                scheduleStampReposition(stateObj);
            }
            return;
        }
        stateObj.lastStampSignature = sig;
        stateObj.stampLayer.innerHTML = '';
        stateObj.stampRecords = [];

        const svgNS = 'http://www.w3.org/2000/svg';
        const leaderSvg = document.createElementNS(svgNS, 'svg');
        leaderSvg.setAttribute('class', 'rf-rahul-leader-svg');
        leaderSvg.setAttribute('aria-hidden', 'true');
        stateObj.stampLayer.appendChild(leaderSvg);
        stateObj.leaderSvg = leaderSvg;

        if (!enabled || stamps.length === 0) return;

        // Render all historical Supertrend stamps (up to 80) so scrolling left reveals earlier signals cleanly
        const visibleStamps = stamps.length > 80 ? stamps.slice(-80) : stamps;
        const frag = document.createDocumentFragment();
        visibleStamps.forEach(st => {
            const el = createStampCardElement(st, sym);
            const sid = String(st.id || '');
            el.addEventListener('mouseenter', () => {
                stateObj.hoveredStampId = sid;
                if (stateObj.leaderSvg && sid) {
                    const groups = stateObj.leaderSvg.querySelectorAll('.rf-leader-group');
                    groups.forEach(g => g.classList.toggle('is-active', g.getAttribute('data-stamp-id') === sid));
                }
            });
            el.addEventListener('mouseleave', () => {
                if (stateObj.hoveredStampId === sid) stateObj.hoveredStampId = '';
                if (stateObj.leaderSvg) {
                    const groups = stateObj.leaderSvg.querySelectorAll('.rf-leader-group.is-active');
                    groups.forEach(g => g.classList.remove('is-active'));
                }
            });
            el.addEventListener('pointerdown', (ev) => {
                if (ev.target.closest('button, select, input')) return;
                ev.preventDefault();
                ev.stopPropagation();
                const startX = ev.clientX;
                const startY = ev.clientY;
                const saved = stateObj.customStampPosById?.get(sid);
                const m = (el.style.transform || '').match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/);
                const initLeft = saved ? saved.left : (m ? parseFloat(m[1]) : el.offsetLeft);
                const initTop = saved ? saved.top : (m ? parseFloat(m[2]) : el.offsetTop);
                el.classList.add('is-dragging');
                try { el.setPointerCapture(ev.pointerId); } catch (_) {}

                const onMove = (mEv) => {
                    const layerW = Math.max(200, stateObj.stampLayer?.clientWidth || stateObj.container?.clientWidth || 600);
                    const layerH = Math.max(160, stateObj.stampLayer?.clientHeight || stateObj.container?.clientHeight || 380);
                    const cW = el.offsetWidth || 140;
                    const cH = el.offsetHeight || 56;
                    const nextLeft = Math.max(4, Math.min(Math.max(4, layerW - cW - 4), Math.round(initLeft + (mEv.clientX - startX))));
                    const nextTop = Math.max(4, Math.min(Math.max(4, layerH - cH - 4), Math.round(initTop + (mEv.clientY - startY))));
                    el.style.transform = `translate3d(${nextLeft}px, ${nextTop}px, 0)`;
                    if (!stateObj.customStampPosById) stateObj.customStampPosById = new Map();
                    stateObj.customStampPosById.set(sid, { left: nextLeft, top: nextTop });
                    scheduleStampReposition(stateObj);
                };
                const onUp = () => {
                    el.classList.remove('is-dragging');
                    window.removeEventListener('pointermove', onMove);
                    window.removeEventListener('pointerup', onUp);
                    window.removeEventListener('pointercancel', onUp);
                    scheduleStampReposition(stateObj);
                };
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', onUp);
                window.addEventListener('pointercancel', onUp);
            });
            frag.appendChild(el);
            stateObj.stampRecords.push({ stamp: st, el });
        });
        stateObj.stampLayer.appendChild(frag);
        scheduleStampReposition(stateObj);
    }

    function destroyTvChart(containerId) {
        const entry = tvChartInstances.get(containerId);
        if (!entry) return;
        try { if (entry.stampRaf) cancelAnimationFrame(entry.stampRaf); } catch (_) {}
        try { entry.cancelResizeRaf?.(); } catch (_) {}
        try { entry.resizeObserver?.disconnect(); } catch (_) {}
        try { entry.chart?.remove(); } catch (_) {}
        tvChartInstances.delete(containerId);
    }

    function getPrecisionForSymbol(symbol) {
        const s = String(symbol || '').toUpperCase();
        if (s === 'SI=F' || s === 'INR=X') return { precision: 3, minMove: 0.001 };
        if (s === 'GOLD_INR' || s === 'SILVER_INR' || s === 'GOLDM_INR' || s === 'SILVERM_INR') return { precision: 0, minMove: 1 };
        return { precision: 2, minMove: 0.01 };
    }

    function formatReadoutPrice(val, symbol) {
        if (typeof window.fmtCandlePrice === 'function') {
            return window.fmtCandlePrice(val, symbol);
        }
        const n = Number(val);
        if (!Number.isFinite(n)) return '--';
        return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    // =========================================================================
    // Persistent Per-Symbol Trend Line Storage & Rendering
    // =========================================================================
    function loadAllTrendLinesMap() {
        try {
            const raw = localStorage.getItem(TRENDLINES_STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : {};
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (_) {
            return {};
        }
    }

    function getTrendLinesForSymbol(symbol) {
        const key = String(symbol || '^NSEI').trim().toUpperCase();
        const map = loadAllTrendLinesMap();
        const arr = map[key];
        return Array.isArray(arr) ? arr : [];
    }

    function saveTrendLinesForSymbol(symbol, list) {
        const key = String(symbol || '^NSEI').trim().toUpperCase();
        try {
            const map = loadAllTrendLinesMap();
            map[key] = Array.isArray(list) ? list : [];
            localStorage.setItem(TRENDLINES_STORAGE_KEY, JSON.stringify(map));
        } catch (_) {}
    }

    function syncTrendLinesOnEntry(entry) {
        if (!entry || !entry.chart || typeof window.LightweightCharts === 'undefined') return;
        const LWC = window.LightweightCharts;

        // Clear existing trend line series
        if (Array.isArray(entry.trendLineSeries)) {
            entry.trendLineSeries.forEach(s => {
                try { entry.chart.removeSeries(s); } catch (_) {}
            });
        }
        entry.trendLineSeries = [];

        const sym = entry.options?.symbol || '^NSEI';
        const list = getTrendLinesForSymbol(sym);

        list.forEach(tl => {
            if (!tl || !tl.p1 || !tl.p2) return;
            const pts = [
                { time: Number(tl.p1.time), value: Number(tl.p1.value) },
                { time: Number(tl.p2.time), value: Number(tl.p2.value) }
            ].filter(p => Number.isFinite(p.time) && Number.isFinite(p.value));
            if (pts.length !== 2) return;

            pts.sort((a, b) => a.time - b.time);
            if (pts[0].time === pts[1].time) {
                pts[1].time = pts[0].time + 300;
            }

            try {
                const lineSeries = entry.chart.addSeries(LWC.LineSeries, {
                    color: tl.color || '#38bdf8',
                    lineWidth: Math.max(1, Math.min(6, Number(tl.width) || 2)),
                    priceLineVisible: false,
                    lastValueVisible: false,
                    crosshairMarkerVisible: true,
                    crosshairMarkerRadius: 4
                }, 0);
                lineSeries.setData(pts);
                entry.trendLineSeries.push(lineSeries);
            } catch (_) {}
        });

        if (entry.options && typeof entry.options.onTrendLinesChange === 'function') {
            entry.options.onTrendLinesChange(list.length, entry.drawMode, entry.pendingPoint);
        }
    }

    function setTrendLineDrawMode(containerId, active, style = {}) {
        const entry = tvChartInstances.get(containerId);
        if (!entry) return;
        entry.drawMode = Boolean(active);
        entry.pendingPoint = null;
        entry.drawStyle = {
            color: style.color || entry.drawStyle?.color || '#38bdf8',
            width: Math.max(1, Math.min(6, Number(style.width || entry.drawStyle?.width || 2)))
        };
        if (entry.container) {
            entry.container.style.cursor = entry.drawMode ? 'crosshair' : '';
        }
        if (entry.options && typeof entry.options.onTrendLinesChange === 'function') {
            const count = getTrendLinesForSymbol(entry.options.symbol).length;
            entry.options.onTrendLinesChange(count, entry.drawMode, entry.pendingPoint);
        }
    }

    function setTrendLineStyle(containerId, style = {}) {
        const entry = tvChartInstances.get(containerId);
        if (!entry) return;
        entry.drawStyle = {
            color: style.color || entry.drawStyle?.color || '#38bdf8',
            width: Math.max(1, Math.min(6, Number(style.width || entry.drawStyle?.width || 2)))
        };
    }

    function undoTrendLine(containerId, symbolOverride = null) {
        const entry = tvChartInstances.get(containerId);
        const sym = symbolOverride || entry?.options?.symbol || '^NSEI';
        const list = getTrendLinesForSymbol(sym);
        if (list.length > 0) {
            list.pop();
            saveTrendLinesForSymbol(sym, list);
        }
        if (entry) {
            entry.pendingPoint = null;
            syncTrendLinesOnEntry(entry);
        }
        return list.length;
    }

    function clearTrendLines(containerId, symbolOverride = null) {
        const entry = tvChartInstances.get(containerId);
        const sym = symbolOverride || entry?.options?.symbol || '^NSEI';
        saveTrendLinesForSymbol(sym, []);
        if (entry) {
            entry.pendingPoint = null;
            syncTrendLinesOnEntry(entry);
        }
        return 0;
    }

    function createTvChartInstance(container, candles, options, computed) {
        const LWC = window.LightweightCharts;
        if (!LWC || !container) return null;

        const pal = getThemePalette();
        const cfg = computed.cfg;
        const width = Math.max(320, container.clientWidth || 720);
        const height = Math.max(380, container.clientHeight || 560);
        const hasRealVolume = candles.some(c => Number(c.volume) > 0);
        const showVol = Boolean(cfg.vol.enabled) && hasRealVolume;

        container.innerHTML = '';

        const chart = LWC.createChart(container, {
            width,
            height,
            layout: {
                background: { type: LWC.ColorType.Solid, color: pal.bg },
                textColor: pal.textMuted,
                fontFamily: "'JetBrains Mono', 'Plus Jakarta Sans', monospace",
                fontSize: 12,
                panes: {
                    separatorColor: pal.border,
                    separatorHoverColor: pal.crosshair,
                    enableResize: true
                }
            },
            grid: {
                vertLines: { color: pal.grid },
                horzLines: { color: pal.grid }
            },
            crosshair: {
                mode: LWC.CrosshairMode.Normal,
                vertLine: { color: pal.crosshair, width: 1, style: LWC.LineStyle.Dashed, labelBackgroundColor: pal.crosshair },
                horzLine: { color: pal.crosshair, width: 1, style: LWC.LineStyle.Dashed, labelBackgroundColor: pal.crosshair }
            },
            rightPriceScale: {
                borderColor: pal.border,
                scaleMargins: { top: 0.24, bottom: 0.24 }
            },
            timeScale: {
                borderColor: pal.border,
                timeVisible: true,
                secondsVisible: false,
                rightOffset: 6,
                barSpacing: 8,
                minBarSpacing: 2.5
            },
            localization: {
                timeFormatter: (unixSec) => {
                    const d = new Date(unixSec * 1000);
                    const tf = options.interval || '5m';
                    if (tf === '1y' || tf === '5y') {
                        return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });
                    }
                    return `${d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })} ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
                }
            }
        });

        const priceFmt = getPrecisionForSymbol(options.symbol);
        const seriesMap = {};

        // Pane 0: Main Candlesticks
        const candleSeries = chart.addSeries(LWC.CandlestickSeries, {
            upColor: pal.upFill,
            downColor: pal.downFill,
            wickUpColor: pal.up,
            wickDownColor: pal.down,
            borderVisible: false,
            priceFormat: { type: 'price', precision: priceFmt.precision, minMove: priceFmt.minMove }
        }, 0);
        candleSeries.setData(candles.map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })));
        seriesMap.candles = candleSeries;

        // 1. EMA Cross (Default Short 20 & Long 60)
        if (cfg.emaCross.enabled) {
            seriesMap.emaShort = chart.addSeries(LWC.LineSeries, {
                color: cfg.emaCross.shortColor,
                lineWidth: cfg.emaCross.shortWidth,
                priceLineVisible: false,
                lastValueVisible: true,
                title: `EMA ${cfg.emaCross.shortLength}`
            }, 0);
            seriesMap.emaLong = chart.addSeries(LWC.LineSeries, {
                color: cfg.emaCross.longColor,
                lineWidth: cfg.emaCross.longWidth,
                priceLineVisible: false,
                lastValueVisible: true,
                title: `EMA ${cfg.emaCross.longLength}`
            }, 0);
            seriesMap.emaShort.setData(toLinePoints(candles, computed.emaShort));
            seriesMap.emaLong.setData(toLinePoints(candles, computed.emaLong));
        }

        // 2. Supertrend (Default Length 7, Factor 2) + Large BUY/SELL Markers on Exact Candle + Rahul 5M Setup Markers
        let markersPlugin = null;
        if (cfg.supertrend.enabled) {
            seriesMap.stUp = chart.addSeries(LWC.LineSeries, {
                color: cfg.supertrend.upColor,
                lineWidth: cfg.supertrend.width,
                priceLineVisible: false,
                lastValueVisible: false
            }, 0);
            seriesMap.stDown = chart.addSeries(LWC.LineSeries, {
                color: cfg.supertrend.downColor,
                lineWidth: cfg.supertrend.width,
                priceLineVisible: false,
                lastValueVisible: false
            }, 0);
            const split = toSupertrendSplitData(candles, computed.supertrend);
            seriesMap.stUp.setData(split.upData);
            seriesMap.stDown.setData(split.downData);
        }
        try {
            if (typeof LWC.createSeriesMarkers === 'function') {
                markersPlugin = LWC.createSeriesMarkers(candleSeries, buildCombinedMarkers(computed, cfg), { autoScale: true });
            }
        } catch (_) {}

        // 3. VWAP (Default Source: (H+L+C)/3)
        if (cfg.vwap.enabled) {
            seriesMap.vwap = chart.addSeries(LWC.LineSeries, {
                color: cfg.vwap.color,
                lineWidth: cfg.vwap.width,
                lineStyle: LWC.LineStyle.Solid,
                priceLineVisible: false,
                lastValueVisible: true,
                title: 'VWAP'
            }, 0);
            seriesMap.vwap.setData(toLinePoints(candles, computed.vwap));
        }

        // 4. Bollinger Bands (Default Length 20, Mult 2, MA Type SMA)
        if (cfg.bb.enabled) {
            seriesMap.bbUpper = chart.addSeries(LWC.LineSeries, {
                color: cfg.bb.upperColor,
                lineWidth: cfg.bb.upperWidth,
                priceLineVisible: false,
                lastValueVisible: false
            }, 0);
            seriesMap.bbMid = chart.addSeries(LWC.LineSeries, {
                color: cfg.bb.basisColor,
                lineWidth: cfg.bb.basisWidth,
                lineStyle: LWC.LineStyle.Dashed,
                priceLineVisible: false,
                lastValueVisible: false
            }, 0);
            seriesMap.bbLower = chart.addSeries(LWC.LineSeries, {
                color: cfg.bb.lowerColor,
                lineWidth: cfg.bb.lowerWidth,
                priceLineVisible: false,
                lastValueVisible: false
            }, 0);
            seriesMap.bbUpper.setData(toLinePoints(candles, computed.bb.upper));
            seriesMap.bbMid.setData(toLinePoints(candles, computed.bb.middle));
            seriesMap.bbLower.setData(toLinePoints(candles, computed.bb.lower));
        }

        // 5. Pivot Table Levels (P, R1-R3, S1-S3 Horizontal Lines)
        const pivotPriceLines = [];
        const applyPivotPriceLines = (pivots, curCfg) => {
            while (pivotPriceLines.length) {
                const pl = pivotPriceLines.pop();
                try { candleSeries.removePriceLine(pl); } catch (_) {}
            }
            if (!curCfg.pivot.enabled || !pivots) return;
            const lw = curCfg.pivot.width || 1;
            const levels = [
                { key: 'P', price: pivots.P, color: curCfg.pivot.pColor || '#facc15', style: LWC.LineStyle.Solid },
                { key: 'R1', price: pivots.R1, color: curCfg.pivot.rColor || '#ef4444', style: LWC.LineStyle.Dashed },
                { key: 'R2', price: pivots.R2, color: curCfg.pivot.rColor || '#ef4444', style: LWC.LineStyle.Dotted },
                { key: 'R3', price: pivots.R3, color: curCfg.pivot.rColor || '#ef4444', style: LWC.LineStyle.Dotted },
                { key: 'S1', price: pivots.S1, color: curCfg.pivot.sColor || '#22c55e', style: LWC.LineStyle.Dashed },
                { key: 'S2', price: pivots.S2, color: curCfg.pivot.sColor || '#22c55e', style: LWC.LineStyle.Dotted },
                { key: 'S3', price: pivots.S3, color: curCfg.pivot.sColor || '#22c55e', style: LWC.LineStyle.Dotted }
            ];
            levels.forEach(lv => {
                if (!Number.isFinite(lv.price) || lv.price <= 0) return;
                try {
                    pivotPriceLines.push(candleSeries.createPriceLine({
                        price: lv.price,
                        color: lv.color,
                        lineWidth: lw,
                        lineStyle: lv.style,
                        axisLabelVisible: true,
                        title: lv.key
                    }));
                } catch (_) {}
            });
        };
        applyPivotPriceLines(computed.pivots, cfg);

        // 6. Sub-pane 1: Volume Histogram
        if (showVol) {
            const volPane = chart.addPane();
            try { volPane.setHeight(Math.max(56, Math.round(height * (cfg.vol.heightPct / 100)))); } catch (_) {}
            seriesMap.volume = volPane.addSeries(LWC.HistogramSeries, {
                priceFormat: { type: 'volume' },
                priceLineVisible: false,
                lastValueVisible: false
            });
            const upFill = hexToRgba(cfg.vol.upColor, 0.58);
            const downFill = hexToRgba(cfg.vol.downColor, 0.58);
            seriesMap.volume.setData(candles.map(c => ({
                time: c.time,
                value: c.volume,
                color: c.close >= c.open ? upFill : downFill
            })));
        }

        // Fit initial visible range
        if (options.visibleStartTime && candles.length > 5) {
            const fromTs = Number(options.visibleStartTime);
            const toTs = candles[candles.length - 1].time;
            if (Number.isFinite(fromTs) && fromTs < toTs) {
                try { chart.timeScale().setVisibleRange({ from: fromTs, to: toTs }); } catch (_) { chart.timeScale().fitContent(); }
            } else {
                chart.timeScale().fitContent();
            }
        } else {
            const maxBars = options.maxBars || 85;
            if (candles.length > maxBars) {
                try {
                    chart.timeScale().setVisibleRange({
                        from: candles[candles.length - maxBars].time,
                        to: candles[candles.length - 1].time
                    });
                } catch (_) {
                    chart.timeScale().fitContent();
                }
            } else {
                chart.timeScale().fitContent();
            }
        }

        // Crosshair hover OHLCV readout
        let hovering = false;
        const readoutEl = options.readoutId ? document.getElementById(options.readoutId) : null;
        chart.subscribeCrosshairMove((param) => {
            if (!readoutEl) return;
            if (!param || !param.time || !param.seriesData) {
                hovering = false;
                return;
            }
            const bar = param.seriesData.get(candleSeries);
            if (!bar) {
                hovering = false;
                return;
            }
            hovering = true;
            const d = new Date(Number(param.time) * 1000);
            const tStr = `${d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })} ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
            const stUpPt = seriesMap.stUp ? param.seriesData.get(seriesMap.stUp) : null;
            const stDnPt = seriesMap.stDown ? param.seriesData.get(seriesMap.stDown) : null;
            const stStr = stUpPt && Number.isFinite(stUpPt.value)
                ? ` · ST BUY ${formatReadoutPrice(stUpPt.value, options.symbol)}`
                : (stDnPt && Number.isFinite(stDnPt.value) ? ` · ST SELL ${formatReadoutPrice(stDnPt.value, options.symbol)}` : '');
            readoutEl.textContent = `${tStr} · O ${formatReadoutPrice(bar.open, options.symbol)} · H ${formatReadoutPrice(bar.high, options.symbol)} · L ${formatReadoutPrice(bar.low, options.symbol)} · C ${formatReadoutPrice(bar.close, options.symbol)}${stStr}`;
        });

        // Double click toggles responsive in-app fullscreen
        if (!container.dataset.tvDblWired) {
            container.dataset.tvDblWired = '1';
            container.addEventListener('dblclick', (e) => {
                const cur = tvChartInstances.get(container.id);
                if (cur && cur.drawMode) return;
                e.preventDefault();
                if (typeof window.toggleInAppCandleFullscreen === 'function') {
                    window.toggleInAppCandleFullscreen();
                } else if (typeof window.openCandleChartFullscreenTab === 'function' && window.candleTabState) {
                    window.openCandleChartFullscreenTab(
                        window.candleTabState.symbol,
                        window.candleTabState.interval,
                        window.candleTabState.indicators
                    );
                }
            });
        }

        let roRaf = 0;
        let lastObservedW = width;
        let lastObservedH = height;
        const cancelResizeRaf = () => {
            if (roRaf) {
                cancelAnimationFrame(roRaf);
                roRaf = 0;
            }
        };
        const resizeObserver = new ResizeObserver((entries) => {
            const ent = entries[entries.length - 1];
            if (!ent) return;
            const w = Math.floor(ent.contentRect.width);
            const h = Math.floor(ent.contentRect.height);
            if (w <= 100 || h <= 140 || (w === lastObservedW && h === lastObservedH)) return;
            cancelResizeRaf();
            roRaf = requestAnimationFrame(() => {
                roRaf = 0;
                if (!container.isConnected) return;
                const curW = Math.floor(container.clientWidth || w);
                const curH = Math.floor(container.clientHeight || h);
                if (curW > 100 && curH > 140 && (curW !== lastObservedW || curH !== lastObservedH)) {
                    lastObservedW = curW;
                    lastObservedH = curH;
                    try { chart.applyOptions({ width: curW, height: curH }); } catch (_) {}
                    scheduleStampReposition(tvChartInstances.get(container.id));
                }
            });
        });
        resizeObserver.observe(container);

        // Static Stamp Window Overlay Layer (anchored inside chart pane 0)
        const stampLayer = document.createElement('div');
        stampLayer.className = 'rf-rahul-stamp-layer';
        stampLayer.setAttribute('aria-hidden', 'true');
        container.appendChild(stampLayer);

        const candleByTime = new Map();
        for (let i = 0; i < candles.length; i++) {
            candleByTime.set(candles[i].time, candles[i]);
        }

        const structureKey = buildStructureKey(options, cfg, showVol, pal.light);
        const stateObj = {
            chart,
            container,
            candleSeries,
            seriesMap,
            candles,
            candleByTime,
            options,
            cfg,
            markersPlugin,
            resizeObserver,
            cancelResizeRaf,
            structureKey,
            applyPivotPriceLines,
            stampLayer,
            leaderSvg: null,
            stampRecords: [],
            hoveredStampId: '',
            stampRaf: 0,
            lastStampSignature: '',
            trendLineSeries: [],
            drawMode: Boolean(options.trendLineDrawMode),
            drawStyle: options.trendLineStyle || { color: '#38bdf8', width: 2 },
            pendingPoint: null,
            isHovering: () => hovering
        };

        try {
            chart.timeScale().subscribeVisibleTimeRangeChange(() => scheduleStampReposition(stateObj));
            chart.timeScale().subscribeVisibleLogicalRangeChange(() => scheduleStampReposition(stateObj));
        } catch (_) {}

        if (!container.dataset.rfStampSyncWired) {
            container.dataset.rfStampSyncWired = '1';
            const syncOnInteract = () => {
                const cur = tvChartInstances.get(container.id);
                if (cur) scheduleStampReposition(cur);
            };
            container.addEventListener('wheel', syncOnInteract, { passive: true });
            container.addEventListener('pointerup', syncOnInteract, { passive: true });
            container.addEventListener('pointermove', (ev) => {
                if (ev.buttons) syncOnInteract();
            }, { passive: true });
        }

        // 7. Trend Line Interactive 2-Click Drawing Handler
        chart.subscribeClick((param) => {
            if (!stateObj.drawMode || !param || !param.point) return;
            const price = candleSeries.coordinateToPrice(param.point.y);
            if (!Number.isFinite(price)) return;

            let clickTime = Number(param.time);
            const arr = stateObj.candles;
            if (!Number.isFinite(clickTime) || clickTime <= 0) {
                const logical = chart.timeScale().coordinateToLogical(param.point.x);
                if (logical !== null && arr.length >= 2) {
                    const idx = Math.round(Number(logical));
                    const barStep = Math.max(60, arr[arr.length - 1].time - arr[arr.length - 2].time);
                    if (idx >= 0 && idx < arr.length) {
                        clickTime = arr[idx].time;
                    } else if (idx >= arr.length) {
                        clickTime = arr[arr.length - 1].time + (idx - (arr.length - 1)) * barStep;
                    } else {
                        clickTime = arr[0].time + idx * barStep;
                    }
                } else if (arr.length > 0) {
                    clickTime = arr[arr.length - 1].time;
                }
            }
            if (!Number.isFinite(clickTime) || clickTime <= 0) return;

            if (!stateObj.pendingPoint) {
                stateObj.pendingPoint = { time: clickTime, value: Number(price.toFixed(4)) };
                if (stateObj.options && typeof stateObj.options.onTrendLinesChange === 'function') {
                    const count = getTrendLinesForSymbol(stateObj.options.symbol).length;
                    stateObj.options.onTrendLinesChange(count, stateObj.drawMode, stateObj.pendingPoint);
                }
                return;
            }

            const p1 = stateObj.pendingPoint;
            const p2 = { time: clickTime, value: Number(price.toFixed(4)) };
            stateObj.pendingPoint = null;

            const sym = stateObj.options?.symbol || '^NSEI';
            const list = getTrendLinesForSymbol(sym);
            list.push({
                id: `tl_${Date.now()}`,
                p1,
                p2,
                color: stateObj.drawStyle?.color || '#38bdf8',
                width: stateObj.drawStyle?.width || 2
            });
            saveTrendLinesForSymbol(sym, list);
            stateObj.drawMode = false;
            container.style.cursor = '';
            syncTrendLinesOnEntry(stateObj);
        });

        container.style.cursor = stateObj.drawMode ? 'crosshair' : '';
        tvChartInstances.set(container.id, stateObj);
        syncTrendLinesOnEntry(stateObj);
        syncRahulStampsDom(stateObj, computed.rahulSetup, Boolean(cfg.rahulSetup?.enabled));
        return stateObj;
    }

    function renderOrUpdateMainChart(containerId, rawCandles, options = {}) {
        const container = document.getElementById(containerId);
        if (!container || typeof window.LightweightCharts === 'undefined') return null;

        const candles = sanitizeCandlesForTv(rawCandles);
        if (candles.length === 0) return null;

        const computed = computeChartAnalysisAndSeries(candles, options);
        const cfg = computed.cfg;
        const hasRealVolume = candles.some(c => Number(c.volume) > 0);
        const showVol = Boolean(cfg.vol.enabled) && hasRealVolume;
        const structureKey = buildStructureKey(options, cfg, showVol, isLightTheme());

        const existing = tvChartInstances.get(containerId);
        if (!existing || existing.structureKey !== structureKey || Math.abs(candles.length - existing.candles.length) > 3) {
            const prevDrawMode = existing ? existing.drawMode : Boolean(options.trendLineDrawMode);
            const prevDrawStyle = existing ? existing.drawStyle : options.trendLineStyle;
            destroyTvChart(containerId);
            createTvChartInstance(container, candles, {
                ...options,
                trendLineDrawMode: prevDrawMode,
                trendLineStyle: prevDrawStyle
            }, computed);
        } else {
            const last = candles[candles.length - 1];
            const prevLen = existing.candles.length;
            let incrementalOk = false;
            if (candles.length === prevLen && last) {
                try {
                    existing.seriesMap.candles.update({ time: last.time, open: last.open, high: last.high, low: last.low, close: last.close });
                    const li = candles.length - 1;
                    if (existing.seriesMap.emaShort && Number.isFinite(computed.emaShort[li])) {
                        existing.seriesMap.emaShort.update({ time: last.time, value: computed.emaShort[li] });
                    }
                    if (existing.seriesMap.emaLong && Number.isFinite(computed.emaLong[li])) {
                        existing.seriesMap.emaLong.update({ time: last.time, value: computed.emaLong[li] });
                    }
                    if (existing.seriesMap.vwap && Number.isFinite(computed.vwap[li])) {
                        existing.seriesMap.vwap.update({ time: last.time, value: computed.vwap[li] });
                    }
                    if (existing.seriesMap.bbUpper && Number.isFinite(computed.bb.upper[li])) {
                        existing.seriesMap.bbUpper.update({ time: last.time, value: computed.bb.upper[li] });
                    }
                    if (existing.seriesMap.bbMid && Number.isFinite(computed.bb.middle[li])) {
                        existing.seriesMap.bbMid.update({ time: last.time, value: computed.bb.middle[li] });
                    }
                    if (existing.seriesMap.bbLower && Number.isFinite(computed.bb.lower[li])) {
                        existing.seriesMap.bbLower.update({ time: last.time, value: computed.bb.lower[li] });
                    }
                    if (existing.seriesMap.stUp && existing.seriesMap.stDown) {
                        const split = toSupertrendSplitData(candles, computed.supertrend);
                        existing.seriesMap.stUp.setData(split.upData);
                        existing.seriesMap.stDown.setData(split.downData);
                    }
                    if (existing.markersPlugin) {
                        existing.markersPlugin.setMarkers(buildCombinedMarkers(computed, cfg));
                    }
                    if (existing.seriesMap.volume) {
                        const upFill = hexToRgba(cfg.vol.upColor, 0.58);
                        const downFill = hexToRgba(cfg.vol.downColor, 0.58);
                        existing.seriesMap.volume.update({
                            time: last.time,
                            value: last.volume,
                            color: last.close >= last.open ? upFill : downFill
                        });
                    }
                    incrementalOk = true;
                } catch (_) {
                    incrementalOk = false;
                }
            }
            if (!incrementalOk) {
                existing.seriesMap.candles.setData(candles.map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })));
                if (existing.seriesMap.emaShort) existing.seriesMap.emaShort.setData(toLinePoints(candles, computed.emaShort));
                if (existing.seriesMap.emaLong) existing.seriesMap.emaLong.setData(toLinePoints(candles, computed.emaLong));
                if (existing.seriesMap.vwap) existing.seriesMap.vwap.setData(toLinePoints(candles, computed.vwap));
                if (existing.seriesMap.bbUpper) existing.seriesMap.bbUpper.setData(toLinePoints(candles, computed.bb.upper));
                if (existing.seriesMap.bbMid) existing.seriesMap.bbMid.setData(toLinePoints(candles, computed.bb.middle));
                if (existing.seriesMap.bbLower) existing.seriesMap.bbLower.setData(toLinePoints(candles, computed.bb.lower));
                if (existing.seriesMap.stUp && existing.seriesMap.stDown) {
                    const split = toSupertrendSplitData(candles, computed.supertrend);
                    existing.seriesMap.stUp.setData(split.upData);
                    existing.seriesMap.stDown.setData(split.downData);
                }
                if (existing.markersPlugin) {
                    existing.markersPlugin.setMarkers(buildCombinedMarkers(computed, cfg));
                }
                if (existing.seriesMap.volume) {
                    const upFill = hexToRgba(cfg.vol.upColor, 0.58);
                    const downFill = hexToRgba(cfg.vol.downColor, 0.58);
                    existing.seriesMap.volume.setData(candles.map(c => ({
                        time: c.time,
                        value: c.volume,
                        color: c.close >= c.open ? upFill : downFill
                    })));
                }
            }
            existing.candles = candles;
            existing.candleByTime = new Map();
            for (let i = 0; i < candles.length; i++) {
                existing.candleByTime.set(candles[i].time, candles[i]);
            }
            existing.options = { ...existing.options, ...options };
            existing.cfg = cfg;
            existing.applyPivotPriceLines(computed.pivots, cfg);
            // Sync static breakout stamps & thin directional leader lines
            syncRahulStampsDom(existing, computed.rahulSetup, Boolean(cfg.rahulSetup?.enabled));
        }

        return computed.analysis;
    }

    function zoomChart(containerId, action) {
        const entry = tvChartInstances.get(containerId);
        if (!entry) return;
        const ts = entry.chart.timeScale();
        if (action === 'reset') {
            ts.fitContent();
            return;
        }
        const range = ts.getVisibleLogicalRange();
        if (!range) return;
        const span = Math.max(8, range.to - range.from);
        if (action === 'zoom-in') {
            const shrink = span * 0.18;
            ts.setVisibleLogicalRange({ from: range.from + shrink, to: range.to });
        } else if (action === 'zoom-out') {
            const grow = span * 0.22;
            ts.setVisibleLogicalRange({ from: range.from - grow, to: range.to });
        } else if (action === 'pan-left') {
            const step = span * 0.25;
            ts.setVisibleLogicalRange({ from: range.from - step, to: range.to - step });
        } else if (action === 'pan-right') {
            const step = span * 0.25;
            ts.setVisibleLogicalRange({ from: range.from + step, to: range.to + step });
        }
    }

    function isChartHovering(containerId) {
        const entry = tvChartInstances.get(containerId);
        return entry ? entry.isHovering() : false;
    }

    // =====================================================================
    // APACHE ECHARTS v6 — Market Mood Index Gauge & Portfolio Analytics
    // =====================================================================
    function getOrCreateEChart(containerId) {
        const el = document.getElementById(containerId);
        if (!el || typeof window.echarts === 'undefined') return null;
        let rec = echartsInstances.get(containerId);
        if (!rec || rec.el !== el) {
            if (rec) {
                try { rec.cancelResizeRaf?.(); } catch (_) {}
                try { rec.resizeObserver?.disconnect(); } catch (_) {}
                try { rec.instance?.dispose(); } catch (_) {}
            }
            const instance = window.echarts.init(el, null, { renderer: 'canvas' });
            let roRaf = 0;
            const cancelResizeRaf = () => {
                if (roRaf) {
                    cancelAnimationFrame(roRaf);
                    roRaf = 0;
                }
            };
            const ro = new ResizeObserver(() => {
                cancelResizeRaf();
                roRaf = requestAnimationFrame(() => {
                    roRaf = 0;
                    if (!el.isConnected) return;
                    try { instance.resize(); } catch (_) {}
                });
            });
            ro.observe(el);
            rec = { el, instance, resizeObserver: ro, cancelResizeRaf, lastKind: null, lastPayload: null };
            echartsInstances.set(containerId, rec);
        }
        return rec;
    }

    function renderEChartsMmiGauge(containerId, mmi) {
        if (!mmi || !Number.isFinite(Number(mmi.value))) return;
        const rec = getOrCreateEChart(containerId);
        if (!rec) return;

        const val = Math.max(0, Math.min(100, Number(mmi.value)));
        const light = isLightTheme();
        const zoneLabel = val < 30 ? 'EXTREME FEAR' : (val < 50 ? 'FEAR' : (val < 70 ? 'GREED' : 'EXTREME GREED'));
        const zoneColor = val < 30 ? '#16a34a' : (val < 50 ? '#f59e0b' : (val < 70 ? '#f97316' : '#dc2626'));

        rec.lastKind = 'mmi';
        rec.lastPayload = mmi;

        rec.instance.setOption({
            backgroundColor: 'transparent',
            series: [{
                type: 'gauge',
                startAngle: 215,
                endAngle: -35,
                min: 0,
                max: 100,
                splitNumber: 4,
                radius: '92%',
                center: ['50%', '58%'],
                axisLine: {
                    lineStyle: {
                        width: 14,
                        color: [
                            [0.3, '#16a34a'],
                            [0.5, '#f59e0b'],
                            [0.7, '#f97316'],
                            [1.0, '#dc2626']
                        ]
                    }
                },
                pointer: {
                    icon: 'path://M12.8,0.7l12,40.1H0.7L12.8,0.7z',
                    length: '56%',
                    width: 8,
                    offsetCenter: [0, '-10%'],
                    itemStyle: { color: light ? '#0f172a' : '#f8fafc' }
                },
                axisTick: { length: 6, lineStyle: { color: 'auto', width: 1.5 } },
                splitLine: { length: 12, lineStyle: { color: 'auto', width: 2 } },
                axisLabel: {
                    color: light ? '#475569' : '#94a3b8',
                    fontSize: 10,
                    distance: 18,
                    formatter: (v) => (v === 0 || v === 50 || v === 100 ? String(v) : '')
                },
                title: {
                    offsetCenter: [0, '36%'],
                    fontSize: 11,
                    fontWeight: 700,
                    color: zoneColor
                },
                detail: {
                    valueAnimation: true,
                    fontSize: 28,
                    fontWeight: 800,
                    fontFamily: "'JetBrains Mono', monospace",
                    offsetCenter: [0, '14%'],
                    color: zoneColor,
                    formatter: (v) => v.toFixed(1)
                },
                data: [{ value: val, name: zoneLabel }]
            }]
        }, true);
    }

    function renderPortfolioAnalyticsCharts(portfolioItems, livePricesMap) {
        const allocEl = document.getElementById('port-echarts-allocation');
        const pnlEl = document.getElementById('port-echarts-pnl');
        if (!allocEl && !pnlEl) return;

        const light = isLightTheme();
        const textMuted = light ? '#64748b' : '#94a3b8';
        const textMain = light ? '#0f172a' : '#f8fafc';
        const gridColor = light ? 'rgba(15,23,42,0.08)' : 'rgba(148,163,184,0.12)';

        const bySymbol = new Map();
        (portfolioItems || []).forEach(item => {
            const sym = String(item.companySymbol || '').trim().toUpperCase();
            if (!sym) return;
            const qty = parseInt(item.quantity, 10) || 0;
            const buyRate = parseFloat(item.buyRate) || 0;
            const buyAmt = qty * buyRate;
            const hasSold = Boolean(item.sellRate && item.sellDate);
            const livePrice = livePricesMap && typeof livePricesMap.get === 'function' ? livePricesMap.get(item.companySymbol) : null;
            const refPrice = hasSold ? parseFloat(item.sellRate) : (Number.isFinite(livePrice) ? livePrice : buyRate);
            const pnl = (qty * refPrice) - buyAmt;
            const prev = bySymbol.get(sym) || { sym, invested: 0, pnl: 0, activeAmt: 0 };
            prev.invested += buyAmt;
            if (!hasSold) prev.activeAmt += buyAmt;
            prev.pnl += pnl;
            bySymbol.set(sym, prev);
        });

        const entries = Array.from(bySymbol.values());
        const allocList = entries
            .filter(e => e.activeAmt > 0 || e.invested > 0)
            .sort((a, b) => (b.activeAmt || b.invested) - (a.activeAmt || a.invested))
            .slice(0, 8);

        if (allocEl) {
            const rec = getOrCreateEChart('port-echarts-allocation');
            if (rec) {
                rec.lastKind = 'port-alloc';
                rec.lastPayload = { portfolioItems, livePricesMap };
                if (allocList.length === 0) {
                    rec.instance.setOption({
                        backgroundColor: 'transparent',
                        title: { text: 'No Holdings Yet', left: 'center', top: 'center', textStyle: { color: textMuted, fontSize: 13, fontWeight: 500 } },
                        series: []
                    }, true);
                } else {
                    rec.instance.setOption({
                        backgroundColor: 'transparent',
                        tooltip: { trigger: 'item', formatter: '{b}: ₹{c} ({d}%)' },
                        legend: { orient: 'vertical', right: 8, top: 'center', textStyle: { color: textMuted, fontSize: 11 } },
                        series: [{
                            type: 'pie',
                            radius: ['52%', '78%'],
                            center: ['36%', '50%'],
                            avoidLabelOverlap: true,
                            itemStyle: { borderRadius: 5, borderColor: light ? '#ffffff' : '#0d1526', borderWidth: 2 },
                            label: { show: false },
                            data: allocList.map(x => ({
                                name: x.sym,
                                value: Math.round(x.activeAmt > 0 ? x.activeAmt : x.invested)
                            }))
                        }]
                    }, true);
                }
            }
        }

        if (pnlEl) {
            const rec = getOrCreateEChart('port-echarts-pnl');
            if (rec) {
                rec.lastKind = 'port-pnl';
                rec.lastPayload = { portfolioItems, livePricesMap };
                const pnlTop = [...entries].sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl)).slice(0, 8);
                if (pnlTop.length === 0) {
                    rec.instance.setOption({
                        backgroundColor: 'transparent',
                        title: { text: 'No P&L Data Yet', left: 'center', top: 'center', textStyle: { color: textMuted, fontSize: 13, fontWeight: 500 } },
                        series: []
                    }, true);
                } else {
                    rec.instance.setOption({
                        backgroundColor: 'transparent',
                        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
                        grid: { left: 82, right: 24, top: 14, bottom: 26 },
                        xAxis: {
                            type: 'value',
                            axisLabel: { color: textMuted, fontSize: 10, formatter: (v) => (v >= 1000 || v <= -1000 ? `${(v / 1000).toFixed(1)}k` : v) },
                            splitLine: { lineStyle: { color: gridColor } }
                        },
                        yAxis: {
                            type: 'category',
                            data: pnlTop.map(x => x.sym).reverse(),
                            axisLabel: { color: textMain, fontSize: 11, fontWeight: 600 },
                            axisLine: { lineStyle: { color: gridColor } }
                        },
                        series: [{
                            type: 'bar',
                            barMaxWidth: 18,
                            data: pnlTop.map(x => ({
                                value: Number(x.pnl.toFixed(2)),
                                itemStyle: { color: x.pnl >= 0 ? '#22c55e' : '#ef4444', borderRadius: x.pnl >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4] }
                            })).reverse()
                        }]
                    }, true);
                }
            }
        }
    }

    function refreshThemes() {
        tvChartInstances.forEach((entry, containerId) => {
            if (entry.candles && entry.candles.length > 0) {
                renderOrUpdateMainChart(containerId, entry.candles, entry.options);
            }
        });
        echartsInstances.forEach((rec, containerId) => {
            if (rec.lastKind === 'mmi' && rec.lastPayload) {
                renderEChartsMmiGauge(containerId, rec.lastPayload);
            } else if (rec.lastKind === 'port-alloc' && rec.lastPayload) {
                renderPortfolioAnalyticsCharts(rec.lastPayload.portfolioItems, rec.lastPayload.livePricesMap);
            }
        });
    }

    if (typeof window !== 'undefined' && window.RfI18n && typeof window.RfI18n.onChange === 'function') {
        window.RfI18n.onChange(() => {
            tvChartInstances.forEach((entry, containerId) => {
                if (entry.candles && entry.candles.length > 0) {
                    renderOrUpdateMainChart(containerId, entry.candles, entry.options);
                }
            });
        });
    }

    window.RfTvCharts = {
        renderOrUpdateMainChart,
        computeChartAnalysisAndSeries,
        zoomChart,
        isChartHovering,
        destroyTvChart,
        renderEChartsMmiGauge,
        renderPortfolioAnalyticsCharts,
        refreshThemes,
        getDefaultConfig,
        calculateRahulsIndicator,
        computeStampCardPlacement,
        sanitizeCandlesForTv,
        getTrendLinesForSymbol,
        setTrendLineDrawMode,
        setTrendLineStyle,
        undoTrendLine,
        clearTrendLines
    };
})();
