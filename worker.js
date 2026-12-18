import ibjaHandler from './api/ibja.js';
import indicesHandler from './api/indices.js';
import yahooHandler from './api/yahoo.js';
import corporateHandler from './api/corporate.js';
import mmiHandler from './api/mmi.js';
import optionChainHandler from './api/option-chain.js';
import liveMarketHandler from './api/live-market.js';
import optionTipsHandler from './api/option-tips.js';
import samcoProxyHandler from './api/samco-proxy.js';
import waProxyHandler from './api/wa-proxy.js';

const API_ROUTES = {
  '/api/ibja': { handler: ibjaHandler, rawBody: false },
  '/api/indices': { handler: indicesHandler, rawBody: false },
  '/api/yahoo': { handler: yahooHandler, rawBody: false },
  '/api/corporate': { handler: corporateHandler, rawBody: false },
  '/api/mmi': { handler: mmiHandler, rawBody: false },
  '/api/option-chain': { handler: optionChainHandler, rawBody: false },
  '/api/live-market': { handler: liveMarketHandler, rawBody: false },
  '/api/option-tips': { handler: optionTipsHandler, rawBody: false },
  '/api/samco-proxy': { handler: samcoProxyHandler, rawBody: true },
  '/api/wa-proxy': { handler: waProxyHandler, rawBody: true },
};

function buildQuery(searchParams) {
  const query = {};
  for (const [key, value] of searchParams.entries()) {
    if (Object.prototype.hasOwnProperty.call(query, key)) {
      const prev = query[key];
      query[key] = Array.isArray(prev) ? [...prev, value] : [prev, value];
    } else {
      query[key] = value;
    }
  }
  return query;
}

async function createNodeReq(request, url, rawBody) {
  const headers = {};
  for (const [k, v] of request.headers.entries()) {
    headers[k.toLowerCase()] = v;
  }
  if (!headers.host) headers.host = url.host;

  let body;
  const method = (request.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    const ab = await request.arrayBuffer();
    const buf = Buffer.from(ab);
    if (rawBody) {
      body = buf;
    } else if (buf.length > 0) {
      const ct = String(headers['content-type'] || '').toLowerCase();
      if (ct.includes('application/json')) {
        try {
          body = JSON.parse(buf.toString('utf8'));
        } catch {
          body = buf.toString('utf8');
        }
      } else {
        body = buf.toString('utf8');
      }
    }
  }

  const listeners = new Map();
  return {
    method,
    url: url.pathname + url.search,
    path: url.pathname,
    query: buildQuery(url.searchParams),
    headers,
    body,
    secure: url.protocol === 'https:',
    readableEnded: true,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
      return this;
    },
    once(event, fn) {
      return this.on(event, fn);
    },
    emit(event, ...args) {
      for (const fn of listeners.get(event) || []) {
        try { fn(...args); } catch (_) {}
      }
    },
  };
}

function runExpressLikeHandler(handler, req) {
  return new Promise((resolve, reject) => {
    const headers = new Headers();
    let statusCode = 200;
    const chunks = [];
    let ended = false;

    const finish = (bodyOverride) => {
      if (ended) return;
      ended = true;
      res.headersSent = true;
      if (bodyOverride !== undefined && bodyOverride !== null) {
        chunks.push(
          typeof bodyOverride === 'string'
            ? Buffer.from(bodyOverride, 'utf8')
            : Buffer.isBuffer(bodyOverride) || bodyOverride instanceof Uint8Array
              ? bodyOverride
              : Buffer.from(String(bodyOverride), 'utf8')
        );
      }
      const outBody = statusCode === 204 || statusCode === 304
        ? null
        : (chunks.length === 1 ? chunks[0] : chunks.length > 1 ? Buffer.concat(chunks) : null);
      resolve(new Response(outBody, { status: statusCode, headers }));
    };

    const res = {
      headersSent: false,
      status(code) {
        statusCode = Number(code) || 200;
        return this;
      },
      setHeader(name, value) {
        const lower = String(name).toLowerCase();
        if (Array.isArray(value)) {
          headers.delete(lower);
          for (const v of value) headers.append(lower, String(v));
        } else if (value !== undefined) {
          headers.set(lower, String(value));
        }
        return this;
      },
      getHeader(name) {
        return headers.get(String(name).toLowerCase());
      },
      removeHeader(name) {
        headers.delete(String(name).toLowerCase());
      },
      type(ct) {
        headers.set('content-type', ct);
        return this;
      },
      flushHeaders() {
        this.headersSent = true;
      },
      write(chunk) {
        if (ended || chunk === undefined || chunk === null) return true;
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
        return true;
      },
      json(data) {
        if (!headers.has('content-type')) {
          headers.set('content-type', 'application/json; charset=utf-8');
        }
        finish(JSON.stringify(data));
        return this;
      },
      send(data) {
        if (data !== null && typeof data === 'object' && !Buffer.isBuffer(data) && !(data instanceof Uint8Array)) {
          return this.json(data);
        }
        finish(data);
        return this;
      },
      end(data) {
        finish(data);
        return this;
      },
    };

    Promise.resolve(handler(req, res))
      .then(() => {
        if (!ended) finish();
      })
      .catch((err) => {
        if (ended) return;
        reject(err);
      });
  });
}

