// =============================================================================
// Rahul All-in-One Trading Terminal — Pure Indicators, Strict Confluence & Risk Engine
// Modules:
//   1. MCX Intraday (GOLDM & SILVERM 5m: VWAP, EMA 9/21, SuperTrend 7/2, Pivots, ATR 14)
//   2. Index Intraday CE-PE (SENSEX, NIFTY 50, BANK NIFTY 5m: CPR/Pivots, VWAP, EMA 9/21, ADX 14 > 20, Option ATR)
//   3. NSE Stock Intraday Screener (Vol > 10L, ₹100-₹3000, ATR% > 2.5%, Circuit Guardrail 1.5%, RVOL >= 2.0, VWAP, EMA 9/21, Pivots, 15m ORB)
//   4. Master Signal Log (Pin sorting, Live Status updates, Possibility %, CSV Export)
// =============================================================================
(function (root) {
    'use strict';

    const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

    function clamp(val, min, max) {
        return Math.max(min, Math.min(max, val));
    }

    function roundTo(val, decimals = 2) {
        const n = Number(val);
        if (!Number.isFinite(n)) return 0;
        const f = Math.pow(10, decimals);
        return Math.round(n * f) / f;
    }

    function roundEntryPrice010(val) {
        const n = Number(val);
        if (!Number.isFinite(n)) return 0;
        return Math.round((n + 1e-9) * 10) / 10;
    }

    function roundStopLossInt(val) {
        const n = Number(val);
        if (!Number.isFinite(n)) return 0;
        return Math.round(n + 1e-9);
    }

    function formatInrNum(val, decimals = 2) {
        const n = Number(val);
        if (!Number.isFinite(n)) return '--';
        return n.toLocaleString('en-IN', {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals
        });
    }

    function formatEntryPrice010(val) {
        const n = Number(val);
        if (!Number.isFinite(n)) return '--';
        return formatInrNum(roundEntryPrice010(n), 2);
    }

    function formatStopLossInt(val) {
        const n = Number(val);
        if (!Number.isFinite(n)) return '--';
        return formatInrNum(roundStopLossInt(n), 0);
    }

    function getIstParts(ms) {
        const d = new Date(Number(ms) + IST_OFFSET_MS);
        const yyyy = d.getUTCFullYear();
        const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(d.getUTCDate()).padStart(2, '0');
        const hh = String(d.getUTCHours()).padStart(2, '0');
        const min = String(d.getUTCMinutes()).padStart(2, '0');
        const ss = String(d.getUTCSeconds()).padStart(2, '0');
        return {
            year: yyyy,
            month: d.getUTCMonth() + 1,
            day: d.getUTCDate(),
            yyyy: String(yyyy),
            mm,
            dd,
            dayOfWeek: d.getUTCDay(), // 0 Sun .. 6 Sat
            dayKey: `${yyyy}-${mm}-${dd}`,
            dateStr: `${dd}-${mm}-${yyyy}`,
            timeStr: `${hh}:${min}:${ss} IST`,
            minutesOfDay: d.getUTCHours() * 60 + d.getUTCMinutes()
        };
    }

    // =========================================================================
    // Core Technical Indicators (5-Min Candles)
    // =========================================================================
    function computeEMA(values, period) {
        const out = new Array(values.length).fill(null);
        if (!Array.isArray(values) || values.length === 0 || period <= 0) return out;
        const k = 2 / (period + 1);
        let ema = null;
        let sum = 0;
        let count = 0;
        for (let i = 0; i < values.length; i++) {
            const v = Number(values[i]);
            if (!Number.isFinite(v)) continue;
            if (ema === null) {
                sum += v;
                count++;
                if (count === period) {
                    ema = sum / period;
                    out[i] = ema;
                }
            } else {
                ema = v * k + ema * (1 - k);
                out[i] = ema;
            }
        }
        return out;
    }

    function computeSessionVWAP(candles) {
        const out = new Array(candles.length).fill(null);
        let currentDay = '';
        let cumPV = 0;
        let cumVol = 0;
        for (let i = 0; i < candles.length; i++) {
            const c = candles[i];
            if (!c) continue;
            const dayKey = getIstParts(Number(c.time) * 1000).dayKey;
            if (dayKey !== currentDay) {
                currentDay = dayKey;
                cumPV = 0;
                cumVol = 0;
            }
            const tp = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
            const rawVol = Number(c.volume);
            const vol = (Number.isFinite(rawVol) && rawVol > 0) ? rawVol : Math.max(1, Math.abs(Number(c.high) - Number(c.low)) * 100 + 10);
            cumPV += tp * vol;
            cumVol += vol;
            out[i] = cumVol > 0 ? (cumPV / cumVol) : tp;
        }
        return out;
    }

    function computeATR(candles, period = 14) {
        const n = candles.length;
        const out = new Array(n).fill(null);
        if (n < 2) return out;
        const tr = new Array(n).fill(0);
        tr[0] = Number(candles[0].high) - Number(candles[0].low);
        for (let i = 1; i < n; i++) {
            const h = Number(candles[i].high);
            const l = Number(candles[i].low);
            const pc = Number(candles[i - 1].close);
            tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
        }
        if (n < period) {
            let s = 0;
            for (let i = 0; i < n; i++) {
                s += tr[i];
                out[i] = s / (i + 1);
            }
            return out;
        }
        let sum = 0;
        for (let i = 0; i < period; i++) sum += tr[i];
        let atr = sum / period;
        out[period - 1] = atr;
        for (let i = period; i < n; i++) {
            atr = ((atr * (period - 1)) + tr[i]) / period;
            out[i] = atr;
        }
        for (let i = 0; i < period - 1; i++) {
            out[i] = out[period - 1];
        }
        return out;
    }

    function computeSuperTrend(candles, period = 7, multiplier = 2) {
        const n = candles.length;
        const line = new Array(n).fill(null);
        const trend = new Array(n).fill(1); // 1 = Green (Bullish), -1 = Red (Bearish)
        if (n === 0) return { line, trend };

        const atr = computeATR(candles, period);
        const upperBand = new Array(n).fill(0);
        const lowerBand = new Array(n).fill(0);

        for (let i = 0; i < n; i++) {
            const h = Number(candles[i].high);
            const l = Number(candles[i].low);
            const c = Number(candles[i].close);
            const hl2 = (h + l) / 2;
            const a = Number(atr[i]) || Math.max(0.01, h - l);
            const basicUpper = hl2 + multiplier * a;
            const basicLower = hl2 - multiplier * a;

            if (i === 0) {
                upperBand[i] = basicUpper;
                lowerBand[i] = basicLower;
                trend[i] = 1;
                line[i] = lowerBand[i];
                continue;
            }

            const prevClose = Number(candles[i - 1].close);
            upperBand[i] = (basicUpper < upperBand[i - 1] || prevClose > upperBand[i - 1])
                ? basicUpper
                : upperBand[i - 1];
            lowerBand[i] = (basicLower > lowerBand[i - 1] || prevClose < lowerBand[i - 1])
                ? basicLower
                : lowerBand[i - 1];

            const prevTrend = trend[i - 1];
            if (prevTrend === 1) {
                if (c < lowerBand[i]) {
                    trend[i] = -1;
                    line[i] = upperBand[i];
                } else {
                    trend[i] = 1;
                    line[i] = lowerBand[i];
                }
            } else {
                if (c > upperBand[i]) {
                    trend[i] = 1;
                    line[i] = lowerBand[i];
                } else {
                    trend[i] = -1;
                    line[i] = upperBand[i];
                }
            }
        }
        return { line, trend };
    }

    function computeStandardPivotsAndCPR(candles) {
        if (!Array.isArray(candles) || candles.length === 0) {
            return null;
        }
        const byDay = new Map();
        for (const c of candles) {
            const dk = getIstParts(Number(c.time) * 1000).dayKey;
            if (!byDay.has(dk)) byDay.set(dk, []);
            byDay.get(dk).push(c);
        }
        const days = Array.from(byDay.keys()).sort();
        let refCandles = null;
        if (days.length >= 2) {
            refCandles = byDay.get(days[days.length - 2]);
        } else {
            // Single-day fallback: use first third of candles as prior reference session
            const sliceEnd = Math.max(3, Math.floor(candles.length * 0.35));
            refCandles = candles.slice(0, sliceEnd);
        }

        let prevHigh = -Infinity;
        let prevLow = Infinity;
        for (const c of refCandles) {
            if (Number(c.high) > prevHigh) prevHigh = Number(c.high);
            if (Number(c.low) < prevLow) prevLow = Number(c.low);
        }
        const prevClose = Number(refCandles[refCandles.length - 1].close);
        const P = (prevHigh + prevLow + prevClose) / 3;
        const rawBC = (prevHigh + prevLow) / 2;
        const rawTC = (P - rawBC) + P;
        const TC = Math.max(rawTC, rawBC);
        const BC = Math.min(rawTC, rawBC);
        const range = Math.max(0.01, prevHigh - prevLow);
        const R1 = 2 * P - prevLow;
        const S1 = 2 * P - prevHigh;
        const R2 = P + range;
        const S2 = P - range;
        const R3 = prevHigh + 2 * (P - prevLow);
        const S3 = prevLow - 2 * (prevHigh - P);
        const cprWidthPct = P > 0 ? ((TC - BC) / P) * 100 : 0;
        const cprType = cprWidthPct <= 0.25 ? 'NARROW' : (cprWidthPct >= 0.60 ? 'WIDE' : 'NORMAL');

        return {
            prevHigh, prevLow, prevClose,
            P, TC, BC, R1, R2, R3, S1, S2, S3,
            cprWidthPct: roundTo(cprWidthPct, 3),
            cprType
        };
    }

    function computeADX(candles, period = 14) {
        const n = candles.length;
        const adx = new Array(n).fill(null);
        const plusDi = new Array(n).fill(null);
        const minusDi = new Array(n).fill(null);
        if (n < period + 2) return { adx, plusDi, minusDi };

        const tr = new Array(n).fill(0);
        const dmPlus = new Array(n).fill(0);
        const dmMinus = new Array(n).fill(0);

        for (let i = 1; i < n; i++) {
            const h = Number(candles[i].high);
            const l = Number(candles[i].low);
            const ph = Number(candles[i - 1].high);
            const pl = Number(candles[i - 1].low);
            const pc = Number(candles[i - 1].close);
            tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
            const upMove = h - ph;
            const downMove = pl - l;
            dmPlus[i] = (upMove > downMove && upMove > 0) ? upMove : 0;
            dmMinus[i] = (downMove > upMove && downMove > 0) ? downMove : 0;
        }

        let smTr = 0, smPlus = 0, smMinus = 0;
        for (let i = 1; i <= period; i++) {
            smTr += tr[i];
            smPlus += dmPlus[i];
            smMinus += dmMinus[i];
        }

        const dx = new Array(n).fill(null);
        for (let i = period; i < n; i++) {
            if (i > period) {
                smTr = smTr - (smTr / period) + tr[i];
                smPlus = smPlus - (smPlus / period) + dmPlus[i];
                smMinus = smMinus - (smMinus / period) + dmMinus[i];
            }
            const pdi = smTr > 0 ? (100 * smPlus / smTr) : 0;
            const mdi = smTr > 0 ? (100 * smMinus / smTr) : 0;
            plusDi[i] = pdi;
            minusDi[i] = mdi;
            const denom = pdi + mdi;
            dx[i] = denom > 0 ? (100 * Math.abs(pdi - mdi) / denom) : 0;
        }

        const firstAdxIdx = Math.min(n - 1, period * 2 - 1);
        let dxSum = 0;
        let dxCnt = 0;
        for (let i = period; i <= firstAdxIdx; i++) {
            if (dx[i] !== null) {
                dxSum += dx[i];
                dxCnt++;
            }
        }
        if (dxCnt > 0) {
            let curAdx = dxSum / dxCnt;
            adx[firstAdxIdx] = curAdx;
            for (let i = firstAdxIdx + 1; i < n; i++) {
                curAdx = ((curAdx * (period - 1)) + (dx[i] || 0)) / period;
                adx[i] = curAdx;
            }
        }
        return { adx, plusDi, minusDi };
    }

    function computeRVOL(candles, period = 20) {
        const n = candles.length;
        const out = new Array(n).fill(1);
        for (let i = 0; i < n; i++) {
            const curVol = Number(candles[i]?.volume) || 0;
            const start = Math.max(0, i - period);
            let sum = 0;
            let cnt = 0;
            for (let j = start; j < i; j++) {
                const v = Number(candles[j]?.volume) || 0;
                if (v > 0) {
                    sum += v;
                    cnt++;
                }
            }
            const avg = cnt > 0 ? (sum / cnt) : curVol;
            out[i] = avg > 0 ? roundTo(curVol / avg, 2) : 1;
        }
        return out;
    }

    function compute15MinORB(candles) {
        if (!Array.isArray(candles) || candles.length === 0) return null;
        const latestDay = getIstParts(Number(candles[candles.length - 1].time) * 1000).dayKey;
        const todayCandles = candles.filter(c => getIstParts(Number(c.time) * 1000).dayKey === latestDay);
        // 9:15 AM (555) to 9:30 AM (570) IST -> 3 x 5m candles (09:15, 09:20, 09:25)
        let orbCandles = todayCandles.filter(c => {
            const m = getIstParts(Number(c.time) * 1000).minutesOfDay;
            return m >= 555 && m < 570;
        });
        if (orbCandles.length === 0) {
            orbCandles = todayCandles.slice(0, Math.min(3, todayCandles.length));
        }
        if (orbCandles.length === 0) return null;
        let orbHigh = -Infinity;
        let orbLow = Infinity;
        for (const c of orbCandles) {
            if (Number(c.high) > orbHigh) orbHigh = Number(c.high);
            if (Number(c.low) < orbLow) orbLow = Number(c.low);
        }
        return {
            orbHigh,
            orbLow,
            dayKey: latestDay,
            startTime: orbCandles[0].time,
            endTime: orbCandles[orbCandles.length - 1].time
        };
    }

    // =========================================================================
    // Institutional AI Multi-Factor Indicators (100% Causal — Zero Look-Ahead)
    //   1. Wilder RSI (14) — Momentum & Exhaustion Guard
    //   2. MACD (12, 26, 9) — Impulse Histogram Confirmation
    //   3. Choppiness Index (CHOP 14) — Sideways / Range-Trap Killer
    //   4. Higher-Timeframe 15m Trend — Strictly Last Completed 15m Bar
    // =========================================================================
    function computeRSI(values, period = 14) {
        const n = Array.isArray(values) ? values.length : 0;
        const out = new Array(n).fill(null);
        if (n <= period) return out;

        let gains = 0;
        let losses = 0;
        for (let i = 1; i <= period; i++) {
            const diff = Number(values[i]) - Number(values[i - 1]);
            if (diff > 0) gains += diff;
            else losses -= diff;
        }
        let avgGain = gains / period;
        let avgLoss = losses / period;
        out[period] = avgLoss === 0 ? 100 : (100 - (100 / (1 + avgGain / avgLoss)));

        for (let i = period + 1; i < n; i++) {
            const diff = Number(values[i]) - Number(values[i - 1]);
            const g = diff > 0 ? diff : 0;
            const l = diff < 0 ? -diff : 0;
            avgGain = ((avgGain * (period - 1)) + g) / period;
            avgLoss = ((avgLoss * (period - 1)) + l) / period;
            out[i] = avgLoss === 0 ? 100 : (100 - (100 / (1 + avgGain / avgLoss)));
        }
        return out;
    }

    function computeMACD(values, fast = 12, slow = 26, signalPeriod = 9) {
        const n = Array.isArray(values) ? values.length : 0;
        const macdLine = new Array(n).fill(null);
        const signalLine = new Array(n).fill(null);
        const histogram = new Array(n).fill(null);
        if (n === 0) return { macdLine, signalLine, histogram };

        const emaFast = computeEMA(values, fast);
        const emaSlow = computeEMA(values, slow);
        const validMacd = [];
        const validIdx = [];
        for (let i = 0; i < n; i++) {
            if (emaFast[i] !== null && emaSlow[i] !== null) {
                const m = emaFast[i] - emaSlow[i];
                macdLine[i] = m;
                validMacd.push(m);
                validIdx.push(i);
            }
        }
        const sigArr = computeEMA(validMacd, signalPeriod);
        for (let j = 0; j < validIdx.length; j++) {
            const idx = validIdx[j];
            if (sigArr[j] !== null) {
                signalLine[idx] = sigArr[j];
                histogram[idx] = macdLine[idx] - sigArr[j];
            }
        }
        return { macdLine, signalLine, histogram };
    }

    function computeChoppinessIndex(candles, period = 14) {
        const n = Array.isArray(candles) ? candles.length : 0;
        const out = new Array(n).fill(null);
        if (n <= period) return out;

        const tr = new Array(n).fill(0);
        tr[0] = Math.max(0, Number(candles[0].high) - Number(candles[0].low));
        for (let i = 1; i < n; i++) {
            const h = Number(candles[i].high);
            const l = Number(candles[i].low);
            const pc = Number(candles[i - 1].close);
            tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
        }

        const logP = Math.log10(period);
        for (let i = period; i < n; i++) {
            let sumTr = 0;
            let maxH = -Infinity;
            let minL = Infinity;
            for (let j = i - period + 1; j <= i; j++) {
                sumTr += tr[j];
                const h = Number(candles[j].high);
                const l = Number(candles[j].low);
                if (h > maxH) maxH = h;
                if (l < minL) minL = l;
            }
            const range = maxH - minL;
            if (range > 0 && sumTr > 0) {
                const rawChop = 100 * Math.log10(sumTr / range) / logP;
                out[i] = roundTo(clamp(rawChop, 0, 100), 2);
            } else {
                out[i] = 100;
            }
        }
        return out;
    }

    /**
     * Strictly causal Higher-Timeframe (15m) trend confirmation.
     * Aggregates 5m candles into 15m buckets and ONLY evaluates the LAST COMPLETED
     * 15-minute bar prior to bar `i` (zero repaint, zero look-ahead bias).
     * Returns +1 (Bullish), -1 (Bearish), or 0 (Neutral / Insufficient HTF History).
     */
    function computeHTF15mTrend(candles) {
        const n = Array.isArray(candles) ? candles.length : 0;
        const out = new Array(n).fill(0);
        if (n < 15) return out;

        const bars15 = [];
        const barIdxMap = new Array(n).fill(0);
        let curBucket = -1;

        for (let i = 0; i < n; i++) {
            const c = candles[i];
            const bucket = Math.floor(Number(c.time) / 900);
            if (bucket !== curBucket) {
                curBucket = bucket;
                bars15.push({
                    time: bucket * 900,
                    open: Number(c.open),
                    high: Number(c.high),
                    low: Number(c.low),
                    close: Number(c.close),
                    volume: Number(c.volume) || 0
                });
            } else {
                const b = bars15[bars15.length - 1];
                if (Number(c.high) > b.high) b.high = Number(c.high);
                if (Number(c.low) < b.low) b.low = Number(c.low);
                b.close = Number(c.close);
                b.volume += Number(c.volume) || 0;
            }
            barIdxMap[i] = bars15.length - 1;
        }

        const closes15 = bars15.map(b => b.close);
        const ema5 = computeEMA(closes15, 5);
        const ema13 = computeEMA(closes15, 13);
        const st15 = computeSuperTrend(bars15, 7, 2.2);

        for (let i = 0; i < n; i++) {
            const completedIdx = barIdxMap[i] - 1;
            if (completedIdx < 13) {
                out[i] = 0;
                continue;
            }
            const eFast = ema5[completedIdx];
            const eSlow = ema13[completedIdx];
            const stDir = st15.trend[completedIdx];
            if (eFast !== null && eSlow !== null) {
                if (eFast > eSlow && stDir === 1) out[i] = 1;
                else if (eFast < eSlow && stDir === -1) out[i] = -1;
                else out[i] = 0;
            }
        }
        return out;
    }

    function computeBollingerExpansion(closes, period = 20, mult = 2) {
        const n = Array.isArray(closes) ? closes.length : 0;
        const upper = new Array(n).fill(null);
        const lower = new Array(n).fill(null);
        const mid = new Array(n).fill(null);
        const width = new Array(n).fill(null);
        if (n < period) return { upper, lower, mid, width };
        for (let i = period - 1; i < n; i++) {
            let sum = 0;
            for (let j = i - period + 1; j <= i; j++) sum += Number(closes[j]);
            const mean = sum / period;
            let sq = 0;
            for (let j = i - period + 1; j <= i; j++) {
                const d = Number(closes[j]) - mean;
                sq += d * d;
            }
            const sd = Math.sqrt(sq / period);
            mid[i] = mean;
            upper[i] = mean + mult * sd;
            lower[i] = mean - mult * sd;
            width[i] = mean > 0 ? ((upper[i] - lower[i]) / mean) * 100 : 0;
        }
        return { upper, lower, mid, width };
    }

    function computeAiConfluenceMetrics(candles, closesInput = null) {
        const closes = closesInput || candles.map(c => Number(c.close));
        const ema50 = computeEMA(closes, 50);
        const rsi14 = computeRSI(closes, 14);
        const macd = computeMACD(closes, 12, 26, 9);
        const chop14 = computeChoppinessIndex(candles, 14);
        const adxData = computeADX(candles, 14);
        const st = computeSuperTrend(candles, 7, 2);
        const htf15Trend = computeHTF15mTrend(candles);
        const bb20 = computeBollingerExpansion(closes, 20, 2);
        const rvol20 = computeRVOL(candles, 20);
        const hasRealVolume = candles.some(c => Number(c?.volume) > 0);
        return { ema50, rsi14, macd, chop14, adxData, supertrend: st, htf15Trend, bb20, rvol20, hasRealVolume };
    }

    function isAiCandleConvictionValid(candle, isBull, ema21Val, atrVal, maxEmaDistMult = 2.2, minBodyRatio = 0.42) {
        const o = Number(candle.open);
        const h = Number(candle.high);
        const l = Number(candle.low);
        const cl = Number(candle.close);
        const barRange = Math.max(1e-6, h - l);
        const body = Math.abs(cl - o);
        const bodyRatio = body / barRange;
        if (bodyRatio < minBodyRatio) return false;
        if (isBull) {
            if (cl <= o) return false;
            const closePos = (cl - l) / barRange;
            if (closePos < 0.65) return false;
        } else {
            if (cl >= o) return false;
            const closePos = (h - cl) / barRange;
            if (closePos < 0.65) return false;
        }
        if (Number.isFinite(ema21Val) && Number.isFinite(atrVal) && atrVal > 0) {
            if (Math.abs(cl - ema21Val) > atrVal * maxEmaDistMult) return false;
        }
        return true;
    }

    /**
     * Calibrates ATM Option Entry, Tgt1, Tgt2, SL1, SL2 strictly for 20-25 minute momentum
     * captures (~50-100 pts on Index/MCX premiums) with positive R:R (Tgt1 > SL1 risk) and
     * an immutable 20% hard cap on SL2 risk.
     */
    function computeCalibratedOptionLevels({
        moduleType = 'INDEX',
        entry = 150,
        rawOptAtr = 12,
        decimals = 2
    } = {}) {
        const e = roundEntryPrice010(Math.max(1, Number(entry) || 100));
        const oa = Math.max(e * 0.03, Number(rawOptAtr) || (e * 0.055));

        let tgt1Pts, tgt2Pts, slDist;

        if (e >= 145) {
            // Standard Index / MCX Option Buyer Zone: strictly 50-70 pts Tgt1, 75-100 pts Tgt2 (20-25m window)
            const rawT1 = oa * 2.2;
            const maxT1Cap = Math.min(68, e * 0.45);
            tgt1Pts = clamp(rawT1, Math.min(50, maxT1Cap), maxT1Cap);
            const rawT2 = Math.max(tgt1Pts + 22, oa * 3.4);
            const minT2 = Math.min(95, Math.max(tgt1Pts + 18, 76));
            const maxT2Cap = Math.min(100, Math.max(tgt1Pts + 24, e * 0.65));
            tgt2Pts = clamp(rawT2, minT2, Math.min(100, maxT2Cap));

            // Positive R:R >= 1.35:1 on Target 1; single Stop Loss hard-capped at 20% premium risk
            const minS = Math.max(4, e * 0.025);
            const maxS = Math.max(minS + 1, Math.min(e * 0.16, tgt1Pts * 0.78));
            slDist = clamp(Math.min(oa * 0.85, tgt1Pts * 0.72), minS, maxS);
        } else if (e >= 80) {
            // Compact weekly option premium (₹80–₹144)
            tgt1Pts = clamp(Math.max(28, oa * 2.1), Math.min(50, e * 0.36), Math.min(58, e * 0.46));
            tgt2Pts = clamp(Math.max(tgt1Pts + 18, oa * 3.2), tgt1Pts + 15, Math.min(92, e * 0.72));
            const minS = Math.max(2.5, e * 0.04);
            const maxS = Math.max(minS + 1, Math.min(e * 0.16, tgt1Pts * 0.78));
            slDist = clamp(Math.min(oa * 0.82, tgt1Pts * 0.72), minS, maxS);
        } else {
            // Low-premium stock / deep-weekly option (< ₹80)
            const minT1 = Math.max(0.4, e * 0.18);
            const maxT1 = Math.max(minT1 + 0.5, Math.min(48, e * 0.44));
            tgt1Pts = clamp(oa * 1.25, minT1, maxT1);
            tgt2Pts = clamp(Math.max(tgt1Pts * 1.65, tgt1Pts + Math.max(0.6, e * 0.12)), tgt1Pts + Math.max(0.5, e * 0.10), Math.min(88, e * 0.80));
            const minS = Math.max(1, e * 0.06);
            const maxS = Math.max(minS, Math.min(e * 0.18, tgt1Pts * 0.76));
            slDist = clamp(Math.min(oa * 0.75, tgt1Pts * 0.72), minS, maxS);
        }

        const slMinFloor = Math.max(1, Math.round(e * 0.80));
        let sl = Math.max(1, roundStopLossInt(Math.max(slMinFloor, e - slDist)));
        if (sl >= e) sl = Math.max(1, Math.floor(e - 1));
        const tgt1 = roundTo(e + tgt1Pts, decimals);
        const tgt2 = roundTo(Math.max(tgt1 + Math.min(15, Math.max(0.5, e * 0.02)), e + tgt2Pts), decimals);

        return {
            entry: e,
            tgt1,
            tgt2,
            sl,
            sl1: sl,
            sl2: sl,
            pointsTargeted: roundTo(Math.abs(tgt1 - e), decimals),
            pointsTgt2: roundTo(Math.abs(tgt2 - e), decimals)
        };
    }

    // =========================================================================
    // Session & Expiry Badges
    // =========================================================================
    function getMcxSessionBadge(nowMs = Date.now()) {
        const { minutesOfDay } = getIstParts(nowMs);
        // 5:30 PM (1050) – 10:30 PM (1350) IST
        if (minutesOfDay >= 1050 && minutesOfDay <= 1350) {
            return { text: 'HIGH MOMENTUM / PRIME TIME', tier: 'prime', bonus: 8 };
        }
        // 12:00 PM (720) – 4:00 PM (960) IST
        if (minutesOfDay >= 720 && minutesOfDay <= 960) {
            return { text: 'LOW VOLUME / SIDEWAYS RISK', tier: 'warn', bonus: -8 };
        }
        return { text: 'STANDARD MCX SESSION', tier: 'normal', bonus: 0 };
    }

    function getIndexSessionBadge(nowMs = Date.now(), isExpiryDay = false) {
        const { minutesOfDay, dayOfWeek } = getIstParts(nowMs);
        // Typical Indian weekly expiry days (Tue/Thu) or after 2:00 PM IST (840)
        const autoExpiry = isExpiryDay || (dayOfWeek === 4 && minutesOfDay >= 555);
        if (autoExpiry || minutesOfDay >= 840) {
            return { text: 'HIGH THETA DECAY - BOOK AT TGT 1', tier: 'danger', bonus: -6 };
        }
        // 9:20 AM (560) – 11:15 AM (675) OR 1:45 PM (825) – 3:00 PM (900)
        if ((minutesOfDay >= 560 && minutesOfDay <= 675) || (minutesOfDay >= 825 && minutesOfDay < 840)) {
            return { text: 'PRIME TIME', tier: 'prime', bonus: 8 };
        }
        // 11:30 AM (690) – 1:30 PM (810)
        if (minutesOfDay >= 690 && minutesOfDay <= 810) {
            return { text: 'CHOP ZONE', tier: 'warn', bonus: -10 };
        }
        return { text: 'INDEX SCALP SESSION', tier: 'normal', bonus: 0 };
    }

    // =========================================================================
    // Exchange Live Market Hours Guard (IST) — Freeze LTP when Market is CLOSED
    // =========================================================================
    function isSegmentMarketOpen(moduleType, nowMs = Date.now()) {
        const { dayOfWeek, minutesOfDay } = getIstParts(nowMs);
        // Saturday (6) & Sunday (0) are always closed for Indian NSE/BSE/MCX exchanges
        if (dayOfWeek === 0 || dayOfWeek === 6) return false;
        const mod = String(moduleType || '').toUpperCase();
        if (mod === 'MCX') {
            // MCX Bullion: 09:00 AM (540) to 11:30 PM (1410) IST
            return minutesOfDay >= 540 && minutesOfDay <= 1410;
        }
        // NSE / BSE / INDEX Equities & F&O: 09:15 AM (555) to 03:30 PM (930) IST
        return minutesOfDay >= 555 && minutesOfDay <= 930;
    }

    function getNseSessionBadge(nowMs = Date.now()) {
        if (!isSegmentMarketOpen('NSE', nowMs)) {
            return { text: 'MARKET CLOSED (LTP FROZEN)', tier: 'normal', bonus: 0, blockTrades: false };
        }
        const { minutesOfDay } = getIstParts(nowMs);
        // 9:15 AM (555) – 9:30 AM (570)
        if (minutesOfDay >= 555 && minutesOfDay < 570) {
            return { text: 'RECORDING ORB (NO TRADES)', tier: 'warn', bonus: -12, blockTrades: true };
        }
        // 9:30 AM (570) – 11:00 AM (660)
        if (minutesOfDay >= 570 && minutesOfDay <= 660) {
            return { text: 'PRIME ORB WINDOW', tier: 'prime', bonus: 9, blockTrades: false };
        }
        // After 3:05 PM (905)
        if (minutesOfDay >= 905 && minutesOfDay <= 945) {
            return { text: 'AUTO SQUARE-OFF WARNING', tier: 'danger', bonus: -10, blockTrades: false };
        }
        return { text: 'ACTIVE NSE SESSION', tier: 'normal', bonus: 0, blockTrades: false };
    }

    // =========================================================================
    // ATM Option Strike Contract Formatting & Premium Calibration (Module 2)
    // =========================================================================
    function getStrikeStepForIndex(indexCode) {
        const s = String(indexCode || '').toUpperCase();
        if (s.includes('SENSEX')) return 100;
        if (s.includes('BANK')) return 100;
        return 50; // NIFTY 50
    }

    function getLastWeekdayOfMonthIso(year, month1Based, targetDow) {
        const lastDay = new Date(Date.UTC(year, month1Based, 0));
        while (lastDay.getUTCDay() !== targetDow) {
            lastDay.setUTCDate(lastDay.getUTCDate() - 1);
        }
        return lastDay.toISOString().slice(0, 10);
    }

    function isExpiryDateActiveIst(isoDate, moduleType = 'INDEX', nowMs = Date.now()) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || '').trim())) return false;
        const clean = String(isoDate).trim();
        const ist = getIstParts(nowMs);
        if (clean > ist.dayKey) return true;
        if (clean < ist.dayKey) return false;
        // Same day: roll over automatically once exchange closes (MCX 23:30 IST, NSE/BSE 15:30 IST)
        const closeMin = String(moduleType || '').toUpperCase() === 'MCX' ? 1410 : 930;
        return ist.minutesOfDay <= closeMin;
    }

    function parseAnyExpiryToIso(rawExpiry) {
        const raw = (typeof rawExpiry === 'string' || typeof rawExpiry === 'number')
            ? String(rawExpiry).replace(/[★*]/g, '').trim()
            : '';
        if (!raw) return '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
        const months = { JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06', JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12' };
        const m1 = raw.toUpperCase().match(/^(\d{2})([A-Z]{3})(\d{4})$/);
        if (m1 && months[m1[2]]) return `${m1[3]}-${months[m1[2]]}-${m1[1]}`;
        const m2 = raw.match(/^(\d{2})-(\d{2})-(\d{4})$/);
        if (m2) return `${m2[3]}-${m2[2]}-${m2[1]}`;
        const m3 = raw.match(/^(\d{2})(\d{2})(\d{4})$/);
        if (m3) return `${m3[3]}-${m3[2]}-${m3[1]}`;
        return '';
    }

    function getNextActiveWeekdayIso(nowMs, targetDow, closeMin = 930) {
        const ist = getIstParts(nowMs);
        const d = new Date(`${ist.dayKey}T00:00:00Z`);
        const curDow = d.getUTCDay();
        let addDays = (targetDow - curDow + 7) % 7;
        if (addDays === 0 && ist.minutesOfDay > closeMin) {
            addDays = 7;
        }
        d.setUTCDate(d.getUTCDate() + addDays);
        return d.toISOString().slice(0, 10);
    }

    function computeScheduledNearestActiveOptionExpiry(moduleType, symbolCode, nowMs = Date.now()) {
        const mod = String(moduleType || 'INDEX').toUpperCase();
        const sym = String(symbolCode || '').toUpperCase().replace(/\.NS$/i, '').replace(/\s+/g, '');
        const ist = getIstParts(nowMs);
        const curYear = ist.year;
        const curMonth = ist.month; // 1..12

        // 1) MCX Options (GOLDM / SILVERM): expire near end of EVERY calendar month
        //    (SILVERM = last Monday e.g. 28DEC2026; GOLDM = last Tuesday e.g. 29DEC2026), rolling after 23:30 IST.
        if (mod === 'MCX') {
            const targetDow = sym.includes('SILVER') ? 1 : 2;
            const thisMonthExp = getLastWeekdayOfMonthIso(curYear, curMonth, targetDow);
            if (isExpiryDateActiveIst(thisMonthExp, 'MCX', nowMs)) return thisMonthExp;
            const nextMonth = curMonth === 12 ? 1 : curMonth + 1;
            const nextYear = curMonth === 12 ? curYear + 1 : curYear;
            return getLastWeekdayOfMonthIso(nextYear, nextMonth, targetDow);
        }

        // 2) SENSEX: Weekly Thursday Expiry (rolls after 15:30 IST)
        if (sym.includes('SENSEX') || sym.includes('BSESN')) {
            return getNextActiveWeekdayIso(nowMs, 4, 930);
        }

        // 3) NIFTY50: Weekly Tuesday Expiry (e.g. 22DEC2026 -> 29DEC2026 -> 05JAN2027 -> 12JAN2027, rolls after 15:30 IST)
        if (mod === 'INDEX' && (sym === 'NIFTY' || sym === 'NIFTY50' || sym === '^NSEI' || sym === 'NSEI')) {
            return getNextActiveWeekdayIso(nowMs, 2, 930);
        }

        // 4) BANKNIFTY & NSE F&O Equities: Current-Month Monthly Last-Tuesday Expiry (rolls after 15:30 IST)
        const thisMonthExp = getLastWeekdayOfMonthIso(curYear, curMonth, 2); // Tuesday
        if (isExpiryDateActiveIst(thisMonthExp, 'INDEX', nowMs)) return thisMonthExp;
        const nextMonth = curMonth === 12 ? 1 : curMonth + 1;
        const nextYear = curMonth === 12 ? curYear + 1 : curYear;
        return getLastWeekdayOfMonthIso(nextYear, nextMonth, 2);
    }

    /**
     * Automatically resolves the authentic currently applicable exchange option expiry ISO date (YYYY-MM-DD):
     *  - NIFTY50: Weekly active Tuesday (or nearest active exchange date in OC; rolls after 15:30 IST)
     *  - SENSEX: Weekly active Thursday (or nearest active exchange date in OC; rolls after 15:30 IST)
     *  - BANKNIFTY: Nearest active exchange date in OC (monthly when weekly not listed; rolls after 15:30 IST)
     *  - NSE F&O Stocks: Current-month NSE last Tuesday (rolls after 15:30 IST)
     *  - MCX GOLDM / SILVERM: Current-month MCX option expiry (rolls after 23:30 IST)
     */
    function resolveCurrentApplicableExpiry(moduleType, symbolCode, expiryOverride = '', ocData = null, nowMs = Date.now()) {
        const mod = String(moduleType || 'INDEX').toUpperCase();
        const sym = String(symbolCode || '').toUpperCase().replace(/\.NS$/i, '').replace(/\s+/g, '');
        const scheduledIso = computeScheduledNearestActiveOptionExpiry(mod, sym, nowMs);
        const scheduledMonth = scheduledIso.slice(0, 7);

        // 1) Gather active unexpired dates from live INR Option Chain (never US USD ETF fallback)
        const isUsdChain = Boolean(ocData && String(ocData.currency || '').toUpperCase() === 'USD');
        const ocActiveSet = new Set();
        if (ocData && !isUsdChain) {
            const rawOcList = [
                ocData.expiry,
                ocData.activeExpiry,
                ...(Array.isArray(ocData.expiries) ? ocData.expiries : [])
            ];
            for (const cand of rawOcList) {
                const iso = parseAnyExpiryToIso(cand);
                if (iso && isExpiryDateActiveIst(iso, mod, nowMs)) {
                    ocActiveSet.add(iso);
                }
            }
        }
        const ocActiveIsos = Array.from(ocActiveSet).sort((a, b) => a.localeCompare(b));
        if (ocActiveIsos.length > 0) {
            if (mod === 'INDEX') {
                return ocActiveIsos[0];
            }
            const sameMonth = ocActiveIsos.filter(iso => iso.slice(0, 7) === scheduledMonth);
            if (sameMonth.length > 0) {
                const monthlyOcIso = sameMonth[sameMonth.length - 1];
                if (monthlyOcIso >= scheduledIso || Math.abs(Date.parse(monthlyOcIso) - Date.parse(scheduledIso)) <= 3 * 86400000) {
                    return monthlyOcIso;
                }
            }
        }

        // 2) Optional non-MCX override ONLY if it matches near-term active expiry (prevent far futures leakage)
        const overrideIso = parseAnyExpiryToIso(expiryOverride);
        if (mod !== 'MCX' && overrideIso && isExpiryDateActiveIst(overrideIso, mod, nowMs)) {
            if (mod === 'INDEX' && Math.abs(Date.parse(overrideIso) - Date.parse(scheduledIso)) <= 10 * 86400000) {
                return overrideIso;
            }
            if (overrideIso.slice(0, 7) === scheduledMonth && (overrideIso >= scheduledIso || Math.abs(Date.parse(overrideIso) - Date.parse(scheduledIso)) <= 3 * 86400000)) {
                return overrideIso;
            }
        }

        return scheduledIso;
    }

    const AIO_LOT_SIZE_FALLBACK = Object.freeze({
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
        const raw = String(symbol || '').toUpperCase().replace(/\.NS$|\.BO$/i, '').replace(/\([^)]*\)/g, ' ').trim();
        const compact = raw.replace(/[\s_-]+/g, '');
        let key = compact;
        if (compact === '^NSEI' || compact === 'NSEI' || compact === 'NIFTY' || compact === 'NIFTY50') key = 'NIFTY50';
        else if (compact === '^NSEBANK' || compact === 'NSEBANK' || compact === 'BANKNIFTY') key = 'BANKNIFTY';
        else if (compact === '^BSESN' || compact === 'BSESN' || compact === 'SENSEX') key = 'SENSEX';
        else if (compact === 'GOLDMINR' || compact === 'GOLDM' || compact === 'GOLDMINI') key = 'GOLDM';
        else if (compact === 'GOLDINR' || compact === 'GOLD') key = 'GOLD';
        else if (compact === 'SILVERMINR' || compact === 'SILVERM' || compact === 'SILVERMINI') key = 'SILVERM';
        else if (compact === 'SILVERINR' || compact === 'SILVER') key = 'SILVER';
        else key = raw.split(/\s+/)[0] || compact;
        if (Object.prototype.hasOwnProperty.call(AIO_LOT_SIZE_FALLBACK, key)) {
            return AIO_LOT_SIZE_FALLBACK[key];
        }
        const apiLot = Number(ocData?.lotSize);
        if (Number.isFinite(apiLot) && apiLot > 1) return Math.round(apiLot);
        return 100;
    }

    function formatAtmOptionContract(indexCode, spotPrice, optType, expiryOverride = '', ocData = null, nowMs = Date.now()) {
        const cleanIdx = String(indexCode || 'NIFTY').toUpperCase().replace(/\s+/g, '');
        const label = cleanIdx.includes('SENSEX') ? 'SENSEX' : (cleanIdx.includes('BANK') ? 'BANKNIFTY' : 'NIFTY');
        const displayTicker = label === 'NIFTY' ? 'NIFTY50' : label;
        const step = getStrikeStepForIndex(label);
        const strike = Math.round(Number(spotPrice || 0) / step) * step;
        const side = String(optType || 'CE').toUpperCase() === 'PE' ? 'PE' : 'CE';

        const activeIso = resolveCurrentApplicableExpiry('INDEX', label, expiryOverride, ocData, nowMs);
        const expToken = normalizeExpiryToken(activeIso, 'DDMMMYYYY', label === 'SENSEX' ? 4 : 2);
        const lotSize = resolveOptionLotSize(displayTicker, ocData);

        return {
            indexCode: label,
            strike,
            optType: side,
            expiryIso: activeIso,
            expiryToken: expToken,
            lotSize,
            contractName: `${displayTicker} ${expToken} ${strike} ${side} (Lot = ${lotSize})`
        };
    }

    function formatMcxExpiryContract(symbolCode, expiryRaw = '') {
        const cleanCode = String(symbolCode || 'GOLDM').toUpperCase().includes('SILVER') ? 'SILVERM' : 'GOLDM';
        const raw = String(expiryRaw || '').replace(/[★*]/g, '').trim();
        const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
        let token = '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
            const [yyyy, mm, dd] = raw.split('-');
            const mIdx = Math.max(0, Math.min(11, Number(mm) - 1));
            token = `${dd}${months[mIdx]}${yyyy}`;
        } else if (/^\d{2}[A-Za-z]{3}\d{4}$/.test(raw)) {
            token = raw.toUpperCase();
        } else if (/^\d{2}-\d{2}-\d{4}$/.test(raw)) {
            const [dd, mm, yyyy] = raw.split('-');
            const mIdx = Math.max(0, Math.min(11, Number(mm) - 1));
            token = `${dd}${months[mIdx]}${yyyy}`;
        } else if (raw) {
            token = raw.toUpperCase();
        }
        return {
            symbolCode: cleanCode,
            expiryToken: token,
            contractName: token ? `${cleanCode} ${token} FUT` : `${cleanCode} NEAR FUT`
        };
    }

    function getStrikeStepForInstrument(moduleType, symbolCode, spotPrice) {
        const mod = String(moduleType || '').toUpperCase();
        const sym = String(symbolCode || '').toUpperCase();
        if (mod === 'MCX') {
            if (sym.includes('SILVER')) return 1000;
            return 500; // GOLDM standard MCX option strike interval
        }
        if (mod === 'INDEX') {
            return getStrikeStepForIndex(sym);
        }
        // NSE F&O Equity standard ATM strike steps
        const p = Number(spotPrice) || 500;
        if (p < 250) return 5;
        if (p < 600) return 10;
        if (p < 1500) return 20;
        if (p < 3000) return 50;
        return 100;
    }

    function normalizeExpiryToken(rawExpiry, style = 'DDMMMYYYY', defaultDow = 2) {
        const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
        const raw = (typeof rawExpiry === 'string' || typeof rawExpiry === 'number')
            ? String(rawExpiry).replace(/[★*]/g, '').trim()
            : '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
            const [y, m, d] = raw.split('-');
            const mIdx = Math.max(0, Math.min(11, Number(m) - 1));
            return style === 'DDMMYYYY' ? `${d}${m}${y}` : `${d}${months[mIdx]}${y}`;
        }
        if (/^\d{2}[A-Za-z]{3}\d{4}$/.test(raw)) return raw.toUpperCase();
        if (/^\d{2}-\d{2}-\d{4}$/.test(raw)) {
            const [d, m, y] = raw.split('-');
            const mIdx = Math.max(0, Math.min(11, Number(m) - 1));
            return style === 'DDMMYYYY' ? `${d}${m}${y}` : `${d}${months[mIdx]}${y}`;
        }
        if (raw) return raw.toUpperCase();

        // Fallback: next upcoming expiry
        const nowIst = new Date(Date.now() + IST_OFFSET_MS);
        let addDays = (defaultDow - nowIst.getUTCDay() + 7) % 7;
        if (addDays === 0) addDays = 7;
        const expDate = new Date(nowIst.getTime() + addDays * 86400000);
        const dd = String(expDate.getUTCDate()).padStart(2, '0');
        const mm = String(expDate.getUTCMonth() + 1).padStart(2, '0');
        const mmm = months[expDate.getUTCMonth()];
        const yyyy = expDate.getUTCFullYear();
        return style === 'DDMMYYYY' ? `${dd}${mm}${yyyy}` : `${dd}${mmm}${yyyy}`;
    }

    function pickNearestAtmStrike(ocData, spotPrice, fallbackStep) {
        const spot = Number(spotPrice || 0);
        if (ocData && Array.isArray(ocData.rows) && ocData.rows.length > 0 && spot > 0) {
            let bestStrike = null;
            let bestDist = Infinity;
            for (const r of ocData.rows) {
                const st = Number(r?.strike);
                if (!Number.isFinite(st) || st <= 0) continue;
                const d = Math.abs(st - spot);
                if (d < bestDist) {
                    bestDist = d;
                    bestStrike = st;
                }
            }
            if (bestStrike !== null) return bestStrike;
        }
        const step = Math.max(1, Number(fallbackStep) || 50);
        return Math.round(spot / step) * step;
    }

    function formatUniversalAtmOptionContract(moduleType, symbolCode, spotPrice, optType, expiryOverride = '', ocData = null, nowMs = Date.now()) {
        const mod = String(moduleType || 'INDEX').toUpperCase();
        const side = String(optType || 'CE').toUpperCase() === 'PE' ? 'PE' : 'CE';
        let label = String(symbolCode || '').toUpperCase().replace(/\.NS$/i, '').replace(/\s+/g, '');
        if (mod === 'MCX') {
            label = label.includes('SILVER') ? 'SILVERM' : 'GOLDM';
        } else if (mod === 'INDEX') {
            label = label.includes('SENSEX') ? 'SENSEX' : (label.includes('BANK') ? 'BANKNIFTY' : 'NIFTY');
        }
        const displayTicker = label === 'NIFTY' ? 'NIFTY50' : label;
        const step = getStrikeStepForInstrument(mod, label, spotPrice);
        const strike = pickNearestAtmStrike(ocData, spotPrice, step);
        const activeIso = resolveCurrentApplicableExpiry(mod, label, expiryOverride, ocData, nowMs);
        const expToken = normalizeExpiryToken(activeIso, 'DDMMMYYYY', label === 'SENSEX' ? 4 : 2);
        const lotSize = resolveOptionLotSize(displayTicker, ocData);

        return {
            moduleType: mod,
            symbolCode: label,
            strike,
            optType: side,
            expiryIso: activeIso,
            expiryToken: expToken,
            lotSize,
            contractName: `${displayTicker} ${expToken} ${strike} ${side} (Lot = ${lotSize})`
        };
    }

    function lookupOptionChainAtmPremium(ocData, strike, optType) {
        if (!ocData || !Array.isArray(ocData.rows) || ocData.rows.length === 0) return null;
        let row = ocData.rows.find(r => Math.abs(Number(r.strike) - Number(strike)) < 0.01);
        if (!row) {
            let bestDist = Infinity;
            for (const r of ocData.rows) {
                const dist = Math.abs(Number(r.strike) - Number(strike));
                if (dist < bestDist) {
                    bestDist = dist;
                    row = r;
                }
            }
        }
        if (!row) return null;
        const val = optType === 'PE'
            ? Number(row.peLtp ?? row.pe?.ltp)
            : Number(row.ceLtp ?? row.ce?.ltp);
        return (Number.isFinite(val) && val > 0) ? val : null;
    }

    function computeLiveAtmOptionLtp({
        ocData = null,
        optStrike = null,
        optType = 'CE',
        liveSpot = null,
        fallbackEntry = null,
        fallbackSpotEntry = null,
        moduleType = 'INDEX'
    } = {}) {
        const side = String(optType || 'CE').toUpperCase() === 'PE' ? 'PE' : 'CE';
        const isPe = side === 'PE';
        const tick = 0.05;
        const snapTick = (v) => roundTo(Math.max(tick, Math.round(v / tick) * tick), 2);

        let row = null;
        if (ocData && Array.isArray(ocData.rows) && ocData.rows.length > 0) {
            if (Number.isFinite(Number(optStrike))) {
                const target = Number(optStrike);
                let bestDist = Infinity;
                for (const r of ocData.rows) {
                    const st = Number(r?.strike);
                    if (!Number.isFinite(st)) continue;
                    const dist = Math.abs(st - target);
                    if (dist < bestDist) {
                        bestDist = dist;
                        row = r;
                    }
                }
            }
            if (!row) {
                row = ocData.rows.find(r => r?.isAtm) || ocData.rows[Math.floor(ocData.rows.length / 2)];
            }
        }

        const ocLtp = row
            ? Number(isPe ? (row.peLtp ?? row.pe?.ltp) : (row.ceLtp ?? row.ce?.ltp))
            : NaN;
        const ocSpot = Number(ocData?.spotPrice ?? ocData?.spot ?? ocData?.mcxInr?.price ?? 0);
        const rawDelta = row ? Number(isPe ? row.peDelta : row.ceDelta) : NaN;
        const delta = (Number.isFinite(rawDelta) && Math.abs(rawDelta) >= 0.05 && Math.abs(rawDelta) <= 0.99)
            ? rawDelta
            : (isPe ? -0.50 : 0.50);
        const spotNow = Number(liveSpot);

        if (Number.isFinite(ocLtp) && ocLtp > 0) {
            if (Number.isFinite(spotNow) && spotNow > 0 && Number.isFinite(ocSpot) && ocSpot > 0) {
                const adjusted = ocLtp + (spotNow - ocSpot) * delta;
                return snapTick(adjusted);
            }
            return snapTick(ocLtp);
        }

        const baseEntry = Number(fallbackEntry);
        const baseSpot = Number(fallbackSpotEntry);
        if (Number.isFinite(baseEntry) && baseEntry > 0 && Number.isFinite(spotNow) && spotNow > 0 && Number.isFinite(baseSpot) && baseSpot > 0) {
            const adjusted = baseEntry + (spotNow - baseSpot) * delta;
            return snapTick(adjusted);
        }
        return null;
    }

    /**
     * Rounds a suggestion/option price to the nearest whole rupee (half-up).
     * Examples: 985.25 -> 985, 135.58 -> 136, 135.50 -> 136.
     */
    function roundSuggestionPrice(value) {
        const n = Number(value);
        if (!Number.isFinite(n)) return 0;
        return Math.round(n);
    }

    function formatRoundedPrice(value) {
        const n = Number(value);
        if (!Number.isFinite(n)) return '--';
        return formatInrNum(Math.round(n), 2);
    }

    /**
     * Computes ATM Call (CE) and Put (PE) Open, High, Low, Close for a hovered 5m candle
     * at that candle's timestamp and ATM strike, anchored to live Option Chain Greeks when available.
     */
    function computeCandleAtmOptionOhlc({
        candle,
        signal = null,
        ocData = null,
        moduleType = 'INDEX',
        symbolCode = '',
        expiryOverride = ''
    } = {}) {
        if (!candle || !Number.isFinite(Number(candle.open)) || !Number.isFinite(Number(candle.close))) {
            return null;
        }
        const cOpen = Number(candle.open);
        const cHigh = Number.isFinite(Number(candle.high)) ? Number(candle.high) : Math.max(cOpen, Number(candle.close));
        const cLow = Number.isFinite(Number(candle.low)) ? Number(candle.low) : Math.min(cOpen, Number(candle.close));
        const cClose = Number(candle.close);
        const mod = String(moduleType || signal?.module || 'INDEX').toUpperCase();
        const sym = String(symbolCode || signal?.symbolCode || '').toUpperCase();

        // Determine ATM strike at this specific candle's price
        const step = getStrikeStepForInstrument(mod, sym, cClose);
        const atmStrike = Math.round(cClose / step) * step;

        // Build CE & PE contract labels for this candle's ATM strike
        const candMs = Number(candle.time) > 1e12 ? Number(candle.time) : Number(candle.time) * 1000;
        const refNowMs = (Number.isFinite(candMs) && candMs > 0) ? Math.max(candMs, Date.now()) : Date.now();
        const ceMeta = formatUniversalAtmOptionContract(mod, sym, cClose, 'CE', expiryOverride, ocData, refNowMs);
        const peMeta = formatUniversalAtmOptionContract(mod, sym, cClose, 'PE', expiryOverride, ocData, refNowMs);

        // Locate matching strike row in live Option Chain (if available)
        let ocRow = null;
        if (ocData && Array.isArray(ocData.rows) && ocData.rows.length > 0) {
            let bestDist = Infinity;
            for (const r of ocData.rows) {
                const st = Number(r?.strike);
                if (!Number.isFinite(st)) continue;
                const dist = Math.abs(st - atmStrike);
                if (dist < bestDist) {
                    bestDist = dist;
                    ocRow = r;
                }
            }
        }
        const ocSpot = Number(ocData?.spotPrice ?? ocData?.spot ?? ocData?.mcxInr?.price ?? 0);
        const estAtr = Math.max(step * 0.25, Math.abs(cHigh - cLow));

        const buildSideOhlc = (side) => {
            const isPe = side === 'PE';
            const ocLtp = ocRow
                ? Number(isPe ? (ocRow.peLtp ?? ocRow.pe?.ltp) : (ocRow.ceLtp ?? ocRow.ce?.ltp))
                : NaN;
            const rawDelta = ocRow ? Number(isPe ? ocRow.peDelta : ocRow.ceDelta) : NaN;
            const delta = (Number.isFinite(rawDelta) && Math.abs(rawDelta) >= 0.05 && Math.abs(rawDelta) <= 0.99)
                ? rawDelta
                : (isPe ? -0.49 : 0.51);

            let anchorOpt = NaN;
            let anchorSpot = NaN;

            // Prefer exact OC row anchor if strike matches reasonably closely (within 3 steps)
            const ocRowStrike = Number(ocRow?.strike);
            if (Number.isFinite(ocLtp) && ocLtp > 0 && ocSpot > 0 && Number.isFinite(ocRowStrike) && Math.abs(ocRowStrike - atmStrike) <= step * 3) {
                anchorOpt = ocLtp;
                anchorSpot = ocSpot;
            } else if (signal && signal.isOptionPremium && signal.optType === side && Number(signal.entry) > 0 && Number(signal.spotEntry) > 0) {
                anchorOpt = Number(signal.entry);
                anchorSpot = Number(signal.spotEntry);
            } else {
                anchorOpt = calibrateUniversalAtmPremium(mod, sym, cClose, estAtr);
                anchorSpot = cClose;
            }

            const mapPrice = (spotVal) => {
                const raw = anchorOpt + (spotVal - anchorSpot) * delta;
                return roundTo(Math.max(0.05, raw), 2);
            };

            const o = mapPrice(cOpen);
            const c = mapPrice(cClose);
            const fromHigh = mapPrice(cHigh);
            const fromLow = mapPrice(cLow);
            // For PE (negative delta), underlying Low produces Option High & underlying High produces Option Low
            const h = Math.max(o, c, fromHigh, fromLow);
            const l = Math.max(0.05, Math.min(o, c, fromHigh, fromLow));

            return {
                open: o,
                high: h,
                low: l,
                close: c,
                openRounded: roundSuggestionPrice(o),
                highRounded: roundSuggestionPrice(h),
                lowRounded: roundSuggestionPrice(l),
                closeRounded: roundSuggestionPrice(c),
                delta: roundTo(delta, 2)
            };
        };

        const tsMs = Number(candle.time) > 1e12 ? Number(candle.time) : Number(candle.time) * 1000;
        const ist = Number.isFinite(tsMs) && tsMs > 0 ? getIstParts(tsMs) : { dateStr: '', timeStr: '' };
        const activeSide = signal?.optType === 'CE' || signal?.optType === 'PE'
            ? signal.optType
            : (cClose >= cOpen ? 'CE' : 'PE');

        return {
            strike: atmStrike,
            expiryToken: ceMeta.expiryToken || peMeta.expiryToken || '',
            ceContract: ceMeta.contractName,
            peContract: peMeta.contractName,
            activeSide,
            istDate: ist.dateStr,
            istTime: ist.timeStr,
            spot: { open: cOpen, high: cHigh, low: cLow, close: cClose },
            ce: buildSideOhlc('CE'),
            pe: buildSideOhlc('PE')
        };
    }

    function calibrateOptionPremiumFromSpot(indexCode, spotPrice, atr14) {
        const s = String(indexCode || '').toUpperCase();
        // Realistic Indian ATM intraday option premium scale
        const pct = s.includes('BANK') ? 0.0078 : (s.includes('SENSEX') ? 0.0068 : 0.0062);
        const base = Number(spotPrice) * pct;
        const atrBoost = Number(atr14) * 1.15;
        return roundTo(Math.max(45, base * 0.8 + atrBoost), 2);
    }

    function calibrateUniversalAtmPremium(moduleType, symbolCode, spotPrice, atr14) {
        const mod = String(moduleType || 'INDEX').toUpperCase();
        const spot = Math.max(1, Number(spotPrice) || 100);
        const atr = Math.max(0.5, Number(atr14) || spot * 0.002);
        if (mod === 'INDEX') {
            return calibrateOptionPremiumFromSpot(symbolCode, spot, atr);
        }
        if (mod === 'MCX') {
            const sym = String(symbolCode || '').toUpperCase();
            // Authentic MCX Gold Mini (~1.25% of spot) & Silver Mini (~1.85% of spot) near-month ATM option premium
            const pct = sym.includes('SILVER') ? 0.0185 : 0.0125;
            return roundTo(Math.max(250, spot * pct + atr * 0.85), 2);
        }
        // NSE F&O Stock monthly ATM option premium (~2.4% of stock spot price)
        return roundTo(Math.max(4.5, spot * 0.024 + atr * 0.9), 2);
    }

    // =========================================================================
    // NSE Pre-Screen Liquidity & Circuit Limit Guardrail (Module 3)
    // =========================================================================
    function evaluateNsePreScreen(stock) {
        const dailyVolume = Number(stock?.dailyVolume || 0);
        const price = Number(stock?.price || 0);
        const atr14Pct = Number(stock?.atr14Pct || 0);
        const prevClose = Number(stock?.prevClose || price);
        const circuitBandPct = Number(stock?.circuitBandPct || 20); // 5, 10, or 20%

        const upperCircuit = Number(stock?.upperCircuit) || (prevClose * (1 + circuitBandPct / 100));
        const lowerCircuit = Number(stock?.lowerCircuit) || (prevClose * (1 - circuitBandPct / 100));
        const distUpperPct = upperCircuit > 0 ? ((upperCircuit - price) / upperCircuit) * 100 : 100;
        const distLowerPct = price > 0 ? ((price - lowerCircuit) / price) * 100 : 100;
        const minCircuitDistPct = Math.min(distUpperPct, distLowerPct);
        const nearCircuit = minCircuitDistPct <= 1.5;

        const passVolume = dailyVolume > 1000000;
        const passPrice = price >= 100 && price <= 3000;
        const passAtr = atr14Pct > 2.5;
        const passCircuit = !nearCircuit;

        const reasons = [];
        if (!passVolume) reasons.push('Vol <= 10L');
        if (!passPrice) reasons.push('Price outside ₹100-₹3,000');
        if (!passAtr) reasons.push('ATR% <= 2.5%');
        if (!passCircuit) reasons.push(`Near ${circuitBandPct}% Circuit (${roundTo(minCircuitDistPct, 2)}%)`);

        return {
            passed: passVolume && passPrice && passAtr && passCircuit,
            passVolume,
            passPrice,
            passAtr,
            passCircuit,
            nearCircuit,
            circuitBandPct,
            upperCircuit: roundTo(upperCircuit, 2),
            lowerCircuit: roundTo(lowerCircuit, 2),
            minCircuitDistPct: roundTo(minCircuitDistPct, 2),
            reasons
        };
    }

    /**
     * Derives authentic stock LTP, previous session close, daily volume, and daily ATR%
     * strictly from real 5-minute market candles (no hardcoded/fake figures).
     */
    function deriveNseStockMetricsFromCandles(baseMeta, candles, yahooMeta = null) {
        const meta = { ...(baseMeta || {}) };
        if (!Array.isArray(candles) || candles.length === 0) return meta;

        const byDay = new Map();
        for (const bar of candles) {
            const t = Number(bar?.time);
            const cl = Number(bar?.close);
            if (!Number.isFinite(t) || !Number.isFinite(cl) || cl <= 0) continue;
            const ist = getIstParts(t * 1000);
            const dayKey = ist.dayKey;
            if (!byDay.has(dayKey)) byDay.set(dayKey, []);
            byDay.get(dayKey).push(bar);
        }

        const days = Array.from(byDay.entries()).sort((a, b) => a[0].localeCompare(b[0]));
        const latestDayBars = days.length > 0 ? days[days.length - 1][1] : candles;
        const prevDayBars = days.length >= 2 ? days[days.length - 2][1] : null;

        const lastBar = latestDayBars[latestDayBars.length - 1] || candles[candles.length - 1];
        const livePrice = Number(yahooMeta?.regularMarketPrice) > 0
            ? Number(yahooMeta.regularMarketPrice)
            : Number(lastBar.close);

        const prevClose = prevDayBars && prevDayBars.length > 0
            ? Number(prevDayBars[prevDayBars.length - 1].close)
            : (Number(yahooMeta?.chartPreviousClose) > 0 ? Number(yahooMeta.chartPreviousClose) : Number(latestDayBars[0].open));

        const summedDayVol = latestDayBars.reduce((acc, b) => acc + (Number(b.volume) || 0), 0);
        const dailyVolume = Number(yahooMeta?.regularMarketVolume) > summedDayVol
            ? Number(yahooMeta.regularMarketVolume)
            : (summedDayVol > 0 ? summedDayVol : Number(meta.dailyVolume || 0));

        // Authentic average daily True Range % across real sessions
        const dayRangesPct = [];
        for (let d = 0; d < days.length; d++) {
            const bars = days[d][1];
            if (!bars || bars.length === 0) continue;
            let hi = -Infinity;
            let lo = Infinity;
            for (const b of bars) {
                const bh = Number(b.high);
                const bl = Number(b.low);
                if (Number.isFinite(bh) && bh > hi) hi = bh;
                if (Number.isFinite(bl) && bl < lo) lo = bl;
            }
            const cl = Number(bars[bars.length - 1].close);
            const prevDayCl = d > 0 ? Number(days[d - 1][1][days[d - 1][1].length - 1].close) : cl;
            const tr = Math.max(hi - lo, Math.abs(hi - prevDayCl), Math.abs(lo - prevDayCl));
            if (cl > 0 && Number.isFinite(tr) && tr >= 0) {
                dayRangesPct.push((tr / cl) * 100);
            }
        }
        const avgDailyAtrPct = dayRangesPct.length > 0
            ? dayRangesPct.reduce((a, b) => a + b, 0) / dayRangesPct.length
            : Number(meta.atr14Pct || 2.0);

        return {
            ...meta,
            price: roundTo(livePrice, 2),
            prevClose: roundTo(prevClose, 2),
            dailyVolume: Math.round(dailyVolume),
            atr14Pct: roundTo(avgDailyAtrPct, 2)
        };
    }

    // =========================================================================
    // AI Multi-Factor Possibility (%) Score (Strictly 65% – 95%)
    // =========================================================================
    function computeAioPossibilityPct({
        moduleType,
        adx = 24,
        chop = 45,
        htfAligned = true,
        rvol = 2.0,
        distToPivotPct = 0.25,
        cprType = 'NORMAL',
        sessionBonus = 0,
        emaSpreadPct = 0.12
    } = {}) {
        let score = 77;
        if (adx >= 32) score += 7;
        else if (adx >= 25) score += 4;
        else if (adx >= 20) score += 2;

        if (Number.isFinite(chop)) {
            if (chop <= 42) score += 5;
            else if (chop <= 50) score += 2;
        }
        if (htfAligned) score += 3;

        if (moduleType === 'INDEX') {
            if (cprType === 'NARROW') score += 4;
            else if (cprType === 'WIDE') score -= 3;
        } else if (moduleType === 'NSE') {
            if (rvol >= 3.5) score += 6;
            else if (rvol >= 2.5) score += 4;
            else if (rvol >= 2.0) score += 2;
        } else {
            // MCX
            if (emaSpreadPct >= 0.18) score += 5;
            else if (emaSpreadPct >= 0.08) score += 2;
        }

        if (distToPivotPct >= 0.05 && distToPivotPct <= 0.6) score += 3;
        else if (distToPivotPct > 1.2) score -= 2;

        score += Number(sessionBonus) || 0;
        return Math.round(clamp(score, 65, 95));
    }

    // =========================================================================
    // Outcome Evaluator (Strict Immutable One-Way Lock — SL Can NEVER Flip to
    // Target, Target Can NEVER Flip to SL, Once Terminal Result Locks It Stays)
    // =========================================================================
    function isTerminalLockedStatus(status) {
        const s = String(status || 'RUNNING').toUpperCase();
        return s === 'SL HIT' || s === 'SL 1 HIT' || s === 'SL 2 HIT' || s === 'TGT 2 HIT';
    }

    function evaluateSignalOutcomeFromCandles(signal, candles, signalIndex, currentLiveLtp = null) {
        if (!signal) return signal;
        const isBuySide = signal.direction === 'BUY' || signal.isOptionPremium === true;
        const entry = Number(signal.entry);
        const tgt1 = Number(signal.tgt1);
        const tgt2 = Number(signal.tgt2);
        const sl = Number(signal.sl ?? signal.sl1 ?? signal.sl2);

        let status = 'RUNNING';
        let outcomeCandleTime = null;
        let outcomePrice = null;
        let outcomeLabel = 'RUNNING';
        let resultLocked = false;

        const isOpt = Boolean(signal.isOptionPremium);
        const spotEntry = Number(signal.spotEntry || entry);
        const optDelta = isOpt ? (signal.optType === 'PE' ? -0.52 : 0.52) : 1;

        for (let i = signalIndex + 1; i < candles.length; i++) {
            const c = candles[i];
            if (!c) continue;
            let hiVal, loVal;
            if (isOpt) {
                const pHigh = entry + (Number(c.high) - spotEntry) * optDelta;
                const pLow = entry + (Number(c.low) - spotEntry) * optDelta;
                hiVal = Math.max(0.5, Math.max(pHigh, pLow));
                loVal = Math.max(0.5, Math.min(pHigh, pLow));
            } else {
                hiVal = Number(c.high);
                loVal = Number(c.low);
            }

            if (isBuySide) {
                if (status === 'RUNNING') {
                    // Conservative institutional ordering: check SL trigger first; once SL hits, trade is OVER & LOCKED
                    if (Number.isFinite(sl) && loVal <= sl) {
                        status = 'SL HIT';
                        outcomeLabel = 'SL HIT';
                        outcomeCandleTime = c.time;
                        outcomePrice = isOpt ? Number(c.close) : sl;
                        resultLocked = true;
                        break;
                    }
                    if (hiVal >= tgt2) {
                        status = 'TGT 2 HIT';
                        outcomeLabel = 'TGT HIT';
                        outcomeCandleTime = c.time;
                        outcomePrice = isOpt ? Number(c.close) : tgt2;
                        resultLocked = true;
                        break;
                    }
                    if (hiVal >= tgt1) {
                        status = 'TGT 1 HIT';
                        outcomeLabel = 'TGT HIT';
                        outcomeCandleTime = c.time;
                        outcomePrice = isOpt ? Number(c.close) : tgt1;
                    }
                } else if (status === 'TGT 1 HIT') {
                    // Already achieved Target 1: can ONLY upgrade to TGT 2 HIT or stay locked at TGT 1 HIT — NEVER flip to SL!
                    if (hiVal >= tgt2) {
                        status = 'TGT 2 HIT';
                        outcomeLabel = 'TGT HIT';
                        outcomeCandleTime = c.time;
                        outcomePrice = isOpt ? Number(c.close) : tgt2;
                        resultLocked = true;
                        break;
                    }
                    if (loVal <= entry) {
                        // Trailing SL at breakeven after Target 1 — lock profit as TGT 1 HIT
                        resultLocked = true;
                        break;
                    }
                }
            } else {
                if (status === 'RUNNING') {
                    if (Number.isFinite(sl) && hiVal >= sl) {
                        status = 'SL HIT';
                        outcomeLabel = 'SL HIT';
                        outcomeCandleTime = c.time;
                        outcomePrice = sl;
                        resultLocked = true;
                        break;
                    }
                    if (loVal <= tgt2) {
                        status = 'TGT 2 HIT';
                        outcomeLabel = 'TGT HIT';
                        outcomeCandleTime = c.time;
                        outcomePrice = tgt2;
                        resultLocked = true;
                        break;
                    }
                    if (loVal <= tgt1) {
                        status = 'TGT 1 HIT';
                        outcomeLabel = 'TGT HIT';
                        outcomeCandleTime = c.time;
                        outcomePrice = tgt1;
                    }
                } else if (status === 'TGT 1 HIT') {
                    if (loVal <= tgt2) {
                        status = 'TGT 2 HIT';
                        outcomeLabel = 'TGT HIT';
                        outcomeCandleTime = c.time;
                        outcomePrice = tgt2;
                        resultLocked = true;
                        break;
                    }
                    if (hiVal >= entry) {
                        resultLocked = true;
                        break;
                    }
                }
            }
        }

        // Only evaluate current live LTP if the trade is NOT already locked AND a subsequent candle exists after entry!
        const ltp = Number(currentLiveLtp);
        const lastCandle = candles.length ? candles[candles.length - 1] : null;
        if (!resultLocked && lastCandle && Number(lastCandle.time) > Number(signal.candleTime || 0) && Number.isFinite(ltp) && ltp > 0) {
            const nextStatus = evaluateLiveTickStatus({ ...signal, status, resultLocked }, ltp, true);
            if (nextStatus !== status) {
                status = nextStatus;
                outcomeLabel = status.includes('TGT') ? 'TGT HIT' : (status.includes('SL') ? 'SL HIT' : 'RUNNING');
                outcomeCandleTime = outcomeCandleTime || lastCandle.time;
                outcomePrice = outcomePrice || lastCandle.close || signal.spotEntry;
                if (isTerminalLockedStatus(status)) resultLocked = true;
            }
        }

        return {
            ...signal,
            status,
            outcomeLabel,
            outcomeCandleTime,
            outcomePrice,
            resultLocked: resultLocked || isTerminalLockedStatus(status)
        };
    }

    function evaluateLiveTickStatus(signal, liveLtp, isMarketOpen = true) {
        if (!signal) return 'RUNNING';
        const cur = String(signal.status || 'RUNNING').toUpperCase();
        // NEVER change status when market is closed or when result is already permanently locked!
        if (!isMarketOpen || signal.resultLocked === true || isTerminalLockedStatus(cur)) {
            return cur;
        }
        const ltp = Number(liveLtp);
        if (!Number.isFinite(ltp) || ltp <= 0) return cur;

        const isBuySide = signal.direction === 'BUY' || signal.isOptionPremium === true;
        if (cur === 'TGT 1 HIT') {
            // Once Target 1 is achieved, it can ONLY upgrade to TGT 2 HIT — NEVER revert to SL or RUNNING!
            if (isBuySide) {
                if (ltp >= Number(signal.tgt2)) return 'TGT 2 HIT';
            } else {
                if (ltp <= Number(signal.tgt2)) return 'TGT 2 HIT';
            }
            return 'TGT 1 HIT';
        }

        const sl = Number(signal.sl ?? signal.sl1 ?? signal.sl2);
        // Only RUNNING trades can transition to SL or TGT
        if (isBuySide) {
            if (Number.isFinite(sl) && ltp <= sl) return 'SL HIT';
            if (ltp >= Number(signal.tgt2)) return 'TGT 2 HIT';
            if (ltp >= Number(signal.tgt1)) return 'TGT 1 HIT';
        } else {
            if (Number.isFinite(sl) && ltp >= sl) return 'SL HIT';
            if (ltp <= Number(signal.tgt2)) return 'TGT 2 HIT';
            if (ltp <= Number(signal.tgt1)) return 'TGT 1 HIT';
        }
        return 'RUNNING';
    }

    // =========================================================================
    // MODULE 1: MCX INTRADAY (GOLDM & SILVERM — AI MULTI-FACTOR CONFLUENCE)
    // =========================================================================
    function analyzeMcxIntraday(symbolCode, candles, opts = {}) {
        const cleanCode = String(symbolCode || 'GOLDM').toUpperCase().includes('SILVER') ? 'SILVERM' : 'GOLDM';
        const ocData = opts.ocData || null;
        const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
        const optionExpiryIso = resolveCurrentApplicableExpiry('MCX', cleanCode, opts.optionExpiry || '', ocData, nowMs);
        const contractName = opts.contractName || formatMcxExpiryContract(cleanCode, opts.expiry || optionExpiryIso).contractName;
        const decimals = 2;
        const session = getMcxSessionBadge(nowMs);

        const closes = candles.map(c => Number(c.close));
        const vwap = computeSessionVWAP(candles);
        const ema9 = computeEMA(closes, 9);
        const ema21 = computeEMA(closes, 21);
        const ai = computeAiConfluenceMetrics(candles, closes);
        const st = ai.supertrend;
        const atr14 = computeATR(candles, 14);
        const pivots = computeStandardPivotsAndCPR(candles);

        // Silver Mini has higher volatility multiplier calibration than Gold Mini
        const volCalib = cleanCode === 'SILVERM' ? 1.15 : 1.0;

        const signals = [];
        let lastSigIdx = -99;
        const maxIdx = opts.excludeLastBar ? candles.length - 2 : candles.length - 1;
        const lastSpot = Number(candles[candles.length - 1]?.close || 0);

        for (let i = 28; i <= maxIdx; i++) {
            if (i - lastSigIdx < 8) continue;
            const c = candles[i];
            const ist = getIstParts(Number(c.time) * 1000);
            // Session Prime Guard: block pre-MCX noise (< 09:15 IST) & closing illiquidity (>= 22:45 IST)
            if (ist.minutesOfDay < 555 || ist.minutesOfDay >= 1365) continue;

            const cl = Number(c.close);
            const vw = vwap[i];
            const e9 = ema9[i];
            const e21 = ema21[i];
            const e50 = ai.ema50[i];
            const stTrend = st.trend[i];
            const adxVal = ai.adxData.adx[i];
            const prevAdx = ai.adxData.adx[i - 1];
            const pdi = ai.adxData.plusDi[i];
            const mdi = ai.adxData.minusDi[i];
            const chopVal = ai.chop14[i];
            const rsiVal = ai.rsi14[i];
            const macdHist = ai.macd.histogram[i];
            const prevMacdHist = ai.macd.histogram[i - 1];
            const htfDir = ai.htf15Trend[i];
            const bbMid = ai.bb20.mid[i];
            const rv = Number(ai.rvol20[i]) || 1;
            const rawAtr = Number(atr14[i]) || Math.max(10, cl * 0.002);
            const a = rawAtr * volCalib;
            if (!Number.isFinite(vw) || !Number.isFinite(e9) || !Number.isFinite(e21) || !pivots) continue;

            // Core 5m Confluence + EMA ribbon expanding in trade direction
            const prevE9 = ema9[i - 1];
            const prevE21 = ema21[i - 1];
            const gapNow = Math.abs(e9 - e21);
            const gapPrev = (Number.isFinite(prevE9) && Number.isFinite(prevE21)) ? Math.abs(prevE9 - prevE21) : gapNow;
            const emaExpanding = gapNow >= gapPrev * 0.97;
            const isCoreBuy = cl > vw && cl > pivots.P && e9 > e21 && stTrend === 1 && (!Number.isFinite(prevE9) || e9 > prevE9) && emaExpanding;
            const isCoreSell = cl < vw && cl < pivots.P && e9 < e21 && stTrend === -1 && (!Number.isFinite(prevE9) || e9 < prevE9) && emaExpanding;
            if (!isCoreBuy && !isCoreSell) continue;

            // High-Conviction Sure-Call Institutional Filters (Zero Look-Ahead)
            const adxOk = Number.isFinite(adxVal) && adxVal >= 22.5 && (prevAdx === null || adxVal >= prevAdx || adxVal >= 28);
            const chopOk = Number.isFinite(chopVal) && chopVal <= 49.5;
            if (!adxOk || !chopOk) continue;

            // MCX Morning & Midday Low-Volume Chop Guard: block weak morning chop traps & midday range traps
            if (ist.minutesOfDay >= 600 && ist.minutesOfDay <= 945 && (adxVal < 25 || chopVal > 47.5)) continue;

            // Real Volume Spike Confirmation (when candle feed includes exchange volume)
            if (ai.hasRealVolume && rv < 1.25) continue;

            const diBull = Number.isFinite(pdi) && Number.isFinite(mdi) && (pdi - mdi) >= 4.5;
            const diBear = Number.isFinite(pdi) && Number.isFinite(mdi) && (mdi - pdi) >= 4.5;
            const ema50Bull = !Number.isFinite(e50) || cl > e50;
            const ema50Bear = !Number.isFinite(e50) || cl < e50;
            const bbBull = bbMid === null || cl > bbMid;
            const bbBear = bbMid === null || cl < bbMid;
            const rsiBull = !Number.isFinite(rsiVal) || (rsiVal >= 53 && rsiVal <= 86);
            const rsiBear = !Number.isFinite(rsiVal) || (rsiVal >= 14 && rsiVal <= 47);
            const macdBull = !Number.isFinite(macdHist) || (macdHist > 0 && (prevMacdHist === null || macdHist >= prevMacdHist * 0.90));
            const macdBear = !Number.isFinite(macdHist) || (macdHist < 0 && (prevMacdHist === null || macdHist <= prevMacdHist * 0.90));
            const htfBull = htfDir !== -1;
            const htfBear = htfDir !== 1;

            const isStrongBuy = isCoreBuy && diBull && ema50Bull && bbBull && rsiBull && macdBull && htfBull &&
                isAiCandleConvictionValid(c, true, e21, rawAtr, 3.6, 0.38);
            const isStrongSell = isCoreSell && diBear && ema50Bear && bbBear && rsiBear && macdBear && htfBear &&
                isAiCandleConvictionValid(c, false, e21, rawAtr, 3.6, 0.38);
            if (!isStrongBuy && !isStrongSell) continue;

            // Fire on fresh alignment or clean breakout continuation after cooldown
            const prev = candles[i - 1];
            const prevBuy = Number(prev.close) > vwap[i - 1] && Number(prev.close) > pivots.P && ema9[i - 1] > ema21[i - 1] && st.trend[i - 1] === 1;
            const prevSell = Number(prev.close) < vwap[i - 1] && Number(prev.close) < pivots.P && ema9[i - 1] < ema21[i - 1] && st.trend[i - 1] === -1;
            if ((isStrongBuy && prevBuy && lastSigIdx > 0 && (i - lastSigIdx) < 14) ||
                (isStrongSell && prevSell && lastSigIdx > 0 && (i - lastSigIdx) < 14)) continue;

            const dir = isStrongBuy ? 'BUY' : 'SELL';
            const optType = isStrongBuy ? 'CE' : 'PE';
            const optContract = formatUniversalAtmOptionContract('MCX', cleanCode, cl, optType, optionExpiryIso, ocData, nowMs);
            const ocLtp = lookupOptionChainAtmPremium(ocData, optContract.strike, optType);
            const delta = optType === 'PE' ? -0.52 : 0.52;

            // Reconstruct ATM option entry premium from live OC ATM premium or calibrated MCX option model
            const rawEntryPrem = ocLtp
                ? Math.max(25, ocLtp - (lastSpot - cl) * delta)
                : calibrateUniversalAtmPremium('MCX', cleanCode, cl, a);
            const entry = roundEntryPrice010(rawEntryPrem);

            // Calibrated 20-25m Option Buyer Levels (50-100 pts achievable targets, positive R:R, single integer SL)
            const optAtr = Math.max(entry * 0.04, a * 0.45);
            const levels = computeCalibratedOptionLevels({ moduleType: 'MCX', entry, rawOptAtr: optAtr, decimals });
            const sl = levels.sl;
            const sl1 = sl;
            const sl2 = sl;
            const tgt1 = levels.tgt1;
            const tgt2 = levels.tgt2;
            const liveOptLtp = ocLtp
                ? roundTo(ocLtp, decimals)
                : roundTo(Math.max(10, entry + (lastSpot - cl) * delta), decimals);

            const emaSpreadPct = cl > 0 ? (Math.abs(e9 - e21) / cl) * 100 : 0.1;
            const distToPivotPct = pivots.P > 0 ? (Math.abs(cl - pivots.P) / pivots.P) * 100 : 0.2;
            const htfAligned = (isStrongBuy && htfDir === 1) || (isStrongSell && htfDir === -1);
            const possibilityPct = computeAioPossibilityPct({
                moduleType: 'MCX',
                adx: adxVal,
                chop: chopVal,
                htfAligned,
                emaSpreadPct,
                distToPivotPct,
                sessionBonus: session.bonus
            });
            const aiGrade = (adxVal >= 25 && chopVal <= 48 && htfAligned) ? 'A+' : 'A';

            const baseSig = {
                id: `MCX_${cleanCode}_${c.time}_${optType}`,
                module: 'MCX',
                tabId: 'mcx',
                symbolCode: cleanCode,
                scriptName: optContract.contractName,
                actionLabel: optType === 'CE' ? 'BUY CALL (CE)' : 'BUY PUT (PE)',
                direction: dir,
                optType,
                optStrike: optContract.strike,
                expiryToken: optContract.expiryToken,
                isOptionPremium: true,
                candleTime: c.time,
                timestampMs: Number(c.time) * 1000,
                dateStr: ist.dateStr,
                timeStr: ist.timeStr,
                entry,
                spotEntry: roundTo(cl, 2),
                liveLtp: liveOptLtp,
                tgt1,
                tgt2,
                sl,
                sl1,
                sl2,
                pointsTargeted: roundTo(Math.abs(tgt1 - entry), decimals),
                pointsTgt2: roundTo(Math.abs(tgt2 - entry), decimals),
                decimals,
                adxValue: roundTo(adxVal, 1),
                chopValue: roundTo(chopVal, 1),
                rsiValue: Number.isFinite(rsiVal) ? roundTo(rsiVal, 1) : null,
                htf15Trend: htfDir,
                aiGrade,
                possibilityPct
            };

            signals.push(evaluateSignalOutcomeFromCandles(baseSig, candles, i, liveOptLtp));
            lastSigIdx = i;
        }

        const latestIdx = candles.length - 1;
        return {
            module: 'MCX',
            symbolCode: cleanCode,
            contractName,
            expiry: optionExpiryIso,
            session,
            pivots,
            indicators: { vwap, ema9, ema21, ema50: ai.ema50, supertrend: st, atr14, adx: ai.adxData, rsi14: ai.rsi14, chop14: ai.chop14, macd: ai.macd, htf15Trend: ai.htf15Trend },
            latest: latestIdx >= 0 ? {
                close: Number(candles[latestIdx].close),
                vwap: vwap[latestIdx],
                ema9: ema9[latestIdx],
                ema21: ema21[latestIdx],
                ema50: ai.ema50[latestIdx],
                supertrendLine: st.line[latestIdx],
                supertrendTrend: st.trend[latestIdx],
                adx14: ai.adxData.adx[latestIdx],
                rsi14: ai.rsi14[latestIdx],
                chop14: ai.chop14[latestIdx],
                macdHist: ai.macd.histogram[latestIdx],
                htf15Trend: ai.htf15Trend[latestIdx],
                atr14: atr14[latestIdx]
            } : null,
            signals
        };
    }

    // =========================================================================
    // MODULE 2: INDEX INTRADAY CE-PE (SENSEX, NIFTY 50, BANK NIFTY — AI CONFLUENCE)
    // =========================================================================
    function analyzeIndexIntradayCePe(indexCode, candles, opts = {}) {
        const raw = String(indexCode || 'NIFTY').toUpperCase();
        const cleanIdx = raw.includes('SENSEX') ? 'SENSEX' : (raw.includes('BANK') ? 'BANKNIFTY' : 'NIFTY');
        const decimals = 2;
        const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
        const session = getIndexSessionBadge(nowMs, Boolean(opts.isExpiryDay));

        const closes = candles.map(c => Number(c.close));
        const vwap = computeSessionVWAP(candles);
        const ema9 = computeEMA(closes, 9);
        const ema21 = computeEMA(closes, 21);
        const ai = computeAiConfluenceMetrics(candles, closes);
        const adxData = ai.adxData;
        const st = ai.supertrend;
        const atr14 = computeATR(candles, 14);
        const pivots = computeStandardPivotsAndCPR(candles);
        const ocData = opts.ocData || null;
        const activeExpiryIso = resolveCurrentApplicableExpiry('INDEX', cleanIdx, opts.expiry || '', ocData, nowMs);

        // Calibrate ATR multiplier separately for NIFTY vs BANKNIFTY & SENSEX
        const idxAtrMult = cleanIdx === 'NIFTY' ? 0.50 : (cleanIdx === 'BANKNIFTY' ? 0.56 : 0.54);

        const signals = [];
        let lastSigIdx = -99;
        const maxIdx = opts.excludeLastBar ? candles.length - 2 : candles.length - 1;

        for (let i = 28; i <= maxIdx; i++) {
            if (i - lastSigIdx < 8) continue;
            const c = candles[i];
            const ist = getIstParts(Number(c.time) * 1000);
            // Block late EOD theta-decay trap (>= 14:40 IST)
            if (ist.minutesOfDay >= 880) continue;

            const cl = Number(c.close);
            const vw = vwap[i];
            const e9 = ema9[i];
            const e21 = ema21[i];
            const e50 = ai.ema50[i];
            const stTrend = st.trend[i];
            const adxVal = adxData.adx[i];
            const prevAdx = adxData.adx[i - 1];
            const pdi = adxData.plusDi[i];
            const mdi = adxData.minusDi[i];
            const chopVal = ai.chop14[i];
            const rsiVal = ai.rsi14[i];
            const macdHist = ai.macd.histogram[i];
            const prevMacdHist = ai.macd.histogram[i - 1];
            const htfDir = ai.htf15Trend[i];
            const bbMid = ai.bb20.mid[i];
            const rv = Number(ai.rvol20[i]) || 1;
            const idxAtr = Number(atr14[i]) || (cl * 0.0018);

            if (!Number.isFinite(vw) || !Number.isFinite(e9) || !Number.isFinite(e21) || !Number.isFinite(adxVal) || !pivots) continue;

            // High-Conviction Sure-Call Regime: ADX >= 22.5 (rising or >= 28) + CHOP <= 49.5
            const adxValid = adxVal >= 22.5 && (prevAdx === null || adxVal >= prevAdx || adxVal >= 28);
            const chopOk = Number.isFinite(chopVal) && chopVal <= 49.5;
            if (!adxValid || !chopOk) continue;

            // Midday Chop Guard (11:30 - 13:30 IST): allow only clear institutional breakouts (ADX >= 25 & CHOP <= 47.5)
            if (ist.minutesOfDay >= 690 && ist.minutesOfDay <= 810 && (adxVal < 25 || chopVal > 47.5)) continue;

            // Real Volume Confirmation when volume data is provided
            if (ai.hasRealVolume && rv < 1.20) continue;

            const prevE9 = ema9[i - 1];
            const prevE21 = ema21[i - 1];
            const gapNow = Math.abs(e9 - e21);
            const gapPrev = (Number.isFinite(prevE9) && Number.isFinite(prevE21)) ? Math.abs(prevE9 - prevE21) : gapNow;
            const emaExpanding = gapNow >= gapPrev * 0.97;

            const coreCall = cl > pivots.TC && cl > pivots.P && cl > vw && e9 > e21 && stTrend === 1 && (!Number.isFinite(prevE9) || e9 > prevE9) && emaExpanding;
            const corePut = cl < pivots.BC && cl < pivots.P && cl < vw && e9 < e21 && stTrend === -1 && (!Number.isFinite(prevE9) || e9 < prevE9) && emaExpanding;
            if (!coreCall && !corePut) continue;

            const diBull = Number.isFinite(pdi) && Number.isFinite(mdi) && (pdi - mdi) >= 4.5;
            const diBear = Number.isFinite(pdi) && Number.isFinite(mdi) && (mdi - pdi) >= 4.5;
            const ema50Bull = !Number.isFinite(e50) || cl > e50;
            const ema50Bear = !Number.isFinite(e50) || cl < e50;
            const bbBull = bbMid === null || cl > bbMid;
            const bbBear = bbMid === null || cl < bbMid;
            const rsiBull = !Number.isFinite(rsiVal) || (rsiVal >= 53 && rsiVal <= 86);
            const rsiBear = !Number.isFinite(rsiVal) || (rsiVal >= 14 && rsiVal <= 47);
            const macdBull = !Number.isFinite(macdHist) || (macdHist > 0 && (prevMacdHist === null || macdHist >= prevMacdHist * 0.90));
            const macdBear = !Number.isFinite(macdHist) || (macdHist < 0 && (prevMacdHist === null || macdHist <= prevMacdHist * 0.90));
            const htfBull = htfDir !== -1;
            const htfBear = htfDir !== 1;

            const isCall = coreCall && diBull && ema50Bull && bbBull && rsiBull && macdBull && htfBull &&
                isAiCandleConvictionValid(c, true, e21, idxAtr, 3.6, 0.38);
            const isPut = corePut && diBear && ema50Bear && bbBear && rsiBear && macdBear && htfBear &&
                isAiCandleConvictionValid(c, false, e21, idxAtr, 3.6, 0.38);
            if (!isCall && !isPut) continue;

            const optType = isCall ? 'CE' : 'PE';
            const contract = formatAtmOptionContract(cleanIdx, cl, optType, activeExpiryIso, ocData, nowMs);
            const ocLtp = lookupOptionChainAtmPremium(ocData, contract.strike, optType);
            const lastSpot = Number(candles[candles.length - 1].close);

            // Reconstruct exact entry premium from live OC ATM premium or calibrated spot-delta model
            const delta = optType === 'PE' ? -0.52 : 0.52;
            const rawEntryPrem = ocLtp
                ? Math.max(15, ocLtp - (lastSpot - cl) * delta)
                : calibrateOptionPremiumFromSpot(cleanIdx, cl, idxAtr);
            const entry = roundEntryPrice010(rawEntryPrem);

            // Calibrated 20-25m Option Buyer Levels (50-100 pts achievable targets, positive R:R, single integer SL)
            const optAtr = Math.max(entry * 0.05, idxAtr * idxAtrMult);
            const levels = computeCalibratedOptionLevels({ moduleType: 'INDEX', entry, rawOptAtr: optAtr, decimals });
            const sl = levels.sl;
            const sl1 = sl;
            const sl2 = sl;
            const tgt1 = levels.tgt1;
            const tgt2 = levels.tgt2;
            const liveOptLtp = ocLtp
                ? roundTo(ocLtp, decimals)
                : roundTo(Math.max(5, entry + (lastSpot - cl) * delta), decimals);

            const distToPivotPct = pivots.P > 0 ? (Math.abs(cl - pivots.P) / pivots.P) * 100 : 0.2;
            const htfAligned = (isCall && htfDir === 1) || (isPut && htfDir === -1);
            const possibilityPct = computeAioPossibilityPct({
                moduleType: 'INDEX',
                adx: adxVal,
                chop: chopVal,
                htfAligned,
                distToPivotPct,
                cprType: pivots.cprType,
                sessionBonus: session.bonus
            });
            const aiGrade = (adxVal >= 25 && chopVal <= 48 && htfAligned) ? 'A+' : 'A';

            const baseSig = {
                id: `IDX_${cleanIdx}_${c.time}_${optType}`,
                module: 'INDEX',
                tabId: 'index',
                symbolCode: cleanIdx,
                scriptName: contract.contractName,
                actionLabel: optType === 'CE' ? 'BUY CALL (CE)' : 'BUY PUT (PE)',
                direction: optType === 'CE' ? 'BUY' : 'SELL',
                optType,
                optStrike: contract.strike,
                expiryToken: contract.expiryToken,
                isOptionPremium: true,
                candleTime: c.time,
                timestampMs: Number(c.time) * 1000,
                dateStr: ist.dateStr,
                timeStr: ist.timeStr,
                entry,
                spotEntry: roundTo(cl, 2),
                liveLtp: liveOptLtp,
                tgt1,
                tgt2,
                sl,
                sl1,
                sl2,
                pointsTargeted: roundTo(Math.abs(tgt1 - entry), decimals),
                pointsTgt2: roundTo(Math.abs(tgt2 - entry), decimals),
                decimals,
                adxValue: roundTo(adxVal, 1),
                chopValue: roundTo(chopVal, 1),
                rsiValue: Number.isFinite(rsiVal) ? roundTo(rsiVal, 1) : null,
                htf15Trend: htfDir,
                aiGrade,
                cprType: pivots.cprType,
                possibilityPct
            };

            signals.push(evaluateSignalOutcomeFromCandles(baseSig, candles, i, liveOptLtp));
            lastSigIdx = i;
        }

        const latestIdx = candles.length - 1;
        return {
            module: 'INDEX',
            symbolCode: cleanIdx,
            expiry: activeExpiryIso,
            session,
            pivots,
            indicators: { vwap, ema9, ema21, ema50: ai.ema50, supertrend: st, adx: adxData, rsi14: ai.rsi14, chop14: ai.chop14, macd: ai.macd, htf15Trend: ai.htf15Trend, atr14 },
            latest: latestIdx >= 0 ? {
                close: Number(candles[latestIdx].close),
                vwap: vwap[latestIdx],
                ema9: ema9[latestIdx],
                ema21: ema21[latestIdx],
                ema50: ai.ema50[latestIdx],
                supertrendTrend: st.trend[latestIdx],
                adx14: adxData.adx[latestIdx],
                adxRising: latestIdx > 0 && adxData.adx[latestIdx] > adxData.adx[latestIdx - 1],
                rsi14: ai.rsi14[latestIdx],
                chop14: ai.chop14[latestIdx],
                macdHist: ai.macd.histogram[latestIdx],
                htf15Trend: ai.htf15Trend[latestIdx],
                atr14: atr14[latestIdx]
            } : null,
            signals
        };
    }

    // =========================================================================
    // MODULE 3: NSE STOCK INTRADAY (HIGH VOLUME SCREENER — AI MULTI-FACTOR CE/PE)
    // =========================================================================
    function analyzeNseStockIntraday(stockMeta, candles, opts = {}) {
        const sym = String(stockMeta?.symbol || 'TATAMOTORS').toUpperCase().replace(/\.NS$/i, '');
        const scriptName = `${sym} EQ`;
        const decimals = 2;
        const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
        const session = getNseSessionBadge(nowMs);
        const preScreen = evaluateNsePreScreen(stockMeta);
        const ocData = opts.ocData || null;
        const activeExpiryIso = resolveCurrentApplicableExpiry('NSE', sym, opts.expiry || '', ocData, nowMs);

        const closes = candles.map(c => Number(c.close));
        const vwap = computeSessionVWAP(candles);
        const ema9 = computeEMA(closes, 9);
        const ema21 = computeEMA(closes, 21);
        const ai = computeAiConfluenceMetrics(candles, closes);
        const rvol = computeRVOL(candles, 20);
        const atr14 = computeATR(candles, 14);
        const pivots = computeStandardPivotsAndCPR(candles);
        const orb = compute15MinORB(candles);

        const signals = [];
        let lastSigIdx = -99;
        const maxIdx = opts.excludeLastBar ? candles.length - 2 : candles.length - 1;
        const lastSpot = Number(candles[candles.length - 1]?.close || stockMeta?.price || 0);

        if (preScreen.passed) {
            for (let i = 28; i <= maxIdx; i++) {
                if (i - lastSigIdx < 8) continue;
                const c = candles[i];
                const ist = getIstParts(Number(c.time) * 1000);
                // Strictly block trades during 9:15 - 9:30 AM ORB recording window & >= 14:40 IST theta/square-off
                if ((ist.minutesOfDay >= 555 && ist.minutesOfDay < 570) || ist.minutesOfDay >= 880) continue;

                const cl = Number(c.close);
                const vw = vwap[i];
                const e9 = ema9[i];
                const e21 = ema21[i];
                const e50 = ai.ema50[i];
                const stTrend = ai.supertrend.trend[i];
                const adxVal = ai.adxData.adx[i];
                const prevAdx = ai.adxData.adx[i - 1];
                const pdi = ai.adxData.plusDi[i];
                const mdi = ai.adxData.minusDi[i];
                const chopVal = ai.chop14[i];
                const rsiVal = ai.rsi14[i];
                const macdHist = ai.macd.histogram[i];
                const prevMacdHist = ai.macd.histogram[i - 1];
                const htfDir = ai.htf15Trend[i];
                const bbMid = ai.bb20.mid[i];
                const rv = Number(rvol[i]) || 0;
                const stockAtr = Number(atr14[i]) || (cl * 0.005);
                if (!Number.isFinite(vw) || !Number.isFinite(e9) || !Number.isFinite(e21) || !pivots || !orb) continue;
                if (rv < 2.0) continue;

                // AI Trend & Anti-Chop Guard (Sure Call Confluence)
                if (!Number.isFinite(adxVal) || adxVal < 22 || (prevAdx !== null && adxVal < prevAdx && adxVal < 28)) continue;
                if (Number.isFinite(chopVal) && chopVal > 49.5) continue;
                if (ist.minutesOfDay >= 690 && ist.minutesOfDay <= 810 && (adxVal < 25 || (Number.isFinite(chopVal) && chopVal > 47.5))) continue;

                const coreBuy = cl > vw && cl > pivots.P && e9 > e21 && cl > orb.orbHigh && stTrend === 1;
                const coreSell = cl < vw && cl < pivots.P && e9 < e21 && cl < orb.orbLow && stTrend === -1;
                if (!coreBuy && !coreSell) continue;

                const diBull = Number.isFinite(pdi) && Number.isFinite(mdi) && (pdi - mdi) >= 3.5;
                const diBear = Number.isFinite(pdi) && Number.isFinite(mdi) && (mdi - pdi) >= 3.5;
                const ema50Bull = !Number.isFinite(e50) || cl > e50;
                const ema50Bear = !Number.isFinite(e50) || cl < e50;
                const bbBull = bbMid === null || cl > bbMid;
                const bbBear = bbMid === null || cl < bbMid;
                const rsiBull = !Number.isFinite(rsiVal) || (rsiVal >= 53 && rsiVal <= 86);
                const rsiBear = !Number.isFinite(rsiVal) || (rsiVal >= 14 && rsiVal <= 47);
                const macdBull = !Number.isFinite(macdHist) || (macdHist > 0 && (prevMacdHist === null || macdHist >= prevMacdHist * 0.90));
                const macdBear = !Number.isFinite(macdHist) || (macdHist < 0 && (prevMacdHist === null || macdHist <= prevMacdHist * 0.90));
                const htfBull = htfDir !== -1;
                const htfBear = htfDir !== 1;

                const isBuy = coreBuy && diBull && ema50Bull && bbBull && rsiBull && macdBull && htfBull &&
                    isAiCandleConvictionValid(c, true, e21, stockAtr, 3.8, 0.36);
                const isSell = coreSell && diBear && ema50Bear && bbBear && rsiBear && macdBear && htfBear &&
                    isAiCandleConvictionValid(c, false, e21, stockAtr, 3.8, 0.36);
                if (!isBuy && !isSell) continue;

                const dir = isBuy ? 'BUY' : 'SELL';
                const optType = isBuy ? 'CE' : 'PE';
                const optContract = formatUniversalAtmOptionContract('NSE', sym, cl, optType, activeExpiryIso, ocData, nowMs);
                const ocLtp = lookupOptionChainAtmPremium(ocData, optContract.strike, optType);
                const delta = optType === 'PE' ? -0.52 : 0.52;

                const rawEntryPrem = ocLtp
                    ? Math.max(2, ocLtp - (lastSpot - cl) * delta)
                    : calibrateUniversalAtmPremium('NSE', sym, cl, stockAtr);
                const entry = roundEntryPrice010(rawEntryPrem);

                // Calibrated ATM Option Buyer Pricing (single integer SL < Entry < TGT1 < TGT2)
                const optAtr = Math.max(entry * 0.065, stockAtr * 0.52);
                const levels = computeCalibratedOptionLevels({ moduleType: 'NSE', entry, rawOptAtr: optAtr, decimals });
                const sl = levels.sl;
                const sl1 = sl;
                const sl2 = sl;
                const tgt1 = levels.tgt1;
                const tgt2 = levels.tgt2;
                const liveOptLtp = ocLtp
                    ? roundTo(ocLtp, decimals)
                    : roundTo(Math.max(1, entry + (lastSpot - cl) * delta), decimals);

                const distToPivotPct = pivots.P > 0 ? (Math.abs(cl - pivots.P) / pivots.P) * 100 : 0.2;
                const htfAligned = (isBuy && htfDir === 1) || (isSell && htfDir === -1);
                const possibilityPct = computeAioPossibilityPct({
                    moduleType: 'NSE',
                    adx: adxVal,
                    chop: chopVal,
                    htfAligned,
                    rvol: rv,
                    distToPivotPct,
                    sessionBonus: session.bonus
                });
                const aiGrade = (adxVal >= 25 && chopVal <= 48 && rv >= 2.5) ? 'A+' : 'A';

                const baseSig = {
                    id: `NSE_${sym}_${c.time}_${optType}`,
                    module: 'NSE',
                    tabId: 'nse',
                    symbolCode: sym,
                    scriptName: optContract.contractName,
                    actionLabel: optType === 'CE' ? 'BUY CALL (CE)' : 'BUY PUT (PE)',
                    direction: dir,
                    optType,
                    optStrike: optContract.strike,
                    expiryToken: optContract.expiryToken,
                    isOptionPremium: true,
                    candleTime: c.time,
                    timestampMs: Number(c.time) * 1000,
                    dateStr: ist.dateStr,
                    timeStr: ist.timeStr,
                    entry,
                    spotEntry: roundTo(cl, 2),
                    liveLtp: liveOptLtp,
                    tgt1,
                    tgt2,
                    sl,
                    sl1,
                    sl2,
                    pointsTargeted: roundTo(Math.abs(tgt1 - entry), decimals),
                    pointsTgt2: roundTo(Math.abs(tgt2 - entry), decimals),
                    decimals,
                    rvol: rv,
                    adxValue: roundTo(adxVal, 1),
                    chopValue: Number.isFinite(chopVal) ? roundTo(chopVal, 1) : null,
                    rsiValue: Number.isFinite(rsiVal) ? roundTo(rsiVal, 1) : null,
                    htf15Trend: htfDir,
                    aiGrade,
                    possibilityPct
                };

                signals.push(evaluateSignalOutcomeFromCandles(baseSig, candles, i, liveOptLtp));
                lastSigIdx = i;
            }
        }

        const latestIdx = candles.length - 1;
        return {
            module: 'NSE',
            symbolCode: sym,
            scriptName,
            expiry: activeExpiryIso,
            preScreen,
            session,
            pivots,
            orb,
            indicators: { vwap, ema9, ema21, ema50: ai.ema50, supertrend: ai.supertrend, adx: ai.adxData, rsi14: ai.rsi14, chop14: ai.chop14, macd: ai.macd, htf15Trend: ai.htf15Trend, rvol },
            latest: latestIdx >= 0 ? {
                close: Number(candles[latestIdx].close),
                vwap: vwap[latestIdx],
                ema9: ema9[latestIdx],
                ema21: ema21[latestIdx],
                ema50: ai.ema50[latestIdx],
                adx14: ai.adxData.adx[latestIdx],
                rsi14: ai.rsi14[latestIdx],
                chop14: ai.chop14[latestIdx],
                htf15Trend: ai.htf15Trend[latestIdx],
                rvol: rvol[latestIdx]
            } : null,
            signals
        };
    }

    // =========================================================================
    // Tab 4: Master Signal Log Pinning, Sorting, Filtering, Stats & CSV Export
    // =========================================================================
    function computeMasterSignalStats(signals) {
        const list = Array.isArray(signals) ? signals : [];
        let tgt1Count = 0;
        let tgt2Count = 0;
        let slCount = 0;
        let runningCount = 0;
        for (const s of list) {
            const st = String(s?.status || 'RUNNING').toUpperCase();
            if (st === 'TGT 2 HIT') tgt2Count++;
            else if (st.includes('TGT')) tgt1Count++;
            else if (st.includes('SL')) slCount++;
            else runningCount++;
        }
        const tgtCount = tgt1Count + tgt2Count;
        const decidedCount = tgtCount + slCount;
        const winRatePct = decidedCount > 0 ? roundTo((tgtCount / decidedCount) * 100, 1) : 0;
        return {
            total: list.length,
            tgtCount,
            tgt1Count,
            tgt2Count,
            slCount,
            runningCount,
            decidedCount,
            winRatePct
        };
    }

    function toPinnedSet(pinnedIdsSet) {
        if (pinnedIdsSet && typeof pinnedIdsSet.has === 'function') return pinnedIdsSet;
        return new Set(Array.isArray(pinnedIdsSet) ? pinnedIdsSet : []);
    }

    function sortMasterSignalsWithPins(signals, pinnedIdsSet) {
        const pinnedSet = toPinnedSet(pinnedIdsSet);
        const list = Array.isArray(signals) ? [...signals] : [];
        return list.sort((a, b) => {
            const aPin = pinnedSet.has(a.id) ? 1 : 0;
            const bPin = pinnedSet.has(b.id) ? 1 : 0;
            if (aPin !== bPin) return bPin - aPin; // Pinned rows ALWAYS stay strictly at top
            const ta = Number(a.timestampMs || (Number(a.candleTime) ? Number(a.candleTime) * 1000 : 0) || 0);
            const tb = Number(b.timestampMs || (Number(b.candleTime) ? Number(b.candleTime) * 1000 : 0) || 0);
            if (tb !== ta) return tb - ta; // Strict newest-to-oldest by original entry Date & Time
            const la = Number(a.lockedAt || 0);
            const lb = Number(b.lockedAt || 0);
            if (lb !== la) return lb - la;
            return String(b.id || '').localeCompare(String(a.id || ''));
        });
    }

    function filterMasterSignals(signals, filterKey, pinnedIdsSet) {
        const pinnedSet = toPinnedSet(pinnedIdsSet);
        const key = String(filterKey || 'ALL').toUpperCase();
        const sorted = sortMasterSignalsWithPins(signals, pinnedSet);
        if (key === 'PINNED') return sorted.filter(s => pinnedSet.has(s.id));
        if (key === 'MCX') return sorted.filter(s => s.module === 'MCX');
        if (key === 'INDEX') return sorted.filter(s => s.module === 'INDEX');
        if (key === 'NSE') return sorted.filter(s => s.module === 'NSE');
        return sorted;
    }

    function buildMasterSignalsCsv(signals, pinnedIdsSet) {
        const pinnedSet = toPinnedSet(pinnedIdsSet);
        const headers = [
            'Pinned', 'Date', 'Time', 'Script', 'Action', 'Module',
            'Points Targeted', 'Entry', 'Live LTP', 'Target 1', 'Target 2',
            'Stop Loss', 'Result', 'Possibility (%)'
        ];
        const esc = (v) => {
            const s = String(v ?? '');
            return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const rows = sortMasterSignalsWithPins(signals, pinnedSet).map(s => [
            pinnedSet.has(s.id) ? 'YES' : 'NO',
            s.dateStr,
            s.timeStr,
            s.scriptName,
            s.actionLabel,
            s.module,
            s.pointsTargeted,
            roundEntryPrice010(s.entry).toFixed(2),
            s.liveLtp,
            s.tgt1,
            s.tgt2,
            roundStopLossInt(s.sl ?? s.sl1 ?? s.sl2),
            s.status,
            `${s.possibilityPct}%`
        ].map(esc).join(','));
        return [headers.join(','), ...rows].join('\n');
    }

    // Nearest perimeter anchor on Floating Movable Window -> target candle (x, y)
    function computeNearestCardAnchor(cardRect, targetX, targetY) {
        if (!cardRect) return { x: targetX, y: targetY };
        const cx = cardRect.left + cardRect.width / 2;
        const cy = cardRect.top + cardRect.height / 2;
        const candidates = [
            { x: cardRect.left, y: clamp(targetY, cardRect.top + 14, cardRect.bottom - 14) },
            { x: cardRect.right, y: clamp(targetY, cardRect.top + 14, cardRect.bottom - 14) },
            { x: clamp(targetX, cardRect.left + 18, cardRect.right - 18), y: cardRect.top },
            { x: clamp(targetX, cardRect.left + 18, cardRect.right - 18), y: cardRect.bottom }
        ];
        let best = { x: cx, y: cy };
        let bestDist = Infinity;
        for (const p of candidates) {
            const d = Math.hypot(targetX - p.x, targetY - p.y);
            if (d < bestDist) {
                bestDist = d;
                best = p;
            }
        }
        return best;
    }

    const api = {
        formatInrNum,
        roundTo,
        roundEntryPrice010,
        roundStopLossInt,
        formatEntryPrice010,
        formatStopLossInt,
        getIstParts,
        computeEMA,
        computeSessionVWAP,
        computeATR,
        computeSuperTrend,
        computeStandardPivotsAndCPR,
        computeADX,
        computeRVOL,
        compute15MinORB,
        computeRSI,
        computeMACD,
        computeChoppinessIndex,
        computeHTF15mTrend,
        computeBollingerExpansion,
        computeAiConfluenceMetrics,
        isAiCandleConvictionValid,
        computeCalibratedOptionLevels,
        getMcxSessionBadge,
        getIndexSessionBadge,
        getNseSessionBadge,
        isSegmentMarketOpen,
        isExpiryDateActiveIst,
        parseAnyExpiryToIso,
        computeScheduledNearestActiveOptionExpiry,
        resolveCurrentApplicableExpiry,
        isTerminalLockedStatus,
        getStrikeStepForIndex,
        getStrikeStepForInstrument,
        resolveOptionLotSize,
        formatAtmOptionContract,
        formatMcxExpiryContract,
        formatUniversalAtmOptionContract,
        lookupOptionChainAtmPremium,
        computeLiveAtmOptionLtp,
        roundSuggestionPrice,
        formatRoundedPrice,
        computeCandleAtmOptionOhlc,
        calibrateOptionPremiumFromSpot,
        calibrateUniversalAtmPremium,
        evaluateNsePreScreen,
        deriveNseStockMetricsFromCandles,
        computeAioPossibilityPct,
        evaluateSignalOutcomeFromCandles,
        evaluateLiveTickStatus,
        analyzeMcxIntraday,
        analyzeIndexIntradayCePe,
        analyzeNseStockIntraday,
        computeMasterSignalStats,
        sortMasterSignalsWithPins,
        filterMasterSignals,
        buildMasterSignalsCsv,
        computeNearestCardAnchor
    };

    root.RahulAioEngine = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
