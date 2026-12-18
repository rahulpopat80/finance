// Vercel Serverless Function / Express route: /api/samco-proxy.js
// Server-side reverse proxy strictly allowlisted to official SAMCO domains (*.samco.in, *.samco.app, *.sam-co.in, *.stocknote.com).
// Uses gzip compression, bounded LRU asset caching, and strict cookie isolation so host/auth cookies never collide.

import { Readable } from 'node:stream';
import {
    sharedAssetCache,
    sendOptimizedBuffer,
    maybeCompressBuffer,
    extractPrefixedCookies,
    rewritePrefixedSetCookies,
    buildVirtualCookieJarSnippet
} from './proxy-utils.js';

const DEFAULT_SAMCO_URL = 'https://web.samco.in/';
const CONNECT_TIMEOUT_MS = 25000;
const SAMCO_COOKIE_PREFIX = 'rf_samco_ck_';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export function isAllowedSamcoHost(hostname) {
    const h = String(hostname || '').toLowerCase().trim().replace(/\.$/, '');
    if (!h || !h.includes('.')) return false;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':') || h === 'localhost') return false;
    return (
        h === 'samco.in' ||
        h.endsWith('.samco.in') ||
        h === 'samco.app' ||
        h.endsWith('.samco.app') ||
        h === 'sam-co.in' ||
        h.endsWith('.sam-co.in') ||
        h === 'stocknote.com' ||
        h.endsWith('.stocknote.com')
    );
}

export function validateTargetUrl(rawUrl, allowWs = false) {
    const input = String(rawUrl || DEFAULT_SAMCO_URL).trim() || DEFAULT_SAMCO_URL;
    let parsed;
    try {
        parsed = new URL(input);
    } catch {
        return null;
    }
    const allowedSchemes = allowWs ? ['ws:', 'wss:'] : ['http:', 'https:'];
    if (!allowedSchemes.includes(parsed.protocol)) {
        return null;
    }
    if (parsed.username || parsed.password) {
        return null;
    }
    if (!isAllowedSamcoHost(parsed.hostname)) {
        return null;
    }
    return parsed;
}

function isCacheableStaticAsset(urlObj) {
    const h = urlObj.hostname.toLowerCase();
    const p = urlObj.pathname.toLowerCase();
    if (p.endsWith('.html') || p === '/' || p.includes('/graphql')) return false;
    return (
        h.startsWith('cdn') ||
        p.startsWith('/static/') ||
        p.startsWith('/assets/') ||
        /\.(js|css|woff2?|ttf|otf|png|jpg|jpeg|webp|svg|ico|wasm)$/i.test(p)
    );
}

function toProxyHref(absUrl) {
    return `/api/samco-proxy?url=${encodeURIComponent(absUrl)}`;
}

function resolveAndProxyUrl(candidate, baseUrlObj) {
    if (!candidate) return candidate;
    const trimmed = String(candidate).trim();
    if (
        !trimmed ||
        trimmed.startsWith('#') ||
        trimmed.startsWith('data:') ||
        trimmed.startsWith('blob:') ||
        trimmed.startsWith('javascript:') ||
        trimmed.startsWith('/api/samco-proxy')
    ) {
        return candidate;
    }
    try {
        const resolved = new URL(trimmed, baseUrlObj.href);
        if ((resolved.protocol === 'https:' || resolved.protocol === 'http:') && isAllowedSamcoHost(resolved.hostname)) {
            return toProxyHref(resolved.href);
        }
    } catch {
        return candidate;
    }
    return candidate;
}

