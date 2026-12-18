import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DEFAULT_VAPID_PUBLIC_KEY,
  parseServiceAccountFromEnv,
  hashDeviceToken,
  validatePushRegistrationPayload,
  buildSignalPushPayload,
  shouldDispatchSignalPush,
  isStaleTokenError,
  recordRecentDispatchedSignal,
  getRecentDispatchedSignals
} from '../api/push-service.js';

test('parseServiceAccountFromEnv parses full JSON secret and normalizes escaped newlines', () => {
  const sampleJson = JSON.stringify({
    type: 'service_account',
    project_id: 'bhavcopy-e4acc',
    client_email: 'firebase-adminsdk-fbsvc@bhavcopy-e4acc.iam.gserviceaccount.com',
    private_key: '-----BEGIN PRIVATE KEY-----\\nABC123\\n-----END PRIVATE KEY-----\\n'
  });
  const sa = parseServiceAccountFromEnv({ FIREBASE_SERVICE_ACCOUNT_JSON: sampleJson });
  assert.ok(sa);
  assert.equal(sa.project_id, 'bhavcopy-e4acc');
  assert.equal(sa.private_key.includes('\nABC123\n'), true);
});

test('parseServiceAccountFromEnv supports split env vars and rejects incomplete credentials', () => {
  const sa = parseServiceAccountFromEnv({
    FIREBASE_PROJECT_ID: 'bhavcopy-e4acc',
    FIREBASE_CLIENT_EMAIL: 'svc@bhavcopy-e4acc.iam.gserviceaccount.com',
    FIREBASE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nXYZ\\n-----END PRIVATE KEY-----'
  });
  assert.ok(sa);
  assert.equal(sa.client_email, 'svc@bhavcopy-e4acc.iam.gserviceaccount.com');
  assert.equal(parseServiceAccountFromEnv({}), null);
  assert.equal(parseServiceAccountFromEnv({ FIREBASE_SERVICE_ACCOUNT_JSON: '{bad json' }), null);
});

test('validatePushRegistrationPayload accepts valid FCM tokens and rejects malformed inputs', () => {
  const goodToken = 'fcm_token_' + 'a1B2c3D4e5F6'.repeat(10);
  const res = validatePushRegistrationPayload({
    token: goodToken,
    authMode: 'google',
    email: 'RahulJComBank@gmail.com',
    uid: 'uid_123',
    deviceLabel: 'Android Chrome (PWA)',
    platform: 'Android'
  });
  assert.equal(res.valid, true);
  assert.equal(res.record.email, 'rahuljcombank@gmail.com');
  assert.equal(res.record.tokenHash, hashDeviceToken(goodToken));
  assert.equal(res.record.tokenHash.length, 40);

  assert.equal(validatePushRegistrationPayload({ token: 'short' }).valid, false);
  assert.equal(validatePushRegistrationPayload({ token: 'has whitespace ' + 'a'.repeat(40) }).valid, false);
  assert.equal(validatePushRegistrationPayload(null).valid, false);
});

