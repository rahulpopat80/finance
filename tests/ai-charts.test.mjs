import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { resolveActiveOptionExpiry } from '../api/option-chain.js';

const VALID_TIERS = new Set([
    'Strong Buy',
    'Mid Buy',
    'Low Buy',
    'Strong Sell',
    'Mid Sell',
    'Low Sell'
]);

function loadAiEngine() {
    const code = fs.readFileSync(path.resolve('ai-charts-engine.js'), 'utf8');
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
    vm.runInNewContext(code, sandbox);
    return { engine: sandbox.RfAiChartsEngine, storage };
}

function makeSidewaysCandles(count = 120, base = 24000) {
    const candles = [];
    let t = 1710000000;
    for (let i = 0; i < count; i++) {
        const wave = Math.sin(i * 0.4) * 3;
        const open = base + wave;
        const close = base + wave + (i % 2 === 0 ? 1.5 : -1.5);
        const high = Math.max(open, close) + 2;
        const low = Math.min(open, close) - 2;
        candles.push({ time: t + i * 300, open, high, low, close, volume: 1000 });
    }
    return candles;
}

function makeTrendingConfluenceCandles(count = 150, base = 24000, scale = 1) {
    const candles = [];
    let t = 1710000000;
    let price = base;
    for (let i = 0; i < count; i++) {
        let delta = 0;
        let vol = 1200;
        if (i < 35) {
            delta = (-18 + Math.sin(i) * 4) * scale;
            vol = 1600;
        } else if (i < 95) {
            delta = (30 + Math.cos(i * 0.25) * 6) * scale;
            vol = 3000;
        } else {
            delta = (-32 + Math.sin(i * 0.25) * 6) * scale;
            vol = 3200;
        }
        const open = price;
        const close = price + delta;
        const high = Math.max(open, close) + 12 * scale;
        const low = Math.min(open, close) - 12 * scale;
        candles.push({ time: t + i * 300, open, high, low, close, volume: vol });
        price = close;
    }
    return candles;
}

test('rejects low-volatility sideways market with < 50 pt profit potential on NIFTY 50', () => {
    const { engine } = loadAiEngine();
    const sideways = makeSidewaysCandles(120, 24000);
    const res = engine.generateAiChartSignals(sideways, {
        symbol: '^NSEI',
        interval: '5m',
        minProfitPts: 50,
        maxProfitPts: 100,
        decimals: 2
    });
    assert.equal(res.signals.length, 0, 'Sideways candles should emit zero 50-100 pt AI signals');
    assert.equal(res.markers.length, 0, 'Chart markers must remain empty for clean candle view');
});

test('emits unified AI Expert signals with valid Strong/Mid/Avg tiers and dual Tgt 1/2 (50-100 pts) + SL 1/2 on NIFTY 50', () => {
    const { engine } = loadAiEngine();
    const trending = makeTrendingConfluenceCandles(150, 24000);
    const res = engine.generateAiChartSignals(trending, {
        symbol: '^NSEI',
        interval: '5m',
        minProfitPts: 50,
        maxProfitPts: 100,
        decimals: 2
    });
    assert.ok(res.signals.length > 0, 'Trending multi-indicator confluence candles should produce signals');
    assert.equal(res.markers.length, 0, 'AI Charts must not plot noisy arrow markers on candles');
    assert.ok(res.compositeBias && typeof res.compositeBias.strengthTier === 'string');

    for (const sig of res.signals) {
        assert.ok(VALID_TIERS.has(sig.strengthTier), `Unexpected strengthTier: ${sig.strengthTier}`);
        assert.ok(sig.profitPts >= 50 && sig.profitPts <= 100, `Expected profitPts in [50, 100], got ${sig.profitPts}`);
        assert.ok(sig.profitPts2 >= sig.profitPts && sig.profitPts2 <= 100, `Expected profitPts2 in [50, 100], got ${sig.profitPts2}`);
        assert.ok(sig.direction === 'BUY' || sig.direction === 'SELL');
        if (sig.direction === 'BUY') {
            assert.ok(sig.strengthTier.endsWith('Buy'));
            assert.ok(sig.sl1 < sig.entry && sig.sl === sig.sl1, 'BUY single SL must satisfy sl === sl1 < entry');
            assert.ok(sig.entry < sig.tgt1 && sig.tgt1 < sig.tgt2, 'BUY targets must satisfy entry < tgt1 < tgt2');
        } else {
            assert.ok(sig.strengthTier.endsWith('Sell'));
            assert.ok(sig.sl1 > sig.entry && sig.sl === sig.sl1, 'SELL single SL must satisfy sl === sl1 > entry');
            assert.ok(sig.entry > sig.tgt1 && sig.tgt1 > sig.tgt2, 'SELL targets must satisfy entry > tgt1 > tgt2');
        }
        assert.equal(Object.isFrozen(sig), true, 'Emitted signal object must be frozen');
    }
});

test('classifyStrengthTier maps score bands to exact Strong/Mid/Low Buy and Sell labels', () => {
    const { engine } = loadAiEngine();
    assert.equal(engine.classifyStrengthTier('BUY', 88).strengthTier, 'Strong Buy');
    assert.equal(engine.classifyStrengthTier('BUY', 74).strengthTier, 'Mid Buy');
    assert.equal(engine.classifyStrengthTier('BUY', 64).strengthTier, 'Low Buy');
    assert.equal(engine.classifyStrengthTier('SELL', 85).strengthTier, 'Strong Sell');
    assert.equal(engine.classifyStrengthTier('SELL', 72).strengthTier, 'Mid Sell');
    assert.equal(engine.classifyStrengthTier('SELL', 63).strengthTier, 'Low Sell');
});

test('keeps Entry, Tgt 1/2, and SL 1/2 strictly immutable after subsequent bar updates', () => {
    const { engine } = loadAiEngine();
    const baseCandles = makeTrendingConfluenceCandles(110, 24000);
    const firstRun = engine.generateAiChartSignals(baseCandles, {
        symbol: 'NIFTY_LOCK_TEST',
        interval: '5m',
        minProfitPts: 25,
        maxProfitPts: 50,
        decimals: 2
    });
    assert.ok(firstRun.signals.length > 0, 'Need at least one signal to verify immutability');
    const original = firstRun.signals[0];

    const mutated = baseCandles.map(c => ({ ...c }));
    const idx = mutated.findIndex(c => c.time === original.signalTime);
    assert.ok(idx >= 0);
    mutated[idx].close += 33.75;
    mutated[idx].high += 40;
    const lastT = mutated[mutated.length - 1].time;
    mutated.push({
        time: lastT + 300,
        open: mutated[mutated.length - 1].close,
        high: mutated[mutated.length - 1].close + 10,
        low: mutated[mutated.length - 1].close - 10,
        close: mutated[mutated.length - 1].close + 5,
        volume: 1500
    });

    const secondRun = engine.generateAiChartSignals(mutated, {
        symbol: 'NIFTY_LOCK_TEST',
        interval: '5m',
        minProfitPts: 25,
        maxProfitPts: 50,
        decimals: 2
    });
    const matched = secondRun.signals.find(s => s.signalTime === original.signalTime);
    assert.ok(matched, 'Locked signal must remain present across re-evaluations');
    assert.equal(matched.entry, original.entry, 'Locked Entry must never change');
    assert.equal(matched.tgt1, original.tgt1, 'Locked Tgt 1 must never change');
    assert.equal(matched.tgt2, original.tgt2, 'Locked Tgt 2 must never change');
    assert.equal(matched.sl1, original.sl1, 'Locked SL 1 must never change');
    assert.equal(matched.sl2, original.sl2, 'Locked SL 2 must never change');
    assert.equal(matched.strengthTier, original.strengthTier, 'Locked strengthTier must never change');
});

test('chronological outcome transitions: distinguishes Target 1 Achieved vs Target 2 Achieved and never downgrades T1 to SL_HIT', () => {
    const { engine } = loadAiEngine();
    const baseTime = 1710000000;
    const sig = {
        direction: 'BUY',
        signalTime: baseTime,
        entry: 24100,
        tgt1: 24160,
        tgt2: 24200,
        sl1: 24060,
        sl2: 24020,
        target: 24160,
        sl: 24020,
        status: 'ACTIVE',
        targetHitLevel: 0,
        tgt2Hit: false
    };
    // Case 1: Hits Tgt 1 on bar 1, then reverses to SL 2 on bar 2 -> permanently locks at Target 1 Achieved (targetHitLevel = 1)
    const candlesT1Only = [
        { time: baseTime, open: 24090, high: 24105, low: 24088, close: 24100, volume: 1000 },
        { time: baseTime + 300, open: 24100, high: 24172, low: 24095, close: 24168, volume: 1500 },
        { time: baseTime + 600, open: 24168, high: 24168, low: 24005, close: 24015, volume: 2000 }
    ];
    const outcomeT1 = engine.evaluateSignalOutcome(sig, candlesT1Only, 0, 24010);
    assert.equal(outcomeT1.status, 'TARGET_HIT');
    assert.equal(outcomeT1.targetHitLevel, 1);
    assert.equal(outcomeT1.tgt2Hit, false);
    assert.equal(outcomeT1.outcomeTime, baseTime + 300);
    const recheckT1 = engine.evaluateSignalOutcome(outcomeT1, candlesT1Only, 0, 23950);
    assert.equal(recheckT1.status, 'TARGET_HIT');
    assert.equal(recheckT1.targetHitLevel, 1);

    // Case 2: Hits Tgt 1 on bar 1, then continues to Tgt 2 on bar 2 -> upgrades to Target 2 Achieved (targetHitLevel = 2)
    const candlesT2 = [
        { time: baseTime, open: 24090, high: 24105, low: 24088, close: 24100, volume: 1000 },
        { time: baseTime + 300, open: 24100, high: 24172, low: 24095, close: 24168, volume: 1500 },
        { time: baseTime + 600, open: 24168, high: 24212, low: 24160, close: 24208, volume: 2200 }
    ];
    const outcomeT2 = engine.evaluateSignalOutcome(sig, candlesT2, 0, 24208);
    assert.equal(outcomeT2.status, 'TARGET_HIT');
    assert.equal(outcomeT2.targetHitLevel, 2);
    assert.equal(outcomeT2.tgt2Hit, true);

    // Case 3: Hits Tgt 1 on bar 1, then live tick crosses Tgt 2 -> upgrades to Target 2 Achieved immediately
    const candlesLiveT2 = [
        { time: baseTime, open: 24090, high: 24105, low: 24088, close: 24100, volume: 1000 },
        { time: baseTime + 300, open: 24100, high: 24172, low: 24095, close: 24168, volume: 1500 }
    ];
    const partialT1 = engine.evaluateSignalOutcome(sig, candlesLiveT2, 0, 24175);
    assert.equal(partialT1.status, 'TARGET_HIT');
    assert.equal(partialT1.targetHitLevel, 1);
    const upgradedLive = engine.evaluateSignalOutcome(partialT1, candlesLiveT2, 0, 24205);
    assert.equal(upgradedLive.status, 'TARGET_HIT');
    assert.equal(upgradedLive.targetHitLevel, 2);
    assert.equal(upgradedLive.tgt2Hit, true);
});

test('chronological outcome transitions: SL_HIT locks permanently even if later bars rally to Tgt 1', () => {
    const { engine } = loadAiEngine();
    const baseTime = 1710000000;
    const sig = {
        direction: 'SELL',
        signalTime: baseTime,
        entry: 24500,
        tgt1: 24470,
        tgt2: 24450,
        sl1: 24530,
        sl2: 24550,
        target: 24470,
        sl: 24550,
        status: 'ACTIVE'
    };
    const candles = [
        { time: baseTime, open: 24510, high: 24512, low: 24495, close: 24500, volume: 1000 },
        { time: baseTime + 300, open: 24500, high: 24555, low: 24498, close: 24552, volume: 1800 },
        { time: baseTime + 600, open: 24552, high: 24552, low: 24440, close: 24450, volume: 2100 }
    ];
    const outcome = engine.evaluateSignalOutcome(sig, candles, 0, 24445);
    assert.equal(outcome.status, 'SL_HIT');
    assert.equal(outcome.outcomeTime, baseTime + 300);
    const recheck = engine.evaluateSignalOutcome(outcome, candles, 0, 24300);
    assert.equal(recheck.status, 'SL_HIT');
});

test('mergeLiveTickIntoAiCandles updates live MCX Gold/Silver bar, rolls over new 5m bar, and rejects scale-mismatched ticks', () => {
    const { engine } = loadAiEngine();
    const t0 = 1765200000; // aligned to 300s
    const candles = [
        { time: t0, open: 158500, high: 158700, low: 158400, close: 158600, volume: 420 }
    ];

    // 1. Same 5m bucket tick updates high & close in place
    const sameBar = engine.mergeLiveTickIntoAiCandles(candles, '5m', {
        livePrice: 159120,
        liveTime: t0 + 120
    });
    assert.equal(sameBar.changed, true);
    assert.equal(sameBar.rolledNewBar, false);
    assert.equal(candles.length, 1);
    assert.equal(candles[0].close, 159120);
    assert.equal(candles[0].high, 159120);
    assert.equal(candles[0].low, 158400);

    // 2. Next 5m bucket tick rolls forward a new candle cleanly
    const nextBar = engine.mergeLiveTickIntoAiCandles(candles, '5m', {
        livePrice: 159350,
        liveTime: t0 + 365
    });
    assert.equal(nextBar.changed, true);
    assert.equal(nextBar.rolledNewBar, true);
    assert.equal(candles.length, 2);
    assert.equal(candles[1].time, t0 + 300);
    assert.equal(candles[1].open, 159120);
    assert.equal(candles[1].close, 159350);
    assert.equal(candles[1].high, 159350);

    // 3. USD price tick (e.g. $45 Silver) on INR MCX chart (~159,000) is strictly rejected
    const badScale = engine.mergeLiveTickIntoAiCandles(candles, '5m', {
        livePrice: 45.4,
        liveTime: t0 + 400
    });
    assert.equal(badScale.changed, false);
    assert.equal(badScale.bar, null);
    assert.equal(candles.length, 2);
    assert.equal(candles[1].close, 159350);
});

test('buildOptionalIndicatorSeriesData toggles all 5 AI Charts indicators cleanly (OFF -> empty, ON -> populated)', () => {
    const { engine } = loadAiEngine();
    const candles = makeTrendingConfluenceCandles(100, 24000);
    const analysis = engine.generateAiChartSignals(candles, {
        symbol: '^NSEI',
        interval: '5m',
        minProfitPts: 25,
        maxProfitPts: 50,
        decimals: 2
    });

    // Default flags should all be false (optional / clean by default)
    assert.deepEqual({ ...engine.DEFAULT_OPTIONAL_INDICATORS }, {
        emaCross: false,
        supertrend: false,
        vwap: false,
        bb: false,
        volume: false
    });

    // 1. All OFF -> every series array must be empty (no hidden scaling distortion)
    const allOff = engine.buildOptionalIndicatorSeriesData(candles, analysis.indicators, engine.DEFAULT_OPTIONAL_INDICATORS);
    assert.equal(allOff.ema20.length, 0);
    assert.equal(allOff.ema60.length, 0);
    assert.equal(allOff.stUp.length, 0);
    assert.equal(allOff.stDown.length, 0);
    assert.equal(allOff.vwap.length, 0);
    assert.equal(allOff.bbUpper.length, 0);
    assert.equal(allOff.bbMiddle.length, 0);
    assert.equal(allOff.bbLower.length, 0);
    assert.equal(allOff.volume.length, 0);

    // 2. All ON -> every indicator emits valid time-aligned points
    const allOn = engine.buildOptionalIndicatorSeriesData(candles, analysis.indicators, {
        emaCross: true,
        supertrend: true,
        vwap: true,
        bb: true,
        volume: true
    });
    assert.ok(allOn.ema20.length >= 80, 'EMA 20 should populate from bar 19 onward');
    assert.ok(allOn.ema60.length >= 40, 'EMA 60 should populate from bar 59 onward');
    assert.equal(allOn.stUp.length, candles.length, 'Supertrend up series aligns 1:1 with candles (whitespace on inactive bars)');
    assert.equal(allOn.stDown.length, candles.length, 'Supertrend down series aligns 1:1 with candles');
    const stUpVals = allOn.stUp.filter(p => Number.isFinite(p.value));
    const stDownVals = allOn.stDown.filter(p => Number.isFinite(p.value));
    assert.ok(stUpVals.length > 0 && stDownVals.length > 0, 'Trending reversal data should have both bull & bear Supertrend segments');
    assert.equal(allOn.vwap.length, candles.length, 'VWAP ((H+L+C)/3) should cover every candle');
    assert.ok(allOn.bbUpper.length >= 80 && allOn.bbMiddle.length >= 80 && allOn.bbLower.length >= 80, 'Bollinger (20,2,SMA) bands should populate');
    assert.equal(allOn.volume.length, candles.length, 'Volume histogram should cover every candle');
    // Check BB ordering: lower <= middle <= upper
    for (let i = 0; i < allOn.bbMiddle.length; i++) {
        assert.ok(allOn.bbLower[i].value <= allOn.bbMiddle[i].value && allOn.bbMiddle[i].value <= allOn.bbUpper[i].value);
    }

    // 3. Individual toggle (only VWAP + Volume) leaves others empty
    const partial = engine.buildOptionalIndicatorSeriesData(candles, null, {
        emaCross: false,
        supertrend: false,
        vwap: true,
        bb: false,
        volume: true
    });
    assert.equal(partial.ema20.length, 0);
    assert.equal(partial.stUp.length, 0);
    assert.equal(partial.bbUpper.length, 0);
    assert.equal(partial.vwap.length, candles.length, 'Computes VWAP on demand even when precomputed indicators are null');
    assert.equal(partial.volume.length, candles.length);
});

test('enforces 500-1000 pt on Gold/Silver, 300-500 pt on SENSEX, and 50-100 pt on NIFTY50/BANKNIFTY', () => {
    const { engine } = loadAiEngine();

    assert.equal(engine.isGoldOrSilverInrSymbol('GOLD_INR'), true);
    assert.equal(engine.isGoldOrSilverInrSymbol('SILVER_INR'), true);
    assert.equal(engine.isGoldOrSilverInrSymbol('^NSEI'), false);

    assert.deepEqual({ ...engine.getEffectiveProfitBand('GOLD_INR', 25, 50) }, {
        minProfitPts: 500,
        maxProfitPts: 1000,
        isCommodityBand: true
    });
    assert.deepEqual({ ...engine.getEffectiveProfitBand('SILVER_INR', 25, 50) }, {
        minProfitPts: 500,
        maxProfitPts: 1000,
        isCommodityBand: true
    });
    assert.deepEqual({ ...engine.getEffectiveProfitBand('^NSEI', 25, 50) }, {
        minProfitPts: 50,
        maxProfitPts: 100,
        isCommodityBand: false
    });
    assert.deepEqual({ ...engine.getEffectiveProfitBand('^BSESN', 25, 50) }, {
        minProfitPts: 300,
        maxProfitPts: 500,
        isCommodityBand: false
    });

    // Small-move Gold candles (~50-80 pt swings, well below 500-1000 pt requirement) -> MUST emit 0 signals
    const smallGold = makeTrendingConfluenceCandles(150, 129500, 1);
    const smallGoldRes = engine.generateAiChartSignals(smallGold, {
        symbol: 'GOLD_INR',
        interval: '5m',
        minProfitPts: 25,
        maxProfitPts: 50,
        decimals: 0,
        useLocalStorage: false
    });
    assert.equal(smallGoldRes.effectiveBand.minProfitPts, 500);
    assert.equal(smallGoldRes.effectiveBand.maxProfitPts, 1000);
    assert.equal(smallGoldRes.signals.length, 0, 'Gold candles with <500 pt movement potential must emit zero signals');

    // Strong 500-1000 pt breakout Gold/Silver candles -> emits valid 500-1000 pt target signals
    const bigMoveSilver = [];
    let t = 1710000000;
    let p = 158000;
    for (let i = 0; i < 150; i++) {
        let delta = 0;
        let vol = 2000;
        if (i < 35) {
            delta = -190 + Math.sin(i) * 35;
            vol = 2000;
        } else if (i < 95) {
            delta = 260 + Math.cos(i * 0.25) * 40;
            vol = 4200; // volume surge during breakout
        } else {
            delta = -270 + Math.sin(i * 0.25) * 40;
            vol = 4500;
        }
        const open = p;
        const close = p + delta;
        const high = Math.max(open, close) + 85;
        const low = Math.min(open, close) - 85;
        bigMoveSilver.push({ time: t + i * 300, open, high, low, close, volume: vol });
        p = close;
    }
    const bigRes = engine.generateAiChartSignals(bigMoveSilver, {
        symbol: 'SILVER_INR',
        interval: '5m',
        minProfitPts: 25,
        maxProfitPts: 50,
        decimals: 0,
        useLocalStorage: false
    });
    assert.ok(bigRes.signals.length > 0, 'Silver with strong 500-1000 pt momentum should emit signals');
    for (const s of bigRes.signals) {
        assert.ok(s.profitPts >= 500 && s.profitPts <= 1000, `Expected Tgt 1 profitPts in [500, 1000], got ${s.profitPts}`);
        assert.ok(s.profitPts2 >= s.profitPts && s.profitPts2 <= 1000, `Expected Tgt 2 profitPts2 in [500, 1000], got ${s.profitPts2}`);
    }
});

test('reconcileHistoryWithLiveCandles preserves live bars across history refresh and rolls OPEN market buckets immediately', () => {
    const { engine } = loadAiEngine();
    const t0 = 1796811600; // aligned 5m bucket
    const fetched = [
        { time: t0, open: 129700, high: 129740, low: 129660, close: 129688, volume: 300 },
        { time: t0 + 300, open: 129674, high: 129680, low: 129602, close: 129603, volume: 180 },
        // Unaligned Yahoo tail bar inside the same t0+300 bucket
        { time: t0 + 367, open: 129606, high: 129612, low: 129600, close: 129606, volume: 0 }
    ];
    const existingLive = [
        { time: t0, open: 129700, high: 129740, low: 129660, close: 129688, volume: 300 },
        { time: t0 + 300, open: 129674, high: 129695, low: 129590, close: 129615, volume: 180 },
        { time: t0 + 600, open: 129615, high: 129690, low: 129595, close: 129675, volume: 45 }
    ];

    const reconciled = engine.reconcileHistoryWithLiveCandles(fetched, existingLive, '5m');
    assert.equal(reconciled.length, 3, 'Should fold unaligned tail and keep live-rolled t0+600 bar');
    assert.equal(reconciled[1].time, t0 + 300);
    assert.equal(reconciled[1].high, 129695, 'Must preserve live high on overlapping bucket');
    assert.equal(reconciled[2].time, t0 + 600);
    assert.equal(reconciled[2].high, 129690, 'Must preserve live-accumulated candle across history sync');
    assert.equal(reconciled[2].close, 129675);

    // When marketState is OPEN, live tick at t0+960 rolls forward even if first tick price equals last close
    const rolled = engine.mergeLiveTickIntoAiCandles(reconciled, '5m', {
        livePrice: 129675,
        liveTime: t0 + 960,
        marketState: 'OPEN'
    });
    assert.equal(rolled.rolledNewBar, true, 'OPEN market must roll forward to current live 5m bucket');
    assert.equal(reconciled.length, 4);
    assert.equal(reconciled[3].time, t0 + 900);
});

test('supports GOLDM_INR and SILVERM_INR with 0-decimal precision, 500-1000 pt band, and 2-tick spike wick protection', () => {
    const { engine } = loadAiEngine();

    assert.equal(engine.isGoldOrSilverInrSymbol('GOLDM_INR'), true);
    assert.equal(engine.isGoldOrSilverInrSymbol('SILVERM_INR'), true);
    assert.equal(engine.getPrecisionForSymbol('GOLDM_INR'), 0);
    assert.equal(engine.getPrecisionForSymbol('SILVERM_INR'), 0);

    assert.deepEqual({ ...engine.getEffectiveProfitBand('GOLDM_INR', 25, 50) }, {
        minProfitPts: 500,
        maxProfitPts: 1000,
        isCommodityBand: true
    });
    assert.deepEqual({ ...engine.getEffectiveProfitBand('SILVERM_INR', 25, 50) }, {
        minProfitPts: 500,
        maxProfitPts: 1000,
        isCommodityBand: true
    });

    // Single isolated +1.2% freak tick on 5m Silver Mini must be ignored until confirmed by a 2nd tick
    const t0 = 1796811600;
    const candles = [
        { time: t0, open: 160500, high: 160600, low: 160420, close: 160550, volume: 220 }
    ];
    const freak1 = engine.mergeLiveTickIntoAiCandles(candles, '5m', {
        livePrice: 162500, // +1.21% single-tick jump
        liveTime: t0 + 45,
        marketState: 'OPEN'
    });
    assert.equal(freak1.changed, false, 'Unconfirmed single freak tick must not stamp giant upper wick');
    assert.equal(candles[0].high, 160600);

    // Normal tick immediately clears pending freak tick and updates cleanly
    const normal = engine.mergeLiveTickIntoAiCandles(candles, '5m', {
        livePrice: 160620,
        liveTime: t0 + 50,
        marketState: 'OPEN'
    });
    assert.equal(normal.changed, true);
    assert.equal(candles[0].high, 160620);

    // Confirmed 2-tick genuine move (>0.65%) IS accepted on the 2nd consistent tick
    const move1 = engine.mergeLiveTickIntoAiCandles(candles, '5m', {
        livePrice: 161800,
        liveTime: t0 + 60,
        marketState: 'OPEN'
    });
    assert.equal(move1.changed, false);
    const move2 = engine.mergeLiveTickIntoAiCandles(candles, '5m', {
        livePrice: 161850,
        liveTime: t0 + 62,
        marketState: 'OPEN'
    });
    assert.equal(move2.changed, true, 'Second confirming tick should be accepted');
    assert.equal(candles[0].close, 161850);
});

