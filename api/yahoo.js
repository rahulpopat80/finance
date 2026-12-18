// Vercel Serverless Function: /api/yahoo.js
// Server-side proxy for Yahoo Finance OHLCV candles & sub-second live ticks:
// - 1m, 3m, 5m, 10m, 1d (1 Day), 5d (5 Days), 1w (1 Week), 1mo (1 Month), 1y (1 Year)
// - Plus ?tick=1 fast quote/tail endpoint (200ms micro-cache) & ?symbols=...&tick=1 batch quotes
// - Supports GOLD_INR (MCX ₹/10g), SILVER_INR (MCX ₹/1kg), GC=F ($), SI=F ($), ^NSEI, ^BSESN, ^NSEBANK, & NSE/BSE stocks

import { getLiveMarketSnapshot } from './live-market.js';
import { isPriceScaleConsistent, sanitizeCandleSeriesOutliers, resolveInrMetalScaling } from './chart-guard.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const tickMicroCache = new Map();
const prevCloseMetaCache = new Map();
let nseIndicesCache = { map: null, ts: 0 };
const mcxExpiryCache = {
    GOLD: { expiry: '', ts: 0 },
    GOLDM: { expiry: '', ts: 0 },
    SILVER: { expiry: '', ts: 0 },
    SILVERM: { expiry: '', ts: 0 }
};
const lastKnownMcxInrCache = new Map(); // `${nsSymbol}:${expiry||''}` -> { price, ts }

function toNum(val) {
    if (val === null || val === undefined || val === '') return NaN;
    return parseFloat(String(val).replace(/,/g, '').trim());
}

function normalizeUpstreamSymbol(rawSym) {
    const s = String(rawSym || '').toUpperCase().trim();
    if (s === 'NIFTY' || s === 'NIFTY 50' || s === 'NIFTY50') return '^NSEI';
    if (s === 'SENSEX' || s === 'BSE SENSEX' || s === 'BSESN') return '^BSESN';
    if (s === 'BANKNIFTY' || s === 'BANK NIFTY' || s === 'NIFTY BANK') return '^NSEBANK';
    if (s === 'FINNIFTY' || s === 'FIN NIFTY' || s === 'NIFTY FIN SERVICE') return 'FINNIFTY';
    if (s === 'MIDCPNIFTY' || s === 'MIDCP NIFTY' || s === 'NIFTY MID SELECT') return 'MIDCPNIFTY';
    if (s === 'BANKEX' || s === 'BSE BANKEX') return 'BANKEX';
    if (s === 'GIFTNIFTY' || s === 'GIFT NIFTY' || s === 'GIFT_NIFTY' || s === 'IN;GSX' || s === 'SGXNIFTY') return 'GIFTNIFTY';
    if (s === '^CRSMID' || s === 'NIFTY MIDCAP 100' || s === 'NIFTY MID 100') return 'NIFTY_MIDCAP_100.NS';
    if (s === 'GOLDM_INR' || s === 'GOLDM' || s === 'GOLD MINI' || s === 'GOLD MINI (₹)' || s === 'GOLD MINI /10G' || s === 'MCX GOLD MINI' || s === 'GOLD MINI (RS.)') return 'GOLDM_INR';
    if (s === 'SILVERM_INR' || s === 'SILVERM' || s === 'SILVER MINI' || s === 'SILVER MINI (₹)' || s === 'SILVER MINI /KG' || s === 'MCX SILVER MINI' || s === 'SILVER MINI (RS.)') return 'SILVERM_INR';
    if (s === 'GOLD_INR' || s === 'GOLD INR' || s === 'MCX GOLD' || s === 'GOLD /10G' || s === 'GOLD / 10G' || s === 'GOLD (₹)') return 'GOLD_INR';
    if (s === 'SILVER_INR' || s === 'SILVER INR' || s === 'MCX SILVER' || s === 'SILVER /KG' || s === 'SILVER / 1KG' || s === 'SILVER (₹)') return 'SILVER_INR';
    if (s === 'GOLD' || s === 'GOLD ($)' || s === 'XAU' || s === 'XAUUSD' || s === 'COMEX GOLD') return 'GC=F';
    if (s === 'SILVER' || s === 'SILVER ($)' || s === 'XAG' || s === 'XAGUSD' || s === 'COMEX SILVER') return 'SI=F';
    if (s === 'NASDAQ' || s === 'IXIC') return '^IXIC';
    if (s === 'HANG SENG' || s === 'HANGSENG' || s === 'HSI') return '^HSI';
    if (s === 'USD/INR' || s === 'USDINR' || s === 'USD-INR' || s === '$ - ₹' || s === '$-₹' || s === 'INR=X') return 'INR=X';
    const needsSuffix = !s.includes('.') && !s.includes('=') && !s.includes('^');
    return needsSuffix ? `${s}.NS` : s;
}

function getIstDayAndMin(unixSec) {
    const istSec = unixSec + 19800;
    const dayStartIst = Math.floor(istSec / 86400) * 86400;
    const minOfDay = Math.floor((istSec - dayStartIst) / 60);
    return { dayStartUnix: dayStartIst - 19800, minOfDay };
}

function isIndianMarketSymbol(sym) {
    const s = String(sym || '').toUpperCase();
    return s.endsWith('.NS') || s.endsWith('.BO') || s === '^NSEI' || s === '^BSESN' || s.startsWith('^NSE') || s.startsWith('^CNX');
}