function buildWorkerProxyShim(appOrigin) {
    return `(function(){
  var BASE_ORIGIN='https://web.samco.in';
  var BAKED_ORIGIN=${JSON.stringify(appOrigin || '')};
  function getAppOrigin(){
    try{
      if(typeof self!=='undefined'&&self.location&&self.location.origin&&self.location.origin.indexOf('http')===0)return self.location.origin;
    }catch(e){}
    return BAKED_ORIGIN;
  }
  function isAllowedHost(h){
    h=String(h||'').toLowerCase().replace(/\\.$/,'');
    if(!h||h.indexOf('.')===-1)return false;
    if(/^\\d{1,3}(\\.\\d{1,3}){3}$/.test(h)||h.indexOf(':')!==-1||h==='localhost')return false;
    return h==='samco.in'||h.endsWith('.samco.in')||h==='samco.app'||h.endsWith('.samco.app')||h==='sam-co.in'||h.endsWith('.sam-co.in')||h==='stocknote.com'||h.endsWith('.stocknote.com');
  }
  function toProxy(u){
    if(u==null)return u;
    var s=String(u);
    if(!s||s.startsWith('#')||s.startsWith('data:')||s.startsWith('blob:')||s.startsWith('javascript:')||s.indexOf('/api/samco-proxy')!==-1)return s;
    try{
      var appOrig=getAppOrigin();
      var resolved=new URL(s,BASE_ORIGIN);
      if(appOrig&&resolved.origin===appOrig&&resolved.pathname.indexOf('/api/samco-proxy')!==0&&resolved.pathname.indexOf('/api/samco-ws')!==0){
        resolved=new URL(resolved.pathname+resolved.search+resolved.hash,BASE_ORIGIN);
      }
      if((resolved.protocol==='https:'||resolved.protocol==='http:')&&isAllowedHost(resolved.hostname)){
        return appOrig+'/api/samco-proxy?url='+encodeURIComponent(resolved.href);
      }
    }catch(e){}
    return s;
  }
  function toWsProxy(u){
    if(u==null)return u;
    var s=String(u);
    if(!s||s.indexOf('/api/samco-ws')!==-1)return s;
    try{
      var appOrig=getAppOrigin();
      var resolved=new URL(s,BASE_ORIGIN);
      if(appOrig&&resolved.origin===appOrig&&resolved.pathname.indexOf('/api/samco-ws')!==0){
        resolved=new URL((resolved.protocol==='wss:'||resolved.protocol==='https:'?'wss://':'ws://')+'web.samco.in'+resolved.pathname+resolved.search);
      }else if(resolved.protocol==='https:'||resolved.protocol==='http:'){
        resolved=new URL((resolved.protocol==='https:'?'wss://':'ws://')+resolved.host+resolved.pathname+resolved.search);
      }
      if((resolved.protocol==='wss:'||resolved.protocol==='ws:')&&isAllowedHost(resolved.hostname)&&appOrig){
        var appUrl=new URL(appOrig);
        var proto=appUrl.protocol==='https:'?'wss://':'ws://';
        return proto+appUrl.host+'/api/samco-ws?url='+encodeURIComponent(resolved.href);
      }
    }catch(e){}
    return s;
  }
  if(typeof self!=='undefined'&&self.importScripts){
    var origImport=self.importScripts.bind(self);
    self.importScripts=function(){
      var args=[];
      for(var i=0;i<arguments.length;i++)args.push(toProxy(arguments[i]));
      return origImport.apply(self,args);
    };
  }
  if(typeof self!=='undefined'&&self.fetch){
    var origFetch=self.fetch.bind(self);
    self.fetch=function(input,init){
      try{
        if(typeof input==='string'){input=toProxy(input);}
        else if(input&&typeof URL!=='undefined'&&input instanceof URL){input=toProxy(input.href);}
        else if(input&&typeof input.url==='string'){
          var nu=toProxy(input.url);
          if(nu!==input.url){
            var reqInit={
              method:input.method||'GET',
              headers:new Headers(input.headers),
              credentials:'same-origin',
              cache:input.cache,
              redirect:input.redirect,
              referrerPolicy:input.referrerPolicy,
              signal:input.signal
            };
            if(init){
              if(init.method)reqInit.method=init.method;
              if(init.headers)reqInit.headers=new Headers(init.headers);
              if(init.signal)reqInit.signal=init.signal;
              if(init.body!==undefined)reqInit.body=init.body;
            }
            if(reqInit.method!=='GET'&&reqInit.method!=='HEAD'&&reqInit.body===undefined&&input.body){
              return input.clone().arrayBuffer().then(function(buf){
                reqInit.body=buf;
                return origFetch(nu,reqInit);
              });
            }
            return origFetch(nu,reqInit);
          }
        }
      }catch(e){}
      return origFetch(input,init);
    };
  }
  if(typeof XMLHttpRequest!=='undefined'){
    var origXhrOpen=XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open=function(method,url){
      var args=Array.prototype.slice.call(arguments);
      try{if(typeof url==='string')args[1]=toProxy(url);}catch(e){}
      return origXhrOpen.apply(this,args);
    };
  }
  if(typeof WebSocket!=='undefined'){
    var OrigWS=WebSocket;
    var WrappedWS=function(url,protocols){
      var nextUrl=toWsProxy(url);
      return protocols!==undefined?new OrigWS(nextUrl,protocols):new OrigWS(nextUrl);
    };
    WrappedWS.prototype=OrigWS.prototype;
    WrappedWS.CONNECTING=OrigWS.CONNECTING;
    WrappedWS.OPEN=OrigWS.OPEN;
    WrappedWS.CLOSING=OrigWS.CLOSING;
    WrappedWS.CLOSED=OrigWS.CLOSED;
    self.WebSocket=WrappedWS;
  }
})();\n`;
}

