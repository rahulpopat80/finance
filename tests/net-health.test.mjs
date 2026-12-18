import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadNetHealth() {
    const code = fs.readFileSync(path.resolve('rf-net-health.js'), 'utf8');
    const mod = { exports: {} };
    const ctx = { module: mod, exports: mod.exports, console };
    vm.runInNewContext(code, ctx);
    return mod.exports;
}

test('evaluateConnectivityHealth returns good (green) when online and latency is fast', () => {
    const { evaluateConnectivityHealth } = loadNetHealth();
    const res = evaluateConnectivityHealth({
        online: true,
        lastProbeOk: true,
        lastRttMs: 65,
        consecutiveFailures: 0,
        effectiveType: '4g',
        connectionRttMs: 50
    });
    assert.equal(res.status, 'good');
    assert.equal(res.reason, 'ONLINE');
    assert.equal(res.label, 'LIVE');
    assert.equal(res.rttText, '65ms');
});

test('evaluateConnectivityHealth returns bad (red) immediately when offline', () => {
    const { evaluateConnectivityHealth } = loadNetHealth();
    const res = evaluateConnectivityHealth({
        online: false,
        lastProbeOk: true,
        lastRttMs: 40
    });
    assert.equal(res.status, 'bad');
    assert.equal(res.reason, 'OFFLINE');
    assert.equal(res.label, 'OFFLINE');
});

test('evaluateConnectivityHealth returns bad (red) when health probe fails', () => {
    const { evaluateConnectivityHealth } = loadNetHealth();
    const res = evaluateConnectivityHealth({
        online: true,
        lastProbeOk: false,
        consecutiveFailures: 1,
        lastRttMs: 3000
    });
    assert.equal(res.status, 'bad');
    assert.equal(res.reason, 'PROBE_FAILED');
});

test('evaluateConnectivityHealth returns bad (red) when latency is slow (>= 1500ms) or 2g/slow-2g', () => {
    const { evaluateConnectivityHealth } = loadNetHealth();

    const slowRtt = evaluateConnectivityHealth({
        online: true,
        lastProbeOk: true,
        lastRttMs: 1850,
        consecutiveFailures: 0
    });
    assert.equal(slowRtt.status, 'bad');
    assert.equal(slowRtt.reason, 'SLOW_LATENCY');
    assert.equal(slowRtt.label, 'SLOW');
    assert.equal(slowRtt.rttText, '1850ms');

    const slowNet = evaluateConnectivityHealth({
        online: true,
        lastProbeOk: true,
        lastRttMs: 400,
        effectiveType: '2g',
        connectionRttMs: 1800
    });
    assert.equal(slowNet.status, 'bad');
    assert.equal(slowNet.reason, 'SLOW_NETWORK');
});

test('resolveStabilizedHealthInput smooths single HTTP spike/timeout via WS priority channel and triggers fast confirm', () => {
    const { resolveStabilizedHealthInput, evaluateConnectivityHealth } = loadNetHealth();
    const now = 1734400000000;

    // Case 1: Single slow HTTP spike (1942ms) while WebSocket stream is active & fast (35ms) -> stays LIVE
    const stabSpikeWs = resolveStabilizedHealthInput({
        online: true,
        lastProbeOk: true,
        lastRttMs: 1942,
        consecutiveSlow: 1,
        wsLastPongAt: now - 500,
        wsRttMs: 35,
        lastHealthyAt: now - 3000,
        lastHealthyRttMs: 45
    }, now);
    assert.equal(stabSpikeWs.needsFastConfirm, true);
    const evalWs = evaluateConnectivityHealth(stabSpikeWs);
    assert.equal(evalWs.status, 'good');
    assert.equal(evalWs.label, 'LIVE');

    // Case 2: First HTTP probe timeout while WS ticks are actively flowing -> stays LIVE, schedules fast confirm
    const stabMissWs = resolveStabilizedHealthInput({
        online: true,
        lastProbeOk: false,
        consecutiveFailures: 1,
        lastRttMs: 4500,
        wsLastTickAt: now - 1200,
        lastHealthyAt: now - 4000,
        lastHealthyRttMs: 52
    }, now);
    assert.equal(stabMissWs.needsFastConfirm, true);
    assert.equal(evaluateConnectivityHealth(stabMissWs).status, 'good');

    // Case 3: Sustained 2 consecutive slow probes with no fast WS fallback -> reports SLOW honestly
    const stabRealSlow = resolveStabilizedHealthInput({
        online: true,
        lastProbeOk: true,
        lastRttMs: 1942,
        consecutiveSlow: 2,
        wsLastTickAt: 0,
        wsLastPongAt: 0,
        lastHealthyAt: now - 10000,
        lastHealthyRttMs: 80
    }, now);
    const evalRealSlow = evaluateConnectivityHealth(stabRealSlow);
    assert.equal(evalRealSlow.status, 'bad');
    assert.equal(evalRealSlow.label, 'SLOW');
    assert.equal(evalRealSlow.rttText, '1942ms');

    // Case 4: Sustained 2 consecutive probe failures with no WS -> reports NO SIGNAL immediately
    const stabRealOutage = resolveStabilizedHealthInput({
        online: true,
        lastProbeOk: false,
        consecutiveFailures: 2,
        lastRttMs: 4500,
        wsLastTickAt: 0,
        wsLastPongAt: 0
    }, now);
    const evalOutage = evaluateConnectivityHealth(stabRealOutage);
    assert.equal(evalOutage.status, 'bad');
    assert.equal(evalOutage.label, 'NO SIGNAL');

    // Case 5: High-priority fetch & early /api/health server route + WS ping/pong wiring exist
    const nhSrc = fs.readFileSync(path.resolve('rf-net-health.js'), 'utf8');
    const srvSrc = fs.readFileSync(path.resolve('server.js'), 'utf8');
    assert.match(nhSrc, /priority:\s*'high'/);
    assert.match(srvSrc, /type === 'ping'/);
    assert.ok(srvSrc.indexOf("'/api/health'") < srvSrc.indexOf('express.json()'), '/api/health must be mounted before express.json()');
});