function aggregateCandles(rawCandles, intervalMinutes, anchorMarketOpen = true) {
    if (!intervalMinutes || intervalMinutes <= 1) return rawCandles;
    const bucketSec = intervalMinutes * 60;
    const buckets = new Map();

    for (const c of rawCandles) {
        let bKey;
        if (anchorMarketOpen) {
            const { dayStartUnix } = getIstDayAndMin(c.time);
            const openUnix = dayStartUnix + 555 * 60;
            const offset = Math.max(0, c.time - openUnix);
            bKey = openUnix + Math.floor(offset / bucketSec) * bucketSec;
        } else {
            bKey = Math.floor(c.time / bucketSec) * bucketSec;
        }

        const existing = buckets.get(bKey);
        if (!existing) {
            buckets.set(bKey, {
                time: bKey,
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
                volume: c.volume
            });
        } else {
            existing.high = Math.max(existing.high, c.high);
            existing.low = Math.min(existing.low, c.low);
            existing.close = c.close;
            existing.volume += c.volume;
        }
    }
    return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

function extractCleanCandles(yahooResult, requestedInterval, nsSymbol = '') {
    const ts = yahooResult?.timestamp || [];
    const quote = yahooResult?.indicators?.quote?.[0] || {};
    const opens = quote.open || [];
    const highs = quote.high || [];
    const lows = quote.low || [];
    const closes = quote.close || [];
    const vols = quote.volume || [];
    const indianIntraday = isIndianMarketSymbol(nsSymbol) && requestedInterval !== '1y' && requestedInterval !== '5y';

    const raw = [];
    for (let i = 0; i < ts.length; i++) {
        const t = ts[i];
        const o = Number(opens[i]);
        const h = Number(highs[i]);
        const l = Number(lows[i]);
        const c = Number(closes[i]);
        const v = Number(vols[i] ?? 0);
        if (
            Number.isFinite(t) &&
            Number.isFinite(o) && o > 0 &&
            Number.isFinite(h) && h > 0 &&
            Number.isFinite(l) && l > 0 &&
            Number.isFinite(c) && c > 0
        ) {
            if (indianIntraday) {
                const { minOfDay } = getIstDayAndMin(t);
                if (minOfDay < 555 || minOfDay > 930) continue;
            }
            raw.push({
                time: t,
                open: o,
                high: Math.max(h, o, c),
                low: Math.min(l, o, c),
                close: c,
                volume: Number.isFinite(v) && v >= 0 ? v : 0
            });
        }
    }

    const cleanRaw = sanitizeCandleSeriesOutliers(raw);
    if (requestedInterval === '3m') return aggregateCandles(cleanRaw, 3, indianIntraday);
    if (requestedInterval === '10m') return aggregateCandles(cleanRaw, 10, indianIntraday);
    if (requestedInterval === '4h') return aggregateCandles(cleanRaw, 240, indianIntraday);
    return cleanRaw;
}

function getIstDateKey(unixSec) {
    const istMs = (unixSec + 19800) * 1000;
    const d = new Date(istMs);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function computeVisibleStartTime(candles, tf) {
    if (!candles || candles.length === 0) return null;
    const lastTime = candles[candles.length - 1].time;

    if (tf === '1d') {
        const lastKey = getIstDateKey(lastTime);
        const found = candles.find(c => getIstDateKey(c.time) === lastKey);
        return found ? found.time : null;
    }
    if (tf === '5d' || tf === '1w') {
        const targetDays = tf === '5d' ? 5 : 7;
        const distinctDays = [];
        for (let i = candles.length - 1; i >= 0; i--) {
            const k = getIstDateKey(candles[i].time);
            if (!distinctDays.includes(k)) {
                distinctDays.push(k);
                if (distinctDays.length >= targetDays) {
                    const oldestKey = distinctDays[distinctDays.length - 1];
                    const first = candles.find(c => getIstDateKey(c.time) === oldestKey);
                    return first ? first.time : null;
                }
            }
        }
        return candles[0].time;
    }
    if (tf === '1mo') {
        return lastTime - 30 * 86400;
    }
    if (tf === '1y') {
        return lastTime - 365 * 86400;
    }
    if (tf === '5y') {
        return lastTime - 5 * 365 * 86400;
    }
    return null;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 4500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

async function fetchYahooFromHosts(targetSym, rangeStr, intervalStr, timeoutMs = 4500) {
    const buildYahooUrl = (host) =>
        `https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(targetSym)}?range=${encodeURIComponent(rangeStr)}&interval=${encodeURIComponent(intervalStr)}&includePrePost=false`;

    let response = null;
    try {
        response = await fetchWithTimeout(buildYahooUrl('query1'), {
            headers: {
                'User-Agent': UA,
                'Accept': 'application/json',
                'Accept-Language': 'en-US,en;q=0.9',
                'Referer': 'https://finance.yahoo.com/',
                'Origin': 'https://finance.yahoo.com',
            },
        }, timeoutMs);
    } catch (_) {}

    if (!response || !response.ok) {
        try {
            response = await fetchWithTimeout(buildYahooUrl('query2'), {
                headers: {
                    'User-Agent': UA,
                    'Accept': 'application/json',
                    'Referer': 'https://finance.yahoo.com/',
                },
            }, timeoutMs);
        } catch (_) {}
    }
    return response || { ok: false, status: 503, json: async () => ({}) };
}

async function fetchMcxCommodityPrice(commodity) {
    const todayIso = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
    const cachedEntry = mcxExpiryCache[commodity];
    const cachedExp = cachedEntry?.expiry || '';
    const cachedSym = cachedEntry?.fetchSym || commodity;
    const tryExpiry = async (sym, exp) => {
        try {
            const r = await fetchWithTimeout(
                `https://priceapi.moneycontrol.com/pricefeed/mcx/commodityfutures/${sym}?expiry=${encodeURIComponent(exp)}&_=${Date.now()}`,
                { headers: { 'User-Agent': UA, Accept: 'application/json', 'Cache-Control': 'no-cache', Pragma: 'no-cache' } },
                1800
            );
            if (!r.ok) return null;
            const j = await r.json();
            const price = toNum(j?.data?.lastPrice);
            if (j?.code === '200' && Number.isFinite(price) && price > 0) {
                mcxExpiryCache[commodity] = { expiry: exp, fetchSym: sym, ts: Date.now() };
                const prev = toNum(j.data.prevClose);
                return { price, prevClose: Number.isFinite(prev) && prev > 0 ? prev : price, expiry: exp };
            }
        } catch (_) {}
        return null;
    };

    if (cachedExp && cachedExp >= todayIso && cachedSym === commodity && (Date.now() - (cachedEntry?.ts || 0)) < 21600000) {
        const hit = await tryExpiry(cachedSym, cachedExp);
        if (hit) return { ...hit, contractSymbol: cachedSym };
    }

    const now = new Date();
    const dateSet = new Set();
    for (let mOffset = 0; mOffset <= 6; mOffset++) {
        const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + mOffset, 1));
        const yr = d.getUTCFullYear();
        const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
        for (const day of ['05', '04', '03', '06', '07', '02', '01']) {
            const iso = `${yr}-${mo}-${day}`;
            if (iso >= todayIso) dateSet.add(iso);
        }
        const daysInMonth = new Date(Date.UTC(yr, d.getUTCMonth() + 1, 0)).getUTCDate();
        let foundWeekdays = 0;
        for (let dayNum = daysInMonth; dayNum >= 20 && foundWeekdays < 4; dayNum--) {
            const wd = new Date(Date.UTC(yr, d.getUTCMonth(), dayNum)).getUTCDay();
            if (wd !== 0 && wd !== 6) {
                foundWeekdays++;
                const iso = `${yr}-${mo}-${String(dayNum).padStart(2, '0')}`;
                if (iso >= todayIso) dateSet.add(iso);
            }
        }
    }
    const candidates = Array.from(dateSet).sort();

    // ALWAYS probe standard MCX benchmark (GOLD / SILVER) FIRST before Mini (GOLDM / SILVERM)
    const symPhases = commodity === 'SILVER'
        ? ['SILVER', 'SILVERM']
        : (commodity === 'GOLD' ? ['GOLD', 'GOLDM'] : [commodity]);

    for (const sym of symPhases) {
        for (let i = 0; i < Math.min(candidates.length, 36); i += 12) {
            const resArr = await Promise.allSettled(candidates.slice(i, i + 12).map(exp => tryExpiry(sym, exp)));
            const valid = resArr
                .filter(x => x.status === 'fulfilled' && x.value)
                .map(x => ({ ...x.value, contractSymbol: sym }))
                .sort((a, b) => a.expiry.localeCompare(b.expiry));
            if (valid.length > 0) return valid[0];
        }
    }
    return null;
}

async function fetchYahooPrevCloseMeta(sym) {
    const cached = prevCloseMetaCache.get(sym);
    if (cached && (Date.now() - cached.ts) < 300000) {
        return cached.prevClose;
    }
    try {
        const r = await fetchYahooFromHosts(sym, '2d', '1d', 2200);
        if (!r.ok) return cached ? cached.prevClose : null;
        const j = await r.json();
        const result = j?.chart?.result?.[0];
        const meta = result?.meta || {};
        let prev = Number(meta.previousClose !== undefined ? meta.previousClose : meta.chartPreviousClose);
        const cur = Number(meta.regularMarketPrice);
        if ((!Number.isFinite(prev) || prev <= 0 || (Number.isFinite(cur) && prev === cur)) && Number.isFinite(Number(meta.chartPreviousClose))) {
            prev = Number(meta.chartPreviousClose);
        }
        const closes = result?.indicators?.quote?.[0]?.close || [];
        if ((!Number.isFinite(prev) || prev <= 0) && closes.length >= 2) {
            const pBar = Number(closes[closes.length - 2]);
            if (Number.isFinite(pBar) && pBar > 0) prev = pBar;
        }
        if (Number.isFinite(prev) && prev > 0) {
            prevCloseMetaCache.set(sym, { prevClose: prev, ts: Date.now() });
            return prev;
        }
    } catch (_) {}
    return cached ? cached.prevClose : null;
}

async function fetchTradingViewUsdInr() {
    try {
        const r = await fetchWithTimeout('https://scanner.tradingview.com/forex/scan', {
            method: 'POST',
            headers: { 'User-Agent': UA, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
                symbols: { tickers: ['FX_IDC:USDINR'], query: { types: [] } },
                columns: ['close', 'change', 'change_abs', 'Bid', 'Ask']
            })
        }, 1200);
        if (!r.ok) return null;
        const j = await r.json();
        const row = j?.data?.[0]?.d;
        if (Array.isArray(row) && Number.isFinite(Number(row[0])) && Number(row[0]) > 0) {
            const close = Number(row[0]);
            const bid = Number(row[3]);
            const ask = Number(row[4]);
            const price = (Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask > 0) ? (bid + ask) / 2 : close;
            const chgAbs = Number.isFinite(Number(row[2])) ? Number(row[2]) : 0;
            const prevClose = Number.isFinite(close - chgAbs) && (close - chgAbs) > 0 ? (close - chgAbs) : price;
            return { price, prevClose };
        }
    } catch (_) {}
    return null;
}

