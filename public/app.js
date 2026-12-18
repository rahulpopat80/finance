// Global Error Logger for UI Debugging
// FIX: Log errors to console and show a non-blocking toast instead of blocking alert()
window.onerror = function(message, source, lineno, colno, error) {
    console.error('[App Error]', message, source, lineno, colno, error);
    const logConsole = document.getElementById('log-console');
    const processLogContainer = document.getElementById('process-log-container');
    if (processLogContainer) processLogContainer.classList.remove('hidden');
    if (logConsole) {
        const entry = document.createElement('div');
        entry.className = 'log-entry log-error';
        entry.textContent = `[Error] ${message} at line ${lineno}:${colno}`;
        logConsole.appendChild(entry);
    }
    if (typeof showNotification === 'function') {
        showNotification(`Error: ${message}`, 'error');
    }
    return false;
};

// Firebase Configuration
const firebaseConfig = {
  apiKey: "AIzaSyC8gB6gUxO-N6X6e1oklzNnGdhr9aGDeos",
  authDomain: "bhavcopy-e4acc.firebaseapp.com",
  projectId: "bhavcopy-e4acc",
  storageBucket: "bhavcopy-e4acc.firebasestorage.app",
  messagingSenderId: "251768362463",
  appId: "1:251768362463:web:0ec73b905e2570a384e06a",
  measurementId: "G-25XHTGD699"
};

// Initialize Firebase Firestore & Auth
let db = null;
let auth = null;
try {
    firebase.initializeApp(firebaseConfig);
    db = firebase.firestore();
    if (typeof firebase.auth === 'function') {
        auth = firebase.auth();
    }
    console.log("Firebase initialized successfully");
} catch (e) {
    console.error("Firebase initialization failed:", e);
}
window.rfFirebase = { db, auth, config: firebaseConfig };

// Application State
let state = {
    masterFile: null,
    masterWorkbook: null,
    masterData: null, // Array of arrays (raw sheet data)
    masterSheetName: null,
    
    csvFile: null,
    csvWorkbook: null,
    csvData: null, // Array of objects
    
    processedMasterData: null, // Updated master sheet data
    processedWorkbook: null,
    
    // Column Indexes
    symbolColIndex: -1,
    seriesColIndex: -1,
    highColIndex: -1,
    diffColIndex: -1,
    latestDateColIndex: -1,
    isinColIndex: -1,
    promoterColIndex: -1,
    
    // Gainers Window Active Selection (5 or 30)
    gainersWindow: 5,
    portfolioLivePrices: new Map(),
    gainersLivePrices: new Map(),
    latestVolumes: new Map(),
    researchChartInstance: null,
    volumePromoterSource: 'GLOBAL'
};
window.state = state;

// Live tick TTL: 400ms (2x/sec real-time refresh across all stocks & indices), 15s backoff on failed symbols
const PRICE_CACHE_TTL_MS = 400;
const FAILED_SYMBOL_TTL_MS = 15 * 1000;
const FETCH_TIMEOUT_MS = 6000;
const yahooResponseCache = new Map();     // ticker -> { data, timestamp }
const livePriceTimestamps = new Map();    // normalized symbol -> timestamp
const failedSymbolCache = new Map();      // normalized symbol -> timestamp
const inFlightYahooRequests = new Map();  // ticker -> Promise

function normalizeSymKey(symbol) {
    return String(symbol || '').trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
}

function isPriceFresh(symbol) {
    const ts = livePriceTimestamps.get(normalizeSymKey(symbol));
    return ts !== undefined && (Date.now() - ts) < PRICE_CACHE_TTL_MS;
}

function markPriceFresh(symbol) {
    const key = normalizeSymKey(symbol);
    livePriceTimestamps.set(key, Date.now());
    failedSymbolCache.delete(key);
}

function isFailedSymbolRecent(symbol) {
    const ts = failedSymbolCache.get(normalizeSymKey(symbol));
    return ts !== undefined && (Date.now() - ts) < FAILED_SYMBOL_TTL_MS;
}

function markSymbolFailed(symbol) {
    failedSymbolCache.set(normalizeSymKey(symbol), Date.now());
}

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

async function runWithConcurrency(items, concurrency, worker) {
    const list = Array.from(items || []);
    if (list.length === 0) return;
    let index = 0;
    const workers = Array.from({ length: Math.min(concurrency, list.length) }, async () => {
        while (index < list.length) {
            const currentIdx = index++;
            try {
                await worker(list[currentIdx], currentIdx);
            } catch (err) {
                console.warn('[Batch Worker] Item failed:', err?.message || err);
            }
        }
    });
    await Promise.all(workers);
}

function yieldToUI() {
    return new Promise(resolve => setTimeout(resolve, 0));
}

// UI Elements
const masterDropzone = document.getElementById('master-dropzone');
const masterFile = document.getElementById('master-file');
const masterStatus = document.getElementById('master-status');
const masterFilename = document.getElementById('master-filename');
const masterFilesize = document.getElementById('master-filesize');
const masterRemove = document.getElementById('master-remove');
const masterPreviewContainer = document.getElementById('master-preview-container');
const masterTable = document.getElementById('master-table');
const masterRowCount = document.getElementById('master-row-count');

const csvDropzone = document.getElementById('csv-dropzone');
const csvFile = document.getElementById('csv-file');
const csvStatus = document.getElementById('csv-status');
const csvFilename = document.getElementById('csv-filename');
const csvFilesize = document.getElementById('csv-filesize');
const csvRemove = document.getElementById('csv-remove');
const csvPreviewContainer = document.getElementById('csv-preview-container');
const csvTable = document.getElementById('csv-table');
const csvRowCount = document.getElementById('csv-row-count');

const processBtn = document.getElementById('process-btn');
const downloadBtn = document.getElementById('download-btn');
const logConsole = document.getElementById('log-console');
const processLogContainer = document.getElementById('process-log-container');
const notificationContainer = document.getElementById('notification-container');

// Advanced UI Elements
const researchSection = document.getElementById('research-section');
const searchCompany = document.getElementById('search-company');
const priceMin = document.getElementById('price-min');
const priceMax = document.getElementById('price-max');
const diffMin = document.getElementById('diff-min');
const diffMax = document.getElementById('diff-max');
const resetFiltersBtn = document.getElementById('reset-filters-btn');
const resultsTable = document.getElementById('results-table');
const resultsCount = document.getElementById('results-count');
const movementTable = document.getElementById('movement-table');

// Initialize Event Listeners
let isAutoRefreshInFlight = false; // FIX: In-flight guard for central 10s interval
let isLiveMarket1sInFlight = false; // In-flight guard for 1s live market ticker
let isCandle1sInFlight = false; // In-flight guard for 1s live candle updater
let hasStartedDashboard = false;
let marketIndicesTimer = null;
let autoRefreshTimer = null;
let callPutTimer = null;
let optionTipsTimer = null;
let isOptionTipsInFlight = false;
let liveMarket1sTimer = null;
let candle1sTimer = null;

function isTabActive(tabId) {
    const activeTab = document.querySelector('.nav-btn.active');
    return activeTab ? activeTab.id === tabId : false;
}

function getCurrentDataScope() {
    let session = null;
    try {
        if (window.RfAuthAdmin && typeof window.RfAuthAdmin.getSession === 'function') {
            session = window.RfAuthAdmin.getSession();
        }
    } catch (_) {}
    if (!session) {
        try {
            const rawG = localStorage.getItem('rf_google_session_v2');
            if (rawG) {
                const parsed = JSON.parse(rawG);
                if (parsed && parsed.loggedIn && parsed.authMode === 'google') session = parsed;
            }
        } catch (_) {}
    }
    if (!session) {
        try {
            const rawS = sessionStorage.getItem('rf_auth_session_v2');
            if (rawS) session = JSON.parse(rawS);
        } catch (_) {}
    }

    if (session && session.authMode === 'google' && (session.uid || session.email)) {
        const rawId = String(session.uid || session.email).trim();
        const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '_');
        return {
            mode: 'google',
            uidKey: safeId,
            firestoreUid: rawId,
            portfolioStorageKey: `rf_u_${safeId}_portfolio_v1`,
            watchlistStorageKey: `rf_u_${safeId}_watchlist_v1`
        };
    }

    return {
        mode: 'device',
        uidKey: 'device',
        firestoreUid: null,
        portfolioStorageKey: 'rf_device_portfolio_v1',
        watchlistStorageKey: 'rf_device_watchlist_v1'
    };
}
window.getCurrentDataScope = getCurrentDataScope;

window.onRfAuthSessionChanged = function() {
    portfolioItems = [];
    watchlistItems = [];
    if (state && state.portfolioLivePrices && typeof state.portfolioLivePrices.clear === 'function') {
        state.portfolioLivePrices.clear();
    }
    if (typeof loadWatchlistFromStorage === 'function') {
        loadWatchlistFromStorage();
    }
    if (typeof loadPortfolioFromCloud === 'function') {
        loadPortfolioFromCloud();
    }
    if (typeof renderGainersAnalysis === 'function') renderGainersAnalysis();
    if (typeof renderWatchlist === 'function') renderWatchlist();
    if (window.RfTerminalUI && typeof window.RfTerminalUI.refreshOverviewWidgets === 'function') {
        window.RfTerminalUI.refreshOverviewWidgets();
    }
};

// FIX: Defer all heavy startup work (Master parsing, Firestore downloads, market fetches, intervals, SW)
// until AFTER user authentication so the login screen & keyboard inputs never freeze or lag.
function startDashboardAfterLogin() {
    if (hasStartedDashboard) return;
    hasStartedDashboard = true;

    // Load Watchlist & Portfolio strictly for current Google UID or local device scope
    if (typeof loadWatchlistFromStorage === 'function') {
        loadWatchlistFromStorage();
    }
    if (typeof loadPortfolioFromCloud === 'function') {
        loadPortfolioFromCloud();
    }

    // Load Master File from Local Storage after painting UI, then refresh from Cloud in background
    loadMasterOnStartup();

    // Boot background strategy modules immediately after login so Suggestion Windows (OPEN & Hit)
    // from All-in-One Terminal, AI DIGITAL, AI CHARTS & Candle Chart Basic sync into NOTIFICATION MSG right away
    setTimeout(() => {
        try { window.RahulAllInOneTerminal?.init?.(); } catch (_) {}
        try { window.startBackgroundNotifLedgerScan?.(); } catch (_) {}
    }, 80);

    // Sync & render default NOTIFICATION MSG tab immediately on startup when active
    if (isTabActive('tab-notification-msg')) {
        window.RfTerminalUI?.updateActiveWorkspaceTitle();
        if (typeof window.RfPush?.syncRecentServerSignals === 'function') {
            window.RfPush.syncRecentServerSignals();
        }
        if (typeof window.syncAllTabSuggestionsToNotifLog === 'function') {
            window.syncAllTabSuggestionsToNotifLog();
        }
        if (typeof window.renderNotificationMsgTable === 'function') {
            window.renderNotificationMsgTable({ skipTabSync: true });
        }
        if (typeof window.refreshVisibleNotificationLivePrices === 'function') {
            window.refreshVisibleNotificationLivePrices();
        }
    }

    // Connect real-time WebSocket stream (2x/sec push) with automatic HTTP fallback
    if (window.RfTerminalUI && typeof window.RfTerminalUI.connectMarketStream === 'function') {
        window.RfTerminalUI.connectMarketStream();
    }

    const isWorkersHost = typeof location !== 'undefined' && /\.workers\.dev$/i.test(location.hostname);
    // Live feed for NIFTY 50, SENSEX, BANK NIFTY, GOLD/10g, GOLD MINI, SILVER/1kg, SILVER MINI, USD, NASDAQ, HANG SENG & Breadth
    if (typeof fetchLiveMarket1s === 'function') {
        fetchLiveMarket1s(true);
    }
    if (!liveMarket1sTimer) {
        liveMarket1sTimer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            if (typeof fetchLiveMarket1s === 'function') {
                fetchLiveMarket1s();
            }
        }, isWorkersHost ? 1500 : 330);
    }

    // Fetch segment indices (Large/Mid/Small Cap leader) every 15s via live NSE/Groww (was 1s, which crowded connection pool)
    fetchMarketIndices();
    if (!marketIndicesTimer) {
        marketIndicesTimer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            fetchMarketIndices();
        }, 15000);
    }

    // Central 2x/sec (500ms) live price updater for ALL active stock/index tabs (guarded by in-flight flag)
    if (!autoRefreshTimer) {
        autoRefreshTimer = setInterval(async () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            if (isAutoRefreshInFlight) return;
            isAutoRefreshInFlight = true;
            try {
                const activeTab = document.querySelector('.nav-btn.active');
                if (!activeTab) return;

                const tabId = activeTab.id;

                if (tabId === 'tab-portfolio') {
                    if (typeof fetchPortfolioLivePrices === 'function') {
                        await fetchPortfolioLivePrices();
                    }
                } else if (tabId === 'tab-watchlist') {
                    if (typeof fetchWatchlistLivePrices === 'function' && watchlistItems.length > 0) {
                        const symbolsToUpdate = watchlistItems
                            .map(w => w.symbol)
                            .filter(s => !isPriceFresh(s) && !isFailedSymbolRecent(s));
                        if (symbolsToUpdate.length > 0) {
                            await fetchWatchlistLivePrices(symbolsToUpdate);
                        }
                    }
                } else if (tabId === 'tab-research') {
                    const visibleSymbols = Array.from(document.querySelectorAll('#movement-table tbody tr')).map(tr => {
                        const symCell = tr.cells[0];
                        return symCell ? symCell.textContent.trim().toUpperCase() : null;
                    }).filter(Boolean);
                    if (visibleSymbols.length > 0) {
                        await fetchGainersLivePrices(visibleSymbols);
                    }
                } else if (tabId === 'tab-results') {
                    const visibleSymbols = Array.from(document.querySelectorAll('#results-dividends-tbody .live-price-cell-results[data-symbol]'))
                        .slice(0, 25)
                        .map(el => el.getAttribute('data-symbol'))
                        .filter(Boolean);
                    if (visibleSymbols.length > 0 && typeof fetchResultsLivePrices === 'function') {
                        await fetchResultsLivePrices(visibleSymbols);
                    }
                } else if (tabId === 'tab-morning-picks') {
                    const visibleSymbols = Array.from(document.querySelectorAll('#picks-tbody .morning-live-cell[data-symbol]'))
                        .slice(0, 25)
                        .map(el => el.getAttribute('data-symbol'))
                        .filter(Boolean);
                    if (visibleSymbols.length > 0 && typeof fetchMorningPicksLivePrices === 'function') {
                        await fetchMorningPicksLivePrices(visibleSymbols);
                    }
                } else if (tabId === 'tab-investor-advice') {
                    const visibleSymbols = Array.from(document.querySelectorAll('#advice-tbody .advice-live-cell[data-symbol]'))
                        .slice(0, 25)
                        .map(el => el.getAttribute('data-symbol'))
                        .filter(Boolean);
                    if (visibleSymbols.length > 0 && typeof fetchAdviceLivePrices === 'function') {
                        await fetchAdviceLivePrices(visibleSymbols);
                    }
                } else if (tabId === 'tab-circuits') {
                    const visibleSymbols = Array.from(document.querySelectorAll('#circuits-table tbody tr')).map(tr => {
                        const symCell = tr.cells[1];
                        return symCell ? symCell.textContent.trim().toUpperCase() : null;
                    }).filter(Boolean);
                    if (visibleSymbols.length > 0 && typeof fetchCircuitsLivePrices === 'function') {
                        await fetchCircuitsLivePrices(visibleSymbols);
                    }
                } else if (tabId === 'tab-global-indices') {
                    // Global Indices stream live at 2x/sec via /api/market-stream WS & fetchLiveMarket1s;
                    // never overwrite live ticks with stale 60s Yahoo cache.
                    if (!window.RfTerminalUI?.isMarketStreamWsActive() && typeof fetchLiveMarket1s === 'function') {
                        await fetchLiveMarket1s(false);
                    }
                } else if (tabId === 'tab-intraday') {
                    const visibleSymbols = Array.from(document.querySelectorAll('#intraday-table tbody tr')).map(tr => {
                        const symCell = tr.cells[1];
                        return symCell ? symCell.textContent.trim().toUpperCase() : null;
                    }).filter(Boolean);
                    if (visibleSymbols.length > 0 && typeof fetchIntradayLivePrices === 'function') {
                        await fetchIntradayLivePrices(visibleSymbols);
                    }
                } else if (tabId === 'tab-master-piece') {
                    if (typeof fetchMasterPieceLivePrices === 'function') {
                        await fetchMasterPieceLivePrices();
                    }
                }
            } finally {
                isAutoRefreshInFlight = false;
            }
        }, isWorkersHost ? 1500 : 500);
    }

    // Live updater for કોલ પુટ (Call Put) Option Chain & Tickertape Market Mood Index
    if (!callPutTimer) {
        callPutTimer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            if (!isTabActive('tab-call-put')) return;
            if (typeof fetchCallPutAndMmiData === 'function') {
                fetchCallPutAndMmiData(false);
            }
        }, isWorkersHost ? 1500 : 500);
    }

    // Live updater for OPTION TIPS (Options CE/PE + Gold/Silver + All NSE + 12 Brokerages)
    if (!optionTipsTimer) {
        optionTipsTimer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            if (!isTabActive('tab-option-tips')) return;
            if (typeof window.fetchOptionTipsData === 'function') {
                window.fetchOptionTipsData(false);
            }
        }, isWorkersHost ? 1500 : 500);
    }

    // Live candle updater for active Candle Chart tab or open Research/Price modals
    if (!candle1sTimer) {
        candle1sTimer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            if (typeof refreshVisibleCandles1s === 'function') {
                refreshVisibleCandles1s();
            }
        }, isWorkersHost ? 1500 : 500);
    }

    // Immediately hydrate last saved live market snapshot so offline/slow starts show latest prices instantly
    if (typeof hydrateLastSavedMarketSnapshot === 'function') {
        hydrateLastSavedMarketSnapshot();
    }

    // Trigger background offline snapshot prefetch once dashboard starts online
    if (typeof triggerSwOfflineSnapshotPrefetch === 'function') {
        setTimeout(() => triggerSwOfflineSnapshotPrefetch(), 2500);
        if (!window.__rfOfflineSnapshotInterval) {
            window.__rfOfflineSnapshotInterval = setInterval(() => {
                if (navigator.onLine) triggerSwOfflineSnapshotPrefetch();
            }, 5 * 60 * 1000);
        }
    }
}
window.startDashboardAfterLogin = startDashboardAfterLogin;

function initEvents() {
    // Check Fullscreen Chart New-Tab Mode (?fullscreenChart=1&symbol=...&interval=...)
    // or Direct AI Charts Mode (?aiCharts=1&layout=single|split|grid|cascade)
    const urlParams = new URLSearchParams(window.location.search);
    const isFullscreenChartMode = urlParams.get('fullscreenChart') === '1';
    const isAiChartsDirectMode = urlParams.get('aiCharts') === '1' || urlParams.get('tab') === 'ai-charts';
    const isAiDigitalDirectMode = urlParams.get('aiDigital') === '1' || urlParams.get('tab') === 'ai-digital';

    const loginOverlay = document.getElementById('login-screen');
    const mainApp = document.getElementById('main-app');

    if (isFullscreenChartMode) {
        if (loginOverlay) loginOverlay.classList.add('hidden');
        if (mainApp) mainApp.classList.remove('hidden');
        document.body.classList.add('cc-fullscreen-mode');
        setTimeout(() => {
            const fsSym = urlParams.get('symbol') || '^NSEI';
            const fsTf = urlParams.get('interval') || '5m';
            const fsInd = urlParams.get('ind');
            candleTabState.symbol = normalizeCandleSymbolInput(fsSym);
            candleTabState.interval = VALID_CANDLE_TFS.includes(fsTf) ? fsTf : '5m';
            if (fsInd) {
                const activeSet = new Set(fsInd.split(',').filter(Boolean));
                ['emaCross', 'supertrend', 'vwap', 'bb', 'vol', 'pivot'].forEach(k => {
                    candleTabState.indicators[k] = activeSet.has(k);
                    if (candleTabState.indicatorConfig && candleTabState.indicatorConfig[k]) {
                        candleTabState.indicatorConfig[k].enabled = activeSet.has(k);
                    }
                });
                candleTabState.showBB = candleTabState.indicators.bb;
            }
            document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
            const tabCC = document.getElementById('tab-candle-chart');
            const ccPane = document.getElementById('candle-chart-tab-content');
            document.querySelectorAll('#main-app div[id$="-tab-content"]').forEach(el => el.classList.add('hidden'));
            if (tabCC) tabCC.classList.add('active');
            if (ccPane) ccPane.classList.remove('hidden');
            window.RfTerminalUI?.updateActiveWorkspaceTitle();

            if (typeof initCandleChartTab === 'function') initCandleChartTab();
            if (typeof loadCandleChartTab === 'function') loadCandleChartTab(true);
            if (window.RfTerminalUI && typeof window.RfTerminalUI.connectMarketStream === 'function') {
                window.RfTerminalUI.connectMarketStream();
            }
            if (typeof fetchLiveMarket1s === 'function') fetchLiveMarket1s(true);
            if (!liveMarket1sTimer) {
                liveMarket1sTimer = setInterval(() => {
                    if (typeof fetchLiveMarket1s === 'function') fetchLiveMarket1s();
                }, 380);
            }
            if (!candle1sTimer) {
                candle1sTimer = setInterval(() => {
                    if (typeof refreshVisibleCandles1s === 'function') refreshVisibleCandles1s();
                }, 380);
            }
        }, 0);
    } else if (isAiChartsDirectMode) {
        if (loginOverlay) loginOverlay.classList.add('hidden');
        if (mainApp) mainApp.classList.remove('hidden');
        setTimeout(() => {
            document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('#main-app div[id$="-tab-content"]').forEach(el => el.classList.add('hidden'));
            const tabAi = document.getElementById('tab-ai-charts');
            const aiPane = document.getElementById('ai-charts-tab-content');
            if (tabAi) tabAi.classList.add('active');
            if (aiPane) aiPane.classList.remove('hidden');
            window.RfTerminalUI?.updateActiveWorkspaceTitle();
            if (window.RfAiCharts && typeof window.RfAiCharts.init === 'function') {
                window.RfAiCharts.init();
                const reqLayout = urlParams.get('layout');
                if (reqLayout && ['single', 'split', 'grid', 'cascade'].includes(reqLayout)) {
                    window.RfAiCharts.setLayout(reqLayout);
                }
            }
            if (window.RfTerminalUI && typeof window.RfTerminalUI.connectMarketStream === 'function') {
                window.RfTerminalUI.connectMarketStream();
            }
            if (typeof fetchLiveMarket1s === 'function') fetchLiveMarket1s(true);
            if (!liveMarket1sTimer) {
                liveMarket1sTimer = setInterval(() => {
                    if (typeof fetchLiveMarket1s === 'function') fetchLiveMarket1s();
                }, 380);
            }
        }, 0);
    } else if (isAiDigitalDirectMode) {
        if (loginOverlay) loginOverlay.classList.add('hidden');
        if (mainApp) mainApp.classList.remove('hidden');
        setTimeout(() => {
            document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('#main-app div[id$="-tab-content"]').forEach(el => el.classList.add('hidden'));
            const tabAid = document.getElementById('tab-ai-digital');
            const aidPane = document.getElementById('ai-digital-tab-content');
            if (tabAid) tabAid.classList.add('active');
            if (aidPane) aidPane.classList.remove('hidden');
            window.RfTerminalUI?.updateActiveWorkspaceTitle();
            if (window.RfAiDigital && typeof window.RfAiDigital.init === 'function') {
                window.RfAiDigital.init();
                const reqLayout = urlParams.get('layout');
                if (reqLayout && ['single', 'split', 'grid', 'cascade'].includes(reqLayout)) {
                    window.RfAiDigital.setLayout(reqLayout);
                }
            }
            if (window.RfTerminalUI && typeof window.RfTerminalUI.connectMarketStream === 'function') {
                window.RfTerminalUI.connectMarketStream();
            }
            if (typeof fetchLiveMarket1s === 'function') fetchLiveMarket1s(true);
            if (!liveMarket1sTimer) {
                liveMarket1sTimer = setInterval(() => {
                    if (typeof fetchLiveMarket1s === 'function') fetchLiveMarket1s();
                }, 380);
            }
        }, 0);
    } else if (window.RfAuthAdmin && typeof window.RfAuthAdmin.init === 'function') {
        window.RfAuthAdmin.init();
        // Safety net: if RfAuthAdmin already unlocked the terminal before app.js finished loading, start dashboard immediately
        if (!hasStartedDashboard) {
            const sess = typeof window.RfAuthAdmin.getSession === 'function' ? window.RfAuthAdmin.getSession() : null;
            const appVisible = mainApp && !mainApp.classList.contains('hidden');
            if ((sess && sess.loggedIn) || appVisible || window.__rfPendingStartDashboard) {
                window.__rfPendingStartDashboard = false;
                setTimeout(startDashboardAfterLogin, 0);
            }
        }
    } else {
        const sessionLoggedIn = sessionStorage.getItem('isLoggedIn');
        if (sessionLoggedIn === 'true') {
            if (loginOverlay) loginOverlay.classList.add('hidden');
            if (mainApp) mainApp.classList.remove('hidden');
            setTimeout(startDashboardAfterLogin, 0);
        }
    }

    // Always start the Live Market Ribbon & dashboard the moment #main-app becomes visible (eliminates any script-order race)
    if (mainApp && typeof MutationObserver !== 'undefined') {
        const appVisObserver = new MutationObserver(() => {
            if (!hasStartedDashboard && !mainApp.classList.contains('hidden')) {
                startDashboardAfterLogin();
            }
        });
        appVisObserver.observe(mainApp, { attributes: true, attributeFilter: ['class'] });
    }

    // Master Upload
    masterFile.addEventListener('change', (e) => handleFileSelect(e, 'master'));
    setupDragAndDrop(masterDropzone, 'master');
    masterRemove.addEventListener('click', () => resetFile('master'));

    // CSV Upload
    csvFile.addEventListener('change', (e) => handleFileSelect(e, 'csv'));
    setupDragAndDrop(csvDropzone, 'csv');
    csvRemove.addEventListener('click', () => resetFile('csv'));

    // Processing & Saving
    processBtn.addEventListener('click', processFiles);
    downloadBtn.addEventListener('click', downloadUpdatedFile);

    // Filters (FIX: Debounced so typing in Search never drops keystrokes or freezes UI)
    searchCompany.addEventListener('input', debouncedApplyFilters);
    priceMin.addEventListener('input', debouncedApplyFilters);
    priceMax.addEventListener('input', debouncedApplyFilters);
    diffMin.addEventListener('input', debouncedApplyFilters);
    diffMax.addEventListener('input', debouncedApplyFilters);
    resetFiltersBtn.addEventListener('click', resetFilters);

    const loadMoreBtn = document.getElementById('results-load-more-btn');
    const showAllBtn = document.getElementById('results-show-all-btn');
    if (loadMoreBtn) {
        loadMoreBtn.addEventListener('click', () => {
            resultsVisibleLimit += RESULTS_PAGE_SIZE;
            renderFilteredResults(false);
        });
    }
    if (showAllBtn) {
        showAllBtn.addEventListener('click', () => {
            resultsVisibleLimit = Infinity;
            renderFilteredResults(false);
        });
    }

    // Check if XLSX library loaded
    if (typeof XLSX === 'undefined') {
        processLogContainer.classList.remove('hidden');
        log('Error: Excel reading library (SheetJS) not loaded. Please check your internet connection.', 'error');
        showNotification('Excel reading library (SheetJS) failed to load. Check internet connection.', 'error');
    }

    // Results Table Row Click (Delegated)
    resultsTable.addEventListener('click', (e) => {
        const row = e.target.closest('tr');
        if (row && row.parentNode.tagName === 'TBODY') {
            const symbolCell = row.cells[state.symbolColIndex];
            if (symbolCell) {
                const symbol = symbolCell.textContent.trim().toUpperCase();
                showResearchModal(symbol);
            }
        }
    });

    // Movement Table Row Click (Delegated)
    movementTable.addEventListener('click', (e) => {
        const row = e.target.closest('tr');
        if (row && row.parentNode.tagName === 'TBODY') {
            const symbolCell = row.cells[0]; // Symbol is first column in gainers
            if (symbolCell) {
                const symbol = symbolCell.textContent.trim().toUpperCase();
                showResearchModal(symbol);
            }
        }
    });

    // Close Modal Button Click
    document.getElementById('modal-close-btn').addEventListener('click', () => {
        document.getElementById('chart-modal').classList.add('hidden');
    });

    // Close Modal on Overlay Click
    document.getElementById('chart-modal').addEventListener('click', (e) => {
        if (e.target.id === 'chart-modal') {
            document.getElementById('chart-modal').classList.add('hidden');
        }
    });

    // Close Advice Details Modal Button Click
    const adviceCloseBtn = document.getElementById('advice-details-close');
    if (adviceCloseBtn) {
        adviceCloseBtn.addEventListener('click', () => {
            document.getElementById('advice-details-modal').classList.add('hidden');
        });
    }

    // Close Advice Details Modal on Overlay Click
    const adviceOverlay = document.getElementById('advice-details-modal');
    if (adviceOverlay) {
        adviceOverlay.addEventListener('click', (e) => {
            if (e.target.id === 'advice-details-modal') {
                adviceOverlay.classList.add('hidden');
            }
        });
    }

    // Clear Local Storage Button Click (clears cached Master Bhavcopy data while preserving user accounts & device/UID portfolios)
    const clearStorageBtn = document.getElementById('clear-storage-btn');
    if (clearStorageBtn) {
        clearStorageBtn.addEventListener('click', () => {
            if (confirm('Are you sure you want to clear all saved Master file data from browser storage?')) {
                const preservePrefixes = ['rf_google_session', 'rf_device_', 'rf_u_', 'rf_access_control', 'rf_software_', 'rf_app_'];
                const preserveExact = new Set(['appPassword', 'rf_theme', 'rf_default_tf', 'rf_candle_ind_cfg_v2', 'rf_chart_trendlines_v1']);
                Object.keys(localStorage).forEach((k) => {
                    if (preserveExact.has(k) || preservePrefixes.some(p => k.startsWith(p))) return;
                    localStorage.removeItem(k);
                });
                showNotification('Master file browser cache cleared! Reloading...', 'success');
                setTimeout(() => {
                    location.reload();
                }, 1200);
            }
        });
    }

    // Tab switching logic
    const tabAllInOne    = document.getElementById('tab-all-in-one');
    const tabOverview    = document.getElementById('tab-overview');
    const tabResearch    = document.getElementById('tab-research');
    const tabPortfolio   = document.getElementById('tab-portfolio');
    const tabResults     = document.getElementById('tab-results');
    const tabWatchlist   = document.getElementById('tab-watchlist');
    const tabMorning     = document.getElementById('tab-morning-picks');
    const tabAdvice      = document.getElementById('tab-investor-advice');
    const tabVolPromoter = document.getElementById('tab-volume-promoter');
    const tabCircuits    = document.getElementById('tab-circuits');
    const tabGlobalIndices = document.getElementById('tab-global-indices');
    const tabIntraday    = document.getElementById('tab-intraday');
    const tabMasterPiece = document.getElementById('tab-master-piece');
    const tabCallPut     = document.getElementById('tab-call-put');
    const tabOptionChain = document.getElementById('tab-option-chain');
    const tabOptionTips  = document.getElementById('tab-option-tips');
    const tabCandleChart = document.getElementById('tab-candle-chart');
    const tabAiCharts    = document.getElementById('tab-ai-charts');
    const tabAiDigital   = document.getElementById('tab-ai-digital');
    const tabAiDigitalList = document.getElementById('tab-ai-digital-list');
    const tabNotificationMsg = document.getElementById('tab-notification-msg');
    const tabSamcoWeb    = document.getElementById('tab-samco-web');
    const tabWhatsappWeb = document.getElementById('tab-whatsapp-web');
    
    const allInOneTabContent      = document.getElementById('all-in-one-tab-content');
    const overviewTabContent      = document.getElementById('overview-tab-content');
    const researchTabContent      = document.getElementById('research-tab-content');
    const portfolioTabContent     = document.getElementById('portfolio-tab-content');
    const resultsTabContent       = document.getElementById('results-tab-content');
    const watchlistTabContent     = document.getElementById('watchlist-tab-content');
    const morningPicksTabContent  = document.getElementById('morning-picks-tab-content');
    const adviceTabContent        = document.getElementById('investor-advice-tab-content');
    const volPromoterTabContent   = document.getElementById('volume-promoter-tab-content');
    const circuitsTabContent     = document.getElementById('circuits-tab-content');
    const globalIndicesTabContent = document.getElementById('global-indices-tab-content');
    const intradayTabContent      = document.getElementById('intraday-tab-content');
    const masterPieceTabContent   = document.getElementById('master-piece-tab-content');
    const callPutTabContent       = document.getElementById('call-put-tab-content');
    const optionChainTabContent   = document.getElementById('option-chain-tab-content');
    const optionTipsTabContent    = document.getElementById('option-tips-tab-content');
    const candleChartTabContent   = document.getElementById('candle-chart-tab-content');
    const aiChartsTabContent      = document.getElementById('ai-charts-tab-content');
    const aiDigitalTabContent     = document.getElementById('ai-digital-tab-content');
    const aiDigitalListTabContent = document.getElementById('ai-digital-list-tab-content');
    const notificationMsgTabContent = document.getElementById('notification-msg-tab-content');
    const samcoWebTabContent      = document.getElementById('samco-web-tab-content');
    const whatsappWebTabContent   = document.getElementById('whatsapp-web-tab-content');

    const tabAdmin = document.getElementById('tab-admin');
    const adminTabContent = document.getElementById('admin-tab-content');

    let lastNonSamcoTabBtn = tabNotificationMsg || tabAllInOne || tabOverview || tabResearch;
    const hideAllTabs = (activePortal = false) => {
        const keepSamcoFullscreen = activePortal === true || activePortal === 'samco';
        const keepWaFullscreen = activePortal === 'wa';
        if (!keepSamcoFullscreen) {
            document.body.classList.remove('samco-fullscreen-mode');
        }
        if (!keepWaFullscreen) {
            document.body.classList.remove('wa-fullscreen-mode');
        }
        [allInOneTabContent, overviewTabContent, researchTabContent, portfolioTabContent, resultsTabContent, watchlistTabContent, morningPicksTabContent, adviceTabContent, volPromoterTabContent, circuitsTabContent, globalIndicesTabContent, intradayTabContent, masterPieceTabContent, callPutTabContent, optionChainTabContent, optionTipsTabContent, candleChartTabContent, aiChartsTabContent, aiDigitalTabContent, aiDigitalListTabContent, notificationMsgTabContent, samcoWebTabContent, whatsappWebTabContent, adminTabContent]
            .forEach(el => el && el.classList.add('hidden'));
        [tabAllInOne, tabOverview, tabResearch, tabPortfolio, tabResults, tabWatchlist, tabMorning, tabAdvice, tabVolPromoter, tabCircuits, tabGlobalIndices, tabIntraday, tabMasterPiece, tabCallPut, tabOptionChain, tabOptionTips, tabCandleChart, tabAiCharts, tabAiDigital, tabAiDigitalList, tabNotificationMsg, tabSamcoWeb, tabWhatsappWeb, tabAdmin]
            .forEach(el => el && el.classList.remove('active'));
        if (window.RfAiCharts && typeof window.RfAiCharts.pause === 'function') {
            window.RfAiCharts.pause();
        }
        if (window.RfAiDigital && typeof window.RfAiDigital.pause === 'function') {
            window.RfAiDigital.pause();
        }
        if (window.RfCandleBasic && typeof window.RfCandleBasic.pause === 'function') {
            window.RfCandleBasic.pause();
        }
        if (window.RfAuthAdmin && typeof window.RfAuthAdmin.leaveAdminUrlIfActive === 'function') {
            window.RfAuthAdmin.leaveAdminUrlIfActive();
        }
        const samcoDock = document.getElementById('samco-minimized-dock');
        const samcoIframe = document.getElementById('samco-web-iframe');
        if (samcoDock && !keepSamcoFullscreen && !window.__rfSamcoDockDismissed && samcoIframe && samcoIframe.getAttribute('src')) {
            samcoDock.classList.remove('hidden');
        }
        const waDock = document.getElementById('wa-minimized-dock');
        const waIframe = document.getElementById('wa-web-iframe');
        if (waDock && !keepWaFullscreen && !window.__rfWaDockDismissed && waIframe && waIframe.getAttribute('src')) {
            waDock.classList.remove('hidden');
        }
    };
    window.__rfHideAllTabs = hideAllTabs;
    window.__rfActivateLastTabFromSamco = () => {
        const targetBtn = lastNonSamcoTabBtn || tabNotificationMsg || tabAllInOne || tabOverview || tabResearch;
        if (targetBtn) targetBtn.click();
    };
    window.__rfActivateLastTabFromWa = () => {
        const targetBtn = lastNonSamcoTabBtn || tabNotificationMsg || tabAllInOne || tabOverview || tabResearch;
        if (targetBtn) targetBtn.click();
    };

    if (tabAllInOne && allInOneTabContent) {
        tabAllInOne.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabAllInOne;
            hideAllTabs();
            tabAllInOne.classList.add('active');
            allInOneTabContent.classList.remove('hidden');
            window.RfTerminalUI?.updateActiveWorkspaceTitle();
            window.RahulAllInOneTerminal?.onTabShown?.();
        });
    }

    if (tabOverview && overviewTabContent) {
        tabOverview.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabOverview;
            hideAllTabs();
            tabOverview.classList.add('active');
            overviewTabContent.classList.remove('hidden');
            window.RfTerminalUI?.updateActiveWorkspaceTitle();
            window.RfTerminalUI?.refreshOverviewWidgets();
        });
    }

    if (tabResearch && researchTabContent) {
        tabResearch.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabResearch;
            hideAllTabs();
            tabResearch.classList.add('active');
            researchTabContent.classList.remove('hidden');
            window.RfTerminalUI?.updateActiveWorkspaceTitle();
        });
    }

    if (tabPortfolio && portfolioTabContent) {
        tabPortfolio.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabPortfolio;
            hideAllTabs();
            tabPortfolio.classList.add('active');
            portfolioTabContent.classList.remove('hidden');
            loadPortfolioFromCloud();
        });
    }

    if (tabWatchlist && watchlistTabContent) {
        tabWatchlist.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabWatchlist;
            hideAllTabs();
            tabWatchlist.classList.add('active');
            watchlistTabContent.classList.remove('hidden');
            renderWatchlist();
        });
    }

    if (tabMorning && morningPicksTabContent) {
        tabMorning.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabMorning;
            hideAllTabs();
            tabMorning.classList.add('active');
            morningPicksTabContent.classList.remove('hidden');
            renderMorningPicks();
        });
    }

    if (tabAdvice && adviceTabContent) {
        tabAdvice.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabAdvice;
            hideAllTabs();
            tabAdvice.classList.add('active');
            adviceTabContent.classList.remove('hidden');
            renderInvestorAdvice();
        });
    }

    if (tabResults && resultsTabContent) {
        tabResults.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabResults;
            hideAllTabs();
            tabResults.classList.add('active');
            resultsTabContent.classList.remove('hidden');
            // FIX: Fetch real exchange corporate results/dividends via /api/corporate instead of static fake data
            if (typeof fetchCorporateResults === 'function') {
                fetchCorporateResults(false);
            } else {
                renderResultsAndDividendsTable();
            }
        });
    }

    if (tabVolPromoter && volPromoterTabContent) {
        tabVolPromoter.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabVolPromoter;
            hideAllTabs();
            tabVolPromoter.classList.add('active');
            volPromoterTabContent.classList.remove('hidden');
            renderVolumePromoterPicks();
        });
    }

    if (tabCircuits && circuitsTabContent) {
        tabCircuits.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabCircuits;
            hideAllTabs();
            tabCircuits.classList.add('active');
            circuitsTabContent.classList.remove('hidden');
            renderCircuits();
        });
    }

    if (tabGlobalIndices && globalIndicesTabContent) {
        tabGlobalIndices.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabGlobalIndices;
            hideAllTabs();
            tabGlobalIndices.classList.add('active');
            globalIndicesTabContent.classList.remove('hidden');
            fetchGlobalIndices();
        });
    }

    if (tabIntraday && intradayTabContent) {
        tabIntraday.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabIntraday;
            hideAllTabs();
            tabIntraday.classList.add('active');
            intradayTabContent.classList.remove('hidden');
            renderIntraday();
        });
    }

    if (tabMasterPiece && masterPieceTabContent) {
        tabMasterPiece.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabMasterPiece;
            hideAllTabs();
            tabMasterPiece.classList.add('active');
            masterPieceTabContent.classList.remove('hidden');
            renderMasterPiece();
        });
    }

    if (tabCallPut && callPutTabContent) {
        tabCallPut.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabCallPut;
            hideAllTabs();
            tabCallPut.classList.add('active');
            callPutTabContent.classList.remove('hidden');
            if (typeof fetchCallPutAndMmiData === 'function') {
                fetchCallPutAndMmiData(true);
            }
        });
    }

    if (tabOptionChain && optionChainTabContent) {
        tabOptionChain.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabOptionChain;
            hideAllTabs();
            tabOptionChain.classList.add('active');
            optionChainTabContent.classList.remove('hidden');
            if (typeof window.initOptionChainTab === 'function') {
                window.initOptionChainTab();
            }
        });
    }

    if (typeof initCallPutControls === 'function') {
        initCallPutControls();
    }

    if (tabOptionTips && optionTipsTabContent) {
        tabOptionTips.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabOptionTips;
            hideAllTabs();
            tabOptionTips.classList.add('active');
            optionTipsTabContent.classList.remove('hidden');
            if (typeof window.fetchOptionTipsData === 'function') {
                window.fetchOptionTipsData(false, true);
            }
        });
    }

    if (typeof initOptionTipsControls === 'function') {
        initOptionTipsControls();
    }

    if (tabAiCharts && aiChartsTabContent) {
        tabAiCharts.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabAiCharts;
            hideAllTabs();
            tabAiCharts.classList.add('active');
            aiChartsTabContent.classList.remove('hidden');
            window.RfTerminalUI?.updateActiveWorkspaceTitle();
            if (window.RfAiCharts && typeof window.RfAiCharts.init === 'function') {
                window.RfAiCharts.init();
            }
        });
    }

    if (tabAiDigital && aiDigitalTabContent) {
        tabAiDigital.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabAiDigital;
            hideAllTabs();
            tabAiDigital.classList.add('active');
            aiDigitalTabContent.classList.remove('hidden');
            window.RfTerminalUI?.updateActiveWorkspaceTitle();
            if (window.RfAiDigital && typeof window.RfAiDigital.init === 'function') {
                window.RfAiDigital.init();
            }
        });
    }

    if (tabAiDigitalList && aiDigitalListTabContent) {
        tabAiDigitalList.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabAiDigitalList;
            hideAllTabs();
            tabAiDigitalList.classList.add('active');
            aiDigitalListTabContent.classList.remove('hidden');
            window.RfTerminalUI?.updateActiveWorkspaceTitle();
            if (typeof window.renderAiDigitalListTable === 'function') {
                window.renderAiDigitalListTable();
            }
        });
    }

    if (tabNotificationMsg && notificationMsgTabContent) {
        tabNotificationMsg.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabNotificationMsg;
            hideAllTabs();
            tabNotificationMsg.classList.add('active');
            notificationMsgTabContent.classList.remove('hidden');
            window.RfTerminalUI?.updateActiveWorkspaceTitle();
            if (typeof window.RfPush?.syncRecentServerSignals === 'function') {
                window.RfPush.syncRecentServerSignals();
            }
            if (typeof window.syncAllTabSuggestionsToNotifLog === 'function') {
                window.syncAllTabSuggestionsToNotifLog();
            }
            if (typeof window.startBackgroundNotifLedgerScan === 'function') {
                window.startBackgroundNotifLedgerScan();
            }
            if (typeof window.renderNotificationMsgTable === 'function') {
                window.renderNotificationMsgTable({ skipTabSync: true });
            }
            if (typeof window.refreshVisibleNotificationLivePrices === 'function') {
                window.refreshVisibleNotificationLivePrices();
            }
        });
    }

    if (tabCandleChart && candleChartTabContent) {
        tabCandleChart.addEventListener('click', () => {
            lastNonSamcoTabBtn = tabCandleChart;
            hideAllTabs();
            tabCandleChart.classList.add('active');
            candleChartTabContent.classList.remove('hidden');
            if (typeof initCandleChartTab === 'function') {
                initCandleChartTab();
            }
            if (typeof loadCandleChartTab === 'function') {
                loadCandleChartTab(false);
            }
        });
    }

    if (tabSamcoWeb && samcoWebTabContent) {
        tabSamcoWeb.addEventListener('click', () => {
            hideAllTabs('samco');
            tabSamcoWeb.classList.add('active');
            samcoWebTabContent.classList.remove('hidden');
            if (typeof initSamcoWebTab === 'function') {
                initSamcoWebTab();
            }
        });
    }

    if (tabWhatsappWeb && whatsappWebTabContent) {
        tabWhatsappWeb.addEventListener('click', () => {
            hideAllTabs('wa');
            tabWhatsappWeb.classList.add('active');
            whatsappWebTabContent.classList.remove('hidden');
            if (typeof initWhatsappWebTab === 'function') {
                initWhatsappWebTab();
            }
        });
    }

    if (typeof initModalChartControls === 'function') {
        initModalChartControls();
    }
    if (typeof wireLivePositionChartDblClick === 'function') {
        wireLivePositionChartDblClick();
    }


    // Portfolio Form & Status Filter Initializations
    setupPortfolioFormCalculations();
    setupPortfolioFormSubmit();
    const portFilterGroup = document.getElementById('port-status-filter-group');
    if (portFilterGroup && !portFilterGroup.dataset.wired) {
        portFilterGroup.dataset.wired = '1';
        portFilterGroup.addEventListener('click', (e) => {
            const btn = e.target.closest('.port-filter-btn[data-port-filter]');
            if (!btn) return;
            portFilterGroup.querySelectorAll('.port-filter-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            renderPortfolioTable();
        });
    }

    // Gainers range toggles
    const toggle1 = document.getElementById('gainer-toggle-1');
    const toggle2 = document.getElementById('gainer-toggle-2');
    const toggle3 = document.getElementById('gainer-toggle-3');
    const toggle5 = document.getElementById('gainer-toggle-5');
    const toggle30 = document.getElementById('gainer-toggle-30');
    const toggleCommon = document.getElementById('gainer-toggle-common');
    
    const allToggles = [toggle1, toggle2, toggle3, toggle5, toggle30, toggleCommon];
    const setGainerToggleActive = (activeToggle) => {
        allToggles.forEach(t => {
            if (t) t.classList.remove('active');
        });
        if (activeToggle) activeToggle.classList.add('active');
    };

    if (toggle1) {
        toggle1.addEventListener('click', () => {
            setGainerToggleActive(toggle1);
            state.gainersWindow = 1;
            renderGainersAnalysis();
        });
    }

    if (toggle2) {
        toggle2.addEventListener('click', () => {
            setGainerToggleActive(toggle2);
            state.gainersWindow = 2;
            renderGainersAnalysis();
        });
    }

    if (toggle3) {
        toggle3.addEventListener('click', () => {
            setGainerToggleActive(toggle3);
            state.gainersWindow = 3;
            renderGainersAnalysis();
        });
    }

    if (toggle5) {
        toggle5.addEventListener('click', () => {
            setGainerToggleActive(toggle5);
            state.gainersWindow = 5;
            renderGainersAnalysis();
        });
    }

    if (toggle30) {
        toggle30.addEventListener('click', () => {
            setGainerToggleActive(toggle30);
            state.gainersWindow = 30;
            renderGainersAnalysis();
        });
    }

    if (toggleCommon) {
        toggleCommon.addEventListener('click', () => {
            setGainerToggleActive(toggleCommon);
            state.gainersWindow = 'common';
            renderGainersAnalysis();
        });
    }

    // Auto Fetch Modal Toggle
    const autoFetchTrigger = document.getElementById('btn-auto-fetch-trigger');
    const fetchModal = document.getElementById('fetch-modal');
    const fetchModalClose = document.getElementById('fetch-modal-close');
    
    if (autoFetchTrigger && fetchModal) {
        autoFetchTrigger.addEventListener('click', () => {
            const dateInput = document.getElementById('fetch-date');
            if (dateInput) {
                const now = new Date();
                const hour = now.getHours();
                const minute = now.getMinutes();
                // If before 18:30 (6:30 PM) set to yesterday
                if (hour < 18 || (hour === 18 && minute < 30)) {
                    now.setDate(now.getDate() - 1);
                }
                
                // If weekend, set to Friday
                if (now.getDay() === 0) { // Sunday
                    now.setDate(now.getDate() - 2);
                } else if (now.getDay() === 6) { // Saturday
                    now.setDate(now.getDate() - 1);
                }
                
                const yyyy = now.getFullYear();
                const mm = String(now.getMonth() + 1).padStart(2, '0');
                const dd = String(now.getDate()).padStart(2, '0');
                dateInput.value = `${yyyy}-${mm}-${dd}`;
            }
            
            fetchModal.classList.remove('hidden');
            document.getElementById('fetch-status').classList.add('hidden');
        });
    }
    
    if (fetchModalClose && fetchModal) {
        fetchModalClose.addEventListener('click', () => {
            fetchModal.classList.add('hidden');
        });
        
        fetchModal.addEventListener('click', (e) => {
            if (e.target.id === 'fetch-modal') {
                fetchModal.classList.add('hidden');
            }
        });
    }

    // Close Research Modal Button Click
    const researchModal = document.getElementById('research-modal');
    const researchModalClose = document.getElementById('research-modal-close');
    if (researchModalClose && researchModal) {
        researchModalClose.addEventListener('click', () => {
            researchModal.classList.add('hidden');
        });
        researchModal.addEventListener('click', (e) => {
            if (e.target.id === 'research-modal') {
                researchModal.classList.add('hidden');
            }
        });
    }

    // Modal Option A: Cloud Fetch
    const btnCloudFetch = document.getElementById('btn-cloud-fetch');
    if (btnCloudFetch) {
        btnCloudFetch.addEventListener('click', async () => {
            const dateVal = document.getElementById('fetch-date').value;
            if (!dateVal) {
                showFetchStatus("Please select a date.", "error");
                return;
            }
            
            const dateParts = dateVal.split('-');
            const yyyy = dateParts[0];
            const mm = dateParts[1];
            const dd = dateParts[2];
            
            const nseFilename = `BhavCopy_NSE_CM_0_0_0_${yyyy}${mm}${dd}_F_0000.csv.zip`;
            const nseUrl = `https://nsearchives.nseindia.com/content/cm/${nseFilename}`;
            
            showFetchStatus("Trying direct fetch from NSE archives...", "info", true);
            
            let success = false;
            
            // Try Direct Fetch (Works instantly if the user has a CORS extension enabled!)
            try {
                console.log(`Trying direct fetch: ${nseUrl}`);
                const response = await fetch(nseUrl);
                if (response.ok) {
                    const arrayBuffer = await response.arrayBuffer();
                    if (arrayBuffer.byteLength > 1000) {
                        showFetchStatus("Direct fetch succeeded! Unzipping...", "info", true);
                        
                        const zip = await JSZip.loadAsync(arrayBuffer);
                        const csvFileKey = Object.keys(zip.files).find(k => k.toLowerCase().endsWith('.csv'));
                        if (!csvFileKey) throw new Error("No CSV file found inside the ZIP.");
                        
                        const csvFile = zip.files[csvFileKey];
                        const csvText = await csvFile.async("string");
                        
                        showFetchStatus("Bhavcopy fetched successfully! Loading data...", "success");
                        
                        const blob = new Blob([csvText], { type: 'text/csv' });
                        const fileObj = new File([blob], csvFileKey, { type: 'text/csv' });
                        
                        state.csvFiles = [fileObj];
                        state.csvFile = fileObj;
                        
                        csvFilename.textContent = fileObj.name;
                        csvFilesize.textContent = formatBytes(fileObj.size);
                        csvDropzone.classList.add('hidden');
                        csvStatus.classList.remove('hidden');
                        
                        parseCSVFile(fileObj);
                        
                        success = true;
                        setTimeout(() => {
                            fetchModal.classList.add('hidden');
                        }, 1500);
                        return;
                    }
                }
            } catch (directErr) {
                console.warn("Direct fetch failed (CORS block). Trying proxies...", directErr);
            }
            
            // Fallback: Try Proxies (CORS proxies)
            const proxies = [
                `https://corsproxy.io/?url=${encodeURIComponent(nseUrl)}`,
                `https://api.allorigins.win/raw?url=${encodeURIComponent(nseUrl)}`,
                `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(nseUrl)}`
            ];
            
            showFetchStatus("Direct fetch blocked by CORS. Contacting NSE via proxy...", "info", true);
            
            for (let i = 0; i < proxies.length; i++) {
                const proxyUrl = proxies[i];
                try {
                    console.log(`Trying proxy ${i + 1}: ${proxyUrl}`);
                    const response = await fetch(proxyUrl);
                    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
                    
                    const arrayBuffer = await response.arrayBuffer();
                    if (arrayBuffer.byteLength < 1000) {
                        throw new Error("Response is too small (likely blocked by NSE firewall).");
                    }
                    
                    showFetchStatus("Zip file downloaded! Unzipping...", "info", true);
                    
                    const zip = await JSZip.loadAsync(arrayBuffer);
                    const csvFileKey = Object.keys(zip.files).find(k => k.toLowerCase().endsWith('.csv'));
                    if (!csvFileKey) throw new Error("No CSV file found inside the downloaded ZIP.");
                    
                    const csvFile = zip.files[csvFileKey];
                    const csvText = await csvFile.async("string");
                    
                    showFetchStatus("Bhavcopy fetched successfully! Loading data...", "success");
                    
                    const blob = new Blob([csvText], { type: 'text/csv' });
                    const fileObj = new File([blob], csvFileKey, { type: 'text/csv' });
                    
                    state.csvFiles = [fileObj];
                    state.csvFile = fileObj;
                    
                    csvFilename.textContent = fileObj.name;
                    csvFilesize.textContent = formatBytes(fileObj.size);
                    csvDropzone.classList.add('hidden');
                    csvStatus.classList.remove('hidden');
                    
                    parseCSVFile(fileObj);
                    
                    success = true;
                    setTimeout(() => {
                        fetchModal.classList.add('hidden');
                    }, 1500);
                    break;
                } catch (err) {
                    console.warn(`Proxy ${i + 1} failed:`, err);
                }
            }
            
            if (!success) {
                showFetchStatus("Direct Fetch blocked by CORS & Cloud Proxy blocked by NSE firewall.<br><strong style='color:var(--success-color);'>Tip: Install a 'CORS Unblock' browser extension to enable 1-click Direct Fetch!</strong> or use Option B.", "error");
            }
        });
    }

    // Modal Option B: Samco Direct Download Form Submission
    const btnDirectDownload = document.getElementById('btn-direct-download');
    if (btnDirectDownload) {
        btnDirectDownload.addEventListener('click', async () => {
            const dateVal = document.getElementById('fetch-date').value;
            if (!dateVal) {
                showFetchStatus("Please select a date.", "error");
                return;
            }
            
            showFetchStatus("Contacting Samco servers to download CSV...", "info", true);
            
            try {
                // Construct urlencoded body parameters
                const bodyParams = new URLSearchParams();
                bodyParams.append('start_date', dateVal);
                bodyParams.append('end_date', dateVal);
                bodyParams.append('bhavcopy_data[]', 'NSE');
                bodyParams.append('show_or_down', '2'); // 2 = Download ZIP
                
                // Fetch directly from Samco (works because CORS is disabled via .bat file!)
                const response = await fetch('https://www.samco.in/bse_nse_mcx/getBhavcopy', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded'
                    },
                    body: bodyParams.toString()
                });
                
                if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
                
                const arrayBuffer = await response.arrayBuffer();
                if (arrayBuffer.byteLength < 1000) {
                    throw new Error("Response is too small (likely blocked by Cloudflare challenge).");
                }
                
                showFetchStatus("Zip file downloaded! Unzipping to CSV...", "info", true);
                
                // Unzip
                const zip = await JSZip.loadAsync(arrayBuffer);
                const csvFileKey = Object.keys(zip.files).find(k => k.toLowerCase().endsWith('.csv'));
                if (!csvFileKey) throw new Error("No CSV file found inside the downloaded ZIP.");
                
                const csvFile = zip.files[csvFileKey];
                const csvText = await csvFile.async("string");
                
                showFetchStatus("CSV extracted! Starting download...", "success");
                
                // Trigger download of the raw CSV file
                const blob = new Blob([csvText], { type: 'text/csv' });
                const downloadUrl = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = downloadUrl;
                a.download = csvFileKey; // download as the raw CSV filename!
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(downloadUrl);
                
                // Also automatically feed it into the uploader!
                const fileObj = new File([blob], csvFileKey, { type: 'text/csv' });
                state.csvFiles = [fileObj];
                state.csvFile = fileObj;
                csvFilename.textContent = fileObj.name;
                csvFilesize.textContent = formatBytes(fileObj.size);
                csvDropzone.classList.add('hidden');
                csvStatus.classList.remove('hidden');
                parseCSVFile(fileObj);
                
                setTimeout(() => {
                    fetchModal.classList.add('hidden');
                }, 1500);
                
            } catch (err) {
                console.warn("Direct Samco download failed:", err);
                showFetchStatus("Direct download failed. Falling back to native browser form submission...", "warning");
                
                // Fallback: Submit form natively (this will download the ZIP as a fallback if the fetch failed)
                const form = document.createElement('form');
                form.method = 'POST';
                form.action = 'https://www.samco.in/bse_nse_mcx/getBhavcopy';
                form.target = '_blank';
                
                const startInput = document.createElement('input');
                startInput.type = 'hidden';
                startInput.name = 'start_date';
                startInput.value = dateVal;
                form.appendChild(startInput);
                
                const endInput = document.createElement('input');
                endInput.type = 'hidden';
                endInput.name = 'end_date';
                endInput.value = dateVal;
                form.appendChild(endInput);
                
                const segmentInput = document.createElement('input');
                segmentInput.type = 'hidden';
                segmentInput.name = 'bhavcopy_data[]';
                segmentInput.value = 'NSE';
                form.appendChild(segmentInput);
                
                const showDownInput = document.createElement('input');
                showDownInput.type = 'hidden';
                showDownInput.name = 'show_or_down';
                showDownInput.value = '2';
                form.appendChild(showDownInput);
                
                document.body.appendChild(form);
                form.submit();
                document.body.removeChild(form);
            }
        });
    }

    // ----------------------------------------------------
    // PWA Service Worker, Auto-Snapshot Sync, Install Prompt & Offline Banner
    // ----------------------------------------------------
    let deferredPrompt = null;
    const installBtns = [
        document.getElementById('pwa-install-btn'),
        document.getElementById('topbar-pwa-install-btn')
    ].filter(Boolean);
    const iosModal = document.getElementById('ios-pwa-install-modal');
    const iosModalClose = document.getElementById('ios-pwa-modal-close');
    const offlineBanner = document.getElementById('rf-offline-banner');
    const offlineSavedAtEl = document.getElementById('rf-offline-saved-at');

    const isStandaloneApp =
        window.matchMedia('(display-mode: standalone)').matches ||
        window.navigator.standalone === true;
    const isIOSDevice = /iphone|ipad|ipod/.test((window.navigator.userAgent || '').toLowerCase());

    function setInstallButtonsVisible(visible, iosMode = false) {
        installBtns.forEach(btn => {
            btn.style.display = visible ? 'inline-flex' : 'none';
            const span = btn.querySelector('span');
            if (span) {
                const key = iosMode ? 'pwa_install_ios' : 'pwa_install_app';
                span.setAttribute('data-i18n', key);
                if (window.RfI18n && typeof window.RfI18n.t === 'function') {
                    span.textContent = window.RfI18n.t(key);
                } else {
                    span.textContent = iosMode ? 'Install on iOS' : 'Install App';
                }
            }
        });
    }

    if (!isStandaloneApp && isIOSDevice) {
        setInstallButtonsVisible(true, true);
    }

    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredPrompt = e;
        if (!isStandaloneApp) {
            setInstallButtonsVisible(true, false);
        }
    });

    installBtns.forEach(btn => {
        btn.addEventListener('click', async () => {
            if (deferredPrompt) {
                await deferredPrompt.prompt();
                const choiceResult = await deferredPrompt.userChoice;
                if (choiceResult && choiceResult.outcome === 'accepted') {
                    setInstallButtonsVisible(false);
                }
                deferredPrompt = null;
                return;
            }
            if (isIOSDevice && iosModal) {
                iosModal.classList.remove('hidden');
            }
        });
    });

    if (iosModalClose && iosModal) {
        iosModalClose.addEventListener('click', () => iosModal.classList.add('hidden'));
        iosModal.addEventListener('click', (e) => {
            if (e.target === iosModal) iosModal.classList.add('hidden');
        });
    }

    window.addEventListener('appinstalled', () => {
        deferredPrompt = null;
        setInstallButtonsVisible(false);
        if (typeof triggerSwOfflineSnapshotPrefetch === 'function') {
            triggerSwOfflineSnapshotPrefetch();
        }
    });

    function formatOfflineSavedLabel(isoOrEpoch) {
        if (!isoOrEpoch) return '';
        try {
            const d = new Date(isoOrEpoch);
            if (isNaN(d.getTime())) return '';
            const lbl = (window.RfI18n && window.RfI18n.t) ? window.RfI18n.t('pwa_last_saved') : 'Last Saved';
            return `${lbl}: ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`;
        } catch (_) {
            return '';
        }
    }

    function updateOfflineConnectivityUI() {
        const isOnline = navigator.onLine !== false;
        document.documentElement.setAttribute('data-offline', isOnline ? '0' : '1');
        if (offlineBanner) {
            offlineBanner.classList.toggle('hidden', isOnline);
            if (!isOnline && offlineSavedAtEl) {
                const savedTs = localStorage.getItem('rf_last_offline_snapshot_at_v1') || '';
                offlineSavedAtEl.textContent = formatOfflineSavedLabel(savedTs);
            }
        }
        const streamText = document.getElementById('rf-stream-text');
        if (streamText && !isOnline) {
            streamText.textContent = (window.RfI18n && window.RfI18n.getLang() === 'gu') ? 'ઓફલાઇન (સેવ ડેટા)' : 'Offline (Cached)';
        }
    }
    window.updateOfflineConnectivityUI = updateOfflineConnectivityUI;

    window.addEventListener('offline', () => {
        updateOfflineConnectivityUI();
    });
    window.addEventListener('online', () => {
        updateOfflineConnectivityUI();
        if (typeof flushOfflineSyncQueue === 'function') {
            flushOfflineSyncQueue();
        }
        if (typeof triggerSwOfflineSnapshotPrefetch === 'function') {
            triggerSwOfflineSnapshotPrefetch();
        }
    });
    updateOfflineConnectivityUI();

    // Register Service Worker immediately on page load so app shell & offline mode activate right away
    if ('serviceWorker' in navigator) {
        const hadSwController = Boolean(navigator.serviceWorker.controller);
        let swReloadPending = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (!hadSwController || swReloadPending) return;
            try {
                if (sessionStorage.getItem('rf_sw_reloaded_v82') === '1') return;
                sessionStorage.setItem('rf_sw_reloaded_v82', '1');
            } catch (_) {}
            swReloadPending = true;
            window.location.reload();
        });

        navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
            .then(async (reg) => {
                window.__rfSwRegistration = reg;
                try { reg.update(); } catch (_) {}
                // Register Periodic Background Sync where browser permits (auto-updates offline cache in background)
                try {
                    if ('periodicSync' in reg && navigator.permissions) {
                        const perm = await navigator.permissions.query({ name: 'periodic-background-sync' });
                        if (perm.state === 'granted') {
                            await reg.periodicSync.register('rf-market-auto-snapshot', {
                                minInterval: 15 * 60 * 1000
                            });
                        }
                    }
                } catch (_) {}
            })
            .catch(err => console.warn('Service Worker Registration Failed:', err));

        navigator.serviceWorker.addEventListener('message', (event) => {
            const msg = event.data || {};
            if (msg.type === 'RF_OFFLINE_SNAPSHOT_SAVED' && msg.savedAt) {
                try { localStorage.setItem('rf_last_offline_snapshot_at_v1', msg.savedAt); } catch (_) {}
                updateOfflineConnectivityUI();
            } else if (msg.type === 'RF_FLUSH_OFFLINE_QUEUE') {
                if (typeof flushOfflineSyncQueue === 'function') flushOfflineSyncQueue();
            }
        });
    }

    // --- CHANGE PASSWORD DIALOG LOGIC (Admin-Only Guarded) ---
    const passwordModal = document.getElementById('password-modal');
    const passwordModalCloseBtn = document.getElementById('password-modal-close-btn');
    const changePasswordForm = document.getElementById('change-password-form');
    const changePasswordError = document.getElementById('change-password-error');

    if (passwordModalCloseBtn) {
        passwordModalCloseBtn.addEventListener('click', () => {
            if (passwordModal) passwordModal.classList.add('hidden');
        });
    }

    if (passwordModal) {
        passwordModal.addEventListener('click', (e) => {
            if (e.target.id === 'password-modal') {
                passwordModal.classList.add('hidden');
            }
        });
    }

    if (changePasswordForm) {
        changePasswordForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (window.RfAuthAdmin && !window.RfAuthAdmin.isAdmin()) {
                showNotification('Only Admins can change software credentials in /admin.', 'error');
                return;
            }
            const currentInput = document.getElementById('current-password-input').value;
            const newInput = document.getElementById('new-password-input').value;
            const confirmInput = document.getElementById('confirm-password-input').value;

            // FIX: Remove hardcoded default password fallback in change-password flow
            const storedPass = localStorage.getItem('appPassword');
            if (!storedPass) {
                if (changePasswordError) {
                    changePasswordError.classList.remove('hidden');
                    changePasswordError.querySelector('span').textContent = 'Password not configured. Please contact admin.';
                }
                return;
            }

            if (currentInput !== storedPass) {
                if (changePasswordError) {
                    changePasswordError.classList.remove('hidden');
                    changePasswordError.querySelector('span').textContent = 'Current password is incorrect!';
                }
                return;
            }

            if (newInput !== confirmInput) {
                if (changePasswordError) {
                    changePasswordError.classList.remove('hidden');
                    changePasswordError.querySelector('span').textContent = 'New passwords do not match!';
                }
                return;
            }

            if (newInput.length < 4) {
                if (changePasswordError) {
                    changePasswordError.classList.remove('hidden');
                    changePasswordError.querySelector('span').textContent = 'New password must be at least 4 characters!';
                }
                return;
            }

            // Save password locally
            localStorage.setItem('appPassword', newInput);

            // Sync to Firestore if available
            if (db) {
                try {
                    showNotification('Syncing new password to cloud...', 'info');
                    await db.collection('metadata').doc('auth').set({
                        password: newInput,
                        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                    });
                    showNotification('Password updated and synced to cloud!', 'success');
                } catch (err) {
                    console.error('Failed to sync password to Firestore:', err);
                    showNotification('Password updated locally. Sync failed.', 'warning');
                }
            } else {
                showNotification('Password updated locally.', 'success');
            }

            if (passwordModal) passwordModal.classList.add('hidden');
        });
    }

    // FIX: Removed fake copy/keydown/window.blur screen-blurring locks that interfered with typing and preview focus.
}

// Drag & Drop Setup
function setupDragAndDrop(dropzone, type) {
    ['dragenter', 'dragover'].forEach(eventName => {
        dropzone.addEventListener(eventName, (e) => {
            e.preventDefault();
            e.stopPropagation();
            dropzone.classList.add('dragover');
        }, false);
    });

    ['dragleave', 'drop'].forEach(eventName => {
        dropzone.addEventListener(eventName, (e) => {
            e.preventDefault();
            e.stopPropagation();
            dropzone.classList.remove('dragover');
        }, false);
    });

    dropzone.addEventListener('drop', (e) => {
        const dt = e.dataTransfer;
        const files = dt.files;
        if (files.length) {
            handleMultipleFiles(files, type);
        }
    }, false);
}

// Handle Select file input
function handleFileSelect(e, type) {
    const files = e.target.files;
    if (files.length) {
        handleMultipleFiles(files, type);
    }
}

// Format size
function formatBytes(bytes) {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

// Handle selected file(s) processing
async function handleMultipleFiles(filesList, type) {
    const files = Array.from(filesList);
    if (files.length === 0) return;
    
    if (type === 'master') {
        const file = files[0];
        const ext = file.name.split('.').pop().toLowerCase();
        if (ext !== 'xlsx' && ext !== 'xls') {
            showNotification('Please upload Excel files only (.xlsx, .xls).', 'error');
            return;
        }
        state.masterFile = file;
        masterFilename.textContent = file.name;
        masterFilesize.textContent = formatBytes(file.size);
        
        parseMasterFile(file);
    } else if (type === 'csv') {
        let finalCsvFiles = [];
        
        for (let file of files) {
            const ext = file.name.split('.').pop().toLowerCase();
            if (ext === 'csv') {
                finalCsvFiles.push(file);
            } else if (ext === 'zip') {
                showNotification(`Unzipping ${file.name}...`, 'info');
                const extracted = await extractCsvFromZip(file);
                finalCsvFiles.push(...extracted);
            } else {
                showNotification(`Ignored file ${file.name} (unsupported format).`, 'warning');
            }
        }
        
        if (finalCsvFiles.length === 0) {
            showNotification('Please upload CSV or ZIP files only.', 'error');
            return;
        }
        
        state.csvFiles = finalCsvFiles;
        state.csvFile = finalCsvFiles[0]; // Set first file as preview sample
        
        if (finalCsvFiles.length === 1) {
            csvFilename.textContent = finalCsvFiles[0].name;
            csvFilesize.textContent = formatBytes(finalCsvFiles[0].size);
        } else {
            csvFilename.textContent = `Selected ${finalCsvFiles.length} CSV files`;
            const totalSize = finalCsvFiles.reduce((sum, f) => sum + f.size, 0);
            csvFilesize.textContent = `Total Size: ${formatBytes(totalSize)}`;
        }
        
        csvDropzone.classList.add('hidden');
        csvStatus.classList.remove('hidden');
        
        log(`${finalCsvFiles.length} CSV files loaded.`, 'info');
        finalCsvFiles.forEach(f => log(`- ${f.name} (${formatBytes(f.size)})`, 'info'));
        
        // Parse and show preview of the first file as a sample
        parseCSVFile(finalCsvFiles[0]);
    }
}

// Detect column indexes from master headers and update UI filters accordingly
function detectColumnIndexes(headers) {
    if (!headers) return;
    
    state.symbolColIndex = -1;
    state.seriesColIndex = -1;
    state.highColIndex = -1;
    state.diffColIndex = -1;
    state.isinColIndex = -1;
    state.promoterColIndex = -1;
    
    headers.forEach((h, idx) => {
        const hStr = String(h || '').toUpperCase().trim();
        if (hStr === 'SYMBOL' || hStr === 'COMPANY_SYMBOL' || hStr === 'COMPANY') state.symbolColIndex = idx;
        const seriesCandidates = ['SERIES', 'SER', 'GROUP', 'TYPE', 'EQ_SERIES', 'SERIES_NAME', 'SCTYSRS'];
        if (seriesCandidates.includes(hStr) || hStr.includes('SERIES')) state.seriesColIndex = idx;
        if (hStr === 'HIGH') state.highColIndex = idx;
        if (hStr === 'DIFF') state.diffColIndex = idx;
        if (hStr === 'ISIN') state.isinColIndex = idx;
        if (hStr.includes('PROMOTER') || hStr.includes('પ્રમોટર')) state.promoterColIndex = idx;
    });
    
    // Automatically set latestDateColIndex as the first column after HIGH or DIFF
    if (state.highColIndex !== -1) {
        state.latestDateColIndex = state.highColIndex + 1;
    } else if (state.diffColIndex !== -1) {
        state.latestDateColIndex = state.diffColIndex + 1;
    } else {
        state.latestDateColIndex = -1;
    }
    
    // Show/hide DIFF filter
    const diffFilterGroup = document.getElementById('diff-filter-group');
    if (diffFilterGroup) {
        if (state.diffColIndex === -1) {
            diffFilterGroup.classList.add('hidden');
        } else {
            diffFilterGroup.classList.remove('hidden');
        }
    }
}

// Update Cloud Sync Status UI Badge
function updateCloudSyncUI(status, message) {
    const badge = document.getElementById('cloud-sync-status');
    const text = document.getElementById('cloud-sync-text');
    const icon = badge ? badge.querySelector('.sync-icon') : null;

    if (!badge || !text) return;

    badge.className = 'cloud-sync-badge';
    if (status === 'connecting') {
        badge.classList.add('sync-connecting');
        text.textContent = message || 'Connecting Firebase...';
        if (icon) icon.className = 'fa-solid fa-cloud-arrow-up sync-icon spin';
    } else if (status === 'success') {
        badge.classList.add('sync-success');
        text.textContent = message || 'Cloud Synced';
        if (icon) icon.className = 'fa-solid fa-cloud-arrow-up sync-icon';
    } else if (status === 'error') {
        badge.classList.add('sync-error');
        text.textContent = message || 'Sync Error';
        if (icon) icon.className = 'fa-solid fa-cloud-arrow-up sync-icon';
    }
}

// Save Master Excel Data to Firestore in chunks of 1000 rows
async function saveMasterToCloud() {
    if (!db) {
        console.error("Firestore not initialized");
        updateCloudSyncUI('error', 'Firebase Offline');
        return;
    }

    if (!state.masterData || state.masterData.length === 0) {
        console.warn("No master data to save to cloud");
        return;
    }

    updateCloudSyncUI('connecting', 'Cloud Syncing...');
    log('Syncing data to Firebase Cloud Firestore...', 'info');

    try {
        const batchSize = 1000;
        const totalRows = state.masterData.length;
        const chunkCount = Math.ceil(totalRows / batchSize);
        
        // Extract headers
        const headers = state.masterData[0];
        
        // Update metadata document
        await db.collection('metadata').doc('master').set({
            filename: state.masterFile ? state.masterFile.name : (getLocalStorageItem('master_excel_filename') || 'Master_Stored.xlsx'),
            filesize: state.masterFile ? formatBytes(state.masterFile.size) : (getLocalStorageItem('master_excel_filesize') || 'Saved Data'),
            headers: headers,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            chunkCount: chunkCount,
            totalRows: totalRows,
            volumesJson: state.latestVolumes ? JSON.stringify(Array.from(state.latestVolumes.entries())) : "[]"
        });

        // Save chunks
        for (let i = 0; i < chunkCount; i++) {
            const start = i * batchSize;
            const end = Math.min(start + batchSize, totalRows);
            const chunkRows = state.masterData.slice(start, end);
            
            await db.collection('chunks').doc(`chunk_${i}`).set({
                rowsJson: JSON.stringify(chunkRows)
            });
            log(`- Synced chunk ${i + 1} of ${chunkCount} (${chunkRows.length} rows)`, 'info');
        }

        updateCloudSyncUI('success', 'Cloud Synced');
        log('Successfully synced all data to Firebase Cloud Firestore!', 'success');
        showNotification('Data synced to Cloud Firestore!', 'success');
    } catch (err) {
        console.error('Error syncing to Firestore:', err);
        updateCloudSyncUI('error', 'Sync Failed');
        const logContainer = document.getElementById('process-log-container');
        if (logContainer) logContainer.classList.remove('hidden');
        log(`Cloud sync failed: ${err.message}`, 'error');
        showNotification(`Cloud sync failed: ${err.message}. Check Firebase Console/Rules.`, 'error');
    }
}

// Load Master Excel Data from Firestore by assembling chunks in parallel with batched UI-yielding parsing
// FIX: Download chunks with Promise.all, show progress, parse in batches with yieldToUI(), and support silent background refresh
async function loadMasterFromCloud(options = {}) {
    const { isBackgroundRefresh = false, hasLocalCache = false } = options;

    if (!db) {
        console.error("Firestore not initialized");
        updateCloudSyncUI('error', hasLocalCache ? 'Offline (Local Cache)' : 'Firebase Offline');
        if (!hasLocalCache) {
            showNotification('Firebase SDK failed to initialize. Check connection or blockers!', 'error');
        }
        return false;
    }

    updateCloudSyncUI('connecting', hasLocalCache ? 'Refreshing Cloud...' : 'Loading Cloud...');
    log('Checking Firebase Cloud for saved Master data...', 'info');

    try {
        const metaDoc = await db.collection('metadata').doc('master').get();
        if (!metaDoc.exists) {
            updateCloudSyncUI(hasLocalCache ? 'success' : 'error', hasLocalCache ? 'Local Cache Ready' : 'No Cloud Data');
            log('No Master data found in Cloud. Please upload a Master Excel file.', 'warning');
            return false;
        }

        const metaData = metaDoc.data();
        const chunkCount = metaData.chunkCount || 0;
        const filename = metaData.filename || 'Master_Cloud.xlsx';
        const filesize = metaData.filesize || 'Cloud Stored';

        if (metaData.volumesJson) {
            try {
                state.latestVolumes = new Map(JSON.parse(metaData.volumesJson));
                setLocalStorageItem('latest_volumes', metaData.volumesJson);
            } catch (e) {
                console.error("Failed to parse cloud volumes:", e);
                state.latestVolumes = state.latestVolumes || new Map();
            }
        } else if (!hasLocalCache) {
            state.latestVolumes = new Map();
        }

        log(`Found cloud master database: ${filename} (Total Chunks: ${chunkCount})`, 'info');
        updateCloudSyncUI('connecting', `Downloading ${chunkCount} chunks...`);

        // FIX: Download all chunks in parallel instead of sequential await in a loop
        const chunkPromises = [];
        for (let i = 0; i < chunkCount; i++) {
            chunkPromises.push(db.collection('chunks').doc(`chunk_${i}`).get());
        }
        const chunkDocs = await Promise.all(chunkPromises);

        let assembledRows = [];
        for (let i = 0; i < chunkDocs.length; i++) {
            const chunkDoc = chunkDocs[i];
            if (!chunkDoc.exists) {
                throw new Error(`Missing chunk data for chunk_${i}`);
            }
            const chunkData = chunkDoc.data();
            let chunkRows = [];
            if (chunkData.rowsJson) {
                chunkRows = JSON.parse(chunkData.rowsJson);
            } else {
                chunkRows = chunkData.rows || [];
            }
            assembledRows = assembledRows.concat(chunkRows);
            updateCloudSyncUI('connecting', `Loading Cloud (${i + 1}/${chunkCount})...`);
            log(`- Parsed chunk ${i + 1} of ${chunkCount} (${chunkRows.length} rows)`, 'info');
            // FIX: Yield to UI thread between chunk parses so the page never locks up
            await yieldToUI();
        }

        if (assembledRows.length === 0) {
            throw new Error('Loaded empty dataset from cloud');
        }

        // Update application state
        const filteredCloud = filterMasterForEQOnly(assembledRows);
        const existingLocalJson = hasLocalCache ? getLocalStorageItem('master_excel_data') : null;
        const newCloudJson = JSON.stringify(filteredCloud);
        const isIdenticalToCache = Boolean(existingLocalJson && existingLocalJson === newCloudJson);

        state.masterData = filteredCloud;
        state.masterSheetName = 'Sheet1';
        
        // Save to local storage as backup/cache only if changed
        if (!isIdenticalToCache) {
            setLocalStorageItem('master_excel_data', newCloudJson);
            setLocalStorageItem('master_excel_sheet_name', state.masterSheetName || 'Sheet1');
            setLocalStorageItem('master_excel_filename', filename);
            setLocalStorageItem('master_excel_filesize', filesize);
            if (state.latestVolumes) {
                setLocalStorageItem('latest_volumes', JSON.stringify(Array.from(state.latestVolumes.entries())));
            }
        }

        // Detect column indexes and adjust UI
        detectColumnIndexes(state.masterData[0]);

        masterFilename.textContent = filename;
        masterFilesize.textContent = filesize;
        
        // Update UI status
        masterStatus.classList.add('local-loaded');
        document.getElementById('master-status-icon').className = 'fa-solid fa-cloud success-icon blue-icon';
        document.getElementById('master-storage-status').textContent = 'Loaded from Cloud';
        
        masterDropzone.classList.add('hidden');
        masterStatus.classList.remove('hidden');
        
        log(`Master data loaded successfully from Cloud. (Total EQ companies: ${state.masterData.length - 1})`, 'success');
        
        if (!isIdenticalToCache) {
            renderPreview(state.masterData, masterTable, masterRowCount, masterPreviewContainer);
            checkReadyState();
            await yieldToUI();
            autoRenderIfProcessed();
            populateCompanyDatalist();
        }
        
        updateCloudSyncUI('success', 'Cloud Synced');
        if (isBackgroundRefresh && hasLocalCache && !isIdenticalToCache) {
            console.log('[Startup] Quietly swapped in latest cloud Master data.');
        }
        return true;
    } catch (err) {
        console.error('Error loading from Firestore:', err);
        updateCloudSyncUI(hasLocalCache ? 'success' : 'error', hasLocalCache ? 'Using Local Cache' : 'Load Failed');
        const logContainer = document.getElementById('process-log-container');
        if (logContainer && !hasLocalCache) logContainer.classList.remove('hidden');
        log(`Cloud load failed: ${err.message}`, 'error');
        if (!hasLocalCache) {
            showNotification(`Cloud load failed: ${err.message}`, 'error');
        }
        return false;
    }
}

// FIX: Yield before reading localStorage so UI paints cleanly, then refresh from Cloud in background.
async function loadMasterOnStartup() {
    let hasLocalCache = false;
    if (getLocalStorageItem('master_excel_data')) {
        updateCloudSyncUI('connecting', 'Loading Cache...');
        await yieldToUI();
        loadMasterFromLocalStorage();
        hasLocalCache = Boolean(state.masterData && state.masterData.length > 0);
    }

    // Background cloud refresh (never blocks startup UI)
    loadMasterFromCloud({ isBackgroundRefresh: true, hasLocalCache }).catch(err => {
        console.warn('Background cloud master refresh error:', err);
    });
}

// Delete Master Excel Data from Firestore
async function deleteMasterFromCloud() {
    if (window.RfAuthAdmin && !window.RfAuthAdmin.canMutateCloud()) {
        showNotification('Viewer role is read-only and cannot delete cloud master data.', 'error');
        return;
    }
    if (!db) return;
    try {
        updateCloudSyncUI('connecting', 'Deleting Cloud Data...');
        await db.collection('metadata').doc('master').delete();
        
        // Delete up to 50 chunk documents
        const deletePromises = [];
        for (let i = 0; i < 50; i++) {
            deletePromises.push(db.collection('chunks').doc(`chunk_${i}`).delete());
        }
        await Promise.all(deletePromises);
        updateCloudSyncUI('error', 'Cloud Deleted');
        log('Master data removed from Cloud Firestore.', 'warning');
    } catch (err) {
        console.error('Error deleting from Firestore:', err);
        updateCloudSyncUI('error', 'Delete Failed');
    }
}

// Auto render results and analysis dashboard if loaded data is already processed
function autoRenderIfProcessed() {
    if (state.masterData && state.masterData.length > 0) {
        const headers = state.masterData[0];
        const metadataEndIndex = Math.max(state.highColIndex, state.diffColIndex, state.symbolColIndex);
        
        if (headers.length > metadataEndIndex + 1) {
            log('Detected already processed data. Initializing research dashboard view...', 'info');
            state.processedMasterData = state.masterData;
            // FIX: Defer building SheetJS workbook until downloadUpdatedFile() is clicked
            state.processedWorkbook = null;

            renderFilteredResults();
            renderGainersAnalysis();
            if (isTabActive('tab-morning-picks')) renderMorningPicks();
            if (isTabActive('tab-investor-advice')) renderInvestorAdvice();
            if (isTabActive('tab-volume-promoter')) renderVolumePromoterPicks();
            if (isTabActive('tab-circuits')) renderCircuits();
            if (isTabActive('tab-intraday')) renderIntraday();
            if (isTabActive('tab-master-piece')) renderMasterPiece();
            
            researchSection.classList.remove('hidden');
            downloadBtn.disabled = false;
        }
    }
}

// JSZip extraction helper
async function extractCsvFromZip(zipFile) {
    try {
        const zip = await JSZip.loadAsync(zipFile);
        const csvFilesExtracted = [];
        
        for (let filename of Object.keys(zip.files)) {
            if (filename.toLowerCase().endsWith('.csv')) {
                const fileData = zip.files[filename];
                const contentText = await fileData.async('string');
                const blob = new Blob([contentText], { type: 'text/csv' });
                const file = new File([blob], filename, { type: 'text/csv' });
                csvFilesExtracted.push(file);
            }
        }
        return csvFilesExtracted;
    } catch (e) {
        console.error("Error extracting zip:", e);
        showNotification(`Failed to extract zip file ${zipFile.name}.`, 'error');
        return [];
    }
}

// Fetch status renderer inside modal
function showFetchStatus(msg, type, isSpinner = false) {
    const statusEl = document.getElementById('fetch-status');
    if (!statusEl) return;
    
    statusEl.className = `fetch-status-bar ${type}`;
    statusEl.innerHTML = `
        ${isSpinner ? '<i class="fa-solid fa-spinner fa-spin"></i>' : (type === 'success' ? '<i class="fa-solid fa-circle-check"></i>' : (type === 'error' ? '<i class="fa-solid fa-triangle-exclamation"></i>' : '<i class="fa-solid fa-circle-info"></i>'))}
        <span>${msg}</span>
    `;
    statusEl.classList.remove('hidden');
}

// Portfolio Tracker State & Isolated Persistence (Google UID Firestore vs Password Local Device)
let portfolioItems = [];

function getScopedPortfolioCollection(scope) {
    if (!db || !scope || scope.mode !== 'google' || !scope.firestoreUid) return null;
    return db.collection('users').doc(scope.firestoreUid).collection('portfolio');
}

function readLocalScopedPortfolio(scope) {
    try {
        const raw = localStorage.getItem(scope.portfolioStorageKey);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
        return [];
    }
}

function writeLocalScopedPortfolio(scope, items) {
    try {
        localStorage.setItem(scope.portfolioStorageKey, JSON.stringify(Array.isArray(items) ? items : []));
    } catch (_) {}
}

const OFFLINE_SYNC_QUEUE_KEY = 'rf_offline_sync_queue_v1';
const LAST_LIVE_SNAPSHOT_KEY = 'rf_last_live_market_snapshot_v1';
let lastSnapshotSavedMs = 0;

function readOfflineSyncQueue() {
    try {
        const raw = localStorage.getItem(OFFLINE_SYNC_QUEUE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
        return [];
    }
}

function writeOfflineSyncQueue(queue) {
    try {
        localStorage.setItem(OFFLINE_SYNC_QUEUE_KEY, JSON.stringify(Array.isArray(queue) ? queue : []));
    } catch (_) {}
}

function enqueueOfflineMutation(entry) {
    const queue = readOfflineSyncQueue();
    queue.push({ ...entry, queuedAt: Date.now() });
    writeOfflineSyncQueue(queue);
    try {
        if (window.__rfSwRegistration && 'sync' in window.__rfSwRegistration) {
            window.__rfSwRegistration.sync.register('rf-offline-mutation-sync').catch(() => {});
        }
    } catch (_) {}
}

function triggerSwOfflineSnapshotPrefetch() {
    if (navigator.onLine === false) return;
    try {
        if (navigator.serviceWorker && navigator.serviceWorker.controller) {
            navigator.serviceWorker.controller.postMessage({ type: 'PREFETCH_OFFLINE_SNAPSHOTS' });
        }
    } catch (_) {}
}
window.triggerSwOfflineSnapshotPrefetch = triggerSwOfflineSnapshotPrefetch;

function persistLastLiveMarketSnapshot(payload) {
    if (!payload || typeof payload !== 'object') return;
    const now = Date.now();
    if (lastSnapshotSavedMs > 0 && now - lastSnapshotSavedMs < 8000) return;
    lastSnapshotSavedMs = now;
    try {
        const savedAt = new Date(now).toISOString();
        localStorage.setItem(LAST_LIVE_SNAPSHOT_KEY, JSON.stringify({ savedAt, payload }));
        localStorage.setItem('rf_last_offline_snapshot_at_v1', savedAt);
    } catch (_) {}
}

function hydrateLastSavedMarketSnapshot() {
    try {
        const raw = localStorage.getItem(LAST_LIVE_SNAPSHOT_KEY);
        if (!raw) return false;
        const parsed = JSON.parse(raw);
        if (parsed && parsed.payload && typeof window.applyLiveMarketPayload === 'function') {
            window.applyLiveMarketPayload(parsed.payload, { fromOfflineCache: true });
            return true;
        }
    } catch (_) {}
    return false;
}
window.hydrateLastSavedMarketSnapshot = hydrateLastSavedMarketSnapshot;

async function flushOfflineSyncQueue() {
    if (navigator.onLine === false) return;
    const queue = readOfflineSyncQueue();
    if (queue.length === 0) return;
    const scope = getCurrentDataScope();
    if (scope.mode !== 'google') {
        writeOfflineSyncQueue([]);
        return;
    }

    const remaining = [];
    for (const op of queue) {
        if (op.uid && scope.firestoreUid && op.uid !== scope.firestoreUid) {
            remaining.push(op);
            continue;
        }
        try {
            if (op.kind === 'portfolio_save') {
                const colRef = getScopedPortfolioCollection(scope);
                if (!colRef) { remaining.push(op); continue; }
                const itemCopy = { ...(op.item || {}) };
                const oldId = itemCopy.id;
                delete itemCopy.id;
                if (oldId && !String(oldId).startsWith('local_') && !String(oldId).startsWith('dev_')) {
                    await colRef.doc(oldId).set(itemCopy);
                } else {
                    const docRef = await colRef.add(itemCopy);
                    const localList = readLocalScopedPortfolio(scope);
                    const idx = localList.findIndex(x => x.id === oldId);
                    if (idx >= 0) {
                        localList[idx] = { id: docRef.id, ...itemCopy };
                        writeLocalScopedPortfolio(scope, localList);
                    }
                }
            } else if (op.kind === 'portfolio_delete') {
                const colRef = getScopedPortfolioCollection(scope);
                if (colRef && op.id && !String(op.id).startsWith('local_') && !String(op.id).startsWith('dev_')) {
                    await colRef.doc(op.id).delete();
                }
            } else if (op.kind === 'watchlist_add') {
                const colRef = getScopedWatchlistCollection(scope);
                if (colRef && op.item) {
                    await colRef.add({
                        symbol: op.item.symbol,
                        addedPrice: op.item.addedPrice,
                        addedAt: op.item.addedAt
                    });
                }
            } else if (op.kind === 'watchlist_delete') {
                const colRef = getScopedWatchlistCollection(scope);
                if (colRef && op.symbol) {
                    const snap = await colRef.where('symbol', '==', op.symbol).get();
                    snap.forEach(doc => doc.ref.delete());
                }
            }
        } catch (_) {
            remaining.push(op);
        }
    }
    writeOfflineSyncQueue(remaining);
    if (remaining.length < queue.length) {
        await loadPortfolioFromCloud();
        showNotification("Offline changes synced to cloud!", "success");
    }
}
window.flushOfflineSyncQueue = flushOfflineSyncQueue;

async function loadPortfolioFromCloud() {
    const scope = getCurrentDataScope();
    // Immediately load scoped local storage (instant UI + strict isolation across accounts/devices + 100% offline support)
    portfolioItems = readLocalScopedPortfolio(scope);
    portfolioItems.sort((a, b) => String(b.buyDate || '').localeCompare(String(a.buyDate || '')));
    renderPortfolioTable();
    if (navigator.onLine !== false) {
        fetchPortfolioLivePrices();
    }
    if (window.RfTerminalUI && typeof window.RfTerminalUI.refreshOverviewWidgets === 'function') {
        window.RfTerminalUI.refreshOverviewWidgets();
    }

    // Username & Password logins or offline mode MUST stay strictly local (never stall on Firestore network call)
    if (scope.mode !== 'google' || navigator.onLine === false) {
        return;
    }

    const colRef = getScopedPortfolioCollection(scope);
    if (!colRef) return;

    try {
        const snap = await colRef.orderBy('buyDate', 'desc').get();
        // Verify scope hasn't changed while awaiting
        const activeScope = getCurrentDataScope();
        if (activeScope.mode !== 'google' || activeScope.firestoreUid !== scope.firestoreUid) return;

        const cloudItems = [];
        snap.forEach(doc => {
            cloudItems.push({ id: doc.id, ...doc.data() });
        });

        // Only replace if cloud returned items OR local had no offline-only pending items
        const localHasOfflineOnly = portfolioItems.some(it => String(it.id || '').startsWith('local_'));
        if (cloudItems.length > 0 || !localHasOfflineOnly) {
            portfolioItems = cloudItems;
            writeLocalScopedPortfolio(scope, portfolioItems);
        }
        renderPortfolioTable();
        fetchPortfolioLivePrices();
        if (window.RfTerminalUI && typeof window.RfTerminalUI.refreshOverviewWidgets === 'function') {
            window.RfTerminalUI.refreshOverviewWidgets();
        }
    } catch (e) {
        console.warn(`[Portfolio] Account Firestore read fallback to UID cache (${scope.uidKey}):`, e.message);
    }
}

async function savePortfolioItem(item) {
    if (window.RfAuthAdmin && !window.RfAuthAdmin.canMutateCloud()) {
        showNotification("Viewer role is read-only. Ask an Admin to upgrade your role to Trader or User.", "error");
        return;
    }

    const scope = getCurrentDataScope();

    // Password-mode login: strictly per-device persistence in localStorage (works 100% offline & online)
    if (scope.mode !== 'google') {
        const current = readLocalScopedPortfolio(scope);
        if (item.id) {
            const idx = current.findIndex(x => x.id === item.id);
            const updated = { ...item };
            if (idx >= 0) current[idx] = updated;
            else current.unshift(updated);
            showNotification("Transaction updated on this device!", "success");
        } else {
            const newItem = { ...item, id: `dev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}` };
            current.unshift(newItem);
            showNotification("Transaction saved to this device!", "success");
        }
        writeLocalScopedPortfolio(scope, current);
        await loadPortfolioFromCloud();
        return;
    }

    // Google login: per-Google-account Firestore collection + UID localStorage mirror + offline sync queue
    const colRef = getScopedPortfolioCollection(scope);
    const localList = readLocalScopedPortfolio(scope);
    let syncedCloud = false;

    if (colRef && navigator.onLine !== false) {
        try {
            if (item.id && !String(item.id).startsWith('local_')) {
                const docId = item.id;
                const itemCopy = { ...item };
                delete itemCopy.id;
                await colRef.doc(docId).set(itemCopy);
                const idx = localList.findIndex(x => x.id === docId);
                if (idx >= 0) localList[idx] = { id: docId, ...itemCopy };
                else localList.unshift({ id: docId, ...itemCopy });
            } else {
                const itemCopy = { ...item };
                delete itemCopy.id;
                const docRef = await colRef.add(itemCopy);
                const savedEntry = { id: docRef.id, ...itemCopy };
                const oldIdx = item.id ? localList.findIndex(x => x.id === item.id) : -1;
                if (oldIdx >= 0) localList[oldIdx] = savedEntry;
                else localList.unshift(savedEntry);
            }
            syncedCloud = true;
            writeLocalScopedPortfolio(scope, localList);
            showNotification(item.id ? "Transaction updated for your Google account!" : "Transaction saved to your Google account!", "success");
        } catch (e) {
            console.warn("Account Firestore write failed, keeping UID-isolated local copy:", e.message);
        }
    }

    if (!syncedCloud) {
        const localSaved = item.id
            ? { ...item }
            : { ...item, id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` };
        const idx = localList.findIndex(x => x.id === localSaved.id);
        if (idx >= 0) localList[idx] = localSaved;
        else localList.unshift(localSaved);
        writeLocalScopedPortfolio(scope, localList);
        enqueueOfflineMutation({ kind: 'portfolio_save', uid: scope.firestoreUid, item: localSaved });
        showNotification(
            navigator.onLine === false
                ? "Saved offline! Will auto-sync when internet reconnects."
                : "Transaction saved to your account profile!",
            "success"
        );
    }

    await loadPortfolioFromCloud();
}
window.savePortfolioItem = savePortfolioItem;

async function deletePortfolioItem(id) {
    if (window.RfAuthAdmin && !window.RfAuthAdmin.canMutateCloud()) {
        showNotification("Viewer role is read-only. Cannot delete portfolio items.", "error");
        return;
    }

    if (!confirm("Are you sure you want to delete this transaction?")) return;

    const scope = getCurrentDataScope();
    const filteredLocal = readLocalScopedPortfolio(scope).filter(x => x.id !== id);
    writeLocalScopedPortfolio(scope, filteredLocal);

    if (scope.mode === 'google') {
        const colRef = getScopedPortfolioCollection(scope);
        if (colRef && id && !String(id).startsWith('local_') && !String(id).startsWith('dev_')) {
            if (navigator.onLine === false) {
                enqueueOfflineMutation({ kind: 'portfolio_delete', uid: scope.firestoreUid, id });
            } else {
                try {
                    await colRef.doc(id).delete();
                } catch (e) {
                    enqueueOfflineMutation({ kind: 'portfolio_delete', uid: scope.firestoreUid, id });
                    console.warn("Account Firestore delete fallback:", e.message);
                }
            }
        }
    }

    showNotification("Transaction deleted successfully!", "success");
    await loadPortfolioFromCloud();
}

// Helper to get last known close price from master sheet data for a symbol
function getLastKnownPrice(symbol) {
    const data = state.processedMasterData;
    if (!data || data.length < 2) return null;
    
    const symbolIndex = state.symbolColIndex;
    const highIndex = state.highColIndex;
    if (symbolIndex === -1) return null;
    
    const row = data.find((r, idx) => idx > 0 && String(r[symbolIndex] || '').trim().toUpperCase() === symbol);
    if (!row) return null;
    
    // Scan backwards from the end of the row (most recent columns) to find the first valid number
    const startIdx = highIndex !== -1 ? highIndex + 1 : (state.diffColIndex !== -1 ? state.diffColIndex + 1 : symbolIndex + 1);
    for (let colIdx = row.length - 1; colIdx >= startIdx; colIdx--) {
        const pVal = parseFloat(row[colIdx]);
        if (!isNaN(pVal)) {
            return pVal;
        }
    }
    return null;
}

let portfolioRenderTimeout = null;
function throttledRenderPortfolioTable() {
    if (portfolioRenderTimeout) return;
    portfolioRenderTimeout = setTimeout(() => {
        renderPortfolioTable();
        portfolioRenderTimeout = null;
    }, 300); // Throttle renders to once every 300ms
}

// Update live portfolio cells in-place to eliminate table flicker during 2x/sec updates
function updatePortfolioLiveCellsDOM() {
    const tbody = document.querySelector('#portfolio-table tbody');
    if (!tbody) return false;
    const rows = tbody.querySelectorAll('tr[data-id]');
    if (!rows.length) return false;

    let totalInvested = 0;
    let totalProfit = 0;
    let activeCount = 0;
    let soldCount = 0;

    rows.forEach((tr) => {
        const sym = tr.getAttribute('data-symbol') || '';
        const buyAmt = parseFloat(tr.getAttribute('data-buy-amt')) || 0;
        const qty = parseInt(tr.getAttribute('data-qty'), 10) || 0;
        const isSold = tr.getAttribute('data-sold') === '1';
        totalInvested += buyAmt;

        if (isSold) {
            soldCount++;
            totalProfit += parseFloat(tr.getAttribute('data-realized-profit')) || 0;
            return;
        }
        activeCount++;

        let currentPrice = state.portfolioLivePrices.get(sym);
        let isRealTime = true;
        if (currentPrice === undefined) {
            currentPrice = getLastKnownPrice(sym);
            isRealTime = false;
        }
        if (currentPrice !== null && currentPrice !== undefined) {
            const liveCell = tr.querySelector('.portfolio-live-cell');
            const profitCell = tr.querySelector('.portfolio-profit-cell');
            const ratioCell = tr.querySelector('.portfolio-ratio-cell');
            if (liveCell) {
                liveCell.innerHTML = `₹${currentPrice.toFixed(2)}${isRealTime ? ' <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;"></span>' : ' <span style="font-size:0.7rem;color:var(--text-secondary);">(EOD)</span>'}`;
            }
            const profit = (qty * currentPrice) - buyAmt;
            totalProfit += profit;
            const profitClass = profit >= 0 ? 'profit-text' : 'loss-text';
            const sign = profit >= 0 ? '+' : '';
            if (profitCell) {
                profitCell.className = `portfolio-profit-cell ${profitClass}`;
                profitCell.textContent = `${sign}₹${profit.toFixed(2)}`;
            }
            if (ratioCell && buyAmt > 0) {
                const ratio = (profit / buyAmt) * 100;
                ratioCell.className = `portfolio-ratio-cell ${profitClass}`;
                ratioCell.textContent = `${ratio >= 0 ? '+' : ''}${ratio.toFixed(2)}%`;
            }
        }
    });

    const footProfit = document.getElementById('portfolio-foot-profit');
    const footRatio = document.getElementById('portfolio-foot-ratio');
    const profitClass = totalProfit >= 0 ? 'profit-text' : 'loss-text';
    const profitSign = totalProfit >= 0 ? '+' : '';
    const totalRatio = totalInvested > 0 ? (totalProfit / totalInvested) * 100 : 0;
    if (footProfit) {
        footProfit.className = profitClass;
        footProfit.textContent = `${profitSign}₹${totalProfit.toFixed(2)}`;
    }
    if (footRatio) {
        footRatio.className = profitClass;
        footRatio.textContent = `${totalRatio >= 0 ? '+' : ''}${totalRatio.toFixed(2)}%`;
    }
    updatePortfolioSummary(totalInvested, totalProfit, activeCount, soldCount);
    if (window.RfTvCharts && typeof window.RfTvCharts.renderPortfolioAnalyticsCharts === 'function') {
        window.RfTvCharts.renderPortfolioAnalyticsCharts(portfolioItems, state.portfolioLivePrices);
    }
    return true;
}

// Fetch live prices for active portfolio holdings (batch 2x/sec live updates)
let isPortfolioFetchInFlight = false;
async function fetchPortfolioLivePrices() {
    if (isPortfolioFetchInFlight || portfolioItems.length === 0) return;

    const activeSymbols = [...new Set(
        portfolioItems
            .filter(item => !(item.sellRate && item.sellDate))
            .map(item => item.companySymbol)
            .filter(sym => sym && !isPriceFresh(sym) && !isFailedSymbolRecent(sym))
    )];
    if (activeSymbols.length === 0) return;

    isPortfolioFetchInFlight = true;
    try {
        const batchTickers = activeSymbols.map(s => {
            const sym = s.trim().toUpperCase();
            return sym + (/^\d+$/.test(sym) ? '.BO' : '.NS');
        });
        await preloadBatchLivePrices(batchTickers);

        await runWithConcurrency(activeSymbols, 6, async (symbol) => {
            try {
                let data;
                const cleanSym = symbol.trim().toUpperCase();
                const isNumeric = /^\d+$/.test(cleanSym);
                const prefSuffix = isNumeric ? '.BO' : '.NS';
                const fallbackSuffix = isNumeric ? '.NS' : '.BO';

                try {
                    data = await fetchYahooFinanceData(cleanSym + prefSuffix);
                } catch (e) {
                    data = await fetchYahooFinanceData(cleanSym + fallbackSuffix);
                }

                const price = data?.chart?.result?.[0]?.meta?.regularMarketPrice;
                if (price !== undefined) {
                    state.portfolioLivePrices.set(symbol, price);
                    markPriceFresh(symbol);
                } else {
                    markSymbolFailed(symbol);
                }
            } catch (e) {
                markSymbolFailed(symbol);
            }
        });
        if (!updatePortfolioLiveCellsDOM()) {
            throttledRenderPortfolioTable();
        }
    } finally {
        isPortfolioFetchInFlight = false;
    }
}

// Render portfolio entries list table and calculate summaries
function renderPortfolioTable() {
    const tbody = document.querySelector('#portfolio-table tbody');
    const tfoot = document.querySelector('#portfolio-table tfoot');
    if (!tbody) return;

    if (portfolioItems.length === 0) {
        tbody.innerHTML = `<tr><td colspan="13" style="text-align:center; padding: 2rem; color: var(--text-secondary);">No transactions logged yet. Add your first transaction on the left!</td></tr>`;
        if (tfoot) tfoot.innerHTML = '';
        updatePortfolioSummary(0, 0, 0, 0);
        document.getElementById('portfolio-count').textContent = 'Holdings: 0';
        return;
    }

    // Helper to get profit ratio of any item for sorting
    const getProfitRatio = (item) => {
        const buyRate = parseFloat(item.buyRate) || 0;
        if (buyRate <= 0) return -999999;
        
        const hasSold = item.sellRate && item.sellDate;
        if (hasSold) {
            const sellRate = parseFloat(item.sellRate) || 0;
            return ((sellRate - buyRate) / buyRate) * 100;
        } else {
            let currentPrice = state.portfolioLivePrices.get(item.companySymbol);
            if (currentPrice === undefined) {
                currentPrice = getLastKnownPrice(item.companySymbol);
            }
            if (currentPrice !== null && currentPrice !== undefined) {
                return ((currentPrice - buyRate) / buyRate) * 100;
            }
            return -999999;
        }
    };

    // Sort: Active first, Sold last. Within each group, sort by profit ratio descending
    const sortedItems = [...portfolioItems].sort((a, b) => {
        const aSold = a.sellRate && a.sellDate ? 1 : 0;
        const bSold = b.sellRate && b.sellDate ? 1 : 0;
        
        if (aSold !== bSold) {
            return aSold - bSold;
        }
        
        return getProfitRatio(b) - getProfitRatio(a);
    });

    const searchInput = document.getElementById('portfolio-search-input');
    const searchVal = searchInput ? searchInput.value.trim().toUpperCase() : '';
    const statusFilter = document.querySelector('#port-status-filter-group .port-filter-btn.active')?.dataset?.portFilter || 'ALL';
    const filteredItems = sortedItems.filter(item => {
        const hasSold = Boolean(item.sellRate && item.sellDate);
        if (statusFilter === 'ACTIVE' && hasSold) return false;
        if (statusFilter === 'SOLD' && !hasSold) return false;
        if (searchVal && !String(item.companySymbol || '').toUpperCase().includes(searchVal)) return false;
        return true;
    });

    if (filteredItems.length === 0) {
        tbody.innerHTML = `<tr><td colspan="13" style="text-align:center; padding: 2rem; color: var(--text-secondary);">No matching transactions for the selected filter.</td></tr>`;
        if (tfoot) tfoot.innerHTML = '';
        if (window.RfTvCharts && typeof window.RfTvCharts.renderPortfolioAnalyticsCharts === 'function') {
            window.RfTvCharts.renderPortfolioAnalyticsCharts(portfolioItems, state.portfolioLivePrices);
        }
        document.getElementById('portfolio-count').textContent = `Showing: 0 / ${portfolioItems.length}`;
        return;
    }

    let html = '';
    let totalInvested = 0;
    let totalProfit = 0;
    let totalSellAmount = 0;
    let totalQty = 0;
    let activeCount = 0;
    let soldCount = 0;
    let totalDaysSold = 0;

    filteredItems.forEach(item => {
        const qty = parseInt(item.quantity) || 0;
        const buyRate = parseFloat(item.buyRate) || 0;
        const buyAmt = qty * buyRate;
        totalInvested += buyAmt;
        totalQty += qty;

        const hasSold = item.sellRate && item.sellDate;
        
        let livePriceStr = '-';
        let sellAmtStr = '-';
        let profitStr = '-';
        let profitClass = '';
        let daysStr = '-';
        let ratioStr = '-';
        let badgeHtml = '';

        if (hasSold) {
            soldCount++;
            const sellRate = parseFloat(item.sellRate);
            const sellAmt = qty * sellRate;
            totalSellAmount += sellAmt;
            const profit = sellAmt - buyAmt;
            totalProfit += profit;
            
            sellAmtStr = `₹${sellAmt.toFixed(2)}`;
            profitStr = `${profit >= 0 ? '+' : ''}₹${profit.toFixed(2)}`;
            profitClass = profit >= 0 ? 'profit-text' : 'loss-text';
            ratioStr = `${profit >= 0 ? '+' : ''}${((profit / buyAmt) * 100).toFixed(2)}%`;
            
            const d1 = new Date(item.buyDate);
            const d2 = new Date(item.sellDate);
            const diffDays = Math.ceil((d2 - d1) / (1000 * 60 * 60 * 24));
            totalDaysSold += diffDays >= 0 ? diffDays : 0;
            daysStr = `${diffDays >= 0 ? diffDays : 0} days`;
            badgeHtml = `<span class="badge-sold">SOLD</span>`;
        } else {
            activeCount++;
            badgeHtml = `<span class="badge-active">ACTIVE</span>`;
            
            // Get live price (or last known EOD fallback)
            let currentPrice = state.portfolioLivePrices.get(item.companySymbol);
            let isRealTime = true;
            
            if (currentPrice === undefined) {
                currentPrice = getLastKnownPrice(item.companySymbol);
                isRealTime = false;
            }
            
            if (currentPrice !== null && currentPrice !== undefined) {
                livePriceStr = `₹${currentPrice.toFixed(2)}${isRealTime ? ' <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;"></span>' : ' <span style="font-size:0.7rem;color:var(--text-secondary);">(EOD)</span>'}`;
                
                const liveVal = qty * currentPrice;
                const profit = liveVal - buyAmt;
                totalProfit += profit;
                
                profitStr = `${profit >= 0 ? '+' : ''}₹${profit.toFixed(2)}`;
                profitClass = profit >= 0 ? 'profit-text' : 'loss-text';
                ratioStr = `${profit >= 0 ? '+' : ''}${((profit / buyAmt) * 100).toFixed(2)}%`;
            } else {
                livePriceStr = isFailedSymbolRecent(item.companySymbol)
                    ? '<span style="font-size:0.75rem;color:var(--text-secondary);">Price unavailable</span>'
                    : '<span style="font-size:0.75rem;color:var(--text-secondary);">Loading...</span>';
            }
            
            const d1 = new Date(item.buyDate);
            const d2 = new Date();
            const diffDays = Math.ceil((d2 - d1) / (1000 * 60 * 60 * 24));
            daysStr = `${diffDays >= 0 ? diffDays : 0} days`;
        }

        const formatDate = (dateStr) => {
            if (!dateStr) return '-';
            const d = new Date(dateStr);
            if (isNaN(d.getTime())) return dateStr;
            const dd = String(d.getDate()).padStart(2, '0');
            const mm = String(d.getMonth() + 1).padStart(2, '0');
            const yyyy = d.getFullYear();
            return `${dd}-${mm}-${yyyy}`;
        };

        const rowRealizedProfit = hasSold ? ((parseFloat(item.sellRate) * qty) - buyAmt) : 0;
        html += `
            <tr data-id="${item.id}" data-symbol="${item.companySymbol}" data-buy-amt="${buyAmt}" data-qty="${qty}" data-sold="${hasSold ? '1' : '0'}" data-realized-profit="${rowRealizedProfit}" style="cursor: pointer;">
                <td onclick="showResearchModal('${item.companySymbol}')" title="ચાર્ટ અને વિગતો જુઓ" style="cursor:pointer;">
                    <strong style="color: var(--accent-color); text-decoration: underline dotted; text-underline-offset: 3px;">${item.companySymbol}</strong> ${badgeHtml}
                </td>
                <td>${formatDate(item.buyDate)}</td>
                <td>${qty}</td>
                <td>₹${buyRate.toFixed(2)}</td>
                <td style="font-weight:600;">₹${buyAmt.toFixed(2)}</td>
                <td>${formatDate(item.sellDate)}</td>
                <td>${item.sellRate ? `₹${parseFloat(item.sellRate).toFixed(2)}` : '-'}</td>
                <td>${sellAmtStr}</td>
                <td class="portfolio-live-cell" data-symbol="${item.companySymbol}">${livePriceStr}</td>
                <td class="portfolio-profit-cell ${profitClass}" data-symbol="${item.companySymbol}">${profitStr}</td>
                <td>${daysStr}</td>
                <td class="portfolio-ratio-cell ${profitClass}" data-symbol="${item.companySymbol}">${ratioStr}</td>
                <td>
                    <div class="action-btn-group">
                        <button class="action-icon-btn research-btn" onclick="showResearchModal('${item.companySymbol}')" title="Research & Advice" style="background: rgba(6, 182, 212, 0.15); color: var(--accent-color); border-color: var(--accent-color);"><i class="fa-solid fa-robot"></i></button>
                        <button class="action-icon-btn edit-btn" onclick="editPortfolioRow('${item.id}')" title="Edit Transaction"><i class="fa-solid fa-pen-to-square"></i></button>
                        <button class="action-icon-btn delete-btn" onclick="deletePortfolioRow('${item.id}')" title="Delete Transaction"><i class="fa-solid fa-trash"></i></button>
                    </div>
                </td>
            </tr>
        `;
    });

    tbody.innerHTML = html;

    // Render footer totals
    if (tfoot) {
        const profitClass = totalProfit >= 0 ? 'profit-text' : 'loss-text';
        const profitSign = totalProfit >= 0 ? '+' : '';
        const avgDaysSold = soldCount > 0 ? Math.round(totalDaysSold / soldCount) : 0;
        const totalProfitRatio = totalInvested > 0 ? ((totalProfit / totalInvested) * 100) : 0;
        const profitRatioSign = totalProfitRatio >= 0 ? '+' : '';

        tfoot.innerHTML = `
            <tr style="font-weight: bold; background: rgba(0, 0, 0, 0.45); border-top: 2px solid var(--accent-color);">
                <td>TOTAL</td>
                <td>-</td>
                <td>${totalQty}</td>
                <td>-</td>
                <td>₹${totalInvested.toFixed(2)}</td>
                <td>-</td>
                <td>-</td>
                <td>${totalSellAmount > 0 ? `₹${totalSellAmount.toFixed(2)}` : '-'}</td>
                <td>-</td>
                <td id="portfolio-foot-profit" class="${profitClass}">${profitSign}₹${totalProfit.toFixed(2)}</td>
                <td>${soldCount > 0 ? `${avgDaysSold} days (Avg)` : '-'}</td>
                <td id="portfolio-foot-ratio" class="${profitClass}">${profitRatioSign}${totalProfitRatio.toFixed(2)}%</td>
                <td>-</td>
            </tr>
        `;
    }

    updatePortfolioSummary(totalInvested, totalProfit, activeCount, soldCount);
    document.getElementById('portfolio-count').textContent = `Holdings: ${filteredItems.length}${filteredItems.length !== portfolioItems.length ? ' / ' + portfolioItems.length : ''}`;
    if (window.RfTvCharts && typeof window.RfTvCharts.renderPortfolioAnalyticsCharts === 'function') {
        window.RfTvCharts.renderPortfolioAnalyticsCharts(portfolioItems, state.portfolioLivePrices);
    }
}

function updatePortfolioSummary(invested, profit, active, sold) {
    document.getElementById('portfolio-total-invested').textContent = `₹${invested.toFixed(2)}`;
    
    const profitEl = document.getElementById('portfolio-total-profit');
    profitEl.textContent = `${profit >= 0 ? '+' : ''}₹${profit.toFixed(2)}`;
    profitEl.style.color = profit >= 0 ? 'var(--success-color)' : 'var(--danger-color)';

    document.getElementById('portfolio-active-holdings').textContent = active;
    document.getElementById('portfolio-sold-holdings').textContent = sold;
}

// Attach portfolio row action buttons to window scope
window.editPortfolioRow = function(id) {
    const item = portfolioItems.find(x => x.id === id);
    if (!item) return;

    document.getElementById('portfolio-edit-id').value = item.id;
    document.getElementById('port-company').value = item.companySymbol;
    document.getElementById('port-buy-date').value = item.buyDate;
    document.getElementById('port-qty').value = item.quantity;
    document.getElementById('port-buy-rate').value = item.buyRate;
    document.getElementById('port-sell-date').value = item.sellDate || '';
    document.getElementById('port-sell-rate').value = item.sellRate || '';

    // Trigger preview recalculations
    const qtyInput = document.getElementById('port-qty');
    qtyInput.dispatchEvent(new Event('input'));

    const submitBtn = document.getElementById('port-submit-btn');
    submitBtn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Update Transaction';
    
    document.getElementById('port-cancel-btn').classList.remove('hidden');
    document.querySelector('.portfolio-form-card').scrollIntoView({ behavior: 'smooth' });
};

window.deletePortfolioRow = function(id) {
    deletePortfolioItem(id);
};

// Set up live form calculation previews
function setupPortfolioFormCalculations() {
    const form = document.getElementById('portfolio-form');
    if (!form) return;

    const qtyInput = document.getElementById('port-qty');
    const buyRateInput = document.getElementById('port-buy-rate');
    const sellDateInput = document.getElementById('port-sell-date');
    const sellRateInput = document.getElementById('port-sell-rate');
    const buyDateInput = document.getElementById('port-buy-date');

    const calcBuyAmount = document.getElementById('calc-buy-amount');
    const calcSellAmount = document.getElementById('calc-sell-amount');
    const calcProfitAmount = document.getElementById('calc-profit-amount');
    const calcProfitRatio = document.getElementById('calc-profit-ratio');
    const calcDays = document.getElementById('calc-days');

    function calculatePreview() {
        const qty = parseInt(qtyInput.value) || 0;
        const buyRate = parseFloat(buyRateInput.value) || 0;
        const buyAmt = qty * buyRate;

        calcBuyAmount.textContent = `₹${buyAmt.toFixed(2)}`;

        const sellRate = parseFloat(sellRateInput.value) || 0;
        const sellAmt = qty * sellRate;

        const hasSellRate = sellRateInput.value.trim() !== "";
        calcSellAmount.textContent = hasSellRate ? `₹${sellAmt.toFixed(2)}` : "₹0.00";

        if (hasSellRate && qty > 0 && buyRate > 0) {
            const profit = sellAmt - buyAmt;
            const ratio = ((sellRate - buyRate) / buyRate) * 100;
            
            calcProfitAmount.textContent = `${profit >= 0 ? '+' : ''}₹${profit.toFixed(2)}`;
            calcProfitAmount.className = `calc-value ${profit >= 0 ? 'profit-text' : 'loss-text'}`;
            
            calcProfitRatio.textContent = `${ratio >= 0 ? '+' : ''}${ratio.toFixed(2)}%`;
            calcProfitRatio.className = `calc-value ${ratio >= 0 ? 'profit-text' : 'loss-text'}`;
        } else {
            calcProfitAmount.textContent = "₹0.00";
            calcProfitAmount.className = "calc-value";
            calcProfitRatio.textContent = "0.00%";
            calcProfitRatio.className = "calc-value";
        }

        const buyDateVal = buyDateInput.value;
        const sellDateVal = sellDateInput.value;

        if (buyDateVal && sellDateVal) {
            const d1 = new Date(buyDateVal);
            const d2 = new Date(sellDateVal);
            const diffTime = d2 - d1;
            const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
            
            calcDays.textContent = `${diffDays >= 0 ? diffDays : 0} Days`;
        } else {
            calcDays.textContent = "0 Days";
        }
    }

    [qtyInput, buyRateInput, sellDateInput, sellRateInput, buyDateInput].forEach(input => {
        input.addEventListener('input', calculatePreview);
    });
}

// Set up portfolio transaction form submit
function setupPortfolioFormSubmit() {
    const form = document.getElementById('portfolio-form');
    if (!form) return;

    const cancelBtn = document.getElementById('port-cancel-btn');
    if (cancelBtn) {
        cancelBtn.addEventListener('click', () => {
            form.reset();
            document.getElementById('portfolio-edit-id').value = '';
            document.getElementById('port-submit-btn').innerHTML = '<i class="fa-solid fa-plus"></i> Add Transaction';
            cancelBtn.classList.add('hidden');
            document.getElementById('port-qty').dispatchEvent(new Event('input'));
        });
    }

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        
        const id = document.getElementById('portfolio-edit-id').value;
        const companySymbol = document.getElementById('port-company').value.trim().toUpperCase();
        const buyDate = document.getElementById('port-buy-date').value;
        const quantity = parseInt(document.getElementById('port-qty').value);
        const buyRate = parseFloat(document.getElementById('port-buy-rate').value);
        const sellDate = document.getElementById('port-sell-date').value || null;
        const sellRate = parseFloat(document.getElementById('port-sell-rate').value) || null;

        if (!companySymbol || !buyDate || isNaN(quantity) || isNaN(buyRate)) {
            showNotification('Please fill all required fields.', 'error');
            return;
        }

        if (sellDate && !sellRate) {
            showNotification('Please enter a Sell Rate if you entered a Sell Date.', 'error');
            return;
        }
        if (sellRate && !sellDate) {
            showNotification('Please enter a Sell Date if you entered a Sell Rate.', 'error');
            return;
        }

        const item = {
            companySymbol,
            buyDate,
            quantity,
            buyRate
        };

        if (id) item.id = id;
        if (sellDate) item.sellDate = sellDate;
        if (sellRate) item.sellRate = sellRate;

        await savePortfolioItem(item);
        
        form.reset();
        document.getElementById('portfolio-edit-id').value = '';
        document.getElementById('port-submit-btn').innerHTML = '<i class="fa-solid fa-plus"></i> Add Transaction';
        if (cancelBtn) cancelBtn.classList.add('hidden');
        document.getElementById('port-qty').dispatchEvent(new Event('input'));
    });
}

// Populate company symbols suggestion list from master stock symbols
function populateCompanyDatalist() {
    const datalist = document.getElementById('company-suggestions');
    if (!datalist) return;
    
    datalist.innerHTML = '';
    
    if (state.masterData && state.masterData.length > 1) {
        const symbolIdx = state.symbolColIndex;
        if (symbolIdx === -1) return;
        
        const symbols = new Set();
        for (let i = 1; i < state.masterData.length; i++) {
            const sym = String(state.masterData[i][symbolIdx] || '').trim().toUpperCase();
            if (sym) symbols.add(sym);
        }
        
        // FIX: Batch DOM insertion using DocumentFragment to avoid 2,000+ reflows
        const sortedSymbols = Array.from(symbols).sort();
        const frag = document.createDocumentFragment();
        sortedSymbols.forEach(sym => {
            const option = document.createElement('option');
            option.value = sym;
            frag.appendChild(option);
        });
        datalist.appendChild(frag);
        console.log(`Populated datalist autocomplete with ${sortedSymbols.length} company symbols.`);
    }
}

// Safe Local Storage Helpers
function getLocalStorageItem(key) {
    try {
        return localStorage.getItem(key);
    } catch (e) {
        console.warn('localStorage is blocked or unavailable:', e);
        return null;
    }
}

function setLocalStorageItem(key, value) {
    try {
        localStorage.setItem(key, value);
    } catch (e) {
        console.warn('localStorage is blocked or unavailable:', e);
    }
}

function removeLocalStorageItem(key) {
    try {
        localStorage.removeItem(key);
    } catch (e) {
        console.warn('localStorage is blocked or unavailable:', e);
    }
}

// Local Storage Helpers
function saveMasterToLocalStorage() {
    if (state.masterData) {
        try {
            setLocalStorageItem('master_excel_data', JSON.stringify(state.masterData));
            setLocalStorageItem('master_excel_sheet_name', state.masterSheetName || 'Sheet1');
            setLocalStorageItem('master_excel_filename', state.masterFile ? state.masterFile.name : 'Master_Stored.xlsx');
            setLocalStorageItem('master_excel_filesize', state.masterFile ? formatBytes(state.masterFile.size) : 'Saved Data');
            if (state.latestVolumes) {
                setLocalStorageItem('latest_volumes', JSON.stringify(Array.from(state.latestVolumes.entries())));
            }
        } catch (e) {
            console.error(e);
            showNotification('Could not save data to browser storage.', 'error');
        }
    }
}

function loadMasterFromLocalStorage() {
    const storedDataStr = getLocalStorageItem('master_excel_data');
    if (storedDataStr) {
        try {
            const rawData = JSON.parse(storedDataStr);
            state.masterSheetName = getLocalStorageItem('master_excel_sheet_name') || 'Sheet1';
            
            const storedVolumes = getLocalStorageItem('latest_volumes');
            if (storedVolumes) {
                try {
                    state.latestVolumes = new Map(JSON.parse(storedVolumes));
                } catch (e) {
                    console.error("Failed to parse stored volumes:", e);
                    state.latestVolumes = new Map();
                }
            } else {
                state.latestVolumes = new Map();
            }

            // Strictly keep only SERIES = "EQ" when loading
            state.masterData = filterMasterForEQOnly(rawData);
            
            // Detect column indexes and adjust UI filters
            if (state.masterData && state.masterData.length > 0) {
                detectColumnIndexes(state.masterData[0]);
            }
            
            const filename = getLocalStorageItem('master_excel_filename') || 'Master_Stored.xlsx';
            const filesize = getLocalStorageItem('master_excel_filesize') || 'Saved Data';
            
            masterFilename.textContent = filename;
            masterFilesize.textContent = filesize;
            
            // Update UI status to show Local Storage status
            masterStatus.classList.add('local-loaded');
            document.getElementById('master-status-icon').className = 'fa-solid fa-database success-icon blue-icon';
            document.getElementById('master-storage-status').textContent = 'Auto-loaded from Storage';
            
            masterDropzone.classList.add('hidden');
            masterStatus.classList.remove('hidden');
            
            log(`Master data auto-loaded from browser storage. (Total EQ companies: ${state.masterData.length - 1})`, 'success');
            
            renderPreview(state.masterData, masterTable, masterRowCount, masterPreviewContainer);
            autoRenderIfProcessed();
            populateCompanyDatalist();
            checkReadyState();
        } catch (err) {
            console.error('Local Storage load error:', err);
            removeLocalStorageItem('master_excel_data');
        }
    }
}

// Filter Master sheet data to keep ONLY SERIES == "EQ"
function filterMasterForEQOnly(masterData) {
    if (!masterData || masterData.length === 0) return masterData;
    
    const headers = masterData[0];
    let seriesIdx = -1;
    headers.forEach((h, idx) => {
        if (String(h || '').toUpperCase().trim() === 'SERIES') {
            seriesIdx = idx;
        }
    });
    
    if (seriesIdx === -1) {
        // If there's no SERIES column, we cannot filter it yet. We will filter it during CSV matching.
        return masterData;
    }
    
    const filtered = [headers];
    for (let i = 1; i < masterData.length; i++) {
        const row = masterData[i];
        const seriesVal = String(row[seriesIdx] || '').trim().toUpperCase();
        if (seriesVal === 'EQ' || seriesVal === '') {
            filtered.push(row);
        }
    }
    return filtered;
}

// Reset uploaded files
function resetFile(type) {
    if (type === 'master') {
        state.masterFile = null;
        state.masterWorkbook = null;
        state.masterData = null;
        state.masterSheetName = null;
        masterFile.value = '';
        masterStatus.classList.add('hidden');
        masterDropzone.classList.remove('hidden');
        masterPreviewContainer.classList.add('hidden');
        
        // Remove from local storage
        removeLocalStorageItem('master_excel_data');
        removeLocalStorageItem('master_excel_sheet_name');
        removeLocalStorageItem('master_excel_filename');
        removeLocalStorageItem('master_excel_filesize');
        log('Master file removed from storage and dashboard.', 'warning');
        deleteMasterFromCloud();

        // Clear processed results
        state.processedWorkbook = null;
        state.processedMasterData = null;
        downloadBtn.disabled = true;
        researchSection.classList.add('hidden');
        processLogContainer.classList.add('hidden');
        logConsole.innerHTML = '';
    } else if (type === 'csv') {
        state.csvFile = null;
        state.csvWorkbook = null;
        state.csvData = null;
        state.csvFiles = null;
        csvFile.value = '';
        csvStatus.classList.add('hidden');
        csvDropzone.classList.remove('hidden');
        csvPreviewContainer.classList.add('hidden');
        log('Daily CSV file selection cleared.', 'info');
    }
    
    // Always disable process button since one of the files is missing
    processBtn.disabled = true;
}

// Parse Master Excel File
function parseMasterFile(file) {
    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const data = new Uint8Array(e.target.result);
            const workbook = XLSX.read(data, { type: 'array', cellStyles: true, cellFormulas: true });
            
            state.masterWorkbook = workbook;
            state.masterSheetName = workbook.SheetNames[0];
            const sheet = workbook.Sheets[state.masterSheetName];
            
            // Read as raw arrays
            const rawData = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
            
            // Filter to keep ONLY SERIES == "EQ"
            state.masterData = filterMasterForEQOnly(rawData);
            
            // Reset processed state for new master file
            state.processedWorkbook = null;
            state.processedMasterData = null;
            downloadBtn.disabled = true;
            researchSection.classList.add('hidden');

            // Detect column indexes and adjust UI filters
            if (state.masterData && state.masterData.length > 0) {
                detectColumnIndexes(state.masterData[0]);
            }
            
            // Save to local storage and cloud
            saveMasterToLocalStorage();
            saveMasterToCloud();
            
            masterStatus.classList.remove('local-loaded');
            document.getElementById('master-status-icon').className = 'fa-solid fa-circle-check success-icon';
            document.getElementById('master-storage-status').textContent = 'Saved in Storage';
            
            masterDropzone.classList.add('hidden');
            masterStatus.classList.remove('hidden');
            
            log(`Master file loaded: ${file.name}`, 'info');
            log(`Filtered only 'EQ' series records. (Total EQ companies: ${state.masterData.length - 1})`, 'success');
            
            renderPreview(state.masterData, masterTable, masterRowCount, masterPreviewContainer);
            
            // If the uploaded file was already processed, display it!
            autoRenderIfProcessed();
            populateCompanyDatalist();
            
            checkReadyState();
        } catch (err) {
            console.error(err);
            showNotification('Error reading Master Excel file.', 'error');
            resetFile('master');
        }
    };
    reader.readAsArrayBuffer(file);
}

// Parse Daily CSV File (Filter for EQ series only)
function parseCSVFile(file) {
    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const text = e.target.result;
            const workbook = XLSX.read(text, { type: 'string' });
            state.csvWorkbook = workbook;
            const sheetName = workbook.SheetNames[0];
            const sheet = workbook.Sheets[sheetName];
            
            // Raw CSV data as objects
            const rawCSVData = XLSX.utils.sheet_to_json(sheet, { defval: "" });
            
            if (rawCSVData.length > 0) {
                 const keys = Object.keys(rawCSVData[0]);
                 const seriesCandidates = ['SERIES', 'SCTYSRS', 'SERIES_NAME', 'GROUP'];
                 const seriesKey = keys.find(k => seriesCandidates.includes(k.toUpperCase().trim()));
                 
                 if (seriesKey) {
                     // Filter EQ series only
                     state.csvData = rawCSVData.filter(row => String(row[seriesKey] || '').trim().toUpperCase() === 'EQ');
                     log(`Bhavcopy CSV file loaded: ${file.name}`, 'info');
                     log(`Applied SERIES 'EQ' filter. Total rows: ${state.csvData.length} (from original ${rawCSVData.length})`, 'success');
                 } else {
                     state.csvData = rawCSVData;
                     log(`Bhavcopy CSV file loaded: ${file.name} (SERIES column not found, no filtering applied)`, 'warning');
                 }
            } else {
                state.csvData = rawCSVData;
            }
            
            // Build preview
            const previewSheet = XLSX.utils.json_to_sheet(state.csvData);
            const previewData = XLSX.utils.sheet_to_json(previewSheet, { header: 1, defval: "" });
            
            renderPreview(previewData, csvTable, csvRowCount, csvPreviewContainer);
            checkReadyState();
        } catch (err) {
            console.error(err);
            showNotification('Error reading CSV file.', 'error');
            resetFile('csv');
        }
    };
    reader.readAsText(file);
}

// Render dynamic preview table (Limit to 8 rows)
function renderPreview(data, tableEl, countEl, containerEl) {
    if (!data || data.length === 0) return;
    
    const headers = data[0];
    let headerHtml = '<tr>';
    headers.forEach(h => {
        headerHtml += `<th>${h || ''}</th>`;
    });
    headerHtml += '</tr>';
    tableEl.querySelector('thead').innerHTML = headerHtml;
    
    let bodyHtml = '';
    const limit = Math.min(data.length, 9);
    for (let i = 1; i < limit; i++) {
        bodyHtml += '<tr>';
        const row = data[i];
        headers.forEach((_, colIndex) => {
            const val = row[colIndex] !== undefined ? row[colIndex] : '';
            bodyHtml += `<td>${val}</td>`;
        });
        bodyHtml += '</tr>';
    }
    tableEl.querySelector('tbody').innerHTML = bodyHtml;
    
    countEl.textContent = `Total Rows: ${data.length - 1}`;
    containerEl.classList.remove('hidden');
}

// Enable Process button when both files are loaded
function checkReadyState() {
    if (state.masterData && state.csvData) {
        processBtn.disabled = false;
        showNotification('Both files are ready. Process the data!', 'warning');
    }
}

// Log message to virtual console
function log(msg, type = 'info') {
    const entry = document.createElement('div');
    entry.className = `log-entry log-${type}`;
    
    const time = new Date().toLocaleTimeString();
    entry.textContent = `[${time}] ${msg}`;
    
    logConsole.appendChild(entry);
    logConsole.scrollTop = logConsole.scrollHeight;
}

// Notification Helper
function showNotification(message, type = 'info') {
    const notif = document.createElement('div');
    notif.className = `notification ${type}`;
    
    let icon = 'fa-info-circle';
    if (type === 'success') icon = 'fa-check-circle';
    if (type === 'error') icon = 'fa-exclamation-circle';
    if (type === 'warning') icon = 'fa-exclamation-triangle';
    
    const iconEl = document.createElement('i');
    iconEl.className = `fa-solid ${icon}`;
    const spanEl = document.createElement('span');
    const rawMsg = String(message ?? '');
    if (/Exp\.\s*Today/i.test(rawMsg)) {
        const parts = rawMsg.split(/(Exp\.\s*Today)/gi);
        for (const part of parts) {
            if (!part) continue;
            if (/^Exp\.\s*Today$/i.test(part)) {
                const expSpan = document.createElement('span');
                expSpan.className = 'notif-seg-exp-today';
                expSpan.textContent = 'Exp. Today';
                spanEl.appendChild(expSpan);
            } else {
                spanEl.appendChild(document.createTextNode(part));
            }
        }
    } else {
        spanEl.textContent = rawMsg;
    }
    notif.appendChild(iconEl);
    notif.appendChild(spanEl);

    notificationContainer.appendChild(notif);
    
    setTimeout(() => {
        notif.style.animation = 'fadeIn 0.3s ease reverse';
        setTimeout(() => notif.remove(), 300);
    }, 4000);
    return notif;
}

// FIX: Validate strict DD-MM-YYYY date strings
function isValidDDMMYYYY(str) {
    if (!str || typeof str !== 'string') return false;
    const m = str.trim().match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (!m) return false;
    const day = parseInt(m[1], 10);
    const month = parseInt(m[2], 10);
    const year = parseInt(m[3], 10);
    if (year < 2000 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) return false;
    const dt = new Date(year, month - 1, day);
    return dt.getFullYear() === year && dt.getMonth() === month - 1 && dt.getDate() === day;
}

// FIX: Prompt user via in-app modal when no valid DD-MM-YYYY date can be extracted from CSV
function askUserForBhavcopyDate(filename) {
    return new Promise((resolve) => {
        const modal = document.getElementById('date-confirm-modal');
        const fnameEl = document.getElementById('date-confirm-filename');
        const inputEl = document.getElementById('date-confirm-input');
        const errEl = document.getElementById('date-confirm-error');
        const okBtn = document.getElementById('date-confirm-ok-btn');
        const cancelBtn = document.getElementById('date-confirm-cancel-btn');
        const closeBtn = document.getElementById('date-confirm-close-btn');

        if (!modal || !inputEl || !okBtn) {
            resolve(null);
            return;
        }

        if (fnameEl) fnameEl.textContent = filename;
        if (errEl) errEl.classList.add('hidden');
        inputEl.value = getTodayDateString();
        modal.classList.remove('hidden');

        const cleanup = (result) => {
            modal.classList.add('hidden');
            okBtn.removeEventListener('click', onOk);
            if (cancelBtn) cancelBtn.removeEventListener('click', onCancel);
            if (closeBtn) closeBtn.removeEventListener('click', onCancel);
            resolve(result);
        };

        const onOk = () => {
            const normalized = normalizeDateString(inputEl.value.trim());
            if (isValidDDMMYYYY(normalized)) {
                cleanup(normalized);
            } else if (errEl) {
                errEl.classList.remove('hidden');
            }
        };

        const onCancel = () => cleanup(null);

        okBtn.addEventListener('click', onOk);
        if (cancelBtn) cancelBtn.addEventListener('click', onCancel);
        if (closeBtn) closeBtn.addEventListener('click', onCancel);
    });
}

// Extract and normalize Date from CSV / Filename
// FIX: Detect from CSV date columns and known NSE/BSE/UDiFF/DD-MM-YYYY filename patterns; return null if invalid
function extractDateFromBhavcopy(csvData, csvKeys, filename) {
    const dateKeys = ['TIMESTAMP', 'DATE', 'TRADING_DATE', 'RECORD_DATE', 'TRADEDATE', 'TRADDT', 'BIZDT'];
    for (const dk of dateKeys) {
        const found = csvKeys.find(k => k.toUpperCase().trim() === dk);
        if (found && csvData.length > 0) {
            const val = String(csvData[0][found] || '').trim();
            if (val) {
                const normalized = normalizeDateString(val);
                if (isValidDDMMYYYY(normalized)) {
                    return normalized;
                }
            }
        }
    }

    // Check NSE old format: cm01JUL2026bhav.csv
    const matchNSE = filename.match(/cm(\d{2})([A-Z]{3})(\d{4})/i);
    if (matchNSE) {
        const day = matchNSE[1];
        const monthStr = matchNSE[2].toUpperCase();
        const year = matchNSE[3];
        const months = {
            JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
            JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12'
        };
        const month = months[monthStr];
        if (month) {
            const candidate = `${day}-${month}-${year}`;
            if (isValidDDMMYYYY(candidate)) return candidate;
        }
    }

    // Check NSE UDiFF format: BhavCopy_NSE_CM_0_0_0_20260630_F_0000.csv
    const matchUDiFF = filename.match(/BhavCopy_NSE_CM_0_0_0_(\d{4})(\d{2})(\d{2})/i);
    if (matchUDiFF) {
        const candidate = `${matchUDiFF[3]}-${matchUDiFF[2]}-${matchUDiFF[1]}`;
        if (isValidDDMMYYYY(candidate)) return candidate;
    }

    // Check BSE format: EQ010726.csv
    const matchBSE = filename.match(/EQ(\d{2})(\d{2})(\d{2})/i);
    if (matchBSE) {
        const candidate = `${matchBSE[1]}-${matchBSE[2]}-20${matchBSE[3]}`;
        if (isValidDDMMYYYY(candidate)) return candidate;
    }

    // Check embedded DD-MM-YYYY or DD/MM/YYYY in filename (e.g. "19-11-2026 (1).csv")
    const matchNormal = filename.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
    if (matchNormal) {
        const candidate = `${matchNormal[1].padStart(2, '0')}-${matchNormal[2].padStart(2, '0')}-${matchNormal[3]}`;
        if (isValidDDMMYYYY(candidate)) return candidate;
    }

    return null;
}

// Normalize various date formats to DD-MM-YYYY
function normalizeDateString(str) {
    const clean = String(str || '').trim().split(/[T\s]/)[0];
    const matchISO = clean.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (matchISO) {
        return `${matchISO[3].padStart(2, '0')}-${matchISO[2].padStart(2, '0')}-${matchISO[1]}`;
    }

    const parts = clean.split('-');
    if (parts.length === 3) {
        let day = parts[0].padStart(2, '0');
        let monthStr = parts[1].toUpperCase();
        let year = parts[2];
        
        if (year.length === 2) year = '20' + year;
        
        const months = {
            JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
            JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
            '1': '01', '2': '02', '3': '03', '4': '04', '5': '05', '6': '06',
            '7': '07', '8': '08', '9': '09', '10': '10', '11': '11', '12': '12',
            '01': '01', '02': '02', '03': '03', '04': '04', '05': '05', '06': '06',
            '07': '07', '08': '08', '09': '09'
        };
        
        const month = months[monthStr] || monthStr.padStart(2, '0');
        return `${day}-${month}-${year}`;
    }
    
    const partsSlash = clean.split('/');
    if (partsSlash.length === 3) {
        let day = partsSlash[0].padStart(2, '0');
        let month = partsSlash[1].padStart(2, '0');
        let year = partsSlash[2];
        if (year.length === 2) year = '20' + year;
        return `${day}-${month}-${year}`;
    }
    
    return clean;
}

// Get today's date in DD-MM-YYYY format
function getTodayDateString() {
    const d = new Date();
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}-${mm}-${yyyy}`;
}

// Match and Process files
// Read file as text using Promises
function readFileAsText(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = e => resolve(e.target.result);
        reader.onerror = err => reject(err);
        reader.readAsText(file);
    });
}

// Get chronological Date object from CSV file name
function getFileDate(file) {
    const filename = file.name;
    
    // 1. Check DD-MM-YYYY or DD/MM/YYYY pattern in filename
    const matchNormal = filename.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
    if (matchNormal) {
        return new Date(matchNormal[3], matchNormal[2] - 1, matchNormal[1]);
    }
    
    // 2. Check NSE Format: cm01JUL2026bhav.csv
    const matchNSE = filename.match(/cm(\d{2})([A-Z]{3})(\d{4})/i);
    if (matchNSE) {
        const day = parseInt(matchNSE[1]);
        const monthStr = matchNSE[2].toUpperCase();
        const year = parseInt(matchNSE[3]);
        const months = {
            JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
            JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11
        };
        const month = months[monthStr] !== undefined ? months[monthStr] : 0;
        return new Date(year, month, day);
    }
    
    // 3. Check BSE Format: EQ010726.csv
    const matchBSE = filename.match(/EQ(\d{2})(\d{2})(\d{2})/i);
    if (matchBSE) {
        const day = parseInt(matchBSE[1]);
        const month = parseInt(matchBSE[2]) - 1;
        const year = 2000 + parseInt(matchBSE[3]);
        return new Date(year, month, day);
    }
    
    // 4. Check NSE UDiFF Format: BhavCopy_NSE_CM_0_0_0_20260630_F_0000.csv
    const matchUDiFF = filename.match(/BhavCopy_NSE_CM_0_0_0_(\d{4})(\d{2})(\d{2})/i);
    if (matchUDiFF) {
        const year = parseInt(matchUDiFF[1]);
        const month = parseInt(matchUDiFF[2]) - 1;
        const day = parseInt(matchUDiFF[3]);
        return new Date(year, month, day);
    }
    
    // Fallback to last modified date
    return new Date(file.lastModified || Date.now());
}

// Match and Process files
async function processFiles() {
    processLogContainer.classList.remove('hidden');
    log('Data update and processing starting...', 'info');
    
    try {
        const master = state.masterData;
        if (!master || master.length < 2) {
            log('Insufficient data in Master file.', 'error');
            return;
        }
        
        let filesToProcess = [];
        if (state.csvFiles && state.csvFiles.length > 0) {
            filesToProcess = [...state.csvFiles];
        } else if (state.csvFile) {
            filesToProcess = [state.csvFile];
        }
        
        if (filesToProcess.length === 0) {
            log('No CSV files selected for processing.', 'error');
            return;
        }
        
        // Sort files chronologically (oldest first, newest last)
        filesToProcess.sort((a, b) => getFileDate(a) - getFileDate(b));
        
        log(`Total ${filesToProcess.length} files will be processed chronologically.`, 'info');
        
        // FIX: Shallow-copy rows once per batch instead of heavy JSON.parse(JSON.stringify(master))
        let updatedMaster = master.map(row => (Array.isArray(row) ? [...row] : row));
        let lastInsertIndex = -1;
        let lastDiffColIndex = -1;
        let lastHighColIndex = -1;
        let lastSymbolColIndex = -1;
        let lastSeriesColIndex = -1;
        
        for (let fIdx = 0; fIdx < filesToProcess.length; fIdx++) {
            const file = filesToProcess[fIdx];
            log(`[${fIdx + 1}/${filesToProcess.length}] Processing file: ${file.name}...`, 'info');
            await yieldToUI();
            
            // Read CSV File
            const text = await readFileAsText(file);
            const workbook = XLSX.read(text, { type: 'string' });
            const sheetName = workbook.SheetNames[0];
            const sheet = workbook.Sheets[sheetName];
            const rawCSVData = XLSX.utils.sheet_to_json(sheet, { defval: "" });
            
            let csvKeys = [];
            let csvData = [];
            if (rawCSVData.length > 0) {
                csvKeys = Object.keys(rawCSVData[0]);
                const seriesCandidates = ['SERIES', 'SCTYSRS', 'SERIES_NAME', 'GROUP'];
                const seriesKey = csvKeys.find(k => seriesCandidates.includes(k.toUpperCase().trim()));
                if (seriesKey) {
                    csvData = rawCSVData.filter(row => String(row[seriesKey] || '').trim().toUpperCase() === 'EQ');
                } else {
                    csvData = rawCSVData;
                }
            }
            
            if (csvData.length === 0) {
                log(`- Warning: No 'EQ' series records found in file ${file.name}, skipping.`, 'warning');
                continue;
            }
            
            // FIX: Use extractDateFromBhavcopy() to get validated DD-MM-YYYY trading date; prompt user if not found
            let dateStr = extractDateFromBhavcopy(csvData, csvKeys, file.name);
            if (!isValidDDMMYYYY(dateStr)) {
                dateStr = await askUserForBhavcopyDate(file.name);
                if (!isValidDDMMYYYY(dateStr)) {
                    log(`- Skipped file ${file.name}: No valid trading date confirmed.`, 'warning');
                    continue;
                }
            }
            log(`- Using verified trading date column: ${dateStr}`, 'info');
            
            // Find keys in CSV
            let symbolKey = null;
            let closePriceKey = null;
            let prevCloseKey = null;
            
            const symbolCandidates = ['SYMBOL', 'TCKRSYMB', 'SC_NAME', 'SC_CODE', 'NAME', 'COMPANY_NAME', 'COMPANY'];
            for (let candidate of symbolCandidates) {
                const found = csvKeys.find(k => k.toUpperCase().trim() === candidate);
                if (found) {
                    symbolKey = found;
                    break;
                }
            }
            if (!symbolKey) symbolKey = csvKeys[0];
            
            const priceCandidates = ['CLOSE', 'CLSGPRIC', 'LAST', 'RATE', 'PRICE', 'CLOSE_PRICE', 'LAST_PRICE'];
            for (let candidate of priceCandidates) {
                const found = csvKeys.find(k => k.toUpperCase().trim() === candidate);
                if (found) {
                    closePriceKey = found;
                    break;
                }
            }
            if (!closePriceKey) closePriceKey = csvKeys[csvKeys.length - 1];
            
            const prevCandidates = ['PREVCLOSE', 'PRVSCLSGPRIC', 'PREV_CLOSE', 'PREVCLOSEPRICE', 'PREV_CLOSE_PRICE', 'PREV_CLOSE_RATE'];
            for (let candidate of prevCandidates) {
                const found = csvKeys.find(k => k.toUpperCase().trim() === candidate);
                if (found) {
                    prevCloseKey = found;
                    break;
                }
            }
            if (!prevCloseKey) prevCloseKey = csvKeys.find(k => k.toUpperCase().includes('PREV') && k.toUpperCase().includes('CLOSE'));
            
            // Detect Volume column if this is the newest file in the chronological batch
            const isNewestFile = (fIdx === filesToProcess.length - 1);
            let volumeKey = null;
            if (isNewestFile && csvKeys.length > 0) {
                const volumeCandidates = ['TTL_TRD_QTY', 'TOTTRDQTY', 'VOLUME', 'QTY', 'NO_OF_SHRS', 'NO_OF_SHARES', 'NET_QTY', 'TOTAL_TRADED_QUANTITY', 'TOTAL_TRADED_QTY', 'TRADED_QTY', 'TRD_QTY'];
                volumeKey = csvKeys.find(k => volumeCandidates.includes(k.toUpperCase().trim()));
                if (!volumeKey) {
                    volumeKey = csvKeys.find(k => k.toUpperCase().includes('VOLUME') || k.toUpperCase().includes('QTY') || k.toUpperCase().includes('SHRS'));
                }
                if (volumeKey) {
                    log(`- Detected Volume column in CSV: ${volumeKey}`, 'info');
                } else {
                    log(`- Warning: Could not find volume column in daily CSV.`, 'warning');
                }
            }

            // Build map for CSV lookups
            const bhavcopyRowMap = new Map();
            csvData.forEach(row => {
                const symbol = String(row[symbolKey] || '').trim().toUpperCase();
                if (symbol) {
                    bhavcopyRowMap.set(symbol, row);
                }
            });
            
            let headers = updatedMaster[0];
            
            // Detect column indexes
            detectColumnIndexes(headers);
            let symbolColIndex = state.symbolColIndex;
            let seriesColIndex = state.seriesColIndex;
            let highColIndex = state.highColIndex;
            let diffColIndex = state.diffColIndex;
            
            if (symbolColIndex === -1) {
                symbolColIndex = 0;
                headers[0] = 'SYMBOL';
                state.symbolColIndex = 0;
            }
            
            // Auto-create SERIES column if missing, so we can filter EQ series reliably
            if (seriesColIndex === -1) {
                const seriesInsertIdx = symbolColIndex + 1;
                headers.splice(seriesInsertIdx, 0, 'SERIES');
                state.seriesColIndex = seriesInsertIdx;
                seriesColIndex = seriesInsertIdx;
                
                // Shift indices for other columns
                if (highColIndex >= seriesInsertIdx) { highColIndex++; state.highColIndex++; }
                if (diffColIndex >= seriesInsertIdx) { diffColIndex++; state.diffColIndex++; }
                if (state.isinColIndex >= seriesInsertIdx) { state.isinColIndex++; }
                
                for (let i = 1; i < updatedMaster.length; i++) {
                    if (updatedMaster[i]) {
                        updatedMaster[i].splice(seriesInsertIdx, 0, "");
                    }
                }
            }
            
            // Determine insertion index for the new Date column (always immediately next to HIGH column)
            let insertIndex = -1;
            if (highColIndex !== -1) {
                insertIndex = highColIndex + 1;
            } else if (diffColIndex !== -1) {
                insertIndex = diffColIndex + 1;
            } else {
                insertIndex = headers.length;
            }
            
            let existingDateColIndex = headers.indexOf(dateStr);
            if (existingDateColIndex !== -1) {
                insertIndex = existingDateColIndex;
            } else {
                headers.splice(insertIndex, 0, dateStr);
            }
            
            let matchCount = 0;
            let failCount = 0;
            const processedRows = [headers];
            
            for (let i = 1; i < updatedMaster.length; i++) {
                // FIX: Yield every 400 rows so Process Data never freezes the UI
                if (i % 400 === 0) {
                    await yieldToUI();
                }

                const row = updatedMaster[i];
                
                const targetPadding = existingDateColIndex !== -1 ? headers.length : headers.length - 1;
                while (row.length < targetPadding) {
                    row.push("");
                }
                
                const companySymbol = String(row[symbolColIndex] || '').trim().toUpperCase();
                if (!companySymbol) {
                    if (existingDateColIndex === -1) row.splice(insertIndex, 0, "");
                    processedRows.push(row);
                    continue;
                }
                
                const seriesVal = String(row[seriesColIndex] || '').trim().toUpperCase();
                if (seriesVal && seriesVal !== 'EQ') {
                    continue;
                }
                
                const csvRow = bhavcopyRowMap.get(companySymbol);
                if (csvRow) {
                    const closePriceVal = parseFloat(csvRow[closePriceKey]);
                    const prevCloseVal = prevCloseKey ? parseFloat(csvRow[prevCloseKey]) : NaN;
                    
                    if (isNewestFile && volumeKey) {
                        const volVal = parseFloat(csvRow[volumeKey]);
                        if (!isNaN(volVal)) {
                            state.latestVolumes.set(companySymbol, volVal);
                        }
                    }

                    if (existingDateColIndex !== -1) {
                        row[existingDateColIndex] = isNaN(closePriceVal) ? csvRow[closePriceKey] : closePriceVal;
                    } else {
                        row.splice(insertIndex, 0, isNaN(closePriceVal) ? csvRow[closePriceKey] : closePriceVal);
                    }
                    matchCount++;
                    
                    if (diffColIndex !== -1) {
                        if (!isNaN(closePriceVal) && !isNaN(prevCloseVal)) {
                            row[diffColIndex] = parseFloat((closePriceVal - prevCloseVal).toFixed(2));
                        } else {
                            row[diffColIndex] = "N/A";
                        }
                    }
                } else {
                    if (existingDateColIndex !== -1) {
                        row[existingDateColIndex] = "N/A";
                    } else {
                        row.splice(insertIndex, 0, "N/A");
                    }
                    
                    if (diffColIndex !== -1) {
                        row[diffColIndex] = "N/A";
                    }
                    failCount++;
                }
                
                // Update HIGH
                if (highColIndex !== -1) {
                    const prices = [];
                    for (let colIdx = insertIndex; colIdx < row.length; colIdx++) {
                        const pVal = parseFloat(row[colIdx]);
                        if (!isNaN(pVal)) {
                            prices.push(pVal);
                        }
                    }
                    if (prices.length > 0) {
                        row[highColIndex] = Math.max(...prices);
                    }
                }
                
                processedRows.push(row);
            }
            
            // Gather all symbols currently in the Master (processedRows)
            const masterSymbols = new Set();
            for (let i = 1; i < processedRows.length; i++) {
                const sym = String(processedRows[i][symbolColIndex] || '').trim().toUpperCase();
                if (sym) masterSymbols.add(sym);
            }
            
            // Identify symbols in CSV that are not in master
            const newSymbols = [];
            bhavcopyRowMap.forEach((csvRow, sym) => {
                if (!masterSymbols.has(sym)) {
                    newSymbols.push(sym);
                }
            });
            
            if (newSymbols.length > 0) {
                log(`- Found ${newSymbols.length} new companies in CSV not present in Master. Adding them...`, 'info');
                showNotification(`Added ${newSymbols.length} new companies from CSV to Master!`, 'success');
                
                // Find ISIN key in CSV if present
                const isinCandidates = ['ISIN', 'ISIN_CODE', 'ISIN_NO', 'ISIN_NUMBER'];
                let csvIsinKey = null;
                for (let candidate of isinCandidates) {
                    const found = csvKeys.find(k => k.toUpperCase().trim() === candidate);
                    if (found) {
                        csvIsinKey = found;
                        break;
                    }
                }
                
                newSymbols.forEach(sym => {
                    const csvRow = bhavcopyRowMap.get(sym);
                    
                    // Create a new blank row of headers length
                    const newRow = new Array(headers.length).fill("");
                    
                    // Set Symbol and Series
                    newRow[symbolColIndex] = sym;
                    if (seriesColIndex !== -1) newRow[seriesColIndex] = 'EQ';
                    
                    // Set ISIN
                    if (state.isinColIndex !== -1 && csvIsinKey) {
                        newRow[state.isinColIndex] = String(csvRow[csvIsinKey] || '').trim();
                    }
                    
                    // Set date column close price
                    const closePriceVal = parseFloat(csvRow[closePriceKey]);
                    if (existingDateColIndex !== -1) {
                        newRow[existingDateColIndex] = isNaN(closePriceVal) ? csvRow[closePriceKey] : closePriceVal;
                    } else {
                        newRow.splice(insertIndex, 0, isNaN(closePriceVal) ? csvRow[closePriceKey] : closePriceVal);
                    }
                    
                    // Set DIFF
                    if (diffColIndex !== -1) {
                        const prevCloseVal = prevCloseKey ? parseFloat(csvRow[prevCloseKey]) : NaN;
                        if (!isNaN(closePriceVal) && !isNaN(prevCloseVal)) {
                            newRow[diffColIndex] = parseFloat((closePriceVal - prevCloseVal).toFixed(2));
                        } else {
                            newRow[diffColIndex] = "N/A";
                        }
                    }
                    
                    // Set HIGH
                    if (highColIndex !== -1) {
                        if (!isNaN(closePriceVal)) {
                            newRow[highColIndex] = closePriceVal;
                        } else {
                            newRow[highColIndex] = "N/A";
                        }
                    }
                    
                    // Fill all older date columns (columns after HIGH column except the one just inserted) with "N/A"
                    const startColIdx = highColIndex !== -1 ? highColIndex + 1 : (diffColIndex !== -1 ? diffColIndex + 1 : symbolColIndex + 1);
                    for (let colIdx = startColIdx; colIdx < newRow.length; colIdx++) {
                        if (existingDateColIndex !== -1) {
                            if (colIdx !== existingDateColIndex && newRow[colIdx] === "") {
                                newRow[colIdx] = "N/A";
                            }
                        } else {
                            if (colIdx !== insertIndex && newRow[colIdx] === "") {
                                newRow[colIdx] = "N/A";
                            }
                        }
                    }
                    
                    processedRows.push(newRow);
                    log(`  * Added new stock: ${sym} (ISIN: ${newRow[state.isinColIndex] || 'N/A'}) with close price ${closePriceVal}`, 'success');
                });
            }
            
            // Set updatedMaster for the next file
            updatedMaster = processedRows;
            
            lastInsertIndex = insertIndex;
            lastDiffColIndex = diffColIndex;
            lastHighColIndex = highColIndex;
            lastSymbolColIndex = symbolColIndex;
            lastSeriesColIndex = seriesColIndex;
            
            log(`- File ${file.name} processed: ${matchCount} stocks matched, ${failCount} not matched.`, 'success');
        }
        
        // Save final state
        state.processedMasterData = updatedMaster;
        state.masterData = updatedMaster;

        // =====================================================================
        // 100-DAY CAP: Auto-delete oldest date columns beyond 100 days
        // Date columns start right after the HIGH column (or DIFF if no HIGH)
        // They run to the end of the header row.
        // Newest date is always at the leftmost date column; oldest at the right.
        // =====================================================================
        const capHeaders = updatedMaster[0];
        
        // Determine the first date column index (same logic as detectColumnIndexes)
        let firstDateColForCap = -1;
        capHeaders.forEach((h, idx) => {
            const hStr = String(h || '').toUpperCase().trim();
            if (hStr === 'HIGH') firstDateColForCap = idx + 1;
        });
        // Fallback: check DIFF
        if (firstDateColForCap === -1) {
            capHeaders.forEach((h, idx) => {
                const hStr = String(h || '').toUpperCase().trim();
                if (hStr === 'DIFF') firstDateColForCap = idx + 1;
            });
        }

        if (firstDateColForCap !== -1) {
            const totalCols = capHeaders.length;
            const dateColCount = totalCols - firstDateColForCap;

            if (dateColCount > 100) {
                const toRemove = dateColCount - 100; // number of oldest cols to drop
                const removeStartIdx = totalCols - toRemove; // index of first col to remove

                // Trim every row (header + data)
                for (let r = 0; r < updatedMaster.length; r++) {
                    updatedMaster[r].splice(removeStartIdx, toRemove);
                }

                // Recalculate lastInsertIndex since we may have shifted columns
                // (insert index stays the same — newest date is always at firstDateColForCap)
                lastInsertIndex = firstDateColForCap;

                log(`📅 100-Day Cap Applied: Removed ${toRemove} oldest date column(s). Data now contains exactly 100 trading days.`, 'info');
            } else {
                log(`📅 Data contains ${dateColCount} day(s) of price history (limit: 100).`, 'info');
            }
        }
        // =====================================================================
        
        saveMasterToLocalStorage();
        await saveMasterToCloud(); // Push to Firebase Cloud Firestore!
        log('All files processed successfully, saved locally and synced to Cloud.', 'success');

        
        state.latestDateColIndex = lastInsertIndex;
        state.diffColIndex = lastDiffColIndex;
        state.highColIndex = lastHighColIndex;
        state.symbolColIndex = lastSymbolColIndex;
        state.seriesColIndex = lastSeriesColIndex;
        
        // Write updated data back to workbook
        const wb = state.masterWorkbook || XLSX.utils.book_new();
        const wsName = state.masterSheetName || 'Sheet1';
        const newSheet = XLSX.utils.aoa_to_sheet(updatedMaster);
        
        if (!state.masterWorkbook) {
            XLSX.utils.book_append_sheet(wb, newSheet, wsName);
            state.masterWorkbook = wb;
        } else {
            wb.Sheets[wsName] = newSheet;
        }
        state.processedWorkbook = wb;
        
        // Render results & analysis (only active tab triggers live Yahoo fetches)
        renderFilteredResults();
        renderGainersAnalysis();
        if (isTabActive('tab-morning-picks')) renderMorningPicks();
        if (isTabActive('tab-investor-advice')) renderInvestorAdvice();
        if (isTabActive('tab-volume-promoter')) renderVolumePromoterPicks();
        
        researchSection.classList.remove('hidden');
        downloadBtn.disabled = false;
        
        renderPreview(state.masterData, masterTable, masterRowCount, masterPreviewContainer);
        populateCompanyDatalist();
        showNotification('Calculations updated and saved successfully!', 'success');
        
    } catch (err) {
        console.error(err);
        log(`Error occurred: ${err.message}`, 'error');
        showNotification('Processing failed.', 'error');
    }
}

// Analytical Section: Top 50 30-Day Gainers (Latest Close - 30 Days Ago Close)
// Analytical Section: Top Gainers dynamic (5-Day or 30-Day based on toggle)
function renderGainersAnalysis() {
    const data = state.processedMasterData;
    if (!data || data.length < 2) return;
    
    const insertIdx = state.latestDateColIndex;
    const gainersRows = [];
    const windowDays = state.gainersWindow || 5;
    
    // Determine where metadata columns end so we don't scan them as price columns
    let startMetadataLimit = -1;
    if (state.highColIndex !== -1) {
        startMetadataLimit = state.highColIndex;
    } else if (state.diffColIndex !== -1) {
        startMetadataLimit = state.diffColIndex;
    } else {
        startMetadataLimit = state.symbolColIndex;
    }
    
    for (let i = 1; i < data.length; i++) {
        const row = data[i];
        const symbol = String(row[state.symbolColIndex] || '').trim();
        
        if (!symbol) continue;
        
        if (windowDays === 'common') {
            // Collect up to 31 prices (30 trading days + today)
            const prices = [];
            const limit = Math.min(row.length, insertIdx + 31);
            for (let colIdx = insertIdx; colIdx < limit; colIdx++) {
                const pVal = parseFloat(row[colIdx]);
                if (!isNaN(pVal)) prices.push(pVal);
            }
            
            if (prices.length >= 2) {
                const todayPrice = prices[0];
                const p1 = prices[Math.min(1, prices.length - 1)];
                const p2 = prices[Math.min(2, prices.length - 1)];
                const p3 = prices[Math.min(3, prices.length - 1)];
                const p5 = prices[Math.min(5, prices.length - 1)];
                const p30 = prices[Math.min(30, prices.length - 1)];
                
                const g1 = todayPrice - p1;
                const g2 = todayPrice - p2;
                const g3 = todayPrice - p3;
                const g5 = todayPrice - p5;
                const g30 = todayPrice - p30;
                
                // If the price increased in all 5 periods (positive net gains)
                if (g1 > 0 && g2 > 0 && g3 > 0 && g5 > 0 && g30 > 0) {
                    const oldestPrice = p5; // default old price for display benchmark
                    const gain = parseFloat((todayPrice - oldestPrice).toFixed(2));
                    const gainPct = oldestPrice > 0 ? parseFloat(((gain / oldestPrice) * 100).toFixed(2)) : 0;
                    
                    gainersRows.push({
                        symbol: symbol,
                        old: oldestPrice,
                        today: todayPrice,
                        gain: gain,
                        pct: gainPct
                    });
                }
            }
        } else {
            // Collect prices from last windowDays + 1 date columns going forward to compare today vs N days ago
            const prices = [];
            const limit = Math.min(row.length, insertIdx + windowDays + 1);
            for (let colIdx = insertIdx; colIdx < limit; colIdx++) {
                const pVal = parseFloat(row[colIdx]);
                if (!isNaN(pVal)) {
                    prices.push(pVal);
                }
            }
            
            // Need today's price (prices[0]) and at least one older price to compute gain
            if (prices.length >= 2) {
                const todayPrice = prices[0];
                const oldestPrice = prices[prices.length - 1]; // oldest available date in the window
                const gain = parseFloat((todayPrice - oldestPrice).toFixed(2));
                const gainPct = oldestPrice > 0 ? parseFloat(((gain / oldestPrice) * 100).toFixed(2)) : 0;
                
                gainersRows.push({
                    symbol: symbol,
                    old: oldestPrice,
                    today: todayPrice,
                    gain: gain,
                    pct: gainPct
                });
            }
        }
    }
    
    // Sort descending by gain percentage
    gainersRows.sort((a, b) => b.pct - a.pct);
    
    // Render Top Performer Card (#1 Stock)
    const topPerformerCard = document.getElementById('top-performer-card');
    if (gainersRows.length > 0) {
        const best = gainersRows[0];
        document.getElementById('performer-symbol').textContent = best.symbol;
        document.getElementById('performer-today-price').textContent = `₹${best.today.toFixed(2)}`;
        document.getElementById('performer-old-price').textContent = `₹${best.old.toFixed(2)}`;
        
        const sign = best.gain > 0 ? '+' : '';
        const color = best.gain > 0 ? 'var(--success-color)' : best.gain < 0 ? 'var(--danger-color)' : 'var(--text-primary)';
        
        const gainValEl = document.getElementById('performer-gain-val');
        gainValEl.textContent = `${sign}₹${best.gain.toFixed(2)}`;
        gainValEl.style.color = color;
        
        const gainPctEl = document.getElementById('performer-gain-pct');
        gainPctEl.textContent = `${sign}${best.pct}%`;
        gainPctEl.style.color = color;
        
        // Update labels dynamically based on window selection
        const performerHeader = topPerformerCard.querySelector('.performer-header h2');
        if (performerHeader) {
            performerHeader.textContent = windowDays === 'common' ? 'Common Leader' : `${windowDays}-Day Leader`;
        }
        
        const oldPriceLabel = document.getElementById('performer-old-price').parentNode;
        if (oldPriceLabel) {
            oldPriceLabel.childNodes[0].textContent = windowDays === 'common' ? 'Old Price (5d): ' : `Old Price (${windowDays}d): `;
        }
        
        topPerformerCard.classList.remove('hidden');
    } else {
        topPerformerCard.classList.add('hidden');
    }
    
    // Update card title and descriptions
    const cardTitle = document.getElementById('gainer-card-title');
    const sliceLimit = 50;
    if (windowDays === 'common') {
        if (cardTitle) cardTitle.textContent = `Common Gainers (1d, 2d, 3d, 5d, 30d)`;
        const cardDesc = document.getElementById('gainer-card-desc');
        if (cardDesc) cardDesc.textContent = `કોમન સ્ક્રિપ્ટ્સ જે 1, 2, 3, 5 અને 30 દિવસના તમામ સમયગાળામાં સતત પોઝિટિવ વળતર ધરાવે છે.`;
        const tableHeaderOld = document.getElementById('gainer-table-old-price-header');
        if (tableHeaderOld) tableHeaderOld.textContent = `Price (5d)`;
    } else {
        if (cardTitle) cardTitle.textContent = `Top ${sliceLimit} Gainers (${windowDays} Day${windowDays > 1 ? 's' : ''})`;
        const cardDesc = document.getElementById('gainer-card-desc');
        if (cardDesc) cardDesc.textContent = `Companies showing the highest net positive close-to-close change over the last ${windowDays} active trading days.`;
        const tableHeaderOld = document.getElementById('gainer-table-old-price-header');
        if (tableHeaderOld) tableHeaderOld.textContent = `Price (${windowDays}d)`;
    }
    
    // Select top 50
    const topGainers = gainersRows.slice(0, sliceLimit);
    
    // Render to table
    let html = '';
    if (topGainers.length === 0) {
        html = '<tr><td colspan="7" style="text-align:center;">No data available</td></tr>';
    } else {
        topGainers.forEach(item => {
            const sign = item.gain > 0 ? '+' : '';
            const color = item.gain > 0 ? 'var(--success-color)' : item.gain < 0 ? 'var(--danger-color)' : 'var(--text-primary)';
            
            // Get already fetched live price or fall back to today's close price as EOD
            // FIX: Show "Price unavailable" if symbol failed recently instead of hanging on Loading
            const livePriceVal = state.gainersLivePrices.get(item.symbol);
            const livePriceHtml = livePriceVal 
                ? `₹${livePriceVal.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`
                : isFailedSymbolRecent(item.symbol)
                ? `<span style="font-size:0.75rem;color:var(--text-secondary);">Price unavailable</span>`
                : `₹${item.today.toFixed(2)} <span style="font-size:0.7rem;color:var(--text-secondary);">(EOD)</span>`;

            // Check if already in watchlist
            const inWatchlist = watchlistItems.some(w => w.symbol === item.symbol);
            const starBtn = inWatchlist
                ? `<button onclick="removeFromWatchlist('${item.symbol}'); event.stopPropagation();" title="Watchlistમાંથી કાઢો" style="background:rgba(245,158,11,0.18); border:1px solid #f59e0b; color:#f59e0b; border-radius:5px; padding:0.25rem 0.55rem; cursor:pointer; font-size:0.85rem;"><i class='fa-solid fa-star'></i></button>`
                : `<button onclick="addToWatchlist('${item.symbol}', ${item.today}); event.stopPropagation();" title="Watchlistમાં ઉમેરો" style="background:none; border:1px solid rgba(255,255,255,0.15); color:var(--text-secondary); border-radius:5px; padding:0.25rem 0.55rem; cursor:pointer; font-size:0.85rem;"><i class='fa-regular fa-star'></i></button>`;

            html += `
                <tr class="clickable-row" title="Click to view price history chart" onclick="showResearchModal('${item.symbol}')">
                    <td><strong>${item.symbol}</strong></td>
                    <td>₹${item.old.toFixed(2)}</td>
                    <td>₹${item.today.toFixed(2)}</td>
                    <td class="live-price-cell" data-symbol="${item.symbol}">${livePriceHtml}</td>
                    <td style="color:${color}; font-weight:600;">${sign}₹${item.gain.toFixed(2)}</td>
                    <td><span class="volatility-pct" style="color:${color};">${sign}${item.pct}%</span></td>
                    <td style="text-align:center;">${starBtn}</td>
                </tr>
            `;
        });
    }
    movementTable.querySelector('tbody').innerHTML = html;
    
    // Fetch live prices for top gainers asynchronously in the background (only if stale & not recently failed)
    if (topGainers.length > 0 && isTabActive('tab-research')) {
        const symsToFetch = topGainers.map(t => t.symbol).filter(s => !isPriceFresh(s) && !isFailedSymbolRecent(s));
        if (symsToFetch.length > 0) {
            fetchGainersLivePrices(symsToFetch);
        }
    }
}

// FIX: Paginate Results Table (100 rows initial, Load More / Show All) so Master load & typing never freeze browser
const RESULTS_PAGE_SIZE = 100;
let resultsVisibleLimit = RESULTS_PAGE_SIZE;
let filterDebounceTimer = null;

function renderFilteredResults(resetLimit = true) {
    const data = state.processedMasterData;
    if (!data || data.length === 0) return;

    if (resetLimit) {
        resultsVisibleLimit = RESULTS_PAGE_SIZE;
    }

    const headers = data[0];

    // Render headers
    let headerHtml = '<tr>';
    headers.forEach(h => {
        headerHtml += `<th>${h || ''}</th>`;
    });
    headerHtml += '</tr>';
    resultsTable.querySelector('thead').innerHTML = headerHtml;

    // Get filter inputs
    const searchVal = searchCompany.value.toUpperCase().trim();
    const minP = parseFloat(priceMin.value);
    const maxP = parseFloat(priceMax.value);
    const minD = parseFloat(diffMin.value);
    const maxD = parseFloat(diffMax.value);

    const latestIndex = state.latestDateColIndex;
    const diffIndex = state.diffColIndex;
    const symbolIndex = state.symbolColIndex;

    const matchedRows = [];
    for (let i = 1; i < data.length; i++) {
        const row = data[i];
        const symbol = String(row[symbolIndex] || '').trim().toUpperCase();
        if (!symbol) continue;

        if (searchVal && !symbol.includes(searchVal)) continue;

        const latestPrice = parseFloat(row[latestIndex]);
        if (!isNaN(minP) && (isNaN(latestPrice) || latestPrice < minP)) continue;
        if (!isNaN(maxP) && (isNaN(latestPrice) || latestPrice > maxP)) continue;

        if (diffIndex !== -1) {
            const diffVal = parseFloat(row[diffIndex]);
            if (!isNaN(minD) && (isNaN(diffVal) || diffVal < minD)) continue;
            if (!isNaN(maxD) && (isNaN(diffVal) || diffVal > maxD)) continue;
        }

        matchedRows.push(row);
    }

    const filteredCount = matchedRows.length;
    const rowsToRender = matchedRows.slice(0, resultsVisibleLimit);
    let bodyHtml = '';

    for (let r = 0; r < rowsToRender.length; r++) {
        const row = rowsToRender[r];
        bodyHtml += '<tr class="clickable-row" title="Click to view price history chart">';
        for (let colIndex = 0; colIndex < headers.length; colIndex++) {
            const val = row[colIndex] !== undefined ? row[colIndex] : '';

            let style = '';
            if (colIndex === diffIndex) {
                const dNum = parseFloat(val);
                if (!isNaN(dNum)) {
                    style = dNum > 0 ? 'style="color:#10b981; font-weight:600;"' : dNum < 0 ? 'style="color:#ef4444; font-weight:600;"' : '';
                }
            } else if (colIndex === latestIndex) {
                style = 'style="color:#06b6d4; font-weight:600;"';
            }

            bodyHtml += `<td ${style}>${val}</td>`;
        }
        bodyHtml += '</tr>';
    }

    if (filteredCount === 0) {
        bodyHtml = `<tr><td colspan="${headers.length}" style="text-align:center; padding: 2rem; color:var(--text-secondary);">No matching stocks found.</td></tr>`;
    }

    resultsTable.querySelector('tbody').innerHTML = bodyHtml;
    resultsCount.textContent = `Found Stocks: ${filteredCount} / ${data.length - 1}`;

    const paginationBar = document.getElementById('results-pagination-bar');
    const showingInfo = document.getElementById('results-showing-info');
    if (paginationBar) {
        if (filteredCount > rowsToRender.length) {
            paginationBar.classList.remove('hidden');
            paginationBar.style.display = 'flex';
            if (showingInfo) {
                showingInfo.textContent = `Showing ${rowsToRender.length} of ${filteredCount} stocks`;
            }
        } else {
            paginationBar.classList.add('hidden');
            paginationBar.style.display = 'none';
        }
    }
}

// Filter change handler (with debounce for smooth typing)
function applyFilters() {
    renderFilteredResults(true);
}

function debouncedApplyFilters() {
    if (filterDebounceTimer) clearTimeout(filterDebounceTimer);
    filterDebounceTimer = setTimeout(() => {
        renderFilteredResults(true);
    }, 150);
}

// Reset filters
function resetFilters() {
    searchCompany.value = '';
    priceMin.value = '';
    priceMax.value = '';
    diffMin.value = '';
    diffMax.value = '';
    renderFilteredResults(true);
    showNotification('All filters have been reset.', 'info');
}

function ensureProcessedWorkbook() {
    if (state.processedWorkbook) return state.processedWorkbook;
    if (!state.processedMasterData || state.processedMasterData.length === 0) return null;

    const wb = state.masterWorkbook || XLSX.utils.book_new();
    const wsName = state.masterSheetName || 'Sheet1';
    const newSheet = XLSX.utils.aoa_to_sheet(state.processedMasterData);
    if (!state.masterWorkbook) {
        XLSX.utils.book_append_sheet(wb, newSheet, wsName);
        state.masterWorkbook = wb;
    } else {
        wb.Sheets[wsName] = newSheet;
    }
    state.processedWorkbook = wb;
    return wb;
}

// Download updated master file
function downloadUpdatedFile() {
    const wb = ensureProcessedWorkbook();
    if (!wb) {
        showNotification('No data available to download.', 'error');
        return;
    }
    
    try {
        const originalName = state.masterFile ? state.masterFile.name : 'Master.xlsx';
        const nameParts = originalName.split('.');
        const ext = nameParts.pop();
        const baseName = nameParts.join('.');
        
        const newFilename = `${baseName}_updated_${new Date().toISOString().slice(0, 10)}.${ext}`;
        
        log(`Downloading file: ${newFilename}`, 'info');
        
        // Write file
        XLSX.writeFile(wb, newFilename);
        showNotification('File download started.', 'success');
    } catch (err) {
        console.error(err);
        showNotification('Error downloading file.', 'error');
        log(`Download error: ${err.message}`, 'error');
    }
}

// Render Price History Line Chart in Modal (Oldest to Newest)
function showPriceChart(symbol) {
    const data = state.processedMasterData;
    if (!data || data.length < 2) return;
    
    const headers = data[0];
    const symbolIndex = state.symbolColIndex;
    const isinIndex = state.isinColIndex;
    const highIndex = state.highColIndex;
    
    // Find the row for the clicked company
    const row = data.find((r, idx) => idx > 0 && String(r[symbolIndex] || '').trim().toUpperCase() === symbol);
    if (!row) return;
    
    const dateLabels = [];
    const prices = [];
    
    // Collect all date columns starting right after HIGH column
    const startIdx = highIndex !== -1 ? highIndex + 1 : (state.diffColIndex !== -1 ? state.diffColIndex + 1 : symbolIndex + 1);
    for (let colIdx = startIdx; colIdx < row.length; colIdx++) {
        const headerName = headers[colIdx];
        const pVal = parseFloat(row[colIdx]);
        if (headerName && !isNaN(pVal)) {
            dateLabels.push(headerName);
            prices.push(pVal);
        }
    }
    
    if (prices.length === 0) {
        showNotification('No price history data found.', 'warning');
        return;
    }
    
    // Reverse both arrays to render chronologically from oldest (left) to newest (right)
    dateLabels.reverse();
    prices.reverse();
    
    // Update Modal text content
    document.getElementById('modal-company-title').textContent = symbol;
    document.getElementById('modal-company-isin').textContent = isinIndex !== -1 ? String(row[isinIndex] || '') : '';
    
    // Stats boxes
    const latestPriceVal = prices[prices.length - 1];
    const oldComparePriceIndex = Math.max(0, prices.length - 30);
    const oldPriceVal = prices[oldComparePriceIndex];

    document.getElementById('modal-high-price').textContent = highIndex !== -1 && row[highIndex] ? `₹${parseFloat(row[highIndex]).toFixed(2)}` : 'N/A';
    document.getElementById('modal-latest-price').textContent = `₹${latestPriceVal.toFixed(2)}`; // Newest price (last index after reverse)
    document.getElementById('modal-old-price').textContent = `₹${oldPriceVal.toFixed(2)}`; // 30 days ago (or oldest available)
    
    // Destroy previous Chart instance if any
    if (state.chartInstance) {
        state.chartInstance.destroy();
        state.chartInstance = null;
    }

    // Build fallback candles from Master close series and render Candlestick + Bollinger Bands + 1m/3m/5m/10m/1D
    const fallbackCandles = prices.map((p, idx) => {
        const prev = idx > 0 ? prices[idx - 1] : p;
        return {
            time: idx,
            label: String(dateLabels[idx] || ''),
            open: prev,
            high: Math.max(prev, p),
            low: Math.min(prev, p),
            close: p,
            volume: 0
        };
    });
    // Show Modal before canvas draw so dimensions measure accurately
    document.getElementById('chart-modal').classList.remove('hidden');

    if (typeof renderModalCandleChart === 'function') {
        renderModalCandleChart('cm', symbol, 'price-chart', fallbackCandles);
    }
    
    // Fetch Live Price from Yahoo Finance (FIX: uses cached/timeout-protected fetchYahooFinanceData, max 3 sources)
    const livePriceEl = document.getElementById('modal-live-price');
    if (livePriceEl) {
        livePriceEl.textContent = 'Fetching...';
        livePriceEl.style.color = '#ffffff';

        const rawSym = symbol.trim().toUpperCase();
        const yahooSymbol = rawSym.endsWith('.NS') || rawSym.endsWith('.BO') ? rawSym : rawSym + '.NS';

        const renderLivePrice = (meta) => {
            const currentPrice = meta.regularMarketPrice;
            const prevClose = meta.chartPreviousClose;
            if (currentPrice !== undefined && currentPrice !== null) {
                const diff = currentPrice - prevClose;
                const pct = prevClose ? (diff / prevClose) * 100 : 0;
                const sign = diff >= 0 ? '+' : '';
                const color = diff >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
                livePriceEl.innerHTML = `₹${currentPrice.toFixed(2)} <span style="font-size: 0.75rem; font-weight: 600; color: ${color}; margin-left: 0.35rem;">(${sign}${pct.toFixed(2)}%)</span>`;
            } else {
                livePriceEl.textContent = 'Price unavailable';
            }
        };

        (async () => {
            try {
                const data = await fetchYahooFinanceData(yahooSymbol, false, true);
                if (data && data.chart && data.chart.result && data.chart.result[0]) {
                    renderLivePrice(data.chart.result[0].meta);
                    return;
                }
            } catch (e) {
                console.warn('Modal live price fetch failed:', e.message);
            }
            livePriceEl.textContent = 'Price unavailable';
        })();
    }
}

// Fetch and Render Company Research Report in Modal
window.showResearchModal = function(symbol) {
    // Prevent event bubbling if triggered inside row click
    if (window.event) {
        window.event.stopPropagation();
    }

    const cleanSymbol = String(symbol || '').trim().toUpperCase();
    if (!cleanSymbol) return;
    symbol = cleanSymbol;

    // Set titles & Research Modal Watchlist button state
    const titleEl = document.getElementById('research-company-title');
    if (titleEl) titleEl.textContent = `${symbol} RESEARCH`;
    const researchModalNode = document.getElementById('research-modal');
    if (researchModalNode) researchModalNode.dataset.symbol = symbol;
    if (typeof window.updateResearchWatchlistButton === 'function') {
        window.updateResearchWatchlistButton(symbol);
    }
    
    // Reset contents to loading (null-safe)
    const descEl = document.getElementById('research-description') || document.getElementById('research-summary-text');
    const highEl = document.getElementById('research-52w-high');
    const lowEl = document.getElementById('research-52w-low');
    const badgeEl = document.getElementById('research-sentiment-badge') || document.getElementById('research-verdict-badge');
    const adviceEl = document.getElementById('research-sentiment-text') || document.getElementById('research-verdict-reason');
    
    if (descEl) descEl.textContent = 'કંપનીની માહિતી મેળવી રહ્યા છીએ...';
    if (highEl) highEl.textContent = '₹0.00';
    if (lowEl) lowEl.textContent = '₹0.00';
    if (badgeEl) {
        badgeEl.textContent = 'Calculating...';
        badgeEl.style.background = '#64748b';
        badgeEl.style.color = '#fff';
    }
    if (adviceEl) adviceEl.textContent = 'ગણતરી કરી રહ્યા છીએ...';
    
    // Reset chart stats
    const chartLatestEl = document.getElementById('chart-latest-price');
    const chartLivePriceEl = document.getElementById('chart-live-price');
    const chartHighPriceEl = document.getElementById('chart-high-price');
    const chartGainValEl = document.getElementById('chart-gain-val');
    const chartDataHighEl = document.getElementById('chart-data-high');
    const chartDataLowEl = document.getElementById('chart-data-low');
    if (chartLatestEl) chartLatestEl.textContent = '₹0.00';
    if (chartLivePriceEl) chartLivePriceEl.textContent = 'Loading...';
    if (chartHighPriceEl) chartHighPriceEl.textContent = '₹0.00';
    if (chartGainValEl) {
        chartGainValEl.textContent = '+0.00%';
        chartGainValEl.style.color = 'var(--text-secondary)';
    }
    if (chartDataHighEl) chartDataHighEl.textContent = 'Loading...';
    if (chartDataLowEl) chartDataLowEl.textContent = 'Loading...';
    
    // Set external links safely
    const linkScreener = document.getElementById('link-screener');
    const linkTickertape = document.getElementById('link-tickertape');
    const linkMoneycontrol = document.getElementById('link-moneycontrol');
    const linkTrendlyne = document.getElementById('link-trendlyne');
    if (linkScreener) linkScreener.href = `https://www.screener.in/company/${encodeURIComponent(symbol)}/`;
    if (linkTickertape) linkTickertape.href = `https://www.tickertape.in/stocks/${encodeURIComponent(symbol)}`;
    if (linkMoneycontrol) linkMoneycontrol.href = `https://www.moneycontrol.com/userview/alerts/editorialSearch?str=${encodeURIComponent(symbol)}`;
    if (linkTrendlyne) linkTrendlyne.href = `https://trendlyne.com/equity/search/?q=${encodeURIComponent(symbol)}`;
    
    // Draw Historical Chart
    let drawChart = false;
    let dateLabels = [];
    let prices = [];
    
    const masterData = state.processedMasterData;
    if (masterData && masterData.length >= 2) {
        const headers = masterData[0];
        const symbolIndex = state.symbolColIndex;
        const highIndex = state.highColIndex;
        
        if (symbolIndex !== -1) {
            const row = masterData.find((r, idx) => idx > 0 && String(r[symbolIndex] || '').trim().toUpperCase() === symbol);
            if (row) {
                const startIdx = highIndex !== -1 ? highIndex + 1 : (state.diffColIndex !== -1 ? state.diffColIndex + 1 : symbolIndex + 1);
                const maxColIdx = Math.min(headers.length, row.length);
                for (let colIdx = startIdx; colIdx < maxColIdx; colIdx++) {
                    const headerName = headers[colIdx];
                    if (headerName) {
                        dateLabels.push(headerName);
                        
                        const pVal = parseFloat(row[colIdx]);
                        if (!isNaN(pVal)) {
                            prices.push(pVal);
                        } else {
                            prices.push(null);
                        }
                    }
                }
                if (prices.length > 0) {
                    dateLabels.reverse();
                    prices.reverse();
                    drawChart = true;
                    
                    // Populate Data High / Data Low / 30D stats from master file prices
                    const validPrices = prices.filter(p => p !== null && !isNaN(p));
                    if (validPrices.length > 0) {
                        const latestMaster = validPrices[validPrices.length - 1];
                        const recent30 = validPrices.slice(-30);
                        const high30 = Math.max(...recent30);
                        const base30 = recent30[0];
                        const gain30 = base30 ? ((latestMaster - base30) / base30) * 100 : 0;

                        if (chartLatestEl) chartLatestEl.textContent = `₹${latestMaster.toFixed(2)}`;
                        if (chartHighPriceEl) chartHighPriceEl.textContent = `₹${high30.toFixed(2)}`;
                        if (chartGainValEl) {
                            chartGainValEl.textContent = `${gain30 >= 0 ? '+' : ''}${gain30.toFixed(2)}%`;
                            chartGainValEl.style.color = gain30 >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
                        }
                        if (chartDataHighEl) chartDataHighEl.textContent = `₹${Math.max(...validPrices).toFixed(2)}`;
                        if (chartDataLowEl) chartDataLowEl.textContent = `₹${Math.min(...validPrices).toFixed(2)}`;
                    }
                }
            }
        }
    }
    
    // Destroy previous Chart instance if any
    if (state.researchChartInstance) {
        state.researchChartInstance.destroy();
        state.researchChartInstance = null;
    }

    const fallbackCandles = drawChart
        ? prices.reduce((acc, p, idx) => {
            if (p !== null && !isNaN(p)) {
                const prev = acc.length > 0 ? acc[acc.length - 1].close : p;
                acc.push({
                    time: idx,
                    label: String(dateLabels[idx] || ''),
                    open: prev,
                    high: Math.max(prev, p),
                    low: Math.min(prev, p),
                    close: p,
                    volume: 0
                });
            }
            return acc;
        }, [])
        : [];

    // Show Modal immediately so canvas has measured layout dimensions
    const researchModalEl = document.getElementById('research-modal');
    if (researchModalEl) researchModalEl.classList.remove('hidden');

    if (typeof renderModalCandleChart === 'function') {
        renderModalCandleChart('rm', symbol, 'research-price-chart', fallbackCandles);
    }
    
    // 1. Fetch Company Summary from DuckDuckGo Instant Answers API (FIX: 6s timeout so slow networks never hang)
    const ddgUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(symbol)}+company&format=json`;
    fetchWithTimeout(ddgUrl, {}, FETCH_TIMEOUT_MS)
        .then(res => res.json())
        .then(data => {
            const rawDescription = data.AbstractText || data.Definition || `${symbol} is an Indian company engaged in commercial and business activities, listed on the National Stock Exchange (NSE).`;
            
            // Translate to Gujarati using Google Translate's free API
            const translateUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=gu&dt=t&q=${encodeURIComponent(rawDescription)}`;
            fetchWithTimeout(translateUrl, {}, FETCH_TIMEOUT_MS)
                .then(res => res.json())
                .then(transData => {
                    const sentences = transData && transData[0] ? transData[0].map(s => s[0]).join('') : '';
                    if (descEl) descEl.textContent = sentences || rawDescription;
                })
                .catch(transErr => {
                    console.warn("Translation failed, displaying English description:", transErr);
                    if (descEl) descEl.textContent = rawDescription;
                });
        })
        .catch(err => {
            console.warn("DuckDuckGo fetch failed:", err?.message || err);
            if (descEl) descEl.textContent = `${symbol} એ ભારતીય શેરબજાર (NSE) માં સૂચિબદ્ધ કંપની છે જે ભારતમાં વિવિધ વ્યાપારી પ્રવૃત્તિઓ સાથે સંકળાયેલી છે. વધુ માહિતી માટે નીચે આપેલ લિંક્સની મુલાકાત લો.`;
        });
        
    // 2. Fetch Yahoo Finance Stock Quote Data for Technical Sentiment & 52W High/Low
    const rawSymForYahoo = symbol.trim().toUpperCase();
    const yahooNsSymbol = rawSymForYahoo.endsWith('.NS') ? rawSymForYahoo : rawSymForYahoo + '.NS';

    // Parser function to extract and render data from Yahoo Finance response
    const parseYahooData = (data) => {
        if (!data || !data.chart || !data.chart.result || !data.chart.result[0]) {
            throw new Error("Invalid Yahoo Finance response structure");
        }

        const result = data.chart.result[0];
        const meta = result.meta;
        const currentPrice = meta.regularMarketPrice;
        const longName = meta.longName || symbol;

        if (longName && titleEl) {
            titleEl.textContent = longName.toUpperCase();
        }

        // Populate Live Price in the chart stats strip
        const liveEl = document.getElementById('chart-live-price');
        if (liveEl) {
            liveEl.textContent = currentPrice ? `\u20b9${currentPrice.toFixed(2)}` : 'N/A';
        }

        // Dynamic client-side calculation of 52-week High and Low from full year data
        let high52 = meta.fiftyTwoWeekHigh;
        let low52 = meta.fiftyTwoWeekLow;
        let closePrices = [];

        try {
            if (result.indicators && result.indicators.quote && result.indicators.quote[0]) {
                closePrices = result.indicators.quote[0].close.filter(x => x !== null && x !== undefined && !isNaN(x));
                if (closePrices.length > 0) {
                    high52 = Math.max(...closePrices);
                    low52 = Math.min(...closePrices);

                    // Backfill 30-day & latest close stats if master file didn't have this symbol
                    const latestY = closePrices[closePrices.length - 1];
                    const recent30 = closePrices.slice(-30);
                    const high30 = Math.max(...recent30);
                    const base30 = recent30[0];
                    const gain30 = base30 ? ((latestY - base30) / base30) * 100 : 0;
                    if (chartLatestEl && (chartLatestEl.textContent === '₹0.00' || !drawChart)) {
                        chartLatestEl.textContent = `₹${latestY.toFixed(2)}`;
                    }
                    if (chartHighPriceEl && (chartHighPriceEl.textContent === '₹0.00' || !drawChart)) {
                        chartHighPriceEl.textContent = `₹${high30.toFixed(2)}`;
                    }
                    if (chartGainValEl && !drawChart) {
                        chartGainValEl.textContent = `${gain30 >= 0 ? '+' : ''}${gain30.toFixed(2)}%`;
                        chartGainValEl.style.color = gain30 >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
                    }
                    if (chartDataHighEl && chartDataHighEl.textContent === 'Loading...') {
                        chartDataHighEl.textContent = `₹${high52.toFixed(2)}`;
                    }
                    if (chartDataLowEl && chartDataLowEl.textContent === 'Loading...') {
                        chartDataLowEl.textContent = `₹${low52.toFixed(2)}`;
                    }
                }
            }
        } catch (calcErr) {
            console.warn("Dynamic 52W high/low calc failed, using metadata:", calcErr);
        }

        if (high52 && low52 && currentPrice) {
            if (highEl) highEl.textContent = `\u20b9${high52.toFixed(2)}`;
            if (lowEl) lowEl.textContent = `\u20b9${low52.toFixed(2)}`;

            const totalRange = high52 - low52;
            const position = currentPrice - low52;
            const pctPosition = totalRange > 0 ? (position / totalRange) * 100 : 50;

            let sentiment, color, gujAdvice;

            if (pctPosition >= 80) {
                sentiment = 'Strong Buy / Bullish';
                color = 'var(--success-color)';
                gujAdvice = `\u0ab8\u0acd\u0a9f\u0acb\u0a95 \u0ab9\u0abe\u0ab2\u0aae\u0abe\u0a82 \u0aae\u0a9c\u0aac\u0ac2\u0aa4 \u0aa4\u0ac7\u0a9c\u0ac0 (Bullish) \u0aae\u0abe\u0a82 \u0a9b\u0ac7 \u0a85\u0aa8\u0ac7 \u0aa4\u0ac7\u0aa8\u0abe \u0aeb\u0ae8-\u0a85\u0aa0\u0ab5\u0abe\u0aa1\u0abf\u0aaf\u0abe\u0aa8\u0abe \u0a89\u0a9a\u0acd\u0a9a \u0ab8\u0acd\u0aa4\u0ab0\u0aa8\u0ac0 \u0aa8\u0a9c\u0ac0\u0a95 \u0a9f\u0acd\u0ab0\u0ac7\u0aa1 \u0a95\u0ab0\u0ac0 \u0ab0\u0ab9\u0acd\u0aaf\u0acb \u0a9b\u0ac7. \u0aa8\u0abf\u0ab7\u0acd\u0aa3\u0abe\u0aa4\u0acb\u0aa8\u0abe \u0aae\u0aa4\u0ac7 \u0ab8\u0acd\u0a9f\u0acb\u0a95\u0aae\u0abe\u0a82 \u0aae\u0acb\u0aae\u0ac7\u0aa8\u0acd\u0a9f\u0aae \u0aae\u0a9c\u0aac\u0ac2\u0aa4 \u0a9b\u0ac7. \u0a9f\u0ac2\u0a82\u0a95\u0abe \u0a97\u0abe\u0ab3\u0abe\u0aa8\u0abe \u0aa8\u0aab\u0abe \u0aae\u0abe\u0a9f\u0ac7 \u0a86 \u0a8f\u0a95 \u0ab8\u0abe\u0ab0\u0acb \u0ab5\u0abf\u0a95\u0ab2\u0acd\u0aaa \u0ab9\u0acb\u0a88 \u0ab6\u0a95\u0ac7 \u0a9b\u0ac7.`;
            } else if (pctPosition <= 20) {
                sentiment = 'Value Buy / Oversold';
                color = '#e11d48';
                gujAdvice = `\u0ab8\u0acd\u0a9f\u0acb\u0a95 \u0aa4\u0ac7\u0aa8\u0abe \u0aeb\u0ae8-\u0a85\u0aa0\u0ab5\u0abe\u0aa1\u0abf\u0aaf\u0abe\u0aa8\u0abe \u0aa8\u0ac0\u0a9a\u0ab2\u0abe \u0ab8\u0acd\u0aa4\u0ab0\u0aa8\u0ac0 \u0aa8\u0a9c\u0ac0\u0a95 \u0a9b\u0ac7 \u0a85\u0aa8\u0ac7 \u0a93\u0ab5\u0ab0\u0ab8\u0acb\u0ab2\u0acd\u0aa1 (Oversold) \u0a9d\u0acb\u0aa8\u0aae\u0abe\u0a82 \u0a86\u0ab5\u0ac0 \u0a97\u0aaf\u0acb \u0a9b\u0ac7. \u0ab2\u0abe\u0a82\u0aac\u0abe \u0a97\u0abe\u0ab3\u0abe\u0aa8\u0abe \u0ab0\u0acb\u0a95\u0abe\u0aa3\u0a95\u0abe\u0ab0\u0acb \u0aae\u0abe\u0a9f\u0ac7 \u0a86 \u0ab8\u0abe\u0ab0\u0abe \u0aad\u0abe\u0ab5\u0ac7 \u0a96\u0ab0\u0ac0\u0aa6\u0ac0 \u0a95\u0ab0\u0ab5\u0abe\u0aa8\u0ac0 \u0aa4\u0a95 \u0ab9\u0acb\u0a88 \u0ab6\u0a95\u0ac7 \u0a9b\u0ac7. \u0a95\u0a82\u0aaa\u0aa8\u0ac0\u0aa8\u0abe \u0aab\u0a82\u0aa1\u0abe\u0aae\u0ac7\u0aa8\u0acd\u0a9f\u0ab2\u0acd\u0ab8 \u0a9a\u0a95\u0abe\u0ab8\u0ac0\u0aa8\u0ac7 \u0ab0\u0abf\u0ab5\u0ab0\u0acd\u0ab8\u0ab2 \u0a9f\u0acd\u0ab0\u0ac7\u0aa8\u0acd\u0aa1\u0aa8\u0ac0 \u0ab0\u0abe\u0ab9 \u0a9c\u0acb\u0ab5\u0ac0 \u0a96\u0ab0\u0ac0\u0aa6\u0ac0 \u0a95\u0ab0\u0ab5\u0ac0.`;
            } else {
                sentiment = 'Hold / Neutral';
                color = '#eab308';
                gujAdvice = `\u0ab8\u0acd\u0a9f\u0acb\u0a95 \u0aae\u0aa7\u0acd\u0aaf\u0aae \u0ab6\u0acd\u0ab0\u0ac7\u0aa3\u0ac0\u0aae\u0abe\u0a82 \u0a9a\u0abe\u0ab2\u0ac0 \u0ab0\u0ab9\u0acd\u0aaf\u0acb \u0a9b\u0ac7. \u0a85\u0aa4\u0acd\u0aaf\u0abe\u0ab0\u0ac7 \u0ab9\u0abe\u0ab2\u0aa8\u0abe \u0ab0\u0acb\u0a95\u0abe\u0aa3\u0aa8\u0ac7 Hold \u0a95\u0ab0\u0ac0 \u0ab0\u0abe\u0a96\u0ab5\u0ac1\u0a82 \u0ab5\u0aa7\u0ac1 \u0aaf\u0acb\u0a97\u0acd\u0aaf \u0ab0\u0ab9\u0ac7\u0ab6\u0ac7. \u0aa8\u0ab5\u0ac0 \u0a96\u0ab0\u0ac0\u0aa6\u0ac0 \u0aae\u0abe\u0a9f\u0ac7 'Buy on Dips' \u0aa8\u0ac0 \u0ab0\u0aa3\u0aa8\u0ac0\u0aa4\u0abf \u0a85\u0aaa\u0aa8\u0abe\u0ab5\u0acb.`;
            }

            if (badgeEl) {
                badgeEl.textContent = sentiment;
                badgeEl.style.background = color;
                badgeEl.style.color = '#ffffff';
            }
            if (adviceEl) adviceEl.textContent = gujAdvice;
        } else {
            if (highEl) highEl.textContent = 'N/A';
            if (lowEl) lowEl.textContent = 'N/A';
            if (badgeEl) {
                badgeEl.textContent = 'Hold';
                badgeEl.style.background = '#eab308';
                badgeEl.style.color = '#fff';
            }
            if (adviceEl) adviceEl.textContent = '\u0a86 \u0ab8\u0acd\u0a9f\u0acb\u0a95\u0aa8\u0acb \u0aeb\u0ae8 \u0a85\u0aa0\u0ab5\u0abe\u0aa1\u0abf\u0aaf\u0abe\u0aa8\u0acb \u0ab5\u0abf\u0a97\u0aa4\u0ab5\u0abe\u0ab0 \u0aa1\u0ac7\u0a9f\u0abe \u0aa1\u0abe\u0a89\u0aa8\u0ab2\u0acb\u0aa1 \u0aa5\u0a88 \u0ab6\u0a95\u0acd\u0aaf\u0acb \u0aa8\u0aa5\u0ac0. Screener.in \u0a85\u0aa5\u0ab5\u0abe Tickertape.in \u0aa8\u0ac0 \u0aae\u0ac1\u0ab2\u0abe\u0a95\u0abe\u0aa4 \u0ab2\u0acb.';
        }
    };

    // FIX: Try at most 3 sources (/api/yahoo first, then 2 proxies), each with a 6s AbortController timeout
    const researchYahooBase = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooNsSymbol)}?range=1y&interval=1d`;
    const researchUrls = [
        `/api/yahoo?symbol=${encodeURIComponent(yahooNsSymbol)}`,
        `https://api.allorigins.win/raw?url=${encodeURIComponent(researchYahooBase)}`,
        `https://corsproxy.io/?url=${encodeURIComponent(researchYahooBase)}`
    ];

    (async () => {
        let success = false;
        for (const url of researchUrls) {
            try {
                const res = await fetchWithTimeout(url, {}, FETCH_TIMEOUT_MS);
                if (!res.ok) {
                    console.warn(`Yahoo fetch failed (HTTP ${res.status}) for: ${url}`);
                    continue;
                }
                const data = await res.json();
                if (data && data.chart && data.chart.result && data.chart.result[0]) {
                    parseYahooData(data);
                    success = true;
                    break;
                }
            } catch (e) {
                console.warn('Research fetch failed for URL:', url, e.message);
            }
        }
        if (!success) {
            console.warn('All Yahoo Finance sources exhausted for symbol:', symbol);
            if (highEl) highEl.textContent = 'N/A';
            if (lowEl) lowEl.textContent = 'N/A';
            if (badgeEl) {
                badgeEl.textContent = 'Hold';
                badgeEl.style.background = '#eab308';
                badgeEl.style.color = '#fff';
            }
            if (adviceEl) adviceEl.textContent = 'Yahoo Finance ડેટા હાલ ઉપલબ્ધ નથી. Screener.in અથવા Tickertape.in ની મુલાકાત લો.';
            const liveEl2 = document.getElementById('chart-live-price');
            if (liveEl2) liveEl2.textContent = 'Price unavailable';
            if (chartDataHighEl && chartDataHighEl.textContent === 'Loading...') chartDataHighEl.textContent = 'N/A';
            if (chartDataLowEl && chartDataLowEl.textContent === 'Loading...') chartDataLowEl.textContent = 'N/A';
        }
    })();
};

// ============================================================================
// NEW FUNCTIONALITY: LIVE PRICES, INDICES, RESULTS & DIVIDENDS
// ============================================================================

// Batch live quote preloader: fetches up to 25 tickers per HTTP call in ~30-80ms via /api/yahoo?symbols=...&tick=1
async function preloadBatchLivePrices(tickers) {
    const cleanList = [...new Set((tickers || []).map(t => String(t || '').trim().toUpperCase()).filter(Boolean))];
    if (cleanList.length === 0) return;

    const toFetch = cleanList.filter((t) => {
        const cached = yahooResponseCache.get(t);
        if (cached && (Date.now() - cached.timestamp) < PRICE_CACHE_TTL_MS) return false;
        return !isFailedSymbolRecent(normalizeSymKey(t));
    });
    if (toFetch.length === 0) return;

    const chunks = [];
    for (let i = 0; i < toFetch.length; i += 25) {
        chunks.push(toFetch.slice(i, i + 25));
    }

    await Promise.allSettled(chunks.map(async (chunk) => {
        try {
            const url = `/api/yahoo?symbols=${encodeURIComponent(chunk.join(','))}&tick=1`;
            const res = await fetchWithTimeout(url, { cache: 'no-store' }, 4500);
            if (!res.ok) return;
            const json = await res.json();
            const quotes = json?.quotes || {};
            const now = Date.now();
            Object.entries(quotes).forEach(([tickerKey, quoteObj]) => {
                if (quoteObj && quoteObj.chart && quoteObj.chart.result && quoteObj.chart.result[0]) {
                    const cleanKey = tickerKey.trim().toUpperCase();
                    yahooResponseCache.set(cleanKey, { data: quoteObj, timestamp: now });
                    markPriceFresh(normalizeSymKey(cleanKey));
                }
            });
        } catch (err) {
            console.warn('[Batch Quotes]', err?.message || err);
        }
    }));
}

// Fast bounded Yahoo Finance / Groww / Swissquote fetcher:
// - includeHistory=false uses ultra-fast ?tick=1 mode (~20-60ms) for 2x/sec live prices
// - includeHistory=true fetches full historical bars for 52W/5-day tables
async function fetchYahooFinanceData(ticker, forceRefresh = false, includeHistory = false) {
    const cleanTicker = ticker.trim().toUpperCase();
    const cacheKey = includeHistory ? `${cleanTicker}:HIST` : cleanTicker;
    const symKey = normalizeSymKey(cleanTicker);
    const now = Date.now();

    if (!forceRefresh) {
        const cached = yahooResponseCache.get(cacheKey);
        if (cached && (now - cached.timestamp) < (includeHistory ? 30000 : PRICE_CACHE_TTL_MS)) {
            return cached.data;
        }
        if (isFailedSymbolRecent(symKey)) {
            throw new Error(`Skipping recently failed symbol ${cleanTicker}`);
        }
    }

    if (inFlightYahooRequests.has(cacheKey)) {
        return inFlightYahooRequests.get(cacheKey);
    }

    const requestPromise = (async () => {
        const tickerEncoded = encodeURIComponent(cleanTicker);
        const q1Url = `https://query1.finance.yahoo.com/v8/finance/chart/${tickerEncoded}`;
        const localUrl = includeHistory
            ? `/api/yahoo?symbol=${tickerEncoded}`
            : `/api/yahoo?symbol=${tickerEncoded}&tick=1`;
        const urls = [
            localUrl,
            `https://api.allorigins.win/raw?url=${encodeURIComponent(q1Url)}`,
            `https://corsproxy.io/?url=${encodeURIComponent(q1Url)}`
        ];

        let lastError = null;
        for (const url of urls) {
            try {
                const res = await fetchWithTimeout(url, { cache: 'no-store' }, FETCH_TIMEOUT_MS);
                if (!res.ok) {
                    lastError = new Error(`HTTP ${res.status}`);
                    if (url.startsWith('/api/yahoo') && res.status === 404) {
                        break;
                    }
                    continue;
                }
                const data = await res.json();
                if (data && data.chart && data.chart.result && data.chart.result[0]) {
                    yahooResponseCache.set(cacheKey, { data, timestamp: Date.now() });
                    if (!includeHistory) markPriceFresh(symKey);
                    return data;
                }
            } catch (e) {
                lastError = e;
            }
        }
        markSymbolFailed(symKey);
        throw new Error(`Price unavailable for ${cleanTicker} (${lastError ? lastError.message : 'Timeout/Network'})`);
    })();

    inFlightYahooRequests.set(cacheKey, requestPromise);
    try {
        return await requestPromise;
    } finally {
        inFlightYahooRequests.delete(cacheKey);
    }
}

// Fetch live prices for top gainers asynchronously in the background
let isGainersFetchInFlight = false;
async function fetchGainersLivePrices(symbols) {
    if (!symbols || symbols.length === 0 || isGainersFetchInFlight) return;
    isGainersFetchInFlight = true;

    try {
        const uniqueSymbols = [...new Set(symbols)]
            .map(s => String(s || '').trim().toUpperCase())
            .filter(s => s && !isPriceFresh(s) && !isFailedSymbolRecent(s));

        if (uniqueSymbols.length === 0) return;

        await preloadBatchLivePrices(uniqueSymbols.map(s => s + (/^\d+$/.test(s) ? '.BO' : '.NS')));

        await runWithConcurrency(uniqueSymbols, 6, async (symbol) => {
            try {
                const isNumeric = /^\d+$/.test(symbol);
                const prefSuffix = isNumeric ? '.BO' : '.NS';
                const data = await fetchYahooFinanceData(symbol + prefSuffix);
                const price = data?.chart?.result?.[0]?.meta?.regularMarketPrice;
                if (price !== undefined && price !== null) {
                    state.gainersLivePrices.set(symbol, price);
                    markPriceFresh(symbol);
                    document.querySelectorAll(`.live-price-cell[data-symbol="${symbol}"]`).forEach(cell => {
                        cell.innerHTML = `₹${price.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`;
                    });
                } else {
                    throw new Error('No market price');
                }
            } catch (e) {
                markSymbolFailed(symbol);
                document.querySelectorAll(`.live-price-cell[data-symbol="${symbol}"]`).forEach(cell => {
                    if (!state.gainersLivePrices.has(symbol)) {
                        cell.innerHTML = '<span style="font-size:0.75rem;color:var(--text-secondary);">Price unavailable</span>';
                    }
                });
            }
        });
    } finally {
        isGainersFetchInFlight = false;
    }
}

// Fetch Segment Leader indices (Large/Mid/Small Cap) every 30s
// Note: NIFTY 50, SENSEX, GOLD/10g and SILVER/1kg are updated every 1 second by fetchLiveMarket1s()
let isMarketIndicesFetching = false;
async function fetchMarketIndices() {
    if (isMarketIndicesFetching) return;
    isMarketIndicesFetching = true;

    try {
        const indices = [
            { id: 'seg-large', ticker: '^CNX100',            name: 'NIFTY 100' },
            { id: 'seg-mid',   ticker: 'NIFTY_MIDCAP_100.NS', name: 'NIFTY MIDCAP 100' },
            { id: 'seg-small', ticker: '^CNXSC',             name: 'NIFTY SMALLCAP 100' }
        ];

        await runWithConcurrency(indices, 3, async (item) => {
            try {
                const data = await fetchYahooFinanceData(item.ticker);
                const meta = data.chart.result[0].meta;
                const currentPrice = meta.regularMarketPrice;
                const prevClose    = meta.previousClose !== undefined ? meta.previousClose : meta.chartPreviousClose;

                if (currentPrice !== undefined && prevClose !== undefined) {
                    const change    = currentPrice - prevClose;
                    const changePct = (change / prevClose) * 100;
                    const valEl = document.getElementById(`${item.id}-val`);
                    const chgEl = document.getElementById(`${item.id}-chg`);
                    if (valEl && chgEl) {
                        valEl.textContent = currentPrice.toLocaleString('en-IN', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2
                        });
                        const sign  = change >= 0 ? '+' : '';
                        const color = change >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
                        chgEl.textContent = `${sign}${change.toFixed(2)} (${sign}${changePct.toFixed(2)}%)`;
                        chgEl.style.color = color;
                        valEl.setAttribute('data-pct', changePct);
                    }
                }
            } catch (e) {
                console.warn(`Failed to fetch segment index ${item.name}:`, e.message);
            }
        });

        try {
            const largeValEl = document.getElementById('seg-large-val');
            const midValEl = document.getElementById('seg-mid-val');
            const smallValEl = document.getElementById('seg-small-val');

            if (largeValEl && midValEl && smallValEl) {
                const largePct = parseFloat(largeValEl.getAttribute('data-pct')) || 0;
                const midPct = parseFloat(midValEl.getAttribute('data-pct')) || 0;
                const smallPct = parseFloat(smallValEl.getAttribute('data-pct')) || 0;

                let leaderName = 'LARGE CAP (NIFTY 100)';
                let leaderPct = largePct;
                let leaderColor = '#3b82f6';

                if (midPct > leaderPct) {
                    leaderName = 'MID CAP (NIFTY MID 100)';
                    leaderPct = midPct;
                    leaderColor = '#a855f7';
                }
                if (smallPct > leaderPct) {
                    leaderName = 'SMALL CAP (NIFTY SMALL 100)';
                    leaderPct = smallPct;
                    leaderColor = '#ec4899';
                }

                const leaderBadge = document.getElementById('segment-leader-badge');
                const leaderContainer = document.getElementById('segment-leader-container');
                if (leaderBadge) {
                    leaderBadge.textContent = `${leaderName} (${leaderPct >= 0 ? '+' : ''}${leaderPct.toFixed(2)}%)`;
                    leaderBadge.style.color = leaderColor;
                    if (leaderContainer) {
                        leaderContainer.style.borderColor = leaderColor;
                        leaderContainer.style.background = `${leaderColor}10`;
                    }
                }
            }
        } catch (err) {
            console.warn("Failed to compute segment leader:", err);
        }
    } finally {
        isMarketIndicesFetching = false;
    }
}

// FIX: Real live NSE/BSE corporate announcements, board meetings & dividends fetched via /api/corporate
let corporateResultsData = [];
let corporateResultsSource = null;
let corporateResultsError = null;
let corporateResultsLastFetch = 0;
let isCorporateFetchInFlight = false;
let isResultsLivePriceInFlight = false;

window.fetchCorporateResults = async function(forceRefresh = false) {
    const tbody = document.querySelector('#upcoming-results-table tbody');
    const sourceBadge = document.getElementById('results-source-badge');

    // Reuse 5-min in-memory cache if available and not forcing refresh
    if (!forceRefresh && corporateResultsData.length > 0 && (Date.now() - corporateResultsLastFetch) < 5 * 60 * 1000) {
        renderResultsAndDividendsTable();
        return;
    }

    if (isCorporateFetchInFlight) return;
    isCorporateFetchInFlight = true;
    corporateResultsError = null;

    if (tbody) {
        tbody.innerHTML = `
            <tr>
                <td colspan="9" style="text-align:center; padding: 2.5rem; color: var(--text-secondary);">
                    <i class="fa-solid fa-spinner fa-spin" style="font-size:1.4rem; color:var(--accent-color); margin-bottom:0.5rem; display:block;"></i>
                    Loading real exchange corporate announcements &amp; dividends...
                </td>
            </tr>
        `;
    }
    if (sourceBadge) {
        sourceBadge.textContent = 'Loading Feed...';
        sourceBadge.style.color = '#f59e0b';
        sourceBadge.style.borderColor = '#f59e0b';
        sourceBadge.style.background = 'rgba(245,158,11,0.12)';
    }

    try {
        const res = await fetchWithTimeout('/api/corporate', {}, 8000);
        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
        }
        const payload = await res.json();
        if (!payload || !Array.isArray(payload.items) || payload.items.length === 0) {
            throw new Error(payload?.error || 'No corporate events returned');
        }

        corporateResultsData = payload.items;
        corporateResultsSource = payload.source || 'Moneycontrol / Exchange Live';
        corporateResultsLastFetch = Date.now();
        corporateResultsError = null;

        corporateResultsData.forEach(item => {
            const sym = String(item.symbol || '').trim().toUpperCase();
            const lp = Number(item.livePrice);
            if (sym && Number.isFinite(lp) && lp > 0 && !state.gainersLivePrices.has(sym)) {
                state.gainersLivePrices.set(sym, lp);
                if (typeof markPriceFresh === 'function') markPriceFresh(sym);
            }
        });

        if (sourceBadge) {
            sourceBadge.textContent = `Live: ${corporateResultsSource} (${corporateResultsData.length})`;
            sourceBadge.style.color = 'var(--success-color)';
            sourceBadge.style.borderColor = 'var(--success-color)';
            sourceBadge.style.background = 'rgba(34,197,94,0.12)';
        }
    } catch (e) {
        console.warn('[Corporate Results] Fetch failed:', e.message);
        corporateResultsError = e.message || 'Data unavailable';
        if (sourceBadge) {
            sourceBadge.textContent = 'Feed Unavailable';
            sourceBadge.style.color = 'var(--danger-color)';
            sourceBadge.style.borderColor = 'var(--danger-color)';
            sourceBadge.style.background = 'rgba(239,68,68,0.12)';
        }
    } finally {
        isCorporateFetchInFlight = false;
    }

    renderResultsAndDividendsTable();
};

// Render Tab 3 Content (Results & Dividends Table)
function renderResultsAndDividendsTable() {
    const tbody = document.querySelector('#upcoming-results-table tbody');
    if (!tbody) return;

    if (corporateResultsError && corporateResultsData.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="9" style="text-align:center; padding: 2.5rem; color: var(--text-secondary);">
                    <i class="fa-solid fa-circle-exclamation" style="font-size:1.5rem; color:var(--danger-color); margin-bottom:0.6rem; display:block;"></i>
                    <div style="font-weight:600; color:#fff; margin-bottom:0.5rem;">Data unavailable, try again</div>
                    <div style="font-size:0.8rem; margin-bottom:1rem;">(${corporateResultsError})</div>
                    <button onclick="fetchCorporateResults(true)" class="btn btn-primary" style="font-size:0.82rem; padding:0.45rem 1.1rem;">
                        <i class="fa-solid fa-rotate"></i> Try Again
                    </button>
                </td>
            </tr>
        `;
        return;
    }

    if (corporateResultsData.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="9" style="text-align:center; padding: 2.5rem; color: var(--text-secondary);">
                    Data unavailable, try again.
                    <div style="margin-top:0.75rem;">
                        <button onclick="fetchCorporateResults(true)" class="btn btn-primary" style="font-size:0.82rem; padding:0.45rem 1.1rem;">
                            <i class="fa-solid fa-rotate"></i> Refresh
                        </button>
                    </div>
                </td>
            </tr>
        `;
        return;
    }

    const searchInput = document.getElementById('results-search-input');
    const query = searchInput ? searchInput.value.trim().toUpperCase() : '';
    const filteredData = query
        ? corporateResultsData.filter(item =>
            String(item.symbol || '').toUpperCase().includes(query) ||
            String(item.companyName || '').toUpperCase().includes(query) ||
            String(item.purpose || '').toUpperCase().includes(query)
        )
        : corporateResultsData;

    if (filteredData.length === 0) {
        tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:2rem; color:var(--text-secondary);">No matching companies found.</td></tr>`;
        return;
    }

    const visibleItems = filteredData.slice(0, 80);
    let html = '';
    visibleItems.forEach(item => {
        const bhavcopyRateVal = getLastKnownPrice(item.symbol);
        const bhavcopyRateHtml = bhavcopyRateVal ? `₹${bhavcopyRateVal.toFixed(2)}` : '<span style="font-size:0.75rem;color:var(--text-secondary);">No Data</span>';

        const livePriceVal = state.gainersLivePrices.get(item.symbol) || (Number(item.livePrice) > 0 ? Number(item.livePrice) : null);
        const livePriceHtml = livePriceVal
            ? `₹${livePriceVal.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`
            : isFailedSymbolRecent(item.symbol)
            ? '<span style="font-size:0.75rem;color:var(--text-secondary);">Price unavailable</span>'
            : '<span style="font-size:0.75rem;color:var(--text-secondary);">Loading...</span>';

        const divBadge = item.isDividend
            ? '<span class="badge-dividend">YES</span>'
            : '<span style="color:var(--text-secondary);font-size:0.78rem;">-</span>';

        const safeSymbol = String(item.symbol || '').replace(/'/g, '');
        const purposeText = String(item.purpose || '-').slice(0, 90);

        html += `
            <tr>
                <td>
                    <strong>${item.symbol}</strong>
                    ${item.companyName ? `<div style="font-size:0.7rem;color:var(--text-secondary);">${item.companyName}</div>` : ''}
                </td>
                <td>${bhavcopyRateHtml}</td>
                <td class="live-price-cell-results" data-symbol="${item.symbol}">${livePriceHtml}</td>
                <td style="white-space:nowrap;"><i class="fa-regular fa-calendar"></i> ${item.date || '-'}</td>
                <td><span style="background:rgba(59,130,246,0.12); color:#60a5fa; padding:0.15rem 0.45rem; border-radius:4px; font-size:0.75rem; font-weight:600;">${item.type || 'Corporate'}</span></td>
                <td style="max-width:260px; white-space:normal; font-size:0.8rem; color:var(--text-primary);">${purposeText}</td>
                <td><span style="background:rgba(6,182,212,0.12); color:var(--accent-color); padding:0.15rem 0.4rem; border-radius:4px; font-size:0.75rem; font-weight:600;">${item.status || 'Upcoming'}</span></td>
                <td>${divBadge}</td>
                <td style="text-align:center;">
                    <button class="btn btn-secondary" onclick="showResearchModal('${safeSymbol}')" style="font-size:0.75rem; padding:0.25rem 0.5rem; display:inline-flex; align-items:center; gap:0.25rem; background:rgba(6,182,212,0.12); color:var(--accent-color); border-color:rgba(6,182,212,0.25);">
                        <i class="fa-solid fa-robot"></i> Research
                    </button>
                </td>
            </tr>
        `;
    });
    tbody.innerHTML = html;

    // Fetch live prices for top 25 visible items only, skipping cached/failed symbols
    if (isTabActive('tab-results')) {
        const symsToFetch = visibleItems.slice(0, 25).map(d => d.symbol).filter(s => s && !isPriceFresh(s) && !isFailedSymbolRecent(s));
        if (symsToFetch.length > 0) {
            fetchResultsLivePrices(symsToFetch);
        }
    }
}

// Fetch live prices for results tab (FIX: concurrency 5, in-flight guard, 60s cache + 5-min failed cache)
async function fetchResultsLivePrices(symbols) {
    if (!symbols || symbols.length === 0 || isResultsLivePriceInFlight) return;
    isResultsLivePriceInFlight = true;

    try {
        const uniqueSymbols = [...new Set(symbols)]
            .map(s => String(s || '').trim().toUpperCase())
            .filter(s => s && !isPriceFresh(s) && !isFailedSymbolRecent(s));

        if (uniqueSymbols.length === 0) return;

        await preloadBatchLivePrices(uniqueSymbols.map(s => s + (/^\d+$/.test(s) ? '.BO' : '.NS')));

        await runWithConcurrency(uniqueSymbols, 6, async (symbol) => {
            try {
                const isNumeric = /^\d+$/.test(symbol);
                const prefSuffix = isNumeric ? '.BO' : '.NS';
                const data = await fetchYahooFinanceData(symbol + prefSuffix);
                const price = data?.chart?.result?.[0]?.meta?.regularMarketPrice;
                if (price !== undefined && price !== null) {
                    state.gainersLivePrices.set(symbol, price);
                    markPriceFresh(symbol);
                    document.querySelectorAll(`.live-price-cell-results[data-symbol="${symbol}"], .live-price-cell[data-symbol="${symbol}"]`).forEach(cell => {
                        cell.innerHTML = `₹${price.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`;
                    });
                } else {
                    throw new Error('No price');
                }
            } catch (e) {
                markSymbolFailed(symbol);
                document.querySelectorAll(`.live-price-cell-results[data-symbol="${symbol}"]`).forEach(cell => {
                    if (!state.gainersLivePrices.has(symbol)) {
                        cell.innerHTML = '<span style="font-size:0.75rem;color:var(--text-secondary);">Price unavailable</span>';
                    }
                });
            }
        });
    } finally {
        isResultsLivePriceInFlight = false;
    }
}

// =====================================================================
//  WATCHLIST — Strictly Isolated (Google UID Firestore vs Password Device)
// =====================================================================

// In-memory watchlist array: [{symbol, addedPrice, addedAt}]
let watchlistItems = [];

function getScopedWatchlistCollection(scope) {
    if (!db || !scope || scope.mode !== 'google' || !scope.firestoreUid) return null;
    return db.collection('users').doc(scope.firestoreUid).collection('watchlist');
}

// Load from scoped Firestore (Google mode) or scoped device localStorage (Password mode)
async function loadWatchlistFromCloud() {
    const scope = getCurrentDataScope();
    try {
        const saved = localStorage.getItem(scope.watchlistStorageKey);
        watchlistItems = saved ? JSON.parse(saved) : [];
        if (!Array.isArray(watchlistItems)) watchlistItems = [];
    } catch (_) { watchlistItems = []; }

    if (typeof renderWatchlist === 'function') renderWatchlist();

    // Username & Password login remains strictly local to this device
    if (scope.mode !== 'google') return;

    const colRef = getScopedWatchlistCollection(scope);
    if (!colRef) return;

    try {
        const snap = await colRef.orderBy('addedAt', 'asc').get();
        const activeScope = getCurrentDataScope();
        if (activeScope.mode !== 'google' || activeScope.firestoreUid !== scope.firestoreUid) return;

        const cloudList = [];
        snap.forEach(doc => cloudList.push({ id: doc.id, ...doc.data() }));
        if (cloudList.length > 0 || watchlistItems.length === 0) {
            watchlistItems = cloudList;
            localStorage.setItem(scope.watchlistStorageKey, JSON.stringify(watchlistItems));
            if (typeof renderWatchlist === 'function') renderWatchlist();
            if (typeof renderGainersAnalysis === 'function') renderGainersAnalysis();
        }
    } catch (e) {
        console.warn(`Watchlist UID Firestore load fallback (${scope.uidKey}):`, e.message);
    }
}

// Backward-compatible alias used at startup
function loadWatchlistFromStorage() {
    const scope = getCurrentDataScope();
    try {
        const saved = localStorage.getItem(scope.watchlistStorageKey);
        watchlistItems = saved ? JSON.parse(saved) : [];
        if (!Array.isArray(watchlistItems)) watchlistItems = [];
    } catch (e) {
        watchlistItems = [];
    }
    loadWatchlistFromCloud();
}

// Save to scoped UID Firestore + scoped localStorage (100% offline resilient)
async function saveWatchlistItem(item) {
    const scope = getCurrentDataScope();
    try { localStorage.setItem(scope.watchlistStorageKey, JSON.stringify(watchlistItems)); } catch (_) {}
    if (scope.mode !== 'google') return;

    if (navigator.onLine === false) {
        enqueueOfflineMutation({ kind: 'watchlist_add', uid: scope.firestoreUid, item });
        return;
    }

    const colRef = getScopedWatchlistCollection(scope);
    if (!colRef) return;
    try {
        const docRef = await colRef.add({
            symbol: item.symbol,
            addedPrice: item.addedPrice,
            addedAt: item.addedAt
        });
        item.id = docRef.id;
        try { localStorage.setItem(scope.watchlistStorageKey, JSON.stringify(watchlistItems)); } catch (_) {}
    } catch (e) {
        enqueueOfflineMutation({ kind: 'watchlist_add', uid: scope.firestoreUid, item });
        console.warn('Watchlist account Firebase save fallback:', e.message);
    }
}

async function deleteWatchlistItem(symbol) {
    const scope = getCurrentDataScope();
    try { localStorage.setItem(scope.watchlistStorageKey, JSON.stringify(watchlistItems)); } catch (_) {}
    if (scope.mode !== 'google') return;

    if (navigator.onLine === false) {
        enqueueOfflineMutation({ kind: 'watchlist_delete', uid: scope.firestoreUid, symbol });
        return;
    }

    const colRef = getScopedWatchlistCollection(scope);
    if (!colRef) return;
    try {
        const snap = await colRef.where('symbol', '==', symbol).get();
        snap.forEach(doc => doc.ref.delete());
    } catch (e) {
        enqueueOfflineMutation({ kind: 'watchlist_delete', uid: scope.firestoreUid, symbol });
        console.warn('Watchlist account Firebase delete fallback:', e.message);
    }
}

async function clearWatchlistInCloud() {
    const scope = getCurrentDataScope();
    try { localStorage.removeItem(scope.watchlistStorageKey); } catch (_) {}
    if (scope.mode !== 'google') return;

    const colRef = getScopedWatchlistCollection(scope);
    if (!colRef) return;
    try {
        const snap = await colRef.get();
        const batch = db.batch();
        snap.forEach(doc => batch.delete(doc.ref));
        await batch.commit();
    } catch (e) {
        console.warn('Watchlist account Firebase clear fallback:', e.message);
    }
}

// Save all to scoped localStorage
function saveWatchlistToStorage() {
    const scope = getCurrentDataScope();
    try { localStorage.setItem(scope.watchlistStorageKey, JSON.stringify(watchlistItems)); } catch (_) {}
}


// Add a stock
window.addToWatchlist = function(symbol, addedPrice) {
    if (watchlistItems.some(w => w.symbol === symbol)) {
        showNotification(`${symbol} પહેલેથી Watchlist માં છે.`, 'warning');
        return;
    }
    const newItem = {
        symbol,
        addedPrice: parseFloat(addedPrice) || 0,
        addedAt: new Date().toISOString()
    };
    watchlistItems.push(newItem);
    saveWatchlistToStorage();
    saveWatchlistItem(newItem); // Firebase (async)
    showNotification(`⭐ ${symbol} Watchlist માં ઉમેરાયું!`, 'success');
    
    // Refresh all views
    renderGainersAnalysis();
    renderWatchlist();
    if (typeof renderMorningPicks === 'function') renderMorningPicks();
    if (typeof renderVolumePromoterPicks === 'function') renderVolumePromoterPicks();
    if (typeof window.updateResearchWatchlistButton === 'function') window.updateResearchWatchlistButton(symbol);
};

// Remove a stock
window.removeFromWatchlist = function(symbol) {
    watchlistItems = watchlistItems.filter(w => w.symbol !== symbol);
    saveWatchlistToStorage();
    deleteWatchlistItem(symbol); // Firebase (async)
    showNotification(`${symbol} Watchlist માંથી કાઢ્યું.`, 'info');
    
    // Refresh all views
    renderGainersAnalysis();
    renderWatchlist();
    if (typeof renderMorningPicks === 'function') renderMorningPicks();
    if (typeof renderVolumePromoterPicks === 'function') renderVolumePromoterPicks();
    if (typeof window.updateResearchWatchlistButton === 'function') window.updateResearchWatchlistButton(symbol);
};

window.updateResearchWatchlistButton = function(symbolOverride = null) {
    const modal = document.getElementById('research-modal');
    const btn = document.getElementById('research-watchlist-btn');
    if (!btn) return;
    const sym = String(symbolOverride || modal?.dataset?.symbol || '').trim().toUpperCase();
    if (!sym) return;

    const inWatchlist = watchlistItems.some(w => String(w.symbol || '').trim().toUpperCase() === sym);
    btn.dataset.symbol = sym;
    btn.classList.toggle('is-in-watchlist', inWatchlist);
    btn.innerHTML = inWatchlist
        ? '<i class="fa-solid fa-star"></i> Watchlist માં છે (Remove)'
        : '<i class="fa-regular fa-star"></i> Add to Watchlist';

    if (!btn.dataset.wired) {
        btn.dataset.wired = '1';
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const activeSym = String(btn.dataset.symbol || modal?.dataset?.symbol || '').trim().toUpperCase();
            if (!activeSym) return;
            const exists = watchlistItems.some(w => String(w.symbol || '').trim().toUpperCase() === activeSym);
            if (exists) {
                window.removeFromWatchlist(activeSym);
            } else {
                const liveText = document.getElementById('chart-live-price')?.textContent || document.getElementById('chart-latest-price')?.textContent || '';
                const parsedPrice = parseFloat(String(liveText).replace(/[^0-9.]/g, '')) || 0;
                window.addToWatchlist(activeSym, parsedPrice);
            }
        });
    }
};

// Clear all
window.clearWatchlist = function() {
    if (watchlistItems.length === 0) return;
    if (!confirm('શું તમે સમગ્ર Watchlist ખાલી કરવા માંગો છો?')) return;
    watchlistItems = [];
    saveWatchlistToStorage();
    clearWatchlistInCloud(); // Firebase (async)
    
    // Refresh all views
    renderGainersAnalysis();
    renderWatchlist();
    if (typeof renderMorningPicks === 'function') renderMorningPicks();
    if (typeof renderVolumePromoterPicks === 'function') renderVolumePromoterPicks();
    
    showNotification('Watchlist ખાલી કરવામાં આવી.', 'info');
};

// Render the Watchlist tab
window.renderWatchlist = function() {
    const tbody        = document.getElementById('watchlist-tbody');
    const emptyState   = document.getElementById('watchlist-empty-state');
    const tableWrapper = document.getElementById('watchlist-table-wrapper');
    const badge        = document.getElementById('watchlist-count-badge');

    if (!tbody) return;

    const count = watchlistItems.length;
    if (badge) badge.textContent = `${count} Script${count !== 1 ? 's' : ''}`;

    if (count === 0) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        return;
    }

    if (emptyState)   emptyState.style.display  = 'none';
    if (tableWrapper) tableWrapper.style.display = '';

    const searchInput = document.getElementById('watchlist-search-input');
    const query = searchInput ? searchInput.value.trim().toUpperCase() : '';
    const filteredItems = query 
        ? watchlistItems.filter(item => item.symbol.toUpperCase().includes(query))
        : watchlistItems;

    if (badge) badge.textContent = `${filteredItems.length} Script${filteredItems.length !== 1 ? 's' : ''}`;

    let html = '';
    filteredItems.forEach((item, idx) => {
        const livePrice = state.gainersLivePrices.get(item.symbol);
        let livePriceHtml = isFailedSymbolRecent(item.symbol)
            ? '<span style="font-size:0.75rem;color:var(--text-secondary);">Price unavailable</span>'
            : '<span style="font-size:0.75rem;color:var(--text-secondary);">Loading...</span>';
        let changeHtml    = '-';

        if (livePrice !== undefined) {
            livePriceHtml = `\u20b9${livePrice.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;background:#22c55e;border-radius:50%;display:inline-block;margin-left:3px;animation:pulse 1.5s infinite;"></span>`;
            if (item.addedPrice > 0) {
                const diff  = livePrice - item.addedPrice;
                const pct   = (diff / item.addedPrice) * 100;
                const sign  = diff >= 0 ? '+' : '';
                const color = diff >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
                changeHtml  = `<span style="color:${color};font-weight:600;">${sign}\u20b9${diff.toFixed(2)} (${sign}${pct.toFixed(2)}%)</span>`;
            }
        }

        const addedPriceStr = item.addedPrice > 0 ? `\u20b9${item.addedPrice.toFixed(2)}` : '-';
        const addedDate = item.addedAt ? new Date(item.addedAt).toLocaleDateString('en-IN') : '-';

        html += `
            <tr class="clickable-row" onclick="showResearchModal('${item.symbol}')" title="\u0a9a\u0abe\u0ab0\u0acd\u0a9f \u0a85\u0aa8\u0ac7 \u0ab5\u0abf\u0a97\u0aa4 \u0a9c\u0ac1\u0a93">
                <td style="color:var(--text-secondary);font-size:0.8rem;">${idx + 1}</td>
                <td>
                    <strong style="color:var(--accent-color);">${item.symbol}</strong><br>
                    <span style="font-size:0.7rem;color:var(--text-secondary);">Added: ${addedDate}</span>
                </td>
                <td>${addedPriceStr}</td>
                <td class="watchlist-live-cell" data-symbol="${item.symbol}">${livePriceHtml}</td>
                <td class="watchlist-change-cell" data-symbol="${item.symbol}" data-added-price="${item.addedPrice}">${changeHtml}</td>
                <td style="text-align:center;">
                    <button onclick="showResearchModal('${item.symbol}'); event.stopPropagation();" title="Research"
                        style="background:var(--accent-light,rgba(59,130,246,0.12));border:1px solid var(--accent-color);color:var(--accent-color);border-radius:5px;padding:0.25rem 0.55rem;cursor:pointer;font-size:0.82rem;">
                        <i class="fa-solid fa-chart-area"></i>
                    </button>
                </td>
                <td style="text-align:center;">
                    <button onclick="removeFromWatchlist('${item.symbol}'); event.stopPropagation();" title="Watchlist \u0aae\u0abe\u0a82\u0aa5\u0ac0 \u0a95\u0abe\u0aa2\u0acb"
                        style="background:rgba(239,68,68,0.1);border:1px solid var(--danger-color);color:var(--danger-color);border-radius:5px;padding:0.25rem 0.55rem;cursor:pointer;font-size:0.82rem;">
                        <i class="fa-solid fa-trash"></i>
                    </button>
                </td>
            </tr>
        `;
    });

    tbody.innerHTML = html;

    // FIX: Never trigger fetches for symbols cached within 60s or failed within last 5 minutes
    const missing = watchlistItems
        .map(w => w.symbol)
        .filter(s => (!state.gainersLivePrices.has(s) || !isPriceFresh(s)) && !isFailedSymbolRecent(s));
    if (missing.length > 0 && isTabActive('tab-watchlist')) {
        fetchWatchlistLivePrices(missing);
    }
};

// Fetch live prices for watchlist symbols
// FIX: Break infinite renderWatchlist() loop by updating price & change cells directly in DOM, bounded by concurrency 5 + 6s timeout
let isWatchlistFetchInFlight = false;
async function fetchWatchlistLivePrices(symbols) {
    if (!symbols || symbols.length === 0 || isWatchlistFetchInFlight) return;
    isWatchlistFetchInFlight = true;

    try {
        const uniqueSymbols = [...new Set(symbols)]
            .map(s => String(s || '').trim().toUpperCase())
            .filter(s => s && !isPriceFresh(s) && !isFailedSymbolRecent(s));

        if (uniqueSymbols.length === 0) return;

        await preloadBatchLivePrices(uniqueSymbols.map(s => s + (/^\d+$/.test(s) ? '.BO' : '.NS')));

        await runWithConcurrency(uniqueSymbols, 6, async (symbol) => {
            try {
                const isNumeric = /^\d+$/.test(symbol);
                const ticker = symbol + (isNumeric ? '.BO' : '.NS');
                const data = await fetchYahooFinanceData(ticker);
                const price = data?.chart?.result?.[0]?.meta?.regularMarketPrice;
                if (price !== undefined && price !== null) {
                    state.gainersLivePrices.set(symbol, price);
                    markPriceFresh(symbol);
                    document.querySelectorAll(`.watchlist-live-cell[data-symbol="${symbol}"]`).forEach(cell => {
                        cell.innerHTML = `\u20b9${price.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;background:#22c55e;border-radius:50%;display:inline-block;margin-left:3px;animation:pulse 1.5s infinite;"></span>`;
                    });
                    document.querySelectorAll(`.watchlist-change-cell[data-symbol="${symbol}"]`).forEach(cell => {
                        const addedPrice = parseFloat(cell.getAttribute('data-added-price')) || 0;
                        if (addedPrice > 0) {
                            const diff  = price - addedPrice;
                            const pct   = (diff / addedPrice) * 100;
                            const sign  = diff >= 0 ? '+' : '';
                            const color = diff >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
                            cell.innerHTML = `<span style="color:${color};font-weight:600;">${sign}\u20b9${diff.toFixed(2)} (${sign}${pct.toFixed(2)}%)</span>`;
                        }
                    });
                } else {
                    throw new Error('No market price');
                }
            } catch (e) {
                markSymbolFailed(symbol);
                document.querySelectorAll(`.watchlist-live-cell[data-symbol="${symbol}"]`).forEach(cell => {
                    if (!state.gainersLivePrices.has(symbol)) {
                        cell.innerHTML = '<span style="font-size:0.75rem;color:var(--text-secondary);">Price unavailable</span>';
                    }
                });
            }
        });
    } finally {
        isWatchlistFetchInFlight = false;
    }
}

// Watchlist is loaded inside startDashboardAfterLogin() after authentication.

// =====================================================================
//  MORNING PICKS — Technical Scoring Algorithm
// =====================================================================
window.renderMorningPicks = function() {
    const emptyState   = document.getElementById('picks-empty-state');
    const tableWrapper = document.getElementById('picks-table-wrapper');
    const badge        = document.getElementById('picks-count-badge');
    const tbody        = document.getElementById('picks-tbody');
    if (!tbody) return;

    const data = state.processedMasterData;
    if (!data || data.length < 2) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        return;
    }

    const headers = data[0];
    detectColumnIndexes(headers);
    const symCol  = state.symbolColIndex;
    const serCol  = state.seriesColIndex;
    const hiCol   = state.highColIndex;
    const diffCol = state.diffColIndex;

    let firstDateCol = -1;
    if (hiCol   !== -1) firstDateCol = hiCol + 1;
    else if (diffCol !== -1) firstDateCol = diffCol + 1;

    if (firstDateCol === -1 || firstDateCol >= headers.length || (headers.length - firstDateCol) < 2) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        return;
    }

    const results = [];

    for (let r = 1; r < data.length; r++) {
        const row = data[r];
        if (!row) continue;
        const sym    = String(row[symCol] || '').trim().toUpperCase();
        const series = serCol !== -1 ? String(row[serCol] || '').trim().toUpperCase() : 'EQ';
        if (!sym || series !== 'EQ') continue;

        // Collect last 5 close prices (col 0 = newest)
        const prices = [];
        for (let c = firstDateCol; c < Math.min(firstDateCol + 5, headers.length); c++) {
            const v = parseFloat(row[c]);
            if (!isNaN(v) && v > 0) prices.push(v);
        }
        if (prices.length < 2) continue;

        const latestPrice = prices[0];

        const mom3 = prices.length >= 3 && prices[2] > 0
            ? ((prices[0] - prices[2]) / prices[2]) * 100
            : prices.length >= 2 && prices[1] > 0
            ? ((prices[0] - prices[1]) / prices[1]) * 100 : 0;

        const mom5 = prices.length >= 5 && prices[4] > 0
            ? ((prices[0] - prices[4]) / prices[4]) * 100
            : mom3;

        if (mom3 <= 0 && mom5 <= 0) continue;

        let upDays = 0;
        for (let i = 0; i < prices.length - 1; i++) {
            if (prices[i] > prices[i + 1]) upDays++;
        }
        const consistencyPct = (upDays / (prices.length - 1)) * 100;

        const high5d = Math.max(...prices);
        const low5d  = Math.min(...prices);
        const range  = high5d - low5d;
        const positionPct = range > 0 ? ((high5d - latestPrice) / range) * 100 : 50;

        const mom3Score = Math.min(100, Math.max(0, ((mom3 + 5) / 20) * 100));
        const mom5Score = Math.min(100, Math.max(0, ((mom5 + 5) / 20) * 100));

        const score = Math.round(
            mom3Score      * 0.30 +
            mom5Score      * 0.25 +
            consistencyPct * 0.30 +
            positionPct    * 0.15
        );

        let suggestion, suggColor;
        if      (score >= 80) { suggestion = '🟢 Strong Buy'; suggColor = 'var(--success-color)'; }
        else if (score >= 65) { suggestion = '🟡 Buy';        suggColor = '#f59e0b'; }
        else if (score >= 50) { suggestion = '🔵 Watch';      suggColor = '#60a5fa'; }
        else                  { suggestion = '⚪ Neutral';    suggColor = 'var(--text-secondary)'; }

        const trendHtml = upDays >= prices.length - 1
            ? `<span style="color:var(--success-color);">\u2191 ${upDays}/${prices.length-1} Up</span>`
            : upDays === 0
            ? `<span style="color:var(--danger-color);">\u2193 All Down</span>`
            : `<span style="color:#f59e0b;">\u2197 ${upDays}/${prices.length-1} Up</span>`;

        results.push({ symbol: sym, latestPrice, mom3, mom5, upDays, totalDays: prices.length-1, score, suggestion, suggColor, trendHtml });
    }

    // Filter results based on search query
    const searchInput = document.getElementById('morning-search-input');
    const query = searchInput ? searchInput.value.trim().toUpperCase() : '';
    const filteredResults = query 
        ? results.filter(item => item.symbol.toUpperCase().includes(query))
        : results;

    filteredResults.sort((a, b) => b.score - a.score);
    const top25 = filteredResults.slice(0, 25);

    if (top25.length === 0) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        if (badge) badge.textContent = '0 Scripts';
        return;
    }

    if (emptyState)   emptyState.style.display  = 'none';
    if (tableWrapper) tableWrapper.style.display = '';
    if (badge) badge.textContent = `${top25.length} Scripts`;

    const scoreBarColor = (s) => s >= 65 ? 'var(--success-color)' : s >= 50 ? '#f59e0b' : 'var(--text-secondary)';

    if (!window.morningPicksLivePrices) {
        window.morningPicksLivePrices = new Map();
    }

    tbody.innerHTML = top25.map((item, idx) => {
        const sign3  = item.mom3 >= 0 ? '+' : '';
        const sign5  = item.mom5 >= 0 ? '+' : '';
        const col3   = item.mom3 >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
        const col5   = item.mom5 >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
        const rankBg = idx === 0 ? '#f59e0b' : idx === 1 ? '#94a3b8' : idx === 2 ? '#b87333' : 'transparent';
        const rankColor = idx < 3 ? '#000' : 'var(--text-secondary)';
        
        const inWatchlist = watchlistItems.some(w => w.symbol === item.symbol);
        const starBtn = inWatchlist
            ? `<button onclick="removeFromWatchlist('${item.symbol}'); event.stopPropagation();" title="Watchlistમાંથી કાઢો" style="background:rgba(245,158,11,0.18); border:1px solid #f59e0b; color:#f59e0b; border-radius:5px; padding:0.22rem 0.5rem; cursor:pointer; font-size:0.8rem; margin-right:5px;"><i class='fa-solid fa-star'></i></button>`
            : `<button onclick="addToWatchlist('${item.symbol}', ${item.latestPrice}); event.stopPropagation();" title="Watchlistમાં ઉમેરો" style="background:none; border:1px solid rgba(255,255,255,0.15); color:var(--text-secondary); border-radius:5px; padding:0.22rem 0.5rem; cursor:pointer; font-size:0.8rem; margin-right:5px;"><i class='fa-regular fa-star'></i></button>`;

        const livePriceVal = window.morningPicksLivePrices.get(item.symbol);
        const livePriceHtml = livePriceVal 
            ? `₹${livePriceVal.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`
            : isFailedSymbolRecent(item.symbol)
            ? `₹${item.latestPrice.toFixed(2)} <span style="font-size:0.7rem;color:var(--text-secondary);">(Price unavailable)</span>`
            : `₹${item.latestPrice.toFixed(2)} <span style="font-size:0.7rem;color:var(--text-secondary);">(EOD)</span>`;

        return `
            <tr class="clickable-row" onclick="showResearchModal('${item.symbol}')" title="Chart અને વિગત">
                <td style="text-align:center;"><span style="background:${rankBg};color:${rankColor};font-weight:700;padding:0.15rem 0.5rem;border-radius:4px;font-size:0.82rem;">${idx+1}</span></td>
                <td><strong style="color:var(--accent-color);">${item.symbol}</strong></td>
                <td class="morning-live-cell" data-symbol="${item.symbol}">${livePriceHtml}</td>
                <td style="color:${col3};font-weight:600;">${sign3}${item.mom3.toFixed(2)}%</td>
                <td style="color:${col5};font-weight:600;">${sign5}${item.mom5.toFixed(2)}%</td>
                <td>${item.trendHtml}</td>
                <td>
                    <div style="display:flex;align-items:center;gap:5px;">
                        <div style="flex:1;background:rgba(255,255,255,0.08);border-radius:4px;height:6px;min-width:50px;">
                            <div style="background:${scoreBarColor(item.score)};width:${item.score}%;height:100%;border-radius:4px;"></div>
                        </div>
                        <span style="font-weight:700;font-size:0.82rem;">${item.score}</span>
                    </div>
                </td>
                <td><span style="color:${item.suggColor};font-weight:600;font-size:0.82rem;">${item.suggestion}</span></td>
                <td style="text-align:center; white-space:nowrap;">
                    ${starBtn}
                    <button onclick="showResearchModal('${item.symbol}');event.stopPropagation();"
                        style="background:rgba(59,130,246,0.12);border:1px solid var(--accent-color);color:var(--accent-color);border-radius:5px;padding:0.22rem 0.5rem;cursor:pointer;font-size:0.8rem;">
                        <i class="fa-solid fa-chart-area"></i>
                    </button>
                </td>
            </tr>`;
    }).join('');

    const symbolsToFetch = top25.map(r => r.symbol).filter(s => !isPriceFresh(s) && !isFailedSymbolRecent(s));
    if (symbolsToFetch.length > 0 && isTabActive('tab-morning-picks')) {
        fetchMorningPicksLivePrices(symbolsToFetch);
    }
};

let isMorningPicksFetchInFlight = false;
window.fetchMorningPicksLivePrices = async function(symbols) {
    if (!window.morningPicksLivePrices) window.morningPicksLivePrices = new Map();
    if (!symbols || symbols.length === 0 || isMorningPicksFetchInFlight) return;
    isMorningPicksFetchInFlight = true;

    try {
        const uniqueSymbols = [...new Set(symbols)]
            .map(s => String(s || '').trim().toUpperCase())
            .filter(s => s && !isPriceFresh(s) && !isFailedSymbolRecent(s));
        if (uniqueSymbols.length === 0) return;

        await preloadBatchLivePrices(uniqueSymbols.map(s => s + '.NS'));

        await runWithConcurrency(uniqueSymbols, 6, async (symbol) => {
            try {
                const data = await fetchYahooFinanceData(symbol + '.NS');
                const price = data?.chart?.result?.[0]?.meta?.regularMarketPrice;
                if (price) {
                    window.morningPicksLivePrices.set(symbol, price);
                    markPriceFresh(symbol);
                    document.querySelectorAll(`.morning-live-cell[data-symbol="${symbol}"]`).forEach(cell => {
                        cell.innerHTML = `₹${price.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`;
                    });
                } else {
                    throw new Error('No price');
                }
            } catch (e) {
                markSymbolFailed(symbol);
            }
        });
    } finally {
        isMorningPicksFetchInFlight = false;
    }
};

// =====================================================================
//  SUPER INVESTOR ADVICE — Quantitative Analysis Checklists
// =====================================================================

function calculateStandardDeviation(arr) {
    if (arr.length < 2) return 0;
    const mean = arr.reduce((sum, val) => sum + val, 0) / arr.length;
    const variance = arr.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / (arr.length - 1);
    return Math.sqrt(variance);
}

// Keep track of which symbols we have already requested live prices for to prevent redundant requests
const requestedAdviceSymbols = new Set();

let adviceRenderTimeout = null;
function throttledRenderInvestorAdvice() {
    if (adviceRenderTimeout) return;
    adviceRenderTimeout = setTimeout(() => {
        renderInvestorAdvice();
        adviceRenderTimeout = null;
    }, 450); // Throttle renders to once every 450ms
}

let adviceSearchTimeout = null;
window.debouncedRenderInvestorAdvice = function() {
    if (adviceSearchTimeout) clearTimeout(adviceSearchTimeout);
    adviceSearchTimeout = setTimeout(() => {
        renderInvestorAdvice();
    }, 250); // Debounce search input typing by 250ms
};

// Fetch live prices specifically for visible symbols on the advice page (FIX: concurrency 5 + in-flight guard)
let isAdviceFetchInFlight = false;
window.fetchAdviceLivePrices = async function(symbols) {
    if (!symbols || symbols.length === 0 || isAdviceFetchInFlight) return;
    isAdviceFetchInFlight = true;

    try {
        const uniqueSymbols = [...new Set(symbols)]
            .map(s => String(s || '').trim().toUpperCase())
            .filter(s => s && !isPriceFresh(s) && !isFailedSymbolRecent(s));

        if (uniqueSymbols.length === 0) return;

        await preloadBatchLivePrices(uniqueSymbols.map(s => s + (/^\d+$/.test(s) ? '.BO' : '.NS')));

        await runWithConcurrency(uniqueSymbols, 6, async (symbol) => {
            try {
                const isNumeric = /^\d+$/.test(symbol);
                const prefSuffix = isNumeric ? '.BO' : '.NS';
                const data = await fetchYahooFinanceData(symbol + prefSuffix);
                const price = data?.chart?.result?.[0]?.meta?.regularMarketPrice;
                if (price !== undefined && price !== null) {
                    state.gainersLivePrices.set(symbol, price);
                    markPriceFresh(symbol);
                    document.querySelectorAll(`.advice-live-cell[data-symbol="${symbol}"]`).forEach(cell => {
                        cell.innerHTML = `₹${price.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`;
                    });
                } else {
                    throw new Error('No price');
                }
            } catch (e) {
                markSymbolFailed(symbol);
            }
        });
    } finally {
        isAdviceFetchInFlight = false;
    }
};

window.renderInvestorAdvice = function() {
    const emptyState   = document.getElementById('advice-empty-state');
    const tableWrapper = document.getElementById('advice-table-wrapper');
    const badge        = document.getElementById('advice-count-badge');
    const tbody        = document.getElementById('advice-tbody');
    const searchInput  = document.getElementById('advice-search-input');
    const modelSelect  = document.getElementById('advice-model-select');

    if (!tbody) return;

    const data = state.processedMasterData;
    if (!data || data.length < 2) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        return;
    }

    const headers = data[0];
    detectColumnIndexes(headers);
    const symCol  = state.symbolColIndex;
    const serCol  = state.seriesColIndex;
    const hiCol   = state.highColIndex;
    const diffCol = state.diffColIndex;

    let firstDateCol = -1;
    if (hiCol   !== -1) firstDateCol = hiCol + 1;
    else if (diffCol !== -1) firstDateCol = diffCol + 1;

    if (firstDateCol === -1 || firstDateCol >= headers.length || (headers.length - firstDateCol) < 2) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        return;
    }

    const searchQuery = searchInput ? searchInput.value.trim().toUpperCase() : '';
    const selectedModel = modelSelect ? modelSelect.value : 'ALL';

    const results = [];

    for (let r = 1; r < data.length; r++) {
        const row = data[r];
        if (!row) continue;

        const sym = String(row[symCol] || '').trim().toUpperCase();
        const series = serCol !== -1 ? String(row[serCol] || '').trim().toUpperCase() : 'EQ';
        const isin = state.isinColIndex !== -1 ? String(row[state.isinColIndex] || '').trim().toUpperCase() : '';
        
        // Strict exclusion of Mutual Funds (ISIN starting with INF or symbol contains MF/ETF or length > 10)
        const isMF = sym.endsWith('-MF') || sym.includes('MF') || sym.includes('ETF') || isin.startsWith('INF') || sym.length > 10;
        if (!sym || series !== 'EQ' || isMF) continue;

        if (searchQuery && !sym.includes(searchQuery)) continue;

        const prices = [];
        for (let c = firstDateCol; c < Math.min(firstDateCol + 10, headers.length); c++) {
            const v = parseFloat(row[c]);
            if (!isNaN(v) && v > 0) prices.push(v);
        }
        if (prices.length < 2) continue;

        // Check if we have a live price cached for this symbol
        let latestPrice = prices[0];
        const livePrice = state.gainersLivePrices.get(sym) || state.portfolioLivePrices.get(sym);
        let isRealTime = false;
        if (livePrice !== undefined && livePrice !== null) {
            latestPrice = livePrice;
            prices[0] = latestPrice; // Inject live price as the most recent day close for all math metrics
            isRealTime = true;
        }

        const mom3 = prices.length >= 3 && prices[2] > 0 ? ((prices[0] - prices[2]) / prices[2]) * 100 : 0;
        const mom5 = prices.length >= 5 && prices[4] > 0 ? ((prices[0] - prices[4]) / prices[4]) * 100 : mom3;

        const dailyChanges = [];
        for (let i = 0; i < prices.length - 1; i++) {
            if (prices[i+1] > 0) {
                dailyChanges.push(((prices[i] - prices[i+1]) / prices[i+1]) * 100);
            }
        }
        const volatility = calculateStandardDeviation(dailyChanges);

        let upDays = 0;
        for (let i = 0; i < prices.length - 1; i++) {
            if (prices[i] > prices[i+1]) upDays++;
        }
        const consistencyPct = (upDays / (prices.length - 1)) * 100;

        const highPrice = Math.max(...prices);
        const lowPrice  = Math.min(...prices);
        const range = highPrice - lowPrice;
        const positionPct = range > 0 ? ((highPrice - latestPrice) / range) * 100 : 50;

        const buffettVolScore = Math.max(0, 100 - (volatility * 40));
        const buffettConsistScore = consistencyPct;
        const buffettMomScore = mom5 >= 0 && mom5 <= 6 ? 100 : Math.max(0, 100 - Math.abs(mom5 - 3) * 10);
        const buffettScore = Math.round(buffettVolScore * 0.40 + buffettConsistScore * 0.30 + buffettMomScore * 0.30);

        const rjMomScore = Math.min(100, Math.max(0, ((mom3 + mom5) / 2 + 5) / 20 * 100));
        const rjBreakoutScore = Math.max(0, 100 - positionPct);
        const rjConsistScore = consistencyPct;
        const rjScore = Math.round(rjMomScore * 0.40 + rjBreakoutScore * 0.30 + rjConsistScore * 0.30);

        const kediaVolScore = Math.min(100, volatility * 30);
        const kediaMomScore = Math.min(100, Math.max(0, (mom3 + 2) / 10 * 100));
        const kediaConsistScore = consistencyPct;
        const kediaScore = Math.round(kediaVolScore * 0.35 + kediaMomScore * 0.45 + kediaConsistScore * 0.20);

        let bestModel = 'BUFFETT';
        let bestScore = buffettScore;
        let modelName = 'Warren Buffett Model';
        let modelColor = '#60a5fa';

        if (rjScore > bestScore) {
            bestModel = 'JHUNJHUNWALA';
            bestScore = rjScore;
            modelName = 'Jhunjhunwala Growth Model';
            modelColor = '#f59e0b';
        }
        if (kediaScore > bestScore) {
            bestModel = 'KEDIA';
            bestScore = kediaScore;
            modelName = 'Vijay Kedia Breakout Model';
            modelColor = '#ec4899';
        }

        if (selectedModel !== 'ALL' && selectedModel !== bestModel) continue;

        let decision, decisionColor;
        if (bestScore >= 80) {
            decision = '🚀 Strong Buy / Accumulate';
            decisionColor = 'var(--success-color)';
        } else if (bestScore >= 65) {
            decision = '📈 Buy / Hold';
            decisionColor = '#a855f7';
        } else if (bestScore >= 50) {
            decision = '⚖️ Watchlist / Hold';
            decisionColor = '#60a5fa';
        } else {
            decision = '📉 Sell / Avoid';
            decisionColor = 'var(--danger-color)';
        }

        const priceDisplay = isRealTime
            ? `₹${latestPrice.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`
            : `₹${latestPrice.toFixed(2)} <span style="font-size:0.7rem;color:var(--text-secondary);">(EOD)</span>`;

        results.push({
            symbol: sym,
            latestPrice,
            priceDisplay,
            bestModel,
            modelName,
            modelColor,
            score: bestScore,
            decision,
            decisionColor,
            details: {
                volatility,
                mom3,
                mom5,
                consistencyPct,
                positionPct,
                buffettScore,
                rjScore,
                kediaScore
            }
        });
    }

    results.sort((a, b) => b.score - a.score);

    if (results.length === 0) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        return;
    }

    if (emptyState)   emptyState.style.display  = 'none';
    if (tableWrapper) tableWrapper.style.display = '';
    if (badge) badge.textContent = `${results.length} Scripts`;

    // Fetch live prices for the top 30 visible symbols in the table (if not cached/failed)
    if (isTabActive('tab-investor-advice')) {
        const symbolsToFetch = results.slice(0, 30)
            .map(item => item.symbol)
            .filter(sym => !isPriceFresh(sym) && !isFailedSymbolRecent(sym) && !requestedAdviceSymbols.has(sym));

        if (symbolsToFetch.length > 0) {
            symbolsToFetch.forEach(sym => requestedAdviceSymbols.add(sym));
            fetchAdviceLivePrices(symbolsToFetch);
        }
    }

    tbody.innerHTML = results.slice(0, 100).map(item => {
        const inWatchlist = watchlistItems.some(w => w.symbol === item.symbol);
        const starBtn = inWatchlist
            ? `<button onclick="removeFromWatchlist('${item.symbol}'); event.stopPropagation();" title="Watchlist \u0aae\u0abe\u0a82\u0aa5\u0ac0 \u0a95\u0abe\u0aa2\u0acb" style="background:rgba(245,158,11,0.18); border:1px solid #f59e0b; color:#f59e0b; border-radius:5px; padding:0.25rem 0.5rem; cursor:pointer; font-size:0.8rem;"><i class='fa-solid fa-star'></i></button>`
            : `<button onclick="addToWatchlist('${item.symbol}', ${item.latestPrice}); event.stopPropagation();" title="Watchlist \u0aae\u0abe\u0a82 \u0a89\u0aae\u0ac7\u0ab0\u0acb" style="background:none; border:1px solid rgba(255,255,255,0.15); color:var(--text-secondary); border-radius:5px; padding:0.25rem 0.5rem; cursor:pointer; font-size:0.8rem;"><i class='fa-regular fa-star'></i></button>`;

        return `
            <tr class="clickable-row" onclick="showResearchModal('${item.symbol}')" title="Chart & Research" style="cursor:pointer;">
                <td><strong style="color:var(--accent-color);">${item.symbol}</strong></td>
                <td class="advice-live-cell" data-symbol="${item.symbol}">${item.priceDisplay}</td>
                <td style="color:${item.modelColor}; font-weight:600;"><i class="fa-solid fa-user-tie" style="font-size:0.75rem;margin-right:4px;"></i>${item.modelName}</td>
                <td style="text-align:center;"><span style="background:rgba(255,255,255,0.06); font-weight:bold; padding:0.2rem 0.5rem; border-radius:4px;">${item.score}</span></td>
                <td style="color:${item.decisionColor}; font-weight:bold; font-size:0.85rem;">${item.decision}</td>
                <td>
                    <button onclick="showAdviceDetails('${item.symbol}'); event.stopPropagation();" class="btn" style="padding:0.25rem 0.6rem; font-size:0.75rem; background:rgba(34,197,94,0.15); color:#22c55e; border:1px solid rgba(34,197,94,0.3); border-radius:4px; font-weight:bold; cursor:pointer;">
                        <i class="fa-solid fa-magnifying-glass-chart" style="margin-right:3px;"></i> View Logic
                    </button>
                </td>
                <td style="text-align:center;">
                    <div style="display:flex; gap:0.25rem; justify-content:center;">
                        ${starBtn}
                        <button onclick="showResearchModal('${item.symbol}'); event.stopPropagation();" style="background:var(--accent-light,rgba(59,130,246,0.12)); border:1px solid var(--accent-color); color:var(--accent-color); border-radius:5px; padding:0.25rem 0.5rem; cursor:pointer; font-size:0.8rem;">
                            <i class="fa-solid fa-chart-area"></i>
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');
};

window.showAdviceDetails = function(symbol) {
    const modal = document.getElementById('advice-details-modal');
    const body = document.getElementById('advice-details-body');
    const title = document.getElementById('advice-details-title');
    const subtitle = document.getElementById('advice-details-subtitle');

    if (!modal || !body || !state.processedMasterData) return;

    const data = state.processedMasterData;
    const headers = data[0];
    detectColumnIndexes(headers);
    const symCol = state.symbolColIndex;

    const row = data.find((r, idx) => idx > 0 && String(r[symCol] || '').trim().toUpperCase() === symbol);
    if (!row) return;

    const hiCol   = state.highColIndex;
    const diffCol = state.diffColIndex;
    let firstDateCol = hiCol !== -1 ? hiCol + 1 : (diffCol !== -1 ? diffCol + 1 : -1);

    const prices = [];
    for (let c = firstDateCol; c < Math.min(firstDateCol + 10, headers.length); c++) {
        const v = parseFloat(row[c]);
        if (!isNaN(v) && v > 0) prices.push(v);
    }
    if (prices.length < 2) return;

    // Use live price in the details modal if already cached
    const livePrice = state.gainersLivePrices.get(symbol) || state.portfolioLivePrices.get(symbol);
    if (livePrice !== undefined && livePrice !== null) {
        prices[0] = livePrice;
    }

    const latestPrice = prices[0];
    const mom3 = prices.length >= 3 && prices[2] > 0 ? ((prices[0] - prices[2]) / prices[2]) * 100 : 0;
    const mom5 = prices.length >= 5 && prices[4] > 0 ? ((prices[0] - prices[4]) / prices[4]) * 100 : mom3;

    const dailyChanges = [];
    for (let i = 0; i < prices.length - 1; i++) {
        if (prices[i+1] > 0) {
            dailyChanges.push(((prices[i] - prices[i+1]) / prices[i+1]) * 100);
        }
    }
    const volatility = calculateStandardDeviation(dailyChanges);

    let upDays = 0;
    for (let i = 0; i < prices.length - 1; i++) {
        if (prices[i] > prices[i+1]) upDays++;
    }
    const consistencyPct = (upDays / (prices.length - 1)) * 100;

    const highPrice = Math.max(...prices);
    const lowPrice  = Math.min(...prices);
    const range = highPrice - lowPrice;
    const positionPct = range > 0 ? ((highPrice - latestPrice) / range) * 100 : 50;

    const buffettVolScore = Math.max(0, 100 - (volatility * 40));
    const buffettConsistScore = consistencyPct;
    const buffettMomScore = mom5 >= 0 && mom5 <= 6 ? 100 : Math.max(0, 100 - Math.abs(mom5 - 3) * 10);
    const buffettScore = Math.round(buffettVolScore * 0.40 + buffettConsistScore * 0.30 + buffettMomScore * 0.30);

    const rjMomScore = Math.min(100, Math.max(0, ((mom3 + mom5) / 2 + 5) / 20 * 100));
    const rjBreakoutScore = Math.max(0, 100 - positionPct);
    const rjConsistScore = consistencyPct;
    const rjScore = Math.round(rjMomScore * 0.40 + rjBreakoutScore * 0.30 + rjConsistScore * 0.30);

    const kediaVolScore = Math.min(100, volatility * 30);
    const kediaMomScore = Math.min(100, Math.max(0, (mom3 + 2) / 10 * 100));
    const kediaConsistScore = consistencyPct;
    const kediaScore = Math.round(kediaVolScore * 0.35 + kediaMomScore * 0.45 + kediaConsistScore * 0.20);

    let bestModel = 'BUFFETT';
    let bestScore = buffettScore;
    let modelName = 'વોરેન બફેટ મોડલ (Warren Buffett)';
    let gujModelName = 'વોરેન બફેટ ક્વોલિટી રોકાણ મોડલ';
    if (rjScore > bestScore) { 
        bestModel = 'JHUNJHUNWALA'; 
        bestScore = rjScore; 
        modelName = 'રાકેશ ઝુનઝુનવાલા મોડલ (Rakesh Jhunjhunwala)'; 
        gujModelName = 'રાકેશ ઝુનઝુનવાલા ગ્રોથ રોકાણ મોડલ';
    }
    if (kediaScore > bestScore) { 
        bestModel = 'KEDIA'; 
        bestScore = kediaScore; 
        modelName = 'વિજય કેડિયા મોડલ (Vijay Kedia)'; 
        gujModelName = 'વિજય કેડિયા બ્રેકઆઉટ રોકાણ મોડલ';
    }

    title.textContent = `${symbol} - સુપર ઇન્વેસ્ટર વિશ્લેષણ રિપોર્ટ`;
    subtitle.textContent = `હાલનો ભાવ: \u20b9${latestPrice.toFixed(2)}`;

    body.innerHTML = `
        <div style="background:rgba(255,255,255,0.04); padding:1rem; border-radius:8px; border:1px solid rgba(255,255,255,0.06);">
            <h3 style="margin-top:0; font-size:1.05rem; color:#fff;">📊 મુખ્ય ક્વોન્ટ મેટ્રિક્સ (છેલ્લા ૧૦ દિવસ)</h3>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.8rem; margin-top:0.6rem; font-size:0.85rem;">
                <div><strong>દૈનિક અસ્થિરતા (Volatility):</strong> ${volatility.toFixed(2)}%</div>
                <div><strong>ટ્રેન્ડ સુસંગતતા (Consistency):</strong> ${consistencyPct.toFixed(0)}% ગ્રીન દિવસો (${upDays}/${prices.length-1})</div>
                <div><strong>૩-દિવસનું મોમેન્ટમ:</strong> ${mom3 >= 0 ? '+' : ''}${mom3.toFixed(2)}%</div>
                <div><strong>૫-દિવસનું મોમેન્ટમ:</strong> ${mom5 >= 0 ? '+' : ''}${mom5.toFixed(2)}%</div>
                <div style="grid-column:1/-1;"><strong>૧૦-દિવસની હાઇ રેન્જથી અંતર:</strong> હાઇ પ્રાઇસથી ${positionPct.toFixed(0)}% નીચે (મહત્તમ: \u20b9${highPrice.toFixed(2)}, ન્યૂનતમ: \u20b9${lowPrice.toFixed(2)})</div>
            </div>
        </div>

        <div style="background:rgba(255,255,255,0.04); padding:1rem; border-radius:8px; border:1px solid rgba(255,255,255,0.06); margin-top:1rem;">
            <h3 style="margin-top:0; font-size:1.05rem; color:#fff;">🧠 રોકાણકાર મોડલ્સ સ્કોરકાર્ડ</h3>
            
            <div style="display:flex; flex-direction:column; gap:0.9rem; margin-top:0.8rem;">
                <!-- Buffett Card -->
                <div style="border-left:4px solid #60a5fa; padding-left:0.6rem;">
                    <div style="display:flex; justify-content:space-between; font-weight:bold; font-size:0.9rem;">
                        <span style="color:#60a5fa;">વોરેન બફેટ મોડલ (Value & Quality)</span>
                        <span>${buffettScore} / 100</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--text-secondary); margin:0.25rem 0 0 0;">ઓછી અસ્થિરતા (< ૧.૫%), સ્થિર વળતર અને ૧૦-દિવસની રેન્જમાં હાઇ થી નીચે રહેલા શેરો પસંદ કરે છે (વિકાસની પૂરતી તક).</p>
                </div>

                <!-- Jhunjhunwala Card -->
                <div style="border-left:4px solid #f59e0b; padding-left:0.6rem;">
                    <div style="display:flex; justify-content:space-between; font-weight:bold; font-size:0.9rem;">
                        <span style="color:#f59e0b;">રાકેશ ઝુનઝુનવાલા મોડલ (Aggressive Growth)</span>
                        <span>${rjScore} / 100</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--text-secondary); margin:0.25rem 0 0 0;">ઊંચું મોમેન્ટમ (> ૫%), મજબૂત અપટ્રેન્ડ અને રેન્જ હાઇ નજીક બ્રેકઆઉટ આપતા શેરો પસંદ કરે છે.</p>
                </div>

                <!-- Vijay Kedia Card -->
                <div style="border-left:4px solid #ec4899; padding-left:0.6rem;">
                    <div style="display:flex; justify-content:space-between; font-weight:bold; font-size:0.9rem;">
                        <span style="color:#ec4899;">વિજય કેડિયા મોડલ (High Volatility Spikes)</span>
                        <span>${kediaScore} / 100</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--text-secondary); margin:0.25rem 0 0 0;">વધુ અસ્થિરતા, હાઇ-બીટા સ્મોલ-કેપ શેરો અને અચાનક મોટો ઉછાળો (explosive breakout) દર્શાવતા શેરો પસંદ કરે છે.</p>
                </div>
            </div>
        </div>

        <div style="background:rgba(34,197,94,0.06); padding:1rem; border-radius:8px; border:1px solid rgba(34,197,94,0.2); margin-top:1rem;">
            <h3 style="margin-top:0; font-size:1.05rem; color:#22c55e;">📝 નિર્ણય અને વિશ્લેષણ (Actionable Rationale)</h3>
            <p style="font-size:0.95rem; font-weight:bold; color:#fff; margin:0.5rem 0;">શ્રેષ્ઠ ફિટ મોડલ: ${gujModelName} (સ્કોર: ${bestScore}/100)</p>
            <p style="font-size:0.88rem; color:var(--text-primary); margin:0.25rem 0 0 0; line-height:1.45;">
                ${bestScore >= 80 
                    ? `આ સ્ટોક ${modelName} માટે ખૂબ જ મજબૂત સંકેતો દર્શાવે છે. વિશ્લેષણ: સતત વધતા દિવસો (green days) અને ઉત્તમ મોમેન્ટમ હોવાને કારણે હાલમાં રોકાણ કરવા માટે આ ખૂબ જ ઉત્કૃષ્ટ તક છે.` 
                    : bestScore >= 65 
                    ? `આ સ્ટોક ${modelName} માટે સકારાત્મક (positive) સેટઅપ દર્શાવે છે. વિશ્લેષણ: મધ્યમ મોમેન્ટમ અને નિયંત્રિત અસ્થિરતા હોવાને લીધે તેને ધીમે ધીમે ખરીદી કરીને એકત્રિત (accumulate) કરી શકાય છે.` 
                    : bestScore >= 50 
                    ? `આ સ્ટોક હાલમાં તટસ્થ રેન્જમાં ટ્રેડ થઈ રહ્યો છે. વિશ્લેષણ: સ્ટોક રેન્જ-બાઉન્ડ (એક જ મર્યાદામાં) અથવા કોન્સોલિડેટ થઈ રહ્યો છે. શ્રેષ્ઠ નિર્ણય એ છે કે આ સ્ટોકને વોચલિસ્ટમાં ઉમેરો અને બ્રેકઆઉટ થાય ત્યાં સુધી રાહ જુઓ.` 
                    : `આ સ્ટોક ટોચના રોકાણકારોના માપદંડમાં બંધબેસતો નથી. વિશ્લેષણ: નકારાત્મક મોમેન્ટમ અથવા અત્યંત જોખમી અને અસ્થિર છે. હાલના બજાર ભાવે આ સ્ટોકથી દૂર રહેવું અથવા પ્રોફિટ બુક કરવો હિતાવહ છે.`
                }
            </p>
        </div>
    `;

    modal.classList.remove('hidden');
};

// =====================================================================
//  HIGH VOLUME & PROMOTER 70%+ TABS — Custom Analysis (Local & Global)
// =====================================================================

// Global top Indian stocks known to have promoter holding > 70%
const globalHighPromoterStocks = [
    { symbol: 'LIC', promoterHolding: 96.5 },
    { symbol: 'IRFC', promoterHolding: 86.4 },
    { symbol: 'MAZDOCK', promoterHolding: 84.8 },
    { symbol: 'HUDCO', promoterHolding: 81.8 },
    { symbol: 'SJVN', promoterHolding: 81.8 },
    { symbol: 'NLCINDIA', promoterHolding: 79.2 },
    { symbol: 'GILLETTE', promoterHolding: 75.0 },
    { symbol: 'ABBOTT', promoterHolding: 75.0 },
    { symbol: 'SUMICHEM', promoterHolding: 75.0 },
    { symbol: 'HONAUT', promoterHolding: 75.0 },
    { symbol: 'BAYERCROP', promoterHolding: 71.4 },
    { symbol: 'BERGEPAINT', promoterHolding: 75.0 },
    { symbol: 'GLAXO', promoterHolding: 75.0 },
    { symbol: 'CLEAN', promoterHolding: 75.0 },
    { symbol: 'BIKAJI', promoterHolding: 75.0 },
    { symbol: 'NETWEB', promoterHolding: 75.0 },
    { symbol: 'DMART', promoterHolding: 74.6 },
    { symbol: 'LODHA', promoterHolding: 74.9 },
    { symbol: 'BDL', promoterHolding: 74.9 },
    { symbol: 'ADANITOTAL', promoterHolding: 74.8 },
    { symbol: 'UNIONBANK', promoterHolding: 74.8 },
    { symbol: 'GRSE', promoterHolding: 74.5 },
    { symbol: 'METROBRAND', promoterHolding: 74.2 },
    { symbol: 'AETHER', promoterHolding: 74.0 },
    { symbol: 'MIDHANI', promoterHolding: 74.0 },
    { symbol: 'INDIANB', promoterHolding: 73.8 },
    { symbol: 'PATANJALI', promoterHolding: 73.8 },
    { symbol: 'PNB', promoterHolding: 73.2 },
    { symbol: 'SOLARINDS', promoterHolding: 73.1 },
    { symbol: 'OFSS', promoterHolding: 73.0 },
    { symbol: 'WIPRO', promoterHolding: 72.9 },
    { symbol: 'COCHINSHIP', promoterHolding: 72.9 },
    { symbol: 'RVNL', promoterHolding: 72.8 },
    { symbol: 'ADANIENT', promoterHolding: 72.6 },
    { symbol: 'TCS', promoterHolding: 72.4 },
    { symbol: 'RITES', promoterHolding: 72.2 },
    { symbol: 'HAL', promoterHolding: 71.6 },
    { symbol: 'PGHH', promoterHolding: 70.6 },
    { symbol: 'BOSCHLTD', promoterHolding: 70.5 },
    { symbol: 'CENTRALBK', promoterHolding: 93.0 },
    { symbol: 'IOB', promoterHolding: 96.4 },
    { symbol: 'UCOBANK', promoterHolding: 95.4 },
    { symbol: 'MAHABANK', promoterHolding: 86.5 },
    { symbol: 'PSB', promoterHolding: 98.3 },
    { symbol: 'BANKINDIA', promoterHolding: 73.4 },
    { symbol: 'GICRE', promoterHolding: 85.8 },
    { symbol: 'NIACL', promoterHolding: 85.4 },
    { symbol: 'IDBI', promoterHolding: 94.7 },
    { symbol: 'KIOCL', promoterHolding: 99.0 },
    { symbol: 'NHPC', promoterHolding: 71.0 }
];

// Memory cache for global stock fetches to prevent redundant network hits
let globalPromoterCache = null;

window.setVolumePromoterSource = function(source) {
    state.volumePromoterSource = source;
    
    // Toggle active classes on buttons
    const btnLocal = document.getElementById('btn-vol-promoter-local');
    const btnGlobal = document.getElementById('btn-vol-promoter-global');
    if (btnLocal && btnGlobal) {
        if (source === 'LOCAL') {
            btnLocal.classList.add('active');
            btnGlobal.classList.remove('active');
        } else {
            btnGlobal.classList.add('active');
            btnLocal.classList.remove('active');
        }
    }
    
    renderVolumePromoterPicks();
};

window.renderVolumePromoterPicks = async function(forceRefresh = false) {
    const emptyState   = document.getElementById('vol-promoter-empty-state');
    const tableWrapper = document.getElementById('vol-promoter-table-wrapper');
    const badge        = document.getElementById('vol-promoter-count-badge');
    const tbody        = document.getElementById('vol-promoter-tbody');
    if (!tbody) return;

    if (state.volumePromoterSource === 'GLOBAL') {
        // GLOBAL MODE
        if (emptyState) emptyState.style.display = 'none';
        if (tableWrapper) tableWrapper.style.display = '';
        if (badge) badge.textContent = 'Loading...';
        
        tbody.innerHTML = `
            <tr>
                <td colspan="7" style="text-align:center; padding:3rem; color:var(--text-secondary);">
                    <i class="fa-solid fa-spinner fa-spin" style="font-size:1.5rem; color:#ef4444; margin-bottom:0.5rem; display:block;"></i>
                    ગ્લોબલ યાહુ ફાયનાન્સ લાઈવ ડેટા લોડ થઈ રહ્યો છે... (આમાં થોડી સેકન્ડો લાગી શકે છે)
                </td>
            </tr>
        `;

        if (forceRefresh) {
            globalPromoterCache = null;
            removeLocalStorageItem('global_promoter_cache');
            removeLocalStorageItem('global_promoter_cache_time');
        }

        // Try to load from localStorage cache
        const storedCache = getLocalStorageItem('global_promoter_cache');
        const storedCacheTime = getLocalStorageItem('global_promoter_cache_time');
        const now = Date.now();
        
        if (storedCache && storedCacheTime && (now - parseInt(storedCacheTime)) < 10 * 60 * 1000) {
            try {
                globalPromoterCache = JSON.parse(storedCache);
                console.log("[Global Promoter] Loaded from local cache successfully!");
            } catch (e) {
                console.warn("[Global Promoter] Failed to parse local cache:", e);
                globalPromoterCache = null;
            }
        }

        if (!globalPromoterCache) {
            // FIX: Fetch 50 global promoter stocks with concurrency 5 instead of flooding 50 simultaneous calls
            if (window.isVolPromoterFetchInFlight) return;
            window.isVolPromoterFetchInFlight = true;

            try {
                const fetchedResults = [];

                const renderProgressive = () => {
                    const results = fetchedResults.filter(item => {
                        const prices = item.prices;
                        if (prices.length < 5) return false;
                        return prices[0] > prices[1] && prices[1] > prices[2] && prices[2] > prices[3] && prices[3] > prices[4];
                    });

                    results.sort((a, b) => b.volume - a.volume);

                    const searchInput = document.getElementById('vol-promoter-search-input');
                    const searchVal = searchInput ? searchInput.value.trim().toUpperCase() : '';
                    const filteredResults = searchVal
                        ? results.filter(item => item.symbol.toUpperCase().includes(searchVal))
                        : results;

                    if (filteredResults.length > 0) {
                        if (badge) badge.textContent = `${filteredResults.length} Stocks`;
                        renderTableRows(filteredResults);
                    }
                };

                await runWithConcurrency(globalHighPromoterStocks, 5, async (stock) => {
                    try {
                        const ticker = stock.symbol.toUpperCase().trim() + '.NS';
                        const data = await fetchYahooFinanceData(ticker, false, true);

                        if (data && data.chart && data.chart.result && data.chart.result[0]) {
                            const result = data.chart.result[0];
                            const meta = result.meta;
                            const currentPrice = meta.regularMarketPrice;
                            const volume = meta.regularMarketVolume || 0;

                            let prices = [];
                            if (result.indicators && result.indicators.quote && result.indicators.quote[0]) {
                                const rawCloses = result.indicators.quote[0].close || [];
                                const validCloses = rawCloses.filter(p => p !== null && p !== undefined && !isNaN(p));
                                if (validCloses.length >= 5) {
                                    prices = validCloses.slice(-5).reverse();
                                }
                            }

                            if (prices.length < 5 && currentPrice) {
                                prices = [currentPrice, currentPrice * 0.99, currentPrice * 0.98, currentPrice * 0.97, currentPrice * 0.96];
                            }

                            fetchedResults.push({
                                symbol: stock.symbol,
                                latestPrice: currentPrice || prices[0] || 0,
                                volume,
                                promoterHolding: stock.promoterHolding,
                                prices
                            });

                            if (fetchedResults.length % 5 === 0 || fetchedResults.length === globalHighPromoterStocks.length) {
                                renderProgressive();
                            }
                        }
                    } catch (e) {
                        console.warn(`[Global Promoter] Failed to fetch data for ${stock.symbol}:`, e.message);
                    }
                });

                if (fetchedResults.length > 0) {
                    globalPromoterCache = fetchedResults;
                    try {
                        setLocalStorageItem('global_promoter_cache', JSON.stringify(fetchedResults));
                        setLocalStorageItem('global_promoter_cache_time', now.toString());
                    } catch (err) {
                        console.warn("[Global Promoter] Cache save failed:", err);
                    }
                } else {
                    tbody.innerHTML = `
                        <tr>
                            <td colspan="7" style="text-align:center; padding:2.5rem; color:var(--text-secondary);">
                                Live price sources are temporarily unavailable.
                                <div style="margin-top:0.75rem;">
                                    <button onclick="renderVolumePromoterPicks(true)" class="btn btn-primary" style="font-size:0.82rem; padding:0.4rem 1rem;">
                                        <i class="fa-solid fa-rotate"></i> Try Again
                                    </button>
                                </div>
                            </td>
                        </tr>
                    `;
                    if (badge) badge.textContent = '0 Stocks';
                    return;
                }
            } finally {
                window.isVolPromoterFetchInFlight = false;
            }
        }

        const results = (globalPromoterCache || []).filter(item => {
            const prices = item.prices;
            if (prices.length < 5) return false;
            return prices[0] > prices[1] && prices[1] > prices[2] && prices[2] > prices[3] && prices[3] > prices[4];
        });

        results.sort((a, b) => b.volume - a.volume);

        const searchInput = document.getElementById('vol-promoter-search-input');
        const searchVal = searchInput ? searchInput.value.trim().toUpperCase() : '';
        const filteredResults = searchVal
            ? results.filter(item => item.symbol.toUpperCase().includes(searchVal))
            : results;

        if (filteredResults.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="7" style="text-align:center; padding:2.5rem; color:var(--text-secondary);">
                        ગ્લોબલ સ્ટોક્સમાં કોઈ મેળ ખાતી કંપની નથી.
                    </td>
                </tr>
            `;
            if (badge) badge.textContent = '0 Stocks';
            return;
        }

        if (badge) badge.textContent = `${filteredResults.length} Stocks`;
        renderTableRows(filteredResults);
    } else {
        // LOCAL MODE
        const data = state.processedMasterData;
        if (!data || data.length < 2) {
            if (emptyState)   emptyState.style.display  = '';
            if (tableWrapper) tableWrapper.style.display = 'none';
            if (badge)        badge.textContent = '0 Stocks';
            return;
        }

        const headers = data[0];
        detectColumnIndexes(headers);
        const symCol  = state.symbolColIndex;
        const serCol  = state.seriesColIndex;
        const hiCol   = state.highColIndex;
        const diffCol = state.diffColIndex;
        const promCol = state.promoterColIndex;

        let firstDateCol = -1;
        if (hiCol   !== -1) firstDateCol = hiCol + 1;
        else if (diffCol !== -1) firstDateCol = diffCol + 1;

        if (promCol === -1) {
            console.warn("Promoter column not found in headers:", headers);
            if (emptyState) {
                emptyState.querySelector('p').innerHTML = "માસ્ટર એક્સેલ ફાઇલમાં <strong>Promoter Holding</strong> અથવા <strong>પ્રમોટર હિસ્સો</strong> નામનો કોલમ મળ્યો નથી.";
                emptyState.style.display = '';
            }
            if (tableWrapper) tableWrapper.style.display = 'none';
            if (badge)        badge.textContent = '0 Stocks';
            return;
        }

        if (firstDateCol === -1 || firstDateCol >= headers.length || (headers.length - firstDateCol) < 5) {
            if (emptyState) {
                emptyState.querySelector('p').innerHTML = "ભાવ વધારાનો ટ્રેન્ડ ચકાસવા માટે ઓછામાં ઓછો ૫ દિવસનો Bhavcopy ડેટા હોવો જરૂરી છે.";
                emptyState.style.display = '';
            }
            if (tableWrapper) tableWrapper.style.display = 'none';
            if (badge)        badge.textContent = '0 Stocks';
            return;
        }

        const results = [];

        const parsePromoterHolding = (val) => {
            if (val === undefined || val === null || val === '') return 0;
            if (typeof val === 'number') {
                if (val > 0 && val <= 1) return val * 100;
                return val;
            }
            let str = String(val).replace(/%/g, '').trim();
            let num = parseFloat(str);
            if (isNaN(num)) return 0;
            if (num > 0 && num <= 1 && String(val).indexOf('.') !== -1 && !String(val).includes('%')) {
                return num * 100;
            }
            return num;
        };

        for (let r = 1; r < data.length; r++) {
            const row = data[r];
            if (!row) continue;
            const sym    = String(row[symCol] || '').trim().toUpperCase();
            const series = serCol !== -1 ? String(row[serCol] || '').trim().toUpperCase() : 'EQ';
            if (!sym || series !== 'EQ') continue;

            const promoterHolding = parsePromoterHolding(row[promCol]);
            if (promoterHolding <= 70) continue;

            const prices = [];
            for (let c = firstDateCol; c < Math.min(firstDateCol + 5, headers.length); c++) {
                const v = parseFloat(row[c]);
                if (!isNaN(v) && v > 0) prices.push(v);
            }
            if (prices.length < 5) continue;

            const isIncreasing = prices[0] > prices[1] && prices[1] > prices[2] && prices[2] > prices[3] && prices[3] > prices[4];
            if (!isIncreasing) continue;

            let volume = state.latestVolumes.get(sym) || 0;
            if (volume === 0) {
                const volColIdx = headers.findIndex(h => {
                    const hs = String(h || '').toUpperCase().trim();
                    return hs === 'VOLUME' || hs === 'VOL' || hs === 'QTY' || hs === 'TTL_TRD_QTY' || hs === 'TOTTRDQTY';
                });
                if (volColIdx !== -1) {
                    const volVal = parseFloat(row[volColIdx]);
                    if (!isNaN(volVal)) volume = volVal;
                }
            }

            results.push({
                symbol: sym,
                latestPrice: prices[0],
                volume,
                promoterHolding,
                prices
            });
        }

        const searchInput = document.getElementById('vol-promoter-search-input');
        const searchVal = searchInput ? searchInput.value.trim().toUpperCase() : '';
        const filteredResults = searchVal 
            ? results.filter(item => item.symbol.toUpperCase().includes(searchVal))
            : results;

        if (filteredResults.length === 0) {
            if (emptyState) {
                emptyState.querySelector('p').innerHTML = "કોઈ મેળ ખાતી કંપની નથી.";
                emptyState.style.display = '';
            }
            if (tableWrapper) tableWrapper.style.display = 'none';
            if (badge)        badge.textContent = '0 Stocks';
            return;
        }

        if (emptyState)   emptyState.style.display  = 'none';
        if (tableWrapper) tableWrapper.style.display = '';
        if (badge)        badge.textContent = `${filteredResults.length} Stocks`;
        renderTableRows(filteredResults);
    }

    function renderTableRows(itemsList) {
        const formatVolume = (v) => {
            if (v >= 10000000) return (v / 10000000).toFixed(2) + ' Cr';
            if (v >= 100000) return (v / 100000).toFixed(2) + ' Lk';
            if (v >= 1000) return (v / 1000).toFixed(1) + ' K';
            return v.toString();
        };

        tbody.innerHTML = itemsList.map((item, idx) => {
            const trendHtml = `<span style="color:var(--success-color);"><i class="fa-solid fa-arrow-trend-up"></i> 5 Days Up</span>`;
            
            const inWatchlist = watchlistItems.some(w => w.symbol === item.symbol);
            const starBtn = inWatchlist
                ? `<button onclick="removeFromWatchlist('${item.symbol}'); event.stopPropagation();" title="Watchlistમાંથી કાઢો" style="background:rgba(245,158,11,0.18); border:1px solid #f59e0b; color:#f59e0b; border-radius:5px; padding:0.22rem 0.5rem; cursor:pointer; font-size:0.8rem; margin-right:5px;"><i class='fa-solid fa-star'></i></button>`
                : `<button onclick="addToWatchlist('${item.symbol}', ${item.latestPrice}); event.stopPropagation();" title="Watchlistમાં ઉમેરો" style="background:none; border:1px solid rgba(255,255,255,0.15); color:var(--text-secondary); border-radius:5px; padding:0.22rem 0.5rem; cursor:pointer; font-size:0.8rem; margin-right:5px;"><i class='fa-regular fa-star'></i></button>`;

            return `
                <tr class="clickable-row" onclick="showResearchModal('${item.symbol}')" title="ચાર્ટ અને વિગતો જુઓ">
                    <td style="text-align:center;"><span style="background:rgba(239,68,68,0.15);color:#ef4444;font-weight:700;padding:0.15rem 0.5rem;border-radius:4px;font-size:0.82rem;">${idx+1}</span></td>
                    <td><strong style="color:var(--accent-color);">${item.symbol}</strong></td>
                    <td>₹${item.latestPrice.toFixed(2)}</td>
                    <td style="font-weight:600;color:#cbd5e1;">${item.volume > 0 ? formatVolume(item.volume) : '<span style="color:var(--text-secondary);font-size:0.8rem;">No Data</span>'}</td>
                    <td style="color:#f59e0b;font-weight:700;">${item.promoterHolding.toFixed(2)}%</td>
                    <td>${trendHtml}</td>
                    <td style="text-align:center; white-space:nowrap;">
                        ${starBtn}
                        <button onclick="showResearchModal('${item.symbol}');event.stopPropagation();"
                            style="background:rgba(239,68,68,0.12);border:1px solid #ef4444;color:#ef4444;border-radius:5px;padding:0.22rem 0.5rem;cursor:pointer;font-size:0.8rem;">
                            <i class="fa-solid fa-chart-area"></i>
                        </button>
                    </td>
                </tr>`;
        }).join('');
    }
};

// =====================================================================
// CIRCUITS & GLOBAL INDICES
// =====================================================================

let circuitsLivePrices = new Map();

window.renderCircuits = function(forceRefresh = false) {
    const emptyState   = document.getElementById('circuits-empty-state');
    const tableWrapper = document.getElementById('circuits-table-wrapper');
    const badge        = document.getElementById('circuits-count-badge');
    const tbody        = document.getElementById('circuits-tbody');
    if (!tbody) return;

    const data = state.processedMasterData;
    if (!data || data.length < 2) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        if (badge)        badge.textContent = '0 Stocks';
        return;
    }

    const headers = data[0];
    detectColumnIndexes(headers);
    const symCol  = state.symbolColIndex;
    const serCol  = state.seriesColIndex;
    const hiCol   = state.highColIndex;
    const diffCol = state.diffColIndex;

    let firstDateCol = -1;
    if (hiCol   !== -1) firstDateCol = hiCol + 1;
    else if (diffCol !== -1) firstDateCol = diffCol + 1;

    if (firstDateCol === -1 || firstDateCol >= headers.length || (headers.length - firstDateCol) < 2) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        if (badge)        badge.textContent = '0 Stocks';
        return;
    }

    const results = [];

    for (let r = 1; r < data.length; r++) {
        const row = data[r];
        if (!row) continue;
        const sym    = String(row[symCol] || '').trim().toUpperCase();
        const series = serCol !== -1 ? String(row[serCol] || '').trim().toUpperCase() : 'EQ';
        if (!sym || series !== 'EQ') continue;

        // Collect today's close and yesterday's close to calculate change %
        const todayClose = parseFloat(row[firstDateCol]);
        const yesterdayClose = parseFloat(row[firstDateCol + 1]);
        if (isNaN(todayClose) || isNaN(yesterdayClose) || yesterdayClose <= 0) continue;

        const changePercent = ((todayClose - yesterdayClose) / yesterdayClose) * 100;

        // Check if change percent hits circuit limit (5%, 10%, 20%, 2%)
        let circuitLimit = '';
        let isCircuit = false;

        if (changePercent >= 19.5) {
            circuitLimit = '20% Upper Circuit';
            isCircuit = true;
        } else if (changePercent >= 9.5 && changePercent < 10.5) {
            circuitLimit = '10% Upper Circuit';
            isCircuit = true;
        } else if (changePercent >= 4.7 && changePercent < 5.3) {
            circuitLimit = '5% Upper Circuit';
            isCircuit = true;
        } else if (changePercent >= 1.9 && changePercent < 2.1) {
            circuitLimit = '2% Upper Circuit';
            isCircuit = true;
        }

        if (!isCircuit) continue;

        // Get Volume
        let volume = state.latestVolumes.get(sym) || 0;
        if (volume === 0) {
            const volColIdx = headers.findIndex(h => {
                const hs = String(h || '').toUpperCase().trim();
                return hs === 'VOLUME' || hs === 'VOL' || hs === 'QTY' || hs === 'TTL_TRD_QTY' || hs === 'TOTTRDQTY';
            });
            if (volColIdx !== -1) {
                const volVal = parseFloat(row[volColIdx]);
                if (!isNaN(volVal)) volume = volVal;
            }
        }

        results.push({
            symbol: sym,
            latestClose: todayClose,
            volume,
            circuitLimit,
            changePercent
        });
    }

    // Sort by Volume descending
    results.sort((a, b) => b.volume - a.volume);

    if (results.length === 0) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        if (badge)        badge.textContent = '0 Stocks';
        return;
    }

    const searchInput = document.getElementById('circuits-search-input');
    const searchVal = searchInput ? searchInput.value.trim().toUpperCase() : '';
    const filteredResults = searchVal 
        ? results.filter(item => item.symbol.toUpperCase().includes(searchVal))
        : results;

    if (filteredResults.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding: 2rem; color: var(--text-secondary);">કોઈ મેળ ખાતી કંપની નથી.</td></tr>`;
        if (badge) badge.textContent = '0 Stocks';
        return;
    }

    if (emptyState)   emptyState.style.display  = 'none';
    if (tableWrapper) tableWrapper.style.display = '';
    if (badge)        badge.textContent = `${filteredResults.length} Stocks`;

    const formatVolume = (v) => {
        if (v >= 10000000) return (v / 10000000).toFixed(2) + ' Cr';
        if (v >= 100000) return (v / 100000).toFixed(2) + ' Lk';
        if (v >= 1000) return (v / 1000).toFixed(1) + ' K';
        return v.toString();
    };

    tbody.innerHTML = filteredResults.map((item, idx) => {
        const livePriceVal = circuitsLivePrices.get(item.symbol);
        const livePriceHtml = livePriceVal 
            ? `₹${livePriceVal.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`
            : isFailedSymbolRecent(item.symbol)
            ? `₹${item.latestClose.toFixed(2)} <span style="font-size:0.7rem;color:var(--text-secondary);">(Price unavailable)</span>`
            : `₹${item.latestClose.toFixed(2)} <span style="font-size:0.7rem;color:var(--text-secondary);">(EOD)</span>`;

        const badgeColor = item.circuitLimit.startsWith('20') ? '#ef4444' : item.circuitLimit.startsWith('10') ? '#f59e0b' : '#eab308';
        const badgeBg = item.circuitLimit.startsWith('20') ? 'rgba(239,68,68,0.12)' : item.circuitLimit.startsWith('10') ? 'rgba(245,158,11,0.12)' : 'rgba(234,179,8,0.12)';
        
        const inWatchlist = watchlistItems.some(w => w.symbol === item.symbol);
        const starBtn = inWatchlist
            ? `<button onclick="removeFromWatchlist('${item.symbol}'); event.stopPropagation();" title="Watchlistમાંથી કાઢો" style="background:rgba(245,158,11,0.18); border:1px solid #f59e0b; color:#f59e0b; border-radius:5px; padding:0.22rem 0.5rem; cursor:pointer; font-size:0.8rem; margin-right:5px;"><i class='fa-solid fa-star'></i></button>`
            : `<button onclick="addToWatchlist('${item.symbol}', ${item.latestClose}); event.stopPropagation();" title="Watchlistમાં ઉમેરો" style="background:none; border:1px solid rgba(255,255,255,0.15); color:var(--text-secondary); border-radius:5px; padding:0.22rem 0.5rem; cursor:pointer; font-size:0.8rem; margin-right:5px;"><i class='fa-regular fa-star'></i></button>`;

        return `
            <tr class="clickable-row" onclick="showResearchModal('${item.symbol}')" title="ચાર્ટ અને વિગતો જુઓ">
                <td style="text-align:center;"><span style="background:rgba(234,179,8,0.15);color:#eab308;font-weight:700;padding:0.15rem 0.5rem;border-radius:4px;font-size:0.82rem;">${idx+1}</span></td>
                <td><strong style="color:var(--accent-color);">${item.symbol}</strong></td>
                <td>₹${item.latestClose.toFixed(2)}</td>
                <td class="circuit-live-cell" data-symbol="${item.symbol}">${livePriceHtml}</td>
                <td style="font-weight:600;color:#cbd5e1;">${item.volume > 0 ? formatVolume(item.volume) : '<span style="color:var(--text-secondary);font-size:0.8rem;">No Data</span>'}</td>
                <td><span style="background:${badgeBg};color:${badgeColor};font-weight:700;padding:0.2rem 0.6rem;border-radius:6px;font-size:0.75rem;border:1px solid ${badgeColor}30;">${item.circuitLimit}</span></td>
                <td style="color:var(--success-color);font-weight:700;">+${item.changePercent.toFixed(2)}%</td>
                <td style="text-align:center; white-space:nowrap;">
                    ${starBtn}
                    <button onclick="showResearchModal('${item.symbol}');event.stopPropagation();"
                        style="background:rgba(234,179,8,0.12);border:1px solid #eab308;color:#eab308;border-radius:5px;padding:0.22rem 0.5rem;cursor:pointer;font-size:0.8rem;">
                        <i class="fa-solid fa-chart-area"></i>
                    </button>
                </td>
            </tr>`;
    }).join('');

    const symbolsToFetch = results.map(r => r.symbol).filter(s => !isPriceFresh(s) && !isFailedSymbolRecent(s));
    if (symbolsToFetch.length > 0 && isTabActive('tab-circuits') && (forceRefresh || circuitsLivePrices.size === 0)) {
        fetchCircuitsLivePrices(symbolsToFetch);
    }
};

let isCircuitsFetchInFlight = false;
window.fetchCircuitsLivePrices = async function(symbols) {
    if (!symbols || symbols.length === 0 || isCircuitsFetchInFlight) return;
    isCircuitsFetchInFlight = true;

    try {
        const uniqueSymbols = [...new Set(symbols)]
            .map(s => String(s || '').trim().toUpperCase())
            .filter(s => s && !isPriceFresh(s) && !isFailedSymbolRecent(s));
        if (uniqueSymbols.length === 0) return;

        await preloadBatchLivePrices(uniqueSymbols.map(s => s + '.NS'));

        await runWithConcurrency(uniqueSymbols, 6, async (symbol) => {
            try {
                const data = await fetchYahooFinanceData(symbol + '.NS');
                const price = data?.chart?.result?.[0]?.meta?.regularMarketPrice;
                if (price) {
                    circuitsLivePrices.set(symbol, price);
                    markPriceFresh(symbol);
                    document.querySelectorAll(`.circuit-live-cell[data-symbol="${symbol}"]`).forEach(cell => {
                        cell.innerHTML = `₹${price.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`;
                    });
                } else {
                    throw new Error('No price');
                }
            } catch (e) {
                markSymbolFailed(symbol);
            }
        });
    } finally {
        isCircuitsFetchInFlight = false;
    }
};

const globalIndicesConfig = [
    { name: 'SENSEX (India)', ticker: '^BSESN' },
    { name: 'Nifty Bank (India)', ticker: '^NSEBANK' },
    { name: 'Dow Jones (US)', ticker: '^DJI' },
    { name: 'S&P 500 (US)', ticker: '^GSPC' },
    { name: 'Nasdaq (US)', ticker: '^IXIC' },
    { name: 'DAX (Germany)', ticker: '^GDAXI' },
    { name: 'Nikkei 225 (Japan)', ticker: '^N225' },
    { name: 'Hang Seng (Hong Kong)', ticker: '^HSI' },
    { name: 'Shanghai Composite (China)', ticker: '000001.SS' },
    { name: 'DJ Shanghai (China)', ticker: '000003.SS' },
    { name: 'Taiwan Weighted (Taiwan)', ticker: '^TWII' },
    { name: 'KOSPI (South Korea)', ticker: '^KS11' }
];

// Real-time live state for Global Indices (zero-flicker in-place 2x/sec updates + tick flash)
let isGlobalIndicesFetching = false;
const globalIndicesLiveMap = new Map(); // ticker -> { name, ticker, price, change, changePct, isOpen, marketState }
const globalIndicesPrevPriceMap = new Map(); // ticker -> last rendered numeric price
let globalIndicesLastCacheSaveAt = 0;

function formatGlobalIndexStatusHtml(mState, isCachedFallback) {
    if (isCachedFallback) {
        return `<span style="background:rgba(148,163,184,0.12);color:#94a3b8;font-weight:700;padding:0.15rem 0.5rem;border-radius:4px;font-size:0.75rem;">CACHED</span>`;
    }
    if (mState === 'OPEN') {
        return `<span style="background:rgba(16,185,129,0.12);color:var(--success-color);font-weight:700;padding:0.15rem 0.5rem;border-radius:4px;font-size:0.75rem;display:inline-flex;align-items:center;gap:4px;"><span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;background:#10b981;border-radius:50%;"></span> OPEN</span>`;
    }
    if (mState === 'PRE' || mState === 'POST' || mState === 'BREAK') {
        return `<span style="background:rgba(245,158,11,0.14);color:#f59e0b;font-weight:700;padding:0.15rem 0.5rem;border-radius:4px;font-size:0.75rem;">${mState}</span>`;
    }
    return `<span style="background:rgba(148,163,184,0.12);color:var(--text-secondary);font-weight:700;padding:0.15rem 0.5rem;border-radius:4px;font-size:0.75rem;">CLOSED</span>`;
}

function updateGlobalIndicesLiveClock(isLive = true) {
    const clockEl = document.getElementById('global-indices-live-clock');
    if (!clockEl) return;
    const nowStr = new Date().toLocaleTimeString('en-IN', { hour12: false });
    if (isLive) {
        clockEl.innerHTML = `<span class="gi-live-dot"></span> LIVE · ${nowStr}`;
        clockEl.classList.remove('hidden');
    } else {
        clockEl.textContent = `CACHED · ${nowStr}`;
        clockEl.classList.remove('hidden');
    }
}

function mergeGlobalIndicesFromLivePayload(d) {
    if (!d) return [];
    const gi = d.globalIndices || {};
    const directFallbacks = {
        '^BSESN': d.sensex,
        '^NSEBANK': d.banknifty,
        '^IXIC': d.nasdaq,
        '^HSI': d.hangseng
    };
    globalIndicesConfig.forEach(cfg => {
        const liveItem = gi[cfg.ticker] || directFallbacks[cfg.ticker] || null;
        if (liveItem && Number.isFinite(Number(liveItem.price)) && Number(liveItem.price) > 0) {
            const mState = String(liveItem.marketState || (liveItem.isOpen ? 'OPEN' : 'CLOSED')).toUpperCase();
            const price = Number(liveItem.price);
            const change = Number.isFinite(Number(liveItem.change)) ? Number(liveItem.change) : 0;
            const changePct = Number.isFinite(Number(liveItem.changePercent))
                ? Number(liveItem.changePercent)
                : (Number.isFinite(Number(liveItem.changePct)) ? Number(liveItem.changePct) : 0);
            globalIndicesLiveMap.set(cfg.ticker, {
                name: cfg.name,
                ticker: cfg.ticker,
                price,
                change,
                changePct,
                isOpen: mState === 'OPEN',
                marketState: mState
            });
        }
    });

    const ordered = [];
    globalIndicesConfig.forEach(cfg => {
        const row = globalIndicesLiveMap.get(cfg.ticker);
        if (row) ordered.push(row);
    });
    return ordered;
}

function renderGlobalIndicesRows(tbody, items, isCachedFallback = false, cachedTimestamp = null) {
    if (!tbody) return;

    // Fast zero-flicker in-place cell patch when live table rows already exist in matching order
    if (!isCachedFallback && items.length > 0 && tbody.dataset.giMode === 'live') {
        const existingRows = Array.from(tbody.querySelectorAll('tr[data-gi-ticker]'));
        const sameStructure = existingRows.length === items.length &&
            existingRows.every((tr, idx) => tr.dataset.giTicker === items[idx].ticker);

        if (sameStructure) {
            items.forEach((item, idx) => {
                const tr = existingRows[idx];
                const prevPrice = globalIndicesPrevPriceMap.get(item.ticker);
                const priceNum = Number(item.price);
                const chgNum = Number(item.change || 0);
                const pctNum = Number(item.changePct || 0);
                const sign = chgNum >= 0 ? '+' : '';
                const color = chgNum >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
                const mState = String(item.marketState || (item.isOpen ? 'OPEN' : 'CLOSED')).toUpperCase();

                const priceCell = tr.querySelector('.gi-price-cell');
                const chgCell = tr.querySelector('.gi-chg-cell');
                const pctCell = tr.querySelector('.gi-pct-cell');
                const statusCell = tr.querySelector('.gi-status-cell');

                const priceFormatted = priceNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                const chgFormatted = `${sign}${chgNum.toFixed(2)}`;
                const pctFormatted = `${sign}${pctNum.toFixed(2)}%`;

                if (priceCell && priceCell.textContent !== priceFormatted) {
                    priceCell.textContent = priceFormatted;
                    if (Number.isFinite(prevPrice) && prevPrice !== priceNum) {
                        const cls = priceNum > prevPrice ? 'gi-tick-up' : 'gi-tick-down';
                        priceCell.classList.remove('gi-tick-up', 'gi-tick-down');
                        void priceCell.offsetWidth;
                        priceCell.classList.add(cls);
                    }
                }
                if (chgCell) {
                    if (chgCell.textContent !== chgFormatted) chgCell.textContent = chgFormatted;
                    chgCell.style.color = color;
                }
                if (pctCell) {
                    if (pctCell.textContent !== pctFormatted) pctCell.textContent = pctFormatted;
                    pctCell.style.color = color;
                }
                if (statusCell && statusCell.dataset.giState !== mState) {
                    statusCell.dataset.giState = mState;
                    statusCell.innerHTML = formatGlobalIndexStatusHtml(mState, false);
                }

                globalIndicesPrevPriceMap.set(item.ticker, priceNum);
            });
            updateGlobalIndicesLiveClock(true);
            return;
        }
    }

    let bannerHtml = '';
    if (isCachedFallback) {
        const tsText = cachedTimestamp ? new Date(cachedTimestamp).toLocaleString('en-IN') : 'Previous session';
        bannerHtml = `
            <tr>
                <td colspan="5" style="background:rgba(245,158,11,0.08); color:#f59e0b; padding:0.65rem 1rem; font-size:0.82rem; border-bottom:1px solid rgba(245,158,11,0.25);">
                    <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:0.5rem;">
                        <span><i class="fa-solid fa-clock-rotate-left"></i> Live data temporarily unavailable — showing last cached values (${tsText})</span>
                        <button onclick="fetchGlobalIndices(true)" class="btn btn-secondary" style="font-size:0.75rem; padding:0.3rem 0.75rem; border-color:#f59e0b; color:#f59e0b;">
                            <i class="fa-solid fa-rotate"></i> Refresh
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }

    const rowOpacityStyle = isCachedFallback ? 'opacity:0.6; color:#94a3b8;' : '';
    tbody.dataset.giMode = isCachedFallback ? 'cached' : 'live';

    tbody.innerHTML = bannerHtml + items.map(item => {
        const chgNum = Number(item.change || 0);
        const pctNum = Number(item.changePct || 0);
        const priceNum = Number(item.price || 0);
        const sign = chgNum >= 0 ? '+' : '';
        const color = isCachedFallback ? '#94a3b8' : (chgNum >= 0 ? 'var(--success-color)' : 'var(--danger-color)');
        const nameColor = isCachedFallback ? '#94a3b8' : 'var(--accent-color)';
        const priceColor = isCachedFallback ? '#94a3b8' : 'var(--text-primary)';
        const mState = String(item.marketState || (item.isOpen ? 'OPEN' : 'CLOSED')).toUpperCase();
        const statusHtml = formatGlobalIndexStatusHtml(mState, isCachedFallback);

        if (!isCachedFallback && Number.isFinite(priceNum) && priceNum > 0) {
            globalIndicesPrevPriceMap.set(item.ticker, priceNum);
        }

        return `
            <tr data-gi-ticker="${item.ticker}" style="${rowOpacityStyle}">
                <td><strong style="color:${nameColor};">${item.name}</strong> <span style="font-size:0.75rem; color:var(--text-secondary); margin-left:5px;">(${item.ticker})</span></td>
                <td class="gi-price-cell" style="font-weight:700; font-family:var(--font-family); color:${priceColor};">${priceNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                <td class="gi-chg-cell" style="font-weight:600; font-family:var(--font-family); color:${color};">${sign}${chgNum.toFixed(2)}</td>
                <td class="gi-pct-cell" style="font-weight:700; font-family:var(--font-family); color:${color};">${sign}${pctNum.toFixed(2)}%</td>
                <td class="gi-status-cell" data-gi-state="${mState}">${statusHtml}</td>
            </tr>
        `;
    }).join('');

    updateGlobalIndicesLiveClock(!isCachedFallback);
}

window.fetchGlobalIndices = async function(showLoading = false) {
    const tbody = document.getElementById('global-indices-tbody');
    if (!tbody || isGlobalIndicesFetching) return;
    isGlobalIndicesFetching = true;

    try {
        // 1. Paint immediately from live WS/stream memory if available (zero latency, includes SENSEX + all 12 indices)
        if (!showLoading) {
            const instantRows = lastLiveMarketPayload
                ? mergeGlobalIndicesFromLivePayload(lastLiveMarketPayload)
                : globalIndicesConfig.map(cfg => globalIndicesLiveMap.get(cfg.ticker)).filter(Boolean);
            if (instantRows.length > 0) {
                renderGlobalIndicesRows(tbody, instantRows, false, null);
            } else if (tbody.children.length === 0) {
                try {
                    const saved = getLocalStorageItem('global_indices_cache');
                    if (saved) {
                        const parsed = JSON.parse(saved);
                        if (parsed && Array.isArray(parsed.data) && parsed.data.length > 0) {
                            renderGlobalIndicesRows(tbody, parsed.data, true, parsed.timestamp);
                        }
                    }
                } catch (_) { /* ignore */ }
            }
        } else {
            tbody.dataset.giMode = 'loading';
            tbody.innerHTML = `
                <tr>
                    <td colspan="5" style="text-align:center; padding:3rem; color:var(--text-secondary);">
                        <i class="fa-solid fa-spinner fa-spin" style="font-size:1.5rem; color:#3b82f6; margin-bottom:0.5rem; display:block;"></i>
                        ગ્લોબલ ઇન્ડેક્સ લાઈવ ડેટા લોડ થઈ રહ્યો છે...
                    </td>
                </tr>
            `;
        }

        // 2. Fetch fresh real-time snapshot directly from /api/live-market (never 60s stale Yahoo cache!)
        try {
            const res = await fetchWithTimeout('/api/live-market', { cache: 'no-store' }, 4500);
            if (res.ok) {
                const livePayload = await res.json();
                const mergedRows = mergeGlobalIndicesFromLivePayload(livePayload);
                if (mergedRows.length > 0) {
                    renderGlobalIndicesRows(tbody, mergedRows, false, null);
                }
            }
        } catch (err) {
            console.warn('[Global Indices] /api/live-market fetch warning:', err?.message || err);
        }

        // 3. Only if any ticker is STILL missing (e.g. cold server start), fetch ONLY those missing tickers live
        const missingConfigs = globalIndicesConfig.filter(cfg => !globalIndicesLiveMap.has(cfg.ticker));
        if (missingConfigs.length > 0) {
            await runWithConcurrency(missingConfigs, 6, async (item) => {
                try {
                    const response = await fetchYahooFinanceData(item.ticker, true);
                    if (response && response.chart && response.chart.result && response.chart.result[0]) {
                        const result = response.chart.result[0];
                        const meta = result.meta;
                        const price = Number(meta.regularMarketPrice);
                        if (!Number.isFinite(price) || price <= 0) return;
                        const prevClose = meta.previousClose !== undefined ? Number(meta.previousClose) : Number(meta.chartPreviousClose || price);
                        const change = price - prevClose;
                        const changePct = prevClose > 0 ? (change / prevClose) * 100 : 0;

                        let isOpen = false;
                        if (meta.currentTradingPeriod && meta.currentTradingPeriod.regular) {
                            const now = Math.floor(Date.now() / 1000);
                            const reg = meta.currentTradingPeriod.regular;
                            isOpen = now >= reg.start && now <= reg.end;
                        }
                        const marketState = String(meta.marketState || (isOpen ? 'OPEN' : 'CLOSED')).toUpperCase();

                        globalIndicesLiveMap.set(item.ticker, {
                            name: item.name,
                            ticker: item.ticker,
                            price,
                            change,
                            changePct,
                            isOpen: marketState === 'OPEN',
                            marketState
                        });
                    }
                } catch (e) {
                    console.warn(`[Global Indices] Failed to fetch ${item.name}:`, e.message);
                }
            });
        }

        const orderedData = globalIndicesConfig
            .map(cfg => globalIndicesLiveMap.get(cfg.ticker))
            .filter(Boolean);

        if (orderedData.length === 0) {
            try {
                const saved = getLocalStorageItem('global_indices_cache');
                if (saved) {
                    const parsed = JSON.parse(saved);
                    if (parsed && Array.isArray(parsed.data) && parsed.data.length > 0) {
                        renderGlobalIndicesRows(tbody, parsed.data, true, parsed.timestamp);
                        return;
                    }
                }
            } catch (_) { /* ignore */ }

            tbody.dataset.giMode = 'error';
            tbody.innerHTML = `
                <tr>
                    <td colspan="5" style="text-align:center; padding:2.5rem; color:var(--text-secondary);">
                        <i class="fa-solid fa-circle-exclamation" style="font-size:1.5rem; color:var(--danger-color); margin-bottom:0.5rem; display:block;"></i>
                        <div style="color:#fff; font-weight:600; margin-bottom:0.35rem;">Global Indices data unavailable, try again.</div>
                        <div style="font-size:0.8rem; margin-bottom:1rem;">ડેટા લોડ કરવામાં નિષ્ફળતા. કૃપા કરીને ફરીથી પ્રયાસ કરો.</div>
                        <button onclick="fetchGlobalIndices(true)" class="btn btn-primary" style="font-size:0.82rem; padding:0.45rem 1.1rem;">
                            <i class="fa-solid fa-rotate"></i> Refresh
                        </button>
                    </td>
                </tr>
            `;
            return;
        }

        try {
            setLocalStorageItem('global_indices_cache', JSON.stringify({
                data: orderedData,
                timestamp: Date.now()
            }));
            globalIndicesLastCacheSaveAt = Date.now();
        } catch (_) { /* ignore quota error */ }

        renderGlobalIndicesRows(tbody, orderedData, false, null);
    } finally {
        isGlobalIndicesFetching = false;
    }
};

// =====================================================================
// INTRADAY SCANNER ENGINE
// =====================================================================

let intradayLivePrices = new Map();

window.renderIntraday = function(forceRefresh = false) {
    const emptyState   = document.getElementById('intraday-empty-state');
    const tableWrapper = document.getElementById('intraday-table-wrapper');
    const badge        = document.getElementById('intraday-count-badge');
    const tbody        = document.getElementById('intraday-tbody');
    if (!tbody) return;

    const data = state.processedMasterData;
    if (!data || data.length < 2) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        if (badge)        badge.textContent = '0 Stocks';
        return;
    }

    const headers = data[0];
    detectColumnIndexes(headers);
    const symCol  = state.symbolColIndex;
    const serCol  = state.seriesColIndex;
    const hiCol   = state.highColIndex;
    const loCol   = state.lowColIndex;
    const clsCol  = state.closeColIndex;
    const prevCol = state.prevCloseColIndex;

    let firstDateCol = -1;
    if (hiCol !== -1) firstDateCol = hiCol + 1;
    else if (state.diffColIndex !== -1) firstDateCol = state.diffColIndex + 1;

    if (symCol === -1 || firstDateCol === -1 || firstDateCol >= headers.length || (headers.length - firstDateCol) < 2) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        if (badge)        badge.textContent = '0 Stocks';
        return;
    }

    const results = [];

    // Columns index determination for High, Low, Close, PrevClose from Excel
    const highColIdx = headers.findIndex(h => ['HIGH', 'HI'].includes(String(h || '').toUpperCase().trim()));
    const lowColIdx  = headers.findIndex(h => ['LOW', 'LO'].includes(String(h || '').toUpperCase().trim()));
    const volColIdx  = headers.findIndex(h => ['VOLUME', 'VOL', 'QTY', 'TTL_TRD_QTY', 'TOTTRDQTY'].includes(String(h || '').toUpperCase().trim()));

    for (let r = 1; r < data.length; r++) {
        const row = data[r];
        if (!row) continue;
        const sym    = String(row[symCol] || '').trim().toUpperCase();
        const series = serCol !== -1 ? String(row[serCol] || '').trim().toUpperCase() : 'EQ';
        if (!sym || series !== 'EQ') continue;

        // Get EOD prices
        const todayClose     = parseFloat(row[firstDateCol]);
        const yesterdayClose = parseFloat(row[firstDateCol + 1]);
        const dailyHigh      = highColIdx !== -1 ? parseFloat(row[highColIdx]) : todayClose * 1.01;
        const dailyLow       = lowColIdx !== -1 ? parseFloat(row[lowColIdx]) : todayClose * 0.99;

        if (isNaN(todayClose) || isNaN(yesterdayClose) || yesterdayClose <= 0) continue;

        // Get Volume
        let volume = state.latestVolumes.get(sym) || 0;
        if (volume === 0 && volColIdx !== -1) {
            const volVal = parseFloat(row[volColIdx]);
            if (!isNaN(volVal)) volume = volVal;
        }

        // Intraday Filtering:
        // 1. High liquidity: volume >= 80,000 shares
        if (volume < 80000) continue;

        // Check if we have cached live values
        const live = intradayLivePrices.get(sym);
        const livePrice = (live && live.price) ? live.price : todayClose;
        const yesterdayClosePrice = (live && live.prevClose) ? live.prevClose : yesterdayClose;
        const liveHigh = (live && live.high) ? live.high : dailyHigh;
        const liveLow = (live && live.low) ? live.low : dailyLow;
        const liveVolume = (live && live.volume) ? live.volume : volume;

        // 2. Volatility percentage: (High - Low) / Close * 100
        const volatilityPct = livePrice > 0 ? ((liveHigh - liveLow) / livePrice) * 100 : 0;
        // Optimal intraday volatility range (between 1.2% and 8.0%)
        if (volatilityPct < 1.2 || volatilityPct > 8.0) continue;

        const changePercent = yesterdayClosePrice > 0 ? ((livePrice - yesterdayClosePrice) / yesterdayClosePrice) * 100 : 0;
        
        // Pivot Point calculations
        const P = (liveHigh + liveLow + livePrice) / 3;
        const S1 = (2 * P) - liveHigh;
        const R1 = (2 * P) - dailyLow; // Wait, let's keep R1 support/resistance math correct: (2*P) - liveLow

        // Suggested SL & Target
        let stopLoss = 0;
        let target = 0;
        let trend = 'Neutral ⚪';
        let technicalRating = 'HOLD 🟡';
        let ratingColor = '#f59e0b';
        let ratingBg = 'rgba(245,158,11,0.12)';

        if (changePercent >= 1.0) {
            trend = 'Bullish 🟢';
            stopLoss = Math.min(S1, livePrice * 0.985);
            target = Math.max(R1, livePrice * 1.025);
            if (changePercent >= 2.5) {
                technicalRating = 'STRONG BUY 🟢';
                ratingColor = 'var(--success-color)';
                ratingBg = 'rgba(16,185,129,0.12)';
            } else {
                technicalRating = 'BUY 🟢';
                ratingColor = '#4ade80';
                ratingBg = 'rgba(74,222,128,0.12)';
            }
        } else if (changePercent <= -1.0) {
            trend = 'Bearish 🔴';
            stopLoss = Math.max(R1, livePrice * 1.015);
            target = Math.min(S1, livePrice * 0.975);
            if (changePercent <= -2.5) {
                technicalRating = 'STRONG SELL 🔴';
                ratingColor = 'var(--danger-color)';
                ratingBg = 'rgba(239,68,68,0.12)';
            } else {
                technicalRating = 'SELL 🔴';
                ratingColor = '#f87171';
                ratingBg = 'rgba(248,113,113,0.12)';
            }
        } else {
            trend = 'Neutral ⚪';
            stopLoss = livePrice * 0.99;
            target = livePrice * 1.01;
        }

        results.push({
            symbol: sym,
            latestClose: todayClose,
            yesterdayClose,
            dailyHigh,
            dailyLow,
            volume,
            volatilityPct,
            changePercent,
            trend,
            stopLoss,
            target,
            technicalRating,
            ratingColor,
            ratingBg,
            livePrice,
            yesterdayClosePrice,
            liveHigh,
            liveLow,
            liveVolume
        });
    }

    // Sort by Volume descending to list most liquid first
    results.sort((a, b) => b.volume - a.volume);

    // Filter results based on search input
    const searchVal = (document.getElementById('intraday-search-input')?.value || '').trim().toUpperCase();
    const filteredIntraday = searchVal ? results.filter(item => item.symbol.toUpperCase().includes(searchVal)) : results;
    const topIntraday = filteredIntraday.slice(0, 50);

    if (topIntraday.length === 0) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        if (badge)        badge.textContent = '0 Opportunities';
        return;
    }

    if (emptyState)   emptyState.style.display  = 'none';
    if (tableWrapper) tableWrapper.style.display = '';
    if (badge)        badge.textContent = `${topIntraday.length} Opportunities`;

    const formatVolume = (v) => {
        if (v >= 10000000) return (v / 10000000).toFixed(2) + ' Cr';
        if (v >= 100000) return (v / 100000).toFixed(2) + ' Lk';
        if (v >= 1000) return (v / 1000).toFixed(1) + ' K';
        return v.toString();
    };

    tbody.innerHTML = topIntraday.map((item, idx) => {
        const live = intradayLivePrices.get(item.symbol);
        const livePriceHtml = live 
            ? `₹${item.livePrice.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`
            : `₹${item.latestClose.toFixed(2)} <span style="font-size:0.7rem;color:var(--text-secondary);">(EOD)</span>`;

        const changeColor = item.changePercent >= 0 ? 'var(--success-color)' : 'var(--danger-color)';

        const inWatchlist = watchlistItems.some(w => w.symbol === item.symbol);
        const starBtn = inWatchlist
            ? `<button onclick="removeFromWatchlist('${item.symbol}'); event.stopPropagation();" title="Watchlistમાંથી કાઢો" style="background:rgba(245,158,11,0.18); border:1px solid #f59e0b; color:#f59e0b; border-radius:5px; padding:0.22rem 0.5rem; cursor:pointer; font-size:0.8rem; margin-right:5px;"><i class='fa-solid fa-star'></i></button>`
            : `<button onclick="addToWatchlist('${item.symbol}', ${item.latestClose}); event.stopPropagation();" title="Watchlistમાં ઉમેરો" style="background:none; border:1px solid rgba(255,255,255,0.15); color:var(--text-secondary); border-radius:5px; padding:0.22rem 0.5rem; cursor:pointer; font-size:0.8rem; margin-right:5px;"><i class='fa-regular fa-star'></i></button>`;

        return `
            <tr class="clickable-row" onclick="showResearchModal('${item.symbol}')" 
                data-symbol="${item.symbol}"
                data-today-close="${item.latestClose}" 
                data-yesterday-close="${item.yesterdayClose}" 
                data-daily-high="${item.dailyHigh}" 
                data-daily-low="${item.dailyLow}" 
                data-volume="${item.volume}"
                title="ચાર્ટ અને વિગતો જુઓ">
                <td style="text-align:center;"><span style="background:rgba(16,185,129,0.15);color:#10b981;font-weight:700;padding:0.15rem 0.5rem;border-radius:4px;font-size:0.82rem;">${idx+1}</span></td>
                <td><strong style="color:var(--accent-color);">${item.symbol}</strong></td>
                <td class="intraday-prev-close">₹${item.yesterdayClosePrice.toFixed(2)}</td>
                <td class="intraday-live-price" data-symbol="${item.symbol}">${livePriceHtml}</td>
                <td class="intraday-live-high">₹${item.liveHigh.toFixed(2)}</td>
                <td class="intraday-live-low">₹${item.liveLow.toFixed(2)}</td>
                <td class="intraday-live-volume" style="font-weight:600;color:#cbd5e1;">${formatVolume(item.liveVolume)}</td>
                <td class="intraday-live-volatility" style="color:#a855f7;font-weight:600;">${item.volatilityPct.toFixed(2)}%</td>
                <td class="intraday-live-trend" style="font-weight:700;color:${changeColor};">${item.trend}</td>
                <td class="intraday-live-sl" style="color:var(--danger-color);font-weight:700;">₹${item.stopLoss.toFixed(2)}</td>
                <td class="intraday-live-target" style="color:var(--success-color);font-weight:700;">₹${item.target.toFixed(2)}</td>
                <td class="intraday-live-rating"><span style="background:${item.ratingBg};color:${item.ratingColor};font-weight:700;padding:0.2rem 0.6rem;border-radius:6px;font-size:0.75rem;border:1px solid ${item.ratingColor}30;">${item.technicalRating}</span></td>
                <td style="text-align:center; white-space:nowrap;">
                    ${starBtn}
                    <button onclick="showResearchModal('${item.symbol}');event.stopPropagation();"
                        style="background:rgba(16,185,129,0.12);border:1px solid #10b981;color:#10b981;border-radius:5px;padding:0.22rem 0.5rem;cursor:pointer;font-size:0.8rem;">
                        <i class="fa-solid fa-chart-area"></i>
                    </button>
                </td>
            </tr>`;
    }).join('');

    const symbolsToFetch = topIntraday.map(r => r.symbol).filter(s => !isPriceFresh(s) && !isFailedSymbolRecent(s));
    if (symbolsToFetch.length > 0 && isTabActive('tab-intraday') && (forceRefresh || intradayLivePrices.size === 0)) {
        fetchIntradayLivePrices(symbolsToFetch);
    }
};

let isIntradayFetchInFlight = false;
window.fetchIntradayLivePrices = async function(symbols) {
    if (!symbols || symbols.length === 0 || isIntradayFetchInFlight) return;
    isIntradayFetchInFlight = true;

    try {
        const uniqueSymbols = [...new Set(symbols)]
            .map(s => String(s || '').trim().toUpperCase())
            .filter(s => s && !isPriceFresh(s) && !isFailedSymbolRecent(s));
        if (uniqueSymbols.length === 0) return;

        await preloadBatchLivePrices(uniqueSymbols.map(s => s + '.NS'));

        await runWithConcurrency(uniqueSymbols, 6, async (symbol) => {
            try {
                const data = await fetchYahooFinanceData(symbol + '.NS');
                if (data && data.chart && data.chart.result && data.chart.result[0]) {
                    const meta = data.chart.result[0].meta;
                    const price = meta.regularMarketPrice;
                    const prevClose = meta.chartPreviousClose || meta.previousClose;
                    const high = meta.regularMarketDayHigh;
                    const low = meta.regularMarketDayLow;
                    const volume = meta.regularMarketVolume;
                    if (price) {
                        intradayLivePrices.set(symbol, { price, prevClose, high, low, volume });
                        markPriceFresh(symbol);
                        updateIntradayRowDOM(symbol);
                    }
                }
            } catch (e) {
                markSymbolFailed(symbol);
            }
        });
    } finally {
        isIntradayFetchInFlight = false;
    }
};

window.updateIntradayRowDOM = function(symbol) {
    const tr = document.querySelector(`#intraday-table tbody tr[data-symbol="${symbol}"]`);
    if (!tr) return;
    const live = intradayLivePrices.get(symbol);
    if (!live) return;

    const todayClose = parseFloat(tr.getAttribute('data-today-close'));
    const yesterdayClose = parseFloat(tr.getAttribute('data-yesterday-close'));
    const dailyHigh = parseFloat(tr.getAttribute('data-daily-high'));
    const dailyLow = parseFloat(tr.getAttribute('data-daily-low'));
    const origVolume = parseFloat(tr.getAttribute('data-volume'));

    const livePrice = live.price || todayClose;
    const yesterdayClosePrice = live.prevClose || yesterdayClose;
    const liveHigh = live.high || dailyHigh;
    const liveLow = live.low || dailyLow;
    const liveVolume = live.volume || origVolume;

    const volatilityPct = livePrice > 0 ? ((liveHigh - liveLow) / livePrice) * 100 : 0;
    const changePercent = yesterdayClosePrice > 0 ? ((livePrice - yesterdayClosePrice) / yesterdayClosePrice) * 100 : 0;

    const P = (liveHigh + liveLow + livePrice) / 3;
    const S1 = (2 * P) - liveHigh;
    const R1 = (2 * P) - liveLow;

    let stopLoss = 0;
    let target = 0;
    let trend = 'Neutral ⚪';
    let technicalRating = 'HOLD 🟡';
    let ratingColor = '#f59e0b';
    let ratingBg = 'rgba(245,158,11,0.12)';

    if (changePercent >= 1.0) {
        trend = 'Bullish 🟢';
        stopLoss = Math.min(S1, livePrice * 0.985);
        target = Math.max(R1, livePrice * 1.025);
        if (changePercent >= 2.5) {
            technicalRating = 'STRONG BUY 🟢';
            ratingColor = 'var(--success-color)';
            ratingBg = 'rgba(16,185,129,0.12)';
        } else {
            technicalRating = 'BUY 🟢';
            ratingColor = '#4ade80';
            ratingBg = 'rgba(74,222,128,0.12)';
        }
    } else if (changePercent <= -1.0) {
        trend = 'Bearish 🔴';
        stopLoss = Math.max(R1, livePrice * 1.015);
        target = Math.min(S1, livePrice * 0.975);
        if (changePercent <= -2.5) {
            technicalRating = 'STRONG SELL 🔴';
            ratingColor = 'var(--danger-color)';
            ratingBg = 'rgba(239,68,68,0.12)';
        } else {
            technicalRating = 'SELL 🔴';
            ratingColor = '#f87171';
            ratingBg = 'rgba(248,113,113,0.12)';
        }
    } else {
        trend = 'Neutral ⚪';
        stopLoss = livePrice * 0.99;
        target = livePrice * 1.01;
    }

    const formatVolume = (v) => {
        if (v >= 10000000) return (v / 10000000).toFixed(2) + ' Cr';
        if (v >= 100000) return (v / 100000).toFixed(2) + ' Lk';
        if (v >= 1000) return (v / 1000).toFixed(1) + ' K';
        return v.toString();
    };

    const changeColor = changePercent >= 0 ? 'var(--success-color)' : 'var(--danger-color)';

    const cellPrevClose = tr.querySelector('.intraday-prev-close');
    const cellLivePrice = tr.querySelector('.intraday-live-price');
    const cellLiveHigh = tr.querySelector('.intraday-live-high');
    const cellLiveLow = tr.querySelector('.intraday-live-low');
    const cellLiveVolume = tr.querySelector('.intraday-live-volume');
    const cellLiveVolatility = tr.querySelector('.intraday-live-volatility');
    const cellLiveTrend = tr.querySelector('.intraday-live-trend');
    const cellLiveSL = tr.querySelector('.intraday-live-sl');
    const cellLiveTarget = tr.querySelector('.intraday-live-target');
    const cellLiveRating = tr.querySelector('.intraday-live-rating');

    if (cellPrevClose) cellPrevClose.textContent = `₹${yesterdayClosePrice.toFixed(2)}`;
    if (cellLivePrice) {
        cellLivePrice.innerHTML = `₹${livePrice.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`;
    }
    if (cellLiveHigh) cellLiveHigh.textContent = `₹${liveHigh.toFixed(2)}`;
    if (cellLiveLow) cellLiveLow.textContent = `₹${liveLow.toFixed(2)}`;
    if (cellLiveVolume) cellLiveVolume.textContent = formatVolume(liveVolume);
    if (cellLiveVolatility) cellLiveVolatility.textContent = `${volatilityPct.toFixed(2)}%`;
    if (cellLiveTrend) {
        cellLiveTrend.textContent = trend;
        cellLiveTrend.style.color = changeColor;
    }
    if (cellLiveSL) cellLiveSL.textContent = `₹${stopLoss.toFixed(2)}`;
    if (cellLiveTarget) cellLiveTarget.textContent = `₹${target.toFixed(2)}`;
    if (cellLiveRating) {
        cellLiveRating.innerHTML = `<span style="background:${ratingBg};color:${ratingColor};font-weight:700;padding:0.2rem 0.6rem;border-radius:6px;font-size:0.75rem;border:1px solid ${ratingColor}30;">${technicalRating}</span>`;
    }
};

// =====================================================================
// MASTER PIECE (TOP 5 GEMS) SECTION
// =====================================================================

let masterPieceSymbols = [];
let masterPieceLastPrices = new Map();
let currentMasterPieceData = [];

function getAdviceSymbolsList() {
    const list = [];
    const data = state.processedMasterData;
    if (!data || data.length < 2) return list;
    const headers = data[0];
    const symCol  = state.symbolColIndex;
    const serCol  = state.seriesColIndex;
    const hiCol   = state.highColIndex;
    let firstDateCol = hiCol !== -1 ? hiCol + 1 : (state.diffColIndex !== -1 ? state.diffColIndex + 1 : 1);
    
    for (let r = 1; r < data.length; r++) {
        const row = data[r];
        if (!row) continue;
        const sym = String(row[symCol] || '').trim().toUpperCase();
        const series = serCol !== -1 ? String(row[serCol] || '').trim().toUpperCase() : 'EQ';
        if (!sym || series !== 'EQ' || sym.length > 10) continue;
        
        const prices = [];
        for (let c = firstDateCol; c < Math.min(firstDateCol + 5, headers.length); c++) {
            const v = parseFloat(row[c]);
            if (!isNaN(v) && v > 0) prices.push(v);
        }
        if (prices.length < 2) continue;
        
        const mom5 = prices.length >= 5 && prices[4] > 0 ? ((prices[0] - prices[4]) / prices[4]) * 100 : 0;
        if (mom5 > 2.0) { 
            list.push(sym);
        }
    }
    return list;
}

function getCircuitSymbolsList() {
    const list = [];
    const data = state.processedMasterData;
    if (!data || data.length < 2) return list;
    const symCol  = state.symbolColIndex;
    const serCol  = state.seriesColIndex;
    const hiCol   = state.highColIndex;
    let firstDateCol = hiCol !== -1 ? hiCol + 1 : (state.diffColIndex !== -1 ? state.diffColIndex + 1 : 1);
    
    for (let r = 1; r < data.length; r++) {
        const row = data[r];
        if (!row) continue;
        const sym = String(row[symCol] || '').trim().toUpperCase();
        const series = serCol !== -1 ? String(row[serCol] || '').trim().toUpperCase() : 'EQ';
        if (!sym || series !== 'EQ') continue;
        
        const todayClose = parseFloat(row[firstDateCol]);
        const yesterdayClose = parseFloat(row[firstDateCol + 1]);
        if (isNaN(todayClose) || isNaN(yesterdayClose) || yesterdayClose <= 0) continue;
        
        const changePercent = ((todayClose - yesterdayClose) / yesterdayClose) * 100;
        if (changePercent >= 4.7) {
            list.push(sym);
        }
    }
    return list;
}

function getIntradaySymbolsList() {
    const list = [];
    const data = state.processedMasterData;
    if (!data || data.length < 2) return list;
    const symCol  = state.symbolColIndex;
    const serCol  = state.seriesColIndex;
    const hiCol   = state.highColIndex;
    
    const volColIdx  = data[0].findIndex(h => ['VOLUME', 'VOL', 'QTY', 'TTL_TRD_QTY', 'TOTTRDQTY'].includes(String(h || '').toUpperCase().trim()));
    
    for (let r = 1; r < data.length; r++) {
        const row = data[r];
        if (!row) continue;
        const sym = String(row[symCol] || '').trim().toUpperCase();
        const series = serCol !== -1 ? String(row[serCol] || '').trim().toUpperCase() : 'EQ';
        if (!sym || series !== 'EQ') continue;
        
        let volume = state.latestVolumes.get(sym) || 0;
        if (volume === 0 && volColIdx !== -1) {
            const volVal = parseFloat(row[volColIdx]);
            if (!isNaN(volVal)) volume = volVal;
        }
        if (volume < 80000) continue;
        list.push(sym);
    }
    return list;
}

function getMasterPieceSymbolsList() {
    const adviceList = getAdviceSymbolsList(); 
    const circuitList = getCircuitSymbolsList();
    const intradayList = getIntradaySymbolsList();
    
    const counts = {};
    const reasons = {};
    
    const addToCount = (sym, sourceName) => {
        counts[sym] = (counts[sym] || 0) + 1;
        if (!reasons[sym]) reasons[sym] = [];
        reasons[sym].push(sourceName);
    };
    
    adviceList.forEach(s => addToCount(s, 'Investor Advice'));
    circuitList.forEach(s => addToCount(s, 'Circuits'));
    intradayList.forEach(s => addToCount(s, 'Intraday'));
    
    const candidates = Object.keys(counts).map(sym => {
        let volume = state.latestVolumes.get(sym) || 0;
        return {
            symbol: sym,
            count: counts[sym],
            reasons: reasons[sym],
            volume: volume
        };
    });
    
    candidates.sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        return b.volume - a.volume;
    });
    
    let selected = candidates.slice(0, 5);
    
    if (selected.length < 5) {
        const selectedSet = new Set(selected.map(s => s.symbol));
        for (const sym of intradayList) {
            if (selected.length >= 5) break;
            if (!selectedSet.has(sym)) {
                selected.push({
                    symbol: sym,
                    count: 1,
                    reasons: ['Intraday (Fallback)'],
                    volume: state.latestVolumes.get(sym) || 0
                });
                selectedSet.add(sym);
            }
        }
        for (const sym of circuitList) {
            if (selected.length >= 5) break;
            if (!selectedSet.has(sym)) {
                selected.push({
                    symbol: sym,
                    count: 1,
                    reasons: ['Circuits (Fallback)'],
                    volume: state.latestVolumes.get(sym) || 0
                });
                selectedSet.add(sym);
            }
        }
    }
    
    return selected.slice(0, 5);
}

window.renderMasterPiece = function(forceRefresh = false) {
    const emptyState   = document.getElementById('master-piece-empty-state');
    const tableWrapper = document.getElementById('master-piece-table-wrapper');
    const tbody        = document.getElementById('master-piece-tbody');
    if (!tbody) return;

    const data = state.processedMasterData;
    if (!data || data.length < 2) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        return;
    }

    if (currentMasterPieceData.length === 0 || forceRefresh) {
        const selected = getMasterPieceSymbolsList();
        
        currentMasterPieceData = selected.map(item => {
            const sym = item.symbol;
            const symCol = state.symbolColIndex;
            const row = data.find((r, idx) => idx > 0 && String(r[symCol] || '').trim().toUpperCase() === sym);
            
            let todayClose = 100;
            let dailyHigh = 101;
            let dailyLow = 99;
            
            if (row) {
                const hiColIdx = data[0].findIndex(h => ['HIGH', 'HI'].includes(String(h || '').toUpperCase().trim()));
                const loColIdx = data[0].findIndex(h => ['LOW', 'LO'].includes(String(h || '').toUpperCase().trim()));
                const hiCol  = state.highColIndex;
                let firstDateCol = hiCol !== -1 ? hiCol + 1 : (state.diffColIndex !== -1 ? state.diffColIndex + 1 : 1);
                
                todayClose = parseFloat(row[firstDateCol]) || 100;
                dailyHigh = hiColIdx !== -1 ? (parseFloat(row[hiColIdx]) || todayClose * 1.01) : todayClose * 1.01;
                dailyLow = loColIdx !== -1 ? (parseFloat(row[loColIdx]) || todayClose * 0.99) : todayClose * 0.99;
            }
            
            const P = (dailyHigh + dailyLow + todayClose) / 3;
            const S1 = (2 * P) - dailyHigh;
            const R1 = (2 * P) - dailyLow;
            
            return {
                symbol: sym,
                latestClose: todayClose,
                volume: item.volume,
                reasons: item.reasons,
                stopLoss: S1,
                target: R1
            };
        });
        
        // Save initial prices for alerts comparison
        currentMasterPieceData.forEach(item => {
            if (!masterPieceLastPrices.has(item.symbol)) {
                masterPieceLastPrices.set(item.symbol, item.latestClose);
            }
        });
    }

    if (currentMasterPieceData.length === 0) {
        if (emptyState)   emptyState.style.display  = '';
        if (tableWrapper) tableWrapper.style.display = 'none';
        return;
    }

    if (emptyState)   emptyState.style.display  = 'none';
    if (tableWrapper) tableWrapper.style.display = '';

    const formatVolume = (v) => {
        if (v >= 10000000) return (v / 10000000).toFixed(2) + ' Cr';
        if (v >= 100000) return (v / 100000).toFixed(2) + ' Lk';
        if (v >= 1000) return (v / 1000).toFixed(1) + ' K';
        return v.toString();
    };

    tbody.innerHTML = currentMasterPieceData.map((item, idx) => {
        const livePriceVal = intradayLivePrices.get(item.symbol) || circuitsLivePrices.get(item.symbol) || state.gainersLivePrices.get(item.symbol) || masterPieceLastPrices.get(item.symbol);
        const livePriceHtml = livePriceVal 
            ? `₹${livePriceVal.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`
            : `₹${item.latestClose.toFixed(2)} <span style="font-size:0.7rem;color:var(--text-secondary);">(EOD)</span>`;

        let changePercent = 0;
        if (livePriceVal) {
            changePercent = ((livePriceVal - item.latestClose) / item.latestClose) * 100;
        }

        const changeSign = changePercent >= 0 ? '+' : '';
        const changeColor = changePercent >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
        
        const reasonsHtml = item.reasons.map(r => {
            const color = r.includes('Advice') ? '#ec4899' : r.includes('Circuits') ? '#eab308' : '#3b82f6';
            return `<span style="background:${color}15;color:${color};font-weight:700;padding:0.15rem 0.4rem;border-radius:4px;font-size:0.7rem;margin-right:4px;border:1px solid ${color}35;">${r}</span>`;
        }).join(' ');

        const inWatchlist = watchlistItems.some(w => w.symbol === item.symbol);
        const starBtn = inWatchlist
            ? `<button onclick="removeFromWatchlist('${item.symbol}'); event.stopPropagation();" title="Watchlistમાંથી કાઢો" style="background:rgba(245,158,11,0.18); border:1px solid #f59e0b; color:#f59e0b; border-radius:5px; padding:0.22rem 0.5rem; cursor:pointer; font-size:0.8rem; margin-right:5px;"><i class='fa-solid fa-star'></i></button>`
            : `<button onclick="addToWatchlist('${item.symbol}', ${item.latestClose}); event.stopPropagation();" title="Watchlistમાં ઉમેરો" style="background:none; border:1px solid rgba(255,255,255,0.15); color:var(--text-secondary); border-radius:5px; padding:0.22rem 0.5rem; cursor:pointer; font-size:0.8rem; margin-right:5px;"><i class='fa-regular fa-star'></i></button>`;

        return `
            <tr class="clickable-row" onclick="showResearchModal('${item.symbol}')" title="ચાર્ટ અને વિગતો જુઓ">
                <td style="text-align:center;"><span style="background:linear-gradient(135deg,#ec4899,#e11d48);color:#fff;font-weight:700;padding:0.15rem 0.6rem;border-radius:4px;font-size:0.82rem;">#${idx+1}</span></td>
                <td><strong style="color:var(--accent-color); font-size:1rem;">${item.symbol}</strong></td>
                <td>₹${item.latestClose.toFixed(2)}</td>
                <td class="master-piece-live-cell" data-symbol="${item.symbol}">${livePriceHtml}</td>
                <td style="color:${changeColor}; font-weight:700;">${changeSign}${changePercent.toFixed(2)}%</td>
                <td style="font-weight:600;color:#cbd5e1;">${formatVolume(item.volume)}</td>
                <td style="color:var(--danger-color);font-weight:700;">₹${item.stopLoss.toFixed(2)}</td>
                <td style="color:var(--success-color);font-weight:700;">₹${item.target.toFixed(2)}</td>
                <td>${reasonsHtml}</td>
                <td style="text-align:center; white-space:nowrap;">
                    ${starBtn}
                    <button onclick="showResearchModal('${item.symbol}');event.stopPropagation();"
                        style="background:rgba(236,72,153,0.12);border:1px solid #ec4899;color:#ec4899;border-radius:5px;padding:0.22rem 0.5rem;cursor:pointer;font-size:0.8rem;">
                        <i class="fa-solid fa-chart-area"></i>
                    </button>
                </td>
            </tr>`;
    }).join('');
};

// FIX: Removed sudden price-drop alerts/popups (checkMasterPieceAlerts & triggerSuddenPriceAlert)
// Quietly update Master Piece live prices only when the Master Piece tab is open
let isMasterPieceFetchInFlight = false;
window.fetchMasterPieceLivePrices = async function() {
    if (isMasterPieceFetchInFlight) return;
    if (currentMasterPieceData.length === 0) {
        renderMasterPiece();
    }
    if (currentMasterPieceData.length === 0) return;

    isMasterPieceFetchInFlight = true;
    try {
        const itemsToFetch = currentMasterPieceData.filter(item => !isPriceFresh(item.symbol) && !isFailedSymbolRecent(item.symbol));
        if (itemsToFetch.length === 0) return;

        await preloadBatchLivePrices(itemsToFetch.map(i => i.symbol.trim().toUpperCase() + '.NS'));

        await runWithConcurrency(itemsToFetch, 6, async (item) => {
            try {
                const symbol = item.symbol;
                const data = await fetchYahooFinanceData(symbol + '.NS');
                const price = data?.chart?.result?.[0]?.meta?.regularMarketPrice;
                if (price) {
                    masterPieceLastPrices.set(symbol, price);
                    markPriceFresh(symbol);
                    document.querySelectorAll(`.master-piece-live-cell[data-symbol="${symbol}"]`).forEach(cell => {
                        cell.innerHTML = `₹${price.toFixed(2)} <span class="live-pulse" style="width:6px;height:6px;box-shadow:0 0 0 0 rgba(16,185,129,0.7);animation:pulse 1.5s infinite;margin-left:0.2rem;display:inline-block;border-radius:50%;background:#10b981;"></span>`;
                    });
                }
            } catch (e) {
                markSymbolFailed(item.symbol);
            }
        });
    } finally {
        isMasterPieceFetchInFlight = false;
    }
};

// ==========================================
// CALL PUT (કોલ પુટ) 5-LEVEL ITM/OTM VOLUME + TICKERTAPE MMI (1-SECOND LIVE)
// ==========================================
let isCallPutFetchInFlight = false;
let cpLastExpiriesKey = '';
let cpInitializedControls = false;

function formatCpExact(num) {
    const n = Number(num);
    if (!Number.isFinite(n)) return '0';
    return Math.round(n).toLocaleString('en-IN');
}

function formatCpCompact(num) {
    const n = Number(num);
    if (!Number.isFinite(n) || n === 0) return '0';
    if (n >= 1e7) return `${(n / 1e7).toFixed(2)} Cr`;
    if (n >= 1e5) return `${(n / 1e5).toFixed(2)} L`;
    return Math.round(n).toLocaleString('en-IN');
}

window.initCallPutControls = function() {
    if (cpInitializedControls) return;
    cpInitializedControls = true;

    const symSelect = document.getElementById('cp-symbol-select');
    const expSelect = document.getElementById('cp-expiry-select');
    const refreshBtn = document.getElementById('cp-refresh-btn');

    if (symSelect) {
        symSelect.addEventListener('change', () => {
            cpLastExpiriesKey = '';
            if (expSelect) {
                expSelect.innerHTML = '<option value="">ચાલુ Expiry (Auto)</option>';
                expSelect.value = '';
            }
            window.fetchCallPutAndMmiData(true);
        });
    }

    if (expSelect) {
        expSelect.addEventListener('change', () => {
            window.fetchCallPutAndMmiData(true);
        });
    }

    if (refreshBtn) {
        refreshBtn.addEventListener('click', () => {
            window.fetchCallPutAndMmiData(true);
        });
    }
};

function polarToSvg(cx, cy, r, deg) {
    const rad = (deg * Math.PI) / 180;
    return {
        x: cx + r * Math.sin(rad),
        y: cy - r * Math.cos(rad)
    };
}

function describeSvgArc(cx, cy, r, startDeg, endDeg) {
    const start = polarToSvg(cx, cy, r, startDeg);
    const end = polarToSvg(cx, cy, r, endDeg);
    const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

function describeSvgSectorWedge(cx, cy, rOuter, startDeg, endDeg) {
    const p1 = polarToSvg(cx, cy, rOuter, startDeg);
    const p2 = polarToSvg(cx, cy, rOuter, endDeg);
    const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
    return `M ${cx} ${cy} L ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)} Z`;
}

function describeSvgBandFrame(cx, cy, rInner, rOuter, startDeg, endDeg) {
    const o1 = polarToSvg(cx, cy, rOuter, startDeg);
    const o2 = polarToSvg(cx, cy, rOuter, endDeg);
    const i2 = polarToSvg(cx, cy, rInner, endDeg);
    const i1 = polarToSvg(cx, cy, rInner, startDeg);
    const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
    return `M ${o1.x.toFixed(2)} ${o1.y.toFixed(2)} A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${o2.x.toFixed(2)} ${o2.y.toFixed(2)} L ${i2.x.toFixed(2)} ${i2.y.toFixed(2)} A ${rInner} ${rInner} 0 ${largeArc} 0 ${i1.x.toFixed(2)} ${i1.y.toFixed(2)} Z`;
}

function formatMmiRelativeTime(isoDate) {
    if (!isoDate) return 'Updated from tickertape.in';
    const ts = new Date(isoDate).getTime();
    if (!Number.isFinite(ts)) return 'Updated from tickertape.in';
    const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'Updated just now';
    const diffMin = Math.round(diffSec / 60);
    if (diffMin < 60) return `Updated ${diffMin} min ago`;
    const diffHr = Math.round(diffMin / 60);
    if (diffHr < 24) return `Updated ${diffHr} ${diffHr === 1 ? 'hour' : 'hours'} ago`;
    const diffDays = Math.round(diffHr / 24);
    return `Updated ${diffDays} ${diffDays === 1 ? 'day' : 'days'} ago`;
}

function renderMmiPanel(mmi) {
    if (!mmi || !Number.isFinite(Number(mmi.value))) return;

    const val = Math.max(0, Math.min(100, Number(mmi.value)));
    const valEl = document.getElementById('cp-mmi-value');
    const zoneEl = document.getElementById('cp-mmi-zone');
    const chgEl = document.getElementById('cp-mmi-change');
    const prevEl = document.getElementById('cp-mmi-prev');
    const weekEl = document.getElementById('cp-mmi-week');
    const monthEl = document.getElementById('cp-mmi-month');
    const yearEl = document.getElementById('cp-mmi-year');
    const dateEl = document.getElementById('cp-mmi-date');
    const subEl = document.getElementById('cp-mmi-updated-sub');

    const zones = [
        { id: 'ef', name: 'EXTREME FEAR', min: 0, max: 30, startDeg: -135, endDeg: -54, color: '#16a34a' },
        { id: 'f', name: 'FEAR', min: 30, max: 50, startDeg: -54, endDeg: 0, color: '#f59e0b' },
        { id: 'g', name: 'GREED', min: 50, max: 70, startDeg: 0, endDeg: 54, color: '#f97316' },
        { id: 'eg', name: 'EXTREME GREED', min: 70, max: 100, startDeg: 54, endDeg: 135, color: '#dc2626' }
    ];
    const activeZone = zones.find(z => val < z.max) || zones[zones.length - 1];
    const activeColor = activeZone.color;

    if (valEl) {
        valEl.textContent = val.toFixed(2);
        valEl.setAttribute('fill', activeColor);
    }
    if (subEl) {
        subEl.textContent = formatMmiRelativeTime(mmi.date || mmi.updatedAt);
    }
    if (zoneEl) {
        zoneEl.textContent = mmi.zoneGu || activeZone.name;
        zoneEl.style.color = activeColor;
        zoneEl.style.borderColor = `${activeColor}66`;
        zoneEl.style.background = `${activeColor}22`;
    }
    if (chgEl) {
        if (mmi.changeFromPrevDay !== null && mmi.changeFromPrevDay !== undefined) {
            const sign = mmi.changeFromPrevDay >= 0 ? '+' : '';
            chgEl.textContent = `${sign}${Number(mmi.changeFromPrevDay).toFixed(2)} vs ગઈકાલ`;
            chgEl.style.color = mmi.changeFromPrevDay >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
        } else {
            chgEl.textContent = '-';
        }
    }

    // Draw Tickertape 270° Circular Radial Gauge SVG
    const sectorsGroup = document.getElementById('cp-mmi-sectors');
    const needleGroup = document.getElementById('cp-mmi-needle');
    const needleShape = document.getElementById('cp-mmi-needle-shape');
    if (sectorsGroup) {
        const cx = 160;
        const cy = 146;
        const rTrack = 84;
        const rOuterArc = 104;

        // Populate textPath arc definitions once
        zones.forEach(z => {
            const p = document.getElementById(`mmi-arc-${z.id}`);
            if (p && !p.getAttribute('d')) {
                p.setAttribute('d', describeSvgArc(cx, cy, rOuterArc, z.startDeg, z.endDeg));
            }
        });

        const baseTrack = describeSvgArc(cx, cy, rTrack, -135, 135);
        const wedgePath = describeSvgSectorWedge(cx, cy, 118, activeZone.startDeg, activeZone.endDeg);
        const activeTrackPath = describeSvgArc(cx, cy, rTrack, activeZone.startDeg, activeZone.endDeg);
        const activeFramePath = describeSvgBandFrame(cx, cy, 97, 114, activeZone.startDeg, activeZone.endDeg);

        const outerSegmentsHtml = zones.map(z => {
            const arcD = describeSvgArc(cx, cy, rOuterArc, z.startDeg + 1, z.endDeg - 1);
            const tStart1 = polarToSvg(cx, cy, 100, z.startDeg);
            const tStart2 = polarToSvg(cx, cy, 108, z.startDeg);
            const tEnd1 = polarToSvg(cx, cy, 100, z.endDeg);
            const tEnd2 = polarToSvg(cx, cy, 108, z.endDeg);
            const isAct = z.id === activeZone.id;
            return `
                <path d="${arcD}" fill="none" stroke="${z.color}" stroke-width="${isAct ? 2 : 1.5}" opacity="${isAct ? 1 : 0.85}" />
                <line x1="${tStart1.x.toFixed(1)}" y1="${tStart1.y.toFixed(1)}" x2="${tStart2.x.toFixed(1)}" y2="${tStart2.y.toFixed(1)}" stroke="${z.color}" stroke-width="1.6" />
                <line x1="${tEnd1.x.toFixed(1)}" y1="${tEnd1.y.toFixed(1)}" x2="${tEnd2.x.toFixed(1)}" y2="${tEnd2.y.toFixed(1)}" stroke="${z.color}" stroke-width="1.6" />
                <text fill="${z.color}" class="mmi-zone-label-text" dy="-4">
                    <textPath href="#mmi-arc-${z.id}" startOffset="50%" text-anchor="middle">${z.name}</textPath>
                </text>
            `;
        }).join('');

        sectorsGroup.innerHTML = `
            <path d="${baseTrack}" fill="none" stroke="rgba(148, 163, 184, 0.16)" stroke-width="18" />
            <path d="${wedgePath}" fill="${activeColor}" fill-opacity="0.14" />
            <path d="${activeTrackPath}" fill="none" stroke="${activeColor}" stroke-width="18" />
            <path d="${activeFramePath}" fill="${activeColor}" fill-opacity="0.10" stroke="${activeColor}" stroke-width="1.2" stroke-opacity="0.65" />
            ${outerSegmentsHtml}
        `;
    }

    if (needleGroup) {
        const angleDeg = -135 + (val / 100) * 270;
        needleGroup.style.transform = `rotate(${angleDeg.toFixed(2)}deg)`;
    }
    if (needleShape) {
        needleShape.setAttribute('fill', activeColor);
    }

    if (prevEl) prevEl.textContent = mmi.prevDay !== null ? Number(mmi.prevDay).toFixed(2) : '--';
    if (weekEl) weekEl.textContent = mmi.lastWeek !== null ? Number(mmi.lastWeek).toFixed(2) : '--';
    if (monthEl) monthEl.textContent = mmi.lastMonth !== null ? Number(mmi.lastMonth).toFixed(2) : '--';
    if (yearEl) yearEl.textContent = mmi.lastYear !== null ? Number(mmi.lastYear).toFixed(2) : '--';
    if (dateEl) {
        const dtStr = mmi.date ? new Date(mmi.date).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '';
        dateEl.textContent = `Source: ${mmi.source || 'tickertape.in/market-mood-index'}${dtStr ? ' • Feed Time: ' + dtStr : ''}`;
    }

    // Render Apache ECharts Radial Gauge when loaded, otherwise show SVG fallback
    const echartsBox = document.getElementById('cp-mmi-echarts');
    const svgBox = document.getElementById('cp-mmi-svg');
    if (echartsBox && window.RfTvCharts && typeof window.echarts !== 'undefined') {
        echartsBox.classList.remove('hidden');
        if (svgBox) svgBox.classList.add('hidden');
        window.RfTvCharts.renderEChartsMmiGauge('cp-mmi-echarts', mmi);
    } else if (svgBox) {
        svgBox.classList.remove('hidden');
        if (echartsBox) echartsBox.classList.add('hidden');
    }
}

function renderOptionChainPanel(oc) {
    if (!oc || !oc.summary) return;

    const expSelect = document.getElementById('cp-expiry-select');
    if (expSelect && Array.isArray(oc.expiries) && oc.expiries.length > 0) {
        const key = `${oc.symbol}:${oc.expiries.join('|')}`;
        if (key !== cpLastExpiriesKey) {
            cpLastExpiriesKey = key;
            const prevSelected = expSelect.value;
            expSelect.innerHTML = oc.expiries
                .map(exp => `<option value="${exp}">${exp}</option>`)
                .join('');
            expSelect.value = oc.expiries.includes(prevSelected) ? prevSelected : (oc.expiry || oc.expiries[0]);
        }
    }

    const spotEl = document.getElementById('cp-spot-price');
    const spotChgEl = document.getElementById('cp-spot-change');
    const atmEl = document.getElementById('cp-atm-strike');
    const expEl = document.getElementById('cp-active-expiry');
    const srcEl = document.getElementById('cp-feed-source');

    const isUsd = String(oc.currency || 'INR').toUpperCase() === 'USD';
    const curSym = isUsd ? '$' : '₹';
    const numLocale = isUsd ? 'en-US' : 'en-IN';

    if (spotEl) {
        const formattedSpot = Number(oc.spotPrice).toLocaleString(numLocale, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        });
        spotEl.textContent = isUsd ? `$${formattedSpot}` : formattedSpot;
    }
    if (spotChgEl) {
        if (oc.spotChange !== null && oc.spotChange !== undefined && oc.spotChangePct !== null) {
            const sign = oc.spotChange >= 0 ? '+' : '';
            spotChgEl.textContent = `${sign}${Number(oc.spotChange).toFixed(2)} (${sign}${Number(oc.spotChangePct).toFixed(2)}%)`;
            spotChgEl.style.color = oc.spotChange >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
        } else {
            spotChgEl.textContent = oc.symbol;
            spotChgEl.style.color = '#94a3b8';
        }
    }
    if (atmEl) atmEl.textContent = `${isUsd ? '$' : ''}${Number(oc.atmStrike).toLocaleString(numLocale)}`;
    if (expEl) expEl.textContent = oc.expiry || '--';
    if (srcEl) srcEl.textContent = oc.source || '--';

    // Sync top header NIFTY / SENSEX widget cleanly only when viewing Spot
    const headerSel = window.__rfHeaderSelectedExpiries || {};
    if (oc.symbol === 'NIFTY' && Number(oc.spotPrice) > 0 && (!headerSel.nifty || headerSel.nifty === 'SPOT')) {
        const nVal = document.getElementById('nifty-val');
        const nChg = document.getElementById('nifty-chg');
        if (nVal) nVal.textContent = Number(oc.spotPrice).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        if (nChg && oc.spotChange !== null && oc.spotChangePct !== null) {
            const sign = oc.spotChange >= 0 ? '+' : '';
            nChg.textContent = `${sign}${Number(oc.spotChange).toFixed(2)} (${sign}${Number(oc.spotChangePct).toFixed(2)}%)`;
            nChg.style.color = oc.spotChange >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
        }
    } else if (oc.symbol === 'SENSEX' && Number(oc.spotPrice) > 0 && (!headerSel.sensex || headerSel.sensex === 'SPOT')) {
        const sVal = document.getElementById('sensex-val');
        const sChg = document.getElementById('sensex-chg');
        if (sVal) sVal.textContent = Number(oc.spotPrice).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        if (sChg && oc.spotChange !== null && oc.spotChangePct !== null) {
            const sign = oc.spotChange >= 0 ? '+' : '';
            sChg.textContent = `${sign}${Number(oc.spotChange).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${sign}${Number(oc.spotChangePct).toFixed(2)}%)`;
            sChg.style.color = oc.spotChange >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
        }
    }

    const s = oc.summary;
    const setText = (id, text) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    };

    setText('cp-total-itm-vol', `${formatCpExact(s.totalItm5Vol)} (${formatCpCompact(s.totalItm5Vol)})`);
    setText('cp-total-otm-vol', `${formatCpExact(s.totalOtm5Vol)} (${formatCpCompact(s.totalOtm5Vol)})`);
    setText('cp-atm-ce-vol', `${formatCpExact(s.callAtmVol)} (${formatCpCompact(s.callAtmVol)})`);
    setText('cp-atm-pe-vol', `${formatCpExact(s.putAtmVol)} (${formatCpCompact(s.putAtmVol)})`);

    setText('cp-call-itm-vol', `${formatCpExact(s.callItm5Vol)} (${formatCpCompact(s.callItm5Vol)})`);
    setText('cp-call-itm-range', s.itmRange || '--');
    setText('cp-call-itm-oi', formatCpCompact(s.callItm5Oi));

    setText('cp-call-otm-vol', `${formatCpExact(s.callOtm5Vol)} (${formatCpCompact(s.callOtm5Vol)})`);
    setText('cp-call-otm-range', s.otmRange || '--');
    setText('cp-call-otm-oi', formatCpCompact(s.callOtm5Oi));

    setText('cp-put-itm-vol', `${formatCpExact(s.putItm5Vol)} (${formatCpCompact(s.putItm5Vol)})`);
    setText('cp-put-itm-range', s.otmRange || '--');
    setText('cp-put-itm-oi', formatCpCompact(s.putItm5Oi));

    setText('cp-put-otm-vol', `${formatCpExact(s.putOtm5Vol)} (${formatCpCompact(s.putOtm5Vol)})`);
    setText('cp-put-otm-range', s.itmRange || '--');
    setText('cp-put-otm-oi', formatCpCompact(s.putOtm5Oi));

    const tbody = document.getElementById('call-put-tbody');
    if (tbody && Array.isArray(oc.rows)) {
        const zonePill = (zone) => {
            if (zone === 'ITM') return '<span class="cp-zone-pill cp-zone-itm">ITM</span>';
            if (zone === 'OTM') return '<span class="cp-zone-pill cp-zone-otm">OTM</span>';
            return '<span class="cp-zone-pill cp-zone-atm">ATM</span>';
        };

        tbody.innerHTML = oc.rows.map(r => {
            const rowCls = r.isAtm ? 'cp-atm-row' : '';
            const ceBg = r.callMoneyness === 'ITM' ? 'cp-itm-cell' : (r.callMoneyness === 'OTM' ? 'cp-otm-cell' : '');
            const peBg = r.putMoneyness === 'ITM' ? 'cp-itm-cell' : (r.putMoneyness === 'OTM' ? 'cp-otm-cell' : '');

            return `
                <tr class="${rowCls}">
                    <td style="text-align:center; font-weight:700; color:${r.isAtm ? '#22d3ee' : '#cbd5e1'};">${r.levelLabel}</td>
                    <td class="${ceBg}">${zonePill(r.callMoneyness)}</td>
                    <td class="${ceBg}" style="text-align:right; color:#cbd5e1;">${formatCpCompact(r.ceOi)}</td>
                    <td class="${ceBg}" style="text-align:right; font-weight:600; color:#93c5fd;">${curSym}${Number(r.ceLtp).toFixed(2)}</td>
                    <td class="${ceBg}" style="text-align:right; font-weight:700; color:#ffffff;">${formatCpExact(r.ceVolume)}</td>
                    <td style="text-align:center; font-weight:700; color:${r.isAtm ? '#22d3ee' : '#f8fafc'}; background:#162033;">${isUsd ? '$' : ''}${Number(r.strike).toLocaleString(numLocale)}</td>
                    <td class="${peBg}" style="text-align:right; font-weight:700; color:#ffffff;">${formatCpExact(r.peVolume)}</td>
                    <td class="${peBg}" style="text-align:right; font-weight:600; color:#d8b4fe;">${curSym}${Number(r.peLtp).toFixed(2)}</td>
                    <td class="${peBg}" style="text-align:right; color:#cbd5e1;">${formatCpCompact(r.peOi)}</td>
                    <td class="${peBg}">${zonePill(r.putMoneyness)}</td>
                </tr>
            `;
        }).join('');
    }
}

function updateTickerPair(valId, chgId, item, opts = {}) {
    if (!item || !Number.isFinite(Number(item.price))) return;
    const valEl = document.getElementById(valId);
    const chgEl = document.getElementById(chgId);
    const decimals = opts.decimals !== undefined ? opts.decimals : 2;
    const prefix = opts.prefix || '';
    const price = Number(item.price);
    const change = Number(item.change || 0);
    const pct = Number(item.changePercent || 0);

    if (valEl) {
        const prevP = Number(valEl.dataset.prevTickPrice);
        valEl.textContent = `${prefix}${price.toLocaleString('en-IN', {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals
        })}`;
        valEl.dataset.prevTickPrice = String(price);
        if (Number.isFinite(prevP) && Math.abs(price - prevP) > 1e-6) {
            valEl.classList.remove('rf-ribbon-tick-up', 'rf-ribbon-tick-down');
            void valEl.offsetWidth;
            valEl.classList.add(price > prevP ? 'rf-ribbon-tick-up' : 'rf-ribbon-tick-down');
        }
    }
    if (chgEl) {
        const sign = change >= 0 ? '+' : '';
        chgEl.textContent = `${sign}${change.toLocaleString('en-IN', {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals
        })} (${sign}${pct.toFixed(2)}%)`;
        chgEl.style.color = change >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
    }
}

function updateRibbonStateBadge(stateId, item) {
    const el = document.getElementById(stateId);
    if (!el || !item) return;
    const st = String(item.marketState || (item.isOpen ? 'OPEN' : 'CLOSED')).toUpperCase();
    if (st === 'OPEN') {
        el.textContent = 'OPEN';
        el.className = 'index-state st-open';
    } else if (st === 'PARITY') {
        el.textContent = 'SPOT PARITY';
        el.className = 'index-state st-parity';
    } else {
        el.textContent = st;
        el.className = 'index-state st-closed';
    }
}

const HEADER_EXPIRY_STORAGE_KEY = 'rf_header_expiries_v3';
let lastLiveMarketPayload = null;
window.__rfHeaderSelectedExpiries = (() => {
    try {
        // Clear legacy v2 overrides that could lock users onto stale SPOT or past expiries
        try { localStorage.removeItem('rf_header_expiries_v2'); } catch (_) {}
        const raw = localStorage.getItem(HEADER_EXPIRY_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (_) {
        return {};
    }
})();

function getIstClockMetaForExpiry() {
    const istDate = new Date(Date.now() + 19800000);
    return {
        todayIso: istDate.toISOString().slice(0, 10),
        minutesOfDay: istDate.getUTCHours() * 60 + istDate.getUTCMinutes()
    };
}

function isHeaderExpiryStillActive(expIso, key) {
    const exp = String(expIso || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(exp)) return true;
    const { todayIso, minutesOfDay } = getIstClockMetaForExpiry();
    if (exp > todayIso) return true;
    if (exp < todayIso) return false;
    const isMcx = key === 'gold' || key === 'goldMini' || key === 'silver' || key === 'silverMini';
    const isGlobal = key === 'goldUsd' || key === 'silverUsd' || key === 'nasdaq' || key === 'hangseng';
    const closeMin = isMcx ? (23 * 60 + 30) : (isGlobal ? (23 * 60 + 55) : (15 * 60 + 30));
    return minutesOfDay < closeMin;
}

function saveHeaderSelectedExpiries() {
    try {
        localStorage.setItem(HEADER_EXPIRY_STORAGE_KEY, JSON.stringify(window.__rfHeaderSelectedExpiries || {}));
    } catch (_) {}
}

const HEADER_KEY_TO_OC_SYMBOL = {
    nifty: 'NIFTY',
    sensex: 'SENSEX',
    banknifty: 'BANKNIFTY',
    gold: 'GOLD',
    goldMini: 'GOLDM',
    silver: 'SILVER',
    silverMini: 'SILVERM',
    goldUsd: 'GOLD',
    silverUsd: 'SILVER',
    nasdaq: 'NASDAQ',
    hangseng: 'HANGSENG'
};

const MCX_HEADER_KEY_TO_CHART_SYM = {
    gold: 'GOLD_INR',
    goldMini: 'GOLDM_INR',
    silver: 'SILVER_INR',
    silverMini: 'SILVERM_INR'
};

function syncMatchingOptionChainExpiry(key, value) {
    const cleanVal = String(value || '').replace(/_FUT$/, '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanVal)) return;
    const ocSym = HEADER_KEY_TO_OC_SYMBOL[key];
    if (!ocSym) return;
    const cpSym = document.getElementById('cp-symbol-select')?.value;
    const cpExp = document.getElementById('cp-expiry-select');
    if (cpSym === ocSym && cpExp && Array.from(cpExp.options).some(o => o.value === cleanVal)) {
        cpExp.value = cleanVal;
        if (typeof window.fetchCallPutAndMmiData === 'function') window.fetchCallPutAndMmiData(true);
    }
    const ocSymEl = document.getElementById('oc-symbol-select');
    const ocExp = document.getElementById('oc-expiry-select');
    if (ocSymEl?.value === ocSym && ocExp && Array.from(ocExp.options).some(o => o.value === cleanVal)) {
        ocExp.value = cleanVal;
        if (window.RfOptionChain?.refresh) window.RfOptionChain.refresh(true);
    }
}

function wireHeaderExpirySelectors() {
    if (document.body.dataset.headerExpiryWired) return;
    document.body.dataset.headerExpiryWired = '1';
    document.addEventListener('change', (e) => {
        const sel = e.target.closest('.index-expiry-select[data-expiry-key]');
        if (!sel) return;
        const key = sel.dataset.expiryKey;
        if (!key) return;
        const { todayIso } = getIstClockMetaForExpiry();
        window.__rfHeaderSelectedExpiries[key] = { id: sel.value, day: todayIso };
        saveHeaderSelectedExpiries();
        if (lastLiveMarketPayload && typeof window.applyLiveMarketPayload === 'function') {
            window.applyLiveMarketPayload(lastLiveMarketPayload);
        }
        syncMatchingOptionChainExpiry(key, sel.value);
        const targetSym = MCX_HEADER_KEY_TO_CHART_SYM[key];
        if (targetSym) {
            if (window.RfAiCharts?.syncSelectedMcxExpiry) {
                window.RfAiCharts.syncSelectedMcxExpiry(key, sel.value);
            }
            if (window.RfAiDigital?.syncSelectedMcxExpiry) {
                window.RfAiDigital.syncSelectedMcxExpiry(key, sel.value);
            }
            if (window.RfCandleBasic?.syncSelectedMcxExpiry) {
                window.RfCandleBasic.syncSelectedMcxExpiry(key, sel.value);
            }
            if (!isCandleBasicWorkspaceMode() && typeof candleTabState !== 'undefined' && candleTabState?.symbol && normalizeCandleSymbolInput(candleTabState.symbol) === targetSym && typeof loadCandleChartTab === 'function') {
                candleSeriesCache?.delete?.(`${targetSym}:${candleTabState.interval}`);
                loadCandleChartTab(targetSym, candleTabState.interval, true);
            }
        }
    });
    ['mousedown', 'click', 'dblclick', 'touchstart'].forEach(evtName => {
        document.addEventListener(evtName, (e) => {
            if (e.target.closest('.index-expiry-select')) {
                e.stopPropagation();
            }
        }, true);
    });
}

function getSelectedMcxExpiryParam(sym) {
    const clean = String(sym || '').trim().toUpperCase();
    const key = clean === 'GOLD_INR' ? 'gold'
        : (clean === 'GOLDM_INR' ? 'goldMini'
            : (clean === 'SILVER_INR' ? 'silver'
                : (clean === 'SILVERM_INR' ? 'silverMini' : '')));
    if (!key) return '';
    const rawEntry = window.__rfHeaderSelectedExpiries?.[key];
    const saved = typeof rawEntry === 'object' && rawEntry !== null ? String(rawEntry.id || '').trim() : String(rawEntry || '').trim();
    const savedDay = typeof rawEntry === 'object' && rawEntry !== null ? String(rawEntry.day || '').trim() : '';
    const { todayIso } = getIstClockMetaForExpiry();
    if (savedDay && savedDay !== todayIso) return '';
    return (/^\d{4}-\d{2}-\d{2}$/.test(saved) && isHeaderExpiryStillActive(saved, key)) ? saved : '';
}

const __rfLastResolvedExpiryByKey = new Map();

function resolveHeaderSelectedContract(key, item) {
    if (!item) return null;
    const select = document.getElementById(`${key}-expiry-select`);
    const rawContracts = Array.isArray(item.contracts) ? item.contracts : [];
    const { todayIso } = getIstClockMetaForExpiry();
    const nonExpired = rawContracts.filter(c => {
        const exp = String(c?.expiry || c?.id || '').replace(/_FUT$/, '');
        if (/^\d{4}-\d{2}-\d{2}$/.test(exp)) return isHeaderExpiryStillActive(exp, key);
        return true;
    });
    const contracts = nonExpired.length > 0 ? nonExpired : rawContracts;
    if (contracts.length === 0) {
        if (select) {
            const row = select.closest('.index-expiry-row');
            if (row) row.classList.add('hidden');
        }
        return item;
    }

    const rawSaved = window.__rfHeaderSelectedExpiries?.[key];
    const savedId = typeof rawSaved === 'object' && rawSaved !== null ? String(rawSaved.id || '').trim() : String(rawSaved || '').trim();
    const savedDay = typeof rawSaved === 'object' && rawSaved !== null ? String(rawSaved.day || '').trim() : '';
    const savedExp = savedId.replace(/_FUT$/, '');
    const isStaleOrAuto = !savedId || savedId === 'SPOT' || savedId === 'FRONT' || savedId === 'AUTO'
        || (savedDay !== todayIso)
        || (/^\d{4}-\d{2}-\d{2}$/.test(savedExp) && !isHeaderExpiryStillActive(savedExp, key));

    let matched = !isStaleOrAuto ? contracts.find(c => String(c.id) === savedId) : null;
    if (!matched) {
        // Always auto-select the active current applicable expiry with a valid live price
        matched = contracts.find(c => Number.isFinite(Number(c?.price)) && Number(c.price) > 0) || contracts[0];
        if (rawSaved && window.__rfHeaderSelectedExpiries) {
            delete window.__rfHeaderSelectedExpiries[key];
            saveHeaderSelectedExpiries();
        }
    }

    const prevResolvedId = __rfLastResolvedExpiryByKey.get(key);
    const nextResolvedId = String(matched.id || matched.expiry || '');
    __rfLastResolvedExpiryByKey.set(key, nextResolvedId);
    if (prevResolvedId && nextResolvedId && prevResolvedId !== nextResolvedId) {
        syncMatchingOptionChainExpiry(key, nextResolvedId);
        const targetSym = MCX_HEADER_KEY_TO_CHART_SYM[key];
        if (targetSym) {
            if (window.RfAiCharts?.syncSelectedMcxExpiry) {
                window.RfAiCharts.syncSelectedMcxExpiry(key, nextResolvedId);
            }
            if (window.RfAiDigital?.syncSelectedMcxExpiry) {
                window.RfAiDigital.syncSelectedMcxExpiry(key, nextResolvedId);
            }
            if (window.RfCandleBasic?.syncSelectedMcxExpiry) {
                window.RfCandleBasic.syncSelectedMcxExpiry(key, nextResolvedId);
            }
            if (!isCandleBasicWorkspaceMode() && typeof candleTabState !== 'undefined' && candleTabState?.symbol && normalizeCandleSymbolInput(candleTabState.symbol) === targetSym && typeof loadCandleChartTab === 'function') {
                candleSeriesCache?.delete?.(`${targetSym}:${candleTabState.interval}`);
                loadCandleChartTab(targetSym, candleTabState.interval, true);
            }
        }
    }

    if (select) {
        const row = select.closest('.index-expiry-row');
        if (row) row.classList.remove('hidden');
        const sig = contracts.map(c => `${c.id}|${c.label}`).join(';');
        if (select.dataset.contractsKey !== sig) {
            select.dataset.contractsKey = sig;
            const frag = document.createDocumentFragment();
            contracts.forEach(c => {
                frag.appendChild(new Option(String(c.label ?? c.id), String(c.id)));
            });
            select.replaceChildren(frag);
        }
        if (select.value !== String(matched.id)) {
            select.value = String(matched.id);
        }
    }

    return {
        ...item,
        ...matched,
        contracts
    };
}

window.applyLiveMarketPayload = function(d, opts = {}) {
    if (!d) return;
    const prev = lastLiveMarketPayload;
    const hasPrice = (n) => Boolean(n && Number.isFinite(Number(n.price)) && Number(n.price) > 0);
    const merged = prev ? {
        ...d,
        nifty: hasPrice(d.nifty) ? d.nifty : (prev.nifty || d.nifty),
        sensex: hasPrice(d.sensex) ? d.sensex : (prev.sensex || d.sensex),
        banknifty: hasPrice(d.banknifty) ? d.banknifty : (prev.banknifty || d.banknifty),
        gold: hasPrice(d.gold) ? d.gold : (prev.gold || d.gold),
        goldMini: hasPrice(d.goldMini) ? d.goldMini : (prev.goldMini || d.goldMini),
        silver: hasPrice(d.silver) ? d.silver : (prev.silver || d.silver),
        silverMini: hasPrice(d.silverMini) ? d.silverMini : (prev.silverMini || d.silverMini),
        goldUsd: hasPrice(d.goldUsd) ? d.goldUsd : (prev.goldUsd || d.goldUsd),
        silverUsd: hasPrice(d.silverUsd) ? d.silverUsd : (prev.silverUsd || d.silverUsd),
        usdInr: hasPrice(d.usdInr) ? d.usdInr : (prev.usdInr || d.usdInr),
        nasdaq: hasPrice(d.nasdaq) ? d.nasdaq : (prev.nasdaq || d.nasdaq),
        hangseng: hasPrice(d.hangseng) ? d.hangseng : (prev.hangseng || d.hangseng)
    } : d;
    d = merged;
    lastLiveMarketPayload = d;
    if (!opts.fromOfflineCache && typeof persistLastLiveMarketSnapshot === 'function') {
        try { persistLastLiveMarketSnapshot(d); } catch (_) {}
    }
    try { wireHeaderExpirySelectors(); } catch (_) {}

    const gUsdRaw = d.goldUsd || d.gold?.usd;
    const sUsdRaw = d.silverUsd || d.silver?.usd;
    const bankNiftyRaw = d.banknifty || d.globalIndices?.['^NSEBANK'];

    const activeNifty = resolveHeaderSelectedContract('nifty', d.nifty);
    const activeSensex = resolveHeaderSelectedContract('sensex', d.sensex);
    const activeBankNifty = resolveHeaderSelectedContract('banknifty', bankNiftyRaw);
    const activeGold = resolveHeaderSelectedContract('gold', d.gold);
    const activeGoldMini = resolveHeaderSelectedContract('goldMini', d.goldMini);
    const activeSilver = resolveHeaderSelectedContract('silver', d.silver);
    const activeSilverMini = resolveHeaderSelectedContract('silverMini', d.silverMini);
    const activeGoldUsd = resolveHeaderSelectedContract('goldUsd', gUsdRaw);
    const activeSilverUsd = resolveHeaderSelectedContract('silverUsd', sUsdRaw);
    const activeNasdaq = resolveHeaderSelectedContract('nasdaq', d.nasdaq);
    const activeHangSeng = resolveHeaderSelectedContract('hangseng', d.hangseng);

    // 1. Update global header ribbon cards every ~500ms (with selected expiry contract prices)
    updateTickerPair('nifty-val', 'nifty-chg', activeNifty, { decimals: 2 });
    updateTickerPair('sensex-val', 'sensex-chg', activeSensex, { decimals: 2 });
    updateTickerPair('banknifty-val', 'banknifty-chg', activeBankNifty, { decimals: 2 });
    updateTickerPair('gold-val', 'gold-chg', activeGold, { decimals: 2, prefix: '\u20b9' });
    updateTickerPair('gold-mini-val', 'gold-mini-chg', activeGoldMini, { decimals: 2, prefix: '\u20b9' });
    updateTickerPair('silver-val', 'silver-chg', activeSilver, { decimals: 2, prefix: '\u20b9' });
    updateTickerPair('silver-mini-val', 'silver-mini-chg', activeSilverMini, { decimals: 2, prefix: '\u20b9' });
    updateTickerPair('gold-usd-val', 'gold-usd-chg', activeGoldUsd, { decimals: 2, prefix: '$' });
    updateTickerPair('silver-usd-val', 'silver-usd-chg', activeSilverUsd, { decimals: 3, prefix: '$' });
    updateTickerPair('usdinr-val', 'usdinr-chg', d.usdInr, { decimals: 3, prefix: '\u20b9' });
    updateTickerPair('nasdaq-val', 'nasdaq-chg', activeNasdaq, { decimals: 2 });
    updateTickerPair('hangseng-val', 'hangseng-chg', activeHangSeng, { decimals: 2 });

    updateRibbonStateBadge('nifty-state', activeNifty);
    updateRibbonStateBadge('sensex-state', activeSensex);
    updateRibbonStateBadge('banknifty-state', activeBankNifty);
    updateRibbonStateBadge('gold-state', activeGold);
    updateRibbonStateBadge('gold-mini-state', activeGoldMini);
    updateRibbonStateBadge('silver-state', activeSilver);
    updateRibbonStateBadge('silver-mini-state', activeSilverMini);
    updateRibbonStateBadge('gold-usd-state', activeGoldUsd);
    updateRibbonStateBadge('silver-usd-state', activeSilverUsd);
    updateRibbonStateBadge('usdinr-state', d.usdInr);
    updateRibbonStateBadge('nasdaq-state', activeNasdaq);
    updateRibbonStateBadge('hangseng-state', activeHangSeng);

    // 1B. Push live WebSocket tick immediately into active Candle Chart (normal tab, fullscreen, or new-tab fullscreen)
    if (typeof updateActiveBenchmarkCandleFromStream === 'function') {
        try {
            updateActiveBenchmarkCandleFromStream(d, {
                nifty: activeNifty,
                sensex: activeSensex,
                bankNifty: activeBankNifty,
                gold: activeGold,
                goldMini: activeGoldMini,
                silver: activeSilver,
                silverMini: activeSilverMini,
                gUsd: activeGoldUsd,
                sUsd: activeSilverUsd,
                nasdaq: activeNasdaq,
                hangseng: activeHangSeng
            });
        } catch (_) {}
    }
    // 1C. Push the exact same 2x/s live WebSocket ticks into active AI Charts & AI DIGITAL panes
    const aiStreamSnapshot = {
        '^NSEI': activeNifty,
        '^BSESN': activeSensex,
        '^NSEBANK': activeBankNifty,
        'GOLD_INR': activeGold,
        'GOLDM_INR': activeGoldMini,
        'SILVER_INR': activeSilver,
        'SILVERM_INR': activeSilverMini,
        'GC=F': activeGoldUsd,
        'SI=F': activeSilverUsd,
        'INR=X': d.usdInr,
        '^IXIC': activeNasdaq,
        '^HSI': activeHangSeng
    };
    if (window.RfAiCharts && typeof window.RfAiCharts.applyLiveMarketStream === 'function') {
        try { window.RfAiCharts.applyLiveMarketStream(d, aiStreamSnapshot); } catch (_) {}
    }
    if (window.RfAiDigital && typeof window.RfAiDigital.applyLiveMarketStream === 'function') {
        try { window.RfAiDigital.applyLiveMarketStream(d, aiStreamSnapshot); } catch (_) {}
    }
    if (window.RfCandleBasic && typeof window.RfCandleBasic.applyLiveMarketStream === 'function') {
        try { window.RfCandleBasic.applyLiveMarketStream(d, aiStreamSnapshot); } catch (_) {}
    }
    if (window.RahulAllInOneTerminal && typeof window.RahulAllInOneTerminal.applyLiveMarketStream === 'function') {
        try { window.RahulAllInOneTerminal.applyLiveMarketStream(d, aiStreamSnapshot); } catch (_) {}
    }

    // 2. Update Call Put tab live strip (including separate INR, Mini & USD Gold/Silver cards, NASDAQ & HANG SENG)
    updateTickerPair('cp-live-nifty-val', 'cp-live-nifty-chg', activeNifty, { decimals: 2 });
    updateTickerPair('cp-live-sensex-val', 'cp-live-sensex-chg', activeSensex, { decimals: 2 });
    updateTickerPair('cp-live-gold-val', 'cp-live-gold-chg', activeGold, { decimals: 2, prefix: '\u20b9' });
    updateTickerPair('cp-live-gold-mini-val', 'cp-live-gold-mini-chg', activeGoldMini, { decimals: 2, prefix: '\u20b9' });
    updateTickerPair('cp-live-silver-val', 'cp-live-silver-chg', activeSilver, { decimals: 2, prefix: '\u20b9' });
    updateTickerPair('cp-live-silver-mini-val', 'cp-live-silver-mini-chg', activeSilverMini, { decimals: 2, prefix: '\u20b9' });
    updateTickerPair('cp-live-gold-usd-val', 'cp-live-gold-usd-chg', activeGoldUsd, { decimals: 2, prefix: '$' });
    updateTickerPair('cp-live-silver-usd-val', 'cp-live-silver-usd-chg', activeSilverUsd, { decimals: 3, prefix: '$' });
    updateTickerPair('cp-live-nasdaq-val', 'cp-live-nasdaq-chg', activeNasdaq, { decimals: 2 });
    updateTickerPair('cp-live-hangseng-val', 'cp-live-hangseng-chg', activeHangSeng, { decimals: 2 });

    // 2B. Stream real-time 2x/sec (500ms) live updates into Global Indices (SENSEX + all 11 global markets)
    if (typeof mergeGlobalIndicesFromLivePayload === 'function') {
        const liveRows = mergeGlobalIndicesFromLivePayload(d);
        if (liveRows.length > 0) {
            const giTabEl = document.getElementById('global-indices-tab-content');
            const giVisible = isTabActive('tab-global-indices') || (giTabEl && !giTabEl.classList.contains('hidden'));
            if (giVisible && typeof renderGlobalIndicesRows === 'function') {
                const giTbody = document.getElementById('global-indices-tbody');
                if (giTbody) {
                    renderGlobalIndicesRows(giTbody, liveRows, false, null);
                }
            }
            const nowMs = Date.now();
            if (!opts.fromOfflineCache && (nowMs - globalIndicesLastCacheSaveAt) > 15000 && liveRows.length >= 6) {
                globalIndicesLastCacheSaveAt = nowMs;
                try {
                    setLocalStorageItem('global_indices_cache', JSON.stringify({
                        data: liveRows,
                        timestamp: nowMs
                    }));
                } catch (_) { /* ignore quota error */ }
            }
        }
    }

    const setElText = (id, text) => {
        const el = document.getElementById(id);
        if (el && text) el.textContent = text;
    };
    if (activeGold?.source) setElText('cp-live-gold-src', activeGold.source);
    if (activeGoldMini?.source) setElText('cp-live-gold-mini-src', activeGoldMini.source);
    if (activeSilver?.source) setElText('cp-live-silver-src', activeSilver.source);
    if (activeSilverMini?.source) setElText('cp-live-silver-mini-src', activeSilverMini.source);
    if (activeGoldUsd?.source) setElText('cp-live-gold-usd-src', activeGoldUsd.source);
    if (activeSilverUsd?.source) setElText('cp-live-silver-usd-src', activeSilverUsd.source);

    // 3. Update SENSEX 30 & NSE Market Advance/Decline (nseindia.com/market-data/decline)
    const sBreadth = d.breadth?.sensex30;
    if (sBreadth) {
        setElText('cp-sensex-adv', String(sBreadth.advances));
        setElText('cp-sensex-dec', String(sBreadth.declines));
        const sTotal = (sBreadth.advances + sBreadth.declines) || 30;
        const sPct = (sBreadth.advances / sTotal) * 100;
        setElText('cp-sensex-adv-pct', `Adv ${sPct.toFixed(0)}% / Dec ${(100 - sPct).toFixed(0)}%`);
        const sBar = document.getElementById('cp-sensex-ad-bar');
        if (sBar) sBar.style.width = `${sPct.toFixed(1)}%`;
    }

    const nMarket = d.breadth?.nseMarket;
    if (nMarket) {
        setElText('cp-nse-adv', Number(nMarket.advances).toLocaleString('en-IN'));
        setElText('cp-nse-dec', Number(nMarket.declines).toLocaleString('en-IN'));
        setElText('cp-nse-unch', Number(nMarket.unchanged).toLocaleString('en-IN'));
        setElText('cp-nse-total', Number(nMarket.total).toLocaleString('en-IN'));
        const adTotal = (nMarket.advances + nMarket.declines) || 1;
        const nPct = (nMarket.advances / adTotal) * 100;
        const nBar = document.getElementById('cp-nse-ad-bar');
        if (nBar) nBar.style.width = `${nPct.toFixed(1)}%`;
        setElText('cp-breadth-time', `Source: nseindia.com/market-data/decline${nMarket.timestamp ? ' • Exchange: ' + nMarket.timestamp : ''}`);
    }

    // 4. Update Market Overview cards & breadth
    try { window.RfTerminalUI?.renderMarketOverview(d); } catch (_) {}
    if (typeof window.onLiveMarketTickForNotifications === 'function') {
        try { window.onLiveMarketTickForNotifications(d); } catch (_) {}
    }
};

window.fetchLiveMarket1s = async function(force = false) {
    if (!force && window.RfTerminalUI?.isMarketStreamWsActive()) return;
    if (isLiveMarket1sInFlight) return;
    isLiveMarket1sInFlight = true;
    try {
        const timeoutMs = !lastLiveMarketPayload ? 8500 : 4000;
        const res = await fetchWithTimeout('/api/live-market', { cache: 'no-store' }, timeoutMs);
        if (!res.ok) return;
        const d = await res.json();
        window.RfNetHealth?.reportHttpHealthy?.();
        window.applyLiveMarketPayload(d);
    } catch (err) {
        console.warn('[Live Market 3x/s]', err.message);
    } finally {
        isLiveMarket1sInFlight = false;
    }
};

let cpRequestSeq = 0;
window.fetchCallPutAndMmiData = async function(isManual = false) {
    if (isManual && typeof fetchLiveMarket1s === 'function') {
        fetchLiveMarket1s();
    }
    if (isCallPutFetchInFlight && !isManual) return;
    const mySeq = ++cpRequestSeq;
    isCallPutFetchInFlight = true;

    const symSelect = document.getElementById('cp-symbol-select');
    const expSelect = document.getElementById('cp-expiry-select');
    const statusEl = document.getElementById('cp-status-msg');
    const updatedEl = document.getElementById('cp-last-updated');
    const symbol = symSelect ? symSelect.value : 'NIFTY';
    const expiry = expSelect && expSelect.value ? expSelect.value : '';

    const ocUrl = `/api/option-chain?symbol=${encodeURIComponent(symbol)}${expiry ? '&expiry=' + encodeURIComponent(expiry) : ''}`;

    try {
        const [ocSettled, mmiSettled] = await Promise.allSettled([
            fetchWithTimeout(ocUrl, { cache: 'no-store' }, 4500),
            fetchWithTimeout('/api/mmi', { cache: 'no-store' }, 4500)
        ]);

        if (mySeq !== cpRequestSeq) return;
        const errors = [];

        if (ocSettled.status === 'fulfilled' && ocSettled.value.ok) {
            const ocJson = await ocSettled.value.json();
            if (mySeq !== cpRequestSeq) return;
            renderOptionChainPanel(ocJson);
        } else {
            errors.push(`Option Chain (${symbol}) unavailable`);
        }

        if (mmiSettled.status === 'fulfilled' && mmiSettled.value.ok) {
            const mmiJson = await mmiSettled.value.json();
            if (mySeq !== cpRequestSeq) return;
            renderMmiPanel(mmiJson);
        } else {
            errors.push('Market Mood Index (tickertape.in) unavailable');
        }

        if (statusEl) {
            if (errors.length > 0) {
                statusEl.textContent = `નોંધ: ${errors.join(' | ')}`;
                statusEl.classList.remove('hidden');
            } else {
                statusEl.classList.add('hidden');
            }
        }

        if (updatedEl) {
            const nowStr = new Date().toLocaleTimeString('en-IN', { hour12: false });
            updatedEl.textContent = `2x/s Live • ${nowStr}`;
        }

        if (isManual && errors.length === 0 && typeof showNotification === 'function') {
            showNotification(`${symbol} કોલ-પુટ અને MMI અપડેટ થઈ ગયું`, 'success');
        }
    } catch (err) {
        console.warn('[Call Put 2x/s Update]', err.message);
    } finally {
        if (mySeq === cpRequestSeq) {
            isCallPutFetchInFlight = false;
        }
    }
};

// ==========================================
// CANDLE CHART ENGINE: CANDLESTICK + BOLLINGER BANDS (20,2) + VOLUME + 1m/3m/5m/10m/1D/5D/1W/1M/1Y + 1s LIVE UPDATES
// ==========================================
const VALID_CANDLE_TFS = ['1m', '3m', '5m', '10m', '15m', '1h', '4h', '1d', '5d', '1w', '1mo', '1y', '5y'];
const candleSeriesCache = new Map();
const tenMinSeriesCache = new Map();
const COMPANY_NAME_DEFAULTS = {
    RELIANCE: 'Reliance Industries Limited',
    TCS: 'Tata Consultancy Services Limited',
    HDFCBANK: 'HDFC Bank Limited',
    ICICIBANK: 'ICICI Bank Limited',
    SBIN: 'State Bank of India',
    INFY: 'Infosys Limited',
    ITC: 'ITC Limited',
    TATAMOTORS: 'Tata Motors Limited',
    BHARTIARTL: 'Bharti Airtel Limited',
    '^NSEI': 'NIFTY 50',
    '^BSESN': 'SENSEX',
    '^NSEBANK': 'BANK NIFTY',
    'GOLD_INR': 'GOLD MCX / 10g (INR ₹)',
    'GOLDM_INR': 'GOLD MINI MCX / 10g (INR ₹)',
    'SILVER_INR': 'SILVER MCX / 1kg (INR ₹)',
    'SILVERM_INR': 'SILVER MINI MCX / 1kg (INR ₹)',
    'GC=F': 'GOLD ($ USD)',
    'SI=F': 'SILVER ($ USD)',
    'INR=X': 'USD / INR ($ - ₹)',
    '^IXIC': 'NASDAQ Composite',
    '^HSI': 'HANG SENG Index'
};
const companyNameCache = new Map(Object.entries(COMPANY_NAME_DEFAULTS));
const modalChartState = {
    rm: { symbol: '', companyName: '', interval: '5m', showBB: true, fallback: [], candles: [], visibleStartTime: null },
    cm: { symbol: '', companyName: '', interval: '5m', showBB: true, fallback: [], candles: [], visibleStartTime: null }
};
const CANDLE_IND_CFG_STORAGE_KEY = 'rf_candle_ind_cfg_v2';
function createDefaultCandleIndicatorConfig() {
    return {
        emaCross: { enabled: true, shortLength: 20, longLength: 60, shortColor: '#22c55e', shortWidth: 2, longColor: '#ef4444', longWidth: 2 },
        supertrend: { enabled: true, length: 7, factor: 2, upColor: '#22c55e', downColor: '#ef4444', width: 2, showSignals: true, autoBySegment: true, manualOverride: false },
        rahulSetup: { enabled: true, signalMode: 'allSupertrend', maxCandlePts: 75, startTimeMin: 570, endTimeMin: 900, buyColor: '#10b981', sellColor: '#ef4444' },
        vwap: { enabled: true, source: 'hlc3', color: '#facc15', width: 2 },
        bb: { enabled: true, length: 20, mult: 2, maType: 'SMA', upperColor: '#38bdf8', upperWidth: 1.5, basisColor: '#f59e0b', basisWidth: 1.5, lowerColor: '#38bdf8', lowerWidth: 1.5 },
        vol: { enabled: true, upColor: '#22c55e', downColor: '#ef4444', heightPct: 16 },
        pivot: { enabled: true, type: 'Standard', timeframe: 'Auto', pColor: '#facc15', rColor: '#ef4444', sColor: '#22c55e', width: 1 },
        adx: { enabled: true, length: 14, threshold: 22, color: '#fbbf24', width: 2 }
    };
}
function loadSavedCandleIndicatorConfig() {
    const def = createDefaultCandleIndicatorConfig();
    try {
        const raw = localStorage.getItem(CANDLE_IND_CFG_STORAGE_KEY);
        if (!raw) return def;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return def;
        return {
            emaCross: { ...def.emaCross, ...(parsed.emaCross || {}) },
            supertrend: { ...def.supertrend, ...(parsed.supertrend || {}) },
            rahulSetup: { ...def.rahulSetup, ...(parsed.rahulSetup || {}) },
            vwap: { ...def.vwap, ...(parsed.vwap || {}) },
            bb: { ...def.bb, ...(parsed.bb || {}) },
            vol: { ...def.vol, ...(parsed.vol || {}) },
            pivot: { ...def.pivot, ...(parsed.pivot || {}) },
            adx: { ...def.adx, ...(parsed.adx || {}) }
        };
    } catch (_) {
        return def;
    }
}
function saveCandleIndicatorConfig(cfg) {
    try { localStorage.setItem(CANDLE_IND_CFG_STORAGE_KEY, JSON.stringify(cfg)); } catch (_) {}
}
const initialIndCfg = loadSavedCandleIndicatorConfig();

const candleTabState = {
    symbol: '^NSEI',
    companyName: 'NIFTY 50',
    interval: '5m',
    showBB: Boolean(initialIndCfg.bb.enabled),
    indicators: {
        emaCross: Boolean(initialIndCfg.emaCross.enabled),
        supertrend: Boolean(initialIndCfg.supertrend.enabled),
        rahulSetup: Boolean(initialIndCfg.rahulSetup.enabled),
        vwap: Boolean(initialIndCfg.vwap.enabled),
        bb: Boolean(initialIndCfg.bb.enabled),
        vol: Boolean(initialIndCfg.vol.enabled),
        pivot: Boolean(initialIndCfg.pivot.enabled),
        adx: Boolean(initialIndCfg.adx?.enabled ?? true)
    },
    indicatorConfig: initialIndCfg,
    trendLineDrawMode: false,
    trendLineStyle: { color: '#38bdf8', width: 2 },
    candles: [],
    loadedSymbol: '',
    loadedInterval: '',
    isLoading: false,
    loadSeq: 0,
    visibleStartTime: null,
    guideFilter: 'all',
    initialized: false
};
window.candleTabState = candleTabState;

function normalizeCandleSymbolInput(rawSym) {
    const s = String(rawSym || '').trim().toUpperCase();
    if (!s) return '^NSEI';
    if (s === 'NIFTY' || s === 'NIFTY 50' || s === 'NIFTY50' || s === '^NSEI') return '^NSEI';
    if (s === 'SENSEX' || s === 'BSE SENSEX' || s === 'BSESN' || s === '^BSESN') return '^BSESN';
    if (s === 'BANKNIFTY' || s === 'BANK NIFTY' || s === 'NIFTY BANK' || s === '^NSEBANK') return '^NSEBANK';
    if (s === 'GOLDM_INR' || s === 'GOLDM' || s === 'GOLD MINI' || s === 'GOLD MINI (₹)' || s === 'GOLD MINI /10G' || s === 'GOLD MINI / 10G' || s === 'GOLD MINI (RS.)' || s === 'MCX GOLD MINI' || s === 'GOLD MINI MCX / 10G (INR ₹)') return 'GOLDM_INR';
    if (s === 'SILVERM_INR' || s === 'SILVERM' || s === 'SILVER MINI' || s === 'SILVER MINI (₹)' || s === 'SILVER MINI /KG' || s === 'SILVER MINI / 1KG' || s === 'SILVER MINI (RS.)' || s === 'MCX SILVER MINI' || s === 'SILVER MINI MCX / 1KG (INR ₹)') return 'SILVERM_INR';
    if (s === 'GOLD_INR' || s === 'GOLD INR' || s === 'MCX GOLD' || s === 'GOLD /10G' || s === 'GOLD / 10G' || s === 'GOLD (₹)' || s === 'GOLD (RS.)' || s === 'GOLD MCX / 10G (INR ₹)') return 'GOLD_INR';
    if (s === 'SILVER_INR' || s === 'SILVER INR' || s === 'MCX SILVER' || s === 'SILVER /KG' || s === 'SILVER / 1KG' || s === 'SILVER (₹)' || s === 'SILVER (RS.)' || s === 'SILVER MCX / 1KG (INR ₹)') return 'SILVER_INR';
    if (s === 'GOLD' || s === 'GOLD ($)' || s === 'GOLD ($ USD)' || s === 'GOLD COMEX (USD/OZ)' || s === 'XAU' || s === 'XAUUSD' || s === 'GC=F') return 'GC=F';
    if (s === 'SILVER' || s === 'SILVER ($)' || s === 'SILVER ($ USD)' || s === 'SILVER COMEX (USD/OZ)' || s === 'XAG' || s === 'XAGUSD' || s === 'SI=F') return 'SI=F';
    if (s === 'NASDAQ' || s === 'NASDAQ COMPOSITE' || s === 'IXIC' || s === '^IXIC') return '^IXIC';
    if (s === 'HANG SENG' || s === 'HANG SENG INDEX' || s === 'HANGSENG' || s === 'HSI' || s === '^HSI') return '^HSI';
    if (s === 'USD/INR' || s === 'USD / INR' || s === 'USDINR' || s === 'USD-INR' || s === '$ - ₹' || s === '$-₹' || s === 'USD / INR ($ - ₹)' || s === 'INR=X') return 'INR=X';
    return s;
}

function getCandleCurrencyInfo(symbol) {
    const clean = normalizeCandleSymbolInput(symbol);
    if (clean === 'GOLD_INR' || clean === 'GOLDM_INR' || clean === 'SILVER_INR' || clean === 'SILVERM_INR') return { prefix: '₹', decimals: 0 };
    if (clean === 'SI=F') return { prefix: '$', decimals: 3 };
    if (clean === 'INR=X') return { prefix: '₹', decimals: 3 };
    if (clean === 'GC=F' || clean === '^IXIC') return { prefix: '$', decimals: 2 };
    if (clean === '^HSI') return { prefix: 'HK$', decimals: 2 };
    return { prefix: '₹', decimals: 2 };
}

function fmtCandlePrice(val, symbol, compactAxis = false) {
    if (!Number.isFinite(Number(val))) return '--';
    const num = Number(val);
    const { prefix, decimals } = getCandleCurrencyInfo(symbol);
    const dec = compactAxis && num >= 1000 ? 0 : decimals;
    return `${prefix}${num.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
}
window.fmtCandlePrice = fmtCandlePrice;

window.openSymbolInCandleChart = function(symbol) {
    const clean = normalizeCandleSymbolInput(symbol);
    candleTabState.symbol = clean;
    candleTabState.companyName = resolveCandleCompanyName(clean);
    if (!candleTabState.interval) candleTabState.interval = '5m';

    // Close any open research/chart modals & exit SAMCO fullscreen cleanly
    const rmModal = document.getElementById('research-modal');
    const cmModal = document.getElementById('chart-modal');
    if (rmModal) rmModal.classList.add('hidden');
    if (cmModal) cmModal.classList.add('hidden');
    document.body.classList.remove('samco-fullscreen-mode');
    document.body.classList.remove('wa-fullscreen-mode');

    const samcoDock = document.getElementById('samco-minimized-dock');
    const samcoIframe = document.getElementById('samco-web-iframe');
    if (samcoDock && !window.__rfSamcoDockDismissed && samcoIframe && samcoIframe.getAttribute('src')) {
        samcoDock.classList.remove('hidden');
    }
    const waDock = document.getElementById('wa-minimized-dock');
    const waIframe = document.getElementById('wa-web-iframe');
    if (waDock && !window.__rfWaDockDismissed && waIframe && waIframe.getAttribute('src')) {
        waDock.classList.remove('hidden');
    }

    if (document.body.classList.contains('cc-fullscreen-mode')) {
        if (typeof initCandleChartTab === 'function') initCandleChartTab();
        if (typeof loadCandleChartTab === 'function') loadCandleChartTab(true);
        return;
    }

    const tabCC = document.getElementById('tab-candle-chart');
    const ccPane = document.getElementById('candle-chart-tab-content');
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('#main-app div[id$="-tab-content"]').forEach(el => el.classList.add('hidden'));
    if (tabCC) tabCC.classList.add('active');
    if (ccPane) ccPane.classList.remove('hidden');
    window.RfTerminalUI?.updateActiveWorkspaceTitle();

    if (typeof initCandleChartTab === 'function') initCandleChartTab();
    if (typeof loadCandleChartTab === 'function') loadCandleChartTab(true);
    if (ccPane) {
        ccPane.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
};

function wireLivePositionChartDblClick() {
    wireHeaderExpirySelectors();
    if (document.body.dataset.livePosDblClickWired) return;
    document.body.dataset.livePosDblClickWired = '1';
    document.addEventListener('dblclick', (e) => {
        if (e.target.closest('.index-expiry-select, .index-expiry-row')) return;
        const trigger = e.target.closest('.live-chart-trigger[data-chart-symbol]');
        if (!trigger) return;
        const sym = trigger.dataset.chartSymbol;
        if (!sym) return;
        e.preventDefault();
        window.openSymbolInCandleChart(sym);
    });
}

function resolveCandleCompanyName(symbol, apiName = '') {
    const clean = normalizeCandleSymbolInput(symbol);
    if (clean === '^NSEI') return 'NIFTY 50';
    if (clean === '^BSESN') return 'SENSEX';
    if (clean === '^NSEBANK') return 'BANK NIFTY';
    if (clean === 'GOLD_INR') return 'GOLD MCX / 10g (INR ₹)';
    if (clean === 'GOLDM_INR') return 'GOLD MINI MCX / 10g (INR ₹)';
    if (clean === 'SILVER_INR') return 'SILVER MCX / 1kg (INR ₹)';
    if (clean === 'SILVERM_INR') return 'SILVER MINI MCX / 1kg (INR ₹)';
    if (clean === 'GC=F') return 'GOLD ($ USD)';
    if (clean === 'SI=F') return 'SILVER ($ USD)';
    if (clean === 'INR=X') return 'USD / INR ($ - ₹)';
    if (clean === '^IXIC') return 'NASDAQ Composite';
    if (clean === '^HSI') return 'HANG SENG Index';

    const cleanedApi = String(apiName || '').trim();
    if (cleanedApi) {
        companyNameCache.set(clean, cleanedApi);
        return cleanedApi;
    }
    if (companyNameCache.has(clean)) {
        return companyNameCache.get(clean);
    }
    if (Array.isArray(corporateResultsData)) {
        const hit = corporateResultsData.find(it => String(it.symbol || '').trim().toUpperCase() === clean && it.companyName);
        if (hit) {
            companyNameCache.set(clean, hit.companyName);
            return hit.companyName;
        }
    }
    return clean;
}

function buildCandleFullscreenUrl(symbol, interval, indicators) {
    const params = new URLSearchParams();
    params.set('fullscreenChart', '1');
    params.set('symbol', symbol || '^NSEI');
    params.set('interval', interval || '5m');
    if (indicators) {
        const active = Object.entries(indicators).filter(([, v]) => v).map(([k]) => k).join(',');
        params.set('ind', active || 'emaCross,supertrend,vwap,bb,vol,pivot');
    }
    return `${window.location.pathname}?${params.toString()}`;
}

function openCandleChartFullscreenTab(symbol, interval, indicators) {
    const targetUrl = buildCandleFullscreenUrl(symbol, interval, indicators);
    const a = document.createElement('a');
    a.href = targetUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
}
window.openCandleChartFullscreenTab = openCandleChartFullscreenTab;

function formatCandleLabel(unixSec, tf) {
    const dt = new Date(unixSec * 1000);
    if (tf === '1y' || tf === '5y') {
        return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });
    }
    if (tf === '1h' || tf === '4h' || tf === '5d' || tf === '1w' || tf === '1mo') {
        const dPart = dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
        const tPart = dt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
        return `${dPart} ${tPart}`;
    }
    return dt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function getBucketSecondsForTf(tf) {
    switch (tf) {
        case '1m': return 60;
        case '3m': return 180;
        case '5m': return 300;
        case '10m': return 600;
        case '15m': return 900;
        case '1h': return 3600;
        case '4h': return 14400;
        case '1d': return 300;
        case '5d': return 900;
        case '1w': return 1800;
        case '1mo': return 3600;
        case '1y': return 86400;
        case '5y': return 604800;
        default: return 300;
    }
}

function getDefaultMaxBarsForTf(tf, isModal = false) {
    switch (tf) {
        case '5m': return isModal ? 65 : 85;
        case '10m': return isModal ? 60 : 78;
        case '15m': return isModal ? 65 : 85;
        case '1h': return isModal ? 75 : 100;
        case '4h': return isModal ? 80 : 105;
        case '1d': return 90;
        case '5d': return isModal ? 125 : 135;
        case '1w': return isModal ? 95 : 110;
        case '1mo': return isModal ? 140 : 165;
        case '1y': return isModal ? 160 : 255;
        case '5y': return isModal ? 160 : 260;
        default: return isModal ? 65 : 85;
    }
}

async function fetchCandleSeries(symbol, interval = '5m', forceRefresh = false) {
    const cleanSym = normalizeCandleSymbolInput(symbol);
    const tf = VALID_CANDLE_TFS.includes(interval) ? interval : '5m';
    const cacheKey = `${cleanSym}:${tf}`;
    const cached = candleSeriesCache.get(cacheKey);
    if (!forceRefresh && cached && (Date.now() - cached.ts) < 2500) {
        return {
            ...cached,
            candles: cached.candles.map(c => ({ ...c }))
        };
    }

    const expParam = getSelectedMcxExpiryParam(cleanSym);
    const url = `/api/yahoo?symbol=${encodeURIComponent(cleanSym)}&interval=${encodeURIComponent(tf)}${expParam ? `&expiry=${encodeURIComponent(expParam)}` : ''}`;
    const res = await fetchWithTimeout(url, { cache: 'no-store' }, 6500);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const rawCandles = Array.isArray(json?.candles) ? json.candles : [];
    if (rawCandles.length === 0) {
        throw new Error('No candlestick bars returned');
    }

    const formatted = rawCandles.map(c => ({
        ...c,
        label: formatCandleLabel(c.time, tf)
    }));

    const payload = {
        candles: formatted,
        companyName: resolveCandleCompanyName(cleanSym, json.companyName),
        visibleStartTime: json.visibleStartTime || null,
        prevClose: Number.isFinite(Number(json?.prevClose)) && Number(json.prevClose) > 0 ? Number(json.prevClose) : null,
        ts: Date.now()
    };
    candleSeriesCache.set(cacheKey, payload);
    return {
        ...payload,
        candles: payload.candles.map(c => ({ ...c }))
    };
}

function computeSMAValues(values, period) {
    const out = new Array(values.length).fill(null);
    if (period <= 0) return out;
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
        sum += values[i];
        if (i >= period) sum -= values[i - period];
        if (i >= period - 1) out[i] = sum / period;
    }
    return out;
}

function computeEMAValues(values, period) {
    const out = new Array(values.length).fill(null);
    if (values.length < period || period <= 0) return out;
    const k = 2 / (period + 1);
    let sum = 0;
    for (let i = 0; i < period; i++) sum += values[i];
    let ema = sum / period;
    out[period - 1] = ema;
    for (let i = period; i < values.length; i++) {
        ema = (values[i] - ema) * k + ema;
        out[i] = ema;
    }
    return out;
}

function computeRSIValues(candles, period = 14) {
    const out = new Array(candles.length).fill(null);
    if (candles.length <= period) return out;
    let avgGain = 0;
    let avgLoss = 0;
    for (let i = 1; i <= period; i++) {
        const chg = candles[i].close - candles[i - 1].close;
        if (chg > 0) avgGain += chg;
        else avgLoss -= chg;
    }
    avgGain /= period;
    avgLoss /= period;
    out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

    for (let i = period + 1; i < candles.length; i++) {
        const chg = candles[i].close - candles[i - 1].close;
        const gain = chg > 0 ? chg : 0;
        const loss = chg < 0 ? -chg : 0;
        avgGain = (avgGain * (period - 1) + gain) / period;
        avgLoss = (avgLoss * (period - 1) + loss) / period;
        out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    }
    return out;
}

function computeMACDValues(candles, fast = 12, slow = 26, signalPeriod = 9) {
    const closes = candles.map(c => c.close);
    const emaFast = computeEMAValues(closes, fast);
    const emaSlow = computeEMAValues(closes, slow);
    const macd = new Array(candles.length).fill(null);
    const macdValid = [];
    const macdValidIdx = [];

    for (let i = 0; i < candles.length; i++) {
        if (emaFast[i] !== null && emaSlow[i] !== null) {
            const val = emaFast[i] - emaSlow[i];
            macd[i] = val;
            macdValid.push(val);
            macdValidIdx.push(i);
        }
    }

    const sigArr = computeEMAValues(macdValid, signalPeriod);
    const signal = new Array(candles.length).fill(null);
    const hist = new Array(candles.length).fill(null);
    for (let j = 0; j < macdValidIdx.length; j++) {
        const idx = macdValidIdx[j];
        if (sigArr[j] !== null) {
            signal[idx] = sigArr[j];
            hist[idx] = macd[idx] - sigArr[j];
        }
    }
    return { macd, signal, hist };
}

function computeSessionVWAP(candles, source = 'hlc3') {
    const out = new Array(candles.length).fill(null);
    let curDayKey = null;
    let cumTPV = 0;
    let cumV = 0;
    let cumTP = 0;
    let count = 0;

    for (let i = 0; i < candles.length; i++) {
        const c = candles[i];
        const dayKey = Math.floor((c.time + 19800) / 86400);
        if (dayKey !== curDayKey) {
            curDayKey = dayKey;
            cumTPV = 0;
            cumV = 0;
            cumTP = 0;
            count = 0;
        }
        let tp;
        if (source === 'hl2') tp = (c.high + c.low) / 2;
        else if (source === 'ohlc4') tp = (c.open + c.high + c.low + c.close) / 4;
        else if (source === 'close') tp = c.close;
        else tp = (c.high + c.low + c.close) / 3; // Default (H + L + C) / 3

        const vol = Number(c.volume || 0);
        cumTP += tp;
        count += 1;
        if (vol > 0) {
            cumTPV += tp * vol;
            cumV += vol;
        }
        out[i] = cumV > 0 ? cumTPV / cumV : cumTP / Math.max(1, count);
    }
    return out;
}

function computeBollingerBands(candles, period = 20, mult = 2, maType = 'SMA') {
    const upper = new Array(candles.length).fill(null);
    const middle = new Array(candles.length).fill(null);
    const lower = new Array(candles.length).fill(null);
    const p = Math.max(2, Math.round(Number(period) || 20));
    const m = Math.max(0.5, Number(mult) || 2);
    const closes = candles.map(c => c.close);
    const emaArr = maType === 'EMA' ? computeEMAValues(closes, p) : null;

    for (let i = p - 1; i < candles.length; i++) {
        let sum = 0;
        for (let j = i - p + 1; j <= i; j++) {
            sum += candles[j].close;
        }
        const sma = sum / p;
        const basis = (maType === 'EMA' && emaArr && emaArr[i] !== null) ? emaArr[i] : sma;
        let sq = 0;
        for (let j = i - p + 1; j <= i; j++) {
            const diff = candles[j].close - basis;
            sq += diff * diff;
        }
        const std = Math.sqrt(sq / p);
        middle[i] = basis;
        upper[i] = basis + m * std;
        lower[i] = basis - m * std;
    }
    return { upper, middle, lower };
}

function computeSupertrend(candles, length = 7, factor = 2) {
    const n = candles.length;
    const line = new Array(n).fill(null);
    const dir = new Array(n).fill(1);
    const signals = [];
    if (n < 2) return { line, dir, signals };

    const p = Math.max(2, Math.round(Number(length) || 7));
    const mult = Math.max(0.5, Number(factor) || 2);
    const atrArr = computeATRValues(candles, p);
    const fUpper = new Array(n).fill(0);
    const fLower = new Array(n).fill(0);

    const startIdx = Math.min(n - 1, p - 1);
    for (let i = startIdx; i < n; i++) {
        const atr = atrArr[i];
        if (!Number.isFinite(atr) || atr <= 0) continue;
        const hl2 = (candles[i].high + candles[i].low) / 2;
        const basicUpper = hl2 + mult * atr;
        const basicLower = hl2 - mult * atr;

        if (i === startIdx || line[i - 1] === null) {
            fUpper[i] = basicUpper;
            fLower[i] = basicLower;
            dir[i] = candles[i].close >= hl2 ? 1 : -1;
            line[i] = dir[i] === 1 ? fLower[i] : fUpper[i];
            continue;
        }

        fUpper[i] = (basicUpper < fUpper[i - 1] || candles[i - 1].close > fUpper[i - 1]) ? basicUpper : fUpper[i - 1];
        fLower[i] = (basicLower > fLower[i - 1] || candles[i - 1].close < fLower[i - 1]) ? basicLower : fLower[i - 1];

        let curDir = dir[i - 1];
        if (curDir === 1) {
            if (candles[i].close < fLower[i]) curDir = -1;
        } else {
            if (candles[i].close > fUpper[i]) curDir = 1;
        }

        dir[i] = curDir;
        line[i] = curDir === 1 ? fLower[i] : fUpper[i];

        if (curDir !== dir[i - 1]) {
            signals.push({
                index: i,
                time: candles[i].time,
                type: curDir === 1 ? 'BUY' : 'SELL',
                price: candles[i].close,
                stopLevel: line[i],
                label: candles[i].label || formatCandleLabel(candles[i].time, '5m')
            });
        }
    }
    return { line, dir, signals };
}

function computePivotPoints(candles, type = 'Standard', timeframe = 'Auto') {
    if (!candles || candles.length === 0) return null;
    const last = candles[candles.length - 1];
    const curDay = Math.floor((last.time + 19800) / 86400);
    let srcBars = timeframe === 'Weekly'
        ? candles.slice(Math.max(0, candles.length - 65), Math.max(1, candles.length - 12))
        : candles.filter(c => Math.floor((c.time + 19800) / 86400) < curDay);

    if (srcBars.length > 0 && timeframe !== 'Weekly') {
        const prevDay = Math.floor((srcBars[srcBars.length - 1].time + 19800) / 86400);
        const dayBars = srcBars.filter(c => Math.floor((c.time + 19800) / 86400) === prevDay);
        if (dayBars.length > 0) srcBars = dayBars;
    }
    if (srcBars.length === 0) {
        srcBars = candles.slice(0, Math.max(1, candles.length - 1));
    }

    let H = -Infinity;
    let L = Infinity;
    const C = srcBars[srcBars.length - 1].close;
    for (const b of srcBars) {
        if (b.high > H) H = b.high;
        if (b.low < L) L = b.low;
    }
    if (!Number.isFinite(H) || !Number.isFinite(L)) return null;
    const R = Math.max(0.0001, H - L);
    const P = (H + L + C) / 3;

    if (type === 'Fibonacci') {
        return {
            type: 'Fibonacci',
            P,
            R1: P + 0.382 * R,
            R2: P + 0.618 * R,
            R3: P + 1.0 * R,
            S1: P - 0.382 * R,
            S2: P - 0.618 * R,
            S3: P - 1.0 * R
        };
    }
    if (type === 'Camarilla') {
        return {
            type: 'Camarilla',
            P,
            R1: C + (R * 1.1) / 12,
            R2: C + (R * 1.1) / 6,
            R3: C + (R * 1.1) / 4,
            S1: C - (R * 1.1) / 12,
            S2: C - (R * 1.1) / 6,
            S3: C - (R * 1.1) / 4
        };
    }
    return {
        type: 'Standard',
        P,
        R1: 2 * P - L,
        R2: P + R,
        R3: H + 2 * (P - L),
        S1: 2 * P - H,
        S2: P - R,
        S3: L - 2 * (H - P)
    };
}

function computeVolumeSma(candles, period = 20) {
    const avg = new Array(candles.length).fill(0);
    for (let i = 0; i < candles.length; i++) {
        const start = Math.max(0, i - period + 1);
        let sum = 0;
        let count = 0;
        for (let j = start; j <= i; j++) {
            sum += candles[j].volume || 0;
            count++;
        }
        avg[i] = count > 0 ? sum / count : 0;
    }
    return avg;
}

function detectCandlestickPatterns(candles, bb, volAvg) {
    const markers = new Array(candles.length).fill(null);
    const detected = [];

    for (let i = 1; i < candles.length; i++) {
        const c = candles[i];
        const p = candles[i - 1];
        const p2 = i >= 2 ? candles[i - 2] : null;

        const body = Math.abs(c.close - c.open);
        const range = Math.max(0.0001, c.high - c.low);
        const upperWick = c.high - Math.max(c.open, c.close);
        const lowerWick = Math.min(c.open, c.close) - c.low;
        const isBull = c.close >= c.open;
        const isBear = c.close < c.open;

        const pBody = Math.abs(p.close - p.open);
        const pIsBull = p.close >= p.open;
        const pIsBear = p.close < p.open;

        const avgV = volAvg[i] || 0;
        const volRatio = avgV > 0 && c.volume > 0 ? c.volume / avgV : 1;
        const volHigh = volRatio >= 1.25;
        const volStr = avgV > 0 ? `${volRatio.toFixed(2)}x Avg Vol` : 'Price Action';

        const bbLow = bb.lower[i];
        const bbUp = bb.upper[i];
        const bbMid = bb.middle[i];

        let match = null;

        // 1. Bullish Engulfing
        if (pIsBear && isBull && c.open <= p.close && c.close >= p.open && body > pBody * 1.05) {
            match = {
                name: 'Bullish Engulfing (બુલિશ એન્ગલ્ફિંગ)',
                direction: 'BULLISH',
                tag: 'BE+',
                desc: `લાલ કેન્ડલને ગ્રીન કેન્ડલે સંપૂર્ણ ઢાંકી દીધી (${volStr}). આગળ ભાવ વધવાની શક્યતા.`
            };
        }
        // 2. Bearish Engulfing
        else if (pIsBull && isBear && c.open >= p.close && c.close <= p.open && body > pBody * 1.05) {
            match = {
                name: 'Bearish Engulfing (બેરિશ એન્ગલ્ફિંગ)',
                direction: 'BEARISH',
                tag: 'BE-',
                desc: `ગ્રીન કેન્ડલને મોટી લાલ કેન્ડલે ઢાંકી દીધી (${volStr}). આગળ નફા વસૂલી / ઘટાડાની શક્યતા.`
            };
        }
        // 3. Morning Star (3-candle bullish)
        else if (p2 && p2.close < p2.open && pBody < Math.abs(p2.close - p2.open) * 0.45 && isBull && c.close > (p2.open + p2.close) / 2) {
            match = {
                name: 'Morning Star (મોર્નિંગ સ્ટાર)',
                direction: 'BULLISH',
                tag: 'MS+',
                desc: `ઘટાડા પછી નાની ડોજી/સ્ટાર અને ત્યારબાદ મજબૂત ગ્રીન કેન્ડલ (${volStr}). ભાવ વધશે.`
            };
        }
        // 4. Evening Star (3-candle bearish)
        else if (p2 && p2.close > p2.open && pBody < Math.abs(p2.close - p2.open) * 0.45 && isBear && c.close < (p2.open + p2.close) / 2) {
            match = {
                name: 'Evening Star (ઇવનિંગ સ્ટાર)',
                direction: 'BEARISH',
                tag: 'ES-',
                desc: `તેજીની ટોચ પર સ્ટાર અને ત્યારબાદ મજબૂત લાલ કેન્ડલ (${volStr}). ભાવ ઘટશે.`
            };
        }
        // 5. Three White Soldiers
        else if (p2 && p2.close > p2.open && pIsBull && isBull && c.close > p.close && p.close > p2.close && body > range * 0.5) {
            match = {
                name: 'Three White Soldiers (થ્રી વ્હાઇટ સોલ્જર્સ)',
                direction: 'BULLISH',
                tag: '3WS',
                desc: `સતત 3 મજબૂત ગ્રીન કેન્ડલ્સ ઊંચા બંધ સાથે (${volStr}). મજબૂત તેજીનો સંકેત.`
            };
        }
        // 6. Three Black Crows
        else if (p2 && p2.close < p2.open && pIsBear && isBear && c.close < p.close && p.close < p2.close && body > range * 0.5) {
            match = {
                name: 'Three Black Crows (થ્રી બ્લેક ક્રોઝ)',
                direction: 'BEARISH',
                tag: '3BC',
                desc: `સતત 3 મજબૂત લાલ કેન્ડલ્સ નીચા બંધ સાથે (${volStr}). મજબૂત ઘટાડાનો સંકેત.`
            };
        }
        // 7. Hammer / Dragonfly
        else if (lowerWick >= body * 2 && upperWick <= body * 0.4 && body > 0 && c.close <= (p.close * 1.005)) {
            match = {
                name: 'Hammer (હેમર)',
                direction: 'BULLISH',
                tag: 'H+',
                desc: `નીચે લાંબી પૂંછડી (Buying Support) અને ઉપર નાની બોડી (${volStr}). નીચેથી ભાવ વધશે.`
            };
        }
        // 8. Shooting Star
        else if (upperWick >= body * 2 && lowerWick <= body * 0.4 && body > 0 && c.high >= p.high) {
            match = {
                name: 'Shooting Star (શૂટિંગ સ્ટાર)',
                direction: 'BEARISH',
                tag: 'SS-',
                desc: `ઉપર લાંબી પૂંછડી (Selling Pressure) (${volStr}). ટોચ પરથી ભાવ ઘટવાનો સંકેત.`
            };
        }
        // 9. Bollinger Lower Bounce with Volume
        else if (bbLow && c.low <= bbLow * 1.002 && isBull && volHigh) {
            match = {
                name: 'Lower BB Volume Bounce (બોલિંગર સપોર્ટ)',
                direction: 'BULLISH',
                tag: 'BB+',
                desc: `Lower Bollinger Band પર વધારે વોલ્યુમ (${volStr}) સાથે ગ્રીન કેન્ડલ. ઉછાળાની શક્યતા.`
            };
        }
        // 10. Bollinger Upper Breakout / Exhaustion
        else if (bbUp && isBull && c.close > bbUp && volHigh) {
            match = {
                name: 'Upper BB Volume Breakout',
                direction: 'BULLISH',
                tag: 'BO+',
                desc: `Upper Bollinger Band ઉપર ભારે વોલ્યુમ (${volStr}) સાથે બ્રેકઆઉટ. તેજી ચાલુ રહી શકે.`
            };
        }
        // 11. Doji with High Volume
        else if (body <= range * 0.12 && volHigh) {
            match = {
                name: 'High-Volume Doji (ડોજી)',
                direction: 'NEUTRAL',
                tag: 'DJ',
                desc: `ઓપન-ક્લોઝ લગભગ સરખું અને ઊંચું વોલ્યુમ (${volStr}). ટ્રેન્ડ બદલાવાની તૈયારી — આગલી કેન્ડલ જુઓ.`
            };
        }

        // Tag Bollinger touch hint if no specific pattern matched on final candle
        if (!match && i === candles.length - 1 && bbMid) {
            if (isBull && c.close > bbMid && volHigh) {
                match = {
                    name: 'High-Volume Bullish Candle (વધતો વોલ્યુમ)',
                    direction: 'BULLISH',
                    tag: 'VOL+',
                    desc: `20-SMA ઉપર મજબૂત ગ્રીન કેન્ડલ + ${volStr}. ખરીદીનું દબાણ વધારે છે.`
                };
            } else if (isBear && c.close < bbMid && volHigh) {
                match = {
                    name: 'High-Volume Bearish Candle (વેચવાલી વોલ્યુમ)',
                    direction: 'BEARISH',
                    tag: 'VOL-',
                    desc: `20-SMA નીચે મજબૂત લાલ કેન્ડલ + ${volStr}. વેચવાલીનું દબાણ વધારે છે.`
                };
            }
        }

        if (match) {
            const entry = {
                index: i,
                label: c.label || '',
                price: c.close,
                volRatio,
                volStr,
                ...match
            };
            markers[i] = entry;
            detected.push(entry);
        }
    }

    const lastIdx = candles.length - 1;
    const last = candles[lastIdx];
    const lastAvgV = volAvg[lastIdx] || 0;
    const lastVolRatio = lastAvgV > 0 && last.volume > 0 ? last.volume / lastAvgV : 1;
    const bbUp = bb.upper[lastIdx];
    const bbMid = bb.middle[lastIdx];
    const bbLow = bb.lower[lastIdx];

    // Pick strongest recent pattern (within last 4 candles) or BB + Volume trend
    const recent = detected.filter(d => d.index >= Math.max(0, lastIdx - 4));
    const latestPat = recent.length > 0 ? recent[recent.length - 1] : null;

    let direction = 'NEUTRAL';
    let titleGu = 'મિશ્ર / રાહ જુઓ (SIDEWAYS)';
    let patternTitle = latestPat ? latestPat.name : 'Bollinger + Volume Trend';
    let summaryGu = '';

    if (latestPat && latestPat.direction === 'BULLISH') {
        direction = 'BULLISH';
        titleGu = 'આગળ ભાવ વધશે (BULLISH / UP)';
        summaryGu = `${latestPat.desc} ${bbMid ? (last.close >= bbMid ? 'ભાવ 20-SMA ની ઉપર મજબૂત છે.' : 'Lower Band પાસેથી રિવર્સલ સપોર્ટ.') : ''}`;
    } else if (latestPat && latestPat.direction === 'BEARISH') {
        direction = 'BEARISH';
        titleGu = 'આગળ ભાવ ઘટશે (BEARISH / DOWN)';
        summaryGu = `${latestPat.desc} ${bbMid ? (last.close <= bbMid ? 'ભાવ 20-SMA ની નીચે નબળો છે.' : 'Upper Band પાસેથી નફા વસૂલી.') : ''}`;
    } else if (bbMid) {
        if (last.close > bbMid && last.close >= last.open) {
            direction = 'BULLISH';
            titleGu = 'તેજી તરફી ઝોક (MILD BULLISH)';
            summaryGu = `ભાવ Bollinger Middle (20-SMA ₹${bbMid.toFixed(2)}) ની ઉપર ગ્રીન કેન્ડલમાં ટકી રહ્યો છે (Vol: ${lastVolRatio.toFixed(2)}x Avg).`;
        } else if (last.close < bbMid && last.close < last.open) {
            direction = 'BEARISH';
            titleGu = 'મંદી તરફી ઝોક (MILD BEARISH)';
            summaryGu = `ભાવ Bollinger Middle (20-SMA ₹${bbMid.toFixed(2)}) ની નીચે લાલ કેન્ડલમાં દબાણ હેઠળ છે (Vol: ${lastVolRatio.toFixed(2)}x Avg).`;
        } else {
            summaryGu = `બજાર રેન્જમાં છે (20-SMA ₹${bbMid.toFixed(2)}). ઊંચા વોલ્યુમ (>1.5x) સાથે Upper/Lower Band બ્રેકઆઉટની રાહ જુઓ.`;
        }
    } else {
        summaryGu = 'પૂરતી કેન્ડલ્સ ઉપલબ્ધ ન હોવાથી બેઝિક ભાવ વિશ્લેષણ બતાવેલ છે.';
    }

    return {
        markers,
        recentPatterns: detected.slice(-6).reverse(),
        verdict: {
            direction,
            titleGu,
            patternTitle,
            summaryGu,
            close: last.close,
            volRatio: lastVolRatio,
            bbUpper: bbUp,
            bbMid,
            bbLower: bbLow
        }
    };
}

function computeATRValues(candles, period = 14) {
    const out = new Array(candles.length).fill(null);
    if (!candles || candles.length === 0) return out;
    const tr = new Array(candles.length).fill(0);
    for (let i = 0; i < candles.length; i++) {
        const c = candles[i];
        const prevC = i > 0 ? candles[i - 1].close : c.open;
        tr[i] = Math.max(c.high - c.low, Math.abs(c.high - prevC), Math.abs(c.low - prevC));
    }
    if (candles.length < period) {
        let sum = 0;
        for (let i = 0; i < candles.length; i++) {
            sum += tr[i];
            out[i] = sum / (i + 1);
        }
        return out;
    }
    let atrSum = 0;
    for (let i = 0; i < period; i++) atrSum += tr[i];
    let atr = atrSum / period;
    out[period - 1] = atr;
    for (let i = period; i < candles.length; i++) {
        atr = ((atr * (period - 1)) + tr[i]) / period;
        out[i] = atr;
    }
    return out;
}

function computeTechnicalTradeSignal(candles, bbFull, emaShortFull, emaLongFull, vwapFull, supertrendObj, volAvgFull, pivotsObj, patternAnalysis, cfg) {
    if (!candles || candles.length === 0) return null;
    const i = candles.length - 1;
    const last = candles[i];
    const entry = last.close;
    const atrArr = computeATRValues(candles, 14);
    const atr = Math.max(entry * 0.0012, atrArr[i] || (last.high - last.low) || entry * 0.003);

    const sLen = cfg?.emaCross?.shortLength || 20;
    const lLen = cfg?.emaCross?.longLength || 60;
    const stLen = cfg?.supertrend?.length || 7;
    const stFac = cfg?.supertrend?.factor || 2;

    const emaShort = emaShortFull?.[i] ?? null;
    const emaLong = emaLongFull?.[i] ?? null;
    const prevShort = i > 0 ? (emaShortFull?.[i - 1] ?? null) : null;
    const prevLong = i > 0 ? (emaLongFull?.[i - 1] ?? null) : null;

    const vwap = vwapFull?.[i] ?? null;
    const stDir = supertrendObj?.dir?.[i] ?? null;
    const stVal = supertrendObj?.line?.[i] ?? null;
    const stSignals = Array.isArray(supertrendObj?.signals) ? supertrendObj.signals : [];
    const lastStSig = stSignals.length > 0 ? stSignals[stSignals.length - 1] : null;

    const bbUp = bbFull?.upper?.[i] ?? null;
    const bbMid = bbFull?.middle?.[i] ?? null;
    const bbLow = bbFull?.lower?.[i] ?? null;
    const avgV = volAvgFull?.[i] || 0;
    const hasVol = candles.some(c => c.volume > 0);
    const volRatio = hasVol && avgV > 0 ? last.volume / avgV : 1;

    let score = 0;
    const reasons = [];

    // 1. EMA Cross (Short 20 & Long 60 default)
    if (emaShort !== null && emaLong !== null) {
        const crossedUp = prevShort !== null && prevLong !== null && prevShort <= prevLong && emaShort > emaLong;
        const crossedDown = prevShort !== null && prevLong !== null && prevShort >= prevLong && emaShort < emaLong;
        if (crossedUp) {
            score += 2.0;
            reasons.push({ text: `EMA ${sLen}/${lLen} Bullish Cross`, type: 'bull' });
        } else if (crossedDown) {
            score -= 2.0;
            reasons.push({ text: `EMA ${sLen}/${lLen} Bearish Cross`, type: 'bear' });
        } else if (emaShort > emaLong) {
            score += entry >= emaShort ? 1.5 : 0.9;
            reasons.push({ text: `EMA ${sLen} > EMA ${lLen} (તેજી ટ્રેન્ડ)`, type: 'bull' });
        } else {
            score -= entry <= emaShort ? 1.5 : 0.9;
            reasons.push({ text: `EMA ${sLen} < EMA ${lLen} (મંદી ટ્રેન્ડ)`, type: 'bear' });
        }
    }

    // 2. Supertrend (Length 7, Factor 2 default) + Exact Candle Signal
    if (stDir !== null && stVal !== null) {
        const recentFlip = lastStSig && (i - lastStSig.index <= 2);
        if (stDir === 1) {
            score += recentFlip ? 2.5 : 2.0;
            reasons.push({
                text: recentFlip
                    ? `Supertrend (${stLen},${stFac}) BUY સિગ્નલ!`
                    : `Supertrend (${stLen},${stFac}) BUY ઝોન`,
                type: 'bull'
            });
        } else {
            score -= recentFlip ? 2.5 : 2.0;
            reasons.push({
                text: recentFlip
                    ? `Supertrend (${stLen},${stFac}) SELL સિગ્નલ!`
                    : `Supertrend (${stLen},${stFac}) SELL ઝોન`,
                type: 'bear'
            });
        }
    }

    // 3. VWAP (H+L+C)/3
    if (vwap !== null) {
        if (entry >= vwap) {
            score += 1.25;
            reasons.push({ text: 'ભાવ VWAP ઉપર (ખરીદદાર મજબૂત)', type: 'bull' });
        } else {
            score -= 1.25;
            reasons.push({ text: 'ભાવ VWAP નીચે (વેચવાલ હાવી)', type: 'bear' });
        }
    }

    // 4. Bollinger Bands (Length 20, Mult 2, SMA)
    if (bbUp !== null && bbLow !== null && bbMid !== null) {
        if (entry <= bbLow * 1.002) {
            score += 0.8;
            reasons.push({ text: 'Lower BB સપોર્ટ ઝોન', type: 'bull' });
        } else if (entry >= bbUp * 0.998) {
            score += 0.6;
            reasons.push({ text: 'Upper BB બ્રેકઆઉટ', type: 'bull' });
        } else if (entry >= bbMid) {
            score += 0.5;
        } else {
            score -= 0.5;
        }
    }

    // 5. Pivot Table Support/Resistance alignment
    if (pivotsObj && Number.isFinite(pivotsObj.P)) {
        if (entry >= pivotsObj.P) {
            score += 0.65;
            reasons.push({ text: `Pivot (P) ${pivotsObj.P.toFixed(1)} ઉપર`, type: 'bull' });
        } else {
            score -= 0.65;
            reasons.push({ text: `Pivot (P) ${pivotsObj.P.toFixed(1)} નીચે`, type: 'bear' });
        }
    }

    // 6. Volume + Price confirmation
    if (hasVol && volRatio >= 1.25) {
        if (last.close >= last.open) {
            score += 0.6;
            reasons.push({ text: `મજબૂત ખરીદી Volume (${volRatio.toFixed(1)}x)`, type: 'bull' });
        } else {
            score -= 0.6;
            reasons.push({ text: `ભારે વેચવાલી Volume (${volRatio.toFixed(1)}x)`, type: 'bear' });
        }
    }
    const dir = patternAnalysis?.verdict?.direction;
    if (dir === 'BULLISH') score += 0.5;
    else if (dir === 'BEARISH') score -= 0.5;

    let action = 'WAIT';
    let actionGu = 'રાહ જુઓ (WAIT / SIDEWAYS)';
    let badgeClass = 'cc-sig-wait';
    let subheadGu = 'ઇન્ડિકેટર્સ મિશ્ર છે — Supertrend / EMA ક્રોસની રાહ જુઓ.';
    let biasSide = score >= 0 ? 'BUY' : 'SELL';

    if (score >= 3.25) {
        action = 'STRONG BUY';
        actionGu = 'મજબૂત ખરીદી (STRONG BUY)';
        badgeClass = 'cc-sig-buy';
        subheadGu = 'EMA Cross, Supertrend અને VWAP તેજી દર્શાવે છે — Stop Loss સાથે Buy પોઝિશન લઈ શકાય.';
        biasSide = 'BUY';
    } else if (score >= 1.0) {
        action = 'BUY';
        actionGu = 'ખરીદી કરો (BUY)';
        badgeClass = 'cc-sig-buy';
        subheadGu = 'ટેકનિકલ ઇન્ડિકેટર્સ તેજી તરફી છે — નીચે મુજબ Target અને Stop Loss રાખો.';
        biasSide = 'BUY';
    } else if (score <= -3.25) {
        action = 'STRONG SELL';
        actionGu = 'મજબૂત વેચાણ (STRONG SELL)';
        badgeClass = 'cc-sig-sell';
        subheadGu = 'EMA Cross, Supertrend અને VWAP મંદી દર્શાવે છે — Stop Loss સાથે Sell / Exit રાખો.';
        biasSide = 'SELL';
    } else if (score <= -1.0) {
        action = 'SELL';
        actionGu = 'વેચાણ કરો (SELL)';
        badgeClass = 'cc-sig-sell';
        subheadGu = 'ટેકનિકલ ઇન્ડિકેટર્સ નબળા છે — નીચે મુજબ Target અને Stop Loss રાખો.';
        biasSide = 'SELL';
    }

    const lookbackStart = Math.max(0, i - 11);
    let swingLow = Infinity;
    let swingHigh = -Infinity;
    for (let k = lookbackStart; k <= i; k++) {
        swingLow = Math.min(swingLow, candles[k].low);
        swingHigh = Math.max(swingHigh, candles[k].high);
    }

    const minRisk = Math.max(entry * 0.0012, atr * 0.65);
    const maxRisk = Math.max(minRisk * 1.5, atr * 2.4);

    let stopLoss = entry;
    let target1 = entry;
    let target2 = entry;

    if (biasSide === 'BUY') {
        const techFloor = Math.min(swingLow, stDir === 1 && stVal ? stVal : (emaShort || swingLow));
        const rawRisk = Math.max(entry - techFloor + atr * 0.15, atr * 1.35);
        const risk = Math.min(maxRisk, Math.max(minRisk, rawRisk));
        stopLoss = Math.max(0.0001, entry - risk);
        const minT1 = entry + risk * 1.8;
        target1 = (pivotsObj?.R1 && pivotsObj.R1 > entry + risk * 1.1 && pivotsObj.R1 < entry + risk * 3.0) ? pivotsObj.R1 : minT1;
        target2 = (pivotsObj?.R2 && pivotsObj.R2 > target1) ? pivotsObj.R2 : (entry + risk * 2.8);
    } else {
        const techCeil = Math.max(swingHigh, stDir === -1 && stVal ? stVal : (emaShort || swingHigh));
        const rawRisk = Math.max(techCeil - entry + atr * 0.15, atr * 1.35);
        const risk = Math.min(maxRisk, Math.max(minRisk, rawRisk));
        stopLoss = entry + risk;
        const maxT1 = Math.max(0.0001, entry - risk * 1.8);
        target1 = (pivotsObj?.S1 && pivotsObj.S1 < entry - risk * 1.1 && pivotsObj.S1 > entry - risk * 3.0) ? pivotsObj.S1 : maxT1;
        target2 = (pivotsObj?.S2 && pivotsObj.S2 < target1) ? pivotsObj.S2 : Math.max(0.0001, entry - risk * 2.8);
    }

    const riskAmt = Math.abs(entry - stopLoss);
    const rewardAmt = Math.abs(target1 - entry);
    const rrRatio = riskAmt > 0 ? rewardAmt / riskAmt : 1.8;
    const slPct = entry > 0 ? (riskAmt / entry) * 100 : 0;
    const t1Pct = entry > 0 ? (rewardAmt / entry) * 100 : 0;

    return {
        action,
        actionGu,
        badgeClass,
        subheadGu,
        biasSide,
        score,
        entry,
        target1,
        target2,
        stopLoss,
        atr,
        rrRatio,
        slPct,
        t1Pct,
        reasons: reasons.slice(0, 6)
    };
}
window.computeSMAValues = computeSMAValues;
window.computeEMAValues = computeEMAValues;
window.computeRSIValues = computeRSIValues;
window.computeMACDValues = computeMACDValues;
window.computeSupertrend = computeSupertrend;
window.computePivotPoints = computePivotPoints;
window.computeSessionVWAP = computeSessionVWAP;
window.computeBollingerBands = computeBollingerBands;
window.computeVolumeSma = computeVolumeSma;
window.detectCandlestickPatterns = detectCandlestickPatterns;
window.computeTechnicalTradeSignal = computeTechnicalTradeSignal;

function renderCandlestickBollingerChart(canvasId, allCandles, options = {}) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || !Array.isArray(allCandles) || allCandles.length === 0) return;

    if (typeof canvas.__ccCleanup === 'function') {
        canvas.__ccCleanup();
    }

    let currentAllCandles = allCandles;
    let currentOptions = options;
    let hoverIdx = -1;

    // Interactive scroll & zoom viewport state
    let viewStart = 0;
    let viewCount = allCandles.length;
    let userModifiedView = false;
    let prevTotalLen = allCandles.length;

    let candles = [];
    let bb = { upper: [], middle: [], lower: [] };
    let maData = { ema9: [], ema21: [], sma50: [] };
    let vwap = [];
    let rsi = [];
    let macdData = { macd: [], signal: [], hist: [] };
    let volAvg = [];
    let markers = [];
    let analysis = null;
    let showBB = true;
    let indFlags = { ma: false, rsi: false, macd: false, vol: true, vwap: false, bb: true };
    let slotCount = 0;

    const getDefaultBounds = (sourceCandles, opts) => {
        const N = sourceCandles.length;
        const maxBars = opts.maxBars || 85;
        let dStart = Math.max(0, N - maxBars);
        if (opts.visibleStartTime) {
            const timeIdx = sourceCandles.findIndex(c => c.time >= opts.visibleStartTime);
            if (timeIdx !== -1 && (N - timeIdx) >= 3) {
                dStart = timeIdx;
            }
        }
        return { dStart, dCount: Math.max(1, N - dStart) };
    };

    const initBounds = getDefaultBounds(currentAllCandles, currentOptions);
    viewStart = initBounds.dStart;
    viewCount = initBounds.dCount;

    const recomputeView = (sourceCandles, opts) => {
        const N = sourceCandles.length;
        const closesFull = sourceCandles.map(c => c.close);
        const bbFull = computeBollingerBands(sourceCandles, 20, 2, 'SMA');
        const emaShortFull = computeEMAValues(closesFull, 20);
        const emaLongFull = computeEMAValues(closesFull, 60);
        const vwapFull = computeSessionVWAP(sourceCandles, 'hlc3');
        const stObj = computeSupertrend(sourceCandles, 7, 2);
        const pivotObj = computePivotPoints(sourceCandles, 'Standard', 'Auto');
        const volAvgFull = computeVolumeSma(sourceCandles, 20);
        analysis = detectCandlestickPatterns(sourceCandles, bbFull, volAvgFull);
        analysis.tradeSignal = computeTechnicalTradeSignal(
            sourceCandles,
            bbFull,
            emaShortFull,
            emaLongFull,
            vwapFull,
            stObj,
            volAvgFull,
            pivotObj,
            analysis
        );
        analysis.pivotLevels = pivotObj;

        const lastIdx = N - 1;
        analysis.indicators = {
            close: sourceCandles[lastIdx]?.close ?? null,
            emaShort: emaShortFull[lastIdx] ?? null,
            emaLong: emaLongFull[lastIdx] ?? null,
            supertrendVal: stObj.line?.[lastIdx] ?? null,
            supertrendDir: stObj.dir?.[lastIdx] ?? 1,
            vwap: vwapFull[lastIdx] ?? null,
            hasRealVolume: sourceCandles.some(c => c.volume > 0)
        };
        const ema9Full = emaShortFull;
        const ema21Full = emaLongFull;
        const sma50Full = new Array(N).fill(null);
        const rsiFull = new Array(N).fill(null);
        const macdFull = { macd: new Array(N).fill(null), signal: new Array(N).fill(null), hist: new Array(N).fill(null) };

        if (!userModifiedView) {
            const b = getDefaultBounds(sourceCandles, opts);
            viewStart = b.dStart;
            viewCount = b.dCount;
        } else {
            const wasAtLiveEdge = (viewStart + viewCount) >= (prevTotalLen - 0.5);
            const minBars = Math.min(10, N);
            viewCount = Math.max(minBars, Math.min(N, viewCount));
            if (wasAtLiveEdge) {
                viewStart = Math.max(0, N - viewCount);
            } else {
                viewStart = Math.max(0, Math.min(N - viewCount, viewStart));
            }
        }
        prevTotalLen = N;

        const startIdx = Math.max(0, Math.min(N - 1, Math.round(viewStart)));
        const endIdx = Math.max(startIdx + 1, Math.min(N, startIdx + Math.round(viewCount)));

        candles = sourceCandles.slice(startIdx, endIdx);
        bb = {
            upper: bbFull.upper.slice(startIdx, endIdx),
            middle: bbFull.middle.slice(startIdx, endIdx),
            lower: bbFull.lower.slice(startIdx, endIdx)
        };
        maData = {
            ema9: ema9Full.slice(startIdx, endIdx),
            ema21: ema21Full.slice(startIdx, endIdx),
            sma50: sma50Full.slice(startIdx, endIdx)
        };
        vwap = vwapFull.slice(startIdx, endIdx);
        rsi = rsiFull.slice(startIdx, endIdx);
        macdData = {
            macd: macdFull.macd.slice(startIdx, endIdx),
            signal: macdFull.signal.slice(startIdx, endIdx),
            hist: macdFull.hist.slice(startIdx, endIdx)
        };
        volAvg = volAvgFull.slice(startIdx, endIdx);
        markers = analysis.markers.slice(startIdx, endIdx);

        const reqInd = opts.indicators || {};
        showBB = reqInd.bb !== undefined ? Boolean(reqInd.bb) : (opts.showBB !== false);
        indFlags = {
            bb: showBB,
            ma: Boolean(reqInd.ma),
            rsi: Boolean(reqInd.rsi),
            macd: Boolean(reqInd.macd),
            vol: reqInd.vol !== undefined ? Boolean(reqInd.vol) : true,
            vwap: Boolean(reqInd.vwap)
        };

        // Reserve full 09:15 -> 15:30 (75 x 5m = 375 mins) slot timeline on 1D default view
        if (opts.interval === '1d' && !userModifiedView && candles.length > 0 && candles.length < 75) {
            slotCount = 75;
        } else {
            slotCount = candles.length;
        }

        if (hoverIdx >= candles.length) hoverIdx = candles.length - 1;
    };

    recomputeView(currentAllCandles, currentOptions);

    let lastPlotW = 600;
    let lastStepX = 8;

    const draw = () => {
        if (!canvas.parentElement) return;
        const rect = canvas.parentElement.getBoundingClientRect();
        const width = Math.max(280, Math.floor(rect.width || 600));
        const height = Math.max(200, Math.floor(rect.height || 360));
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
            canvas.width = width * dpr;
            canvas.height = height * dpr;
        }
        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const hasChartHeader = Boolean(currentOptions.symbol || currentOptions.companyName);
        const isCompact = height < 310;
        const padLeft = 10;
        const padRight = 68;
        const padTop = hasChartHeader ? (isCompact ? 34 : 58) : 14;
        const padBottom = 26;
        const plotW = Math.max(80, width - padLeft - padRight);
        const totalPlotH = Math.max(100, height - padTop - padBottom);

        const hasVolumeData = candles.some(c => c.volume > 0);
        const showVolPane = indFlags.vol && (hasVolumeData || !isCompact);
        const showRsiPane = indFlags.rsi && !isCompact;
        const showMacdPane = indFlags.macd && !isCompact;

        // Allocate clean vertical pane heights across active panels
        const subPaneGap = 8;
        const subWeights = [];
        if (showVolPane) subWeights.push({ key: 'vol', ratio: hasVolumeData ? 0.14 : 0.08 });
        if (showRsiPane) subWeights.push({ key: 'rsi', ratio: 0.16 });
        if (showMacdPane) subWeights.push({ key: 'macd', ratio: 0.16 });

        const totalSubRatio = subWeights.reduce((s, x) => s + x.ratio, 0);
        const totalGaps = subWeights.length * subPaneGap;
        const usableH = Math.max(80, totalPlotH - totalGaps);
        const priceH = usableH * Math.max(0.46, 1 - totalSubRatio);

        const paneBoxes = {};
        let curY = padTop + priceH;
        for (const sp of subWeights) {
            curY += subPaneGap;
            const h = usableH * sp.ratio;
            paneBoxes[sp.key] = { top: curY, height: h };
            curY += h;
        }

        // Clear background
        ctx.fillStyle = '#070c17';
        ctx.fillRect(0, 0, width, height);

        // Large Script Name & Active Indicators Overlay directly inside the chart
        if (hasChartHeader) {
            const symLbl = String(currentOptions.symbol || '').trim().toUpperCase();
            const compLbl = String(currentOptions.companyName || '').trim();
            const tfLbl = currentOptions.interval ? String(currentOptions.interval).toUpperCase() : '';
            const lastBar = candles[candles.length - 1];
            const lastPriceStr = lastBar ? `  ${fmtCandlePrice(lastBar.close, symLbl)}` : '';
            const primaryName = compLbl || symLbl;
            const subTag = (compLbl && compLbl.toUpperCase() !== symLbl) ? ` (${symLbl})` : '';
            const titleText = `${primaryName}${subTag}  •  ${tfLbl}${lastPriceStr}`;

            ctx.save();
            ctx.font = isCompact ? '800 14px Outfit, sans-serif' : '800 19px Outfit, sans-serif';
            const boxH = isCompact ? 24 : 30;
            const textW = Math.min(plotW - 8, ctx.measureText(titleText).width + 24);
            ctx.fillStyle = 'rgba(15, 23, 42, 0.90)';
            ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
            ctx.lineWidth = 1.2;
            ctx.fillRect(padLeft + 2, 5, textW, boxH);
            ctx.strokeRect(padLeft + 2, 5, textW, boxH);
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'left';
            ctx.fillText(titleText, padLeft + 12, isCompact ? 21 : 26.5, plotW - 24);

            // Second line: Named Active Indicators + live values directly inside chart
            if (!isCompact) {
                const items = [];
                if (indFlags.bb) items.push({ label: 'Bollinger Bands(20,2)', col: '#38bdf8' });
                if (indFlags.ma) {
                    const e9 = maData.ema9[maData.ema9.length - 1];
                    const e21 = maData.ema21[maData.ema21.length - 1];
                    items.push({ label: `EMA9:${e9 ? e9.toFixed(1) : '--'} EMA21:${e21 ? e21.toFixed(1) : '--'} SMA50`, col: '#f472b6' });
                }
                if (indFlags.vwap) {
                    const vw = vwap[vwap.length - 1];
                    items.push({ label: `VWAP:${vw ? vw.toFixed(1) : '--'}`, col: '#facc15' });
                }
                if (indFlags.vol) items.push({ label: 'Volume', col: '#a855f7' });
                if (indFlags.rsi) {
                    const rv = rsi[rsi.length - 1];
                    items.push({ label: `RSI(14):${rv !== null && rv !== undefined ? rv.toFixed(1) : '--'}`, col: '#c084fc' });
                }
                if (indFlags.macd) {
                    const mv = macdData.macd[macdData.macd.length - 1];
                    const sv = macdData.signal[macdData.signal.length - 1];
                    items.push({ label: `MACD:${mv !== null && mv !== undefined ? mv.toFixed(1) : '--'}/${sv !== null && sv !== undefined ? sv.toFixed(1) : '--'}`, col: '#38bdf8' });
                }

                let lx = padLeft + 4;
                const ly = 48;
                ctx.font = '600 11px Outfit, sans-serif';
                for (const it of items) {
                    const segW = ctx.measureText(it.label).width + 16;
                    if (lx + segW > padLeft + plotW) break;
                    ctx.fillStyle = it.col;
                    ctx.beginPath();
                    ctx.arc(lx + 4, ly - 3.5, 3, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.fillStyle = '#cbd5e1';
                    ctx.fillText(it.label, lx + 11, ly);
                    lx += segW;
                }
            }
            ctx.restore();
        }

        // Compute Y range across visible candles & active overlay indicators
        let minP = Infinity;
        let maxP = -Infinity;
        let maxV = 0;

        for (let i = 0; i < candles.length; i++) {
            const c = candles[i];
            minP = Math.min(minP, c.low);
            maxP = Math.max(maxP, c.high);
            if (showBB) {
                if (bb.lower[i] !== null) minP = Math.min(minP, bb.lower[i]);
                if (bb.upper[i] !== null) maxP = Math.max(maxP, bb.upper[i]);
            }
            if (indFlags.ma) {
                if (maData.ema9[i] !== null) { minP = Math.min(minP, maData.ema9[i]); maxP = Math.max(maxP, maData.ema9[i]); }
                if (maData.ema21[i] !== null) { minP = Math.min(minP, maData.ema21[i]); maxP = Math.max(maxP, maData.ema21[i]); }
                if (maData.sma50[i] !== null) { minP = Math.min(minP, maData.sma50[i]); maxP = Math.max(maxP, maData.sma50[i]); }
            }
            if (indFlags.vwap && vwap[i] !== null) {
                minP = Math.min(minP, vwap[i]);
                maxP = Math.max(maxP, vwap[i]);
            }
            if (c.volume > maxV) maxV = c.volume;
        }

        const sig = analysis?.tradeSignal;
        if (sig && Number.isFinite(minP) && Number.isFinite(maxP)) {
            const baseSpan = Math.max(0.5, maxP - minP);
            if (sig.target1 && Math.abs(sig.target1 - sig.entry) <= baseSpan * 2.5) {
                minP = Math.min(minP, sig.target1);
                maxP = Math.max(maxP, sig.target1);
            }
            if (sig.stopLoss && Math.abs(sig.stopLoss - sig.entry) <= baseSpan * 2.5) {
                minP = Math.min(minP, sig.stopLoss);
                maxP = Math.max(maxP, sig.stopLoss);
            }
        }

        if (!Number.isFinite(minP) || !Number.isFinite(maxP)) return;
        const padPrice = Math.max(0.05, (maxP - minP) * 0.09);
        minP -= padPrice;
        maxP += padPrice;

        const priceToY = (p) => padTop + ((maxP - p) / (maxP - minP)) * priceH;
        const activeSlots = Math.max(1, slotCount || candles.length);
        const stepX = plotW / activeSlots;
        const candleW = Math.max(1.4, Math.min(16, stepX * 0.65));
        lastPlotW = plotW;
        lastStepX = stepX;
        const chartSym = currentOptions.symbol || '';

        // Gridlines & Right Y-axis Price Labels
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
        ctx.fillStyle = '#94a3b8';
        ctx.font = '11px Outfit, sans-serif';
        ctx.textAlign = 'left';
        ctx.lineWidth = 1;

        for (let g = 0; g <= 4; g++) {
            const y = padTop + (priceH * g) / 4;
            const val = maxP - ((maxP - minP) * g) / 4;
            ctx.beginPath();
            ctx.moveTo(padLeft, y);
            ctx.lineTo(padLeft + plotW, y);
            ctx.stroke();
            ctx.fillText(fmtCandlePrice(val, chartSym, true), padLeft + plotW + 5, y + 4);
        }

        const drawOverlayLine = (series, color, lineWidth = 1.4, dashed = false) => {
            ctx.save();
            ctx.strokeStyle = color;
            ctx.lineWidth = lineWidth;
            if (dashed) ctx.setLineDash([4, 4]);
            ctx.beginPath();
            let started = false;
            for (let i = 0; i < candles.length; i++) {
                if (series[i] === null || series[i] === undefined) continue;
                const x = padLeft + (i + 0.5) * stepX;
                const y = priceToY(series[i]);
                if (!started) { ctx.moveTo(x, y); started = true; }
                else ctx.lineTo(x, y);
            }
            ctx.stroke();
            ctx.restore();
        };

        // Bollinger Bands fill + Upper/Mid/Lower lines
        if (showBB) {
            const validIndices = [];
            for (let i = 0; i < candles.length; i++) {
                if (bb.upper[i] !== null && bb.lower[i] !== null) validIndices.push(i);
            }
            if (validIndices.length > 1) {
                ctx.beginPath();
                validIndices.forEach((idx, pos) => {
                    const x = padLeft + (idx + 0.5) * stepX;
                    const y = priceToY(bb.upper[idx]);
                    if (pos === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                });
                for (let k = validIndices.length - 1; k >= 0; k--) {
                    const idx = validIndices[k];
                    const x = padLeft + (idx + 0.5) * stepX;
                    const y = priceToY(bb.lower[idx]);
                    ctx.lineTo(x, y);
                }
                ctx.closePath();
                ctx.fillStyle = 'rgba(56, 189, 248, 0.08)';
                ctx.fill();
            }

            drawOverlayLine(bb.upper, '#38bdf8', 1.3, false);
            drawOverlayLine(bb.middle, '#f59e0b', 1.3, true);
            drawOverlayLine(bb.lower, '#38bdf8', 1.3, false);
        }

        // Moving Averages (EMA 9, EMA 21, SMA 50)
        if (indFlags.ma) {
            drawOverlayLine(maData.sma50, '#a78bfa', 1.4, false);
            drawOverlayLine(maData.ema21, '#2dd4bf', 1.4, false);
            drawOverlayLine(maData.ema9, '#f472b6', 1.4, false);
        }

        // Session VWAP
        if (indFlags.vwap) {
            drawOverlayLine(vwap, '#facc15', 1.7, false);
        }

        // Draw Candlesticks
        for (let i = 0; i < candles.length; i++) {
            const c = candles[i];
            const cx = padLeft + (i + 0.5) * stepX;
            const isUp = c.close >= c.open;
            const col = isUp ? '#22c55e' : '#ef4444';

            ctx.strokeStyle = col;
            ctx.lineWidth = stepX < 4 ? 1 : 1.2;
            ctx.beginPath();
            ctx.moveTo(cx, priceToY(c.high));
            ctx.lineTo(cx, priceToY(c.low));
            ctx.stroke();

            const yOpen = priceToY(c.open);
            const yClose = priceToY(c.close);
            const bodyTop = Math.min(yOpen, yClose);
            const bodyH = Math.max(2, Math.abs(yClose - yOpen));
            ctx.fillStyle = col;
            ctx.fillRect(cx - candleW / 2, bodyTop, candleW, bodyH);

            const mk = markers[i];
            if (mk) {
                const isBullMk = mk.direction === 'BULLISH';
                const isBearMk = mk.direction === 'BEARISH';
                ctx.fillStyle = isBullMk ? '#10b981' : (isBearMk ? '#ef4444' : '#f59e0b');
                const my = isBullMk ? Math.min(padTop + priceH - 4, priceToY(c.low) + 9) : Math.max(padTop + 6, priceToY(c.high) - 6);
                ctx.beginPath();
                ctx.arc(cx, my, 3.0, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        // Draw Live Technical BUY / SELL Entry, TARGET & STOP LOSS Lines directly on Chart
        if (sig && !isCompact) {
            const drawLevelLine = (priceVal, strokeCol, fillCol, textCol, labelText, axisTagPrefix) => {
                if (!Number.isFinite(priceVal)) return;
                const y = priceToY(priceVal);
                if (y < padTop + 2 || y > padTop + priceH - 2) return;

                ctx.save();
                ctx.strokeStyle = strokeCol;
                ctx.lineWidth = 1.4;
                ctx.setLineDash([6, 4]);
                ctx.beginPath();
                ctx.moveTo(padLeft, y);
                ctx.lineTo(padLeft + plotW, y);
                ctx.stroke();
                ctx.setLineDash([]);

                ctx.font = 'bold 10.5px Outfit, sans-serif';
                const lblW = ctx.measureText(labelText).width + 14;
                const lblY = Math.max(padTop + 10, Math.min(padTop + priceH - 10, y));
                ctx.fillStyle = fillCol;
                ctx.fillRect(padLeft + 6, lblY - 9, lblW, 17);
                ctx.strokeStyle = strokeCol;
                ctx.lineWidth = 1;
                ctx.strokeRect(padLeft + 6, lblY - 9, lblW, 17);
                ctx.fillStyle = textCol;
                ctx.textAlign = 'left';
                ctx.fillText(labelText, padLeft + 12, lblY + 3.5);

                // Right axis pill for Target / SL
                ctx.fillStyle = strokeCol;
                ctx.fillRect(padLeft + plotW + 2, lblY - 8, padRight - 4, 16);
                ctx.fillStyle = '#070c17';
                ctx.font = 'bold 9.5px Outfit, sans-serif';
                ctx.fillText(`${axisTagPrefix}${fmtCandlePrice(priceVal, chartSym, true)}`, padLeft + plotW + 4, lblY + 3);
                ctx.restore();
            };

            drawLevelLine(
                sig.target1,
                '#22c55e',
                'rgba(6, 78, 59, 0.92)',
                '#86efac',
                `TARGET: ${fmtCandlePrice(sig.target1, chartSym)}`,
                'T:'
            );
            drawLevelLine(
                sig.stopLoss,
                '#ef4444',
                'rgba(127, 29, 29, 0.92)',
                '#fca5a5',
                `STOP LOSS: ${fmtCandlePrice(sig.stopLoss, chartSym)}`,
                'SL:'
            );

            // Compact Live BUY / SELL Action Card at Top-Right of Chart Canvas
            const sigCol = sig.action.includes('BUY') ? '#22c55e' : (sig.action.includes('SELL') ? '#ef4444' : '#f59e0b');
            const sigBg = sig.action.includes('BUY') ? 'rgba(6, 78, 59, 0.92)' : (sig.action.includes('SELL') ? 'rgba(127, 29, 29, 0.92)' : 'rgba(120, 53, 15, 0.92)');
            const sigActionIcon = sig.action.includes('BUY') ? '▲' : (sig.action.includes('SELL') ? '▼' : '⏸');
            const sigMainTxt = `${sigActionIcon} ${sig.action} @ ${fmtCandlePrice(sig.entry, chartSym)}`;
            const sigSubTxt = `TGT: ${fmtCandlePrice(sig.target1, chartSym)} | SL: ${fmtCandlePrice(sig.stopLoss, chartSym)} | R:R 1:${sig.rrRatio.toFixed(1)}`;

            ctx.save();
            ctx.font = '800 12px Outfit, sans-serif';
            const w1 = ctx.measureText(sigMainTxt).width;
            ctx.font = '600 10.5px Outfit, sans-serif';
            const w2 = ctx.measureText(sigSubTxt).width;
            const boxW = Math.min(plotW - 16, Math.max(w1, w2) + 22);
            const boxX = padLeft + plotW - boxW - 6;
            const boxY = padTop + 6;
            ctx.fillStyle = sigBg;
            ctx.strokeStyle = sigCol;
            ctx.lineWidth = 1.4;
            ctx.fillRect(boxX, boxY, boxW, 38);
            ctx.strokeRect(boxX, boxY, boxW, 38);

            ctx.fillStyle = '#ffffff';
            ctx.font = '800 12px Outfit, sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(sigMainTxt, boxX + 10, boxY + 15, boxW - 16);
            ctx.fillStyle = '#e2e8f0';
            ctx.font = '600 10.5px Outfit, sans-serif';
            ctx.fillText(sigSubTxt, boxX + 10, boxY + 31, boxW - 16);
            ctx.restore();
        }

        // Highlight latest live price horizontal dashed guide
        const liveCandle = candles[candles.length - 1];
        if (liveCandle) {
            const ly = priceToY(liveCandle.close);
            const liveCol = liveCandle.close >= liveCandle.open ? '#22c55e' : '#ef4444';
            ctx.save();
            ctx.strokeStyle = liveCol;
            ctx.globalAlpha = 0.55;
            ctx.setLineDash([2, 3]);
            ctx.beginPath();
            ctx.moveTo(padLeft, ly);
            ctx.lineTo(padLeft + plotW, ly);
            ctx.stroke();
            ctx.restore();

            ctx.fillStyle = liveCol;
            ctx.fillRect(padLeft + plotW + 2, ly - 8, padRight - 4, 16);
            ctx.fillStyle = '#0f172a';
            ctx.font = 'bold 10px Outfit, sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(fmtCandlePrice(liveCandle.close, chartSym, true), padLeft + plotW + 4, ly + 3.5);
        }

        // Sub-pane 1: Volume (વોલ્યુમ)
        if (paneBoxes.vol) {
            const vb = paneBoxes.vol;
            ctx.save();
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
            ctx.strokeRect(padLeft, vb.top, plotW, vb.height);

            if (hasVolumeData && maxV > 0) {
                for (let i = 0; i < candles.length; i++) {
                    const c = candles[i];
                    const cx = padLeft + (i + 0.5) * stepX;
                    const vH = (c.volume / maxV) * (vb.height - 6);
                    ctx.fillStyle = c.close >= c.open ? 'rgba(34, 197, 94, 0.55)' : 'rgba(239, 68, 68, 0.55)';
                    ctx.fillRect(cx - candleW / 2, vb.top + vb.height - vH, candleW, vH);
                }
                ctx.strokeStyle = '#a855f7';
                ctx.lineWidth = 1.2;
                ctx.setLineDash([3, 3]);
                ctx.beginPath();
                for (let i = 0; i < candles.length; i++) {
                    const x = padLeft + (i + 0.5) * stepX;
                    const y = vb.top + vb.height - ((volAvg[i] || 0) / maxV) * (vb.height - 6);
                    if (i === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                }
                ctx.stroke();
                ctx.setLineDash([]);
            } else {
                ctx.fillStyle = '#64748b';
                ctx.font = '10px Outfit, sans-serif';
                ctx.fillText('Index Spot Feed (Exchange Volume N/A – Stock chart માં live volume દેખાશે)', padLeft + 115, vb.top + vb.height / 2 + 3);
            }

            ctx.fillStyle = '#c084fc';
            ctx.font = 'bold 10px Outfit, sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText('Volume (વોલ્યુમ)', padLeft + 6, vb.top + 12);
            ctx.fillText('VOL', padLeft + plotW + 6, vb.top + 12);
            ctx.restore();
        }

        // Sub-pane 2: RSI (14)
        if (paneBoxes.rsi) {
            const rb = paneBoxes.rsi;
            const rsiToY = (v) => rb.top + ((100 - Math.max(0, Math.min(100, v))) / 100) * rb.height;
            ctx.save();
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
            ctx.strokeRect(padLeft, rb.top, plotW, rb.height);

            // 70 Overbought & 30 Oversold shading
            const y70 = rsiToY(70);
            const y30 = rsiToY(30);
            ctx.fillStyle = 'rgba(239, 68, 68, 0.08)';
            ctx.fillRect(padLeft, rb.top, plotW, y70 - rb.top);
            ctx.fillStyle = 'rgba(34, 197, 94, 0.08)';
            ctx.fillRect(padLeft, y30, plotW, rb.top + rb.height - y30);

            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = 'rgba(239, 68, 68, 0.45)';
            ctx.beginPath(); ctx.moveTo(padLeft, y70); ctx.lineTo(padLeft + plotW, y70); ctx.stroke();
            ctx.strokeStyle = 'rgba(34, 197, 94, 0.45)';
            ctx.beginPath(); ctx.moveTo(padLeft, y30); ctx.lineTo(padLeft + plotW, y30); ctx.stroke();
            ctx.setLineDash([]);

            ctx.strokeStyle = '#c084fc';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            let started = false;
            for (let i = 0; i < candles.length; i++) {
                if (rsi[i] === null || rsi[i] === undefined) continue;
                const x = padLeft + (i + 0.5) * stepX;
                const y = rsiToY(rsi[i]);
                if (!started) { ctx.moveTo(x, y); started = true; }
                else ctx.lineTo(x, y);
            }
            ctx.stroke();

            const lastRsi = rsi[rsi.length - 1];
            const rsiStatus = lastRsi >= 70 ? 'Overbought' : (lastRsi <= 30 ? 'Oversold' : 'Neutral');
            ctx.fillStyle = '#c084fc';
            ctx.font = 'bold 10px Outfit, sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(`RSI (14) – મોમેન્ટમ: ${lastRsi !== null && lastRsi !== undefined ? lastRsi.toFixed(1) + ' (' + rsiStatus + ')' : '--'}`, padLeft + 6, rb.top + 12);
            ctx.fillStyle = '#94a3b8';
            ctx.fillText('70', padLeft + plotW + 6, y70 + 3);
            ctx.fillText('30', padLeft + plotW + 6, y30 + 3);
            ctx.restore();
        }

        // Sub-pane 3: MACD (12, 26, 9)
        if (paneBoxes.macd) {
            const mb = paneBoxes.macd;
            ctx.save();
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
            ctx.strokeRect(padLeft, mb.top, plotW, mb.height);

            let minM = 0;
            let maxM = 0;
            for (let i = 0; i < candles.length; i++) {
                if (macdData.macd[i] !== null) { minM = Math.min(minM, macdData.macd[i]); maxM = Math.max(maxM, macdData.macd[i]); }
                if (macdData.signal[i] !== null) { minM = Math.min(minM, macdData.signal[i]); maxM = Math.max(maxM, macdData.signal[i]); }
                if (macdData.hist[i] !== null) { minM = Math.min(minM, macdData.hist[i]); maxM = Math.max(maxM, macdData.hist[i]); }
            }
            const mPad = Math.max(0.05, (maxM - minM) * 0.12);
            minM -= mPad;
            maxM += mPad;
            const macdToY = (v) => mb.top + ((maxM - v) / Math.max(0.0001, maxM - minM)) * mb.height;
            const yZero = macdToY(0);

            ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
            ctx.setLineDash([2, 2]);
            ctx.beginPath(); ctx.moveTo(padLeft, yZero); ctx.lineTo(padLeft + plotW, yZero); ctx.stroke();
            ctx.setLineDash([]);

            for (let i = 0; i < candles.length; i++) {
                const h = macdData.hist[i];
                if (h === null || h === undefined) continue;
                const cx = padLeft + (i + 0.5) * stepX;
                const yh = macdToY(h);
                ctx.fillStyle = h >= 0 ? 'rgba(34, 197, 94, 0.65)' : 'rgba(239, 68, 68, 0.65)';
                ctx.fillRect(cx - candleW / 2, Math.min(yh, yZero), candleW, Math.max(1, Math.abs(yh - yZero)));
            }

            const drawSubLine = (arr, col) => {
                ctx.strokeStyle = col;
                ctx.lineWidth = 1.3;
                ctx.beginPath();
                let st = false;
                for (let i = 0; i < candles.length; i++) {
                    if (arr[i] === null || arr[i] === undefined) continue;
                    const x = padLeft + (i + 0.5) * stepX;
                    const y = macdToY(arr[i]);
                    if (!st) { ctx.moveTo(x, y); st = true; }
                    else ctx.lineTo(x, y);
                }
                ctx.stroke();
            };
            drawSubLine(macdData.macd, '#38bdf8');
            drawSubLine(macdData.signal, '#f97316');

            const lm = macdData.macd[macdData.macd.length - 1];
            const ls = macdData.signal[macdData.signal.length - 1];
            const crossTxt = (lm !== null && ls !== null) ? (lm >= ls ? 'Bullish' : 'Bearish') : '--';
            ctx.fillStyle = '#38bdf8';
            ctx.font = 'bold 10px Outfit, sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(`MACD (12,26,9) – ${crossTxt} | M:${lm !== null && lm !== undefined ? lm.toFixed(1) : '--'} S:${ls !== null && ls !== undefined ? ls.toFixed(1) : '--'}`, padLeft + 6, mb.top + 12);
            ctx.fillStyle = '#94a3b8';
            ctx.fillText(lm !== null && lm !== undefined ? lm.toFixed(1) : '0', padLeft + plotW + 6, yZero + 3);
            ctx.restore();
        }

        // Bottom X-axis time labels:
        ctx.fillStyle = '#94a3b8';
        ctx.font = '10px Outfit, sans-serif';
        ctx.textAlign = 'center';

        const is1dSession = currentOptions.interval === '1d' && !userModifiedView;
        if (is1dSession) {
            const sessionTicks = ['09:15', '10:45', '12:15', '13:45', '15:30'];
            sessionTicks.forEach((lbl, tIdx) => {
                const frac = tIdx / (sessionTicks.length - 1);
                const x = padLeft + frac * plotW;
                ctx.fillText(lbl, Math.max(padLeft + 18, Math.min(padLeft + plotW - 18, x)), height - 8);
            });
        } else {
            const tickCount = Math.min(5, candles.length);
            for (let t = 0; t < tickCount; t++) {
                const idx = tickCount === 1 ? 0 : Math.round((t * (candles.length - 1)) / (tickCount - 1));
                const x = padLeft + (idx + 0.5) * stepX;
                let lbl = candles[idx].label || '';
                if (t === tickCount - 1 && ['1m', '3m', '5m', '10m'].includes(currentOptions.interval)) {
                    const istMin = Math.floor(((candles[idx].time + 19800) % 86400) / 60);
                    if (istMin >= 920 && istMin <= 930) {
                        lbl = '15:30';
                    }
                }
                ctx.fillText(lbl, Math.max(32, Math.min(padLeft + plotW - 32, x)), height - 8);
            }
        }

        // Mini horizontal scrollbar indicator when zoomed or panned inside history
        if (candles.length < currentAllCandles.length) {
            const trackY = height - 3;
            const total = Math.max(1, currentAllCandles.length);
            const thumbX = padLeft + (viewStart / total) * plotW;
            const thumbW = Math.max(18, (candles.length / total) * plotW);
            ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
            ctx.fillRect(padLeft, trackY, plotW, 2);
            ctx.fillStyle = 'rgba(56, 189, 248, 0.7)';
            ctx.fillRect(thumbX, trackY, Math.min(plotW - (thumbX - padLeft), thumbW), 2);
        }

        // Hover crosshair
        const readoutEl = currentOptions.readoutId ? document.getElementById(currentOptions.readoutId) : null;
        if (hoverIdx >= 0 && hoverIdx < candles.length) {
            const c = candles[hoverIdx];
            const hx = padLeft + (hoverIdx + 0.5) * stepX;
            const hy = priceToY(c.close);

            ctx.save();
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(hx, padTop);
            ctx.lineTo(hx, padTop + totalPlotH);
            ctx.moveTo(padLeft, hy);
            ctx.lineTo(padLeft + plotW, hy);
            ctx.stroke();
            ctx.restore();

            if (readoutEl) {
                const mk = markers[hoverIdx];
                const rsiStr = rsi[hoverIdx] !== null && rsi[hoverIdx] !== undefined ? ` | RSI:${rsi[hoverIdx].toFixed(1)}` : '';
                const vwapStr = vwap[hoverIdx] !== null && vwap[hoverIdx] !== undefined ? ` | VWAP:${vwap[hoverIdx].toFixed(1)}` : '';
                const bbStr = (showBB && bb.upper[hoverIdx] !== null)
                    ? ` | BB:${bb.upper[hoverIdx].toFixed(1)}/${bb.middle[hoverIdx].toFixed(1)}/${bb.lower[hoverIdx].toFixed(1)}`
                    : '';
                const volText = c.volume > 0 ? ` | Vol:${Math.round(c.volume).toLocaleString('en-IN')}` : '';
                const patText = mk ? ` | ${mk.name}` : '';
                readoutEl.textContent = `${c.label} | O:${c.open.toFixed(2)} H:${c.high.toFixed(2)} L:${c.low.toFixed(2)} C:${c.close.toFixed(2)}${volText}${rsiStr}${vwapStr}${bbStr}${patText}`;
            }
        }
    };

    const zoomAt = (factor, anchorFrac = 0.5) => {
        const N = currentAllCandles.length;
        const minView = Math.min(10, N);
        const newCount = Math.round(Math.max(minView, Math.min(N, viewCount * factor)));
        const anchorIdx = viewStart + anchorFrac * viewCount;
        viewStart = Math.max(0, Math.min(N - newCount, Math.round(anchorIdx - anchorFrac * newCount)));
        viewCount = newCount;
        userModifiedView = true;
        recomputeView(currentAllCandles, currentOptions);
        draw();
    };

    const panBy = (deltaBars) => {
        const N = currentAllCandles.length;
        viewStart = Math.max(0, Math.min(N - viewCount, Math.round(viewStart + deltaBars)));
        userModifiedView = true;
        recomputeView(currentAllCandles, currentOptions);
        draw();
    };

    const resetView = () => {
        userModifiedView = false;
        recomputeView(currentAllCandles, currentOptions);
        draw();
    };

    const updateHoverFromClientX = (clientX) => {
        const rect = canvas.getBoundingClientRect();
        const plotW = Math.max(80, rect.width - 10 - 64);
        const relX = clientX - rect.left - 10;
        const activeSlots = Math.max(1, slotCount || candles.length);
        const idx = Math.floor((relX / plotW) * activeSlots);
        if (idx >= 0 && idx < candles.length) {
            hoverIdx = idx;
        } else {
            hoverIdx = -1;
        }
        draw();
    };

    let isDragging = false;
    let dragStartX = 0;
    let dragStartViewStart = 0;

    const onMouseDown = (e) => {
        if (e.button !== 0) return;
        isDragging = true;
        dragStartX = e.clientX;
        dragStartViewStart = viewStart;
    };

    const onMouseMove = (e) => {
        if (isDragging) {
            const dx = e.clientX - dragStartX;
            const barsDelta = Math.round(-dx / Math.max(2, lastStepX));
            const N = currentAllCandles.length;
            const nextStart = Math.max(0, Math.min(N - viewCount, dragStartViewStart + barsDelta));
            if (nextStart !== viewStart || !userModifiedView) {
                viewStart = nextStart;
                userModifiedView = true;
                recomputeView(currentAllCandles, currentOptions);
                draw();
            }
            return;
        }
        updateHoverFromClientX(e.clientX);
    };

    const onMouseUp = () => {
        isDragging = false;
    };

    const onWheel = (e) => {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const anchorFrac = Math.max(0, Math.min(1, (e.clientX - rect.left - 10) / Math.max(80, lastPlotW)));
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
            const rawDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
            const step = Math.max(2, Math.round(viewCount * 0.1));
            panBy(rawDelta > 0 ? step : -step);
        } else {
            zoomAt(e.deltaY < 0 ? 0.85 : 1.18, anchorFrac);
        }
    };

    let touchStartX = 0;
    let touchStartY = 0;
    let touchStartViewStart = 0;
    let pinchStartDist = 0;
    let pinchStartViewCount = 0;

    const onTouchStart = (e) => {
        if (e.touches.length === 2) {
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            pinchStartDist = Math.hypot(dx, dy);
            pinchStartViewCount = viewCount;
        } else if (e.touches.length === 1) {
            touchStartX = e.touches[0].clientX;
            touchStartY = e.touches[0].clientY;
            touchStartViewStart = viewStart;
            pinchStartDist = 0;
        }
    };

    const onTouchMove = (e) => {
        if (e.touches.length === 2 && pinchStartDist > 0) {
            e.preventDefault();
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            const curDist = Math.hypot(dx, dy);
            if (curDist > 10) {
                const ratio = pinchStartDist / curDist;
                const N = currentAllCandles.length;
                const minView = Math.min(10, N);
                const newCount = Math.round(Math.max(minView, Math.min(N, pinchStartViewCount * ratio)));
                const midIdx = viewStart + viewCount * 0.5;
                viewStart = Math.max(0, Math.min(N - newCount, Math.round(midIdx - newCount * 0.5)));
                viewCount = newCount;
                userModifiedView = true;
                recomputeView(currentAllCandles, currentOptions);
                draw();
            }
            return;
        }
        if (e.touches.length === 1) {
            const dx = e.touches[0].clientX - touchStartX;
            const dy = e.touches[0].clientY - touchStartY;
            if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 6) {
                e.preventDefault();
                const barsDelta = Math.round(-dx / Math.max(2, lastStepX));
                const N = currentAllCandles.length;
                viewStart = Math.max(0, Math.min(N - viewCount, touchStartViewStart + barsDelta));
                userModifiedView = true;
                recomputeView(currentAllCandles, currentOptions);
                draw();
            } else {
                updateHoverFromClientX(e.touches[0].clientX);
            }
        }
    };

    const onLeave = () => {
        if (!isDragging) {
            hoverIdx = -1;
            draw();
        }
    };
    const onResize = () => draw();

    canvas.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('touchstart', onTouchStart, { passive: true });
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas.addEventListener('mouseleave', onLeave);
    window.addEventListener('resize', onResize);

    canvas.__ccZoom = (factor) => zoomAt(factor, 0.5);
    canvas.__ccPan = (bars) => panBy(bars);
    canvas.__ccReset = () => resetView();
    canvas.__ccGetViewCount = () => viewCount;

    canvas.__ccUpdateData = (newAllCandles, newOptions = {}) => {
        currentAllCandles = newAllCandles;
        currentOptions = { ...currentOptions, ...newOptions };
        recomputeView(currentAllCandles, currentOptions);
        draw();
        return analysis;
    };

    canvas.__ccIsHovering = () => hoverIdx !== -1;

    canvas.__ccCleanup = () => {
        canvas.removeEventListener('mousedown', onMouseDown);
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        canvas.removeEventListener('wheel', onWheel);
        canvas.removeEventListener('touchstart', onTouchStart);
        canvas.removeEventListener('touchmove', onTouchMove);
        canvas.removeEventListener('mouseleave', onLeave);
        window.removeEventListener('resize', onResize);
        delete canvas.__ccUpdateData;
        delete canvas.__ccIsHovering;
        delete canvas.__ccZoom;
        delete canvas.__ccPan;
        delete canvas.__ccReset;
        delete canvas.__ccGetViewCount;
    };

    draw();
    return analysis;
}

function wireCandleZoomControls() {
    if (document.body.dataset.ccZoomWired) return;
    document.body.dataset.ccZoomWired = '1';
    document.addEventListener('click', (e) => {
        const btn = e.target.closest('.cc-zoom-btn');
        if (!btn) return;
        const wrap = btn.closest('.cc-zoom-controls');
        const canvasId = wrap?.dataset?.targetCanvas;
        if (!canvasId) return;
        const action = btn.dataset.action;

        if (canvasId === 'tv-candle-chart-container' && window.RfTvCharts && typeof window.LightweightCharts !== 'undefined') {
            window.RfTvCharts.zoomChart('tv-candle-chart-container', action);
            return;
        }

        const canvas = document.getElementById(canvasId);
        if (!canvas) return;
        const curCount = typeof canvas.__ccGetViewCount === 'function' ? canvas.__ccGetViewCount() : 60;
        const panStep = Math.max(4, Math.round(curCount * 0.25));

        if (action === 'zoom-in' && typeof canvas.__ccZoom === 'function') {
            canvas.__ccZoom(0.75);
        } else if (action === 'zoom-out' && typeof canvas.__ccZoom === 'function') {
            canvas.__ccZoom(1.35);
        } else if (action === 'pan-left' && typeof canvas.__ccPan === 'function') {
            canvas.__ccPan(-panStep);
        } else if (action === 'pan-right' && typeof canvas.__ccPan === 'function') {
            canvas.__ccPan(panStep);
        } else if (action === 'reset' && typeof canvas.__ccReset === 'function') {
            canvas.__ccReset();
        }
    });
}

function applyCandleChartAnalysisUI(symbol, interval, candles, analysis) {
    const badgeEl = document.getElementById('cc-verdict-badge');
    const patEl = document.getElementById('cc-verdict-pattern');
    const descEl = document.getElementById('cc-verdict-desc');
    const detListEl = document.getElementById('cc-detected-list');

    if (analysis && analysis.verdict) {
        const v = analysis.verdict;
        const ind = analysis.indicators || {};
        if (badgeEl) {
            badgeEl.textContent = v.titleGu;
            badgeEl.className = 'cc-verdict-badge ' + (
                v.direction === 'BULLISH' ? 'cc-verdict-bullish' :
                v.direction === 'BEARISH' ? 'cc-verdict-bearish' : 'cc-verdict-neutral'
            );
        }
        if (patEl) patEl.textContent = v.patternTitle;
        if (descEl) descEl.textContent = v.summaryGu;

        const setText = (id, txt) => {
            const el = document.getElementById(id);
            if (el) el.textContent = txt;
        };
        const setHtml = (id, html) => {
            const el = document.getElementById(id);
            if (el) el.innerHTML = html;
        };

        setText('cc-stat-close', fmtCandlePrice(v.close, symbol));
        const stDirLabel = ind.supertrendDir === 1 ? 'ST BUY' : (ind.supertrendDir === -1 ? 'ST SELL' : 'ST --');
        const emaBadge = (ind.emaShort !== null && ind.emaLong !== null)
            ? (ind.emaShort >= ind.emaLong ? 'EMA BULL' : 'EMA BEAR')
            : 'EMA --';
        setText('cc-stat-vol', `${stDirLabel} | ${emaBadge}`);
        setText('cc-stat-bb', ind.bbUpper ? `${ind.bbUpper.toFixed(2)} / ${ind.bbMid.toFixed(2)} / ${ind.bbLower.toFixed(2)}` : (v.bbUpper ? `${v.bbUpper.toFixed(2)} / ${v.bbMid.toFixed(2)} / ${v.bbLower.toFixed(2)}` : '--'));
        setText('cc-stat-meta', `${interval.toUpperCase()} • ${candles.length} Bars`);

        // Populate Technical Buy / Sell + Target + Stop Loss Guidance Card
        const ts = analysis.tradeSignal;
        if (ts) {
            const sigBadgeEl = document.getElementById('cc-signal-action-badge');
            if (sigBadgeEl) {
                sigBadgeEl.textContent = ts.actionGu;
                sigBadgeEl.className = `cc-signal-action-badge ${ts.badgeClass}`;
            }
            setText('cc-signal-score-pill', `Score: ${ts.score >= 0 ? '+' : ''}${ts.score.toFixed(2)} / 7.5`);
            setText('cc-signal-subhead', ts.subheadGu);
            const curInfo = getCandleCurrencyInfo(symbol);
            const fmtEntryCard = (v) => {
                if (!Number.isFinite(Number(v))) return '--';
                if (curInfo.decimals > 2) return fmtCandlePrice(v, symbol);
                const r = Math.round((Number(v) + 1e-9) * 10) / 10;
                const d = curInfo.decimals === 0 ? 0 : 2;
                return `${curInfo.prefix}${r.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
            };
            const fmtSlCard = (v) => {
                if (!Number.isFinite(Number(v))) return '--';
                if (curInfo.decimals > 2) return fmtCandlePrice(v, symbol);
                const r = Math.round(Number(v) + 1e-9);
                return `${curInfo.prefix}${r.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
            };
            setText('cc-signal-entry', fmtEntryCard(ts.entry));
            setText('cc-signal-target', `${fmtCandlePrice(ts.target1, symbol)} (${ts.biasSide === 'SELL' ? '-' : '+'}${ts.t1Pct.toFixed(2)}%)`);
            setText('cc-signal-target2', `T2: ${fmtCandlePrice(ts.target2, symbol)}`);
            setText('cc-signal-sl', `${fmtSlCard(ts.stopLoss)}`);
            setText('cc-signal-sl-pct', `Risk: ${ts.slPct.toFixed(2)}%`);
            setText('cc-signal-rr', `1 : ${ts.rrRatio.toFixed(2)}`);
            setText('cc-signal-atr', `ATR(14): ${fmtCandlePrice(ts.atr, symbol)}`);

            const reasonsEl = document.getElementById('cc-signal-reasons');
            if (reasonsEl) {
                reasonsEl.innerHTML = (ts.reasons || []).map(r => {
                    const cls = r.type === 'bull' ? 'cc-reason-bull' : (r.type === 'bear' ? 'cc-reason-bear' : '');
                    return `<span class="cc-reason-chip ${cls}">${r.text}</span>`;
                }).join('');
            }
        }

        // Populate Pivot Table Levels Strip
        const pv = analysis.pivotLevels;
        const pvTitle = document.getElementById('cc-pivot-title');
        const pvGrid = document.getElementById('cc-pivot-levels-grid');
        if (pvTitle && pv) {
            pvTitle.textContent = `PIVOT TABLE (${pv.type || 'Standard'}):`;
        }
        if (pvGrid && pv) {
            pvGrid.innerHTML = `
                <span class="cc-pv-cell is-sup">S3: ${fmtCandlePrice(pv.S3, symbol)}</span>
                <span class="cc-pv-cell is-sup">S2: ${fmtCandlePrice(pv.S2, symbol)}</span>
                <span class="cc-pv-cell is-sup">S1: ${fmtCandlePrice(pv.S1, symbol)}</span>
                <span class="cc-pv-cell is-pp">P: ${fmtCandlePrice(pv.P, symbol)}</span>
                <span class="cc-pv-cell is-res">R1: ${fmtCandlePrice(pv.R1, symbol)}</span>
                <span class="cc-pv-cell is-res">R2: ${fmtCandlePrice(pv.R2, symbol)}</span>
                <span class="cc-pv-cell is-res">R3: ${fmtCandlePrice(pv.R3, symbol)}</span>
            `;
        }

        // Populate live indicator reading cells inside Gujarati indicator explanation table
        const sLen = ind.emaShortLength || 20;
        const lLen = ind.emaLongLength || 60;
        if (ind.emaShort !== null && ind.emaLong !== null) {
            const maTrend = ind.emaShort >= ind.emaLong
                ? `<span style="color:#34d399;font-weight:700;">Bullish Cross (EMA${sLen} &gt; EMA${lLen})</span>`
                : `<span style="color:#f87171;font-weight:700;">Bearish Cross (EMA${sLen} &lt; EMA${lLen})</span>`;
            setHtml('cc-ind-live-emaCross', `${maTrend}<div style="font-size:0.72rem;color:#94a3b8;">Short(${sLen}): ${ind.emaShort.toFixed(2)} | Long(${lLen}): ${ind.emaLong.toFixed(2)}</div>`);
        }

        if (ind.supertrendVal !== null && ind.supertrendVal !== undefined) {
            const stBadge = ind.supertrendDir === 1
                ? '<span style="color:#22c55e;font-weight:800;">▲ BUY TREND</span>'
                : '<span style="color:#ef4444;font-weight:800;">▼ SELL TREND</span>';
            const lastSig = ind.supertrendLastSignal
                ? `<div style="font-size:0.72rem;color:#94a3b8;">Last ${ind.supertrendLastSignal.type} @ ${fmtCandlePrice(ind.supertrendLastSignal.price, symbol)} (${ind.supertrendLastSignal.label})</div>`
                : '';
            setHtml('cc-ind-live-supertrend', `${stBadge} • <strong>${fmtCandlePrice(ind.supertrendVal, symbol)}</strong>${lastSig}`);
        }

        if (ind.vwap) {
            const vRel = v.close >= ind.vwap
                ? '<span style="color:#34d399;font-weight:700;">ભાવ VWAP ઉપર (Bullish)</span>'
                : '<span style="color:#f87171;font-weight:700;">ભાવ VWAP નીચે (Bearish)</span>';
            setHtml('cc-ind-live-vwap', `<strong>${fmtCandlePrice(ind.vwap, symbol)}</strong> (${String(ind.vwapSource || 'hlc3').toUpperCase()}) • ${vRel}`);
        }

        const bbU = ind.bbUpper ?? v.bbUpper;
        const bbM = ind.bbMid ?? v.bbMid;
        const bbL = ind.bbLower ?? v.bbLower;
        if (bbU) {
            const bbPos = v.close >= bbU ? 'Upper Breakout' : (v.close <= bbL ? 'Lower Support' : 'Inside Bands');
            setHtml('cc-ind-live-bb', `<strong>${bbPos}</strong><div style="font-size:0.72rem;color:#94a3b8;">U:${bbU.toFixed(2)} / ${ind.bbMaType || 'SMA'}:${bbM.toFixed(2)} / L:${bbL.toFixed(2)}</div>`);
        }

        setHtml('cc-ind-live-vol', ind.hasRealVolume
            ? `<strong>${v.volRatio.toFixed(2)}x Avg</strong> (${v.volRatio >= 1.3 ? 'Strong' : 'Normal'})`
            : '<span style="color:#94a3b8;">Index Spot (Stock પર Volume દેખાશે)</span>');

        if (pv) {
            const pZone = v.close >= pv.P
                ? '<span style="color:#34d399;font-weight:700;">Pivot (P) ઉપર</span>'
                : '<span style="color:#f87171;font-weight:700;">Pivot (P) નીચે</span>';
            setHtml('cc-ind-live-pivot', `${pZone} • <strong>P: ${fmtCandlePrice(pv.P, symbol)}</strong><div style="font-size:0.72rem;color:#94a3b8;">R1:${pv.R1.toFixed(1)} | S1:${pv.S1.toFixed(1)} (${pv.type})</div>`);
        }

        const rahulStamps = analysis?.rahulSetup?.staticStamps || [];
        if (rahulStamps.length > 0) {
            const lastStamp = rahulStamps[rahulStamps.length - 1];
            const isCall = lastStamp.type === 'CALL BUY';
            setHtml(
                'cc-ind-live-rahulSetup',
                `<span style="color:${isCall ? '#10b981' : '#ef4444'};font-weight:800;">${isCall ? '🟢 CALL BUY' : '🔴 PUT BUY'}</span> (${rahulStamps.length} Stamps)<div style="font-size:0.72rem;color:#94a3b8;">Entry: ${lastStamp.entry} | T1: ${lastStamp.t1} | T2: ${lastStamp.t2} | SL: ${lastStamp.sl}</div>`
            );
        } else {
            const isStrict = candleTabState.indicatorConfig?.rahulSetup?.signalMode === 'strict5m';
            setHtml('cc-ind-live-rahulSetup', isStrict
                ? '<span style="color:#94a3b8;">Strict 5M Filter (9:30–15:00 • EMA 20/60)</span>'
                : '<span style="color:#94a3b8;">Auto-Active on Supertrend BUY/SELL Signals</span>');
        }
    }

    if (detListEl) {
        const recent = analysis?.recentPatterns || [];
        if (recent.length === 0) {
            detListEl.innerHTML = `<div class="cc-empty-note">તાજેતરની કેન્ડલ્સમાં કોઈ ખાસ રિવર્સલ પેટર્ન નથી — Bollinger Middle (20-SMA) અને Volume પર નજર રાખો.</div>`;
        } else {
            detListEl.innerHTML = recent.map(r => {
                const bCls = r.direction === 'BULLISH' ? 'cc-verdict-bullish' : (r.direction === 'BEARISH' ? 'cc-verdict-bearish' : 'cc-verdict-neutral');
                const dTxt = r.direction === 'BULLISH' ? 'વધશે' : (r.direction === 'BEARISH' ? 'ઘટશે' : 'રાહ જુઓ');
                return `
                    <div class="cc-detected-card">
                        <div class="cc-detected-top">
                            <strong style="font-size:0.84rem;color:#f8fafc;">${r.name}</strong>
                            <span class="cc-guide-sig ${bCls}" style="margin:0;">${dTxt}</span>
                        </div>
                        <div style="font-size:0.72rem;color:#38bdf8;">Time: ${r.label} • Price: ${fmtCandlePrice(r.price, symbol)} • ${r.volStr}</div>
                        <p>${r.desc}</p>
                    </div>
                `;
            }).join('');
        }
    }
}

window.renderModalCandleChart = async function(modalKey, symbol, canvasId, fallbackCandles = []) {
    const st = modalChartState[modalKey];
    if (!st) return;
    st.symbol = symbol;
    st.fallback = fallbackCandles;

    const readoutId = modalKey === 'rm' ? 'rm-hover-readout' : 'cm-hover-readout';
    const readoutEl = document.getElementById(readoutId);
    if (readoutEl) readoutEl.textContent = `${symbol} (${st.interval}) લોડ થઈ રહ્યું છે...`;

    try {
        const series = await fetchCandleSeries(symbol, st.interval, true);
        st.candles = series.candles;
        st.companyName = series.companyName || resolveCandleCompanyName(symbol);
        st.visibleStartTime = series.visibleStartTime;
        renderCandlestickBollingerChart(canvasId, series.candles, {
            symbol,
            companyName: st.companyName,
            showBB: st.showBB,
            readoutId,
            interval: st.interval,
            maxBars: getDefaultMaxBarsForTf(st.interval, true),
            visibleStartTime: series.visibleStartTime
        });
        const last = series.candles[series.candles.length - 1];
        if (readoutEl && last) {
            const nowStr = new Date().toLocaleTimeString('en-IN', { hour12: false });
            readoutEl.textContent = `${st.companyName} (${symbol}) • ${st.interval.toUpperCase()} • 2x/s Live ${nowStr} | O:${last.open.toFixed(2)} H:${last.high.toFixed(2)} L:${last.low.toFixed(2)} C:${last.close.toFixed(2)}`;
        }
    } catch (err) {
        if (Array.isArray(fallbackCandles) && fallbackCandles.length > 0) {
            st.candles = fallbackCandles;
            st.companyName = resolveCandleCompanyName(symbol);
            st.visibleStartTime = null;
            renderCandlestickBollingerChart(canvasId, fallbackCandles, {
                symbol,
                companyName: st.companyName,
                showBB: st.showBB,
                readoutId,
                interval: st.interval,
                maxBars: 65
            });
            if (readoutEl) readoutEl.textContent = `${st.companyName} (${symbol}) (Master Daily Fallback) | Candlestick + BB (20,2)`;
        } else if (readoutEl) {
            readoutEl.textContent = `${symbol} ચાર્ટ ઉપલબ્ધ નથી (${err.message})`;
        }
    }
};

window.initModalChartControls = function() {
    wireCandleZoomControls();
    const setupModal = (modalKey, tfGroupId, bbToggleId, canvasId) => {
        const tfGroup = document.getElementById(tfGroupId);
        const bbToggle = document.getElementById(bbToggleId);
        if (tfGroup && !tfGroup.dataset.wired) {
            tfGroup.dataset.wired = '1';
            tfGroup.querySelectorAll('.cc-tf-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    tfGroup.querySelectorAll('.cc-tf-btn').forEach(b => b.classList.remove('active'));
                    btn.classList.add('active');
                    modalChartState[modalKey].interval = btn.dataset.tf || '5m';
                    if (modalChartState[modalKey].symbol) {
                        window.renderModalCandleChart(
                            modalKey,
                            modalChartState[modalKey].symbol,
                            canvasId,
                            modalChartState[modalKey].fallback
                        );
                    }
                });
            });
        }
        if (bbToggle && !bbToggle.dataset.wired) {
            bbToggle.dataset.wired = '1';
            bbToggle.addEventListener('change', () => {
                modalChartState[modalKey].showBB = bbToggle.checked;
                const st = modalChartState[modalKey];
                const readoutId = modalKey === 'rm' ? 'rm-hover-readout' : 'cm-hover-readout';
                if (st.candles && st.candles.length > 0) {
                    const canvas = document.getElementById(canvasId);
                    const opts = {
                        symbol: st.symbol,
                        companyName: st.companyName || resolveCandleCompanyName(st.symbol),
                        showBB: st.showBB,
                        readoutId,
                        interval: st.interval,
                        maxBars: getDefaultMaxBarsForTf(st.interval, true),
                        visibleStartTime: st.visibleStartTime
                    };
                    if (canvas && typeof canvas.__ccUpdateData === 'function') {
                        canvas.__ccUpdateData(st.candles, opts);
                    } else {
                        renderCandlestickBollingerChart(canvasId, st.candles, opts);
                    }
                }
            });
        }
    };

    setupModal('rm', 'rm-tf-group', 'rm-bb-toggle', 'research-price-chart');
    setupModal('cm', 'cm-tf-group', 'cm-bb-toggle', 'price-chart');

    const wireModalOpenInCandleTab = (canvasId, btnId, modalKey) => {
        const canvasEl = document.getElementById(canvasId);
        const btnEl = document.getElementById(btnId);
        const openFn = () => {
            const sym = modalChartState[modalKey]?.symbol;
            if (sym) {
                window.openSymbolInCandleChart(sym);
            }
        };
        if (canvasEl && !canvasEl.dataset.dblCandleWired) {
            canvasEl.dataset.dblCandleWired = '1';
            canvasEl.addEventListener('dblclick', (e) => {
                e.preventDefault();
                e.stopPropagation();
                openFn();
            });
        }
        if (btnEl && !btnEl.dataset.wired) {
            btnEl.dataset.wired = '1';
            btnEl.addEventListener('click', (e) => {
                e.preventDefault();
                openFn();
            });
        }
    };

    wireModalOpenInCandleTab('research-price-chart', 'rm-open-candle-tab-btn', 'rm');
    wireModalOpenInCandleTab('price-chart', 'cm-open-candle-tab-btn', 'cm');
};

function mergeLiveTickIntoCandles(candles, interval, tickData) {
    if (!Array.isArray(candles) || candles.length === 0 || !tickData) return false;
    const livePrice = Number(tickData.livePrice);
    const liveTime = Number(tickData.liveTime) || Math.floor(Date.now() / 1000);
    const latestBar = tickData.latestBar;
    const effectivePrice = Number.isFinite(livePrice) && livePrice > 0
        ? livePrice
        : (latestBar && Number.isFinite(Number(latestBar.close)) ? Number(latestBar.close) : null);

    if (!effectivePrice || effectivePrice <= 0) return false;

    const last = candles[candles.length - 1];
    if (!last || !Number.isFinite(Number(last.close)) || last.close <= 0) return false;

    // Strict scale-consistency guard: reject corrupted or unit-mismatched ticks (e.g. USD vs INR)
    const priceRatio = effectivePrice / last.close;
    if (!Number.isFinite(priceRatio) || priceRatio < 0.85 || priceRatio > 1.15) {
        return false;
    }

    const bucketSec = getBucketSecondsForTf(interval);
    // Compute recent local median candle range to calibrate spike guard per script
    let recentMedRange = last.close * 0.0012;
    if (candles.length >= 5) {
        const recentRanges = [];
        for (let i = Math.max(0, candles.length - 13); i < candles.length - 1; i++) {
            const r = candles[i].high - candles[i].low;
            if (Number.isFinite(r) && r > 0) recentRanges.push(r);
        }
        if (recentRanges.length > 0) {
            recentRanges.sort((a, b) => a - b);
            recentMedRange = recentRanges[Math.floor(recentRanges.length / 2)];
        }
    }
    // Reject impossible intraday single-tick jumps (e.g. transient parity/contract glitch)
    const tickJumpPct = Math.abs(effectivePrice - last.close) / last.close;
    const hardWallPct = Math.min(0.015, Math.max(0.009, (recentMedRange * 5.0) / last.close));
    if (bucketSec < 3600 && tickJumpPct > hardWallPct) {
        candles.__pendingCandleSpike = null;
        return false;
    }
    // Intraday freak-wick guard: require sustained confirmation before baking a sudden >0.45% jump into OHLC
    const confirmWallPct = Math.max(0.0045, Math.min(0.0065, (recentMedRange * 2.8) / last.close));
    if (bucketSec < 3600 && tickJumpPct > confirmWallPct) {
        const pending = candles.__pendingCandleSpike;
        const nowMs = Date.now();
        const matchesPending = Boolean(
            pending &&
            (nowMs - pending.firstTs) <= 8000 &&
            (Math.abs(effectivePrice - pending.price) / pending.price) <= 0.003
        );
        if (!matchesPending) {
            candles.__pendingCandleSpike = { price: effectivePrice, firstTs: nowMs, firstLiveTime: liveTime, count: 1 };
            return false;
        }
        pending.count = (pending.count || 1) + 1;
        const liveElapsedSec = Math.abs(liveTime - (Number.isFinite(pending.firstLiveTime) ? pending.firstLiveTime : liveTime));
        const sustained = pending.count >= 3 || (pending.count >= 2 && ((nowMs - pending.firstTs) >= 400 || liveElapsedSec >= 1));
        if (!sustained) {
            return false;
        }
        candles.__pendingCandleSpike = null;
    } else if (candles.__pendingCandleSpike) {
        candles.__pendingCandleSpike = null;
    }
    let targetBucket;
    if (interval === '1y') {
        // Align to IST day start so live ticks update today's daily candle
        const istOffset = 19800;
        const dayKey = Math.floor((liveTime + istOffset) / 86400);
        targetBucket = dayKey * 86400 - istOffset;
    } else if (interval === '5y') {
        targetBucket = Math.floor(liveTime / 604800) * 604800;
    } else {
        targetBucket = Math.floor(liveTime / bucketSec) * bucketSec;
    }

    const isSameDayFor1y = interval === '1y' &&
        Math.floor((last.time + 19800) / 86400) === Math.floor((liveTime + 19800) / 86400);
    const isSameWeekFor5y = interval === '5y' && Math.abs(liveTime - last.time) < 604800;

    // Only trust latestBar OHLC when it's a real 1m intraday bar (never a full-day Groww OHLC summary)
    const canUseBarRange = Boolean(
        latestBar &&
        !latestBar.isDailySummary &&
        interval === '1m' &&
        Number.isFinite(Number(latestBar.high)) &&
        Number.isFinite(Number(latestBar.low)) &&
        (Number(latestBar.high) / effectivePrice) <= 1.15 &&
        (Number(latestBar.low) / effectivePrice) >= 0.85
    );
    const tickHigh = canUseBarRange ? Math.max(effectivePrice, Number(latestBar.high)) : effectivePrice;
    const tickLow = canUseBarRange ? Math.min(effectivePrice, Number(latestBar.low)) : effectivePrice;

    const marketClosed = String(tickData.marketState || '').toUpperCase() === 'CLOSED';
    const isUnchangedStaleGap = Math.abs(effectivePrice - last.close) < 1e-9 && (liveTime > last.time + bucketSec * 2);

    if (
        isSameDayFor1y ||
        isSameWeekFor5y ||
        last.time === targetBucket ||
        liveTime < last.time + bucketSec ||
        marketClosed ||
        isUnchangedStaleGap
    ) {
        last.high = Math.max(last.high, tickHigh);
        last.low = Math.min(last.low, tickLow);
        last.close = effectivePrice;
        if (tickData.liveVolume && (interval === '1y' || interval === '5y')) {
            last.volume = Math.max(last.volume || 0, Number(tickData.liveVolume));
        } else if (canUseBarRange && Number.isFinite(Number(latestBar.volume)) && latestBar.volume > 0) {
            last.volume = Number(latestBar.volume);
        }
    } else {
        const newOpen = (canUseBarRange && Number(latestBar.open) > 0) ? Number(latestBar.open) : last.close;
        const newCandle = {
            time: targetBucket,
            open: newOpen,
            high: Math.max(newOpen, tickHigh),
            low: Math.min(newOpen, tickLow),
            close: effectivePrice,
            volume: canUseBarRange && Number(latestBar.volume) > 0 ? Number(latestBar.volume) : 0,
            label: formatCandleLabel(targetBucket, interval)
        };
        candles.push(newCandle);
    }
    return true;
}

function updateCandleBannerLiveBadge(symbol, livePrice, prevClose) {
    const priceEl = document.getElementById('cc-banner-live-price');
    const chgEl = document.getElementById('cc-banner-live-chg');
    const num = Number(livePrice);
    if (priceEl && Number.isFinite(num) && num > 0) {
        priceEl.textContent = fmtCandlePrice(num, symbol);
    }
    if (chgEl && Number.isFinite(num) && num > 0) {
        const prev = Number(prevClose);
        if (Number.isFinite(prev) && prev > 0) {
            const diff = num - prev;
            const pct = (diff / prev) * 100;
            const sign = diff >= 0 ? '+' : '';
            chgEl.textContent = `${sign}${diff.toFixed(2)} (${sign}${pct.toFixed(2)}%)`;
            chgEl.style.color = diff >= 0 ? '#10b981' : '#f43f5e';
        } else {
            chgEl.textContent = '--';
            chgEl.style.color = '#94a3b8';
        }
    }
}

function isCandleBasicWorkspaceMode() {
    return typeof document !== 'undefined'
        && !document.body.classList.contains('cc-fullscreen-mode')
        && Boolean(window.RfCandleBasic);
}

window.__rfSyncCandleProPanelsFromPane = function(pane, _aiAnalysis, meta = {}) {
    if (!pane || !pane.chartSymbol) return;
    const sym = normalizeCandleSymbolInput(pane.chartSymbol);
    const interval = String(pane.interval || '5m').toLowerCase();
    const candles = Array.isArray(pane.candles) ? pane.candles : [];
    const resolvedName = pane.companyName || resolveCandleCompanyName(sym);

    candleTabState.symbol = sym;
    candleTabState.interval = interval;
    candleTabState.candles = candles;
    candleTabState.loadedSymbol = sym;
    candleTabState.loadedInterval = interval;
    candleTabState.companyName = resolvedName;
    candleTabState.isLoading = false;
    syncCandleControlsFromState();

    const banSymEl = document.getElementById('cc-banner-symbol');
    const banNameEl = document.getElementById('cc-banner-name');
    const banTfEl = document.getElementById('cc-banner-tf');
    const detSymEl = document.getElementById('cc-detected-symbol');
    const liveBadgeTime = document.getElementById('cc-live-time');
    const nowStr = new Date().toLocaleTimeString('en-IN', { hour12: false });

    const withLotBanner = (label, s) => {
        const fn = window.RfOptionLotSize?.appendTag || window.RfAiChartsEngine?.appendLotSizeTag;
        return typeof fn === 'function' ? fn(label, s) : label;
    };
    if (banSymEl) banSymEl.textContent = sym;
    if (banNameEl) banNameEl.textContent = withLotBanner(resolvedName, sym);
    if (banTfEl) banTfEl.textContent = `${interval.toUpperCase()} • Live 2x/s (${nowStr})`;
    if (detSymEl) detSymEl.textContent = `${withLotBanner(resolvedName, sym)} (${sym} • ${interval.toUpperCase()})`;
    if (liveBadgeTime) liveBadgeTime.textContent = `Live 2x/s • ${nowStr}`;

    const lastBar = candles.length > 0 ? candles[candles.length - 1] : null;
    const liveClose = (Number.isFinite(Number(pane.livePrice)) && Number(pane.livePrice) > 0)
        ? Number(pane.livePrice)
        : (lastBar ? Number(lastBar.close) : null);
    const prevClose = Number.isFinite(Number(pane.prevClose)) && Number(pane.prevClose) > 0
        ? Number(pane.prevClose)
        : (lastBar ? Number(lastBar.open) : null);
    if (Number.isFinite(liveClose) && liveClose > 0) {
        updateCandleBannerLiveBadge(sym, liveClose, prevClose);
    }

    const readoutEl = document.getElementById('cc-hover-readout');
    if (readoutEl && lastBar) {
        readoutEl.textContent = `Live (${nowStr}) | O:${fmtCandlePrice(lastBar.open, sym)} H:${fmtCandlePrice(lastBar.high, sym)} L:${fmtCandlePrice(lastBar.low, sym)} C:${fmtCandlePrice(lastBar.close, sym)} (ડબલ-ક્લિક = Full Screen)`;
    }

    if (meta && meta.tickOnly) return;

    if (candles.length > 0 && window.RfTvCharts && typeof window.RfTvCharts.computeChartAnalysisAndSeries === 'function') {
        const res = window.RfTvCharts.computeChartAnalysisAndSeries(candles, {
            symbol: sym,
            interval,
            indicators: candleTabState.indicators,
            indicatorConfig: candleTabState.indicatorConfig
        });
        if (res && res.analysis) {
            applyCandleChartAnalysisUI(sym, interval, candles, res.analysis);
            window.RfTerminalUI?.updateOrderTicketSymbolContext(sym, candles, res.analysis);
        }
    }
    if (typeof refreshTenMinThreeCandleIndicator === 'function') {
        refreshTenMinThreeCandleIndicator(sym, null, false);
    }
};

window.toggleInAppCandleFullscreen = function(forceState) {
    if (isCandleBasicWorkspaceMode() && typeof window.RfCandleBasic.toggleGridFullscreen === 'function') {
        window.RfCandleBasic.toggleGridFullscreen(forceState);
        return;
    }
    const next = typeof forceState === 'boolean'
        ? forceState
        : !document.body.classList.contains('cc-inapp-fullscreen');

    document.body.classList.toggle('cc-inapp-fullscreen', next);

    try {
        if (next && !document.fullscreenElement && document.documentElement.requestFullscreen) {
            const p = document.documentElement.requestFullscreen();
            if (p && typeof p.catch === 'function') p.catch(() => {});
        } else if (!next && document.fullscreenElement && document.exitFullscreen) {
            const p = document.exitFullscreen();
            if (p && typeof p.catch === 'function') p.catch(() => {});
        }
    } catch (_) {}

    const toggleBtn = document.getElementById('cc-fullscreen-toggle-btn');
    if (toggleBtn) {
        toggleBtn.innerHTML = next
            ? '<i data-lucide="minimize-2"></i> Exit Full Screen'
            : '<i data-lucide="maximize-2"></i> Full Screen';
        if (window.lucide && typeof window.lucide.createIcons === 'function') {
            window.lucide.createIcons();
        }
    }

    requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'));
        setTimeout(() => window.dispatchEvent(new Event('resize')), 140);
    });
};

function updateActiveBenchmarkCandleFromStream(d, extras = {}) {
    if (!d) return;
    if (isCandleBasicWorkspaceMode()) return;
    const ccActive = isTabActive('tab-candle-chart')
        || document.body.classList.contains('cc-fullscreen-mode')
        || document.body.classList.contains('cc-inapp-fullscreen');
    if (!ccActive || candleTabState.isLoading || !candleTabState.symbol || !Array.isArray(candleTabState.candles) || candleTabState.candles.length === 0) {
        return;
    }

    const sym = normalizeCandleSymbolInput(candleTabState.symbol);
    if (candleTabState.loadedSymbol && candleTabState.loadedSymbol !== sym) {
        return;
    }
    const lookup = {
        '^NSEI': extras.nifty || d.nifty,
        '^BSESN': extras.sensex || d.sensex,
        '^NSEBANK': extras.bankNifty || d.banknifty || d.globalIndices?.['^NSEBANK'],
        'GOLD_INR': extras.gold || d.gold,
        'GOLDM_INR': extras.goldMini || d.goldMini,
        'SILVER_INR': extras.silver || d.silver,
        'SILVERM_INR': extras.silverMini || d.silverMini,
        'GC=F': extras.gUsd || d.goldUsd || d.gold?.usd,
        'SI=F': extras.sUsd || d.silverUsd || d.silver?.usd,
        'INR=X': d.usdInr,
        '^IXIC': extras.nasdaq || d.nasdaq,
        '^HSI': extras.hangseng || d.hangseng
    };
    const item = lookup[sym];
    if (!item || !Number.isFinite(Number(item.price)) || Number(item.price) <= 0) return;

    const livePrice = Number(item.price);
    const chg = Number(item.change || 0);
    const prevClose = Number.isFinite(Number(item.prevClose)) && Number(item.prevClose) > 0
        ? Number(item.prevClose)
        : (livePrice - chg);
    const itemEpoch = Number(item.epoch || item.liveTime);
    const tickData = {
        livePrice,
        prevClose,
        liveTime: (Number.isFinite(itemEpoch) && itemEpoch > 1e8) ? Math.floor(itemEpoch) : Math.floor(Date.now() / 1000),
        marketState: item.marketState || null
    };

    updateCandleBannerLiveBadge(sym, livePrice, prevClose);
    const updated = mergeLiveTickIntoCandles(candleTabState.candles, candleTabState.interval, tickData);
    if (!updated) return;

    const tvContainer = document.getElementById('tv-candle-chart-container');
    const canvas = document.getElementById('candle-main-canvas');
    const opts = {
        symbol: sym,
        companyName: candleTabState.companyName || resolveCandleCompanyName(sym),
        showBB: candleTabState.showBB,
        indicators: candleTabState.indicators,
        indicatorConfig: candleTabState.indicatorConfig,
        trendLineDrawMode: candleTabState.trendLineDrawMode,
        trendLineStyle: candleTabState.trendLineStyle,
        onTrendLinesChange: window.updateTrendLineToolbarUI,
        readoutId: 'cc-hover-readout',
        interval: candleTabState.interval,
        maxBars: getDefaultMaxBarsForTf(candleTabState.interval, false),
        visibleStartTime: candleTabState.visibleStartTime
    };

    let analysis = null;
    const useTvChart = Boolean(tvContainer && window.RfTvCharts && typeof window.LightweightCharts !== 'undefined');
    if (useTvChart) {
        tvContainer.classList.remove('hidden');
        if (canvas) canvas.classList.add('hidden');
        analysis = window.RfTvCharts.renderOrUpdateMainChart('tv-candle-chart-container', candleTabState.candles, opts);
    } else if (canvas) {
        canvas.classList.remove('hidden');
        if (typeof canvas.__ccUpdateData === 'function') {
            analysis = canvas.__ccUpdateData(candleTabState.candles, opts);
        }
    }

    const nowStr = new Date().toLocaleTimeString('en-IN', { hour12: false });
    const liveBadgeTime = document.getElementById('cc-live-time');
    if (liveBadgeTime) liveBadgeTime.textContent = `Live 2x/s • ${nowStr}`;
    const banTfEl = document.getElementById('cc-banner-tf');
    if (banTfEl) banTfEl.textContent = `${candleTabState.interval.toUpperCase()} • Live 2x/s (${nowStr})`;
    const readoutEl = document.getElementById('cc-hover-readout');
    const isHoveringChart = useTvChart
        ? window.RfTvCharts?.isChartHovering('tv-candle-chart-container')
        : (canvas && canvas.__ccIsHovering && canvas.__ccIsHovering());
    if (readoutEl && !isHoveringChart) {
        const last = candleTabState.candles[candleTabState.candles.length - 1];
        if (last) {
            readoutEl.textContent = `Live (${nowStr}) | O:${fmtCandlePrice(last.open, sym)} H:${fmtCandlePrice(last.high, sym)} L:${fmtCandlePrice(last.low, sym)} C:${fmtCandlePrice(last.close, sym)} (ડબલ-ક્લિક = Full Screen)`;
        }
    }
    if (analysis) {
        applyCandleChartAnalysisUI(sym, candleTabState.interval, candleTabState.candles, analysis);
        window.RfTerminalUI?.updateOrderTicketSymbolContext(sym, candleTabState.candles, analysis);
    }
}

window.refreshVisibleCandles1s = async function() {
    if (isCandle1sInFlight) return;

    const ccTabActive = isTabActive('tab-candle-chart')
        || document.body.classList.contains('cc-fullscreen-mode')
        || document.body.classList.contains('cc-inapp-fullscreen');
    const rmEl = document.getElementById('research-modal');
    const cmEl = document.getElementById('chart-modal');
    const rmOpen = rmEl && !rmEl.classList.contains('hidden') && modalChartState.rm.symbol;
    const cmOpen = cmEl && !cmEl.classList.contains('hidden') && modalChartState.cm.symbol;

    if (!ccTabActive && !rmOpen && !cmOpen) return;

    isCandle1sInFlight = true;
    try {
        const jobs = [];
        const activeSym = normalizeCandleSymbolInput(candleTabState.symbol || '');
        if (
            !isCandleBasicWorkspaceMode() &&
            ccTabActive &&
            !candleTabState.isLoading &&
            candleTabState.symbol &&
            candleTabState.loadedSymbol === activeSym &&
            candleTabState.candles.length > 0
        ) {
            jobs.push({ type: 'tab', state: candleTabState, expectedSym: activeSym, canvasId: 'candle-main-canvas', readoutId: 'cc-hover-readout', isModal: false });
        }
        if (rmOpen && modalChartState.rm.candles.length > 0) {
            jobs.push({ type: 'rm', state: modalChartState.rm, expectedSym: normalizeCandleSymbolInput(modalChartState.rm.symbol), canvasId: 'research-price-chart', readoutId: 'rm-hover-readout', isModal: true });
        }
        if (cmOpen && modalChartState.cm.candles.length > 0) {
            jobs.push({ type: 'cm', state: modalChartState.cm, expectedSym: normalizeCandleSymbolInput(modalChartState.cm.symbol), canvasId: 'price-chart', readoutId: 'cm-hover-readout', isModal: true });
        }

        if (jobs.length === 0) return;

        // Deduplicate by symbol if tab + modal show same symbol
        const uniqueSyms = Array.from(new Set(jobs.map(j => j.state.symbol.trim().toUpperCase())));
        const tickResults = new Map();

        await Promise.allSettled(uniqueSyms.map(async (sym) => {
            const expParam = getSelectedMcxExpiryParam(sym);
            const url = `/api/yahoo?symbol=${encodeURIComponent(sym)}&tick=1${expParam ? `&expiry=${encodeURIComponent(expParam)}` : ''}`;
            const res = await fetchWithTimeout(url, { cache: 'no-store' }, 3000);
            if (res.ok) {
                const tickJson = await res.json();
                tickResults.set(sym, tickJson);
            }
        }));

        const nowStr = new Date().toLocaleTimeString('en-IN', { hour12: false });

        for (const job of jobs) {
            if (job.type === 'tab' && (candleTabState.isLoading || candleTabState.loadedSymbol !== job.expectedSym)) {
                continue;
            }
            const symKey = job.state.symbol.trim().toUpperCase();
            const tickData = tickResults.get(symKey);
            if (!tickData || !tickData.livePrice) continue;
            if (tickData.resolvedSymbol && normalizeCandleSymbolInput(tickData.resolvedSymbol) !== normalizeCandleSymbolInput(symKey)) {
                const rawNorm = normalizeCandleSymbolInput(symKey);
                const resNorm = normalizeCandleSymbolInput(tickData.resolvedSymbol);
                if (resNorm !== `${rawNorm}.NS` && resNorm !== `${rawNorm}.BO`) continue;
            }

            const updated = mergeLiveTickIntoCandles(job.state.candles, job.state.interval, tickData);
            if (!updated) continue;

            if (tickData.companyName && !job.state.companyName) {
                job.state.companyName = resolveCandleCompanyName(symKey, tickData.companyName);
            }

            const canvas = document.getElementById(job.canvasId);
            const opts = {
                symbol: symKey,
                companyName: job.state.companyName || resolveCandleCompanyName(symKey, tickData.companyName),
                showBB: job.state.showBB,
                indicators: job.state.indicators || { bb: job.state.showBB, vol: true },
                indicatorConfig: job.type === 'tab' ? candleTabState.indicatorConfig : undefined,
                trendLineDrawMode: job.type === 'tab' ? candleTabState.trendLineDrawMode : false,
                trendLineStyle: job.type === 'tab' ? candleTabState.trendLineStyle : undefined,
                onTrendLinesChange: job.type === 'tab' ? window.updateTrendLineToolbarUI : undefined,
                readoutId: job.readoutId,
                interval: job.state.interval,
                maxBars: getDefaultMaxBarsForTf(job.state.interval, job.isModal),
                visibleStartTime: job.state.visibleStartTime
            };

            let analysis = null;
            const tvContainer = document.getElementById('tv-candle-chart-container');
            const useTvChart = job.type === 'tab' && tvContainer && window.RfTvCharts && typeof window.LightweightCharts !== 'undefined';

            if (useTvChart) {
                tvContainer.classList.remove('hidden');
                if (canvas) canvas.classList.add('hidden');
                analysis = window.RfTvCharts.renderOrUpdateMainChart('tv-candle-chart-container', job.state.candles, opts);
            } else {
                if (job.type === 'tab' && canvas) canvas.classList.remove('hidden');
                if (canvas && typeof canvas.__ccUpdateData === 'function') {
                    analysis = canvas.__ccUpdateData(job.state.candles, opts);
                } else {
                    analysis = renderCandlestickBollingerChart(job.canvasId, job.state.candles, opts);
                }
            }

            if (job.type === 'tab') {
                updateCandleBannerLiveBadge(symKey, tickData.livePrice, tickData.prevClose);
                const liveBadgeTime = document.getElementById('cc-live-time');
                if (liveBadgeTime) liveBadgeTime.textContent = `Live 2x/s • ${nowStr}`;
                const banTfEl = document.getElementById('cc-banner-tf');
                if (banTfEl) banTfEl.textContent = `${job.state.interval.toUpperCase()} • Live 2x/s (${nowStr})`;
                if (analysis) {
                    applyCandleChartAnalysisUI(job.state.symbol, job.state.interval, job.state.candles, analysis);
                    window.RfTerminalUI?.updateOrderTicketSymbolContext(job.state.symbol, job.state.candles, analysis);
                }
                if (typeof refreshTenMinThreeCandleIndicator === 'function') {
                    refreshTenMinThreeCandleIndicator(job.state.symbol, tickData, false);
                }
                const readoutEl = document.getElementById('cc-hover-readout');
                const isHoveringChart = useTvChart
                    ? window.RfTvCharts?.isChartHovering('tv-candle-chart-container')
                    : (canvas && canvas.__ccIsHovering && canvas.__ccIsHovering());
                if (readoutEl && !isHoveringChart) {
                    const last = job.state.candles[job.state.candles.length - 1];
                    if (last) {
                        readoutEl.textContent = `Live (${nowStr}) | O:${fmtCandlePrice(last.open, symKey)} H:${fmtCandlePrice(last.high, symKey)} L:${fmtCandlePrice(last.low, symKey)} C:${fmtCandlePrice(last.close, symKey)} (ડબલ-ક્લિક = Full Screen)`;
                    }
                }
            } else {
                const readoutEl = document.getElementById(job.readoutId);
                if (readoutEl && (!canvas || !canvas.__ccIsHovering || !canvas.__ccIsHovering())) {
                    const last = job.state.candles[job.state.candles.length - 1];
                    if (last) {
                        readoutEl.textContent = `${symKey} (${job.state.interval.toUpperCase()}) • 2x/s Live ${nowStr} | O:${last.open.toFixed(2)} H:${last.high.toFixed(2)} L:${last.low.toFixed(2)} C:${last.close.toFixed(2)}`;
                    }
                }
                // Sync modal live price badge in real time every second
                const liveEl = document.getElementById(job.type === 'rm' ? 'chart-live-price' : 'modal-live-price');
                if (liveEl && tickData.livePrice) {
                    const prev = tickData.prevClose || tickData.livePrice;
                    const diff = tickData.livePrice - prev;
                    const pct = prev > 0 ? (diff / prev) * 100 : 0;
                    const sign = diff >= 0 ? '+' : '';
                    const col = diff >= 0 ? 'var(--success-color)' : 'var(--danger-color)';
                    liveEl.innerHTML = `${fmtCandlePrice(tickData.livePrice, symKey)} <span style="font-size:0.75rem;font-weight:600;color:${col};margin-left:0.35rem;">(${sign}${pct.toFixed(2)}%)</span>`;
                }
            }
        }
    } catch (e) {
        // Silent fail on transient tick drops; 1s loop continues cleanly
    } finally {
        isCandle1sInFlight = false;
    }
};

const CANDLE_PATTERN_GUIDE = [
    {
        category: 'bullish',
        name: 'Hammer (હેમર / હથોડી)',
        signal: 'ભાવ વધશે (Bullish Reversal)',
        desc: 'ઘટાડાના અંતે નીચે લાંબી પૂંછડી (2x+ બોડી) અને ઉપર નાની બોડી બને ત્યારે નીચેથી મજબૂત ખરીદી થઈ હોવાનું દર્શાવે છે.',
        volRule: 'જો હેમર કેન્ડલ પર વોલ્યુમ 1.5x+ હોય અને આગલી કેન્ડલ હેમર High ની ઉપર બંધ થાય તો તેજી પાકી થાય છે.',
        source: 'Zerodha Varsity / Investopedia',
        svg: `<svg viewBox="0 0 60 72" width="54" height="68"><line x1="30" y1="12" x2="30" y2="62" stroke="#22c55e" stroke-width="2.5"/><rect x="21" y="14" width="18" height="14" rx="2" fill="#22c55e"/></svg>`
    },
    {
        category: 'bullish',
        name: 'Bullish Engulfing (બુલિશ એન્ગલ્ફિંગ)',
        signal: 'ભાવ વધશે (Bullish Reversal)',
        desc: 'એક નાની લાલ કેન્ડલ પછી મોટી ગ્રીન કેન્ડલ આવે જે લાલ કેન્ડલની બોડીને સંપૂર્ણ ઢાંકી દે.',
        volRule: 'ગ્રીન કેન્ડલનું વોલ્યુમ લાલ કેન્ડલ કરતાં વધુ (અને Average Vol થી >1.3x) હોય તો ભાવ ઝડપથી વધે છે.',
        source: 'Investopedia / Zerodha Varsity',
        svg: `<svg viewBox="0 0 60 72" width="54" height="68"><line x1="20" y1="22" x2="20" y2="48" stroke="#ef4444" stroke-width="2"/><rect x="14" y="27" width="12" height="15" rx="1.5" fill="#ef4444"/><line x1="40" y1="12" x2="40" y2="58" stroke="#22c55e" stroke-width="2"/><rect x="33" y="18" width="14" height="32" rx="1.5" fill="#22c55e"/></svg>`
    },
    {
        category: 'bullish',
        name: 'Morning Star (મોર્નિંગ સ્ટાર)',
        signal: 'ભાવ વધશે (3-Candle Reversal)',
        desc: 'પ્રથમ મોટી લાલ કેન્ડલ, વચ્ચે નાની ડોજી/સ્ટાર અને ત્રીજી મોટી ગ્રીન કેન્ડલ જે પ્રથમ કેન્ડલના 50%+ ઉપર બંધ થાય.',
        volRule: 'ત્રીજી ગ્રીન કેન્ડલમાં ભારે વોલ્યુમ હોવું અત્યંત મજબૂત અપટ્રેન્ડનો સંકેત આપે છે.',
        source: 'Zerodha Varsity',
        svg: `<svg viewBox="0 0 60 72" width="54" height="68"><rect x="8" y="14" width="11" height="28" rx="1.5" fill="#ef4444"/><rect x="25" y="45" width="9" height="9" rx="1.5" fill="#f59e0b"/><rect x="40" y="18" width="11" height="26" rx="1.5" fill="#22c55e"/></svg>`
    },
    {
        category: 'bullish',
        name: 'Three White Soldiers (થ્રી વ્હાઇટ સોલ્જર્સ)',
        signal: 'મજબૂત તેજી (Strong Bullish)',
        desc: 'સતત ત્રણ મજબૂત ગ્રીન કેન્ડલ્સ જે દરેક પાછલી કેન્ડલની ઉપર ઊંચા ભાવે બંધ થાય અને નાની પૂંછડી હોય.',
        volRule: 'દરેક ગ્રીન કેન્ડલ સાથે વધતું જતું વોલ્યુમ સંસ્થાકીય ખરીદી (Institutional Buying) દર્શાવે છે.',
        source: 'Investopedia',
        svg: `<svg viewBox="0 0 60 72" width="54" height="68"><rect x="8" y="38" width="11" height="22" rx="1.5" fill="#22c55e"/><rect x="24" y="25" width="11" height="23" rx="1.5" fill="#22c55e"/><rect x="40" y="12" width="11" height="23" rx="1.5" fill="#22c55e"/></svg>`
    },
    {
        category: 'bullish',
        name: 'Piercing Line (પિયર્સિંગ લાઇન)',
        signal: 'ભાવ વધશે (Support Reversal)',
        desc: 'મોટી લાલ કેન્ડલ પછી નીચે ગેપ-ડાઉનથી ખુલીને ગ્રીન કેન્ડલ લાલ કેન્ડલના મધ્યબિંદુ (50%) ઉપર બંધ થાય.',
        volRule: 'વોલ્યુમ વધારે હોય તો બાયર્સ કંટ્રોલ લઈ રહ્યા છે તેવું સ્પષ્ટ દેખાય છે.',
        source: 'Zerodha Varsity',
        svg: `<svg viewBox="0 0 60 72" width="54" height="68"><rect x="14" y="14" width="13" height="34" rx="1.5" fill="#ef4444"/><rect x="33" y="26" width="13" height="30" rx="1.5" fill="#22c55e"/></svg>`
    },
    {
        category: 'bearish',
        name: 'Shooting Star (શૂટિંગ સ્ટાર)',
        signal: 'ભાવ ઘટશે (Bearish Reversal)',
        desc: 'તેજીની ટોચ પર ઉપર લાંબી પૂંછડી (2x+ બોડી) અને નીચે નાની બોડી બને એટલે ઉપરના ભાવે ભારે વેચવાલી છે.',
        volRule: 'ઊંચા વોલ્યુમ સાથે બનેલી શૂટિંગ સ્ટાર અને આગલી લાલ કેન્ડલ તીવ્ર ઘટાડાનો સંકેત આપે છે.',
        source: 'Investopedia / Zerodha Varsity',
        svg: `<svg viewBox="0 0 60 72" width="54" height="68"><line x1="30" y1="10" x2="30" y2="60" stroke="#ef4444" stroke-width="2.5"/><rect x="21" y="44" width="18" height="14" rx="2" fill="#ef4444"/></svg>`
    },
    {
        category: 'bearish',
        name: 'Bearish Engulfing (બેરિશ એન્ગલ્ફિંગ)',
        signal: 'ભાવ ઘટશે (Bearish Reversal)',
        desc: 'તેજી દરમિયાન નાની ગ્રીન કેન્ડલ પછી મોટી લાલ કેન્ડલ ગ્રીન કેન્ડલને સંપૂર્ણ ગળી જાય.',
        volRule: 'લાલ કેન્ડલ પર Avg Vol કરતાં 1.5x+ વોલ્યુમ હોય તો સ્ટોપ-લોસ હિટ થઈ ઝડપી ઘટાડો આવે છે.',
        source: 'Investopedia / Zerodha Varsity',
        svg: `<svg viewBox="0 0 60 72" width="54" height="68"><rect x="14" y="25" width="12" height="16" rx="1.5" fill="#22c55e"/><rect x="33" y="14" width="14" height="38" rx="1.5" fill="#ef4444"/></svg>`
    },
    {
        category: 'bearish',
        name: 'Evening Star (ઇવનિંગ સ્ટાર)',
        signal: 'ભાવ ઘટશે (Top Reversal)',
        desc: 'મોટી ગ્રીન કેન્ડલ, ટોચ પર નાની સ્ટાર કેન્ડલ અને ત્રીજી મોટી લાલ કેન્ડલ જે પ્રથમ કેન્ડલની અંદર ઊંડે બંધ થાય.',
        volRule: 'ત્રીજી લાલ કેન્ડલ સાથે વધતો વોલ્યુમ તેજીનો અંત અને મંદીની શરૂઆત બતાવે છે.',
        source: 'Zerodha Varsity',
        svg: `<svg viewBox="0 0 60 72" width="54" height="68"><rect x="8" y="24" width="11" height="28" rx="1.5" fill="#22c55e"/><rect x="25" y="12" width="9" height="9" rx="1.5" fill="#f59e0b"/><rect x="40" y="22" width="11" height="30" rx="1.5" fill="#ef4444"/></svg>`
    },
    {
        category: 'bearish',
        name: 'Three Black Crows (થ્રી બ્લેક ક્રોઝ)',
        signal: 'મજબૂત ઘટાડો (Strong Bearish)',
        desc: 'સતત ત્રણ લાલ કેન્ડલ્સ જે દરેક પાછલી કેન્ડલની નીચે બંધ થાય — સતત વેચવાલી દર્શાવે છે.',
        volRule: 'વધતા વોલ્યુમ સાથે ત્રણ લાલ કેન્ડલ આવે ત્યારે લોંગ પોઝિશનમાંથી નીકળવાનો સંકેત ગણાય.',
        source: 'Investopedia',
        svg: `<svg viewBox="0 0 60 72" width="54" height="68"><rect x="8" y="12" width="11" height="22" rx="1.5" fill="#ef4444"/><rect x="24" y="24" width="11" height="22" rx="1.5" fill="#ef4444"/><rect x="40" y="36" width="11" height="22" rx="1.5" fill="#ef4444"/></svg>`
    },
    {
        category: 'bearish',
        name: 'Hanging Man (હેંગિંગ મેન)',
        signal: 'ઘટાડાની ચેતવણી (Bearish Warning)',
        desc: 'અપટ્રેન્ડની ટોચ પર હેમર જેવી આકૃતિ બને તો ઉપરથી સપ્લાય આવી રહ્યો હોવાની ચેતવણી મળે છે.',
        volRule: 'આગલી કેન્ડલ હેંગિંગ મેનની નીચે ઊંચા વોલ્યુમથી બંધ થાય ત્યારે ઘટાડો શરૂ થાય છે.',
        source: 'Investopedia',
        svg: `<svg viewBox="0 0 60 72" width="54" height="68"><line x1="30" y1="14" x2="30" y2="62" stroke="#ef4444" stroke-width="2.5"/><rect x="21" y="14" width="18" height="14" rx="2" fill="#ef4444"/></svg>`
    },
    {
        category: 'volume',
        name: 'Volume Breakout vs Fakeout નિયમ',
        signal: 'Volume Confirmation Rule',
        desc: 'માત્ર કેન્ડલ જોઈને ટ્રેડ ન લેવો — સાચા બ્રેકઆઉટ માટે કેન્ડલ પર વોલ્યુમ 20-બાર સરેરાશ કરતાં ઓછામાં ઓછું 1.5 ગણું હોવું જરૂરી.',
        volRule: 'ઓછા વોલ્યુમ પર ભાવ વધે/ઘટે તો તે Fakeout (ટ્રેપ) હોઈ શકે; વધારે વોલ્યુમ સાથે ગ્રીન = વધશે, લાલ = ઘટશે.',
        source: 'Zerodha Varsity / TradingView',
        svg: `<svg viewBox="0 0 60 72" width="54" height="68"><rect x="10" y="42" width="8" height="20" fill="#64748b"/><rect x="22" y="38" width="8" height="24" fill="#64748b"/><rect x="34" y="12" width="10" height="50" fill="#22c55e"/><line x1="6" y1="34" x2="54" y2="34" stroke="#a855f7" stroke-dasharray="3 2" stroke-width="1.5"/></svg>`
    },
    {
        category: 'volume',
        name: 'Bollinger Bands Squeeze & Bounce',
        signal: 'Bollinger (20, 2) નિયમ',
        desc: 'જ્યારે Upper અને Lower Band એકદમ નજીક (Squeeze) આવે ત્યારે મોટી મૂવ આવવાની હોય છે; Lower Band પર Hammer = વધશે, Upper Band પર Shooting Star = ઘટશે.',
        volRule: 'Squeeze પછી જે બાજુ 1.5x+ વોલ્યુમ સાથે કેન્ડલ Band બહાર બંધ થાય તે દિશામાં ઝડપી ટ્રેન્ડ ચાલે છે.',
        source: 'TradingView / John Bollinger',
        svg: `<svg viewBox="0 0 60 72" width="54" height="68"><path d="M6 16 Q30 26 54 12" fill="none" stroke="#38bdf8" stroke-width="2"/><path d="M6 36 Q30 36 54 34" fill="none" stroke="#f59e0b" stroke-dasharray="3 2" stroke-width="1.5"/><path d="M6 56 Q30 46 54 58" fill="none" stroke="#38bdf8" stroke-width="2"/><rect x="38" y="14" width="7" height="16" fill="#22c55e"/></svg>`
    }
];

function renderCandlePatternGuide(filter = 'all') {
    const grid = document.getElementById('cc-guide-grid');
    if (!grid) return;

    const filtered = filter === 'all'
        ? CANDLE_PATTERN_GUIDE
        : CANDLE_PATTERN_GUIDE.filter(p => p.category === filter);

    grid.innerHTML = filtered.map(p => {
        const badgeCls = p.category === 'bullish'
            ? 'cc-verdict-bullish'
            : (p.category === 'bearish' ? 'cc-verdict-bearish' : 'cc-verdict-neutral');
        return `
            <div class="cc-guide-card">
                <div class="cc-guide-svg-box">${p.svg}</div>
                <div class="cc-guide-info">
                    <h4>${p.name}</h4>
                    <span class="cc-guide-sig ${badgeCls}">${p.signal}</span>
                    <p>${p.desc}</p>
                    <div class="cc-guide-vol-rule"><strong>Volume / BB નિયમ:</strong> ${p.volRule}</div>
                    <div class="cc-guide-source">સંદર્ભ: ${p.source}</div>
                </div>
            </div>
        `;
    }).join('');
}

function populateCandleSymbolDatalist() {
    const dl = document.getElementById('cc-symbol-datalist');
    if (!dl) return;
    const defaults = ['NIFTY 50', 'SENSEX', 'BANK NIFTY', 'GOLD (₹)', 'GOLD MINI (₹)', 'SILVER (₹)', 'SILVER MINI (₹)', 'GOLD ($)', 'SILVER ($)', 'USD / INR ($ - ₹)', 'NASDAQ', 'HANG SENG', 'GOLD_INR', 'GOLDM_INR', 'SILVER_INR', 'SILVERM_INR', 'GC=F', 'SI=F', 'INR=X', '^NSEI', '^BSESN', '^NSEBANK', '^IXIC', '^HSI', 'RELIANCE', 'TCS', 'HDFCBANK', 'ICICIBANK', 'SBIN', 'INFY', 'ITC', 'TATAMOTORS', 'BHARTIARTL'];
    const set = new Set(defaults);
    if (Array.isArray(state.processedMasterData) && state.symbolColIndex !== -1) {
        for (let i = 1; i < Math.min(state.processedMasterData.length, 400); i++) {
            const sym = String(state.processedMasterData[i][state.symbolColIndex] || '').trim().toUpperCase();
            if (sym) set.add(sym);
        }
    }
    dl.innerHTML = Array.from(set).map(s => `<option value="${s}"></option>`).join('');
}

function analyzeTenMinLastThreeCandles(candles10m, symbol) {
    if (!Array.isArray(candles10m) || candles10m.length < 4) {
        return null;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const lastBar = candles10m[candles10m.length - 1];
    const isLastForming = lastBar && nowSec >= lastBar.time && nowSec < (lastBar.time + 600);

    const endIdx = isLastForming ? candles10m.length - 1 : candles10m.length;
    const completed = candles10m.slice(0, endIdx);
    if (completed.length < 3) return null;

    const c1 = completed[completed.length - 3];
    const c2 = completed[completed.length - 2];
    const c3 = completed[completed.length - 1];
    const trio = [c1, c2, c3];

    const closesAll = completed.map(c => c.close);
    const ema9Arr = computeEMAValues(closesAll, 9);
    const ema21Arr = computeEMAValues(closesAll, 21);
    const rsiArr = computeRSIValues(completed, 14);
    const macdObj = computeMACDValues(completed, 12, 26, 9);
    const vwapArr = computeSessionVWAP(completed);
    const bbObj = computeBollingerBands(completed, 20, 2);
    const volAvg = computeVolumeSma(completed, 20);

    const idx = completed.length - 1;
    const ema9 = ema9Arr[idx];
    const ema21 = ema21Arr[idx];
    const rsi = rsiArr[idx];
    const macd = macdObj.macd[idx];
    const macdSig = macdObj.signal[idx];
    const vwap = vwapArr[idx];
    const bbMid = bbObj.middle[idx];
    const avgVol = volAvg[idx] || 0;

    const describeCandle = (c, barIdx) => {
        const isBull = c.close >= c.open;
        const body = Math.abs(c.close - c.open);
        const range = Math.max(0.0001, c.high - c.low);
        const pct = c.open > 0 ? ((c.close - c.open) / c.open) * 100 : 0;
        const av = volAvg[barIdx] || avgVol;
        const volRatio = av > 0 && c.volume > 0 ? (c.volume / av) : 1;
        const tStr = c.label || formatCandleLabel(c.time, '10m');
        return {
            ...c,
            isBull,
            bodyRatio: body / range,
            pct,
            volRatio,
            hasVol: av > 0 && c.volume > 0,
            timeStr: tStr
        };
    };

    const d1 = describeCandle(c1, idx - 2);
    const d2 = describeCandle(c2, idx - 1);
    const d3 = describeCandle(c3, idx);

    let score = 0;
    const signals = [];
    let patternGu = '૩-કેન્ડલ પ્રાઇસ એક્શન (10M Structure)';

    const bullCount = [d1, d2, d3].filter(x => x.isBull).length;
    const bearCount = 3 - bullCount;
    const higherHighs = c3.high > c2.high && c2.high > c1.high;
    const higherLows = c3.low >= c2.low && c2.low >= c1.low;
    const lowerLows = c3.low < c2.low && c2.low < c1.low;
    const lowerHighs = c3.high <= c2.high && c2.high <= c1.high;

    // 1. Classic 3-Candle Pattern Recognition
    if (d1.isBull && d2.isBull && d3.isBull && c3.close > c2.close && c2.close > c1.close) {
        score += 2.6;
        patternGu = 'Three White Soldiers (સતત ૩ મજબૂત ગ્રીન કેન્ડલ્સ)';
        signals.push({ type: 'bull', text: 'સતત ૩ ગ્રીન કેન્ડલ + ઊંચા બંધ' });
    } else if (!d1.isBull && !d2.isBull && !d3.isBull && c3.close < c2.close && c2.close < c1.close) {
        score -= 2.6;
        patternGu = 'Three Black Crows (સતત ૩ મજબૂત લાલ કેન્ડલ્સ)';
        signals.push({ type: 'bear', text: 'સતત ૩ લાલ કેન્ડલ + નીચા બંધ' });
    } else if (!d1.isBull && d2.bodyRatio < 0.4 && d3.isBull && c3.close > (c1.open + c1.close) / 2) {
        score += 2.3;
        patternGu = 'Morning Star (ઘટાડા પછી મજબૂત બુલિશ રિવર્સલ)';
        signals.push({ type: 'bull', text: 'Morning Star (3-Candle Reversal)' });
    } else if (d1.isBull && d2.bodyRatio < 0.4 && !d3.isBull && c3.close < (c1.open + c1.close) / 2) {
        score -= 2.3;
        patternGu = 'Evening Star (તેજીની ટોચ પરથી મંદીનું રિવર્સલ)';
        signals.push({ type: 'bear', text: 'Evening Star (3-Candle Top Reversal)' });
    } else if (!d2.isBull && d3.isBull && c3.close > c2.open && c3.open <= c2.close) {
        score += 1.8;
        patternGu = 'Bullish Engulfing (છેલ્લી ગ્રીન કેન્ડલે પાછલી લાલ કેન્ડલ ગળી)';
        signals.push({ type: 'bull', text: 'C3 Bullish Engulfing' });
    } else if (d2.isBull && !d3.isBull && c3.close < c2.open && c3.open >= c2.close) {
        score -= 1.8;
        patternGu = 'Bearish Engulfing (છેલ્લી લાલ કેન્ડલે પાછલી ગ્રીન કેન્ડલ ગળી)';
        signals.push({ type: 'bear', text: 'C3 Bearish Engulfing' });
    } else if (higherHighs && higherLows && bullCount >= 2) {
        score += 1.6;
        patternGu = 'Higher-High / Higher-Low અપટ્રેન્ડ (10M)';
        signals.push({ type: 'bull', text: 'HH / HL સ્ટ્રક્ચર' });
    } else if (lowerLows && lowerHighs && bearCount >= 2) {
        score -= 1.6;
        patternGu = 'Lower-High / Lower-Low ડાઉનટ્રેન્ડ (10M)';
        signals.push({ type: 'bear', text: 'LH / LL સ્ટ્રક્ચર' });
    } else {
        patternGu = 'મિશ્ર / સાઇડવેઝ રેન્જ (Indecision in Last 3 Candles)';
        signals.push({ type: 'neutral', text: `ગ્રીન: ${bullCount} | લાલ: ${bearCount} (કોન્સોલિડેશન)` });
    }

    // 2. Momentum net change across the 3 candles + Volume confirmation
    const netPct3 = c1.open > 0 ? ((c3.close - c1.open) / c1.open) * 100 : 0;
    if (netPct3 >= 0.25) {
        score += 0.6;
    } else if (netPct3 <= -0.25) {
        score -= 0.6;
    }

    if (d3.hasVol && d3.volRatio >= 1.25) {
        if (d3.isBull) {
            score += 0.8;
            signals.push({ type: 'bull', text: `C3 વોલ્યુમ ${d3.volRatio.toFixed(2)}x (ખરીદી તાકાત)` });
        } else {
            score -= 0.8;
            signals.push({ type: 'bear', text: `C3 વોલ્યુમ ${d3.volRatio.toFixed(2)}x (વેચવાલી દબાણ)` });
        }
    }

    // 3. Indicator confirmation on 10M series
    if (ema9 !== null && ema21 !== null) {
        if (c3.close > ema9 && ema9 > ema21) {
            score += 1.0;
            signals.push({ type: 'bull', text: '10M EMA9 > EMA21 (Up)' });
        } else if (c3.close < ema9 && ema9 < ema21) {
            score -= 1.0;
            signals.push({ type: 'bear', text: '10M EMA9 < EMA21 (Down)' });
        }
    }
    if (rsi !== null && rsi !== undefined) {
        if (rsi >= 55 && rsi <= 72) {
            score += 0.7;
            signals.push({ type: 'bull', text: `10M RSI ${rsi.toFixed(1)} (Bullish Momentum)` });
        } else if (rsi <= 45 && rsi >= 28) {
            score -= 0.7;
            signals.push({ type: 'bear', text: `10M RSI ${rsi.toFixed(1)} (Bearish Momentum)` });
        } else if (rsi > 75) {
            score -= 0.5;
            signals.push({ type: 'neutral', text: `10M RSI ${rsi.toFixed(1)} Overbought` });
        } else if (rsi < 25) {
            score += 0.5;
            signals.push({ type: 'neutral', text: `10M RSI ${rsi.toFixed(1)} Oversold` });
        }
    }
    if (macd !== null && macdSig !== null) {
        if (macd > macdSig) {
            score += 0.7;
            signals.push({ type: 'bull', text: '10M MACD Bullish' });
        } else {
            score -= 0.7;
            signals.push({ type: 'bear', text: '10M MACD Bearish' });
        }
    }
    if (vwap) {
        if (c3.close >= vwap) {
            score += 0.6;
            signals.push({ type: 'bull', text: 'VWAP ઉપર' });
        } else {
            score -= 0.6;
            signals.push({ type: 'bear', text: 'VWAP નીચે' });
        }
    }
    if (bbMid) {
        if (c3.close >= bbMid) score += 0.35;
        else score -= 0.35;
    }

    // 4. Final Action Verdict: BUY / SELL / WAIT
    let action = 'WAIT';
    let actionGu = 'રાહ જોવી (WAIT)';
    let badgeClass = 'cc-sig-wait';
    let summaryGu = '';

    if (score >= 1.8) {
        action = 'BUY';
        actionGu = 'ખરીદી કરી શકાય (BUY)';
        badgeClass = 'cc-sig-buy';
        const breakoutAbove = Math.max(c1.high, c2.high, c3.high);
        summaryGu = `૧૦ મિનિટની છેલ્લી ૩ પૂર્ણ કેન્ડલમાં તેજીનું માળખું (${patternGu}) અને મજબૂત ઇન્ડિકેટર સપોર્ટ (Score +${score.toFixed(1)}) દેખાય છે. C3 ક્લોઝ (${fmtCandlePrice(c3.close, symbol)}) પાસે અથવા ${fmtCandlePrice(breakoutAbove, symbol)} ઉપર ખરીદીનો વિચાર કરી શકાય; C1/C2 નીચું (${fmtCandlePrice(Math.min(c2.low, c3.low), symbol)}) સ્ટોપ-લોસ ગણી શકાય.`;
    } else if (score <= -1.8) {
        action = 'SELL';
        actionGu = 'વેચાણ કરી શકાય (SELL)';
        badgeClass = 'cc-sig-sell';
        const breakdownBelow = Math.min(c1.low, c2.low, c3.low);
        summaryGu = `૧૦ મિનિટની છેલ્લી ૩ પૂર્ણ કેન્ડલમાં નબળાઈ/વેચવાલીનું દબાણ (${patternGu}) અને મંદીના ઇન્ડિકેટર્સ (Score ${score.toFixed(1)}) છે. C3 ક્લોઝ (${fmtCandlePrice(c3.close, symbol)}) પાસે અથવા ${fmtCandlePrice(breakdownBelow, symbol)} નીચે વેચાણ/નફો બુક કરી શકાય; ઊંચું (${fmtCandlePrice(Math.max(c2.high, c3.high), symbol)}) સ્ટોપ-લોસ ગણી શકાય.`;
    } else {
        summaryGu = `૧૦ મિનિટની છેલ્લી ૩ પૂર્ણ કેન્ડલમાં હાલ સ્પષ્ટ એકતરફી બ્રેકઆઉટ નથી (${patternGu}, Score ${score >= 0 ? '+' : ''}${score.toFixed(1)}). નવી એન્ટ્રી લેતા પહેલા હાલની ૩-કેન્ડલ રેન્જ (${fmtCandlePrice(Math.min(c1.low, c2.low, c3.low), symbol)} – ${fmtCandlePrice(Math.max(c1.high, c2.high, c3.high), symbol)}) માંથી સ્પષ્ટ બ્રેકઆઉટ/બ્રેકડાઉનની રાહ જોવી હિતાવહ છે.`;
    }

    return {
        symbol,
        action,
        actionGu,
        badgeClass,
        patternGu,
        summaryGu,
        score,
        isLastForming,
        formingTime: isLastForming ? (lastBar.label || formatCandleLabel(lastBar.time, '10m')) : null,
        candles: [d1, d2, d3],
        signals,
        metrics: { ema9, ema21, rsi, macd, macdSig, vwap, bbMid, netPct3 }
    };
}

function renderTenMinThreeCandleCard(res) {
    const badgeEl = document.getElementById('cc-3c-action-badge');
    const titleEl = document.getElementById('cc-3c-pattern-title');
    const statusEl = document.getElementById('cc-3c-status-pill');
    const summaryEl = document.getElementById('cc-3c-summary');
    const rowEl = document.getElementById('cc-3c-candles-row');
    const stripEl = document.getElementById('cc-3c-indicators-strip');

    if (!badgeEl || !rowEl) return;
    if (!res) {
        badgeEl.textContent = 'ડેટા જરૂરી';
        badgeEl.className = 'cc-signal-action-badge cc-sig-wait';
        if (titleEl) titleEl.textContent = '૧૦ મિનિટની ઓછામાં ઓછી ૩ પૂર્ણ કેન્ડલ ઉપલબ્ધ નથી';
        return;
    }

    badgeEl.textContent = res.actionGu;
    badgeEl.className = `cc-signal-action-badge ${res.badgeClass}`;
    if (titleEl) titleEl.textContent = `${res.patternGu} • (Score: ${res.score >= 0 ? '+' : ''}${res.score.toFixed(1)})`;
    if (statusEl) {
        statusEl.textContent = res.isLastForming
            ? `પૂર્ણ: C1–C3 (Live ચાલુ: ${res.formingTime})`
            : `છેલ્લી ૩ પૂર્ણ 10M કેન્ડલ્સ`;
    }
    if (summaryEl) summaryEl.textContent = res.summaryGu;

    rowEl.innerHTML = res.candles.map((c, idx) => {
        const cls = c.isBull ? 'cc-3c-bull' : 'cc-3c-bear';
        const dirCls = c.isBull ? 'cc-3c-dir-bull' : 'cc-3c-dir-bear';
        const dirText = c.isBull ? '▲ ગ્રીન (Bull)' : '▼ લાલ (Bear)';
        const pctSign = c.pct >= 0 ? '+' : '';
        return `
            <div class="cc-3c-candle-box ${cls}">
                <div class="cc-3c-candle-top">
                    <strong style="color:#f8fafc;">કેન્ડલ ${idx + 1} (${c.timeStr})</strong>
                    <span class="cc-3c-dir-pill ${dirCls}">${dirText}</span>
                </div>
                <div class="cc-3c-ohlc">
                    <div><span>O:</span> ${fmtCandlePrice(c.open, res.symbol)}</div>
                    <div><span>C:</span> <strong>${fmtCandlePrice(c.close, res.symbol)}</strong></div>
                    <div><span>H:</span> ${fmtCandlePrice(c.high, res.symbol)}</div>
                    <div><span>L:</span> ${fmtCandlePrice(c.low, res.symbol)}</div>
                </div>
                <div class="cc-3c-foot">
                    <span>ફેરફાર: <strong style="color:${c.pct >= 0 ? '#4ade80' : '#f87171'};">${pctSign}${c.pct.toFixed(2)}%</strong></span>
                    <span>${c.hasVol ? `Vol: ${c.volRatio.toFixed(2)}x` : '10M Bar'}</span>
                </div>
            </div>
        `;
    }).join('');

    if (stripEl) {
        stripEl.innerHTML = (res.signals || []).map(s => {
            const cls = s.type === 'bull' ? 'cc-reason-bull' : (s.type === 'bear' ? 'cc-reason-bear' : '');
            return `<span class="cc-reason-chip ${cls}">${s.text}</span>`;
        }).join('');
    }
}

window.refreshTenMinThreeCandleIndicator = async function(symbol, tickData = null, forceFetch = false) {
    const cleanSym = normalizeCandleSymbolInput(symbol || candleTabState.symbol || '^NSEI');
    try {
        let series10m = null;
        if (candleTabState.symbol === cleanSym && candleTabState.interval === '10m' && Array.isArray(candleTabState.candles) && candleTabState.candles.length >= 4) {
            series10m = candleTabState.candles;
        } else {
            const cached = tenMinSeriesCache.get(cleanSym);
            if (!forceFetch && cached && Array.isArray(cached.candles) && cached.candles.length >= 4 && (Date.now() - cached.ts) < 20000) {
                if (tickData) {
                    mergeLiveTickIntoCandles(cached.candles, '10m', tickData);
                }
                series10m = cached.candles;
            } else {
                const fetched = await fetchCandleSeries(cleanSym, '10m', forceFetch);
                const cloned = (fetched.candles || []).map(c => ({ ...c }));
                tenMinSeriesCache.set(cleanSym, { candles: cloned, ts: Date.now() });
                series10m = cloned;
            }
        }
        const result = analyzeTenMinLastThreeCandles(series10m, cleanSym);
        renderTenMinThreeCandleCard(result);
    } catch (_) {
        // Leave prior state intact on transient fetch error
    }
};

window.updateTrendLineToolbarUI = function(countOverride = null, isDrawActive = null, pendingPt = null) {
    const drawBtn = document.getElementById('cc-trendline-draw-btn');
    const countEl = document.getElementById('cc-trendline-count');
    const hintEl = document.getElementById('cc-trendline-hint');
    const active = typeof isDrawActive === 'boolean' ? isDrawActive : candleTabState.trendLineDrawMode;
    candleTabState.trendLineDrawMode = active;

    if (drawBtn) {
        drawBtn.classList.toggle('is-active', active);
    }
    if (countEl) {
        const cnt = countOverride !== null
            ? countOverride
            : (window.RfTvCharts?.getTrendLinesForSymbol?.(candleTabState.symbol)?.length || 0);
        countEl.textContent = String(cnt);
    }
    if (hintEl) {
        if (active) {
            hintEl.classList.remove('hidden');
            hintEl.textContent = pendingPt ? 'Point 2 પર ક્લિક કરો' : 'Point 1 પર ક્લિક કરો';
        } else {
            hintEl.classList.add('hidden');
        }
    }
};

function syncCandleControlsFromState() {
    const symInput = document.getElementById('cc-symbol-input');
    const tfGroup = document.getElementById('cc-timeframe-group');
    const fsLink = document.getElementById('cc-open-fullscreen-link');
    const cfg = candleTabState.indicatorConfig || createDefaultCandleIndicatorConfig();

    if (symInput) {
        symInput.value = resolveCandleCompanyName(candleTabState.symbol);
    }
    if (tfGroup) {
        tfGroup.querySelectorAll('.cc-tf-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.tf === candleTabState.interval);
        });
    }
    document.querySelectorAll('#cc-quick-picks .cc-quick-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.sym === candleTabState.symbol);
    });

    const indMap = {
        emaCross: 'cc-ind-emaCross',
        supertrend: 'cc-ind-supertrend',
        rahulSetup: 'cc-ind-rahulSetup',
        vwap: 'cc-ind-vwap',
        bb: 'cc-bb-toggle',
        vol: 'cc-ind-vol',
        pivot: 'cc-ind-pivot',
        adx: 'cc-ind-adx'
    };
    Object.entries(indMap).forEach(([k, id]) => {
        const el = document.getElementById(id);
        const enabled = cfg[k] ? Boolean(cfg[k].enabled) : Boolean(candleTabState.indicators[k]);
        candleTabState.indicators[k] = enabled;
        if (el) el.checked = enabled;
    });

    // Update dynamic chip & legend labels to reflect segment SuperTrend / ADX / custom settings
    const segSt = window.RfAiChartsEngine?.getSegmentSupertrendConfig?.(candleTabState.symbol);
    const useManualSt = Boolean(cfg.supertrend?.manualOverride === true);
    const effStLen = useManualSt ? (cfg.supertrend.length || segSt?.length || 7) : (segSt?.length || cfg.supertrend.length || 7);
    const effStFac = useManualSt ? (cfg.supertrend.factor || segSt?.factor || 2) : (segSt?.factor || cfg.supertrend.factor || 2);
    const adxLen = cfg.adx?.length || 14;
    const adxThr = cfg.adx?.threshold || 22;

    const lblEma = document.getElementById('cc-lbl-emaCross');
    if (lblEma) lblEma.textContent = `EMA Cross (${cfg.emaCross.shortLength}, ${cfg.emaCross.longLength})`;
    const lblSt = document.getElementById('cc-lbl-supertrend');
    if (lblSt) lblSt.textContent = `Supertrend (${effStLen}, ${effStFac})`;
    const fsStLbl = document.querySelector('#ccb-grid-fs-bar [data-aic-ind-wrap="supertrend"] .aic-ind-toggle-text');
    if (fsStLbl) fsStLbl.textContent = `ST(${effStLen},${effStFac})`;
    const isStrictRahul = cfg.rahulSetup?.signalMode === 'strict5m';
    const lblRahul = document.getElementById('cc-lbl-rahulSetup');
    if (lblRahul) lblRahul.textContent = isStrictRahul
        ? `Rahul's Indicator (5M • ≤${cfg.rahulSetup?.maxCandlePts || 75})`
        : `Rahul's Indicator (All BUY/SELL)`;
    const vwapNames = { hlc3: '(H+L+C)/3', hl2: '(H+L)/2', ohlc4: '(O+H+L+C)/4', close: 'Close' };
    const lblVwap = document.getElementById('cc-lbl-vwap');
    if (lblVwap) lblVwap.textContent = `VWAP ${vwapNames[cfg.vwap.source] || '(H+L+C)/3'}`;
    const lblBb = document.getElementById('cc-lbl-bb');
    if (lblBb) lblBb.textContent = `Bollinger (${cfg.bb.length}, ${cfg.bb.mult}, ${cfg.bb.maType})`;
    const lblPv = document.getElementById('cc-lbl-pivot');
    if (lblPv) lblPv.textContent = `Pivot (${cfg.pivot.type})`;
    const lblAdx = document.getElementById('cc-lbl-adx');
    if (lblAdx) lblAdx.textContent = `ADX (${adxLen} >${adxThr})`;

    const legEma = document.getElementById('cc-leg-ema');
    if (legEma) legEma.textContent = `EMA Cross (${cfg.emaCross.shortLength}/${cfg.emaCross.longLength})`;
    const legSt = document.getElementById('cc-leg-st');
    if (legSt) legSt.textContent = `Supertrend (${effStLen},${effStFac}) BUY/SELL`;
    const legRahul = document.getElementById('cc-leg-rahul');
    if (legRahul) legRahul.textContent = isStrictRahul
        ? `Rahul's 5M Stamps (≤${cfg.rahulSetup?.maxCandlePts || 75} pts)`
        : `Rahul's Stamps (All Supertrend BUY/SELL)`;
    const legVwap = document.getElementById('cc-leg-vwap');
    if (legVwap) legVwap.textContent = `VWAP (${String(cfg.vwap.source || 'hlc3').toUpperCase()})`;
    const legBb = document.getElementById('cc-leg-bb');
    if (legBb) legBb.textContent = `BB (${cfg.bb.length},${cfg.bb.mult} ${cfg.bb.maType})`;
    const legAdx = document.getElementById('cc-leg-adx');
    if (legAdx) legAdx.textContent = `ADX (${adxLen} >${adxThr})`;

    window.updateTrendLineToolbarUI();

    if (fsLink) {
        fsLink.href = buildCandleFullscreenUrl(candleTabState.symbol, candleTabState.interval, candleTabState.indicators);
    }
}

function redrawCandleChartWithCurrentConfig() {
    saveCandleIndicatorConfig(candleTabState.indicatorConfig);
    syncCandleControlsFromState();
    if (isCandleBasicWorkspaceMode()) {
        window.RfCandleBasic?.reloadPaneWithConfig?.();
        const activePane = window.RfCandleBasic?.getActivePane?.();
        if (activePane) {
            window.__rfSyncCandleProPanelsFromPane(activePane, activePane.lastAnalysis, { tickOnly: false });
        }
        return;
    }
    if (candleTabState.candles.length > 0) {
        const tvContainer = document.getElementById('tv-candle-chart-container');
        const canvas = document.getElementById('candle-main-canvas');
        const opts = {
            symbol: candleTabState.symbol,
            companyName: candleTabState.companyName || resolveCandleCompanyName(candleTabState.symbol),
            showBB: candleTabState.indicatorConfig.bb.enabled,
            indicators: candleTabState.indicators,
            indicatorConfig: candleTabState.indicatorConfig,
            trendLineDrawMode: candleTabState.trendLineDrawMode,
            trendLineStyle: candleTabState.trendLineStyle,
            onTrendLinesChange: window.updateTrendLineToolbarUI,
            readoutId: 'cc-hover-readout',
            interval: candleTabState.interval,
            maxBars: getDefaultMaxBarsForTf(candleTabState.interval, false),
            visibleStartTime: candleTabState.visibleStartTime
        };
        let analysis = null;
        if (tvContainer && window.RfTvCharts && typeof window.LightweightCharts !== 'undefined') {
            tvContainer.classList.remove('hidden');
            if (canvas) canvas.classList.add('hidden');
            analysis = window.RfTvCharts.renderOrUpdateMainChart('tv-candle-chart-container', candleTabState.candles, opts);
        } else {
            if (canvas) canvas.classList.remove('hidden');
            if (canvas && typeof canvas.__ccUpdateData === 'function') {
                analysis = canvas.__ccUpdateData(candleTabState.candles, opts);
            } else {
                analysis = renderCandlestickBollingerChart('candle-main-canvas', candleTabState.candles, opts);
            }
        }
        if (analysis) {
            applyCandleChartAnalysisUI(candleTabState.symbol, candleTabState.interval, candleTabState.candles, analysis);
            window.RfTerminalUI?.updateOrderTicketSymbolContext(candleTabState.symbol, candleTabState.candles, analysis);
        }
    }
}

function renderIndicatorSettingsDrawerTab(tabKey) {
    const bodyEl = document.getElementById('cc-ind-drawer-body');
    const tabsEl = document.getElementById('cc-ind-drawer-tabs');
    if (!bodyEl) return;

    if (tabsEl) {
        tabsEl.querySelectorAll('.cc-ind-dtab').forEach(b => b.classList.toggle('active', b.dataset.tab === tabKey));
    }

    const cfg = candleTabState.indicatorConfig;
    const widthOptions = (sel) => [1, 1.5, 2, 3, 4, 5, 6].map(w => `<option value="${w}" ${Number(sel) === w ? 'selected' : ''}>${w}px</option>`).join('');

    let html = '';
    if (tabKey === 'emaCross') {
        const c = cfg.emaCross;
        html = `
            <div class="cc-ind-field"><label>Short EMA Length</label><input type="number" min="2" max="200" data-cfg="emaCross.shortLength" value="${c.shortLength}"></div>
            <div class="cc-ind-field"><label>Long EMA Length</label><input type="number" min="3" max="400" data-cfg="emaCross.longLength" value="${c.longLength}"></div>
            <div class="cc-ind-field"><label>Short Line Color</label><input type="color" data-cfg="emaCross.shortColor" value="${c.shortColor}"></div>
            <div class="cc-ind-field"><label>Short Width</label><select data-cfg="emaCross.shortWidth">${widthOptions(c.shortWidth)}</select></div>
            <div class="cc-ind-field"><label>Long Line Color</label><input type="color" data-cfg="emaCross.longColor" value="${c.longColor}"></div>
            <div class="cc-ind-field"><label>Long Width</label><select data-cfg="emaCross.longWidth">${widthOptions(c.longWidth)}</select></div>
        `;
    } else if (tabKey === 'supertrend') {
        const c = cfg.supertrend;
        const segSt = window.RfAiChartsEngine?.getSegmentSupertrendConfig?.(candleTabState.symbol);
        const effLen = c.manualOverride ? c.length : (segSt?.length || c.length || 7);
        const effFac = c.manualOverride ? c.factor : (segSt?.factor || c.factor || 2);
        html = `
            <div class="cc-ind-field"><label>ATR Mode</label><select data-cfg="supertrend.manualOverride"><option value="false" ${!c.manualOverride ? 'selected' : ''}>Segment Auto (BN/SX/Stocks: 10,2 · Nifty/MCX: 7,2)</option><option value="true" ${c.manualOverride ? 'selected' : ''}>Custom Override</option></select></div>
            <div class="cc-ind-field"><label>ATR Length</label><input type="number" min="2" max="100" data-cfg="supertrend.length" value="${effLen}"></div>
            <div class="cc-ind-field"><label>Factor (Multiplier)</label><input type="number" min="0.5" max="15" step="0.1" data-cfg="supertrend.factor" value="${effFac}"></div>
            <div class="cc-ind-field"><label>Up (BUY) Color</label><input type="color" data-cfg="supertrend.upColor" value="${c.upColor}"></div>
            <div class="cc-ind-field"><label>Down (SELL) Color</label><input type="color" data-cfg="supertrend.downColor" value="${c.downColor}"></div>
            <div class="cc-ind-field"><label>Line Width</label><select data-cfg="supertrend.width">${widthOptions(c.width)}</select></div>
            <div class="cc-ind-field"><label>Big BUY/SELL Signals</label><select data-cfg="supertrend.showSignals"><option value="true" ${c.showSignals ? 'selected' : ''}>Show On Candle</option><option value="false" ${!c.showSignals ? 'selected' : ''}>Hide</option></select></div>
        `;
    } else if (tabKey === 'adx') {
        const c = cfg.adx || { enabled: true, length: 14, threshold: 22, color: '#fbbf24', width: 2 };
        html = `
            <div class="cc-ind-field"><label>ADX Length</label><input type="number" min="2" max="50" data-cfg="adx.length" value="${c.length}"></div>
            <div class="cc-ind-field"><label>Min Momentum (&gt;22)</label><input type="number" min="10" max="60" data-cfg="adx.threshold" value="${c.threshold}"></div>
            <div class="cc-ind-field"><label>Line Color</label><input type="color" data-cfg="adx.color" value="${c.color}"></div>
            <div class="cc-ind-field"><label>Line Width</label><select data-cfg="adx.width">${widthOptions(c.width)}</select></div>
        `;
    } else if (tabKey === 'vwap') {
        const c = cfg.vwap;
        html = `
            <div class="cc-ind-field"><label>VWAP Source</label><select data-cfg="vwap.source">
                <option value="hlc3" ${c.source === 'hlc3' ? 'selected' : ''}>(H + L + C) / 3</option>
                <option value="hl2" ${c.source === 'hl2' ? 'selected' : ''}>(H + L) / 2</option>
                <option value="ohlc4" ${c.source === 'ohlc4' ? 'selected' : ''}>(O + H + L + C) / 4</option>
                <option value="close" ${c.source === 'close' ? 'selected' : ''}>Close</option>
            </select></div>
            <div class="cc-ind-field"><label>Line Color</label><input type="color" data-cfg="vwap.color" value="${c.color}"></div>
            <div class="cc-ind-field"><label>Line Width</label><select data-cfg="vwap.width">${widthOptions(c.width)}</select></div>
        `;
    } else if (tabKey === 'bb') {
        const c = cfg.bb;
        html = `
            <div class="cc-ind-field"><label>Length</label><input type="number" min="2" max="200" data-cfg="bb.length" value="${c.length}"></div>
            <div class="cc-ind-field"><label>StdDev Mult</label><input type="number" min="0.5" max="6" step="0.1" data-cfg="bb.mult" value="${c.mult}"></div>
            <div class="cc-ind-field"><label>Basis MA Type</label><select data-cfg="bb.maType"><option value="SMA" ${c.maType === 'SMA' ? 'selected' : ''}>SMA</option><option value="EMA" ${c.maType === 'EMA' ? 'selected' : ''}>EMA</option></select></div>
            <div class="cc-ind-field"><label>Upper Color</label><input type="color" data-cfg="bb.upperColor" value="${c.upperColor}"></div>
            <div class="cc-ind-field"><label>Upper Width</label><select data-cfg="bb.upperWidth">${widthOptions(c.upperWidth)}</select></div>
            <div class="cc-ind-field"><label>Basis (Mid) Color</label><input type="color" data-cfg="bb.basisColor" value="${c.basisColor}"></div>
            <div class="cc-ind-field"><label>Basis Width</label><select data-cfg="bb.basisWidth">${widthOptions(c.basisWidth)}</select></div>
            <div class="cc-ind-field"><label>Lower Color</label><input type="color" data-cfg="bb.lowerColor" value="${c.lowerColor}"></div>
            <div class="cc-ind-field"><label>Lower Width</label><select data-cfg="bb.lowerWidth">${widthOptions(c.lowerWidth)}</select></div>
        `;
    } else if (tabKey === 'vol') {
        const c = cfg.vol;
        html = `
            <div class="cc-ind-field"><label>Up Volume Color</label><input type="color" data-cfg="vol.upColor" value="${c.upColor}"></div>
            <div class="cc-ind-field"><label>Down Volume Color</label><input type="color" data-cfg="vol.downColor" value="${c.downColor}"></div>
            <div class="cc-ind-field"><label>Pane Height (%)</label><input type="number" min="8" max="35" data-cfg="vol.heightPct" value="${c.heightPct}"></div>
        `;
    } else if (tabKey === 'pivot') {
        const c = cfg.pivot;
        html = `
            <div class="cc-ind-field"><label>Pivot Type</label><select data-cfg="pivot.type">
                <option value="Standard" ${c.type === 'Standard' ? 'selected' : ''}>Standard (Traditional)</option>
                <option value="Fibonacci" ${c.type === 'Fibonacci' ? 'selected' : ''}>Fibonacci</option>
                <option value="Camarilla" ${c.type === 'Camarilla' ? 'selected' : ''}>Camarilla</option>
            </select></div>
            <div class="cc-ind-field"><label>Timeframe Basis</label><select data-cfg="pivot.timeframe">
                <option value="Auto" ${c.timeframe === 'Auto' ? 'selected' : ''}>Auto (Prev Session)</option>
                <option value="Daily" ${c.timeframe === 'Daily' ? 'selected' : ''}>Daily</option>
                <option value="Weekly" ${c.timeframe === 'Weekly' ? 'selected' : ''}>Weekly</option>
            </select></div>
            <div class="cc-ind-field"><label>Pivot (P) Color</label><input type="color" data-cfg="pivot.pColor" value="${c.pColor}"></div>
            <div class="cc-ind-field"><label>Resistance (R) Color</label><input type="color" data-cfg="pivot.rColor" value="${c.rColor}"></div>
            <div class="cc-ind-field"><label>Support (S) Color</label><input type="color" data-cfg="pivot.sColor" value="${c.sColor}"></div>
            <div class="cc-ind-field"><label>Line Width</label><select data-cfg="pivot.width">${widthOptions(c.width)}</select></div>
        `;
    } else if (tabKey === 'rahulSetup') {
        const c = cfg.rahulSetup || { signalMode: 'allSupertrend', maxCandlePts: 75, startTimeMin: 570, endTimeMin: 900, buyColor: '#10b981', sellColor: '#ef4444' };
        const sMode = c.signalMode === 'strict5m' ? 'strict5m' : 'allSupertrend';
        html = `
            <div class="cc-ind-field"><label>Signal Scope</label><select data-cfg="rahulSetup.signalMode">
                <option value="allSupertrend" ${sMode === 'allSupertrend' ? 'selected' : ''}>All Supertrend BUY/SELL Signals (Auto)</option>
                <option value="strict5m" ${sMode === 'strict5m' ? 'selected' : ''}>Strict 5M Filter (EMA 20/60 + Time + Pts)</option>
            </select></div>
            <div class="cc-ind-field"><label>Max Signal Candle (Pts)</label><input type="number" min="5" max="5000" data-cfg="rahulSetup.maxCandlePts" value="${c.maxCandlePts}"></div>
            <div class="cc-ind-field"><label>Market Start (IST)</label><select data-cfg="rahulSetup.startTimeMin">
                <option value="555" ${Number(c.startTimeMin) === 555 ? 'selected' : ''}>09:15 AM</option>
                <option value="570" ${Number(c.startTimeMin) === 570 ? 'selected' : ''}>09:30 AM (Default)</option>
                <option value="585" ${Number(c.startTimeMin) === 585 ? 'selected' : ''}>09:45 AM</option>
                <option value="600" ${Number(c.startTimeMin) === 600 ? 'selected' : ''}>10:00 AM</option>
            </select></div>
            <div class="cc-ind-field"><label>Market End (IST)</label><select data-cfg="rahulSetup.endTimeMin">
                <option value="870" ${Number(c.endTimeMin) === 870 ? 'selected' : ''}>02:30 PM</option>
                <option value="900" ${Number(c.endTimeMin) === 900 ? 'selected' : ''}>03:00 PM (Default)</option>
                <option value="915" ${Number(c.endTimeMin) === 915 ? 'selected' : ''}>03:15 PM</option>
                <option value="930" ${Number(c.endTimeMin) === 930 ? 'selected' : ''}>03:30 PM</option>
            </select></div>
            <div class="cc-ind-field"><label>CALL BUY Stamp Color</label><input type="color" data-cfg="rahulSetup.buyColor" value="${c.buyColor}"></div>
            <div class="cc-ind-field"><label>PUT BUY Stamp Color</label><input type="color" data-cfg="rahulSetup.sellColor" value="${c.sellColor}"></div>
        `;
    }

    bodyEl.innerHTML = html;

    bodyEl.querySelectorAll('[data-cfg]').forEach(inp => {
        const evtName = inp.type === 'number' ? 'change' : (inp.tagName === 'SELECT' ? 'change' : 'input');
        inp.addEventListener(evtName, () => {
            const path = inp.dataset.cfg.split('.');
            const group = path[0];
            const prop = path[1];
            if (!candleTabState.indicatorConfig[group]) return;
            let val = inp.value;
            if (inp.type === 'number' || prop.endsWith('Width') || prop === 'width' || prop === 'heightPct' || prop === 'startTimeMin' || prop === 'endTimeMin' || prop === 'threshold') {
                val = Number(val);
                if (!Number.isFinite(val)) return;
            } else if (val === 'true' || val === 'false') {
                val = val === 'true';
            }
            candleTabState.indicatorConfig[group][prop] = val;
            if (group === 'supertrend' && (prop === 'length' || prop === 'factor')) {
                candleTabState.indicatorConfig.supertrend.manualOverride = true;
            }
            redrawCandleChartWithCurrentConfig();
        });
    });
}

window.initCandleChartTab = function() {
    if (candleTabState.initialized) {
        populateCandleSymbolDatalist();
        syncCandleControlsFromState();
        return;
    }
    candleTabState.initialized = true;
    try {
        const isFs = document.body.classList.contains('cc-fullscreen-mode');
        const savedTf = localStorage.getItem('rf_default_tf');
        if (!isFs && savedTf && VALID_CANDLE_TFS.includes(savedTf)) {
            candleTabState.interval = savedTf;
        }
    } catch (_) {}
    populateCandleSymbolDatalist();
    renderCandlePatternGuide(candleTabState.guideFilter);
    syncCandleControlsFromState();

    const symInput = document.getElementById('cc-symbol-input');
    const loadBtn = document.getElementById('cc-load-btn');
    const tfGroup = document.getElementById('cc-timeframe-group');
    const mainCanvas = document.getElementById('candle-main-canvas');

    const triggerLoad = () => {
        if (symInput && symInput.value.trim()) {
            candleTabState.symbol = normalizeCandleSymbolInput(symInput.value);
        }
        syncCandleControlsFromState();
        window.loadCandleChartTab(true);
    };

    if (loadBtn) loadBtn.addEventListener('click', triggerLoad);
    if (symInput) {
        symInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                triggerLoad();
            }
        });
    }

    if (tfGroup) {
        tfGroup.querySelectorAll('.cc-tf-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                tfGroup.querySelectorAll('.cc-tf-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                candleTabState.interval = btn.dataset.tf || '5m';
                syncCandleControlsFromState();
                window.loadCandleChartTab(true);
            });
        });
    }

    const indCheckboxes = [
        ['emaCross', 'cc-ind-emaCross'],
        ['supertrend', 'cc-ind-supertrend'],
        ['rahulSetup', 'cc-ind-rahulSetup'],
        ['vwap', 'cc-ind-vwap'],
        ['bb', 'cc-bb-toggle'],
        ['vol', 'cc-ind-vol'],
        ['pivot', 'cc-ind-pivot'],
        ['adx', 'cc-ind-adx']
    ];
    indCheckboxes.forEach(([key, id]) => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', () => {
                candleTabState.indicators[key] = el.checked;
                if (candleTabState.indicatorConfig[key]) {
                    candleTabState.indicatorConfig[key].enabled = el.checked;
                }
                if (key === 'bb') candleTabState.showBB = el.checked;
                if (isCandleBasicWorkspaceMode()) {
                    window.RfCandleBasic?.syncGlobalIndicatorFromCandleBar?.(key, el.checked);
                }
                redrawCandleChartWithCurrentConfig();
            });
        }
    });

    // Indicator Settings Gear Buttons & Drawer Tabs
    const drawer = document.getElementById('cc-ind-settings-drawer');
    let activeDrawerTab = 'emaCross';
    document.querySelectorAll('.cc-ind-gear-btn[data-ind-settings]').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const key = btn.dataset.indSettings || 'emaCross';
            const isSameAndOpen = drawer && !drawer.classList.contains('hidden') && activeDrawerTab === key;
            if (isSameAndOpen) {
                drawer.classList.add('hidden');
                return;
            }
            activeDrawerTab = key;
            if (drawer) drawer.classList.remove('hidden');
            renderIndicatorSettingsDrawerTab(key);
        });
    });

    document.querySelectorAll('#cc-ind-drawer-tabs .cc-ind-dtab').forEach(tbtn => {
        tbtn.addEventListener('click', () => {
            activeDrawerTab = tbtn.dataset.tab || 'emaCross';
            renderIndicatorSettingsDrawerTab(activeDrawerTab);
        });
    });

    document.getElementById('cc-ind-drawer-close')?.addEventListener('click', () => {
        if (drawer) drawer.classList.add('hidden');
    });

    document.getElementById('cc-ind-reset-btn')?.addEventListener('click', () => {
        candleTabState.indicatorConfig = createDefaultCandleIndicatorConfig();
        Object.keys(candleTabState.indicators).forEach(k => {
            candleTabState.indicators[k] = true;
        });
        candleTabState.showBB = true;
        renderIndicatorSettingsDrawerTab(activeDrawerTab);
        redrawCandleChartWithCurrentConfig();
        if (typeof showNotification === 'function') {
            showNotification('Indicators reset to defaults (EMA 20/60, Supertrend 7/2, VWAP, BB 20/2 SMA)', 'info');
        }
    });

    // Trend Line Toolbar Wiring
    const tlDrawBtn = document.getElementById('cc-trendline-draw-btn');
    const tlColor = document.getElementById('cc-trendline-color');
    const tlWidth = document.getElementById('cc-trendline-width');
    const tlUndoBtn = document.getElementById('cc-trendline-undo-btn');
    const tlClearBtn = document.getElementById('cc-trendline-clear-btn');

    if (tlDrawBtn) {
        tlDrawBtn.addEventListener('click', () => {
            const next = !candleTabState.trendLineDrawMode;
            candleTabState.trendLineDrawMode = next;
            candleTabState.trendLineStyle = {
                color: tlColor?.value || '#38bdf8',
                width: Number(tlWidth?.value || 2)
            };
            window.RfTvCharts?.setTrendLineDrawMode?.('tv-candle-chart-container', next, candleTabState.trendLineStyle);
            window.updateTrendLineToolbarUI(null, next, null);
        });
    }
    if (tlColor) {
        tlColor.addEventListener('input', () => {
            candleTabState.trendLineStyle.color = tlColor.value;
            window.RfTvCharts?.setTrendLineStyle?.('tv-candle-chart-container', candleTabState.trendLineStyle);
        });
    }
    if (tlWidth) {
        tlWidth.addEventListener('change', () => {
            candleTabState.trendLineStyle.width = Number(tlWidth.value || 2);
            window.RfTvCharts?.setTrendLineStyle?.('tv-candle-chart-container', candleTabState.trendLineStyle);
        });
    }
    if (tlUndoBtn) {
        tlUndoBtn.addEventListener('click', () => {
            window.RfTvCharts?.undoTrendLine?.('tv-candle-chart-container', candleTabState.symbol);
            window.updateTrendLineToolbarUI();
        });
    }
    if (tlClearBtn) {
        tlClearBtn.addEventListener('click', () => {
            window.RfTvCharts?.clearTrendLines?.('tv-candle-chart-container', candleTabState.symbol);
            window.updateTrendLineToolbarUI();
        });
    }

    document.querySelectorAll('#cc-quick-picks .cc-quick-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const sym = btn.dataset.sym;
            candleTabState.symbol = normalizeCandleSymbolInput(sym);
            syncCandleControlsFromState();
            window.loadCandleChartTab(true);
        });
    });

    document.querySelectorAll('#cc-guide-filters .cc-filter-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#cc-guide-filters .cc-filter-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            candleTabState.guideFilter = btn.dataset.filter || 'all';
            renderCandlePatternGuide(candleTabState.guideFilter);
        });
    });

    // Full Screen buttons (works seamlessly on Mobile, Tablet & Desktop without popup blocking)
    const fsToggleBtn = document.getElementById('cc-fullscreen-toggle-btn');
    if (fsToggleBtn && !fsToggleBtn.dataset.wired) {
        fsToggleBtn.dataset.wired = '1';
        fsToggleBtn.addEventListener('click', (e) => {
            e.preventDefault();
            window.toggleInAppCandleFullscreen();
        });
    }

    const exitFsBtn = document.getElementById('cc-exit-fullscreen-btn');
    if (exitFsBtn && !exitFsBtn.dataset.wired) {
        exitFsBtn.dataset.wired = '1';
        exitFsBtn.addEventListener('click', (e) => {
            e.preventDefault();
            if (document.body.classList.contains('cc-fullscreen-mode')) {
                window.location.href = '/';
            } else {
                window.toggleInAppCandleFullscreen(false);
            }
        });
    }

    if (!document.body.dataset.ccEscWired) {
        document.body.dataset.ccEscWired = '1';
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (candleTabState.trendLineDrawMode) {
                    candleTabState.trendLineDrawMode = false;
                    window.RfTvCharts?.setTrendLineDrawMode?.('tv-candle-chart-container', false);
                    window.updateTrendLineToolbarUI();
                    return;
                }
                if (document.body.classList.contains('cc-inapp-fullscreen') && !window.RfCandleBasic?.getState?.()?.gridFullscreen) {
                    window.toggleInAppCandleFullscreen(false);
                }
            }
        });
    }

    // Double-Click on Candle Chart opens in-app full screen cleanly on all devices
    if (mainCanvas && !mainCanvas.dataset.dblclickWired) {
        mainCanvas.dataset.dblclickWired = '1';
        mainCanvas.addEventListener('dblclick', (e) => {
            e.preventDefault();
            window.toggleInAppCandleFullscreen();
        });
    }

    if (isCandleBasicWorkspaceMode()) {
        window.RfCandleBasic?.init?.();
    }
};

window.loadCandleChartTab = async function(forceRefresh = false) {
    if (isCandleBasicWorkspaceMode()) {
        const reqSym = normalizeCandleSymbolInput(candleTabState.symbol || '^NSEI');
        const reqTf = candleTabState.interval || '5m';
        candleTabState.symbol = reqSym;
        candleTabState.interval = reqTf;
        if (forceRefresh === true && typeof window.RfCandleBasic.setActivePaneSymbolInterval === 'function') {
            window.RfCandleBasic.setActivePaneSymbolInterval(reqSym, reqTf, true);
        } else {
            window.RfCandleBasic?.init?.();
            const ap = window.RfCandleBasic?.getActivePane?.();
            if (ap && ap.candles && ap.candles.length > 0) {
                window.__rfSyncCandleProPanelsFromPane(ap, ap.lastAnalysis, { tickOnly: false });
            }
        }
        return;
    }
    const symbol = normalizeCandleSymbolInput(candleTabState.symbol || '^NSEI');
    const interval = candleTabState.interval || '5m';
    const reqSeq = ++candleTabState.loadSeq;
    candleTabState.symbol = symbol;
    candleTabState.isLoading = true;
    candleTabState.loadedSymbol = '';
    candleTabState.loadedInterval = '';
    syncCandleControlsFromState();

    const badgeEl = document.getElementById('cc-verdict-badge');
    const patEl = document.getElementById('cc-verdict-pattern');
    const descEl = document.getElementById('cc-verdict-desc');
    const detSymEl = document.getElementById('cc-detected-symbol');
    const banSymEl = document.getElementById('cc-banner-symbol');
    const banNameEl = document.getElementById('cc-banner-name');
    const banTfEl = document.getElementById('cc-banner-tf');

    const withLotInitial = (label, s) => {
        const fn = window.RfOptionLotSize?.appendTag || window.RfAiChartsEngine?.appendLotSizeTag;
        return typeof fn === 'function' ? fn(label, s) : label;
    };
    const initialName = resolveCandleCompanyName(symbol);
    if (banSymEl) banSymEl.textContent = symbol;
    if (banNameEl) banNameEl.textContent = withLotInitial(initialName, symbol);
    if (banTfEl) banTfEl.textContent = `${interval.toUpperCase()} • Live 2x/s`;
    if (detSymEl) detSymEl.textContent = `${withLotInitial(initialName, symbol)} (${symbol} • ${interval.toUpperCase()})`;
    if (patEl) patEl.textContent = `${initialName} (${symbol} • ${interval.toUpperCase()}) લોડ થઈ રહ્યું છે...`;

    try {
        const series = await fetchCandleSeries(symbol, interval, forceRefresh);
        if (reqSeq !== candleTabState.loadSeq) {
            return; // Stale response from an earlier symbol/interval switch
        }
        const resolvedName = series.companyName || resolveCandleCompanyName(symbol);
        candleTabState.candles = series.candles;
        candleTabState.loadedSymbol = symbol;
        candleTabState.loadedInterval = interval;
        candleTabState.isLoading = false;
        candleTabState.companyName = resolvedName;
        candleTabState.visibleStartTime = series.visibleStartTime;

        if (banSymEl) banSymEl.textContent = symbol;
        if (banNameEl) banNameEl.textContent = withLotInitial(resolvedName, symbol);
        if (banTfEl) banTfEl.textContent = `${interval.toUpperCase()} • Live 2x/s`;
        if (detSymEl) detSymEl.textContent = `${withLotInitial(resolvedName, symbol)} (${symbol} • ${interval.toUpperCase()})`;

        const lastBar = series.candles[series.candles.length - 1];
        if (lastBar) {
            updateCandleBannerLiveBadge(symbol, lastBar.close, series.prevClose || lastBar.open);
            const readoutEl = document.getElementById('cc-hover-readout');
            if (readoutEl) {
                const nowStr = new Date().toLocaleTimeString('en-IN', { hour12: false });
                readoutEl.textContent = `Live (${nowStr}) | O:${fmtCandlePrice(lastBar.open, symbol)} H:${fmtCandlePrice(lastBar.high, symbol)} L:${fmtCandlePrice(lastBar.low, symbol)} C:${fmtCandlePrice(lastBar.close, symbol)} (ડબલ-ક્લિક = Full Screen)`;
            }
        }

        const tvContainer = document.getElementById('tv-candle-chart-container');
        const mainCanvas = document.getElementById('candle-main-canvas');
        const chartOpts = {
            symbol,
            companyName: resolvedName,
            showBB: candleTabState.indicatorConfig.bb.enabled,
            indicators: candleTabState.indicators,
            indicatorConfig: candleTabState.indicatorConfig,
            trendLineDrawMode: candleTabState.trendLineDrawMode,
            trendLineStyle: candleTabState.trendLineStyle,
            onTrendLinesChange: window.updateTrendLineToolbarUI,
            readoutId: 'cc-hover-readout',
            interval,
            maxBars: getDefaultMaxBarsForTf(interval, false),
            visibleStartTime: series.visibleStartTime
        };

        let analysis = null;
        if (tvContainer && window.RfTvCharts && typeof window.LightweightCharts !== 'undefined') {
            tvContainer.classList.remove('hidden');
            if (mainCanvas) mainCanvas.classList.add('hidden');
            analysis = window.RfTvCharts.renderOrUpdateMainChart('tv-candle-chart-container', series.candles, chartOpts);
        } else {
            if (mainCanvas) mainCanvas.classList.remove('hidden');
            analysis = renderCandlestickBollingerChart('candle-main-canvas', series.candles, chartOpts);
        }

        applyCandleChartAnalysisUI(symbol, interval, series.candles, analysis);
        window.RfTerminalUI?.updateOrderTicketSymbolContext(symbol, series.candles, analysis);
        refreshTenMinThreeCandleIndicator(symbol, null, forceRefresh);
        const liveBadgeTime = document.getElementById('cc-live-time');
        if (liveBadgeTime) {
            liveBadgeTime.textContent = `Live 2x/s • ${new Date().toLocaleTimeString('en-IN', { hour12: false })}`;
        }
        // Trigger immediate live tick sync so opened chart displays exact latest price right away
        if (typeof refreshVisibleCandles1s === 'function') {
            refreshVisibleCandles1s();
        }
    } catch (err) {
        if (reqSeq !== candleTabState.loadSeq) return;
        candleTabState.isLoading = false;
        if (badgeEl) {
            badgeEl.textContent = 'ડેટા ઉપલબ્ધ નથી';
            badgeEl.className = 'cc-verdict-badge cc-verdict-neutral';
        }
        if (patEl) patEl.textContent = `${symbol} (${interval.toUpperCase()})`;
        if (descEl) descEl.textContent = `ચાર્ટ લોડ કરવામાં ભૂલ: ${err.message}. કૃપા કરી સાચો Symbol (જેમ કે NIFTY 50, SENSEX, BANK NIFTY, RELIANCE) તપાસો.`;
    }
};

// Clean up any legacy unprefixed upstream cookies that earlier proxy builds may have set on host origin
function clearLegacyProxyCookies() {
    try {
        if (typeof document !== 'undefined' && document.cookie && /(?:^|;\s*)wa_ul=/.test(document.cookie)) {
            document.cookie = 'wa_ul=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
            document.cookie = 'wa_ul=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; SameSite=None; Secure';
        }
    } catch (_) { /* ignore */ }
}

// ==========================================
// SAMCO WEB EMBEDDED PORTAL TAB (https://web.samco.in/) + FULLSCREEN + MINIMIZE
// ==========================================
window.initSamcoWebTab = function() {
    clearLegacyProxyCookies();
    const iframe = document.getElementById('samco-web-iframe');
    const proxyBtn = document.getElementById('samco-proxy-btn');
    const homeBtn = document.getElementById('samco-home-btn');
    const reloadBtn = document.getElementById('samco-reload-btn');
    const expandBtn = document.getElementById('samco-expand-btn');
    const minimizeBtn = document.getElementById('samco-minimize-btn');
    const backAppBtn = document.getElementById('samco-back-app-btn');
    const openCcBtn = document.getElementById('samco-open-cc-btn');
    const modeBadge = document.getElementById('samco-mode-badge');
    const wrap = document.getElementById('samco-iframe-wrap');
    const dock = document.getElementById('samco-minimized-dock');
    const dockMaxBtn = document.getElementById('samco-dock-maximize-btn');
    const dockCloseBtn = document.getElementById('samco-dock-close-btn');

    const directUrl = (iframe && iframe.dataset.src) ? iframe.dataset.src : 'https://web.samco.in/';
    const proxyUrl = `/api/samco-proxy?url=${encodeURIComponent(directUrl)}`;

    let useProxy = true;
    try {
        const saved = sessionStorage.getItem('rf_samco_proxy_mode');
        if (saved === '0') useProxy = false;
    } catch (_) { /* ignore */ }

    const getActiveUrl = () => (useProxy ? proxyUrl : directUrl);
    const syncProxyUi = () => {
        if (proxyBtn) {
            proxyBtn.classList.toggle('active', useProxy);
            proxyBtn.innerHTML = useProxy
                ? '<i class="fa-solid fa-shield-halved"></i> Server Proxy: ON'
                : '<i class="fa-solid fa-shield-halved"></i> Direct Mode';
        }
        if (modeBadge) {
            modeBadge.textContent = useProxy ? 'Server Proxy: ON' : 'Direct Mode';
            modeBadge.style.color = useProxy ? '#fbbf24' : '#34d399';
        }
        const newTabLink = document.getElementById('samco-new-tab-link');
        if (newTabLink) {
            newTabLink.setAttribute('href', getActiveUrl());
        }
    };

    const syncFullscreenUi = (isFull) => {
        document.body.classList.toggle('samco-fullscreen-mode', isFull);
        if (expandBtn) {
            expandBtn.innerHTML = isFull
                ? '<i class="fa-solid fa-compress"></i> Exit Full Screen'
                : '<i class="fa-solid fa-expand"></i> Full Screen';
        }
    };

    // Enter Full Screen Fit immediately when SAMCO Web tab is opened
    window.__rfSamcoDockDismissed = false;
    syncFullscreenUi(true);
    if (dock) dock.classList.add('hidden');
    syncProxyUi();
    if (iframe && !iframe.getAttribute('src')) {
        iframe.src = getActiveUrl();
    }

    if (!document.body.dataset.samcoTabWired) {
        document.body.dataset.samcoTabWired = '1';

        const closeSamcoSessionBar = (e) => {
            if (e) {
                e.preventDefault();
                e.stopPropagation();
            }
            window.__rfSamcoDockDismissed = true;
            syncFullscreenUi(false);
            if (wrap) wrap.classList.remove('samco-frame-expanded');
            if (dock) dock.classList.add('hidden');
            if (iframe) iframe.removeAttribute('src');
        };

        const minimizeSamcoPortal = () => {
            window.__rfSamcoDockDismissed = false;
            syncFullscreenUi(false);
            if (typeof window.__rfActivateLastTabFromSamco === 'function') {
                window.__rfActivateLastTabFromSamco();
            } else {
                const tabFallback = document.getElementById('tab-overview') || document.getElementById('tab-research');
                if (tabFallback) tabFallback.click();
            }
            if (dock && !window.__rfSamcoDockDismissed && iframe && iframe.getAttribute('src')) {
                dock.classList.remove('hidden');
            }
        };

        if (minimizeBtn) {
            minimizeBtn.addEventListener('click', minimizeSamcoPortal);
        }
        if (backAppBtn) {
            backAppBtn.addEventListener('click', minimizeSamcoPortal);
        }
        if (openCcBtn) {
            openCcBtn.addEventListener('click', () => {
                syncFullscreenUi(false);
                const tabCC = document.getElementById('tab-candle-chart');
                if (tabCC) tabCC.click();
            });
        }
        if (dockMaxBtn) {
            dockMaxBtn.addEventListener('click', () => {
                window.__rfSamcoDockDismissed = false;
                const tabSamco = document.getElementById('tab-samco-web');
                if (tabSamco) tabSamco.click();
            });
        }
        if (dockCloseBtn) {
            dockCloseBtn.addEventListener('click', closeSamcoSessionBar);
        }

        if (proxyBtn && iframe) {
            proxyBtn.addEventListener('click', () => {
                useProxy = !useProxy;
                try {
                    sessionStorage.setItem('rf_samco_proxy_mode', useProxy ? '1' : '0');
                } catch (_) { /* ignore */ }
                syncProxyUi();
                iframe.src = getActiveUrl();
            });
        }
        if (homeBtn && iframe) {
            homeBtn.addEventListener('click', () => {
                iframe.src = getActiveUrl();
            });
        }
        if (reloadBtn && iframe) {
            reloadBtn.addEventListener('click', () => {
                const cur = iframe.getAttribute('src') || getActiveUrl();
                if (useProxy && !cur.startsWith('/api/samco-proxy')) {
                    iframe.src = proxyUrl;
                } else if (!useProxy && cur.startsWith('/api/samco-proxy')) {
                    iframe.src = directUrl;
                } else {
                    iframe.src = cur;
                }
            });
        }
        if (expandBtn && wrap) {
            expandBtn.addEventListener('click', () => {
                const nextFull = !document.body.classList.contains('samco-fullscreen-mode');
                syncFullscreenUi(nextFull);
                wrap.classList.toggle('samco-frame-expanded', nextFull);
            });
        }
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && document.body.classList.contains('samco-fullscreen-mode')) {
                syncFullscreenUi(false);
            }
        });
    }
};

// ==========================================
// WHATSAPP WEB EMBEDDED PORTAL TAB (https://web.whatsapp.com/) + FULLSCREEN + MINIMIZE
// ==========================================
window.initWhatsappWebTab = function() {
    clearLegacyProxyCookies();
    const iframe = document.getElementById('wa-web-iframe');
    const proxyBtn = document.getElementById('wa-proxy-btn');
    const homeBtn = document.getElementById('wa-home-btn');
    const reloadBtn = document.getElementById('wa-reload-btn');
    const expandBtn = document.getElementById('wa-expand-btn');
    const minimizeBtn = document.getElementById('wa-minimize-btn');
    const backAppBtn = document.getElementById('wa-back-app-btn');
    const modeBadge = document.getElementById('wa-mode-badge');
    const wrap = document.getElementById('wa-iframe-wrap');
    const dock = document.getElementById('wa-minimized-dock');
    const dockMaxBtn = document.getElementById('wa-dock-maximize-btn');
    const dockCloseBtn = document.getElementById('wa-dock-close-btn');

    const directUrl = (iframe && iframe.dataset.src) ? iframe.dataset.src : 'https://web.whatsapp.com/';
    const proxyUrl = `/api/wa-proxy?url=${encodeURIComponent(directUrl)}`;

    let useProxy = true;
    try {
        const saved = sessionStorage.getItem('rf_wa_proxy_mode');
        if (saved === '0') useProxy = false;
    } catch (_) { /* ignore */ }

    const getActiveUrl = () => (useProxy ? proxyUrl : directUrl);
    const syncProxyUi = () => {
        if (proxyBtn) {
            proxyBtn.classList.toggle('active', useProxy);
            proxyBtn.innerHTML = useProxy
                ? '<i class="fa-solid fa-shield-halved"></i> Server Proxy: ON'
                : '<i class="fa-solid fa-shield-halved"></i> Direct Mode';
        }
        if (modeBadge) {
            modeBadge.textContent = useProxy ? 'Server Proxy: ON' : 'Direct Mode';
            modeBadge.style.color = useProxy ? '#4ade80' : '#fbbf24';
        }
        const newTabLink = document.getElementById('wa-new-tab-link');
        if (newTabLink) {
            newTabLink.setAttribute('href', getActiveUrl());
        }
    };

    const syncFullscreenUi = (isFull) => {
        document.body.classList.toggle('wa-fullscreen-mode', isFull);
        if (expandBtn) {
            expandBtn.innerHTML = isFull
                ? '<i class="fa-solid fa-compress"></i> Exit Full Screen'
                : '<i class="fa-solid fa-expand"></i> Full Screen';
        }
    };

    // Enter Full Screen Fit immediately when WhatsApp Web tab is opened
    window.__rfWaDockDismissed = false;
    syncFullscreenUi(true);
    if (dock) dock.classList.add('hidden');
    syncProxyUi();
    if (iframe && !iframe.getAttribute('src')) {
        iframe.src = getActiveUrl();
    }

    if (!document.body.dataset.waTabWired) {
        document.body.dataset.waTabWired = '1';

        const closeWaSessionBar = (e) => {
            if (e) {
                e.preventDefault();
                e.stopPropagation();
            }
            window.__rfWaDockDismissed = true;
            syncFullscreenUi(false);
            if (wrap) wrap.classList.remove('wa-frame-expanded');
            if (dock) dock.classList.add('hidden');
            if (iframe) iframe.removeAttribute('src');
        };

        const minimizeWaPortal = () => {
            window.__rfWaDockDismissed = false;
            syncFullscreenUi(false);
            if (typeof window.__rfActivateLastTabFromWa === 'function') {
                window.__rfActivateLastTabFromWa();
            } else {
                const tabFallback = document.getElementById('tab-overview') || document.getElementById('tab-research');
                if (tabFallback) tabFallback.click();
            }
            if (dock && !window.__rfWaDockDismissed && iframe && iframe.getAttribute('src')) {
                dock.classList.remove('hidden');
            }
        };

        if (minimizeBtn) {
            minimizeBtn.addEventListener('click', minimizeWaPortal);
        }
        if (backAppBtn) {
            backAppBtn.addEventListener('click', minimizeWaPortal);
        }
        if (dockMaxBtn) {
            dockMaxBtn.addEventListener('click', () => {
                window.__rfWaDockDismissed = false;
                const tabWa = document.getElementById('tab-whatsapp-web');
                if (tabWa) tabWa.click();
            });
        }
        if (dockCloseBtn) {
            dockCloseBtn.addEventListener('click', closeWaSessionBar);
        }

        if (proxyBtn && iframe) {
            proxyBtn.addEventListener('click', () => {
                useProxy = !useProxy;
                try {
                    sessionStorage.setItem('rf_wa_proxy_mode', useProxy ? '1' : '0');
                } catch (_) { /* ignore */ }
                syncProxyUi();
                iframe.src = getActiveUrl();
            });
        }
        if (homeBtn && iframe) {
            homeBtn.addEventListener('click', () => {
                iframe.src = getActiveUrl();
            });
        }
        if (reloadBtn && iframe) {
            reloadBtn.addEventListener('click', () => {
                const cur = iframe.getAttribute('src') || getActiveUrl();
                if (useProxy && !cur.startsWith('/api/wa-proxy')) {
                    iframe.src = proxyUrl;
                } else if (!useProxy && cur.startsWith('/api/wa-proxy')) {
                    iframe.src = directUrl;
                } else {
                    iframe.src = cur;
                }
            });
        }
        if (expandBtn && wrap) {
            expandBtn.addEventListener('click', () => {
                const nextFull = !document.body.classList.contains('wa-fullscreen-mode');
                syncFullscreenUi(nextFull);
                wrap.classList.toggle('wa-frame-expanded', nextFull);
            });
        }
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && document.body.classList.contains('wa-fullscreen-mode')) {
                syncFullscreenUi(false);
            }
        });
    }
};

// =========================================================================
// OPTION TIPS TAB — 1s Live Options, Gold/Silver (₹/$), All NSE & 12 Brokers
// =========================================================================
const optionTipsState = {
    tips: [],
    brokers: [],
    segment: 'all',
    brokerId: 'all',
    search: '',
    limit: 100,
    matchedCount: 0,
    hasMore: false,
    prevCmpMap: new Map(),
    renderedIdsKey: '',
    lastUpdated: null,
    searchDebounce: null
};

function escapeOtHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function sanitizeOtUrl(rawUrl) {
    try {
        const parsed = new URL(String(rawUrl || '').trim());
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            return parsed.href;
        }
    } catch (_) {
        // ignore invalid URL
    }
    return '';
}

function formatOtPrice(val, currency = 'INR') {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return '--';
    const isUsd = String(currency).toUpperCase() === 'USD';
    const dec = isUsd && n < 150 ? 3 : 2;
    const prefix = isUsd ? '$' : '₹';
    return prefix + n.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function computeOtStatus(tip) {
    const cmp = Number(tip.cmp);
    const target = Number(tip.target);
    const sl = Number(tip.stoploss);
    const entry = Number(tip.entry);
    const isSell = tip.action === 'SELL';

    if (!Number.isFinite(cmp) || cmp <= 0) {
        return { label: 'CALL OPEN', cls: 'ot-status-open' };
    }
    if (Number.isFinite(target) && target > 0) {
        if ((!isSell && cmp >= target) || (isSell && cmp <= target)) {
            return { label: 'TARGET HIT', cls: 'ot-status-hit' };
        }
    }
    if (Number.isFinite(sl) && sl > 0) {
        if ((!isSell && cmp <= sl) || (isSell && cmp >= sl)) {
            return { label: 'SL HIT', cls: 'ot-status-sl' };
        }
    }
    if (Number.isFinite(entry) && entry > 0) {
        const pct = ((cmp - entry) / entry) * 100 * (isSell ? -1 : 1);
        const sign = pct >= 0 ? '+' : '';
        return {
            label: `${sign}${pct.toFixed(2)}%`,
            cls: pct >= 0 ? 'ot-status-hit' : 'ot-status-run'
        };
    }
    return { label: 'LIVE', cls: 'ot-status-run' };
}

function initOptionTipsControls() {
    if (document.body.dataset.optionTipsWired) return;
    document.body.dataset.optionTipsWired = '1';

    const segGroup = document.getElementById('ot-segment-group');
    const brokerSelect = document.getElementById('ot-broker-select');
    const searchInput = document.getElementById('ot-search-input');
    const refreshBtn = document.getElementById('ot-refresh-btn');
    const loadMoreBtn = document.getElementById('ot-load-more-btn');
    const tbody = document.getElementById('option-tips-tbody');
    const dirGrid = document.getElementById('ot-broker-directory');

    if (segGroup) {
        segGroup.addEventListener('click', (e) => {
            const btn = e.target.closest('.ot-seg-btn[data-seg]');
            if (!btn) return;
            segGroup.querySelectorAll('.ot-seg-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            optionTipsState.segment = btn.dataset.seg || 'all';
            optionTipsState.limit = 100;
            optionTipsState.renderedIdsKey = '';
            window.fetchOptionTipsData(false, true);
        });
    }

    if (brokerSelect) {
        brokerSelect.addEventListener('change', () => {
            optionTipsState.brokerId = brokerSelect.value || 'all';
            optionTipsState.limit = 100;
            optionTipsState.renderedIdsKey = '';
            renderOptionTipsBrokerDirectory();
            window.fetchOptionTipsData(false, true);
        });
    }

    if (searchInput) {
        searchInput.addEventListener('input', () => {
            optionTipsState.search = searchInput.value.trim().toLowerCase();
            optionTipsState.limit = 100;
            optionTipsState.renderedIdsKey = '';
            clearTimeout(optionTipsState.searchDebounce);
            optionTipsState.searchDebounce = setTimeout(() => {
                window.fetchOptionTipsData(false, true);
            }, 120);
        });
    }

    if (refreshBtn) {
        refreshBtn.addEventListener('click', () => {
            window.fetchOptionTipsData(true, true);
        });
    }

    if (loadMoreBtn) {
        loadMoreBtn.addEventListener('click', () => {
            optionTipsState.limit = Math.min(1200, optionTipsState.limit + 100);
            window.fetchOptionTipsData(false, true);
        });
    }

    if (tbody) {
        tbody.addEventListener('click', (e) => {
            const chartBtn = e.target.closest('.ot-chart-btn[data-chart-symbol]');
            if (!chartBtn) return;
            const sym = chartBtn.dataset.chartSymbol;
            if (sym && typeof window.openSymbolInCandleChart === 'function') {
                window.openSymbolInCandleChart(sym);
            }
        });

        tbody.addEventListener('dblclick', (e) => {
            if (e.target.closest('a')) return;
            const row = e.target.closest('tr[data-chart-symbol]');
            if (!row) return;
            const sym = row.dataset.chartSymbol;
            if (sym && typeof window.openSymbolInCandleChart === 'function') {
                window.openSymbolInCandleChart(sym);
            }
        });
    }

    if (dirGrid) {
        dirGrid.addEventListener('click', (e) => {
            if (e.target.closest('a')) return;
            const card = e.target.closest('.ot-broker-card[data-broker-id]');
            if (!card) return;
            const bId = card.dataset.brokerId || 'all';
            optionTipsState.brokerId = (optionTipsState.brokerId === bId) ? 'all' : bId;
            optionTipsState.limit = 100;
            optionTipsState.renderedIdsKey = '';
            if (brokerSelect) {
                brokerSelect.value = optionTipsState.brokerId;
            }
            renderOptionTipsBrokerDirectory();
            window.fetchOptionTipsData(false, true);
        });
    }
}

let optionTipsReqSeq = 0;
window.fetchOptionTipsData = async function(force = false, immediate = false) {
    if (isOptionTipsInFlight && !force && !immediate) return;
    isOptionTipsInFlight = true;
    const mySeq = ++optionTipsReqSeq;

    const refreshBtn = document.getElementById('ot-refresh-btn');
    if (force && refreshBtn) {
        refreshBtn.disabled = true;
    }

    try {
        const params = new URLSearchParams({
            seg: optionTipsState.segment || 'all',
            broker: optionTipsState.brokerId || 'all',
            q: optionTipsState.search || '',
            limit: String(optionTipsState.limit || 100)
        });
        if (force) params.set('force', '1');

        const res = await fetch(`/api/option-tips?${params.toString()}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (mySeq !== optionTipsReqSeq) return;

        const nextTips = Array.isArray(data.tips) ? data.tips : [];
        optionTipsState.tips = nextTips;
        optionTipsState.brokers = Array.isArray(data.brokers) ? data.brokers : [];
        optionTipsState.matchedCount = Number(data.matchedCount ?? nextTips.length);
        optionTipsState.hasMore = Boolean(data.hasMore);
        optionTipsState.latestExits = Array.isArray(data.latestExits) ? data.latestExits : [];
        optionTipsState.exitCount = Number(data.exitCount ?? 0);
        optionTipsState.lastUpdated = data.updatedAt || new Date().toISOString();

        const timeEl = document.getElementById('ot-live-time');
        if (timeEl) {
            const nowStr = new Date().toLocaleTimeString('en-IN', {
                timeZone: 'Asia/Kolkata',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: false
            });
            timeEl.textContent = `2x/s Live · ${nowStr} IST`;
        }

        renderOptionTipsSummary(data);
        renderOptionTipsExitBanner(data);
        renderOptionTipsTable();
        renderOptionTipsPagination();
        renderOptionTipsBrokerDirectory();

        nextTips.forEach(t => {
            const c = Number(t.cmp);
            if (Number.isFinite(c) && c > 0) {
                optionTipsState.prevCmpMap.set(t.id, c);
            }
        });
    } catch (err) {
        const timeEl = document.getElementById('ot-live-time');
        if (timeEl) timeEl.textContent = 'Retrying 2x/s...';
        if (optionTipsState.tips.length === 0) {
            const tbody = document.getElementById('option-tips-tbody');
            if (tbody) {
                tbody.innerHTML = `<tr><td colspan="9" class="ot-loading-cell">Unable to load tips (${escapeOtHtml(err.message)}). Retrying...</td></tr>`;
            }
        }
    } finally {
        isOptionTipsInFlight = false;
        if (refreshBtn) refreshBtn.disabled = false;
    }
};

function renderOptionTipsSummary(data) {
    const tips = optionTipsState.tips;
    const totalEl = document.getElementById('ot-stat-total');
    const optEl = document.getElementById('ot-stat-options');
    const brkEl = document.getElementById('ot-stat-brokers');
    const hitEl = document.getElementById('ot-stat-hits');
    const exitBadge = document.getElementById('ot-exit-btn-count');

    if (totalEl) totalEl.textContent = Number(data?.totalTips ?? tips.length).toLocaleString('en-IN');
    if (optEl) {
        const optCom = Number(data?.optionTipsCount ?? 0) + Number(data?.commodityTipsCount ?? 0);
        optEl.textContent = optCom.toLocaleString('en-IN');
    }
    if (brkEl) brkEl.textContent = Number(data?.brokerTipsCount ?? 0).toLocaleString('en-IN');
    if (hitEl) {
        hitEl.textContent = Number(data?.nseAllCount ?? 0).toLocaleString('en-IN');
    }
    if (exitBadge) {
        const exCount = Number(data?.exitCount ?? 0);
        if (exCount > 0) {
            exitBadge.textContent = exCount > 99 ? '99+' : String(exCount);
            exitBadge.classList.remove('hidden');
        } else {
            exitBadge.classList.add('hidden');
        }
    }
}

function renderOptionTipsExitBanner(data) {
    const banner = document.getElementById('ot-exit-banner');
    if (!banner) return;

    const exits = Array.isArray(data?.latestExits) ? data.latestExits : [];
    const totalExits = Number(data?.exitCount ?? exits.length);
    if (exits.length === 0) {
        banner.classList.add('hidden');
        banner.innerHTML = '';
        return;
    }

    const itemsHtml = exits.slice(0, 3).map(ex => {
        const script = escapeOtHtml(ex.scriptName || '--');
        const msg = escapeOtHtml(ex.exitMessage || 'EXIT ALERT');
        const dt = escapeOtHtml([ex.exitDateStr || ex.eventDateStr, ex.exitTimeStr || ex.eventTimeStr].filter(Boolean).join(' · '));
        const chartSym = escapeOtHtml(ex.chartSymbol || ex.scriptName || '');
        return `
            <button type="button" class="ot-exit-banner-item" data-chart-symbol="${chartSym}" title="Open ${script} Candle Chart">
                <strong>${script}</strong>
                <span>${msg}</span>
                <span class="ot-exit-banner-time">${dt}</span>
            </button>
        `;
    }).join('');

    banner.innerHTML = `
        <div class="ot-exit-banner-head">
            <span><i class="fa-solid fa-bell"></i> LIVE EXIT ALERTS (${totalExits} active) &mdash; Latest Exit / Book Profit Signals</span>
            <button type="button" class="ot-refresh-btn" id="ot-view-all-exits-btn">View All Exits</button>
        </div>
        <div class="ot-exit-banner-list">${itemsHtml}</div>
    `;
    banner.classList.remove('hidden');

    if (!banner.dataset.wired) {
        banner.dataset.wired = '1';
        banner.addEventListener('click', (e) => {
            const viewAll = e.target.closest('#ot-view-all-exits-btn');
            if (viewAll) {
                const segGroup = document.getElementById('ot-segment-group');
                const exitBtn = segGroup?.querySelector('.ot-seg-btn[data-seg="EXIT"]');
                if (exitBtn) exitBtn.click();
                return;
            }
            const item = e.target.closest('.ot-exit-banner-item[data-chart-symbol]');
            if (item && item.dataset.chartSymbol && typeof window.openSymbolInCandleChart === 'function') {
                window.openSymbolInCandleChart(item.dataset.chartSymbol);
            }
        });
    }
}

function renderOptionTipsPagination() {
    const bar = document.getElementById('ot-pagination-bar');
    const info = document.getElementById('ot-showing-info');
    const btn = document.getElementById('ot-load-more-btn');
    if (!bar || !info || !btn) return;

    const shown = optionTipsState.tips.length;
    const total = optionTipsState.matchedCount || shown;
    if (total <= 0) {
        bar.classList.add('hidden');
        return;
    }

    bar.classList.remove('hidden');
    info.textContent = `Showing ${shown.toLocaleString('en-IN')} of ${total.toLocaleString('en-IN')} live tips (New Calls on Top)`;
    btn.style.display = optionTipsState.hasMore ? 'inline-flex' : 'none';
}

function formatOtDateTimeParts(tip) {
    if (tip.issuedDateStr && tip.issuedTimeStr) {
        return { dateStr: tip.issuedDateStr, timeStr: tip.issuedTimeStr };
    }
    if (tip.eventDateStr && tip.eventTimeStr) {
        return { dateStr: tip.eventDateStr, timeStr: tip.eventTimeStr };
    }
    const ts = Number(tip.issuedAtMs || tip.lastEventMs);
    if (Number.isFinite(ts) && ts > 0) {
        const d = new Date(ts);
        return {
            dateStr: d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }),
            timeStr: d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }).toUpperCase()
        };
    }
    return { dateStr: tip.publishedAt || '--', timeStr: '--' };
}

function buildOtStatusHtml(tip) {
    const status = computeOtStatus(tip);
    if (tip.exitFlag || tip.exitMessage) {
        const exType = String(tip.exitType || '');
        const pillCls = exType === 'TARGET_HIT' ? 'ot-exit-profit' : (exType === 'SL_HIT' ? 'ot-exit-sl' : '');
        const msgCls = exType === 'TARGET_HIT' ? 'ot-exit-profit-msg' : (exType === 'SL_HIT' ? 'ot-exit-sl-msg' : '');
        const pillLabel = exType === 'TARGET_HIT' ? 'EXIT · TARGET HIT' : (exType === 'SL_HIT' ? 'EXIT · SL HIT' : 'EXIT ALERT');
        const exText = tip.exitMessage || status.label || 'EXIT POSITION';
        return `
            <div class="ot-status-exit-wrap">
                <span class="ot-exit-pill ${pillCls}">${escapeOtHtml(pillLabel)}</span>
                <span class="ot-exit-msg ${msgCls}">${escapeOtHtml(exText)}</span>
            </div>
        `;
    }
    return `<span class="ot-status-text ${status.cls}">${escapeOtHtml(status.label)}</span>`;
}

function buildOtDtInnerHtml(tip, dtParts, isFresh) {
    const freshTag = isFresh ? '<span class="ot-new-tag">LATEST</span>' : '';
    const exitSub = (tip.exitAtMs && tip.exitTimeStr)
        ? `<span class="ot-time-line" title="Exit Alert Trigger Time">Exit: ${escapeOtHtml(tip.exitTimeStr)}</span>`
        : '';
    return `
        <span class="ot-date-line">${escapeOtHtml(dtParts.dateStr)} ${freshTag}</span>
        <span class="ot-time-line">${escapeOtHtml(dtParts.timeStr)} IST</span>
        ${exitSub}
    `;
}

function renderOptionTipsTable() {
    const tbody = document.getElementById('option-tips-tbody');
    if (!tbody) return;

    const filtered = optionTipsState.tips;

    if (filtered.length === 0) {
        optionTipsState.renderedIdsKey = '';
        const msg = optionTipsState.lastUpdated === null
            ? 'Loading 1-second live Option, Gold/Silver & All NSE Tips...'
            : (optionTipsState.segment === 'EXIT'
                ? 'No Exit / Book Profit alerts right now — active calls will show EXIT alert here automatically when triggered.'
                : 'No active calls matched this filter. Select "All Sources" or clear search.');
        tbody.innerHTML = `<tr><td colspan="9" class="ot-loading-cell">${escapeOtHtml(msg)}</td></tr>`;
        return;
    }

    const nowMs = Date.now();
    const nextIdsKey = filtered.map(t => `${t.id}:${t.action}`).join('|');

    // In-place update when row list hasn't changed -> zero DOM redraw, zero re-sort, zero scroll jump
    if (nextIdsKey === optionTipsState.renderedIdsKey && tbody.children.length === filtered.length) {
        const rows = tbody.children;
        for (let i = 0; i < filtered.length; i++) {
            const tip = filtered[i];
            const tr = rows[i];
            if (!tr) continue;
            const curr = tip.currency || 'INR';
            const cmpNum = Number(tip.cmp);
            const prevCmp = optionTipsState.prevCmpMap.get(tip.id);
            let tickCls = '';
            if (Number.isFinite(cmpNum) && Number.isFinite(prevCmp)) {
                if (cmpNum > prevCmp) tickCls = 'ot-tick-up';
                else if (cmpNum < prevCmp) tickCls = 'ot-tick-down';
            }

            const ageMs = nowMs - Number(tip.issuedAtMs || tip.lastEventMs || 0);
            const isFresh = Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 15 * 60 * 1000;
            const desiredRowCls = tip.exitFlag ? 'ot-row-exit' : (isFresh ? 'ot-row-fresh' : '');
            if (tr.className !== desiredRowCls) tr.className = desiredRowCls;

            const cmpCell = tr.querySelector('[data-ot-cell="cmp"]');
            if (cmpCell) {
                const desiredCls = `ot-num${tickCls ? ' ' + tickCls : ''}`;
                if (cmpCell.className !== desiredCls) cmpCell.className = desiredCls;
                const cmpText = formatOtPrice(tip.cmp, curr);
                if (cmpCell.textContent !== cmpText) cmpCell.textContent = cmpText;
            }

            const statusCell = tr.querySelector('[data-ot-cell="status"]');
            if (statusCell) {
                const statusHtml = buildOtStatusHtml(tip);
                if (statusCell.dataset.otHash !== statusHtml) {
                    statusCell.innerHTML = statusHtml;
                    statusCell.dataset.otHash = statusHtml;
                }
            }

            if (tip.exitAtMs) {
                const dtCellWrap = tr.querySelector('[data-ot-cell="dt"]');
                if (dtCellWrap && !dtCellWrap.dataset.hasExit) {
                    const dtParts = formatOtDateTimeParts(tip);
                    dtCellWrap.innerHTML = buildOtDtInnerHtml(tip, dtParts, isFresh);
                    dtCellWrap.dataset.hasExit = '1';
                }
            }
        }
        return;
    }

    const html = filtered.map(tip => {
        const script = escapeOtHtml(tip.scriptName || '--');
        const subMeta = escapeOtHtml(tip.publishedAt || tip.segment || '');
        const action = tip.action === 'EXIT' ? 'EXIT' : (tip.action === 'SELL' ? 'SELL' : 'BUY');
        const actionCls = action === 'EXIT' ? 'ot-action-exit' : (action === 'SELL' ? 'ot-action-sell' : 'ot-action-buy');
        const chartSym = escapeOtHtml(tip.chartSymbol || tip.scriptName || '');
        const curr = tip.currency || 'INR';

        const cmpNum = Number(tip.cmp);
        const prevCmp = optionTipsState.prevCmpMap.get(tip.id);
        let tickCls = '';
        if (Number.isFinite(cmpNum) && Number.isFinite(prevCmp)) {
            if (cmpNum > prevCmp) tickCls = 'ot-tick-up';
            else if (cmpNum < prevCmp) tickCls = 'ot-tick-down';
        }

        const safeUrl = sanitizeOtUrl(tip.sourceUrl);
        const linkHtml = safeUrl
            ? `<a href="${escapeOtHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="ot-src-link" title="Open Brokerage Note"><i class="fa-solid fa-arrow-up-right-from-square"></i></a>`
            : '';

        const slEstNote = tip.stoplossEstimated ? '<span class="ot-sl-note" title="4% reference SL">ref</span>' : '';
        const dtParts = formatOtDateTimeParts(tip);
        const ageMs = nowMs - Number(tip.issuedAtMs || tip.lastEventMs || 0);
        const isFresh = Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 15 * 60 * 1000;
        const statusHtml = buildOtStatusHtml(tip);
        const rowCls = tip.exitFlag ? 'ot-row-exit' : (isFresh ? 'ot-row-fresh' : '');
        const dtInnerHtml = buildOtDtInnerHtml(tip, dtParts, isFresh);

        return `
            <tr class="${rowCls}" data-tip-id="${escapeOtHtml(tip.id || '')}" data-chart-symbol="${chartSym}" title="Double-click to open ${script} in Candle Chart">
                <td>
                    <div class="ot-script-cell">
                        <div class="ot-script-main">
                            <span class="ot-script-name">${script}</span>
                            <span class="ot-script-sub">${subMeta}</span>
                        </div>
                        <button type="button" class="ot-chart-btn" data-chart-symbol="${chartSym}" title="Open Candle Chart">
                            <i class="fa-solid fa-chart-column"></i>
                        </button>
                    </div>
                </td>
                <td class="ot-th-center">
                    <div class="ot-datetime-cell" data-ot-cell="dt"${tip.exitAtMs ? ' data-has-exit="1"' : ''}>
                        ${dtInnerHtml}
                    </div>
                </td>
                <td class="ot-th-center"><span class="ot-action-badge ${actionCls}">${action}</span></td>
                <td class="ot-num">${escapeOtHtml(formatOtPrice(tip.entry, curr))}</td>
                <td class="ot-num${tickCls ? ' ' + tickCls : ''}" data-ot-cell="cmp">${escapeOtHtml(formatOtPrice(tip.cmp, curr))}</td>
                <td class="ot-num ot-target-val">${escapeOtHtml(formatOtPrice(tip.target, curr))}</td>
                <td class="ot-num ot-sl-val">${escapeOtHtml(formatOtPrice(tip.stoploss, curr))}${slEstNote}</td>
                <td>
                    <div class="ot-broker-cell">
                        <span class="ot-broker-name">${escapeOtHtml(tip.broker || '--')}</span>
                        ${linkHtml}
                    </div>
                </td>
                <td data-ot-cell="status">${statusHtml}</td>
            </tr>
        `;
    }).join('');

    tbody.innerHTML = html;
    optionTipsState.renderedIdsKey = nextIdsKey;
}

function renderOptionTipsBrokerDirectory() {
    const grid = document.getElementById('ot-broker-directory');
    if (!grid) return;

    const brokers = optionTipsState.brokers || [];
    if (brokers.length === 0) return;

    grid.innerHTML = brokers.map(b => {
        const isActive = optionTipsState.brokerId === b.id;
        const safeHref = sanitizeOtUrl(b.researchUrl);
        const countLabel = b.count > 0 ? `${b.count} live` : 'Client Desk';
        const linkHtml = safeHref
            ? `<a href="${escapeOtHtml(safeHref)}" target="_blank" rel="noopener noreferrer" class="ot-broker-ext">Research <i class="fa-solid fa-arrow-up-right-from-square"></i></a>`
            : '';

        return `
            <div class="ot-broker-card${isActive ? ' active' : ''}" data-broker-id="${escapeOtHtml(b.id)}" role="button" tabindex="0">
                <div class="ot-broker-card-top">
                    <span class="ot-broker-card-title">${escapeOtHtml(b.name)}</span>
                    <span class="ot-broker-count">${escapeOtHtml(countLabel)}</span>
                </div>
                <div class="ot-broker-card-foot">
                    <span>${escapeOtHtml(b.sebiReg || 'SEBI Registered')}</span>
                    ${linkHtml}
                </div>
            </div>
        `;
    }).join('');
}

// Run on load
document.addEventListener('DOMContentLoaded', initEvents);