test('strictly clamps NIFTY50/BANKNIFTY to 50-100, SENSEX to 300-500, and GOLD/SILVER/MINI to 500-1000 regardless of caller args', () => {
    const { engine } = loadAiEngine();

    for (const sym of ['^NSEI', 'NIFTY 50', '^NSEBANK', 'BANK NIFTY']) {
        assert.equal(engine.isNiftyOrBankNiftySymbol(sym), true, `${sym} should be recognized as Nifty/BankNifty`);
        assert.deepEqual({ ...engine.getEffectiveProfitBand(sym, 10, 200) }, {
            minProfitPts: 50,
            maxProfitPts: 100,
            isCommodityBand: false
        });
    }

    for (const sym of ['^BSESN', 'SENSEX']) {
        assert.equal(engine.isSensexSymbol(sym), true, `${sym} should be recognized as SENSEX`);
        assert.deepEqual({ ...engine.getEffectiveProfitBand(sym, 10, 200) }, {
            minProfitPts: 300,
            maxProfitPts: 500,
            isCommodityBand: false
        });
    }

    for (const sym of ['GOLD_INR', 'SILVER_INR', 'GOLDM_INR', 'SILVERM_INR', 'GOLD (₹)', 'GOLD MINI (₹)', 'SILVER MINI (₹)']) {
        assert.equal(engine.isGoldOrSilverInrSymbol(sym), true, `${sym} should be recognized as INR Gold/Silver`);
        assert.deepEqual({ ...engine.getEffectiveProfitBand(sym, 10, 100) }, {
            minProfitPts: 500,
            maxProfitPts: 1000,
            isCommodityBand: true
        });
    }

    // Weak SENSEX candles (~40 pt bars, ATR < 75) -> MUST emit 0 signals (not strong enough for 300-500 pt move)
    const weakSensex = makeTrendingConfluenceCandles(150, 84500, 1);
    const weakSensexRes = engine.generateAiChartSignals(weakSensex, {
        symbol: '^BSESN',
        interval: '5m',
        minProfitPts: 10,
        maxProfitPts: 150,
        decimals: 2,
        useLocalStorage: false
    });
    assert.equal(weakSensexRes.signals.length, 0, 'Weak SENSEX candles (<300 pt potential) must emit 0 signals');

    // Strong SENSEX breakout candles (~140+ pt bars) -> MUST emit signals strictly within [300, 500]
    const strongSensex = makeTrendingConfluenceCandles(150, 84500, 4.5);
    const sensexRes = engine.generateAiChartSignals(strongSensex, {
        symbol: '^BSESN',
        interval: '5m',
        minProfitPts: 10,
        maxProfitPts: 150,
        decimals: 2,
        useLocalStorage: false
    });
    assert.ok(sensexRes.signals.length > 0, 'Strong-move SENSEX candles should emit signals');
    for (const sig of sensexRes.signals) {
        assert.ok(sig.profitPts >= 300 && sig.profitPts <= 500, `Expected SENSEX Tgt 1 in [300, 500], got ${sig.profitPts}`);
        assert.ok(sig.profitPts2 >= sig.profitPts && sig.profitPts2 <= 500, `Expected SENSEX Tgt 2 in [300, 500], got ${sig.profitPts2}`);
    }
});

test('buildOptionSuggestionPlan derives live ATM CE/PE option pricing for NIFTY, BANKNIFTY, SENSEX, GOLDM & SILVERM', () => {
    const { engine } = loadAiEngine();

    // 1. NIFTY SELL -> ATM PE from live Option Chain
    const niftyOc = {
        symbol: 'NIFTY',
        currency: 'INR',
        expiry: '2026-12-17',
        spotPrice: 25719.45,
        atmStrike: 25700,
        rows: [
            { strike: 25650, ceLtp: 215.2, peLtp: 112.4, isAtm: false },
            { strike: 25700, ceLtp: 180.7, peLtp: 137.3, isAtm: true },
            { strike: 25750, ceLtp: 151.1, peLtp: 165.8, isAtm: false }
        ]
    };
    const niftySellSig = {
        id: 'AI_SELL_1',
        direction: 'SELL',
        entry: 25718,
        tgt1: 25660,
        tgt2: 25620,
        sl1: 25768,
        sl2: 25808
    };
    assert.equal(engine.getOptionStrikeStep('^NSEI', niftyOc, 25718), 50);
    const niftyPlan = engine.buildOptionSuggestionPlan(niftySellSig, niftyOc, '^NSEI', 'NIFTY');
    assert.equal(niftyPlan.optType, 'PE');
    assert.equal(niftyPlan.atmStrike, 25700);
    assert.equal(niftyPlan.contractLabel, 'NIFTY50 17DEC2026 25700 PE (Lot = 75)');
    assert.equal(niftyPlan.isLiveOc, true);
    assert.equal(niftyPlan.optEntry, 137.3);
    assert.ok(niftyPlan.optSl1 > 0 && niftyPlan.optSl1 === niftyPlan.optSl2 && niftyPlan.optSl1 < niftyPlan.optEntry, 'PE buy single SL ordering must hold');
    assert.equal(niftyPlan.optSl1, Math.round(niftyPlan.optSl1), 'Option SL must be rounded integer');
    assert.ok(niftyPlan.optEntry < niftyPlan.optTgt1 && niftyPlan.optTgt1 < niftyPlan.optTgt2, 'PE buy Target ordering must hold');
    assert.equal(niftyPlan.optPts1, Math.round(niftyPlan.optTgt1 - niftyPlan.optEntry));

    // Locked option entry stays immutable even if OC LTP later changes
    const niftyOcLater = { ...niftyOc, rows: [{ strike: 25700, ceLtp: 205, peLtp: 99, isAtm: true }] };
    const lockedPlan = engine.buildOptionSuggestionPlan(niftySellSig, niftyOcLater, '^NSEI', 'NIFTY', niftyPlan.optEntry);
    assert.equal(lockedPlan.optEntry, 137.3);

    // 2. SENSEX SELL on expiry day where PE LTP decayed to 0.5 -> falls back cleanly to CE parity (> 5)
    const sensexOc = {
        symbol: 'SENSEX',
        currency: 'INR',
        expiry: '2026-12-10',
        spotPrice: 83839.77,
        atmStrike: 83800,
        rows: [
            { strike: 83700, ceLtp: 240, peLtp: 0.4, isAtm: false },
            { strike: 83800, ceLtp: 167.45, peLtp: 0.5, isAtm: true },
            { strike: 83900, ceLtp: 98.2, peLtp: 1.1, isAtm: false }
        ]
    };
    const sensexSellSig = {
        id: 'AI_SELL_SENSEX',
        direction: 'SELL',
        entry: 83830,
        tgt1: 83510,
        tgt2: 83350,
        sl1: 84120,
        sl2: 84380
    };
    const sensexPlan = engine.buildOptionSuggestionPlan(sensexSellSig, sensexOc, '^BSESN', 'SENSEX');
    assert.equal(sensexPlan.contractLabel, 'SENSEX 17DEC2026 83800 PE (Lot = 20)');
    assert.equal(sensexPlan.isLiveOc, true);
    assert.ok(sensexPlan.optEntry > 100, `Expected healthy ATM option entry (>100), got ${sensexPlan.optEntry}`);
    assert.ok(sensexPlan.optSl1 > 0 && sensexPlan.optSl1 === sensexPlan.optSl2 && sensexPlan.optSl1 < sensexPlan.optEntry);
    assert.ok(sensexPlan.optEntry < sensexPlan.optTgt1 && sensexPlan.optTgt1 < sensexPlan.optTgt2);

    // 3. GOLDM BUY & SILVERM SELL with USD ETF Option Chain + MCX INR parity
    const goldmOc = {
        symbol: 'GOLDM',
        currency: 'USD',
        expiry: '2026-12-18',
        spotPrice: 352.71,
        atmStrike: 353,
        mcxInr: { price: 129002 },
        rows: [
            { strike: 353, ceLtp: 2.64, peLtp: 3.77, isAtm: true }
        ]
    };
    const goldmBuySig = {
        id: 'AI_BUY_GOLDM',
        direction: 'BUY',
        entry: 129040,
        tgt1: 129600,
        tgt2: 129950,
        sl1: 128520,
        sl2: 128100
    };
    assert.equal(engine.getOptionStrikeStep('GOLDM_INR', goldmOc, 129040), 500);
    const goldmPlan = engine.buildOptionSuggestionPlan(goldmBuySig, goldmOc, 'GOLDM_INR', 'GOLDM');
    assert.equal(goldmPlan.optType, 'CE');
    assert.equal(goldmPlan.contractLabel, 'GOLDM 29DEC2026 129000 CE (Lot = 10)');
    assert.equal(goldmPlan.optDecimals, 0);
    assert.equal(goldmPlan.isLiveOc, true);
    assert.ok(goldmPlan.optEntry >= 900 && goldmPlan.optEntry <= 1050, `Expected MCX INR parity CE ~966, got ${goldmPlan.optEntry}`);
    assert.ok(goldmPlan.optSl1 > 0 && goldmPlan.optSl1 === goldmPlan.optSl2 && goldmPlan.optSl1 < goldmPlan.optEntry);
    assert.ok(goldmPlan.optEntry < goldmPlan.optTgt1 && goldmPlan.optTgt1 < goldmPlan.optTgt2);

    const silvermOc = {
        symbol: 'SILVERM',
        currency: 'USD',
        expiry: '2026-12-18',
        spotPrice: 42.51,
        atmStrike: 42.5,
        mcxInr: { price: 161498 },
        rows: [
            { strike: 42.5, ceLtp: 1.02, peLtp: 1.04, isAtm: true }
        ]
    };
    const silvermSellSig = {
        id: 'AI_SELL_SILVERM',
        direction: 'SELL',
        entry: 161620,
        tgt1: 161000,
        tgt2: 160650,
        sl1: 162150,
        sl2: 162600
    };
    assert.equal(engine.getOptionStrikeStep('SILVERM_INR', silvermOc, 161620), 1000);
    const silvermPlan = engine.buildOptionSuggestionPlan(silvermSellSig, silvermOc, 'SILVERM_INR', 'SILVERM');
    assert.equal(silvermPlan.optType, 'PE');
    assert.equal(silvermPlan.contractLabel, 'SILVERM 28DEC2026 162000 PE (Lot = 5)');
    assert.equal(silvermPlan.optDecimals, 0);
    assert.equal(silvermPlan.isLiveOc, true);
    assert.ok(silvermPlan.optEntry >= 3800 && silvermPlan.optEntry <= 4100, `Expected MCX INR parity PE ~3951, got ${silvermPlan.optEntry}`);
    assert.ok(silvermPlan.optSl1 > 0 && silvermPlan.optSl1 === silvermPlan.optSl2 && silvermPlan.optSl1 < silvermPlan.optEntry);
    assert.ok(silvermPlan.optEntry < silvermPlan.optTgt1 && silvermPlan.optTgt1 < silvermPlan.optTgt2);
});

test('resolveActiveOptionExpiry auto-rolls MCX (28DEC2026 -> 25JAN2027 -> 23FEB2027) and NSE/BSE after close in IST', () => {
    const mcxExpiries = ['2026-12-28', '2027-01-25', '2027-02-23'];

    // Before 23:30 IST on 28DEC2026 -> stays 2026-12-28
    const beforeMcxClose = Date.parse('2026-12-28T23:25:00+05:30');
    const r1 = resolveActiveOptionExpiry(mcxExpiries, '2026-12-28', 'MCX', beforeMcxClose);
    assert.equal(r1.activeExpiry, '2026-12-28');
    assert.equal(r1.rolledOver, false);
    assert.deepEqual(r1.activeExpiries, ['2026-12-28', '2027-01-25', '2027-02-23']);

    // After 23:30 IST on 28DEC2026 -> automatically rolls to 2027-01-25
    const afterMcxClose = Date.parse('2026-12-28T23:35:00+05:30');
    const r2 = resolveActiveOptionExpiry(mcxExpiries, '2026-12-28', 'MCX', afterMcxClose);
    assert.equal(r2.activeExpiry, '2027-01-25');
    assert.equal(r2.rolledOver, true);
    assert.deepEqual(r2.activeExpiries, ['2027-01-25', '2027-02-23']);

    // After 25JAN2027 completes -> automatically rolls to 2027-02-23
    const afterJanExpiry = Date.parse('2027-01-26T09:15:00+05:30');
    const r3 = resolveActiveOptionExpiry(mcxExpiries, '2027-01-25', 'MCX', afterJanExpiry);
    assert.equal(r3.activeExpiry, '2027-02-23');
    assert.equal(r3.rolledOver, true);
    assert.deepEqual(r3.activeExpiries, ['2027-02-23']);

    // NSE/BSE SENSEX: stays on 2026-12-10 before 15:30 IST, rolls to 2026-12-17 at 15:35 IST
    const sensexExpiries = ['2026-12-10', '2026-12-17', '2026-12-24'];
    const beforeNseClose = Date.parse('2026-12-10T15:25:00+05:30');
    const s1 = resolveActiveOptionExpiry(sensexExpiries, '2026-12-10', 'NSE_BSE', beforeNseClose);
    assert.equal(s1.activeExpiry, '2026-12-10');
    assert.equal(s1.rolledOver, false);

    const afterNseClose = Date.parse('2026-12-10T15:35:00+05:30');
    const s2 = resolveActiveOptionExpiry(sensexExpiries, '2026-12-10', 'NSE_BSE', afterNseClose);
    assert.equal(s2.activeExpiry, '2026-12-17');
    assert.equal(s2.rolledOver, true);
    assert.deepEqual(s2.activeExpiries, ['2026-12-17', '2026-12-24']);
});

test('buildOptionSuggestionPlan matches exact live INR MCX SILVERM 28DEC2026 161000 Call/Put prices & formats expiry tags', () => {
    const { engine } = loadAiEngine();

    assert.equal(engine.formatOptionExpiryTag('2026-12-28'), '28DEC2026');
    assert.equal(engine.formatOptionExpiryTag('2027-01-25'), '25JAN2027');
    assert.equal(engine.formatOptionExpiryTag('2026-12-17'), '17DEC2026');

    const liveSilvermOc = {
        symbol: 'SILVERM',
        currency: 'INR',
        expiry: '2026-12-28',
        expiries: ['2026-12-28', '2027-01-25'],
        spotPrice: 161107,
        atmStrike: 161000,
        rows: [
            { strike: 160500, ceLtp: 7050, peLtp: 6420, isAtm: false },
            { strike: 161000, ceLtp: 6800, peLtp: 6697, isAtm: true },
            { strike: 161500, ceLtp: 6540, peLtp: 6975, isAtm: false }
        ]
    };

    const buySig = {
        id: 'AI_BUY_SILVERM_LIVE',
        direction: 'BUY',
        entry: 161107,
        tgt1: 161707,
        tgt2: 162007,
        sl1: 160607,
        sl2: 160207
    };
    assert.equal(engine.getOptionStrikeStep('SILVERM_INR', liveSilvermOc, 161107), 500);
    const callPlan = engine.buildOptionSuggestionPlan(buySig, liveSilvermOc, 'SILVERM_INR', 'SILVERM');
    assert.equal(callPlan.optType, 'CE');
    assert.equal(callPlan.atmStrike, 161000);
    assert.equal(callPlan.expiryTag, '28DEC2026');
    assert.equal(callPlan.contractLabel, 'SILVERM 28DEC2026 161000 CE (Lot = 5)');
    assert.equal(callPlan.optEntry, 6800);
    assert.equal(callPlan.isLiveOc, true);
    assert.ok(callPlan.optSl1 > 0 && callPlan.optSl1 === callPlan.optSl2 && callPlan.optSl1 < callPlan.optEntry);
    assert.ok(callPlan.optEntry < callPlan.optTgt1 && callPlan.optTgt1 < callPlan.optTgt2);

    const sellSig = {
        id: 'AI_SELL_SILVERM_LIVE',
        direction: 'SELL',
        entry: 161107,
        tgt1: 160507,
        tgt2: 160207,
        sl1: 161607,
        sl2: 162007
    };
    const putPlan = engine.buildOptionSuggestionPlan(sellSig, liveSilvermOc, 'SILVERM_INR', 'SILVERM');
    assert.equal(putPlan.optType, 'PE');
    assert.equal(putPlan.atmStrike, 161000);
    assert.equal(putPlan.expiryTag, '28DEC2026');
    assert.equal(putPlan.contractLabel, 'SILVERM 28DEC2026 161000 PE (Lot = 5)');
    assert.equal(putPlan.optEntry, 6697);
    assert.equal(putPlan.isLiveOc, true);
    assert.ok(putPlan.optSl1 > 0 && putPlan.optSl1 === putPlan.optSl2 && putPlan.optSl1 < putPlan.optEntry);
    assert.ok(putPlan.optEntry < putPlan.optTgt1 && putPlan.optTgt1 < putPlan.optTgt2);
});

test('resolveAiSignalCardPlacements guarantees visible suggestion windows across Single, Split, Grid 2x2, tiny panes, and scrolled views', () => {
    const { engine } = loadAiEngine();
    // Stub solver that simulates strict rejection when candleObstacles is non-empty, and succeeds when relaxed
    const mockSolver = ({ x, entryY, cardW, cardH, paneW, paneH, placedBoxes, candleObstacles }) => {
        if (paneW < cardW + 12 || paneH < cardH + 12) return null;
        if (candleObstacles && candleObstacles.length > 0) return null;
        const left = Math.max(6, Math.min(paneW - cardW - 6, Math.round(x - cardW / 2)));
        const top = Math.max(6, Math.min(paneH - cardH - 6, Math.round(entryY > paneH / 2 ? 8 : paneH - cardH - 8)));
        const overlaps = placedBoxes.some(b => left < b.left + b.w + 6 && left + cardW + 6 > b.left && top < b.top + b.h + 6 && top + cardH + 6 > b.top);
        if (overlaps) return null;
        return { left, top, line: { x1: left + cardW / 2, y1: top, x2: x, y2: entryY }, transformOrigin: 'center center' };
    };

    // 1. Wide Single/Split pane (paneH=400 >= 340) with dense diagonal candles blocking Pass 1 -> Pass 2 guarantees 2 cards
    const diagonalRes = engine.resolveAiSignalCardPlacements({
        items: [
            { id: 'S1', isCall: true, x: 140, highY: 160, lowY: 220, entryY: 190, cardW: 210, cardH: 180 },
            { id: 'S2', isCall: false, x: 460, highY: 150, lowY: 210, entryY: 180, cardW: 210, cardH: 180 }
        ],
        paneW: 640,
        paneH: 400,
        candleObstacles: [{ idx: 0, x: 140, topY: 40, bottomY: 360, halfW: 6 }],
        solver: mockSolver
    });
    assert.equal(diagonalRes.length, 2, 'Pass 2 must guarantee 2 non-overlapping cards even when paneH >= 340');
    assert.equal(diagonalRes.every(p => p.scale === 1), true);

    // 2. Ultra-tight Grid (2x2) tile where cardH (195) > paneH (180) -> auto-scales cleanly inside bounds, NEVER returns 0
    const tinyGridRes = engine.resolveAiSignalCardPlacements({
        items: [
            { id: 'G1', isCall: true, x: 150, highY: 70, lowY: 110, entryY: 90, cardW: 210, cardH: 195 }
        ],
        paneW: 300,
        paneH: 180,
        candleObstacles: [{ idx: 0, x: 150, topY: 10, bottomY: 170, halfW: 5 }],
        solver: mockSolver
    });
    assert.equal(tinyGridRes.length, 1, 'Ultra-tight Grid 2x2 tile must always render at least 1 scaled card');
    assert.ok(tinyGridRes[0].scale < 1 && tinyGridRes[0].scale >= 0.56);
    assert.ok(tinyGridRes[0].left >= 6 && tinyGridRes[0].left + tinyGridRes[0].effW <= 300);
    assert.ok(tinyGridRes[0].top >= 6 && tinyGridRes[0].top + tinyGridRes[0].effH <= 180);

    // 3. All signal candles scrolled off-screen to the left (x < -100) -> Pass 3 docks the latest signal visibly
    const scrolledRes = engine.resolveAiSignalCardPlacements({
        items: [
            { id: 'OLD1', isCall: true, x: -320, highY: 120, lowY: 150, entryY: 135, cardW: 190, cardH: 150 },
            { id: 'LATEST', isCall: false, x: -85, highY: 100, lowY: 130, entryY: 115, cardW: 190, cardH: 150 }
        ],
        paneW: 520,
        paneH: 300,
        candleObstacles: [],
        solver: mockSolver
    });
    assert.equal(scrolledRes.length, 1, 'Pass 3 must dock the newest signal cleanly even when scrolled off-screen');
    assert.equal(scrolledRes[0].index, 1);
    assert.equal(scrolledRes[0].isPinnedFallback, true);
    assert.ok(scrolledRes[0].left >= 6 && scrolledRes[0].left + scrolledRes[0].effW <= 520);
    assert.ok(scrolledRes[0].top >= 6 && scrolledRes[0].top + scrolledRes[0].effH <= 300);
});

test('purges stale 174,000 SILVERM lock on 161,000 candle and never suggests far-OTM 174,000 CE when Silver Mini trades at 161,000', () => {
    const { engine, storage } = loadAiEngine();

    // Seed a corrupted stale localStorage lock at 174,000 on a candle whose real price is ~161,589
    const candles = [];
    let t = 1796880000;
    let p = 160000;
    for (let i = 0; i < 120; i++) {
        let delta = 0;
        if (i < 35) delta = -180 + Math.sin(i) * 30;
        else if (i < 95) delta = 220 + Math.cos(i * 0.25) * 35;
        else delta = -240 + Math.sin(i * 0.25) * 35;
        const open = p;
        const close = p + delta;
        const high = Math.max(open, close) + 80;
        const low = Math.min(open, close) - 80;
        candles.push({ time: t + i * 300, open, high, low, close, volume: 2600 });
        p = close;
    }

    const targetBar = candles[50];
    const staleLockKey = 'rf_ai_charts_locked_signals_v6::SILVERM_INR|5m|500|1000';
    const legacyV5Key = 'rf_ai_charts_locked_signals_v5::SILVERM_INR|5m|500|1000';
    storage.set(legacyV5Key, JSON.stringify([{ id: 'OLD_V5', profitPts: 500, profitPts2: 825 }]));
    storage.set(staleLockKey, JSON.stringify([{
        id: `AI_BUY_${targetBar.time}`,
        symbol: 'SILVERM_INR',
        interval: '5m',
        time: targetBar.time,
        signalTime: targetBar.time,
        direction: 'BUY',
        strengthTier: 'Mid Buy',
        entry: 174000,
        tgt1: 174600,
        tgt2: 174950,
        sl1: 173500,
        sl2: 173000,
        status: 'ACTIVE'
    }]));

    // 1. Consistency check must reject 174,000 on ~160k candle and accept normal 0.2% intraday variation
    assert.equal(engine.isLockedSignalConsistentWithCandle({ entry: 174000 }, { open: 161483, high: 161660, low: 161289, close: 161589 }), false);
    assert.equal(engine.isLockedSignalConsistentWithCandle({ entry: 161500 }, { open: 161483, high: 161660, low: 161289, close: 161589 }), true);

    // 2. Engine must purge the stale 174,000 lock instead of displaying it
    const res = engine.generateAiChartSignals(candles, {
        symbol: 'SILVERM_INR',
        interval: '5m',
        minProfitPts: 500,
        maxProfitPts: 1000,
        decimals: 0,
        useLocalStorage: true
    });
    for (const s of res.signals) {
        assert.ok(s.entry < 170000, `Stale 174,000 lock must be purged, got entry ${s.entry}`);
    }
    assert.equal(storage.has(legacyV5Key), false, 'Legacy v5 locked cache with fixed 270-479 targets must be cleaned automatically');

    // 3. Even if a stale sig.entry=174000 were passed directly to buildOptionSuggestionPlan with candleClose=161589
    //    and live SILVERM Option Chain spot=161000, it must snap cleanly to 161,000/162,000 ATM — NEVER 174,000!
    const liveSilvermOc = {
        symbol: 'SILVERM',
        currency: 'INR',
        expiry: '2026-12-28',
        spotPrice: 161029,
        atmStrike: 161000,
        rows: [
            { strike: 160000, ceLtp: 7081.5, peLtp: 6348, isAtm: false },
            { strike: 161000, ceLtp: 6577, peLtp: 6804, isAtm: true },
            { strike: 162000, ceLtp: 6062.5, peLtp: 7312.5, isAtm: false },
            { strike: 174000, ceLtp: 2150, peLtp: 14800, isAtm: false }
        ]
    };
    const planWithCandleGuard = engine.buildOptionSuggestionPlan(
        { id: 'STALE', direction: 'BUY', entry: 174000, tgt1: 174600, tgt2: 174950, sl1: 173500, sl2: 173000 },
        liveSilvermOc,
        'SILVERM_INR',
        'SILVERM',
        null,
        161254
    );
    assert.equal(planWithCandleGuard.atmStrike, 161000);
    assert.equal(planWithCandleGuard.contractLabel, 'SILVERM 28DEC2026 161000 CE (Lot = 5)');
    assert.equal(planWithCandleGuard.optEntry, 6577);

    // Also test without candleRefPrice when futures diverges >5% from live Option Chain spot
    const planWithSpotGuard = engine.buildOptionSuggestionPlan(
        { id: 'FAR_FUT', direction: 'BUY', entry: 174000, tgt1: 174600, tgt2: 174950, sl1: 173500, sl2: 173000 },
        liveSilvermOc,
        'SILVERM_INR',
        'SILVERM'
    );
    assert.equal(planWithSpotGuard.atmStrike, 161000);
    assert.equal(planWithSpotGuard.contractLabel, 'SILVERM 28DEC2026 161000 CE (Lot = 5)');
    assert.equal(planWithSpotGuard.optEntry, 6577);
});

