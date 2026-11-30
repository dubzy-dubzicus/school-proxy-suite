// Netlify Function: Discord Proxy - HEAVILY HARDENED
// Deployed at /.netlify/functions/proxy-discord/*

const { createProxyMiddleware } = require('http-proxy-middleware');
const zlib = require('zlib');

const GENERIC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const PATHS = { github: '/app/gh', discord: '/app/dc', geforcenow: '/app/gfn' };
const TARGETS = { github: 'https://github.com', discord: 'https://discord.com', geforcenow: 'https://play.geforcenow.com' };

const STRIP_REQUEST_HEADERS = [
  'origin', 'referer', 'x-forwarded-for', 'x-real-ip',
  'x-super-properties', 'x-discord-locale', 'x-debug-options',
  'x-client-version', 'x-fingerprint', 'x-context-properties',
  'x-track', 'x-discord-timezone', 'sec-ch-ua', 'sec-ch-ua-mobile',
  'sec-ch-ua-platform', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest',
  'sec-fetch-user', 'upgrade-insecure-requests', 'dnt', 'x-requested-with'
];

const STRIP_RESPONSE_HEADERS = [
  'x-frame-options', 'content-security-policy', 'x-content-type-options',
  'x-xss-protection', 'strict-transport-security', 'public-key-pins',
  'expect-ct', 'report-to', 'nel', 'server', 'x-powered-by',
  'cf-ray', 'cf-cache-status', 'x-discord-rate-limit',
  'x-discord-shard', 'x-envoy-upstream-service-time',
  'x-robots-tag', 'x-permitted-cross-domain-policies'
];

let reqHost = 'localhost';

function sanitizeRequestHeaders(proxyReq, req) {
  STRIP_REQUEST_HEADERS.forEach(h => proxyReq.removeHeader(h));
  reqHost = req.headers.host || 'localhost';
  proxyReq.setHeader('User-Agent', GENERIC_UA);
  proxyReq.setHeader('Accept', '*/*');
  proxyReq.setHeader('Accept-Language', 'en-US,en;q=0.9');
  proxyReq.setHeader('Accept-Encoding', 'gzip, deflate, br');
  proxyReq.setHeader('Cache-Control', 'no-cache');
  proxyReq.setHeader('Pragma', 'no-cache');
  proxyReq.setHeader('Sec-Fetch-Site', 'cross-site');
  proxyReq.setHeader('Sec-Fetch-Mode', 'cors');
  proxyReq.setHeader('Sec-Fetch-Dest', 'empty');
  proxyReq.setHeader('Referer', '');
  proxyReq.setHeader('Origin', '');
  
  // Remove tracking cookies
  if (proxyReq.getHeader('cookie')) {
    const cookies = proxyReq.getHeader('cookie').split(';')
      .map(c => c.trim())
      .filter(c => !c.startsWith('__cfduid') && !c.startsWith('__dcfduid') && !c.startsWith('locale') && !c.startsWith('__cf_bm'))
      .join('; ');
    proxyReq.setHeader('cookie', cookies);
  }
}

function sanitizeResponseHeaders(proxyRes) {
  STRIP_RESPONSE_HEADERS.forEach(h => delete proxyRes.headers[h]);
  proxyRes.headers['access-control-allow-origin'] = '*';
  proxyRes.headers['access-control-allow-credentials'] = 'true';
  proxyRes.headers['access-control-allow-methods'] = 'GET, POST, PUT, DELETE, PATCH, OPTIONS, HEAD';
  proxyRes.headers['access-control-allow-headers'] = 'Content-Type, Authorization, Accept, Accept-Language, Cache-Control, Pragma';
  proxyRes.headers['access-control-expose-headers'] = '*';
  proxyRes.headers['referrer-policy'] = 'no-referrer';
  proxyRes.headers['permissions-policy'] = 'clipboard-read=*, clipboard-write=*, fullscreen=*, microphone=*, camera=*, gamepad=*';
  if (proxyRes.headers['set-cookie']) {
    const cookies = Array.isArray(proxyRes.headers['set-cookie']) 
      ? proxyRes.headers['set-cookie'] 
      : [proxyRes.headers['set-cookie']];
    proxyRes.headers['set-cookie'] = cookies.map(cookie => 
      cookie
        .replace(/Domain=[^;]+/gi, '')
        .replace(/Secure/gi, '')
        .replace(/SameSite=[^;]+/gi, 'SameSite=None; Secure')
    );
  }
}

