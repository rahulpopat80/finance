import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadRfI18n() {
    const code = fs.readFileSync(path.resolve('rf-i18n.js'), 'utf8');
    const storage = new Map();
    const sandbox = {
        window: {},
        globalThis: {},
        localStorage: {
            getItem: (k) => (storage.has(k) ? storage.get(k) : null),
            setItem: (k, v) => { storage.set(k, String(v)); },
            removeItem: (k) => { storage.delete(k); }
        },
        console,
        Map,
        WeakMap,
        Set,
        RegExp,
        Array,
        Object,
        String,
        Number,
        JSON
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(code, sandbox);
    return sandbox.RfI18n;
}

test('rf-i18n Gujarati dictionary contains ZERO Gujarati numerals (all digits stay English 0-9)', () => {
    const i18n = loadRfI18n();
    const gujDigitsRegex = /[૦-૯]/;
    for (const [key, val] of Object.entries(i18n.DICT.gu)) {
        assert.equal(
            gujDigitsRegex.test(val),
            false,
            `DICT.gu.${key} must use English digits 0-9, found: ${val}`
        );
    }
    assert.equal(i18n.toEnglishDigits('૨૫-૫૦ પોઈન્ટ (૫૦૦-૧૦૦૦)'), '25-50 પોઈન્ટ (500-1000)');
});

test('rf-i18n keeps numbers, prices, script names, and technical tickers strictly in English', () => {
    const i18n = loadRfI18n();
    const keepUnchanged = [
        'NIFTY 50',
        'SENSEX',
        'BANK NIFTY',
        'GOLD (₹)',
        'SILVER (₹)',
        'GOLD MINI (₹)',
        'SILVER MINI (₹)',
        'RELIANCE',
        'TCS',
        'HDFCBANK',
        '₹1,30,118.00',
        '+361.00 (+0.28%)',
        '25,963.35',
        '2027-02-05 ★',
        'EMA',
        'VWAP',
        '5M',
        'CE',
        'PE'
    ];
    for (const sample of keepUnchanged) {
        const out = i18n.translateTextToGujarati(sample);
        assert.equal(/[૦-૯]/.test(out), false, `Output must not have Gujarati digits: ${out}`);
        assert.equal(out, sample, `Script name / number "${sample}" should stay in English, got "${out}"`);
    }
});

test('rf-i18n translates core UI labels, buttons, statuses, and chart suggestions into Gujarati', () => {
    const i18n = loadRfI18n();
    const uiSamples = [
        'Market Overview',
        'My Portfolio',
        'Add Transaction',
        'Watchlist',
        'Target Achieved',
        'Target 1 Achieved',
        'Target 2 Achieved',
        'Stop Loss Triggered',
        'Install App',
        'Strong Buy',
        'Strong Sell',
        'Settings'
    ];
    const gujaratiCharRegex = /[\u0A80-\u0AFF]/;
    for (const label of uiSamples) {
        const out = i18n.translateTextToGujarati(label);
        assert.equal(
            gujaratiCharRegex.test(out),
            true,
            `Expected "${label}" to translate into Gujarati, got "${out}"`
        );
        assert.equal(/[૦-૯]/.test(out), false, `Translated "${label}" must keep English digits: ${out}`);
    }

    assert.equal(i18n.DICT.gu.aic_sig_time, 'સમય');
    assert.equal(i18n.DICT.gu.aic_res_tgt1_achieved, 'ટાર્ગેટ 1 એચીવ');
    assert.equal(i18n.DICT.gu.aic_res_tgt2_achieved, 'ટાર્ગેટ 2 એચીવ');

    // Mixed phrase: script name & numbers preserved, surrounding English translated
    const mixed = i18n.translateTextToGujarati('NIFTY 50 Target: 50-100 pts');
    assert.ok(mixed.includes('NIFTY 50'), `Expected NIFTY 50 preserved in "${mixed}"`);
    assert.ok(mixed.includes('50-100'), `Expected 50-100 preserved in "${mixed}"`);
    assert.ok(gujaratiCharRegex.test(mixed), `Expected surrounding label translated in "${mixed}"`);
});
