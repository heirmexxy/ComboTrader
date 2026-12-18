import { seedLibrary } from './lib/library';
import { captureSource } from './lib/tracking';
import http from 'node:http';
import { pipeline } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { guardProcess } from './lib/guard';
import fs from 'node:fs';
import path from 'node:path';
import { createElement as h } from 'react';
import { config } from './lib/config';
import { openDb, q } from './lib/db';
import { Ctx, HttpError, acceptsGzip } from './lib/http';
import { match } from './lib/router';
import { loadSession } from './lib/auth';
import { detectLang, isLang, translate, setOverrideLoader } from './lib/i18n';
import { render } from './views/render';
import { ErrorPage } from './views/public/pages';
import { startScheduler, currentJob } from './lib/jobs';
import { audit } from './lib/audit';
import { bootstrap } from './lib/bootstrap';
import { reportError, health } from './lib/alerts';
import './routes/public';
import './routes/auth';
import './routes/pay';
import './routes/app';
import './routes/more';
import './routes/admin-more'; // before admin: /admin/champions/import must match before /admin/champions/:id
import './routes/admin';
import { backfillCovers } from './lib/covers';
import { replanMarketingQueue } from './lib/notify';
import { startStallGuard } from './lib/stallguard';
import { setupTelegramBot } from './lib/telegram';
import { workerState } from './lib/alerts';
import { sendEmail, emailShell } from './lib/notify';

const MIME: Record<string, string> = {
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
  '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.zip': 'application/zip', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2',
};
const PUBLIC_DIR = path.resolve('public');
const UPLOADS_DIR = path.resolve(config.uploadsDir, 'public');

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://embed.tawk.to https://*.tawk.to https://cdn.jsdelivr.net https://connect.facebook.net",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://*.tawk.to https://cdn.jsdelivr.net",
  "font-src 'self' https://fonts.gstatic.com https://*.tawk.to https://cdn.jsdelivr.net data:",
  "img-src 'self' data: blob: https://*.tawk.to https://cdn.jsdelivr.net https://tawk.link https://www.facebook.com",
  "connect-src 'self' https://*.tawk.to wss://*.tawk.to https://www.facebook.com https://connect.facebook.net",
  "frame-src https://*.tawk.to",
  "media-src 'self' https://*.tawk.to",
  "form-action 'self' https://checkout.paystack.com https://accounts.google.com",
  "frame-ancestors 'none'", "base-uri 'self'", "object-src 'none'",
].join('; ');

