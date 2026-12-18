import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadDigitalEngines() {
    const sharedCode = fs.readFileSync(path.resolve('ai-charts-engine.js'), 'utf8');
    const digitalCode = fs.readFileSync(path.resolve('ai-digital-engine.js'), 'utf8');
    const storage = new Map();
    const sandbox = {
        window: {},
        globalThis: {},
        Math,
        Number,
        Date,
        Map,
        Set,
        Array,
        Object,
        JSON,
        localStorage: {
            get length() { return storage.size; },
            key: (i) => Array.from(storage.keys())[i] ?? null,
            getItem: (k) => (storage.has(k) ? storage.get(k) : null),
            setItem: (k, v) => { storage.set(k, String(v)); },
            removeItem: (k) => { storage.delete(k); }
        }
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(sharedCode, sandbox);
    vm.runInNewContext(digitalCode, sandbox);
    return {
        shared: sandbox.RfAiChartsEngine,
        digital: sandbox.RfAiDigitalEngine,
        storage
    };
}

function makeSidewaysCandles(count = 120, base = 24000) {
    const candles = [];
    const t0 = 1710000000;
    for (let i = 0; i < count; i++) {
        const wave = Math.sin(i * 0.45) * 4;
        const open = base + wave;
        const close = base + wave + (i % 2 === 0 ? 1.5 : -1.5);
        candles.push({
            time: t0 + i * 300,
            open,
            high: Math.max(open, close) + 2,
            low: Math.min(open, close) - 2,
            close,
            volume: 1000
        });
    }
    return candles;
}

/**
 * Builds deterministic squeeze -> directional breakout candles:
 *   - Phase 1 (0..49): tight consolidation around `base` (BB compresses inside KC -> TTM Squeeze ON)
 *   - Phase 2 (50..85): strong directional breakout (`dir = 1` CALL or `dir = -1` PUT)
 *   - Optional `spikeVol`: multiplies breakout bar volume so MCX 1.5x rule is testable cleanly
 */
function makeSqueezeBreakoutCandles({
    base = 24000,
    step = 28,
    dir = 1,
    baseVol = 1500,
    breakoutVol = 4200,
    // Default t0 = 11 Mar 2024 05:45 AM IST so breakout bars 47..68 fall inside 09:40 AM – 11:25 AM IST
    t0 = Math.floor(Date.UTC(2024, 2, 11, 0, 15, 0) / 1000)
} = {}) {
    const candles = [];
    let price = base;

    // 1) Wide initial swings (0..18) so KC ATR(20) stays wider than tight BB(20,2) during squeeze build-up
    for (let i = 0; i < 19; i++) {
        const osc = (i % 2 === 0 ? 1 : -1) * step * 1.4;
        const open = price;
        const close = base + osc * 0.35;
        candles.push({
            time: t0 + i * 300,
            open,
            high: Math.max(open, close) + step * 1.6,
            low: Math.min(open, close) - step * 1.6,
            close,
            volume: baseVol
        });
        price = close;
    }

    // 2) Quiet two-sided TTM Squeeze compression (19..46): balanced up/down swings keep ADX < 20 & BB inside KC
    for (let i = 19; i < 47; i++) {
        const prevOsc = Math.sin((i - 1) * 0.9) * step * 0.16;
        const nextOsc = Math.sin(i * 0.9) * step * 0.16;
        const open = base + prevOsc;
        const close = base + nextOsc;
        candles.push({
            time: t0 + i * 300,
            open,
            high: Math.max(open, close) + step * 0.18,
            low: Math.min(open, close) - step * 0.18,
            close,
            volume: baseVol
        });
        price = close;
    }

    // 3) Directional breakout release (47..88): EMA9 crosses EMA21, ADX climbs > 22, RSI enters >60 / <40, VWAP aligned
    for (let i = 47; i < 88; i++) {
        const open = price;
        const accel = i < 58 ? 0.92 : 1.18;
        const delta = dir * step * accel;
        const close = open + delta;
        candles.push({
            time: t0 + i * 300,
            open,
            high: Math.max(open, close) + step * 0.25,
            low: Math.min(open, close) - step * 0.18,
            close,
            volume: breakoutVol
        });
        price = close;
    }

    return candles;
}

test('AI DIGITAL defaults all 5 indicators ON and excludes non-strategy indicators (Supertrend/EMA20-60/Pivot)', () => {
    const { digital } = loadDigitalEngines();
    assert.deepEqual(Array.from(digital.ALL_DIGITAL_IND_KEYS), ['vwap', 'ema921', 'squeeze', 'adxRsi', 'volume']);

    const defaults = JSON.parse(JSON.stringify(digital.normalizeDigitalIndicators()));
    assert.deepEqual(defaults, {
        vwap: true,
        ema921: true,
        squeeze: true,
        adxRsi: true,
        volume: true
    });

    const candles = makeSqueezeBreakoutCandles({ base: 24000, step: 28, dir: 1 });
    const series = digital.buildDigitalIndicatorSeriesData(candles, null, defaults);

    assert.ok(series.vwap.length > 0);
    assert.ok(series.ema9.length > 0 && series.ema21.length > 0);
    assert.ok(series.bbUpper.length > 0 && series.bbLower.length > 0);
    assert.ok(series.kcUpper.length > 0 && series.kcLower.length > 0);
    assert.ok(series.adx.length > 0 && series.rsi.length > 0);
    assert.ok(series.volume.length === candles.length);

    // Must NOT include Supertrend, EMA20/60, or Pivot keys
    assert.equal(series.supertrend, undefined);
    assert.equal(series.ema20, undefined);
    assert.equal(series.ema60, undefined);
    assert.equal(series.pivot, undefined);
});

test('AI DIGITAL rejects sideways / non-trending candles with zero false signals', () => {
    const { digital } = loadDigitalEngines();
    const sideways = makeSidewaysCandles(120, 24000);
    const res = digital.generateAiDigitalSignals(sideways, {
        symbol: '^NSEI',
        interval: '5m',
        minProfitPts: 50,
        maxProfitPts: 100,
        useLocalStorage: false
    });
    assert.equal(res.signals.length, 0, 'Sideways market must not open any AI DIGITAL Suggestion Window');
    assert.equal(res.markers.length, 0);
});

test('evaluateDigitalBarRules enforces strict ADX > 22 rising, RSI > 60 / < 40, VWAP, EMA 9/21, and TTM Squeeze gates', () => {
    const { digital } = loadDigitalEngines();
    const dummyCandles = Array.from({ length: 5 }, (_, idx) => ({
        time: 1710000000 + idx * 300,
        open: 24000,
        high: 24050,
        low: 23990,
        close: 24040,
        volume: 5000
    }));

    function makeInd(overrides = {}) {
        return {
            vwap: [24000, 24000, 24000, 24000, 24000],
            ema9: [24020, 24022, 24025, 24028, 24035],
            ema21: [24010, 24011, 24012, 24013, 24015],
            adx: [20, 21, 23, 24, 26],
            plusDi: [28, 29, 30, 31, 34],
            minusDi: [14, 14, 13, 12, 11],
            rsi: [55, 58, 61, 63, 66],
            atr: [25, 25, 25, 25, 25],
            squeeze: {
                squeezeOn: [true, true, true, false, false],
                breakoutDir: ['NONE', 'NONE', 'NONE', 'UP', 'UP']
            },
            vol: {
                ratio: [1.0, 1.1, 1.2, 1.4, 1.8],
                hasRealVol: [true, true, true, true, true]
            },
            ...overrides
        };
    }

    // All 5 bullish gates pass -> BUY
    const passBuy = digital.evaluateDigitalBarRules(dummyCandles, 4, makeInd(), { isMetal: false, isIndex: true });
    assert.equal(passBuy.direction, 'BUY');

    // Gate failure: ADX <= 22 must reject
    const lowAdx = digital.evaluateDigitalBarRules(dummyCandles, 4, makeInd({ adx: [18, 19, 20, 21, 21.5] }), { isIndex: true });
    assert.equal(lowAdx.direction, null);

    // Gate failure: ADX > 22 but falling must reject
    const fallingAdx = digital.evaluateDigitalBarRules(dummyCandles, 4, makeInd({ adx: [28, 27, 26, 25.5, 25.0] }), { isIndex: true });
    assert.equal(fallingAdx.direction, null);

    // Gate failure: RSI <= 60 must reject CALL
    const lowRsi = digital.evaluateDigitalBarRules(dummyCandles, 4, makeInd({ rsi: [52, 54, 56, 58, 59.5] }), { isIndex: true });
    assert.equal(lowRsi.direction, null);

    // Gate failure: Price below VWAP must reject CALL
    const belowVwap = digital.evaluateDigitalBarRules(dummyCandles, 4, makeInd({ vwap: [24100, 24100, 24100, 24100, 24100] }), { isIndex: true });
    assert.equal(belowVwap.direction, null);

    // Gate failure: No TTM Squeeze breakout must reject
    const noSqueeze = digital.evaluateDigitalBarRules(dummyCandles, 4, makeInd({
        squeeze: { squeezeOn: [false, false, false, false, false], breakoutDir: ['NONE', 'NONE', 'NONE', 'NONE', 'NONE'] }
    }), { isIndex: true });
    assert.equal(noSqueeze.direction, null);
});

test('AI DIGITAL emits STRONG CALL (CE) & STRONG PUT (PE) on valid TTM Squeeze breakouts with Dynamic ATR SL on NIFTY 50', () => {
    const { digital } = loadDigitalEngines();

    const bullCandles = makeSqueezeBreakoutCandles({ base: 24000, step: 30, dir: 1, baseVol: 1400, breakoutVol: 3500 });
    const bullRes = digital.generateAiDigitalSignals(bullCandles, {
        symbol: '^NSEI',
        interval: '5m',
        minProfitPts: 50,
        maxProfitPts: 100,
        useLocalStorage: false
    });
    assert.ok(bullRes.signals.length >= 1, 'Bullish Squeeze breakout must emit STRONG CALL (CE)');
    const buySig = bullRes.signals[0];
    assert.equal(buySig.direction, 'BUY');
    assert.equal(buySig.strengthTier, 'STRONG CALL (CE)');
    assert.ok(buySig.tgt1 > buySig.entry && buySig.tgt2 >= buySig.tgt1);
    assert.ok(buySig.sl1 < buySig.entry && buySig.sl2 === buySig.sl1);
    assert.ok(buySig.reasons.some(r => r.includes('ATR SL')));

    const bearCandles = makeSqueezeBreakoutCandles({ base: 24500, step: 30, dir: -1, baseVol: 1400, breakoutVol: 3500 });
    const bearRes = digital.generateAiDigitalSignals(bearCandles, {
        symbol: '^NSEI',
        interval: '5m',
        minProfitPts: 50,
        maxProfitPts: 100,
        useLocalStorage: false
    });
    assert.ok(bearRes.signals.length >= 1, 'Bearish Squeeze breakout must emit STRONG PUT (PE)');
    const sellSig = bearRes.signals[0];
    assert.equal(sellSig.direction, 'SELL');
    assert.equal(sellSig.strengthTier, 'STRONG PUT (PE)');
    assert.ok(sellSig.tgt1 < sellSig.entry && sellSig.tgt2 <= sellSig.tgt1);
    assert.ok(sellSig.sl1 > sellSig.entry && sellSig.sl2 === sellSig.sl1);
});

test('Silver Mini (SILVERM_INR) and Gold Mini (GOLDM_INR) strictly enforce Volume Spike >= 1.5x average of previous 10 candles', () => {
    const { digital } = loadDigitalEngines();

    for (const sym of ['SILVERM_INR', 'GOLDM_INR']) {
        // Case A: Exact breakout setup, but breakout candle volume = 1.2x avg (< 1.5x) -> MUST REJECT!
        const noSpikeCandles = makeSqueezeBreakoutCandles({
            base: sym === 'SILVERM_INR' ? 92000 : 88000,
            step: 320,
            dir: 1,
            baseVol: 2000,
            breakoutVol: 2400 // 1.2x on initial breakout bar, then drops to 1.0x later
        });
        const noSpikeRes = digital.generateAiDigitalSignals(noSpikeCandles, {
            symbol: sym,
            interval: '5m',
            decimals: 0,
            useLocalStorage: false
        });
        assert.equal(noSpikeRes.signals.length, 0, `${sym} MUST reject signals without >= 1.5x volume spike`);

        // Case B: Identical price candles, breakout candles spike only right after squeeze -> check 1.8x spike on bars 47..62 while baseVol = 2000
        const withSpikeCandles = makeSqueezeBreakoutCandles({
            base: sym === 'SILVERM_INR' ? 92000 : 88000,
            step: 320,
            dir: 1,
            baseVol: 2000,
            breakoutVol: 3800 // first breakout bars see 3800 / 2000 = 1.9x (>= 1.5x)
        });
        const withSpikeRes = digital.generateAiDigitalSignals(withSpikeCandles, {
            symbol: sym,
            interval: '5m',
            decimals: 0,
            useLocalStorage: false
        });
        assert.ok(withSpikeRes.signals.length >= 1, `${sym} MUST fire STRONG CALL (CE) when >= 1.5x Volume Spike confirms breakout`);
        assert.equal(withSpikeRes.signals[0].strengthTier, 'STRONG CALL (CE)');
        assert.ok(withSpikeRes.signals[0].reasons.some(r => r.includes('Vol ')));
    }
});

test('computeAiDigitalDynamicSL allocates wider protective ATR(14) Stop Loss for Indian indices (NIFTY, BANKNIFTY, SENSEX)', () => {
    const { digital } = loadDigitalEngines();
    const dummy = Array.from({ length: 10 }, () => ({
        time: 1710000000,
        open: 24000,
        high: 24040,
        low: 23980,
        close: 24030,
        volume: 2000
    }));

    const indexSl = digital.computeAiDigitalDynamicSL({
        candles: dummy,
        idx: 9,
        direction: 'BUY',
        entry: 24030,
        atr: 40,
        vwap: 23990,
        ema21: 23985,
        tgt1Pts: 65,
        maxProfitPts: 100,
        isIndex: true,
        decimals: 2
    });

    const equitySl = digital.computeAiDigitalDynamicSL({
        candles: dummy,
        idx: 9,
        direction: 'BUY',
        entry: 24030,
        atr: 40,
        vwap: 23990,
        ema21: 23985,
        tgt1Pts: 65,
        maxProfitPts: 100,
        isIndex: false,
        decimals: 2
    });

    assert.ok(indexSl.sl1Pts > equitySl.sl1Pts, 'Index dynamic ATR SL should give wider volatility cushion than standard stock');
    assert.equal(indexSl.sl2Pts, indexSl.sl1Pts, 'Unified single SL sets sl2Pts equal to sl1Pts');
});

test('AI DIGITAL resolved signals populate outcomeTime/outcomePrice and build valid outcome leader connectors', () => {
    const { digital, shared } = loadDigitalEngines();
    assert.equal(typeof shared.computeOutcomeLeaderConnector, 'function');

    const bars = [
        { time: 1796900000, open: 25000, high: 25020, low: 24980, close: 25010 },
        { time: 1796900300, open: 25010, high: 25040, low: 25005, close: 25030 },
        { time: 1796900600, open: 25030, high: 25135, low: 25025, close: 25120 }
    ];
    const resolved = shared.evaluateSignalOutcome({
        id: 'AID_BUY_1',
        direction: 'BUY',
        signalTime: 1796900000,
        entry: 25010,
        tgt1: 25080,
        tgt2: 25130,
        sl1: 24950,
        sl2: 24910,
        status: 'ACTIVE'
    }, bars, 0, null);

    assert.equal(resolved.status, 'TARGET_HIT');
    assert.equal(resolved.targetHitLevel, 2);
    assert.equal(resolved.outcomeTime, 1796900600);
    assert.equal(resolved.outcomePrice, 25130);

    const conn = shared.computeOutcomeLeaderConnector({
        boxLeft: 120,
        boxTop: 220,
        boxW: 240,
        boxH: 130,
        outX: 380,
        outHighY: 95,
        outLowY: 140,
        outPriceY: 100,
        entryX: 210,
        paneW: 720,
        paneH: 420
    });
    assert.ok(conn);
    assert.equal(conn.y1, 220);
    assert.equal(conn.x2, 380);
    assert.equal(conn.y2, 142);
});

test('AI DIGITAL LIST ledger record matches Suggestion Window formatting (Indian commas, exact decimals) and live OC prices', () => {
    const { digital } = loadDigitalEngines();

    const sig = {
        id: 'AID_NIFTY_1796972700_BUY',
        direction: 'BUY',
        signalTime: 1796972700, // 11 Dec 2026 12:35 PM IST
        entry: 25800,
        tgt1: 25860,
        tgt2: 25890,
        sl1: 25750,
        sl2: 25710,
        status: 'TARGET_HIT',
        targetHitLevel: 2
    };

    const livePlan = {
        optEntry: 169.80,
        optTgt1: 206.36,
        optTgt2: 217.85,
        optSl1: 137.86,
        optSl2: 104.39,
        optPts1: 37,
        optPts2: 48,
        optDecimals: 2,
        isLiveOc: true,
        contractLabel: 'NIFTY 25,800 CE'
    };

    const rec = digital.buildAiDigitalLedgerRecord('^NSEI', sig, livePlan);
    assert.equal(rec.symbol, 'NIFTY 50');
    assert.equal(rec.scriptCode, 'NIFTY');
    assert.equal(rec.category, 'index');
    assert.equal(rec.isLiveOc, true);
    assert.equal(rec.entry, '₹169.80');
    assert.equal(rec.tgt1, '₹206.36');
    assert.equal(rec.tgt2, '₹217.85');
    assert.equal(rec.sl1, '₹138');
    assert.equal(rec.sl2, '₹138');
    assert.equal(rec.pointsTargeted, '37–48 pts');
    assert.equal(rec.resultText, 'Target 2 Achieved');

    // Verify 0-decimal MCX Gold Mini Indian comma formatting matches Suggestion Window
    const goldPlan = {
        optEntry: 3276,
        optTgt1: 3636,
        optTgt2: 3763,
        optSl1: 3000,
        optSl2: 2663,
        optPts1: 360,
        optPts2: 487,
        optDecimals: 0,
        isLiveOc: true,
        contractLabel: 'GOLDM 1,25,000 PE'
    };
    const goldRec = digital.buildAiDigitalLedgerRecord('GOLDM_INR', { ...sig, id: 'AID_GOLDM_1' }, goldPlan);
    assert.equal(goldRec.symbol, 'GOLD MINI');
    assert.equal(goldRec.entry, '₹3,276');
    assert.equal(goldRec.tgt1, '₹3,636');
    assert.equal(goldRec.sl2, '₹3,000');
});

test('mergeAiDigitalLedgerRecords upgrades pre-OC synthetic prices to live OC silently, never downgrades live OC, purges fake seeds, and preserves chronological order', () => {
    const { digital } = loadDigitalEngines();

    const sigTimeOlder = 1796886300; // 10 Dec 2026
    const sigTimeNewer = 1796972700; // 11 Dec 2026
    const nowMs = (sigTimeNewer + 3600) * 1000;

    const preOcRec = digital.buildAiDigitalLedgerRecord('NIFTY', {
        id: 'AID_NIFTY_TODAY',
        direction: 'BUY',
        signalTime: sigTimeNewer,
        status: 'TARGET_HIT',
        targetHitLevel: 2
    }, {
        optEntry: 200.84,
        optTgt1: 237.40,
        optTgt2: 248.89,
        optSl1: 168.90,
        optSl2: 135.43,
        optPts1: 37,
        optPts2: 48,
        optDecimals: 2,
        isLiveOc: false,
        contractLabel: 'NIFTY 25,800 CE'
    });

    const olderRec = digital.buildAiDigitalLedgerRecord('RELIANCE.NS', {
        id: 'AID_REL_OLD',
        direction: 'BUY',
        signalTime: sigTimeOlder,
        status: 'ACTIVE'
    }, {
        optEntry: 29.33,
        optTgt1: 68.50,
        optTgt2: 87.41,
        optSl1: 27.22,
        optSl2: 25.22,
        optPts1: 39,
        optPts2: 58,
        optDecimals: 2,
        isLiveOc: true,
        contractLabel: 'RELIANCE 1,290 CE'
    });

    const fakeSeed = {
        id: 'seed_aid_nifty_today',
        dateStr: '11 Dec 2026',
        timeStr: '12:35 PM',
        symbol: 'NIFTY 50',
        entry: '₹200.84',
        status: 'TARGET_HIT',
        timestamp: sigTimeNewer * 1000
    };

    // Step 1: Initial ledger contains fake seed + pre-OC NIFTY + older RELIANCE
    const step1 = digital.mergeAiDigitalLedgerRecords([fakeSeed, olderRec, preOcRec], [], { nowMs });
    assert.equal(step1.ledger.some(i => i.id.startsWith('seed_aid_')), false, 'Fake seed_aid_* rows must be purged');
    assert.equal(step1.ledger.length, 2);
    assert.equal(step1.ledger[0].id, 'AID_NIFTY_TODAY', 'Newest signal must come first');

    // Step 2: Once an entry is recorded, incoming refreshes MUST keep Entry/Targets/SL strictly IMMUTABLE (only Live LTP & Result update)!
    const liveOcRec = digital.buildAiDigitalLedgerRecord('NIFTY', {
        id: 'AID_NIFTY_TODAY',
        direction: 'BUY',
        signalTime: sigTimeNewer,
        status: 'TARGET_HIT',
        targetHitLevel: 2
    }, {
        optEntry: 169.80,
        optTgt1: 206.36,
        optTgt2: 217.85,
        optSl1: 137.86,
        optSl2: 104.39,
        optPts1: 37,
        optPts2: 48,
        optDecimals: 2,
        liveAtmPrice: 245.50,
        isLiveOc: true,
        contractLabel: 'NIFTY50 29DEC2026 25800 CE'
    });

    const step2 = digital.mergeAiDigitalLedgerRecords(step1.ledger, [liveOcRec], { nowMs });
    assert.equal(step2.notifications.length, 0, 'Live LTP refresh must not emit duplicate toast');
    assert.equal(step2.ledger[0].entry, '₹200.80', 'Existing entry price must stay strictly immutable (0.10 rounded)');
    assert.equal(step2.ledger[0].tgt1, '₹237.40', 'Existing Target 1 must stay strictly immutable');
    assert.equal(step2.ledger[0].sl1, '₹169', 'Existing single integer SL must stay strictly immutable');
    assert.equal(step2.ledger[0].liveLtp, 245.5, 'Live LTP must update cleanly on existing row');

    // Step 3: Another refresh with different values must STILL keep original Entry/Targets/SL locked!
    const step3 = digital.mergeAiDigitalLedgerRecords(step2.ledger, [preOcRec], { nowMs });
    assert.equal(step3.ledger[0].entry, '₹200.80', 'Entry must stay locked forever once logged');

    // Step 4: Older RELIANCE signal resolves to TARGET_HIT -> emits STATUS notification, updates Result ONLY, and stays BELOW newer NIFTY signal!
    const olderResolved = { ...olderRec, entry: '₹99.99', liveLtp: 71.25, status: 'TARGET_HIT', resultText: 'Target 1 Achieved', badgeClass: 'is-target' };
    const step4 = digital.mergeAiDigitalLedgerRecords(step3.ledger, [olderResolved], { nowMs });
    assert.equal(step4.notifications.length, 1);
    assert.equal(step4.notifications[0].type, 'STATUS');
    assert.equal(step4.ledger[0].id, 'AID_NIFTY_TODAY', 'Older signal result update must NOT jump above newer signal');
    assert.equal(step4.ledger[1].id, 'AID_REL_OLD');
    assert.equal(step4.ledger[1].entry, '₹29.30', 'Entry on resolved row must stay immutable (0.10 rounded)');
    assert.equal(step4.ledger[1].liveLtp, 71.25, 'Live LTP on resolved row must update');
    assert.equal(step4.ledger[1].resultText, 'Target 1 Achieved');
});

test('isLedgerEntryFresh24h highlights new entries within 24 hours and reverts to normal automatically at >= 24 hours', () => {
    const { digital } = loadDigitalEngines();
    const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0); // 11 Dec 2026 12:00 UTC

    const justCreated = { signalTimeSec: Math.floor((nowMs - 5 * 60 * 1000) / 1000) }; // 5m ago
    const within23h59m = { signalTimeSec: Math.floor((nowMs - (24 * 60 - 1) * 60 * 1000) / 1000) }; // 23h 59m ago
    const exact24h = { signalTimeSec: Math.floor((nowMs - 24 * 60 * 60 * 1000) / 1000) }; // exactly 24h ago
    const older48h = { signalTimeSec: Math.floor((nowMs - 48 * 60 * 60 * 1000) / 1000) }; // 48h ago

    assert.equal(digital.isLedgerEntryFresh24h(justCreated, nowMs), true);
    assert.equal(digital.isLedgerEntryFresh24h(within23h59m, nowMs), true);
    assert.equal(digital.isLedgerEntryFresh24h(exact24h, nowMs), false, 'Exactly 24h old entry must revert to normal');
    assert.equal(digital.isLedgerEntryFresh24h(older48h, nowMs), false, 'Older entries must have normal background');
});

