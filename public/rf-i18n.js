// =========================================================================
// Rahul Finance — Complete Bilingual Localization Engine (English & Gujarati)
// Translates the entire application UI into Gujarati while strictly keeping
// numbers (0-9), prices, script/stock/index names, and technical tickers in English.
// Persists selection in localStorage ('rf_lang') & supports ?lang=gu|en
// =========================================================================
(function (root) {
    'use strict';

    const STORAGE_KEY = 'rf_lang';
    const SUPPORTED = ['en', 'gu'];

    const GUJ_DIGIT_MAP = {
        '૦': '0', '૧': '1', '૨': '2', '૩': '3', '૪': '4',
        '૫': '5', '૬': '6', '૭': '7', '૮': '8', '૯': '9'
    };

    function toEnglishDigits(str) {
        return String(str ?? '').replace(/[૦-૯]/g, ch => GUJ_DIGIT_MAP[ch] || ch);
    }

    const DICT = {
        en: {
            brand_sub: 'Trading Terminal',
            nav_group_terminal: 'Terminal',
            nav_group_portfolio: 'Portfolio & Research',
            nav_group_scanners: 'Scanners & Markets',
            nav_group_portals: 'Integrated Portals',
            nav_overview: 'Market Overview',
            nav_candle_chart: 'Candle Chart',
            nav_ai_charts: 'AI Charts',
            nav_ai_digital: 'AI DIGITAL',
            nav_ai_digital_list: 'AI DIGITAL LIST',
            nav_option_tips: 'OPTION TIPS',
            nav_call_put: 'Call Put (MMI)',
            nav_option_chain: 'Option Chain',
            nav_portfolio: 'My Portfolio',
            nav_watchlist: 'Watchlist',
            nav_research: 'Stock Research',
            nav_morning_picks: 'Morning Picks',
            nav_investor_advice: 'Investor Advice',
            nav_vol_promoter: 'Vol & Promoter',
            nav_circuits: 'Circuits',
            nav_intraday: 'Intraday',
            nav_master_piece: 'MASTER PIECE',
            nav_global_indices: 'Global Indices',
            nav_results: 'Results & Dividends',
            nav_samco: 'SAMCO Web',
            nav_whatsapp: 'WhatsApp Web',
            ws_overview: 'Market Overview',
            ws_candle_chart: 'Candle Chart Terminal',
            ws_ai_charts: 'AI Charts — Multi-Screen & Option Chain',
            ws_ai_digital: 'AI DIGITAL — Strict Institutional Strategy',
            ws_ai_digital_list: 'AI DIGITAL LIST',
            ws_option_tips: 'OPTION TIPS — 2x/s Live',
            ws_call_put: 'Call Put & MMI Sentiment',
            ws_option_chain: 'Option Chain Pro',
            ws_portfolio: 'My Portfolio',
            ws_watchlist: 'Watchlist',
            ws_research: 'Stock Research',
            ws_morning_picks: 'Morning Buy Picks',
            ws_investor_advice: 'Super Investor Advice',
            ws_vol_promoter: 'Vol & Promoter',
            ws_circuits: 'Circuits Scanner',
            ws_intraday: 'Intraday Scanner',
            ws_master_piece: 'MASTER PIECE (Top 5)',
            ws_global_indices: 'Global Indices',
            ws_results: 'Results & Dividends',
            ws_samco: 'SAMCO Web Portal',
            ws_whatsapp: 'WhatsApp Web Portal',
            topbar_search: 'Jump to symbol, NIFTY, GOLD, RELIANCE...',
            topbar_terminal: 'Terminal',
            theme_light: 'Light',
            theme_dark: 'Dark',
            sidebar_settings: 'Settings',
            sidebar_cloud_ready: 'Cloud Ready',
            sidebar_user: 'User',
            pwa_install_app: 'Install App',
            pwa_install_ios: 'Install on iOS',
            pwa_offline_banner: 'Offline Mode — Showing last saved data. Portfolio & Watchlist edits work offline and auto-sync when online.',
            pwa_last_saved: 'Last Saved',
            // AI Charts Workspace
            aic_title: 'AI Charts',
            aic_subtitle: 'Unified AI Expert Indicator (5M) · EMA(20,60) + Supertrend(7,2) + VWAP + BB(20,2) + Volume',
            aic_layout_single: '1×1 Single',
            aic_layout_split: 'Split (2)',
            aic_layout_grid: 'Grid (2×2)',
            aic_layout_cascade: 'Cascade',
            aic_add_chart: '+ Add Chart',
            aic_arrange_cascade: 'Arrange Cascade',
            aic_toggle_oc: 'Option Chain',
            aic_field_script: 'Script',
            aic_field_expiry: 'Expiry',
            aic_field_pts: 'Profit Pts',
            aic_search_placeholder: 'Search any NSE script...',
            aic_btn_load: 'Load',
            aic_oc_title: 'Call / Put Option Chain',
            aic_oc_range_10: '±10 Strikes',
            aic_oc_range_12: '±12 Strikes',
            aic_oc_range_20: '±20 Strikes',
            aic_oc_range_all: 'All Strikes',
            aic_oc_spot: 'Spot',
            aic_oc_atm: 'ATM',
            aic_oc_pcr: 'PCR',
            aic_oc_calls: 'CALLS (CE)',
            aic_oc_strike: 'STRIKE',
            aic_oc_puts: 'PUTS (PE)',
            aic_oc_price: 'PRICE',
            aic_oc_foot: 'Click any CE / PE LTP to pin strike on the active AI Chart',
            aic_oc_loading: '{sym} Option Chain loading...',
            aic_oc_empty: 'Option Chain not available for this script.',
            aic_chart_loading: 'Loading {sym} ({tf}) AI Chart...',
            aic_chart_no_data: 'Chart data unavailable for {sym}.',
            aic_ledger_scanning: 'Scanning {min}–{max} pts AI confluence signals...',
            aic_ledger_empty: 'No {min}–{max} pts AI signal found right now (sideways market filter).',
            aic_rule_target: 'Target: {min}–{max} pts',
            // AI Signal Windows
            aic_sig_buy: '▲ AI BUY',
            aic_sig_sell: '▼ AI SELL',
            aic_sig_entry: 'Entry',
            aic_sig_target: 'Target',
            aic_sig_sl: 'Stop Loss',
            aic_sig_target_hit: '✓ TARGET HIT',
            aic_sig_sl_hit: '✕ SL HIT',
            aic_sig_pts_badge: '+{pts} PTS',
            aic_status_target_hit: 'TARGET HIT ✓',
            aic_status_sl_hit: 'SL HIT ✕',
            aic_status_active: 'ACTIVE',
            aic_sig_time: 'Time',
            aic_sig_entry_price: 'Entry Price',
            aic_sig_pts_targeted: 'Points Targeted',
            aic_sig_tgt1: 'Tgt 1',
            aic_sig_tgt2: 'Tgt 2',
            aic_sig_sl1: 'Stop Loss',
            aic_sig_sl2: 'Stop Loss',
            aic_sig_results: 'Results',
            aic_pts_unit: 'pts',
            aic_sig_atm_call: 'ATM CALL',
            aic_sig_atm_put: 'ATM PUT',
            aic_res_target_achieved: 'Target Achieved',
            aic_res_tgt1_achieved: 'Target 1 Achieved',
            aic_res_tgt2_achieved: 'Target 2 Achieved',
            aic_res_sl_triggered: 'Stop Loss Triggered',
            aic_res_active: 'Active',
            aic_single_fs_btn: 'Full Screen (1×1)',
            aic_single_fs_title: 'AI Charts — Single (1×1) Full Screen (Double-Click or ESC to Exit)',
            aic_split_fs_btn: 'Full Screen (Split)',
            aic_split_fs_title: 'AI Charts — Split (2) Full Screen (Double-Click or ESC to Exit)',
            aic_grid_fs_btn: 'Full Screen (2×2)',
            aic_grid_fs_title: 'AI Charts — Grid (2×2) Full Screen (Double-Click or ESC to Exit)',
            aic_cascade_fs_btn: 'Full Screen (Cascade)',
            aic_cascade_fs_title: 'AI Charts — Cascade Full Screen (Double-Click or ESC to Exit)',
            aic_grid_fs_exit: 'Exit Full Screen',
            aic_dir_buy: 'BUY',
            aic_dir_sell: 'SELL',
            aic_trend_bull: 'Bull',
            aic_trend_bear: 'Bear',
            aic_opt_indicators: 'Optional Indicators:',
            aic_ind_ema: 'EMA CROSS (20,60)',
            aic_ind_st: 'SUPER TREND (7,2)',
            aic_ind_vwap: 'VWAP ((H+L+C)/3)',
            aic_ind_bb: 'BOLLINGER (20,2,SMA)',
            aic_ind_pivot: 'PIVOT (P/R/S)',
            aic_ind_vol: 'VOLUME',
            aic_ind_all_on: 'All On',
            aic_ind_all_off: 'Clear All',
            aic_ind_btn: 'Indicators',
            aic_ind_my_picks: 'My Picks',
            aic_ind_apply_all: 'Apply to All',
            aic_ind_pane_title: 'Chart Indicators',
            aic_ind_global_tag: 'Synced',
            aic_ind_custom_tag: 'Custom',
            aic_ind_none_active: 'Clean View (Click Ind to add)',
            // AI DIGITAL Workspace
            aid_title: 'AI DIGITAL',
            aid_subtitle: 'Strict 5-Gate Strategy (5M) · VWAP + BB(20,2)/KC TTM Squeeze + ADX(>22) + EMA(9,21) + RSI(>60/<40) · ATR SL & MCX 1.5x Vol',
            aid_indicators_label: 'AI DIGITAL 5 Indicators:',
            aid_ind_vwap: 'VWAP',
            aid_ind_ema921: 'EMA (9, 21)',
            aid_ind_squeeze: 'BB(20,2)+KC TTM Squeeze',
            aid_ind_adx_rsi: 'ADX(14 >22) + RSI(14)',
            aid_ind_vol: 'VOL (1.5x Spike)',
            aid_ledger_empty: 'No signal yet — Waiting for all 5 strict AI DIGITAL gates to align (no false/sideways alerts).',
            aid_single_fs_title: 'AI DIGITAL — Single (1×1) Full Screen (Double-Click or ESC to Exit)',
            aid_split_fs_title: 'AI DIGITAL — Split (2) Full Screen (Double-Click or ESC to Exit)',
            aid_grid_fs_title: 'AI DIGITAL — Grid (2×2) Full Screen (Double-Click or ESC to Exit)',
            aid_cascade_fs_title: 'AI DIGITAL — Cascade Full Screen (Double-Click or ESC to Exit)',
            // Candle Chart Basic Workspace
            ccb_single_fs_title: 'Candle Chart Basic — Single (1×1) Full Screen (Double-Click or ESC to Exit)',
            ccb_split_fs_title: 'Candle Chart Basic — Split (2) Full Screen (Double-Click or ESC to Exit)',
            ccb_grid_fs_title: 'Candle Chart Basic — Grid (2×2) Full Screen (Double-Click or ESC to Exit)',
            ccb_cascade_fs_title: 'Candle Chart Basic — Cascade Full Screen (Double-Click or ESC to Exit)',
            ccb_ind_adx: 'ADX (14 >22)'
        },
        gu: {
            brand_sub: 'ટ્રેડિંગ ટર્મિનલ',
            nav_group_terminal: 'ટર્મિનલ',
            nav_group_portfolio: 'પોર્ટફોલિયો અને રિસર્ચ',
            nav_group_scanners: 'સ્કેનર્સ અને માર્કેટ',
            nav_group_portals: 'ઇન્ટિગ્રેટેડ પોર્ટલ્સ',
            nav_overview: 'માર્કેટ ઓવરવ્યૂ',
            nav_candle_chart: 'કેન્ડલ ચાર્ટ',
            nav_ai_charts: 'AI ચાર્ટ્સ',
            nav_ai_digital: 'AI DIGITAL',
            nav_ai_digital_list: 'AI DIGITAL LIST',
            nav_option_tips: 'ઓપ્શન ટિપ્સ',
            nav_call_put: 'કોલ પુટ (MMI)',
            nav_option_chain: 'ઓપ્શન ચેઇન',
            nav_portfolio: 'મારો પોર્ટફોલિયો',
            nav_watchlist: 'વોચલિસ્ટ',
            nav_research: 'સ્ટોક રિસર્ચ',
            nav_morning_picks: 'મોર્નિંગ પિક્સ',
            nav_investor_advice: 'ઇન્વેસ્ટર એડવાઇસ',
            nav_vol_promoter: 'વોલ્યુમ અને પ્રમોટર',
            nav_circuits: 'સર્કિટ્સ',
            nav_intraday: 'ઇન્ટ્રાડે',
            nav_master_piece: 'માસ્ટર પીસ',
            nav_global_indices: 'ગ્લોબલ ઇન્ડાઇસિસ',
            nav_results: 'રિઝલ્ટ અને ડિવિડન્ડ',
            nav_samco: 'SAMCO વેબ',
            nav_whatsapp: 'વોટ્સએપ વેબ',
            ws_overview: 'માર્કેટ ઓવરવ્યૂ',
            ws_candle_chart: 'કેન્ડલ ચાર્ટ ટર્મિનલ',
            ws_ai_charts: 'AI ચાર્ટ્સ — મલ્ટી-સ્ક્રીન અને ઓપ્શન ચેઇન',
            ws_ai_digital: 'AI DIGITAL — કડક 5-ઇન્ડિકેટર સ્ટ્રેટેજી',
            ws_ai_digital_list: 'AI DIGITAL LIST',
            ws_option_tips: 'ઓપ્શન ટિપ્સ — 2x/s લાઈવ',
            ws_call_put: 'કોલ પુટ અને MMI સેન્ટિમેન્ટ',
            ws_option_chain: 'ઓપ્શન ચેઇન પ્રો',
            ws_portfolio: 'મારો પોર્ટફોલિયો',
            ws_watchlist: 'વોચલિસ્ટ',
            ws_research: 'સ્ટોક રિસર્ચ',
            ws_morning_picks: 'મોર્નિંગ બાય પિક્સ',
            ws_investor_advice: 'સુપર ઇન્વેસ્ટર એડવાઇસ',
            ws_vol_promoter: 'વોલ્યુમ અને પ્રમોટર',
            ws_circuits: 'સર્કિટ સ્કેનર',
            ws_intraday: 'ઇન્ટ્રાડે સ્કેનર',
            ws_master_piece: 'માસ્ટર પીસ (ટોપ 5)',
            ws_global_indices: 'ગ્લોબલ ઇન્ડાઇસિસ',
            ws_results: 'રિઝલ્ટ અને ડિવિડન્ડ',
            ws_samco: 'SAMCO વેબ પોર્ટલ',
            ws_whatsapp: 'વોટ્સએપ વેબ પોર્ટલ',
            topbar_search: 'સ્ક્રીપ્ટ શોધો: NIFTY, GOLD, RELIANCE...',
            topbar_terminal: 'ટર્મિનલ',
            theme_light: 'લાઇટ',
            theme_dark: 'ડાર્ક',
            sidebar_settings: 'સેટિંગ્સ',
            sidebar_cloud_ready: 'ક્લાઉડ તૈયાર',
            sidebar_user: 'યુઝર',
            pwa_install_app: 'એપ ઇન્સ્ટોલ કરો',
            pwa_install_ios: 'iOS પર ઇન્સ્ટોલ કરો',
            pwa_offline_banner: 'ઓફલાઇન મોડ — છેલ્લો સેવ થયેલ ડેટા દેખાઈ રહ્યો છે. પોર્ટફોલિયો અને વોચલિસ્ટ ફેરફાર ઓફલાઇન પણ સેવ થશે.',
            pwa_last_saved: 'છેલ્લે સેવ',
            // AI Charts Workspace (strictly English digits 0-9)
            aic_title: 'AI ચાર્ટ્સ',
            aic_subtitle: 'એકીકૃત AI એક્સપર્ટ ઈન્ડિકેટર (5M) · EMA(20,60) + Supertrend(7,2) + VWAP + BB(20,2) + Volume',
            aic_layout_single: '1×1 સિંગલ',
            aic_layout_split: 'સ્પ્લિટ (2)',
            aic_layout_grid: 'ગ્રિડ (2×2)',
            aic_layout_cascade: 'કેસ્કેડ',
            aic_add_chart: '+ નવો ચાર્ટ',
            aic_arrange_cascade: 'કેસ્કેડ ગોઠવો',
            aic_toggle_oc: 'ઓપ્શન ચેઇન',
            aic_field_script: 'સ્ક્રીપ્ટ',
            aic_field_expiry: 'એક્સપાયરી',
            aic_field_pts: 'પ્રોફિટ પોઈન્ટ',
            aic_search_placeholder: 'કોઈપણ NSE સ્ક્રીપ્ટ શોધો...',
            aic_btn_load: 'લોડ કરો',
            aic_oc_title: 'કોલ / પુટ ઓપ્શન ચેઇન',
            aic_oc_range_10: '±10 સ્ટ્રાઈક',
            aic_oc_range_12: '±12 સ્ટ્રાઈક',
            aic_oc_range_20: '±20 સ્ટ્રાઈક',
            aic_oc_range_all: 'તમામ સ્ટ્રાઈક',
            aic_oc_spot: 'સ્પોટ ભાવ',
            aic_oc_atm: 'ATM સ્ટ્રાઈક',
            aic_oc_pcr: 'PCR',
            aic_oc_calls: 'કોલ (CE)',
            aic_oc_strike: 'સ્ટ્રાઈક',
            aic_oc_puts: 'પુટ (PE)',
            aic_oc_price: 'ભાવ',
            aic_oc_foot: 'AI ચાર્ટ પર પિન કરવા કોઈપણ CE / PE ભાવ પર ક્લિક કરો',
            aic_oc_loading: '{sym} ઓપ્શન ચેઇન લોડ થઈ રહી છે...',
            aic_oc_empty: 'આ સ્ક્રીપ્ટ માટે ઓપ્શન ચેઇન ઉપલબ્ધ નથી.',
            aic_chart_loading: '{sym} ({tf}) AI ચાર્ટ લોડ થઈ રહ્યો છે...',
            aic_chart_no_data: '{sym} માટે ચાર્ટ ડેટા ઉપલબ્ધ નથી.',
            aic_ledger_scanning: '{min}–{max} પોઈન્ટ AI સિગ્નલ સ્કેન થઈ રહ્યા છે...',
            aic_ledger_empty: 'હાલમાં {min}–{max} પોઈન્ટ પ્રોફિટ ક્ષમતા ધરાવતું AI સિગ્નલ મળ્યું નથી (સાઇડવેઝ માર્કેટ ફિલ્ટર).',
            aic_rule_target: 'ટાર્ગેટ: {min}–{max} પોઈન્ટ',
            // AI Signal Windows
            aic_sig_buy: '▲ AI ખરીદી',
            aic_sig_sell: '▼ AI વેચાણ',
            aic_sig_entry: 'એન્ટ્રી',
            aic_sig_target: 'ટાર્ગેટ',
            aic_sig_sl: 'સ્ટોપલોસ',
            aic_sig_target_hit: '✓ ટાર્ગેટ હીટ',
            aic_sig_sl_hit: '✕ સ્ટોપલોસ હીટ',
            aic_sig_pts_badge: '+{pts} પોઈન્ટ',
            aic_status_target_hit: 'ટાર્ગેટ હીટ ✓',
            aic_status_sl_hit: 'સ્ટોપલોસ હીટ ✕',
            aic_status_active: 'સક્રિય',
            aic_sig_time: 'સમય',
            aic_sig_entry_price: 'એન્ટ્રી પ્રાઈસ',
            aic_sig_pts_targeted: 'ટાર્ગેટ પોઈન્ટ',
            aic_sig_tgt1: 'ટાર્ગેટ 1',
            aic_sig_tgt2: 'ટાર્ગેટ 2',
            aic_sig_sl1: 'સ્ટોપલોસ',
            aic_sig_sl2: 'સ્ટોપલોસ',
            aic_sig_results: 'પરિણામ',
            aic_pts_unit: 'પોઈન્ટ',
            aic_sig_atm_call: 'ATM કોલ',
            aic_sig_atm_put: 'ATM પુટ',
            aic_res_target_achieved: 'ટાર્ગેટ એચીવ',
            aic_res_tgt1_achieved: 'ટાર્ગેટ 1 એચીવ',
            aic_res_tgt2_achieved: 'ટાર્ગેટ 2 એચીવ',
            aic_res_sl_triggered: 'સ્ટોપલોસ ટ્રીગર',
            aic_res_active: 'સક્રિય',
            aic_single_fs_btn: 'ફુલ સ્ક્રીન (1×1)',
            aic_single_fs_title: 'AI ચાર્ટ્સ — સિંગલ (1×1) ફુલ સ્ક્રીન (બહાર નીકળવા ડબલ-ક્લિક અથવા ESC)',
            aic_split_fs_btn: 'ફુલ સ્ક્રીન (સ્પ્લિટ 2)',
            aic_split_fs_title: 'AI ચાર્ટ્સ — સ્પ્લિટ (2) ફુલ સ્ક્રીન (બહાર નીકળવા ડબલ-ક્લિક અથવા ESC)',
            aic_grid_fs_btn: 'ફુલ સ્ક્રીન (2×2)',
            aic_grid_fs_title: 'AI ચાર્ટ્સ — ગ્રિડ (2×2) ફુલ સ્ક્રીન (બહાર નીકળવા ડબલ-ક્લિક અથવા ESC)',
            aic_cascade_fs_btn: 'ફુલ સ્ક્રીન (કેસ્કેડ)',
            aic_cascade_fs_title: 'AI ચાર્ટ્સ — કેસ્કેડ ફુલ સ્ક્રીન (બહાર નીકળવા ડબલ-ક્લિક અથવા ESC)',
            aic_grid_fs_exit: 'ફુલ સ્ક્રીન બંધ કરો',
            aic_dir_buy: 'ખરીદી',
            aic_dir_sell: 'વેચાણ',
            aic_trend_bull: 'તેજી',
            aic_trend_bear: 'મંદી',
            aic_opt_indicators: 'વૈકલ્પિક ઇન્ડિકેટર્સ:',
            aic_ind_ema: 'EMA CROSS (20,60)',
            aic_ind_st: 'SUPER TREND (7,2)',
            aic_ind_vwap: 'VWAP ((H+L+C)/3)',
            aic_ind_bb: 'BOLLINGER (20,2,SMA)',
            aic_ind_pivot: 'PIVOT (પિવોટ)',
            aic_ind_vol: 'VOLUME (વોલ્યુમ)',
            aic_ind_all_on: 'બધા ચાલુ',
            aic_ind_all_off: 'બધા બંધ',
            aic_ind_btn: 'ઇન્ડિકેટર્સ',
            aic_ind_my_picks: 'મારા સિલેક્ટ',
            aic_ind_apply_all: 'બધામાં લાગુ',
            aic_ind_pane_title: 'ચાર્ટ ઇન્ડિકેટર્સ',
            aic_ind_global_tag: 'સિંક',
            aic_ind_custom_tag: 'કસ્ટમ',
            aic_ind_none_active: 'ક્લીન ચાર્ટ (Ind ક્લિક કરો)',
            // AI DIGITAL Workspace (strictly English digits 0-9 & indicator names)
            aid_title: 'AI DIGITAL',
            aid_subtitle: 'કડક 5-નિયમ સ્ટ્રેટેજી (5M) · VWAP + BB(20,2)/KC TTM Squeeze + ADX(>22) + EMA(9,21) + RSI(>60/<40) · ATR SL અને MCX 1.5x Vol',
            aid_indicators_label: 'AI DIGITAL 5 ઇન્ડિકેટર્સ:',
            aid_ind_vwap: 'VWAP',
            aid_ind_ema921: 'EMA (9, 21)',
            aid_ind_squeeze: 'BB(20,2)+KC TTM Squeeze',
            aid_ind_adx_rsi: 'ADX(14 >22) + RSI(14)',
            aid_ind_vol: 'VOL (1.5x Spike)',
            aid_ledger_empty: 'હાલમાં 5 નિયમ મુજબનું પાકું સિગ્નલ મળ્યું નથી — સાઇડવેઝ માર્કેટમાં ખોટા સિગ્નલ બંધ રાખેલ છે.',
            aid_single_fs_title: 'AI DIGITAL — સિંગલ (1×1) ફુલ સ્ક્રીન (બહાર નીકળવા ડબલ-ક્લિક અથવા ESC)',
            aid_split_fs_title: 'AI DIGITAL — સ્પ્લિટ (2) ફુલ સ્ક્રીન (બહાર નીકળવા ડબલ-ક્લિક અથવા ESC)',
            aid_grid_fs_title: 'AI DIGITAL — ગ્રિડ (2×2) ફુલ સ્ક્રીન (બહાર નીકળવા ડબલ-ક્લિક અથવા ESC)',
            aid_cascade_fs_title: 'AI DIGITAL — કેસ્કેડ ફુલ સ્ક્રીન (બહાર નીકળવા ડબલ-ક્લિક અથવા ESC)',
            // Candle Chart Basic Workspace
            ccb_single_fs_title: 'Candle Chart Basic — સિંગલ (1×1) ફુલ સ્ક્રીન (બહાર નીકળવા ડબલ-ક્લિક અથવા ESC)',
            ccb_split_fs_title: 'Candle Chart Basic — સ્પ્લિટ (2) ફુલ સ્ક્રીન (બહાર નીકળવા ડબલ-ક્લિક અથવા ESC)',
            ccb_grid_fs_title: 'Candle Chart Basic — ગ્રિડ (2×2) ફુલ સ્ક્રીન (બહાર નીકળવા ડબલ-ક્લિક અથવા ESC)',
            ccb_cascade_fs_title: 'Candle Chart Basic — કેસ્કેડ ફુલ સ્ક્રીન (બહાર નીકળવા ડબલ-ક્લિક અથવા ESC)',
            ccb_ind_adx: 'ADX (14 >22)'
        }
    };

    // Exact phrase dictionary (lowercase key -> Gujarati with English digits & script names preserved)
    const EXACT_GU_MAP = new Map([
        // Navigation, workspaces & general headers
        ['market overview', 'માર્કેટ ઓવરવ્યૂ'],
        ['market pulse', 'માર્કેટ પલ્સ'],
        ['quick actions', 'ઝડપી ક્રિયાઓ'],
        ['top movers', 'ટોપ મૂવર્સ'],
        ['top gainers', 'ટોપ ગેઇનર્સ'],
        ['top losers', 'ટોપ લૂઝર્સ'],
        ['market breadth', 'માર્કેટ બ્રેડ્થ'],
        ['advances', 'વધેલા શેર'],
        ['declines', 'ઘટેલા શેર'],
        ['unchanged', 'સ્થિર'],
        ['trading terminal', 'ટ્રેડિંગ ટર્મિનલ'],
        ['terminal', 'ટર્મિનલ'],
        ['candle chart', 'કેન્ડલ ચાર્ટ'],
        ['candle chart terminal', 'કેન્ડલ ચાર્ટ ટર્મિનલ'],
        ['ai charts', 'AI ચાર્ટ્સ'],
        ['ai digital', 'AI DIGITAL'],
        ['strong call (ce)', 'STRONG CALL (CE)'],
        ['strong put (pe)', 'STRONG PUT (PE)'],
        ['option tips', 'ઓપ્શન ટિપ્સ'],
        ['call put (mmi)', 'કોલ પુટ (MMI)'],
        ['call put & mmi sentiment', 'કોલ પુટ અને MMI સેન્ટિમેન્ટ'],
        ['option chain', 'ઓપ્શન ચેઇન'],
        ['option chain pro', 'ઓપ્શન ચેઇન પ્રો'],
        ['my portfolio', 'મારો પોર્ટફોલિયો'],
        ['portfolio', 'પોર્ટફોલિયો'],
        ['watchlist', 'વોચલિસ્ટ'],
        ['my watchlist', 'મારી વોચલિસ્ટ'],
        ['stock research', 'સ્ટોક રિસર્ચ'],
        ['morning picks', 'મોર્નિંગ પિક્સ'],
        ['morning buy picks', 'મોર્નિંગ બાય પિક્સ'],
        ['investor advice', 'ઇન્વેસ્ટર એડવાઇસ'],
        ['super investor advice', 'સુપર ઇન્વેસ્ટર એડવાઇસ'],
        ['vol & promoter', 'વોલ્યુમ અને પ્રમોટર'],
        ['circuits', 'સર્કિટ્સ'],
        ['circuits scanner', 'સર્કિટ સ્કેનર'],
        ['upper circuit', 'અપર સર્કિટ'],
        ['lower circuit', 'લોઅર સર્કિટ'],
        ['intraday', 'ઇન્ટ્રાડે'],
        ['intraday scanner', 'ઇન્ટ્રાડે સ્કેનર'],
        ['master piece', 'માસ્ટર પીસ'],
        ['global indices', 'ગ્લોબલ ઇન્ડાઇસિસ'],
        ['results & dividends', 'રિઝલ્ટ અને ડિવિડન્ડ'],
        ['corporate actions', 'કોર્પોરેટ એક્શન્સ'],
        ['samco web', 'SAMCO વેબ'],
        ['samco web portal', 'SAMCO વેબ પોર્ટલ'],
        ['whatsapp web', 'વોટ્સએપ વેબ'],
        ['whatsapp web portal', 'વોટ્સએપ વેબ પોર્ટલ'],
        ['admin console', 'એડમિન કન્સોલ'],
        ['settings', 'સેટિંગ્સ'],
        ['profile', 'પ્રોફાઇલ'],
        ['sign out', 'સાઇન આઉટ'],
        ['logout', 'લોગ આઉટ'],
        ['sign in', 'સાઇન ઇન'],
        ['login', 'લોગિન'],
        ['change password', 'પાસવર્ડ બદલો'],
        ['install app', 'એપ ઇન્સ્ટોલ કરો'],
        ['install on ios', 'iOS પર ઇન્સ્ટોલ કરો'],

        // Statuses & badges
        ['open', 'ચાલુ'],
        ['closed', 'બંધ'],
        ['live', 'લાઇવ'],
        ['offline', 'ઓફલાઇન'],
        ['online', 'ઓનલાઇન'],
        ['active', 'સક્રિય'],
        ['loading...', 'લોડ થઈ રહ્યું છે...'],
        ['loading', 'લોડ થઈ રહ્યું છે'],
        ['connecting...', 'કનેક્ટ થઈ રહ્યું છે...'],
        ['connected', 'કનેક્ટેડ'],
        ['disconnected', 'ડિસ્કનેક્ટેડ'],
        ['synced', 'સિંક થયેલ'],
        ['cloud ready', 'ક્લાઉડ તૈયાર'],
        ['saved locally', 'લોકલી સેવ થયેલ'],
        ['spot (auto)', 'સ્પોટ (ઓટો)'],
        ['near month', 'ચાલુ મહિનો'],
        ['front month', 'ચાલુ મહિનો'],
        ['auto', 'ઓટો'],

        // Buttons & common actions
        ['refresh', 'રિફ્રેશ'],
        ['reload', 'રીલોડ'],
        ['load', 'લોડ કરો'],
        ['search', 'શોધો'],
        ['filter', 'ફિલ્ટર'],
        ['reset', 'રીસેટ'],
        ['reset defaults', 'ડિફોલ્ટ રીસેટ'],
        ['clear', 'સાફ કરો'],
        ['clear all', 'બધા બંધ'],
        ['all on', 'બધા ચાલુ'],
        ['save', 'સેવ કરો'],
        ['cancel', 'રદ કરો'],
        ['close', 'બંધ કરો'],
        ['delete', 'કાઢી નાખો'],
        ['remove', 'દૂર કરો'],
        ['edit', 'ફેરફાર કરો'],
        ['add', 'ઉમેરો'],
        ['update', 'અપડેટ કરો'],
        ['apply', 'લાગુ કરો'],
        ['submit', 'સબમિટ કરો'],
        ['download', 'ડાઉનલોડ'],
        ['export', 'એક્સપોર્ટ'],
        ['export csv', 'CSV એક્સપોર્ટ'],
        ['import', 'ઇમ્પોર્ટ'],
        ['upload', 'અપલોડ'],
        ['view', 'જુઓ'],
        ['view chart', 'ચાર્ટ જુઓ'],
        ['open chart', 'ચાર્ટ ખોલો'],
        ['full screen', 'ફુલ સ્ક્રીન'],
        ['fullscreen', 'ફુલ સ્ક્રીન'],
        ['exit full screen', 'ફુલ સ્ક્રીન બંધ કરો'],
        ['minimize', 'મિનિમાઇઝ'],
        ['new tab', 'નવું ટેબ'],
        ['back', 'પાછા'],
        ['next', 'આગળ'],
        ['prev', 'પાછળ'],
        ['all', 'બધા'],
        ['none', 'કોઈ નહીં'],
        ['yes', 'હા'],
        ['no', 'ના'],
        ['ok', 'બરાબર'],

        // Portfolio & Watchlist
        ['add transaction', 'ટ્રાન્ઝેક્શન ઉમેરો'],
        ['add new transaction', 'નવું ટ્રાન્ઝેક્શન ઉમેરો'],
        ['add share', 'શેર ઉમેરો'],
        ['add stock', 'સ્ટોક ઉમેરો'],
        ['add to portfolio', 'પોર્ટફોલિયોમાં ઉમેરો'],
        ['add to watchlist', 'વોચલિસ્ટમાં ઉમેરો'],
        ['in watchlist', 'વોચલિસ્ટમાં છે'],
        ['remove from watchlist', 'વોચલિસ્ટમાંથી દૂર કરો'],
        ['clear watchlist', 'વોચલિસ્ટ ખાલી કરો'],
        ['total invested', 'કુલ રોકાણ'],
        ['current value', 'હાલની કિંમત'],
        ['total p&l', 'કુલ નફો / નુકસાન'],
        ['total profit / loss', 'કુલ નફો / નુકસાન'],
        ['overall p&l', 'કુલ નફો / નુકસાન'],
        ["day's p&l", 'આજનો નફો / નુકસાન'],
        ['day p&l', 'આજનો નફો / નુકસાન'],
        ['net p&l', 'ચોખ્ખો નફો / નુકસાન'],
        ['unrealized p&l', 'ચાલુ નફો / નુકસાન'],
        ['realized p&l', 'બુક થયેલ નફો / નુકસાન'],
        ['holdings', 'હોલ્ડિંગ્સ'],
        ['transactions', 'ટ્રાન્ઝેક્શન્સ'],
        ['transaction history', 'ટ્રાન્ઝેક્શન ઇતિહાસ'],
        ['transaction type', 'ટ્રાન્ઝેક્શન પ્રકાર'],
        ['buy price', 'ખરીદ ભાવ'],
        ['avg buy price', 'સરેરાશ ખરીદ ભાવ'],
        ['avg price', 'સરેરાશ ભાવ'],
        ['current price', 'હાલનો ભાવ'],
        ['live price', 'લાઇવ ભાવ'],
        ['quantity', 'જથ્થો (Qty)'],
        ['qty', 'જથ્થો'],
        ['date', 'તારીખ'],
        ['buy date', 'ખરીદ તારીખ'],
        ['invested', 'રોકાણ'],
        ['invested value', 'રોકાણ રકમ'],
        ['market value', 'બજાર કિંમત'],
        ['returns', 'વળતર'],
        ['return %', 'વળતર %'],
        ['notes', 'નોંધ'],
        ['actions', 'ક્રિયાઓ'],
        ['action', 'ક્રિયા'],
        ['status', 'સ્થિતિ'],
        ['symbol', 'સ્ક્રીપ્ટ'],
        ['stock', 'સ્ટોક'],
        ['stock name', 'સ્ટોક નામ'],
        ['company', 'કંપની'],
        ['company name', 'કંપની નામ'],
        ['sector', 'સેક્ટર'],
        ['price', 'ભાવ'],
        ['change', 'ફેરફાર'],
        ['change %', 'ફેરફાર %'],
        ['volume', 'વોલ્યુમ'],
        ['high', 'હાઇ'],
        ['low', 'લો'],
        ['close', 'બંધ ભાવ'],
        ['prev close', 'પાછલો બંધ'],
        ['52w high', '52W હાઇ'],
        ['52w low', '52W લો'],
        ['market cap', 'માર્કેટ કેપ'],
        ['dividend', 'ડિવિડન્ડ'],
        ['bonus', 'બોનસ'],
        ['split', 'સ્પ્લિટ'],
        ['rights', 'રાઇટ્સ'],
        ['board meeting', 'બોર્ડ મીટિંગ'],
        ['ex-date', 'એક્સ-ડેટ'],
        ['record date', 'રેકોર્ડ ડેટ'],
        ['purpose', 'હેતુ'],
        ['subject', 'વિષય'],

        // Trading signals, Order Ticket, Charts & Option Chain
        ['strong buy', 'મજબૂત ખરીદી'],
        ['mid buy', 'મધ્યમ ખરીદી'],
        ['low buy', 'લો ખરીદી'],
        ['avg buy', 'સામાન્ય ખરીદી'],
        ['strong sell', 'મજબૂત વેચાણ'],
        ['mid sell', 'મધ્યમ વેચાણ'],
        ['low sell', 'લો વેચાણ'],
        ['avg sell', 'સામાન્ય વેચાણ'],
        ['buy', 'ખરીદી'],
        ['sell', 'વેચાણ'],
        ['hold', 'હોલ્ડ'],
        ['neutral', 'તટસ્થ'],
        ['bullish', 'તેજી'],
        ['bearish', 'મંદી'],
        ['strong bullish', 'મજબૂત તેજી'],
        ['strong bearish', 'મજબૂત મંદી'],
        ['entry', 'એન્ટ્રી'],
        ['entry :', 'એન્ટ્રી :'],
        ['target', 'ટાર્ગેટ'],
        ['target 1', 'ટાર્ગેટ 1'],
        ['target 2', 'ટાર્ગેટ 2'],
        ['stop loss', 'સ્ટોપલોસ'],
        ['stoploss', 'સ્ટોપલોસ'],
        ['result', 'પરિણામ'],
        ['result :', 'પરિણામ :'],
        ['target achieved', 'ટાર્ગેટ એચીવ'],
        ['target hit', 'ટાર્ગેટ હીટ'],
        ['tgt hit', 'ટાર્ગેટ હીટ'],
        ['stop loss triggered', 'સ્ટોપલોસ ટ્રીગર'],
        ['sl hit', 'સ્ટોપલોસ હીટ'],
        ['win rate', 'જીત દર'],
        ['indicators', 'ઇન્ડિકેટર્સ'],
        ['optional indicators:', 'વૈકલ્પિક ઇન્ડિકેટર્સ:'],
        ['trendline', 'ટ્રેન્ડલાઇન'],
        ['draw trendline', 'ટ્રેન્ડલાઇન દોરો'],
        ['clear lines', 'લાઇન સાફ કરો'],
        ['timeframe', 'ટાઇમફ્રેમ'],
        ['time frame', 'ટાઇમફ્રેમ'],
        ['expiry', 'એક્સપાયરી'],
        ['expiry date', 'એક્સપાયરી તારીખ'],
        ['strike', 'સ્ટ્રાઈક'],
        ['strikes', 'સ્ટ્રાઈક'],
        ['calls', 'કોલ'],
        ['puts', 'પુટ'],
        ['call volume', 'કોલ વોલ્યુમ'],
        ['put volume', 'પુટ વોલ્યુમ'],
        ['open interest', 'ઓપન ઇન્ટરેસ્ટ (OI)'],
        ['max pain', 'મેક્સ પેઇન'],
        ['sentiment', 'સેન્ટિમેન્ટ'],
        ['market mood index', 'માર્કેટ મૂડ ઇન્ડેક્સ (MMI)'],
        ['extreme fear', 'અત્યંત ડર'],
        ['fear', 'ડર'],
        ['greed', 'લાલચ'],
        ['extreme greed', 'અત્યંત લાલચ'],
        ['order ticket', 'ઓર્ડર ટિકિટ'],
        ['quick order', 'ઝડપી ઓર્ડર'],
        ['place order', 'ઓર્ડર મૂકો'],
        ['market order', 'માર્કેટ ઓર્ડર'],
        ['limit order', 'લિમિટ ઓર્ડર'],
        ['server proxy', 'સર્વર પ્રોક્સી'],
        ['direct', 'ડાયરેક્ટ'],
        ['keyboard shortcuts', 'કીબોર્ડ શોર્ટકટ્સ'],
        ['command palette', 'કમાન્ડ પેલેટ'],
        ['theme', 'થીમ'],
        ['dark mode', 'ડાર્ક મોડ'],
        ['light mode', 'લાઇટ મોડ'],
        ['live stream', 'લાઇવ સ્ટ્રીમ'],
        ['websocket stream', 'વેબસોકેટ સ્ટ્રીમ'],
        ['data source', 'ડેટા સોર્સ'],
        ['no data found', 'કોઈ ડેટા મળ્યો નથી'],
        ['no records found', 'કોઈ રેકોર્ડ મળ્યો નથી'],
        ['no transactions yet', 'હજી સુધી કોઈ ટ્રાન્ઝેક્શન નથી'],
        ['your watchlist is empty', 'તમારી વોચલિસ્ટ ખાલી છે'],
        ['live market terminal', 'લાઇવ માર્કેટ ટર્મિનલ'],
        ['open chart terminal', 'ચાર્ટ ટર્મિનલ ખોલો'],
        ['real-time indian benchmarks, comex/mcx gold & silver parity, global indices, breadth & live 1s option tips.', 'રીયલ-ટાઈમ ભારતીય બેન્ચમાર્ક, COMEX/MCX Gold અને Silver પેરિટી, ગ્લોબલ ઇન્ડાઇસિસ, માર્કેટ બ્રેડ્થ અને લાઇવ 1s ઓપ્શન ટિપ્સ.'],
        ['market breadth & portfolio snapshot', 'માર્કેટ બ્રેડ્થ અને પોર્ટફોલિયો સ્નેપશોટ'],
        ['latest 1s option & brokerage tips', 'તાજા 1s ઓપ્શન અને બ્રોકરેજ ટિપ્સ'],
        ['double-click row for chart', 'ચાર્ટ માટે રો પર ડબલ-ક્લિક કરો'],
        ['add/edit share transaction', 'શેર ટ્રાન્ઝેક્શન ઉમેરો / ફેરફાર કરો'],
        ['company name / symbol', 'કંપનીનું નામ / સિમ્બોલ'],
        ['total realized / live p&l', 'કુલ નફો / લાઇવ નુકસાન'],
        ['holdings allocation', 'હોલ્ડિંગ્સ ફાળવણી'],
        ['symbol profit & loss', 'સિમ્બોલ નફો અને નુકસાન'],
        ['top active positions', 'મુખ્ય સક્રિય પોઝિશન'],
        ['net ₹ performance', 'નેટ ₹ પ્રદર્શન'],
        ['using local cache', 'લોકલ કેશ વપરાય છે']
    ]);

    // Phrase replacements for longer UI strings / labels (longest first, case-insensitive, word-bounded)
    const PHRASE_REPLACEMENTS = [
        ['Target 1 Achieved', 'ટાર્ગેટ 1 એચીવ'],
        ['Target 2 Achieved', 'ટાર્ગેટ 2 એચીવ'],
        ['Target Achieved', 'ટાર્ગેટ એચીવ'],
        ['Stop Loss Triggered', 'સ્ટોપલોસ ટ્રીગર'],
        ['Double-click to open', 'ખોલવા માટે ડબલ-ક્લિક કરો:'],
        ['Real-time Indian benchmarks, COMEX/MCX Gold & Silver parity, Global Indices, breadth & Live 1s Option Tips.', 'રીયલ-ટાઈમ ભારતીય બેન્ચમાર્ક, COMEX/MCX Gold અને Silver પેરિટી, ગ્લોબલ ઇન્ડાઇસિસ, માર્કેટ બ્રેડ્થ અને લાઇવ 1s ઓપ્શન ટિપ્સ.'],
        ['Market Breadth & Portfolio Snapshot', 'માર્કેટ બ્રેડ્થ અને પોર્ટફોલિયો સ્નેપશોટ'],
        ['Latest 1s Option & Brokerage Tips', 'તાજા 1s ઓપ્શન અને બ્રોકરેજ ટિપ્સ'],
        ['Double-Click or ESC to Exit', 'બહાર નીકળવા ડબલ-ક્લિક અથવા ESC'],
        ['Double-click row for chart', 'ચાર્ટ માટે રો પર ડબલ-ક્લિક કરો'],
        ['Total Realized / Live P&L', 'કુલ નફો / લાઇવ નુકસાન'],
        ['Add/Edit Share Transaction', 'શેર ટ્રાન્ઝેક્શન ઉમેરો / ફેરફાર કરો'],
        ['Company Name / Symbol', 'કંપનીનું નામ / સિમ્બોલ'],
        ['Live Market Terminal', 'લાઇવ માર્કેટ ટર્મિનલ'],
        ['Open Chart Terminal', 'ચાર્ટ ટર્મિનલ ખોલો'],
        ['Symbol Profit & Loss', 'સિમ્બોલ નફો અને નુકસાન'],
        ['Holdings Allocation', 'હોલ્ડિંગ્સ ફાળવણી'],
        ['Top Active Positions', 'મુખ્ય સક્રિય પોઝિશન'],
        ['Net ₹ Performance', 'નેટ ₹ પ્રદર્શન'],
        ['Using Local Cache', 'લોકલ કેશ વપરાય છે'],
        ['Exit Full Screen', 'ફુલ સ્ક્રીન બંધ કરો'],
        ['Active Holdings', 'સક્રિય હોલ્ડિંગ્સ'],
        ['Sold Holdings', 'વેચેલા હોલ્ડિંગ્સ'],
        ['Market Breadth', 'માર્કેટ બ્રેડ્થ'],
        ['Full Screen', 'ફુલ સ્ક્રીન'],
        ['Server Proxy', 'સર્વર પ્રોક્સી'],
        ['Install App', 'એપ ઇન્સ્ટોલ કરો'],
        ['Offline Mode', 'ઓફલાઇન મોડ'],
        ['Last Saved', 'છેલ્લે સેવ'],
        ['Last Updated', 'છેલ્લું અપડેટ'],
        ['Market Overview', 'માર્કેટ ઓવરવ્યૂ'],
        ['Market Mood Index', 'માર્કેટ મૂડ ઇન્ડેક્સ'],
        ['Option Chain Pro', 'ઓપ્શન ચેઇન પ્રો'],
        ['Option Chain', 'ઓપ્શન ચેઇન'],
        ['Option Tips', 'ઓપ્શન ટિપ્સ'],
        ['Candle Chart', 'કેન્ડલ ચાર્ટ'],
        ['My Portfolio', 'મારો પોર્ટફોલિયો'],
        ['Stock Research', 'સ્ટોક રિસર્ચ'],
        ['Morning Picks', 'મોર્નિંગ પિક્સ'],
        ['Investor Advice', 'ઇન્વેસ્ટર એડવાઇસ'],
        ['Global Indices', 'ગ્લોબલ ઇન્ડાઇસિસ'],
        ['Results & Dividends', 'રિઝલ્ટ અને ડિવિડન્ડ'],
        ['Add Transaction', 'ટ્રાન્ઝેક્શન ઉમેરો'],
        ['Total Invested', 'કુલ રોકાણ'],
        ['Current Value', 'હાલની કિંમત'],
        ['Current Price', 'હાલનો ભાવ'],
        ['Avg Buy Price', 'સરેરાશ ખરીદ ભાવ'],
        ['Buy Date', 'ખરીદ તારીખ'],
        ['Buy Rate', 'ખરીદ ભાવ'],
        ['Sell Date', 'વેચાણ તારીખ'],
        ['Sell Rate', 'વેચાણ ભાવ'],
        ['Prev Day', 'અગાઉનો દિવસ'],
        ['Updated', 'અપડેટ'],
        ['Total P&L', 'કુલ નફો/નુકસાન'],
        ["Day's P&L", 'આજનો નફો/નુકસાન'],
        ['Upper Circuit', 'અપર સર્કિટ'],
        ['Lower Circuit', 'લોઅર સર્કિટ'],
        ['Strong Bullish', 'મજબૂત તેજી'],
        ['Strong Bearish', 'મજબૂત મંદી'],
        ['Strong Buy', 'મજબૂત ખરીદી'],
        ['Mid Buy', 'મધ્યમ ખરીદી'],
        ['Low Buy', 'લો ખરીદી'],
        ['Avg Buy', 'સામાન્ય ખરીદી'],
        ['Strong Sell', 'મજબૂત વેચાણ'],
        ['Mid Sell', 'મધ્યમ વેચાણ'],
        ['Low Sell', 'લો વેચાણ'],
        ['Avg Sell', 'સામાન્ય વેચાણ'],
        ['Target Hit', 'ટાર્ગેટ હીટ'],
        ['Tgt Hit', 'ટાર્ગેટ હીટ'],
        ['Stop Loss', 'સ્ટોપલોસ'],
        ['SL Hit', 'સ્ટોપલોસ હીટ'],
        ['Spot (Auto)', 'સ્પોટ (ઓટો)'],
        ['Near Month', 'ચાલુ મહિનો'],
        ['Front Month', 'ચાલુ મહિનો'],
        ['All Strikes', 'તમામ સ્ટ્રાઈક'],
        ['Open Interest', 'ઓપન ઇન્ટરેસ્ટ'],
        ['New Tab', 'નવું ટેબ'],
        ['Add Chart', 'નવો ચાર્ટ'],
        ['Reset Defaults', 'ડિફોલ્ટ રીસેટ'],
        ['Clear All', 'બધા બંધ'],
        ['All On', 'બધા ચાલુ'],
        ['Loading', 'લોડ થઈ રહ્યું છે'],
        ['Refresh', 'રિફ્રેશ'],
        ['Reload', 'રીલોડ'],
        ['Search', 'શોધો'],
        ['Strikes', 'સ્ટ્રાઈક'],
        ['Strike', 'સ્ટ્રાઈક'],
        ['Expiry', 'એક્સપાયરી'],
        ['Entry', 'એન્ટ્રી'],
        ['Target', 'ટાર્ગેટ'],
        ['Result', 'પરિણામ'],
        ['Active', 'સક્રિય'],
        ['Bullish', 'તેજી'],
        ['Bearish', 'મંદી'],
        ['Neutral', 'તટસ્થ'],
        ['Portfolio', 'પોર્ટફોલિયો'],
        ['Watchlist', 'વોચલિસ્ટ'],
        ['Indicators', 'ઇન્ડિકેટર્સ'],
        ['Quantity', 'જથ્થો'],
        ['Password', 'પાસવર્ડ'],
        ['Terminal', 'ટર્મિનલ'],
        ['Snapshot', 'સ્નેપશોટ'],
        ['Week', 'અઠવાડિયું'],
        ['Price', 'ભાવ'],
        ['Profit', 'પ્રોફિટ'],
        ['Points', 'પોઈન્ટ'],
        ['Win', 'જીત'],
        ['Chart', 'ચાર્ટ'],
        ['Live', 'લાઇવ'],
        ['Open', 'ચાલુ'],
        ['Closed', 'બંધ'],
        ['Save', 'સેવ કરો'],
        ['Cancel', 'રદ કરો'],
        ['Close', 'બંધ કરો'],
        ['Delete', 'કાઢી નાખો'],
        ['Edit', 'ફેરફાર'],
        ['Download', 'ડાઉનલોડ'],
        ['Upload', 'અપલોડ'],
        ['Export', 'એક્સપોર્ટ'],
        ['Filter', 'ફિલ્ટર'],
        ['Settings', 'સેટિંગ્સ']
    ];

    // Protected script / ticker / technical tokens that MUST NEVER be mangled
    const PROTECTED_EXACT = new Set([
        'NIFTY', 'NIFTY 50', 'NIFTY50', 'SENSEX', 'BANK NIFTY', 'BANKNIFTY',
        'FIN NIFTY', 'FINNIFTY', 'MIDCP NIFTY', 'MIDCPNIFTY', 'BANKEX',
        'GOLD', 'GOLD MINI', 'SILVER', 'SILVER MINI', 'MCX', 'NSE', 'BSE', 'COMEX',
        'NASDAQ', 'NASDAQ 100', 'HANG SENG', 'DOW JONES', 'S&P 500', 'DAX', 'NIKKEI', 'KOSPI',
        'USD / INR', 'USD/INR', 'INR', 'USD', 'HK$', 'CE', 'PE', 'OI', 'IV', 'PCR',
        'LTP', 'ATM', 'ITM', 'OTM', 'CMP', 'EMA', 'SMA', 'VWAP', 'RSI', 'ATR', 'BB', 'ST',
        'SAMCO', 'WHATSAPP', 'EN', 'GU', '1M', '3M', '5M', '10M', '15M', '30M', '1H', '4H', '1D', '1Y',
        '1×1', '2×2', '2X/S', 'ESC', 'CTRL+K', 'CMD+K'
    ]);

    function isLikelyPureNumberOrTicker(text) {
        const s = String(text || '').trim();
        if (!s) return true;
        // Already contains no ASCII letters (pure Gujarati / numbers / symbols)
        if (!/[A-Za-z]/.test(s)) return true;
        // Pure price/number/date/time/percent/range/expiry like "₹1,30,118.00", "2027-02-05 ★", "+1.25%", "5M"
        if (/^[₹$€£¥+\-±•·✓✕▲▼★\s0-9.,:%/()×–—|]+$/.test(s)) return true;
        if (/^\d{4}-\d{2}-\d{2}(\s*[★(].*)?$/.test(s)) return true;
        if (/^[+-]?\d+(\.\d+)?\s*(pts|pt|m|h|d|w|y|k|l|cr|x|%|s)?$/i.test(s)) return true;
        const upper = s.toUpperCase();
        if (PROTECTED_EXACT.has(upper)) return true;
        // Pure script / stock ticker (e.g. RELIANCE, TCS, HDFCBANK, TATAMOTORS, ^NSEI, GC=F, GOLD_INR, SILVERM_INR, NIFTY26APR24000CE)
        if (/^[\^]?[A-Z0-9][A-Z0-9._=&/\-]{1,22}$/.test(s) && s === upper && !EXACT_GU_MAP.has(s.toLowerCase())) {
            return true;
        }
        // Standard benchmark script labels like "GOLD /10g (₹)", "GOLD MINI (₹)", "SILVER /kg (₹)", "SILVER MINI (₹)", "GOLD ($ USD)"
        if (/^(NIFTY\s*50|SENSEX|BANK\s*NIFTY|FIN\s*NIFTY|MIDCP\s*NIFTY|BANKEX|GOLD(\s*MINI)?|SILVER(\s*MINI)?|NASDAQ(\s*100)?|HANG\s*SENG|USD\s*\/\s*INR)(\s*[(\/].*)?$/i.test(s)) {
            return true;
        }
        return false;
    }

    function escapeRegex(s) {
        return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    const COMPILED_PHRASES = PHRASE_REPLACEMENTS.map(([en, gu]) => ({
        re: new RegExp(`\\b${escapeRegex(en)}\\b`, 'gi'),
        gu
    }));

    /**
     * Pure deterministic English -> Gujarati UI text translator.
     * Preserves ALL numbers (0-9), prices, script/stock names, and technical acronyms.
     */
    function translateTextToGujarati(rawText) {
        if (rawText == null) return '';
        const str = String(rawText);
        const trimmed = str.trim();
        if (!trimmed) return str;

        // Always normalize any Gujarati numerals back to English digits 0-9
        if (!/[A-Za-z]/.test(trimmed)) {
            return toEnglishDigits(str);
        }

        if (isLikelyPureNumberOrTicker(trimmed)) {
            return toEnglishDigits(str);
        }

        const leading = str.match(/^\s*/)?.[0] || '';
        const trailing = str.match(/\s*$/)?.[0] || '';

        const exact = EXACT_GU_MAP.get(trimmed.toLowerCase());
        if (exact) {
            return `${leading}${toEnglishDigits(exact)}${trailing}`;
        }

        // Preserve protected multi-word script names before phrase replacement
        const protectedSlots = [];
        let work = trimmed.replace(
            /\b(NIFTY\s*50|BANK\s*NIFTY|FIN\s*NIFTY|MIDCP\s*NIFTY|GOLD\s*MINI|SILVER\s*MINI|HANG\s*SENG|NASDAQ\s*100|USD\s*\/\s*INR|SENSEX|BANKEX|NIFTY|GOLD|SILVER|NASDAQ|MCX|NSE|BSE|COMEX|SAMCO|WhatsApp|EMA|VWAP|SMA|RSI|ATR|PCR|LTP|ATM|CE|PE|OI|IV)\b/g,
            (m) => {
                const idx = protectedSlots.length;
                protectedSlots.push(m);
                return `__RFSLOT${idx}__`;
            }
        );

        let changed = false;
        for (let i = 0; i < COMPILED_PHRASES.length; i++) {
            const { re, gu } = COMPILED_PHRASES[i];
            re.lastIndex = 0;
            if (re.test(work)) {
                re.lastIndex = 0;
                work = work.replace(re, gu);
                changed = true;
            }
        }

        if (!changed) {
            return toEnglishDigits(str);
        }

        work = work.replace(/__RFSLOT(\d+)__/g, (_, i) => protectedSlots[Number(i)] || '');
        return `${leading}${toEnglishDigits(work)}${trailing}`;
    }

    const listeners = new Set();
    const originalTextMap = new WeakMap();
    const originalAttrMap = new WeakMap();
    let isApplyingDom = false;
    let observer = null;
    let scheduledPass = null;

    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'TEXTAREA', 'CANVAS', 'SVG', 'DATALIST']);
    const SKIP_SELECTOR = '.no-i18n, [data-i18n-skip="1"], .index-label, .index-val, .index-chg, .rf-lang-switch, .sym-cell, .stock-symbol, .ticker-symbol, .oc-strike-cell, .aic-ticker-sym';

    function shouldSkipElement(el) {
        if (!el || el.nodeType !== 1) return true;
        if (SKIP_TAGS.has(el.tagName)) return true;
        if (el.hasAttribute('data-i18n')) return true;
        if (typeof el.closest === 'function' && el.closest(SKIP_SELECTOR)) return true;
        return false;
    }

    function walkAndTranslateSubtree(rootNode, lang) {
        if (typeof document === 'undefined' || !rootNode) return;

        // 1. Text nodes via TreeWalker
        const walker = document.createTreeWalker(
            rootNode,
            NodeFilter.SHOW_TEXT,
            {
                acceptNode(node) {
                    const parent = node.parentElement;
                    if (!parent || shouldSkipElement(parent)) return NodeFilter.FILTER_REJECT;
                    if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_SKIP;
                    return NodeFilter.FILTER_ACCEPT;
                }
            }
        );

        let cur = walker.nextNode();
        while (cur) {
            if (lang === 'gu') {
                if (!originalTextMap.has(cur)) {
                    originalTextMap.set(cur, cur.nodeValue);
                }
                const src = originalTextMap.get(cur);
                const translated = translateTextToGujarati(src);
                if (cur.nodeValue !== translated) {
                    cur.nodeValue = translated;
                }
            } else if (originalTextMap.has(cur)) {
                const orig = originalTextMap.get(cur);
                if (cur.nodeValue !== orig) {
                    cur.nodeValue = orig;
                }
            }
            cur = walker.nextNode();
        }

        // 2. Attributes (placeholder, title) on non-data-i18n-placeholder elements
        const elems = rootNode.nodeType === 1
            ? [rootNode, ...rootNode.querySelectorAll('input[placeholder], textarea[placeholder], [title]')]
            : [];
        for (let i = 0; i < elems.length; i++) {
            const el = elems[i];
            if (shouldSkipElement(el)) continue;
            for (const attr of ['placeholder', 'title']) {
                if (attr === 'placeholder' && el.hasAttribute('data-i18n-placeholder')) continue;
                const val = el.getAttribute(attr);
                if (!val) continue;
                let store = originalAttrMap.get(el);
                if (lang === 'gu') {
                    if (!store) { store = {}; originalAttrMap.set(el, store); }
                    if (!Object.prototype.hasOwnProperty.call(store, attr)) {
                        store[attr] = val;
                    }
                    const nextVal = translateTextToGujarati(store[attr]);
                    if (val !== nextVal) el.setAttribute(attr, nextVal);
                } else if (store && Object.prototype.hasOwnProperty.call(store, attr)) {
                    if (val !== store[attr]) el.setAttribute(attr, store[attr]);
                }
            }
        }
    }

    function normalizeLang(lang) {
        const clean = String(lang || '').trim().toLowerCase();
        return SUPPORTED.includes(clean) ? clean : 'en';
    }

    function detectInitialLang() {
        try {
            if (typeof window !== 'undefined' && window.location && window.location.search) {
                const params = new URLSearchParams(window.location.search);
                const qLang = params.get('lang');
                if (qLang && SUPPORTED.includes(qLang.toLowerCase())) {
                    return qLang.toLowerCase();
                }
            }
        } catch (_) {}
        try {
            if (typeof localStorage !== 'undefined') {
                const saved = localStorage.getItem(STORAGE_KEY);
                if (saved && SUPPORTED.includes(saved)) return saved;
            }
        } catch (_) {}
        return 'en';
    }

    let currentLang = detectInitialLang();

    function t(key, params) {
        const table = DICT[currentLang] || DICT.en;
        let text = Object.prototype.hasOwnProperty.call(table, key)
            ? table[key]
            : (Object.prototype.hasOwnProperty.call(DICT.en, key) ? DICT.en[key] : key);
        if (params && typeof params === 'object') {
            for (const [k, v] of Object.entries(params)) {
                text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v ?? ''));
            }
        }
        return toEnglishDigits(text);
    }

    function ensureObserver() {
        if (typeof MutationObserver === 'undefined' || typeof document === 'undefined' || !document.body) return;
        if (currentLang !== 'gu') {
            if (observer) {
                observer.disconnect();
                observer = null;
            }
            return;
        }
        if (observer) return;
        observer = new MutationObserver((mutations) => {
            if (isApplyingDom || currentLang !== 'gu') return;
            const dirtyNodes = new Set();
            for (let i = 0; i < mutations.length; i++) {
                const m = mutations[i];
                if (m.type === 'childList') {
                    for (let j = 0; j < m.addedNodes.length; j++) {
                        const n = m.addedNodes[j];
                        if (n.nodeType === 1) dirtyNodes.add(n);
                        else if (n.nodeType === 3 && n.parentElement) dirtyNodes.add(n.parentElement);
                    }
                } else if (m.type === 'characterData' && m.target && m.target.parentElement) {
                    const parent = m.target.parentElement;
                    if (!shouldSkipElement(parent)) {
                        // Dynamic update changed text node content -> update source baseline
                        const val = m.target.nodeValue || '';
                        if (/[A-Za-z]/.test(val)) {
                            originalTextMap.set(m.target, val);
                            dirtyNodes.add(parent);
                        }
                    }
                }
            }
            if (dirtyNodes.size === 0) return;
            if (scheduledPass) return;
            const run = () => {
                scheduledPass = null;
                if (currentLang !== 'gu') return;
                isApplyingDom = true;
                try {
                    dirtyNodes.forEach(node => {
                        if (node.isConnected) walkAndTranslateSubtree(node, 'gu');
                    });
                } finally {
                    isApplyingDom = false;
                }
            };
            scheduledPass = typeof requestAnimationFrame === 'function'
                ? requestAnimationFrame(run)
                : setTimeout(run, 16);
        });
        observer.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true
        });
    }

    function applyTranslations() {
        if (typeof document === 'undefined') return;
        isApplyingDom = true;
        try {
            document.documentElement.lang = currentLang;
            document.documentElement.setAttribute('data-lang', currentLang);

            document.querySelectorAll('[data-i18n]').forEach(el => {
                const key = el.getAttribute('data-i18n');
                if (!key) return;
                el.textContent = t(key);
            });

            document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
                const key = el.getAttribute('data-i18n-placeholder');
                if (!key) return;
                el.setAttribute('placeholder', t(key));
            });

            document.querySelectorAll('[data-i18n-workspace-title]').forEach(el => {
                const key = el.getAttribute('data-i18n-workspace-title');
                if (!key) return;
                el.dataset.workspaceTitle = t(key);
            });

            document.querySelectorAll('.rf-lang-btn').forEach(btn => {
                const isActive = btn.dataset.lang === currentLang;
                btn.classList.toggle('active', isActive);
                btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
            });

            if (typeof window !== 'undefined' && window.RfTerminalUI?.updateActiveWorkspaceTitle) {
                window.RfTerminalUI.updateActiveWorkspaceTitle();
            }
            const themeBtn = document.getElementById('theme-toggle-btn');
            if (themeBtn) {
                const isLight = document.documentElement.getAttribute('data-theme') === 'light';
                const span = themeBtn.querySelector('span');
                if (span) span.textContent = t(isLight ? 'theme_dark' : 'theme_light');
            }

            if (document.body) {
                walkAndTranslateSubtree(document.body, currentLang);
            }
        } finally {
            isApplyingDom = false;
        }
        ensureObserver();
    }

    function setLang(nextLang) {
        const normalized = normalizeLang(nextLang);
        currentLang = normalized;
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(STORAGE_KEY, normalized);
            }
        } catch (_) {}
        applyTranslations();
        listeners.forEach(fn => {
            try { fn(normalized); } catch (_) {}
        });
        return normalized;
    }

    function getLang() {
        return currentLang;
    }

    function onChange(fn) {
        if (typeof fn === 'function') listeners.add(fn);
        return () => listeners.delete(fn);
    }

    function initDomBindings() {
        if (typeof document === 'undefined') return;
        document.querySelectorAll('.rf-lang-btn').forEach(btn => {
            if (btn.dataset.i18nBound === '1') return;
            btn.dataset.i18nBound = '1';
            btn.addEventListener('click', () => {
                setLang(btn.dataset.lang);
            });
        });
        applyTranslations();
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initDomBindings);
        } else {
            initDomBindings();
        }
    }

    const api = {
        getLang,
        setLang,
        t,
        toEnglishDigits,
        translateTextToGujarati,
        isLikelyPureNumberOrTicker,
        applyTranslations,
        onChange,
        init: initDomBindings,
        DICT
    };

    if (root && typeof root === 'object') root.RfI18n = api;
    if (typeof window !== 'undefined') window.RfI18n = api;
    if (typeof globalThis !== 'undefined') globalThis.RfI18n = api;
})(typeof window !== 'undefined' ? window : globalThis);