const COMPRESSIBLE = /\.(css|js|svg|json|webmanifest|txt|html)$/i;
const gzCache = new Map<string, { mtime: number; data: Buffer }>();
function serveFile(c: Ctx, root: string, rel: string, cache: string) {
  const file = path.resolve(root, '.' + path.posix.normalize('/' + rel));
  if (!file.startsWith(root + path.sep)) return false;
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { return false; }
  if (!st.isFile()) return false;
  const etag = `"${st.size.toString(36)}-${st.mtimeMs.toString(36)}"`;
  if (c.req.headers['if-none-match'] === etag) { c.res.writeHead(304); c.res.end(); c.done = true; return true; }
  c.done = true;
  const headers: Record<string, string | number> = { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': cache, ETag: etag, 'X-Content-Type-Options': 'nosniff' };
  // Ad creatives and zips download as files (phones otherwise open them in a viewer, or save them with the wrong type).
  if (rel.startsWith('/brand/ads/') || file.endsWith('.zip')) headers['Content-Disposition'] = `attachment; filename="${path.basename(file).replace(/[^\w.-]/g, '')}"`;
  // Text assets (CSS, JS, SVG, JSON) go out gzipped, compressed once and kept in memory until the file changes.
  if (COMPRESSIBLE.test(file) && acceptsGzip(c.req) && st.size > 1024 && st.size < 2_000_000) {
    let z = gzCache.get(file);
    if (!z || z.mtime !== st.mtimeMs) { z = { mtime: st.mtimeMs, data: gzipSync(fs.readFileSync(file), { level: 9 }) }; gzCache.set(file, z); }
    headers['Content-Encoding'] = 'gzip'; headers['Content-Length'] = z.data.length; headers.Vary = 'Accept-Encoding';
    c.res.writeHead(200, headers);
    c.res.end(c.method === 'HEAD' ? undefined : z.data);
    return true;
  }
  c.res.writeHead(200, headers);
  // A file removed mid-read (e.g. during a deploy) must not crash the server: end that one response instead.
  if (c.method === 'HEAD') c.res.end(); else pipeline(fs.createReadStream(file), c.res, (e) => { if (e && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.warn(`[static] ${rel}: ${e.message}`); });
  return true;
}

// Diagnostics: log slow requests, and any time the server is blocked (with the job or request in progress).
let lastReq = '';
const watchStalls = () => {
  let last = Date.now();
  setInterval(() => {
    const n = Date.now(), lag = n - last - 1000; last = n;
    if (lag > 2000) console.warn(`[blocked] server was stuck for ${Math.round(lag / 1000)}s (job: ${currentJob || 'none'}; last request: ${lastReq || 'none'})`);
  }, 1000).unref();
};
async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const c = new Ctx(req, res);
  const t0 = Date.now(); lastReq = `${req.method} ${String(req.url).split('?')[0]}`;
  res.on('finish', () => { const ms = Date.now() - t0; if (ms > 3000) console.warn(`[slow-request] ${req.method} ${String(req.url).split('?')[0]} took ${Math.round(ms / 1000)}s`); });
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (config.production) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  try {
    const p = c.path;
    // Static assets
    if ((c.method === 'GET' || c.method === 'HEAD') && /\.(css|js|png|jpe?g|webp|svg|ico|webmanifest|json|txt|woff2|mp4|zip)$/.test(p) && !p.startsWith('/api/')) {
      const cache = p === '/sw.js' || p === '/manifest.webmanifest' ? 'no-cache' : /\?v=/.test(c.url.search) || p.startsWith('/icons/') || p.startsWith('/img/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600';
      if (p.startsWith('/uploads/') ? serveFile(c, UPLOADS_DIR, p.slice('/uploads/'.length), 'public, max-age=604800') : serveFile(c, PUBLIC_DIR, p, cache)) return;
    }
    if (p === '/healthz') { const h0 = health(); return c.json(h0, h0.ok ? 200 : 503); }
    res.setHeader('Content-Security-Policy', CSP);
    loadSession(c);
    const cookieLang = c.cookies.lang;
    c.lang = c.user?.lang && isLang(c.user.lang) ? c.user.lang : isLang(cookieLang) ? cookieLang : detectLang(req.headers['accept-language']);
    c.t = (k, v) => translate(c.lang, k, v);
    if (c.method === 'GET' && c.query.utm_source) captureSource(c);

    const m = match(c.method, p);
    if (m === 'method') throw new HttpError(405, 'Method not allowed');
    if (!m) throw new HttpError(404, 'Not found');
    c.params = m.params;
    await c.readBody(p.startsWith('/admin') || p.startsWith('/app/profile') ? 12 * 1024 * 1024 : 1024 * 1024);
    const machine = p.startsWith('/webhooks/') || p.startsWith('/api/cron/') || p === '/api/prices/ingest';
    if (c.method === 'POST' && !machine) c.checkCsrf();

    // Pending two-step sign-in can only finish or log out.
    if (c.pending2fa && !['/login/2fa', '/logout'].includes(p) && m.route.guard !== 'public') return c.redirect('/login/2fa');
    if (c.pending2fa && m.route.guard === 'public') { c.pendingUser = c.user; c.user = null; }

    const g = m.route.guard;
    if (g === 'guest' && c.user) return c.redirect(c.isAdmin ? '/admin' : '/app');
    if (g === 'auth' && !c.user) return c.redirect(`/login?next=${encodeURIComponent(p + c.url.search)}`);
    if (g.startsWith('admin:')) {
      if (!c.user) return c.redirect(`/login?next=${encodeURIComponent(p)}`);
      if (!c.isAdmin) throw new HttpError(403, 'Forbidden');
      const perm = g.slice(6);
      if (perm !== 'any' && !c.can(perm)) throw new HttpError(403, 'Forbidden');
    }
    await m.route.handler(c);
    if (!c.done) throw new Error(`No response from ${c.method} ${p}`);
  } catch (e: any) {
    if (c.done) { console.error(e); return; }
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500) {
      console.error(e);
      try { audit(c.user?.id, 'error', `${c.method} ${c.path}`, String(e?.stack || e).slice(0, 1500), c.ip); } catch {}
      reportError(`${c.method} ${c.path}`, e);
    }
    if (!c.t) { c.lang = 'en'; c.t = (k, v) => translate('en', k, v); }
    if (c.path.startsWith('/api/') || c.path.startsWith('/webhooks/') || String(c.req.headers.accept || '').includes('application/json')) return c.json({ error: e.message }, status);
    try { render(c, h(ErrorPage, { status, message: status < 500 ? e.message : undefined }), status); } catch { c.send(status, 'Error'); }
  }
}

export function start() {
  guardProcess('website');
  openDb();
  bootstrap();
  const web = config.role === 'web';
  if (!web) {
    // Single-process install: the website also runs the jobs.
    try { seedLibrary(); } catch (e) { console.error('library seed failed', e); }
    try { replanMarketingQueue(); } catch (e) { console.error('email re-plan failed', e); }
    setTimeout(() => void backfillCovers(30).catch((e) => console.error('covers failed', e)), 60_000);
    setTimeout(() => void setupTelegramBot().catch((e) => console.error('Telegram bot setup failed:', e.message)), 10_000);
  }
  setOverrideLoader(() => q.all('SELECT key, lang, value FROM page_text'));
  const server = http.createServer((req, res) => {
    // Last line of defence: an error while reporting an error ends this one request, never the whole site.
    handle(req, res).catch((e) => { console.error('[request]', e); try { if (!res.headersSent) { res.statusCode = 500; res.end('Error'); } else res.destroy(); } catch { /* socket gone */ } });
  });
  // Slow or stuck clients can't hold connections open forever.
  server.headersTimeout = 30_000; server.requestTimeout = 120_000; server.keepAliveTimeout = 65_000;
  // Restarts (deploys, systemd) finish the requests in flight before exiting, instead of cutting them off.
  const stop = (sig: string) => {
    console.log(`${sig}: finishing open requests, then stopping`);
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 8_000).unref();
  };
  process.once('SIGTERM', () => stop('SIGTERM'));
  process.once('SIGINT', () => stop('SIGINT'));
  server.listen(config.port, config.bindHost, () => console.log(`ComboTrader ${web ? 'website' : 'website and jobs'} listening on ${config.baseUrl} (port ${config.port})${config.paystackDemo ? ' — Paystack DEMO mode' : ''}`));
  watchStalls();
  if (!web && config.runScheduler) startScheduler();
  // Restart automatically if the site is ever stuck: 90 seconds for the website alone, 10 minutes when it also runs jobs.
  startStallGuard(web ? 90_000 : 10 * 60_000, web ? 'website' : 'website and jobs');
  if (web) watchWorker();
  return server;
}

/** Website side: if the background worker stops, warn super admins by email (sent directly, since the worker sends
 * the outbox) at most every 3 hours. */
function watchWorker() {
  let lastAlert = 0;
  setInterval(() => {
    const st = workerState();
    if (st === 'ok' || Date.now() - lastAlert < 3 * 3600e3) return;
    lastAlert = Date.now();
    for (const a of q.all<any>("SELECT email FROM users WHERE role='admin' AND status='active' AND admin_roles LIKE '%super%'"))
      sendEmail(a.email, 'ComboTrader: background worker is not running', emailShell('Background worker stopped', `<p>The website is up, but the background worker (emails, payment checks, agents, Adaeze) has ${st === 'stalled' ? 'stopped responding for over 10 minutes' : 'not started'}. On the server: <code>systemctl status combotrader-worker</code> and <code>journalctl -u combotrader-worker -n 50</code>.</p>`)).catch(() => undefined);
  }, 5 * 60e3).unref();
}

if (!process.env.NO_AUTOSTART) start();