test('isWithinAiDigitalSessionWindow enforces 9:30 AM–11:30 PM IST for Indices/Bullions and 9:30 AM–3:30 PM IST for NSE Equities', () => {
    const { digital } = loadDigitalEngines();
    const istToSec = (h, m) => Math.floor(Date.UTC(2026, 11, 11, h - 5, m - 30, 0) / 1000);

    // Indices & Bullions: 09:30 – 23:30 IST
    for (const sym of ['^NSEI', 'BANKNIFTY', 'SENSEX', 'GOLDM_INR', 'SILVERM_INR']) {
        assert.equal(digital.isWithinAiDigitalSessionWindow(istToSec(9, 25), sym), false, `${sym} 09:25 AM must be blocked`);
        assert.equal(digital.isWithinAiDigitalSessionWindow(istToSec(9, 30), sym), true, `${sym} 09:30 AM must be allowed`);
        assert.equal(digital.isWithinAiDigitalSessionWindow(istToSec(15, 30), sym), true, `${sym} 03:30 PM must be allowed`);
        assert.equal(digital.isWithinAiDigitalSessionWindow(istToSec(23, 30), sym), true, `${sym} 11:30 PM must be allowed`);
        assert.equal(digital.isWithinAiDigitalSessionWindow(istToSec(23, 35), sym), false, `${sym} 11:35 PM must be blocked`);
        assert.equal(digital.isWithinAiDigitalSessionWindow(istToSec(2, 20), sym), false, `${sym} 02:20 AM must be blocked`);
    }

    // NSE Equities: 09:30 – 15:30 IST
    for (const sym of ['RELIANCE', 'HDFCBANK', 'TCS.NS', 'ICICIBANK']) {
        assert.equal(digital.isWithinAiDigitalSessionWindow(istToSec(9, 25), sym), false, `${sym} 09:25 AM must be blocked`);
        assert.equal(digital.isWithinAiDigitalSessionWindow(istToSec(9, 30), sym), true, `${sym} 09:30 AM must be allowed`);
        assert.equal(digital.isWithinAiDigitalSessionWindow(istToSec(15, 30), sym), true, `${sym} 03:30 PM must be allowed`);
        assert.equal(digital.isWithinAiDigitalSessionWindow(istToSec(15, 35), sym), false, `${sym} 03:35 PM must be blocked`);
        assert.equal(digital.isWithinAiDigitalSessionWindow(istToSec(20, 0), sym), false, `${sym} 08:00 PM must be blocked`);
    }

    // Overnight Gold Mini breakout candles (01:00 AM – 04:00 AM IST) must produce ZERO signals
    const overnightT0 = Math.floor(Date.UTC(2024, 2, 10, 15, 45, 0) / 1000); // 21:15 IST -> bar 47 at 01:10 AM IST
    const overnightGold = makeSqueezeBreakoutCandles({
        base: 88000,
        step: 320,
        dir: 1,
        baseVol: 2000,
        breakoutVol: 3900,
        t0: overnightT0
    });
    const goldOvernightRes = digital.generateAiDigitalSignals(overnightGold, {
        symbol: 'GOLDM_INR',
        interval: '5m',
        decimals: 0,
        useLocalStorage: false
    });
    assert.equal(goldOvernightRes.signals.length, 0, 'Overnight 01:10–04:30 AM IST Gold Mini candles must emit 0 signals');

    // Out-of-window rows in existing ledger must be purged automatically
    const badEarlyBn = { id: 'AID_BN_EARLY', symbol: 'BANK NIFTY', signalTimeSec: istToSec(9, 20), status: 'TARGET_HIT', dateStr: '11 Dec 2026', timeStr: '09:20 AM' };
    const badNightGold = { id: 'AID_GOLD_NIGHT', symbol: 'GOLD MINI', signalTimeSec: istToSec(3, 10), status: 'TARGET_HIT', dateStr: '11 Dec 2026', timeStr: '03:10 AM' };
    const badLateRel = { id: 'AID_REL_LATE', symbol: 'RELIANCE', signalTimeSec: istToSec(16, 10), status: 'ACTIVE', dateStr: '11 Dec 2026', timeStr: '04:10 PM' };
    const goodMidRel = { id: 'AID_REL_GOOD', symbol: 'RELIANCE', signalTimeSec: istToSec(14, 5), status: 'ACTIVE', dateStr: '11 Dec 2026', timeStr: '02:05 PM' };
    const cleaned = digital.mergeAiDigitalLedgerRecords(
        [badEarlyBn, badNightGold, badLateRel, goodMidRel],
        [],
        { nowMs: istToSec(17, 0) * 1000 }
    );
    assert.equal(cleaned.ledger.length, 1);
    assert.equal(cleaned.ledger[0].id, 'AID_REL_GOOD');
    assert.equal(cleaned.ledger[0].resultText, 'OPEN', 'Pending ACTIVE entry must show OPEN result');
});