test('sanitizeAiCandleWicks, mergeLiveTickIntoAiCandles, and reconcileHistoryWithLiveCandles block sudden giant Gold Mini candles (118,056 vs 128,917)', () => {
    const { engine } = loadAiEngine();
    const baseTime = 1796880000;
    const candles = [];
    for (let i = 0; i < 15; i++) {
        const o = 128860 + (i % 2 === 0 ? 15 : -10);
        const c = o + (i % 2 === 0 ? 30 : -25);
        candles.push({
            time: baseTime + i * 300,
            open: o,
            high: Math.max(o, c) + 45,
            low: Math.min(o, c) - 45,
            close: c,
            volume: 300
        });
    }

    // 1. Live tick feed suddenly drops -8.5% to 118,056 TWICE -> hard >2.5% wall must reject BOTH ticks!
    const liveSeries = candles.map(c => ({ ...c }));
    const lastTime = liveSeries[liveSeries.length - 1].time;
    const r1 = engine.mergeLiveTickIntoAiCandles(liveSeries, '5m', { livePrice: 118056, liveTime: lastTime + 20, marketState: 'OPEN' });
    const r2 = engine.mergeLiveTickIntoAiCandles(liveSeries, '5m', { livePrice: 118060, liveTime: lastTime + 25, marketState: 'OPEN' });
    assert.equal(r1.changed, false, 'First -8.5% impossible intraday fallback tick must be rejected');
    assert.equal(r2.changed, false, 'Repeated -8.5% impossible intraday fallback tick must also be rejected');
    assert.ok(liveSeries[liveSeries.length - 1].low > 128000, `Bar low must stay clean above 128k, got ${liveSeries[liveSeries.length - 1].low}`);

    // 2. sanitizeAiCandleWicks repairs giant solid body (open: 118056, close: 128917) cleanly
    const corrupted = candles.map(c => ({ ...c }));
    corrupted.push({
        time: baseTime + 15 * 300,
        open: 118056,
        high: 128925,
        low: 118056,
        close: 128917,
        volume: 250
    });
    const repaired = engine.sanitizeAiCandleWicks(corrupted);
    assert.ok(repaired[repaired.length - 1].open > 128500, `Expected repaired open > 128500, got ${repaired[repaired.length - 1].open}`);
    assert.ok(repaired[repaired.length - 1].low > 128200, `Expected repaired low > 128200, got ${repaired[repaired.length - 1].low}`);
    assert.equal(repaired[repaired.length - 1].close, 128917);

    // 3. reconcileHistoryWithLiveCandles rejects an existing glitched bar whose low fell -8.5%
    const freshHist = candles.map(c => ({ ...c }));
    const badLive = candles.map(c => ({ ...c }));
    badLive[badLive.length - 1].low = 118056;
    const reconciled = engine.reconcileHistoryWithLiveCandles(freshHist, badLive, '5m');
    assert.ok(reconciled[reconciled.length - 1].low > 128000, 'Reconcile must not inherit glitched -8.5% live low');
});

test('computeOptionPricesForSpotLevel & buildOptionPriceScaleTicks align live CE/PE series accurately beside the chart price scale', () => {
    const { engine } = loadAiEngine();

    const goldmOc = {
        symbol: 'GOLDM',
        currency: 'INR',
        expiry: '2026-12-29',
        spotPrice: 128917,
        atmStrike: 129000,
        rows: [
            { strike: 126000, ceLtp: 4950, peLtp: 1850, isAtm: false },
            { strike: 127000, ceLtp: 4320, peLtp: 2240, isAtm: false },
            { strike: 128000, ceLtp: 3760, peLtp: 2700, isAtm: false },
            { strike: 129000, ceLtp: 3273, peLtp: 3220, isAtm: true },
            { strike: 130000, ceLtp: 2820, peLtp: 3780, isAtm: false },
            { strike: 131000, ceLtp: 2410, peLtp: 4410, isAtm: false },
            { strike: 132000, ceLtp: 2040, peLtp: 5090, isAtm: false }
        ]
    };

    // 1. At liveSpot (128,917), ATM 129,000 CE & PE match the exact live Option Chain LTP!
    const atLive = engine.computeOptionPricesForSpotLevel(128917, goldmOc, 'GOLDM_INR', 128917);
    assert.equal(atLive.activeStrike, 129000);
    assert.equal(atLive.expiryTag, '29DEC2026');
    assert.equal(atLive.isLiveOc, true);
    assert.equal(atLive.ce, 3273);
    assert.equal(atLive.pe, 3220);

    // 2. When underlying moves UP (+2,000 to 130,917), CE rises strongly & PE falls; when DOWN (-2,000 to 126,917), PE rises & CE falls
    const atUp = engine.computeOptionPricesForSpotLevel(130917, goldmOc, 'GOLDM_INR', 128917);
    const atDown = engine.computeOptionPricesForSpotLevel(126917, goldmOc, 'GOLDM_INR', 128917);
    assert.equal(atUp.ce, 4320, 'Up +2000 spot should map effK=127000 -> CE 4320');
    assert.equal(atUp.pe, 2240, 'Up +2000 spot should map effK=127000 -> PE 2240');
    assert.equal(atDown.ce, 2410, 'Down -2000 spot should map effK=131000 -> CE 2410');
    assert.equal(atDown.pe, 4410, 'Down -2000 spot should map effK=131000 -> PE 4410');

    // 3. buildOptionPriceScaleTicks generates monotonic vertical CE/PE ticks + liveRow + crosshairRow
    const topP = 136000;
    const botP = 122000;
    const paneHeight = 360;
    const priceToY = (p) => ((topP - p) / (topP - botP)) * paneHeight;
    const yToPrice = (y) => topP - (y / paneHeight) * (topP - botP);

    const scale = engine.buildOptionPriceScaleTicks({
        paneHeight,
        priceToY,
        yToPrice,
        liveSpot: 128917,
        crosshairY: priceToY(126917),
        ocData: goldmOc,
        chartSymbol: 'GOLDM_INR'
    });

    assert.ok(scale.ticks.length >= 4, `Expected >= 4 vertical ticks, got ${scale.ticks.length}`);
    assert.ok(scale.liveRow, 'liveRow must be present');
    assert.equal(scale.liveRow.ce, 3273);
    assert.equal(scale.liveRow.pe, 3220);
    assert.ok(scale.crosshairRow, 'crosshairRow must be present');
    assert.equal(scale.crosshairRow.ce, 2410);
    assert.equal(scale.crosshairRow.pe, 4410);

    // Verify strict visual monotonicity top-to-bottom: CE decreases downward, PE increases downward
    for (let i = 1; i < scale.ticks.length; i++) {
        assert.ok(scale.ticks[i].y > scale.ticks[i - 1].y, 'Ticks must be sorted top to bottom');
        assert.ok(scale.ticks[i].ce <= scale.ticks[i - 1].ce, 'CE must decrease as price goes down');
        assert.ok(scale.ticks[i].pe >= scale.ticks[i - 1].pe, 'PE must increase as price goes down');
    }

    // 4. Custom strike selection (130,000) returns exact 130,000 CE/PE at liveSpot
    const customAtLive = engine.computeOptionPricesForSpotLevel(128917, goldmOc, 'GOLDM_INR', 128917, 130000);
    assert.equal(customAtLive.activeStrike, 130000);
    assert.equal(customAtLive.ce, 2820);
    assert.equal(customAtLive.pe, 3780);

    // 5. Stale/illiquid BSE SENSEX deep-ITM Call print (720.1 < ATM 794.7) must NEVER flatten CE ladder above spot
    const staleSensexOc = {
        symbol: 'SENSEX',
        currency: 'INR',
        expiry: '2026-12-17',
        spotPrice: 83839.77,
        atmStrike: 83800,
        rows: [
            { strike: 83300, ceLtp: 720.1, peLtp: 340.0, isAtm: false },
            { strike: 83500, ceLtp: 720.1, peLtp: 440.0, isAtm: false },
            { strike: 83800, ceLtp: 794.7, peLtp: 610.0, isAtm: true },
            { strike: 84000, ceLtp: 675.0, peLtp: 760.0, isAtm: false }
        ]
    };
    const sxAtLive = engine.computeOptionPricesForSpotLevel(83839.77, staleSensexOc, '^BSESN', 83839.77);
    const sxUp500 = engine.computeOptionPricesForSpotLevel(84339.77, staleSensexOc, '^BSESN', 83839.77);
    const sxUp1000 = engine.computeOptionPricesForSpotLevel(84839.77, staleSensexOc, '^BSESN', 83839.77);
    assert.equal(sxAtLive.ce, 794.7);
    assert.ok(sxUp500.ce > sxAtLive.ce + 220, `SENSEX CE at +500 spot must rise strongly above ATM 794.7, got ${sxUp500.ce}`);
    assert.ok(sxUp1000.ce > sxUp500.ce + 250, `SENSEX CE at +1000 spot must rise strictly above +500 level, got ${sxUp1000.ce}`);
});

test('eliminates consecutive flat-ceiling giant candles & giant unconfirmed upper wick while preserving genuine breakouts', () => {
    const { engine } = loadAiEngine();
    const baseTime = 1796900000;
    const baseSeries = [];
    // 14 normal 5m Silver Mini candles around ~156,000 with ~180 pt ranges
    for (let i = 0; i < 14; i++) {
        const o = 156000 + (i % 3) * 35 - (i % 2) * 20;
        const c = o + (i % 2 === 0 ? 75 : -65);
        baseSeries.push({
            time: baseTime + i * 300,
            open: o,
            high: Math.max(o, c) + 55,
            low: Math.min(o, c) - 55,
            close: c,
            volume: 280
        });
    }

    // Exact 4-bar flat-ceiling defect from user screenshot:
    // Bar N-3: green body at bottom + giant green upper wick up to fake ceiling Y = 157,950 (+1.2%)
    // Bar N-2: giant solid red tower from open=157,950 down to close=156,050
    // Bar N-1: second consecutive giant solid red tower from open=157,950 down to close=156,010
    // Bar N: normal red candle at bottom
    const ceilingY = 157950;
    const corrupted = baseSeries.map(c => ({ ...c }));
    corrupted.push(
        { time: baseTime + 14 * 300, open: 156000, high: ceilingY, low: 155960, close: 156120, volume: 260 },
        { time: baseTime + 15 * 300, open: ceilingY, high: ceilingY, low: 156020, close: 156050, volume: 290 },
        { time: baseTime + 16 * 300, open: ceilingY, high: ceilingY, low: 155980, close: 156010, volume: 310 },
        { time: baseTime + 17 * 300, open: 156010, high: 156040, low: 155890, close: 155920, volume: 240 }
    );

    // 1. sanitizeAiCandleWicks repairs BOTH red towers AND clamps Bar N-3's giant upper wick
    const cleaned = engine.sanitizeAiCandleWicks(corrupted);
    assert.equal(cleaned.length, corrupted.length);
    for (let idx = 14; idx <= 17; idx++) {
        const b = cleaned[idx];
        assert.ok(b.high < 156600, `Bar #${idx} high (${b.high}) must be clamped cleanly below fake ceiling ${ceilingY}`);
        assert.ok(b.open < 156600, `Bar #${idx} open (${b.open}) must stay near real trading range`);
        assert.ok(b.high - b.low < 700, `Bar #${idx} range (${b.high - b.low}) must stay proportional to neighbors`);
    }

    // 2. reconcileHistoryWithLiveCandles rejects stale scale-shifted tail bars & anchors rolled live opens
    const fetched = baseSeries.map(c => ({ ...c }));
    const staleLive = baseSeries.map(c => ({ ...c }));
    staleLive[staleLive.length - 1] = {
        ...staleLive[staleLive.length - 1],
        high: ceilingY // glitched overlap high
    };
    staleLive.push(
        { time: baseTime + 14 * 300, open: ceilingY, high: ceilingY, low: 155980, close: 156060, volume: 80 },
        { time: baseTime + 15 * 300, open: ceilingY, high: ceilingY, low: 155950, close: 156020, volume: 70 }
    );
    const reconciled = engine.reconcileHistoryWithLiveCandles(fetched, staleLive, '5m');
    for (const b of reconciled.slice(-4)) {
        assert.ok(b.high < 156600, `Reconciled tail high (${b.high}) must not inherit fake ceiling ${ceilingY}`);
        assert.ok(b.open < 156600, `Reconciled tail open (${b.open}) must anchor cleanly to previous close`);
    }

    // 3. Genuine multi-bar rally where adjacent bodies actually climb and stay higher IS preserved
    const genuine = baseSeries.map(c => ({ ...c }));
    genuine.push(
        { time: baseTime + 14 * 300, open: 156050, high: 156480, low: 156030, close: 156440, volume: 500 },
        { time: baseTime + 15 * 300, open: 156440, high: 156880, low: 156400, close: 156850, volume: 560 },
        { time: baseTime + 16 * 300, open: 156850, high: 157250, low: 156810, close: 157200, volume: 540 }
    );
    const genuineCleaned = engine.sanitizeAiCandleWicks(genuine);
    assert.equal(genuineCleaned[14].close, 156440);
    assert.equal(genuineCleaned[15].close, 156850);
    assert.equal(genuineCleaned[16].close, 157200);
    assert.ok(genuineCleaned[16].high >= 157200, 'Genuine sustained rally high must be preserved');
});

test('resolvePaneIndicators, extractSavedCandleIndicatorSelection & PIVOT series enable per-screen custom and My Picks indicators', () => {
    const { engine } = loadAiEngine();

    // 1. normalizeOptionalIndicators & resolvePaneIndicators allow global default vs per-pane custom override
    const globalFlags = engine.normalizeOptionalIndicators({ emaCross: true, vwap: true });
    assert.deepEqual({ ...globalFlags }, {
        emaCross: true,
        supertrend: false,
        vwap: true,
        bb: false,
        pivot: false,
        volume: false
    });

    const paneDefault = engine.resolvePaneIndicators(globalFlags, null);
    assert.deepEqual({ ...paneDefault }, { ...globalFlags }, 'Pane without custom override inherits global flags');

    const panePartial = engine.resolvePaneIndicators(globalFlags, { pivot: true });
    assert.deepEqual({ ...panePartial }, {
        emaCross: true,
        supertrend: false,
        vwap: true,
        bb: false,
        pivot: true,
        volume: false
    }, 'Partial custom override adds/overrides only specified keys while inheriting unspecified global flags');

    const paneCustom = engine.resolvePaneIndicators(globalFlags, {
        emaCross: false,
        supertrend: true,
        vwap: false,
        bb: false,
        pivot: true,
        volume: true
    });
    assert.deepEqual({ ...paneCustom }, {
        emaCross: false,
        supertrend: true,
        vwap: false,
        bb: false,
        pivot: true,
        volume: true
    }, 'Full per-pane custom selection operates independently of global flags');

    // 2. extractSavedCandleIndicatorSelection maps Candle Chart config (including vol -> volume) cleanly
    const fromCandleFlags = engine.extractSavedCandleIndicatorSelection({
        emaCross: true,
        supertrend: false,
        vwap: true,
        bb: true,
        vol: true,
        pivot: true
    });
    assert.deepEqual({ ...fromCandleFlags }, {
        emaCross: true,
        supertrend: false,
        vwap: true,
        bb: true,
        pivot: true,
        volume: true
    });

    // Empty object safely defaults all 6 keys to false
    assert.deepEqual({ ...engine.extractSavedCandleIndicatorSelection({}) }, {
        emaCross: false,
        supertrend: false,
        vwap: false,
        bb: false,
        pivot: false,
        volume: false
    });

    // 3. PIVOT indicator builds R3/R2/R1/P/S1/S2/S3 price lines only when enabled
    const candles = makeTrendingConfluenceCandles(90, 24000);
    const analysis = engine.generateAiChartSignals(candles, {
        symbol: '^NSEI',
        interval: '5m',
        minProfitPts: 25,
        maxProfitPts: 50,
        decimals: 2,
        useLocalStorage: false
    });

    const pivotOff = engine.buildOptionalIndicatorSeriesData(candles, analysis.indicators, { pivot: false });
    assert.deepEqual([...pivotOff.pivots], []);

    const pivotOn = engine.buildOptionalIndicatorSeriesData(candles, analysis.indicators, { pivot: true });
    assert.equal(pivotOn.pivots.length, 7);
    assert.deepEqual(Array.from(pivotOn.pivots, p => p.title), ['R3', 'R2', 'R1', 'P', 'S1', 'S2', 'S3']);
    assert.ok(pivotOn.pivots.every(p => Number.isFinite(p.price) && p.price > 0));
});

test('computeDynamicTargetPlan & buildOptionSuggestionPlan produce unique setup-specific Points Targeted instead of fixed 270-479 / 27-48 constants', () => {
    const { engine } = loadAiEngine();

    const liveSilvermOc = {
        symbol: 'SILVERM',
        currency: 'INR',
        expiry: '2026-12-28',
        spotPrice: 161100,
        atmStrike: 161000,
        rows: [
            { strike: 160500, ceLtp: 7050, peLtp: 6420, isAtm: false },
            { strike: 161000, ceLtp: 6800, peLtp: 6697, isAtm: true },
            { strike: 161500, ceLtp: 6540, peLtp: 6975, isAtm: false }
        ]
    };

    // Setup A: Modest Low Buy — small body, muted volume (0.85x), high RSI (69), tight pivot resistance (220 pts)
    const modestTarget = engine.computeDynamicTargetPlan({
        candle: { open: 161020, high: 161190, low: 160990, close: 161105 },
        direction: 'BUY',
        scored: {
            bullScore: 68,
            effAtr: 185,
            curEr: 0.25,
            curRsi: 69,
            bodyRatio: 0.425,
            closePos: 0.575,
            upperWickRatio: 0.425,
            lowerWickRatio: 0.15,
            hasRealVol: true,
            volRatio: 0.85,
            stDistAtr: 1.9,
            isBullFlip: false
        },
        bestScore: 68,
        effAtr: 185,
        bbUp: 161310,
        bbLo: 160600,
        bbRoom: 205,
        pivotRoom: 220,
        minProfitPts: 500,
        maxProfitPts: 1000,
        decimals: 0
    });

    // Setup B: Explosive Strong Buy — full-body marubozu candle, 2.2x institutional volume surge, ST flip, wide Pivot/BB/RSI runway
    const explosiveTarget = engine.computeDynamicTargetPlan({
        candle: { open: 160780, high: 161240, low: 160760, close: 161225 },
        direction: 'BUY',
        scored: {
            bullScore: 91,
            effAtr: 390,
            curEr: 0.56,
            curRsi: 54,
            bodyRatio: 0.927,
            closePos: 0.968,
            upperWickRatio: 0.031,
            lowerWickRatio: 0.041,
            hasRealVol: true,
            volRatio: 2.2,
            stDistAtr: 0.9,
            isBullFlip: true
        },
        bestScore: 91,
        effAtr: 390,
        bbUp: 162100,
        bbLo: 160300,
        bbRoom: 875,
        pivotRoom: 940,
        minProfitPts: 500,
        maxProfitPts: 1000,
        decimals: 0
    });

    // Spot target ranges must stay within band [500, 1000] and differ meaningfully by setup quality
    assert.ok(modestTarget.tgt1Pts >= 500 && modestTarget.tgt1Pts <= 1000);
    assert.ok(explosiveTarget.tgt1Pts >= 500 && explosiveTarget.tgt1Pts <= 1000);
    assert.ok(explosiveTarget.tgt1Pts > modestTarget.tgt1Pts + 120,
        `Explosive setup Tgt1 (${explosiveTarget.tgt1Pts}) must exceed modest setup (${modestTarget.tgt1Pts}) by >120 pts`);
    assert.ok(explosiveTarget.tgt2Pts > modestTarget.tgt2Pts + 140,
        `Explosive setup Tgt2 (${explosiveTarget.tgt2Pts}) must exceed modest setup (${modestTarget.tgt2Pts}) by >140 pts`);

    // Verify option Points Targeted also varies dynamically (neither stuck at 270–479!)
    const modestPlan = engine.buildOptionSuggestionPlan({
        id: 'MODEST_BUY',
        direction: 'BUY',
        strengthScore: 68,
        movePotential: modestTarget.movePotential,
        entry: 161105,
        tgt1: 161105 + modestTarget.tgt1Pts,
        tgt2: 161105 + modestTarget.tgt2Pts,
        sl1: 160680,
        sl2: 160350
    }, liveSilvermOc, 'SILVERM_INR', 'SILVERM');

    const explosivePlan = engine.buildOptionSuggestionPlan({
        id: 'EXPLOSIVE_BUY',
        direction: 'BUY',
        strengthScore: 91,
        movePotential: explosiveTarget.movePotential,
        entry: 161225,
        tgt1: 161225 + explosiveTarget.tgt1Pts,
        tgt2: 161225 + explosiveTarget.tgt2Pts,
        sl1: 160740,
        sl2: 160320
    }, liveSilvermOc, 'SILVERM_INR', 'SILVERM');

    assert.notEqual(`${modestPlan.optPts1}-${modestPlan.optPts2}`, `${explosivePlan.optPts1}-${explosivePlan.optPts2}`,
        'Distinct market conditions must produce distinct Points Targeted ranges');
    assert.ok(explosivePlan.optPts1 > modestPlan.optPts1 + 80,
        `Explosive option Tgt1 (${explosivePlan.optPts1}) must clearly exceed modest (${modestPlan.optPts1})`);
    assert.ok(explosivePlan.optPts2 > modestPlan.optPts2 + 120,
        `Explosive option Tgt2 (${explosivePlan.optPts2}) must clearly exceed modest (${modestPlan.optPts2})`);

    // End-to-end check: generateAiChartSignals over varied Nifty candles emits distinct profitPts across signals (never constant 50 / 82.5)
    const variedNiftyCandles = [];
    let t = 1710000000;
    let p = 24000;
    for (let i = 0; i < 180; i++) {
        let delta = 0;
        let vol = 1500;
        if (i < 35) {
            delta = -24 + Math.sin(i) * 4;
            vol = 1800;
        } else if (i < 75) {
            delta = 26 + (i % 4) * 3;
            vol = 2100 + (i - 35) * 20;
        } else if (i < 110) {
            delta = -34 - (i % 3) * 6;
            vol = 3600 + (i - 75) * 40;
        } else {
            delta = 46 + (i % 5) * 5;
            vol = 5200 + (i - 110) * 60;
        }
        const open = p;
        const close = p + delta;
        const high = Math.max(open, close) + 12;
        const low = Math.min(open, close) - 10;
        variedNiftyCandles.push({ time: t + i * 300, open, high, low, close, volume: vol });
        p = close;
    }
    const niftyRes = engine.generateAiChartSignals(variedNiftyCandles, {
        symbol: '^NSEI',
        interval: '5m',
        minProfitPts: 50,
        maxProfitPts: 100,
        decimals: 2,
        useLocalStorage: false
    });
    assert.ok(niftyRes.signals.length >= 2, `Expected >=2 signals on varied multi-regime chart, got ${niftyRes.signals.length}`);
    const uniqueRanges = new Set(niftyRes.signals.map(s => `${s.profitPts}|${s.profitPts2}`));
    assert.ok(uniqueRanges.size >= 2, `Signals across distinct volume/candle regimes must not share identical targets, got ${Array.from(uniqueRanges).join(', ')}`);

    // Basis/historical-swing guard: when historical signal spot (148,000) is >5% below live OC spot (161,100),
    // option Points Targeted must still derive from the actual 640-900 pt move — NOT the 13,100 pt spot gap!
    const basisSnappedPlan = engine.buildOptionSuggestionPlan({
        id: 'HIST_SILVER_BUY',
        direction: 'BUY',
        strengthScore: 79,
        movePotential: 0.46,
        entry: 148000,
        tgt1: 148640,
        tgt2: 148900,
        sl1: 147480,
        sl2: 147100,
        profitPts: 640,
        profitPts2: 900,
        riskPts1: 520,
        riskPts: 900
    }, liveSilvermOc, 'SILVER_INR', 'SILVER');
    assert.ok(basisSnappedPlan.optPts1 >= 250 && basisSnappedPlan.optPts1 <= 520,
        `Basis-snapped historical Silver optPts1 must reflect 640 pt move, got ${basisSnappedPlan.optPts1}`);
    assert.ok(basisSnappedPlan.optPts2 > basisSnappedPlan.optPts1 && basisSnappedPlan.optPts2 <= 750,
        `Basis-snapped historical Silver optPts2 must reflect 900 pt move, got ${basisSnappedPlan.optPts2}`);
});

