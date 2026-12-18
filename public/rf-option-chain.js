// =========================================================================
// OPTION CHAIN PRO TERMINAL — 2x/s Live Prices, All Scripts, Custom Search,
// Gold/Silver/Gold Mini/Silver Mini/Indices & Expiry Selection
// Rahul Finance Trading Platform
// =========================================================================

(function() {
    let ocPollingTimer = null;
    let ocLastData = null;
    let ocPrevPrices = new Map();
    let isOcAutoRefresh = true;
    let ocActiveSymbol = 'NIFTY';
    let ocCatalogLoaded = false;
    let ocCatalogItems = [];
    let ocSearchDebounceTimer = null;
    let ocPendingScrollAtm = true;
    let ocFetchInFlight = false;
    let ocRequestSeq = 0;

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatNumber(val) {
        const n = Number(val);
        if (!Number.isFinite(n)) return '0';
        return n.toLocaleString('en-IN');
    }

    function formatSignedNumber(val) {
        const n = Number(val);
        if (!Number.isFinite(n) || n === 0) return '0';
        const sign = n > 0 ? '+' : '';
        return `${sign}${n.toLocaleString('en-IN')}`;
    }

    function formatPrice(val) {
        const n = Number(val);
        if (!Number.isFinite(n)) return '0.00';
        return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function formatIv(val) {
        const n = Number(val);
        if (!Number.isFinite(n) || n <= 0) return '--';
        return `${n.toFixed(1)}%`;
    }

    function syncQuickButtons(symbol) {
        const clean = String(symbol || '').toUpperCase();
        document.querySelectorAll('#oc-quick-pills .oc-quick-btn').forEach(btn => {
            btn.classList.toggle('active', String(btn.dataset.ocSym || '').toUpperCase() === clean);
        });
    }

    function formatOcLabelWithLot(label, sym, ocData = null) {
        const fn = window.RfOptionLotSize?.appendTag || window.RfAiChartsEngine?.appendLotSizeTag;
        return typeof fn === 'function' ? fn(label, sym, ocData) : label;
    }

    function ensureSelectHasSymbol(selectEl, symbol, displayName) {
        if (!selectEl || !symbol) return;
        const clean = String(symbol).toUpperCase();
        const exists = Array.from(selectEl.options).some(opt => opt.value.toUpperCase() === clean);
        if (!exists) {
            let customGroup = selectEl.querySelector('optgroup[data-group="custom"]');
            if (!customGroup) {
                customGroup = document.createElement('optgroup');
                customGroup.label = 'Custom / Searched Scripts';
                customGroup.dataset.group = 'custom';
                selectEl.insertBefore(customGroup, selectEl.firstChild);
            }
            const opt = document.createElement('option');
            opt.value = clean;
            const rawLbl = displayName && displayName !== clean ? `${clean} — ${displayName}` : clean;
            opt.textContent = formatOcLabelWithLot(rawLbl, clean);
            customGroup.appendChild(opt);
        }
        selectEl.value = clean;
    }

    async function loadScriptsCatalog(query = '') {
        try {
            const url = query
                ? `/api/option-chain?action=scripts&q=${encodeURIComponent(query)}`
                : '/api/option-chain?action=scripts';
            const res = await fetch(url);
            if (!res.ok) return;
            const data = await res.json();

            const indices = Array.isArray(data.indices) ? data.indices : [];
            const commodities = Array.isArray(data.commodities) ? data.commodities : [];
            const stocks = Array.isArray(data.stocks) ? data.stocks : [];

            const combined = [...indices, ...commodities, ...stocks];
            ocCatalogItems = combined;

            const datalist = document.getElementById('oc-scripts-datalist');
            if (datalist) {
                datalist.innerHTML = combined.map(item =>
                    `<option value="${escapeHtml(item.symbol)}">${escapeHtml(item.name || item.symbol)}</option>`
                ).join('');
            }

            const symbolEl = document.getElementById('oc-symbol-select');
            if (symbolEl && !ocCatalogLoaded) {
                ocCatalogLoaded = true;
                const currentVal = symbolEl.value || ocActiveSymbol || 'NIFTY';
                let html = '';
                if (indices.length > 0) {
                    html += '<optgroup label="Indices (સૂચકાંક)">';
                    html += indices.map(i => `<option value="${escapeHtml(i.symbol)}">${escapeHtml(formatOcLabelWithLot(i.name || i.symbol, i.symbol))}</option>`).join('');
                    html += '</optgroup>';
                }
                if (commodities.length > 0) {
                    html += '<optgroup label="Commodities (સોનું / ચાંદી)">';
                    html += commodities.map(c => `<option value="${escapeHtml(c.symbol)}">${escapeHtml(formatOcLabelWithLot(c.name || c.symbol, c.symbol))}</option>`).join('');
                    html += '</optgroup>';
                }
                if (stocks.length > 0) {
                    html += '<optgroup label="All F&amp;O Stocks (બધી સ્ક્રિપ્ટ)">';
                    html += stocks.map(s => `<option value="${escapeHtml(s.symbol)}">${escapeHtml(formatOcLabelWithLot(`${s.symbol} — ${s.name || s.symbol}`, s.symbol))}</option>`).join('');
                    html += '</optgroup>';
                }
                if (html) {
                    symbolEl.innerHTML = html;
                    ensureSelectHasSymbol(symbolEl, currentVal, currentVal);
                }
            }
        } catch (err) {
            console.warn('[Option Chain Pro] Scripts catalog load error:', err.message);
        }
    }

    function resolveSymbolFromInput(rawInput) {
        const trimmed = String(rawInput || '').trim();
        if (!trimmed) return '';
        const upper = trimmed.toUpperCase();
        // Direct symbol match
        const exactSym = ocCatalogItems.find(x => String(x.symbol).toUpperCase() === upper);
        if (exactSym) return exactSym.symbol;
        // Partial name match
        const byName = ocCatalogItems.find(x => String(x.name || '').toUpperCase().includes(upper));
        if (byName && upper.length >= 3) return byName.symbol;
        // Clean NSE ticker fallback
        return upper.replace(/[^A-Z0-9&.-]/g, '');
    }

    function selectAndLoadScript(symbol) {
        const clean = String(symbol || '').trim().toUpperCase();
        if (!clean) return;
        ocActiveSymbol = clean;
        ocPendingScrollAtm = true;
        ocPrevPrices.clear();
        ocFetchInFlight = false;

        const symbolEl = document.getElementById('oc-symbol-select');
        const expiryEl = document.getElementById('oc-expiry-select');
        if (expiryEl) {
            expiryEl.dataset.populated = '';
            expiryEl.value = '';
        }
        const match = ocCatalogItems.find(x => String(x.symbol).toUpperCase() === clean);
        ensureSelectHasSymbol(symbolEl, clean, match?.name || clean);
        syncQuickButtons(clean);
        fetchOptionChainData(clean, '');
    }

    async function fetchOptionChainData(forceSymbol, forceExpiry) {
        const isExplicitChange = forceSymbol !== undefined || forceExpiry !== undefined;
        if (ocFetchInFlight && !isExplicitChange) return;
        const symbolEl = document.getElementById('oc-symbol-select');
        const expiryEl = document.getElementById('oc-expiry-select');
        const symbol = forceSymbol || ocActiveSymbol || (symbolEl ? symbolEl.value : 'NIFTY');
        const expiry = forceExpiry !== undefined ? forceExpiry : (expiryEl ? expiryEl.value : '');

        const mySeq = ++ocRequestSeq;
        ocFetchInFlight = true;
        try {
            const url = `/api/option-chain?symbol=${encodeURIComponent(symbol)}&expiry=${encodeURIComponent(expiry)}&full=1`;
            const res = await fetch(url, { cache: 'no-store' });
            const data = await res.json();
            if (!res.ok) {
                throw new Error(data?.error || `HTTP ${res.status}`);
            }
            if (mySeq !== ocRequestSeq) return;
            if (typeof window.__rfPublishLiveOptionChain === 'function') {
                window.__rfPublishLiveOptionChain(data?.symbol || symbol, data);
            }
            renderOptionChain(data);
        } catch (err) {
            if (mySeq !== ocRequestSeq) return;
            console.warn('[Option Chain Pro] Fetch error:', err.message);
            const banner = document.getElementById('oc-status-msg');
            if (banner) {
                banner.textContent = `Live Option Chain feed warning: ${err.message}. Retrying...`;
                banner.classList.remove('hidden');
            }
        } finally {
            if (mySeq === ocRequestSeq) {
                ocFetchInFlight = false;
            }
        }
    }

    function sliceRowsByRange(rows) {
        if (!Array.isArray(rows) || rows.length === 0) return [];
        const rangeEl = document.getElementById('oc-range-select');
        const mode = rangeEl ? rangeEl.value : '30';
        if (mode === 'all' || rows.length <= 31) return rows;

        const atmIdx = rows.findIndex(r => r.isAtm);
        const center = atmIdx >= 0 ? atmIdx : Math.floor(rows.length / 2);
        const half = 15; // ±15 strikes (31 total rows around ATM)
        const start = Math.max(0, center - half);
        const end = Math.min(rows.length, center + half + 1);
        return rows.slice(start, end);
    }

    function scrollAtmIntoView() {
        const wrap = document.getElementById('oc-table-scroll-wrap');
        const atmRow = document.querySelector('#oc-tbody tr.oc-atm-row');
        if (!wrap || !atmRow) return;
        const targetTop = Math.max(0, atmRow.offsetTop - (wrap.clientHeight / 2) + (atmRow.clientHeight / 2));
        wrap.scrollTo({ top: targetTop, behavior: 'smooth' });
    }

    function renderOptionChain(data) {
        const banner = document.getElementById('oc-status-msg');
        if (banner) {
            if (data.noFno && data.message) {
                banner.textContent = data.message;
                banner.classList.remove('hidden');
            } else {
                banner.classList.add('hidden');
            }
        }

        if (data.symbol) {
            ocActiveSymbol = String(data.symbol).toUpperCase();
            syncQuickButtons(ocActiveSymbol);
            const symbolEl = document.getElementById('oc-symbol-select');
            ensureSelectHasSymbol(symbolEl, ocActiveSymbol, data.displayName || ocActiveSymbol);
        }

        const isUsd = String(data.currency || 'INR').toUpperCase() === 'USD';
        const curSym = isUsd ? '$' : '₹';

        const spotLabelEl = document.getElementById('oc-spot-label');
        const spotValEl = document.getElementById('oc-spot-val');
        const spotChgEl = document.getElementById('oc-spot-chg');
        const atmValEl = document.getElementById('oc-atm-val');
        const expiryValEl = document.getElementById('oc-expiry-display');
        const pcrValEl = document.getElementById('oc-pcr-val');
        const totalCeVolEl = document.getElementById('oc-total-ce-vol');
        const totalPeVolEl = document.getElementById('oc-total-pe-vol');
        const lastUpdatedEl = document.getElementById('oc-last-updated');
        const sourceBadgeEl = document.getElementById('oc-source-badge');
        const mcxBadgeEl = document.getElementById('oc-mcx-badge');
        const thCeLtp = document.getElementById('oc-th-ce-ltp');
        const thPeLtp = document.getElementById('oc-th-pe-ltp');

        if (thCeLtp) thCeLtp.textContent = `LTP (${curSym})`;
        if (thPeLtp) thPeLtp.textContent = `LTP (${curSym})`;
        if (spotLabelEl) {
            const baseSpotLbl = `${data.displayName || data.symbol || 'SPOT'} PRICE`;
            spotLabelEl.textContent = formatOcLabelWithLot(baseSpotLbl, data.symbol || ocActiveSymbol, data);
        }
        if (sourceBadgeEl && data.source) {
            sourceBadgeEl.textContent = data.source;
        }

        if (spotValEl) {
            spotValEl.textContent = data.spotPrice !== null && data.spotPrice !== undefined
                ? `${curSym}${formatPrice(data.spotPrice)}`
                : '--';
        }
        if (spotChgEl) {
            if (data.spotChange !== null && data.spotChange !== undefined && data.spotChangePct !== null && data.spotChangePct !== undefined) {
                const chg = Number(data.spotChange);
                const pct = Number(data.spotChangePct);
                const chgSign = chg >= 0 ? '+' : '';
                spotChgEl.textContent = `${chgSign}${formatPrice(chg)} (${chgSign}${pct.toFixed(2)}%)`;
                spotChgEl.className = chg >= 0 ? 'cp-stat-sub text-success' : 'cp-stat-sub text-danger';
            } else {
                spotChgEl.textContent = '--';
                spotChgEl.className = 'cp-stat-sub';
            }
        }

        if (mcxBadgeEl) {
            if (data.mcxInr && data.mcxInr.price) {
                const mChg = Number(data.mcxInr.change || 0);
                const mSign = mChg >= 0 ? '+' : '';
                const expTag = data.mcxInr.expiry ? ` • Exp ${data.mcxInr.expiry}` : '';
                mcxBadgeEl.textContent = `MCX INR (${data.mcxInr.unit || ''}${expTag}): ₹${formatPrice(data.mcxInr.price)} (${mSign}${formatPrice(mChg)})`;
                mcxBadgeEl.classList.remove('hidden');
            } else {
                mcxBadgeEl.classList.add('hidden');
            }
        }

        if (atmValEl) {
            atmValEl.textContent = data.atmStrike ? `${isUsd ? '$' : ''}${formatNumber(data.atmStrike)}` : '--';
        }
        if (expiryValEl) expiryValEl.textContent = data.expiry || '-';

        // Populate Expiry dropdown dynamically per script
        const expiryEl = document.getElementById('oc-expiry-select');
        if (expiryEl) {
            if (Array.isArray(data.expiries) && data.expiries.length > 0) {
                const expKey = `${data.symbol}:${data.expiries.join(',')}`;
                if (expiryEl.dataset.expKey !== expKey) {
                    expiryEl.innerHTML = data.expiries.map(exp => `<option value="${escapeHtml(exp)}">${escapeHtml(exp)}</option>`).join('');
                    expiryEl.dataset.expKey = expKey;
                    expiryEl.dataset.populated = '1';
                    expiryEl.dataset.symbol = data.symbol;
                }
                if (data.expiry && expiryEl.value !== data.expiry) {
                    expiryEl.value = data.expiry;
                }
            } else {
                expiryEl.innerHTML = '<option value="">No Expiry</option>';
                expiryEl.dataset.expKey = '';
                expiryEl.dataset.populated = '1';
                expiryEl.dataset.symbol = data.symbol || '';
            }
        }

        const sum = data.summary || {};
        const totalPeOi = Number(sum.totalPeOi || 0);
        const totalCeOi = Number(sum.totalCeOi || 0);
        const totalPeVol = Number(sum.totalPeVol || sum.putWindowTotalVol || 0);
        const totalCeVol = Number(sum.totalCeVol || sum.callWindowTotalVol || 0);
        const pcr = totalCeOi > 0 ? (totalPeOi / totalCeOi) : (totalCeVol > 0 ? (totalPeVol / totalCeVol) : 0);

        if (pcrValEl) pcrValEl.textContent = pcr > 0 ? pcr.toFixed(2) : '--';
        if (totalCeVolEl) totalCeVolEl.textContent = formatNumber(totalCeVol);
        if (totalPeVolEl) totalPeVolEl.textContent = formatNumber(totalPeVol);
        if (lastUpdatedEl) {
            lastUpdatedEl.textContent = `${data.symbol || ''} • ${new Date().toLocaleTimeString()} (2x/s Live)`;
        }

        const tbody = document.getElementById('oc-tbody');
        if (!tbody) return;

        const allRows = Array.isArray(data.rows) ? data.rows : [];
        if (allRows.length === 0) {
            const msg = data.noFno
                ? escapeHtml(data.message || `${data.symbol} માં Option Chain ઉપલબ્ધ નથી.`)
                : 'No option chain contracts available for this expiry.';
            tbody.innerHTML = `<tr><td colspan="13" style="text-align:center; padding:2rem; color:var(--text-secondary);">${msg}</td></tr>`;
            ocLastData = data;
            return;
        }

        const rows = sliceRowsByRange(allRows);
        let html = '';
        for (const r of rows) {
            const isAtm = Boolean(r.isAtm);
            const rowClass = isAtm ? 'oc-atm-row' : '';
            const ceItm = r.callMoneyness === 'ITM';
            const peItm = r.putMoneyness === 'ITM';

            const ceLtpKey = `ce_${data.symbol}_${r.strike}`;
            const peLtpKey = `pe_${data.symbol}_${r.strike}`;
            const oldCeLtp = ocPrevPrices.has(ceLtpKey) ? ocPrevPrices.get(ceLtpKey) : r.ceLtp;
            const oldPeLtp = ocPrevPrices.has(peLtpKey) ? ocPrevPrices.get(peLtpKey) : r.peLtp;
            const ceFlash = r.ceLtp > oldCeLtp ? 'flash-green' : (r.ceLtp < oldCeLtp ? 'flash-red' : '');
            const peFlash = r.peLtp > oldPeLtp ? 'flash-green' : (r.peLtp < oldPeLtp ? 'flash-red' : '');

            ocPrevPrices.set(ceLtpKey, r.ceLtp);
            ocPrevPrices.set(peLtpKey, r.peLtp);

            const ceChgClass = r.ceChange >= 0 ? 'text-success' : 'text-danger';
            const peChgClass = r.peChange >= 0 ? 'text-success' : 'text-danger';
            const ceChgOiClass = r.ceChgOi > 0 ? 'text-success' : (r.ceChgOi < 0 ? 'text-danger' : '');
            const peChgOiClass = r.peChgOi > 0 ? 'text-success' : (r.peChgOi < 0 ? 'text-danger' : '');

            html += `
                <tr class="${rowClass}">
                    <td class="oc-col-oi ${ceItm ? 'oc-itm' : ''}">${formatNumber(r.ceOi)}</td>
                    <td class="oc-col-oi-chg ${ceItm ? 'oc-itm' : ''} ${ceChgOiClass}">${formatSignedNumber(r.ceChgOi)}</td>
                    <td class="oc-col-vol ${ceItm ? 'oc-itm' : ''}">${formatNumber(r.ceVolume)}</td>
                    <td class="oc-col-iv ${ceItm ? 'oc-itm' : ''}">${formatIv(r.ceIv)}</td>
                    <td class="oc-col-ltp ${ceItm ? 'oc-itm' : ''} ${ceFlash}"><strong>${curSym}${formatPrice(r.ceLtp)}</strong></td>
                    <td class="oc-col-chg ${ceItm ? 'oc-itm' : ''} ${ceChgClass}">${r.ceChange >= 0 ? '+' : ''}${formatPrice(r.ceChange)}</td>

                    <td class="oc-col-strike ${isAtm ? 'oc-strike-atm' : ''}">
                        <span>${isUsd ? '$' : ''}${formatNumber(r.strike)}</span>
                        ${isAtm ? '<span class="oc-atm-badge">ATM</span>' : ''}
                    </td>

                    <td class="oc-col-ltp ${peItm ? 'oc-itm' : ''} ${peFlash}"><strong>${curSym}${formatPrice(r.peLtp)}</strong></td>
                    <td class="oc-col-chg ${peItm ? 'oc-itm' : ''} ${peChgClass}">${r.peChange >= 0 ? '+' : ''}${formatPrice(r.peChange)}</td>
                    <td class="oc-col-iv ${peItm ? 'oc-itm' : ''}">${formatIv(r.peIv)}</td>
                    <td class="oc-col-vol ${peItm ? 'oc-itm' : ''}">${formatNumber(r.peVolume)}</td>
                    <td class="oc-col-oi-chg ${peItm ? 'oc-itm' : ''} ${peChgOiClass}">${formatSignedNumber(r.peChgOi)}</td>
                    <td class="oc-col-oi ${peItm ? 'oc-itm' : ''}">${formatNumber(r.peOi)}</td>
                </tr>
            `;
        }
        tbody.innerHTML = html;
        ocLastData = data;

        if (ocPendingScrollAtm) {
            ocPendingScrollAtm = false;
            requestAnimationFrame(() => scrollAtmIntoView());
        }
    }

    function startOcPolling() {
        if (ocPollingTimer) clearInterval(ocPollingTimer);
        // 2x per 1 second = every 500ms
        ocPollingTimer = setInterval(() => {
            if (!isOcAutoRefresh) return;
            const tabContent = document.getElementById('option-chain-tab-content');
            if (!tabContent || tabContent.classList.contains('hidden')) return;
            fetchOptionChainData();
        }, 500);
    }

    window.initOptionChainTab = function() {
        const tabBtn = document.getElementById('tab-option-chain');
        const tabContent = document.getElementById('option-chain-tab-content');
        const symbolEl = document.getElementById('oc-symbol-select');
        const expiryEl = document.getElementById('oc-expiry-select');
        const rangeEl = document.getElementById('oc-range-select');
        const refreshBtn = document.getElementById('oc-refresh-btn');
        const searchInput = document.getElementById('oc-custom-search');
        const searchBtn = document.getElementById('oc-search-btn');

        if (!tabBtn || !tabContent) return;

        if (!document.body.dataset.ocTabWired) {
            document.body.dataset.ocTabWired = '1';

            loadScriptsCatalog();

            tabBtn.addEventListener('click', () => {
                if (typeof window.__rfHideAllTabs === 'function') {
                    window.__rfHideAllTabs();
                }
                tabBtn.classList.add('active');
                tabContent.classList.remove('hidden');
                if (typeof window.RfTerminalUI?.updateActiveWorkspaceTitle === 'function') {
                    window.RfTerminalUI.updateActiveWorkspaceTitle();
                }
                ocPendingScrollAtm = true;
                if (!ocCatalogLoaded) loadScriptsCatalog();
                fetchOptionChainData();
            });

            // Quick script buttons
            document.querySelectorAll('#oc-quick-pills .oc-quick-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const sym = btn.dataset.ocSym;
                    if (sym) {
                        if (searchInput) searchInput.value = '';
                        selectAndLoadScript(sym);
                    }
                });
            });

            if (symbolEl) {
                symbolEl.addEventListener('change', () => {
                    if (searchInput) searchInput.value = '';
                    selectAndLoadScript(symbolEl.value);
                });
            }

            if (expiryEl) {
                expiryEl.addEventListener('change', () => {
                    ocPendingScrollAtm = true;
                    fetchOptionChainData(ocActiveSymbol || (symbolEl ? symbolEl.value : 'NIFTY'), expiryEl.value);
                });
            }

            if (rangeEl) {
                rangeEl.addEventListener('change', () => {
                    if (ocLastData) {
                        ocPendingScrollAtm = true;
                        renderOptionChain(ocLastData);
                    }
                });
            }

            if (searchInput) {
                searchInput.addEventListener('input', () => {
                    const val = searchInput.value.trim();
                    if (ocSearchDebounceTimer) clearTimeout(ocSearchDebounceTimer);
                    if (val.length >= 2) {
                        ocSearchDebounceTimer = setTimeout(() => loadScriptsCatalog(val), 250);
                    }
                });
                searchInput.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        const resolved = resolveSymbolFromInput(searchInput.value);
                        if (resolved) selectAndLoadScript(resolved);
                    }
                });
                searchInput.addEventListener('change', () => {
                    const val = searchInput.value.trim();
                    const exact = ocCatalogItems.find(x => String(x.symbol).toUpperCase() === val.toUpperCase());
                    if (exact) {
                        selectAndLoadScript(exact.symbol);
                    }
                });
            }

            if (searchBtn) {
                searchBtn.addEventListener('click', () => {
                    const resolved = resolveSymbolFromInput(searchInput ? searchInput.value : '');
                    if (resolved) {
                        selectAndLoadScript(resolved);
                    } else if (typeof window.showNotification === 'function') {
                        window.showNotification('કૃપા કરીને શેર કે સ્ક્રિપ્ટનું નામ દાખલ કરો', 'info');
                    }
                });
            }

            if (refreshBtn) {
                refreshBtn.addEventListener('click', () => {
                    fetchOptionChainData();
                    if (typeof window.showNotification === 'function') {
                        window.showNotification('Option chain refreshed successfully', 'success');
                    }
                });
            }

            startOcPolling();
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => window.initOptionChainTab());
    } else {
        window.initOptionChainTab();
    }
})();