test('Pending signals show OPEN, Possibility (%) reacts to live movement & indicators, and Master Call highlights highest profit potential + AI CHARTS confluence', () => {
    const { digital } = loadDigitalEngines();
    const istSec = Math.floor(Date.UTC(2026, 11, 11, 5, 30, 0) / 1000); // 11:00 AM IST

    const openSig = {
        id: 'AID_OPEN_1',
        direction: 'BUY',
        signalTime: istSec,
        entry: 25000,
        tgt1: 25080,
        tgt2: 25140,
        sl1: 24950,
        sl2: 24910,
        profitPts: 80,
        profitPts2: 140,
        confidence: 82,
        status: 'ACTIVE'
    };

    // Favorable movement + strong AI CHARTS confluence -> high Possibility (%)
    const possBull = digital.computeSignalTargetPossibility({
        sig: openSig,
        currentPrice: 25055,
        aiChartsConfluence: { score: 88, alignedCount: 7, totalCount: 8 }
    });
    // Adverse movement toward SL + weak AI CHARTS confluence -> low Possibility (%)
    const possWeak = digital.computeSignalTargetPossibility({
        sig: openSig,
        currentPrice: 24935,
        aiChartsConfluence: { score: 25, alignedCount: 2, totalCount: 8 }
    });
    assert.ok(possBull.possibilityPct >= 75 && possBull.possibilityPct <= 96, `Expected high live possibility, got ${possBull.possibilityPct}`);
    assert.ok(possWeak.possibilityPct <= 45, `Expected low live possibility near SL, got ${possWeak.possibilityPct}`);
    assert.equal(digital.computeSignalTargetPossibility({ sig: { ...openSig, status: 'TARGET_HIT' } }).possibilityPct, 100);
    assert.equal(digital.computeSignalTargetPossibility({ sig: { ...openSig, status: 'SL_HIT' } }).possibilityPct, 0);

    // Ledger record for pending signal shows OPEN + possibilityPct
    const openRec = digital.buildAiDigitalLedgerRecord('NIFTY', {
        ...openSig,
        possibilityPct: possBull.possibilityPct,
        aiChartsScore: 88,
        aiChartsAligned: 7,
        aiChartsTotal: 8
    }, {
        optEntry: 180,
        optTgt1: 225,
        optTgt2: 265,
        optSl1: 150,
        optSl2: 120,
        optPts1: 45,
        optPts2: 85,
        optDecimals: 2,
        isLiveOc: true,
        contractLabel: 'NIFTY 25,000 CE'
    });
    assert.equal(openRec.resultText, 'OPEN');
    assert.equal(openRec.badgeClass, 'is-open');
    assert.equal(openRec.possibilityPct, possBull.possibilityPct);

    // Master Call ranking picks highest profit points + strong AI CHARTS confluence, never SL_HIT
    const ranked = digital.applyMasterCallRanking([
        { id: 'A_LOW', symbol: 'NIFTY 50', status: 'ACTIVE', pointsTargeted: '30–40 pts', maxProfitPts: 40, possibilityPct: 68, aiChartsScore: 62 },
        { id: 'B_MASTER', symbol: 'GOLD MINI', status: 'ACTIVE', pointsTargeted: '450–620 pts', maxProfitPts: 620, possibilityPct: 89, aiChartsScore: 92 },
        { id: 'C_SL', symbol: 'SILVER MINI', status: 'SL_HIT', pointsTargeted: '500–700 pts', maxProfitPts: 700, possibilityPct: 0, aiChartsScore: 95 }
    ]);
    assert.equal(ranked.find(r => r.id === 'B_MASTER').isMasterCall, true, 'Highest profit potential + strong AI CHARTS alignment must be MASTER CALL');
    assert.equal(ranked.find(r => r.id === 'C_SL').isMasterCall, false, 'SL_HIT signal must never be marked MASTER CALL');
    assert.equal(ranked.find(r => r.id === 'A_LOW').isMasterCall, false);
});

