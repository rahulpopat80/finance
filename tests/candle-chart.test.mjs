import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
    isPriceScaleConsistent,
    sanitizeCandleSeriesOutliers,
    orderMcxContractsBenchmarkFirst,
    computeLiveMcxParityTick,
    resolveInrMetalScaling,
    resolveAutoRolloverContract
} from '../api/chart-guard.js';

function loadRfTvChartsExports() {
    const code = fs.readFileSync(new URL('../rf-tradingview-charts.js', import.meta.url), 'utf8');
    const sandbox = {
        window: {},
        document: {
            documentElement: { getAttribute: () => 'dark' }
        },
        localStorage: { getItem: () => null, setItem: () => {} },
        Intl,
        Math,
        Number,
        Array,
        Object,
        Map,
        Set,
        Date,
        JSON,
        String,
        Boolean,
        console
    };
    vm.runInNewContext(code, sandbox);
    return sandbox.window.RfTvCharts;
}

test('isPriceScaleConsistent rejects USD-vs-INR unit spikes and accepts normal moves', () => {
    assert.equal(isPriceScaleConsistent(158763, 45.4), false);
    assert.equal(isPriceScaleConsistent(45.4, 158763), false);
    assert.equal(isPriceScaleConsistent(160250, 160209), true);
    assert.equal(isPriceScaleConsistent(45.65, 45.4), true);
    assert.equal(isPriceScaleConsistent(0, 45.4), false);
    assert.equal(isPriceScaleConsistent(-10, 45.4), false);
});

test('sanitizeCandleSeriesOutliers neutralizes a corrupt USD->INR spike candle', () => {
    const baseTime = 1796600000;
    const candles = [
        { time: baseTime, open: 45.1, high: 45.4, low: 45.0, close: 45.3, volume: 100 },
        { time: baseTime + 300, open: 45.3, high: 45.6, low: 45.2, close: 45.5, volume: 120 },
        { time: baseTime + 600, open: 45.5, high: 45.7, low: 45.3, close: 45.4, volume: 110 },
        { time: baseTime + 900, open: 45.4, high: 45.6, low: 45.3, close: 45.4, volume: 90 },
        // Corrupt live bar exactly like the bug screenshot: O:45.40 H:158800 L:45.40 C:158763
        { time: baseTime + 1200, open: 45.4, high: 158800, low: 45.4, close: 158763, volume: 50 }
    ];

    const cleaned = sanitizeCandleSeriesOutliers(candles);
    assert.equal(cleaned.length, 5);
    const last = cleaned[cleaned.length - 1];
    assert.ok(last.high < 60, `Expected corrupt high 158800 to be clamped, got ${last.high}`);
    assert.ok(last.close < 60, `Expected corrupt close 158763 to be clamped, got ${last.close}`);
});

test('resolveInrMetalScaling scales SILVER_INR and GOLD_INR cleanly even when MCX and TV FX fail', () => {
    // Case 1: MCX direct failed, TV FX failed, but live-market snapshot has silver INR + prevClose
    const silverScaled = resolveInrMetalScaling({
        symbol: 'SILVER_INR',
        comexRef: 45.37,
        mcxRes: null,
        snapItem: { price: 160209, prevClose: 163730 },
        liveFxPrice: null,
        snapUsdInrPrice: 92.7,
        yahooFxPrice: null,
        metaPrevClose: 46.123
    });
    assert.ok(silverScaled.scaleFactor > 3000 && silverScaled.scaleFactor < 4000);
    assert.equal(silverScaled.livePrice, 160209);
    assert.equal(silverScaled.prevClose, 163730);

    // Case 2: GOLD_INR with MCX live price but missing MCX prevClose -> scales metaPrevClose to INR (never returns 3783 USD!)
    const goldScaled = resolveInrMetalScaling({
        symbol: 'GOLD_INR',
        comexRef: 3782.7,
        mcxRes: { price: 128783, prevClose: null },
        snapItem: null,
        liveFxPrice: 92.7,
        snapUsdInrPrice: null,
        yahooFxPrice: null,
        metaPrevClose: 3783.3
    });
    assert.equal(goldScaled.livePrice, 128783);
    assert.ok(goldScaled.prevClose > 100000, `Expected INR prevClose, got ${goldScaled.prevClose}`);

    // Case 3: Live MCX benchmark snapshot takes priority over stale/mini mcxRes
    const benchPriority = resolveInrMetalScaling({
        symbol: 'SILVER_INR',
        comexRef: 45.38,
        mcxRes: { price: 160283, prevClose: 159996 },
        snapItem: { price: 158929, prevClose: 158683, source: 'MCX Live' },
        liveFxPrice: 92.7,
        snapUsdInrPrice: 92.7,
        yahooFxPrice: null,
        metaPrevClose: 45.35
    });
    assert.equal(benchPriority.livePrice, 158929);
    assert.equal(benchPriority.prevClose, 158683);
});

