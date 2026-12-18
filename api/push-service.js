// =============================================================================
// Rahul Finance — Server-Side Firebase Cloud Messaging (FCM) Push Engine
// & Autonomous 24x7 Market Signal Monitor
//
// Delivers real OS-level push notifications to ALL signed-in devices (Desktop,
// Android Chrome/PWA, iOS 16.4+ PWA) whether the webapp is open, minimized,
// or completely closed and not running in the background.
//
// SECURITY: Private Firebase Admin Service Account credentials are read ONLY
// from server-side process.env (never hardcoded or written to disk).
// =============================================================================
import crypto from 'node:crypto';
import yahooHandler from './yahoo.js';
import optionChainHandler from './option-chain.js';
import '../aio-strategy-engine.js';

const aioEngine = globalThis.RahulAioEngine;

// Public Web Push VAPID certificate key for Firebase project `bhavcopy-e4acc`
// (Public browser key — safe to expose to clients for PushManager / FCM getToken)
export const DEFAULT_VAPID_PUBLIC_KEY =
  'BJa7QjV6sZJBROD4mj_1Nrhu9nnlKIVO07f-jlBI2uY201PI8BdR-b2P4ZI9FZEvjsjy6Do2JAv7nUiWcOi9z7Y';
export const DEFAULT_FIREBASE_PROJECT_ID = 'bhavcopy-e4acc';
export const DEFAULT_MESSAGING_SENDER_ID = '251768362463';

const PUSH_DEVICES_COLLECTION = 'push_devices';
const PUSH_DISPATCHED_COLLECTION = 'push_dispatched_signals';
const MONITOR_INTERVAL_MS = 10 * 1000; // Fast 10s scan for rapid live signal delivery
const MAX_DISPATCH_MEMORY = 1500;

const SEED_ADMIN_EMAILS = new Set([
  'rahuljcombank@gmail.com',
  'akshatpopat9311@gmail.com',
  'tilakpopat2007@gmail.com',
  'support.obsidian@gmail.com',
  'poojapopat84@gmail.com',
  'work.tilakpopatfilms@gmail.com',
  'tilakpopatfilms@gmail.com',
  'enquiry.akshatpopat@gmail.com'
]);

const MONITOR_MCX = [
  { code: 'GOLDM', yahooSym: 'GOLDM_INR', contractName: 'GOLDM FUT' },
  { code: 'SILVERM', yahooSym: 'SILVERM_INR', contractName: 'SILVERM FUT' }
];

const MONITOR_INDICES = [
  { code: 'SENSEX', yahooSym: '^BSESN', ocSym: 'SENSEX' },
  { code: 'NIFTY', yahooSym: '^NSEI', ocSym: 'NIFTY' },
  { code: 'BANKNIFTY', yahooSym: '^NSEBANK', ocSym: 'BANKNIFTY' }
];

const MONITOR_NSE_STOCKS = [
  { symbol: 'TMPV', yahooSym: 'TMPV.NS', circuitBandPct: 10 },
  { symbol: 'ETERNAL', yahooSym: 'ETERNAL.NS', circuitBandPct: 20 },
  { symbol: 'BAJFINANCE', yahooSym: 'BAJFINANCE.NS', circuitBandPct: 10 },
  { symbol: 'SBIN', yahooSym: 'SBIN.NS', circuitBandPct: 10 },
  { symbol: 'RELIANCE', yahooSym: 'RELIANCE.NS', circuitBandPct: 10 }
];

const STALE_FCM_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/mismatched-credential',
  'messaging/unregistered'
]);

// =============================================================================
// Pure Decoupled Helpers (Unit-Testable)
// =============================================================================

export function parseServiceAccountFromEnv(env = process.env) {
  const rawJson = String(
    env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    env.FIREBASE_ADMIN_CREDENTIALS ||
    ''
  ).trim();

  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson);
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof parsed.project_id === 'string' &&
        typeof parsed.client_email === 'string' &&
        typeof parsed.private_key === 'string' &&
        parsed.private_key.includes('PRIVATE KEY')
      ) {
        return {
          ...parsed,
          private_key: parsed.private_key.replace(/\\n/g, '\n')
        };
      }
    } catch (_) {
      return null;
    }
  }

  const projectId = String(env.FIREBASE_PROJECT_ID || '').trim();
  const clientEmail = String(env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = String(env.FIREBASE_PRIVATE_KEY || '').trim().replace(/\\n/g, '\n');

  if (projectId && clientEmail && privateKey && privateKey.includes('PRIVATE KEY')) {
    return {
      type: 'service_account',
      project_id: projectId,
      client_email: clientEmail,
      private_key: privateKey
    };
  }

  return null;
}

export function hashDeviceToken(token) {
  return crypto
    .createHash('sha256')
    .update(String(token || '').trim())
    .digest('hex')
    .slice(0, 40);
}

export function validatePushRegistrationPayload(body) {
  if (!body || typeof body !== 'object') {
    return { valid: false, error: 'Missing request payload.' };
  }
  const token = String(body.token || '').trim();
  if (token.length < 32 || token.length > 4096 || /\s/.test(token)) {
    return { valid: false, error: 'Invalid FCM registration token.' };
  }
  const authMode = body.authMode === 'google' ? 'google' : 'password';
  const email = String(body.email || '').trim().toLowerCase().slice(0, 160);
  const uid = String(body.uid || '').trim().slice(0, 128);
  const deviceId = String(body.deviceId || '').trim().replace(/[^a-zA-Z0-9_:-]/g, '').slice(0, 80);
  const deviceLabel = String(body.deviceLabel || 'Signed-In Device').trim().slice(0, 100);
  const platform = String(body.platform || 'web').trim().slice(0, 48);

  return {
    valid: true,
    record: {
      token,
      tokenHash: hashDeviceToken(token),
      authMode,
      email,
      uid,
      deviceId: deviceId || hashDeviceToken(token).slice(0, 16),
      deviceLabel,
      platform
    }
  };
}