test('computeCandleAtmOptionOhlc returns accurate ATM Call & Put Open/High/Low/Close prices for any hovered candle', () => {
    const { engine } = loadAiEngine();

    const niftyOc = {
        symbol: 'NIFTY',
        currency: 'INR',
        expiry: '2026-12-15',
        spotPrice: 25719.45,
        atmStrike: 25700,
        rows: [
            { strike: 25650, ceLtp: 215.2, peLtp: 112.4, isAtm: false },
            { strike: 25700, ceLtp: 180.7, peLtp: 137.3, isAtm: true },
            { strike: 25750, ceLtp: 151.1, peLtp: 165.8, isAtm: false }
        ]
    };

    // 1. Live NIFTY green candle closing at exact OC spot (25719.45) -> ATM 25,700 CE & PE Close match OC LTP
    const liveBar = { open: 25695, high: 25748, low: 25680, close: 25719.45 };
    const liveOhlc = engine.computeCandleAtmOptionOhlc(liveBar, niftyOc, '^NSEI', 25719.45, 'NIFTY');
    assert.equal(liveOhlc.atmStrike, 25700);
    assert.equal(liveOhlc.ceLabel, 'NIFTY50 22DEC2026 25700 CE (Lot = 75)');
    assert.equal(liveOhlc.peLabel, 'NIFTY50 22DEC2026 25700 PE (Lot = 75)');
    assert.equal(liveOhlc.expiryTag, '22DEC2026');
    assert.equal(liveOhlc.isLiveOc, true);
    assert.equal(liveOhlc.ce.close, 180.7);
    assert.equal(liveOhlc.pe.close, 137.3);
    assert.ok(liveOhlc.ce.low <= liveOhlc.ce.open && liveOhlc.ce.open <= liveOhlc.ce.close && liveOhlc.ce.close <= liveOhlc.ce.high,
        'CE OHLC on bullish candle must satisfy low <= open <= close <= high');
    assert.ok(liveOhlc.pe.low <= liveOhlc.pe.close && liveOhlc.pe.close <= liveOhlc.pe.open && liveOhlc.pe.open <= liveOhlc.pe.high,
        'PE OHLC on bullish candle must move inversely (low <= close <= open <= high)');
    assert.ok(liveOhlc.ce.diff > 0 && liveOhlc.pe.diff < 0);

    // 2. Earlier NIFTY candle trading around 25,920 -> ATM snaps to 25,900 (ATM when that candle formed!)
    const histBar = { open: 25895, high: 25945, low: 25885, close: 25920 };
    const histOhlc = engine.computeCandleAtmOptionOhlc(histBar, niftyOc, '^NSEI', 25719.45, 'NIFTY');
    assert.equal(histOhlc.atmStrike, 25900);
    assert.equal(histOhlc.ceLabel, 'NIFTY50 22DEC2026 25900 CE (Lot = 75)');
    assert.equal(histOhlc.peLabel, 'NIFTY50 22DEC2026 25900 PE (Lot = 75)');
    assert.ok(histOhlc.ce.close > 150 && histOhlc.ce.close < 220, `Historical ATM CE should stay ATM-calibrated, got ${histOhlc.ce.close}`);
    assert.ok(histOhlc.pe.close > 110 && histOhlc.pe.close < 180, `Historical ATM PE should stay ATM-calibrated, got ${histOhlc.pe.close}`);
    assert.ok(histOhlc.ce.low <= Math.min(histOhlc.ce.open, histOhlc.ce.close) && histOhlc.ce.high >= Math.max(histOhlc.ce.open, histOhlc.ce.close));
    assert.ok(histOhlc.pe.low <= Math.min(histOhlc.pe.open, histOhlc.pe.close) && histOhlc.pe.high >= Math.max(histOhlc.pe.open, histOhlc.pe.close));

    // 3. Bearish MCX SILVERM candle -> CE drops while PE rises sharply
    const silvermOc = {
        symbol: 'SILVERM',
        currency: 'INR',
        expiry: '2026-12-28',
        spotPrice: 161100,
        atmStrike: 161000,
        rows: [
            { strike: 160000, ceLtp: 7320, peLtp: 6180, isAtm: false },
            { strike: 161000, ceLtp: 6800, peLtp: 6697, isAtm: true },
            { strike: 162000, ceLtp: 6290, peLtp: 7240, isAtm: false }
        ]
    };
    const bearSilverBar = { open: 161240, high: 161360, low: 160720, close: 160840 };
    const silverOhlc = engine.computeCandleAtmOptionOhlc(bearSilverBar, silvermOc, 'SILVERM_INR', 161100, 'SILVERM');
    assert.equal(silverOhlc.atmStrike, 161000);
    assert.equal(silverOhlc.optDecimals, 0);
    assert.ok(silverOhlc.ce.diff < 0, 'CE must finish negative on red Silver Mini candle');
    assert.ok(silverOhlc.pe.diff > 0, 'PE must finish positive on red Silver Mini candle');
    assert.ok(silverOhlc.pe.high >= silverOhlc.pe.close && silverOhlc.pe.open >= silverOhlc.pe.low);

    // 4. Far-month futures chart (>5% basis over live OC) translates seamlessly to active OC strike
    const farFutBar = { open: 173240, high: 173360, low: 172720, close: 172840 };
    const farOhlc = engine.computeCandleAtmOptionOhlc(farFutBar, silvermOc, 'SILVERM_INR', 173100, 'SILVERM');
    assert.equal(farOhlc.atmStrike, 161000);
    assert.ok(farOhlc.pe.close > 6500 && farOhlc.pe.close < 7500);
});

test('resolveStampedCandleAtmOptionOhlc permanently freezes closed candles and exports exact Grid 2x2 defaults', () => {
    const { engine } = loadAiEngine();
    assert.deepEqual(
        Array.from(engine.GRID_DEFAULT_SYMBOLS),
        ['SENSEX', 'NIFTY', 'SILVERM', 'GOLDM'],
        'Grid (2x2) default panes must be Top-Left SENSEX, Top-Right NIFTY, Bottom-Left SILVERM, Bottom-Right GOLDM'
    );

    engine.clearCandleOptionStamps();
    const key = engine.buildCandleOptStampCacheKey({ chartSymbol: '^NSEI', interval: '5m', expiry: '2026-12-15' });
    const stampMap = engine.loadCandleOptionStampMap(key);

    const ocAtStamp = {
        symbol: 'NIFTY',
        currency: 'INR',
        expiry: '2026-12-15',
        spotPrice: 25650,
        atmStrike: 25650,
        rows: [
            { strike: 25600, ceLtp: 192.0, peLtp: 112.0, isAtm: false },
            { strike: 25650, ceLtp: 155.4, peLtp: 146.4, isAtm: true },
            { strike: 25700, ceLtp: 121.0, peLtp: 185.0, isAtm: false }
        ]
    };

    const closedBar = { time: 1796960700, open: 25590.35, high: 25645.75, low: 25551.55, close: 25637.70 };
    const first = engine.resolveStampedCandleAtmOptionOhlc({
        bar: closedBar,
        barTimeSec: closedBar.time,
        stampMap,
        stampStorageKey: key,
        ocData: ocAtStamp,
        chartSymbol: '^NSEI',
        liveSpot: 25650,
        ocSymbol: 'NIFTY',
        isClosedBar: true,
        persist: true
    });
    assert.ok(first.stampedOhlc, 'Should stamp closed candle ATM Call & Put OHLC');
    assert.equal(first.stampedOhlc.locked, true);

    // Later live market moves +250 pts and Option Chain prices completely change!
    const ocMuchLater = {
        symbol: 'NIFTY',
        currency: 'INR',
        expiry: '2026-12-15',
        spotPrice: 25900,
        atmStrike: 25900,
        rows: [
            { strike: 25650, ceLtp: 340.0, peLtp: 48.0, isAtm: false },
            { strike: 25900, ceLtp: 148.0, peLtp: 138.0, isAtm: true }
        ]
    };

    const second = engine.resolveStampedCandleAtmOptionOhlc({
        bar: closedBar,
        barTimeSec: closedBar.time,
        stampMap,
        stampStorageKey: key,
        ocData: ocMuchLater,
        chartSymbol: '^NSEI',
        liveSpot: 25900,
        ocSymbol: 'NIFTY',
        isClosedBar: true,
        persist: true
    });
    assert.equal(second.didStamp, false, 'Already-stamped closed candle must NOT re-compute');
    assert.deepEqual(second.stampedOhlc.ce, first.stampedOhlc.ce, 'Stamped closed candle CE O/H/L/C must stay 100% fixed');
    assert.deepEqual(second.stampedOhlc.pe, first.stampedOhlc.pe, 'Stamped closed candle PE O/H/L/C must stay 100% fixed');

    // Active forming candle: Open locks on start, High/Low expand monotonically, then freeze permanently upon close
    const liveKey = engine.buildCandleOptStampCacheKey({ chartSymbol: 'SILVERM_INR', interval: '5m', expiry: '2026-12-28' });
    const liveMap = engine.loadCandleOptionStampMap(liveKey);
    const silverOc1 = {
        symbol: 'SILVERM',
        currency: 'INR',
        expiry: '2026-12-28',
        spotPrice: 161000,
        atmStrike: 161000,
        rows: [
            { strike: 160000, ceLtp: 7350, peLtp: 6150 },
            { strike: 161000, ceLtp: 6800, peLtp: 6700, isAtm: true },
            { strike: 162000, ceLtp: 6250, peLtp: 7250 }
        ]
    };
    const formingT = 1796961000;
    const tick1 = engine.resolveStampedCandleAtmOptionOhlc({
        bar: { time: formingT, open: 161000, high: 161100, low: 160950, close: 161100 },
        barTimeSec: formingT,
        stampMap: liveMap,
        stampStorageKey: liveKey,
        ocData: silverOc1,
        chartSymbol: 'SILVERM_INR',
        liveSpot: 161100,
        ocSymbol: 'SILVERM',
        isClosedBar: false,
        persist: false
    });
    const stampedOpenCe = tick1.stampedOhlc.ce.open;
    const stampedOpenPe = tick1.stampedOhlc.pe.open;
    const peakHighCe = tick1.stampedOhlc.ce.high;

    // Even if spot drops later in the same candle and far-month basis shifts, Open & intraday peak stay intact
    const tick2 = engine.resolveStampedCandleAtmOptionOhlc({
        bar: { time: formingT, open: 161000, high: 161100, low: 160600, close: 160700 },
        barTimeSec: formingT,
        stampMap: liveMap,
        stampStorageKey: liveKey,
        ocData: { ...silverOc1, spotPrice: 160700 },
        chartSymbol: 'SILVERM_INR',
        liveSpot: 160700,
        ocSymbol: 'SILVERM',
        isClosedBar: false,
        persist: false
    });
    assert.equal(tick2.stampedOhlc.ce.open, stampedOpenCe, 'Forming candle CE Open remains fixed');
    assert.equal(tick2.stampedOhlc.pe.open, stampedOpenPe, 'Forming candle PE Open remains fixed');
    assert.ok(tick2.stampedOhlc.ce.high >= peakHighCe, 'Forming candle CE High preserves earlier intraday peak');

    // Now the candle closes -> freezes forever with its observed Open/High/Low
    const finalized = engine.resolveStampedCandleAtmOptionOhlc({
        bar: { time: formingT, open: 161000, high: 161100, low: 160600, close: 160700 },
        barTimeSec: formingT,
        stampMap: liveMap,
        stampStorageKey: liveKey,
        ocData: silverOc1,
        chartSymbol: 'SILVERM_INR',
        liveSpot: 162500,
        ocSymbol: 'SILVERM',
        isClosedBar: true,
        persist: true
    });
    assert.equal(finalized.stampedOhlc.locked, true);
    assert.equal(finalized.stampedOhlc.ce.open, stampedOpenCe);
    assert.ok(finalized.stampedOhlc.ce.high >= peakHighCe);
});

test('GOLDM Hover HUD OHLC & Suggestion Window guarantee exact strike & Entry Price parity even after old 1000-step stamps', () => {
    const { engine } = loadAiEngine();
    engine.clearCandleOptionStamps();

    const candle0310 = {
        time: 1796938800,
        open: 125797,
        high: 125848,
        low: 125675,
        close: 125712
    };

    const goldmLiveOc = {
        symbol: 'GOLDM',
        currency: 'INR',
        expiry: '2026-12-29',
        spotPrice: 125300,
        atmStrike: 125500,
        rows: [
            { strike: 124500, ceLtp: 3778, peLtp: 2965, isAtm: false },
            { strike: 125000, ceLtp: 3501, peLtp: 3192.5, isAtm: false },
            { strike: 125500, ceLtp: 3240, peLtp: 3422.5, isAtm: true },
            { strike: 126000, ceLtp: 2979.5, peLtp: 3673, isAtm: false }
        ]
    };

    // Even BEFORE live OC arrives, GOLDM fallback step must already be 500 -> 1,25,500 (never 1,26,000!)
    assert.equal(engine.getOptionStrikeStep('GOLDM_INR', null, 125712), 500);

    // Seed a legacy pre-fix 1000-step stale stamp in map at 1,26,000 PE = ₹3,890
    const key = engine.buildCandleOptStampCacheKey({ chartSymbol: 'GOLDM_INR', interval: '5m', expiry: '2026-12-29' });
    const stampMap = engine.loadCandleOptionStampMap(key);
    stampMap.set(candle0310.time, {
        barTimeSec: candle0310.time,
        barO: 125797,
        barH: 125848,
        barL: 125675,
        barC: 125712,
        atmStrike: 126000,
        isLiveOc: true,
        locked: true,
        isClosed: true,
        optDecimals: 0,
        ce: { open: 3522, high: 3555, low: 3442, close: 3466, diff: -56 },
        pe: { open: 3850, high: 3920, low: 3810, close: 3890, diff: 40 }
    });

    // When resolved with live 500-step GOLDM OC, stale legacy stamp upgrades cleanly to 1,25,500
    const res = engine.resolveStampedCandleAtmOptionOhlc({
        bar: candle0310,
        barTimeSec: candle0310.time,
        stampMap,
        stampStorageKey: key,
        ocData: goldmLiveOc,
        chartSymbol: 'GOLDM_INR',
        liveSpot: 125300,
        ocSymbol: 'GOLDM',
        isClosedBar: true,
        persist: true
    });
    assert.ok(res.stampedOhlc);
    assert.equal(res.stampedOhlc.atmStrike, 125500);
    assert.equal(res.stampedOhlc.strikeStep, 500);
    assert.ok(res.stampedOhlc.pe.close >= res.stampedOhlc.pe.low && res.stampedOhlc.pe.close <= res.stampedOhlc.pe.high);

    const plan = engine.buildOptionSuggestionPlan(
        { id: 'AI_SELL_0310', direction: 'SELL', entry: 125712, tgt1: 125100, tgt2: 124750, sl1: 126150, sl2: 126500 },
        goldmLiveOc,
        'GOLDM_INR',
        'GOLDM',
        res.stampedOhlc.pe.close,
        candle0310.close,
        res.stampedOhlc.atmStrike
    );
    assert.equal(plan.contractLabel, 'GOLDM 29DEC2026 125500 PE (Lot = 10)');
    assert.equal(plan.optEntry, res.stampedOhlc.pe.close, 'Suggestion Entry Price must exactly equal hovered candle stamped PE Close');
    assert.ok(plan.optEntry >= res.stampedOhlc.pe.low && plan.optEntry <= res.stampedOhlc.pe.high);
});

test('computeOutcomeLeaderConnector creates separated card-to-outcome-candle lines for TARGET_HIT & SL_HIT', () => {
    const { engine } = loadAiEngine();

    // 1. Card above candle -> connects bottom edge of card to top of outcome candle, offset from entryX
    const targetConn = engine.computeOutcomeLeaderConnector({
        boxLeft: 180,
        boxTop: 20,
        boxW: 250,
        boxH: 130,
        outX: 280,
        outHighY: 210,
        outLowY: 245,
        outPriceY: 214,
        entryX: 276,
        paneW: 700,
        paneH: 420
    });
    assert.ok(targetConn, 'Outcome connector must be returned for visible outcome candle');
    assert.equal(targetConn.y1, 150, 'Anchor on bottom edge of card above candle');
    assert.equal(targetConn.x2, 280);
    assert.equal(targetConn.y2, 208, 'Target arrow lands cleanly above outcome candle top');
    assert.ok(Math.abs(targetConn.x1 - 276) >= 8, 'Outcome anchor shifts away from entry anchor to avoid overlapping lines');

    // 2. Card below candle -> connects top edge of card to bottom of SL candle
    const slConn = engine.computeOutcomeLeaderConnector({
        boxLeft: 200,
        boxTop: 260,
        boxW: 220,
        boxH: 120,
        outX: 340,
        outHighY: 110,
        outLowY: 155,
        outPriceY: 150,
        entryX: 240,
        paneW: 700,
        paneH: 420
    });
    assert.ok(slConn);
    assert.equal(slConn.y1, 260);
    assert.equal(slConn.y2, 157);

    // 3. Off-screen outcome candle -> returns null instead of clipped artifact
    assert.equal(engine.computeOutcomeLeaderConnector({
        boxLeft: 100, boxTop: 20, boxW: 220, boxH: 120,
        outX: 745, outHighY: 180, outLowY: 220, outPriceY: 190,
        entryX: 200, paneW: 700, paneH: 420
    }), null);
});

test('Candle Chart Basic: segment SuperTrend (10,2 / 7,2), VWAP + ADX(14)>22 gate, first closed candle trigger, SL, 1:2/1:3 targets & CE/PE markers', () => {
    const { engine } = loadAiEngine();

    // 1. Segment-specific SuperTrend configuration
    assert.deepEqual({ ...engine.getSegmentSupertrendConfig('^NSEBANK') }, { length: 10, factor: 2, segment: 'BANKNIFTY_SENSEX', label: 'ST(10,2)' });
    assert.deepEqual({ ...engine.getSegmentSupertrendConfig('^BSESN') }, { length: 10, factor: 2, segment: 'BANKNIFTY_SENSEX', label: 'ST(10,2)' });
    assert.deepEqual({ ...engine.getSegmentSupertrendConfig('RELIANCE.NS') }, { length: 10, factor: 2, segment: 'NSE_STOCK', label: 'ST(10,2)' });
    assert.deepEqual({ ...engine.getSegmentSupertrendConfig('^NSEI') }, { length: 7, factor: 2, segment: 'NIFTY50', label: 'ST(7,2)' });
    assert.deepEqual({ ...engine.getSegmentSupertrendConfig('SILVERM_INR') }, { length: 7, factor: 2, segment: 'MCX_BULLION', label: 'ST(7,2)' });
    assert.deepEqual({ ...engine.getSegmentSupertrendConfig('GOLDM_INR') }, { length: 7, factor: 2, segment: 'MCX_BULLION', label: 'ST(7,2)' });

    // 2. Sideways chop (ADX <= 22 / < 20) -> MUST emit ZERO signals
    const sideways = makeSidewaysCandles(120, 24000);
    const sidewaysRes = engine.generateCandleChartBasicSignals(sideways, {
        symbol: '^NSEI',
        interval: '5m',
        decimals: 2,
        useLocalStorage: false
    });
    assert.equal(sidewaysRes.signals.length, 0, 'Sideways ADX <= 22 market must emit 0 Candle Chart signals');
    assert.equal(sidewaysRes.markers.length, 0);

    // 3. Trending Bank Nifty / Sensex -> ST(10,2), VWAP filter, ADX>22, SL anchor, 60-100 ATM option target & CE/PE markers
    const bnCandles = makeTrendingConfluenceCandles(150, 52000, 2.5);
    const bnRes = engine.generateCandleChartBasicSignals(bnCandles, {
        symbol: '^NSEBANK',
        interval: '5m',
        decimals: 2,
        useLocalStorage: false
    });
    assert.equal(bnRes.segmentSupertrend.length, 10);
    assert.equal(bnRes.segmentSupertrend.factor, 2);
    assert.ok(bnRes.signals.length > 0, 'Trending Bank Nifty should emit BUY/SELL trigger signals');
    assert.equal(bnRes.markers.length, bnRes.signals.length, 'Each trigger signal emits a large CE/PE chart arrow');

    const candleByT = new Map(bnCandles.map((c, idx) => [c.time, { c, idx }]));
    for (let i = 0; i < bnRes.signals.length; i++) {
        const sig = bnRes.signals[i];
        const m = bnRes.markers[i];
        const rec = candleByT.get(sig.signalTime);
        assert.ok(rec, 'Signal candle timestamp must exist');
        const { c, idx } = rec;
        const stVal = bnRes.indicators.supertrend.line[idx];
        const vwVal = bnRes.indicators.vwap[idx];
        const adxVal = bnRes.indicators.adx.adx[idx];
        assert.ok(adxVal > 22, `Expected ADX(14) > 22 on trigger, got ${adxVal}`);
        if (sig.direction === 'BUY') {
            assert.ok(c.close > c.open, 'CALL trigger must be a closed green candle');
            assert.ok(c.close > stVal && c.close > vwVal, 'CALL trigger requires 5m_Close > ST and 5m_Close > VWAP');
            assert.ok(sig.sl1 <= sig.entry && sig.sl2 <= sig.sl1, 'CALL SL must sit below entry (ST / candle Low)');
            assert.equal(m.shape, 'arrowUp');
            assert.equal(m.color, '#22c55e');
            assert.equal(m.size, 2);
            assert.equal(m.text, 'CE');
        } else {
            assert.ok(c.close < c.open, 'PUT trigger must be a closed red candle');
            assert.ok(c.close < stVal && c.close < vwVal, 'PUT trigger requires 5m_Close < ST and 5m_Close < VWAP');
            assert.ok(sig.sl1 >= sig.entry && sig.sl2 >= sig.sl1, 'PUT SL must sit above entry (ST / candle High)');
            assert.equal(m.shape, 'arrowDown');
            assert.equal(m.color, '#ef4444');
            assert.equal(m.size, 2);
            assert.equal(m.text, 'PE');
        }
        const optGain1 = sig.optTgt1 - sig.optEntry;
        const optGain2 = sig.optTgt2 - sig.optEntry;
        assert.ok(optGain1 >= 59 && optGain2 <= 101 && optGain2 > optGain1, `Bank Nifty ATM option targets expected in 60-100 pts, got ${optGain1}/${optGain2}`);
    }

    // 4. Trending Nifty 50 -> ST(7,2) and 40-60 ATM option target range
    const niftyCandles = makeTrendingConfluenceCandles(150, 24500, 1.2);
    const niftyRes = engine.generateCandleChartBasicSignals(niftyCandles, {
        symbol: '^NSEI',
        interval: '5m',
        decimals: 2,
        useLocalStorage: false
    });
    assert.equal(niftyRes.segmentSupertrend.length, 7);
    assert.equal(niftyRes.segmentSupertrend.factor, 2);
    assert.ok(niftyRes.signals.length > 0, 'Trending Nifty 50 should emit trigger signals');
    for (const sig of niftyRes.signals) {
        const optGain1 = sig.optTgt1 - sig.optEntry;
        const optGain2 = sig.optTgt2 - sig.optEntry;
        assert.ok(optGain1 >= 39 && optGain2 <= 61 && optGain2 > optGain1, `Nifty 50 ATM option targets expected in 40-60 pts, got ${optGain1}/${optGain2}`);
    }

    // 5. buildOptionalIndicatorSeriesData builds ADX(14) when adx:true and leaves DEFAULT_OPTIONAL_INDICATORS untouched
    const withAdx = engine.buildOptionalIndicatorSeriesData(bnCandles, bnRes.indicators, {
        supertrend: true,
        vwap: true,
        adx: true,
        symbol: '^NSEBANK'
    });
    assert.ok(Array.isArray(withAdx.adx) && withAdx.adx.length > 50, 'ADX(14) line series should populate when enabled');
    const withoutAdx = engine.buildOptionalIndicatorSeriesData(bnCandles, bnRes.indicators, {
        supertrend: true,
        vwap: true,
        adx: false,
        symbol: '^NSEBANK'
    });
    assert.equal(withoutAdx.adx.length, 0, 'ADX(14) series must stay empty when disabled');

    // 6. SuperTrend (7,2) large green/red arrows are generated strictly above each trigger candle
    assert.ok(Array.isArray(bnRes.st72Markers) && bnRes.st72Markers.length > 0, 'SuperTrend (7,2) markers must be emitted for Candle Chart Terminal');
    for (const m of bnRes.st72Markers) {
        assert.equal(m.size, 3, 'SuperTrend (7,2) arrows must be large (size 3)');
        assert.equal(m.position, 'aboveBar', 'Both green BUY and red SELL SuperTrend arrows must sit strictly aboveBar so candles stay fully visible');
        assert.ok(Number.isFinite(m.candleHigh), 'Marker must retain exact candleHigh for clearance rendering');
        assert.ok(
            (m.shape === 'arrowUp' && m.color === '#22c55e') ||
            (m.shape === 'arrowDown' && m.color === '#ef4444'),
            'SuperTrend (7,2) markers must be green arrowUp or red arrowDown'
        );
    }

    // 7. resolveOptionLotSize returns accurate 1-lot sizes for indices, MCX, and F&O stocks
    assert.equal(engine.resolveOptionLotSize('^NSEI'), 75);
    assert.equal(engine.resolveOptionLotSize('^NSEBANK'), 30);
    assert.equal(engine.resolveOptionLotSize('^BSESN'), 20);
    assert.equal(engine.resolveOptionLotSize('GOLDM_INR'), 10);
    assert.equal(engine.resolveOptionLotSize('SILVERM_INR'), 5);
    assert.equal(engine.resolveOptionLotSize('ICICIBANK.NS'), 700);
});