async function fetchSwissquoteSpot(instrument) {
    try {
        const r = await fetchWithTimeout(
            `https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/${instrument}`,
            { headers: { 'User-Agent': UA, Accept: 'application/json' } },
            1100
        );
        if (!r.ok) return null;
        const arr = await r.json();
        const p = arr?.[0]?.spreadProfilePrices?.[0];
        const bid = Number(p?.bid);
        const ask = Number(p?.ask);
        if (Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask > 0) {
            return (bid + ask) / 2;
        }
    } catch (_) {}
    return null;
}

function parseMcGraphTimestamp(timeStr) {
    const raw = String(timeStr || '').trim();
    if (!raw) return NaN;
    if (/^\d{1,2}:\d{2}$/.test(raw)) {
        const nowIst = new Date(Date.now() + 19800000);
        const y = nowIst.getUTCFullYear();
        const m = String(nowIst.getUTCMonth() + 1).padStart(2, '0');
        const d = String(nowIst.getUTCDate()).padStart(2, '0');
        const ms = Date.parse(`${y}-${m}-${d}T${raw.padStart(5, '0')}:00+05:30`);
        return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN;
    }
    if (/^\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{1,2}:\d{2}$/.test(raw)) {
        const ms = Date.parse(`${raw} GMT+0530`);
        return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN;
    }
    if (/^\d{1,2}\s+[A-Za-z]{3}\s+\d{4}$/.test(raw)) {
        const ms = Date.parse(`${raw} 09:15 GMT+0530`);
        return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN;
    }
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN;
}

function getGiftTfMinutes(tf) {
    switch (tf) {
        case '1m': return 1;
        case '3m': return 3;
        case '5m': return 5;
        case '10m': return 10;
        case '15m': return 15;
        case '1h': return 60;
        case '4h': return 240;
        case '1d': return 5;
        case '5d': return 15;
        case '1w': return 30;
        case '1mo': return 60;
        default: return 10;
    }
}

async function fetchGiftNiftyDirectTick() {
    try {
        const r = await fetchWithTimeout(
            'https://appfeeds.moneycontrol.com/jsonapi/market/indices&format=json&ind_id=in;gsx',
            { headers: { 'User-Agent': UA, Accept: 'application/json' } },
            2200
        );
        if (!r.ok) return null;
        const j = await r.json();
        const price = toNum(j?.indices?.lastprice);
        if (!Number.isFinite(price) || price <= 0) return null;
        const prev = toNum(j?.indices?.prevclose);
        const epoch = Number(j?.indices?.epoch_time);
        const liveTime = Number.isFinite(epoch) && epoch > 1e8 ? Math.floor(epoch) : Math.floor(Date.now() / 1000);
        return {
            price,
            prevClose: Number.isFinite(prev) && prev > 0 ? prev : price,
            liveTime
        };
    } catch (_) {
        return null;
    }
}

