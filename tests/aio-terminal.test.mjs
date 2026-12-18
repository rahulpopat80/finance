import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const src = fs.readFileSync(path.resolve('aio-strategy-engine.js'), 'utf8');
const sandbox = { window: {}, globalThis: {} };
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.runInNewContext(src, sandbox);
const eng = sandbox.RahulAioEngine;

function makeIstTime(y, m, d, hh, mm) {
    const istOffsetMs = 5.5 * 3600 * 1000;
    return Math.floor((Date.UTC(y, m - 1, d, hh, mm, 0) - istOffsetMs) / 1000);
}

function makeTrending2DayCandles({
    basePrice = 1000,
    direction = 'BULL',
    rvolBurst = 2.8,
    stepPct = 0.0022
} = {}) {
    const candles = [];
    const prevStart = makeIstTime(2026, 12, 13, 9, 15);
    const todayStart = makeIstTime(2026, 12, 14, 9, 15);
    const sign = direction === 'BEAR' ? -1 : 1;

    // Previous day (24 bars)
    let p = basePrice * (direction === 'BULL' ? 0.996 : 1.004);
    for (let i = 0; i < 24; i++) {
        const o = p;
        const c = o + ((i % 2 === 0 ? 1 : -1) * basePrice * 0.0007);
        const h = Math.max(o, c) + basePrice * 0.0008;
        const l = Math.min(o, c) - basePrice * 0.0008;
        candles.push({ time: prevStart + i * 300, open: o, high: h, low: l, close: c, volume: 100000 });
        p = c;
    }

    // Today (45 bars: 0..2 ORB 9:15-9:25, 3..21 coil, 22..44 strong directional breakout)
    p = basePrice * (direction === 'BULL' ? 0.998 : 1.002);
    for (let i = 0; i < 45; i++) {
        const o = p;
        let drift = 0;
        let vol = 100000;
        if (i < 3) {
            drift = (i % 2 === 0 ? 1 : -1) * basePrice * 0.0004;
        } else if (i < 22) {
            drift = (i % 2 === 0 ? 1 : -1) * basePrice * 0.0005;
        } else {
            drift = sign * basePrice * stepPct;
            vol = Math.round(100000 * rvolBurst);
        }
        const c = Math.max(1, o + drift);
        const h = Math.max(o, c) + basePrice * 0.0006;
        const l = Math.max(0.5, Math.min(o, c) - basePrice * 0.0006);
        candles.push({ time: todayStart + i * 300, open: o, high: h, low: l, close: c, volume: vol });
        p = c;
    }
    return candles;
}

test('Module 1 MCX Intraday: fires strict 100% confluence ATM CALL (CE) & computes ordered option levels', () => {
    const candles = makeTrending2DayCandles({ basePrice: 125200, direction: 'BULL', stepPct: 0.002 });
    const ocData = {
        spot: 125200,
        expiry: '2027-01-05',
        rows: [
            { strike: 125000, ceLtp: 1620.00, peLtp: 1480.00 },
            { strike: 125500, ceLtp: 1380.00, peLtp: 1690.00 }
        ]
    };
    const res = eng.analyzeMcxIntraday('GOLDM', candles, {
        expiry: '2027-01-05',
        ocData,
        nowMs: makeIstTime(2026, 12, 14, 19, 30) * 1000
    });

    assert.equal(res.module, 'MCX');
    assert.equal(res.symbolCode, 'GOLDM');
    assert.equal(res.session.text, 'HIGH MOMENTUM / PRIME TIME');
    assert.ok(res.signals.length >= 1, 'Expected at least 1 MCX ATM CE signal');

    const sig = res.signals[0];
    assert.equal(sig.actionLabel, 'BUY CALL (CE)');
    assert.equal(sig.direction, 'BUY');
    assert.equal(sig.isOptionPremium, true);
    assert.equal(sig.optType, 'CE');
    assert.match(sig.scriptName, /^GOLDM \d{2}[A-Z]{3}\d{4} \d+ CE \(Lot = 10\)$/);
    assert.ok(sig.sl1 === sig.sl2 && sig.sl1 < sig.entry, 'Single SL < Entry for ATM option');
    assert.ok(sig.entry < sig.tgt1 && sig.tgt1 < sig.tgt2, 'Entry < Tgt1 < Tgt2 for ATM option');
    assert.ok(sig.sl1 >= Math.round(sig.entry * 0.80) - 1, 'SL must respect 20% option premium cap');
    assert.ok(sig.possibilityPct >= 65 && sig.possibilityPct <= 95, 'Possibility clamped 65-95%');
});