function handleMarketStreamWs(ctx) {
  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair);
  server.accept();

  let closed = false;
  let timer = null;

  const sendJson = (obj) => {
    if (closed) return;
    try {
      server.send(JSON.stringify(obj));
    } catch {
      closed = true;
    }
  };

  const pushTick = async () => {
    if (closed) return;
    try {
      const payload = await getLiveMarketSnapshot();
      sendJson({ type: 'market_tick', data: payload });
    } catch (_) {}
  };

  server.addEventListener('message', (event) => {
    try {
      const msg = JSON.parse(String(event.data || ''));
      if (msg && msg.type === 'ping') {
        sendJson({ type: 'pong', ts: msg.ts, serverTs: Date.now() });
      } else if (msg && msg.type === 'refresh') {
        ctx.waitUntil(pushTick());
      }
    } catch (_) {}
  });

  const cleanup = () => {
    closed = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };
  server.addEventListener('close', cleanup);
  server.addEventListener('error', cleanup);

  ctx.waitUntil(pushTick());
  timer = setInterval(() => {
    if (closed) {
      clearInterval(timer);
      timer = null;
      return;
    }
    ctx.waitUntil(pushTick());
  }, 1500);

  return new Response(null, { status: 101, webSocket: client });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname === '/api/health') {
      return new Response(JSON.stringify({ ok: true, ts: Date.now(), runtime: 'cloudflare-workers' }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          'Pragma': 'no-cache',
          'Expires': '0',
        },
      });
    }

    if (pathname === '/api/market-stream') {
      return new Response(
        JSON.stringify({
          ok: false,
          fallback: 'http',
          runtime: 'cloudflare-workers',
          reason: 'Use /api/live-market HTTPS polling on Cloudflare Workers.',
        }),
        {
          status: 426,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }
      );
    }

    if (pathname.startsWith('/api/push')) {
      return new Response(
        JSON.stringify({
          ok: false,
          configured: false,
          error: 'Server-side FCM push is disabled on Cloudflare Workers runtime.',
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }
      );
    }

    const route = API_ROUTES[pathname];
    if (route) {
      try {
        const req = await createNodeReq(request, url, route.rawBody);
        return await runExpressLikeHandler(route.handler, req);
      } catch (err) {
        console.error(`Error in ${pathname}:`, err);
        return new Response(JSON.stringify({ error: 'Internal server error', details: err?.message || String(err) }), {
          status: 500,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      }
    }

    const withNoCacheHeaders = (resp) => {
      const headers = new Headers(resp.headers);
      headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      headers.set('CDN-Cache-Control', 'no-store');
      headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
      headers.set('Pragma', 'no-cache');
      headers.set('Expires', '0');
      return new Response(resp.body, {
        status: resp.status,
        statusText: resp.statusText,
        headers,
      });
    };

    if (pathname === '/admin') {
      const indexUrl = new URL('/index.html', url.origin);
      const adminRes = await env.ASSETS.fetch(new Request(indexUrl.toString(), request));
      return withNoCacheHeaders(adminRes);
    }

    if (pathname.startsWith('/api/')) {
      return new Response(JSON.stringify({ error: 'API route not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }

    const assetRes = await env.ASSETS.fetch(request);
    if (assetRes.status === 404 && /\.(js|mjs|css|map|png|ico|json)$/i.test(pathname)) {
      return new Response('Asset not found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
    if (pathname === '/' || /\.(html|js|mjs|css|json)$/i.test(pathname)) {
      return withNoCacheHeaders(assetRes);
    }
    return assetRes;
  },
};
