// Pure candlestick sanitization & scale-guard helpers (shared by server & unit tests)

/**
 * Checks whether a live price is scale-consistent with a reference candle close.
 * Prevents currency/unit mismatches (e.g., USD 45.40 vs INR 158,763) from creating giant chart spikes.
 */
export function isPriceScaleConsistent(candidatePrice, referencePrice, minRatio = 0.5, maxRatio = 2.0) {
    const p = Number(candidatePrice);
    const ref = Number(referencePrice);
    if (!Number.isFinite(p) || p <= 0) return false;
    if (!Number.isFinite(ref) || ref <= 0) return true;
    const ratio = p / ref;
    return ratio >= minRatio && ratio <= maxRatio;
}

/**
 * Computes the median of a positive numeric array.
 */
export function computeMedian(values) {
    const nums = (Array.isArray(values) ? values : [])
        .map(Number)
        .filter(n => Number.isFinite(n) && n > 0)
        .sort((a, b) => a - b);
    if (nums.length === 0) return NaN;
    const mid = Math.floor(nums.length / 2);
    return nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

/**
 * Removes or clamps extreme single-bar data glitches (e.g., 5x+ corrupted prints or USD/INR unit leaks)
 * while preserving legitimate market moves and volatility.
 */
export function sanitizeCandleSeriesOutliers(candles) {
    if (!Array.isArray(candles) || candles.length === 0) return [];

    // Step 1: Filter out invalid/non-positive candles
    const valid = [];
    for (let i = 0; i < candles.length; i++) {
        const c = candles[i];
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
        valid.push({
            ...c,
            time: t,
            open: o,
            high: Math.max(h, o, cl),
            low: Math.min(l, o, cl),
            close: cl,
            volume: Number.isFinite(v) && v >= 0 ? v : 0
        });
    }

    if (valid.length < 4) return valid;

    // Step 2: Check each bar against local window median to detect unit/glitch spikes
    const cleaned = [];
    const n = valid.length;
    for (let i = 0; i < n; i++) {
        const cur = valid[i];
        const winStart = Math.max(0, i - 5);
        const winEnd = Math.min(n - 1, i + 5);
        const neighborCloses = [];
        for (let j = winStart; j <= winEnd; j++) {
            if (j === i) continue;
            neighborCloses.push(valid[j].close);
        }
        const localMed = computeMedian(neighborCloses);
        if (!Number.isFinite(localMed) || localMed <= 0) {
            cleaned.push(cur);
            continue;
        }

        // If the entire candle's open & close are wildly off-scale (>3x or <0.33x local median), drop corrupt bar
        const openOk = isPriceScaleConsistent(cur.open, localMed, 0.35, 3.0);
        const closeOk = isPriceScaleConsistent(cur.close, localMed, 0.35, 3.0);
        if (!openOk && !closeOk) {
            continue;
        }

        // If open is valid but close spiked wildly (e.g. O:45.40 -> C:158763), clamp close/high/low back to sane range
        let o = openOk ? cur.open : cur.close;
        let cl = closeOk ? cur.close : cur.open;
        let h = cur.high;
        let l = cur.low;

        const bodyRef = (o + cl) / 2;
        if (!isPriceScaleConsistent(h, bodyRef, 0.5, 2.2)) {
            h = Math.max(o, cl);
        }
        if (!isPriceScaleConsistent(l, bodyRef, 0.45, 2.0)) {
            l = Math.min(o, cl);
        }

        cleaned.push({
            ...cur,
            open: o,
            high: Math.max(h, o, cl),
            low: Math.min(l, o, cl),
            close: cl
        });
    }

    if (cleaned.length < 5) return cleaned;

    // Step 3: Clamp isolated freak intraday wick spikes (e.g., transient COMEX/MCX feed glitches shooting 1%+ above a flat candle body)
    // while preserving genuine market breakouts and volatile candles where adjacent bars confirm the move.
    const spacings = [];
    for (let i = 1; i < Math.min(cleaned.length, 30); i++) {
        const dt = cleaned[i].time - cleaned[i - 1].time;
        if (dt > 0) spacings.push(dt);
    }
    const medSpacing = computeMedian(spacings);
    const isIntraday = !Number.isFinite(medSpacing) || medSpacing < 86400;

    if (isIntraday) {
        const m = cleaned.length;
        const maxContGap = Number.isFinite(medSpacing) && medSpacing > 0 ? medSpacing * 4 : 1800;

        // Pass 3a: Repair impossible giant intraday candle bodies / disconnected opens & closes
        // (including multi-bar flat-ceiling scale-mismatch towers like 2 consecutive giant red bars
        // opening +1% above prev.close and immediately closing back at prev.close)
        for (let i = 0; i < m; i++) {
            const cur = cleaned[i];
            const prev = i > 0 ? cleaned[i - 1] : null;
            const next = i + 1 < m ? cleaned[i + 1] : null;
            const winStart = Math.max(0, i - 10);
            const winEnd = Math.min(m - 1, i + 10);
            const neighborRanges = [];
            for (let j = winStart; j <= winEnd; j++) {
                if (j === i) continue;
                const r = cleaned[j].high - cleaned[j].low;
                if (Number.isFinite(r) && r > 0) neighborRanges.push(r);
            }
            const refPrice = (prev && prev.close > 0) ? prev.close : ((cur.open + cur.close) / 2);
            const rawMedRange = computeMedian(neighborRanges);
            const medRange = Number.isFinite(rawMedRange) && rawMedRange > 0
                ? Math.max(rawMedRange, refPrice * 0.0004)
                : refPrice * 0.0012;

            if (medRange / refPrice > 0.025) continue;

            const isPrevContinuous = Boolean(prev && (cur.time - prev.time) > 0 && (cur.time - prev.time) <= maxContGap);
            const isNextContinuous = Boolean(next && (next.time - cur.time) > 0 && (next.time - cur.time) <= maxContGap);
            const maxOpenGap = Math.max(medRange * 3.2, refPrice * 0.0045);
            const maxBodyJump = Math.max(medRange * 4.8, refPrice * 0.009);

            if (isPrevContinuous) {
                const openJump = Math.abs(cur.open - prev.close);
                const closeJump = Math.abs(cur.close - prev.close);

                // Glitched disconnected open with normal close (giant solid tower hanging up/down from prev.close)
                if (openJump > maxOpenGap && closeJump <= Math.max(medRange * 3.0, refPrice * 0.0045)) {
                    const prevOpenWasLow = cur.open < cur.close;
                    cur.open = prev.close;
                    if (prevOpenWasLow && cur.low < Math.min(cur.open, cur.close) - medRange * 1.5) {
                        cur.low = Math.min(cur.open, cur.close);
                    }
                    if (!prevOpenWasLow && cur.high > Math.max(cur.open, cur.close) + medRange * 1.5) {
                        cur.high = Math.max(cur.open, cur.close);
                    }
                } else if (closeJump > maxBodyJump && openJump <= maxOpenGap) {
                    // Normal open with isolated glitched close that immediately reverts (or extreme last-bar glitch)
                    const nextReverted = isNextContinuous && Math.abs(next.close - prev.close) <= maxOpenGap;
                    const extremeLastBar = (i === m - 1) && closeJump > Math.max(medRange * 6.0, refPrice * 0.015);
                    if (nextReverted || extremeLastBar) {
                        const prevCloseWasHigh = cur.close > cur.open;
                        cur.close = cur.open;
                        if (prevCloseWasHigh) cur.high = Math.max(cur.open, cur.close);
                        else cur.low = Math.min(cur.open, cur.close);
                    }
                } else if (openJump > maxBodyJump && closeJump > maxBodyJump && isNextContinuous) {
                    // Entire isolated bar shifted far off-scale while prev & next stayed together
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

        // Pass 3b: Clamp freak intraday wick spikes (using neighbor BODY confirmation so consecutive fake wicks never confirm each other)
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
            const neighborRanges = [];
            for (let j = winStart; j <= winEnd; j++) {
                if (j === i) continue;
                const r = cleaned[j].high - cleaned[j].low;
                if (Number.isFinite(r) && r > 0) neighborRanges.push(r);
            }
            const rawMedRange = computeMedian(neighborRanges);
            const medRange = Number.isFinite(rawMedRange) && rawMedRange > 0
                ? Math.max(rawMedRange, bodyRef * 0.0004)
                : bodyRef * 0.0012;

            // Only apply tight intraday wick guard when surrounding bars are normal intraday volatility (< 2.5%)
            if (medRange / bodyRef > 0.025) continue;

            const maxNormalWick = Math.max(medRange * 3.0, body * 3.5, bodyRef * 0.0025);
            const clampWickCap = Math.max(medRange * 1.25, body * 1.0, bodyRef * 0.001);

            const upperWick = cur.high - bodyTop;
            if (upperWick > maxNormalWick) {
                const confirmLevel = bodyTop + upperWick * 0.40;
                const prevConfirmed = prev && Math.max(prev.open, prev.close) >= confirmLevel;
                const nextConfirmed = next && Math.max(next.open, next.close) >= confirmLevel;
                if (!prevConfirmed && !nextConfirmed) {
                    cur.high = bodyTop + Math.min(upperWick, clampWickCap);
                }
            }

            const lowerWick = bodyBot - cur.low;
            if (lowerWick > maxNormalWick) {
                const confirmLevel = bodyBot - lowerWick * 0.40;
                const prevConfirmed = prev && Math.min(prev.open, prev.close) <= confirmLevel;
                const nextConfirmed = next && Math.min(next.open, next.close) <= confirmLevel;
                if (!prevConfirmed && !nextConfirmed) {
                    cur.low = Math.max(bodyRef * 0.5, bodyBot - Math.min(lowerWick, clampWickCap));
                }
            }
        }
    }

    return cleaned;
}

/**
 * Checks whether an ISO expiry date (YYYY-MM-DD) is still active for a segment,
 * automatically rolling forward once the exchange closes on expiry day
 * (15:30 IST for NSE/BSE, 23:30 IST for MCX, 23:59 IST fallback for global).
 */
export function isExpiryStillActive(expiryIso, segment = 'NSE_BSE', nowMs = Date.now()) {
    const exp = String(expiryIso || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(exp)) return true;
    const istOffsetMs = 5.5 * 60 * 60 * 1000;
    const istDate = new Date(Number(nowMs) + istOffsetMs);
    const todayIso = istDate.toISOString().slice(0, 10);
    if (exp > todayIso) return true;
    if (exp < todayIso) return false;
    const istMinutes = istDate.getUTCHours() * 60 + istDate.getUTCMinutes();
    const seg = String(segment || '').toUpperCase();
    const closeMinutes = seg === 'MCX'
        ? (23 * 60 + 30)
        : (seg === 'GLOBAL' || seg === 'COMEX' || seg === 'NASDAQ' || seg === 'HKEX' ? (23 * 60 + 55) : (15 * 60 + 30));
    return istMinutes < closeMinutes;
}

/**
 * Pure automatic expiry rollover resolver used across NIFTY 50, SENSEX, BANK NIFTY,
 * GOLD, GOLD MINI, SILVER, SILVER MINI, COMEX GOLD ($), COMEX SILVER ($), NASDAQ & HANG SENG.
 * Filters out any expired contracts (< todayIso or past exchange close on expiry day) and
 * automatically selects the current active applicable expiry whenever savedId is empty,
 * legacy SPOT/FRONT/AUTO, expired, or disappeared.
 */
export function resolveAutoRolloverContract(contracts, savedId, todayIso, opts = {}) {
    const list = Array.isArray(contracts) ? contracts : [];
    const today = String(todayIso || '').trim();
    const segment = opts.segment || 'NSE_BSE';
    const useClockCutoff = Number.isFinite(opts.nowMs);
    const isIso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim());

    const isStillValid = (exp) => {
        if (!isIso(exp)) return true;
        if (useClockCutoff) return isExpiryStillActive(exp, segment, opts.nowMs);
        return !today || exp >= today;
    };

    const activeContracts = list.filter(c => {
        if (!c) return false;
        const exp = String(c.expiry || c.id || '').trim();
        return isStillValid(exp);
    });

    if (activeContracts.length === 0) {
        return { contract: list[0] || null, activeContracts: list, rolledOver: false };
    }

    const savedClean = String(savedId || '').trim();
    const isLegacyAutoToken = !savedClean || savedClean === 'AUTO' || savedClean === 'SPOT' || savedClean === 'FRONT';
    const savedExpired = isIso(savedClean) && !isStillValid(savedClean);

    if (isLegacyAutoToken || savedExpired) {
        return {
            contract: activeContracts[0],
            activeContracts,
            rolledOver: Boolean(savedExpired || (savedClean && savedClean !== String(activeContracts[0]?.id || '')))
        };
    }

    const matched = activeContracts.find(c => String(c.id) === savedClean || String(c.expiry) === savedClean);
    if (matched) {
        return { contract: matched, activeContracts, rolledOver: false };
    }

    // Saved contract is no longer active -> auto-roll to the new current active expiry
    return {
        contract: activeContracts[0],
        activeContracts,
        rolledOver: true
    };
}

/**
 * Orders MCX commodity contracts so official standard benchmark contracts
 * (e.g. GOLD 1kg / SILVER 30kg) ALWAYS come before Mini contracts (GOLDM / SILVERM),
 * even when a Mini contract has an earlier expiry date.
 * Within benchmark and within Mini, contracts are ordered by earliest expiry ascending.
 */
export function orderMcxContractsBenchmarkFirst(contracts, baseSymbol = 'GOLD') {
    const base = String(baseSymbol || '').trim().toUpperCase();
    const list = Array.isArray(contracts) ? contracts : [];
    const byKey = new Map();

    for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (!c) continue;
        const price = Number(c.price);
        const expiry = String(c.expiry || c.id || '').trim();
        if (!Number.isFinite(price) || price <= 0 || !expiry) continue;
        const contractSymbol = String(c.contractSymbol || base).trim().toUpperCase();
        const isStandard = contractSymbol === base;
        const isTen = contractSymbol === `${base}TEN`;
        // Deduplicate: if both standard & mini/ten exist on the exact same expiry date, keep standard benchmark
        const existing = byKey.get(expiry);
        if (!existing || (isStandard && !existing._isStandard)) {
            byKey.set(expiry, { ...c, contractSymbol, expiry, _isStandard: isStandard, _isTen: isTen });
        }
    }

    const ordered = Array.from(byKey.values()).sort((a, b) => {
        if (a._isStandard !== b._isStandard) return a._isStandard ? -1 : 1;
        return a.expiry.localeCompare(b.expiry);
    });

    let markedCurrent = false;
    return ordered.map(({ _isStandard, _isTen, ...rest }) => {
        const isCurrentBenchmark = !markedCurrent && (_isStandard || ordered.every(x => !x._isStandard));
        if (isCurrentBenchmark) markedCurrent = true;
        const label = _isStandard
            ? (isCurrentBenchmark ? `${rest.expiry} ★` : rest.expiry)
            : (_isTen ? `${rest.expiry} (10g)` : `${rest.expiry} (Mini)`);
        return {
            ...rest,
            id: rest.expiry,
            label,
            isCurrentBenchmark
        };
    });
}

/**
 * Pure real-time MCX live tick engine:
 * - Always snaps immediately to exact official MCX trade price whenever MCX prints a new trade (`mcxChanged`).
 * - While MCX is OPEN, applies live international bullion (XAU/USD or XAG/USD) × USD/INR micro-delta
 *   between official MCX prints (clamped strictly within ±0.35% of the official MCX print and softly
 *   bounded by live MCX bid/ask when available), so Gold & Silver update live every second without ever
 *   drifting away from the real MCX current-expiry price.
 * - When MCX is CLOSED, returns exact official MCX last traded close with zero drift.
 */
export function computeLiveMcxParityTick({
    mcxPrice,
    mcxPrevClose,
    mcxBid,
    mcxAsk,
    mcxState,
    basePrice,
    baseFactor,
    currentFactor,
    mcxChanged,
    maxDriftPct = 0.0035
}) {
    const officialPrice = Number(mcxPrice);
    if (!Number.isFinite(officialPrice) || officialPrice <= 0) return null;
    const prev = (Number.isFinite(Number(mcxPrevClose)) && Number(mcxPrevClose) > 0)
        ? Number(mcxPrevClose)
        : officialPrice;

    if (String(mcxState || '').toUpperCase() !== 'OPEN' || mcxChanged) {
        const snapped = Math.round(officialPrice);
        const chg = Math.round((snapped - prev) * 100) / 100;
        const pct = prev > 0 ? Math.round((chg / prev) * 10000) / 100 : 0;
        return { price: snapped, prevClose: prev, change: chg, changePercent: pct, mode: mcxChanged ? 'MCX_PRINT' : 'MCX_CLOSED' };
    }

    const anchorPrice = (Number.isFinite(Number(basePrice)) && Number(basePrice) > 0) ? Number(basePrice) : officialPrice;
    const bFac = Number(baseFactor);
    const cFac = Number(currentFactor);
    let livePrice = anchorPrice;

    if (Number.isFinite(bFac) && bFac > 0 && Number.isFinite(cFac) && cFac > 0) {
        const rawRatio = cFac / bFac;
        if (Number.isFinite(rawRatio) && Math.abs(rawRatio - 1) <= 0.02) {
            const clampedRatio = Math.max(1 - maxDriftPct, Math.min(1 + maxDriftPct, rawRatio));
            livePrice = anchorPrice * clampedRatio;
        }
    }

    // If live MCX orderbook bid/ask is tight and valid, keep parity anchored near the real MCX book spread
    const bid = Number(mcxBid);
    const ask = Number(mcxAsk);
    if (Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid) {
        const spreadPct = (ask - bid) / anchorPrice;
        if (spreadPct <= 0.01) {
            const bookLow = Math.min(anchorPrice, bid) - anchorPrice * 0.0015;
            const bookHigh = Math.max(anchorPrice, ask) + anchorPrice * 0.0015;
            livePrice = Math.max(bookLow, Math.min(bookHigh, livePrice));
        }
    }

    const rounded = Math.round(livePrice);
    const chg = Math.round((rounded - prev) * 100) / 100;
    const pct = prev > 0 ? Math.round((chg / prev) * 10000) / 100 : 0;
    return { price: rounded, prevClose: prev, change: chg, changePercent: pct, mode: 'MCX_LIVE_PARITY' };
}

/**
 * Resolves INR metal (GOLD_INR / SILVER_INR) scaling factor, livePrice, and prevClose
 * with multi-tier fallbacks so USD COMEX candles are NEVER returned unscaled for INR symbols.
 * Prefers live MCX benchmark snapshot (`snapItem`) when available so candles stay 100% locked
 * to the Market Ribbon & WebSocket stream.
 */
export function resolveInrMetalScaling({
    symbol,
    comexRef,
    mcxRes,
    snapItem,
    lastKnownInrPrice,
    liveFxPrice,
    snapUsdInrPrice,
    yahooFxPrice,
    metaPrevClose
}) {
    const symUpper = String(symbol || '').toUpperCase();
    const isGold = symUpper === 'GOLD_INR' || symUpper === 'GOLDM_INR';
    const gramsMultiplier = isGold ? (10 / 31.1034768) : (1000 / 31.1034768);
    const indiaDutyMultiplier = 1.092; // India customs duty + GST landed parity (matches live-market.js)
    const refUsd = Number(comexRef);

    // 1. Best live INR price: prefer authoritative live-market MCX benchmark snapshot first,
    //    then direct MCX benchmark probe, then recent last-known MCX anchor so transient hiccups
    //    NEVER drop scale by ~8.5% to duty-free COMEX parity!
    const snapPrice = Number(snapItem?.price);
    const snapSource = String(snapItem?.source || '');
    const snapIsMcx = Number.isFinite(snapPrice) && snapPrice > 0 && /MCX/i.test(snapSource);
    const mcxPrice = Number(mcxRes?.price);
    const cachedInr = Number(lastKnownInrPrice);
    const bestInrPrice = snapIsMcx
        ? snapPrice
        : ((Number.isFinite(mcxPrice) && mcxPrice > 0)
            ? mcxPrice
            : ((Number.isFinite(snapPrice) && snapPrice > 0)
                ? snapPrice
                : ((Number.isFinite(cachedInr) && cachedInr > 0) ? cachedInr : null)));

    // 2. Best USD/INR FX rate
    const fxCandidates = [liveFxPrice, snapUsdInrPrice, yahooFxPrice];
    let fxRate = null;
    for (const c of fxCandidates) {
        const n = Number(c);
        if (Number.isFinite(n) && n > 50 && n < 200) {
            fxRate = n;
            break;
        }
    }

    let scaleFactor = null;
    let resolvedLivePrice = null;

    if (bestInrPrice && Number.isFinite(refUsd) && refUsd > 0) {
        scaleFactor = bestInrPrice / refUsd;
        resolvedLivePrice = bestInrPrice;
    } else if (fxRate) {
        scaleFactor = fxRate * gramsMultiplier * indiaDutyMultiplier;
        resolvedLivePrice = (Number.isFinite(refUsd) && refUsd > 0) ? refUsd * scaleFactor : null;
    } else {
        // Absolute last-resort safe landed parity fallback so USD prices never leak into an INR chart
        const safeFallbackFx = 85.0;
        scaleFactor = safeFallbackFx * gramsMultiplier * indiaDutyMultiplier;
        resolvedLivePrice = (Number.isFinite(refUsd) && refUsd > 0) ? refUsd * scaleFactor : null;
    }

    // 3. Resolve INR prevClose (NEVER return unscaled USD prevClose!)
    const snapPrev = Number(snapItem?.prevClose);
    const mcxPrev = Number(mcxRes?.prevClose);
    const metaPrevNum = Number(metaPrevClose);
    let resolvedPrevClose = null;
    if (snapIsMcx && Number.isFinite(snapPrev) && snapPrev > 0 && isPriceScaleConsistent(snapPrev, resolvedLivePrice, 0.5, 2.0)) {
        resolvedPrevClose = snapPrev;
    } else if (Number.isFinite(mcxPrev) && mcxPrev > 0 && isPriceScaleConsistent(mcxPrev, resolvedLivePrice, 0.5, 2.0)) {
        resolvedPrevClose = mcxPrev;
    } else if (Number.isFinite(snapPrev) && snapPrev > 0 && isPriceScaleConsistent(snapPrev, resolvedLivePrice, 0.5, 2.0)) {
        resolvedPrevClose = snapPrev;
    } else if (Number.isFinite(metaPrevNum) && metaPrevNum > 0 && scaleFactor) {
        resolvedPrevClose = metaPrevNum * scaleFactor;
    } else {
        resolvedPrevClose = resolvedLivePrice;
    }

    return {
        scaleFactor,
        livePrice: resolvedLivePrice,
        prevClose: resolvedPrevClose
    };
}