test('orderMcxContractsBenchmarkFirst ALWAYS prioritizes official MCX benchmark current expiry over Mini contracts', () => {
    const goldRaw = [
        { contractSymbol: 'GOLDM', expiry: '2027-01-05', price: 128850 },
        { contractSymbol: 'GOLD', expiry: '2027-04-05', price: 131646 },
        { contractSymbol: 'GOLD', expiry: '2027-02-05', price: 129925 },
        { contractSymbol: 'GOLDM', expiry: '2027-02-05', price: 129896 }
    ];
    const goldOrdered = orderMcxContractsBenchmarkFirst(goldRaw, 'GOLD');
    assert.equal(goldOrdered[0].contractSymbol, 'GOLD');
    assert.equal(goldOrdered[0].expiry, '2027-02-05');
    assert.equal(goldOrdered[0].price, 129925);
    assert.equal(goldOrdered[0].isCurrentBenchmark, true);
    assert.equal(goldOrdered[0].label, '2027-02-05 ★');
    assert.equal(goldOrdered[1].contractSymbol, 'GOLD');
    assert.equal(goldOrdered[1].expiry, '2027-04-05');
    assert.equal(goldOrdered[2].contractSymbol, 'GOLDM');
    assert.equal(goldOrdered[2].expiry, '2027-01-05');
    assert.equal(goldOrdered[2].label, '2027-01-05 (Mini)');

    const silverRaw = [
        { contractSymbol: 'SILVERM', expiry: '2027-02-26', price: 160283 },
        { contractSymbol: 'SILVER', expiry: '2027-05-05', price: 162233 },
        { contractSymbol: 'SILVER', expiry: '2027-03-05', price: 158929 }
    ];
    const silverOrdered = orderMcxContractsBenchmarkFirst(silverRaw, 'SILVER');
    assert.equal(silverOrdered[0].contractSymbol, 'SILVER');
    assert.equal(silverOrdered[0].expiry, '2027-03-05');
    assert.equal(silverOrdered[0].price, 158929);
    assert.equal(silverOrdered[0].isCurrentBenchmark, true);
    assert.equal(silverOrdered[1].contractSymbol, 'SILVER');
    assert.equal(silverOrdered[1].expiry, '2027-05-05');
    assert.equal(silverOrdered[2].contractSymbol, 'SILVERM');
    assert.equal(silverOrdered[2].expiry, '2027-02-26');

    // Current-month GOLDTEN (10g) is preserved & clearly labeled while standard benchmark remains first
    const withTen = orderMcxContractsBenchmarkFirst([
        { contractSymbol: 'GOLDTEN', expiry: '2026-12-31', price: 129103 },
        { contractSymbol: 'GOLD', expiry: '2027-02-05', price: 129785 },
        { contractSymbol: 'GOLDM', expiry: '2027-01-05', price: 128725 }
    ], 'GOLD');
    assert.equal(withTen[0].contractSymbol, 'GOLD');
    assert.equal(withTen[0].expiry, '2027-02-05');
    assert.equal(withTen[0].isCurrentBenchmark, true);
    const tenEntry = withTen.find(c => c.contractSymbol === 'GOLDTEN');
    assert.ok(tenEntry, 'GOLDTEN current-month contract should be retained');
    assert.equal(tenEntry.label, '2026-12-31 (10g)');

    // Graceful fallback when only Mini contracts are available
    const miniOnly = orderMcxContractsBenchmarkFirst([{ contractSymbol: 'GOLDM', expiry: '2027-01-05', price: 128850 }], 'GOLD');
    assert.equal(miniOnly.length, 1);
    assert.equal(miniOnly[0].contractSymbol, 'GOLDM');
    assert.equal(miniOnly[0].isCurrentBenchmark, true);
});