async function fetchGiftNiftyCandles(requestedInterval) {
    const useDaily = requestedInterval === '1y' || requestedInterval === '5y';
    const rangeParam = useDaily ? '1m' : '5d';
    let values = [];

    try {
        const r = await fetchWithTimeout(
            `https://appfeeds.moneycontrol.com/jsonapi/market/graph&format=json&ind_id=in;gsx&range=${rangeParam}&type=area`,
            { headers: { 'User-Agent': UA, Accept: 'application/json' } },
            4500
        );
        if (r.ok) {
            const j = await r.json();
            values = Array.isArray(j?.graph?.values) ? j.graph.values : [];
        }
    } catch (_) {}

    if (values.length === 0 && !useDaily) {
        try {
            const r1 = await fetchWithTimeout(
                'https://appfeeds.moneycontrol.com/jsonapi/market/graph&format=json&ind_id=in;gsx&range=1d&type=area',
                { headers: { 'User-Agent': UA, Accept: 'application/json' } },
                3500
            );
            if (r1.ok) {
                const j1 = await r1.json();
                values = Array.isArray(j1?.graph?.values) ? j1.graph.values : [];
            }
        } catch (_) {}
    }

    const raw = [];
    for (let i = 0; i < values.length; i++) {
        const row = values[i];
        if (!row) continue;
        const t = parseMcGraphTimestamp(row._time);
        if (!Number.isFinite(t) || t <= 0) continue;

        const c = toNum(row._close !== undefined ? row._close : row._value);
        if (!Number.isFinite(c) || c <= 0) continue;

        const o = toNum(row._open);
        const h = toNum(row._high);
        const l = toNum(row._low);
        const v = toNum(row._volume);
        const openVal = Number.isFinite(o) && o > 0 ? o : (raw.length > 0 ? raw[raw.length - 1].close : c);
        const highVal = Number.isFinite(h) && h > 0 ? Math.max(h, openVal, c) : Math.max(openVal, c);
        const lowVal = Number.isFinite(l) && l > 0 ? Math.min(l, openVal, c) : Math.min(openVal, c);

        raw.push({
            time: t,
            open: openVal,
            high: highVal,
            low: lowVal,
            close: c,
            volume: Number.isFinite(v) && v >= 0 ? v : 0
        });
    }

    const sortedRaw = raw.sort((a, b) => a.time - b.time);
    let candles = useDaily ? sortedRaw : aggregateCandles(sortedRaw, getGiftTfMinutes(requestedInterval), false);

    // Synchronize tail with latest GIFT NIFTY live snapshot
    const snap = await getLiveMarketSnapshot().catch(() => null);
    const liveItem = snap?.giftnifty || await fetchGiftNiftyDirectTick().catch(() => null);
    const livePrice = Number(liveItem?.price);
    const liveTime = Number(liveItem?.epoch || liveItem?.liveTime) || Math.floor(Date.now() / 1000);

    if (Number.isFinite(livePrice) && livePrice > 0) {
        if (candles.length === 0) {
            candles = [{
                time: liveTime,
                open: livePrice,
                high: livePrice,
                low: livePrice,
                close: livePrice,
                volume: 0
            }];
        } else {
            const bucketSec = useDaily ? 86400 : getGiftTfMinutes(requestedInterval) * 60;
            const last = candles[candles.length - 1];
            if (liveTime < last.time + bucketSec) {
                last.high = Math.max(last.high, livePrice);
                last.low = Math.min(last.low, livePrice);
                last.close = livePrice;
            } else {
                const targetBucket = Math.floor(liveTime / bucketSec) * bucketSec;
                candles.push({
                    time: targetBucket,
                    open: last.close,
                    high: Math.max(last.close, livePrice),
                    low: Math.min(last.close, livePrice),
                    close: livePrice,
                    volume: 0
                });
            }
        }
    }

    const resolvedLivePrice = Number.isFinite(livePrice) && livePrice > 0 ? livePrice : (candles.length ? candles[candles.length - 1].close : null);
    const resolvedPrevClose = Number(liveItem?.prevClose) > 0
        ? Number(liveItem.prevClose)
        : (candles.length > 1 ? candles[candles.length - 2].close : resolvedLivePrice);

    return {
        candles,
        interval: requestedInterval,
        resolvedSymbol: 'GIFTNIFTY',
        companyName: 'GIFT NIFTY (NSEIX)',
        visibleStartTime: computeVisibleStartTime(candles, requestedInterval),
        livePrice: resolvedLivePrice,
        prevClose: resolvedPrevClose,
        liveTime,
        chart: {
            result: [{
                meta: {
                    symbol: 'GIFTNIFTY',
                    longName: 'GIFT NIFTY (NSEIX)',
                    shortName: 'GIFT NIFTY',
                    regularMarketPrice: resolvedLivePrice,
                    previousClose: resolvedPrevClose,
                    chartPreviousClose: resolvedPrevClose,
                    regularMarketTime: liveTime
                },
                timestamp: candles.map(c => c.time),
                indicators: {
                    quote: [{
                        open: candles.map(c => c.open),
                        high: candles.map(c => c.high),
                        low: candles.map(c => c.low),
                        close: candles.map(c => c.close),
                        volume: candles.map(c => c.volume)
                    }]
                }
            }]
        }
    };
}

function buildTickResponse(nsSymbol, companyName, livePrice, prevClose, liveTime, liveVolume, latestBar, recentBars = []) {
    return {
        tick: true,
        resolvedSymbol: nsSymbol,
        companyName,
        livePrice,
        prevClose,
        liveTime,
        liveVolume,
        latestBar,
        recentBars,
        chart: {
            result: [{
                meta: {
                    symbol: nsSymbol,
                    longName: companyName,
                    regularMarketPrice: livePrice,
                    previousClose: prevClose || livePrice,
                    regularMarketTime: liveTime,
                    regularMarketVolume: liveVolume || 0
                }
            }]
        }
    };
}

function pickMcxSnapContract(snapMetal, requestedExpiry) {
    if (!snapMetal) return null;
    const reqExp = String(requestedExpiry || '').trim();
    if (reqExp && Array.isArray(snapMetal.contracts) && snapMetal.contracts.length > 0) {
        const matched = snapMetal.contracts.find(c => String(c.expiry || c.id) === reqExp);
        if (matched && Number.isFinite(Number(matched.price)) && Number(matched.price) > 0) {
            return { ...snapMetal, ...matched };
        }
    }
    return snapMetal;
}