test('Module 1 MCX Session Badges: Low Volume (12-4 PM) vs Prime Time (5:30-10:30 PM)', () => {
    const lowVol = eng.getMcxSessionBadge(makeIstTime(2026, 12, 14, 13, 45) * 1000);
    const prime = eng.getMcxSessionBadge(makeIstTime(2026, 12, 14, 20, 0) * 1000);
    assert.equal(lowVol.text, 'LOW VOLUME / SIDEWAYS RISK');
    assert.equal(prime.text, 'HIGH MOMENTUM / PRIME TIME');
});

test('Module 2 Index CE-PE: auto-selects ATM Option Contract, uses Option Premium & enforces 20% max SL2 cap', () => {
    const candles = makeTrending2DayCandles({ basePrice: 84600, direction: 'BEAR', stepPct: 0.0024 });
    const ocData = {
        spot: 84600,
        expiry: '2027-02-26',
        rows: [
            { strike: 84600, ceLtp: 420.50, peLtp: 385.25 },
            { strike: 84500, ceLtp: 475.00, peLtp: 340.10 }
        ]
    };
    const res = eng.analyzeIndexIntradayCePe('SENSEX', candles, {
        ocData,
        nowMs: makeIstTime(2026, 12, 14, 10, 15) * 1000
    });

    assert.equal(res.module, 'INDEX');
    assert.equal(res.symbolCode, 'SENSEX');
    assert.equal(res.session.text, 'PRIME TIME');
    assert.ok(res.signals.length >= 1, 'Expected at least 1 SENSEX PE signal');

    const sig = res.signals[0];
    assert.equal(sig.actionLabel, 'BUY PUT (PE)');
    assert.equal(sig.optType, 'PE');
    assert.equal(sig.isOptionPremium, true);
    assert.match(sig.scriptName, /^SENSEX \d{2}[A-Z]{3}\d{4} \d+ PE \(Lot = 20\)$/);
    // Max 20% premium SL floor on single integer SL
    assert.ok(sig.sl1 >= Math.round(sig.entry * 0.80) - 1, 'SL must not exceed 20% option premium risk');
    assert.ok(sig.tgt1 > sig.entry && sig.tgt2 > sig.tgt1, 'Option buyer targets must be above entry premium');
});

test('Module 2 Index Session & Expiry Badges: Prime Time, Chop Zone & High Theta Decay', () => {
    assert.equal(eng.getIndexSessionBadge(makeIstTime(2026, 12, 14, 10, 0) * 1000, false).text, 'PRIME TIME');
    assert.equal(eng.getIndexSessionBadge(makeIstTime(2026, 12, 14, 12, 15) * 1000, false).text, 'CHOP ZONE');
    assert.equal(eng.getIndexSessionBadge(makeIstTime(2026, 12, 14, 14, 15) * 1000, false).text, 'HIGH THETA DECAY - BOOK AT TGT 1');
});

test('Module 3 NSE Pre-Screen & Circuit Limit Guardrail excludes stocks within 1.5% of circuit band', () => {
    const nearUpper5 = eng.evaluateNsePreScreen({
        symbol: 'SUZLON',
        dailyVolume: 25000000,
        price: 104.25,
        prevClose: 100,
        atr14Pct: 4.5,
        circuitBandPct: 5
    });
    assert.equal(nearUpper5.passed, false);
    assert.equal(nearUpper5.passCircuit, false);
    assert.equal(nearUpper5.nearCircuit, true);

    const lowAtr = eng.evaluateNsePreScreen({
        symbol: 'HDFCBANK',
        dailyVolume: 12000000,
        price: 1750,
        prevClose: 1740,
        atr14Pct: 2.1,
        circuitBandPct: 10
    });
    assert.equal(lowAtr.passed, false);
    assert.equal(lowAtr.passAtr, false);

    const cleanStock = eng.evaluateNsePreScreen({
        symbol: 'TATAMOTORS',
        dailyVolume: 18000000,
        price: 795,
        prevClose: 780,
        atr14Pct: 3.4,
        circuitBandPct: 10
    });
    assert.equal(cleanStock.passed, true);
    assert.equal(cleanStock.passCircuit, true);
});

