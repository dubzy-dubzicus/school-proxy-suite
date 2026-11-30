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

// Helper: Rewrite response body to proxy URLs
function rewriteResponseBody(body, targetDomain, proxyPath, service) {
  if (!body || typeof body !== 'string') return body;
  
  // First do keyword scrubbing
  let result = scrubKeywords(body, proxyPath, service);
  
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
  onProxyReq: (proxyReq, req) => sanitizeRequestHeaders(proxyReq, req),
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
      
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      res.end(body);
    } else {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    }
  },
  onError: (err, req, res) => {
    console.error('GitHub Proxy Error:', err.message);
    if (!res.headersSent) {
      res.status(502).json({ error: 'GitHub proxy error' });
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
  // Path rewriting to hide Discord paths
  pathRewrite: {
    [`^${PATHS.discord}`]: ''
  },
  onProxyReq: (proxyReq, req) => {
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
      
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      res.end(body);
    } else {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    }
  },
  onError: (err, req, res) => {
    console.error('Discord Proxy Error:', err.message);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Discord proxy error' });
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
  pathRewrite: {
    [`^${PATHS.geforcenow}`]: ''
  },
  onProxyReq: (proxyReq, req) => {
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
      
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      res.end(body);
    } else {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    }
  },
  onError: (err, req, res) => {
    console.error('GeForce NOW Proxy Error:', err.message);
    if (!res.headersSent) {
      res.status(502).json({ error: 'GeForce NOW proxy error' });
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