export function isStaleTokenError(errorCode) {
  const code = String(errorCode || '').toLowerCase().trim();
  return STALE_FCM_ERROR_CODES.has(code);
}

function fmtPrice(val) {
  if (val === null || val === undefined || val === '') return '--';
  const cleaned = typeof val === 'string' ? val.replace(/[₹,\s]/g, '').trim() : val;
  if (!cleaned && cleaned !== 0) return '--';
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return '--';
  const hasFrac = Math.abs(n - Math.round(n)) >= 0.005;
  return n.toLocaleString('en-IN', {
    minimumFractionDigits: hasFrac ? 2 : 0,
    maximumFractionDigits: hasFrac ? 2 : 0
  });
}

function fmtEntry010(val) {
  if (val === null || val === undefined || val === '') return '--';
  const cleaned = typeof val === 'string' ? val.replace(/[₹,\s]/g, '').trim() : val;
  if (!cleaned && cleaned !== 0) return '--';
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return '--';
  const r = Math.round((n + 1e-9) * 10) / 10;
  return r.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function fmtSlInt(val) {
  if (val === null || val === undefined || val === '') return '--';
  const cleaned = typeof val === 'string' ? val.replace(/[₹,\s]/g, '').trim() : val;
  if (!cleaned && cleaned !== 0) return '--';
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return '--';
  return Math.round(n + 1e-9).toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0
  });
}

function inferCallPutSide(s) {
  const explicit = String(s.optType || '').toUpperCase().trim();
  if (explicit === 'CE' || explicit === 'PE') return explicit;
  const probe = `${s.contractLabel || ''} ${s.scriptName || ''} ${s.actionLabel || ''} ${s.direction || ''}`.toUpperCase();
  if (/\b(PE|PUT|SELL)\b/.test(probe)) return 'PE';
  if (/\b(CE|CALL|BUY)\b/.test(probe)) return 'CE';
  return '';
}

const PUSH_MONTH_MAP = {
  JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
  JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12'
};