test('Module 3 NSE Stock Intraday: enforces RVOL >= 2.0, 15m ORB breakout, outputs ATM CE/PE option & blocks circuit stocks', () => {
    const candles = makeTrending2DayCandles({ basePrice: 800, direction: 'BULL', rvolBurst: 2.8, stepPct: 0.0022 });
    const ocData = {
        spot: 800,
        expiry: '2026-12-31',
        rows: [
            { strike: 800, ceLtp: 22.50, peLtp: 19.80 },
            { strike: 810, ceLtp: 17.40, peLtp: 25.10 }
        ]
    };
    const passRes = eng.analyzeNseStockIntraday({
        symbol: 'TATAMOTORS',
        dailyVolume: 18000000,
        price: 800,
        prevClose: 790,
        atr14Pct: 3.4,
        circuitBandPct: 10
    }, candles, { ocData, nowMs: makeIstTime(2026, 12, 14, 10, 15) * 1000 });

    assert.equal(passRes.session.text, 'PRIME ORB WINDOW');
    assert.ok(passRes.signals.length >= 1, 'Expected valid NSE ATM option breakout signal');
    const sig = passRes.signals[0];
    assert.equal(sig.actionLabel, 'BUY CALL (CE)');
    assert.equal(sig.isOptionPremium, true);
    assert.equal(sig.optType, 'CE');
    assert.match(sig.scriptName, /^TATAMOTORS \d{2}[A-Z]{3}\d{4} \d+ CE \(Lot = \d+\)$/);
    assert.ok(sig.sl1 === sig.sl2 && sig.sl1 < sig.entry);
    assert.ok(sig.tgt1 > sig.entry && sig.tgt2 > sig.tgt1);
    assert.ok(sig.sl1 >= Math.round(sig.entry * 0.80) - 1, 'NSE option SL must respect 20% cap');

    // Same candles with near-circuit stock MUST produce 0 signals
    const blockedRes = eng.analyzeNseStockIntraday({
        symbol: 'SUZLON',
        dailyVolume: 25000000,
        price: 104.5,
        prevClose: 100,
        atr14Pct: 4.5,
        circuitBandPct: 5
    }, candles);
    assert.equal(blockedRes.signals.length, 0);
});

test('Module 3 NSE Session Badges: ORB Recording, Prime ORB Window, Auto Square-Off & Market Closed', () => {
    assert.equal(eng.getNseSessionBadge(makeIstTime(2026, 12, 14, 9, 20) * 1000).text, 'RECORDING ORB (NO TRADES)');
    assert.equal(eng.getNseSessionBadge(makeIstTime(2026, 12, 14, 10, 10) * 1000).text, 'PRIME ORB WINDOW');
    assert.equal(eng.getNseSessionBadge(makeIstTime(2026, 12, 14, 15, 10) * 1000).text, 'AUTO SQUARE-OFF WARNING');
    assert.equal(eng.getNseSessionBadge(makeIstTime(2026, 12, 14, 19, 0) * 1000).text, 'MARKET CLOSED (LTP FROZEN)');
});

test('Segment Market Open Hours: freezes NSE/INDEX after 15:30 IST & weekends, keeps MCX open till 23:30 IST weekdays', () => {
    // Mon 14 Dec 2026 11:00 IST -> Both OPEN
    const monMorning = makeIstTime(2026, 12, 14, 11, 0) * 1000;
    assert.equal(eng.isSegmentMarketOpen('NSE', monMorning), true);
    assert.equal(eng.isSegmentMarketOpen('INDEX', monMorning), true);
    assert.equal(eng.isSegmentMarketOpen('MCX', monMorning), true);

    // Mon 14 Dec 2026 19:30 IST -> NSE/INDEX CLOSED, MCX OPEN
    const monEvening = makeIstTime(2026, 12, 14, 19, 30) * 1000;
    assert.equal(eng.isSegmentMarketOpen('NSE', monEvening), false);
    assert.equal(eng.isSegmentMarketOpen('INDEX', monEvening), false);
    assert.equal(eng.isSegmentMarketOpen('MCX', monEvening), true);

    // Sun 13 Dec 2026 12:00 IST -> All CLOSED
    const sundayNoon = makeIstTime(2026, 12, 13, 12, 0) * 1000;
    assert.equal(eng.isSegmentMarketOpen('NSE', sundayNoon), false);
    assert.equal(eng.isSegmentMarketOpen('INDEX', sundayNoon), false);
    assert.equal(eng.isSegmentMarketOpen('MCX', sundayNoon), false);
});