test('computeNotificationModuleAccuracy calculates exact per-module Target/SL percentages and identifies top performer across all 4 modules', () => {
    const { engine } = loadAiEngine();
    const res = engine.computeNotificationModuleAccuracy([
        { moduleName: 'All-in-One Terminal', resultText: 'TGT 1 HIT' },
        { moduleName: 'All-in-One Terminal', resultText: 'TGT 2 HIT' },
        { moduleName: 'All-in-One Terminal', resultText: 'SL 1 HIT' },
        { moduleName: 'Candle Chart Basic', resultText: 'TARGET HIT' },
        { moduleName: 'Candle Chart Basic', resultText: 'TARGET HIT' },
        { moduleName: 'Candle Chart Basic', resultText: 'TARGET HIT' },
        { moduleName: 'Candle Chart Basic', resultText: 'SL HIT' },
        { moduleName: 'AI DIGITAL', resultText: 'TARGET HIT' },
        { moduleName: 'AI DIGITAL', resultText: 'OPEN' },
        { moduleName: 'AI CHARTS', resultText: 'SL HIT' },
        { moduleName: 'AI CHARTS', resultText: 'TGT 1 HIT' }
    ]);

    assert.equal(res.modules.length, 4);
    const byKey = new Map(res.modules.map(m => [m.key, m]));
    assert.equal(byKey.get('All-in-One Terminal').successPct, 67);
    assert.equal(byKey.get('Candle Chart Basic').successPct, 75);
    assert.equal(byKey.get('AI DIGITAL').successPct, 100);
    assert.equal(byKey.get('AI DIGITAL').openCount, 1);
    assert.equal(byKey.get('AI CHARTS').successPct, 50);
    assert.equal(res.leader.key, 'AI DIGITAL');
    assert.equal(byKey.get('AI DIGITAL').isLeader, true);
    assert.equal(res.overall.total, 11);
    assert.equal(res.overall.tgtCount, 7);
    assert.equal(res.overall.slCount, 3);
    assert.equal(res.overall.successPct, 70);
});

test('formatStandardNotifResultBadge & formatStandardHitNotificationTitle enforce OPEN, Tgt 1/2 Hit, SL 1/2 Hit and clean TGT/SL HIT titles', () => {
    const { engine } = loadAiEngine();

    assert.equal(engine.formatStandardNotifResultBadge('RUNNING'), 'OPEN');
    assert.equal(engine.formatStandardNotifResultBadge('ACTIVE'), 'OPEN');
    assert.equal(engine.formatStandardNotifResultBadge('OPEN'), 'OPEN');
    assert.equal(engine.formatStandardNotifResultBadge('TARGET HIT'), 'Tgt 1 Hit');
    assert.equal(engine.formatStandardNotifResultBadge('TGT 1 HIT'), 'Tgt 1 Hit');
    assert.equal(engine.formatStandardNotifResultBadge('Target 2 Achieved'), 'Tgt 2 Hit');
    assert.equal(engine.formatStandardNotifResultBadge('TARGET HIT (Target 2 Achieved)'), 'Tgt 2 Hit');
    assert.equal(engine.formatStandardNotifResultBadge('SL HIT'), 'SL Hit');
    assert.equal(engine.formatStandardNotifResultBadge('SL 1 HIT'), 'SL Hit');
    assert.equal(engine.formatStandardNotifResultBadge('SL 2 HIT'), 'SL Hit');
    assert.equal(engine.formatStandardNotifResultBadge('Stop Loss 2 Hit'), 'SL Hit');

    const contract = 'INFY 29DEC2026 1174 PE (Lot = 400)';
    assert.equal(engine.formatStandardHitNotificationTitle('Target 2 Achieved', contract), `TGT 2 HIT : ${contract}`);
    assert.equal(engine.formatStandardHitNotificationTitle('TARGET HIT', contract), `TGT 1 HIT : ${contract}`);
    assert.equal(engine.formatStandardHitNotificationTitle('SL 1 HIT', contract), `SL HIT : ${contract}`);
    assert.equal(engine.formatStandardHitNotificationTitle('SL 2 HIT', contract), `SL HIT : ${contract}`);
    assert.equal(engine.formatStandardHitNotificationTitle('OPEN', contract), null);
});

test('lifetime accuracy store retains cumulative module results beyond 100 entries, prevents double-counting, and survives table clear', () => {
    const { engine } = loadAiEngine();
    let store = engine.createEmptyLifetimeAccuracyStore();

    // Feed 130 historical signals (> 100 table cap) across all 4 modules
    const batch = [];
    for (let i = 0; i < 130; i++) {
        const mod = i < 40
            ? 'All-in-One Terminal'
            : (i < 80 ? 'Candle Chart Basic' : (i < 110 ? 'AI DIGITAL' : 'AI CHARTS'));
        const isTgt = (mod === 'AI DIGITAL') ? (i % 5 !== 0) : (i % 2 === 0);
        batch.push({
            id: `SIG_${i}`,
            moduleName: mod,
            symbolCode: 'INFY',
            resultText: isTgt ? 'Tgt 1 Hit' : 'SL 1 Hit',
            loggedAt: 1730000000000 + i * 60000
        });
    }
    const r1 = engine.recordSignalsInLifetimeAccuracyStore(store, batch);
    assert.equal(r1.mutated, true);
    store = r1.store;

    // Simulate clearing the 100-row table (passing activeEntries = []) -> lifetime stats MUST remain intact!
    const statsAfterClear = engine.computeLifetimeModuleAccuracy(store, []);
    assert.equal(statsAfterClear.overall.total, 130);
    assert.equal(statsAfterClear.leader.key, 'AI DIGITAL');
    assert.equal(statsAfterClear.leader.successPct, 80); // 24/30

    // Add a new OPEN entry, then transition it OPEN -> Tgt 1 Hit -> Tgt 2 Hit (must count ONCE, never double-counted)
    const rOpen = engine.recordSignalsInLifetimeAccuracyStore(store, [
        { id: 'LIVE_1', moduleName: 'AI CHARTS', symbolCode: 'NIFTY', resultText: 'OPEN', loggedAt: 1731000000000 }
    ]);
    store = rOpen.store;
    const statsOpen = engine.computeLifetimeModuleAccuracy(store, []);
    const aicOpen = statsOpen.modules.find(m => m.key === 'AI CHARTS');
    assert.equal(aicOpen.total, 21);
    assert.equal(aicOpen.openCount, 1);
    assert.equal(aicOpen.tgtCount, 10);

    const rTgt1 = engine.recordSignalsInLifetimeAccuracyStore(store, [
        { id: 'LIVE_1', moduleName: 'AI CHARTS', symbolCode: 'NIFTY', resultText: 'Tgt 1 Hit', loggedAt: 1731000060000 }
    ]);
    assert.equal(rTgt1.mutated, true);
    store = rTgt1.store;

    const rTgt2 = engine.recordSignalsInLifetimeAccuracyStore(store, [
        { id: 'LIVE_1', moduleName: 'AI CHARTS', symbolCode: 'NIFTY', resultText: 'Tgt 2 Hit', loggedAt: 1731000120000 }
    ]);
    assert.equal(rTgt2.mutated, false, 'Upgrading Tgt 1 Hit -> Tgt 2 Hit must NOT double-count TGT');
    store = rTgt2.store;

    const statsResolved = engine.computeLifetimeModuleAccuracy(store, []);
    const aicResolved = statsResolved.modules.find(m => m.key === 'AI CHARTS');
    assert.equal(aicResolved.total, 21);
    assert.equal(aicResolved.openCount, 0);
    assert.equal(aicResolved.tgtCount, 11);
    assert.equal(aicResolved.slCount, 10);
    assert.equal(aicResolved.successPct, 52); // 11 / 21 = 52.38 -> 52%

    // Verify lossless archiving when exceeding maxTrackedSignals
    const rPruned = engine.recordSignalsInLifetimeAccuracyStore(store, [], { maxTrackedSignals: 200, pruneBatch: 50 });
    const statsPruned = engine.computeLifetimeModuleAccuracy(rPruned.store, []);
    assert.equal(statsPruned.overall.total, 131);
});

test('sortNotificationEntries places OPEN positions on top (newest date/time first) and CLOSED positions below (newest date/time first)', () => {
    const { engine } = loadAiEngine();
    const sorted = engine.sortNotificationEntries([
        { id: 'CLOSED_NEW', resultText: 'Tgt 2 Hit', signalTimeSec: 1797335400 }, // 15 Dec 2026 14:30 (newest overall, but CLOSED)
        { id: 'OPEN_OLD', resultText: 'OPEN', signalTimeSec: 1797240000 },        // 14 Dec 2026 (older, but OPEN)
        { id: 'CLOSED_OLD', resultText: 'SL 1 Hit', signalTimeSec: 1797150000 },  // 13 Dec 2026 (oldest CLOSED)
        { id: 'OPEN_NEW', resultText: 'OPEN', signalTimeSec: 1797330000 },        // 15 Dec 2026 13:00 (newest OPEN)
        { id: 'CLOSED_MID', resultText: 'Tgt 1 Hit', signalTimeSec: 1797280000 }  // 14 Dec 2026 late (mid CLOSED)
    ]);

    assert.deepEqual(
        Array.from(sorted, r => r.id),
        ['OPEN_NEW', 'OPEN_OLD', 'CLOSED_NEW', 'CLOSED_MID', 'CLOSED_OLD']
    );
});