async function fetchFastTickForSymbol(nsSymbol, requestedExpiry = '') {
    const expClean = String(requestedExpiry || '').trim();
    const tickCacheKey = expClean ? `${nsSymbol}:${expClean}` : nsSymbol;
    const cachedTick = tickMicroCache.get(tickCacheKey);
    if (cachedTick && (Date.now() - cachedTick.ts) < 150) {
        return cachedTick.payload;
    }

    // 1. MCX / Spot Parity Gold, Gold Mini, Silver & Silver Mini INR fast path (synchronized 2x/s with live-market engine)
    if (nsSymbol === 'GOLD_INR' || nsSymbol === 'SILVER_INR' || nsSymbol === 'GOLDM_INR' || nsSymbol === 'SILVERM_INR') {
        const isGold = nsSymbol === 'GOLD_INR' || nsSymbol === 'GOLDM_INR';
        const isMini = nsSymbol === 'GOLDM_INR' || nsSymbol === 'SILVERM_INR';
        const mcxKey = isGold ? (isMini ? 'GOLDM' : 'GOLD') : (isMini ? 'SILVERM' : 'SILVER');
        const snapField = isGold ? (isMini ? 'goldMini' : 'gold') : (isMini ? 'silverMini' : 'silver');
        const titleRoot = isGold ? (isMini ? 'GOLD MINI MCX' : 'GOLD MCX') : (isMini ? 'SILVER MINI MCX' : 'SILVER MCX');
        const unitLabel = isGold ? '/ 10g (INR ₹)' : '/ 1kg (INR ₹)';
        const snap = await getLiveMarketSnapshot().catch(() => null);
        const item = pickMcxSnapContract(snap?.[snapField], expClean);
        if (item && Number.isFinite(Number(item.price)) && Number(item.price) > 0) {
            const nowSec = Math.floor(Date.now() / 1000);
            const expTag = item.expiry ? ` ${item.expiry}` : '';
            const payload = buildTickResponse(
                nsSymbol,
                `${titleRoot}${expTag} ${unitLabel}`,
                Number(item.price),
                Number(item.prevClose) || Number(item.price),
                nowSec,
                0,
                { time: nowSec, open: Number(item.price), high: Number(item.price), low: Number(item.price), close: Number(item.price), volume: 0 }
            );
            payload.marketState = item.marketState || null;
            payload.source = item.source || null;
            payload.expiry = item.expiry || null;
            payload.contractSymbol = item.contractSymbol || mcxKey;
            tickMicroCache.set(tickCacheKey, { ts: Date.now(), payload });
            return payload;
        }
        const mcx = await fetchMcxCommodityPrice(mcxKey).catch(() => null);
        if (mcx && mcx.price > 0) {
            const nowSec = Math.floor(Date.now() / 1000);
            const expTag = mcx.expiry ? ` ${mcx.expiry}` : '';
            const payload = buildTickResponse(
                nsSymbol,
                `${titleRoot}${expTag} ${unitLabel}`,
                mcx.price,
                mcx.prevClose,
                nowSec,
                0,
                { time: nowSec, open: mcx.price, high: mcx.price, low: mcx.price, close: mcx.price, volume: 0 }
            );
            payload.expiry = mcx.expiry || null;
            payload.contractSymbol = mcx.contractSymbol || mcxKey;
            tickMicroCache.set(tickCacheKey, { ts: Date.now(), payload });
            return payload;
        }
    }

    // 1b. USD/INR Live Interbank FX fast path
    if (nsSymbol === 'INR=X') {
        const fx = await fetchTradingViewUsdInr().catch(() => null);
        if (fx && fx.price > 0) {
            const nowSec = Math.floor(Date.now() / 1000);
            const payload = buildTickResponse(
                nsSymbol,
                'USD / INR ($ - ₹)',
                fx.price,
                fx.prevClose,
                nowSec,
                0,
                { time: nowSec, open: fx.price, high: fx.price, low: fx.price, close: fx.price, volume: 0 }
            );
            tickMicroCache.set(nsSymbol, { ts: Date.now(), payload });
            return payload;
        }
    }

    // 2. COMEX Gold & Silver USD fast path synchronized with live-market snapshot (GC=F / SI=F)
    if (nsSymbol === 'GC=F' || nsSymbol === 'SI=F') {
        const isGold = nsSymbol === 'GC=F';
        const snap = await getLiveMarketSnapshot().catch(() => null);
        const item = isGold ? (snap?.goldUsd || snap?.gold?.usd) : (snap?.silverUsd || snap?.silver?.usd);
        if (item && Number.isFinite(Number(item.price)) && Number(item.price) > 0) {
            const p = Number(item.price);
            const prev = Number(item.prevClose) || p;
            const nowSec = Math.floor(Date.now() / 1000);
            const payload = buildTickResponse(
                nsSymbol,
                isGold ? 'GOLD ($ USD COMEX)' : 'SILVER ($ USD COMEX)',
                p,
                prev,
                nowSec,
                0,
                { time: nowSec, open: p, high: p, low: p, close: p, volume: 0 }
            );
            payload.marketState = item.marketState || null;
            payload.source = item.source || null;
            tickMicroCache.set(nsSymbol, { ts: Date.now(), payload });
            return payload;
        }
        const inst = isGold ? 'XAU/USD' : 'XAG/USD';
        const [spotPrice, metaPrev] = await Promise.all([
            fetchSwissquoteSpot(inst),
            fetchYahooPrevCloseMeta(nsSymbol)
        ]);
        if (spotPrice && spotPrice > 0) {
            const prevCached = (cachedTick?.payload?.prevClose && cachedTick.payload.prevClose !== cachedTick.payload.livePrice)
                ? cachedTick.payload.prevClose
                : null;
            const prevClose = metaPrev || prevCached || spotPrice;
            const nowSec = Math.floor(Date.now() / 1000);
            const payload = buildTickResponse(
                nsSymbol,
                isGold ? 'GOLD ($ USD)' : 'SILVER ($ USD)',
                spotPrice,
                prevClose,
                nowSec,
                0,
                { time: nowSec, open: spotPrice, high: spotPrice, low: spotPrice, close: spotPrice, volume: 0 }
            );
            tickMicroCache.set(nsSymbol, { ts: Date.now(), payload });
            return payload;
        }
    }

    // 2B. GIFT NIFTY, NASDAQ & HANG SENG fast live tick path (synchronized with live-market engine)
    if (nsSymbol === 'GIFTNIFTY' || nsSymbol === '^IXIC' || nsSymbol === '^HSI') {
        const snap = await getLiveMarketSnapshot().catch(() => null);
        const item = nsSymbol === 'GIFTNIFTY'
            ? snap?.giftnifty
            : (nsSymbol === '^IXIC' ? snap?.nasdaq : snap?.hangseng);
        const label = nsSymbol === 'GIFTNIFTY'
            ? 'GIFT NIFTY (NSEIX)'
            : (nsSymbol === '^IXIC' ? 'NASDAQ Composite' : 'HANG SENG Index');
        if (item && Number.isFinite(Number(item.price)) && Number(item.price) > 0) {
            const p = Number(item.price);
            const prev = Number(item.prevClose) || p;
            const nowSec = Number(item.epoch) || Math.floor(Date.now() / 1000);
            const payload = buildTickResponse(
                nsSymbol,
                label,
                p,
                prev,
                nowSec,
                0,
                { time: nowSec, open: p, high: p, low: p, close: p, volume: 0 }
            );
            payload.marketState = item.marketState || null;
            payload.source = item.source || null;
            tickMicroCache.set(nsSymbol, { ts: Date.now(), payload });
            return payload;
        }
        if (nsSymbol === 'GIFTNIFTY') {
            const direct = await fetchGiftNiftyDirectTick().catch(() => null);
            if (direct && direct.price > 0) {
                const payload = buildTickResponse(
                    nsSymbol,
                    label,
                    direct.price,
                    direct.prevClose,
                    direct.liveTime,
                    0,
                    { time: direct.liveTime, open: direct.price, high: direct.price, low: direct.price, close: direct.price, volume: 0 }
                );
                tickMicroCache.set(nsSymbol, { ts: Date.now(), payload });
                return payload;
            }
            const err = new Error('GIFT NIFTY live feed temporarily unavailable');
            err.statusCode = 503;
            throw err;
        }
    }

    // 3. Groww live indices fast path (with live-market fallback)
    const growwMap = {
        '^NSEI': { ex: 'NSE', seg: 'CASH', sym: 'NIFTY', name: 'NIFTY 50', snapKey: 'nifty' },
        '^BSESN': { ex: 'BSE', seg: 'CASH', sym: '1', name: 'SENSEX', snapKey: 'sensex' },
        '^NSEBANK': { ex: 'NSE', seg: 'CASH', sym: 'BANKNIFTY', name: 'BANK NIFTY', snapKey: 'banknifty' },
        '^CNX100': { ex: 'NSE', seg: 'CASH', sym: 'NIFTY100', name: 'NIFTY 100', snapKey: null },
        'FINNIFTY': { ex: 'NSE', seg: 'CASH', sym: 'FINNIFTY', name: 'FIN NIFTY', snapKey: null },
        'MIDCPNIFTY': { ex: 'NSE', seg: 'CASH', sym: 'MIDCPNIFTY', name: 'MIDCAP NIFTY', snapKey: null },
        'BANKEX': { ex: 'BSE', seg: 'CASH', sym: '14', name: 'BSE BANKEX', snapKey: null }
    };
    const growwCfg = growwMap[nsSymbol];
    if (growwCfg) {
        try {
            const gRes = await fetchWithTimeout(
                `https://groww.in/v1/api/stocks_data/v1/tr_live_indices/exchange/${growwCfg.ex}/segment/${growwCfg.seg}/${encodeURIComponent(growwCfg.sym)}/latest`,
                { headers: { 'User-Agent': UA, Accept: 'application/json' } },
                1400
            );
            if (gRes.ok) {
                const gd = await gRes.json();
                const gp = Number(gd.value ?? gd.indexIndicativePrice);
                if (Number.isFinite(gp) && gp > 0) {
                    const gPrev = Number(gd.close);
                    const gTs = gd.tsInMillis ? Math.floor(Number(gd.tsInMillis) > 1e12 ? Number(gd.tsInMillis) / 1000 : Number(gd.tsInMillis)) : Math.floor(Date.now() / 1000);
                    const fastPayload = buildTickResponse(
                        nsSymbol,
                        growwCfg.name,
                        gp,
                        Number.isFinite(gPrev) && gPrev > 0 ? gPrev : null,
                        gTs,
                        0,
                        { time: gTs, open: gp, high: gp, low: gp, close: gp, volume: 0 }
                    );
                    tickMicroCache.set(nsSymbol, { ts: Date.now(), payload: fastPayload });
                    return fastPayload;
                }
            }
        } catch (_) {}
        if (growwCfg.snapKey) {
            const snap = await getLiveMarketSnapshot().catch(() => null);
            const item = snap?.[growwCfg.snapKey];
            if (item && Number.isFinite(Number(item.price)) && Number(item.price) > 0) {
                const p = Number(item.price);
                const nowSec = Math.floor(Date.now() / 1000);
                const fastPayload = buildTickResponse(
                    nsSymbol,
                    growwCfg.name,
                    p,
                    Number(item.prevClose) || p,
                    nowSec,
                    0,
                    { time: nowSec, open: p, high: p, low: p, close: p, volume: 0 }
                );
                tickMicroCache.set(nsSymbol, { ts: Date.now(), payload: fastPayload });
                return fastPayload;
            }
        }
    }

    // 3b. Official NSE allIndices live fast path for Midcap 100 & Smallcap 100
    if (nsSymbol === 'NIFTY_MIDCAP_100.NS' || nsSymbol === '^CNXSC') {
        try {
            const now = Date.now();
            if (!nseIndicesCache.map || (now - nseIndicesCache.ts) > 1500) {
                const nRes = await fetchWithTimeout('https://www.nseindia.com/api/allIndices', {
                    headers: { 'User-Agent': UA, Accept: 'application/json', Referer: 'https://www.nseindia.com/market-data/live-market-indices' }
                }, 1600);
                if (nRes.ok) {
                    const nj = await nRes.json();
                    const m = new Map();
                    for (const row of (nj?.data || [])) {
                        if (row?.index) m.set(String(row.index).toUpperCase(), row);
                    }
                    if (m.size > 0) nseIndicesCache = { map: m, ts: now };
                }
            }
            const targetKey = nsSymbol === 'NIFTY_MIDCAP_100.NS' ? 'NIFTY MIDCAP 100' : 'NIFTY SMALLCAP 100';
            const row = nseIndicesCache.map?.get(targetKey);
            const p = Number(row?.last);
            const prev = Number(row?.previousClose);
            if (Number.isFinite(p) && p > 0) {
                const nowSec = Math.floor(Date.now() / 1000);
                const fastPayload = buildTickResponse(
                    nsSymbol,
                    targetKey,
                    p,
                    Number.isFinite(prev) && prev > 0 ? prev : p,
                    nowSec,
                    0,
                    { time: nowSec, open: p, high: p, low: p, close: p, volume: 0 }
                );
                tickMicroCache.set(nsSymbol, { ts: Date.now(), payload: fastPayload });
                return fastPayload;
            }
        } catch (_) {}
    }

    // 4. Groww live NSE/BSE cash equity fast path (RELIANCE.NS, 500325.BO, etc.)
    if (nsSymbol.endsWith('.NS') || nsSymbol.endsWith('.BO')) {
        const isBse = nsSymbol.endsWith('.BO');
        const ex = isBse ? 'BSE' : 'NSE';
        const baseSym = nsSymbol.replace(/\.(NS|BO)$/i, '');
        try {
            const geRes = await fetchWithTimeout(
                `https://groww.in/v1/api/stocks_data/v1/accord_points/exchange/${ex}/segment/CASH/latest_prices_ohlc/${encodeURIComponent(baseSym)}`,
                { headers: { 'User-Agent': UA, Accept: 'application/json' } },
                1200
            );
            if (geRes.ok) {
                const ge = await geRes.json();
                const gp = Number(ge.ltp || ge.indicativePrice || ge.close);
                if (Number.isFinite(gp) && gp > 0) {
                    const gPrev = Number(ge.close);
                    const gVol = Number(ge.volume || 0);
                    const gTs = Number(ge.lastTradeTime) || Math.floor(Date.now() / 1000);
                    const eqPayload = buildTickResponse(
                        nsSymbol,
                        baseSym,
                        gp,
                        Number.isFinite(gPrev) && gPrev > 0 ? gPrev : gp,
                        gTs,
                        Number.isFinite(gVol) ? gVol : 0,
                        { time: gTs, open: gp, high: gp, low: gp, close: gp, volume: 0, isDailySummary: true }
                    );
                    eqPayload.dayOpen = Number(ge.open) || gp;
                    eqPayload.dayHigh = Number(ge.high) || gp;
                    eqPayload.dayLow = Number(ge.low) || gp;
                    tickMicroCache.set(nsSymbol, { ts: Date.now(), payload: eqPayload });
                    return eqPayload;
                }
            }
        } catch (_) {}
    }

    // 5. Yahoo Finance 1m fallback (with 5d/1d daily retry on 404/422)
    const upstreamTarget = (nsSymbol === 'GOLD_INR' || nsSymbol === 'GOLDM_INR')
        ? 'GC=F'
        : ((nsSymbol === 'SILVER_INR' || nsSymbol === 'SILVERM_INR') ? 'SI=F' : nsSymbol);
    let response = await fetchYahooFromHosts(upstreamTarget, '2d', '1m', 2800);
    if (!response.ok && (response.status === 404 || response.status === 422)) {
        response = await fetchYahooFromHosts(upstreamTarget, '5d', '1d', 2800);
    }
    if (!response.ok) {
        const err = new Error(`Yahoo tick HTTP ${response.status}`);
        err.statusCode = response.status;
        throw err;
    }
    const data = await response.json();
    const firstResult = data?.chart?.result?.[0];
    const meta = firstResult?.meta || {};
    const cleanBars = firstResult ? extractCleanCandles(firstResult, '1m', upstreamTarget) : [];
    const livePrice = Number(meta.regularMarketPrice);
    let prevClose = Number(meta.previousClose !== undefined ? meta.previousClose : meta.chartPreviousClose);
    if (nsSymbol === 'INR=X' && (!Number.isFinite(prevClose) || prevClose === livePrice) && Number.isFinite(Number(meta.chartPreviousClose))) {
        prevClose = Number(meta.chartPreviousClose);
    }
    const liveTime = Number(meta.regularMarketTime) || (cleanBars.length > 0 ? cleanBars[cleanBars.length - 1].time : Math.floor(Date.now() / 1000));
    const liveVolume = Number(meta.regularMarketVolume || 0);
    const finalPrice = Number.isFinite(livePrice) && livePrice > 0 ? livePrice : (cleanBars.length > 0 ? cleanBars[cleanBars.length - 1].close : null);

    const tickPayload = buildTickResponse(
        nsSymbol,
        String(meta.longName || meta.shortName || '').trim(),
        finalPrice,
        Number.isFinite(prevClose) && prevClose > 0 ? prevClose : null,
        liveTime,
        liveVolume,
        cleanBars.length > 0 ? cleanBars[cleanBars.length - 1] : null,
        cleanBars.slice(-15)
    );
    tickMicroCache.set(nsSymbol, { ts: Date.now(), payload: tickPayload });
    return tickPayload;
}