test('Immutable One-Way Result Locking: SL HIT can NEVER flip to Target, TGT 1 can NEVER flip to SL, CLOSED market NEVER changes status', () => {
    const baseSig = {
        direction: 'BUY',
        isOptionPremium: true,
        optType: 'CE',
        spotEntry: 1000,
        entry: 100,
        tgt1: 115,
        tgt2: 130,
        sl1: 90,
        sl2: 82,
        status: 'RUNNING',
        resultLocked: false
    };

    // 1) Closed market MUST NOT change status even if tick exceeds TGT 2 or drops below SL 2
    assert.equal(eng.evaluateLiveTickStatus(baseSig, 145, false), 'RUNNING');
    assert.equal(eng.evaluateLiveTickStatus(baseSig, 70, false), 'RUNNING');

    // 2) Once SL HIT triggers, a subsequent spike to 160 (above TGT 2) MUST stay SL HIT forever!
    const slHitSig = { ...baseSig, status: eng.evaluateLiveTickStatus(baseSig, 89, true) };
    assert.equal(slHitSig.status, 'SL HIT');
    assert.equal(eng.isTerminalLockedStatus(slHitSig.status), true);
    assert.equal(eng.evaluateLiveTickStatus(slHitSig, 160, true), 'SL HIT');
    assert.equal(eng.evaluateLiveTickStatus(slHitSig, 120, true), 'SL HIT');

    // 3) Dropping deeper to 80 MUST also lock at SL HIT forever!
    const slDeepHitSig = { ...baseSig, status: eng.evaluateLiveTickStatus(baseSig, 80, true) };
    assert.equal(slDeepHitSig.status, 'SL HIT');
    assert.equal(eng.evaluateLiveTickStatus(slDeepHitSig, 160, true), 'SL HIT');

    // 4) Once TGT 1 HIT triggers, drop below SL MUST stay TGT 1 HIT (never flip to SL), while rally to 132 upgrades to TGT 2 HIT & locks!
    const tgt1HitSig = { ...baseSig, status: eng.evaluateLiveTickStatus(baseSig, 118, true) };
    assert.equal(tgt1HitSig.status, 'TGT 1 HIT');
    assert.equal(eng.evaluateLiveTickStatus(tgt1HitSig, 75, true), 'TGT 1 HIT');
    const tgt2HitSig = { ...tgt1HitSig, status: eng.evaluateLiveTickStatus(tgt1HitSig, 132, true) };
    assert.equal(tgt2HitSig.status, 'TGT 2 HIT');
    assert.equal(eng.evaluateLiveTickStatus(tgt2HitSig, 70, true), 'TGT 2 HIT');

    // 5) Candle sequence: bar 1 triggers SL, bar 2 moons above TGT 2 -> outcome MUST lock at SL HIT!
    const whipCandles = [
        { time: 1000, open: 1000, high: 1005, low: 998, close: 1000, volume: 1000 }, // signal bar
        { time: 1300, open: 1000, high: 1002, low: 975, close: 980, volume: 1000 },  // drops ~25 spot -> -13 prem -> lo ~87 <= SL (90)
        { time: 1600, open: 980, high: 1090, low: 980, close: 1085, volume: 1000 }   // rallies huge -> above TGT 2
    ];
    const evalOut = eng.evaluateSignalOutcomeFromCandles({ ...baseSig }, whipCandles, 0);
    assert.equal(evalOut.status, 'SL HIT');
    assert.equal(evalOut.resultLocked, true);
});

test('Tab 4 Master Signal Log: Pinning locks row strictly to very top above newer unpinned signals & exports valid CSV', () => {
    const signals = [
        { id: 's1', module: 'MCX', timestampMs: 1000, dateStr: '14-12-2026', timeStr: '09:45:00 IST', scriptName: 'GOLDM FUT', actionLabel: 'STRONG BUY', pointsTargeted: 150, entry: 77000, liveLtp: 77100, tgt1: 77150, tgt2: 77300, sl1: 76900, sl2: 76800, status: 'RUNNING', possibilityPct: 84 },
        { id: 's2', module: 'INDEX', timestampMs: 2000, dateStr: '14-12-2026', timeStr: '10:05:00 IST', scriptName: 'NIFTY 24DEC2026 24500 CE', actionLabel: 'BUY CALL (CE)', pointsTargeted: 22, entry: 180, liveLtp: 205, tgt1: 202, tgt2: 220, sl1: 165, sl2: 148, status: 'TGT 1 HIT', possibilityPct: 88 },
        { id: 's3', module: 'NSE', timestampMs: 3000, dateStr: '14-12-2026', timeStr: '10:25:00 IST', scriptName: 'TATAMOTORS EQ', actionLabel: 'STRONG BUY', pointsTargeted: 9.5, entry: 795, liveLtp: 799, tgt1: 804.5, tgt2: 811, sl1: 791, sl2: 788.6, status: 'RUNNING', possibilityPct: 79 }
    ];

    // Pin oldest signal s1 -> MUST jump to index 0 above newer s3 and s2
    const pinned = new Set(['s1']);
    const sorted = eng.sortMasterSignalsWithPins(signals, pinned);
    assert.equal(sorted[0].id, 's1');
    assert.equal(sorted[1].id, 's3');
    assert.equal(sorted[2].id, 's2');

    // Filter PINNED returns only s1
    const pinnedOnly = eng.filterMasterSignals(signals, 'PINNED', pinned);
    assert.equal(pinnedOnly.length, 1);
    assert.equal(pinnedOnly[0].id, 's1');

    // CSV contains header + 3 rows with Pinned=YES on first data row
    const csv = eng.buildMasterSignalsCsv(signals, pinned);
    const lines = csv.split('\n');
    assert.equal(lines.length, 4);
    assert.ok(lines[0].includes('Pinned,Date,Time,Script'));
    assert.ok(lines[1].startsWith('YES,14-12-2026,09:45:00 IST,GOLDM FUT'));
});

