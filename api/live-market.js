// Vercel Serverless Function: /api/live-market.js
// Unified ultra-fast live feed (150ms micro-cache) for 2x/second (500ms) polling:
// - NIFTY 50, SENSEX, BANK NIFTY (Groww + NSE/BSE + Moneycontrol)
// - GOLD / 10g (INR) & SILVER / 1kg (INR) (MCX Live + real-time FX/Bullion parity fallback)
// - GOLD ($ USD) & SILVER ($ USD) (COMEX GC1!/SI1! + Yahoo GC=F/SI=F)
// - DOLLAR ($ - ₹ USD/INR) (FX_IDC:USDINR + Yahoo INR=X)
// - NASDAQ (^IXIC), HANG SENG (^HSI), GIFT NIFTY (NSEIX) + Global Indices
// - Market Advance & Decline (NSE breadth runs strictly in non-blocking background every 2.5s)

import { orderMcxContractsBenchmarkFirst, computeLiveMcxParityTick, isExpiryStillActive } from './chart-guard.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

let cachedPayload = null;
let cachedAt = 0;

let cachedBreadth = { nseMarket: null, nifty50Breadth: null, nifty50Index: null, ts: 0, inFlight: null };
let cachedExtraGlobal = {
    sensex: null, twii: null, sse3: null, nasdaq: null, hangseng: null, banknifty: null,
    dji: null, gspc: null, gdaxi: null, n225: null, sse1: null, ks11: null,
    ts: 0, inFlight: null
};
const tvScannerCache = new Map(); // market -> { map, ts, backoffUntil }

const metalPrevCache = {
    'GC=F': { prevClose: null, ts: 0 },
    'SI=F': { prevClose: null, ts: 0 }
};

// Track last official MCX snapshot + concurrent (spotUsd * usdInr) parity for seamless 2x/s real ticks per contract
const mcxParityState = {
    GOLD: { basePrice: null, prevClose: null, lastUpd: '', baseFactor: null, factorSource: '', updatedAt: 0 },
    GOLDM: { basePrice: null, prevClose: null, lastUpd: '', baseFactor: null, factorSource: '', updatedAt: 0 },
    SILVER: { basePrice: null, prevClose: null, lastUpd: '', baseFactor: null, factorSource: '', updatedAt: 0 },
    SILVERM: { basePrice: null, prevClose: null, lastUpd: '', baseFactor: null, factorSource: '', updatedAt: 0 }
};
const mcxContractParityMap = new Map(); // `${symKey}:${contractSymbol}:${expiry}` -> { basePrice, prevClose, lastUpd, baseFactor, factorSource, updatedAt }
const swissquoteBboCache = new Map(); // instrument -> { price, ts }
const comexParityState = {
    GOLD: { basePrice: null, prevClose: null, baseSpot: null, updatedAt: 0 },
    SILVER: { basePrice: null, prevClose: null, baseSpot: null, updatedAt: 0 }
};

const mcxExpiryCache = {
    GOLD: { expiry: '', list: [], items: [], listTs: 0, ts: 0, dateIso: '' },
    GOLDM: { expiry: '', list: [], items: [], listTs: 0, ts: 0, dateIso: '' },
    SILVER: { expiry: '', list: [], items: [], listTs: 0, ts: 0, dateIso: '' },
    SILVERM: { expiry: '', list: [], items: [], listTs: 0, ts: 0, dateIso: '' }
};

const mcxMultiCache = {
    GOLD: { contracts: [], ts: 0, secondaryTs: 0, dateIso: '' },
    GOLDM: { contracts: [], ts: 0, secondaryTs: 0, dateIso: '' },
    SILVER: { contracts: [], ts: 0, secondaryTs: 0, dateIso: '' },
    SILVERM: { contracts: [], ts: 0, secondaryTs: 0, dateIso: '' }
};

const growwFuturesCache = new Map(); // slug -> { list, ts }
const yahooFuturesContractsCache = new Map(); // cacheKey -> { contracts, ts }

async function fetchWithTimeout(url, options = {}, timeoutMs = 2500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

function toNum(val) {
    if (val === null || val === undefined || val === '') return NaN;
    return parseFloat(String(val).replace(/,/g, '').trim());
}

function round2(n) {
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : n;
}

function getTzClock(timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    }).formatToParts(new Date());
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    const wd = map.weekday;
    const isWeekend = wd === 'Sat' || wd === 'Sun';
    const hour = Number(map.hour === '24' ? 0 : map.hour);
    const minute = Number(map.minute);
    const mins = hour * 60 + minute;
    return { wd, isWeekend, mins };
}

function isUsDstActive() {
    try {
        const tzPart = new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/New_York',
            timeZoneName: 'short'
        }).formatToParts(new Date()).find(p => p.type === 'timeZoneName')?.value || '';
        return tzPart.includes('EDT');
    } catch {
        return true;
    }
}

export function getExchangeScheduleState(exchangeCode) {
    const code = String(exchangeCode || '').toUpperCase();
    if (code === 'FX_SPOT' || code === 'COMEX' || code === 'FX') {
        const et = getTzClock('America/New_York');
        if (et.wd === 'Sat') return 'CLOSED';
        if (et.wd === 'Fri' && et.mins >= 17 * 60) return 'CLOSED';
        if (et.wd === 'Sun' && et.mins < 17 * 60) return 'CLOSED';
        return 'OPEN';
    }
    if (code === 'NSE' || code === 'BSE') {
        const ist = getTzClock('Asia/Kolkata');
        if (ist.isWeekend) return 'CLOSED';
        if (ist.mins >= 9 * 60 && ist.mins < 9 * 60 + 15) return 'PRE';
        if (ist.mins >= 9 * 60 + 15 && ist.mins <= 15 * 60 + 30) return 'OPEN';
        return 'CLOSED';
    }
    if (code === 'GIFT_NIFTY' || code === 'NSEIX') {
        const ist = getTzClock('Asia/Kolkata');
        // NSEIX GIFT Nifty operates Mon-Fri Session 1 (06:30-15:40 IST) & Session 2 (16:35-02:45 IST next morning)
        if (ist.wd === 'Sun') return 'CLOSED';
        if (ist.wd === 'Sat') {
            return ist.mins <= (2 * 60 + 45) ? 'OPEN' : 'CLOSED';
        }
        if (ist.wd === 'Mon' && ist.mins < 6 * 60 + 30) return 'CLOSED';
        if ((ist.mins >= 6 * 60 + 30 && ist.mins <= 15 * 60 + 40) || ist.mins >= 16 * 60 + 35 || ist.mins <= 2 * 60 + 45) {
            return 'OPEN';
        }
        return 'CLOSED';
    }
    if (code === 'MCX') {
        const ist = getTzClock('Asia/Kolkata');
        if (ist.isWeekend) return 'CLOSED';
        const mcxCloseMins = isUsDstActive() ? (23 * 60 + 30) : (23 * 60 + 55);
        if (ist.mins >= 9 * 60 && ist.mins <= mcxCloseMins) return 'OPEN';
        return 'CLOSED';
    }
    if (code === 'NASDAQ' || code === 'US') {
        const et = getTzClock('America/New_York');
        if (et.isWeekend) return 'CLOSED';
        if (et.mins >= 4 * 60 && et.mins < 9 * 60 + 30) return 'PRE';
        if (et.mins >= 9 * 60 + 30 && et.mins <= 16 * 60) return 'OPEN';
        if (et.mins > 16 * 60 && et.mins <= 20 * 60) return 'POST';
        return 'CLOSED';
    }
    if (code === 'HKEX') {
        const hk = getTzClock('Asia/Hong_Kong');
        if (hk.isWeekend) return 'CLOSED';
        if ((hk.mins >= 9 * 60 + 30 && hk.mins <= 12 * 60) || (hk.mins >= 13 * 60 && hk.mins <= 16 * 60)) return 'OPEN';
        if (hk.mins > 12 * 60 && hk.mins < 13 * 60) return 'BREAK';
        return 'CLOSED';
    }
    if (code === 'XETRA') {
        const de = getTzClock('Europe/Berlin');
        if (de.isWeekend) return 'CLOSED';
        return (de.mins >= 9 * 60 && de.mins <= 17 * 60 + 30) ? 'OPEN' : 'CLOSED';
    }
    if (code === 'TSE') {
        const jp = getTzClock('Asia/Tokyo');
        if (jp.isWeekend) return 'CLOSED';
        return ((jp.mins >= 9 * 60 && jp.mins <= 11 * 60 + 30) || (jp.mins >= 12 * 60 + 30 && jp.mins <= 15 * 60 + 30)) ? 'OPEN' : 'CLOSED';
    }
    if (code === 'SSE') {
        const cn = getTzClock('Asia/Shanghai');
        if (cn.isWeekend) return 'CLOSED';
        return ((cn.mins >= 9 * 60 + 30 && cn.mins <= 11 * 60 + 30) || (cn.mins >= 13 * 60 && cn.mins <= 15 * 60)) ? 'OPEN' : 'CLOSED';
    }
    if (code === 'TWSE') {
        const tw = getTzClock('Asia/Taipei');
        if (tw.isWeekend) return 'CLOSED';
        return (tw.mins >= 9 * 60 && tw.mins <= 13 * 60 + 30) ? 'OPEN' : 'CLOSED';
    }
    if (code === 'KRX') {
        const kr = getTzClock('Asia/Seoul');
        if (kr.isWeekend) return 'CLOSED';
        return (kr.mins >= 9 * 60 && kr.mins <= 15 * 60 + 30) ? 'OPEN' : 'CLOSED';
    }
    return 'CLOSED';
}

function getIstTodayIso() {
    return new Date(Date.now() + 19800000).toISOString().slice(0, 10);
}