function isExpiryTodayIstPush(rawStr, nowMs = Date.now()) {
  const s = String(rawStr || '').toUpperCase().trim();
  if (!s) return false;
  let expIso = '';
  const isoM = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (isoM) {
    expIso = `${isoM[1]}-${isoM[2]}-${isoM[3]}`;
  } else {
    const dmyM = s.match(/\b(\d{1,2})[-\s]?(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[-\s]?(\d{4})\b/);
    if (dmyM) {
      expIso = `${dmyM[3]}-${PUSH_MONTH_MAP[dmyM[2]]}-${String(dmyM[1]).padStart(2, '0')}`;
    }
  }
  if (!expIso) return false;
  const istNow = new Date(nowMs + 19800000);
  const todayIso = `${istNow.getUTCFullYear()}-${String(istNow.getUTCMonth() + 1).padStart(2, '0')}-${String(istNow.getUTCDate()).padStart(2, '0')}`;
  return expIso === todayIso;
}

function resolvePushTabLabel(s) {
  const probe = String(s.moduleName || s.source || s.module || s.tabId || 'TERMINAL').toLowerCase().trim();
  if (probe.includes('candle') || probe.includes('ccb') || probe.includes('basic')) return 'CANDLE CHART BASIC';
  if (probe.includes('chart') || probe.includes('aic')) return 'AI CHARTS';
  if (probe.includes('digital') || probe.includes('aid')) return 'AI DIGITAL';
  return 'ALL-IN-ONE TERMINAL';
}

function buildDisplayScriptWithExpiry(s) {
  let baseContract = String(s.contractLabel || s.scriptName || s.symbol || s.symbolCode || 'Signal').trim();
  const expToken = String(s.expiryToken || s.expiryTag || '').trim().toUpperCase();
  const hasExpToday = /\|\s*EXP\.?\s*TODAY\b/i.test(baseContract) || /\bEXP\.?\s*TODAY\b/i.test(baseContract);
  baseContract = baseContract.replace(/\s*\|\s*EXP\.?\s*TODAY\b/gi, '').replace(/\s+\bEXP\.?\s*TODAY\b/gi, '').trim();

  let out = baseContract;
  if (expToken && !out.toUpperCase().includes(expToken)) {
    const lotM = out.match(/\s*\(\s*LOT\s*=\s*\d+\s*\)\s*$/i);
    if (lotM) {
      out = `${out.slice(0, lotM.index).trim()} ${expToken} ${lotM[0].trim()}`;
    } else {
      out = `${out} ${expToken}`.trim();
    }
  }
  out = out.replace(/\(\s*LOT\s*=\s*(\d+)\s*\)/gi, (_, n) => `(LOT=${n})`);
  if (!/\(LOT=\d+\)/.test(out)) {
    const isSpotOnly = Boolean(s.isOptionPremium === false && !/\b(?:CE|PE)\b/i.test(out));
    if (!isSpotOnly) {
      let lotNum = Number(s.lotSize || 0);
      if ((!Number.isFinite(lotNum) || lotNum <= 0) && aioEngine && typeof aioEngine.resolveOptionLotSize === 'function') {
        lotNum = aioEngine.resolveOptionLotSize(s.symbolCode || s.symbol || out);
      }
      if (Number.isFinite(lotNum) && lotNum > 0) {
        out = `${out} (LOT=${Math.round(lotNum)})`;
      }
    }
  }
  if ((hasExpToday || isExpiryTodayIstPush(expToken || out)) && !/EXP\.?\s*TODAY/i.test(out)) {
    out = `${out} | Exp. Today`;
  }
  return out;
}

export function buildSignalPushPayload(signal, eventType = 'NEW', baseUrl = '') {
  const s = signal || {};
  const ev = String(eventType || 'NEW').toUpperCase();
  const optSide = inferCallPutSide(s);
  const script = buildDisplayScriptWithExpiry(s);
  const tabLabel = resolvePushTabLabel(s);
  const mod = String(s.module || s.source || 'TERMINAL').toUpperCase();
  const status = String(s.status || 'RUNNING').toUpperCase();
  const dir = optSide === 'PE'
    ? 'BUY PUT (PE)'
    : (optSide === 'CE' ? 'BUY CALL (CE)' : String(s.actionLabel || s.direction || 'ALERT'));

  const slVal = s.sl ?? s.sl1 ?? s.sl2;
  let title = `${dir} : ${script} (${tabLabel})`;
  let body = `Entry ₹${fmtEntry010(s.entry)} · Tgt1 ₹${fmtPrice(s.tgt1)} · Tgt2 ₹${fmtPrice(s.tgt2)} · SL ₹${fmtSlInt(slVal)}`;

  const resProbe = `${status} ${String(s.resultText || '').toUpperCase()}`;
  const isTargetHit = Boolean(s.tgt2Hit || Number(s.targetHitLevel) >= 1 || resProbe.includes('TGT') || resProbe.includes('TARGET'));
  const isSlHit = Boolean(s.sl2Hit || s.sl1Hit || Number(s.slHitLevel) >= 1 || /\bSL\b|SL_HIT|STOP\s*LOSS/.test(resProbe));

  if (ev === 'STATUS' || isTargetHit || isSlHit) {
    if (isTargetHit) {
      const isTgt2 = Boolean(s.tgt2Hit || Number(s.targetHitLevel) >= 2 || /\b(?:TGT|TARGET)\s*2\b/.test(resProbe));
      title = `${isTgt2 ? 'TGT 2 HIT' : 'TGT 1 HIT'} : ${script} (${tabLabel})`;
      body = `LTP ₹${fmtPrice(s.liveLtp ?? s.entry)} · Entry ₹${fmtEntry010(s.entry)} · ${mod}`;
    } else if (isSlHit) {
      title = `SL HIT : ${script} (${tabLabel})`;
      body = `LTP ₹${fmtPrice(s.liveLtp ?? s.entry)} · Entry ₹${fmtEntry010(s.entry)} · ${mod}`;
    }
  } else if (s.possibilityPct) {
    body += ` · AI ${Math.round(Number(s.possibilityPct))}%`;
  }

  const rawSource = String(s.source || s.module || 'TERMINAL').trim();
  const sourceLower = rawSource.toLowerCase();
  const isAiDigitalListSource = (
    sourceLower === 'ai_charts' || sourceLower === 'ai charts' ||
    sourceLower === 'ai_digital' || sourceLower === 'ai digital' ||
    sourceLower === 'candle_chart_basic' || sourceLower === 'candle chart basic' ||
    sourceLower.includes('candle_chart') || sourceLower.includes('ai_charts') || sourceLower.includes('ai_digital')
  );
  const normSource = isAiDigitalListSource
    ? (sourceLower.includes('candle') ? 'candle_chart_basic' : (sourceLower.includes('charts') ? 'ai_charts' : 'ai_digital'))
    : mod;
  const tabTarget = isAiDigitalListSource ? 'ai-digital-list' : 'all-in-one';

  const tabParam = isAiDigitalListSource
    ? String(s.tabId || 'ai-digital-list')
    : (s.tabId || (mod === 'MCX' ? 'mcx' : (mod === 'INDEX' ? 'index' : (mod === 'NSE' ? 'nse' : 'log'))));
  const symParam = encodeURIComponent(String(s.symbolCode || s.symbol || ''));
  const sigIdParam = encodeURIComponent(String(s.rawSigId || s.sigId || s.id || ''));
  const sigSecParam = encodeURIComponent(String(s.signalTimeSec ?? s.candleTime ?? ''));
  const tfParam = encodeURIComponent(String(s.interval || '5m'));
  const relLink = isAiDigitalListSource
    ? `/?tab=ai-digital-list&src=${encodeURIComponent(normSource)}${symParam ? `&sym=${symParam}` : ''}&openFs=1${sigIdParam ? `&sigId=${sigIdParam}` : ''}${sigSecParam ? `&sigSec=${sigSecParam}` : ''}&tf=${tfParam}`
    : `/?tab=all-in-one&aioTab=${encodeURIComponent(tabParam)}${symParam ? `&sym=${symParam}` : ''}&openFs=1${sigIdParam ? `&sigId=${sigIdParam}` : ''}`;
  const fullLink = baseUrl ? `${baseUrl.replace(/\/$/, '')}${relLink}` : relLink;
  const tag = `rf-${String(s.id || script).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)}-${ev.toLowerCase()}`;

  return {
    title: title.slice(0, 120),
    body: body.slice(0, 220),
    tag,
    url: relLink,
    data: {
      type: 'RF_SIGNAL_ALERT',
      eventType: ev,
      tabTarget,
      source: String(normSource),
      signalId: String(s.id || ''),
      rawSigId: String(s.rawSigId || s.sigId || s.id || ''),
      module: mod,
      tabId: String(tabParam),
      symbol: String(s.symbol || script),
      symbolCode: String(s.symbolCode || s.symbol || ''),
      scriptName: script,
      direction: String(s.direction || (optSide === 'PE' ? 'SELL' : 'BUY')),
      actionLabel: dir,
      optType: String(optSide || s.optType || ''),
      optStrike: String(s.optStrike ?? ''),
      expiry: String(s.expiry || ''),
      expiryTag: String(s.expiryTag || s.expiryToken || ''),
      expiryToken: String(s.expiryToken || s.expiryTag || ''),
      contractLabel: String(s.contractLabel || script),
      interval: String(s.interval || '5m'),
      openFs: '1',
      status,
      resultText: String(s.resultText || ''),
      entry: (() => {
        const rawN = Number(String(s.entry ?? '').replace(/[₹,\s]/g, ''));
        return Number.isFinite(rawN) && rawN > 0 ? String(Math.round((rawN + 1e-9) * 10) / 10) : String(s.entry ?? '');
      })(),
      liveLtp: String(s.liveLtp ?? s.entry ?? ''),
      tgt1: String(s.tgt1 ?? s.target1 ?? ''),
      tgt2: String(s.tgt2 ?? s.target2 ?? ''),
      sl1: (() => {
        const rawN = Number(String(slVal ?? '').replace(/[₹,\s]/g, ''));
        return Number.isFinite(rawN) && rawN > 0 ? String(Math.round(rawN + 1e-9)) : String(slVal ?? '');
      })(),
      sl2: (() => {
        const rawN = Number(String(slVal ?? '').replace(/[₹,\s]/g, ''));
        return Number.isFinite(rawN) && rawN > 0 ? String(Math.round(rawN + 1e-9)) : String(slVal ?? '');
      })(),
      pointsTargeted: String(s.pointsTargeted ?? ''),
      possibilityPct: String(s.possibilityPct ?? ''),
      decimals: String(s.decimals ?? s.optDecimals ?? ''),
      optDecimals: String(s.optDecimals ?? s.decimals ?? ''),
      dateStr: String(s.dateStr || ''),
      timeStr: String(s.timeStr || ''),
      signalTimeSec: String(s.signalTimeSec ?? s.candleTime ?? ''),
      candleTime: String(s.candleTime ?? s.signalTimeSec ?? ''),
      timestampMs: String(s.timestampMs ?? s.createdAt ?? s.timestamp ?? ''),
      url: relLink,
      tag,
      title: title.slice(0, 120),
      body: body.slice(0, 220),
      sentAt: String(Date.now())
    },
    webpush: {
      headers: {
        Urgency: 'high',
        TTL: '300'
      },
      notification: {
        title: title.slice(0, 120),
        body: body.slice(0, 220),
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag,
        renotify: true,
        requireInteraction: true,
        vibrate: [200, 100, 200]
      },
      fcmOptions: {
        link: fullLink
      }
    },
    android: {
      priority: 'high',
      ttl: 300 * 1000,
      notification: {
        title: title.slice(0, 120),
        body: body.slice(0, 220),
        tag,
        sound: 'default'
      }
    },
    apns: {
      headers: {
        'apns-priority': '10'
      },
      payload: {
        aps: {
          alert: {
            title: title.slice(0, 120),
            body: body.slice(0, 220)
          },
          sound: 'default'
        }
      }
    }
  };
}

export function shouldDispatchSignalPush(signal, eventType, { bootTimestampMs, dispatchedSet }) {
  if (!signal || !signal.id) return { shouldSend: false, key: '' };
  const ev = String(eventType || 'NEW').toUpperCase();
  const status = String(signal.status || 'RUNNING').toUpperCase();
  const key = `${signal.id}|${ev}|${ev === 'STATUS' ? status : 'ENTRY'}`;

  if (dispatchedSet && dispatchedSet.has(key)) {
    return { shouldSend: false, key };
  }

  // Never blast historical pre-boot signals when the server restarts
  const sigTsMs = Number(signal.timestampMs || (Number(signal.candleTime) ? Number(signal.candleTime) * 1000 : 0));
  if (ev === 'NEW' && Number.isFinite(bootTimestampMs) && bootTimestampMs > 0 && sigTsMs > 0) {
    // Allow signals from the current 5m bar onward (5m grace window before boot)
    if (sigTsMs < bootTimestampMs - 5 * 60 * 1000) {
      return { shouldSend: false, key };
    }
  }

  return { shouldSend: true, key };
}

// =============================================================================
// Runtime State & Firebase Admin Initialization
// =============================================================================

let adminApp = null;
let adminDb = null;
let adminMessaging = null;
let adminAuth = null;
let adminInitAttempted = false;
let adminInitError = null;

// In-memory mirror so device tracking & deduplication also work cleanly locally
const memoryDevices = new Map(); // tokenHash -> deviceRecord
const dispatchedKeysMemory = new Set();
const serverBootTimestampMs = Date.now();
let monitorTimer = null;
let monitorRunning = false;
let monitorBaselineSeeded = false;
const lastKnownSignalStatus = new Map(); // signalId -> status

const MAX_RECENT_SIGNALS = 120;
const recentDispatchedSignals = []; // newest first ring buffer of full payload.data records

function rememberDispatchedKey(key) {
  if (!key) return;
  dispatchedKeysMemory.add(key);
  if (dispatchedKeysMemory.size > MAX_DISPATCH_MEMORY) {
    const first = dispatchedKeysMemory.values().next().value;
    if (first) dispatchedKeysMemory.delete(first);
  }
}

export function recordRecentDispatchedSignal(signal, eventType = 'NEW') {
  if (!signal || typeof signal !== 'object' || !signal.id) return null;
  const built = buildSignalPushPayload(signal, eventType, '');
  const entry = {
    ...built.data,
    resultText: built.data.resultText || built.data.status || String(signal.resultText || signal.status || ''),
    eventType: String(eventType || built.data.eventType || 'NEW').toUpperCase(),
    dispatchedAtMs: Date.now()
  };
  const idx = recentDispatchedSignals.findIndex((item) => item && item.signalId === entry.signalId);
  if (idx >= 0) {
    recentDispatchedSignals.splice(idx, 1);
  }
  recentDispatchedSignals.unshift(entry);
  if (recentDispatchedSignals.length > MAX_RECENT_SIGNALS) {
    recentDispatchedSignals.length = MAX_RECENT_SIGNALS;
  }
  return entry;
}

export function getRecentDispatchedSignals(sinceMs = 0) {
  const cutoff = Number(sinceMs) || 0;
  if (cutoff <= 0) return recentDispatchedSignals.slice();
  return recentDispatchedSignals.filter((item) => Number(item?.dispatchedAtMs || 0) >= cutoff);
}

export async function ensureFirebaseAdminInitialized() {
  if (adminInitAttempted) {
    return {
      ready: Boolean(adminMessaging && adminDb),
      error: adminInitError
    };
  }
  adminInitAttempted = true;

  const serviceAccount = parseServiceAccountFromEnv(process.env);
  if (!serviceAccount) {
    adminInitError = 'FIREBASE_SERVICE_ACCOUNT_JSON environment secret is not configured on the server.';
    return { ready: false, error: adminInitError };
  }

  try {
    const [appMod, fsMod, msgMod, authMod] = await Promise.all([
      import('firebase-admin/app'),
      import('firebase-admin/firestore'),
      import('firebase-admin/messaging'),
      import('firebase-admin/auth')
    ]);
    const existingApps = typeof appMod.getApps === 'function' ? appMod.getApps() : [];
    if (existingApps.length > 0) {
      adminApp = existingApps[0];
    } else {
      adminApp = appMod.initializeApp({
        credential: appMod.cert(serviceAccount),
        projectId: serviceAccount.project_id
      });
    }
    adminDb = fsMod.getFirestore(adminApp);
    adminMessaging = msgMod.getMessaging(adminApp);
    adminAuth = authMod.getAuth(adminApp);
    adminInitError = null;
    console.log(`[PushService] Firebase Admin initialized for project ${serviceAccount.project_id}`);
    return { ready: true, error: null };
  } catch (err) {
    adminInitError = err?.message || 'Firebase Admin initialization failed.';
    console.warn('[PushService] Firebase Admin init error:', adminInitError);
    return { ready: false, error: adminInitError };
  }
}

export function getPublicPushConfig() {
  const vapidKey = String(process.env.FCM_VAPID_PUBLIC_KEY || DEFAULT_VAPID_PUBLIC_KEY).trim();
  const sa = parseServiceAccountFromEnv(process.env);
  return {
    vapidKey,
    projectId: sa?.project_id || DEFAULT_FIREBASE_PROJECT_ID,
    messagingSenderId: DEFAULT_MESSAGING_SENDER_ID,
    serverConfigured: Boolean(sa),
    adminReady: Boolean(adminMessaging && adminDb),
    monitorActive: Boolean(monitorTimer)
  };
}

// =============================================================================
// Server-Side Auth Verification Helper
// =============================================================================

async function verifyCallerIdentity(req) {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const idToken = authHeader.slice(7).trim();
    if (idToken.length >= 20) {
      await ensureFirebaseAdminInitialized();
      if (adminAuth) {
        try {
          const decoded = await adminAuth.verifyIdToken(idToken);
          const email = String(decoded.email || '').trim().toLowerCase();
          return {
            authenticated: true,
            verifiedByFirebase: true,
            uid: decoded.uid || '',
            email,
            isAdmin: SEED_ADMIN_EMAILS.has(email)
          };
        } catch (_) {
          return { authenticated: false, error: 'Invalid or expired Firebase ID token.' };
        }
      }
    }
  }

  // Fallback for signed-in Rahul Finance terminal sessions (e.g. username/password mode
  // or Google session before Admin SDK secret is configured): require explicit same-origin header
  const reqWith = String(req.headers['x-requested-with'] || '').trim();
  const sessionHeader = String(req.headers['x-rf-session'] || '').trim();
  if (reqWith === 'RahulFinanceTerminal' && sessionHeader === 'signed-in') {
    const email = String(req.body?.email || '').trim().toLowerCase();
    return {
      authenticated: true,
      verifiedByFirebase: false,
      uid: String(req.body?.uid || '').trim().slice(0, 128),
      email,
      isAdmin: SEED_ADMIN_EMAILS.has(email)
    };
  }

  return { authenticated: false, error: 'Sign in required to manage push notifications.' };
}