test('AI DIGITAL LIST stores BOTH AI DIGITAL and AI CHARTS signals without collision, preserves exact sigId, and emits notifications for both', () => {
    const { digital } = loadDigitalEngines();
    const nowMs = Date.UTC(2026, 11, 11, 7, 30, 0); // 11 Dec 2026 01:00 PM IST
    const sigTime = Math.floor(Date.UTC(2026, 11, 11, 6, 45, 0) / 1000); // 11 Dec 2026 12:15 PM IST

    const commonPlan = {
        optEntry: 145.50,
        optTgt1: 185.50,
        optTgt2: 205.50,
        optSl1: 120.50,
        optSl2: 102.50,
        optPts1: 40,
        optPts2: 60,
        optDecimals: 2,
        isLiveOc: true,
        contractLabel: 'NIFTY 25,900 CE'
    };

    const digitalRec = digital.buildAiDigitalLedgerRecord('NIFTY', {
        id: 'SIG_1215_BUY',
        direction: 'BUY',
        signalTime: sigTime,
        status: 'ACTIVE',
        possibilityPct: 81,
        aiChartsScore: 84
    }, commonPlan, { source: 'ai_digital', nowMs });

    const chartsRec = digital.buildAiDigitalLedgerRecord('NIFTY', {
        id: 'SIG_1215_BUY',
        direction: 'BUY',
        signalTime: sigTime,
        status: 'ACTIVE',
        possibilityPct: 78,
        aiChartsScore: 80
    }, commonPlan, { source: 'ai_charts', nowMs });

    assert.equal(digitalRec.source, 'ai_digital');
    assert.equal(digitalRec.sourceLabel, 'AI DIGITAL');
    assert.equal(digitalRec.sigId, 'SIG_1215_BUY');

    assert.equal(chartsRec.source, 'ai_charts');
    assert.equal(chartsRec.sourceLabel, 'AI CHARTS');
    assert.equal(chartsRec.sigId, 'SIG_1215_BUY', 'Original AI Charts sigId must be preserved for exact chart window focusing');
    assert.notEqual(chartsRec.id, digitalRec.id, 'AI Charts and AI Digital records must have distinct ledger IDs');

    // Merge both into ledger -> BOTH coexist cleanly and BOTH fire NEW notifications
    const m1 = digital.mergeAiDigitalLedgerRecords([], [digitalRec, chartsRec], { nowMs });
    assert.equal(m1.ledger.length, 2, 'Same-time AI DIGITAL and AI CHARTS signals must both remain in list');
    assert.equal(m1.notifications.length, 2, 'Both AI DIGITAL and AI CHARTS new signals must emit notifications');
    assert.deepEqual(
        Array.from(m1.notifications, n => n.record.source).sort(),
        ['ai_charts', 'ai_digital']
    );
});