function scrubKeywords(body, proxyPath) {
  if (!body || typeof body !== 'string') return body;
  let result = body;
  
  result = result
    .replace(/https?:\/\/[^"'\s<>]*discord[^"'\s<>]*/gi, (m) => {
      const isWs = m.startsWith('ws');
      const protocol = isWs ? 'wss' : 'https';
      const path = m.replace(/^.*?\/\/[^/]+/, '');
      return `${protocol}//${reqHost || 'localhost'}${proxyPath}${path}`;
    })
    .replace(/wss?:\/\/[^"'\s<>]*discord[^"'\s<>]*/gi, (m) => {
      const path = m.replace(/^.*?\/\/[^/]+/, '');
      return `wss://${reqHost || 'localhost'}${proxyPath}${path}`;
    })
    .replace(/"([^"]*)discord([^"]*)"/gi, (m, before, after) => `"${before}app${after}"`)
    .replace(/'([^']*)discord([^']*)'/gi, (m, before, after) => `'${before}app${after}'`)
    .replace(/\b([A-Za-z_$][A-Za-z0-9_$]*)discord([A-Za-z0-9_$]*)\b/gi, (m, before, after) => `${before}app${after}`)
    .replace(/\bDiscord\b/gi, 'App')
    .replace(/\bDISCORD\b/gi, 'APP')
    .replace(/"discord"/gi, '"app"')
    .replace(/'discord'/gi, "'app'")
    .replace(/cdn\.discordapp\.com/gi, `${reqHost || 'localhost'}${proxyPath}/cdn`)
    .replace(/media\.discordapp\.net/gi, `${reqHost || 'localhost'}${proxyPath}/media`)
    .replace(/discordapp\.com/gi, `${reqHost || 'localhost'}${proxyPath}`)
    .replace(/discord\.com/gi, `${reqHost || 'localhost'}${proxyPath}`)
    .replace(/discord\.gg/gi, `${reqHost || 'localhost'}${proxyPath}/invite`)
    .replace(/gateway\.discord\.gg/gi, `${reqHost || 'localhost'}${proxyPath}/gateway`)
    .replace(/discord[_-]?[a-z0-9]+/gi, 'app')
    .replace(/eyJ[^"'\s]*?ZG[^"'\s]*"/gi, '""')
    .replace(/analytics\.discord\.app/gi, '')
    .replace(/sentry\.io/gi, '')
    .replace(/log\.rocket/gi, '')
    .replace(/\/\/[^\n]*discord[^\n]*/gi, '')
    .replace(/\/\*[\s\S]*?discord[\s\S]*?\*\//gi, '');
  
  return result;
}

function rewriteResponseBody(body, proxyPath) {
  if (!body || typeof body !== 'string') return body;
  let result = scrubKeywords(body, proxyPath);
  try {
    const parsed = JSON.parse(result);
    const rewritten = JSON.stringify(parsed, (key, value) => {
      if (typeof value === 'string') return scrubKeywords(value, proxyPath);
      return value;
    });
    return rewritten;
  } catch {
    return result;
  }
}

const discordProxy = createProxyMiddleware({
  target: TARGETS.discord,
  changeOrigin: true,
  secure: true,
  followRedirects: true,
  ws: true,
  selfHandleResponse: true,
  pathRewrite: { '^/.netlify/functions/proxy-discord': '' },
  onProxyReq: (proxyReq, req) => sanitizeRequestHeaders(proxyReq, req),
  onProxyRes: async (proxyRes, req, res) => {
    sanitizeResponseHeaders(proxyRes);
    const contentType = proxyRes.headers['content-type'] || '';
    const shouldRewrite = contentType.includes('text/html') || 
                         contentType.includes('application/json') ||
                         contentType.includes('application/javascript') ||
                         contentType.includes('text/css') ||
                         contentType.includes('text/plain') ||
                         contentType.includes('application/wasm');
    if (shouldRewrite) {
      let body = '';
      const encoding = proxyRes.headers['content-encoding'];
      const stream = encoding === 'gzip' 
        ? proxyRes.pipe(zlib.createGunzip())
        : encoding === 'deflate'
          ? proxyRes.pipe(zlib.createInflate())
          : proxyRes;
      for await (const chunk of stream) { body += chunk.toString(); }
      body = rewriteResponseBody(body, PATHS.discord);
      delete proxyRes.headers['content-length'];
      delete proxyRes.headers['content-encoding'];
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      res.end(body);
    } else {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    }
  },
  onError: (err, req, res) => {
    if (!res.headersSent) res.status(502).json({ error: 'Discord proxy error' });
  },
  logLevel: 'silent'
});

exports.handler = async (event, context) => {
  return new Promise((resolve, reject) => {
    const req = {
      method: event.httpMethod,
      url: event.path.replace('/.netlify/functions/proxy-discord', '') || '/',
      headers: event.headers,
      body: event.body,
      query: event.queryStringParameters
    };
    const res = {
      headersSent: false, statusCode: 200, headers: {}, body: '',
      status(code) { this.statusCode = code; return this; },
      setHeader(name, value) { this.headers[name] = value; return this; },
      removeHeader(name) { delete this.headers[name]; return this; },
      getHeader(name) { return this.headers[name]; },
      send(data) { this.body = data; resolve({ statusCode: this.statusCode, headers: this.headers, body: this.body }); },
      json(data) { this.setHeader('Content-Type', 'application/json'); this.body = JSON.stringify(data); resolve({ statusCode: this.statusCode, headers: this.headers, body: this.body }); },
      end(data) { if (data) this.body = data; resolve({ statusCode: this.statusCode, headers: this.headers, body: this.body }); }
    };
    discordProxy(req, res, (err) => { if (err) reject(err); });
  });
};