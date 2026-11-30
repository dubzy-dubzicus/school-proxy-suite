# School Proxy Suite

A fully working proxy suite for **GitHub**, **Discord**, and **GeForce NOW** designed for school Chromebooks. Deploy to **Render**, **Netlify**, **GitHub Pages**, or any Node.js hosting platform in minutes.

## Features

- 🎯 **Three Services in One**: Switch between GitHub, Discord, and GeForce NOW from a beautiful menu
- 🌐 **Multiple Deployment Targets**: Render (full backend), Netlify (serverless functions), GitHub Pages (static frontend only)
- 🔒 **Proxy Functionality**: Bypasses school network restrictions via server-side proxying
- 📱 **Responsive Design**: Works on Chromebooks, tablets, and phones
- ⌨️ **Keyboard Shortcuts**: `Alt+1/2/3/4` for quick switching, `Escape` to go home
- ♿ **Accessible**: Semantic HTML, ARIA labels, focus management, reduced motion support
- 🎨 **Modern UI**: Dark/light mode, animated background, glassmorphism cards

## Quick Start

### Local Development

```bash
# Clone and install
git clone <your-repo>
cd school-proxy-suite
npm install

# Start development server
npm run dev

# Or with Docker
docker-compose up --build
```

Visit `http://localhost:3000` to see the app.

## Deployment Options

### Option 1: Render (Recommended - Full Backend)

**Best for**: Full proxy functionality with WebSocket support