test('isWithinLedgerSessionWindow preserves AI CHARTS 09:15 AM opening & late MCX signals while keeping AI DIGITAL strict 09:30 AM gate', () => {
    const { digital } = loadDigitalEngines();
    // 11 Dec 2026 09:15 AM IST = 03:45 UTC
    const open915 = Math.floor(Date.UTC(2026, 11, 11, 3, 45, 0) / 1000);
    // 11 Dec 2026 11:45 PM IST = 18:15 UTC
    const lateMcx = Math.floor(Date.UTC(2026, 11, 11, 18, 15, 0) / 1000);

    assert.equal(digital.isWithinLedgerSessionWindow(open915, 'NIFTY', 'ai_charts', '5m'), true, 'AI CHARTS 09:15 AM NSE signal must be preserved');
    assert.equal(digital.isWithinLedgerSessionWindow(open915, 'RELIANCE', 'ai_charts', '5m'), true, 'AI CHARTS 09:15 AM equity signal must be preserved');
    assert.equal(digital.isWithinLedgerSessionWindow(lateMcx, 'GOLDM', 'ai_charts', '5m'), true, 'AI CHARTS 11:45 PM MCX signal must be preserved');

    assert.equal(digital.isWithinLedgerSessionWindow(open915, 'NIFTY', 'ai_digital', '5m'), false, 'AI DIGITAL must keep strict 09:30 AM start');
    assert.equal(digital.isWithinLedgerSessionWindow(lateMcx, 'GOLDM', 'ai_digital', '5m'), false, 'AI DIGITAL must keep strict 11:30 PM cutoff');

    const rec915 = digital.buildAiDigitalLedgerRecord('NIFTY', {
        id: 'AI_BUY_915',
        direction: 'BUY',
        signalTime: open915,
        entry: 25900,
        tgt1: 25960,
        tgt2: 26000,
        sl1: 25860,
        sl2: 25830,
        status: 'ACTIVE'
    }, null, { source: 'ai_charts', interval: '5m', nowMs: open915 * 1000 + 300000 });
    assert.ok(rec915, '09:15 AM AI CHARTS signal must produce a valid ledger record');
    assert.equal(rec915.source, 'ai_charts');
    assert.equal(rec915.interval, '5m');
});

