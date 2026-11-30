const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');
const path = require('path');
const zlib = require('zlib');

const app = express();
const PORT = process.env.PORT || 3000;

// Obfuscated paths to avoid keyword detection
const PATHS = {
  github: '/app/gh',
  discord: '/app/dc', 
  geforcenow: '/app/gfn'
};

// Target domains
const TARGETS = {
  github: 'https://github.com',
  discord: 'https://discord.com',
  geforcenow: 'https://play.geforcenow.com'
};

// Generic user agent to avoid fingerprinting
const GENERIC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// Headers to strip from requests (prevent identification)
const STRIP_REQUEST_HEADERS = [
  'origin', 'referer', 'x-forwarded-for', 'x-real-ip',
  'x-super-properties', 'x-discord-locale', 'x-debug-options',
  'x-client-version', 'x-fingerprint', 'sec-ch-ua', 'sec-ch-ua-mobile',
  'sec-ch-ua-platform', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest',
  'sec-fetch-user', 'upgrade-insecure-requests', 'dnt', 'x-requested-with'
];

// Headers to strip from responses
const STRIP_RESPONSE_HEADERS = [
  'x-frame-options', 'content-security-policy', 'x-content-type-options',
  'x-xss-protection', 'strict-transport-security', 'public-key-pins',
  'expect-ct', 'report-to', 'nel', 'server', 'x-powered-by',
  'cf-ray', 'cf-cache-status', 'x-discord-rate-limit'
];

// Proxy timeout configuration (fail fast on blocked IPs)
const PROXY_TIMEOUTS = {
  connect: 10000,    // 10s to establish connection
  proxy: 30000,      // 30s for response
  idle: 60000        // 60s idle timeout
};

// Circuit breaker state
const circuitBreakers = {
  github: { failures: 0, lastFailure: 0, open: false },
  discord: { failures: 0, lastFailure: 0, open: false },
  geforcenow: { failures: 0, lastFailure: 0, open: false }
};

const CIRCUIT_THRESHOLD = 3;        // Open after 3 failures
const CIRCUIT_RESET_MS = 60000;     // Try again after 60s

function checkCircuit(service) {
  const cb = circuitBreakers[service];
  if (cb.open) {
    if (Date.now() - cb.lastFailure > CIRCUIT_RESET_MS) {
      cb.open = false;
      cb.failures = 0;
      console.log(`Circuit reset for ${service}`);
      return false;
    }
    return true; // Circuit open - fail fast
  }
  return false;
}

function recordFailure(service) {
  const cb = circuitBreakers[service];
  cb.failures++;
  cb.lastFailure = Date.now();
  if (cb.failures >= CIRCUIT_THRESHOLD) {
    cb.open = true;
    console.warn(`Circuit OPEN for ${service} after ${cb.failures} failures`);
  }
}

function recordSuccess(service) {
  const cb = circuitBreakers[service];
  cb.failures = 0;
  cb.open = false;
}

// Textise fallback URLs (read-only, no JS)
const TEXTISE_FALLBACKS = {
  github: 'https://r.jina.ai/http://github.com',
  discord: 'https://r.jina.ai/http://discord.com',
  geforcenow: 'https://r.jina.ai/http://play.geforcenow.com'
};