test('Movable Window SVG Connector Anchor picks nearest edge point accurately', () => {
    const rect = { left: 20, top: 20, right: 320, bottom: 220, width: 300, height: 200 };
    const anchorRight = eng.computeNearestCardAnchor(rect, 600, 120);
    assert.equal(anchorRight.x, 320);
    assert.equal(anchorRight.y, 120);

    const anchorBottom = eng.computeNearestCardAnchor(rect, 170, 400);
    assert.equal(anchorBottom.x, 170);
    assert.equal(anchorBottom.y, 220);
});

test('MCX Expiry Formatter maps ISO expiry dates to authentic MCX contract names', () => {
    const gm = eng.formatMcxExpiryContract('GOLDM', '2027-01-05');
    assert.equal(gm.symbolCode, 'GOLDM');
    assert.equal(gm.expiryToken, '05JAN2027');
    assert.equal(gm.contractName, 'GOLDM 05JAN2027 FUT');

    const sm = eng.formatMcxExpiryContract('SILVERM', '2027-02-26');
    assert.equal(sm.expiryToken, '26FEB2027');
    assert.equal(sm.contractName, 'SILVERM 26FEB2027 FUT');
});

test('computeLiveAtmOptionLtp anchors to live Option Chain ATM strike LTP and applies real Greek Delta on 3x/sec spot moves', () => {
    const silverOc = {
        symbol: 'SILVERM',
        spotPrice: 151200,
        expiry: '2026-12-28',
        rows: [
            { strike: 151000, ceLtp: 5766.5, peLtp: 5582.5, ceDelta: 0.52, peDelta: -0.48, isAtm: true },
            { strike: 153000, ceLtp: 4720.0, peLtp: 6620.0, ceDelta: 0.42, peDelta: -0.58 }
        ]
    };

    // Exact match when spot hasn't moved
    assert.equal(eng.computeLiveAtmOptionLtp({
        ocData: silverOc,
        optStrike: 153000,
        optType: 'PE',
        liveSpot: 151200,
        moduleType: 'MCX'
    }), 6620);

    // Underlying drops by ₹20 -> PE (delta -0.58) rises by +₹11.60 -> ₹6,631.60
    assert.equal(eng.computeLiveAtmOptionLtp({
        ocData: silverOc,
        optStrike: 153000,
        optType: 'PE',
        liveSpot: 151180,
        moduleType: 'MCX'
    }), 6631.6);

    // Underlying rises by ₹20 -> PE drops by -₹11.60 -> ₹6,608.40
    assert.equal(eng.computeLiveAtmOptionLtp({
        ocData: silverOc,
        optStrike: 153000,
        optType: 'PE',
        liveSpot: 151220,
        moduleType: 'MCX'
    }), 6608.4);

    // CE option moves UP when underlying rises (+₹10.40 -> ₹5,776.90)
    assert.equal(eng.computeLiveAtmOptionLtp({
        ocData: silverOc,
        optStrike: 151000,
        optType: 'CE',
        liveSpot: 151220,
        moduleType: 'MCX'
    }), 5776.9);
});

test('roundSuggestionPrice & formatRoundedPrice round .25 down and .58 up to clean .00 values', () => {
    assert.equal(eng.roundSuggestionPrice(985.25), 985);
    assert.equal(eng.roundSuggestionPrice(135.58), 136);
    assert.equal(eng.roundSuggestionPrice(135.50), 136);
    assert.equal(eng.formatRoundedPrice(985.25), '985.00');
    assert.equal(eng.formatRoundedPrice(135.58), '136.00');
    assert.equal(eng.formatRoundedPrice(2927.76), '2,928.00');
});

test('computeCandleAtmOptionOhlc returns valid ATM CE and PE OHLC for any hovered candle with proper PE High/Low inversion', () => {
    const ocData = {
        symbol: 'SILVERM',
        spotPrice: 151000,
        expiry: '2026-12-28',
        rows: [
            { strike: 151000, ceLtp: 5800.0, peLtp: 5600.0, ceDelta: 0.52, peDelta: -0.48, isAtm: true }
        ]
    };
    const candle = {
        time: 1797258000, // 5m candle
        open: 151000,
        high: 151200,
        low: 150900,
        close: 151100
    };
    const res = eng.computeCandleAtmOptionOhlc({
        candle,
        ocData,
        moduleType: 'MCX',
        symbolCode: 'SILVERM'
    });
    assert.ok(res);
    assert.equal(res.strike, 151000);
    assert.equal(res.expiryToken, '28DEC2026');
    assert.match(res.ceContract, /SILVERM 28DEC2026 151000 CE/);
    assert.match(res.peContract, /SILVERM 28DEC2026 151000 PE/);

    // CE (positive delta +0.52): underlying High -> CE High, underlying Low -> CE Low
    assert.equal(res.ce.open, 5800);
    assert.equal(res.ce.high, 5904);
    assert.equal(res.ce.low, 5748);
    assert.equal(res.ce.close, 5852);
    assert.ok(res.ce.high >= Math.max(res.ce.open, res.ce.close));
    assert.ok(res.ce.low <= Math.min(res.ce.open, res.ce.close));

    // PE (negative delta -0.48): underlying Low -> PE High (5600 + (-100)*(-0.48) = 5648), underlying High -> PE Low (5504)
    assert.equal(res.pe.open, 5600);
    assert.equal(res.pe.high, 5648);
    assert.equal(res.pe.low, 5504);
    assert.equal(res.pe.close, 5552);
    assert.ok(res.pe.high >= Math.max(res.pe.open, res.pe.close));
    assert.ok(res.pe.low <= Math.min(res.pe.open, res.pe.close));
});