test('shouldEmitLiveLedgerNotification suppresses all pre-open historical signals and emits ONLY genuinely new post-open signals and outcomes', () => {
    const { digital } = loadDigitalEngines();
    // User opens app at 11 Dec 2026 02:02 PM IST = 08:32:00 UTC
    const appOpenedAtSec = Math.floor(Date.UTC(2026, 11, 11, 8, 32, 0) / 1000);
    // Current live time: 02:05:10 PM IST = 08:35:10 UTC
    const nowSec = Math.floor(Date.UTC(2026, 11, 11, 8, 35, 10) / 1000);

    // 1) Historical signal from 10:00 AM IST (formed at 10:05 AM < 02:02 PM) -> MUST NOT POP UP
    const hist10am = Math.floor(Date.UTC(2026, 11, 11, 4, 30, 0) / 1000);
    assert.equal(
        digital.shouldEmitLiveLedgerNotification(
            { type: 'NEW', record: { symbol: 'NIFTY 50', source: 'ai_charts', interval: '5m', signalTimeSec: hist10am, status: 'ACTIVE' } },
            { appOpenedAtSec, nowSec, silent: false }
        ),
        false,
        'Historical 10:00 AM signal must NEVER pop up after app open'
    );

    // 2) Signal from 01:55 PM IST (bar closed at 02:00 PM < 02:02 PM app open) -> MUST NOT POP UP
    const hist155pm = Math.floor(Date.UTC(2026, 11, 11, 8, 25, 0) / 1000);
    assert.equal(
        digital.shouldEmitLiveLedgerNotification(
            { type: 'NEW', record: { symbol: 'BANK NIFTY', source: 'ai_digital', interval: '5m', signalTimeSec: hist155pm, status: 'ACTIVE' } },
            { appOpenedAtSec, nowSec, silent: false }
        ),
        false,
        '01:55 PM bar (closed at 02:00 PM before 02:02 PM app open) must NOT pop up'
    );

    // 3) Brand-new signal on 02:00 PM 5m bar (bar closed at 02:05 PM >= 02:02 PM app open) -> MUST POP UP!
    const live200pm = Math.floor(Date.UTC(2026, 11, 11, 8, 30, 0) / 1000);
    assert.equal(
        digital.shouldEmitLiveLedgerNotification(
            { type: 'NEW', record: { symbol: 'NIFTY 50', source: 'ai_charts', interval: '5m', signalTimeSec: live200pm, status: 'ACTIVE' } },
            { appOpenedAtSec, nowSec, silent: false }
        ),
        true,
        'Brand-new signal closing at 02:05 PM after 02:02 PM app open MUST pop up'
    );

    // 4) Pre-open signal hits Target AFTER app open (outcomeTime = 02:00 PM, closes at 02:05 PM >= 02:02 PM) -> MUST POP UP!
    assert.equal(
        digital.shouldEmitLiveLedgerNotification(
            { type: 'STATUS', record: { symbol: 'BANK NIFTY', source: 'ai_digital', interval: '5m', signalTimeSec: hist10am, outcomeTimeSec: live200pm, status: 'TARGET_HIT' } },
            { appOpenedAtSec, nowSec, silent: false }
        ),
        true,
        'Target hit occurring AFTER app open MUST pop up'
    );

    // 5) Pre-open signal that already hit Target BEFORE app open (outcomeTime = 01:50 PM) -> MUST NOT POP UP!
    const oldOutcome = Math.floor(Date.UTC(2026, 11, 11, 8, 20, 0) / 1000);
    assert.equal(
        digital.shouldEmitLiveLedgerNotification(
            { type: 'STATUS', record: { symbol: 'BANK NIFTY', source: 'ai_digital', interval: '5m', signalTimeSec: hist10am, outcomeTimeSec: oldOutcome, status: 'TARGET_HIT' } },
            { appOpenedAtSec, nowSec, silent: false }
        ),
        false,
        'Historical Target hit from before app open must NOT pop up'
    );
});