test('Bollinger Bands (Upper, Middle, Lower) and indicator overlay visibility controls exist across all chart modules', () => {
    const { engine } = loadAiEngine();
    const baseSec = 1797306300;
    const candles = Array.from({ length: 70 }, (_, i) => {
        const wave = Math.sin(i * 0.35) * 45 + i * 2.5;
        const open = 25000 + wave;
        const close = open + (i % 2 === 0 ? 18 : -11);
        return {
            time: baseSec + i * 300,
            open,
            high: Math.max(open, close) + 16,
            low: Math.min(open, close) - 14,
            close,
            volume: 12000 + i * 150
        };
    });
    const bbOnly = engine.buildOptionalIndicatorSeriesData(candles, null, {
        bb: true,
        emaCross: false,
        supertrend: false,
        vwap: false,
        pivot: false,
        volume: false,
        symbol: '^NSEI'
    });
    assert.ok(bbOnly.bbUpper.length > 20, 'BB Upper Band points must be generated');
    assert.ok(bbOnly.bbMiddle.length > 20, 'BB Middle Band points must be generated');
    assert.ok(bbOnly.bbLower.length > 20, 'BB Lower Band points must be generated');
    const lastIdx = bbOnly.bbMiddle.length - 1;
    assert.ok(
        bbOnly.bbUpper[lastIdx].value > bbOnly.bbMiddle[lastIdx].value &&
        bbOnly.bbMiddle[lastIdx].value > bbOnly.bbLower[lastIdx].value,
        'Bollinger Upper > Middle > Lower Band must hold'
    );

    const aicSrc = fs.readFileSync(path.resolve('rf-ai-charts.js'), 'utf8');
    assert.match(aicSrc, /SHOW_LINES_STORAGE_KEY/, 'rf-ai-charts.js must persist visual overlay toggle');
    assert.match(aicSrc, /isPaneOverlayLinesVisible/, 'rf-ai-charts.js must gate overlays via isPaneOverlayLinesVisible');
    assert.match(aicSrc, /aic-btn-ind-vis/, 'rf-ai-charts.js must render per-pane visual overlay toggle button');
    assert.match(aicSrc, /applyLine\(pane\.series\.bbUpper,\s*showLines\s*&&\s*flags\.bb/, 'Candle Chart Basic & AI Charts must render BB Upper when showLines && flags.bb');
    assert.match(aicSrc, /applyLine\(pane\.series\.bbMiddle,\s*showLines\s*&&\s*flags\.bb/, 'Candle Chart Basic & AI Charts must render BB Middle when showLines && flags.bb');
    assert.match(aicSrc, /applyLine\(pane\.series\.bbLower,\s*showLines\s*&&\s*flags\.bb/, 'Candle Chart Basic & AI Charts must render BB Lower when showLines && flags.bb');

    const aioSrc = fs.readFileSync(path.resolve('rf-all-in-one.js'), 'utf8');
    assert.match(aioSrc, /AIO_IND_VIS_STORAGE_KEY/, 'rf-all-in-one.js must persist indicator visibility preferences');
    assert.match(aioSrc, /bbUpperSeries/, 'rf-all-in-one.js must create Bollinger Upper Band series');
    assert.match(aioSrc, /bbMiddleSeries/, 'rf-all-in-one.js must create Bollinger Middle Band series');
    assert.match(aioSrc, /bbLowerSeries/, 'rf-all-in-one.js must create Bollinger Lower Band series');
    assert.match(aioSrc, /applyAioIndicatorVisibility/, 'rf-all-in-one.js must dynamically show/hide indicators without stopping calculation');

    const htmlSrc = fs.readFileSync(path.resolve('index.html'), 'utf8');
    assert.match(htmlSrc, /id="ccb-toggle-ind-vis-btn"/, 'Candle Chart Terminal must include chart lines toggle button');
    assert.match(htmlSrc, /id="ccb-fs-toggle-ind-vis-btn"/, 'Candle Chart Fullscreen must include chart lines toggle button');
    assert.match(htmlSrc, /id="aio-ind-popover-mcx"/, 'All-in-One MCX must include indicator visibility popover');
    assert.match(htmlSrc, /id="aio-ind-popover-index"/, 'All-in-One INDEX must include indicator visibility popover');
    assert.match(htmlSrc, /id="aio-ind-popover-nse"/, 'All-in-One NSE must include indicator visibility popover');
});

test('NOTIFICATION MSG structured pipe script, Exp. Today IST detection, uniform AM/PM time + Ago (no IST), and Result badge colors', () => {
    const { engine } = loadAiEngine();

    // Fixed reference time: 15 Dec 2026 03:25 PM IST (UTC 09:55:00)
    const nowMs = Date.UTC(2026, 11, 15, 9, 55, 0);

    // 1. Non-today expiry (29DEC2026) -> NO Exp. Today and NO redundant trailing CE/PE
    const futureParts = engine.parseStructuredNotificationScriptParts({
        title: 'BUY CALL (CE): LT 29DEC2026 4250 CE (Lot = 150)',
        contractLabel: 'LT 29DEC2026 4250 CE (Lot = 150)',
        optType: 'CE',
        optStrike: 4250
    }, nowMs);
    assert.equal(futureParts.isExpiryToday, false);
    assert.equal(futureParts.pipeText, 'CALL | LT | 29DEC2026 | 4250 | Lot = 150');

    // 2. Today expiry (15DEC2026) -> MUST include Exp. Today at end without trailing PE
    const todayParts = engine.parseStructuredNotificationScriptParts({
        title: 'BUY PUT (PE): NIFTY50 15DEC2026 25900 PE (Lot = 75)',
        contractLabel: 'NIFTY50 15DEC2026 25900 PE (Lot = 75)',
        optType: 'PE',
        optStrike: 25900
    }, nowMs);
    assert.equal(todayParts.isExpiryToday, true);
    assert.equal(todayParts.pipeText, 'PUT | NIFTY50 | 15DEC2026 | 25900 | Lot = 75 | Exp. Today');

    // 3. Uniform time format (no IST) + compact H / M format (no Hr/Min/Ago)
    const tenMinAgoSec = Math.floor((nowMs - 10 * 60 * 1000) / 1000); // 03:15 PM IST
    const t10 = engine.formatUniformNotificationTime({ signalTimeSec: tenMinAgoSec, timeStr: '15:15 IST' }, nowMs);
    assert.equal(t10.clockText, '03:15 PM');
    assert.equal(t10.agoText, '10 M');
    assert.equal(t10.fullText, '03:15 PM (10 M)');
    assert.ok(!t10.fullText.includes('IST'), 'Time must never contain IST');

    const hr2Min36AgoSec = Math.floor((nowMs - (2 * 60 + 36) * 60 * 1000) / 1000);
    const t236 = engine.formatUniformNotificationTime({ signalTimeSec: hr2Min36AgoSec }, nowMs);
    assert.equal(t236.agoText, '2 H 36 M');

    // Legacy string fallback without epoch still strips IST & normalizes to 12-hour AM/PM
    const tLegacy = engine.formatUniformNotificationTime('15:15 IST', nowMs);
    assert.equal(tLegacy.clockText, '03:15 PM');
    assert.ok(!tLegacy.clockText.includes('IST'));

    // 4. Verify CSS Grid alignment for | separators, Result badge color styling, & red Exp. Today
    const cssSrc = fs.readFileSync(path.resolve('style.css'), 'utf8');
    assert.match(cssSrc, /\.notif-pipe-line\s*\{[\s\S]*?display:\s*grid;[\s\S]*?grid-template-columns:/i, 'Pipe segments must use fixed CSS grid tracks for vertical alignment');
    assert.match(cssSrc, /\.aid-res-badge\.is-open[\s\S]*?color:\s*#facc15/i, 'OPEN Result badge must be yellow');
    assert.match(cssSrc, /\.aid-res-badge\.is-target[\s\S]*?color:\s*#4ade80/i, 'Target Achieved Result badge must be green');
    assert.match(cssSrc, /\.aid-res-badge\.is-sl[\s\S]*?color:\s*#f87171/i, 'Stop Loss Result badge must be red');
    assert.match(cssSrc, /\.notif-seg-exp-today[\s\S]*?color:\s*#ef4444/i, 'Exp. Today must be styled in red');
});

test('prevents cross-expiry ₹8.38 vs ₹153.00 mismatch, guards illiquid prints, enforces Live LTP expiry matching, and self-heals corrupted records', () => {
    const { engine, digital } = (() => {
        const ctx1 = loadAiEngine();
        const digCode = fs.readFileSync(path.resolve('ai-digital-engine.js'), 'utf8');
        const digCtx = {
            window: { RfAiChartsEngine: ctx1.engine },
            localStorage: new Map(),
            Math, Date, Number, String, Array, Object, Set, Map, JSON, parseFloat, parseInt, isFinite, isNaN,
            console
        };
        digCtx.localStorage.getItem = () => null;
        digCtx.localStorage.setItem = () => {};
        digCtx.localStorage.removeItem = () => {};
        vm.createContext(digCtx);
        vm.runInContext(digCode, digCtx);
        return { engine: ctx1.engine, digital: digCtx.window.RfAiDigitalEngine };
    })();

    // 1. A 0-DTE weekly option chain (2026-12-15, ₹8.38) MUST NEVER price a 29DEC2026 monthly plan
    const decayedWeeklyOc = {
        symbol: 'NIFTY',
        currency: 'INR',
        expiry: '2026-12-15',
        spotPrice: 25920,
        atmStrike: 25900,
        rows: [
            { strike: 25850, ceLtp: 78.2, peLtp: 2.1, isAtm: false },
            { strike: 25900, ceLtp: 42.5, peLtp: 8.38, isAtm: true },
            { strike: 25950, ceLtp: 18.4, peLtp: 34.0, isAtm: false }
        ]
    };
    const putSig = {
        id: 'AIC_SELL_DEC15_1450',
        direction: 'SELL',
        entry: 25918,
        tgt1: 25848,
        tgt2: 25818,
        sl1: 25948,
        sl2: 25978,
        profitPts: 70,
        profitPts2: 100,
        riskPts1: 30,
        riskPts: 60,
        strengthScore: 84,
        signalTime: Math.floor(Date.UTC(2026, 11, 15, 9, 20, 0) / 1000)
    };
    const fallbackPlan = engine.buildOptionSuggestionPlan(putSig, decayedWeeklyOc, '^NSEI', 'NIFTY');
    assert.equal(fallbackPlan.expiryTag, '22DEC2026');
    assert.ok(fallbackPlan.optEntry >= 150, `Weekly 22DEC2026 plan must reject expired 0-DTE ₹8.38 entry, got ${fallbackPlan.optEntry}`);
    assert.equal(fallbackPlan.isLiveOc, false);

    // 2. When genuine 2026-12-29 monthly OC arrives (25900 PE = ₹211.95), it must override a poisoned ₹8.38 lockedOptEntry
    const realMonthlyOc = {
        symbol: 'NIFTY',
        currency: 'INR',
        expiry: '2026-12-29',
        spotPrice: 25900.6,
        atmStrike: 25900,
        rows: [
            { strike: 25850, ceLtp: 368.0, peLtp: 186.5, isAtm: false },
            { strike: 25900, ceLtp: 328.0, peLtp: 211.95, isAtm: true },
            { strike: 25950, ceLtp: 291.0, peLtp: 241.0, isAtm: false }
        ]
    };
    const healedPlan = engine.buildOptionSuggestionPlan(putSig, realMonthlyOc, '^NSEI', 'NIFTY', 8.38, 25918, 25900);
    assert.equal(healedPlan.isLiveOc, true);
    assert.ok(healedPlan.optEntry >= 180 && healedPlan.optEntry <= 250, `Must override poisoned ₹8.38 lock with real ~200+ entry, got ${healedPlan.optEntry}`);

    // 3. Illiquid single-leg collapse (e.g. RELIANCE 1270 PE = 1.45 vs CE = 98.75) must not price ATM Entry at ₹1.45
    const relianceOc = {
        symbol: 'RELIANCE',
        currency: 'INR',
        expiry: '2026-12-29',
        spotPrice: 1271,
        atmStrike: 1270,
        rows: [
            { strike: 1260, ceLtp: 105.0, peLtp: 14.0, isAtm: false },
            { strike: 1270, ceLtp: 98.75, peLtp: 1.45, isAtm: true },
            { strike: 1280, ceLtp: 91.0, peLtp: 22.0, isAtm: false }
        ]
    };
    const relPlan = engine.buildOptionSuggestionPlan({
        id: 'REL_SELL_TEST',
        direction: 'SELL',
        entry: 1271,
        tgt1: 1255,
        tgt2: 1245,
        sl1: 1280,
        sl2: 1288
    }, relianceOc, 'RELIANCE.NS', 'RELIANCE');
    assert.ok(relPlan.optEntry >= 50, `Illiquid PE ₹1.45 must fall back cleanly to valid ATM pricing, got ${relPlan.optEntry}`);

    // 4. resolveLedgerItemLiveLtp MUST NOT overwrite a 29DEC2026 entry with 22DEC2026 OC LTP (₹153.00)
    const weekly22Oc = {
        symbol: 'NIFTY',
        currency: 'INR',
        expiry: '2026-12-22',
        spotPrice: 25900.6,
        atmStrike: 25900,
        rows: [
            { strike: 25900, ceLtp: 237.1, peLtp: 153.0, isAtm: true }
        ]
    };
    const row29Dec = {
        id: 'AIC_SELL_1215',
        symbol: 'NIFTY 50',
        expiry: '2026-12-29',
        expiryTag: '29DEC2026',
        contractLabel: 'NIFTY50 29DEC2026 25900 PE (Lot = 75)',
        optStrike: 25900,
        optType: 'PE',
        optDecimals: 2,
        entry: '₹203.00',
        tgt1: '₹241.50',
        liveLtp: 203.00,
        signalTimeSec: putSig.signalTime
    };
    const wrongExpRes = digital.resolveLedgerItemLiveLtp(row29Dec, weekly22Oc, 25900.6);
    assert.equal(wrongExpRes.expiryMismatch, true);
    assert.notEqual(wrongExpRes.text, '₹153.00', 'Wrong 22DEC2026 OC price must never overwrite 29DEC2026 Live LTP');

    const matchExpRes = digital.resolveLedgerItemLiveLtp(row29Dec, realMonthlyOc, 25900.6);
    assert.equal(matchExpRes.fromOc, true);
    assert.equal(matchExpRes.text, '₹211.95');

    // 5. Poisoned ₹8.38 ledger row self-heals on merge when clean 29DEC2026 record arrives
    const poisonedRow = {
        ...row29Dec,
        entry: '₹8.38',
        tgt1: '₹44.91',
        tgt2: '₹54.73',
        sl1: '₹3.91',
        sl2: '₹1.51',
        liveLtp: 153.00,
        status: 'TARGET_HIT',
        resultText: 'Target 2 Achieved'
    };
    assert.equal(digital.isCorruptedCrossExpiryOptionRecord(poisonedRow), true);
    assert.equal(digital.isCorruptedCrossExpiryOptionRecord(row29Dec), false);
    const mergedHeal = digital.mergeAiDigitalLedgerRecords([poisonedRow], [{
        ...row29Dec,
        tgt2: '₹265.00',
        sl1: '₹184.00',
        sl2: '₹168.00',
        liveLtp: 211.95,
        status: 'ACTIVE',
        resultText: 'OPEN',
        badgeClass: 'is-open'
    }], { nowMs: Date.UTC(2026, 11, 15, 11, 0, 0) });
    assert.equal(mergedHeal.mutated, true);
    assert.equal(mergedHeal.ledger[0].entry, '₹203.00');
    assert.equal(mergedHeal.ledger[0].liveLtp, 211.95);
    assert.equal(mergedHeal.ledger[0].status, 'ACTIVE');

    // 6. Poisoned ATM closed candle stamp auto-repairs when valid monthly OC arrives
    const stampMap = new Map();
    const tBar = putSig.signalTime;
    stampMap.set(tBar, {
        barTimeSec: tBar,
        barO: 25915, barH: 25925, barL: 25905, barC: 25918,
        atmStrike: 25900, strikeStep: 50, optDecimals: 2,
        isLiveOc: true, locked: true, isClosed: true,
        ce: { open: 45, high: 50, low: 40, close: 42.5 },
        pe: { open: 9.2, high: 11, low: 7.5, close: 8.38 }
    });
    const repairedStamp = engine.resolveStampedCandleAtmOptionOhlc({
        bar: { time: tBar, open: 25915, high: 25925, low: 25905, close: 25918 },
        barTimeSec: tBar,
        stampMap,
        ocData: realMonthlyOc,
        chartSymbol: '^NSEI',
        liveSpot: 25900.6,
        ocSymbol: 'NIFTY',
        isClosedBar: true,
        persist: false
    });
    assert.equal(repairedStamp.didStamp, true);
    assert.ok(repairedStamp.stampedOhlc.pe.close >= 180, `Poisoned ₹8.38 stamp must heal to real 29DEC2026 option price, got ${repairedStamp.stampedOhlc.pe.close}`);
});

test('Notification/Ledger clicked signal overrides chart plan so Entry, Targets, SL & Result stay identical (INFY 1174 PE ₹25.16 regression)', () => {
    const { digital } = (() => {
        const ctx1 = loadAiEngine();
        const digCode = fs.readFileSync(path.resolve('ai-digital-engine.js'), 'utf8');
        const digCtx = {
            window: { RfAiChartsEngine: ctx1.engine },
            localStorage: new Map(),
            Math, Date, Number, String, Array, Object, Set, Map, JSON, parseFloat, parseInt, isFinite, isNaN,
            console
        };
        digCtx.localStorage.getItem = () => null;
        digCtx.localStorage.setItem = () => {};
        digCtx.localStorage.removeItem = () => {};
        vm.createContext(digCtx);
        vm.runInContext(digCode, digCtx);
        return { engine: ctx1.engine, digital: digCtx.window.RfAiDigitalEngine };
    })();

    const sig = {
        id: 'CCB_SELL_1797322800',
        source: 'candle_chart_basic',
        symbol: 'INFY.NS',
        signalTime: 1797322800,
        direction: 'SELL',
        entry: 1175,
        status: 'ACTIVE'
    };

    const notifItem = {
        id: 'aid_candle_chart_basic_CCB_SELL_1797322800',
        rawSigId: 'CCB_SELL_1797322800',
        sigId: 'CCB_SELL_1797322800',
        source: 'candle_chart_basic',
        moduleName: 'Candle Chart Basic',
        symbol: 'INFY',
        symbolCode: 'INFY',
        contractLabel: 'INFY 29DEC2026 1174 PE (Lot = 400)',
        expiry: '2026-12-29',
        expiryTag: '29DEC2026',
        optStrike: 1174,
        optType: 'PE',
        optDecimals: 2,
        entry: '₹25.16',
        liveLtp: '₹29.60',
        tgt1: '₹27.16',
        tgt2: '₹29.16',
        sl1: '₹23.16',
        sl2: '₹21.16',
        resultText: 'Tgt 2 Hit',
        status: 'Tgt 2 Hit',
        signalTimeSec: 1797322800
    };

    const driftedBasePlan = {
        optType: 'PE',
        atmStrike: 1174,
        strikeStep: 6,
        optBaseName: 'INFY',
        lotSize: 400,
        contractLabel: 'INFY 29DEC2026 1174 PE (Lot = 400)',
        expiry: '2026-12-29',
        expiryTag: '29DEC2026',
        isLiveOc: true,
        optDecimals: 2,
        optEntry: 24.46,
        optTgt1: 26.54,
        optTgt2: 28.82,
        optSl1: 22.46,
        optSl2: 20.46,
        optPts1: 2,
        optPts2: 4,
        liveAtmPrice: 24.46
    };

    assert.equal(digital.matchSignalWithLedgerRecord(sig, notifItem, 'candle_chart_basic'), true);
    assert.equal(digital.matchSignalWithLedgerRecord(sig, notifItem, 'ai_charts'), false);

    const lockedPlan = digital.buildLockedOptionPlanFromRecord(notifItem, driftedBasePlan, 'INFY.NS');
    assert.equal(lockedPlan.isLockedRecordPlan, true);
    assert.equal(lockedPlan.optDecimals, 2);
    assert.equal(lockedPlan.optEntry, 25.20);
    assert.equal(lockedPlan.optTgt1, 27.16);
    assert.equal(lockedPlan.optTgt2, 29.16);
    assert.equal(lockedPlan.optSl1, 23);
    assert.equal(lockedPlan.optSl2, 23);
    assert.equal(lockedPlan.atmStrike, 1174);
    assert.equal(lockedPlan.contractLabel, 'INFY 29DEC2026 1174 PE (Lot = 400)');

    const statusOv = digital.resolveRecordSignalStatusOverride(notifItem);
    assert.deepEqual({ ...statusOv }, { status: 'TARGET_HIT', targetHitLevel: 2, tgt2Hit: true });

    const corruptedRecord = {
        ...notifItem,
        contractLabel: 'NIFTY50 29DEC2026 25900 PE (Lot = 75)',
        symbol: 'NIFTY 50',
        symbolCode: 'NIFTY',
        optStrike: 25900,
        entry: '₹8.38'
    };
    const fallbackPlan = { ...driftedBasePlan, optEntry: 211.95 };
    assert.equal(digital.buildLockedOptionPlanFromRecord(corruptedRecord, fallbackPlan, '^NSEI'), fallbackPlan);
});

test('TCS Option Chain parity (Lot = 225): Hover HUD Close matches Suggestion Window optEntry and rejects impossible same-candle/synthetic outcomes', () => {
    const { engine } = loadAiEngine();

    // 1. Live TCS OC snapshot (spot = 2630, lotSize = 225, strike 2640 PE = 56.05) while 14:40 candle closed at 2640
    const tcsOc = {
        symbol: 'TCS',
        currency: 'INR',
        expiry: '2026-12-29',
        spotPrice: 2630,
        atmStrike: 2620,
        lotSize: 225,
        rows: [
            { strike: 2600, ceLtp: 72.10, peLtp: 38.40, isAtm: false },
            { strike: 2620, ceLtp: 58.20, peLtp: 46.10, isAtm: true },
            { strike: 2640, ceLtp: 46.40, peLtp: 56.05, isAtm: false },
            { strike: 2660, ceLtp: 36.80, peLtp: 68.90, isAtm: false }
        ]
    };

    assert.equal(engine.resolveOptionLotSize('TCS.NS', tcsOc), 225);
    assert.equal(engine.resolveOptionLotSize('TCS.NS', null), 225, 'Cached/mapped TCS lot size must always be 225, never 175');

    const tcsBar = { time: 1797325800, open: 2649.5, high: 2652.0, low: 2639.8, close: 2640.0, volume: 12000 };
    const hudOhlc = engine.computeCandleAtmOptionOhlc(tcsBar, tcsOc, 'TCS.NS', 2630, 'TCS');
    assert.ok(hudOhlc);
    assert.equal(hudOhlc.atmStrike, 2640);
    assert.equal(hudOhlc.lotSize, 225);
    assert.equal(hudOhlc.peLabel, 'TCS 29DEC2026 2640 PE (Lot = 225)');

    const tcsSig = {
        id: 'AIC_SELL_1797325800',
        symbol: 'TCS.NS',
        signalTime: 1797325800,
        direction: 'SELL',
        entry: 2640.0,
        tgt1: 2629.0,
        tgt2: 2620.4,
        sl1: 2652.0,
        sl2: 2661.0,
        profitPts: 11.0,
        profitPts2: 19.6,
        riskPts1: 12.0,
        riskPts: 21.0,
        isSyntheticPreOcOpt: true,
        status: 'ACTIVE',
        outcomeTime: null,
        outcomePrice: null
    };

    const plan = engine.buildOptionSuggestionPlan(tcsSig, tcsOc, 'TCS.NS', 'TCS', null, tcsBar.close, hudOhlc.atmStrike);
    assert.equal(plan.lotSize, 225);
    assert.equal(plan.contractLabel, 'TCS 29DEC2026 2640 PE (Lot = 225)');
    assert.equal(plan.optEntry, engine.roundEntryPrice010(hudOhlc.pe.close), 'Suggestion Window Entry must match 0.10-rounded Hover HUD Close on the entry candle');
    assert.ok(plan.optEntry >= Math.floor(hudOhlc.pe.low * 10) / 10 && plan.optEntry <= Math.ceil(hudOhlc.pe.high * 10) / 10, 'Entry price must stay strictly near [Low, High] of the candle');
    assert.notEqual(plan.optEntry, 56.05, 'Must NOT snap closed 2640 candle to ocSpot=2630 LTP 56.05');

    // 2. Entry candle is the last bar on chart: even if livePrice drops, MUST NOT trigger same-candle Target/SL Hit!
    const sameCandleLiveCheck = engine.evaluateSignalOutcome(tcsSig, [tcsBar], 0, 2610.0);
    assert.equal(sameCandleLiveCheck.status, 'ACTIVE', 'Live price on entry candle itself must never mark TARGET_HIT/SL_HIT');
    assert.equal(sameCandleLiveCheck.outcomeTime, null);

    // 3. Synthetic pre-OC option numbers (ocData=null) must NOT falsely trigger Target 2 when Spot only reached 2630 (missing tgt2=2620.40)
    const nextBarMissingT2 = { time: 1797326100, open: 2640.0, high: 2642.0, low: 2630.0, close: 2631.0, volume: 9000 };
    const sigWithSyntheticOpt = {
        ...tcsSig,
        optEntry: 39.74,
        optTgt1: 47.20,
        optTgt2: 52.10,
        optSl1: 31.00,
        optSl2: 24.00,
        isSyntheticPreOcOpt: true
    };
    const spotOnlyOutcome = engine.evaluateSignalOutcome(sigWithSyntheticOpt, [tcsBar, nextBarMissingT2], 0, 2631.0);
    assert.equal(spotOnlyOutcome.status, 'ACTIVE', 'Spot 2630 did not reach tgt1 2629.0 / tgt2 2620.40, so synthetic pre-OC numbers must NOT falsely mark Target Hit');

    // 4. Previously persisted corrupted same-candle outcome (outcomeTime === signalTime) heals automatically on re-evaluation
    const poisonedSameCandleSig = {
        ...tcsSig,
        status: 'TARGET_HIT',
        targetHitLevel: 2,
        tgt2Hit: true,
        outcomeTime: tcsBar.time,
        outcomePrice: 52.55
    };
    const healed = engine.evaluateSignalOutcome(poisonedSameCandleSig, [tcsBar], 0, 2635.0);
    assert.equal(healed.status, 'ACTIVE', 'Impossible same-candle outcome must heal back to ACTIVE when re-evaluated');
    assert.equal(healed.outcomeTime, null);
});

test('1-lot P/L column math, tab-labeled notification titles across all 4 modules, and universal suggestion sync wiring', () => {
    const { engine } = loadAiEngine();

    // 1. Closed SL 1 Hit -> uses exact SL 1 level against Entry * 1 lot (ignores subsequent Live LTP movement)
    const sl1Pl = engine.computeNotificationOneLotPL({
        symbolCode: 'TCS',
        contractLabel: 'TCS 29DEC2026 2580 PE (Lot = 225)',
        entry: '₹50.00',
        tgt1: '₹62.00',
        tgt2: '₹72.00',
        sl1: '₹42.00',
        sl2: '₹35.00',
        liveLtp: '₹48.00',
        resultText: 'SL 1 Hit'
    });
    assert.equal(sl1Pl.lotSize, 225);
    assert.equal(sl1Pl.amount, -1800);
    assert.equal(sl1Pl.formatted, '-₹1,800');
    assert.equal(sl1Pl.statusClass, 'is-loss');

    // 2. Closed Tgt 2 Hit -> uses exact Tgt 2 level against Entry * 1 lot (even if liveLtp dropped below)
    const tgt2Pl = engine.computeNotificationOneLotPL({
        symbolCode: 'INFY',
        contractLabel: 'INFY 29DEC2026 1174 PE (Lot = 400)',
        entry: '₹25.16',
        tgt1: '₹27.16',
        tgt2: '₹29.16',
        sl1: '₹23.16',
        sl2: '₹21.16',
        liveLtp: '₹26.00',
        resultText: 'Tgt 2 Hit'
    }, 24.5);
    assert.equal(tgt2Pl.lotSize, 400);
    assert.equal(tgt2Pl.amount, 1600);
    assert.equal(tgt2Pl.formatted, '+₹1,600');
    assert.equal(tgt2Pl.statusClass, 'is-profit');

    // 3. OPEN position -> tracks live LTP dynamically (profit -> green, loss -> red)
    const openProfitPl = engine.computeNotificationOneLotPL({
        symbolCode: 'NIFTY',
        contractLabel: 'NIFTY50 29DEC2026 25900 CE (Lot = 75)',
        entry: '₹150.00',
        tgt1: '₹185.00',
        sl1: '₹130.00',
        liveLtp: '₹150.00',
        resultText: 'OPEN'
    }, 164.5);
    assert.equal(openProfitPl.lotSize, 75);
    assert.equal(openProfitPl.amount, 1087.5);
    assert.equal(openProfitPl.formatted, '+₹1,087.50');
    assert.equal(openProfitPl.statusClass, 'is-profit');

    const openLossPl = engine.computeNotificationOneLotPL({
        symbolCode: 'NIFTY',
        contractLabel: 'NIFTY50 29DEC2026 25900 CE (Lot = 75)',
        entry: '₹150.00',
        tgt1: '₹185.00',
        sl1: '₹130.00',
        resultText: 'OPEN'
    }, 141.0);
    assert.equal(openLossPl.amount, -675);
    assert.equal(openLossPl.formatted, '-₹675');
    assert.equal(openLossPl.statusClass, 'is-loss');

    // 4. Standardized titles include exact uppercase tab label and (LOT=N) across all 4 modules
    assert.equal(
        engine.formatStandardHitNotificationTitle('SL 1 Hit', 'TCS 29DEC2026 2580 PE (Lot = 225)', { moduleName: 'All-in-One Terminal' }),
        'SL HIT : TCS 29DEC2026 2580 PE (LOT=225) (ALL-IN-ONE TERMINAL)'
    );
    assert.equal(
        engine.formatStandardHitNotificationTitle('Tgt 2 Hit', 'INFY 29DEC2026 1174 PE (Lot = 400)', { source: 'candle_chart_basic' }),
        'TGT 2 HIT : INFY 29DEC2026 1174 PE (LOT=400) (CANDLE CHART BASIC)'
    );
    assert.equal(
        engine.formatStandardActionNotificationTitle('BUY CALL (CE)', 'NIFTY50 29DEC2026 25900 CE (Lot = 75)', { source: 'ai_digital' }),
        'BUY CALL (CE) : NIFTY50 29DEC2026 25900 CE (LOT=75) (AI DIGITAL)'
    );
    assert.equal(
        engine.formatStandardActionNotificationTitle('BUY PUT (PE)', 'BANKNIFTY 29DEC2026 60000 PE (Lot = 30)', { source: 'ai_charts' }),
        'BUY PUT (PE) : BANKNIFTY 29DEC2026 60000 PE (LOT=30) (AI CHARTS)'
    );

    // 5. Pipe parser cleanly ignores trailing tab tags even when falling back to raw title string
    const parsedFromTitle = engine.parseStructuredNotificationScriptParts({
        title: 'SL 1 HIT : TCS 29DEC2026 2580 PE (LOT=225) (ALL-IN-ONE TERMINAL)'
    }, Date.UTC(2026, 11, 15, 9, 55, 0));
    assert.equal(parsedFromTitle.symbol, 'TCS');
    assert.equal(parsedFromTitle.lotSize, 225);
    assert.equal(parsedFromTitle.pipeText, 'PUT | TCS | 29DEC2026 | 2580 | Lot = 225');

    // 6. Verify UI table markup, colors, and universal sync hooks across workspace controllers
    const htmlSrc = fs.readFileSync(path.resolve('index.html'), 'utf8');
    assert.match(htmlSrc, /<th>લાઇવ ભાવ<br><span>\(Live LTP\)<\/span><\/th>\s*<th>P\/L<br><span>\(1 Lot\)<\/span><\/th>/i, 'P/L (1 Lot) column must appear immediately after Live LTP');
    assert.match(htmlSrc, /<td colspan="12" class="aid-list-empty">/i, 'Empty table state must span all 12 columns (including Pin column)');

    const cssSrc = fs.readFileSync(path.resolve('style.css'), 'utf8');
    assert.match(cssSrc, /\.notif-pl-val\.is-profit[\s\S]*?color:\s*#4ade80/i, 'Profit P/L must render in green');
    assert.match(cssSrc, /\.notif-pl-val\.is-loss[\s\S]*?color:\s*#f87171/i, 'Loss P/L must render in red');

    const aicSrc = fs.readFileSync(path.resolve('rf-ai-charts.js'), 'utf8');
    assert.match(aicSrc, /syncPaneSuggestions:\s*true/, 'All visible chart panes must sync suggestion windows into NOTIFICATION MSG');
    assert.match(aicSrc, /upsertNotificationMsgLogBatch/, 'Batch upsert must populate NOTIFICATION MSG and Lifetime Meter');

    const aioSrc = fs.readFileSync(path.resolve('rf-all-in-one.js'), 'utf8');
    assert.match(aioSrc, /syncAioSignalToNotifLog/, 'All-in-One Terminal must sync registered and floating-card signals to NOTIFICATION MSG');
});

test('OPEN Suggestion Windows from all tabs sync immediately into NOTIFICATION MSG and compute live 1-lot P/L automatically', () => {
    const sharedCode = fs.readFileSync(path.resolve('ai-charts-engine.js'), 'utf8');
    const digitalCode = fs.readFileSync(path.resolve('ai-digital-engine.js'), 'utf8');
    const sandbox = { window: {}, globalThis: {}, Math, Number, Date, Map, Set, Array, Object, JSON };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(sharedCode, sandbox);
    vm.runInNewContext(digitalCode, sandbox);
    const engine = sandbox.RfAiChartsEngine;
    const digital = sandbox.RfAiDigitalEngine;

    // 1. Out-of-session rendered chart Suggestion Windows are preserved when allowOutOfSession=true and retain spotEntry
    const preOpenSec = Math.floor(Date.UTC(2026, 11, 15, 3, 40, 0) / 1000); // 09:10 AM IST (before 9:30 AM ai_digital gate)
    const openSig = {
        id: 'AID_NIFTY_OPEN_01',
        signalTime: preOpenSec,
        direction: 'BUY',
        entry: 25900,
        tgt1: 25960,
        tgt2: 26020,
        sl1: 25850,
        sl2: 25810,
        status: 'ACTIVE',
        confidence: 78
    };
    const openPlan = {
        optType: 'CE',
        atmStrike: 25900,
        lotSize: 75,
        expiry: '2026-12-29',
        expiryTag: '29DEC2026',
        contractLabel: 'NIFTY50 29DEC2026 25900 CE (Lot = 75)',
        optDecimals: 2,
        optEntry: 180.0,
        optTgt1: 215.0,
        optTgt2: 250.0,
        optSl1: 155.0,
        optSl2: 135.0,
        optPts1: 35,
        optPts2: 70,
        liveAtmPrice: 188.5,
        isLiveOc: true
    };
    assert.equal(digital.buildAiDigitalLedgerRecord('NIFTY', openSig, openPlan, { source: 'ai_digital' }), null);
    const paneRec = digital.buildAiDigitalLedgerRecord('NIFTY', openSig, openPlan, { source: 'ai_digital', allowOutOfSession: true });
    assert.ok(paneRec, 'allowOutOfSession=true must allow already-rendered OPEN chart suggestion to sync');
    assert.equal(paneRec.status, 'ACTIVE');
    assert.equal(paneRec.resultText, 'OPEN');
    assert.equal(paneRec.spotEntry, 25900);
    assert.equal(paneRec.liveLtp, 188.5);

    // 2. Automatic 1-lot OPEN P/L uses live LTP immediately (and never requires target/SL hit)
    const liveOpenPl = engine.computeNotificationOneLotPL(paneRec, paneRec.liveLtp);
    assert.equal(liveOpenPl.isOpen, true);
    assert.equal(liveOpenPl.lotSize, 75);
    assert.equal(liveOpenPl.amount, 637.5);
    assert.equal(liveOpenPl.formatted, '+₹637.50');
    assert.equal(liveOpenPl.statusClass, 'is-profit');

    // 3. Verify immediate background startup & OPEN sync across app.js, rf-all-in-one.js & rf-ai-charts.js
    const appSrc = fs.readFileSync(path.resolve('app.js'), 'utf8');
    assert.match(appSrc, /RahulAllInOneTerminal\?\.\s*init\?\.\(\)/, 'app.js must start All-in-One Terminal in background after login');
    assert.match(appSrc, /startBackgroundNotifLedgerScan\?\.\(\)/, 'app.js must start background chart signal scan after login');
    assert.match(appSrc, /syncAllTabSuggestionsToNotifLog/, 'app.js must sync all tabs before rendering NOTIFICATION MSG');

    const aicSrc = fs.readFileSync(path.resolve('rf-ai-charts.js'), 'utf8');
    assert.match(aicSrc, /window\.syncAllTabSuggestionsToNotifLog\s*=\s*syncAllTabSuggestionsToNotifLog/);
    assert.match(aicSrc, /window\.startBackgroundNotifLedgerScan\s*=\s*startBackgroundNotifLedgerScan/);
    assert.match(aicSrc, /allowOutOfSession:\s*Boolean\(opts\.syncPaneSuggestions\)/);
    assert.match(aicSrc, /renderNotificationMsgTable[\s\S]*?if\s*\(stdResult === 'OPEN' && ltpObj\.text && ltpObj\.text !== '--'\)/);

    const aioSrc = fs.readFileSync(path.resolve('rf-all-in-one.js'), 'utf8');
    assert.match(aioSrc, /function syncAllSignalsToNotifLog\(/);
    assert.match(aioSrc, /if\s*\(idx < startIdx && !isOpenSig\)\s*continue;/, 'All-in-One Terminal must sync earlier OPEN RUNNING signals too');
});

test('Lifetime Module Success Rate Meter calculates 1-lot Total Profit, Total Loss, and Net P/L per module (without Average Profit/Loss)', () => {
    const { engine } = loadAiEngine();
    let store = engine.createEmptyLifetimeAccuracyStore();

    // AI DIGITAL: 2 winning TGT entries (+3000 & +1500 -> Total Profit +4500), 1 SL entry (-1000)
    // AI CHARTS: 1 OPEN in loss (LTP 140 vs Entry 150 * Lot 75 = -750) then updates to +900 profit on live LTP tick
    const initialEntries = [
        {
            id: 'AID_P1',
            moduleName: 'AI DIGITAL',
            symbolCode: 'NIFTY',
            contractLabel: 'NIFTY50 29DEC2026 25900 CE (Lot = 75)',
            entry: '₹100.00',
            tgt1: '₹140.00',
            tgt2: '₹180.00',
            sl1: '₹80.00',
            resultText: 'Tgt 1 Hit',
            loggedAt: 1731000000000
        },
        {
            id: 'AID_P2',
            moduleName: 'AI DIGITAL',
            symbolCode: 'NIFTY',
            contractLabel: 'NIFTY50 29DEC2026 26000 CE (Lot = 75)',
            entry: '₹100.00',
            tgt1: '₹120.00',
            tgt2: '₹150.00',
            sl1: '₹80.00',
            resultText: 'Tgt 1 Hit',
            loggedAt: 1731000060000
        },
        {
            id: 'AID_L1',
            moduleName: 'AI DIGITAL',
            symbolCode: 'MARUTI',
            contractLabel: 'MARUTI 29DEC2026 12000 PE (Lot = 50)',
            entry: '₹200.00',
            tgt1: '₹240.00',
            sl1: '₹180.00',
            resultText: 'SL 1 Hit',
            loggedAt: 1731000120000
        },
        {
            id: 'AIC_OPEN_1',
            moduleName: 'AI CHARTS',
            symbolCode: 'NIFTY',
            contractLabel: 'NIFTY50 29DEC2026 25900 CE (Lot = 75)',
            entry: '₹150.00',
            tgt1: '₹185.00',
            sl1: '₹130.00',
            liveLtp: '₹140.00',
            resultText: 'OPEN',
            loggedAt: 1731000180000
        }
    ];

    const r1 = engine.recordSignalsInLifetimeAccuracyStore(store, initialEntries);
    store = r1.store;
    const stats1 = engine.computeLifetimeModuleAccuracy(store, []);

    const aid1 = stats1.modules.find(m => m.key === 'AI DIGITAL');
    assert.equal(aid1.totalProfit, 4500);
    assert.equal(aid1.profitCount, 2);
    assert.equal(aid1.avgProfit, undefined);
    assert.equal(aid1.totalLoss, 1000);
    assert.equal(aid1.lossCount, 1);
    assert.equal(aid1.avgLoss, undefined);
    assert.equal(aid1.netPl, 3500);

    const aic1 = stats1.modules.find(m => m.key === 'AI CHARTS');
    assert.equal(aic1.totalProfit, 0);
    assert.equal(aic1.totalLoss, 750);
    assert.equal(aic1.lossCount, 1);
    assert.equal(aic1.netPl, -750);

    // Overall sums across all modules (no average profit/loss)
    assert.equal(stats1.overall.totalProfit, 4500);
    assert.equal(stats1.overall.totalLoss, 1750);
    assert.equal(stats1.overall.netPl, 2750);
    assert.equal(stats1.overall.avgProfit, undefined);
    assert.equal(stats1.overall.avgLoss, undefined);

    // Live LTP tick moves AI CHARTS OPEN position into profit (LTP 162 -> +900)
    const rLive = engine.recordSignalsInLifetimeAccuracyStore(store, [
        { ...initialEntries[3], liveLtp: '₹162.00' }
    ]);
    assert.equal(rLive.mutated, true);
    const statsLive = engine.computeLifetimeModuleAccuracy(rLive.store, []);
    const aicLive = statsLive.modules.find(m => m.key === 'AI CHARTS');
    assert.equal(aicLive.totalProfit, 900);
    assert.equal(aicLive.profitCount, 1);
    assert.equal(aicLive.totalLoss, 0);
    assert.equal(aicLive.netPl, 900);

    // Upgrade Tgt 1 Hit (+3000) -> Tgt 2 Hit (+6000) updates profit without double-counting tgtCount
    const rUp = engine.recordSignalsInLifetimeAccuracyStore(rLive.store, [
        { ...initialEntries[0], resultText: 'Tgt 2 Hit' }
    ]);
    const statsUp = engine.computeLifetimeModuleAccuracy(rUp.store, []);
    const aidUp = statsUp.modules.find(m => m.key === 'AI DIGITAL');
    assert.equal(aidUp.tgtCount, 2);
    assert.equal(aidUp.totalProfit, 7500);

    // Lossless archiving retains P/L totals and counts when pruning oldest entries
    const extraBulk = [];
    for (let i = 0; i < 210; i++) {
        extraBulk.push({
            id: `BULK_${i}`,
            moduleName: 'Candle Chart Basic',
            symbolCode: 'NIFTY',
            contractLabel: 'NIFTY50 29DEC2026 25900 CE (Lot = 75)',
            entry: '₹100.00',
            tgt1: '₹110.00',
            sl1: '₹90.00',
            resultText: i % 2 === 0 ? 'Tgt 1 Hit' : 'SL 1 Hit',
            loggedAt: 1732000000000 + i * 1000
        });
    }
    const rPruned = engine.recordSignalsInLifetimeAccuracyStore(rUp.store, extraBulk, { maxTrackedSignals: 200, pruneBatch: 50 });
    const statsPruned = engine.computeLifetimeModuleAccuracy(rPruned.store, []);
    const aidPruned = statsPruned.modules.find(m => m.key === 'AI DIGITAL');
    assert.equal(aidPruned.totalProfit, 7500, 'Archived AI DIGITAL totalProfit must stay lossless');
    assert.equal(aidPruned.totalLoss, 1000, 'Archived AI DIGITAL totalLoss must stay lossless');

    // UI markup & CSS checks for Gujarati meter P/L grid (must NOT display Average Profit or Average Loss)
    const aicSrc = fs.readFileSync(path.resolve('rf-ai-charts.js'), 'utf8');
    const htmlSrc = fs.readFileSync(path.resolve('index.html'), 'utf8');
    assert.match(aicSrc, /કુલ પ્રોફિટ/);
    assert.match(aicSrc, /કુલ લોસ/);
    assert.doesNotMatch(aicSrc, /સરેરાશ પ્રોફિટ|સરેરાશ લોસ|સરેરાશ નફો|સરેરાશ ખોટ/);
    assert.doesNotMatch(htmlSrc, /સરેરાશ પ્રોફિટ|સરેરાશ લોસ|સરેરાશ નફો|સરેરાશ ખોટ/);
    assert.match(aicSrc, /notif-meter-pl-grid/);

    const cssSrc = fs.readFileSync(path.resolve('style.css'), 'utf8');
    assert.match(cssSrc, /\.notif-meter-pl-grid\s*\{/);
    assert.match(cssSrc, /\.notif-meter-pl-val\.is-profit\s*\{/);
    assert.match(cssSrc, /\.notif-meter-pl-val\.is-loss\s*\{/);
});

test('computeContractOverModulePlBreakdown separates 1-lot Total Profit, Total Loss, and Net P/L across all 4 modules in Contract Over tab', () => {
    const { engine } = loadAiEngine();
    const overEntries = [
        {
            id: 'CO_AID_1',
            moduleName: 'AI DIGITAL',
            symbolCode: 'NIFTY',
            contractLabel: 'NIFTY50 29DEC2026 25900 CE (Lot = 75)',
            entry: '₹100.00',
            tgt1: '₹140.00',
            sl1: '₹80.00',
            resultText: 'Tgt 1 Hit'
        },
        {
            id: 'CO_AID_2',
            moduleName: 'AI DIGITAL',
            symbolCode: 'ITC',
            contractLabel: 'ITC 29DEC2026 300 PE (Lot = 1725)',
            entry: '₹13.00',
            tgt1: '₹54.05',
            sl1: '₹11',
            liveLtp: '₹6.35',
            resultText: 'SL Hit'
        },
        {
            id: 'CO_AIC_1',
            moduleName: 'AI CHARTS',
            symbolCode: 'BANKNIFTY',
            contractLabel: 'BANKNIFTY 29DEC2026 63200 PE (Lot = 30)',
            entry: '₹500.00',
            tgt1: '₹600.00',
            sl1: '₹450.00',
            resultText: 'Tgt 1 Hit'
        },
        {
            id: 'CO_CCB_1',
            moduleName: 'Candle Chart Basic',
            symbolCode: 'SENSEX',
            contractLabel: 'SENSEX 31DEC2026 83700 PE (Lot = 20)',
            entry: '₹800.00',
            tgt1: '₹900.00',
            sl1: '₹750.00',
            resultText: 'SL Hit'
        },
        {
            id: 'CO_AIO_1',
            moduleName: 'All-in-One Terminal',
            symbolCode: 'NIFTY',
            contractLabel: 'NIFTY50 29DEC2026 25800 CE (Lot = 75)',
            entry: '₹200.00',
            tgt1: '₹250.00',
            tgt2: '₹300.00',
            sl1: '₹170.00',
            resultText: 'Tgt 2 Hit'
        }
    ];

    const res = engine.computeContractOverModulePlBreakdown(overEntries);
    assert.equal(res.modules.length, 4);

    const aid = res.modules.find(m => m.key === 'AI DIGITAL');
    const aic = res.modules.find(m => m.key === 'AI CHARTS');
    const ccb = res.modules.find(m => m.key === 'Candle Chart Basic');
    const aio = res.modules.find(m => m.key === 'All-in-One Terminal');

    assert.equal(aid.total, 2);
    assert.equal(aid.tgtCount, 1);
    assert.equal(aid.slCount, 1);
    assert.equal(aid.totalProfit, 3000);
    assert.equal(aid.totalLoss, 3450); // (13 - 11) * 1725
    assert.equal(aid.netPl, -450);
    assert.equal(aid.avgProfit, undefined);
    assert.equal(aid.avgLoss, undefined);

    assert.equal(aic.totalProfit, 3000);
    assert.equal(aic.totalLoss, 0);
    assert.equal(aic.netPl, 3000);

    assert.equal(ccb.totalProfit, 0);
    assert.equal(ccb.totalLoss, 1000);
    assert.equal(ccb.netPl, -1000);

    assert.equal(aio.totalProfit, 7500); // (300 - 200) * 75
    assert.equal(aio.totalLoss, 0);
    assert.equal(aio.netPl, 7500);

    assert.equal(res.overall.total, 5);
    assert.equal(res.overall.tgtCount, 3);
    assert.equal(res.overall.slCount, 2);
    assert.equal(res.overall.totalProfit, 13500);
    assert.equal(res.overall.totalLoss, 4450);
    assert.equal(res.overall.netPl, 9050);

    const htmlSrc = fs.readFileSync(path.resolve('index.html'), 'utf8');
    const jsSrc = fs.readFileSync(path.resolve('rf-ai-charts.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.resolve('style.css'), 'utf8');
    assert.match(htmlSrc, /id="notification-contract-over-pl-panel"/);
    assert.match(htmlSrc, /id="notification-contract-over-pl-grid"/);
    assert.match(jsSrc, /function renderNotificationContractOverModuleSummary\(/);
    assert.match(jsSrc, /computeContractOverModulePlBreakdown/);
    assert.match(cssSrc, /\.notif-co-pl-panel\s*\{/);
    assert.match(cssSrc, /\.notif-co-pl-card\s*\{/);
});

test('NOTIFICATION MSG Maximize/Minimize fullscreen mode displays entries only and hides Lifetime Accuracy Meter', () => {
    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    assert.match(html, /id="notification-fullscreen-btn"[^>]*>.*Maximize/);

    const css = fs.readFileSync(path.resolve('style.css'), 'utf8');
    assert.match(css, /#notification-msg-tab-content\.is-notif-fullscreen:not\(\.hidden\)\s*\{[^}]*position:\s*fixed\s*!important;/s);
    assert.match(css, /#notification-msg-tab-content\.is-notif-fullscreen\s+#notification-accuracy-meter\s*\{\s*display:\s*none\s*!important;\s*\}/);

    const js = fs.readFileSync(path.resolve('rf-ai-charts.js'), 'utf8');
    assert.match(js, /function setNotificationMsgFullscreen\(/);
    assert.match(js, /window\.toggleNotificationMsgFullscreen\s*=\s*toggleNotificationMsgFullscreen;/);
    assert.match(js, /<span>Minimize<\/span>/);
    assert.match(js, /<span>Maximize<\/span>/);
});

test('deduplicateNotificationEntries & pruneLifetimeAccuracyDuplicates remove duplicate clusters (<= ₹50 entry diff) and exclude them from meter counts & P/L', () => {
    const { engine } = loadAiEngine();

    // Cluster of 4 duplicates (same module, same IST date 16-12-2026, same BANKNIFTY 63200 PE, entries within ₹5)
    // plus a different strike (63300), a different module (Candle Chart Basic), and a >₹50 diff entry (₹785)
    const entries = [
        {
            id: 'AIO_BN_1220',
            moduleName: 'All-in-One Terminal',
            dateStr: '16-12-2026',
            timeStr: '12:20 PM',
            signalTimeSec: Math.floor(Date.UTC(2026, 11, 16, 6, 50, 0) / 1000),
            symbolCode: 'BANKNIFTY',
            contractLabel: 'BANKNIFTY 29DEC2026 63200 PE (Lot = 30)',
            optStrike: 63200,
            optType: 'PE',
            lotSize: 30,
            entry: '₹720.25',
            tgt1: '₹788.25',
            sl1: '₹683.47',
            resultText: 'Tgt 1 Hit'
        },
        {
            id: 'AIO_BN_1224',
            moduleName: 'All-in-One Terminal',
            dateStr: '16 Dec 2026', // different date formatting string for same date
            timeStr: '12:24 PM',
            signalTimeSec: Math.floor(Date.UTC(2026, 11, 16, 6, 54, 0) / 1000),
            symbolCode: 'BANKNIFTY',
            contractLabel: 'BANKNIFTY 29DEC2026 63200 PE (Lot = 30)',
            optStrike: 63200,
            optType: 'PE',
            lotSize: 30,
            entry: '₹725.25', // +₹5 diff -> duplicate
            tgt1: '₹793.25',
            sl1: '₹688.98',
            resultText: 'Tgt 1 Hit'
        },
        {
            id: 'AIO_BN_1228',
            moduleName: 'All-in-One Terminal',
            dateStr: '16-12-2026',
            timeStr: '12:28 PM',
            signalTimeSec: Math.floor(Date.UTC(2026, 11, 16, 6, 58, 0) / 1000),
            symbolCode: 'BANKNIFTY',
            contractLabel: 'BANKNIFTY 29DEC2026 63200 PE (Lot = 30)',
            optStrike: 63200,
            optType: 'PE',
            lotSize: 30,
            entry: '₹750.25', // +₹30 diff from earliest -> duplicate
            tgt1: '₹818.25',
            sl1: '₹713.47',
            resultText: 'Tgt 1 Hit'
        },
        {
            id: 'AIO_BN_63200_FAR',
            moduleName: 'All-in-One Terminal',
            dateStr: '16-12-2026',
            timeStr: '01:15 PM',
            signalTimeSec: Math.floor(Date.UTC(2026, 11, 16, 7, 45, 0) / 1000),
            symbolCode: 'BANKNIFTY',
            contractLabel: 'BANKNIFTY 29DEC2026 63200 PE (Lot = 30)',
            optStrike: 63200,
            optType: 'PE',
            lotSize: 30,
            entry: '₹785.00', // +₹64.75 diff (> ₹50) -> MUST BE KEPT
            tgt1: '₹845.00',
            sl1: '₹745.00',
            resultText: 'SL 1 Hit'
        },
        {
            id: 'CCB_BN_63200',
            moduleName: 'Candle Chart Basic', // different module -> MUST BE KEPT
            dateStr: '16 Dec 2026',
            timeStr: '12:21 PM',
            signalTimeSec: Math.floor(Date.UTC(2026, 11, 16, 6, 51, 0) / 1000),
            symbolCode: 'BANKNIFTY',
            contractLabel: 'BANKNIFTY 29DEC2026 63200 PE (Lot = 30)',
            optStrike: 63200,
            optType: 'PE',
            lotSize: 30,
            entry: '₹722.00',
            tgt1: '₹790.00',
            sl1: '₹685.00',
            resultText: 'Tgt 1 Hit'
        },
        {
            id: 'AIO_BN_63300',
            moduleName: 'All-in-One Terminal',
            dateStr: '16-12-2026',
            timeStr: '12:16 PM',
            signalTimeSec: Math.floor(Date.UTC(2026, 11, 16, 6, 46, 0) / 1000),
            symbolCode: 'BANKNIFTY',
            contractLabel: 'BANKNIFTY 29DEC2026 63300 PE (Lot = 30)',
            optStrike: 63300, // different strike -> MUST BE KEPT
            optType: 'PE',
            lotSize: 30,
            entry: '₹744.90',
            tgt1: '₹812.90',
            sl1: '₹709.47',
            resultText: 'Tgt 1 Hit'
        }
    ];

    const dedupeRes = engine.deduplicateNotificationEntries(entries, { maxEntryDiff: 50 });
    assert.equal(dedupeRes.mutated, true);
    assert.equal(dedupeRes.removed.length, 2, 'Two later duplicate entries within ₹50 must be removed');
    assert.equal(dedupeRes.kept.length, 4, 'Original 12:20 + >₹50 diff + different strike + different module must stay');
    assert.equal(dedupeRes.kept.some(r => r.id === 'AIO_BN_1220'), true);
    assert.equal(dedupeRes.kept.some(r => r.id === 'AIO_BN_1224'), false);
    assert.equal(dedupeRes.kept.some(r => r.id === 'AIO_BN_1228'), false);
    assert.equal(dedupeRes.kept.some(r => r.id === 'AIO_BN_63200_FAR'), true);
    assert.equal(dedupeRes.kept.some(r => r.id === 'CCB_BN_63200'), true);
    assert.equal(dedupeRes.kept.some(r => r.id === 'AIO_BN_63300'), true);

    // Even if all raw entries had already entered LifetimeAccuracyStore, pruneLifetimeAccuracyDuplicates purges duplicates cleanly
    // Also recordSignalsInLifetimeAccuracyStore blocks new duplicates from entering
    const cleanRec = engine.recordSignalsInLifetimeAccuracyStore(null, entries, { maxEntryDiff: 50 });
    const stats = engine.computeLifetimeModuleAccuracy(cleanRec.store, []);
    const aioStats = stats.modules.find(m => m.key === 'All-in-One Terminal');
    assert.equal(aioStats.total, 3, 'All-in-One Terminal must count 3 non-duplicate entries (not 5)');
    assert.equal(aioStats.tgtCount, 2);
    assert.equal(aioStats.slCount, 1);
    // 2 wins: (+68 * 30 = +2040) + (+68 * 30 = +2040) = 4080; 1 loss: (-40 * 30 = -1200)
    assert.equal(aioStats.totalProfit, 4080);
    assert.equal(aioStats.totalLoss, 1200);
});

test('weekly NIFTY50 & SENSEX expiries progress automatically and Suggestion Windows show EXP label + Fullscreen live index strip updates 2-3x/sec', () => {
    const { engine } = loadAiEngine();

    // NIFTY50 weekly Tuesday rollover: 22DEC2026 -> 29DEC2026 -> 05JAN2027 -> 12JAN2027
    const dec16Ist = Date.UTC(2026, 11, 16, 6, 0, 0); // Wed 16 Dec 2026 11:30 IST
    const dec23Ist = Date.UTC(2026, 11, 23, 6, 0, 0); // Wed 23 Dec 2026 11:30 IST
    const dec30Ist = Date.UTC(2026, 11, 30, 6, 0, 0); // Wed 30 Dec 2026 11:30 IST
    const jan06Ist = Date.UTC(2027, 0, 6, 6, 0, 0);   // Wed 06 Jan 2027 11:30 IST

    assert.equal(engine.resolveCurrentMonthOptionExpiry(null, '^NSEI', 'NIFTY', dec16Ist), '2026-12-22');
    assert.equal(engine.resolveCurrentMonthOptionExpiry(null, '^NSEI', 'NIFTY', dec23Ist), '2026-12-29');
    assert.equal(engine.resolveCurrentMonthOptionExpiry(null, '^NSEI', 'NIFTY', dec30Ist), '2027-01-05');
    assert.equal(engine.resolveCurrentMonthOptionExpiry(null, '^NSEI', 'NIFTY', jan06Ist), '2027-01-12');

    // SENSEX weekly Thursday rollover: 17DEC2026 -> 24DEC2026 -> 31DEC2026 -> 07JAN2027
    assert.equal(engine.resolveCurrentMonthOptionExpiry(null, '^BSESN', 'SENSEX', dec16Ist), '2026-12-17');
    assert.equal(engine.resolveCurrentMonthOptionExpiry(null, '^BSESN', 'SENSEX', Date.UTC(2026, 11, 18, 6, 0, 0)), '2026-12-24');
    assert.equal(engine.resolveCurrentMonthOptionExpiry(null, '^BSESN', 'SENSEX', Date.UTC(2026, 11, 25, 6, 0, 0)), '2026-12-31');
    assert.equal(engine.resolveCurrentMonthOptionExpiry(null, '^BSESN', 'SENSEX', Date.UTC(2027, 0, 1, 6, 0, 0)), '2027-01-07');

    // UI Verification: Suggestion Windows show EXP: token across rf-ai-charts.js & rf-all-in-one.js
    const aicJs = fs.readFileSync(path.resolve('rf-ai-charts.js'), 'utf8');
    const aioJs = fs.readFileSync(path.resolve('rf-all-in-one.js'), 'utf8');
    assert.match(aicJs, /EXP:\s*\$\{expTagText\}/);
    assert.match(aioJs, /EXP:\s*\$\{expToken\}/);

    // Fullscreen live index strip contains all 5 requested tickers & updates at 380ms / onLiveMarketTickForNotifications
    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    assert.match(html, /id="notif-fullscreen-live-strip"/);
    for (const symLabel of ['NIFTY 50', 'SENSEX', 'BANK NIFTY', 'SILVER MINI', 'GOLD MINI']) {
        assert.ok(html.includes(symLabel), `Fullscreen live strip must include ${symLabel}`);
    }
    const css = fs.readFileSync(path.resolve('style.css'), 'utf8');
    assert.match(css, /\.notif-fs-live-strip\.header-indices-widget\s*\{\s*display:\s*none;\s*\}/);
    assert.match(css, /#notification-msg-tab-content\.is-notif-fullscreen:not\(\.hidden\)\s+\.notif-fs-live-strip\.header-indices-widget\s*\{/);
    assert.match(aicJs, /function updateNotificationFullscreenLiveIndices\(/);
    assert.match(aicJs, /updateNotificationFullscreenLiveIndices\(d\)/);
});

test('NOTIFICATION MSG Pin checkbox keeps pinned entries on top & delete-proof, routes unpinned Target/SL hit entries to Contract Over tab, and matches Main Tab fullscreen index cards', () => {
    const { engine } = loadAiEngine();

    // 1. Pinned entries sort to the very top even if closed (Tgt 1 Hit), while unpinned closed entries move to Contract Over
    const baseTs = Math.floor(Date.UTC(2026, 11, 16, 5, 0, 0) / 1000);
    const activeEntries = [
        {
            id: 'OPEN_UNPINNED',
            moduleName: 'AI DIGITAL',
            dateStr: '16-12-2026',
            timeStr: '10:35 AM',
            signalTimeSec: baseTs + 300,
            symbolCode: 'NIFTY',
            contractLabel: 'NIFTY50 22DEC2026 25700 CE (Lot = 75)',
            optStrike: 25700,
            optType: 'CE',
            lotSize: 75,
            entry: '₹140.00',
            tgt1: '₹175.00',
            sl1: '₹115.00',
            resultText: 'OPEN'
        },
        {
            id: 'CLOSED_PINNED',
            moduleName: 'All-in-One Terminal',
            dateStr: '16-12-2026',
            timeStr: '10:30 AM',
            signalTimeSec: baseTs,
            symbolCode: 'BANKNIFTY',
            contractLabel: 'BANKNIFTY 29DEC2026 63200 PE (Lot = 30)',
            optStrike: 63200,
            optType: 'PE',
            lotSize: 30,
            entry: '₹720.00',
            tgt1: '₹788.00',
            sl1: '₹683.00',
            resultText: 'Tgt 1 Hit',
            isPinned: true,
            pinnedAt: Date.UTC(2026, 11, 16, 6, 0, 0)
        },
        {
            id: 'CLOSED_UNPINNED_1',
            moduleName: 'Candle Chart Basic',
            dateStr: '16-12-2026',
            timeStr: '10:32 AM',
            signalTimeSec: baseTs + 120,
            symbolCode: 'SENSEX',
            contractLabel: 'SENSEX 17DEC2026 83700 PE (Lot = 20)',
            optStrike: 83700,
            optType: 'PE',
            lotSize: 20,
            entry: '₹780.00',
            tgt1: '₹845.00',
            sl1: '₹745.00',
            resultText: 'Tgt 2 Hit'
        },
        {
            id: 'CLOSED_UNPINNED_2',
            moduleName: 'AI CHARTS',
            dateStr: '16-12-2026',
            timeStr: '10:34 AM',
            signalTimeSec: baseTs + 240,
            symbolCode: 'TCS',
            contractLabel: 'TCS 29DEC2026 3800 CE (Lot = 225)',
            optStrike: 3800,
            optType: 'CE',
            lotSize: 225,
            entry: '₹60.00',
            tgt1: '₹75.00',
            sl1: '₹50.00',
            resultText: 'SL 1 Hit'
        }
    ];

    const pinnedSet = new Set([engine.buildLifetimeSignalKey(activeEntries[1], 'All-in-One Terminal')]);
    const part1 = engine.partitionNotificationEntriesByContractStatus(activeEntries, [], pinnedSet, { maxEntryDiff: 50 });

    assert.equal(part1.active.length, 2, 'Active ALL tab must keep pinned closed entry + OPEN unpinned entry');
    assert.equal(part1.active[0].id, 'CLOSED_PINNED', 'Pinned entry must remain on top even when Target/SL is hit');
    assert.equal(part1.active[0].isPinned, true);
    assert.equal(part1.active[1].id, 'OPEN_UNPINNED');
    assert.equal(part1.contractOver.length, 2, 'Unpinned Tgt/SL hit entries must automatically move into Contract Over');
    assert.equal(
        part1.contractOver.map(x => x.id).sort().join(','),
        'CLOSED_UNPINNED_1,CLOSED_UNPINNED_2'
    );

    // 2. Unpinning a closed entry automatically moves it into Contract Over on next partition
    const unpinnedRes = engine.partitionNotificationEntriesByContractStatus(
        part1.active.map(r => (r.id === 'CLOSED_PINNED' ? { ...r, isPinned: false } : r)),
        part1.contractOver,
        new Set(),
        { maxEntryDiff: 50 }
    );
    assert.equal(unpinnedRes.active.length, 1);
    assert.equal(unpinnedRes.active[0].id, 'OPEN_UNPINNED');
    assert.equal(unpinnedRes.contractOver.length, 3);
    assert.equal(unpinnedRes.contractOver.some(r => r.id === 'CLOSED_PINNED'), true);

    // 3. Pinned entries survive the 100-row active cap and take priority in cluster deduplication
    const bulkOpen = [];
    for (let i = 0; i < 120; i++) {
        bulkOpen.push({
            id: `BULK_OPEN_${i}`,
            moduleName: 'AI DIGITAL',
            dateStr: '16-12-2026',
            timeStr: '11:00 AM',
            signalTimeSec: baseTs + 1000 + i * 60,
            symbolCode: 'INFY',
            contractLabel: `INFY 29DEC2026 ${1500 + i * 20} CE (Lot = 400)`,
            optStrike: 1500 + i * 20,
            optType: 'CE',
            lotSize: 400,
            entry: '₹45.00',
            tgt1: '₹55.00',
            sl1: '₹39.00',
            resultText: 'OPEN'
        });
    }
    const cappedPart = engine.partitionNotificationEntriesByContractStatus([activeEntries[1], ...bulkOpen], [], pinnedSet, {
        maxActiveRows: 100,
        maxEntryDiff: 50
    });
    assert.equal(cappedPart.active.length, 100);
    assert.equal(cappedPart.active[0].id, 'CLOSED_PINNED', 'Pinned entry cannot be pushed out by 100-row cap');

    // 4. HTML / CSS / JS structure verification for Pin column, Contract Over tab & Image-2 style Fullscreen Index Cards
    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    assert.match(html, /<th>સ્ક્રીપ્ટ અને નોટિફિકેશન મેસેજ<br><span>\(Script \/ Notification Msg\)<\/span><\/th>\s*<th class="notif-pin-col"/i);
    assert.match(html, /id="notification-contract-over-tab"[^>]*data-notif-view="contract_over"[^>]*>[\s\S]*?Contract Over/);
    assert.match(html, /id="notif-fullscreen-live-strip"[^>]*class="notif-fs-live-strip header-indices-widget"/);
    for (const key of ['nifty', 'sensex', 'banknifty', 'silverm', 'goldm']) {
        assert.match(html, new RegExp(`id="notif-fs-${key}-state"`), `Fullscreen card must have state badge for ${key}`);
        assert.match(html, new RegExp(`id="notif-fs-${key}-val"`), `Fullscreen card must have price element for ${key}`);
        assert.match(html, new RegExp(`id="notif-fs-${key}-chg"`), `Fullscreen card must have change element for ${key}`);
        assert.match(html, new RegExp(`id="notif-fs-${key}-expiry-select"`), `Fullscreen card must have expiry selector for ${key}`);
    }

    const css = fs.readFileSync(path.resolve('style.css'), 'utf8');
    assert.match(css, /\.notif-pin-col\b/);
    assert.match(css, /\.notif-pin-checkbox\b/);
    assert.match(css, /tr\.notification-row\.is-notif-pinned\b/);
    assert.match(css, /\.notif-filter-btn\.is-contract-over-tab\b/);

    const aicJs = fs.readFileSync(path.resolve('rf-ai-charts.js'), 'utf8');
    assert.match(aicJs, /CONTRACT_OVER_STORAGE_KEY\s*=\s*'rf_notif_contract_over_v1'/);
    assert.match(aicJs, /PINNED_NOTIF_STORAGE_KEY\s*=\s*'rf_notif_pinned_entries_v1'/);
    assert.match(aicJs, /function toggleNotificationEntryPin\(/);
    assert.match(aicJs, /dataObj\?\.changePercent\s*\?\?\s*dataObj\?\.changePct/, 'Fullscreen cards must read changePercent like Main Tab cards (fixing 0.00% bug)');
});

test('Per-Segment Script Success/Unsuccess Leaderboard & Visible P/L Sum Row work accurately', () => {
    const { engine } = loadAiEngine();

    // 1. Script normalization helper handles NIFTY, BANKNIFTY, GOLDM, SILVERM, SENSEX, equities cleanly
    assert.equal(engine.resolveNotifScriptDisplayName('NIFTY'), 'NIFTY50');
    assert.equal(engine.resolveNotifScriptDisplayName('^NSEI'), 'NIFTY50');
    assert.equal(engine.resolveNotifScriptDisplayName('BANKNIFTY'), 'BANK NIFTY');
    assert.equal(engine.resolveNotifScriptDisplayName('SENSEX'), 'SENSEX');
    assert.equal(engine.resolveNotifScriptDisplayName('GOLDM_INR'), 'GOLD MINI');
    assert.equal(engine.resolveNotifScriptDisplayName('SILVERM_INR'), 'SILVER MINI');
    assert.equal(engine.resolveNotifScriptDisplayName('SBIN.NS'), 'SBIN');

    // 2. Build realistic multi-segment signals across all 4 modules
    const baseTs = 1797400000;
    const entries = [
        // All-in-One Terminal: NIFTY50 -> 2 TGT, 0 SL; BANK NIFTY -> 1 TGT, 1 SL
        {
            id: 'AIO_N1', moduleName: 'ALL-IN-ONE TERMINAL', dateStr: '16-12-2026', timeStr: '09:30 AM',
            signalTimeSec: baseTs, symbolCode: 'NIFTY', contractLabel: 'NIFTY50 22DEC2026 25700 CE (Lot = 75)',
            optStrike: 25700, optType: 'CE', lotSize: 75, entry: '120', tgt1: '150', sl1: '100', ltp: '155', resultText: 'Tgt 1 Hit'
        },
        {
            id: 'AIO_N2', moduleName: 'ALL-IN-ONE TERMINAL', dateStr: '16-12-2026', timeStr: '10:00 AM',
            signalTimeSec: baseTs + 1800, symbolCode: '^NSEI', contractLabel: 'NIFTY50 22DEC2026 25750 PE (Lot = 75)',
            optStrike: 25750, optType: 'PE', lotSize: 75, entry: '130', tgt1: '170', tgt2: '200', sl1: '110', ltp: '205', resultText: 'Tgt 2 Hit'
        },
        {
            id: 'AIO_B1', moduleName: 'ALL-IN-ONE TERMINAL', dateStr: '16-12-2026', timeStr: '10:30 AM',
            signalTimeSec: baseTs + 3600, symbolCode: 'BANKNIFTY', contractLabel: 'BANKNIFTY 29DEC2026 63200 PE (Lot = 30)',
            optStrike: 63200, optType: 'PE', lotSize: 30, entry: '720', tgt1: '788', sl1: '684', ltp: '790', resultText: 'Tgt 1 Hit'
        },
        {
            id: 'AIO_B2', moduleName: 'ALL-IN-ONE TERMINAL', dateStr: '16-12-2026', timeStr: '11:00 AM',
            signalTimeSec: baseTs + 5400, symbolCode: 'BANKNIFTY', contractLabel: 'BANKNIFTY 29DEC2026 63300 CE (Lot = 30)',
            optStrike: 63300, optType: 'CE', lotSize: 30, entry: '700', tgt1: '760', sl1: '660', ltp: '655', resultText: 'SL 1 Hit'
        },
        // Candle Chart Basic: SBIN -> 2 TGT, 1 SL
        {
            id: 'CCB_S1', moduleName: 'CANDLE CHART BASIC', dateStr: '16-12-2026', timeStr: '09:45 AM',
            signalTimeSec: baseTs + 900, symbolCode: 'SBIN.NS', contractLabel: 'SBIN 29DEC2026 850 CE (Lot = 750)',
            optStrike: 850, optType: 'CE', lotSize: 750, entry: '20', tgt1: '24', sl1: '17', ltp: '25', resultText: 'Tgt 1 Hit'
        },
        {
            id: 'CCB_S2', moduleName: 'CANDLE CHART BASIC', dateStr: '16-12-2026', timeStr: '10:15 AM',
            signalTimeSec: baseTs + 2700, symbolCode: 'SBIN.NS', contractLabel: 'SBIN 29DEC2026 860 CE (Lot = 750)',
            optStrike: 860, optType: 'CE', lotSize: 750, entry: '18', tgt1: '22', sl1: '15', ltp: '22.5', resultText: 'Tgt 1 Hit'
        },
        {
            id: 'CCB_S3', moduleName: 'CANDLE CHART BASIC', dateStr: '16-12-2026', timeStr: '11:15 AM',
            signalTimeSec: baseTs + 6300, symbolCode: 'SBIN.NS', contractLabel: 'SBIN 29DEC2026 870 PE (Lot = 750)',
            optStrike: 870, optType: 'PE', lotSize: 750, entry: '19', tgt1: '24', sl1: '16', ltp: '15.5', resultText: 'SL 1 Hit'
        },
        // AI DIGITAL: GOLD MINI -> 1 TGT, 0 SL
        {
            id: 'AID_G1', moduleName: 'AI DIGITAL', dateStr: '16-12-2026', timeStr: '11:30 AM',
            signalTimeSec: baseTs + 7200, symbolCode: 'GOLDM_INR', contractLabel: 'GOLDM 29DEC2026 125000 CE (Lot = 10)',
            optStrike: 125000, optType: 'CE', lotSize: 10, entry: '1500', tgt1: '1700', sl1: '1350', ltp: '1720', resultText: 'Tgt 1 Hit'
        },
        // AI CHARTS: SILVER MINI -> 1 TGT, 0 SL; SENSEX -> 0 TGT, 1 SL
        {
            id: 'AIC_SM1', moduleName: 'AI CHARTS', dateStr: '16-12-2026', timeStr: '11:45 AM',
            signalTimeSec: baseTs + 8100, symbolCode: 'SILVERM_INR', contractLabel: 'SILVERM 28DEC2026 151000 PE (Lot = 5)',
            optStrike: 151000, optType: 'PE', lotSize: 5, entry: '2200', tgt1: '2600', sl1: '1950', ltp: '2620', resultText: 'Tgt 1 Hit'
        },
        {
            id: 'AIC_SX1', moduleName: 'AI CHARTS', dateStr: '16-12-2026', timeStr: '12:00 PM',
            signalTimeSec: baseTs + 9000, symbolCode: 'SENSEX', contractLabel: 'SENSEX 17DEC2026 83700 CE (Lot = 20)',
            optStrike: 83700, optType: 'CE', lotSize: 20, entry: '750', tgt1: '818', sl1: '714', ltp: '710', resultText: 'SL 1 Hit'
        }
    ];

    const emptyStore = engine.createEmptyLifetimeAccuracyStore();
    const lb = engine.computeModuleScriptLeaderboard(emptyStore, entries);
    assert.equal(lb.modules.length, 4);

    // Check All-in-One Terminal leaderboard order: NIFTY50 (2, 0) ranked #1 ahead of BANK NIFTY (1, 1)
    const aioMod = lb.byKey['All-in-One Terminal'];
    assert.ok(aioMod);
    assert.equal(aioMod.rows[0].script, 'NIFTY50');
    assert.equal(aioMod.rows[0].tgtCount, 2);
    assert.equal(aioMod.rows[0].slCount, 0);
    assert.equal(aioMod.rows[1].script, 'BANK NIFTY');
    assert.equal(aioMod.rows[1].tgtCount, 1);
    assert.equal(aioMod.rows[1].slCount, 1);
    assert.equal(aioMod.topScript.script, 'NIFTY50');

    // Check Candle Chart Basic: SBIN (2, 1)
    const ccbMod = lb.byKey['Candle Chart Basic'];
    assert.equal(ccbMod.rows[0].script, 'SBIN');
    assert.equal(ccbMod.rows[0].tgtCount, 2);
    assert.equal(ccbMod.rows[0].slCount, 1);

    // Check AI DIGITAL: GOLD MINI (1, 0)
    const aidMod = lb.byKey['AI DIGITAL'];
    assert.equal(aidMod.rows[0].script, 'GOLD MINI');
    assert.equal(aidMod.rows[0].tgtCount, 1);
    assert.equal(aidMod.rows[0].slCount, 0);

    // Check AI CHARTS: SILVER MINI (1, 0) ranked above SENSEX (0, 1)
    const aicMod = lb.byKey['AI CHARTS'];
    assert.equal(aicMod.rows[0].script, 'SILVER MINI');
    assert.equal(aicMod.rows[0].tgtCount, 1);
    assert.equal(aicMod.rows[0].slCount, 0);
    assert.equal(aicMod.rows[1].script, 'SENSEX');
    assert.equal(aicMod.rows[1].tgtCount, 0);
    assert.equal(aicMod.rows[1].slCount, 1);

    // 3. Verify archiving preserves script breakdown losslessly when maxTrackedSignals prunes old signals
    const manySignals = [];
    for (let i = 0; i < 230; i++) {
        manySignals.push({
            id: `ARCH_${i}`,
            moduleName: 'ALL-IN-ONE TERMINAL',
            dateStr: '16-12-2026',
            timeStr: '09:30 AM',
            signalTimeSec: baseTs + i * 60,
            symbolCode: 'SBIN.NS',
            contractLabel: `SBIN 29DEC2026 ${800 + i} CE (Lot = 750)`,
            optStrike: 800 + i,
            optType: 'CE',
            lotSize: 750,
            entry: '20',
            tgt1: '22',
            sl1: '18',
            ltp: '22',
            resultText: i % 2 === 0 ? 'Tgt 1 Hit' : 'SL 1 Hit'
        });
    }
    const recorded = engine.recordSignalsInLifetimeAccuracyStore(emptyStore, manySignals, {
        maxTrackedSignals: 200,
        pruneBatch: 50
    });
    assert.ok(Object.keys(recorded.store.signals).length < 230, 'Old signals should prune into archived counters');
    const archLb = engine.computeModuleScriptLeaderboard(recorded.store, []);
    const sbinRow = archLb.byKey['All-in-One Terminal'].rows.find(r => r.script === 'SBIN');
    assert.ok(sbinRow);
    assert.equal(sbinRow.tgtCount + sbinRow.slCount, 230, 'Archived + active per-script counts must remain exact (230 total)');
    assert.equal(sbinRow.tgtCount, 115);
    assert.equal(sbinRow.slCount, 115);

    // 4. Verify computeVisibleNotificationsPlSummary computes accurate sum across mixed profit, loss & live OPEN rows
    const sumEntries = [
        // Tgt 1 Hit: (150 - 120) * 75 = +2250
        { id: 'P1', contractLabel: 'NIFTY50 22DEC2026 25700 CE (Lot = 75)', lotSize: 75, entry: '120', tgt1: '150', sl1: '100', ltp: '160', resultText: 'Tgt 1 Hit' },
        // SL 1 Hit: (684 - 720) * 30 = -1080
        { id: 'L1', contractLabel: 'BANKNIFTY 29DEC2026 63200 PE (Lot = 30)', lotSize: 30, entry: '720', tgt1: '788', sl1: '684', ltp: '675', resultText: 'SL 1 Hit' },
        // OPEN row overridden via liveLtpMap: (25 - 20) * 750 = +3750
        { id: 'O1', contractLabel: 'SBIN 29DEC2026 850 CE (Lot = 750)', lotSize: 750, entry: '20', tgt1: '26', sl1: '17', ltp: '21', resultText: 'OPEN' }
    ];
    const ltpMap = new Map([[sumEntries[2], 25]]);
    const plSummary = engine.computeVisibleNotificationsPlSummary(sumEntries, ltpMap);
    assert.equal(plSummary.countedRows, 3);
    assert.equal(plSummary.profitRows, 2);
    assert.equal(plSummary.lossRows, 1);
    assert.equal(plSummary.totalProfit, 6000);
    assert.equal(plSummary.totalLoss, 1080);
    assert.equal(plSummary.totalPl, 4920);
    assert.equal(plSummary.statusClass, 'is-profit');
    assert.equal(plSummary.formatted, '+₹4,920');

    const emptyPl = engine.computeVisibleNotificationsPlSummary([]);
    assert.equal(emptyPl.totalPl, 0);
    assert.equal(emptyPl.statusClass, 'is-flat');
    assert.equal(emptyPl.formatted, '₹0');

    // 5. Verify HTML, CSS, and UI wiring for leaderboard table & P/L total footer row
    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    assert.match(html, /id="notification-script-leaderboard-wrap"/);
    assert.match(html, /id="notification-script-lb-toggle"/);
    assert.match(html, /id="notification-script-leaderboard"[^>]*class="notif-script-lb-grid"/);
    assert.match(
        html,
        /<tfoot id="notification-msg-tfoot" class="notif-msg-tfoot">[\s\S]*?<tr id="notification-msg-pl-total-row" class="notif-pl-total-row">[\s\S]*?<td colspan="7"[^>]*>[\s\S]*?<td[^>]*id="notif-pl-total-cell"[^>]*><span id="notif-pl-total-val"/
    );

    assert.equal(engine.resolveNotifScriptDisplayName('GOLD MINI /10g (₹)'), 'GOLD MINI');
    assert.equal(engine.resolveNotifScriptDisplayName('SILVER MINI /kg (₹)'), 'SILVER MINI');

    const css = fs.readFileSync(path.resolve('style.css'), 'utf8');
    assert.match(css, /\.notif-script-lb-grid\s*\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s);
    assert.match(css, /\.notif-script-lb-scroll\s*\{[^}]*overflow:\s*visible/s);
    assert.match(css, /\.notif-script-lb-tbl\s*\{[^}]*table-layout:\s*fixed/s);
    assert.match(css, /\.notif-script-lb-ok\b/);
    assert.match(css, /\.notif-script-lb-fail\b/);
    assert.match(css, /\.notif-msg-tfoot\b/);
    assert.match(css, /\.notif-pl-total-cell\b/);
    assert.match(css, /#notification-msg-tab-content:not\(\.is-notif-fullscreen\)\s+\.aid-list-shell\b/);

    // #notification-accuracy-meter must stay above #notification-module-filters and #notification-msg-tbody
    const notifTabSlice = html.slice(html.indexOf('id="notification-msg-tab-content"'));
    assert.ok(
        notifTabSlice.indexOf('id="notification-accuracy-meter"') < notifTabSlice.indexOf('id="notification-module-filters"')
        && notifTabSlice.indexOf('id="notification-accuracy-meter"') < notifTabSlice.indexOf('id="notification-msg-tbody"'),
        'Lifetime Module Success Rate Meter must stay positioned above the filters and NOTIFICATION MSG entries table'
    );

    assert.match(html, /id="notification-contract-over-tab"[\s\S]*?id="notification-tips-count-tab"[^>]*data-notif-view="tips_count"[^>]*>[\s\S]*?TIPS COUNT/);
    assert.match(html, /id="notification-tips-count-panel"[\s\S]*?id="notification-script-leaderboard-wrap"/);
    const meterSectionHtml = html.slice(html.indexOf('id="notification-accuracy-meter"'), html.indexOf('id="notification-module-filters"'));
    assert.equal(meterSectionHtml.includes('notification-script-leaderboard'), false, 'Script leaderboard must be removed from #notification-accuracy-meter and placed in TIPS COUNT tab');

    const aicJs = fs.readFileSync(path.resolve('rf-ai-charts.js'), 'utf8');
    assert.match(aicJs, /function renderNotificationScriptLeaderboard\(/);
    assert.match(aicJs, /notificationViewMode\s*===\s*'tips_count'/);
    assert.match(aicJs, /data-notif-count="TIPS_COUNT"/);
    assert.match(aicJs, /<th>SCRIPT NAME<\/th>/);
    assert.match(aicJs, /SUCCESS TIPS<\/th>/);
    assert.match(aicJs, /UNSUCCESS TIPS<\/th>/);
    assert.match(aicJs, /notif-switch-contract-over-btn/);
    assert.match(aicJs, /function updateNotificationVisiblePlTotal\(/);
    assert.match(aicJs, /function syncNotificationVisiblePlTotalFromDom\(/);
    assert.match(aicJs, /notification-script-lb-toggle/);
});

test('User Request #10: Single Stop Loss, integer SL rounding (87.67->88, 87.23->87), Entry 0.10 rounding (10.73->10.70, 10.76->10.80), and fast notification sync', () => {
    const { engine } = loadAiEngine();

    assert.equal(engine.roundStopLossInt(87.67), 88);
    assert.equal(engine.roundStopLossInt(87.23), 87);
    assert.equal(engine.formatStopLossInt(87.67), '88');
    assert.equal(engine.formatStopLossInt(87.23), '87');

    assert.equal(engine.roundEntryPrice010(10.73), 10.7);
    assert.equal(engine.roundEntryPrice010(10.76), 10.8);
    assert.equal(engine.formatEntryPrice010(10.73, 2), '10.70');
    assert.equal(engine.formatEntryPrice010(10.76, 2), '10.80');
    assert.equal(engine.formatEntryPrice010(721.05, 2), '721.10');

    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    assert.doesNotMatch(html, /<th>SL 1 \/ 2<\/th>/i);
    assert.doesNotMatch(html, /સ્ટોપ લોસ-1/);
    assert.doesNotMatch(html, /સ્ટોપ લોસ-2/);
    assert.match(html, /<th>Stop Loss<\/th>/);
    assert.match(html, /<th>સ્ટોપ લોસ<br><span>Stop Loss<\/span><\/th>/);
    assert.match(html, /<th>સ્ટોપ લોસ<br><span>\(Stop Loss\)<\/span><\/th>/);

    const aicJs = fs.readFileSync(path.resolve('rf-ai-charts.js'), 'utf8');
    assert.match(aicJs, /formatNotifEntryRupee/);
    assert.match(aicJs, /formatNotifSlRupee/);
    assert.match(aicJs, /\}, 5000\);/);

    const aioJs = fs.readFileSync(path.resolve('rf-all-in-one.js'), 'utf8');
    assert.match(aioJs, /\}, 5000\);/);

    const pushJs = fs.readFileSync(path.resolve('rf-push.js'), 'utf8');
    assert.match(pushJs, /setInterval\(syncRecentServerSignals, 4 \* 1000\)/);
});

test('Live LTP Stop Loss / Target evaluation settles OPEN PUT/CALL rows (e.g. ITC 300 PUT LTP 6.35 <= SL 11) and moves unpinned rows to Contract Over', () => {
    const { engine } = loadAiEngine();
    const baseTs = Math.floor(Date.UTC(2026, 11, 16, 9, 10, 0) / 1000);

    // Exact user-reported ITC 300 PUT scenario: Entry ₹13.00, Live LTP ₹6.35, Targets ₹54.05 / ₹74.96, SL ₹11
    const itcPutOpen = {
        id: 'AID_ITC_PUT_300',
        moduleName: 'AI DIGITAL',
        dateStr: '16 Dec 2026',
        timeStr: '02:40 PM',
        signalTimeSec: baseTs,
        symbolCode: 'ITC',
        contractLabel: 'ITC 29DEC2026 300 PE (Lot = 1725)',
        optStrike: 300,
        optType: 'PE',
        lotSize: 1725,
        entry: '₹13.00',
        liveLtp: '₹6.35',
        tgt1: '₹54.05',
        tgt2: '₹74.96',
        sl1: '₹11',
        status: 'OPEN',
        resultText: 'OPEN'
    };

    const evalSl = engine.evaluateNotifOutcomeFromLivePrice(itcPutOpen, 6.35);
    assert.equal(evalSl.badge, 'SL Hit');
    assert.equal(evalSl.upgraded, true);

    // Partitioning automatically reconciles stored liveLtp <= SL -> SL Hit -> Contract Over
    const partRes = engine.partitionNotificationEntriesByContractStatus([itcPutOpen], [], new Set(), { maxEntryDiff: 50 });
    assert.equal(partRes.active.length, 0, 'Unpinned ITC 300 PUT with LTP 6.35 <= SL 11 must leave ALL tab');
    assert.equal(partRes.contractOver.length, 1, 'Unpinned ITC 300 PUT must move automatically to Contract Over');
    assert.equal(partRes.contractOver[0].resultText, 'SL Hit');
    assert.equal(partRes.contractOver[0].status, 'SL Hit');

    // Pinned entry upgrades to SL Hit while remaining pinned on top
    const pinnedSet = new Set([engine.buildLifetimeSignalKey(itcPutOpen, 'AI DIGITAL')]);
    const pinnedPart = engine.partitionNotificationEntriesByContractStatus([itcPutOpen], [], pinnedSet, { maxEntryDiff: 50 });
    assert.equal(pinnedPart.active.length, 1);
    assert.equal(pinnedPart.active[0].resultText, 'SL Hit');
    assert.equal(pinnedPart.active[0].isPinned, true);
    assert.equal(pinnedPart.contractOver.length, 0);

    // PUT & CALL targets + Tgt 1 Hit lock protection + expiry mismatch guard
    const tgt1Eval = engine.evaluateNotifOutcomeFromLivePrice(itcPutOpen, 54.05);
    assert.equal(tgt1Eval.badge, 'Tgt 1 Hit');
    const tgt2Eval = engine.evaluateNotifOutcomeFromLivePrice({ ...itcPutOpen, resultText: 'Tgt 1 Hit', status: 'Tgt 1 Hit' }, 75.10);
    assert.equal(tgt2Eval.badge, 'Tgt 2 Hit');
    const neverRevert = engine.evaluateNotifOutcomeFromLivePrice({ ...itcPutOpen, resultText: 'Tgt 1 Hit', status: 'Tgt 1 Hit' }, 6.35);
    assert.equal(neverRevert.badge, 'Tgt 1 Hit');
    assert.equal(neverRevert.upgraded, false);

    const mismatchGuard = engine.evaluateNotifOutcomeFromLivePrice(itcPutOpen, 6.35, { expiryMismatch: true });
    assert.equal(mismatchGuard.badge, 'OPEN');
    assert.equal(mismatchGuard.upgraded, false);

    // Short spot trade (isOptionPremium: false, tgt1 < entry) settles downward to Tgt & upward to SL
    const shortSpot = { isOptionPremium: false, entry: '₹25000', tgt1: '₹24900', tgt2: '₹24800', sl1: '₹25050', resultText: 'OPEN' };
    assert.equal(engine.evaluateNotifOutcomeFromLivePrice(shortSpot, 24890).badge, 'Tgt 1 Hit');
    assert.equal(engine.evaluateNotifOutcomeFromLivePrice(shortSpot, 25060).badge, 'SL Hit');

    // evaluateSignalOutcome on SELL (PUT) option must NOT invert option premium Tgt/SL on live spot
    const putSignal = {
        id: 'SIG_PUT_OPT_TEST',
        symbol: 'NIFTY',
        direction: 'SELL',
        signalTime: 1000,
        status: 'ACTIVE',
        entry: 25000,
        optEntry: 120,
        optTgt1: 155,
        optTgt2: 190,
        optSl1: 100,
        optSl2: 100,
        optSl: 100
    };
    const testCandles = [
        { time: 1000, open: 25000, high: 25010, low: 24990, close: 25000, volume: 100 },
        { time: 1300, open: 25000, high: 25090, low: 24995, close: 25085, volume: 100 }
    ];
    // Spot rallies strongly (+85 pts -> PUT option drops below SL 100), must be SL_HIT (or ACTIVE), NEVER TARGET_HIT!
    const evalPutSig = engine.evaluateSignalOutcome(putSignal, testCandles, 0, 25085);
    assert.notEqual(evalPutSig.status, 'TARGET_HIT', 'SELL/PUT option signal must never mark TARGET_HIT when spot rallies');

    // Wiring verification in rf-ai-charts.js
    const aicJs = fs.readFileSync(path.resolve('rf-ai-charts.js'), 'utf8');
    assert.match(aicJs, /function finalizeNotifLiveLtpResult\(/);
    assert.match(aicJs, /function syncNotifOutcomeBackToSourceLedger\(/);
    assert.match(aicJs, /evaluateNotifOutcomeFromLivePrice\(/);
});