test('computeLiveMcxParityTick snaps on official MCX prints and tracks live bullion deltas between prints safely', () => {
    // 1. Official MCX print snaps immediately to exact exchange LTP
    const printTick = computeLiveMcxParityTick({
        mcxPrice: 129785,
        mcxPrevClose: 129757,
        mcxBid: 129770,
        mcxAsk: 129800,
        mcxState: 'OPEN',
        basePrice: 129785,
        baseFactor: 3784.5 * 92.52,
        currentFactor: 3785.5 * 92.52,
        mcxChanged: true
    });
    assert.equal(printTick.price, 129785);
    assert.equal(printTick.change, 28);
    assert.equal(printTick.mode, 'MCX_PRINT');

    // 2. Between MCX prints (mcxChanged=false, market OPEN), live XAU/USD move ticks MCX smoothly in real time
    const liveUp = computeLiveMcxParityTick({
        mcxPrice: 129785,
        mcxPrevClose: 129757,
        mcxBid: 129780,
        mcxAsk: 129850,
        mcxState: 'OPEN',
        basePrice: 129785,
        baseFactor: 3784.5 * 92.52,
        currentFactor: 3786.0 * 92.52, // +0.0396% move -> ~+51 INR
        mcxChanged: false
    });
    assert.ok(liveUp.price > 129785 && liveUp.price <= 129860, `Expected live upward tick near 129836, got ${liveUp.price}`);
    assert.equal(liveUp.mode, 'MCX_LIVE_PARITY');

    // 3. Safety clamp prevents drift beyond ±0.35% even on large external spike
    const clamped = computeLiveMcxParityTick({
        mcxPrice: 158880,
        mcxPrevClose: 158683,
        mcxBid: null,
        mcxAsk: null,
        mcxState: 'OPEN',
        basePrice: 158880,
        baseFactor: 45.35 * 92.52,
        currentFactor: 45.95 * 92.52, // +1.32% jump
        mcxChanged: false
    });
    assert.ok(clamped.price <= Math.round(158880 * 1.0035) + 1, `Expected safety clamp <= +0.35%, got ${clamped.price}`);

    // 4. When MCX is CLOSED, always return exact MCX last traded close with zero parity drift
    const closedTick = computeLiveMcxParityTick({
        mcxPrice: 158880,
        mcxPrevClose: 158683,
        mcxBid: 158875,
        mcxAsk: 158950,
        mcxState: 'CLOSED',
        basePrice: 158880,
        baseFactor: 45.35 * 92.52,
        currentFactor: 45.55 * 92.52,
        mcxChanged: false
    });
    assert.equal(closedTick.price, 158880);
    assert.equal(closedTick.mode, 'MCX_CLOSED');
});

