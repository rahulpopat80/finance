import http from 'http';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';

import ibjaHandler from './api/ibja.js';
import indicesHandler from './api/indices.js';
import yahooHandler from './api/yahoo.js';
import corporateHandler from './api/corporate.js';
import mmiHandler from './api/mmi.js';
import optionChainHandler from './api/option-chain.js';
import liveMarketHandler, { getLiveMarketSnapshot } from './api/live-market.js';
import optionTipsHandler from './api/option-tips.js';
import samcoProxyHandler, { validateTargetUrl as validateSamcoUrl } from './api/samco-proxy.js';
import waProxyHandler, { validateWaTargetUrl as validateWaUrl } from './api/wa-proxy.js';
import { extractPrefixedCookies } from './api/proxy-utils.js';
import { mountPushRoutes, startBackgroundSignalMonitor } from './api/push-service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// Priority zero-overhead connectivity probe (mounted before proxy & body parsers so it never blocks)
app.get('/api/health', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(200).end(JSON.stringify({ ok: true, ts: Date.now() }));
});

// Mount /api/samco-proxy and /api/wa-proxy BEFORE express.json() so raw/encrypted payloads pass untouched.
app.all('/api/samco-proxy', async (req, res) => {
  try {
    await samcoProxyHandler(req, res);
  } catch (err) {
    console.error('Error in /api/samco-proxy:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

app.all('/api/wa-proxy', async (req, res) => {
  try {
    await waProxyHandler(req, res);
  } catch (err) {
    console.error('Error in /api/wa-proxy:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

app.use(express.json());

// Server-side FCM Web Push Notification routes (all signed-in devices, even when closed)
mountPushRoutes(app);

// Mount Vercel-style API routes
app.all('/api/ibja', async (req, res) => {
  try {
    await ibjaHandler(req, res);
  } catch (err) {
    console.error('Error in /api/ibja:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

app.all('/api/indices', async (req, res) => {
  try {
    await indicesHandler(req, res);
  } catch (err) {
    console.error('Error in /api/indices:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

app.all('/api/yahoo', async (req, res) => {
  try {
    await yahooHandler(req, res);
  } catch (err) {
    console.error('Error in /api/yahoo:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

// FIX: Mount /api/corporate endpoint for real upcoming results & dividend data
app.all('/api/corporate', async (req, res) => {
  try {
    await corporateHandler(req, res);
  } catch (err) {
    console.error('Error in /api/corporate:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

app.all('/api/mmi', async (req, res) => {
  try {
    await mmiHandler(req, res);
  } catch (err) {
    console.error('Error in /api/mmi:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

app.all('/api/option-chain', async (req, res) => {
  try {
    await optionChainHandler(req, res);
  } catch (err) {
    console.error('Error in /api/option-chain:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

app.all('/api/live-market', async (req, res) => {
  try {
    await liveMarketHandler(req, res);
  } catch (err) {
    console.error('Error in /api/live-market:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

app.all('/api/option-tips', async (req, res) => {
  try {
    await optionTipsHandler(req, res);
  } catch (err) {
    console.error('Error in /api/option-tips:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

// Serve verified browser library bundles cleanly without external CDN fragility
app.get('/vendor/lightweight-charts.standalone.production.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js'));
});
app.get('/vendor/echarts.min.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'node_modules/echarts/dist/echarts.min.js'));
});
app.get('/vendor/lucide.min.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'node_modules/lucide/dist/umd/lucide.min.js'));
});
app.use('/vendor/tanstack-table-core', express.static(path.join(__dirname, 'node_modules/@tanstack/table-core/dist')));
app.use('/vendor/tanstack-store', express.static(path.join(__dirname, 'node_modules/@tanstack/store/dist')));

// Serve static frontend files cleanly with zero stale cache so browsers never run mismatched cached JS/HTML
app.use(express.static(__dirname, {
  index: 'index.html',
  setHeaders(res, filePath) {
    if (/\.(html|js|mjs|css|json)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
}));

app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/admin', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Prevent missing JS/CSS asset requests from ever returning HTML
app.use((req, res, next) => {
  if (/\.(js|mjs|css|map|png|ico|json)$/i.test(req.path)) {
    return res.status(404).type('text/plain').send('Asset not found');
  }
  next();
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
const marketStreamClients = new Set();
let marketBroadcastTimer = null;
let marketBroadcastRunning = false;

function ensureMarketBroadcastLoop() {
  if (marketBroadcastRunning) return;
  marketBroadcastRunning = true;
  const step = async () => {
    if (marketStreamClients.size === 0) {
      marketBroadcastRunning = false;
      marketBroadcastTimer = null;
      return;
    }
    const startedAt = Date.now();
    try {
      const payload = await getLiveMarketSnapshot();
      const msg = JSON.stringify({ type: 'market_tick', data: payload });
      for (const ws of marketStreamClients) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(msg);
        }
      }
    } catch (err) {
      console.warn('[MarketStream WS]', err?.message || err);
    }
    if (marketStreamClients.size === 0) {
      marketBroadcastRunning = false;
      marketBroadcastTimer = null;
      return;
    }
    const elapsed = Date.now() - startedAt;
    const nextDelay = Math.max(40, 330 - elapsed);
    marketBroadcastTimer = setTimeout(step, nextDelay);
  };
  marketBroadcastTimer = setTimeout(step, 120);
}

server.on('upgrade', (req, socket, head) => {
  let reqUrl;
  try {
    reqUrl = new URL(req.url || '/', 'http://localhost');
  } catch {
    socket.destroy();
    return;
  }

  if (reqUrl.pathname === '/api/market-stream') {
    wss.handleUpgrade(req, socket, head, async (clientWs) => {
      marketStreamClients.add(clientWs);
      ensureMarketBroadcastLoop();
      clientWs.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw || ''));
          if (msg && msg.type === 'ping' && clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(JSON.stringify({ type: 'pong', ts: msg.ts, serverTs: Date.now() }));
          }
        } catch (_) {}
      });
      clientWs.on('close', () => {
        marketStreamClients.delete(clientWs);
      });
      clientWs.on('error', () => {
        marketStreamClients.delete(clientWs);
      });
      try {
        const snapshot = await getLiveMarketSnapshot();
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({ type: 'market_tick', data: snapshot }));
        }
      } catch (_) {}
    });
    return;
  }

  const isSamcoWs = reqUrl.pathname === '/api/samco-ws';
  const isWaWs = reqUrl.pathname === '/api/wa-ws';
  if (!isSamcoWs && !isWaWs) {
    socket.destroy();
    return;
  }

  const targetUrl = isWaWs
    ? validateWaUrl(reqUrl.searchParams.get('url'), true)
    : validateSamcoUrl(reqUrl.searchParams.get('url'), true);
  if (!targetUrl) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }

  // Port 5222 is frequently blocked on cloud/office firewalls; WhatsApp serves identical WS over 443
  if (isWaWs && targetUrl.hostname === 'web.whatsapp.com' && targetUrl.port === '5222') {
    targetUrl.port = '';
  }

  const subProtocols = req.headers['sec-websocket-protocol']
    ? String(req.headers['sec-websocket-protocol']).split(',').map(p => p.trim()).filter(Boolean)
    : undefined;
  const isSamcoTvWs = !isWaWs && (targetUrl.hostname === 'tv.samco.in' || targetUrl.hostname.startsWith('tvchartsws.'));
  const wsOrigin = isWaWs
    ? 'https://web.whatsapp.com'
    : (isSamcoTvWs ? 'https://tv.samco.in' : 'https://web.samco.in');
  const upstreamHeaders = {
    Origin: wsOrigin,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept-Language': req.headers['accept-language'] || 'en-US,en;q=0.9'
  };
  if (typeof req.headers.cookie === 'string' && req.headers.cookie.trim()) {
    const filteredCookies = extractPrefixedCookies(
      req.headers.cookie,
      isWaWs ? 'rf_wa_ck_' : 'rf_samco_ck_'
    );
    if (filteredCookies) {
      upstreamHeaders.Cookie = filteredCookies;
    }
  }

  wss.handleUpgrade(req, socket, head, (clientWs) => {
    const upstreamWs = new WebSocket(targetUrl.href, subProtocols, {
      headers: upstreamHeaders,
      maxPayload: 64 * 1024 * 1024,
      handshakeTimeout: 12000
    });

    const pendingMessages = [];
    let closed = false;
    const keepAliveTimer = setInterval(() => {
      try {
        if (clientWs.readyState === WebSocket.OPEN) clientWs.ping();
        if (upstreamWs.readyState === WebSocket.OPEN) upstreamWs.ping();
      } catch (_) {}
    }, 20000);

    const safeCloseCode = (code) => {
      const n = Number(code);
      if (Number.isInteger(n) && n >= 1000 && n < 5000 && n !== 1004 && n !== 1005 && n !== 1006 && n !== 1015) {
        return n;
      }
      return undefined;
    };

    const closeSocketCleanly = (ws, validCode, reasonStr) => {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          if (validCode !== undefined) ws.close(validCode, reasonStr);
          else ws.close();
        } else if (ws.readyState === WebSocket.CONNECTING) {
          ws.terminate();
        }
      } catch (_) {}
    };

    const closeBoth = (code, reason) => {
      if (closed) return;
      closed = true;
      clearInterval(keepAliveTimer);
      pendingMessages.length = 0;
      const validCode = safeCloseCode(code);
      const reasonStr = reason ? String(reason).slice(0, 120) : undefined;
      closeSocketCleanly(clientWs, validCode, reasonStr);
      closeSocketCleanly(upstreamWs, validCode, reasonStr);
    };

    upstreamWs.on('open', () => {
      if (closed || clientWs.readyState !== WebSocket.OPEN) {
        closeSocketCleanly(upstreamWs, 1000, 'Client closed');
        return;
      }
      while (pendingMessages.length > 0) {
        const msg = pendingMessages.shift();
        if (upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(msg.data, { binary: msg.isBinary });
        }
      }
    });

    upstreamWs.on('message', (data, isBinary) => {
      if (!closed && clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(data, { binary: isBinary });
      }
    });

    clientWs.on('message', (data, isBinary) => {
      if (closed) return;
      if (upstreamWs.readyState === WebSocket.OPEN) {
        upstreamWs.send(data, { binary: isBinary });
      } else if (upstreamWs.readyState === WebSocket.CONNECTING) {
        pendingMessages.push({ data, isBinary });
      }
    });

    upstreamWs.on('unexpected-response', (_uReq, uRes) => {
      if (!closed) {
        console.warn(`[WS Proxy] Upstream rejected ${targetUrl.host} with HTTP ${uRes?.statusCode}`);
      }
      closeBoth(1011, 'Upstream rejected');
    });
    upstreamWs.on('error', (err) => {
      const msg = String(err?.message || err || '');
      // When the browser closes or reloads while upstream is still handshaking,
      // terminating the connecting socket emits an expected close-before-open error.
      if (!closed && !/closed before the connection was established/i.test(msg)) {
        console.warn(`[WS Proxy] Upstream error ${targetUrl.host}:`, msg);
      }
      closeBoth();
    });
    upstreamWs.on('close', (code, reason) => closeBoth(code, reason));
    clientWs.on('close', (code, reason) => closeBoth(code, reason));
    clientWs.on('error', () => closeBoth());
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Rahul Finance server listening on http://0.0.0.0:${PORT}`);
  startBackgroundSignalMonitor();
});