// =============================================================================
// Device Token Persistence (Firestore push_devices + In-Memory Mirror)
// =============================================================================

export async function registerSignedInDevice(record) {
  const nowIso = new Date().toISOString();
  const doc = {
    token: record.token,
    tokenHash: record.tokenHash,
    deviceId: record.deviceId,
    deviceLabel: record.deviceLabel,
    platform: record.platform,
    authMode: record.authMode,
    email: record.email,
    uid: record.uid,
    active: true,
    updatedAt: nowIso,
    lastSeenMs: Date.now()
  };

  memoryDevices.set(record.tokenHash, doc);

  const { ready } = await ensureFirebaseAdminInitialized();
  if (ready && adminDb) {
    try {
      await adminDb.collection(PUSH_DEVICES_COLLECTION).doc(record.tokenHash).set(doc, { merge: true });
    } catch (err) {
      console.warn('[PushService] Failed saving device token to Firestore:', err?.message || err);
    }
  }

  return doc;
}

export async function unregisterSignedInDevice(token) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) return false;
  const tokenHash = hashDeviceToken(cleanToken);
  memoryDevices.delete(tokenHash);

  const { ready } = await ensureFirebaseAdminInitialized();
  if (ready && adminDb) {
    try {
      await adminDb.collection(PUSH_DEVICES_COLLECTION).doc(tokenHash).delete();
    } catch (err) {
      console.warn('[PushService] Failed deleting device token from Firestore:', err?.message || err);
    }
  }
  return true;
}