test('computeStampCardPlacement anchors BUY closely below candle, SELL closely above, with thin leader line & zero overlap', () => {
    const RfTvCharts = loadRfTvChartsExports();
    assert.equal(typeof RfTvCharts.computeStampCardPlacement, 'function');

    const placedBoxes = [];
    // CALL BUY on a mid-chart candle
    const callPlacement = RfTvCharts.computeStampCardPlacement({
        x: 420,
        highY: 180,
        lowY: 210,
        entryY: 205,
        cardW: 150,
        cardH: 62,
        paneW: 900,
        paneH: 480,
        isCall: true,
        placedBoxes
    });
    assert.ok(callPlacement, 'CALL BUY should be placed');
    assert.equal(callPlacement.isCardBelow, true);
    const callGap = callPlacement.top - 210;
    assert.ok(callGap >= 36 && callGap <= 54, `CALL BUY card should clear BUY marker while staying close to candle (gap=${callGap})`);
    assert.equal(callPlacement.line.x2, 420);
    assert.ok(callPlacement.line.y1 > callPlacement.line.y2, 'Leader line should point upward from CALL BUY card to candle low');
    placedBoxes.push({ left: callPlacement.left, top: callPlacement.top, w: 150, h: 62 });

    // PUT BUY on a mid-chart candle
    const putPlacement = RfTvCharts.computeStampCardPlacement({
        x: 560,
        highY: 200,
        lowY: 230,
        entryY: 205,
        cardW: 150,
        cardH: 62,
        paneW: 900,
        paneH: 480,
        isCall: false,
        placedBoxes
    });
    assert.ok(putPlacement, 'PUT BUY should be placed');
    assert.equal(putPlacement.isCardBelow, false);
    const putGap = 200 - (putPlacement.top + 62);
    assert.ok(putGap >= 36 && putGap <= 54, `PUT BUY card should clear SELL marker while staying close above candle (gap=${putGap})`);
    assert.equal(putPlacement.line.x2, 560);
    assert.ok(putPlacement.line.y1 < putPlacement.line.y2, 'Leader line should point downward from PUT BUY card to candle high');
    placedBoxes.push({ left: putPlacement.left, top: putPlacement.top, w: 150, h: 62 });

    // Adjacent PUT BUY near same X should avoid overlapping the first PUT BUY card
    const secondPut = RfTvCharts.computeStampCardPlacement({
        x: 540,
        highY: 205,
        lowY: 235,
        entryY: 210,
        cardW: 150,
        cardH: 62,
        paneW: 900,
        paneH: 480,
        isCall: false,
        placedBoxes
    });
    assert.ok(secondPut, 'Nearby PUT BUY should find a non-overlapping slot');
    const overlaps = placedBoxes.some(b =>
        secondPut.left < b.left + b.w && secondPut.left + 150 > b.left &&
        secondPut.top < b.top + b.h && secondPut.top + 62 > b.top
    );
    assert.equal(overlaps, false, 'Placed indicator cards must never overlap');
});