test('parseContractStrikeAndType & resolveLedgerItemLiveLtp resolve exact Option Chain CE/PE live LTP for every entry', () => {
    const { digital } = loadDigitalEngines();

    const p1 = digital.parseContractStrikeAndType('BANKNIFTY 64,500 CE', 'BUY');
    assert.equal(p1.strike, 64500);
    assert.equal(p1.optType, 'CE');

    const p2 = digital.parseContractStrikeAndType('GOLDM 1,27,000 PE', 'SELL');
    assert.equal(p2.strike, 127000);
    assert.equal(p2.optType, 'PE');

    const mockOc = {
        spotPrice: 64552.9,
        atmStrike: 64500,
        rows: [
            { strike: 64400, ce: { ltp: 1185.5 }, pe: { ltp: 780.25 } },
            { strike: 64500, ce: { ltp: 1124.8 }, pe: { ltp: 842.6 } },
            { strike: 64600, ce: { ltp: 1040.0 }, pe: { ltp: 912.4 } }
        ]
    };

    const ceRes = digital.resolveLedgerItemLiveLtp({
        symbol: 'BANK NIFTY',
        entry: '₹1,069.47',
        contractLabel: 'BANKNIFTY 64,500 CE',
        optStrike: 64500,
        optType: 'CE',
        optDecimals: 2,
        direction: 'BUY'
    }, mockOc, 64552.9);
    assert.equal(ceRes.isLive, true);
    assert.equal(ceRes.ltp, 1124.8);
    assert.equal(ceRes.text, '₹1,124.80');

    // Legacy entry without optStrike still parses strike from contractLabel
    const peRes = digital.resolveLedgerItemLiveLtp({
        symbol: 'BANK NIFTY',
        entry: '₹810.00',
        contractLabel: 'BANKNIFTY 64,600 PE',
        direction: 'SELL'
    }, mockOc, 64552.9);
    assert.equal(peRes.isLive, true);
    assert.equal(peRes.ltp, 912.4);
    assert.equal(peRes.text, '₹912.40');

    // Real /api/option-chain flat schema ({ strike, ceLtp, peLtp, isAtm }) MUST resolve live Option Chain prices
    const realApiOc = {
        symbol: 'NIFTY',
        spotPrice: 25921.8,
        atmStrike: 25900,
        rows: [
            { strike: 25850, ceLtp: 186.4, peLtp: 108.2, isAtm: false },
            { strike: 25900, ceLtp: 152.75, peLtp: 134.9, isAtm: true },
            { strike: 25950, ceLtp: 121.1, peLtp: 165.65, isAtm: false }
        ]
    };

    const flatCe = digital.resolveLedgerItemLiveLtp({
        symbol: 'NIFTY 50',
        entry: '₹149.41',
        contractLabel: 'NIFTY 25,900 CE',
        optStrike: 25900,
        optType: 'CE',
        optDecimals: 2,
        liveLtp: 149.41,
        direction: 'BUY'
    }, realApiOc, 25921.8);
    assert.equal(flatCe.isLive, true);
    assert.equal(flatCe.fromOc, true);
    assert.equal(flatCe.ltp, 152.75);
    assert.equal(flatCe.text, '₹152.75');
    assert.equal(flatCe.matchedStrike, 25900);

    const flatPe = digital.resolveLedgerItemLiveLtp({
        symbol: 'NIFTY 50',
        entry: '₹129.21',
        contractLabel: 'NIFTY 25,950 PE',
        optType: 'PE',
        optDecimals: 2,
        liveLtp: 129.21,
        direction: 'SELL'
    }, realApiOc, 25921.8);
    assert.equal(flatPe.isLive, true);
    assert.equal(flatPe.fromOc, true);
    assert.equal(flatPe.ltp, 165.65);
    assert.equal(flatPe.text, '₹165.65');

    // Missing strike falls back to isAtm row in real /api/option-chain
    const atmFallback = digital.resolveLedgerItemLiveLtp({
        symbol: 'NIFTY 50',
        entry: '₹140.00',
        optDecimals: 2,
        direction: 'SELL'
    }, realApiOc, 25921.8);
    assert.equal(atmFallback.fromOc, true);
    assert.equal(atmFallback.ltp, 134.9);
    assert.equal(atmFallback.text, '₹134.90');
});

test('resolveLedgerCallPutMeta returns green up arrow for CALL (CE/BUY) and red down arrow for PUT (PE/SELL)', () => {
    const { digital } = loadDigitalEngines();

    const callByOpt = digital.resolveLedgerCallPutMeta({ optType: 'CE', direction: 'BUY' });
    assert.equal(callByOpt.isPut, false);
    assert.equal(callByOpt.side, 'CALL');
    assert.equal(callByOpt.arrow, '▲');
    assert.equal(callByOpt.cls, 'is-call');

    const putByOpt = digital.resolveLedgerCallPutMeta({ optType: 'PE', direction: 'SELL' });
    assert.equal(putByOpt.isPut, true);
    assert.equal(putByOpt.side, 'PUT');
    assert.equal(putByOpt.arrow, '▼');
    assert.equal(putByOpt.cls, 'is-put');

    const putByContract = digital.resolveLedgerCallPutMeta({ contractLabel: 'SENSEX 84,200 PE', direction: 'BUY' });
    assert.equal(putByContract.isPut, true);
    assert.equal(putByContract.arrow, '▼');
    assert.equal(putByContract.cls, 'is-put');

    const callByDir = digital.resolveLedgerCallPutMeta({ direction: 'BUY' });
    assert.equal(callByDir.isPut, false);
    assert.equal(callByDir.arrow, '▲');
});