export async function listActiveSignedInDevices() {
  const byHash = new Map(memoryDevices);
  const { ready } = await ensureFirebaseAdminInitialized();
  if (ready && adminDb) {
    try {
      const snap = await adminDb
        .collection(PUSH_DEVICES_COLLECTION)
        .where('active', '==', true)
        .get();
      snap.forEach((docSnap) => {
        const d = docSnap.data();
        if (d && typeof d.token === 'string' && d.token.length >= 32) {
          byHash.set(docSnap.id, { ...d, tokenHash: docSnap.id });
          memoryDevices.set(docSnap.id, { ...d, tokenHash: docSnap.id });
        }
      });
    } catch (err) {
      console.warn('[PushService] Failed loading devices from Firestore:', err?.message || err);
    }
  }
  return Array.from(byHash.values()).filter((d) => d && d.active !== false && d.token);
}

// =============================================================================
// Multicast Push Dispatch (With Automatic Dead-Token Pruning)
// =============================================================================

export async function sendPushToAllSignedInDevices(payload, { targetToken = null } = {}) {
  const { ready, error } = await ensureFirebaseAdminInitialized();
  const devices = await listActiveSignedInDevices();

  let tokens = [];
  if (targetToken && typeof targetToken === 'string' && targetToken.length >= 32) {
    tokens = [targetToken.trim()];
  } else {
    tokens = Array.from(new Set(devices.map((d) => d.token).filter(Boolean)));
  }

  if (!ready || !adminMessaging) {
    return {
      ok: false,
      serverConfigured: false,
      error: error || 'Firebase Admin service account secret is not configured on the server.',
      totalDevices: tokens.length,
      sentCount: 0,
      failedCount: 0,
      prunedCount: 0
    };
  }

  if (tokens.length === 0) {
    return {
      ok: true,
      serverConfigured: true,
      totalDevices: 0,
      sentCount: 0,
      failedCount: 0,
      prunedCount: 0,
      message: 'No signed-in devices are currently registered for push alerts.'
    };
  }

  let sentCount = 0;
  let failedCount = 0;
  let prunedCount = 0;
  const staleTokens = [];

  // FCM sendEachForMulticast supports up to 500 tokens per batch
  const BATCH_SIZE = 500;
  for (let i = 0; i < tokens.length; i += BATCH_SIZE) {
    const batch = tokens.slice(i, i + BATCH_SIZE);
    try {
      const response = await adminMessaging.sendEachForMulticast({
        tokens: batch,
        notification: {
          title: payload.title,
          body: payload.body
        },
        data: payload.data,
        webpush: payload.webpush,
        android: payload.android,
        apns: payload.apns
      });

      sentCount += response.successCount || 0;
      failedCount += response.failureCount || 0;

      if (Array.isArray(response.responses)) {
        response.responses.forEach((r, idx) => {
          if (!r.success && r.error && isStaleTokenError(r.error.code)) {
            staleTokens.push(batch[idx]);
          }
        });
      }
    } catch (err) {
      console.error('[PushService] FCM multicast batch failed:', err?.message || err);
      failedCount += batch.length;
    }
  }

  if (staleTokens.length > 0) {
    await Promise.allSettled(staleTokens.map((tok) => unregisterSignedInDevice(tok)));
    prunedCount = staleTokens.length;
  }

  return {
    ok: true,
    serverConfigured: true,
    totalDevices: tokens.length,
    sentCount,
    failedCount,
    prunedCount
  };
}