// Fallback response handler - serves textise version or error page
async function resFallback(req, res, service, errorMsg) {
  const accept = req.headers.accept || '';
  const wantsHtml = accept.includes('text/html');
  
  // Try textise fallback for GET requests
  if (req.method === 'GET' && wantsHtml) {
    try {
      const fallbackUrl = TEXTISE_FALLBACKS[service] + req.path.replace(PATHS[service], '');
      console.log(`Falling back to textise for ${service}: ${fallbackUrl}`);
      
      const response = await fetch(fallbackUrl, {
        headers: { 'User-Agent': GENERIC_UA },
        timeout: 15000
      });
      
      if (response.ok) {
        let html = await response.text();
        // Rewrite links in textise output
        html = html.replace(/https?:\/\/r\.jina\.ai\/http:/g, 'https://');
        html = html.replace(/href="\//g, `href="${PATHS[service]}/`);
        
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('X-Fallback', 'textise');
        return res.send(html);
      }
    } catch (e) {
      console.error('Textise fallback failed:', e.message);
    }
  }
  
  // Return error page with helpful info
  const errorHtml = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${service.toUpperCase()} Proxy Unavailable</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 600px; margin: 50px auto; padding: 20px; 
           background: #0a0a0f; color: #e8e8f0; line-height: 1.6; }
    .card { background: #12121a; border: 1px solid #2a2a3e; border-radius: 12px; padding: 24px; }
    h1 { color: #ff4757; margin-top: 0; }
    .badge { display: inline-block; background: #ffb300; color: #0a0a0f; padding: 4px 12px; 
             border-radius: 4px; font-size: 12px; font-weight: bold; margin-bottom: 16px; }
    pre { background: #0a0a0f; padding: 12px; border-radius: 8px; overflow: auto; font-size: 13px; }
    a { color: #00d4aa; }
    .hint { color: #a0a0b0; font-size: 14px; margin-top: 16px; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">PROXY UNAVAILABLE</span>
    <h1>${service.toUpperCase()} Proxy</h1>
    <p>The upstream service (${TARGETS[service]}) is not responding from this server's IP.</p>
    <p><strong>Error:</strong> ${errorMsg}</p>
    
    <h3>Why this happens:</h3>
    <ul>
      <li>Free hosting IPs (Render, etc.) are often blocked by GitHub/Discord/GeForce NOW</li>
      <li>Anti-bot systems detect datacenter IPs</li>
    </ul>
    
    <h3>Solutions:</h3>
    <ol>
      <li><strong>Deploy to a different platform:</strong> Railway, Fly.io, Netlify, Koyeb</li>
      <li><strong>Use a custom domain</strong> with Cloudflare proxy (orange cloud)</li>
      <li><strong>Upgrade to paid tier</strong> for clean IP ranges</li>
    </ol>
    
    <div class="hint">
      <p>Current circuit status: ${circuitBreakers[service].open ? 'OPEN (failing fast)' : 'CLOSED'}</p>
      <p>Failures: ${circuitBreakers[service].failures}/${CIRCUIT_THRESHOLD}</p>
    </div>
  </div>
</body>
</html>`;
  
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.status(502).send(errorHtml);
}

// Security & performance middleware
app.use(helmet({
  contentSecurityPolicy: false,
  frameguard: false,
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  referrerPolicy: { policy: 'no-referrer' },
  hsts: false,
  noSniff: false,
  xssFilter: false
}));
app.use(compression());
app.use(morgan('combined', {
  skip: (req) => req.path.startsWith('/health') || req.path.startsWith('/app/')
}));
app.use(cors({
  origin: true,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Accept', 'Accept-Language', 'Cache-Control', 'Pragma'],
  exposedHeaders: ['*'],
  maxAge: 86400
}));
app.use(express.json({ limit: '50mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Trust proxy for correct IP detection behind load balancers
app.set('trust proxy', 1);

// Serve static files from public directory
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: '1d',
  etag: true,
  setHeaders: (res) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'clipboard-read=*, clipboard-write=*, fullscreen=*, microphone=*, camera=*, gamepad=*');
  }
}));

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString(), uptime: process.uptime() });
});

// API info endpoint (obfuscated)
app.get('/api/info', (req, res) => {
  res.json({
    name: 'School Proxy Suite',
    version: '1.0.0',
    services: ['github', 'discord', 'geforcenow'],
    endpoints: {
      github: PATHS.github + '/*',
      discord: PATHS.discord + '/*',
      geforceNow: PATHS.geforcenow + '/*'
    }
  });
});