test('deriveNseStockMetricsFromCandles computes real price, prevClose, dailyVolume, and daily ATR% from real 5m sessions', () => {
    const day1Start = Math.floor(Date.UTC(2026, 11, 11, 3, 45, 0) / 1000); // 09:15 IST
    const day2Start = Math.floor(Date.UTC(2026, 11, 14, 3, 45, 0) / 1000); // 09:15 IST
    const candles = [
        { time: day1Start, open: 1000, high: 1020, low: 990, close: 1010, volume: 600000 },
        { time: day1Start + 300, open: 1010, high: 1030, low: 1005, close: 1020, volume: 700000 },
        { time: day2Start, open: 1022, high: 1050, low: 1015, close: 1040, volume: 800000 },
        { time: day2Start + 300, open: 1040, high: 1055, low: 1030, close: 1045, volume: 900000 }
    ];
    const derived = eng.deriveNseStockMetricsFromCandles(
        { symbol: 'SBIN', price: 846, prevClose: 831, dailyVolume: 100, atr14Pct: 1.0, circuitBandPct: 10 },
        candles
    );
    assert.equal(derived.price, 1045);
    assert.equal(derived.prevClose, 1020);
    assert.equal(derived.dailyVolume, 1700000);
    assert.ok(derived.atr14Pct > 3.5 && derived.atr14Pct < 4.5, `Expected real daily ATR% ~3.88%, got ${derived.atr14Pct}`);
});

test('rf-all-in-one.js contains zero synthetic candle generator fallbacks (100% real 5m exchange candles)', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('../rf-all-in-one.js', import.meta.url), 'utf8');
    assert.equal(src.includes('buildDeterministic5mCandles'), false, 'Synthetic candle generator must be completely removed');
    assert.equal(src.includes('seededNoise'), false, 'Synthetic noise helper must be completely removed');
});

test('resolveCurrentApplicableExpiry & chart-guard automatically select active expiry and roll over after exchange close IST', async () => {
    const { isExpiryStillActive, resolveAutoRolloverContract } = await import('../api/chart-guard.js');

    // Monday 2026-12-14 14:00 IST (08:30 UTC) -> Weekly Tuesday/Thursday for NIFTY & SENSEX; monthly for BANKNIFTY & NSE stocks
    const monAfternoon = Date.UTC(2026, 11, 14, 8, 30, 0);
    assert.equal(eng.resolveCurrentApplicableExpiry('INDEX', 'NIFTY', '', null, monAfternoon), '2026-12-15');
    assert.equal(eng.resolveCurrentApplicableExpiry('INDEX', 'SENSEX', '', null, monAfternoon), '2026-12-17');
    assert.equal(eng.resolveCurrentApplicableExpiry('INDEX', 'BANKNIFTY', '', null, monAfternoon), '2026-12-29');
    assert.equal(eng.resolveCurrentApplicableExpiry('NSE', 'BAJFINANCE', '', null, monAfternoon), '2026-12-29');

    // Weekly NIFTY automatically progresses 2026-12-15 -> 2026-12-22 -> 2026-12-29 -> 2027-01-05 -> 2027-01-12 after 15:30 IST
    const tuePostClose = Date.UTC(2026, 11, 15, 10, 10, 0);
    const decMonthlyPostClose = Date.UTC(2026, 11, 29, 10, 10, 0);
    assert.equal(isExpiryStillActive('2026-12-15', 'NSE_BSE', tuePostClose), false);
    assert.equal(eng.resolveCurrentApplicableExpiry('INDEX', 'NIFTY', '2026-12-15', null, tuePostClose), '2026-12-22');
    assert.equal(eng.resolveCurrentApplicableExpiry('INDEX', 'NIFTY', '2026-12-29', null, decMonthlyPostClose), '2027-01-05');
    assert.equal(eng.resolveCurrentApplicableExpiry('INDEX', 'BANKNIFTY', '2026-12-29', null, decMonthlyPostClose), '2027-01-26');

    // Legacy 'SPOT'/'FRONT' saved tokens MUST automatically resolve to active contract[0]
    const contracts = [
        { id: '2026-12-15', expiry: '2026-12-15', label: '2026-12-15 ★' },
        { id: '2026-12-22', expiry: '2026-12-22', label: '2026-12-22' }
    ];
    const resolvedFromSpot = resolveAutoRolloverContract(contracts, 'SPOT', '2026-12-14', { segment: 'NSE_BSE', nowMs: monAfternoon });
    assert.equal(resolvedFromSpot.contract.id, '2026-12-15');

    const rolledAfterClose = resolveAutoRolloverContract(contracts, '2026-12-15', '2026-12-15', { segment: 'NSE_BSE', nowMs: tuePostClose });
    assert.equal(rolledAfterClose.contract.id, '2026-12-22');
    assert.equal(rolledAfterClose.rolledOver, true);
});