test('computeStampCardPlacement never touches any candle (including 5 left/right neighbors) and stays inside chart area', () => {
    const RfTvCharts = loadRfTvChartsExports();
    const paneW = 900;
    const paneH = 500;
    const cardW = 144;
    const cardH = 56;

    // Build 25 candles spaced 16px apart; candle #12 is the PUT BUY signal candle,
    // while neighbor candle #15 (3 candles right) spikes much higher (topY = 150)
    // and candle #9 (3 candles left) also rises high (topY = 165).
    const candleObstacles = [];
    for (let i = 0; i < 25; i++) {
        let topY = 230;
        let bottomY = 290;
        if (i === 9) topY = 165;
        if (i === 15) topY = 150;
        if (i === 10) bottomY = 340;
        candleObstacles.push({
            idx: i,
            x: 200 + i * 16,
            topY,
            bottomY,
            halfW: 5
        });
    }

    const sig = candleObstacles[12];
    const placedPut = RfTvCharts.computeStampCardPlacement({
        x: sig.x,
        highY: sig.topY,
        lowY: sig.bottomY,
        entryY: 250,
        anchorIdx: sig.idx,
        cardW,
        cardH,
        paneW,
        paneH,
        isCall: false,
        placedBoxes: [],
        candleObstacles
    });

    assert.ok(placedPut, 'PUT BUY should clear tall ±5 neighbor candles cleanly');
    assert.equal(placedPut.isCardBelow, false);
    // Must stay strictly inside chart area
    assert.ok(placedPut.left >= 8 && placedPut.left + cardW <= paneW - 8);
    assert.ok(placedPut.top >= 8 && placedPut.top + cardH <= paneH - 8);
    // Must sit strictly above the tallest candle in ±5 neighborhood (topY=150) with clearance
    assert.ok(placedPut.top + cardH <= 150 - 12, `PUT BUY bottom (${placedPut.top + cardH}) must clear tallest ±5 neighbor candle (150)`);
    // Must have ZERO AABB overlap with ANY visible candle
    for (const ob of candleObstacles) {
        const hitsCandle =
            placedPut.left < ob.x + ob.halfW && placedPut.left + cardW > ob.x - ob.halfW &&
            placedPut.top < ob.bottomY && placedPut.top + cardH > ob.topY;
        assert.equal(hitsCandle, false, `Card must not touch candle #${ob.idx}`);
    }
    // Leader line still points straight to the attached signal candle
    assert.equal(placedPut.line.x2, sig.x);

    // CALL BUY on the same signal candle must clear the deepest ±5 neighbor candle (bottomY = 340)
    const placedCall = RfTvCharts.computeStampCardPlacement({
        x: sig.x,
        highY: sig.topY,
        lowY: sig.bottomY,
        entryY: 270,
        anchorIdx: sig.idx,
        cardW,
        cardH,
        paneW,
        paneH,
        isCall: true,
        placedBoxes: [{ left: placedPut.left, top: placedPut.top, w: cardW, h: cardH }],
        candleObstacles
    });
    assert.ok(placedCall, 'CALL BUY should clear deep ±5 neighbor candles cleanly');
    assert.equal(placedCall.isCardBelow, true);
    assert.ok(placedCall.top >= 340 + 12, `CALL BUY top (${placedCall.top}) must clear lowest ±5 neighbor candle (340)`);
    assert.ok(placedCall.top + cardH <= paneH - 8);
    assert.equal(typeof placedCall.transformOrigin, 'string');
});

test('sanitizeCandleSeriesOutliers clamps freak intraday upper/lower wicks on Silver while preserving real trends', () => {
    const baseTime = 1796800000;
    const candles = [];
    // Normal flat Silver 5m bars around 160,760 with ~80-120 pt ranges
    for (let i = 0; i < 12; i++) {
        const o = 160700 + i * 5;
        const c = o + (i % 2 === 0 ? 40 : -35);
        candles.push({
            time: baseTime + i * 300,
            open: o,
            high: Math.max(o, c) + 35,
            low: Math.min(o, c) - 35,
            close: c,
            volume: 100
        });
    }
    // Inject the exact freak spike pattern from user Image 1: tiny body around 160,767 with a giant +1,800 upper wick
    candles.push({
        time: baseTime + 12 * 300,
        open: 160780,
        high: 162580,
        low: 160740,
        close: 160767,
        volume: 120
    });
    candles.push({
        time: baseTime + 13 * 300,
        open: 160767,
        high: 160820,
        low: 160730,
        close: 160760,
        volume: 110
    });

    const cleaned = sanitizeCandleSeriesOutliers(candles);
    const spikeBar = cleaned[12];
    assert.ok(spikeBar.high < 161250, `Expected freak +1,800 upper wick to be clamped cleanly, got high=${spikeBar.high}`);
    assert.equal(spikeBar.close, 160767);
    assert.equal(spikeBar.open, 160780);
});

