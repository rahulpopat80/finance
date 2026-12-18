import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const readText = (relPath) => fs.readFileSync(new URL(relPath, import.meta.url), 'utf8');

test('index.html has exact SEO title, description, canonical, robots, OG/Twitter tags pointing to existing logo', () => {
  const html = readText('../index.html');

  assert.ok(html.includes('<title>Rahul Popat Finance - TradingView Terminal and Equity Research</title>'));
  assert.ok(html.includes('<meta name="description" content="Rahul Popat Finance by Rahul Jashavantrai Popat. Live Indian and global markets, TradingView candlestick charts, 1 second option tips, call put chain, Bhavcopy research and a portfolio terminal.">'));
  assert.ok(html.includes('<link rel="canonical" href="https://finance.rahulpopat.in/">'));
  assert.ok(html.includes('<meta name="robots" content="index,follow">'));
  assert.ok(html.includes('<meta property="og:url" content="https://finance.rahulpopat.in/">'));
  assert.ok(html.includes('<meta property="og:site_name" content="Rahul Popat Finance">'));
  assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image">'));
  assert.ok(html.includes('<meta property="og:image" content="https://finance.rahulpopat.in/logo.png">'));
  assert.equal(fs.existsSync(new URL('../logo.png', import.meta.url)), true);
});

test('index.html includes Schema.org JSON-LD with WebSite, SoftwareApplication, and Person before </head>', () => {
  const html = readText('../index.html');
  const headEndIdx = html.indexOf('</head>');
  assert.ok(headEndIdx > 0);
  const headHtml = html.slice(0, headEndIdx);

  const jsonLdMatch = headHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(jsonLdMatch, 'JSON-LD script block must exist inside <head>');

  const parsed = JSON.parse(jsonLdMatch[1]);
  assert.equal(parsed['@context'], 'https://schema.org');
  assert.ok(Array.isArray(parsed['@graph']));

  const website = parsed['@graph'].find((n) => n['@type'] === 'WebSite');
  assert.ok(website);
  assert.equal(website.name, 'Rahul Popat Finance');
  assert.equal(website.alternateName, 'Rahul Finance');

  const app = parsed['@graph'].find((n) => n['@type'] === 'SoftwareApplication');
  assert.ok(app);
  assert.equal(app.applicationCategory, 'FinanceApplication');
  assert.equal(app.author?.['@type'], 'Person');
  assert.equal(app.author?.name, 'Rahul Jashavantrai Popat');
  assert.equal(app.author?.url, 'https://rahulpopat.in/');

  const person = parsed['@graph'].find((n) => n['@type'] === 'Person');
  assert.ok(person);
  assert.equal(person.name, 'Rahul Jashavantrai Popat');
  assert.equal(person.url, 'https://rahulpopat.in/');
  assert.equal(person.jobTitle, 'Senior Officer at JCOM Bank');
});

test('index.html has exactly one <h1>, topbar-active-title is a <div>, and visible copy + footer link match', () => {
  const html = readText('../index.html');

  const h1Matches = html.match(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi) || [];
  assert.equal(h1Matches.length, 1, 'Page must contain exactly one <h1> element');
  assert.ok(
    h1Matches[0].includes('Rahul Popat Finance - Institutional Market Intelligence and Execution Terminal'),
    'Hero <h1> text must match exact required title'
  );

  assert.ok(
    /<div id="topbar-active-title" class="topbar-title">/.test(html),
    'topbar-active-title must be converted from <h1> to <div> with same classes'
  );
  assert.equal(/<h1 id="topbar-active-title"/.test(html), false);

  assert.ok(
    html.includes('Rahul Popat Finance is a market research terminal built by Rahul Jashavantrai Popat, Senior Officer at JCOM Bank, Junagadh.')
  );

  const footerMatch = html.match(/<footer class="rf-site-footer">([\s\S]*?)<\/footer>/);
  assert.ok(footerMatch, 'Site footer must exist');
  const footerOccurrences = footerMatch[1].match(/Rahul Popat Finance/g) || [];
  assert.equal(footerOccurrences.length, 1, '"Rahul Popat Finance" must appear once in the footer');
  assert.ok(footerMatch[1].includes('<a href="https://rahulpopat.in/">Rahul Popat</a>'));
});

test('robots.txt and sitemap.xml exist in public/ and root with exact SEO directives', () => {
  for (const base of ['../robots.txt', '../public/robots.txt']) {
    const robots = readText(base);
    assert.ok(robots.includes('User-agent: *'));
    assert.ok(robots.includes('Allow: /'));
    assert.ok(robots.includes('Sitemap: https://finance.rahulpopat.in/sitemap.xml'));
  }

  for (const base of ['../sitemap.xml', '../public/sitemap.xml']) {
    const sitemap = readText(base);
    assert.ok(sitemap.includes('<loc>https://finance.rahulpopat.in/</loc>'));
    assert.ok(sitemap.includes('<changefreq>daily</changefreq>'));
    assert.ok(sitemap.includes('<priority>1.0</priority>'));
  }
});

test('FCM push turn-off toggle and global Sound ON/OFF controls are present and wired', () => {
  const html = readText('../index.html');
  assert.ok(html.includes('id="topbar-push-btn"'));
  assert.ok(html.includes('id="topbar-sound-toggle"'));
  assert.ok(html.includes('id="rf-push-disable-btn"'));
  assert.ok(html.includes('id="rf-push-sound-btn"'));

  const pushJs = readText('../rf-push.js');
  assert.ok(pushJs.includes('STORAGE_FCM_DISABLED_KEY'));
  assert.ok(pushJs.includes('disableNotificationsFromUserGesture'));
  assert.ok(pushJs.includes('toggleFcmNotifications'));
  assert.ok(pushJs.includes('window.RfSound'));
  assert.ok(pushJs.includes('/api/push/unregister'));
});
