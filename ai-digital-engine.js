// =========================================================================
// Rahul Finance — AI DIGITAL Strict Institutional Strategy Engine
// Strictly enforces ONLY 5 Institutional Indicators before opening any
// Suggestion Window:
//   1. VWAP (Volume Weighted Average Price)       — Price > VWAP (CALL) / < VWAP (PUT)
//   2. Bollinger Bands (20, 2) + Keltner (20,1.5) — TTM Squeeze Breakout Release
//   3. ADX (14)                                   — ADX > 22 & rising (+DI/-DI aligned)
//   4. EMA (9 & 21)                               — Short-term trend crossover
//   5. RSI (14)                                   — RSI > 60 (CALL) / < 40 (PUT)
// Instrument Rules:
//   - Nifty 50, Bank Nifty, Sensex: Dynamic ATR(14) Stop Loss
//   - Silver Mini & Gold Mini (MCX): Mandatory Volume Spike (>= 1.5x avg of prev 10 candles)
// =========================================================================
(function (root) {
    'use strict';

    const Shared = root.RfAiChartsEngine || (typeof require === 'function' ? require('./ai-charts-engine.js') : null);
    const STORAGE_KEY_PREFIX = 'rf_ai_digital_locked_signals_v1::';
    const ALL_DIGITAL_IND_KEYS = Object.freeze(['vwap', 'ema921', 'squeeze', 'adxRsi', 'volume']);

    const memoryLockStore = new Map();

    // =========================================================================
    // Core Indicator Math (self-contained or delegated to Shared helpers)
    // =========================================================================
    function computeEMA(values, period) {
        if (Shared && typeof Shared.computeEMA === 'function') {
            return Shared.computeEMA(values, period);
        }
        const out = new Array(values.length).fill(null);
        const p = Math.max(1, Math.floor(Number(period) || 9));
        if (!Array.isArray(values) || values.length < p) return out;
        let sum = 0;
        for (let i = 0; i < p; i++) sum += Number(values[i]) || 0;
        let ema = sum / p;
        out[p - 1] = ema;
        const k = 2 / (p + 1);
        for (let i = p; i < values.length; i++) {
            ema = (Number(values[i]) - ema) * k + ema;
            out[i] = ema;
        }
        return out;
    }

    function computeATR(candles, period = 14) {
        if (Shared && typeof Shared.computeATR === 'function') {
            return Shared.computeATR(candles, period);
        }
        const n = candles.length;
        const atr = new Array(n).fill(null);
        if (n === 0) return atr;
        const tr = new Array(n).fill(0);
        for (let i = 0; i < n; i++) {
            const c = candles[i];
            if (i === 0) tr[i] = Math.max(0, c.high - c.low);
            else {
                const pc = candles[i - 1].close;
                tr[i] = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
            }
        }
        const p = Math.max(1, Math.min(period, n));
        let acc = 0;
        for (let i = 0; i < n; i++) {
            if (i < p) {
                acc += tr[i];
                if (i === p - 1) atr[i] = acc / p;
            } else {
                atr[i] = ((atr[i - 1] * (p - 1)) + tr[i]) / p;
            }
        }
        return atr;
    }

    function computeRSI(closes, period = 14) {
        if (Shared && typeof Shared.computeRSI === 'function') {
            return Shared.computeRSI(closes, period);
        }
        const n = closes.length;
        const rsi = new Array(n).fill(null);
        const p = Math.max(2, Math.floor(period));
        if (n <= p) return rsi;
        let gainSum = 0;
        let lossSum = 0;
        for (let i = 1; i <= p; i++) {
            const diff = closes[i] - closes[i - 1];
            if (diff >= 0) gainSum += diff;
            else lossSum -= diff;
        }
        let avgGain = gainSum / p;
        let avgLoss = lossSum / p;
        rsi[p] = avgLoss === 0 ? 100 : (100 - 100 / (1 + avgGain / avgLoss));
        for (let i = p + 1; i < n; i++) {
            const diff = closes[i] - closes[i - 1];
            const gain = diff > 0 ? diff : 0;
            const loss = diff < 0 ? -diff : 0;
            avgGain = (avgGain * (p - 1) + gain) / p;
            avgLoss = (avgLoss * (p - 1) + loss) / p;
            rsi[i] = avgLoss === 0 ? 100 : (100 - 100 / (1 + avgGain / avgLoss));
        }
        return rsi;
    }

    function computeSessionVWAP(candles) {
        if (Shared && typeof Shared.computeSessionVWAP === 'function') {
            return Shared.computeSessionVWAP(candles);
        }
        const out = new Array(candles.length).fill(null);
        let cumPV = 0;
        let cumVol = 0;
        let lastDayKey = '';
        for (let i = 0; i < candles.length; i++) {
            const c = candles[i];
            const d = new Date((Number(c.time) || 0) * 1000);
            const dayKey = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
            if (dayKey !== lastDayKey) {
                cumPV = 0;
                cumVol = 0;
                lastDayKey = dayKey;
            }
            const tp = (c.high + c.low + c.close) / 3;
            const vol = Math.max(1, Number(c.volume) || 1);
            cumPV += tp * vol;
            cumVol += vol;
            out[i] = cumVol > 0 ? (cumPV / cumVol) : tp;
        }
        return out;
    }

    function computeBollingerBands(candles, length = 20, mult = 2) {
        if (Shared && typeof Shared.computeBollingerBands === 'function') {
            return Shared.computeBollingerBands(candles, length, mult);
        }
        const n = candles.length;
        const upper = new Array(n).fill(null);
        const middle = new Array(n).fill(null);
        const lower = new Array(n).fill(null);
        const p = Math.max(2, Math.floor(length));
        if (n < p) return { upper, middle, lower };
        for (let i = p - 1; i < n; i++) {
            let sum = 0;
            for (let j = i - p + 1; j <= i; j++) sum += candles[j].close;
            const sma = sum / p;
            let sq = 0;
            for (let j = i - p + 1; j <= i; j++) {
                const d = candles[j].close - sma;
                sq += d * d;
            }
            const sd = Math.sqrt(sq / p);
            middle[i] = sma;
            upper[i] = sma + mult * sd;
            lower[i] = sma - mult * sd;
        }
        return { upper, middle, lower };
    }

    /**
     * Keltner Channel (EMA 20 ± mult * ATR 20)
     */
    function computeKeltnerChannel(candles, length = 20, mult = 1.5) {
        const n = Array.isArray(candles) ? candles.length : 0;
        const upper = new Array(n).fill(null);
        const mid = new Array(n).fill(null);
        const lower = new Array(n).fill(null);
        if (n === 0) return { upper, mid, lower };

        const closes = candles.map(c => Number(c.close) || 0);
        const emaMid = computeEMA(closes, length);
        const atr = computeATR(candles, length);

        for (let i = 0; i < n; i++) {
            if (Number.isFinite(emaMid[i]) && Number.isFinite(atr[i])) {
                mid[i] = emaMid[i];
                upper[i] = emaMid[i] + mult * atr[i];
                lower[i] = emaMid[i] - mult * atr[i];
            }
        }
        return { upper, mid, lower };
    }

    /**
     * TTM Squeeze combining Bollinger Bands (20, 2) + Keltner Channel (20, 1.5).
     * Identifies quiet compression regimes (BB inside or tight against KC) followed
     * by directional expansion release (breakout UP or DOWN) + smoothed momentum.
     */
    function computeTTMSqueeze(candles, bb, kc, length = 20) {
        const n = Array.isArray(candles) ? candles.length : 0;
        const squeezeOn = new Array(n).fill(false);
        const squeezeRelease = new Array(n).fill(false);
        const momentum = new Array(n).fill(null);
        const breakoutDir = new Array(n).fill('NONE');
        if (n < length) return { squeezeOn, squeezeRelease, momentum, breakoutDir };

        // Compute Donchian midline + SMA20 deviation oscillator
        const dev = new Array(n).fill(null);
        for (let i = length - 1; i < n; i++) {
            let hi = -Infinity;
            let lo = Infinity;
            for (let j = i - length + 1; j <= i; j++) {
                if (candles[j].high > hi) hi = candles[j].high;
                if (candles[j].low < lo) lo = candles[j].low;
            }
            const donchianMid = (hi + lo) / 2;
            const sma = Number.isFinite(bb.middle[i]) ? bb.middle[i] : candles[i].close;
            const basis = (donchianMid + sma) / 2;
            dev[i] = candles[i].close - basis;
        }

        // Smooth momentum via linear regression endpoint over `length` bars
        for (let i = length - 1; i < n; i++) {
            let validCount = 0;
            let sumX = 0;
            let sumY = 0;
            let sumXY = 0;
            let sumXX = 0;
            const start = Math.max(0, i - length + 1);
            for (let j = start; j <= i; j++) {
                if (!Number.isFinite(dev[j])) continue;
                const x = j - start;
                const y = dev[j];
                validCount++;
                sumX += x;
                sumY += y;
                sumXY += x * y;
                sumXX += x * x;
            }
            if (validCount >= 3) {
                const denom = validCount * sumXX - sumX * sumX;
                if (Math.abs(denom) > 1e-12) {
                    const slope = (validCount * sumXY - sumX * sumY) / denom;
                    const intercept = (sumY - slope * sumX) / validCount;
                    momentum[i] = intercept + slope * (i - start);
                } else {
                    momentum[i] = dev[i];
                }
            }
        }

        const bbWidth = new Array(n).fill(null);
        for (let i = 0; i < n; i++) {
            const bUp = bb.upper[i];
            const bLo = bb.lower[i];
            const kUp = kc.upper[i];
            const kLo = kc.lower[i];
            if (!Number.isFinite(bUp) || !Number.isFinite(bLo) || !Number.isFinite(kUp) || !Number.isFinite(kLo)) continue;
            const bw = bUp - bLo;
            const kw = Math.max(1e-9, kUp - kLo);
            bbWidth[i] = bw;
            // Classic TTM Squeeze: BB upper <= KC upper && BB lower >= KC lower (allow tiny 2% compression tolerance)
            squeezeOn[i] = (bUp <= kUp && bLo >= kLo) || (bw / kw <= 1.02);
        }

        for (let i = 1; i < n; i++) {
            const bUp = bb.upper[i];
            const bLo = bb.lower[i];
            const kUp = kc.upper[i];
            const kLo = kc.lower[i];
            const kMid = kc.mid[i];
            const curMom = momentum[i];
            const prevMom = momentum[i - 1];
            if (!Number.isFinite(bUp) || !Number.isFinite(bLo) || !Number.isFinite(kUp) || !Number.isFinite(kLo) || !Number.isFinite(curMom)) {
                continue;
            }

            // Look back up to 8 closed bars for recent Squeeze buildup
            let hadRecentSqueeze = false;
            for (let j = Math.max(0, i - 8); j <= i - 1; j++) {
                if (squeezeOn[j]) {
                    hadRecentSqueeze = true;
                    break;
                }
            }

            const releasedNow = !squeezeOn[i] && squeezeOn[i - 1];
            const expandedOut = !squeezeOn[i] && (bUp > kUp || bLo < kLo);
            const widening = Number.isFinite(bbWidth[i]) && Number.isFinite(bbWidth[i - 1]) && bbWidth[i] > bbWidth[i - 1] * 1.015;
            const piercingBand = candles[i].close > kUp || candles[i].close < kLo || candles[i].close > bUp || candles[i].close < bLo;

            const momUp = curMom > 0 && (!Number.isFinite(prevMom) || curMom >= prevMom);
            const momDn = curMom < 0 && (!Number.isFinite(prevMom) || curMom <= prevMom);

            if (hadRecentSqueeze && (releasedNow || expandedOut || widening || piercingBand)) {
                squeezeRelease[i] = releasedNow || (hadRecentSqueeze && !squeezeOn[i]);
                if (momUp && candles[i].close > (Number.isFinite(kMid) ? kMid : bb.middle[i])) {
                    breakoutDir[i] = 'UP';
                } else if (momDn && candles[i].close < (Number.isFinite(kMid) ? kMid : bb.middle[i])) {
                    breakoutDir[i] = 'DOWN';
                }
            }
        }

        return { squeezeOn, squeezeRelease, momentum, breakoutDir };
    }

    /**
     * Wilder's Average Directional Index (ADX 14) + +DI(14) + -DI(14).
     */
    function computeADX(candles, period = 14) {
        const n = Array.isArray(candles) ? candles.length : 0;
        const adx = new Array(n).fill(null);
        const plusDi = new Array(n).fill(null);
        const minusDi = new Array(n).fill(null);
        const p = Math.max(2, Math.floor(period));
        if (n < p * 2) return { adx, plusDi, minusDi };

        const tr = new Array(n).fill(0);
        const pdm = new Array(n).fill(0);
        const mdm = new Array(n).fill(0);

        for (let i = 1; i < n; i++) {
            const c = candles[i];
            const prev = candles[i - 1];
            const upMove = c.high - prev.high;
            const downMove = prev.low - c.low;
            pdm[i] = (upMove > downMove && upMove > 0) ? upMove : 0;
            mdm[i] = (downMove > upMove && downMove > 0) ? downMove : 0;
            tr[i] = Math.max(
                c.high - c.low,
                Math.abs(c.high - prev.close),
                Math.abs(c.low - prev.close)
            );
        }

        let trSum = 0;
        let pdmSum = 0;
        let mdmSum = 0;
        for (let i = 1; i <= p; i++) {
            trSum += tr[i];
            pdmSum += pdm[i];
            mdmSum += mdm[i];
        }

        const dx = new Array(n).fill(null);
        for (let i = p; i < n; i++) {
            if (i > p) {
                trSum = trSum - (trSum / p) + tr[i];
                pdmSum = pdmSum - (pdmSum / p) + pdm[i];
                mdmSum = mdmSum - (mdmSum / p) + mdm[i];
            }
            if (trSum > 0) {
                const pdi = 100 * (pdmSum / trSum);
                const mdi = 100 * (mdmSum / trSum);
                plusDi[i] = pdi;
                minusDi[i] = mdi;
                const diSum = pdi + mdi;
                dx[i] = diSum > 0 ? (100 * Math.abs(pdi - mdi) / diSum) : 0;
            } else {
                plusDi[i] = 0;
                minusDi[i] = 0;
                dx[i] = 0;
            }
        }

        // First ADX is average of `p` DX values from i = p .. 2p - 1
        const firstAdxIdx = p * 2 - 1;
        if (firstAdxIdx < n) {
            let dxAcc = 0;
            for (let i = p; i <= firstAdxIdx; i++) dxAcc += Number(dx[i]) || 0;
            adx[firstAdxIdx] = dxAcc / p;
            for (let i = firstAdxIdx + 1; i < n; i++) {
                adx[i] = ((adx[i - 1] * (p - 1)) + (Number(dx[i]) || 0)) / p;
            }
        }

        return { adx, plusDi, minusDi };
    }

    /**
     * Previous 10-candle average volume & Volume Spike ratio (candle.volume / avgPrev10).
     * Used to strictly require >= 1.5x volume spike on Silver Mini & Gold Mini.
     */
    function computeVolumeSpike10(candles) {
        const n = Array.isArray(candles) ? candles.length : 0;
        const avg10 = new Array(n).fill(null);
        const ratio = new Array(n).fill(null);
        const hasRealVol = new Array(n).fill(false);

        for (let i = 10; i < n; i++) {
            let sum = 0;
            let positiveBars = 0;
            for (let j = i - 10; j <= i - 1; j++) {
                const v = Number(candles[j]?.volume) || 0;
                if (v > 0) positiveBars++;
                sum += Math.max(0, v);
            }
            const avg = sum / 10;
            const curVol = Number(candles[i]?.volume) || 0;
            avg10[i] = avg;
            if (positiveBars >= 5 && avg > 0 && curVol > 0) {
                hasRealVol[i] = true;
                ratio[i] = curVol / avg;
            } else {
                hasRealVol[i] = false;
                ratio[i] = null;
            }
        }
        return { avg10, ratio, hasRealVol };
    }

    // =========================================================================
    // Symbol Classification & Band Helpers
    // =========================================================================
    function roundPrice(val, decimals = 2) {
        if (Shared && typeof Shared.roundPrice === 'function') return Shared.roundPrice(val, decimals);
        const n = Number(val);
        if (!Number.isFinite(n)) return 0;
        const f = Math.pow(10, decimals);
        return Math.round(n * f) / f;
    }

    function roundEntryPrice010(val) {
        if (Shared && typeof Shared.roundEntryPrice010 === 'function') return Shared.roundEntryPrice010(val);
        const n = Number(val);
        if (!Number.isFinite(n)) return 0;
        return Math.round((n + 1e-9) * 10) / 10;
    }

    function roundStopLossInt(val) {
        if (Shared && typeof Shared.roundStopLossInt === 'function') return Shared.roundStopLossInt(val);
        const n = Number(val);
        if (!Number.isFinite(n)) return 0;
        return Math.round(n + 1e-9);
    }

    function getPrecisionForSymbol(symbol) {
        if (Shared && typeof Shared.getPrecisionForSymbol === 'function') {
            return Shared.getPrecisionForSymbol(symbol);
        }
        const s = String(symbol || '').toUpperCase();
        if (s === 'SI=F' || s === 'INR=X') return 3;
        if (s === 'GOLD_INR' || s === 'SILVER_INR' || s === 'GOLDM_INR' || s === 'SILVERM_INR') return 0;
        return 2;
    }

    function isGoldOrSilverInrSymbol(symbol) {
        if (Shared && typeof Shared.isGoldOrSilverInrSymbol === 'function') {
            return Shared.isGoldOrSilverInrSymbol(symbol);
        }
        const s = String(symbol || '').trim().toUpperCase();
        return s.includes('GOLD') || s.includes('SILVER');
    }

    function isMcxMiniOrMetalSymbol(symbol) {
        const s = String(symbol || '').trim().toUpperCase();
        return isGoldOrSilverInrSymbol(s) || s === 'GC=F' || s === 'SI=F';
    }

    function isIndianIndexSymbol(symbol) {
        if (Shared && typeof Shared.isIndianIndexSymbol === 'function') {
            return Shared.isIndianIndexSymbol(symbol);
        }
        const s = String(symbol || '').trim().toUpperCase();
        return s === '^NSEI' || s === 'NIFTY' || s === 'NIFTY 50' || s === 'NIFTY50' ||
            s === '^NSEBANK' || s === 'BANKNIFTY' || s === 'BANK NIFTY' ||
            s === '^BSESN' || s === 'SENSEX';
    }

    function getEffectiveProfitBand(symbol, reqMin = 50, reqMax = 100) {
        if (Shared && typeof Shared.getEffectiveProfitBand === 'function') {
            return Shared.getEffectiveProfitBand(symbol, reqMin, reqMax);
        }
        return {
            minProfitPts: Math.max(1, Number(reqMin) || 50),
            maxProfitPts: Math.max(10, Number(reqMax) || 100),
            isCommodityBand: isGoldOrSilverInrSymbol(symbol)
        };
    }

    function clampNum(v, lo, hi) {
        return Math.max(lo, Math.min(hi, v));
    }

    const istHourMinFormatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    });

    function getIstMinutesOfDay(unixSec) {
        if (Shared && typeof Shared.getIstMinutesOfDay === 'function') {
            return Shared.getIstMinutesOfDay(unixSec);
        }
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

    function intervalToSeconds(interval = '5m') {
        const tf = String(interval || '5m').toLowerCase().trim();
        if (tf === '1m') return 60;
        if (tf === '2m') return 120;
        if (tf === '3m') return 180;
        if (tf === '5m') return 300;
        if (tf === '10m') return 600;
        if (tf === '15m') return 900;
        if (tf === '30m') return 1800;
        if (tf === '1h' || tf === '60m') return 3600;
        if (tf === '1d' || tf === '1wk' || tf === '1mo') return 86400;
        return 300;
    }

    function isWithinAiDigitalSessionWindow(unixSec, symbol, interval = '5m') {
        const tf = String(interval || '5m').toLowerCase();
        if (tf === '1d' || tf === '1y' || tf === '1wk' || tf === '1mo') return true;
        const m = getIstMinutesOfDay(unixSec);
        if (!Number.isFinite(m) || m < 0) return false;
        const isStock = isStockSymbol(symbol);
        // Indices & Bullions (Sensex, Nifty, Bank Nifty, Gold/Silver Mini): 09:30 AM – 11:30 PM IST
        // NSE Equities / Stocks (Reliance, HDFC, TCS, etc.): 09:30 AM – 03:30 PM IST
        const startMin = 9 * 60 + 30; // 09:30 AM = 570
        const endMin = isStock ? (15 * 60 + 30) : (23 * 60 + 30); // 03:30 PM = 930, 11:30 PM = 1410
        return m >= startMin && m <= endMin;
    }

    function isWithinLedgerSessionWindow(unixSec, symbol, source = 'ai_digital', interval = '5m') {
        const normSrc = normalizeLedgerSource(source);
        const tf = String(interval || '5m').toLowerCase();
        if (tf === '1d' || tf === '1y' || tf === '1wk' || tf === '1mo') return true;
        if (normSrc === 'ai_charts' || normSrc === 'candle_chart_basic') {
            const m = getIstMinutesOfDay(unixSec);
            if (!Number.isFinite(m) || m < 0) return false;
            const isStock = isStockSymbol(symbol);
            // AI CHARTS & Candle Chart Basic capture real market candles from 09:00 AM IST (NSE 09:15–15:35, MCX 09:00–23:55)
            const startMin = 9 * 60; // 09:00 AM = 540
            const endMin = isStock ? (15 * 60 + 35) : (23 * 60 + 55);
            return m >= startMin && m <= endMin;
        }
        return isWithinAiDigitalSessionWindow(unixSec, symbol, tf);
    }

    /**
     * Strictly gates live popup notifications so pre-existing / historical suggestions
     * from before the application was opened NEVER pop up in a burst.
     * Only genuine NEW suggestions (or Target/SL outcomes) that form AFTER appOpenedAtSec notify.
     */
    function shouldEmitLiveLedgerNotification(notif, opts = {}) {
        if (!notif || !notif.record) return false;
        if (opts.forceNotify === true) return true;
        if (opts.silent === true) return false;

        const rec = notif.record;
        const appOpenedAtSec = Number(opts.appOpenedAtSec);
        if (!Number.isFinite(appOpenedAtSec) || appOpenedAtSec <= 0) return false;

        const nowSec = Number.isFinite(Number(opts.nowSec))
            ? Number(opts.nowSec)
            : Math.floor(Date.now() / 1000);

        const recSource = normalizeLedgerSource(rec.source || opts.source);
        const tf = String(opts.interval || rec.interval || '5m').toLowerCase();
        const barSec = intervalToSeconds(tf);

        if (!isWithinLedgerSessionWindow(nowSec, rec.symbol, recSource, tf)) {
            return false;
        }

        const sigSec = Number(rec.signalTimeSec) || Math.floor(parseLedgerEntryTimestamp(rec) / 1000);
        if (!Number.isFinite(sigSec) || sigSec <= 0) return false;

        // Maximum staleness window so delayed network backfills never dump old popups at once
        const maxFreshLagSec = Math.max(600, barSec * 2);

        if (notif.type === 'NEW') {
            // Closed candle emits its signal when the bar closes at (sigSec + barSec)
            const formedAtSec = sigSec + barSec;
            if (formedAtSec < appOpenedAtSec) return false;
            if ((nowSec - formedAtSec) > maxFreshLagSec) return false;
            return true;
        }

        if (notif.type === 'STATUS') {
            const outcomeSec = Number(rec.outcomeTimeSec);
            if (Number.isFinite(outcomeSec) && outcomeSec > 1e8) {
                const outcomeFormedAtSec = outcomeSec + barSec;
                if (outcomeFormedAtSec < appOpenedAtSec) return false;
                if ((nowSec - outcomeFormedAtSec) > maxFreshLagSec) return false;
                return true;
            }
            const formedAtSec = sigSec + barSec;
            return formedAtSec >= appOpenedAtSec && (nowSec - formedAtSec) <= maxFreshLagSec;
        }

        return false;
    }

    function isIndexMiddayChopBlocked(unixSec, symbol, interval = '5m') {
        if (Shared && typeof Shared.isIndexMiddayChopBlocked === 'function') {
            return Shared.isIndexMiddayChopBlocked(unixSec, symbol, interval);
        }
        if (!isIndianIndexSymbol(symbol)) return false;
        const tf = String(interval || '5m').toLowerCase();
        if (tf === '1d' || tf === '1y' || tf === '1wk' || tf === '1mo') return false;
        const m = getIstMinutesOfDay(unixSec);
        return m >= 690 && m < 810;
    }

    function computeATRBaseline(atrArr, period = 20) {
        if (Shared && typeof Shared.computeATRBaseline === 'function') {
            return Shared.computeATRBaseline(atrArr, period);
        }
        const n = Array.isArray(atrArr) ? atrArr.length : 0;
        const out = new Array(n).fill(null);
        const p = Math.max(2, Math.floor(period));
        for (let i = 0; i < n; i++) {
            let sum = 0;
            let cnt = 0;
            for (let j = Math.max(0, i - p + 1); j <= i; j++) {
                if (Number.isFinite(atrArr[j]) && atrArr[j] > 0) {
                    sum += atrArr[j];
                    cnt++;
                }
            }
            if (cnt >= Math.min(8, p)) out[i] = sum / cnt;
        }
        return out;
    }

    function checkBreakoutClose(candles, idx, direction, lookback = 5) {
        if (Shared && typeof Shared.checkBreakoutClose === 'function') {
            return Shared.checkBreakoutClose(candles, idx, direction, lookback);
        }
        if (!Array.isArray(candles) || idx < 2 || !candles[idx]) return false;
        const cur = candles[idx];
        const start = Math.max(0, idx - Math.max(2, lookback));
        let maxClose = -Infinity;
        let minClose = Infinity;
        for (let k = start; k < idx; k++) {
            const cl = Number(candles[k]?.close);
            if (Number.isFinite(cl)) {
                if (cl > maxClose) maxClose = cl;
                if (cl < minClose) minClose = cl;
            }
        }
        if (!Number.isFinite(maxClose) || !Number.isFinite(minClose) || maxClose <= minClose) {
            return true;
        }
        if (direction === 'BUY') return cur.close > maxClose;
        if (direction === 'SELL') return cur.close < minClose;
        return false;
    }

    // =========================================================================
    // Dynamic ATR(14) Stop Loss & High-Probability Target Calibration
    // =========================================================================
    function computeAiDigitalDynamicSL({
        candles,
        idx,
        direction,
        entry,
        atr,
        vwap,
        ema21,
        tgt1Pts,
        maxProfitPts,
        isIndex,
        decimals = 2
    }) {
        const isBuy = direction === 'BUY';
        const effAtr = Math.max(1e-6, Number(atr) || (candles[idx].high - candles[idx].low) || tgt1Pts * 0.45);

        // Look back 5 bars to anchor protective structure stop outside whipsaw wicks
        let swingLow = candles[idx].low;
        let swingHigh = candles[idx].high;
        for (let k = Math.max(0, idx - 5); k <= idx; k++) {
            if (candles[k].low < swingLow) swingLow = candles[k].low;
            if (candles[k].high > swingHigh) swingHigh = candles[k].high;
        }

        const anchors = isBuy
            ? [swingLow, vwap, ema21].filter(v => Number.isFinite(v) && v < entry)
            : [swingHigh, vwap, ema21].filter(v => Number.isFinite(v) && v > entry);
        const structDist = anchors.length > 0
            ? Math.max(...anchors.map(v => Math.abs(entry - v)))
            : effAtr * 1.35;

        // Indices (Nifty 50, Bank Nifty, Sensex) use wider Dynamic ATR(14) stop loss
        // so normal index option volatility doesn't trigger SL before targets achieve.
        const atrMult1 = isIndex ? 1.55 : 1.35;
        const atrMult2 = isIndex ? 2.35 : 2.10;

        const sl1Raw = Math.max(effAtr * atrMult1, Math.min(structDist * 0.85, effAtr * (atrMult1 + 0.65)));
        const sl1Pts = roundPrice(clampNum(sl1Raw, effAtr * 1.15, Math.max(effAtr * 2.25, maxProfitPts * 1.1)), decimals);

        let sl = Math.max(1, roundStopLossInt(isBuy ? (entry - sl1Pts) : (entry + sl1Pts)));
        if (isBuy && sl >= entry) sl = Math.max(1, Math.floor(entry - 1));
        if (!isBuy && sl <= entry) sl = Math.ceil(entry + 1);

        return {
            sl1Pts,
            sl2Pts: sl1Pts,
            sl,
            sl1: sl,
            sl2: sl
        };
    }

    function computeDigitalTargets({
        candle,
        direction,
        atr,
        bbUp,
        bbLo,
        adx,
        rsi,
        volRatio,
        minProfitPts,
        maxProfitPts,
        decimals = 2
    }) {
        const isBuy = direction === 'BUY';
        const minP = Math.max(1, Number(minProfitPts) || 25);
        const maxP = Math.max(minP, Number(maxProfitPts) || minP);
        const span = Math.max(0, maxP - minP);
        const barRange = Math.max(1e-6, candle.high - candle.low);
        const effAtr = Math.max(1e-6, Number(atr) || barRange);

        const bodyRatio = clampNum(Math.abs(candle.close - candle.open) / barRange, 0, 1);
        const closePos = clampNum((candle.close - candle.low) / barRange, 0, 1);
        const dirClose = isBuy ? closePos : (1 - closePos);

        const adxBoost = clampNum(((Number(adx) || 22) - 22) / 18, 0, 1);
        const rsiRoom = isBuy
            ? clampNum((78 - (Number(rsi) || 62)) / 18, 0.1, 1)
            : clampNum(((Number(rsi) || 38) - 22) / 18, 0.1, 1);
        const volBoost = Number.isFinite(volRatio) ? clampNum((volRatio - 1.0) / 1.4, 0.1, 1) : 0.45;
        const atrScale = clampNum((effAtr * 2.2 - minP) / Math.max(1, span), 0.12, 0.95);
        const bbRoom = (Number.isFinite(bbUp) && Number.isFinite(bbLo))
            ? (isBuy ? Math.max(0, bbUp - candle.close) : Math.max(0, candle.close - bbLo))
            : effAtr * 1.5;
        const bbBoost = clampNum(bbRoom / Math.max(1, effAtr * 2.4), 0.15, 1);

        // Keep Tgt 1 realistic & achievable so Target 1 hits consistently before reversal
        const potential1 = clampNum(0.32 * atrScale + 0.26 * adxBoost + 0.22 * volBoost + 0.20 * (0.5 * bodyRatio + 0.5 * dirClose), 0.08, 0.85);
        let tgt1Pts = roundPrice(minP + span * clampNum(0.06 + potential1 * 0.58, 0.06, 0.62), decimals);
        tgt1Pts = clampNum(tgt1Pts, minP, maxP);

        const potential2 = clampNum(0.34 * adxBoost + 0.28 * rsiRoom + 0.20 * volBoost + 0.18 * bbBoost, 0.15, 0.96);
        let tgt2Pts;
        if (span > (decimals === 0 ? 1 : 0.5)) {
            const minStep = decimals === 0 ? Math.max(10, Math.round(span * 0.12)) : Math.max(3, roundPrice(span * 0.12, decimals));
            const remSpan = Math.max(0, maxP - tgt1Pts);
            tgt2Pts = roundPrice(Math.min(maxP, tgt1Pts + Math.max(minStep, remSpan * (0.28 + potential2 * 0.66))), decimals);
            if (tgt2Pts <= tgt1Pts) tgt2Pts = roundPrice(maxP, decimals);
        } else {
            tgt2Pts = roundPrice(Math.min(maxP, tgt1Pts + Math.max(5, Math.round(effAtr * 0.6))), decimals);
        }

        return { tgt1Pts, tgt2Pts, movePotential: Number(potential1.toFixed(3)) };
    }

    // =========================================================================
    // Strict 5-Rule Check at Bar Index `i`
    // =========================================================================
    function evaluateDigitalBarRules(candles, i, ind, opts = {}) {
        const c = candles[i];
        const vwap = ind.vwap[i];
        const ema9 = ind.ema9[i];
        const ema21 = ind.ema21[i];
        const prevEma9 = i > 0 ? ind.ema9[i - 1] : ema9;
        const adx = ind.adx[i];
        const prevAdx = i > 0 ? ind.adx[i - 1] : null;
        const pdi = ind.plusDi[i];
        const mdi = ind.minusDi[i];
        const rsi = ind.rsi[i];
        const atr = ind.atr[i];
        const sqOn = ind.squeeze.squeezeOn[i];
        const sqDir = ind.squeeze.breakoutDir[i];
        const volRatio = ind.vol.ratio[i];
        const hasRealVol = ind.vol.hasRealVol[i];
        const isMetal = Boolean(opts.isMetal);
        const symbol = opts.symbol || (opts.isIndex ? '^NSEI' : '');
        const interval = opts.interval || '5m';

        const barRange = Math.max(1e-6, c.high - c.low);
        const effAtr = Number.isFinite(atr) && atr > 0 ? atr : barRange;
        const bodyRatio = Math.abs(c.close - c.open) / barRange;
        const closePos = (c.close - c.low) / barRange;
        const upperWickRatio = (c.high - Math.max(c.open, c.close)) / barRange;
        const lowerWickRatio = (Math.min(c.open, c.close) - c.low) / barRange;

        const ready = Number.isFinite(vwap) && Number.isFinite(ema9) && Number.isFinite(ema21) &&
            Number.isFinite(adx) && Number.isFinite(prevAdx) && Number.isFinite(rsi);

        // Rule 1: Strict IST Session Window (09:30–23:30 Indices/Bullions, 09:30–15:30 NSE Equities)
        // plus Midday Chop Filter (11:30 AM – 1:30 PM IST on Indian Indices) & volatility contraction gate
        const outsideSessionWindow = !isWithinAiDigitalSessionWindow(c.time, symbol, interval);
        const timeBlocked = outsideSessionWindow || isIndexMiddayChopBlocked(c.time, symbol, interval);
        const atrBase = Array.isArray(ind.atrAvg20) ? ind.atrAvg20[i] : null;
        const volExpansionOk = !Number.isFinite(atrBase) || atrBase <= 0 || effAtr >= atrBase * 0.72;

        // Category 1 — Trend (VWAP + EMA 9/21)
        const vwapBull = Number.isFinite(vwap) && c.close > vwap;
        const vwapBear = Number.isFinite(vwap) && c.close < vwap;
        const emaBull = Number.isFinite(ema9) && Number.isFinite(ema21) && c.close > ema21 && ema9 > ema21;
        const emaBear = Number.isFinite(ema9) && Number.isFinite(ema21) && c.close < ema21 && ema9 < ema21;
        const trendBull = vwapBull && emaBull;
        const trendBear = vwapBear && emaBear;

        // Category 2 — Momentum (TTM Squeeze + ADX > 22 rising + RSI)
        const sqBull = sqDir === 'UP';
        const sqBear = sqDir === 'DOWN';
        const adxRising = Number.isFinite(adx) && Number.isFinite(prevAdx) && adx > 22 && adx > prevAdx;
        const adxBull = adxRising && (!Number.isFinite(pdi) || !Number.isFinite(mdi) || pdi >= mdi);
        const adxBear = adxRising && (!Number.isFinite(pdi) || !Number.isFinite(mdi) || mdi >= pdi);
        const rsiBull = Number.isFinite(rsi) && rsi > 60 && rsi < 84;
        const rsiBear = Number.isFinite(rsi) && rsi < 40 && rsi > 16;
        const momentumBull = sqBull && adxBull && rsiBull;
        const momentumBear = sqBear && adxBear && rsiBear;

        // Category 3 — Volume / Institutional Participation
        // Strictly MANDATORY (>= 1.5x avg of prev 10 candles) on Gold Mini & Silver Mini (and Silver/Gold)
        // When spot index has no reported volume, enforce strong institutional body/range expansion instead of blind pass.
        const volSpikePass = !hasRealVol ? (!isMetal && bodyRatio >= 0.45 && barRange >= effAtr * 0.80) : (volRatio >= 1.5);
        const volPassForSignal = isMetal
            ? (hasRealVol && volRatio >= 1.5)
            : (hasRealVol ? (volRatio >= 1.05) : (bodyRatio >= 0.45 && barRange >= effAtr * 0.80));

        // Rule 3: Option Greeks (Delta & Gamma) — Capture crisp range Breakouts ONLY, never counter-trend reversals
        const breakoutBull = checkBreakoutClose(candles, i, 'BUY', 5);
        const breakoutBear = checkBreakoutClose(candles, i, 'SELL', 5);

        // Anti-SL / candle-quality discipline (prevent buying shooting-star tops or selling hammer bottoms)
        const notExhausted = barRange <= effAtr * 2.45;
        const ema9SlopingUp = !Number.isFinite(prevEma9) || ema9 >= prevEma9;
        const ema9SlopingDn = !Number.isFinite(prevEma9) || ema9 <= prevEma9;
        const bullStructureClean = c.close > c.open && closePos >= 0.56 && upperWickRatio <= 0.38 && notExhausted && ema9SlopingUp;
        const bearStructureClean = c.close < c.open && closePos <= 0.44 && lowerWickRatio <= 0.38 && notExhausted && ema9SlopingDn;

        let direction = null;
        if (ready && !timeBlocked && volExpansionOk && trendBull && momentumBull && volPassForSignal && breakoutBull && bullStructureClean) {
            direction = 'BUY';
        } else if (ready && !timeBlocked && volExpansionOk && trendBear && momentumBear && volPassForSignal && breakoutBear && bearStructureClean) {
            direction = 'SELL';
        }

        // Compute deterministic conviction score for card display (0..99)
        let score = 0;
        if (direction === 'BUY') {
            score = Math.min(99, Math.round(
                74 +
                clampNum((adx - 22) * 0.9, 0, 10) +
                clampNum((rsi - 60) * 0.45, 0, 8) +
                (Number.isFinite(volRatio) ? clampNum((volRatio - 1.0) * 6, 0, 7) : 3)
            ));
        } else if (direction === 'SELL') {
            score = Math.min(99, Math.round(
                74 +
                clampNum((adx - 22) * 0.9, 0, 10) +
                clampNum((40 - rsi) * 0.45, 0, 8) +
                (Number.isFinite(volRatio) ? clampNum((volRatio - 1.0) * 6, 0, 7) : 3)
            ));
        } else {
            const bullCount = (vwapBull ? 1 : 0) + (emaBull ? 1 : 0) + (sqBull ? 1 : 0) + (adxBull ? 1 : 0) + (rsiBull ? 1 : 0);
            const bearCount = (vwapBear ? 1 : 0) + (emaBear ? 1 : 0) + (sqBear ? 1 : 0) + (adxBear ? 1 : 0) + (rsiBear ? 1 : 0);
            score = Math.round(Math.max(bullCount, bearCount) * 18);
        }

        return {
            direction,
            score,
            effAtr,
            vwap,
            ema9,
            ema21,
            adx,
            prevAdx,
            adxRising,
            pdi,
            mdi,
            rsi,
            sqOn,
            sqDir,
            volRatio,
            hasRealVol,
            volSpikePass,
            timeBlocked,
            volExpansionOk,
            breakoutBull,
            breakoutBear,
            confluence: {
                trend: trendBull ? 'BUY' : (trendBear ? 'SELL' : 'NONE'),
                momentum: momentumBull ? 'BUY' : (momentumBear ? 'SELL' : 'NONE'),
                volume: volPassForSignal
            },
            checks: {
                vwap: vwapBull ? 'CALL' : (vwapBear ? 'PUT' : 'FLAT'),
                ema: emaBull ? 'CALL' : (emaBear ? 'PUT' : 'WAIT'),
                squeeze: sqBull ? 'UP' : (sqBear ? 'DOWN' : (sqOn ? 'SQUEEZE' : 'NONE')),
                adxOk: adxRising,
                rsiSide: rsiBull ? 'CALL' : (rsiBear ? 'PUT' : 'NEUTRAL'),
                volOk: volPassForSignal,
                timeOk: !timeBlocked,
                breakoutOk: direction ? true : (breakoutBull || breakoutBear)
            }
        };
    }

    // =========================================================================
    // Immutable Lock Persistence (separate from AI Charts storage)
    // =========================================================================
    function getLockCacheKey(symbol, interval, minProfitPts, maxProfitPts) {
        return `${String(symbol || '^NSEI').toUpperCase()}|${String(interval || '5m')}|${Number(minProfitPts) || 50}|${Number(maxProfitPts) || 100}`;
    }

    function loadLockMap(cacheKey, useLocalStorage = true) {
        let map = memoryLockStore.get(cacheKey);
        if (map) return map;
        map = new Map();
        if (useLocalStorage && typeof localStorage !== 'undefined') {
            try {
                const raw = localStorage.getItem(STORAGE_KEY_PREFIX + cacheKey);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) {
                        for (const item of parsed) {
                            if (item && item.id) {
                                const badSameCandle = Number(item.outcomeTime) > 0 && Number(item.signalTime) > 0 && Number(item.outcomeTime) <= Number(item.signalTime);
                                const cleanItem = badSameCandle
                                    ? { ...item, status: 'ACTIVE', targetHitLevel: 0, outcomeTime: null, outcomePrice: null, outcomeSpotPrice: null, tgt2Hit: false }
                                    : item;
                                map.set(item.id, Object.freeze({ ...cleanItem }));
                            }
                        }
                    }
                }
            } catch (_) {}
        }
        memoryLockStore.set(cacheKey, map);
        return map;
    }

    function persistLockMap(cacheKey, map, useLocalStorage = true) {
        if (!useLocalStorage || typeof localStorage === 'undefined') return;
        try {
            const arr = Array.from(map.values()).slice(-100);
            localStorage.setItem(STORAGE_KEY_PREFIX + cacheKey, JSON.stringify(arr));
        } catch (_) {}
    }

    function isLockedConsistent(locked, candle) {
        if (Shared && typeof Shared.isLockedSignalConsistentWithCandle === 'function') {
            return Shared.isLockedSignalConsistentWithCandle(locked, candle);
        }
        if (!locked || !candle) return false;
        const entry = Number(locked.entry);
        const close = Number(candle.close);
        if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(close) || close <= 0) return false;
        return Math.abs(entry - close) / close <= 0.015;
    }

    function evaluateOutcome(sig, candles, sIdx, livePrice) {
        if (Shared && typeof Shared.evaluateSignalOutcome === 'function') {
            return Shared.evaluateSignalOutcome(sig, candles, sIdx, livePrice);
        }
        return sig;
    }

    // =========================================================================
    // Main AI DIGITAL Signal Generator (Strictly 5 Indicators)
    // =========================================================================
    function generateAiDigitalSignals(candles, options = {}) {
        const emptyResult = {
            signals: [],
            markers: [],
            compositeBias: {
                direction: 'NEUTRAL',
                strengthTier: 'Waiting Strict Setup',
                strengthCode: 'NEUTRAL',
                tierLevel: 'neutral',
                score: 0
            },
            snapshot: {
                adx: null,
                adxRising: false,
                rsi: null,
                vwapBias: 'FLAT',
                emaBias: 'WAIT',
                squeezeState: 'NONE',
                volRatio: null,
                volSpikeRequired: false,
                isIndex: false,
                allPassed: false
            },
            indicators: {
                vwap: [],
                ema9: [],
                ema21: [],
                bb: { upper: [], middle: [], lower: [] },
                kc: { upper: [], mid: [], lower: [] },
                squeeze: { squeezeOn: [], squeezeRelease: [], momentum: [], breakoutDir: [] },
                adx: [],
                plusDi: [],
                minusDi: [],
                rsi: [],
                atr: [],
                vol: { avg10: [], ratio: [], hasRealVol: [] }
            },
            stats: { total: 0, targetHit: 0, slHit: 0, active: 0, winRate: 0, netPts: 0 }
        };

        if (!Array.isArray(candles) || candles.length < 30) {
            return emptyResult;
        }

        const symbol = String(options.symbol || '^NSEI').toUpperCase();
        const interval = String(options.interval || '5m');
        const effectiveBand = getEffectiveProfitBand(symbol, options.minProfitPts, options.maxProfitPts);
        const minProfitPts = effectiveBand.minProfitPts;
        const maxProfitPts = effectiveBand.maxProfitPts;
        const isMetal = isMcxMiniOrMetalSymbol(symbol);
        const isIndex = isIndianIndexSymbol(symbol);
        const decimals = Number.isFinite(Number(options.decimals)) ? Number(options.decimals) : getPrecisionForSymbol(symbol);
        const livePrice = Number.isFinite(Number(options.livePrice)) ? Number(options.livePrice) : null;
        const excludeLastBar = options.excludeLastBar !== false;
        const useLocalStorage = options.useLocalStorage !== false;

        const closes = candles.map(c => Number(c.close) || 0);
        const bb = computeBollingerBands(candles, 20, 2);
        const kc = computeKeltnerChannel(candles, 20, 1.5);
        const squeeze = computeTTMSqueeze(candles, bb, kc, 20);
        const adxData = computeADX(candles, 14);
        const atrArr = computeATR(candles, 14);
        const ind = {
            vwap: computeSessionVWAP(candles),
            ema9: computeEMA(closes, 9),
            ema21: computeEMA(closes, 21),
            bb,
            kc,
            squeeze,
            adx: adxData.adx,
            plusDi: adxData.plusDi,
            minusDi: adxData.minusDi,
            rsi: computeRSI(closes, 14),
            atr: atrArr,
            atrAvg20: computeATRBaseline(atrArr, 20),
            vol: computeVolumeSpike10(candles)
        };

        const cacheKey = getLockCacheKey(symbol, interval, minProfitPts, maxProfitPts);
        const lockMap = loadLockMap(cacheKey, useLocalStorage);
        let lockMutated = false;

        // Rule 4: Zero Repainting — signals fire strictly on Candle Close
        const maxSignalIdx = excludeLastBar ? candles.length - 2 : candles.length - 1;
        const minCooldownBars = isMetal ? 10 : (isIndex ? 7 : 6);
        let lastEmittedIdx = -999;

        const idxByTime = new Map();
        for (let i = 0; i < candles.length; i++) idxByTime.set(candles[i].time, i);

        const rawSignals = [];
        let activeOpenSig = null;

        for (let i = 28; i <= maxSignalIdx; i++) {
            const c = candles[i];
            if (!c) continue;

            if (activeOpenSig) {
                const isB = activeOpenSig.direction === 'BUY';
                const t1 = activeOpenSig.tgt1 ?? activeOpenSig.target;
                const s2 = activeOpenSig.sl2 ?? activeOpenSig.sl;
                if ((isB && (c.high >= t1 || c.low <= s2)) || (!isB && (c.low <= t1 || c.high >= s2))) {
                    activeOpenSig = null;
                }
            }

            const buyId = `AID_BUY_${c.time}`;
            const sellId = `AID_SELL_${c.time}`;
            const inSessionWindow = isWithinAiDigitalSessionWindow(c.time, symbol, interval);
            if (!inSessionWindow) {
                if (lockMap.has(buyId)) {
                    lockMap.delete(buyId);
                    lockMutated = true;
                }
                if (lockMap.has(sellId)) {
                    lockMap.delete(sellId);
                    lockMutated = true;
                }
                continue;
            }
            if (lockMap.has(buyId)) {
                const locked = lockMap.get(buyId);
                if (isLockedConsistent(locked, c)) {
                    rawSignals.push(locked);
                    activeOpenSig = locked;
                    lastEmittedIdx = i;
                    continue;
                }
                lockMap.delete(buyId);
                lockMutated = true;
            }
            if (lockMap.has(sellId)) {
                const locked = lockMap.get(sellId);
                if (isLockedConsistent(locked, c)) {
                    rawSignals.push(locked);
                    activeOpenSig = locked;
                    lastEmittedIdx = i;
                    continue;
                }
                lockMap.delete(sellId);
                lockMutated = true;
            }

            if (i - lastEmittedIdx < minCooldownBars) continue;

            const evalRes = evaluateDigitalBarRules(candles, i, ind, { isMetal, isIndex, symbol, interval });
            if (!evalRes.direction) continue;
            if (activeOpenSig && activeOpenSig.direction === evalRes.direction) continue;

            const direction = evalRes.direction;
            const entry = decimals >= 1 ? roundEntryPrice010(c.close) : roundPrice(c.close, 0);
            const effAtr = evalRes.effAtr;

            // Ensure ATR volatility can legitimately achieve profit band without overreaching
            if (isMetal && effAtr < 130) continue;
            if (isIndex && effAtr < (symbol === '^BSESN' ? 55 : 12)) continue;

            const targetPlan = computeDigitalTargets({
                candle: c,
                direction,
                atr: effAtr,
                bbUp: ind.bb.upper[i],
                bbLo: ind.bb.lower[i],
                adx: evalRes.adx,
                rsi: evalRes.rsi,
                volRatio: evalRes.volRatio,
                minProfitPts,
                maxProfitPts,
                decimals
            });

            const slPlan = computeAiDigitalDynamicSL({
                candles,
                idx: i,
                direction,
                entry,
                atr: effAtr,
                vwap: evalRes.vwap,
                ema21: evalRes.ema21,
                tgt1Pts: targetPlan.tgt1Pts,
                maxProfitPts,
                isIndex,
                decimals
            });

            const tgt1Pts = targetPlan.tgt1Pts;
            const tgt2Pts = targetPlan.tgt2Pts;
            const tgt1 = roundPrice(direction === 'BUY' ? (entry + tgt1Pts) : (entry - tgt1Pts), decimals);
            const tgt2 = roundPrice(direction === 'BUY' ? (entry + tgt2Pts) : (entry - tgt2Pts), decimals);
            if (tgt1 <= 0 || tgt2 <= 0 || slPlan.sl1 <= 0 || slPlan.sl2 <= 0) continue;

            const sigId = direction === 'BUY' ? buyId : sellId;
            const label = direction === 'BUY' ? 'STRONG CALL (CE)' : 'STRONG PUT (PE)';
            const reasons = [
                direction === 'BUY' ? 'Price > VWAP & 21 EMA' : 'Price < VWAP & 21 EMA',
                `EMA 9 ${direction === 'BUY' ? '>' : '<'} 21`,
                `TTM Squeeze ${direction === 'BUY' ? '↑' : '↓'}`,
                `ADX ${evalRes.adx.toFixed(1)}↑`,
                `RSI ${evalRes.rsi.toFixed(1)}`
            ];
            if (isMetal && Number.isFinite(evalRes.volRatio)) {
                reasons.push(`Vol ${evalRes.volRatio.toFixed(1)}x`);
            } else if (isIndex) {
                reasons.push(`ATR SL`);
            }

            const frozenSig = Object.freeze({
                id: sigId,
                symbol,
                interval,
                time: c.time,
                signalTime: c.time,
                direction,
                type: label,
                strengthTier: label,
                strengthCode: direction === 'BUY' ? 'STRONG_CALL' : 'STRONG_PUT',
                tierLevel: 'strong',
                strengthScore: evalRes.score,
                entry,
                tgt1,
                tgt2,
                sl1: slPlan.sl1,
                sl2: slPlan.sl1,
                target: tgt1,
                sl: slPlan.sl1,
                profitPts: roundPrice(Math.abs(tgt1 - entry), decimals),
                profitPts2: roundPrice(Math.abs(tgt2 - entry), decimals),
                riskPts: roundPrice(Math.abs(entry - slPlan.sl1), decimals),
                riskPts1: roundPrice(Math.abs(entry - slPlan.sl1), decimals),
                movePotential: targetPlan.movePotential,
                confidence: evalRes.score,
                reasons: Object.freeze(reasons),
                status: 'ACTIVE',
                targetHitLevel: 0,
                outcomeTime: null,
                outcomePrice: null,
                tgt2Hit: false
            });

            lockMap.set(sigId, frozenSig);
            lockMutated = true;
            rawSignals.push(frozenSig);
            activeOpenSig = frozenSig;
            lastEmittedIdx = i;
        }

        const latestCandle = candles[candles.length - 1];
        const currentMarketPrice = Number.isFinite(livePrice) && livePrice > 0
            ? livePrice
            : Number(latestCandle?.close || 0);
        const aiChartsIndicators = computeAiChartsIndicatorArrays(candles);

        const evaluatedSignals = [];
        let targetHit = 0;
        let slHit = 0;
        let active = 0;
        let netPts = 0;

        for (let i = 0; i < rawSignals.length; i++) {
            const sig = rawSignals[i];
            const sIdx = idxByTime.has(sig.signalTime) ? idxByTime.get(sig.signalTime) : -1;
            const updated = evaluateOutcome(sig, candles, sIdx, livePrice);
            if (updated !== sig) {
                lockMap.set(updated.id, updated);
                lockMutated = true;
            }
            const aiConf = evaluateAiChartsConfluenceForSignal(updated, candles, aiChartsIndicators, currentMarketPrice);
            const poss = computeSignalTargetPossibility({
                sig: updated,
                candles,
                ind,
                aiChartsConfluence: aiConf,
                currentPrice: currentMarketPrice
            });
            const enriched = Object.freeze({
                ...updated,
                possibilityPct: poss.possibilityPct,
                aiChartsScore: aiConf.score,
                aiChartsAligned: aiConf.alignedCount,
                aiChartsTotal: aiConf.totalCount,
                masterCallScore: computeRawMasterSignalScore(updated, poss.possibilityPct, aiConf.score)
            });
            evaluatedSignals.push(enriched);
            if (enriched.status === 'TARGET_HIT') {
                targetHit++;
                netPts += enriched.tgt2Hit ? (enriched.profitPts2 || enriched.profitPts) : enriched.profitPts;
            } else if (enriched.status === 'SL_HIT') {
                slHit++;
                netPts -= enriched.riskPts;
            } else {
                active++;
            }
        }

        if (lockMutated) {
            persistLockMap(cacheKey, lockMap, useLocalStorage);
        }

        // Rule checklist snapshot on latest CLOSED candle (Zero Repainting)
        const latestClosedIdx = excludeLastBar ? Math.max(0, candles.length - 2) : (candles.length - 1);
        const latestEval = evaluateDigitalBarRules(candles, latestClosedIdx, ind, { isMetal, isIndex, symbol, interval });
        let compositeBias = {
            direction: 'NEUTRAL',
            strengthTier: latestEval.timeBlocked ? 'Lunch Chop Block (11:30–13:30)' : 'Strict Wait',
            strengthCode: 'NEUTRAL',
            tierLevel: 'neutral',
            score: latestEval.score
        };
        if (!latestEval.timeBlocked) {
            if (latestEval.direction === 'BUY') {
                compositeBias = { direction: 'BUY', strengthTier: 'STRONG CALL (CE)', strengthCode: 'STRONG_CALL', tierLevel: 'strong', score: latestEval.score };
            } else if (latestEval.direction === 'SELL') {
                compositeBias = { direction: 'SELL', strengthTier: 'STRONG PUT (PE)', strengthCode: 'STRONG_PUT', tierLevel: 'strong', score: latestEval.score };
            }
        }

        const resolvedCount = targetHit + slHit;
        const winRate = resolvedCount > 0 ? Math.round((targetHit / resolvedCount) * 100) : 0;

        return {
            signals: evaluatedSignals,
            markers: [],
            compositeBias,
            snapshot: {
                adx: Number.isFinite(latestEval.adx) ? Number(latestEval.adx.toFixed(1)) : null,
                adxRising: Boolean(latestEval.adxRising),
                rsi: Number.isFinite(latestEval.rsi) ? Number(latestEval.rsi.toFixed(1)) : null,
                vwapBias: latestEval.checks.vwap,
                emaBias: latestEval.checks.ema,
                squeezeState: latestEval.checks.squeeze,
                volRatio: Number.isFinite(latestEval.volRatio) ? Number(latestEval.volRatio.toFixed(2)) : null,
                volSpikeRequired: isMetal,
                volOk: Boolean(latestEval.checks.volOk),
                timeBlocked: Boolean(latestEval.timeBlocked),
                volExpansionOk: Boolean(latestEval.volExpansionOk),
                isIndex,
                allPassed: Boolean(latestEval.direction)
            },
            indicators: ind,
            effectiveBand,
            stats: {
                total: evaluatedSignals.length,
                targetHit,
                slHit,
                active,
                winRate,
                netPts: roundPrice(netPts, decimals)
            }
        };
    }

    // =========================================================================
    // Strict 5-Indicator Series Builder (NO Supertrend, NO EMA20/60, NO Pivot!)
    // =========================================================================
    function toLinePoints(candles, values) {
        const out = [];
        if (!Array.isArray(candles) || !Array.isArray(values)) return out;
        const n = Math.min(candles.length, values.length);
        for (let i = 0; i < n; i++) {
            const v = values[i];
            if (v !== null && v !== undefined && Number.isFinite(Number(v))) {
                out.push({ time: candles[i].time, value: Number(v) });
            }
        }
        return out;
    }

    function normalizeDigitalIndicators(flags, fallback = null) {
        const fb = fallback && typeof fallback === 'object' ? fallback : {};
        const src = flags && typeof flags === 'object' ? flags : {};
        const out = {};
        for (let i = 0; i < ALL_DIGITAL_IND_KEYS.length; i++) {
            const k = ALL_DIGITAL_IND_KEYS[i];
            if (typeof src[k] === 'boolean') out[k] = src[k];
            else if (typeof fb[k] === 'boolean') out[k] = fb[k];
            else out[k] = true; // Strict 5 strategy indicators default ON in AI DIGITAL
        }
        return out;
    }

    function buildDigitalIndicatorSeriesData(candles, indicators, activeFlags = {}) {
        const flags = normalizeDigitalIndicators(activeFlags);
        if (!Array.isArray(candles) || candles.length === 0) {
            return {
                vwap: [],
                ema9: [],
                ema21: [],
                bbUpper: [],
                bbMiddle: [],
                bbLower: [],
                kcUpper: [],
                kcLower: [],
                adx: [],
                rsi: [],
                volume: []
            };
        }

        const ind = indicators || {};
        const closes = candles.map(c => Number(c.close) || 0);

        const vwap = flags.vwap
            ? toLinePoints(candles, (Array.isArray(ind.vwap) && ind.vwap.length === candles.length) ? ind.vwap : computeSessionVWAP(candles))
            : [];

        let ema9 = [];
        let ema21 = [];
        if (flags.ema921) {
            const e9 = (Array.isArray(ind.ema9) && ind.ema9.length === candles.length) ? ind.ema9 : computeEMA(closes, 9);
            const e21 = (Array.isArray(ind.ema21) && ind.ema21.length === candles.length) ? ind.ema21 : computeEMA(closes, 21);
            ema9 = toLinePoints(candles, e9);
            ema21 = toLinePoints(candles, e21);
        }

        let bbUpper = [];
        let bbMiddle = [];
        let bbLower = [];
        let kcUpper = [];
        let kcLower = [];
        if (flags.squeeze) {
            const bbObj = (ind.bb && Array.isArray(ind.bb.middle) && ind.bb.middle.length === candles.length)
                ? ind.bb : computeBollingerBands(candles, 20, 2);
            const kcObj = (ind.kc && Array.isArray(ind.kc.mid) && ind.kc.mid.length === candles.length)
                ? ind.kc : computeKeltnerChannel(candles, 20, 1.5);
            bbUpper = toLinePoints(candles, bbObj.upper);
            bbMiddle = toLinePoints(candles, bbObj.middle);
            bbLower = toLinePoints(candles, bbObj.lower);
            kcUpper = toLinePoints(candles, kcObj.upper);
            kcLower = toLinePoints(candles, kcObj.lower);
        }

        let adx = [];
        let rsi = [];
        if (flags.adxRsi) {
            const adxArr = (Array.isArray(ind.adx) && ind.adx.length === candles.length)
                ? ind.adx : computeADX(candles, 14).adx;
            const rsiArr = (Array.isArray(ind.rsi) && ind.rsi.length === candles.length)
                ? ind.rsi : computeRSI(closes, 14);
            adx = toLinePoints(candles, adxArr);
            rsi = toLinePoints(candles, rsiArr);
        }

        let volume = [];
        if (flags.volume) {
            const volObj = (ind.vol && Array.isArray(ind.vol.ratio) && ind.vol.ratio.length === candles.length)
                ? ind.vol : computeVolumeSpike10(candles);
            volume = candles.map((c, idx) => {
                const isSpike = Boolean(volObj.hasRealVol[idx] && Number(volObj.ratio[idx]) >= 1.5);
                const isUp = c.close >= c.open;
                return {
                    time: c.time,
                    value: Math.max(0, Number(c.volume) || 0),
                    color: isSpike
                        ? (isUp ? '#22d3ee' : '#f59e0b') // Highlight >= 1.5x institutional volume spikes!
                        : (isUp ? 'rgba(34, 197, 94, 0.45)' : 'rgba(239, 68, 68, 0.45)')
                };
            });
        }

        return {
            vwap,
            ema9,
            ema21,
            bbUpper,
            bbMiddle,
            bbLower,
            kcUpper,
            kcLower,
            adx,
            rsi,
            volume
        };
    }

    function clearLockedSignals(symbol, interval, minProfitPts = 50, maxProfitPts = 100) {
        const key = getLockCacheKey(symbol, interval, minProfitPts, maxProfitPts);
        memoryLockStore.delete(key);
        if (typeof localStorage !== 'undefined') {
            try { localStorage.removeItem(STORAGE_KEY_PREFIX + key); } catch (_) {}
        }
    }

    // =========================================================================
    // Pure AI DIGITAL LIST Ledger Helpers (100% Parity with Suggestion Window)
    // =========================================================================
    const AID_INDEX_CODES = ['NIFTY', 'BANKNIFTY', 'SENSEX', 'GOLD', 'GOLDM', 'SILVER', 'SILVERM'];

    function formatLedgerNumber(val, decimals = 2) {
        const n = Number(val);
        if (!Number.isFinite(n)) return '--';
        return n.toLocaleString('en-IN', {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals
        });
    }

    function extractCleanBaseSymbolToken(rawSym) {
        let s = String(rawSym || '').toUpperCase().trim();
        if (!s) return '';
        // Strip notification title prefixes like "BUY CALL (CE): " or "Target Hit (TGT 1 HIT): "
        if (s.includes(':')) {
            s = s.slice(s.lastIndexOf(':') + 1).trim();
        }
        // Strip parenthesized expiry/tags like "(29DEC2026)" or "(CE)"
        s = s.replace(/\([^)]*\)/g, ' ').trim();
        // Strip ISO dates or option expiry tokens like 29DEC2026 / 15DEC26
        s = s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ');
        s = s.replace(/\b\d{1,2}[A-Z]{3}\d{2,4}\b/g, ' ');
        // Strip strike + option side like "64000 PE" or "24500 CE"
        s = s.replace(/\b\d+(?:\.\d+)?\s*(?:CE|PE|CALL|PUT)\b/g, ' ');
        s = s.replace(/\b(?:CE|PE|CALL|PUT|FUT|OPT)\b/g, ' ');
        s = s.replace(/\s+/g, ' ').trim();
        // Match multi-word indices/bullions first
        if (/^(\^?NSEI|NIFTY\s*50|NIFTY50|NIFTY)\b/.test(s)) return 'NIFTY 50';
        if (/^(\^?BSESN|SENSEX)\b/.test(s)) return 'SENSEX';
        if (/^(\^?NSEBANK|BANK\s*NIFTY|BANKNIFTY)\b/.test(s)) return 'BANK NIFTY';
        if (/^(GOLDM_INR|GOLDM|GOLD\s*MINI)\b/.test(s)) return 'GOLD MINI';
        if (/^(GOLD_INR|GOLD)\b/.test(s)) return 'GOLD';
        if (/^(SILVERM_INR|SILVERM|SILVER\s*MINI)\b/.test(s)) return 'SILVER MINI';
        if (/^(SILVER_INR|SILVER)\b/.test(s)) return 'SILVER';
        if (/^(FIN\s*NIFTY|FINNIFTY)\b/.test(s)) return 'FINNIFTY';
        if (/^(MIDCP\s*NIFTY|MIDCPNIFTY)\b/.test(s)) return 'MIDCPNIFTY';
        const firstToken = s.split(/\s+/)[0] || s;
        return firstToken.replace(/\.NS$|\.BO$/i, '').replace(/^\^/, '').trim();
    }

    function getStandardDisplaySymbol(rawSym) {
        const s = extractCleanBaseSymbolToken(rawSym);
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
        const s = extractCleanBaseSymbolToken(rawSym);
        if (s === 'NIFTY 50' || s === 'NIFTY') return 'NIFTY';
        if (s === 'SENSEX') return 'SENSEX';
        if (s === 'BANK NIFTY' || s === 'BANKNIFTY') return 'BANKNIFTY';
        if (s === 'GOLD') return 'GOLD';
        if (s === 'GOLD MINI' || s === 'GOLDM') return 'GOLDM';
        if (s === 'SILVER') return 'SILVER';
        if (s === 'SILVER MINI' || s === 'SILVERM') return 'SILVERM';
        return s;
    }

    function isStockSymbol(rawSym) {
        const code = getScriptCodeForChart(rawSym);
        return !AID_INDEX_CODES.includes(code);
    }

    function normalizeLedgerTimeStr(t) {
        return String(t || '').trim().replace(/\s+/g, ' ').toUpperCase();
    }

    function parseLedgerEntryTimestamp(item) {
        if (!item) return 0;
        const sigSec = Number(item.signalTimeSec);
        if (Number.isFinite(sigSec) && sigSec > 1e8) {
            return Math.round(sigSec * 1000);
        }
        if (item.dateStr && item.timeStr) {
            const cleanTime = String(item.timeStr)
                .replace(/\s*(am|pm)$/i, (_, ap) => ` ${ap.toUpperCase()}`)
                .trim();
            const parsed = Date.parse(`${item.dateStr} ${cleanTime} GMT+0530`);
            if (Number.isFinite(parsed) && parsed > 0) {
                return parsed;
            }
        }
        if (Number.isFinite(Number(item.createdAt)) && Number(item.createdAt) > 0) return Number(item.createdAt);
        if (Number.isFinite(Number(item.timestamp)) && Number(item.timestamp) > 0) return Number(item.timestamp);
        return 0;
    }

    function normalizeLedgerSource(src) {
        const s = String(src || '').trim().toLowerCase();
        if (s === 'candle_chart_basic' || s === 'candle chart basic' || s === 'candle_basic' || s === 'candlebasic' || s === 'ccb') {
            return 'candle_chart_basic';
        }
        if (s === 'ai_charts' || s === 'aicharts' || s === 'ai charts' || s === 'standard' || s === 'aic') {
            return 'ai_charts';
        }
        return 'ai_digital';
    }

    function getLedgerSourceLabel(src) {
        const norm = normalizeLedgerSource(src);
        if (norm === 'candle_chart_basic') return 'Candle Chart Basic';
        if (norm === 'ai_charts') return 'AI CHARTS';
        return 'AI DIGITAL';
    }

    function getLedgerNaturalKey(item) {
        if (!item) return '';
        const src = normalizeLedgerSource(item.source);
        const sym = getStandardDisplaySymbol(item.symbol);
        const sec = Number(item.signalTimeSec);
        if (Number.isFinite(sec) && sec > 1e8) {
            return `${src}|${sym}|sec:${Math.round(sec)}`;
        }
        return `${src}|${sym}|dt:${String(item.dateStr || '').trim().toUpperCase()}|${normalizeLedgerTimeStr(item.timeStr)}`;
    }

    // =========================================================================
    // AI CHARTS All-Indicators Confluence, Possibility (%) & Master Call Engine
    // =========================================================================
    function computeAiChartsIndicatorArrays(candles) {
        if (!Array.isArray(candles) || candles.length === 0) return null;
        const closes = candles.map(c => Number(c.close) || 0);
        const st = (Shared && typeof Shared.computeSupertrend === 'function')
            ? Shared.computeSupertrend(candles, 7, 2)
            : null;
        const ema20 = (Shared && typeof Shared.computeEMA === 'function')
            ? Shared.computeEMA(closes, 20)
            : computeEMA(closes, 20);
        const ema60 = (Shared && typeof Shared.computeEMA === 'function')
            ? Shared.computeEMA(closes, 60)
            : computeEMA(closes, 60);
        const vwap = (Shared && typeof Shared.computeSessionVWAP === 'function')
            ? Shared.computeSessionVWAP(candles)
            : computeSessionVWAP(candles);
        const bb = (Shared && typeof Shared.computeBollingerBands === 'function')
            ? Shared.computeBollingerBands(candles, 20, 2)
            : computeBollingerBands(candles, 20, 2);
        const rsi = (Shared && typeof Shared.computeRSI === 'function')
            ? Shared.computeRSI(closes, 14)
            : computeRSI(closes, 14);
        const volSma = (Shared && typeof Shared.computeVolumeSMA === 'function')
            ? Shared.computeVolumeSMA(candles, 20)
            : null;
        const er = (Shared && typeof Shared.computeEfficiencyRatio === 'function')
            ? Shared.computeEfficiencyRatio(closes, 10)
            : null;
        const pivots = (Shared && typeof Shared.computeStandardPivots === 'function')
            ? Shared.computeStandardPivots(candles)
            : null;
        return { st, ema20, ema60, vwap, bb, rsi, volSma, er, pivots };
    }

    function evaluateAiChartsConfluenceForSignal(sig, candles, aiInd, currentPrice) {
        if (!sig || !Array.isArray(candles) || candles.length === 0) {
            return { score: 50, alignedCount: 0, totalCount: 8, momentumScore: 50 };
        }
        const idx = candles.length - 1;
        const last = candles[idx];
        const price = Number.isFinite(Number(currentPrice)) && Number(currentPrice) > 0
            ? Number(currentPrice)
            : Number(last?.close || 0);
        const isBuy = sig.direction === 'BUY';

        let aligned = 0;
        let evaluated = 0;

        // 1) Supertrend (7, 2)
        const stDir = aiInd?.st?.dir ? aiInd.st.dir[idx] : null;
        if (stDir === 1 || stDir === -1) {
            evaluated++;
            if ((isBuy && stDir === 1) || (!isBuy && stDir === -1)) aligned++;
        }

        // 2) EMA 20 vs EMA 60 trend alignment
        const e20 = aiInd?.ema20?.[idx];
        const e60 = aiInd?.ema60?.[idx];
        if (Number.isFinite(e20) && Number.isFinite(e60)) {
            evaluated++;
            if ((isBuy && e20 > e60 && price >= e20 * 0.999) || (!isBuy && e20 < e60 && price <= e20 * 1.001)) {
                aligned++;
            }
        }

        // 3) Session VWAP
        const vw = aiInd?.vwap?.[idx];
        if (Number.isFinite(vw) && vw > 0) {
            evaluated++;
            if ((isBuy && price > vw) || (!isBuy && price < vw)) aligned++;
        }

        // 4) Bollinger Bands (20, 2) mid-band bias
        const bbMid = aiInd?.bb?.middle?.[idx];
        if (Number.isFinite(bbMid) && bbMid > 0) {
            evaluated++;
            if ((isBuy && price > bbMid) || (!isBuy && price < bbMid)) aligned++;
        }

        // 5) RSI (14) directional momentum (not exhausted)
        const r = aiInd?.rsi?.[idx];
        if (Number.isFinite(r)) {
            evaluated++;
            if ((isBuy && r >= 54 && r <= 82) || (!isBuy && r <= 46 && r >= 18)) aligned++;
        }

        // 6) Volume vs Volume SMA(20)
        const vs = aiInd?.volSma?.[idx];
        const curVol = Number(last?.volume) || 0;
        if (Number.isFinite(vs) && vs > 0 && curVol > 0) {
            evaluated++;
            if (curVol >= vs * 0.95) aligned++;
        }

        // 7) Efficiency Ratio (clean directional trend vs chop)
        const erVal = aiInd?.er?.[idx];
        if (Number.isFinite(erVal)) {
            evaluated++;
            if (erVal >= 0.28) aligned++;
        }

        // 8) Standard Pivot Point (P)
        const pivP = Number(aiInd?.pivots?.p ?? aiInd?.pivots?.P);
        if (Number.isFinite(pivP) && pivP > 0) {
            evaluated++;
            if ((isBuy && price >= pivP) || (!isBuy && price <= pivP)) aligned++;
        }

        // Short-term 3-bar price momentum in signal direction
        const lookIdx = Math.max(0, idx - 3);
        const prevClose = Number(candles[lookIdx]?.close || price);
        const dirMove = isBuy ? (price - prevClose) : (prevClose - price);
        const momentumBonus = dirMove > 0 ? 8 : (dirMove < 0 ? -6 : 0);

        const ratio = evaluated > 0 ? (aligned / evaluated) : 0.5;
        const score = Math.round(clampNum(ratio * 92 + momentumBonus, 10, 99));
        return {
            score,
            alignedCount: aligned,
            totalCount: Math.max(1, evaluated),
            momentumScore: dirMove > 0 ? 80 : (dirMove < 0 ? 30 : 55)
        };
    }

    function computeSignalTargetPossibility({
        sig,
        candles = [],
        ind = null,
        aiChartsConfluence = null,
        currentPrice = null
    } = {}) {
        if (!sig) return { possibilityPct: 50, label: '50%' };
        if (sig.status === 'TARGET_HIT') {
            return { possibilityPct: 100, label: '100%' };
        }
        if (sig.status === 'SL_HIT') {
            return { possibilityPct: 0, label: '0%' };
        }

        // Active / OPEN signal: calculate live probability from current market movement + AI DIGITAL & AI CHARTS indicators
        const isBuy = sig.direction === 'BUY';
        const entry = Number(sig.entry);
        const t1 = Number(sig.tgt1 ?? sig.target);
        const s2 = Number(sig.sl2 ?? sig.sl);
        const lastClose = Array.isArray(candles) && candles.length > 0
            ? Number(candles[candles.length - 1]?.close)
            : entry;
        const cur = (Number.isFinite(Number(currentPrice)) && Number(currentPrice) > 0)
            ? Number(currentPrice)
            : lastClose;

        // 1) Base conviction from signal strength (48..60)
        const baseConf = clampNum(Number(sig.confidence ?? sig.strengthScore ?? 76), 55, 95);
        let pct = 46 + ((baseConf - 55) / 40) * 14;

        // 2) Live market movement progress between Entry -> Target 1 vs Stop Loss (-24 to +24)
        if (Number.isFinite(entry) && Number.isFinite(cur) && Number.isFinite(t1) && Number.isFinite(s2)) {
            const tgtSpan = Math.max(1e-6, Math.abs(t1 - entry));
            const slSpan = Math.max(1e-6, Math.abs(entry - s2));
            const favorableMove = isBuy ? (cur - entry) : (entry - cur);
            if (favorableMove >= 0) {
                const prog = clampNum(favorableMove / tgtSpan, 0, 1.2);
                pct += prog * 22;
            } else {
                const riskProg = clampNum(Math.abs(favorableMove) / slSpan, 0, 1.0);
                pct -= riskProg * 24;
            }
        }

        // 3) Current AI DIGITAL 5-Gate indicators state (-10 to +12)
        if (ind && Array.isArray(candles) && candles.length > 0) {
            const idx = candles.length - 1;
            const vw = ind.vwap?.[idx];
            const e9 = ind.ema9?.[idx];
            const e21 = ind.ema21?.[idx];
            const adx = ind.adx?.[idx];
            const prevAdx = idx > 0 ? ind.adx?.[idx - 1] : null;
            const rsi = ind.rsi?.[idx];

            if (Number.isFinite(vw)) {
                pct += ((isBuy && cur > vw) || (!isBuy && cur < vw)) ? 3 : -3;
            }
            if (Number.isFinite(e9) && Number.isFinite(e21)) {
                pct += ((isBuy && e9 > e21) || (!isBuy && e9 < e21)) ? 3 : -3;
            }
            if (Number.isFinite(adx) && adx > 22) {
                pct += (Number.isFinite(prevAdx) && adx >= prevAdx) ? 3 : 1;
            }
            if (Number.isFinite(rsi)) {
                if ((isBuy && rsi >= 56 && rsi <= 82) || (!isBuy && rsi <= 44 && rsi >= 18)) pct += 3;
                else if ((isBuy && rsi < 45) || (!isBuy && rsi > 55)) pct -= 4;
            }
        }

        // 4) AI CHARTS full indicator confluence (-10 to +14)
        const aiScore = Number(aiChartsConfluence?.score);
        if (Number.isFinite(aiScore)) {
            pct += ((aiScore - 50) / 50) * 14;
        }

        const clamped = Math.round(clampNum(pct, 15, 96));
        return { possibilityPct: clamped, label: `${clamped}%` };
    }

    function parseMaxPointsFromLedgerItem(item) {
        if (!item) return 0;
        const explicit = Number(item.maxProfitPts);
        if (Number.isFinite(explicit) && explicit > 0) return explicit;
        const raw = String(item.pointsTargeted || '');
        const nums = raw.match(/\d+(?:\.\d+)?/g);
        if (!nums || nums.length === 0) return 0;
        return Math.max(...nums.map(Number).filter(Number.isFinite));
    }

    function computeRawMasterSignalScore(sig, possibilityPct, aiChartsScore) {
        if (!sig || sig.status === 'SL_HIT') return 0;
        const pts = Math.max(Number(sig.profitPts2) || 0, Number(sig.profitPts) || 0);
        const poss = Number.isFinite(Number(possibilityPct)) ? Number(possibilityPct) : 50;
        const ai = Number.isFinite(Number(aiChartsScore)) ? Number(aiChartsScore) : 50;
        const conf = Number.isFinite(Number(sig.confidence ?? sig.strengthScore)) ? Number(sig.confidence ?? sig.strengthScore) : 75;
        return Math.round(clampNum(ai * 0.42 + poss * 0.33 + conf * 0.25 + Math.min(12, Math.log10(Math.max(10, pts)) * 4), 0, 100));
    }

    /**
     * Ranks records within a single segment (Indices/Bullions OR NSE Equities) to tag
     * the highest profit-point potential + strongest AI CHARTS indicator alignment +
     * favorable market movement suggestion(s) as MASTER CALL (`isMasterCall: true`).
     */
    function applyMasterCallRanking(records) {
        if (!Array.isArray(records) || records.length === 0) return [];
        const cloned = records.map(r => ({ ...r, isMasterCall: false }));

        // Only OPEN or TARGET_HIT entries can be Master Calls (never SL_HIT)
        const nonSl = cloned.filter(r => r.status !== 'SL_HIT');
        if (nonSl.length === 0) return cloned;

        // If live OPEN signals exist with strong possibility & AI CHARTS alignment, prioritize them
        const strongOpen = nonSl.filter(r =>
            r.status === 'ACTIVE' &&
            (Number(r.possibilityPct) || 0) >= 62 &&
            (Number(r.aiChartsScore) || 50) >= 55
        );
        const pool = strongOpen.length > 0 ? strongOpen : nonSl;

        const maxPtsInPool = Math.max(1, ...pool.map(parseMaxPointsFromLedgerItem));

        const scored = pool.map(item => {
            const pts = parseMaxPointsFromLedgerItem(item);
            const ptsNorm = clampNum((pts / maxPtsInPool) * 100, 10, 100);
            const aiScore = Number.isFinite(Number(item.aiChartsScore)) ? Number(item.aiChartsScore) : 68;
            const poss = Number.isFinite(Number(item.possibilityPct))
                ? Number(item.possibilityPct)
                : (item.status === 'TARGET_HIT' ? 100 : (item.status === 'SL_HIT' ? 0 : 72));
            const openBonus = item.status === 'ACTIVE' ? 6 : 0;
            const composite = ptsNorm * 0.44 + aiScore * 0.34 + poss * 0.22 + openBonus;
            return { item, composite, pts, aiScore, poss };
        }).sort((a, b) => b.composite - a.composite);

        if (scored.length > 0 && scored[0].composite >= 58) {
            const topScore = scored[0].composite;
            scored[0].item.isMasterCall = true;
            scored[0].item.masterCallScore = Math.round(clampNum(topScore, 0, 100));
            // Allow at most 1 additional Master Call if nearly tied in profit points & strong confluence
            if (scored.length > 1 && scored[1].composite >= topScore * 0.92 && scored[1].aiScore >= 65 && scored[1].poss >= 70) {
                scored[1].item.isMasterCall = true;
                scored[1].item.masterCallScore = Math.round(clampNum(scored[1].composite, 0, 100));
            }
        }

        return cloned;
    }

    function parseContractStrikeAndType(contractLabel, fallbackDirection = 'BUY') {
        const raw = String(contractLabel || '').trim().toUpperCase();
        const typeMatch = raw.match(/\b(CE|PE)\b/);
        const optType = typeMatch ? typeMatch[1] : (String(fallbackDirection || '').toUpperCase() === 'SELL' ? 'PE' : 'CE');
        // Extract the numeric strike right before CE/PE (supports Indian comma formatting like 64,500 or 1,27,000)
        const strikeMatch = raw.match(/([\d,]+(?:\.\d+)?)\s*(?:CE|PE)\b/);
        const strikeNum = strikeMatch ? Number(strikeMatch[1].replace(/,/g, '')) : NaN;
        return {
            strike: Number.isFinite(strikeNum) && strikeNum > 0 ? strikeNum : null,
            optType
        };
    }

    function resolveLedgerCallPutMeta(item) {
        if (!item) return { isPut: false, optType: 'CE', side: 'CALL', arrow: '▲', cls: 'is-call' };
        const rawType = String(item.optType || '').toUpperCase().trim();
        let isPut = false;
        if (rawType === 'PE' || rawType === 'PUT') {
            isPut = true;
        } else if (rawType === 'CE' || rawType === 'CALL') {
            isPut = false;
        } else {
            const parsed = parseContractStrikeAndType(item.contractLabel, item.direction);
            isPut = parsed.optType === 'PE';
        }
        return isPut
            ? { isPut: true, optType: 'PE', side: 'PUT', arrow: '▼', cls: 'is-put' }
            : { isPut: false, optType: 'CE', side: 'CALL', arrow: '▲', cls: 'is-call' };
    }

    function parseLedgerMoneyNum(val) {
        if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
        const cleaned = String(val ?? '').replace(/[₹,\s]/g, '');
        const n = Number(cleaned);
        return Number.isFinite(n) ? n : NaN;
    }

    function extractExpiryIsoFromRecord(rec) {
        if (!rec) return '';
        const direct = parseLedgerExpiryToIso(rec.expiry || rec.expiryTag || '');
        if (direct) return direct;
        const text = `${rec.contractLabel || ''} ${rec.scriptName || ''} ${rec.title || ''}`.toUpperCase();
        const m = text.match(/\b(\d{2}[A-Z]{3}\d{4})\b/);
        return m ? parseLedgerExpiryToIso(m[1]) : '';
    }

    function isCorruptedCrossExpiryOptionRecord(rec) {
        if (!rec) return false;
        const parsed = parseContractStrikeAndType(rec.contractLabel || rec.scriptName || '', rec.direction);
        const strike = Number(rec.optStrike) > 0 ? Number(rec.optStrike) : (Number(parsed.strike) || 0);
        if (!(strike > 0)) return false;

        const entryN = parseLedgerMoneyNum(rec.entry);
        const tgt1N = parseLedgerMoneyNum(rec.tgt1);
        const ltpN = parseLedgerMoneyNum(rec.liveLtp);
        if (!Number.isFinite(entryN) || entryN <= 0) return false;

        const sigSecRaw = Number(rec.signalTimeSec || rec.candleTime || 0);
        const sigSec = sigSecRaw > 1e8 ? sigSecRaw : Math.floor((Number(rec.timestamp || rec.createdAt || 0)) / 1000);
        const expIso = extractExpiryIsoFromRecord(rec);
        if (!sigSec || !expIso) return false;

        const sigIstDay = new Date(sigSec * 1000 + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
        const dteDays = Math.round((Date.parse(expIso) - Date.parse(sigIstDay)) / 86400000);
        if (!(dteDays >= 3)) return false;

        const minPlausibleAtm = Math.max(12, strike * 0.0012);
        if (entryN >= minPlausibleAtm) return false;

        const extremeTarget = Number.isFinite(tgt1N) && tgt1N >= entryN * 2.5;
        const extremeLtp = Number.isFinite(ltpN) && ltpN >= entryN * 3.0;
        return extremeTarget || extremeLtp;
    }

    function resolveLedgerItemLiveLtp(item, ocData = null, liveSpotPrice = null) {
        if (!item) return { ltp: null, text: '--', isLive: false };
        const dec = Number.isFinite(Number(item.optDecimals))
            ? Number(item.optDecimals)
            : (String(item.entry || '').includes('.') ? 2 : getPrecisionForSymbol(item.symbol));
        const hasRupee = String(item.entry || '').includes('₹') || Boolean(item.contractLabel);
        const pfx = hasRupee ? '₹' : '';

        const itemExpIso = extractExpiryIsoFromRecord(item);
        const ocExpIso = parseLedgerExpiryToIso(ocData?.expiry || ocData?.activeExpiry || '');
        const isUsdChain = Boolean(ocData && String(ocData.currency || '').toUpperCase() === 'USD');
        const hasExpiryMismatch = Boolean(
            !isUsdChain &&
            itemExpIso &&
            ocExpIso &&
            Math.abs(Date.parse(itemExpIso) - Date.parse(ocExpIso)) > 3 * 86400000
        );

        // 1) Exact Option Chain contract LTP lookup (ONLY when Option Chain expiry matches the contract's expiry)
        if (!hasExpiryMismatch && ocData && Array.isArray(ocData.rows) && ocData.rows.length > 0) {
            const parsed = parseContractStrikeAndType(item.contractLabel, item.direction);
            const targetStrike = Number.isFinite(Number(item.optStrike)) && Number(item.optStrike) > 0
                ? Number(item.optStrike)
                : parsed.strike;
            const targetType = (item.optType === 'CE' || item.optType === 'PE')
                ? item.optType
                : parsed.optType;

            let row = null;
            if (Number.isFinite(targetStrike) && targetStrike > 0) {
                // Only match the exact contract strike (never substitute a far-OTM/ITM strike whose LTP would falsely trigger SL/Target)
                row = ocData.rows.find(r => Math.abs(Number(r?.strike) - targetStrike) <= 0.5) || null;
            } else {
                row = ocData.rows.find(r => Boolean(r && r.isAtm)) || null;
                if (!row) {
                    const atm = Number(ocData.atmStrike || ocData.spotPrice);
                    if (Number.isFinite(atm) && atm > 0) {
                        let bestDist = Infinity;
                        for (let i = 0; i < ocData.rows.length; i++) {
                            const d = Math.abs(Number(ocData.rows[i]?.strike) - atm);
                            if (Number.isFinite(d) && d < bestDist) {
                                bestDist = d;
                                row = ocData.rows[i];
                            }
                        }
                    }
                }
            }
            if (row) {
                // Support both /api/option-chain flat fields (ceLtp/peLtp) and nested objects (ce.ltp/pe.ltp)
                const flatLtp = targetType === 'PE' ? row.peLtp : row.ceLtp;
                const leg = targetType === 'PE' ? row.pe : row.ce;
                const ltpVal = Number(flatLtp ?? leg?.ltp ?? leg?.lastPrice);
                const entryNumCheck = parseLedgerMoneyNum(item.entry);
                const isSpotVsOptionMismatch = Boolean(
                    Number.isFinite(entryNumCheck) &&
                    entryNumCheck > 1000 &&
                    !(Number(item.optStrike) > 0) &&
                    Number.isFinite(ltpVal) &&
                    ltpVal > 0 &&
                    ltpVal < entryNumCheck * 0.15
                );
                if (Number.isFinite(ltpVal) && ltpVal > 0 && !isSpotVsOptionMismatch) {
                    return {
                        ltp: ltpVal,
                        text: `₹${formatLedgerNumber(ltpVal, dec)}`,
                        isLive: true,
                        fromOc: true,
                        matchedStrike: Number(row.strike) || targetStrike || null,
                        optType: targetType,
                        ocExpiry: ocExpIso || itemExpIso || ''
                    };
                }
            }
        }

        // 2) Stored liveLtp captured on the ledger record (skip if clearly polluted by cross-expiry anomaly)
        const storedLtp = parseLedgerMoneyNum(item.liveLtp);
        const entryNum = parseLedgerMoneyNum(item.entry);
        const corruptedStoredLtp = Boolean(
            isCorruptedCrossExpiryOptionRecord(item) &&
            Number.isFinite(storedLtp) &&
            Number.isFinite(entryNum) &&
            storedLtp >= entryNum * 3
        );
        if (Number.isFinite(storedLtp) && storedLtp > 0 && !corruptedStoredLtp) {
            return {
                ltp: storedLtp,
                text: `${pfx}${formatLedgerNumber(storedLtp, dec)}`,
                isLive: !hasExpiryMismatch,
                expiryMismatch: hasExpiryMismatch
            };
        }

        // 3) Spot fallback for non-OC entries
        const spot = Number(liveSpotPrice);
        if (!item.contractLabel && Number.isFinite(spot) && spot > 0) {
            return {
                ltp: spot,
                text: `${pfx}${formatLedgerNumber(spot, dec)}`,
                isLive: true
            };
        }

        // 4) Entry price fallback until matching-expiry OC tick arrives
        const entryFallback = String(item.entry || '').trim();
        return {
            ltp: null,
            text: entryFallback || '--',
            isLive: false,
            expiryMismatch: hasExpiryMismatch
        };
    }

    function parseLedgerExpiryToIso(val) {
        if (Shared && typeof Shared.parseExpiryToIso === 'function') {
            const sharedIso = Shared.parseExpiryToIso(val);
            if (sharedIso) return sharedIso;
        }
        const s = String(val || '').trim();
        if (!s || s === '-') return '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
        const compactMatch = s.toUpperCase().match(/^(\d{2})([A-Z]{3})(\d{4})$/);
        if (compactMatch) {
            const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
            const mIdx = MONTHS.indexOf(compactMatch[2]);
            if (mIdx >= 0) {
                return `${compactMatch[3]}-${String(mIdx + 1).padStart(2, '0')}-${compactMatch[1]}`;
            }
        }
        const parsed = Date.parse(s);
        return Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 10) : '';
    }

    function formatLedgerExpiryTag(expiryIso) {
        if (Shared && typeof Shared.formatOptionExpiryTag === 'function') {
            const sharedTag = Shared.formatOptionExpiryTag(expiryIso);
            if (sharedTag) return sharedTag;
        }
        const s = String(expiryIso || '').trim();
        const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!isoMatch) return s.toUpperCase();
        const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
        const mo = MONTHS[Math.max(0, Math.min(11, Number(isoMatch[2]) - 1))] || '';
        return `${isoMatch[3]}${mo}${isoMatch[1]}`;
    }

    function computeFallbackNearestExpiryIso(symbol, ocData, nowMs = Date.now()) {
        if (Shared && typeof Shared.resolveCurrentMonthOptionExpiry === 'function') {
            const code = getScriptCodeForChart(symbol);
            return Shared.resolveCurrentMonthOptionExpiry(ocData, symbol, code, nowMs);
        }
        const istOffsetMs = 5.5 * 3600 * 1000;
        const ist = new Date(Number(nowMs) + istOffsetMs);
        const todayIso = ist.toISOString().slice(0, 10);
        const istMinutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
        const curYear = ist.getUTCFullYear();
        const curMonth = ist.getUTCMonth() + 1;
        const compact = String(symbol || '').toUpperCase().replace(/\.NS$|\.BO$/i, '').replace(/[\s_-]+/g, '').replace(/INR$/i, '');
        const isMcx = compact.includes('GOLD') || compact.includes('SILVER');
        const closeMin = isMcx ? 1410 : 930;
        const isActive = (iso) => iso > todayIso || (iso === todayIso && istMinutes <= closeMin);
        const lastDow = (yr, mo1, dow) => {
            const d = new Date(Date.UTC(yr, mo1, 0));
            while (d.getUTCDay() !== dow) d.setUTCDate(d.getUTCDate() - 1);
            return d.toISOString().slice(0, 10);
        };
        const nextWeekday = (dow) => {
            const d = new Date(`${todayIso}T00:00:00Z`);
            let addDays = (dow - d.getUTCDay() + 7) % 7;
            if (addDays === 0 && istMinutes > closeMin) addDays = 7;
            d.setUTCDate(d.getUTCDate() + addDays);
            return d.toISOString().slice(0, 10);
        };
        if (isMcx) {
            const dow = compact.includes('SILVER') ? 1 : 2;
            const curMoIso = lastDow(curYear, curMonth, dow);
            if (isActive(curMoIso)) return curMoIso;
            const nm = curMonth === 12 ? 1 : curMonth + 1;
            const ny = curMonth === 12 ? curYear + 1 : curYear;
            return lastDow(ny, nm, dow);
        }
        if (compact === '^BSESN' || compact === 'BSESN' || compact === 'SENSEX') {
            return nextWeekday(4);
        }
        if (compact === '^NSEI' || compact === 'NSEI' || compact === 'NIFTY' || compact === 'NIFTY50') {
            return nextWeekday(2);
        }
        // BANKNIFTY and NSE F&O equities: Current month's last Tuesday monthly expiry
        const curMoIso = lastDow(curYear, curMonth, 2);
        if (isActive(curMoIso)) return curMoIso;
        const nm = curMonth === 12 ? 1 : curMonth + 1;
        const ny = curMonth === 12 ? curYear + 1 : curYear;
        return lastDow(ny, nm, 2);
    }

    function resolveCanonicalScriptTicker(rawSym) {
        const clean = extractCleanBaseSymbolToken(rawSym || '');
        const compact = clean.replace(/[\s_-]+/g, '');
        if (compact === 'NIFTY' || compact === 'NIFTY50' || compact === 'NSEI') return 'NIFTY50';
        if (compact === 'BANKNIFTY' || compact === 'NSEBANK') return 'BANKNIFTY';
        if (compact === 'SENSEX' || compact === 'BSESN') return 'SENSEX';
        if (compact === 'GOLDM' || compact === 'GOLDMINI' || compact === 'GOLDMINR') return 'GOLDM';
        if (compact === 'GOLD' || compact === 'GOLDINR') return 'GOLD';
        if (compact === 'SILVERM' || compact === 'SILVERMINI' || compact === 'SILVERMINR') return 'SILVERM';
        if (compact === 'SILVER' || compact === 'SILVERINR') return 'SILVER';
        return compact || 'NIFTY50';
    }

    const LEDGER_LOT_SIZE_FALLBACK = Object.freeze({
        NIFTY50: 75, NIFTY: 75, BANKNIFTY: 30, SENSEX: 20, FINNIFTY: 65, MIDCPNIFTY: 120, BANKEX: 30,
        GOLD: 100, GOLDM: 10, SILVER: 30, SILVERM: 5,
        RELIANCE: 500, HDFCBANK: 550, ICICIBANK: 700, SBIN: 750, TCS: 225, INFY: 400,
        AXISBANK: 625, KOTAKBANK: 400, BAJFINANCE: 125, BHARTIARTL: 475, LT: 150, ITC: 1600,
        MARUTI: 50, SUNPHARMA: 350, HCLTECH: 350, 'M&M': 200, TATAMOTORS: 550, TATASTEEL: 5500,
        ADANIENT: 300, ADANIPORTS: 400, HINDALCO: 1400, JSWSTEEL: 675, TITAN: 175, WIPRO: 3000,
        TECHM: 600, ULTRACEMCO: 50, ASIANPAINT: 250, BAJAJFINSV: 500, 'BAJAJ-AUTO': 75,
        INDUSINDBK: 500, POWERGRID: 1800, NTPC: 1500, ONGC: 1925, COALINDIA: 1350, BPCL: 1800,
        CIPLA: 325, DRREDDY: 625, DIVISLAB: 100, EICHERMOT: 175, GRASIM: 250, HEROMOTOCO: 150,
        HINDUNILVR: 300, JIOFIN: 2350, NESTLEIND: 200, SBILIFE: 375, HDFCLIFE: 1100,
        SHRIRAMFIN: 825, TRENT: 100, BEL: 2850, HAL: 150, BHEL: 2625, DLF: 825, VEDL: 1150,
        ZOMATO: 2000, IRCTC: 875, PNB: 8000, BANKBARODA: 2925, CANBK: 6750, FEDERALBNK: 5000,
        IDFCFIRSTB: 7500, GAIL: 4575, IOC: 4875, SAIL: 4700, NMDC: 13500, PFC: 1300, RECLTD: 1000,
        TATAPOWER: 1350, TATACONSUM: 456, MRF: 5, BOSCHLTD: 25, PAGEIND: 15, SHREECEM: 25,
        DIXON: 50, PERSISTENT: 100, COFORGE: 75, POLYCAB: 125, SIEMENS: 125, ABB: 125
    });

    function resolveOptionLotSize(symbol, ocData = null) {
        if (root && root.RfOptionLotSize && typeof root.RfOptionLotSize.resolve === 'function') {
            return root.RfOptionLotSize.resolve(symbol, ocData);
        }
        const ticker = resolveCanonicalScriptTicker(symbol || '');
        const apiLot = Number(ocData?.lotSize);
        if (Number.isFinite(apiLot) && apiLot > 1 && !['NIFTY50', 'NIFTY', 'BANKNIFTY', 'SENSEX', 'FINNIFTY', 'MIDCPNIFTY', 'BANKEX', 'GOLD', 'GOLDM', 'SILVER', 'SILVERM'].includes(ticker)) {
            return Math.round(apiLot);
        }
        if (Object.prototype.hasOwnProperty.call(LEDGER_LOT_SIZE_FALLBACK, ticker)) {
            return LEDGER_LOT_SIZE_FALLBACK[ticker];
        }
        if (Number.isFinite(apiLot) && apiLot > 1) return Math.round(apiLot);
        return 100;
    }

    function formatStandardLedgerScriptName(item, fallbackExpiryTag = '') {
        if (!item) return '';
        const ticker = resolveCanonicalScriptTicker(item.scriptCode || item.symbol || item.contractLabel || '');
        const expRaw = String(item.expiryTag || fallbackExpiryTag || '').trim() || formatLedgerExpiryTag(item.expiry);
        const expClean = expRaw.toUpperCase().replace(/[^0-9A-Z]/g, '');
        const parsed = parseContractStrikeAndType(item.contractLabel || item.scriptName || '', item.direction);
        const strikeNum = Number(item.optStrike) > 0 ? Number(item.optStrike) : (Number(parsed.strike) || 0);
        const strikeStr = Number.isFinite(strikeNum) && strikeNum > 0 ? String(Math.round(strikeNum)) : '';
        const rawSide = String(item.optType || parsed.optType || '').toUpperCase().trim();
        const side = (rawSide === 'PE' || rawSide === 'PUT')
            ? 'PE'
            : ((rawSide === 'CE' || rawSide === 'CALL')
                ? 'CE'
                : (String(item.direction || '').toUpperCase() === 'SELL' ? 'PE' : 'CE'));
        const core = [ticker, expClean, strikeStr, side].filter(Boolean).join(' ');
        const lotHintOc = item.ocData || (Number(item.lotSize) > 1 ? { lotSize: Number(item.lotSize) } : null);
        const lot = resolveOptionLotSize(ticker, lotHintOc);
        return `${core} (Lot = ${lot})`;
    }

    function resolveLedgerNearestExpiryMeta(symbol, ocData = null, candidateObj = null, nowMs = Date.now(), opts = {}) {
        const nearestIso = computeFallbackNearestExpiryIso(symbol, ocData, nowMs);
        const nearestTag = formatLedgerExpiryTag(nearestIso);

        // Always enforce current active month's monthly expiry
        if (opts && opts.strictNearest) {
            return { expiry: nearestIso, expiryTag: nearestTag };
        }

        const candRaw = candidateObj && (candidateObj.expiry || candidateObj.expiryTag);
        const candIso = parseLedgerExpiryToIso(candRaw);
        if (candIso && nearestIso && candIso === nearestIso) {
            return { expiry: nearestIso, expiryTag: nearestTag };
        }
        return { expiry: nearestIso, expiryTag: nearestTag };
    }

    function buildAiDigitalLedgerRecord(symbol, sig, plan, opts = {}) {
        if (!sig) return null;
        const displaySym = getStandardDisplaySymbol(symbol || sig.symbol);
        const scriptCode = getScriptCodeForChart(displaySym);
        const isStock = isStockSymbol(displaySym);
        const fallbackDec = Number.isFinite(opts.decimals)
            ? opts.decimals
            : getPrecisionForSymbol(sig.symbol || displaySym);

        const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
        const sec = (Number.isFinite(Number(sig.signalTime)) && Number(sig.signalTime) > 1e8)
            ? Math.round(Number(sig.signalTime))
            : Math.floor(nowMs / 1000);

        const source = normalizeLedgerSource(opts.source || sig.source);
        const interval = String(opts.interval || sig.interval || '5m').toLowerCase();
        // Enforce session window per source unless syncing an already-rendered chart Suggestion Window
        if (!opts.allowOutOfSession && !isWithinLedgerSessionWindow(sec, displaySym, source, interval)) {
            return null;
        }

        const pDec = plan && Number.isFinite(plan.optDecimals) ? plan.optDecimals : fallbackDec;
        const entryDec = pDec >= 1 ? 2 : 0;
        const pfx = plan ? '₹' : '';

        const rawEntryV = plan ? Number(plan.optEntry) : Number(sig.entry);
        const entryV = entryDec >= 1 ? roundEntryPrice010(rawEntryV) : Math.round(rawEntryV);
        const t1 = plan ? Number(plan.optTgt1) : Number(sig.tgt1 ?? sig.target);
        const t2 = plan ? Number(plan.optTgt2) : Number(sig.tgt2 ?? sig.target);
        const rawS1 = plan ? Number(plan.optSl ?? plan.optSl1 ?? plan.optSl2) : Number(sig.sl ?? sig.sl1 ?? sig.sl2);
        const s1 = Math.max(1, roundStopLossInt(rawS1));
        const s2 = s1;

        const rawPts1 = (plan && Number.isFinite(Number(plan.optPts1)))
            ? Number(plan.optPts1)
            : (Number.isFinite(Number(sig.profitPts)) ? Number(sig.profitPts) : Math.abs(t1 - entryV));
        const rawPts2 = (plan && Number.isFinite(Number(plan.optPts2)))
            ? Number(plan.optPts2)
            : (Number.isFinite(Number(sig.profitPts2)) ? Number(sig.profitPts2) : Math.abs(t2 - entryV));
        const pts1 = Number.isFinite(rawPts1) ? Math.round(rawPts1) : 0;
        const pts2 = Number.isFinite(rawPts2) ? Math.round(rawPts2) : pts1;
        const ptsText = pts2 > pts1 ? `${pts1}–${pts2} pts` : `${pts1} pts`;

        const d = new Date(sec * 1000);
        const dateStr = d.toLocaleDateString('en-GB', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            timeZone: 'Asia/Kolkata'
        });
        const timeStr = d.toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
            timeZone: 'Asia/Kolkata'
        }).toUpperCase();

        const status = String(sig.status || 'ACTIVE');
        let resultText = 'OPEN';
        let badgeClass = 'is-open';
        if (status === 'TARGET_HIT') {
            const isT2 = sig.tgt2Hit || Number(sig.targetHitLevel) >= 2;
            resultText = isT2 ? 'Target 2 Achieved' : 'Target 1 Achieved';
            badgeClass = 'is-target';
        } else if (status === 'SL_HIT') {
            resultText = 'SL Hit';
            badgeClass = 'is-sl';
        }

        let possibilityPct = Number(sig.possibilityPct);
        if (!Number.isFinite(possibilityPct)) {
            if (status === 'TARGET_HIT') possibilityPct = 100;
            else if (status === 'SL_HIT') possibilityPct = 0;
            else possibilityPct = Math.round(clampNum(Number(sig.confidence ?? sig.strengthScore ?? 74), 40, 92));
        }
        const aiChartsScore = Number.isFinite(Number(sig.aiChartsScore))
            ? Math.round(clampNum(Number(sig.aiChartsScore), 0, 100))
            : Math.round(clampNum(Number(sig.confidence ?? sig.strengthScore ?? 72), 40, 95));
        const masterCallScore = Number.isFinite(Number(sig.masterCallScore))
            ? Math.round(clampNum(Number(sig.masterCallScore), 0, 100))
            : computeRawMasterSignalScore(sig, possibilityPct, aiChartsScore);

        const sourceLabel = getLedgerSourceLabel(source);
        const srcPrefix = source === 'candle_chart_basic' ? 'CCB' : (source === 'ai_charts' ? 'AIC' : 'AID');
        const rawSigId = String(sig.sigId || sig.id || '');
        const recordId = rawSigId
            ? (source === 'ai_digital'
                ? rawSigId
                : (rawSigId.startsWith(`${srcPrefix}_`) ? rawSigId : `${srcPrefix}_${rawSigId}`))
            : `${srcPrefix}_${scriptCode}_${sec}_${sig.direction || 'BUY'}`;

        const outcomeTimeSec = (Number.isFinite(Number(sig.outcomeTime)) && Number(sig.outcomeTime) > 1e8)
            ? Math.round(Number(sig.outcomeTime))
            : 0;
        const exactMs = sec * 1000;
        const expMeta = resolveLedgerNearestExpiryMeta(displaySym, opts.ocData || null, plan, nowMs, { strictNearest: true });
        const resolvedStrike = Number.isFinite(Number(plan?.atmStrike)) && Number(plan.atmStrike) > 0
            ? Number(plan.atmStrike)
            : (parseContractStrikeAndType(plan?.contractLabel, sig.direction).strike || 0);
        const resolvedOptType = (plan?.optType === 'CE' || plan?.optType === 'PE')
            ? plan.optType
            : (String(sig.direction || '').toUpperCase() === 'SELL' ? 'PE' : 'CE');
        const standardContractLabel = formatStandardLedgerScriptName({
            symbol: displaySym,
            scriptCode,
            expiry: expMeta.expiry,
            expiryTag: expMeta.expiryTag,
            optStrike: resolvedStrike,
            optType: resolvedOptType,
            direction: sig.direction,
            contractLabel: plan?.contractLabel || ''
        }, expMeta.expiryTag);
        const resolvedLot = resolveOptionLotSize(scriptCode, { lotSize: plan?.lotSize || opts.ocData?.lotSize || 0 });
        return {
            id: recordId,
            sigId: rawSigId || recordId,
            source,
            sourceLabel,
            interval,
            strengthTier: String(sig.strengthTier || ''),
            ledgerV: 5,
            signalTimeSec: sec,
            outcomeTimeSec,
            timestamp: exactMs,
            createdAt: exactMs,
            dateStr,
            timeStr,
            symbol: displaySym,
            scriptCode,
            category: isStock ? 'stock' : 'index',
            direction: String(sig.direction || 'BUY'),
            expiry: expMeta.expiry,
            expiryTag: expMeta.expiryTag,
            contractLabel: standardContractLabel,
            optStrike: resolvedStrike,
            optType: resolvedOptType,
            optDecimals: pDec,
            lotSize: resolvedLot > 0 ? resolvedLot : 0,
            spotEntry: Number.isFinite(Number(sig.entry)) && Number(sig.entry) > 0 ? Number(sig.entry) : (Number.isFinite(Number(plan?.spotEntry)) && Number(plan.spotEntry) > 0 ? Number(plan.spotEntry) : null),
            allowOutOfSession: Boolean(opts.allowOutOfSession),
            liveLtp: (plan && Number.isFinite(Number(plan.liveAtmPrice)) && Number(plan.liveAtmPrice) > 0)
                ? Number(plan.liveAtmPrice)
                : (Number.isFinite(entryV) && entryV > 0 ? entryV : 0),
            isLiveOc: Boolean(plan?.isLiveOc),
            pointsTargeted: ptsText,
            maxProfitPts: Math.max(Number(pts2) || 0, Number(pts1) || 0),
            entry: `${pfx}${formatLedgerNumber(entryV, entryDec)}`,
            tgt1: `${pfx}${formatLedgerNumber(t1, pDec)}`,
            tgt2: `${pfx}${formatLedgerNumber(t2, pDec)}`,
            sl: `${pfx}${formatLedgerNumber(s1, 0)}`,
            sl1: `${pfx}${formatLedgerNumber(s1, 0)}`,
            sl2: `${pfx}${formatLedgerNumber(s1, 0)}`,
            status,
            resultText,
            badgeClass,
            possibilityPct: Math.round(clampNum(possibilityPct, 0, 100)),
            aiChartsScore,
            aiChartsAligned: Number.isFinite(Number(sig.aiChartsAligned)) ? Number(sig.aiChartsAligned) : 0,
            aiChartsTotal: Number.isFinite(Number(sig.aiChartsTotal)) ? Number(sig.aiChartsTotal) : 8,
            masterCallScore,
            isMasterCall: Boolean(sig.isMasterCall)
        };
    }

    function mergeAiDigitalLedgerRecords(existingLedger, incomingRecords, opts = {}) {
        const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
        const maxDays = Number.isFinite(opts.maxDays) ? opts.maxDays : 100;
        const maxItems = Number.isFinite(opts.maxItems) ? opts.maxItems : 3000;
        const maxAgeMs = maxDays * 24 * 60 * 60 * 1000;

        const byId = new Map();
        const byNatural = new Map();
        const byDateTime = new Map();
        let mutated = false;
        const notifications = [];

        const makeDtKey = (it) => `${normalizeLedgerSource(it.source)}|${getStandardDisplaySymbol(it.symbol)}|${String(it.dateStr || '').trim().toUpperCase()}|${normalizeLedgerTimeStr(it.timeStr)}`;

        const indexItem = (it) => {
            byId.set(it.id, it);
            const nk = getLedgerNaturalKey(it);
            if (nk) byNatural.set(nk, it.id);
            const dtk = makeDtKey(it);
            if (dtk) byDateTime.set(dtk, it.id);
        };

        const unindexItem = (it) => {
            if (!it) return;
            byId.delete(it.id);
            const nk = getLedgerNaturalKey(it);
            if (nk && byNatural.get(nk) === it.id) byNatural.delete(nk);
            const dtk = makeDtKey(it);
            if (dtk && byDateTime.get(dtk) === it.id) byDateTime.delete(dtk);
        };

        for (const raw of (Array.isArray(existingLedger) ? existingLedger : [])) {
            if (!raw || !raw.id) continue;
            if (String(raw.id).startsWith('seed_aid_')) {
                mutated = true;
                continue;
            }
            const cleanSym = getStandardDisplaySymbol(raw.symbol);
            if (!cleanSym || cleanSym === 'NSEI' || cleanSym === 'BSESN') {
                mutated = true;
                continue;
            }
            const ts = parseLedgerEntryTimestamp(raw);
            if (!Number.isFinite(ts) || ts <= 0 || (nowMs - ts) > maxAgeMs) {
                mutated = true;
                continue;
            }
            const normSource = normalizeLedgerSource(raw.source);
            const normInterval = String(raw.interval || '5m').toLowerCase();
            // Purge any historical entries outside the source's valid IST session window
            if (!isWithinLedgerSessionWindow(Math.floor(ts / 1000), cleanSym, normSource, normInterval)) {
                mutated = true;
                continue;
            }
            const normSourceLabel = getLedgerSourceLabel(normSource);
            const normStatus = String(raw.status || 'ACTIVE');
            const normResultText = normStatus === 'ACTIVE'
                ? 'OPEN'
                : (normStatus === 'SL_HIT' ? 'SL Hit' : String(raw.resultText || 'OPEN'));
            const normBadgeClass = normStatus === 'ACTIVE' ? 'is-open' : String(raw.badgeClass || 'is-open');
            const normPoss = Number.isFinite(Number(raw.possibilityPct))
                ? Math.round(clampNum(Number(raw.possibilityPct), 0, 100))
                : (normStatus === 'TARGET_HIT' ? 100 : (normStatus === 'SL_HIT' ? 0 : 72));
            const expMeta = resolveLedgerNearestExpiryMeta(cleanSym, opts.ocData || null, raw, nowMs);
            const stdContract = formatStandardLedgerScriptName({
                ...raw,
                symbol: cleanSym,
                scriptCode: getScriptCodeForChart(cleanSym),
                expiry: expMeta.expiry,
                expiryTag: expMeta.expiryTag
            }, expMeta.expiryTag);
            const rawOptDec = Number.isFinite(Number(raw.optDecimals)) ? Number(raw.optDecimals) : 2;
            const entryPfx = String(raw.entry || '').includes('₹') ? '₹' : '';
            const rawEntryNum = parseLedgerMoneyNum(raw.entry);
            const normEntryStr = (Number.isFinite(rawEntryNum) && rawEntryNum > 0)
                ? `${entryPfx}${formatLedgerNumber(rawOptDec >= 1 ? roundEntryPrice010(rawEntryNum) : Math.round(rawEntryNum), rawOptDec >= 1 ? 2 : 0)}`
                : raw.entry;
            const rawSlNum = parseLedgerMoneyNum(raw.sl ?? raw.sl1 ?? raw.sl2);
            const normSlInt = (Number.isFinite(rawSlNum) && rawSlNum > 0) ? Math.max(1, roundStopLossInt(rawSlNum)) : NaN;
            const slPfx = String(raw.sl1 || raw.sl || '').includes('₹') ? '₹' : entryPfx;
            const normSlStr = Number.isFinite(normSlInt) ? `${slPfx}${formatLedgerNumber(normSlInt, 0)}` : (raw.sl1 || '--');
            if (normResultText !== raw.resultText || normBadgeClass !== raw.badgeClass || raw.possibilityPct === undefined || !raw.source || raw.expiry !== expMeta.expiry || raw.expiryTag !== expMeta.expiryTag || raw.contractLabel !== stdContract || normEntryStr !== raw.entry || normSlStr !== raw.sl1 || raw.sl2 !== normSlStr) {
                mutated = true;
            }
            const norm = {
                ...raw,
                sigId: String(raw.sigId || raw.id),
                source: normSource,
                sourceLabel: normSourceLabel,
                interval: normInterval,
                symbol: cleanSym,
                scriptCode: getScriptCodeForChart(cleanSym),
                category: isStockSymbol(cleanSym) ? 'stock' : 'index',
                expiry: expMeta.expiry,
                expiryTag: expMeta.expiryTag,
                contractLabel: stdContract,
                timestamp: ts,
                createdAt: ts,
                entry: normEntryStr,
                sl: normSlStr,
                sl1: normSlStr,
                sl2: normSlStr,
                status: normStatus,
                resultText: normResultText,
                badgeClass: normBadgeClass,
                possibilityPct: normPoss,
                aiChartsScore: Number.isFinite(Number(raw.aiChartsScore)) ? Number(raw.aiChartsScore) : 68,
                maxProfitPts: parseMaxPointsFromLedgerItem(raw)
            };
            indexItem(norm);
        }

        const trackedFields = [
            'liveLtp', 'status', 'resultText', 'badgeClass', 'outcomeTimeSec', 'contractLabel', 'expiry', 'expiryTag',
            'entry', 'tgt1', 'tgt2', 'sl1', 'sl2', 'pointsTargeted', 'maxProfitPts', 'optStrike', 'isLiveOc'
        ];

        for (const rec of (Array.isArray(incomingRecords) ? incomingRecords : [])) {
            if (!rec || !rec.id) continue;
            const ts = parseLedgerEntryTimestamp(rec);
            if (!Number.isFinite(ts) || ts <= 0 || (nowMs - ts) > maxAgeMs) continue;
            const recSource = normalizeLedgerSource(rec.source);
            const recInterval = String(rec.interval || '5m').toLowerCase();
            if (!isWithinLedgerSessionWindow(Math.floor(ts / 1000), rec.symbol, recSource, recInterval)) continue;

            const recExpMeta = resolveLedgerNearestExpiryMeta(rec.symbol, opts.ocData || null, rec, nowMs, { strictNearest: true });
            const recStdContract = formatStandardLedgerScriptName({
                ...rec,
                expiry: recExpMeta.expiry,
                expiryTag: recExpMeta.expiryTag
            }, recExpMeta.expiryTag);
            const normalizedRec = (rec.expiry === recExpMeta.expiry && rec.expiryTag === recExpMeta.expiryTag && rec.contractLabel === recStdContract)
                ? rec
                : { ...rec, expiry: recExpMeta.expiry, expiryTag: recExpMeta.expiryTag, contractLabel: recStdContract };

            const nk = getLedgerNaturalKey(normalizedRec);
            const dtk = makeDtKey(normalizedRec);
            const matchedId = byId.has(normalizedRec.id)
                ? normalizedRec.id
                : (byNatural.get(nk) || byDateTime.get(dtk) || null);
            const existing = matchedId ? byId.get(matchedId) : null;

            if (!existing) {
                mutated = true;
                indexItem(normalizedRec);
                notifications.push({ type: 'NEW', record: normalizedRec });
                continue;
            }

            // Self-heal poisoned cross-expiry entries (e.g., 0-DTE weekly ₹8.38 accidentally stamped onto 29DEC2026)
            // when a valid calibrated monthly record arrives
            const healCorruptedPricing = Boolean(
                isCorruptedCrossExpiryOptionRecord(existing) &&
                !isCorruptedCrossExpiryOptionRecord(normalizedRec) &&
                parseLedgerMoneyNum(normalizedRec.entry) >= Math.max(12, (Number(normalizedRec.optStrike || existing.optStrike) || 0) * 0.0012)
            );

            // STRICT ENTRY IMMUTABILITY for valid records:
            // Once a valid entry exists in AI DIGITAL LIST, NEVER modify Entry, Target 1/2, Stop Loss 1/2,
            // Points Targeted, Possibility %, Date, Time, Timestamp, or Position!
            // ONLY Live LTP (લાઇવ ભાવ) and Result (રીઝલ્ટ — once resolved, never reverts to OPEN) update!
            const existingLockedTerminal = existing.status === 'SL_HIT' ||
                (existing.status === 'TARGET_HIT' && String(existing.resultText || '').includes('2'));
            const impossibleSameCandleOutcome = Boolean(
                existing.status !== 'ACTIVE' &&
                Number(existing.outcomeTimeSec) > 0 &&
                Number(existing.signalTimeSec) > 0 &&
                Number(existing.outcomeTimeSec) <= Number(existing.signalTimeSec)
            );
            const canUpdateResult = healCorruptedPricing || impossibleSameCandleOutcome || (!existingLockedTerminal && (
                (existing.status === 'ACTIVE' && normalizedRec.status !== 'ACTIVE') ||
                (existing.status === 'TARGET_HIT' && normalizedRec.status === 'TARGET_HIT' && String(normalizedRec.resultText || '').includes('2'))
            ));

            const nextStatus = canUpdateResult ? normalizedRec.status : existing.status;
            const nextResultText = canUpdateResult ? normalizedRec.resultText : existing.resultText;
            const nextBadgeClass = canUpdateResult ? normalizedRec.badgeClass : existing.badgeClass;
            const nextOutcomeSec = impossibleSameCandleOutcome
                ? (normalizedRec.outcomeTimeSec || 0)
                : (canUpdateResult
                    ? (normalizedRec.outcomeTimeSec || existing.outcomeTimeSec || 0)
                    : (existing.outcomeTimeSec || normalizedRec.outcomeTimeSec || 0));
            const nextLiveLtp = (Number.isFinite(Number(normalizedRec.liveLtp)) && Number(normalizedRec.liveLtp) > 0)
                ? Number(normalizedRec.liveLtp)
                : (existing.liveLtp || 0);

            const statusChanged = existing.status !== nextStatus || existing.resultText !== nextResultText;

            const nextRecord = {
                ...existing,
                ...(healCorruptedPricing ? {
                    entry: normalizedRec.entry,
                    tgt1: normalizedRec.tgt1,
                    tgt2: normalizedRec.tgt2,
                    sl1: normalizedRec.sl1,
                    sl2: normalizedRec.sl2,
                    pointsTargeted: normalizedRec.pointsTargeted,
                    maxProfitPts: normalizedRec.maxProfitPts,
                    optStrike: normalizedRec.optStrike || existing.optStrike,
                    contractLabel: normalizedRec.contractLabel || existing.contractLabel,
                    isLiveOc: Boolean(normalizedRec.isLiveOc)
                } : {}),
                liveLtp: nextLiveLtp,
                status: nextStatus,
                resultText: nextResultText,
                badgeClass: nextBadgeClass,
                outcomeTimeSec: nextOutcomeSec
            };

            const changed = trackedFields.some(f => existing[f] !== nextRecord[f]);

            if (changed) {
                mutated = true;
                unindexItem(existing);
                indexItem(nextRecord);
            }

            if (statusChanged && !healCorruptedPricing && !impossibleSameCandleOutcome) {
                notifications.push({ type: 'STATUS', record: nextRecord, prevStatus: existing.status });
            }
        }

        const ledger = Array.from(byId.values())
            .filter(item => {
                const ts = parseLedgerEntryTimestamp(item);
                return Number.isFinite(ts) && ts > 0 && (nowMs - ts) <= maxAgeMs &&
                    isWithinLedgerSessionWindow(Math.floor(ts / 1000), item.symbol, item.source, item.interval || '5m');
            })
            .sort((a, b) => {
                const diff = parseLedgerEntryTimestamp(b) - parseLedgerEntryTimestamp(a);
                if (diff !== 0) return diff;
                return String(b.id || '').localeCompare(String(a.id || ''));
            })
            .slice(0, maxItems);

        return { ledger, mutated, notifications };
    }

    const AID_NEW_ENTRY_WINDOW_MS = 24 * 60 * 60 * 1000;

    function isLedgerEntryFresh24h(item, nowMs = Date.now()) {
        const ts = parseLedgerEntryTimestamp(item);
        if (!Number.isFinite(ts) || ts <= 0) return false;
        const ageMs = nowMs - ts;
        return ageMs >= -6 * 60 * 60 * 1000 && ageMs < AID_NEW_ENTRY_WINDOW_MS;
    }

    function normalizeSignalKeyId(rawId) {
        return String(rawId || '')
            .trim()
            .replace(/^aid_(?:ai_charts|ai_digital|candle_chart_basic)_/i, '')
            .replace(/^(?:AIC_|AID_|CCB_)/i, '')
            .trim();
    }

    function matchSignalWithLedgerRecord(sig, record, expectedSource = '') {
        if (!sig || !record || typeof record !== 'object') return false;
        const recSrc = normalizeLedgerSource(record.source || record.moduleName || record.module || '');
        const expSrc = expectedSource ? normalizeLedgerSource(expectedSource) : '';
        if (expSrc && (record.source || record.moduleName || record.module) && recSrc !== expSrc) {
            return false;
        }
        const sigDir = String(sig.direction || '').toUpperCase();
        const recOptType = String(record.optType || '').toUpperCase();
        const recDir = recOptType === 'PE' ? 'SELL' : (recOptType === 'CE' ? 'BUY' : String(record.direction || '').toUpperCase());
        if (sigDir && recDir && sigDir !== recDir) return false;

        const sigIdNorm = normalizeSignalKeyId(sig.id || sig.sigId);
        const recIdNorm = normalizeSignalKeyId(record.rawSigId || record.sigId || record.signalId || record.id);
        if (sigIdNorm && recIdNorm && sigIdNorm === recIdNorm) return true;

        const sigSec = Number(sig.signalTime || sig.time || 0);
        const recSec = Number(record.signalTimeSec || record.candleTime || (Number(record.timestampMs || record.timestamp || 0) / 1000) || 0);
        if (sigSec > 1e8 && recSec > 1e8 && Math.abs(sigSec - recSec) <= 90) {
            return true;
        }
        return false;
    }

    function buildLockedOptionPlanFromRecord(record, basePlan = null, chartSymbol = '') {
        if (!record || typeof record !== 'object') return basePlan;
        if (isCorruptedCrossExpiryOptionRecord(record)) return basePlan;

        const optEntry = parseLedgerMoneyNum(record.optEntry ?? record.entry);
        if (!Number.isFinite(optEntry) || optEntry <= 0) return basePlan;

        const optType = (String(record.optType || '').toUpperCase() === 'PE' || String(record.direction || '').toUpperCase() === 'SELL')
            ? 'PE'
            : (String(record.optType || '').toUpperCase() === 'CE' ? 'CE' : (basePlan?.optType || 'CE'));
        const direction = optType === 'PE' ? 'SELL' : 'BUY';

        const symRaw = record.scriptCode || record.symbolCode || record.symbol || basePlan?.optBaseName || chartSymbol || 'NIFTY';
        const scriptCode = getScriptCodeForChart(symRaw) || basePlan?.optBaseName || 'NIFTY';
        const hasDecimalEntry = /\.\d{1,2}$/.test(String(record.optEntry ?? record.entry ?? '').replace(/[₹,\s]/g, ''));
        const optDecimals = Number.isFinite(Number(record.optDecimals))
            ? Number(record.optDecimals)
            : (hasDecimalEntry ? 2 : (Number.isFinite(Number(basePlan?.optDecimals)) ? Number(basePlan.optDecimals) : getPrecisionForSymbol(chartSymbol || scriptCode)));

        const parsedContract = parseContractStrikeAndType(record.contractLabel || record.scriptName || '', direction);
        const atmStrike = Number(record.optStrike) > 0
            ? Number(record.optStrike)
            : (parsedContract.strike > 0 ? parsedContract.strike : (Number(basePlan?.atmStrike) || 0));

        const expiryIso = String(record.expiry || basePlan?.expiry || '').trim();
        const expMeta = resolveLedgerNearestExpiryMeta(scriptCode, null, record, Date.now(), { strictNearest: true });
        const expiryTag = String(record.expiryTag || basePlan?.expiryTag || expMeta.expiryTag || '').trim().toUpperCase();
        const effLotHint = Number(basePlan?.lotSize) > 1
            ? { lotSize: Number(basePlan.lotSize) }
            : (Number(record.lotSize) > 1 ? { lotSize: Number(record.lotSize) } : null);
        const lotSize = resolveOptionLotSize(scriptCode, effLotHint);
        const stdContract = formatStandardLedgerScriptName({
            ...record,
            symbol: record.symbol || scriptCode,
            scriptCode,
            optStrike: atmStrike,
            optType,
            direction,
            expiry: expiryIso || expMeta.expiry,
            expiryTag,
            lotSize
        }, expiryTag);

        const roundP = (val) => {
            const p = optDecimals === 0 ? 1 : Math.pow(10, optDecimals);
            return Math.round(val * p) / p;
        };

        const rawT1 = parseLedgerMoneyNum(record.optTgt1 ?? record.tgt1 ?? record.target1);
        const rawT2 = parseLedgerMoneyNum(record.optTgt2 ?? record.tgt2 ?? record.target2);
        const rawS1 = parseLedgerMoneyNum(record.optSl ?? record.optSl1 ?? record.sl ?? record.sl1 ?? record.optSl2 ?? record.sl2);

        const rEntry = optDecimals === 0 ? Math.round(optEntry) : roundEntryPrice010(optEntry);
        const stepMin = optDecimals === 0 ? 1 : 0.5;
        const rT1 = Number.isFinite(rawT1) && rawT1 > rEntry ? roundP(rawT1) : (Number.isFinite(Number(basePlan?.optTgt1)) && Number(basePlan.optTgt1) > rEntry ? roundP(Number(basePlan.optTgt1)) : roundP(rEntry + Math.max(2, rEntry * 0.08)));
        const rT2 = Number.isFinite(rawT2) && rawT2 >= rT1 ? roundP(rawT2) : (Number.isFinite(Number(basePlan?.optTgt2)) && Number(basePlan.optTgt2) >= rT1 ? roundP(Number(basePlan.optTgt2)) : roundP(rT1 + Math.max(stepMin * 2, rT1 - rEntry)));
        let rS1 = (Number.isFinite(rawS1) && rawS1 > 0 && rawS1 < rEntry)
            ? roundStopLossInt(rawS1)
            : (Number.isFinite(Number(basePlan?.optSl ?? basePlan?.optSl1)) && Number(basePlan?.optSl ?? basePlan?.optSl1) > 0 && Number(basePlan?.optSl ?? basePlan?.optSl1) < rEntry
                ? roundStopLossInt(Number(basePlan?.optSl ?? basePlan?.optSl1))
                : roundStopLossInt(Math.max(1, rEntry - Math.max(2, rEntry * 0.08))));
        if (rS1 >= rEntry) rS1 = Math.max(1, Math.floor(rEntry - 1));

        const optPts1 = Math.max(1, Math.round(rT1 - rEntry));
        const optPts2 = Math.max(optPts1, Math.round(rT2 - rEntry));

        return {
            ...(basePlan || {}),
            optType,
            atmStrike: atmStrike || (basePlan?.atmStrike || 0),
            strikeStep: basePlan?.strikeStep || 50,
            optBaseName: basePlan?.optBaseName || resolveCanonicalScriptTicker(scriptCode),
            lotSize: lotSize || basePlan?.lotSize || 0,
            contractLabel: stdContract || basePlan?.contractLabel || `${scriptCode} ${atmStrike || ''} ${optType}`.trim(),
            expiry: expiryIso || expMeta.expiry || '',
            expiryTag,
            isLiveOc: true,
            isLockedRecordPlan: true,
            optDecimals,
            optEntry: rEntry,
            optTgt1: rT1,
            optTgt2: rT2,
            optSl: rS1,
            optSl1: rS1,
            optSl2: rS1,
            optPts1,
            optPts2,
            liveAtmPrice: basePlan?.liveAtmPrice || rEntry
        };
    }

    function resolveRecordSignalStatusOverride(record) {
        if (!record || typeof record !== 'object') return null;
        const txt = String(record.resultText || record.status || '').toUpperCase().trim();
        if (!txt) return null;
        if (txt.includes('TGT 2') || txt.includes('TARGET 2') || record.tgt2Hit || Number(record.targetHitLevel) >= 2) {
            return { status: 'TARGET_HIT', targetHitLevel: 2, tgt2Hit: true };
        }
        if (txt.includes('TGT') || txt.includes('TARGET')) {
            return { status: 'TARGET_HIT', targetHitLevel: 1, tgt2Hit: false };
        }
        if (txt.includes('SL') || txt.includes('STOP') || record.sl2Hit || record.sl1Hit || Number(record.slHitLevel) >= 1) {
            return { status: 'SL_HIT', slHitLevel: 1, sl2Hit: false };
        }
        return null;
    }

    const api = {
        ALL_DIGITAL_IND_KEYS,
        computeEMA,
        computeATR,
        computeRSI,
        computeSessionVWAP,
        computeBollingerBands,
        computeKeltnerChannel,
        computeTTMSqueeze,
        computeADX,
        computeVolumeSpike10,
        computeAiDigitalDynamicSL,
        evaluateDigitalBarRules,
        generateAiDigitalSignals,
        normalizeDigitalIndicators,
        buildDigitalIndicatorSeriesData,
        clearLockedSignals,
        isMcxMiniOrMetalSymbol,
        isIndianIndexSymbol,
        getIstMinutesOfDay,
        isWithinAiDigitalSessionWindow,
        isWithinLedgerSessionWindow,
        intervalToSeconds,
        shouldEmitLiveLedgerNotification,
        isIndexMiddayChopBlocked,
        checkBreakoutClose,
        getEffectiveProfitBand,
        getPrecisionForSymbol,
        formatLedgerNumber,
        getStandardDisplaySymbol,
        getScriptCodeForChart,
        isStockSymbol,
        parseLedgerEntryTimestamp,
        isLedgerEntryFresh24h,
        normalizeLedgerSource,
        getLedgerSourceLabel,
        computeAiChartsIndicatorArrays,
        evaluateAiChartsConfluenceForSignal,
        computeSignalTargetPossibility,
        applyMasterCallRanking,
        parseContractStrikeAndType,
        resolveLedgerCallPutMeta,
        resolveLedgerItemLiveLtp,
        isCorruptedCrossExpiryOptionRecord,
        resolveLedgerNearestExpiryMeta,
        resolveCanonicalScriptTicker,
        resolveOptionLotSize,
        formatStandardLedgerScriptName,
        matchSignalWithLedgerRecord,
        buildLockedOptionPlanFromRecord,
        resolveRecordSignalStatusOverride,
        buildAiDigitalLedgerRecord,
        mergeAiDigitalLedgerRecords,
        roundEntryPrice010,
        roundStopLossInt
    };

    root.RfAiDigitalEngine = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