test('resolveAutoRolloverContract drops expired dates and rolls forward automatically to new current expiry', () => {
    const contracts = [
        { id: '2026-12-05', expiry: '2026-12-05', label: '2026-12-05', price: 128000 },
        { id: '2027-01-05', expiry: '2027-01-05', label: '2027-01-05 ★', price: 129500 },
        { id: '2027-02-05', expiry: '2027-02-05', label: '2027-02-05', price: 130900 }
    ];

    // Saved expiry 2026-12-05 has expired on 2026-12-09 -> auto-rolls to 2027-01-05
    const rolled = resolveAutoRolloverContract(contracts, '2026-12-05', '2026-12-09');
    assert.equal(rolled.rolledOver, true);
    assert.equal(rolled.activeContracts.length, 2);
    assert.equal(rolled.contract.id, '2027-01-05');

    // Valid future saved expiry 2027-02-05 stays selected
    const kept = resolveAutoRolloverContract(contracts, '2027-02-05', '2026-12-09');
    assert.equal(kept.rolledOver, false);
    assert.equal(kept.contract.id, '2027-02-05');

    // GOLDM_INR & SILVERM_INR resolve INR scaling identically to GOLD_INR / SILVER_INR
    const goldMiniScaled = resolveInrMetalScaling({
        symbol: 'GOLDM_INR',
        comexRef: 3808.5,
        mcxRes: { price: 129150, prevClose: 128800 },
        snapItem: null,
        liveFxPrice: 92.4,
        snapUsdInrPrice: 92.4,
        yahooFxPrice: null,
        metaPrevClose: 3800
    });
    assert.equal(goldMiniScaled.livePrice, 129150);
    assert.equal(goldMiniScaled.prevClose, 128800);
    assert.ok(goldMiniScaled.scaleFactor > 30 && goldMiniScaled.scaleFactor < 40);
});

test('calculateRahulsIndicator enforces 50-100 on NIFTY/BANKNIFTY, 300-500 on SENSEX, and 500-1000 on GOLD/SILVER/MINI', () => {
    const RfTvCharts = loadRfTvChartsExports();

    function buildFlipSeries(basePrice, barRange, count = 40) {
        const candles = [];
        const stArr = [];
        const t0 = 1710060000; // 14:00 IST (outside 11:30-13:30 lunch chop filter)
        let p = basePrice;
        for (let i = 0; i < count; i++) {
            const isUp = i >= 22;
            const delta = isUp ? barRange * 0.45 : -barRange * 0.45;
            const open = p;
            const close = p + delta;
            const high = Math.max(open, close) + barRange * 0.35;
            const low = Math.min(open, close) - barRange * 0.35;
            candles.push({ time: t0 + i * 300, open, high, low, close, volume: 1000 });
            stArr.push({
                time: t0 + i * 300,
                value: isUp ? low - barRange * 0.5 : high + barRange * 0.5,
                direction: isUp ? 1 : -1
            });
            p = close;
        }
        return { candles, stArr };
    }

    // 1. Low-volatility NIFTY (~8 pt bars, ATR < 15) -> MUST suppress suggestion stamp
    const quietNifty = buildFlipSeries(25900, 8);
    const quietNiftyRes = RfTvCharts.calculateRahulsIndicator(quietNifty.candles, [], [], quietNifty.stArr, {
        symbol: '^NSEI',
        decimals: 2
    });
    assert.equal(quietNiftyRes.staticStamps.length, 0, 'Low-volatility NIFTY (<50 pt potential) must emit 0 stamps');

    // 2. Volatile BANK NIFTY (~32 pt bars, ATR >= 15) -> MUST emit stamp with T1 & T2 inside [50, 100]
    const activeBank = buildFlipSeries(64200, 32);
    const activeBankRes = RfTvCharts.calculateRahulsIndicator(activeBank.candles, [], [], activeBank.stArr, {
        symbol: '^NSEBANK',
        decimals: 2
    });
    assert.ok(activeBankRes.staticStamps.length > 0, 'Active BANK NIFTY should emit stamp');
    for (const st of activeBankRes.staticStamps) {
        const d1 = Math.abs(st.t1 - st.entry);
        const d2 = Math.abs(st.t2 - st.entry);
        assert.ok(d1 >= 50 && d1 <= 100, `Expected BANK NIFTY T1 in [50, 100], got ${d1}`);
        assert.ok(d2 >= d1 && d2 <= 100, `Expected BANK NIFTY T2 in [50, 100], got ${d2}`);
    }

    // 3. SENSEX strong move (~110 pt bars, ATR >= 75) -> MUST emit stamp with T1 & T2 inside [300, 500]
    const activeSensex = buildFlipSeries(84500, 110);
    const activeSensexRes = RfTvCharts.calculateRahulsIndicator(activeSensex.candles, [], [], activeSensex.stArr, {
        symbol: '^BSESN',
        decimals: 2
    });
    assert.ok(activeSensexRes.staticStamps.length > 0, 'Active SENSEX should emit stamp');
    for (const st of activeSensexRes.staticStamps) {
        const d1 = Math.abs(st.t1 - st.entry);
        const d2 = Math.abs(st.t2 - st.entry);
        assert.ok(d1 >= 300 && d1 <= 500, `Expected SENSEX T1 in [300, 500], got ${d1}`);
        assert.ok(d2 >= d1 && d2 <= 500, `Expected SENSEX T2 in [300, 500], got ${d2}`);
    }

    // 4. Low-volatility GOLD MINI (~60 pt bars, ATR < 160) -> MUST suppress suggestion stamp
    const quietGoldM = buildFlipSeries(130000, 60);
    const quietGoldMRes = RfTvCharts.calculateRahulsIndicator(quietGoldM.candles, [], [], quietGoldM.stArr, {
        symbol: 'GOLDM_INR',
        decimals: 0
    });
    assert.equal(quietGoldMRes.staticStamps.length, 0, 'Low-volatility GOLD MINI (<500 pt potential) must emit 0 stamps');

    // 5. High-volatility SILVER MINI (~260 pt bars, ATR >= 160) -> MUST emit stamp with T1 & T2 inside [500, 1000]
    const activeSilverM = buildFlipSeries(160500, 260);
    const activeSilverMRes = RfTvCharts.calculateRahulsIndicator(activeSilverM.candles, [], [], activeSilverM.stArr, {
        symbol: 'SILVERM_INR',
        decimals: 0
    });
    assert.ok(activeSilverMRes.staticStamps.length > 0, 'Active SILVER MINI should emit stamp');
    for (const st of activeSilverMRes.staticStamps) {
        const d1 = Math.abs(st.t1 - st.entry);
        const d2 = Math.abs(st.t2 - st.entry);
        assert.ok(d1 >= 500 && d1 <= 1000, `Expected SILVER MINI T1 in [500, 1000], got ${d1}`);
        assert.ok(d2 >= d1 && d2 <= 1000, `Expected SILVER MINI T2 in [500, 1000], got ${d2}`);
    }
});