export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Cache-Control', 'no-store, max-age=0');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    const { symbol, symbols, interval: rawInterval, range: rawRange, tick, expiry: rawExpiry } = req.query;
    const requestedExpiry = rawExpiry ? String(rawExpiry).trim() : '';

    // Batch multi-symbol fast tick mode (?symbols=RELIANCE.NS,TCS.NS,...&tick=1)
    if (symbols && tick === '1') {
        const list = String(symbols)
            .split(',')
            .map(s => s.trim())
            .filter(Boolean)
            .slice(0, 30);

        const quotes = {};
        await Promise.allSettled(list.map(async (raw) => {
            const ns = normalizeUpstreamSymbol(raw);
            try {
                const q = await fetchFastTickForSymbol(ns, requestedExpiry);
                quotes[raw.toUpperCase()] = q;
                quotes[ns] = q;
            } catch (_) {}
        }));
        return res.status(200).json({ tick: true, quotes });
    }

    if (!symbol) {
        return res.status(400).json({ error: 'Missing symbol parameter' });
    }

    const nsSymbol = normalizeUpstreamSymbol(symbol);
    const validTimeframes = ['1m', '3m', '5m', '10m', '15m', '1h', '4h', '1d', '5d', '1w', '1mo', '1y', '5y'];
    const requestedInterval = validTimeframes.includes(String(rawInterval || '').toLowerCase())
        ? String(rawInterval).toLowerCase()
        : '5m';

    try {
        if (tick === '1') {
            const tickPayload = await fetchFastTickForSymbol(nsSymbol, requestedExpiry);
            return res.status(200).json(tickPayload);
        }

        if (nsSymbol === 'GIFTNIFTY') {
            const giftData = await fetchGiftNiftyCandles(requestedInterval);
            if (!giftData.candles || giftData.candles.length === 0) {
                return res.status(503).json({ error: 'GIFT NIFTY candlestick feed temporarily unavailable' });
            }
            return res.status(200).json(giftData);
        }

        // Full timeframe chart mode
        let upstreamInterval = requestedInterval;
        let defaultRange = '5d';

        switch (requestedInterval) {
            case '1m': upstreamInterval = '1m'; defaultRange = '2d'; break;
            case '3m': upstreamInterval = '1m'; defaultRange = '2d'; break;
            case '5m': upstreamInterval = '5m'; defaultRange = '5d'; break;
            case '10m': upstreamInterval = '1m'; defaultRange = '5d'; break;
            case '15m': upstreamInterval = '15m'; defaultRange = '5d'; break;
            case '1h': upstreamInterval = '1h'; defaultRange = '1mo'; break;
            case '4h': upstreamInterval = '1h'; defaultRange = '3mo'; break;
            case '1d': upstreamInterval = '5m'; defaultRange = '5d'; break;
            case '5d': upstreamInterval = '15m'; defaultRange = '1mo'; break;
            case '1w': upstreamInterval = '30m'; defaultRange = '1mo'; break;
            case '1mo': upstreamInterval = '1h'; defaultRange = '3mo'; break;
            case '1y': upstreamInterval = '1d'; defaultRange = '2y'; break;
            case '5y': upstreamInterval = '1wk'; defaultRange = '5y'; break;
            default: upstreamInterval = '5m'; defaultRange = '5d';
        }

        const isInrMetal = nsSymbol === 'GOLD_INR' || nsSymbol === 'SILVER_INR' || nsSymbol === 'GOLDM_INR' || nsSymbol === 'SILVERM_INR';
        const isGoldMetal = nsSymbol === 'GOLD_INR' || nsSymbol === 'GOLDM_INR';
        const isMiniMetal = nsSymbol === 'GOLDM_INR' || nsSymbol === 'SILVERM_INR';
        const mcxSymbolCode = isGoldMetal ? (isMiniMetal ? 'GOLDM' : 'GOLD') : (isMiniMetal ? 'SILVERM' : 'SILVER');
        const snapMetalKey = isGoldMetal ? (isMiniMetal ? 'goldMini' : 'gold') : (isMiniMetal ? 'silverMini' : 'silver');
        const upstreamTarget = isGoldMetal ? 'GC=F' : (isInrMetal ? 'SI=F' : nsSymbol);
        const upstreamRange = rawRange ? String(rawRange).trim() : defaultRange;

        const [response, mcxRes, liveFxRes, liveSnapRes, fastTickRes] = await Promise.all([
            fetchYahooFromHosts(upstreamTarget, upstreamRange, upstreamInterval, 6000),
            isInrMetal ? fetchMcxCommodityPrice(mcxSymbolCode).catch(() => null) : Promise.resolve(null),
            isInrMetal ? fetchTradingViewUsdInr().catch(() => null) : Promise.resolve(null),
            isInrMetal ? getLiveMarketSnapshot().catch(() => null) : Promise.resolve(null),
            !isInrMetal ? fetchFastTickForSymbol(nsSymbol).catch(() => null) : Promise.resolve(null)
        ]);

        if (!response.ok) {
            return res.status(response.status).json({ error: `Yahoo Finance returned HTTP ${response.status}` });
        }

        const data = await response.json();
        const firstResult = data?.chart?.result?.[0];
        if (firstResult) {
            let candles = extractCleanCandles(firstResult, requestedInterval, upstreamTarget);
            const meta = firstResult.meta || {};
            let livePrice = Number.isFinite(Number(fastTickRes?.livePrice)) && Number(fastTickRes.livePrice) > 0
                ? Number(fastTickRes.livePrice)
                : (Number.isFinite(Number(meta.regularMarketPrice))
                    ? Number(meta.regularMarketPrice)
                    : (candles.length > 0 ? candles[candles.length - 1].close : null));

            if (!isInrMetal && Number.isFinite(livePrice) && livePrice > 0 && candles.length > 0) {
                const lastC = candles[candles.length - 1];
                if (isPriceScaleConsistent(livePrice, lastC.close, 0.5, 2.0)) {
                    lastC.close = livePrice;
                    lastC.high = Math.max(lastC.high, livePrice);
                    lastC.low = Math.min(lastC.low, livePrice);
                } else {
                    livePrice = lastC.close;
                }
            }

            let resolvedInrPrevClose = null;
            let resolvedMcxExpiry = null;
            let resolvedMcxContract = null;
            if (isInrMetal && candles.length > 0) {
                const snapItem = pickMcxSnapContract(liveSnapRes?.[snapMetalKey], requestedExpiry);
                const snapUsd = isGoldMetal
                    ? (liveSnapRes?.goldUsd || liveSnapRes?.gold?.usd)
                    : (liveSnapRes?.silverUsd || liveSnapRes?.silver?.usd);
                // Anchor scaleFactor to the ACTUAL last historical COMEX candle close so scaling aligns
                // seamlessly with the live MCX price and NEVER stamps an artificial gap/wick on the last bar!
                const lastBarClose = Number(candles[candles.length - 1]?.close);
                const comexRef = (Number.isFinite(lastBarClose) && lastBarClose > 0)
                    ? lastBarClose
                    : ((Number.isFinite(Number(livePrice)) && Number(livePrice) > 0)
                        ? Number(livePrice)
                        : Number(snapUsd?.price));
                const metaPrevRaw = Number(meta.previousClose !== undefined ? meta.previousClose : meta.chartPreviousClose);

                const mcxAnchorKey = `${nsSymbol}:${requestedExpiry || ''}`;
                const cachedAnchor = lastKnownMcxInrCache.get(mcxAnchorKey);
                const validCachedInr = (cachedAnchor && (Date.now() - cachedAnchor.ts) < 900000)
                    ? cachedAnchor.price
                    : null;

                const scaled = resolveInrMetalScaling({
                    symbol: nsSymbol,
                    comexRef,
                    mcxRes,
                    snapItem,
                    lastKnownInrPrice: validCachedInr,
                    liveFxPrice: liveFxRes?.price,
                    snapUsdInrPrice: liveSnapRes?.usdInr?.price,
                    yahooFxPrice: null,
                    metaPrevClose: metaPrevRaw
                });

                const authoritativeInr = Number(snapItem?.price) || Number(mcxRes?.price);
                if (Number.isFinite(authoritativeInr) && authoritativeInr > 0) {
                    lastKnownMcxInrCache.set(mcxAnchorKey, { price: authoritativeInr, ts: Date.now() });
                }

                if (scaled.scaleFactor && Number.isFinite(scaled.scaleFactor) && scaled.scaleFactor > 0) {
                    candles = candles.map(c => ({
                        ...c,
                        open: c.open * scaled.scaleFactor,
                        high: c.high * scaled.scaleFactor,
                        low: c.low * scaled.scaleFactor,
                        close: c.close * scaled.scaleFactor
                    }));
                }
                if (Number.isFinite(scaled.livePrice) && scaled.livePrice > 0) {
                    livePrice = scaled.livePrice;
                    const lastC = candles[candles.length - 1];
                    if (lastC && isPriceScaleConsistent(livePrice, lastC.close, 0.992, 1.008)) {
                        lastC.close = livePrice;
                        lastC.high = Math.max(lastC.high, livePrice);
                        lastC.low = Math.min(lastC.low, livePrice);
                    }
                }
                // Re-run outlier body & wick sanitizer after INR scaling to neutralize any feed glitch
                candles = sanitizeCandleSeriesOutliers(candles);
                resolvedInrPrevClose = scaled.prevClose;
                resolvedMcxExpiry = snapItem?.expiry || mcxRes?.expiry || null;
                resolvedMcxContract = snapItem?.contractSymbol || mcxRes?.contractSymbol || mcxSymbolCode;
            }

            data.candles = candles;
            data.interval = requestedInterval;
            data.resolvedSymbol = nsSymbol;
            if (resolvedMcxExpiry) data.expiry = resolvedMcxExpiry;
            if (resolvedMcxContract) data.contractSymbol = resolvedMcxContract;
            const resolvedMarketState = isInrMetal
                ? (liveSnapRes?.[snapMetalKey]?.marketState || mcxRes?.marketState || 'OPEN')
                : (fastTickRes?.marketState || meta.marketState || null);
            if (resolvedMarketState) data.marketState = resolvedMarketState;
            const expSuffix = resolvedMcxExpiry ? ` ${resolvedMcxExpiry}` : '';
            const metalTitlePrefix = isGoldMetal
                ? (isMiniMetal ? `GOLD MINI MCX${expSuffix} / 10g (INR ₹)` : `GOLD MCX${expSuffix} / 10g (INR ₹)`)
                : (isMiniMetal ? `SILVER MINI MCX${expSuffix} / 1kg (INR ₹)` : `SILVER MCX${expSuffix} / 1kg (INR ₹)`);
            data.companyName = isInrMetal
                ? metalTitlePrefix
                : (nsSymbol === 'INR=X' ? 'USD / INR ($ - ₹)' : String(fastTickRes?.companyName || meta.longName || meta.shortName || '').trim());
            data.visibleStartTime = computeVisibleStartTime(candles, requestedInterval);
            data.livePrice = livePrice;
            const fastPrev = Number(fastTickRes?.prevClose);
            const metaPrev = Number(meta.previousClose !== undefined ? meta.previousClose : meta.chartPreviousClose);
            data.prevClose = isInrMetal && Number.isFinite(resolvedInrPrevClose) && resolvedInrPrevClose > 0
                ? resolvedInrPrevClose
                : (Number.isFinite(fastPrev) && fastPrev > 0
                    ? fastPrev
                    : (Number.isFinite(metaPrev) && metaPrev > 0 ? metaPrev : (candles.length > 1 ? candles[candles.length - 2].close : livePrice)));
            data.liveTime = (isInrMetal && String(resolvedMarketState).toUpperCase() === 'OPEN')
                ? Math.floor(Date.now() / 1000)
                : (Number(fastTickRes?.liveTime) || Number(meta.regularMarketTime) || (candles.length > 0 ? candles[candles.length - 1].time : null));
        }
        return res.status(200).json(data);
    } catch (error) {
        const status = Number(error?.statusCode);
        if (status >= 400 && status < 500) {
            return res.status(status).json({ error: error.message, symbol: nsSymbol });
        }
        console.error('Yahoo Finance proxy error:', error);
        return res.status(500).json({ error: 'Failed to fetch from Yahoo Finance', details: error.message });
    }
}