test('buildSignalPushPayload builds high-priority FCM payloads for NEW signals and Target/SL hits', () => {
  const newPayload = buildSignalPushPayload({
    id: 'MCX_GOLDM_1734190000',
    module: 'MCX',
    tabId: 'mcx',
    symbolCode: 'GOLDM',
    scriptName: 'GOLDM 29DEC2026 126000 PE',
    optType: 'PE',
    entry: 2822.04,
    tgt1: 3054.86,
    tgt2: 3210.07,
    sl1: 2705.63,
    status: 'RUNNING',
    possibilityPct: 86
  }, 'NEW', 'https://example.app');

  assert.equal(newPayload.title, 'BUY PUT (PE) : GOLDM 29DEC2026 126000 PE (LOT=10) (ALL-IN-ONE TERMINAL)');
  assert.equal(newPayload.webpush.headers.Urgency, 'high');
  assert.equal(newPayload.android.priority, 'high');
  assert.equal(newPayload.apns.headers['apns-priority'], '10');
  assert.equal(newPayload.webpush.fcmOptions.link, 'https://example.app/?tab=all-in-one&aioTab=mcx&sym=GOLDM&openFs=1&sigId=MCX_GOLDM_1734190000');
  assert.equal(newPayload.data.signalId, 'MCX_GOLDM_1734190000');

  const tgtPayload = buildSignalPushPayload({
    id: 'MCX_GOLDM_1734190000',
    module: 'MCX',
    tabId: 'mcx',
    symbolCode: 'GOLDM',
    scriptName: 'GOLDM 29DEC2026 126000 PE',
    optType: 'PE',
    entry: 2822,
    liveLtp: 3060,
    status: 'TGT 1 HIT'
  }, 'STATUS');

  assert.equal(tgtPayload.title, 'TGT 1 HIT : GOLDM 29DEC2026 126000 PE (LOT=10) (ALL-IN-ONE TERMINAL)');
  assert.ok(tgtPayload.body.includes('3,060'));

  const tgt2Payload = buildSignalPushPayload({
    id: 'NSE_INFY_1734190500',
    module: 'NSE',
    tabId: 'nse',
    symbolCode: 'INFY',
    scriptName: 'INFY 29DEC2026 1174 PE (Lot = 400)',
    optType: 'PE',
    entry: 42.5,
    liveLtp: 68.0,
    status: 'TGT 2 HIT'
  }, 'STATUS');
  assert.equal(tgt2Payload.title, 'TGT 2 HIT : INFY 29DEC2026 1174 PE (LOT=400) (ALL-IN-ONE TERMINAL)');

  const sl2Payload = buildSignalPushPayload({
    id: 'NSE_INFY_1734190900',
    module: 'NSE',
    tabId: 'nse',
    symbolCode: 'INFY',
    scriptName: 'INFY 29DEC2026 1174 PE (Lot = 400)',
    optType: 'PE',
    entry: 42.5,
    liveLtp: 24.0,
    status: 'SL 2 HIT'
  }, 'STATUS');
  assert.equal(sl2Payload.title, 'SL HIT : INFY 29DEC2026 1174 PE (LOT=400) (ALL-IN-ONE TERMINAL)');
});

test('shouldDispatchSignalPush skips historical pre-boot signals, prevents duplicates, and allows TGT/SL updates', () => {
  const bootMs = Date.UTC(2026, 11, 14, 10, 0, 0);
  const dispatchedSet = new Set();

  // Historical signal from 2 hours before boot -> skipped
  const oldCheck = shouldDispatchSignalPush(
    { id: 'SIG_OLD', timestampMs: bootMs - 2 * 3600 * 1000, status: 'RUNNING' },
    'NEW',
    { bootTimestampMs: bootMs, dispatchedSet }
  );
  assert.equal(oldCheck.shouldSend, false);

  // Fresh post-boot signal -> dispatched once
  const freshSig = { id: 'SIG_NEW', timestampMs: bootMs + 60 * 1000, status: 'RUNNING' };
  const firstCheck = shouldDispatchSignalPush(freshSig, 'NEW', { bootTimestampMs: bootMs, dispatchedSet });
  assert.equal(firstCheck.shouldSend, true);
  dispatchedSet.add(firstCheck.key);

  // Duplicate relay of same signal -> skipped
  const dupCheck = shouldDispatchSignalPush(freshSig, 'NEW', { bootTimestampMs: bootMs, dispatchedSet });
  assert.equal(dupCheck.shouldSend, false);

  // Target hit transition on same signal -> dispatched
  const tgtCheck = shouldDispatchSignalPush(
    { ...freshSig, status: 'TGT 1 HIT' },
    'STATUS',
    { bootTimestampMs: bootMs, dispatchedSet }
  );
  assert.equal(tgtCheck.shouldSend, true);
});