async function isSignalAlreadyDispatchedPersistent(dispatchKey) {
  if (dispatchedKeysMemory.has(dispatchKey)) return true;
  const { ready } = await ensureFirebaseAdminInitialized();
  if (!ready || !adminDb) return false;
  try {
    const docId = hashDeviceToken(dispatchKey);
    const snap = await adminDb.collection(PUSH_DISPATCHED_COLLECTION).doc(docId).get();
    if (snap.exists) {
      rememberDispatchedKey(dispatchKey);
      return true;
    }
  } catch (_) {}
  return false;
}

async function markSignalDispatchedPersistent(dispatchKey, meta = {}) {
  rememberDispatchedKey(dispatchKey);
  const { ready } = await ensureFirebaseAdminInitialized();
  if (!ready || !adminDb) return;
  try {
    const docId = hashDeviceToken(dispatchKey);
    await adminDb.collection(PUSH_DISPATCHED_COLLECTION).doc(docId).set({
      key: dispatchKey,
      dispatchedAt: new Date().toISOString(),
      ...meta
    });
  } catch (_) {}
}

export async function dispatchDeduplicatedSignalPush(signal, eventType = 'NEW', baseUrl = '') {
  const check = shouldDispatchSignalPush(signal, eventType, {
    bootTimestampMs: serverBootTimestampMs,
    dispatchedSet: dispatchedKeysMemory
  });
  if (!check.shouldSend) {
    return { ok: true, skipped: true, reason: 'already_dispatched_or_historical', key: check.key };
  }

  const alreadyPersisted = await isSignalAlreadyDispatchedPersistent(check.key);
  if (alreadyPersisted) {
    return { ok: true, skipped: true, reason: 'already_dispatched_persistent', key: check.key };
  }

  await markSignalDispatchedPersistent(check.key, {
    signalId: String(signal.id || ''),
    scriptName: String(signal.scriptName || signal.symbol || ''),
    eventType: String(eventType || 'NEW')
  });

  recordRecentDispatchedSignal(signal, eventType);
  const payload = buildSignalPushPayload(signal, eventType, baseUrl);
  const result = await sendPushToAllSignedInDevices(payload);
  return { ...result, skipped: false, key: check.key };
}

// =============================================================================
// Autonomous Server-Side 24x7 Market Signal Scanner (Works Even When ALL Apps Closed!)
// =============================================================================