const MONTH_NAMES_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_CODE_MAP = {
    F: 1, G: 2, H: 3, J: 4, K: 5, M: 6, N: 7, Q: 8, U: 9, V: 10, X: 11, Z: 12
};
const MONTH_TO_CODE = {
    1: 'F', 2: 'G', 3: 'H', 4: 'J', 5: 'K', 6: 'M', 7: 'N', 8: 'Q', 9: 'U', 10: 'V', 11: 'X', 12: 'Z'
};

function formatIsoExpiryLabel(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
    if (!m) return String(iso || '');
    const yr = m[1].slice(-2);
    const mo = MONTH_NAMES_SHORT[Number(m[2]) - 1] || m[2];
    return `${m[3]} ${mo} '${yr}`;
}

function parseGrowwExpiryMs(expStr) {
    const clean = String(expStr || '').replace(/'/g, '').trim();
    const parts = clean.split(/\s+/);
    if (parts.length < 3) return Number.MAX_SAFE_INTEGER;
    const day = Number(parts[0]);
    const moIdx = MONTH_NAMES_SHORT.findIndex(m => m.toLowerCase() === parts[1].toLowerCase());
    const yr = Number(parts[2].length === 2 ? `20${parts[2]}` : parts[2]);
    if (!Number.isFinite(day) || moIdx < 0 || !Number.isFinite(yr)) return Number.MAX_SAFE_INTEGER;
    return Date.UTC(yr, moIdx, day);
}

function growwExpiryToIso(expStr) {
    const ms = parseGrowwExpiryMs(expStr);
    if (!Number.isFinite(ms) || ms === Number.MAX_SAFE_INTEGER) return '';
    return new Date(ms).toISOString().slice(0, 10);
}

function getThirdFridayIso(year, month1Based) {
    const firstDow = new Date(Date.UTC(year, month1Based - 1, 1)).getUTCDay();
    const firstFri = 1 + ((5 - firstDow + 7) % 7);
    const thirdFri = firstFri + 14;
    return `${year}-${String(month1Based).padStart(2, '0')}-${String(thirdFri).padStart(2, '0')}`;
}

function getNthLastWeekdayIso(year, month1Based, nthFromEnd) {
    const lastDay = new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
    let count = 0;
    for (let d = lastDay; d >= 1; d--) {
        const dow = new Date(Date.UTC(year, month1Based - 1, d)).getUTCDay();
        if (dow !== 0 && dow !== 6) {
            count++;
            if (count === nthFromEnd) {
                return `${year}-${String(month1Based).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            }
        }
    }
    return `${year}-${String(month1Based).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function getUpcomingHkexExpiries(count = 4) {
    const todayIso = getIstTodayIso();
    const now = new Date();
    const curY = now.getUTCFullYear();
    const curM = now.getUTCMonth() + 1;
    const list = [];
    for (let i = 0; i <= 6 && list.length < count; i++) {
        const totalM = (curM - 1) + i;
        const y = curY + Math.floor(totalM / 12);
        const m = (totalM % 12) + 1;
        const iso = getNthLastWeekdayIso(y, m, 2);
        if (iso >= todayIso && !list.includes(iso)) list.push(iso);
    }
    return list;
}

function getMcxCandidateExpiries(preferredList = []) {
    const todayIso = getIstTodayIso();
    const candidates = [];
    const addCandidate = (iso) => {
        if (iso && iso >= todayIso && !candidates.includes(iso)) candidates.push(iso);
    };
    (Array.isArray(preferredList) ? preferredList : [preferredList]).forEach(addCandidate);

    const now = new Date();
    // Cover both early-month MCX contracts (01..07) and end-of-month MCX Mini/Micro contracts (e.g. 26 Feb, 30 Apr, 31 Dec)
    for (let mOffset = 0; mOffset <= 9; mOffset++) {
        const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + mOffset, 1));
        const yr = d.getUTCFullYear();
        const moNum = d.getUTCMonth() + 1;
        const mo = String(moNum).padStart(2, '0');
        for (const day of ['05', '04', '03', '06', '07', '02', '01']) {
            addCandidate(`${yr}-${mo}-${day}`);
        }
        for (let nth = 1; nth <= 4; nth++) {
            addCandidate(getNthLastWeekdayIso(yr, moNum, nth));
        }
    }
    return candidates;
}

async function fetchSingleMcxExpiry(symbol, exp) {
    const url = `https://priceapi.moneycontrol.com/pricefeed/mcx/commodityfutures/${symbol}?expiry=${encodeURIComponent(exp)}&_=${Date.now()}`;
    const r = await fetchWithTimeout(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json', 'Cache-Control': 'no-cache', Pragma: 'no-cache' }
    }, 1800);
    if (!r.ok) return null;
    const j = await r.json();
    if (j?.code === '200' && j?.data && toNum(j.data.lastPrice) > 0) {
        const price = toNum(j.data.lastPrice);
        const prev = toNum(j.data.prevClose);
        const bid = toNum(j.data.bidPrice);
        const ask = toNum(j.data.askPrice);
        const chg = Number.isFinite(toNum(j.data.change)) ? toNum(j.data.change) : (Number.isFinite(prev) ? price - prev : 0);
        const pct = Number.isFinite(toNum(j.data.perChange)) ? toNum(j.data.perChange) : (prev > 0 ? (chg / prev) * 100 : 0);
        const expiryIso = String(j.data.EXPIRY || exp).trim();
        const isMini = symbol.endsWith('M');
        const isTen = symbol.endsWith('TEN');
        return {
            id: expiryIso,
            label: isTen ? `${expiryIso} (10g)` : (isMini ? `${expiryIso} (Mini)` : expiryIso),
            contractSymbol: symbol,
            price: round2(price),
            prevClose: round2(Number.isFinite(prev) && prev > 0 ? prev : price),
            bid: Number.isFinite(bid) && bid > 0 ? round2(bid) : null,
            ask: Number.isFinite(ask) && ask > 0 ? round2(ask) : null,
            change: round2(chg),
            changePercent: round2(pct),
            expiry: expiryIso,
            updatedTime: j.data.lastupdTime || '',
            lastUpdRaw: String(j.data.lastupd || j.data.lastupdEpoch || ''),
            unit: symbol.startsWith('GOLD') ? '₹/10g' : '₹/kg',
            exchange: 'MCX',
            marketState: getExchangeScheduleState('MCX'),
            source: isTen ? 'MCX 10g Live' : (isMini ? 'MCX Mini Live' : 'MCX Live')
        };
    }
    return null;
}

async function fetchMcxAllContracts(symbol) {
    const todayIso = getIstTodayIso();
    const now = Date.now();
    const cachedMulti = mcxMultiCache[symbol];
    const cachedDateMatches = cachedMulti?.dateIso === todayIso;
    const frontStillValid = Boolean(cachedMulti?.contracts?.[0]?.expiry && isExpiryStillActive(cachedMulti.contracts[0].expiry, 'MCX'));
    if (cachedDateMatches && frontStillValid && cachedMulti?.contracts?.length > 0 && (now - cachedMulti.ts) < 300) {
        return cachedMulti.contracts;
    }

    // Strictly isolate Standard (GOLD / SILVER) and Mini (GOLDM / SILVERM) segments so
    // each instrument has its own dedicated live current-month expiry and never leaks prices across segments!
    const feedSymbols = symbol === 'GOLD'
        ? ['GOLD', 'GOLDTEN']
        : (symbol === 'GOLDM'
            ? ['GOLDM']
            : (symbol === 'SILVER'
                ? ['SILVER']
                : (symbol === 'SILVERM' ? ['SILVERM'] : [symbol])));

    const expState = mcxExpiryCache[symbol];
    let activeItems = (expState?.dateIso === todayIso && Array.isArray(expState?.items))
        ? expState.items.filter(it => it && isExpiryStillActive(it.expiry, 'MCX'))
        : [];

    // Discover all active expiries once every 30 minutes OR immediately whenever IST calendar date rolls over
    if (activeItems.length === 0 || expState?.dateIso !== todayIso || (now - (expState?.listTs || 0)) > 1800000) {
        const candidates = getMcxCandidateExpiries(expState?.list || []);
        const probeTasks = [];
        for (const symVariant of feedSymbols) {
            for (const exp of candidates) {
                probeTasks.push({ symVariant, exp });
            }
        }

        const discovered = [];
        for (let i = 0; i < probeTasks.length; i += 18) {
            const batch = probeTasks.slice(i, i + 18);
            const settled = await Promise.allSettled(batch.map(t => fetchSingleMcxExpiry(t.symVariant, t.exp)));
            settled.forEach((res) => {
                if (res.status === 'fulfilled' && res.value) {
                    discovered.push(res.value);
                }
            });
        }

        const contracts = orderMcxContractsBenchmarkFirst(discovered, symbol);
        if (contracts.length > 0) {
            const items = contracts.map(c => ({ expiry: c.expiry, fetchSym: c.contractSymbol || symbol }));
            mcxExpiryCache[symbol] = {
                expiry: contracts[0].expiry,
                list: contracts.map(c => c.expiry),
                items,
                listTs: now,
                ts: now,
                dateIso: todayIso
            };
            mcxMultiCache[symbol] = { contracts, ts: now, secondaryTs: now, dateIso: todayIso };
            return contracts;
        }
    }

    if (activeItems.length > 0) {
        // Ultra-fast 1-second path: refresh front active expiry every tick and far-month contracts every 2.5s
        const refreshAll = !cachedDateMatches || !cachedMulti?.contracts?.length || (now - (cachedMulti.secondaryTs || 0)) >= 2500;
        if (refreshAll) {
            const settled = await Promise.allSettled(activeItems.map(it => fetchSingleMcxExpiry(it.fetchSym || symbol, it.expiry)));
            const freshList = settled
                .filter(r => r.status === 'fulfilled' && r.value)
                .map(r => r.value);
            const contracts = orderMcxContractsBenchmarkFirst(freshList, symbol);
            if (contracts.length > 0) {
                mcxMultiCache[symbol] = { contracts, ts: now, secondaryTs: now, dateIso: todayIso };
                return contracts;
            }
        } else {
            const prioritySpecs = [activeItems[0]];
            const earliestAlt = activeItems.find((it, idx) => idx > 0 && it.fetchSym !== symbol);
            if (earliestAlt) prioritySpecs.push(earliestAlt);

            const settledFront = await Promise.allSettled(prioritySpecs.map(spec => fetchSingleMcxExpiry(spec.fetchSym || symbol, spec.expiry)));
            const freshFronts = settledFront
                .filter(r => r.status === 'fulfilled' && r.value)
                .map(r => r.value);
            if (freshFronts.length > 0) {
                const updatedKeys = new Set(freshFronts.map(c => `${c.expiry}|${c.contractSymbol}`));
                const merged = [
                    ...freshFronts,
                    ...cachedMulti.contracts.filter(c => c.expiry >= todayIso && !updatedKeys.has(`${c.expiry}|${c.contractSymbol}`))
                ];
                const contracts = orderMcxContractsBenchmarkFirst(merged, symbol);
                if (contracts.length > 0) {
                    mcxMultiCache[symbol] = { contracts, ts: now, secondaryTs: cachedMulti.secondaryTs, dateIso: todayIso };
                    return contracts;
                }
            }
        }
    }

    return cachedMulti?.contracts || [];
}

async function fetchGrowwIndexFutures(slug, exchange) {
    const todayIso = getIstTodayIso();
    const now = Date.now();
    const cached = growwFuturesCache.get(slug);
    if (cached && cached.dateIso === todayIso && (now - cached.ts) < 400) {
        return cached.data;
    }
    try {
        const url = `https://groww.in/v1/api/option_chain_service/v1/option_chain/derivatives/${encodeURIComponent(slug)}`;
        const r = await fetchWithTimeout(url, {
            headers: { 'User-Agent': UA, Accept: 'application/json', 'Cache-Control': 'no-cache' }
        }, 1800);
        if (!r.ok) return cached?.data || { futures: [], expiryDates: [] };
        const j = await r.json();
        const rawFutures = Array.isArray(j?.futures) ? j.futures : [];
        const expiryDates = Array.isArray(j?.optionChain?.expiryDetailsDto?.expiryDates)
            ? j.optionChain.expiryDetailsDto.expiryDates.map(x => String(x).trim()).filter(Boolean)
            : [];
        const mState = getExchangeScheduleState(exchange);
        const futures = rawFutures
            .map(f => {
                const lp = f?.livePrice || {};
                const price = toNum(lp.ltp ?? lp.close);
                if (!Number.isFinite(price) || price <= 0) return null;
                const prev = toNum(lp.close);
                const validPrev = Number.isFinite(prev) && prev > 0 ? prev : price;
                const chg = Number.isFinite(toNum(lp.dayChange)) ? toNum(lp.dayChange) : (price - validPrev);
                const pct = Number.isFinite(toNum(lp.dayChangePerc))
                    ? toNum(lp.dayChangePerc)
                    : (validPrev > 0 ? (chg / validPrev) * 100 : 0);
                const expText = String(f.expiry || '').trim();
                const isoExpiry = growwExpiryToIso(expText);
                return {
                    id: isoExpiry || String(f.contract || expText),
                    contractCode: String(f.contract || ''),
                    label: isoExpiry ? `${isoExpiry} (Fut)` : (expText ? `Fut ${expText}` : String(f.contract || 'Futures')),
                    expiry: isoExpiry || expText,
                    _sortMs: parseGrowwExpiryMs(expText),
                    price: round2(price),
                    prevClose: round2(validPrev),
                    change: round2(chg),
                    changePercent: round2(pct),
                    exchange,
                    marketState: mState,
                    source: `${exchange} Futures`
                };
            })
            .filter(Boolean)
            .sort((a, b) => a._sortMs - b._sortMs)
            .map(({ _sortMs, ...rest }) => rest);

        if (futures.length > 0 || expiryDates.length > 0) {
            const activeFutures = futures.filter(f => !/^\d{4}-\d{2}-\d{2}$/.test(String(f.expiry || '')) || isExpiryStillActive(f.expiry, 'NSE_BSE'));
            const activeExpDates = expiryDates.filter(iso => !/^\d{4}-\d{2}-\d{2}$/.test(iso) || isExpiryStillActive(iso, 'NSE_BSE'));
            const data = { futures: activeFutures, expiryDates: activeExpDates };
            growwFuturesCache.set(slug, { data, ts: now, dateIso: todayIso });
            return data;
        }
    } catch {
        // fallback to last known cached futures
    }
    return cached?.data || { futures: [], expiryDates: [] };
}

function getUpcomingYahooFutureSymbols(root, deliveryMonths, suffix, count = 6) {
    const todayIso = getIstTodayIso();
    const now = new Date();
    const curYear = now.getUTCFullYear();
    const curMonth = now.getUTCMonth() + 1;
    const out = [];
    for (let yOff = 0; yOff <= 2 && out.length < count; yOff++) {
        const y = curYear + yOff;
        const yr2 = String(y).slice(-2);
        for (const m of deliveryMonths) {
            if (yOff === 0 && m < curMonth) continue;
            const code = MONTH_TO_CODE[m];
            const isoDate = root === 'NQ'
                ? getThirdFridayIso(y, m)
                : getNthLastWeekdayIso(y, m, 3);
            if (isoDate < todayIso) continue;
            out.push({
                yahooSym: `${root}${code}${yr2}.${suffix}`,
                tvCode: `${root}${code}${y}`,
                id: isoDate,
                label: isoDate
            });
            if (out.length >= count) break;
        }
    }
    return out;
}

function mergeFrontIntoYahooContracts(frontItem, futuresList, root, exchange, decimalsUnit) {
    const contracts = [];
    const sortedFutures = [...(Array.isArray(futuresList) ? futuresList : [])]
        .filter(f => f && (!/^\d{4}-\d{2}-\d{2}$/.test(String(f.id || '')) || isExpiryStillActive(f.id, exchange)))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    if (frontItem && Number.isFinite(Number(frontItem.price)) && Number(frontItem.price) > 0) {
        const nearestExp = sortedFutures[0]?.id || '';
        const frontLabel = nearestExp ? `${nearestExp} ★` : 'Front Month';
        contracts.push({
            id: nearestExp || 'FRONT',
            expiry: nearestExp,
            label: frontLabel,
            isCurrentBenchmark: true,
            price: Number(frontItem.price),
            prevClose: Number(frontItem.prevClose || frontItem.price),
            change: Number(frontItem.change || 0),
            changePercent: Number(frontItem.changePercent || 0),
            exchange: frontItem.exchange || exchange,
            marketState: frontItem.marketState || getExchangeScheduleState(exchange),
            unit: decimalsUnit,
            source: frontItem.source || exchange
        });
    }

    for (const f of sortedFutures) {
        if (contracts.length > 0 && contracts[0].id === f.id) {
            continue;
        }
        contracts.push(f);
    }
    return contracts;
}

async function fetchYahooFuturesList(cacheKey, root, deliveryMonths, suffix, exchange, decimalsUnit, extraPrefixLabel = '', maxContracts = 6) {
    const todayIso = getIstTodayIso();
    const now = Date.now();
    const cached = yahooFuturesContractsCache.get(cacheKey);
    if (cached && cached.dateIso === todayIso && (now - cached.ts) < 420) {
        return cached.contracts;
    }

    const specs = getUpcomingYahooFutureSymbols(root, deliveryMonths, suffix, maxContracts);
    const settled = await Promise.allSettled(
        specs.map(async spec => {
            const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(spec.yahooSym)}?interval=1m&range=1d`;
            const r = await fetchWithTimeout(url, {
                headers: { 'User-Agent': UA, Accept: 'application/json' }
            }, 1500);
            if (!r.ok) return null;
            const j = await r.json();
            const meta = j?.chart?.result?.[0]?.meta;
            const price = Number(meta?.regularMarketPrice);
            if (!Number.isFinite(price) || price <= 0) return null;
            const prev = Number(meta.previousClose !== undefined ? meta.previousClose : meta.chartPreviousClose);
            const validPrev = Number.isFinite(prev) && prev > 0 ? prev : price;
            const chg = price - validPrev;
            const pct = validPrev > 0 ? (chg / validPrev) * 100 : 0;
            const mState = getExchangeScheduleState(exchange);
            return {
                id: spec.id,
                expiry: spec.id,
                label: extraPrefixLabel ? `${spec.label} ${extraPrefixLabel}` : spec.label,
                price,
                prevClose: validPrev,
                change: chg,
                changePercent: pct,
                exchange,
                marketState: mState,
                unit: decimalsUnit,
                source: `${exchange} Futures`
            };
        })
    );

    const futuresList = settled
        .filter(r => r.status === 'fulfilled' && r.value)
        .map(r => r.value);

    if (futuresList.length > 0) {
        yahooFuturesContractsCache.set(cacheKey, { contracts: futuresList, ts: now, dateIso: todayIso });
        return futuresList;
    }
    return cached?.contracts || futuresList;
}

async function fetchYahooChart(symbol) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1m&range=1d`;
    const r = await fetchWithTimeout(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json' }
    }, 2500);
    if (!r.ok) throw new Error(`Yahoo HTTP ${r.status}`);
    const j = await r.json();
    const meta = j?.chart?.result?.[0]?.meta;
    if (!meta || !Number.isFinite(Number(meta.regularMarketPrice))) {
        throw new Error(`No Yahoo meta for ${symbol}`);
    }
    const price = Number(meta.regularMarketPrice);
    const prev = Number(meta.previousClose !== undefined ? meta.previousClose : meta.chartPreviousClose);
    const validPrev = Number.isFinite(prev) && prev > 0 ? prev : price;
    if (metalPrevCache[symbol]) {
        metalPrevCache[symbol] = { prevClose: validPrev, ts: Date.now() };
    }
    const change = price - validPrev;
    const changePercent = validPrev > 0 ? (change / validPrev) * 100 : 0;
    return { price, prevClose: validPrev, change, changePercent };
}

async function fetchTradingViewScanner(market, tickers, columns = ['close', 'change', 'change_abs', 'Bid', 'Ask']) {
    const cacheKey = `${market}:${tickers.length}`;
    const entry = tvScannerCache.get(cacheKey) || { map: new Map(), ts: 0, backoffUntil: 0 };
    const now = Date.now();
    const minIntervalMs = 330;
    if (now < entry.backoffUntil) {
        return entry.map;
    }
    if (entry.map.size > 0 && (now - entry.ts) < minIntervalMs) {
        return entry.map;
    }

    const r = await fetchWithTimeout(`https://scanner.tradingview.com/${market}/scan`, {
        method: 'POST',
        headers: { 'User-Agent': UA, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
            symbols: { tickers, query: { types: [] } },
            columns
        })
    }, 1500);
    if (r.status === 429 || r.status === 403) {
        entry.backoffUntil = now + 30000;
        tvScannerCache.set(cacheKey, entry);
        return entry.map;
    }
    if (!r.ok) throw new Error(`TV ${market} HTTP ${r.status}`);
    const j = await r.json();
    const map = new Map();
    for (const row of (j?.data || [])) {
        const d = row?.d;
        if (!Array.isArray(d)) continue;
        const close = Number(d[0]);
        const pct = Number(d[1]);
        const chgAbs = Number(d[2]);
        const bid = Number(d[3]);
        const ask = Number(d[4]);
        const price = (Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask > 0)
            ? (bid + ask) / 2
            : close;
        if (!Number.isFinite(price) || price <= 0) continue;
        const prevClose = Number.isFinite(close - chgAbs) && (close - chgAbs) > 0 ? (close - chgAbs) : null;
        const change = Number.isFinite(chgAbs) ? (prevClose ? price - prevClose : chgAbs) : (prevClose ? price - prevClose : null);
        const finalPct = (prevClose && change !== null) ? (change / prevClose) * 100 : (Number.isFinite(pct) ? pct : null);
        map.set(row.s, {
            price,
            prevClose,
            change,
            changePercent: finalPct
        });
    }
    if (map.size > 0) {
        tvScannerCache.set(cacheKey, { map, ts: now, backoffUntil: 0 });
        return map;
    }
    return entry.map;
}

async function fetchSwissquoteBbo(instrument) {
    const now = Date.now();
    const cached = swissquoteBboCache.get(instrument);
    if (cached && (now - cached.ts) < 250) {
        return cached.price;
    }
    try {
        const r = await fetchWithTimeout(
            `https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/${instrument}?_=${now}`,
            { headers: { 'User-Agent': UA, Accept: 'application/json', 'Cache-Control': 'no-cache', Pragma: 'no-cache' } },
            1500
        );
        if (!r.ok) return cached?.price || null;
        const arr = await r.json();
        let bestMid = null;
        let bestSpread = Infinity;
        if (Array.isArray(arr)) {
            for (const lp of arr) {
                const list = Array.isArray(lp?.spreadProfilePrices) ? lp.spreadProfilePrices : [];
                for (const p of list) {
                    const bid = Number(p?.bid);
                    const ask = Number(p?.ask);
                    if (Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid) {
                        const spread = ask - bid;
                        if (spread < bestSpread) {
                            bestSpread = spread;
                            bestMid = (bid + ask) / 2;
                        }
                    }
                }
            }
        }
        if (Number.isFinite(bestMid) && bestMid > 0) {
            swissquoteBboCache.set(instrument, { price: bestMid, ts: now });
            return bestMid;
        }
    } catch {
        // return last known live quote if transient timeout
    }
    return cached?.price || null;
}

function applyComexLiveSpotDelta(symKey, comexItem, liveSpotPrice, fxMarketState) {
    if (!comexItem || !Number.isFinite(Number(comexItem.price)) || Number(comexItem.price) <= 0) {
        if (Number.isFinite(liveSpotPrice) && liveSpotPrice > 0) {
            return {
                price: symKey === 'SILVER' ? Math.round(liveSpotPrice * 1000) / 1000 : round2(liveSpotPrice),
                prevClose: symKey === 'SILVER' ? Math.round(liveSpotPrice * 1000) / 1000 : round2(liveSpotPrice),
                change: 0,
                changePercent: 0,
                currency: 'USD',
                symbol: symKey === 'GOLD' ? 'GC=F' : 'SI=F',
                unit: '$/oz',
                exchange: 'COMEX',
                marketState: fxMarketState,
                source: 'Spot Live'
            };
        }
        return null;
    }
    if (fxMarketState !== 'OPEN' || !Number.isFinite(liveSpotPrice) || liveSpotPrice <= 0) {
        return comexItem;
    }
    const st = comexParityState[symKey];
    const baseComex = Number(comexItem.price);
    const prev = Number(comexItem.prevClose) > 0 ? Number(comexItem.prevClose) : baseComex;
    const comexChanged = !st.basePrice || Math.abs(baseComex - st.basePrice) >= 0.0005;
    if (comexChanged) {
        st.basePrice = baseComex;
        st.prevClose = prev;
        st.baseSpot = liveSpotPrice;
        st.updatedAt = Date.now();
        return comexItem;
    }
    if (st.baseSpot > 0) {
        const ratio = liveSpotPrice / st.baseSpot;
        if (Number.isFinite(ratio) && Math.abs(ratio - 1) <= 0.015) {
            const clamped = Math.max(0.996, Math.min(1.004, ratio));
            const rawLive = st.basePrice * clamped;
            const livePrice = symKey === 'SILVER' ? Math.round(rawLive * 1000) / 1000 : round2(rawLive);
            const chg = symKey === 'SILVER' ? Math.round((livePrice - prev) * 1000) / 1000 : round2(livePrice - prev);
            const pct = prev > 0 ? round2((chg / prev) * 100) : 0;
            return {
                ...comexItem,
                price: livePrice,
                prevClose: prev,
                change: chg,
                changePercent: pct,
                source: 'COMEX Live'
            };
        }
    }
    return comexItem;
}

async function fetchGrowwIndex(exchange, segment, symbol) {
    const url = `https://groww.in/v1/api/stocks_data/v1/tr_live_indices/exchange/${exchange}/segment/${segment}/${encodeURIComponent(symbol)}/latest`;
    const r = await fetchWithTimeout(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json' }
    }, 1800);
    if (!r.ok) throw new Error(`Groww index HTTP ${r.status}`);
    const d = await r.json();
    const price = toNum(d.value ?? d.indexIndicativePrice ?? d.close);
    if (!Number.isFinite(price) || price <= 0) throw new Error(`Invalid Groww price for ${symbol}`);
    const prevClose = Number.isFinite(toNum(d.close)) && toNum(d.close) > 0 ? toNum(d.close) : null;
    const change = Number.isFinite(toNum(d.dayChange)) ? toNum(d.dayChange) : (prevClose ? price - prevClose : null);
    const changePercent = Number.isFinite(toNum(d.dayChangePerc)) ? toNum(d.dayChangePerc) : (prevClose && change !== null ? (change / prevClose) * 100 : null);
    return {
        price,
        change,
        changePercent,
        prevClose,
        exchange,
        marketState: getExchangeScheduleState(exchange),
        source: exchange === 'BSE' ? 'BSE Feed' : 'NSE Feed'
    };
}

async function fetchBseOfficialSensex() {
    try {
        const r = await fetchWithTimeout('https://api.bseindia.com/RealTimeBseIndiaAPI/api/GetSensexData/w', {
            headers: {
                'User-Agent': UA,
                Accept: 'application/json',
                Referer: 'https://www.bseindia.com/',
                Origin: 'https://www.bseindia.com'
            }
        }, 1600);
        if (!r.ok) return null;
        const j = await r.json();
        const item = Array.isArray(j) ? j[0] : null;
        if (!item) return null;
        const price = toNum(item.ltp);
        if (!Number.isFinite(price) || price <= 0) return null;
        const prevClose = Number.isFinite(toNum(item.Prev_Close)) && toNum(item.Prev_Close) > 0 ? toNum(item.Prev_Close) : null;
        const change = Number.isFinite(toNum(item.chg)) ? toNum(item.chg) : (prevClose ? price - prevClose : 0);
        const changePercent = Number.isFinite(toNum(item.perchg)) ? toNum(item.perchg) : (prevClose ? (change / prevClose) * 100 : 0);
        return {
            price,
            change,
            changePercent,
            prevClose,
            exchange: 'BSE',
            marketState: getExchangeScheduleState('BSE'),
            source: 'BSE Official'
        };
    } catch {
        return null;
    }
}

async function fetchMcSensex() {
    const r = await fetchWithTimeout('https://priceapi.moneycontrol.com/pricefeed/notapplicable/inidicesindia/in%3BSEN', {
        headers: { 'User-Agent': UA, Accept: 'application/json' }
    }, 1800);
    if (!r.ok) throw new Error(`MC Sensex HTTP ${r.status}`);
    const j = await r.json();
    const d = j?.data;
    if (!d) throw new Error('Empty MC Sensex data');
    const price = toNum(d.pricecurrent);
    const prevClose = Number.isFinite(toNum(d.priceprevclose)) && toNum(d.priceprevclose) > 0 ? toNum(d.priceprevclose) : null;
    const change = Number.isFinite(toNum(d.pricechange)) ? toNum(d.pricechange) : (prevClose && Number.isFinite(price) ? price - prevClose : null);
    const changePercent = Number.isFinite(toNum(d.pricepercentchange)) ? toNum(d.pricepercentchange) : (prevClose && change !== null ? (change / prevClose) * 100 : null);
    const advances = Number.isFinite(toNum(d.adv)) ? Math.round(toNum(d.adv)) : null;
    const declines = Number.isFinite(toNum(d.decl)) ? Math.round(toNum(d.decl)) : null;
    return {
        index: Number.isFinite(price) && price > 0 ? {
            price,
            change,
            changePercent,
            prevClose,
            exchange: 'BSE',
            marketState: getExchangeScheduleState('BSE'),
            source: 'BSE Feed'
        } : null,
        breadth: (advances !== null && declines !== null) ? {
            advances,
            declines,
            unchanged: Math.max(0, 30 - advances - declines),
            total: 30,
            source: 'BSE SENSEX 30'
        } : null
    };
}

let cachedGiftNifty = { data: null, ts: 0 };
async function fetchGiftNifty() {
    const now = Date.now();
    if (cachedGiftNifty.data && (now - cachedGiftNifty.ts) < 350) {
        return cachedGiftNifty.data;
    }
    try {
        const r = await fetchWithTimeout(
            'https://appfeeds.moneycontrol.com/jsonapi/market/indices&format=json&ind_id=in;gsx',
            { headers: { 'User-Agent': UA, Accept: 'application/json', 'Cache-Control': 'no-cache' } },
            1800
        );
        if (!r.ok) return cachedGiftNifty.data;
        const j = await r.json();
        const idx = j?.indices;
        const price = toNum(idx?.lastprice);
        if (!Number.isFinite(price) || price <= 0) return cachedGiftNifty.data;
        const prevClose = Number.isFinite(toNum(idx?.prevclose)) && toNum(idx?.prevclose) > 0 ? toNum(idx.prevclose) : price;
        const change = Number.isFinite(toNum(idx?.change)) ? toNum(idx.change) : (price - prevClose);
        const changePercent = Number.isFinite(toNum(idx?.percentchange))
            ? toNum(idx.percentchange)
            : (prevClose > 0 ? (change / prevClose) * 100 : 0);
        const rawState = String(idx?.market_state || '').toUpperCase();
        const marketState = rawState === 'OPEN' || rawState === 'CLOSED'
            ? rawState
            : getExchangeScheduleState('GIFT_NIFTY');
        const result = {
            price,
            prevClose,
            change,
            changePercent,
            updatedTime: idx?.lastupdated || '',
            exchange: 'NSEIX',
            marketState,
            source: 'NSEIX GIFT Nifty'
        };
        cachedGiftNifty = { data: result, ts: now };
        return result;
    } catch {
        return cachedGiftNifty.data;
    }
}

// Non-blocking background fetcher for NSE Advance/Decline & Official NSE indices (never stalls 500ms live stream)
function triggerBackgroundNseBreadth() {
    const now = Date.now();
    if (cachedBreadth.inFlight || (now - cachedBreadth.ts) < 2500) return;

    cachedBreadth.inFlight = (async () => {
        try {
            const headers = {
                'User-Agent': UA,
                Accept: 'application/json',
                Referer: 'https://www.nseindia.com/market-data/decline'
            };
            const [decRes, idxRes] = await Promise.allSettled([
                fetchWithTimeout('https://www.nseindia.com/api/live-analysis-decline', { headers }, 3500),
                fetchWithTimeout('https://www.nseindia.com/api/allIndices', { headers }, 3500)
            ]);

            if (decRes.status === 'fulfilled' && decRes.value.ok) {
                const decJson = await decRes.value.json();
                const cnt = decJson?.decline?.count || decJson?.advance?.count;
                if (cnt) {
                    cachedBreadth.nseMarket = {
                        advances: Number(cnt.Advances ?? cnt.advances ?? 0),
                        declines: Number(cnt.Declines ?? cnt.declines ?? 0),
                        unchanged: Number(cnt.Unchange ?? cnt.unchanged ?? 0),
                        total: Number(cnt.Total ?? cnt.total ?? 0),
                        timestamp: decJson.timestamp || '',
                        source: 'nseindia.com/market-data/decline'
                    };
                }
            }
            if (idxRes.status === 'fulfilled' && idxRes.value.ok) {
                const idxJson = await idxRes.value.json();
                const nItem = Array.isArray(idxJson?.data) ? idxJson.data.find(x => x.index === 'NIFTY 50') : null;
                if (nItem) {
                    const p = toNum(nItem.last);
                    if (Number.isFinite(p)) {
                        cachedBreadth.nifty50Index = {
                            price: p,
                            change: toNum(nItem.variation) || 0,
                            changePercent: toNum(nItem.percentChange) || 0,
                            prevClose: toNum(nItem.previousClose),
                            source: 'NSE Live'
                        };
                    }
                    const adv = toNum(nItem.advances);
                    const dec = toNum(nItem.declines);
                    const unc = toNum(nItem.unchanged);
                    if (Number.isFinite(adv) && Number.isFinite(dec)) {
                        cachedBreadth.nifty50Breadth = {
                            advances: adv,
                            declines: dec,
                            unchanged: Number.isFinite(unc) ? unc : 0,
                            total: adv + dec + (Number.isFinite(unc) ? unc : 0),
                            source: 'NSE NIFTY 50'
                        };
                    }
                }
            }
        } catch {
            // keep last cached values
        } finally {
            cachedBreadth.ts = Date.now();
            cachedBreadth.inFlight = null;
        }
    })();
}

// Background fetcher for Global Indices (covers Yahoo fallback when TradingView global/scan rate-limits)
function triggerBackgroundExtraGlobal() {
    const now = Date.now();
    if (cachedExtraGlobal.inFlight || (now - cachedExtraGlobal.ts) < 1500) return;

    cachedExtraGlobal.inFlight = (async () => {
        try {
            const pairs = [
                ['gc', 'GC=F'],
                ['si', 'SI=F'],
                ['usdinr', 'INR=X'],
                ['sensex', '^BSESN'],
                ['twii', '^TWII'],
                ['sse3', '000003.SS'],
                ['nasdaq', '^IXIC'],
                ['hangseng', '^HSI'],
                ['banknifty', '^NSEBANK'],
                ['dji', '^DJI'],
                ['gspc', '^GSPC'],
                ['gdaxi', '^GDAXI'],
                ['n225', '^N225'],
                ['sse1', '000001.SS'],
                ['ks11', '^KS11']
            ];
            const settled = await Promise.allSettled(pairs.map(([, sym]) => fetchYahooChart(sym)));
            settled.forEach((res, idx) => {
                if (res.status === 'fulfilled' && res.value) {
                    const key = pairs[idx][0];
                    cachedExtraGlobal[key] = { ...res.value, source: 'Yahoo Finance' };
                }
            });
        } catch {
            // ignore
        } finally {
            cachedExtraGlobal.ts = Date.now();
            cachedExtraGlobal.inFlight = null;
        }
    })();
}

function applyMcxLiveParity(symKey, mcxItem, spotUsdItem, usdInrItem, liveSpotPrice = null) {
    const mcxState = getExchangeScheduleState('MCX');
    const fxState = getExchangeScheduleState('FX_SPOT');
    const unit = symKey.startsWith('GOLD') ? '₹/10g' : '₹/kg';
    const hasLiveSpot = Number.isFinite(Number(liveSpotPrice)) && Number(liveSpotPrice) > 0;
    const hasComexFut = Number.isFinite(Number(spotUsdItem?.price)) && Number(spotUsdItem.price) > 0;
    const refSpotUsd = hasLiveSpot ? Number(liveSpotPrice) : (hasComexFut ? Number(spotUsdItem.price) : null);
    const factorSource = hasLiveSpot ? 'SPOT' : (hasComexFut ? 'FUT' : '');
    const currentFactor = (refSpotUsd && usdInrItem?.price > 0)
        ? (refSpotUsd * usdInrItem.price)
        : null;
    const contractKey = mcxItem
        ? `${symKey}:${mcxItem.contractSymbol || symKey}:${mcxItem.expiry || 'FRONT'}`
        : `${symKey}:FALLBACK`;
    let state = mcxContractParityMap.get(contractKey);
    if (!state) {
        state = { basePrice: null, prevClose: null, lastUpd: '', baseFactor: null, factorSource: '', updatedAt: 0 };
        mcxContractParityMap.set(contractKey, state);
    }

    if (mcxItem && Number.isFinite(mcxItem.price) && mcxItem.price > 0) {
        const mcxChanged = !state.basePrice
            || Math.abs(mcxItem.price - state.basePrice) >= 0.01
            || (mcxItem.lastUpdRaw && mcxItem.lastUpdRaw !== state.lastUpd);

        if (mcxChanged) {
            state.basePrice = mcxItem.price;
            state.prevClose = mcxItem.prevClose;
            state.lastUpd = mcxItem.lastUpdRaw || '';
            state.baseFactor = currentFactor;
            state.factorSource = factorSource;
            state.updatedAt = Date.now();
            // Also keep top-level fallback state synced for primary contract
            if (mcxItem.isCurrentBenchmark || !mcxParityState[symKey].basePrice) {
                mcxParityState[symKey] = { ...state };
            }
        } else if (currentFactor && (!state.baseFactor || state.factorSource !== factorSource)) {
            // Re-baseline cleanly whenever the reference source switches (e.g. FUT -> SPOT) so Spot-vs-Futures carry never causes a false jump
            state.baseFactor = currentFactor;
            state.factorSource = factorSource;
        }

        const tick = computeLiveMcxParityTick({
            mcxPrice: mcxItem.price,
            mcxPrevClose: mcxItem.prevClose,
            mcxBid: mcxItem.bid,
            mcxAsk: mcxItem.ask,
            mcxState,
            basePrice: state.basePrice,
            baseFactor: state.baseFactor,
            currentFactor,
            mcxChanged
        });

        const livePrice = tick ? tick.price : round2(mcxItem.price);
        const livePrev = tick ? tick.prevClose : round2(mcxItem.prevClose);
        const liveChg = tick ? tick.change : round2(mcxItem.change);
        const livePct = tick ? tick.changePercent : round2(mcxItem.changePercent);

        if (mcxState === 'OPEN') {
            return {
                ...mcxItem,
                price: livePrice,
                prevClose: livePrev,
                change: liveChg,
                changePercent: livePct,
                expiry: mcxItem.expiry || '',
                contractSymbol: mcxItem.contractSymbol || symKey,
                isCurrentBenchmark: Boolean(mcxItem.isCurrentBenchmark),
                updatedTime: mcxItem.updatedTime || '',
                unit,
                exchange: 'MCX',
                marketState: 'OPEN',
                source: mcxItem.source || 'MCX Live'
            };
        }

        // MCX is closed: show exact MCX last traded close
        return {
            ...mcxItem,
            price: round2(mcxItem.price),
            prevClose: round2(mcxItem.prevClose),
            change: round2(mcxItem.change),
            changePercent: round2(mcxItem.changePercent),
            expiry: mcxItem.expiry || '',
            contractSymbol: mcxItem.contractSymbol || symKey,
            isCurrentBenchmark: Boolean(mcxItem.isCurrentBenchmark),
            updatedTime: mcxItem.updatedTime || '',
            unit,
            exchange: 'MCX',
            marketState: 'CLOSED',
            source: 'MCX Closed (Last Traded)'
        };
    }

    const fallbackState = mcxParityState[symKey];
    state = fallbackState;

    // Fallback ONLY if MCX endpoint temporarily drops AND we have a calibrated MCX anchor
    if (state.basePrice && state.baseFactor && currentFactor) {
        const ratio = currentFactor / state.baseFactor;
        if (Number.isFinite(ratio) && Math.abs(ratio - 1) < 0.05) {
            const livePrice = round2(state.basePrice * ratio);
            const prevClose = round2(state.prevClose || state.basePrice);
            const change = round2(livePrice - prevClose);
            const changePercent = prevClose > 0 ? round2((change / prevClose) * 100) : null;
            return {
                price: livePrice,
                prevClose,
                change,
                changePercent,
                unit,
                exchange: 'MCX (Parity)',
                marketState: mcxState === 'OPEN' ? 'OPEN' : fxState,
                source: 'MCX Calibrated Parity'
            };
        }
    }

    // Cold-start fallback if MCX was completely unreachable: apply India customs + GST parity (~1.092)
    if (spotUsdItem?.price > 0 && usdInrItem?.price > 0) {
        const gramsFactor = symKey.startsWith('GOLD') ? (10 / 31.1034768) : (1000 / 31.1034768);
        const indiaDutyMultiplier = 1.092;
        const price = round2(spotUsdItem.price * usdInrItem.price * gramsFactor * indiaDutyMultiplier);
        const prev = round2((spotUsdItem.prevClose || spotUsdItem.price) * (usdInrItem.prevClose || usdInrItem.price) * gramsFactor * indiaDutyMultiplier);
        const change = round2(price - prev);
        const changePercent = prev > 0 ? round2((change / prev) * 100) : null;
        return {
            price,
            prevClose: prev,
            change,
            changePercent,
            unit,
            exchange: 'COMEX/INR Parity',
            marketState: fxState,
            source: 'COMEX Landed Parity'
        };
    }

    return null;
}

function decorateWithExchange(item, exchangeCode, fallbackSource = '') {
    if (!item || !Number.isFinite(Number(item.price)) || Number(item.price) <= 0) return null;
    return {
        ...item,
        exchange: item.exchange || exchangeCode,
        marketState: item.marketState || getExchangeScheduleState(exchangeCode),
        source: item.source || fallbackSource
    };
}

export async function getLiveMarketSnapshot() {
    if (cachedPayload && (Date.now() - cachedAt) < 120) {
        return cachedPayload;
    }

    triggerBackgroundNseBreadth();
    triggerBackgroundExtraGlobal();

    const [
        growwNiftyRes,
        growwBankNiftyRes,
        growwSensexRes,
        niftyFutRes,
        bankNiftyFutRes,
        sensexFutRes,
        bseOfficialRes,
        mcSensexRes,
        mcGiftNiftyRes,
        mcxGoldAllRes,
        mcxGoldMiniAllRes,
        mcxSilverAllRes,
        mcxSilverMiniAllRes,
        tvForexRes,
        tvFuturesRes,
        tvGlobalRes,
        comexGoldFutRes,
        comexSilverFutRes,
        nqFutRes,
        swissXauRes,
        swissXagRes
    ] = await Promise.allSettled([
        fetchGrowwIndex('NSE', 'CASH', 'NIFTY'),
        fetchGrowwIndex('NSE', 'CASH', 'BANKNIFTY'),
        fetchGrowwIndex('BSE', 'CASH', '1'),
        fetchGrowwIndexFutures('nifty', 'NSE'),
        fetchGrowwIndexFutures('nifty-bank', 'NSE'),
        fetchGrowwIndexFutures('sp-bse-sensex', 'BSE'),
        fetchBseOfficialSensex(),
        fetchMcSensex(),
        fetchGiftNifty(),
        fetchMcxAllContracts('GOLD'),
        fetchMcxAllContracts('GOLDM'),
        fetchMcxAllContracts('SILVER'),
        fetchMcxAllContracts('SILVERM'),
        fetchTradingViewScanner('forex', ['FX_IDC:USDINR']),
        fetchTradingViewScanner('futures', ['COMEX:GC1!', 'COMEX:SI1!', 'MCX:GOLD1!', 'MCX:SILVER1!'], ['close', 'change', 'change_abs']),
        fetchTradingViewScanner('global', [
            'NSE:NIFTY', 'BSE:SENSEX', 'NSE:BANKNIFTY',
            'NASDAQ:IXIC', 'DJ:DJI', 'SP:SPX', 'XETR:DAX',
            'TVC:NI225', 'HSI:HSI', 'SSE:000001', 'KRX:KOSPI'
        ], ['close', 'change', 'change_abs']),
        fetchYahooFuturesList('comex_gold', 'GC', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'CMX', 'COMEX', '$/oz', '', 6),
        fetchYahooFuturesList('comex_silver', 'SI', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'CMX', 'COMEX', '$/oz', '', 6),
        fetchYahooFuturesList('cme_nq', 'NQ', [3, 6, 9, 12], 'CME', 'NASDAQ', '', 'Fut', 4),
        fetchSwissquoteBbo('XAU/USD'),
        fetchSwissquoteBbo('XAG/USD')
    ]);

    const tvForex = tvForexRes.status === 'fulfilled' ? tvForexRes.value : new Map();
    const tvFutures = tvFuturesRes.status === 'fulfilled' ? tvFuturesRes.value : new Map();
    const tvGlobal = tvGlobalRes.status === 'fulfilled' ? tvGlobalRes.value : new Map();
    const bseOfficial = bseOfficialRes.status === 'fulfilled' ? bseOfficialRes.value : null;
    const mcSensexData = mcSensexRes.status === 'fulfilled' ? mcSensexRes.value : {};
    const liveXauSpot = swissXauRes.status === 'fulfilled' ? swissXauRes.value : null;
    const liveXagSpot = swissXagRes.status === 'fulfilled' ? swissXagRes.value : null;
    const giftnifty = mcGiftNiftyRes.status === 'fulfilled'
        ? (mcGiftNiftyRes.value || cachedPayload?.giftnifty || null)
        : (cachedPayload?.giftnifty || null);
    const fxMarketState = getExchangeScheduleState('FX_SPOT');

    // 1. USD / INR (DOLLAR) — Official FX_IDC Interbank Rate + Yahoo INR=X fallback
    const fxRate = tvForex.get('FX_IDC:USDINR') || cachedExtraGlobal.usdinr || null;
    let usdInr = fxRate
        ? { ...fxRate, symbol: 'INR=X', currency: 'INR', exchange: 'FX', marketState: fxMarketState, source: tvForex.get('FX_IDC:USDINR') ? 'FX Interbank' : 'Yahoo FX' }
        : (cachedPayload?.usdInr || null);

    // 2. GOLD ($ USD) & SILVER ($ USD) — Official COMEX Futures driven live sub-second by Swissquote XAU/XAG
    const comexGc = tvFutures.get('COMEX:GC1!') || null;
    const comexSi = tvFutures.get('COMEX:SI1!') || null;

    let goldUsd = null;
    if (comexGc) {
        goldUsd = { ...comexGc, currency: 'USD', symbol: 'GC=F', unit: '$/oz', exchange: 'COMEX', marketState: fxMarketState, source: 'COMEX Live' };
    } else if (cachedExtraGlobal.gc) {
        goldUsd = { ...cachedExtraGlobal.gc, currency: 'USD', symbol: 'GC=F', unit: '$/oz', exchange: 'COMEX', marketState: fxMarketState, source: 'COMEX Yahoo' };
    } else if (cachedPayload?.goldUsd?.symbol === 'GC=F' && String(cachedPayload?.goldUsd?.source || '').includes('COMEX')) {
        goldUsd = cachedPayload.goldUsd;
    }
    goldUsd = applyComexLiveSpotDelta('GOLD', goldUsd, liveXauSpot, fxMarketState);

    let silverUsd = null;
    if (comexSi) {
        silverUsd = { ...comexSi, currency: 'USD', symbol: 'SI=F', unit: '$/oz', exchange: 'COMEX', marketState: fxMarketState, source: 'COMEX Live' };
    } else if (cachedExtraGlobal.si) {
        silverUsd = { ...cachedExtraGlobal.si, currency: 'USD', symbol: 'SI=F', unit: '$/oz', exchange: 'COMEX', marketState: fxMarketState, source: 'COMEX Yahoo' };
    } else if (cachedPayload?.silverUsd?.symbol === 'SI=F' && String(cachedPayload?.silverUsd?.source || '').includes('COMEX')) {
        silverUsd = cachedPayload.silverUsd;
    }
    silverUsd = applyComexLiveSpotDelta('SILVER', silverUsd, liveXagSpot, fxMarketState);

    // 3. NIFTY 50 & SENSEX (Groww real-time primary, Official NSE / BSE / Moneycontrol fallbacks before delayed feeds)
    let nifty = growwNiftyRes.status === 'fulfilled'
        ? growwNiftyRes.value
        : (cachedBreadth.nifty50Index
            ? decorateWithExchange(cachedBreadth.nifty50Index, 'NSE', 'NSE Feed')
            : (tvGlobal.get('NSE:NIFTY') ? decorateWithExchange(tvGlobal.get('NSE:NIFTY'), 'NSE', 'TradingView NSE') : null));

    let sensex = growwSensexRes.status === 'fulfilled'
        ? growwSensexRes.value
        : (bseOfficial || mcSensexData.index || (tvGlobal.get('BSE:SENSEX') ? decorateWithExchange(tvGlobal.get('BSE:SENSEX'), 'BSE', 'TradingView BSE') : null));

    // 4. NASDAQ, HANG SENG & BANK NIFTY (TradingView primary + Yahoo background/cold-start fallback)
    let nasdaq = tvGlobal.get('NASDAQ:IXIC')
        ? decorateWithExchange(tvGlobal.get('NASDAQ:IXIC'), 'NASDAQ', 'NASDAQ Feed')
        : (cachedExtraGlobal.nasdaq
            ? decorateWithExchange(cachedExtraGlobal.nasdaq, 'NASDAQ', 'Yahoo NASDAQ')
            : (cachedPayload?.nasdaq || null));
    let hangseng = tvGlobal.get('HSI:HSI')
        ? decorateWithExchange(tvGlobal.get('HSI:HSI'), 'HKEX', 'HKEX Feed')
        : (cachedExtraGlobal.hangseng
            ? decorateWithExchange(cachedExtraGlobal.hangseng, 'HKEX', 'Yahoo HKEX')
            : (cachedPayload?.hangseng || null));
    let banknifty = growwBankNiftyRes.status === 'fulfilled'
        ? growwBankNiftyRes.value
        : (tvGlobal.get('NSE:BANKNIFTY')
            ? decorateWithExchange(tvGlobal.get('NSE:BANKNIFTY'), 'NSE', 'NSE Feed')
            : (cachedExtraGlobal.banknifty
                ? decorateWithExchange(cachedExtraGlobal.banknifty, 'NSE', 'Yahoo NSE')
                : (cachedPayload?.banknifty || cachedPayload?.globalIndices?.['^NSEBANK'] || null)));

    // Last-resort Yahoo fallbacks ONLY on cold start if primary sources failed
    const fallbacks = [];
    if (!usdInr) {
        fallbacks.push(fetchYahooChart('INR=X').then(d => { usdInr = { ...d, symbol: 'INR=X', currency: 'INR', exchange: 'FX', marketState: fxMarketState, source: 'Yahoo FX' }; }).catch(() => {}));
    }
    if (!goldUsd) {
        fallbacks.push(fetchYahooChart('GC=F').then(d => { goldUsd = { ...d, currency: 'USD', symbol: 'GC=F', unit: '$/oz', exchange: 'COMEX', marketState: fxMarketState, source: 'COMEX Yahoo' }; }).catch(() => {}));
    }
    if (!silverUsd) {
        fallbacks.push(fetchYahooChart('SI=F').then(d => { silverUsd = { ...d, currency: 'USD', symbol: 'SI=F', unit: '$/oz', exchange: 'COMEX', marketState: fxMarketState, source: 'COMEX Yahoo' }; }).catch(() => {}));
    }
    if (!nifty) {
        fallbacks.push(fetchYahooChart('^NSEI').then(d => { nifty = decorateWithExchange(d, 'NSE', 'Yahoo NSE'); }).catch(() => {}));
    }
    if (!sensex) {
        fallbacks.push(fetchYahooChart('^BSESN').then(d => { sensex = decorateWithExchange(d, 'BSE', 'Yahoo BSE'); }).catch(() => {}));
    }
    if (!nasdaq) {
        fallbacks.push(fetchYahooChart('^IXIC').then(d => {
            cachedExtraGlobal.nasdaq = d;
            nasdaq = decorateWithExchange(d, 'NASDAQ', 'Yahoo NASDAQ');
        }).catch(() => {}));
    }
    if (!hangseng) {
        fallbacks.push(fetchYahooChart('^HSI').then(d => {
            cachedExtraGlobal.hangseng = d;
            hangseng = decorateWithExchange(d, 'HKEX', 'Yahoo HKEX');
        }).catch(() => {}));
    }
    if (!banknifty) {
        fallbacks.push(fetchYahooChart('^NSEBANK').then(d => {
            cachedExtraGlobal.banknifty = d;
            banknifty = decorateWithExchange(d, 'NSE', 'Yahoo NSE');
        }).catch(() => {}));
    }
    if (fallbacks.length > 0) {
        await Promise.allSettled(fallbacks);
    }

    // 5. GOLD /10g (INR), GOLD MINI /10g (INR), SILVER /1kg (INR) & SILVER MINI /1kg (INR) — Strictly Isolated Live MCX Feeds!
    const rawGoldContracts = mcxGoldAllRes.status === 'fulfilled' ? mcxGoldAllRes.value : [];
    const rawGoldMiniContracts = mcxGoldMiniAllRes.status === 'fulfilled' ? mcxGoldMiniAllRes.value : [];
    const rawSilverContracts = mcxSilverAllRes.status === 'fulfilled' ? mcxSilverAllRes.value : [];
    const rawSilverMiniContracts = mcxSilverMiniAllRes.status === 'fulfilled' ? mcxSilverMiniAllRes.value : [];

    const mcxGoldContracts = rawGoldContracts
        .map(c => applyMcxLiveParity('GOLD', c, goldUsd, usdInr, liveXauSpot))
        .filter(Boolean);
    const mcxGoldMiniContracts = rawGoldMiniContracts
        .map(c => applyMcxLiveParity('GOLDM', c, goldUsd, usdInr, liveXauSpot))
        .filter(Boolean);
    const mcxSilverContracts = rawSilverContracts
        .map(c => applyMcxLiveParity('SILVER', c, silverUsd, usdInr, liveXagSpot))
        .filter(Boolean);
    const mcxSilverMiniContracts = rawSilverMiniContracts
        .map(c => applyMcxLiveParity('SILVERM', c, silverUsd, usdInr, liveXagSpot))
        .filter(Boolean);

    const tvMcxGold = tvFutures.get('MCX:GOLD1!') || null;
    const tvMcxSilver = tvFutures.get('MCX:SILVER1!') || null;

    let gold = mcxGoldContracts[0]
        ? { ...mcxGoldContracts[0] }
        : applyMcxLiveParity('GOLD', tvMcxGold ? {
            ...tvMcxGold,
            contractSymbol: 'GOLD',
            expiry: mcxExpiryCache.GOLD?.expiry || '',
            isCurrentBenchmark: true,
            source: 'MCX Live (TV)'
        } : null, goldUsd, usdInr, liveXauSpot);

    let goldMini = mcxGoldMiniContracts[0]
        ? { ...mcxGoldMiniContracts[0] }
        : (cachedPayload?.goldMini
            ? applyMcxLiveParity('GOLDM', cachedPayload.goldMini, goldUsd, usdInr, liveXauSpot)
            : applyMcxLiveParity('GOLDM', (tvMcxGold || gold) ? {
                ...(tvMcxGold || gold),
                contractSymbol: 'GOLDM',
                expiry: mcxExpiryCache.GOLDM?.expiry || gold?.expiry || '',
                isCurrentBenchmark: true,
                source: tvMcxGold ? 'MCX Live (TV)' : 'MCX Parity'
            } : null, goldUsd, usdInr, liveXauSpot));

    let silver = mcxSilverContracts[0]
        ? { ...mcxSilverContracts[0] }
        : applyMcxLiveParity('SILVER', tvMcxSilver ? {
            ...tvMcxSilver,
            contractSymbol: 'SILVER',
            expiry: mcxExpiryCache.SILVER?.expiry || '',
            isCurrentBenchmark: true,
            source: 'MCX Live (TV)'
        } : null, silverUsd, usdInr, liveXagSpot);

    let silverMini = mcxSilverMiniContracts[0]
        ? { ...mcxSilverMiniContracts[0] }
        : (cachedPayload?.silverMini
            ? applyMcxLiveParity('SILVERM', cachedPayload.silverMini, silverUsd, usdInr, liveXagSpot)
            : applyMcxLiveParity('SILVERM', (tvMcxSilver || silver) ? {
                ...(tvMcxSilver || silver),
                contractSymbol: 'SILVERM',
                expiry: mcxExpiryCache.SILVERM?.expiry || silver?.expiry || '',
                isCurrentBenchmark: true,
                source: tvMcxSilver ? 'MCX Live (TV)' : 'MCX Parity'
            } : null, silverUsd, usdInr, liveXagSpot));

    // Build COMEX Gold/Silver & NASDAQ Futures contracts cleanly from parallel fetches
    const comexGoldContracts = mergeFrontIntoYahooContracts(
        goldUsd,
        comexGoldFutRes.status === 'fulfilled' ? comexGoldFutRes.value : [],
        'GC', 'COMEX', '$/oz'
    );
    const comexSilverContracts = mergeFrontIntoYahooContracts(
        silverUsd,
        comexSilverFutRes.status === 'fulfilled' ? comexSilverFutRes.value : [],
        'SI', 'COMEX', '$/oz'
    );
    const nqContracts = mergeFrontIntoYahooContracts(
        nasdaq,
        nqFutRes.status === 'fulfilled' ? nqFutRes.value : [],
        'NQ', 'NASDAQ', ''
    );

    if (goldUsd && comexGoldContracts.length > 0) {
        goldUsd = { ...goldUsd, expiry: comexGoldContracts[0].expiry || '', contracts: comexGoldContracts };
    }
    if (silverUsd && comexSilverContracts.length > 0) {
        silverUsd = { ...silverUsd, expiry: comexSilverContracts[0].expiry || '', contracts: comexSilverContracts };
    }
    if (nasdaq && nqContracts.length > 0) {
        nasdaq = { ...nasdaq, expiry: nqContracts[0].expiry || '', contracts: nqContracts };
    }

    if (gold) {
        gold = {
            ...gold,
            ...(mcxGoldContracts.length > 0 ? { contracts: mcxGoldContracts } : {}),
            ...(goldUsd ? { usd: goldUsd } : {})
        };
    }
    if (goldMini) {
        goldMini = {
            ...goldMini,
            ...(mcxGoldMiniContracts.length > 0 ? { contracts: mcxGoldMiniContracts } : {}),
            ...(goldUsd ? { usd: goldUsd } : {})
        };
    }
    if (silver) {
        silver = {
            ...silver,
            ...(mcxSilverContracts.length > 0 ? { contracts: mcxSilverContracts } : {}),
            ...(silverUsd ? { usd: silverUsd } : {})
        };
    }
    if (silverMini) {
        silverMini = {
            ...silverMini,
            ...(mcxSilverMiniContracts.length > 0 ? { contracts: mcxSilverMiniContracts } : {}),
            ...(silverUsd ? { usd: silverUsd } : {})
        };
    }

    const buildIndexWithFutures = (spotItem, futuresRes) => {
        if (!spotItem) return null;
        const deriv = futuresRes?.status === 'fulfilled' && futuresRes.value && typeof futuresRes.value === 'object'
            ? futuresRes.value
            : { futures: [], expiryDates: [] };
        const futList = (Array.isArray(deriv.futures) ? deriv.futures : [])
            .filter(f => !/^\d{4}-\d{2}-\d{2}$/.test(String(f.expiry || f.id || '')) || isExpiryStillActive(f.expiry || f.id, 'NSE_BSE'));
        const expDates = (Array.isArray(deriv.expiryDates) ? deriv.expiryDates : [])
            .filter(iso => isExpiryStillActive(iso, 'NSE_BSE'))
            .sort((a, b) => String(a).localeCompare(String(b)));
        if (futList.length === 0 && expDates.length === 0) return spotItem;

        const futByIso = new Map();
        futList.forEach(f => {
            const key = f.expiry || f.id;
            if (key) futByIso.set(key, f);
        });

        const contracts = [];
        const seenDates = new Set();
        const nearestActiveIso = expDates[0] || (futList[0]?.expiry || futList[0]?.id || '');

        // Put the current applicable active expiry FIRST (auto-selected with ★) carrying live spot price
        if (nearestActiveIso) {
            seenDates.add(nearestActiveIso);
            const nearestFut = futByIso.get(nearestActiveIso);
            contracts.push({
                id: nearestActiveIso,
                label: `${nearestActiveIso} ★`,
                expiry: nearestActiveIso,
                isCurrentBenchmark: true,
                price: spotItem.price,
                prevClose: spotItem.prevClose,
                change: spotItem.change,
                changePercent: spotItem.changePercent,
                exchange: spotItem.exchange,
                marketState: spotItem.marketState,
                source: spotItem.source
            });
            // Keep separate futures quote option right below if nearest date is also a monthly futures expiry
            if (nearestFut) {
                contracts.push({
                    ...nearestFut,
                    id: `${nearestActiveIso}_FUT`,
                    label: `${nearestActiveIso} (Fut)`
                });
            }
        }

        expDates.forEach(iso => {
            if (seenDates.has(iso)) return;
            seenDates.add(iso);
            const fut = futByIso.get(iso);
            if (fut) {
                contracts.push(fut);
            } else {
                contracts.push({
                    id: iso,
                    label: iso,
                    expiry: iso,
                    price: spotItem.price,
                    prevClose: spotItem.prevClose,
                    change: spotItem.change,
                    changePercent: spotItem.changePercent,
                    exchange: spotItem.exchange,
                    marketState: spotItem.marketState,
                    source: spotItem.source
                });
            }
        });

        futList.forEach(f => {
            const key = f.expiry || f.id;
            if (!seenDates.has(key)) contracts.push(f);
        });

        return { ...spotItem, expiry: nearestActiveIso, contracts };
    };

    nifty = buildIndexWithFutures(nifty, niftyFutRes);
    sensex = buildIndexWithFutures(sensex, sensexFutRes);
    banknifty = buildIndexWithFutures(banknifty, bankNiftyFutRes);

    const niftyExpDates = (niftyFutRes?.status === 'fulfilled' && Array.isArray(niftyFutRes.value?.expiryDates))
        ? niftyFutRes.value.expiryDates.filter(iso => isExpiryStillActive(iso, 'NSE_BSE')).sort((a, b) => String(a).localeCompare(String(b)))
        : [];
    let giftNiftyFinal = giftnifty;
    if (giftNiftyFinal && niftyExpDates.length > 0) {
        giftNiftyFinal = {
            ...giftNiftyFinal,
            expiry: niftyExpDates[0],
            contracts: niftyExpDates.map((iso, idx) => ({
                id: iso,
                label: idx === 0 ? `${iso} ★` : iso,
                expiry: iso,
                isCurrentBenchmark: idx === 0,
                price: giftNiftyFinal.price,
                prevClose: giftNiftyFinal.prevClose,
                change: giftNiftyFinal.change,
                changePercent: giftNiftyFinal.changePercent,
                exchange: giftNiftyFinal.exchange,
                marketState: giftNiftyFinal.marketState,
                source: giftNiftyFinal.source
            }))
        };
    }

    const hkexExps = getUpcomingHkexExpiries(4).filter(iso => isExpiryStillActive(iso, 'HKEX'));
    if (hangseng && hkexExps.length > 0) {
        hangseng = {
            ...hangseng,
            expiry: hkexExps[0],
            contracts: hkexExps.map((iso, idx) => ({
                id: iso,
                label: idx === 0 ? `${iso} ★` : iso,
                expiry: iso,
                isCurrentBenchmark: idx === 0,
                price: hangseng.price,
                prevClose: hangseng.prevClose,
                change: hangseng.change,
                changePercent: hangseng.changePercent,
                exchange: hangseng.exchange,
                marketState: hangseng.marketState,
                source: hangseng.source
            }))
        };
    }

    // 6. All Global Indices Live Map (includes BSE SENSEX + 11 major global indices with non-null carryover)
    const prevGi = cachedPayload?.globalIndices || {};
    const globalIndices = {
        '^BSESN': sensex || decorateWithExchange(tvGlobal.get('BSE:SENSEX') || cachedExtraGlobal.sensex, 'BSE', 'BSE Feed') || prevGi['^BSESN'] || null,
        '^NSEBANK': banknifty || decorateWithExchange(tvGlobal.get('NSE:BANKNIFTY') || cachedExtraGlobal.banknifty, 'NSE', 'NSE Feed') || prevGi['^NSEBANK'] || null,
        '^DJI': decorateWithExchange(tvGlobal.get('DJ:DJI') || cachedExtraGlobal.dji, 'US', 'NYSE/US Feed') || prevGi['^DJI'] || null,
        '^GSPC': decorateWithExchange(tvGlobal.get('SP:SPX') || cachedExtraGlobal.gspc, 'US', 'US Feed') || prevGi['^GSPC'] || null,
        '^IXIC': nasdaq || decorateWithExchange(tvGlobal.get('NASDAQ:IXIC') || cachedExtraGlobal.nasdaq, 'NASDAQ', 'NASDAQ Feed') || prevGi['^IXIC'] || null,
        '^GDAXI': decorateWithExchange(tvGlobal.get('XETR:DAX') || cachedExtraGlobal.gdaxi, 'XETRA', 'XETRA Feed') || prevGi['^GDAXI'] || null,
        '^N225': decorateWithExchange(tvGlobal.get('TVC:NI225') || cachedExtraGlobal.n225, 'TSE', 'TSE Feed') || prevGi['^N225'] || null,
        '^HSI': hangseng || decorateWithExchange(tvGlobal.get('HSI:HSI') || cachedExtraGlobal.hangseng, 'HKEX', 'HKEX Feed') || prevGi['^HSI'] || null,
        '000001.SS': decorateWithExchange(tvGlobal.get('SSE:000001') || cachedExtraGlobal.sse1, 'SSE', 'SSE Feed') || prevGi['000001.SS'] || null,
        '000003.SS': decorateWithExchange(cachedExtraGlobal.sse3, 'SSE', 'Yahoo SSE') || prevGi['000003.SS'] || null,
        '^TWII': decorateWithExchange(cachedExtraGlobal.twii, 'TWSE', 'Yahoo TWSE') || prevGi['^TWII'] || null,
        '^KS11': decorateWithExchange(tvGlobal.get('KRX:KOSPI') || cachedExtraGlobal.ks11, 'KRX', 'KRX Feed') || prevGi['^KS11'] || null
    };

    const payload = {
        nifty,
        sensex,
        banknifty,
        gold,
        goldMini,
        silver,
        silverMini,
        goldUsd,
        silverUsd,
        usdInr,
        nasdaq,
        hangseng,
        globalIndices,
        exchangeStates: {
            NSE: getExchangeScheduleState('NSE'),
            BSE: getExchangeScheduleState('BSE'),
            GIFT_NIFTY: getExchangeScheduleState('GIFT_NIFTY'),
            MCX: getExchangeScheduleState('MCX'),
            FX: fxMarketState,
            NASDAQ: getExchangeScheduleState('NASDAQ'),
            HKEX: getExchangeScheduleState('HKEX')
        },
        breadth: {
            nseMarket: cachedBreadth.nseMarket || null,
            sensex30: mcSensexData.breadth || cachedPayload?.breadth?.sensex30 || null,
            nifty50: cachedBreadth.nifty50Breadth || null
        },
        updatedAt: new Date().toISOString()
    };

    cachedPayload = payload;
    cachedAt = Date.now();
    return payload;
}

export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Cache-Control', 'no-store, max-age=0');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    const payload = await getLiveMarketSnapshot();
    return res.status(200).json(payload);
}