test('sanitizeCandleSeriesOutliers repairs sudden giant solid-body Gold Mini bar (118,056 -> 128,917) and resolveInrMetalScaling avoids 8.5% duty drop', () => {
    const baseTime = 1796800000;
    const candles = [];
    for (let i = 0; i < 14; i++) {
        const o = 128850 + (i % 3) * 20;
        const c = o + (i % 2 === 0 ? 35 : -30);
        candles.push({
            time: baseTime + i * 300,
            open: o,
            high: Math.max(o, c) + 40,
            low: Math.min(o, c) - 40,
            close: c,
            volume: 200
        });
    }
    // Exact pattern from user Image-1: rightmost live bar opens at ~118,056 (missing 9.2% duty) and closes at 128,917
    candles.push({
        time: baseTime + 14 * 300,
        open: 118056,
        high: 128925,
        low: 118056,
        close: 128917,
        volume: 210
    });

    const cleaned = sanitizeCandleSeriesOutliers(candles);
    const lastBar = cleaned[cleaned.length - 1];
    assert.ok(lastBar.open > 128500, `Giant fake open (118,056) must be repaired near previous close, got ${lastBar.open}`);
    assert.ok(lastBar.low > 128200, `Giant fake low (118,056) must be repaired near body, got ${lastBar.low}`);
    assert.equal(lastBar.close, 128917);

    // When MCX momentarily times out, resolveInrMetalScaling uses lastKnownInrPrice OR landed 1.092 duty factor — NEVER drops 8.5% to 118k
    const withAnchor = resolveInrMetalScaling({
        symbol: 'GOLDM_INR',
        comexRef: 3808.5,
        mcxRes: null,
        snapItem: null,
        liveFxPrice: 92.4,
        snapUsdInrPrice: 92.4,
        yahooFxPrice: null,
        metaPrevClose: 3800,
        lastKnownInrPrice: 128917
    });
    assert.equal(withAnchor.livePrice, 128917);

    const withDutyFallback = resolveInrMetalScaling({
        symbol: 'GOLDM_INR',
        comexRef: 3808.5,
        mcxRes: null,
        snapItem: null,
        liveFxPrice: 92.4,
        snapUsdInrPrice: 92.4,
        yahooFxPrice: null,
        metaPrevClose: 3800
    });
    assert.ok(withDutyFallback.livePrice > 123000, `Fallback without MCX must include India landed duty parity (>123k), got ${withDutyFallback.livePrice}`);
});