async function invokeLocalHandler(handler, query) {
  return new Promise((resolve) => {
    let statusCode = 200;
    const fakeReq = { method: 'GET', query, headers: {} };
    const fakeRes = {
      headersSent: false,
      setHeader() {},
      status(code) {
        statusCode = code;
        return this;
      },
      json(data) {
        this.headersSent = true;
        resolve({ statusCode, data });
        return this;
      },
      send(data) {
        this.headersSent = true;
        resolve({ statusCode, data });
        return this;
      },
      end() {
        this.headersSent = true;
        resolve({ statusCode, data: null });
      }
    };
    Promise.resolve(handler(fakeReq, fakeRes)).catch(() => resolve({ statusCode: 500, data: null }));
  });
}

async function fetchServer5mCandles(symbol) {
  const res = await invokeLocalHandler(yahooHandler, { symbol, interval: '5m', range: '5d' });
  if (!res || res.statusCode !== 200 || !res.data) return null;
  const json = res.data;
  const yahooMeta = json?.chart?.result?.[0]?.meta || null;
  const out = [];
  if (Array.isArray(json.candles) && json.candles.length >= 25) {
    for (const b of json.candles) {
      const t = Number(b?.time);
      const o = Number(b?.open);
      const h = Number(b?.high);
      const l = Number(b?.low);
      const c = Number(b?.close);
      const v = Number(b?.volume) || 0;
      if (Number.isFinite(t) && Number.isFinite(o) && Number.isFinite(h) && Number.isFinite(l) && Number.isFinite(c) && c > 0) {
        out.push({ time: t, open: o, high: h, low: l, close: c, volume: v });
      }
    }
  } else {
    const result = json?.chart?.result?.[0];
    const ts = result?.timestamp || [];
    const q = result?.indicators?.quote?.[0] || {};
    for (let i = 0; i < ts.length; i++) {
      const o = Number(q.open?.[i]);
      const h = Number(q.high?.[i]);
      const l = Number(q.low?.[i]);
      const c = Number(q.close?.[i]);
      const v = Number(q.volume?.[i]) || 0;
      if (Number.isFinite(o) && Number.isFinite(h) && Number.isFinite(l) && Number.isFinite(c) && c > 0) {
        out.push({ time: Number(ts[i]), open: o, high: h, low: l, close: c, volume: v });
      }
    }
  }
  if (out.length < 30) return null;
  return {
    candles: out.slice(-225),
    expiry: String(json?.expiry || '').trim(),
    yahooMeta
  };
}

async function fetchServerOptionChain(symbol) {
  const res = await invokeLocalHandler(optionChainHandler, { symbol, full: '1' });
  if (res && res.statusCode === 200 && res.data && Array.isArray(res.data.rows)) {
    return res.data;
  }
  return null;
}

async function runAutonomousSignalScanCycle() {
  if (monitorRunning) return;
  monitorRunning = true;
  try {
    const { ready } = await ensureFirebaseAdminInitialized();
    if (!ready) return;

    const devices = await listActiveSignedInDevices();
    if (devices.length === 0) return;

    const nowMs = Date.now();
    const mcxOpen = aioEngine.isSegmentMarketOpen('MCX', nowMs);
    const nseOpen = aioEngine.isSegmentMarketOpen('INDEX', nowMs);
    if (!mcxOpen && !nseOpen) return;

    const discoveredSignals = [];

    if (mcxOpen) {
      for (const item of MONITOR_MCX) {
        const [fetched, ocData] = await Promise.all([
          fetchServer5mCandles(item.yahooSym),
          fetchServerOptionChain(item.code)
        ]);
        if (!fetched) continue;
        const analysis = aioEngine.analyzeMcxIntraday(item.code, fetched.candles, {
          contractName: item.contractName,
          expiry: fetched.expiry,
          optionExpiry: ocData?.expiry || '',
          ocData
        });
        const latestSig = analysis?.signals?.[analysis.signals.length - 1];
        if (latestSig) discoveredSignals.push(latestSig);
      }
    }

    if (nseOpen) {
      for (const item of MONITOR_INDICES) {
        const [fetched, ocData] = await Promise.all([
          fetchServer5mCandles(item.yahooSym),
          fetchServerOptionChain(item.ocSym)
        ]);
        if (!fetched) continue;
        const analysis = aioEngine.analyzeIndexIntradayCePe(item.code, fetched.candles, { ocData });
        const latestSig = analysis?.signals?.[analysis.signals.length - 1];
        if (latestSig) discoveredSignals.push(latestSig);
      }

      for (const item of MONITOR_NSE_STOCKS) {
        const fetched = await fetchServer5mCandles(item.yahooSym);
        if (!fetched) continue;
        const liveMeta = aioEngine.deriveNseStockMetricsFromCandles(item, fetched.candles, fetched.yahooMeta);
        const analysis = aioEngine.analyzeNseStockIntraday(liveMeta, fetched.candles, {});
        const latestSig = analysis?.signals?.[analysis.signals.length - 1];
        if (latestSig) discoveredSignals.push(latestSig);
      }
    }

    const baseUrl = String(process.env.APP_URL || '').trim();

    // First scan after server start establishes baseline silently so restarts never spam old signals
    if (!monitorBaselineSeeded) {
      for (const sig of discoveredSignals) {
        lastKnownSignalStatus.set(sig.id, sig.status);
        rememberDispatchedKey(`${sig.id}|NEW|ENTRY`);
        if (sig.status && sig.status !== 'RUNNING') {
          rememberDispatchedKey(`${sig.id}|STATUS|${sig.status}`);
        }
      }
      monitorBaselineSeeded = true;
      return;
    }

    for (const sig of discoveredSignals) {
      const prevStatus = lastKnownSignalStatus.get(sig.id);
      if (!prevStatus) {
        lastKnownSignalStatus.set(sig.id, sig.status);
        await dispatchDeduplicatedSignalPush(sig, 'NEW', baseUrl);
      } else if (prevStatus !== sig.status && sig.status !== 'RUNNING') {
        lastKnownSignalStatus.set(sig.id, sig.status);
        await dispatchDeduplicatedSignalPush(sig, 'STATUS', baseUrl);
      }
    }
  } catch (err) {
    console.warn('[PushService] Autonomous monitor error:', err?.message || err);
  } finally {
    monitorRunning = false;
  }
}