1. **Push to GitHub** (this repo)
2. **Connect to Render**:
   - Go to [Render Dashboard](https://dashboard.render.com)
   - Click "New +" → "Blueprint"
   - Connect your GitHub repo
   - Render detects `render.yaml` and configures everything
3. **Deploy**: Click "Apply" - your app goes live at `https://your-app.onrender.com`

**Render Blueprint** (`render.yaml`) configures:
- Free tier Node.js web service
- Auto-deploy on push to main
- Health checks at `/health`
- Environment variables

**Required Environment Variables** (set in Render dashboard):
```
NODE_ENV=production
PORT=10000
```

### Option 2: Netlify (Serverless Functions)

**Best for**: Free tier with serverless functions, automatic HTTPS

1. **Push to GitHub**
2. **Connect to Netlify**:
   - Go to [Netlify Dashboard](https://app.netlify.com)
   - Click "Add new site" → "Import an existing project"
   - Connect your GitHub repo
3. **Configure Build Settings**:
   - Build command: `npm ci`
   - Publish directory: `public`
   - Functions directory: `netlify/functions`
4. **Deploy**: Netlify reads `netlify.toml` and configures redirects/headers automatically

**Netlify Configuration** (`netlify.toml`) includes:
- Serverless functions for each proxy service
- SPA redirects for frontend routing
- CORS headers for iframe embedding
- Security headers (CSP, frame-ancestors, etc.)

**Required Environment Variables** (set in Netlify dashboard):
```
NODE_ENV=production
```

### Option 3: GitHub Pages (Static Frontend Only)

**Best for**: Free static hosting, **proxy requires separate backend**

⚠️ **Important**: GitHub Pages only serves static files. The proxy functionality **will not work** on GitHub Pages alone. You need a separate backend (Render/Netlify/other) for the proxy routes.

1. **Enable GitHub Pages** in repo settings:
   - Source: "GitHub Actions"
2. **Push to main** - workflow deploys `public/` folder automatically
3. **Configure Backend URL** in `public/index.html`:
   ```javascript
   // Update proxy paths to point to your backend
   const proxyPaths = {
     github: 'https://your-backend.onrender.com/proxy/github/',
     discord: 'https://your-backend.onrender.com/proxy/discord/',
     geforcenow: 'https://your-backend.onrender.com/proxy/geforcenow/'
   };
   ```

### Option 4: Docker (Any Container Platform)

**Best for**: VPS, Kubernetes, Cloud Run, Fly.io, Railway, etc.

```bash
# Build image
docker build -t school-proxy-suite .

# Run locally
docker run -p 3000:3000 -e NODE_ENV=production school-proxy-suite

# Or use docker-compose
docker-compose up -d
```

**Platform-specific notes**:
- **Railway**: Connect GitHub repo, auto-detects Dockerfile
- **Fly.io**: `fly launch` → `fly deploy`
- **Cloud Run**: `gcloud run deploy --source .`
- **Kubernetes**: Use the Dockerfile with your preferred deployment method

### Option 5: Vercel (Serverless)

**Best for**: Edge deployment, similar to Netlify

1. Install Vercel CLI: `npm i -g vercel`
2. Run: `vercel` in project root
3. Configure `vercel.json` for proxy routes (create if needed)

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                      User's Browser                          │
│  ┌─────────────────────────────────────────────────────┐    │
│  │  Frontend (public/index.html)                       │    │
│  │  - Service menu (Home, GitHub, Discord, GeForce NOW)│    │
│  │  - Address bar for custom URLs                      │    │
│  │  - Iframe for proxied content                       │    │
│  └─────────────────────────────────────────────────────┘    │
└──────────────────────────┬──────────────────────────────────┘
                           │ HTTPS
                           ▼
┌─────────────────────────────────────────────────────────────┐
│                      Backend Server                          │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────┐   │
│  │ GitHub Proxy │  │Discord Proxy │  │GeForce NOW Proxy │   │
│  │/proxy/github/│  │/proxy/discord│  │/proxy/geforcenow/│   │
│  └──────┬───────┘  └──────┬───────┘  └────────┬─────────┘   │
│         │                 │                   │             │
└─────────┼─────────────────┼───────────────────┼─────────────┘
          │                 │                   │
          ▼                 ▼                   ▼
    ┌────────────┐   ┌────────────┐      ┌────────────┐
    │ github.com │   │discord.com │      │play.geforce│
    │            │   │            │      │now.com     │
    └────────────┘   └────────────┘      └────────────┘
```

## Proxy Implementation Details

### GitHub Proxy (`/proxy/github/*`)
- Targets: `https://github.com`
- Handles: Repositories, Issues, PRs, Actions, Pages, Gists
- Headers: Strips `Origin`/`Referer`, adds browser-like UA
- Response: Removes `X-Frame-Options`, `CSP` for iframe embedding

### Discord Proxy (`/proxy/discord/*`)
- Targets: `https://discord.com`
- Handles: Web client (`/app`), API (`/api`), Gateway (WebSocket)
- WebSocket: Proxied for real-time messages/voice
- Headers: Preserves `X-Super-Properties`, `X-Discord-Locale`

### GeForce NOW Proxy (`/proxy/geforcenow/*`)
- Targets: `https://play.geforcenow.com`
- Handles: Game library, streaming session, WebSocket for video
- WebSocket: Proxied for streaming protocol
- Headers: Adds `X-Requested-With: XMLHttpRequest`

## Customization

### Adding a New Service

1. **Add proxy route** in `server.js`:
   ```javascript
   const newServiceProxy = createProxyMiddleware({
     target: 'https://example.com',
     changeOrigin: true,
     // ... config
   });
   app.use('/proxy/newservice', newServiceProxy);
   ```

2. **Add Netlify function** in `netlify/functions/proxy-newservice.js`

3. **Update frontend** in `public/index.html`:
   - Add nav tab
   - Add service card
   - Add proxy view section
   - Update `proxyPaths` and `defaultUrls` objects

4. **Update navigation** in JavaScript section

### Changing Default URLs

Edit `defaultUrls` in `public/index.html`:
```javascript
const defaultUrls = {
  github: 'https://github.com/your-org',
  discord: 'https://discord.com/channels/@me',
  geforcenow: 'https://play.geforcenow.com/mall'
};
```

### Styling

CSS variables in `:root` (public/index.html):
```css
:root {
  --accent-primary: #00d4aa;   /* Teal */
  --accent-secondary: #00a3e0; /* Blue */
  --accent-tertiary: #7c4dff;  /* Purple */
  --bg-primary: #0a0a0f;       /* Dark background */
  /* ... more variables */
}
```

## Troubleshooting

### Proxy Not Working
- Check browser console for CORS errors
- Verify backend is deployed and accessible
- Ensure proxy paths match between frontend and backend
- Check Render/Netlify logs for proxy errors

### Iframe Shows "Refused to Connect"
- Target site may have `X-Frame-Options: DENY` or strict CSP
- Some sites block embedding (e.g., Google, banking sites)
- GitHub/Discord/GeForce NOW generally allow embedding

### WebSocket Issues (Discord/GeForce NOW)
- Render: WebSockets work on free tier
- Netlify: Functions don't support WebSockets natively
- Use Render or Docker for full WebSocket support

### GitHub Pages 404 on Refresh
- SPA routing requires redirect rules
- GitHub Pages doesn't support server-side redirects
- Use hash-based routing (already implemented) or Netlify/Render

## Security Considerations

- **No authentication stored**: Proxy doesn't save credentials
- **HTTPS only**: All external requests use HTTPS
- **Header sanitization**: Strips sensitive headers
- **CSP headers**: Configured for iframe embedding
- **Rate limiting**: Not implemented - add if needed for production

## Educational Use Only

This project is designed for **educational purposes** to learn about:
- Reverse proxies and CORS
- Serverless functions
- WebSocket proxying
- Modern frontend architecture
- Multi-platform deployment

**Please respect your school's network policies and terms of service of the proxied services.**

## License

MIT License - feel free to use, modify, and distribute.

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Test locally with `npm run dev`
5. Submit a pull request

## Support

- **Issues**: GitHub Issues for bugs/features
- **Discussions**: GitHub Discussions for questions
- **Deploy Help**: Check platform-specific docs (Render, Netlify, GitHub Pages)

---

**Made for students, by developers** 🎓💻