test('chart-guard and RfTvCharts.sanitizeCandlesForTv eliminate consecutive flat-ceiling giant candles & giant unconfirmed wicks', () => {
    const RfTvCharts = loadRfTvChartsExports();
    const baseTime = 1796900000;
    const candles = [];
    for (let i = 0; i < 14; i++) {
        const o = 128800 + (i % 3) * 30 - (i % 2) * 20;
        const c = o + (i % 2 === 0 ? 55 : -45);
        candles.push({
            time: baseTime + i * 300,
            open: o,
            high: Math.max(o, c) + 45,
            low: Math.min(o, c) - 45,
            close: c,
            volume: 210
        });
    }

    // Exact 4-bar flat-ceiling screenshot pattern on Gold Mini (~+1.15% fake flat ceiling Y = 130,300):
    const ceilingY = 130300;
    candles.push(
        { time: baseTime + 14 * 300, open: 128810, high: ceilingY, low: 128770, close: 128900, volume: 220 },
        { time: baseTime + 15 * 300, open: ceilingY, high: ceilingY, low: 128820, close: 128850, volume: 240 },
        { time: baseTime + 16 * 300, open: ceilingY, high: ceilingY, low: 128790, close: 128810, volume: 250 },
        { time: baseTime + 17 * 300, open: 128810, high: 128840, low: 128720, close: 128750, volume: 200 }
    );

    // 1. Server-side sanitizeCandleSeriesOutliers cleans both consecutive giant red towers AND Bar N-3's giant wick
    const serverCleaned = sanitizeCandleSeriesOutliers(candles);
    assert.equal(serverCleaned.length, candles.length);
    for (let idx = 14; idx <= 17; idx++) {
        const b = serverCleaned[idx];
        assert.ok(b.high < 129350, `Server bar #${idx} high (${b.high}) must be clamped below fake ceiling ${ceilingY}`);
        assert.ok(b.open < 129350, `Server bar #${idx} open (${b.open}) must stay near real trading range`);
        assert.ok(b.high - b.low < 600, `Server bar #${idx} range (${b.high - b.low}) must stay proportional to neighbors`);
    }

    // 2. Client-side RfTvCharts.sanitizeCandlesForTv two-pass sanitizer also cleans both towers AND Bar N-3's giant wick
    const tvCleaned = RfTvCharts.sanitizeCandlesForTv(candles);
    assert.equal(tvCleaned.length, candles.length);
    for (let idx = 14; idx <= 17; idx++) {
        const b = tvCleaned[idx];
        assert.ok(b.high < 129350, `TV bar #${idx} high (${b.high}) must be clamped below fake ceiling ${ceilingY}`);
        assert.ok(b.open < 129350, `TV bar #${idx} open (${b.open}) must stay near real trading range`);
        assert.ok(b.high - b.low < 600, `TV bar #${idx} range (${b.high - b.low}) must stay proportional to neighbors`);
    }
});