function rewriteHtmlForProxy(html, baseUrlObj, appOrigin) {
    const proxyOrigin = `${baseUrlObj.protocol}//${baseUrlObj.host}`;
    const workerShimLiteral = JSON.stringify(buildWorkerProxyShim(appOrigin));
    const virtualCookieJarCode = buildVirtualCookieJarSnippet('__rf_samco_ckjar');
    const initialRoutePath = `${baseUrlObj.pathname || '/'}${baseUrlObj.search || ''}${baseUrlObj.hash || ''}`;
    const bootstrapScript = `<script>(function(){
  var BASE_ORIGIN=${JSON.stringify(proxyOrigin)};
  var BASE_HREF=${JSON.stringify(baseUrlObj.href)};
  var BASE_HOST=${JSON.stringify(baseUrlObj.host)};
  var INITIAL_ROUTE=${JSON.stringify(initialRoutePath)};
  var APP_ORIGIN=(typeof window!=='undefined'&&window.location&&window.location.origin!=='null')?window.location.origin:${JSON.stringify(appOrigin || '')};
  var WORKER_SHIM=${workerShimLiteral};
  var __shimmedBlobs={};
  function isAllowedHost(h){
    h=String(h||'').toLowerCase().replace(/\\.$/,'');
    if(!h||h.indexOf('.')===-1)return false;
    if(/^\\d{1,3}(\\.\\d{1,3}){3}$/.test(h)||h.indexOf(':')!==-1||h==='localhost')return false;
    return h==='samco.in'||h.endsWith('.samco.in')||h==='samco.app'||h.endsWith('.samco.app')||h==='sam-co.in'||h.endsWith('.sam-co.in')||h==='stocknote.com'||h.endsWith('.stocknote.com');
  }
  function normalizeAppUrl(resolved){
    if(APP_ORIGIN&&resolved.origin===APP_ORIGIN&&resolved.pathname.indexOf('/api/samco-proxy')!==0&&resolved.pathname.indexOf('/api/samco-ws')!==0){
      return new URL(resolved.pathname+resolved.search+resolved.hash,BASE_ORIGIN);
    }
    return resolved;
  }
  function toProxy(u){
    if(u==null)return u;
    var s=String(u);
    if(!s||s.startsWith('#')||s.startsWith('data:')||s.startsWith('blob:')||s.startsWith('javascript:')||s.indexOf('/api/samco-proxy')!==-1)return s;
    try{
      var resolved=new URL(s, s.startsWith('/') ? BASE_ORIGIN : BASE_HREF);
      resolved=normalizeAppUrl(resolved);
      if((resolved.protocol==='https:'||resolved.protocol==='http:')&&isAllowedHost(resolved.hostname)){
        return (APP_ORIGIN||'')+'/api/samco-proxy?url='+encodeURIComponent(resolved.href);
      }
    }catch(e){}
    return s;
  }
  function toWsProxy(u){
    if(u==null)return u;
    var s=String(u);
    if(!s||s.indexOf('/api/samco-ws')!==-1)return s;
    try{
      var resolved=new URL(s, BASE_HREF);
      if(APP_ORIGIN&&resolved.host===window.location.host&&resolved.pathname.indexOf('/api/samco-ws')!==0){
        resolved=new URL((resolved.protocol==='wss:'||resolved.protocol==='https:'?'wss://':'ws://')+BASE_HOST+resolved.pathname+resolved.search);
      }else if(resolved.protocol==='https:'||resolved.protocol==='http:'){
        resolved=new URL((resolved.protocol==='https:'?'wss://':'ws://')+resolved.host+resolved.pathname+resolved.search);
      }
      if((resolved.protocol==='wss:'||resolved.protocol==='ws:')&&isAllowedHost(resolved.hostname)){
        var proto=window.location.protocol==='https:'?'wss://':'ws://';
        return proto+window.location.host+'/api/samco-ws?url='+encodeURIComponent(resolved.href);
      }
    }catch(e){}
    return s;
  }
  ${virtualCookieJarCode}
  // Align window.location.pathname to Samco's real SPA route BEFORE React Router mounts
  if(window.history){
    var origPush=window.history.pushState;
    var origRep=window.history.replaceState;
    try{
      if(window.location&&window.location.pathname.indexOf('/api/samco-proxy')===0){
        origRep.call(window.history,window.history.state,'',INITIAL_ROUTE||'/');
      }
    }catch(e){}
    function sanitizeHistoryUrl(url){
      if(url===undefined||url===null||url==='')return undefined;
      try{
        var parsed=new URL(String(url),BASE_ORIGIN);
        if(parsed.origin===BASE_ORIGIN||parsed.origin===APP_ORIGIN){
          if(parsed.pathname.indexOf('/api/samco-proxy')===0){
            var inner=parsed.searchParams.get('url');
            if(inner){
              var innerUrl=new URL(inner,BASE_ORIGIN);
              return (innerUrl.pathname||'/')+innerUrl.search+innerUrl.hash;
            }
            return '/';
          }
          return (parsed.pathname||'/')+parsed.search+parsed.hash;
        }
      }catch(e){}
      return undefined;
    }
    window.history.pushState=function(state,title,url){
      try{
        var clean=sanitizeHistoryUrl(url);
        return clean!==undefined?origPush.call(window.history,state,title,clean):origPush.call(window.history,state,title);
      }catch(e){}
    };
    window.history.replaceState=function(state,title,url){
      try{
        var clean=sanitizeHistoryUrl(url);
        return clean!==undefined?origRep.call(window.history,state,title,clean):origRep.call(window.history,state,title);
      }catch(e){}
    };
  }
  var origFetch=window.fetch;
  if(origFetch){
    window.fetch=function(input,init){
      try{
        if(init&&typeof init==='object'&&'integrity'in init){
          init=Object.assign({},init);
          delete init.integrity;
        }
        var ck=__readVirtualCookies();
        if(typeof input==='string'){
          var pu=toProxy(input);
          if(pu!==input&&pu.indexOf('/api/samco-proxy')!==-1){
            var h=new Headers((init&&init.headers)||{});
            if(ck&&!h.has('X-RF-Proxy-Cookie'))h.set('X-RF-Proxy-Cookie',ck);
            init=Object.assign({},init,{headers:h,credentials:'same-origin'});
          }
          input=pu;
        }else if(input&&typeof URL!=='undefined'&&input instanceof URL){
          var pu2=toProxy(input.href);
          if(pu2!==input.href&&pu2.indexOf('/api/samco-proxy')!==-1){
            var h2=new Headers((init&&init.headers)||{});
            if(ck&&!h2.has('X-RF-Proxy-Cookie'))h2.set('X-RF-Proxy-Cookie',ck);
            init=Object.assign({},init,{headers:h2,credentials:'same-origin'});
          }
          input=pu2;
        }else if(input&&typeof input.url==='string'){
          var nu=toProxy(input.url);
          if(nu!==input.url){
            var reqInit={
              method:input.method||'GET',
              headers:new Headers(input.headers),
              credentials:'same-origin',
              cache:input.cache,
              redirect:input.redirect,
              referrerPolicy:input.referrerPolicy,
              signal:input.signal
            };
            if(init){
              if(init.method)reqInit.method=init.method;
              if(init.headers)reqInit.headers=new Headers(init.headers);
              if(init.signal)reqInit.signal=init.signal;
              if(init.body!==undefined)reqInit.body=init.body;
            }
            if(ck&&nu.indexOf('/api/samco-proxy')!==-1&&!reqInit.headers.has('X-RF-Proxy-Cookie')){
              reqInit.headers.set('X-RF-Proxy-Cookie',ck);
            }
            if(reqInit.method!=='GET'&&reqInit.method!=='HEAD'&&reqInit.body===undefined&&input.body){
              return input.clone().arrayBuffer().then(function(buf){
                reqInit.body=buf;
                return origFetch.call(window,nu,reqInit);
              });
            }
            return origFetch.call(window,nu,reqInit);
          }
        }
      }catch(e){}
      return origFetch.call(this,input,init);
    };
  }
  var origXhrOpen=XMLHttpRequest.prototype.open;
  var origXhrSetHdr=XMLHttpRequest.prototype.setRequestHeader;
  var origXhrSend=XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open=function(method,url){
    var args=Array.prototype.slice.call(arguments);
    try{
      if(typeof url==='string'){
        args[1]=toProxy(url);
        this.__samcoUrl=args[1];
      }
      this.__samcoHdrs={};
    }catch(e){}
    return origXhrOpen.apply(this,args);
  };
  XMLHttpRequest.prototype.setRequestHeader=function(k,v){
    try{if(this.__samcoHdrs)this.__samcoHdrs[String(k).toLowerCase()]=true;}catch(e){}
    return origXhrSetHdr.call(this,k,v);
  };
  XMLHttpRequest.prototype.send=function(body){
    try{
      if(this.__samcoUrl&&this.__samcoUrl.indexOf('/api/samco-proxy')!==-1){
        var ck=__readVirtualCookies();
        if(ck&&(!this.__samcoHdrs||!this.__samcoHdrs['x-rf-proxy-cookie'])){
          origXhrSetHdr.call(this,'X-RF-Proxy-Cookie',ck);
        }
      }
    }catch(e){}
    return origXhrSend.call(this,body);
  };
  if(navigator&&typeof navigator.sendBeacon==='function'){
    var origBeacon=navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon=function(url,data){return origBeacon(toProxy(url),data);};
  }
  if(navigator&&navigator.serviceWorker){
    try{
      var mockReg={scope:'/',active:null,installing:null,waiting:null,update:function(){return Promise.resolve();},unregister:function(){return Promise.resolve(true);},addEventListener:function(){},removeEventListener:function(){}};
      navigator.serviceWorker.register=function(){return Promise.resolve(mockReg);};
      navigator.serviceWorker.getRegistration=function(){return Promise.resolve(undefined);};
      navigator.serviceWorker.getRegistrations=function(){return Promise.resolve([]);};
      try{Object.defineProperty(navigator.serviceWorker,'ready',{configurable:true,get:function(){return Promise.resolve(mockReg);}});}catch(e){}
    }catch(e){}
  }
  var origWinOpen=window.open;
  if(origWinOpen){
    window.open=function(url,target,features){
      return origWinOpen.call(window,toProxy(url),target,features);
    };
  }
  var OrigWS=window.WebSocket;
  if(OrigWS){
    var WrappedWS=function(url,protocols){
      var nextUrl=toWsProxy(url);
      return protocols!==undefined?new OrigWS(nextUrl,protocols):new OrigWS(nextUrl);
    };
    WrappedWS.prototype=OrigWS.prototype;
    WrappedWS.CONNECTING=OrigWS.CONNECTING;
    WrappedWS.OPEN=OrigWS.OPEN;
    WrappedWS.CLOSING=OrigWS.CLOSING;
    WrappedWS.CLOSED=OrigWS.CLOSED;
    window.WebSocket=WrappedWS;
  }
  var origCreateObjUrl=(typeof URL!=='undefined'&&typeof URL.createObjectURL==='function')?URL.createObjectURL.bind(URL):null;
  if(origCreateObjUrl){
    URL.createObjectURL=function(obj){
      try{
        if(obj&&typeof Blob!=='undefined'&&obj instanceof Blob){
          var t=String(obj.type||'').toLowerCase();
          if(t.indexOf('javascript')!==-1||t.indexOf('ecmascript')!==-1){
            var shimmed=origCreateObjUrl(new Blob([WORKER_SHIM,obj],{type:obj.type||'text/javascript'}));
            __shimmedBlobs[shimmed]=true;
            return shimmed;
          }
        }
      }catch(e){}
      return origCreateObjUrl(obj);
    };
  }
  function wrapWorkerUrl(url){
    var raw=typeof url==='string'?url:(url&&url.href?url.href:'');
    if(raw&&raw.indexOf('blob:')===0&&!__shimmedBlobs[raw]&&origCreateObjUrl){
      var wrapped=origCreateObjUrl(new Blob([WORKER_SHIM+'\\nimportScripts('+JSON.stringify(raw)+');'],{type:'text/javascript'}));
      __shimmedBlobs[wrapped]=true;
      return wrapped;
    }
    var next=raw?toProxy(raw):url;
    if(typeof next==='string'&&next.indexOf('/api/samco-proxy')!==-1){
      next+=(next.indexOf('?')!==-1?'&':'?')+'__samco_worker=1';
    }
    return next;
  }
  if(window.Worker){
    var OrigWorker=window.Worker;
    var WrappedWorker=function(url,opts){
      if(typeof url==='string'&&url==='blob://'){
        return opts!==undefined?new OrigWorker(url,opts):new OrigWorker(url);
      }
      var next=wrapWorkerUrl(url);
      return opts!==undefined?new OrigWorker(next,opts):new OrigWorker(next);
    };
    WrappedWorker.prototype=OrigWorker.prototype;
    window.Worker=WrappedWorker;
  }
  if(window.SharedWorker){
    var OrigSharedWorker=window.SharedWorker;
    var WrappedSharedWorker=function(url,opts){
      var next=wrapWorkerUrl(url);
      return opts!==undefined?new OrigSharedWorker(next,opts):new OrigSharedWorker(next);
    };
    WrappedSharedWorker.prototype=OrigSharedWorker.prototype;
    window.SharedWorker=WrappedSharedWorker;
  }
  if(window.EventSource){
    var OrigES=window.EventSource;
    var WrappedES=function(url,cfg){
      return cfg!==undefined?new OrigES(toProxy(url),cfg):new OrigES(toProxy(url));
    };
    WrappedES.prototype=OrigES.prototype;
    WrappedES.CONNECTING=OrigES.CONNECTING;
    WrappedES.OPEN=OrigES.OPEN;
    WrappedES.CLOSED=OrigES.CLOSED;
    window.EventSource=WrappedES;
  }
  var origSetAttr=Element.prototype.setAttribute;
  Element.prototype.setAttribute=function(name,val){
    var lname=String(name||'').toLowerCase();
    if(lname==='integrity')return;
    if((lname==='src'||lname==='href'||lname==='action'||lname==='poster')&&typeof val==='string'){
      val=toProxy(val);
    }
    return origSetAttr.call(this,name,val);
  };
  [HTMLScriptElement,HTMLLinkElement,HTMLImageElement,HTMLIFrameElement,HTMLSourceElement,HTMLMediaElement].forEach(function(Ctor){
    if(!Ctor||!Ctor.prototype)return;
    var prop=Ctor===HTMLLinkElement?'href':'src';
    var desc=Object.getOwnPropertyDescriptor(Ctor.prototype,prop);
    if(desc&&desc.set&&desc.get){
      Object.defineProperty(Ctor.prototype,prop,{
        configurable:true,
        enumerable:desc.enumerable,
        get:function(){return desc.get.call(this);},
        set:function(v){return desc.set.call(this,toProxy(v));}
      });
    }
  });
})();</script>`;

    let out = html
        .replace(/<meta[^>]*http-equiv=["']?(?:Content-Security-Policy|X-Frame-Options)["']?[^>]*>/gi, '')
        .replace(/<(script|link)\b([^>]*?)>/gi, (tag, tagName, attrs) => {
            const cleanAttrs = attrs
                .replace(/\s+integrity=["'][^"']*["']/gi, '')
                .replace(/\s+(src|href|action|poster)=["']([^"']+)["']/gi, (full, attr, val) => ` ${attr}="${resolveAndProxyUrl(val, baseUrlObj)}"`);
            return `<${tagName}${cleanAttrs}>`;
        })
        .replace(/<(img|iframe|form|source|video|audio|track|embed|object|a)\b([^>]*?)>/gi, (tag, tagName, attrs) => {
            const cleanAttrs = attrs.replace(
                /\s+(src|href|action|poster)=["']([^"']+)["']/gi,
                (full, attr, val) => ` ${attr}="${resolveAndProxyUrl(val, baseUrlObj)}"`
            );
            return `<${tagName}${cleanAttrs}>`;
        });

    if (/<head[^>]*>/i.test(out)) {
        out = out.replace(/<head([^>]*)>/i, `<head$1>${bootstrapScript}`);
    } else {
        out = bootstrapScript + out;
    }
    return out;
}

function rewriteCssForProxy(css, baseUrlObj) {
    return css.replace(/url\((['"]?)([^'")]+)\1\)/gi, (full, q, val) => {
        const next = resolveAndProxyUrl(val, baseUrlObj);
        return `url(${q}${next}${q})`;
    });
}

async function readRequestBodyBuffer(req) {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return undefined;
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
    if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
        return Buffer.from(JSON.stringify(req.body), 'utf8');
    }
    if (req.readableEnded) return undefined;
    const chunks = [];
    for await (const chunk of req) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    }
    return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

const SKIP_FORWARD_HEADERS = new Set([
    'host',
    'connection',
    'content-length',
    'origin',
    'referer',
    'user-agent',
    'accept-encoding',
    'upgrade',
    'keep-alive',
    'transfer-encoding',
    'te',
    'trailer',
    'proxy-authorization',
    'proxy-connection',
    'forwarded',
    'cookie',
    'x-rf-proxy-cookie'
]);

export default async function handler(req, res) {
    if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', '*');
        res.setHeader('Access-Control-Max-Age', '86400');
        return res.status(204).end();
    }

    const rawUrl = req.query?.url ? String(req.query.url) : DEFAULT_SAMCO_URL;
    let currentUrl = validateTargetUrl(rawUrl, false);
    if (!currentUrl) {
        return res.status(403).json({
            error: 'Only official SAMCO URLs are permitted via /api/samco-proxy'
        });
    }

    const isWorkerReq = String(req.query?.__samco_worker || '') === '1';
    const method = String(req.method || 'GET').toUpperCase();
    const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.secure);
    const reqHost = req.headers?.host ? String(req.headers.host) : '';
    const appOrigin = reqHost ? `${isHttps ? 'https' : 'http'}://${reqHost}` : '';

    // Fast path: serve pre-compressed static SAMCO bundle from memory LRU cache
    const cacheKey = `samco:${currentUrl.href}`;
    if (method === 'GET' && !isWorkerReq && isCacheableStaticAsset(currentUrl)) {
        const cached = sharedAssetCache.get(cacheKey);
        if (cached) {
            res.status(cached.status);
            res.setHeader('Content-Type', cached.contentType);
            res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
            res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
            res.setHeader('X-Proxy-Host', currentUrl.hostname);
            return sendOptimizedBuffer(req, res, cached.raw, cached.contentType, {
                etag: cached.etag,
                preGzipped: cached.gzip
            });
        }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_MS);

    try {
        const isTvHost = currentUrl.hostname === 'tv.samco.in' || currentUrl.hostname.startsWith('tvchartsws.');
        const upstreamOrigin = isTvHost ? 'https://tv.samco.in' : 'https://web.samco.in';
        const forwardHeaders = {
            'User-Agent': BROWSER_UA,
            'Origin': upstreamOrigin,
            'Referer': `${upstreamOrigin}/`
        };

        for (const [k, v] of Object.entries(req.headers || {})) {
            const lk = k.toLowerCase();
            if (
                SKIP_FORWARD_HEADERS.has(lk) ||
                lk.startsWith('sec-fetch-') ||
                lk.startsWith('sec-ch-') ||
                lk.startsWith('x-forwarded-') ||
                lk === 'x-cloud-trace-context' ||
                lk === 'traceparent' ||
                lk === 'tracestate' ||
                lk === 'if-none-match' ||
                lk === 'if-modified-since'
            ) {
                continue;
            }
            if (typeof v === 'string') {
                forwardHeaders[k] = v;
            }
        }

        const extraVirtualCookies = typeof req.headers?.['x-rf-proxy-cookie'] === 'string'
            ? req.headers['x-rf-proxy-cookie']
            : '';
        const isolatedCookies = extractPrefixedCookies(req.headers?.cookie, SAMCO_COOKIE_PREFIX, extraVirtualCookies);
        if (isolatedCookies) {
            forwardHeaders['Cookie'] = isolatedCookies;
        }

        const bodyBuf = await readRequestBodyBuffer(req);

        let upstreamRes = null;
        for (let hop = 0; hop < 4; hop++) {
            upstreamRes = await fetch(currentUrl.href, {
                method,
                headers: forwardHeaders,
                body: bodyBuf,
                redirect: 'manual',
                signal: controller.signal
            });

            if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
                const loc = upstreamRes.headers.get('location');
                if (!loc) break;
                let nextUrl;
                try {
                    nextUrl = new URL(loc, currentUrl.href);
                } catch {
                    return res.status(403).json({ error: 'Invalid redirect URL' });
                }
                const validated = validateTargetUrl(nextUrl.href, false);
                if (!validated) {
                    return res.status(403).json({ error: 'Blocked redirect outside Samco domain' });
                }
                currentUrl = validated;
                continue;
            }
            break;
        }

        clearTimeout(timer);

        if (!upstreamRes) {
            return res.status(502).json({ error: 'No response from SAMCO upstream' });
        }

        const contentType = String(upstreamRes.headers.get('content-type') || 'application/octet-stream');
        const lowerCt = contentType.toLowerCase();
        res.status(upstreamRes.status);
        res.setHeader('Content-Type', contentType);
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('X-Proxy-Host', currentUrl.hostname);

        const isStaticImmutable = method === 'GET' && !isWorkerReq && upstreamRes.status === 200 && isCacheableStaticAsset(currentUrl);
        if (lowerCt.includes('text/html') || currentUrl.hostname === 'web.samco.in' && !isStaticImmutable) {
            res.setHeader('Cache-Control', 'no-store');
        } else if (isStaticImmutable) {
            res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
        } else {
            const upstreamCc = upstreamRes.headers.get('cache-control');
            if (upstreamCc) res.setHeader('Cache-Control', upstreamCc);
        }

        const setCookies = typeof upstreamRes.headers.getSetCookie === 'function'
            ? upstreamRes.headers.getSetCookie()
            : (upstreamRes.headers.get('set-cookie') ? [upstreamRes.headers.get('set-cookie')] : []);
        if (setCookies.length > 0) {
            const isolatedSetCookies = rewritePrefixedSetCookies(setCookies, SAMCO_COOKIE_PREFIX, isHttps, '/api/');
            if (isolatedSetCookies.length > 0) {
                res.setHeader('Set-Cookie', isolatedSetCookies);
            }
        }

        if (upstreamRes.status === 204 || upstreamRes.status === 304) {
            return res.end();
        }

        if (lowerCt.includes('text/html')) {
            const html = await upstreamRes.text();
            const rewritten = rewriteHtmlForProxy(html, currentUrl, appOrigin);
            return sendOptimizedBuffer(req, res, Buffer.from(rewritten, 'utf8'), contentType);
        }

        if (lowerCt.includes('text/css')) {
            const css = await upstreamRes.text();
            const rewrittenBuf = Buffer.from(rewriteCssForProxy(css, currentUrl), 'utf8');
            if (isStaticImmutable && setCookies.length === 0) {
                const gz = await maybeCompressBuffer(rewrittenBuf, contentType);
                const entry = sharedAssetCache.set(cacheKey, rewrittenBuf, gz, contentType, upstreamRes.status);
                return sendOptimizedBuffer(req, res, rewrittenBuf, contentType, {
                    etag: entry?.etag,
                    preGzipped: gz
                });
            }
            return sendOptimizedBuffer(req, res, rewrittenBuf, contentType);
        }

        if (isWorkerReq && (lowerCt.includes('javascript') || lowerCt.includes('ecmascript'))) {
            const js = await upstreamRes.text();
            const workerBuf = Buffer.from(buildWorkerProxyShim(appOrigin) + js, 'utf8');
            return sendOptimizedBuffer(req, res, workerBuf, contentType);
        }

        // Stream SSE / multipart / chunked GraphQL subscriptions directly
        if (lowerCt.includes('text/event-stream') || lowerCt.includes('multipart/mixed')) {
            res.setHeader('Cache-Control', 'no-cache, no-transform');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no');
            if (typeof res.flushHeaders === 'function') res.flushHeaders();
            if (upstreamRes.body) {
                const nodeStream = Readable.fromWeb(upstreamRes.body);
                req.on('close', () => {
                    try { nodeStream.destroy(); } catch (_) {}
                });
                nodeStream.on('error', () => {
                    try { res.end(); } catch (_) {}
                });
                return nodeStream.pipe(res);
            }
            return res.end();
        }

        const rawBuf = Buffer.from(await upstreamRes.arrayBuffer());
        if (isStaticImmutable && setCookies.length === 0) {
            const gz = await maybeCompressBuffer(rawBuf, contentType);
            const entry = sharedAssetCache.set(cacheKey, rawBuf, gz, contentType, upstreamRes.status);
            return sendOptimizedBuffer(req, res, rawBuf, contentType, {
                etag: entry?.etag,
                preGzipped: gz
            });
        }

        return sendOptimizedBuffer(req, res, rawBuf, contentType);
    } catch (err) {
        const msg = err?.name === 'AbortError' ? 'SAMCO proxy timeout' : (err?.message || 'SAMCO proxy failed');
        if (!res.headersSent) {
            return res.status(502).json({ error: msg });
        }
    } finally {
        clearTimeout(timer);
    }
}