export function startBackgroundSignalMonitor() {
  if (monitorTimer) return;
  // Delay initial baseline seed briefly (2s) so HTTP startup stays instantaneous
  setTimeout(() => {
    runAutonomousSignalScanCycle().catch(() => {});
  }, 2000);
  monitorTimer = setInterval(() => {
    runAutonomousSignalScanCycle().catch(() => {});
  }, MONITOR_INTERVAL_MS);
  if (typeof monitorTimer.unref === 'function') {
    monitorTimer.unref();
  }
}

// =============================================================================
// Express Route Registration
// =============================================================================

export function mountPushRoutes(app) {
  // 1) Public Push Config (VAPID public key + server readiness + active count)
  app.get('/api/push/config', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    await ensureFirebaseAdminInitialized();
    const cfg = getPublicPushConfig();
    const devices = await listActiveSignedInDevices();
    res.status(200).json({
      ...cfg,
      activeDevices: devices.length
    });
  });

  // 2) Register / Refresh Signed-In Device Token
  app.post('/api/push/register', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const authCheck = await verifyCallerIdentity(req);
    if (!authCheck.authenticated) {
      return res.status(401).json({ ok: false, error: authCheck.error || 'Unauthorized' });
    }

    const parsed = validatePushRegistrationPayload(req.body);
    if (!parsed.valid) {
      return res.status(400).json({ ok: false, error: parsed.error });
    }

    const mergedRecord = {
      ...parsed.record,
      email: authCheck.email || parsed.record.email,
      uid: authCheck.uid || parsed.record.uid
    };

    const saved = await registerSignedInDevice(mergedRecord);
    const devices = await listActiveSignedInDevices();
    const cfg = getPublicPushConfig();
    res.status(200).json({
      ok: true,
      tokenHash: saved.tokenHash,
      activeDevices: devices.length,
      serverConfigured: cfg.serverConfigured
    });
  });

  // 3) Unregister Device Token on Explicit Sign Out
  app.post('/api/push/unregister', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = String(req.body?.token || '').trim();
    if (!token || token.length < 32) {
      return res.status(400).json({ ok: false, error: 'Invalid token.' });
    }
    await unregisterSignedInDevice(token);
    const devices = await listActiveSignedInDevices();
    res.status(200).json({ ok: true, activeDevices: devices.length });
  });

  // 4) Send Real Test Push Notification (To ALL Signed-In Devices or Current Device)
  app.post('/api/push/test', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const authCheck = await verifyCallerIdentity(req);
    if (!authCheck.authenticated) {
      return res.status(401).json({ ok: false, error: authCheck.error || 'Unauthorized' });
    }

    const scope = req.body?.scope === 'self' ? 'self' : 'all';
    const selfToken = scope === 'self' ? String(req.body?.token || '').trim() : null;
    const baseUrl = String(process.env.APP_URL || '').trim();
    const nowTime = aioEngine.getIstParts(Date.now()).timeStr;

    const payload = buildSignalPushPayload(
      {
        id: `test-${Date.now()}`,
        module: 'TERMINAL',
        tabId: 'log',
        symbolCode: 'TEST',
        scriptName: 'Rahul Finance Live Alerts',
        actionLabel: 'TEST ALERT',
        entry: 100,
        tgt1: 120,
        tgt2: 145,
        sl1: 85,
        status: 'RUNNING'
      },
      'NEW',
      baseUrl
    );
    payload.title = 'Rahul Finance — Background Push Active';
    payload.body = `Delivered to all signed-in devices at ${nowTime}. Works even when app is closed.`;
    payload.webpush.notification.title = payload.title;
    payload.webpush.notification.body = payload.body;
    payload.android.notification.title = payload.title;
    payload.android.notification.body = payload.body;
    payload.apns.payload.aps.alert.title = payload.title;
    payload.apns.payload.aps.alert.body = payload.body;
    payload.data.title = payload.title;
    payload.data.body = payload.body;
    payload.data.type = 'RF_TEST_PUSH';

    const result = await sendPushToAllSignedInDevices(payload, { targetToken: selfToken });
    const statusCode = result.serverConfigured ? 200 : 503;
    res.status(statusCode).json(result);
  });

  // 5) Deduplicated Live Signal Relay from Open Terminals -> All Signed-In Devices
  app.post('/api/push/notify-signal', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const authCheck = await verifyCallerIdentity(req);
    if (!authCheck.authenticated) {
      return res.status(401).json({ ok: false, error: authCheck.error || 'Unauthorized' });
    }

    const signal = req.body?.signal;
    const eventType = String(req.body?.eventType || 'NEW').toUpperCase();
    if (!signal || typeof signal !== 'object' || !signal.id) {
      return res.status(400).json({ ok: false, error: 'Missing signal payload or signal.id.' });
    }

    const baseUrl = String(process.env.APP_URL || '').trim();
    const result = await dispatchDeduplicatedSignalPush(signal, eventType, baseUrl);
    res.status(200).json(result);
  });

  // 6) Recent Dispatched Signals Feed (Guarantees AI DIGITAL LIST & Master Signal Log catch up after background/closed pushes)
  app.get('/api/push/recent-signals', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const authCheck = await verifyCallerIdentity(req);
    if (!authCheck.authenticated) {
      return res.status(401).json({ ok: false, error: authCheck.error || 'Unauthorized' });
    }
    const sinceMs = Number(req.query?.since || 0) || 0;
    const signals = getRecentDispatchedSignals(sinceMs);
    res.status(200).json({ ok: true, signals });
  });
}