// Track host for response rewriting
let reqHost = 'localhost';

// Helper: Strip sensitive headers from proxy request
function sanitizeRequestHeaders(proxyReq, req) {
  STRIP_REQUEST_HEADERS.forEach(h => proxyReq.removeHeader(h));
  
  // Store host for response rewriting
  reqHost = req.get('host') || 'localhost';
  
  // Set generic headers
  proxyReq.setHeader('User-Agent', GENERIC_UA);
  proxyReq.setHeader('Accept', req.headers['accept'] || '*/*');
  proxyReq.setHeader('Accept-Language', 'en-US,en;q=0.9');
  proxyReq.setHeader('Accept-Encoding', 'gzip, deflate, br');
  proxyReq.setHeader('Cache-Control', 'no-cache');
  proxyReq.setHeader('Pragma', 'no-cache');
  proxyReq.setHeader('Sec-Fetch-Site', 'cross-site');
  proxyReq.setHeader('Sec-Fetch-Mode', 'cors');
  proxyReq.setHeader('Sec-Fetch-Dest', 'empty');
  proxyReq.setHeader('Referer', '');
  proxyReq.setHeader('Origin', '');
}

// Helper: Strip sensitive headers from proxy response
function sanitizeResponseHeaders(proxyRes) {
  STRIP_RESPONSE_HEADERS.forEach(h => delete proxyRes.headers[h]);
  
  // Set permissive headers for iframe embedding
  proxyRes.headers['access-control-allow-origin'] = '*';
  proxyRes.headers['access-control-allow-credentials'] = 'true';
  proxyRes.headers['access-control-allow-methods'] = 'GET, POST, PUT, DELETE, PATCH, OPTIONS, HEAD';
  proxyRes.headers['access-control-allow-headers'] = 'Content-Type, Authorization, Accept, Accept-Language, Cache-Control, Pragma';
  proxyRes.headers['access-control-expose-headers'] = '*';
  proxyRes.headers['referrer-policy'] = 'no-referrer';
  proxyRes.headers['permissions-policy'] = 'clipboard-read=*, clipboard-write=*, fullscreen=*, microphone=*, camera=*, gamepad=*';
  
  // Cookie domain rewriting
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

// Helper: Aggressive keyword scrubbing for GoGuardian evasion
function scrubKeywords(body, proxyPath, service) {
  if (!body || typeof body !== 'string') return body;
  
  let result = body;
  
  // Discord-specific: replace ALL occurrences of "discord" (case insensitive) in identifiers/strings
  if (service === 'discord') {
    // Replace in URLs first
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
      // Replace in JS strings and variables - be very aggressive
      .replace(/"([^"]*)discord([^"]*)"/gi, (m, before, after) => {
        return `"${before}app${after}"`;
      })
      .replace(/'([^']*)discord([^']*)'/gi, (m, before, after) => {
        return `'${before}app${after}'`;
      })
      // Replace discord in variable names, function names, class names
      .replace(/\b([A-Za-z_$][A-Za-z0-9_$]*)discord([A-Za-z0-9_$]*)\b/gi, (m, before, after) => {
        return `${before}app${after}`;
      })
      .replace(/\bDiscord\b/gi, 'App')
      .replace(/\bDISCORD\b/gi, 'APP')
      // Replace in object properties
      .replace(/"discord"/gi, '"app"')
      .replace(/'discord'/gi, "'app'")
      // Replace CDN/media domains
      .replace(/cdn\.discordapp\.com/gi, `${reqHost || 'localhost'}${proxyPath}/cdn`)
      .replace(/media\.discordapp\.net/gi, `${reqHost || 'localhost'}${proxyPath}/media`)
      .replace(/discordapp\.com/gi, `${reqHost || 'localhost'}${proxyPath}`)
      .replace(/discord\.com/gi, `${reqHost || 'localhost'}${proxyPath}`)
      .replace(/discord\.gg/gi, `${reqHost || 'localhost'}${proxyPath}/invite`)
      .replace(/gateway\.discord\.gg/gi, `${reqHost || 'localhost'}${proxyPath}/gateway`)
      // Replace in webpack chunk names, source maps, etc.
      .replace(/discord[_-]?[a-z0-9]+/gi, 'app')
      // Replace in super properties base64
      .replace(/eyJ[^"'\s]*?ZG[^"'\s]*"/gi, '""')
      // Remove tracking/analytics references
      .replace(/analytics\.discord\.app/gi, '')
      .replace(/sentry\.io/gi, '')
      .replace(/log\.rocket/gi, '')
      // Replace in comments
      .replace(/\/\/[^\n]*discord[^\n]*/gi, '')
      .replace(/\/\*[\s\S]*?discord[\s\S]*?\*\//gi, '');
  } else {
    // Generic URL rewriting for other services
    const targetDomain = service === 'github' ? 'github.com' : 'play.geforcenow.com';
    const targetEscaped = targetDomain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    
    result = result
      .replace(new RegExp(`https?://${targetEscaped}`, 'g'), `https://${reqHost || 'localhost'}${proxyPath}`)
      .replace(new RegExp(`//${targetEscaped}`, 'g'), `//${reqHost || 'localhost'}${proxyPath}`)
      .replace(new RegExp(`wss?://${targetEscaped}`, 'g'), `wss://${reqHost || 'localhost'}${proxyPath}`);
  }
  
  return result;
}

// Navigation bar HTML to inject into proxied pages
const NAV_BAR_HTML = `<div id="proxy-navbar" style="position:fixed;top:0;left:0;right:0;z-index:2147483647;background:rgba(10,10,15,0.95);backdrop-filter:blur(10px);border-bottom:1px solid #2a2a3e;font-family:system-ui,sans-serif;display:flex;align-items:center;gap:0.5rem;padding:0.5rem 1rem;box-shadow:0 2px 8px rgba(0,0,0,0.3);">
  <a href="/#welcome" style="display:flex;align-items:center;gap:0.5rem;color:#00d4aa;text-decoration:none;font-weight:600;font-size:0.875rem;padding:0.25rem 0.5rem;border-radius:4px;transition:background 0.2s;" onmouseover="this.style.background='#1a1a2e'" onmouseout="this.style.background='transparent'">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
    <span>Menu</span>
  </a>
  <div style="flex:1"></div>
  <div style="display:flex;gap:0.25rem;">
    <a href="/app/gh/" style="color:#e8e8f0;text-decoration:none;padding:0.25rem 0.75rem;border-radius:4px;background:#24292e;font-size:0.75rem;font-weight:600;transition:all 0.2s;" onmouseover="this.style.background='#2f363d'" onmouseout="this.style.background='#24292e'">GitHub</a>
    <a href="/app/dc/app" style="color:#fff;text-decoration:none;padding:0.25rem 0.75rem;border-radius:4px;background:#5865f2;font-size:0.75rem;font-weight:600;transition:all 0.2s;" onmouseover="this.style.background='#4752c4'" onmouseout="this.style.background='#5865f2'">App</a>
    <a href="/app/gfn/" style="color:#fff;text-decoration:none;padding:0.25rem 0.75rem;border-radius:4px;background:#76b900;font-size:0.75rem;font-weight:600;transition:all 0.2s;" onmouseover="this.style.background='#5a9900'" onmouseout="this.style.background='#76b900'">GFN</a>
  </div>
  <button onclick="document.getElementById('proxy-navbar').style.display='none'" style="background:none;border:none;color:#a0a0b0;cursor:pointer;padding:0.25rem;font-size:1.25rem;line-height:1;" title="Hide bar">×</button>
</div>
<style>body{padding-top:48px!important}@media(max-width:600px){#proxy-navbar{font-size:0.7rem;padding:0.35rem 0.5rem}#proxy-navbar a span{display:none}}</style>`;

// Helper: Rewrite response body to proxy URLs
function rewriteResponseBody(body, targetDomain, proxyPath, service) {
  if (!body || typeof body !== 'string') return body;
  
  // First do keyword scrubbing
  let result = scrubKeywords(body, proxyPath, service);
  
  // Inject navigation bar into HTML responses
  if (result.includes('</body>')) {
    result = result.replace('</body>', NAV_BAR_HTML + '</body>');
  } else if (result.includes('</html>')) {
    result = result.replace('</html>', NAV_BAR_HTML + '</html>');
  }
  
  // Then try JSON parsing for structured rewriting
  try {
    const parsed = JSON.parse(result);
    const rewritten = JSON.stringify(parsed, (key, value) => {
      if (typeof value === 'string') {
        return scrubKeywords(value, proxyPath, service);
      }
      return value;
    });
    return rewritten;
  } catch {
    return result;
  }
}

// GitHub Proxy Configuration
const githubProxy = createProxyMiddleware({
  target: TARGETS.github,
  changeOrigin: true,
  secure: true,
  followRedirects: true,
  selfHandleResponse: true,
  timeout: PROXY_TIMEOUTS.connect,
  proxyTimeout: PROXY_TIMEOUTS.proxy,
  onProxyReq: (proxyReq, req) => {
    // Circuit breaker check
    if (checkCircuit('github')) {
      return resFallback(req, res, 'github', 'Service temporarily unavailable (circuit open)');
    }
    sanitizeRequestHeaders(proxyReq, req);
  },
  onProxyRes: async (proxyRes, req, res) => {
    sanitizeResponseHeaders(proxyRes);
    
    const contentType = proxyRes.headers['content-type'] || '';
    const shouldRewrite = contentType.includes('text/html') || 
                         contentType.includes('application/json') ||
                         contentType.includes('application/javascript') ||
                         contentType.includes('text/css');
    
    if (shouldRewrite) {
      let body = '';
      const encoding = proxyRes.headers['content-encoding'];
      
      const stream = encoding === 'gzip' 
        ? proxyRes.pipe(zlib.createGunzip())
        : encoding === 'deflate'
          ? proxyRes.pipe(zlib.createInflate())
          : proxyRes;
      
      for await (const chunk of stream) {
        body += chunk.toString();
      }
      
      body = rewriteResponseBody(body, TARGETS.github, PATHS.github, 'github');
      
      delete proxyRes.headers['content-length'];
      delete proxyRes.headers['content-encoding'];
      
      recordSuccess('github');
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      res.end(body);
    } else {
      recordSuccess('github');
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    }
  },
  onError: (err, req, res) => {
    console.error('GitHub Proxy Error:', err.message);
    recordFailure('github');
    if (!res.headersSent) {
      resFallback(req, res, 'github', err.message);
    }
  },
  logLevel: 'silent'
});

// Discord Proxy Configuration - HEAVILY HARDENED
const discordProxy = createProxyMiddleware({
  target: TARGETS.discord,
  changeOrigin: true,
  secure: true,
  followRedirects: true,
  ws: true,
  selfHandleResponse: true,
  timeout: PROXY_TIMEOUTS.connect,
  proxyTimeout: PROXY_TIMEOUTS.proxy,
  // Path rewriting to hide Discord paths
  pathRewrite: {
    [`^${PATHS.discord}`]: ''
  },
  onProxyReq: (proxyReq, req) => {
    // Circuit breaker check
    if (checkCircuit('discord')) {
      return resFallback(req, res, 'discord', 'Service temporarily unavailable (circuit open)');
    }
    sanitizeRequestHeaders(proxyReq, req);
    
    // Store host for response rewriting
    reqHost = req.get('host') || 'localhost';
    
    // Discord-specific header stripping - remove ALL identifying headers
    proxyReq.removeHeader('x-super-properties');
    proxyReq.removeHeader('x-discord-locale');
    proxyReq.removeHeader('x-debug-options');
    proxyReq.removeHeader('x-client-version');
    proxyReq.removeHeader('x-fingerprint');
    proxyReq.removeHeader('x-context-properties');
    proxyReq.removeHeader('x-track');
    proxyReq.removeHeader('x-discord-timezone');
    
    // Set minimal headers - NO discord references
    proxyReq.setHeader('Accept', '*/*');
    proxyReq.setHeader('Accept-Language', 'en-US,en;q=0.9');
    proxyReq.setHeader('Accept-Encoding', 'gzip, deflate, br');
    
    // Remove cookies that might track
    if (proxyReq.getHeader('cookie')) {
      const cookies = proxyReq.getHeader('cookie').split(';')
        .map(c => c.trim())
        .filter(c => !c.startsWith('__cfduid') && !c.startsWith('__dcfduid') && !c.startsWith('locale') && !c.startsWith('__cf_bm'))
        .join('; ');
      proxyReq.setHeader('cookie', cookies);
    }
  },
  onProxyRes: async (proxyRes, req, res) => {
    sanitizeResponseHeaders(proxyRes);
    
    // Remove Discord-specific headers
    delete proxyRes.headers['x-discord-rate-limit'];
    delete proxyRes.headers['x-robots-tag'];
    delete proxyRes.headers['x-permitted-cross-domain-policies'];
    delete proxyRes.headers['x-discord-shard'];
    delete proxyRes.headers['x-envoy-upstream-service-time'];
    
    const contentType = proxyRes.headers['content-type'] || '';
    const shouldRewrite = contentType.includes('text/html') || 
                         contentType.includes('application/json') ||
                         contentType.includes('application/javascript') ||
                         contentType.includes('text/css') ||
                         contentType.includes('text/plain') ||
                         contentType.includes('application/wasm') ||
                         contentType.includes('application/x-protobuf');
    
    if (shouldRewrite) {
      let body = '';
      const encoding = proxyRes.headers['content-encoding'];
      
      const stream = encoding === 'gzip' 
        ? proxyRes.pipe(zlib.createGunzip())
        : encoding === 'deflate'
          ? proxyRes.pipe(zlib.createInflate())
          : proxyRes;
      
      for await (const chunk of stream) {
        body += chunk.toString();
      }
      
      // Use unified rewrite function
      body = rewriteResponseBody(body, TARGETS.discord, PATHS.discord, 'discord');
      
      delete proxyRes.headers['content-length'];
      delete proxyRes.headers['content-encoding'];
      
      recordSuccess('discord');
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      res.end(body);
    } else {
      recordSuccess('discord');
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    }
  },
  onError: (err, req, res) => {
    console.error('Discord Proxy Error:', err.message);
    recordFailure('discord');
    if (!res.headersSent) {
      resFallback(req, res, 'discord', err.message);
    }
  },
  logLevel: 'silent'
});

// GeForce NOW Proxy Configuration
const geforceNowProxy = createProxyMiddleware({
  target: TARGETS.geforcenow,
  changeOrigin: true,
  secure: true,
  followRedirects: true,
  ws: true,
  selfHandleResponse: true,
  timeout: PROXY_TIMEOUTS.connect,
  proxyTimeout: PROXY_TIMEOUTS.proxy,
  pathRewrite: {
    [`^${PATHS.geforcenow}`]: ''
  },
  onProxyReq: (proxyReq, req) => {
    if (checkCircuit('geforcenow')) {
      return resFallback(req, res, 'geforcenow', 'Service temporarily unavailable (circuit open)');
    }
    sanitizeRequestHeaders(proxyReq, req);
    proxyReq.removeHeader('x-requested-with');
  },
  onProxyRes: async (proxyRes, req, res) => {
    sanitizeResponseHeaders(proxyRes);
    
    const contentType = proxyRes.headers['content-type'] || '';
    const shouldRewrite = contentType.includes('text/html') || 
                         contentType.includes('application/json') ||
                         contentType.includes('application/javascript');
    
    if (shouldRewrite) {
      let body = '';
      const encoding = proxyRes.headers['content-encoding'];
      
      const stream = encoding === 'gzip' 
        ? proxyRes.pipe(zlib.createGunzip())
        : encoding === 'deflate'
          ? proxyRes.pipe(zlib.createInflate())
          : proxyRes;
      
      for await (const chunk of stream) {
        body += chunk.toString();
      }
      
      body = rewriteResponseBody(body, TARGETS.geforcenow, PATHS.geforcenow, 'geforcenow');
      
      delete proxyRes.headers['content-length'];
      delete proxyRes.headers['content-encoding'];
      
      recordSuccess('geforcenow');
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      res.end(body);
    } else {
      recordSuccess('geforcenow');
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    }
  },
  onError: (err, req, res) => {
    console.error('GeForce NOW Proxy Error:', err.message);
    recordFailure('geforcenow');
    if (!res.headersSent) {
      resFallback(req, res, 'geforcenow', err.message);
    }
  },
  logLevel: 'silent'
});

// Apply proxy routes with obfuscated paths
app.use(PATHS.github, githubProxy);
app.use(PATHS.discord, discordProxy);
app.use(PATHS.geforcenow, geforceNowProxy);

// WebSocket upgrade handling for Discord and GeForce NOW
const handleWebSocketUpgrade = (proxy) => {
  return (req, socket, head) => {
    proxy.upgrade(req, socket, head);
  };
};

// Handle WebSocket connections
const server = require('http').createServer(app);

// Discord WebSocket - use obfuscated paths
server.on('upgrade', (req, socket, head) => {
  if (req.url.startsWith(PATHS.discord) || req.url.startsWith(PATHS.geforcenow)) {
    const isDiscord = req.url.startsWith(PATHS.discord);
    const target = isDiscord ? 'wss://discord.com' : 'wss://play.geforcenow.com';
    const pathRewrite = {};
    pathRewrite[isDiscord ? `^${PATHS.discord}` : `^${PATHS.geforcenow}`] = '';
    
    const proxy = createProxyMiddleware({
      target,
      changeOrigin: true,
      ws: true,
      secure: true,
      pathRewrite,
      onProxyReq: (proxyReq) => {
        proxyReq.setHeader('User-Agent', GENERIC_UA);
        proxyReq.setHeader('Origin', '');
        proxyReq.removeHeader('referer');
        // Strip discord headers from WS upgrade
        STRIP_REQUEST_HEADERS.forEach(h => proxyReq.removeHeader(h));
      },
      onError: (err) => {
        console.error('WebSocket Proxy Error:', err.message);
        socket.destroy();
      }
    });
    proxy.upgrade(req, socket, head);
  }
});

// SPA fallback - serve index.html for all non-API routes
app.get('*', (req, res) => {
  // Don't serve index.html for API/proxy routes
  if (req.path.startsWith('/api/') || req.path.startsWith('/proxy/') || req.path.startsWith('/health')) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Server Error:', err);
  if (!res.headersSent) {
    res.status(500).json({ error: 'Internal server error', message: err.message });
  }
});

// Start server
server.listen(PORT, () => {
  console.log(`🚀 School Proxy Suite running on port ${PORT}`);
  console.log(`📱 Frontend: http://localhost:${PORT}`);
  console.log(`🔗 GitHub Proxy: http://localhost:${PORT}${PATHS.github}/`);
  console.log(`💬 Discord Proxy: http://localhost:${PORT}${PATHS.discord}/`);
  console.log(`🎮 GeForce NOW Proxy: http://localhost:${PORT}${PATHS.geforcenow}/`);
  console.log(`❤️  Health: http://localhost:${PORT}/health`);
});

module.exports = app;