test('AI Multi-Factor Indicators (RSI, MACD, CHOP, 15m HTF) filter out choppy sideways markets cleanly', () => {
    const startSec = Math.floor(Date.UTC(2026, 11, 14, 3, 45, 0) / 1000); // 09:15 IST
    // Build a choppy whip-saw sideways market oscillating tightly around 25000
    const choppyCandles = [];
    for (let i = 0; i < 80; i++) {
        const wave = Math.sin(i * 1.45) * 18;
        const open = 25000 + wave;
        const close = 25000 - wave * 0.7;
        choppyCandles.push({
            time: startSec + i * 300,
            open,
            high: Math.max(open, close) + 22,
            low: Math.min(open, close) - 22,
            close,
            volume: 12000
        });
    }

    const chopSeries = eng.computeChoppinessIndex(choppyCandles, 14);
    const lastChop = chopSeries[chopSeries.length - 1];
    assert.ok(lastChop > 56, `Expected high CHOP (>56) in choppy sideways market, got ${lastChop}`);

    const idxRes = eng.analyzeIndexIntradayCePe('NIFTY', choppyCandles);
    assert.equal(idxRes.signals.length, 0, 'AI Confluence engine must reject choppy sideways whip-saw traps');

    const mcxRes = eng.analyzeMcxIntraday('GOLDM', choppyCandles);
    assert.equal(mcxRes.signals.length, 0, 'MCX AI Confluence engine must reject choppy sideways traps');

    // Verify Master Signal Stats win-rate calculation
    const stats = eng.computeMasterSignalStats([
        { status: 'TGT 2 HIT' },
        { status: 'TGT 1 HIT' },
        { status: 'TGT 2 HIT' },
        { status: 'SL 1 HIT' },
        { status: 'RUNNING' }
    ]);
    assert.equal(stats.total, 5);
    assert.equal(stats.tgtCount, 3);
    assert.equal(stats.tgt2Count, 2);
    assert.equal(stats.slCount, 1);
    assert.equal(stats.runningCount, 1);
    assert.equal(stats.winRatePct, 75);
});