test('buildAiDigitalLedgerRecord and mergeAiDigitalLedgerRecords enforce nearest active expiry across all segments and clamp far-month expiries', () => {
    const { digital, shared } = loadDigitalEngines();

    // 15 Dec 2026 11:00 IST (05:30 UTC)
    const nowMs = Date.UTC(2026, 11, 15, 5, 30, 0);
    const sigTime = Math.floor(Date.UTC(2026, 11, 15, 5, 0, 0) / 1000);

    const expectedBySym = [
        ['SILVERM_INR', 'SILVER MINI', '2026-12-28', '28DEC2026'],
        ['GOLDM_INR', 'GOLD MINI', '2026-12-29', '29DEC2026'],
        ['^NSEI', 'NIFTY 50', '2026-12-15', '15DEC2026'],
        ['^BSESN', 'SENSEX', '2026-12-17', '17DEC2026'],
        ['^NSEBANK', 'BANK NIFTY', '2026-12-29', '29DEC2026'],
        ['RELIANCE.NS', 'RELIANCE', '2026-12-29', '29DEC2026']
    ];

    for (const [rawSym, dispSym, expIso, expTag] of expectedBySym) {
        assert.equal(shared.resolveCurrentMonthOptionExpiry(null, dispSym, dispSym, nowMs), expIso);

        // Even if a plan leaks far-month 2027-06-30 or 2027-01-05 futures expiry, record MUST clamp to nearest
        const rec = digital.buildAiDigitalLedgerRecord(rawSym, {
            id: `AID_EXP_${rawSym}`,
            direction: 'BUY',
            signalTime: sigTime,
            entry: 1000,
            tgt1: 1050,
            tgt2: 1090,
            sl1: 970,
            sl2: 940,
            status: 'ACTIVE'
        }, {
            optEntry: 150,
            optTgt1: 185,
            optTgt2: 210,
            optSl1: 120,
            optSl2: 95,
            optPts1: 35,
            optPts2: 60,
            optDecimals: 2,
            isLiveOc: true,
            expiry: '2027-06-30',
            expiryTag: '30JUN2027',
            contractLabel: `${dispSym} 1,000 CE`
        }, { nowMs });

        assert.equal(rec.symbol, dispSym);
        assert.equal(rec.expiry, expIso, `${dispSym} must use nearest expiry ${expIso}`);
        assert.equal(rec.expiryTag, expTag, `${dispSym} must use nearest expiryTag ${expTag}`);
    }

    // Legacy cached rows missing expiryTag or polluted with 2027-01-05 must auto-upgrade on merge
    const cachedSilverNoExpiry = {
        id: 'AID_LEGACY_SILVERM',
        symbol: 'SILVER MINI',
        signalTimeSec: sigTime,
        dateStr: '15 Dec 2026',
        timeStr: '10:30 AM',
        entry: '₹2,100',
        status: 'ACTIVE'
    };
    const cachedGoldBadExpiry = {
        id: 'AID_LEGACY_GOLDM',
        symbol: 'GOLD MINI',
        signalTimeSec: sigTime - 300,
        dateStr: '15 Dec 2026',
        timeStr: '10:25 AM',
        entry: '₹1,850',
        expiry: '2027-01-05',
        expiryTag: '05JAN2027',
        status: 'TARGET_HIT',
        resultText: 'Target 1 Achieved'
    };

    const upgraded = digital.mergeAiDigitalLedgerRecords([cachedSilverNoExpiry, cachedGoldBadExpiry], [], { nowMs });
    assert.equal(upgraded.mutated, true);
    assert.equal(upgraded.ledger.find(r => r.id === 'AID_LEGACY_SILVERM').expiryTag, '28DEC2026');
    assert.equal(upgraded.ledger.find(r => r.id === 'AID_LEGACY_GOLDM').expiryTag, '29DEC2026');
    assert.equal(upgraded.ledger.find(r => r.id === 'AID_LEGACY_GOLDM').expiry, '2026-12-29');

    // After Dec 28/29 pass (30 Dec 2026 11:00 IST), nearest MCX expiry naturally rolls to January 2027
    const afterDecNowMs = Date.UTC(2026, 11, 30, 5, 30, 0);
    const silverJan = digital.resolveLedgerNearestExpiryMeta('SILVER MINI', null, null, afterDecNowMs, { strictNearest: true });
    const goldJan = digital.resolveLedgerNearestExpiryMeta('GOLD MINI', null, null, afterDecNowMs, { strictNearest: true });
    assert.equal(silverJan.expiryTag, '25JAN2027');
    assert.equal(goldJan.expiryTag, '26JAN2027');
});

test('Candle Chart Basic signals emit formatted windows and sync into AI DIGITAL LIST with "Candle Chart Basic" flag alongside AI DIGITAL & AI CHARTS', () => {
    const { shared, digital } = loadDigitalEngines();

    assert.equal(digital.normalizeLedgerSource('candle_chart_basic'), 'candle_chart_basic');
    assert.equal(digital.normalizeLedgerSource('Candle Chart Basic'), 'candle_chart_basic');
    assert.equal(digital.getLedgerSourceLabel('candle_chart_basic'), 'Candle Chart Basic');

    const bullCandles = makeSqueezeBreakoutCandles({ base: 24200, step: 32, dir: 1, baseVol: 1400, breakoutVol: 3600 });
    const ccbRes = shared.generateCandleChartBasicSignals(bullCandles, {
        symbol: '^NSEI',
        interval: '5m',
        minProfitPts: 50,
        maxProfitPts: 100
    });
    assert.ok(Array.isArray(ccbRes.signals));

    const nowMs = Date.UTC(2026, 11, 15, 7, 30, 0); // 15 Dec 2026 01:00 PM IST
    const sigTime = Math.floor(Date.UTC(2026, 11, 15, 6, 45, 0) / 1000);
    const commonPlan = {
        optEntry: 158.40,
        optTgt1: 198.40,
        optTgt2: 218.40,
        optSl1: 132.40,
        optSl2: 114.40,
        optPts1: 40,
        optPts2: 60,
        optDecimals: 2,
        isLiveOc: true,
        expiry: '2026-12-15',
        expiryTag: '15DEC2026',
        contractLabel: 'NIFTY 25,900 CE'
    };

    const recCcb = digital.buildAiDigitalLedgerRecord('NIFTY', {
        id: 'CCB_SIG_1215_BUY',
        direction: 'BUY',
        signalTime: sigTime,
        status: 'ACTIVE',
        possibilityPct: 79
    }, commonPlan, { source: 'candle_chart_basic', interval: '5m', nowMs });

    const recCharts = digital.buildAiDigitalLedgerRecord('NIFTY', {
        id: 'AIC_SIG_1215_BUY',
        direction: 'BUY',
        signalTime: sigTime,
        status: 'ACTIVE',
        possibilityPct: 81
    }, commonPlan, { source: 'ai_charts', interval: '5m', nowMs });

    const recDigital = digital.buildAiDigitalLedgerRecord('NIFTY', {
        id: 'AID_SIG_1215_BUY',
        direction: 'BUY',
        signalTime: sigTime,
        status: 'ACTIVE',
        possibilityPct: 84
    }, commonPlan, { source: 'ai_digital', interval: '5m', nowMs });

    assert.equal(recCcb.source, 'candle_chart_basic');
    assert.equal(recCcb.sourceLabel, 'Candle Chart Basic');
    assert.equal(recCcb.expiryTag, '15DEC2026');
    assert.equal(recCcb.contractLabel, 'NIFTY50 15DEC2026 25900 CE (Lot = 75)');

    const merged = digital.mergeAiDigitalLedgerRecords([], [recCcb, recCharts, recDigital], { nowMs });
    assert.equal(merged.ledger.length, 3);
    assert.equal(merged.notifications.length, 3);
    assert.deepEqual(
        Array.from(merged.notifications, n => n.record.source).sort(),
        ['ai_charts', 'ai_digital', 'candle_chart_basic']
    );
});