test('isStaleTokenError identifies unregistered/invalid FCM tokens for automatic pruning', () => {
  assert.equal(isStaleTokenError('messaging/registration-token-not-registered'), true);
  assert.equal(isStaleTokenError('messaging/invalid-registration-token'), true);
  assert.equal(isStaleTokenError('messaging/internal-error'), false);
});

test('security guard: public VAPID key is set and zero private keys exist in source files', () => {
  assert.equal(DEFAULT_VAPID_PUBLIC_KEY.length > 60, true);
  const filesToCheck = [
    '../api/push-service.js',
    '../rf-push.js',
    '../sw.js',
    '../firebase-messaging-sw.js',
    '../server.js',
    '../.env.example'
  ];
  for (const rel of filesToCheck) {
    const content = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.equal(content.includes('BEGIN PRIVATE KEY'), false, `Private key must NEVER exist in ${rel}`);
    assert.equal(content.includes('fee72afdf4c52be2054cd0a3e932df7a055ea1f1'), false, `Private key ID must NEVER exist in ${rel}`);
  }
});

test('firebase-admin v14 modular cert() and getFirestore/getMessaging/getAuth initialize cleanly', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  const { initializeApp, getApps, deleteApp, cert } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { getMessaging } = await import('firebase-admin/messaging');
  const { getAuth } = await import('firebase-admin/auth');

  const testAppName = `rf-unit-test-${Date.now()}`;
  const app = initializeApp(
    {
      credential: cert({
        project_id: 'bhavcopy-e4acc',
        client_email: 'unit-test@bhavcopy-e4acc.iam.gserviceaccount.com',
        private_key: pem
      }),
      projectId: 'bhavcopy-e4acc'
    },
    testAppName
  );
  try {
    assert.ok(getApps().some((a) => a.name === testAppName));
    const db = getFirestore(app);
    const msg = getMessaging(app);
    const auth = getAuth(app);
    assert.equal(typeof db.collection, 'function');
    assert.equal(typeof msg.sendEachForMulticast, 'function');
    assert.equal(typeof auth.verifyIdToken, 'function');
  } finally {
    await deleteApp(app);
  }
});

test('buildSignalPushPayload routes AI CHARTS / AI DIGITAL / Candle Chart Basic to AI DIGITAL LIST and records recent dispatched feed', () => {
  const ccbPayload = buildSignalPushPayload({
    id: 'aid_candle_chart_basic_CCB_NIFTY_1',
    rawSigId: 'CCB_NIFTY_1',
    source: 'candle_chart_basic',
    module: 'candle_chart_basic',
    symbol: 'NIFTY 50',
    symbolCode: 'NIFTY',
    scriptName: 'NIFTY 25,900 CE (15DEC2026)',
    optType: 'CE',
    optStrike: 25900,
    expiryTag: '15DEC2026',
    contractLabel: 'NIFTY 25,900 CE',
    entry: 159.35,
    tgt1: 201.35,
    tgt2: 214.35,
    sl1: 132.10,
    sl2: 112.40,
    pointsTargeted: '42–55 pts',
    possibilityPct: 60,
    status: 'ACTIVE'
  }, 'NEW', 'https://finance.rahulpopat.in');

  assert.equal(ccbPayload.title, 'BUY CALL (CE) : NIFTY 25,900 CE 15DEC2026 (LOT=75) (CANDLE CHART BASIC)');
  assert.equal(ccbPayload.data.tabTarget, 'ai-digital-list');
  assert.equal(ccbPayload.data.source, 'candle_chart_basic');
  assert.equal(ccbPayload.data.expiryTag, '15DEC2026');
  assert.equal(ccbPayload.data.sl2, '132');
  assert.equal(ccbPayload.url, '/?tab=ai-digital-list&src=candle_chart_basic&sym=NIFTY&openFs=1&sigId=CCB_NIFTY_1&tf=5m');

  // Verify MARUTI notification with pre-formatted rupee strings ('₹290') formats Entry cleanly (never ₹--) and appends expiry + tab
  const marutiPayload = buildSignalPushPayload({
    id: 'AIC_MARUTI_1734192000',
    source: 'ai_charts',
    module: 'AI CHARTS',
    symbol: 'MARUTI',
    symbolCode: 'MARUTI',
    contractLabel: 'MARUTI 12,500 CE',
    expiryTag: '29DEC2026',
    optType: 'CE',
    entry: '₹265',
    liveLtp: '₹290',
    tgt1: '₹290',
    status: 'TGT 1 HIT'
  }, 'STATUS', 'https://finance.rahulpopat.in');
  assert.equal(marutiPayload.title, 'TGT 1 HIT : MARUTI 12,500 CE 29DEC2026 (LOT=50) (AI CHARTS)');
  assert.equal(marutiPayload.body, 'LTP ₹290 · Entry ₹265.00 · AI CHARTS');
  assert.equal(marutiPayload.body.includes('--'), false, 'Formatted rupee strings must NEVER produce Entry ₹--');
  assert.ok(marutiPayload.url.includes('openFs=1'), 'URL must launch fullscreen chart on click');

  const chartsRec = recordRecentDispatchedSignal({
    id: 'aid_ai_charts_BUY_NIFTY_2',
    source: 'ai_charts',
    module: 'ai_charts',
    symbolCode: 'NIFTY',
    scriptName: 'NIFTY 50',
    entry: 59.35,
    tgt1: 101.35,
    tgt2: 114.35,
    sl1: 42.10,
    sl2: 31.10,
    status: 'ACTIVE'
  }, 'NEW');

  assert.equal(chartsRec.tabTarget, 'ai-digital-list');
  const recent = getRecentDispatchedSignals();
  assert.ok(recent.some((r) => r.signalId === 'aid_ai_charts_BUY_NIFTY_2'));
});