test('Current-Month Expiry Only: MCX GOLDM & SILVERM NEVER emit far-month futures expiries (05JAN2027, 26FEB2027, 30JUN2027)', () => {
    const monEveningMs = makeIstTime(2026, 12, 14, 19, 30) * 1000;
    const goldCandles = makeTrending2DayCandles({ basePrice: 125200, direction: 'BEAR', stepPct: 0.0024 });
    const silverCandles = makeTrending2DayCandles({ basePrice: 156000, direction: 'BEAR', stepPct: 0.0024 });

    // 1) Even when caller passes futures expiry '2027-01-05' and ocData is null (fallback), GOLDM MUST pick Dec 2026 (29DEC2026)
    const goldFallbackRes = eng.analyzeMcxIntraday('GOLDM', goldCandles, {
        expiry: '2027-01-05',
        ocData: null,
        nowMs: monEveningMs
    });
    assert.ok(goldFallbackRes.signals.length >= 1, 'Expected GOLDM signal');
    for (const s of goldFallbackRes.signals) {
        assert.equal(s.expiryToken, '29DEC2026');
        assert.match(s.scriptName, /^GOLDM 29DEC2026 \d+ (CE|PE) \(Lot = 10\)$/);
        assert.equal(s.scriptName.includes('05JAN2027'), false);
        assert.equal(s.scriptName.includes('30JUN2027'), false);
    }

    // 2) Even when header futures has '2027-06-30' selected & ocData lists ['2026-12-28', '2027-01-25'], SILVERM MUST pick 28DEC2026
    const silverOc = {
        symbol: 'SILVERM',
        currency: 'INR',
        spotPrice: 156000,
        expiry: '2027-06-30', // contaminated expiry field should still pick earliest current-month from expiries!
        expiries: ['2026-12-28', '2027-01-25'],
        rows: [{ strike: 156000, ceLtp: 5200, peLtp: 5100, isAtm: true }]
    };
    const silverRes = eng.analyzeMcxIntraday('SILVERM', silverCandles, {
        expiry: '2027-06-30',
        ocData: silverOc,
        nowMs: monEveningMs
    });
    assert.ok(silverRes.signals.length >= 1, 'Expected SILVERM signal');
    for (const s of silverRes.signals) {
        assert.equal(s.expiryToken, '28DEC2026');
        assert.match(s.scriptName, /^SILVERM 28DEC2026 \d+ (CE|PE) \(Lot = 5\)$/);
        assert.equal(s.scriptName.includes('30JUN2027'), false);
        assert.equal(s.scriptName.includes('26FEB2027'), false);
    }

    // 3) Even when USD ETF Option Chain is passed as fallback for GOLDM/SILVERM, current-month INR option expiry still applies
    assert.equal(
        eng.resolveCurrentApplicableExpiry('MCX', 'SILVERM', '2027-06-30', { currency: 'USD', expiry: '2027-06-18' }, monEveningMs),
        '2026-12-28'
    );
    assert.equal(
        eng.resolveCurrentApplicableExpiry('MCX', 'GOLDM', '2027-01-05', { currency: 'USD', expiry: '2027-01-15' }, monEveningMs),
        '2026-12-29'
    );

    // 4) After SILVERM Dec 28 expiry closes at 23:30 IST, rolls automatically to Jan 2027
    const afterSilverCloseMs = Date.parse('2026-12-28T23:35:00+05:30');
    assert.equal(
        eng.resolveCurrentApplicableExpiry('MCX', 'SILVERM', '', { currency: 'INR', expiries: ['2026-12-28', '2027-01-25'] }, afterSilverCloseMs),
        '2027-01-25'
    );

    // 5) After GOLDM Dec 29 expiry closes at 23:30 IST, rolls automatically to Jan 2027
    const afterGoldCloseMs = Date.parse('2026-12-29T23:35:00+05:30');
    assert.equal(
        eng.resolveCurrentApplicableExpiry('MCX', 'GOLDM', '', { currency: 'INR', expiries: ['2026-12-29', '2027-01-29'] }, afterGoldCloseMs),
        '2027-01-29'
    );

    // 6) Verify AI Charts Engine resolveCurrentMonthOptionExpiry also rejects far-month 30JUN2027 / 05JAN2027
    const aiSrc = fs.readFileSync(path.resolve('ai-charts-engine.js'), 'utf8');
    const aiSandbox = { window: {}, globalThis: {} };
    aiSandbox.window = aiSandbox;
    aiSandbox.globalThis = aiSandbox;
    vm.runInNewContext(aiSrc, aiSandbox);
    const aiEng = aiSandbox.RfAiChartsEngine;
    assert.equal(
        aiEng.resolveCurrentMonthOptionExpiry({ currency: 'INR', expiry: '2027-06-30', expiries: ['2026-12-28', '2027-06-30'] }, 'SILVERM_INR', 'SILVERM', monEveningMs),
        '2026-12-28'
    );
    assert.equal(
        aiEng.resolveCurrentMonthOptionExpiry({ currency: 'USD', expiry: '2027-01-05' }, 'GOLDM_INR', 'GOLDM', monEveningMs),
        '2026-12-29'
    );
});

test('Calibrated Sure-Call Option Levels: 50-100pt targets, positive Risk:Reward & 20% SL2 cap', () => {
    for (const [mod, entry, atr] of [
        ['INDEX', 210, 14],
        ['INDEX', 750, 28],
        ['MCX', 2680, 75],
        ['INDEX', 95, 8],
        ['NSE', 22, 2.4]
    ]) {
        const lvl = eng.computeCalibratedOptionLevels({ moduleType: mod, entry, rawOptAtr: atr, decimals: 2 });
        assert.ok(lvl.sl === lvl.sl1 && lvl.sl1 === lvl.sl2 && lvl.sl1 < entry, `${mod} ₹${entry}: single SL < Entry`);
        assert.equal(lvl.sl1, Math.round(lvl.sl1), `${mod} ₹${entry}: Stop Loss must be rounded integer`);
        assert.ok(entry < lvl.tgt1 && lvl.tgt1 < lvl.tgt2, `${mod} ₹${entry}: Entry < TGT1 < TGT2`);
        assert.ok(lvl.sl1 >= Math.round(entry * 0.80) - 1, `${mod} ₹${entry}: SL >= 80% of entry`);
        const reward1 = lvl.tgt1 - entry;
        const risk1 = entry - lvl.sl1;
        assert.ok(reward1 > risk1, `${mod} ₹${entry}: expected positive R:R (${reward1} > ${risk1})`);
        if (entry >= 145) {
            assert.ok(lvl.pointsTargeted >= 48 && lvl.pointsTargeted <= 70, `TGT1 expected 50-68 pts, got ${lvl.pointsTargeted}`);
            assert.ok(lvl.pointsTgt2 >= 75 && lvl.pointsTgt2 <= 100, `TGT2 expected 76-100 pts, got ${lvl.pointsTgt2}`);
        }
    }
});

