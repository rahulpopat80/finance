// =========================================================================
// Rahul Finance — Terminal Shell, WebSocket Market Stream, Theme, Overview & Order Ticket
// =========================================================================
(function () {
    'use strict';

    const DEFAULT_QUICK_ASSETS = [
        { sym: '^NSEI', label: 'NIFTY 50', group: 'Index' },
        { sym: '^BSESN', label: 'SENSEX', group: 'Index' },
        { sym: '^NSEBANK', label: 'BANK NIFTY', group: 'Index' },
        { sym: 'GOLD_INR', label: 'GOLD /10g (INR ₹)', group: 'Commodity' },
        { sym: 'GOLDM_INR', label: 'GOLD MINI /10g (INR ₹)', group: 'Commodity' },
        { sym: 'SILVER_INR', label: 'SILVER /kg (INR ₹)', group: 'Commodity' },
        { sym: 'SILVERM_INR', label: 'SILVER MINI /kg (INR ₹)', group: 'Commodity' },
        { sym: 'GC=F', label: 'GOLD ($ USD)', group: 'Commodity' },
        { sym: 'SI=F', label: 'SILVER ($ USD)', group: 'Commodity' },
        { sym: 'INR=X', label: 'USD / INR', group: 'FX' },
        { sym: '^IXIC', label: 'NASDAQ Composite', group: 'Global' },
        { sym: '^HSI', label: 'HANG SENG Index', group: 'Global' },
        { sym: 'RELIANCE', label: 'Reliance Industries', group: 'NSE Equity' },
        { sym: 'TCS', label: 'Tata Consultancy Services', group: 'NSE Equity' },
        { sym: 'HDFCBANK', label: 'HDFC Bank', group: 'NSE Equity' },
        { sym: 'ICICIBANK', label: 'ICICI Bank', group: 'NSE Equity' },
        { sym: 'SBIN', label: 'State Bank of India', group: 'NSE Equity' },
        { sym: 'INFY', label: 'Infosys', group: 'NSE Equity' },
        { sym: 'ITC', label: 'ITC Limited', group: 'NSE Equity' },
        { sym: 'BHARTIARTL', label: 'Bharti Airtel', group: 'NSE Equity' }
    ];

    let wsConn = null;
    let wsConnected = false;
    let lastWsMessageAt = 0;
    let lastMarketTickAt = 0;
    let wsReconnectTimer = null;
    let wsDisabledByUser = false;
    let orderSide = 'BUY';
    let lastLiveSnapshot = null;
    let ovTipsFetchAt = 0;

    // ---------------------------------------------------------------------
    // 1. Theme & Settings Management
    // ---------------------------------------------------------------------
    function getSavedTheme() {
        try {
            return localStorage.getItem('rf_theme') === 'light' ? 'light' : 'dark';
        } catch (_) {
            return 'dark';
        }
    }

    function applyTheme(theme) {
        const isLight = theme === 'light';
        if (isLight) {
            document.documentElement.setAttribute('data-theme', 'light');
        } else {
            document.documentElement.removeAttribute('data-theme');
        }
        try {
            localStorage.setItem('rf_theme', isLight ? 'light' : 'dark');
        } catch (_) {}

        const toggleBtn = document.getElementById('theme-toggle-btn');
        if (toggleBtn) {
            toggleBtn.title = isLight ? 'Switch to Dark Terminal' : 'Switch to Light Apple Theme';
            const lbl = window.RfI18n ? window.RfI18n.t(isLight ? 'theme_dark' : 'theme_light') : (isLight ? 'Dark' : 'Light');
            toggleBtn.innerHTML = isLight
                ? `<i data-lucide="moon" class="rf-icon"></i><span data-i18n="theme_dark">${lbl}</span>`
                : `<i data-lucide="sun" class="rf-icon"></i><span data-i18n="theme_light">${lbl}</span>`;
        }
        const settingsSelect = document.getElementById('settings-theme-select');
        if (settingsSelect) settingsSelect.value = isLight ? 'light' : 'dark';

        if (window.RfTvCharts) {
            window.RfTvCharts.refreshThemes();
        }
        refreshLucideIcons();
    }

    function refreshLucideIcons() {
        try {
            if (window.lucide && typeof window.lucide.createIcons === 'function') {
                window.lucide.createIcons();
            }
        } catch (_) {}
    }

    // ---------------------------------------------------------------------
    // 2. Sidebar Collapse & Mobile Drawer
    // ---------------------------------------------------------------------
    function initSidebarNavigation() {
        const collapseBtn = document.getElementById('sidebar-collapse-btn');
        const mobileBtn = document.getElementById('mobile-sidebar-toggle');
        const backdrop = document.getElementById('sidebar-backdrop');
        const sidebar = document.getElementById('app-sidebar');

        try {
            if (localStorage.getItem('rf_sidebar_collapsed') === '1' && window.innerWidth >= 1024) {
                document.body.classList.add('sidebar-collapsed');
            }
        } catch (_) {}

        if (collapseBtn) {
            collapseBtn.addEventListener('click', () => {
                document.body.classList.toggle('sidebar-collapsed');
                try {
                    localStorage.setItem('rf_sidebar_collapsed', document.body.classList.contains('sidebar-collapsed') ? '1' : '0');
                } catch (_) {}
            });
        }

        const closeMobileDrawer = () => {
            document.body.classList.remove('sidebar-mobile-open');
        };

        if (mobileBtn) {
            mobileBtn.addEventListener('click', () => {
                document.body.classList.toggle('sidebar-mobile-open');
            });
        }
        if (backdrop) {
            backdrop.addEventListener('click', closeMobileDrawer);
        }
        if (sidebar) {
            sidebar.addEventListener('click', (e) => {
                if (e.target.closest('.nav-btn')) {
                    closeMobileDrawer();
                    updateActiveWorkspaceTitle();
                }
            });
        }
    }

    function updateActiveWorkspaceTitle() {
        const activeBtn = document.querySelector('.nav-btn.active');
        const titleEl = document.getElementById('topbar-active-title');
        if (activeBtn && titleEl) {
            const label = activeBtn.dataset.workspaceTitle || activeBtn.textContent.trim();
            titleEl.textContent = label;
        }
    }

    // ---------------------------------------------------------------------
    // 3. Real-Time WebSocket Stream (/api/market-stream) + HTTP Fallback
    // ---------------------------------------------------------------------
    function setStreamStatusUi(modeText, isWs) {
        const badge = document.getElementById('rf-stream-badge');
        const text = document.getElementById('rf-stream-text');
        if (badge) {
            badge.classList.toggle('is-ws', Boolean(isWs));
        }
        if (text) {
            text.textContent = modeText;
        }
    }

    function connectMarketStream() {
        try {
            const pref = localStorage.getItem('rf_stream_pref');
            wsDisabledByUser = pref === 'http';
        } catch (_) {}

        if (wsDisabledByUser || /\.workers\.dev$/i.test(location.hostname)) {
            setStreamStatusUi('HTTPS Live · 3x/s', false);
            return;
        }
        if (wsConn && (wsConn.readyState === WebSocket.OPEN || wsConn.readyState === WebSocket.CONNECTING)) {
            return;
        }

        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${proto}//${location.host}/api/market-stream`;
        try {
            wsConn = new WebSocket(wsUrl);
        } catch (_) {
            setStreamStatusUi('HTTP Live · 3x/s', false);
            return;
        }

        wsConn.onopen = () => {
            wsConnected = true;
            setStreamStatusUi('WS Stream · 3x/s', true);
        };

        wsConn.onmessage = (evt) => {
            try {
                const msg = JSON.parse(evt.data);
                if (msg && msg.type === 'pong') {
                    lastWsMessageAt = Date.now();
                    window.RfNetHealth?.reportWsPong?.(msg);
                    return;
                }
                if (msg && msg.type === 'market_tick' && msg.data) {
                    const now = Date.now();
                    lastWsMessageAt = now;
                    lastMarketTickAt = now;
                    lastLiveSnapshot = msg.data;
                    window.RfNetHealth?.reportWsTick?.(now);
                    if (typeof window.applyLiveMarketPayload === 'function') {
                        try {
                            window.applyLiveMarketPayload(msg.data);
                        } catch (err) {
                            console.warn('[WS applyLiveMarketPayload]', err);
                        }
                    }
                    if (typeof window.onLiveMarketTickForNotifications === 'function') {
                        try {
                            window.onLiveMarketTickForNotifications(msg.data);
                        } catch (err) {
                            console.warn('[WS onLiveMarketTickForNotifications]', err);
                        }
                    }
                }
            } catch (_) {}
        };

        wsConn.onerror = () => {
            wsConnected = false;
            setStreamStatusUi('HTTPS Live · 3x/s', false);
        };

        wsConn.onclose = () => {
            wsConnected = false;
            setStreamStatusUi('HTTPS Live · 3x/s', false);
            if (!wsDisabledByUser && !wsReconnectTimer) {
                wsReconnectTimer = setTimeout(() => {
                    wsReconnectTimer = null;
                    connectMarketStream();
                }, 4000);
            }
        };
    }

    function pingMarketStream() {
        if (!wsConn || wsConn.readyState !== WebSocket.OPEN) return false;
        try {
            wsConn.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
            return true;
        } catch (_) {
            return false;
        }
    }

    function isMarketStreamWsActive() {
        return wsConnected && wsConn && wsConn.readyState === WebSocket.OPEN && lastMarketTickAt > 0 && (Date.now() - lastMarketTickAt) < 2500;
    }

    function renderMarketOverview(d) {
        if (!d) return;
        lastLiveSnapshot = d;

        // Market Breadth on Overview
        const nMarket = d.breadth?.nseMarket;
        if (nMarket) {
            const total = (Number(nMarket.advances) + Number(nMarket.declines)) || 1;
            const advPct = (Number(nMarket.advances) / total) * 100;
            const barEl = document.getElementById('ov-nse-breadth-bar');
            const advEl = document.getElementById('ov-nse-adv');
            const decEl = document.getElementById('ov-nse-dec');
            if (barEl) barEl.style.width = `${advPct.toFixed(1)}%`;
            if (advEl) advEl.textContent = `${Number(nMarket.advances).toLocaleString('en-IN')} Adv (${advPct.toFixed(0)}%)`;
            if (decEl) decEl.textContent = `${Number(nMarket.declines).toLocaleString('en-IN')} Dec`;
        }
        const sBreadth = d.breadth?.sensex30;
        if (sBreadth) {
            const total = (Number(sBreadth.advances) + Number(sBreadth.declines)) || 30;
            const advPct = (Number(sBreadth.advances) / total) * 100;
            const barEl = document.getElementById('ov-sensex-breadth-bar');
            const advEl = document.getElementById('ov-sensex-adv');
            const decEl = document.getElementById('ov-sensex-dec');
            if (barEl) barEl.style.width = `${advPct.toFixed(1)}%`;
            if (advEl) advEl.textContent = `${sBreadth.advances} Adv`;
            if (decEl) decEl.textContent = `${sBreadth.declines} Dec`;
        }

        // Sync overview time label
        const tsEl = document.getElementById('ov-live-timestamp');
        if (tsEl) {
            tsEl.textContent = new Date().toLocaleTimeString('en-IN', { hour12: false, timeZone: 'Asia/Kolkata' });
        }

        // Refresh Overview secondary widgets lazily every 8s when Overview tab is visible
        const ovPane = document.getElementById('overview-tab-content');
        if (ovPane && !ovPane.classList.contains('hidden')) {
            if (Date.now() - ovTipsFetchAt > 8000) {
                ovTipsFetchAt = Date.now();
                refreshOverviewWidgets();
            }
        }
    }

    async function refreshOverviewWidgets() {
        // 1. MMI Gauge via ECharts
        try {
            const res = await fetch('/api/mmi', { cache: 'no-store' });
            if (res.ok) {
                const mmi = await res.json();
                if (window.RfTvCharts) {
                    window.RfTvCharts.renderEChartsMmiGauge('ov-mmi-echarts', mmi);
                }
                const sub = document.getElementById('ov-mmi-sub');
                if (sub && Number.isFinite(Number(mmi.value))) {
                    sub.textContent = `Prev Day: ${mmi.prevDay ?? '--'} · Week: ${mmi.lastWeek ?? '--'}`;
                }
            }
        } catch (_) {}

        // 2. Latest 6 Option Tips signals
        try {
            const res = await fetch('/api/option-tips?segment=ALL&limit=6', { cache: 'no-store' });
            if (res.ok) {
                const json = await res.json();
                const listEl = document.getElementById('ov-top-tips-list');
                const tips = Array.isArray(json.tips) ? json.tips.slice(0, 6) : [];
                if (listEl && tips.length > 0) {
                    listEl.innerHTML = tips.map(t => {
                        const action = t.action === 'EXIT' ? 'EXIT' : (t.action === 'SELL' ? 'SELL' : 'BUY');
                        const cls = action === 'EXIT' ? 'is-exit' : (action === 'SELL' ? 'is-sell' : 'is-buy');
                        const prefix = t.currency === 'USD' ? '$' : '₹';
                        const sym = String(t.chartSymbol || t.scriptName || '').replace(/"/g, '&quot;');
                        return `
                            <div class="ov-tip-row live-chart-trigger" data-chart-symbol="${sym}">
                                <div class="ov-tip-left">
                                    <strong>${escapeSimple(t.scriptName)}</strong>
                                    <span>${escapeSimple(t.broker)} · ${escapeSimple(t.publishedAt || '')}</span>
                                </div>
                                <div class="ov-tip-right">
                                    <span class="ov-tip-side ${cls}">${action}</span>
                                    <span class="ov-tip-nums">CMP ${prefix}${Number(t.cmp || t.entry || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })} · T ${prefix}${Number(t.target || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span>
                                </div>
                            </div>
                        `;
                    }).join('');
                }
            }
        } catch (_) {}

        // 3. Portfolio Summary preview from in-memory state if loaded
        syncOverviewPortfolioPreview();
    }

    function syncOverviewPortfolioPreview() {
        const invEl = document.getElementById('ov-port-invested');
        const pnlEl = document.getElementById('ov-port-pnl');
        const cntEl = document.getElementById('ov-port-count');
        const srcInv = document.getElementById('portfolio-total-invested')?.textContent;
        const srcPnl = document.getElementById('portfolio-total-profit')?.textContent;
        const srcAct = document.getElementById('portfolio-active-holdings')?.textContent;
        if (invEl && srcInv) invEl.textContent = srcInv;
        if (pnlEl && srcPnl) {
            pnlEl.textContent = srcPnl;
            pnlEl.style.color = srcPnl.trim().startsWith('-') ? 'var(--danger-color)' : 'var(--success-color)';
        }
        if (cntEl && srcAct) cntEl.textContent = `${srcAct} Active`;
    }

    function escapeSimple(str) {
        return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    // ---------------------------------------------------------------------
    // 5. TradingView-Style Live Order Ticket & Option Strikes Mini-Book
    // ---------------------------------------------------------------------
    function getLiveCmpForCandleSymbol(symbol) {
        const clean = String(symbol || '').trim().toUpperCase();
        if (window.candleTabState && Array.isArray(window.candleTabState.candles) && window.candleTabState.candles.length > 0) {
            const last = window.candleTabState.candles[window.candleTabState.candles.length - 1];
            if (last && Number.isFinite(Number(last.close))) return Number(last.close);
        }
        if (lastLiveSnapshot) {
            if (clean === '^NSEI') return Number(lastLiveSnapshot.nifty?.price);
            if (clean === '^BSESN') return Number(lastLiveSnapshot.sensex?.price);
            if (clean === '^NSEBANK') return Number(lastLiveSnapshot.banknifty?.price || lastLiveSnapshot.globalIndices?.['^NSEBANK']?.price);
            if (clean === 'GOLD_INR') return Number(lastLiveSnapshot.gold?.price);
            if (clean === 'GOLDM_INR') return Number(lastLiveSnapshot.goldMini?.price);
            if (clean === 'SILVER_INR') return Number(lastLiveSnapshot.silver?.price);
            if (clean === 'SILVERM_INR') return Number(lastLiveSnapshot.silverMini?.price);
            if (clean === 'GC=F') return Number(lastLiveSnapshot.goldUsd?.price || lastLiveSnapshot.gold?.usd?.price);
            if (clean === 'SI=F') return Number(lastLiveSnapshot.silverUsd?.price || lastLiveSnapshot.silver?.usd?.price);
            if (clean === 'INR=X') return Number(lastLiveSnapshot.usdInr?.price);
            if (clean === '^IXIC') return Number(lastLiveSnapshot.nasdaq?.price);
            if (clean === '^HSI') return Number(lastLiveSnapshot.hangseng?.price);
        }
        return null;
    }

    function updateOrderTicketSymbolContext() {
        // Order Ticket removed from Candle Chart Terminal; kept as safe no-op for callers.
    }

    // ---------------------------------------------------------------------
    // 6. Command Palette (Cmd/Ctrl + K) & Settings Modal
    // ---------------------------------------------------------------------
    function getCommandAssets() {
        const list = [...DEFAULT_QUICK_ASSETS];
        const seen = new Set(list.map(x => x.sym));
        const st = window.state;
        if (st && Array.isArray(st.processedMasterData) && st.symbolColIndex !== -1) {
            for (let i = 1; i < Math.min(st.processedMasterData.length, 600); i++) {
                const sym = String(st.processedMasterData[i][st.symbolColIndex] || '').trim().toUpperCase();
                if (sym && !seen.has(sym)) {
                    seen.add(sym);
                    list.push({ sym, label: sym, group: 'Master Excel' });
                }
            }
        }
        return list;
    }

    function openCommandPalette() {
        const modal = document.getElementById('command-palette-modal');
        const input = document.getElementById('cmd-palette-input');
        if (!modal) return;
        modal.classList.remove('hidden');
        renderCommandResults('');
        setTimeout(() => input?.focus(), 20);
    }

    function closeCommandPalette() {
        document.getElementById('command-palette-modal')?.classList.add('hidden');
    }

    function renderCommandResults(query) {
        const resultsEl = document.getElementById('cmd-palette-results');
        if (!resultsEl) return;
        const q = String(query || '').trim().toUpperCase();
        const assets = getCommandAssets();
        const matched = q
            ? assets.filter(a => a.sym.toUpperCase().includes(q) || a.label.toUpperCase().includes(q)).slice(0, 14)
            : assets.slice(0, 12);

        if (matched.length === 0 && q) {
            resultsEl.innerHTML = `
                <button type="button" class="cmd-item" data-cmd-sym="${escapeSimple(q)}">
                    <div><strong>${escapeSimple(q)}</strong><span>Open custom symbol in Candle Chart</span></div>
                    <kbd>Enter</kbd>
                </button>
            `;
            return;
        }

        resultsEl.innerHTML = matched.map(a => `
            <button type="button" class="cmd-item" data-cmd-sym="${escapeSimple(a.sym)}">
                <div><strong>${escapeSimple(a.sym)}</strong><span>${escapeSimple(a.label)}</span></div>
                <span class="cmd-group-tag">${escapeSimple(a.group)}</span>
            </button>
        `).join('');
    }

    function initCommandPaletteAndSettings() {
        const trigger = document.getElementById('topbar-cmd-trigger');
        const modal = document.getElementById('command-palette-modal');
        const input = document.getElementById('cmd-palette-input');
        const resultsEl = document.getElementById('cmd-palette-results');
        const closeBtn = document.getElementById('cmd-palette-close');

        if (trigger) trigger.addEventListener('click', openCommandPalette);
        if (closeBtn) closeBtn.addEventListener('click', closeCommandPalette);
        if (modal) {
            modal.addEventListener('click', (e) => {
                if (e.target === modal) closeCommandPalette();
            });
        }
        if (input) {
            input.addEventListener('input', () => renderCommandResults(input.value));
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    const first = resultsEl?.querySelector('.cmd-item[data-cmd-sym]');
                    const sym = first?.dataset.cmdSym || input.value.trim().toUpperCase();
                    if (sym && typeof window.openSymbolInCandleChart === 'function') {
                        closeCommandPalette();
                        window.openSymbolInCandleChart(sym);
                    }
                } else if (e.key === 'Escape') {
                    closeCommandPalette();
                }
            });
        }
        if (resultsEl) {
            resultsEl.addEventListener('click', (e) => {
                const item = e.target.closest('.cmd-item[data-cmd-sym]');
                if (!item) return;
                const sym = item.dataset.cmdSym;
                closeCommandPalette();
                if (sym && typeof window.openSymbolInCandleChart === 'function') {
                    window.openSymbolInCandleChart(sym);
                }
            });
        }

        document.addEventListener('keydown', (e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                openCommandPalette();
            } else if (e.key === 'Escape') {
                closeCommandPalette();
                document.getElementById('settings-modal')?.classList.add('hidden');
            }
        });

        // Settings modal & Theme toggle
        const themeBtn = document.getElementById('theme-toggle-btn');
        if (themeBtn) {
            themeBtn.addEventListener('click', () => {
                const next = getSavedTheme() === 'light' ? 'dark' : 'light';
                applyTheme(next);
            });
        }

        const settingsBtn = document.getElementById('open-settings-btn');
        const settingsModal = document.getElementById('settings-modal');
        const settingsClose = document.getElementById('settings-modal-close');
        const settingsSave = document.getElementById('settings-save-btn');
        const settingsPwdBtn = document.getElementById('settings-open-password-btn');

        if (settingsBtn && settingsModal) {
            settingsBtn.addEventListener('click', () => {
                const tfSel = document.getElementById('settings-tf-select');
                const themeSel = document.getElementById('settings-theme-select');
                const streamSel = document.getElementById('settings-stream-select');
                if (tfSel) tfSel.value = localStorage.getItem('rf_default_tf') || '5m';
                if (themeSel) themeSel.value = getSavedTheme();
                if (streamSel) streamSel.value = localStorage.getItem('rf_stream_pref') || 'ws';
                settingsModal.classList.remove('hidden');
            });
        }
        if (settingsClose && settingsModal) {
            settingsClose.addEventListener('click', () => settingsModal.classList.add('hidden'));
            settingsModal.addEventListener('click', (e) => {
                if (e.target === settingsModal) settingsModal.classList.add('hidden');
            });
        }
        if (settingsSave) {
            settingsSave.addEventListener('click', () => {
                const tfSel = document.getElementById('settings-tf-select');
                const themeSel = document.getElementById('settings-theme-select');
                const streamSel = document.getElementById('settings-stream-select');
                if (tfSel) {
                    localStorage.setItem('rf_default_tf', tfSel.value);
                    if (window.candleTabState) window.candleTabState.interval = tfSel.value;
                }
                if (themeSel) applyTheme(themeSel.value);
                if (streamSel) {
                    localStorage.setItem('rf_stream_pref', streamSel.value);
                    wsDisabledByUser = streamSel.value === 'http';
                    if (wsDisabledByUser && wsConn) {
                        try { wsConn.close(); } catch (_) {}
                    } else if (!wsDisabledByUser) {
                        connectMarketStream();
                    }
                }
                settingsModal?.classList.add('hidden');
                window.showNotification?.('Terminal preferences updated.', 'success');
            });
        }
        if (settingsPwdBtn) {
            settingsPwdBtn.addEventListener('click', () => {
                settingsModal?.classList.add('hidden');
                document.getElementById('change-password-btn')?.click();
            });
        }

        // Quick action buttons on Overview
        document.getElementById('ov-go-chart-btn')?.addEventListener('click', () => document.getElementById('tab-candle-chart')?.click());
        document.getElementById('ov-go-tips-btn')?.addEventListener('click', () => document.getElementById('tab-option-tips')?.click());
        document.getElementById('ov-go-portfolio-btn')?.addEventListener('click', () => document.getElementById('tab-portfolio')?.click());
        document.getElementById('ov-go-samco-btn')?.addEventListener('click', () => document.getElementById('tab-samco-web')?.click());
    }

    document.addEventListener('DOMContentLoaded', () => {
        applyTheme(getSavedTheme());
        initSidebarNavigation();
        initCommandPaletteAndSettings();
        updateActiveWorkspaceTitle();
        refreshLucideIcons();
    });

    window.RfTerminalUI = {
        connectMarketStream,
        pingMarketStream,
        isMarketStreamWsActive,
        renderMarketOverview,
        refreshOverviewWidgets,
        updateOrderTicketSymbolContext,
        updateActiveWorkspaceTitle,
        refreshLucideIcons,
        applyTheme
    };
})();