test('rf-push routeIncomingPushSignalToLogs delivers AI Charts / AI Digital / Candle Chart Basic to AI DIGITAL LIST and MCX/INDEX/NSE to Master Signal Log immediately', async () => {
  const vm = await import('node:vm');
  const pushCode = fs.readFileSync(new URL('../rf-push.js', import.meta.url), 'utf8');

  const deliveredAid = [];
  const deliveredAio = [];
  const noopEl = () => ({
    dataset: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute() {},
    addEventListener() {},
    click() {}
  });

  const sandbox = {
    Math, Number, String, Boolean, Array, Object, JSON, Date, Map, Set, URLSearchParams,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    CustomEvent: function CustomEvent(name, init) { this.type = name; this.detail = init?.detail; },
    navigator: { userAgent: 'Chrome', platform: 'Win32' },
    Notification: { permission: 'default' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: {
      readyState: 'complete',
      hidden: false,
      getElementById: noopEl,
      addEventListener() {}
    },
    fetch: async () => ({ ok: true, json: async () => ({ vapidKey: '', serverConfigured: false, activeDevices: 0 }) }),
    window: null,
    globalThis: null
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.ingestExternalLedgerSignal = (sig) => { deliveredAid.push(sig); return true; };
  sandbox.RahulAllInOneTerminal = {
    ingestExternalSignal: (sig) => { deliveredAio.push(sig); return true; },
    switchTab() {}
  };

  vm.runInNewContext(pushCode, sandbox);
  await new Promise((r) => setTimeout(r, 20));

  sandbox.window.RfPush.routeIncomingPushSignalToLogs({
    source: 'ai_charts',
    module: 'ai_charts',
    symbol: 'NIFTY 50',
    entry: '59.35',
    tgt1: '101.35'
  });
  sandbox.window.RfPush.routeIncomingPushSignalToLogs({
    source: 'candle_chart_basic',
    module: 'candle_chart_basic',
    symbol: 'SILVER MINI',
    entry: '2450',
    tgt1: '2950'
  });
  sandbox.window.RfPush.routeIncomingPushSignalToLogs({
    module: 'MCX',
    tabId: 'mcx',
    signalId: 'MCX_GOLDM_SYNC_1',
    scriptName: 'GOLDM 29DEC2026 125000 CE',
    entry: '2850'
  });

  const fsAidCalls = [];
  const fsAioCalls = [];
  const catSwitches = [];
  sandbox.openAidChartFullscreenForScript = (sym, opts) => { fsAidCalls.push({ sym, opts }); };
  sandbox.setAidListCategory = (cat) => { catSwitches.push(cat); };
  sandbox.aidIsStockSymbol = (sym) => !['NIFTY', 'NIFTY 50', 'SENSEX', 'BANKNIFTY', 'GOLDM', 'SILVERM'].includes(String(sym).toUpperCase());
  sandbox.RahulAllInOneTerminal.openFullscreenForSignal = (data) => { fsAioCalls.push(data); return true; };

  sandbox.window.RfPush.handleDeepLinkData({
    tabTarget: 'ai-digital-list',
    source: 'ai_charts',
    symbol: 'MARUTI',
    symbolCode: 'MARUTI',
    sigId: 'AIC_MARUTI_1734192000',
    signalTimeSec: '1734192000',
    interval: '5m',
    entry: '265',
    openFs: '1'
  });
  sandbox.window.RfPush.handleDeepLinkData({
    tabTarget: 'all-in-one',
    module: 'INDEX',
    tabId: 'index',
    symbolCode: 'NIFTY',
    signalId: 'IDX_NIFTY_1',
    openFs: '1'
  });

  const deliveredNotif = [];
  sandbox.appendNotificationMsgLog = (sig) => { deliveredNotif.push(sig); return true; };
  sandbox.window.RfPush.routeIncomingPushSignalToLogs({
    source: 'ai_charts',
    module: 'AI CHARTS',
    signalId: 'AIC_ICICIBANK_1670_CE',
    symbol: 'ICICIBANK',
    symbolCode: 'ICICIBANK',
    scriptName: 'ICICIBANK 29DEC2026 1670 CE (Lot = 700)',
    title: 'TARGET HIT (TGT 1 HIT): ICICIBANK 29DEC2026 1670 CE',
    entry: '42.50',
    liveLtp: '58.00',
    tgt1: '57.00',
    status: 'TGT 1 HIT',
    eventType: 'STATUS'
  });

  assert.equal(deliveredAid.length, 4);
  assert.equal(deliveredAid[0].source, 'ai_charts');
  assert.equal(deliveredAid[1].source, 'candle_chart_basic');
  assert.equal(deliveredAid[2].symbolCode, 'MARUTI');
  assert.equal(deliveredAid[3].symbolCode, 'ICICIBANK');
  assert.equal(deliveredAio.length, 2);
  assert.equal(deliveredAio[0].signalId, 'MCX_GOLDM_SYNC_1');
  assert.equal(deliveredNotif.length, 1);
  assert.equal(deliveredNotif[0].status, 'TGT 1 HIT');
  assert.ok(String(deliveredNotif[0].scriptName).includes('ICICIBANK 29DEC2026 1670 CE'));
  assert.equal(catSwitches[0], 'stocks', 'MARUTI notification click must switch AI DIGITAL LIST to stocks category');
  assert.equal(fsAidCalls.length, 1);
  assert.equal(fsAidCalls[0].sym, 'MARUTI');
  assert.equal(fsAidCalls[0].opts.source, 'ai_charts');
  assert.equal(fsAioCalls.length, 1);
  assert.equal(fsAioCalls[0].symbolCode, 'NIFTY');
});

test('index.html exposes complete Candle Chart multi-pane, Option Chain, and Fullscreen controls', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const requiredIds = [
    'candle-chart-tab-content',
    'ccb-add-chart-btn',
    'ccb-grid-fs-btn',
    'ccb-arrange-cascade-btn',
    'ccb-toggle-oc-btn',
    'ccb-workspace-stage',
    'ccb-option-chain-panel',
    'ccb-grid-fs-bar',
    'ccb-grid-fs-exit-btn'
  ];
  for (const id of requiredIds) {
    assert.ok(html.includes(`id="${id}"`), `Missing #${id} in index.html`);
  }
  assert.equal(html.includes('id="cc-order-ticket"'), false, 'ORDER TICKET must be removed from Candle Chart Terminal');
  assert.equal(html.includes('ORDER TICKET'), false, 'ORDER TICKET heading must be removed from Candle Chart Terminal');
  const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  assert.ok(css.includes('body.ccb-grid-fullscreen #candle-chart-tab-content .cc-indicators-table-section'), 'Fullscreen CSS must hide indicators table');
  assert.ok(css.includes('body.ccb-grid-fullscreen #candle-chart-tab-content .cc-guide-section'), 'Fullscreen CSS must hide candle guide section');
});

test('index.html exposes NOTIFICATION MSG table with Entry, Live LTP, Target, Stop Loss, and Result columns', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const requiredIds = [
    'tab-notification-msg',
    'notification-msg-tab-content',
    'notification-accuracy-meter',
    'notification-meter-grid',
    'notification-top-performer',
    'notification-module-filters',
    'notification-msg-tbody',
    'notification-fullscreen-btn',
    'notification-refresh-btn',
    'notification-clear-btn'
  ];
  for (const id of requiredIds) {
    assert.ok(html.includes(`id="${id}"`), `Missing #${id} in index.html`);
  }
  const notifSection = html.slice(html.indexOf('id="notification-msg-tab-content"'));
  assert.ok(notifSection.includes('data-notif-mod="ALL"'));
  assert.ok(notifSection.includes('data-notif-mod="All-in-One Terminal"'));
  assert.ok(notifSection.includes('data-notif-mod="Candle Chart Basic"'));
  assert.ok(notifSection.includes('data-notif-mod="AI DIGITAL"'));
  assert.ok(notifSection.includes('data-notif-mod="AI CHARTS"'));
  assert.ok(notifSection.includes('(Entry)'));
  assert.ok(notifSection.includes('(Live LTP)'));
  assert.ok(notifSection.includes('(1 Lot)'));
  assert.ok(notifSection.includes('(Targets)'));
  assert.ok(notifSection.includes('(Stop Loss)'));
  assert.ok(notifSection.includes('(Result)'));
  assert.ok(notifSection.includes('(Chance %)'));
  assert.ok(html.includes('<button class="nav-btn active" id="tab-notification-msg"'), 'NOTIFICATION MSG nav button must be active by default');
  assert.ok(html.includes('<div id="notification-msg-tab-content">'), 'NOTIFICATION MSG tab panel must be visible by default');
  assert.ok(html.includes('<section id="all-in-one-tab-content" class="aio-terminal-shell hidden"'), 'All-in-One Terminal panel must start hidden by default');
});

test('ai-digital-engine resolves full contract and notification strings cleanly to base chart script codes', async () => {
  const vm = await import('node:vm');
  const engineCode = fs.readFileSync(new URL('../ai-digital-engine.js', import.meta.url), 'utf8');
  const sandbox = { Math, Number, String, Boolean, Array, Object, JSON, Date, Map, Set, window: null, globalThis: null };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(engineCode, sandbox);

  const eng = sandbox.window.RfAiDigitalEngine;
  assert.ok(eng && typeof eng.getScriptCodeForChart === 'function');
  assert.equal(eng.getScriptCodeForChart('GOLDM 29DEC2026 125000 PE'), 'GOLDM');
  assert.equal(eng.getScriptCodeForChart('SILVERM 28DEC2026 151000 CE'), 'SILVERM');
  assert.equal(eng.getScriptCodeForChart('BANKNIFTY 29DEC2026 64000 PE'), 'BANKNIFTY');
  assert.equal(eng.getScriptCodeForChart('MARUTI (29DEC2026)'), 'MARUTI');
  assert.equal(eng.getScriptCodeForChart('BUY CALL (CE): NIFTY 50 24500 CE (15DEC2026)'), 'NIFTY');
});

