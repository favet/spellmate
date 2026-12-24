import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './db.js';
import { checkRateLimit, getClientIp } from './http.js';
import { authRoutes } from './routes/auth.js';
import { sessionRoutes } from './routes/session.js';
import { statsRoutes } from './routes/stats.js';
import { listsRoutes } from './routes/lists.js';
import { audioRoutes } from './routes/audio.js';

const PORT = Number(process.env.PORT || 8045);
const HOST = process.env.HOST || '127.0.0.1';

const app = new Hono();

// Security & anti-sniff headers + baseline IP rate limiting
app.use('/api/*', async (c, next) => {
  const ip = getClientIp(c);
  if (!checkRateLimit('api', ip, 180, 60_000)) {
    return c.json({ error: 'Too many requests' }, 429);
  }
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  await next();
});

// Health check
app.get('/api/health', (c) => {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT w.id) AS words,
              COUNT(DISTINCT a.id) AS clips
       FROM words w
       LEFT JOIN audio_assets a ON a.word_id = w.id AND a.status = 'active'
       WHERE w.status = 'active'`,
    )
    .get() as { words: number; clips: number };
  return c.json({ ok: true, ...row });
});

// Mount feature routers
app.route('/', authRoutes);
app.route('/', sessionRoutes);
app.route('/', statsRoutes);
app.route('/', listsRoutes);
app.route('/', audioRoutes);

// Serve built React SPA in production (cache index.html once in memory)
const distDir = path.resolve(process.cwd(), 'dist');
const indexHtmlPath = path.join(distDir, 'index.html');
if (fs.existsSync(indexHtmlPath)) {
  const cachedIndexHtml = fs.readFileSync(indexHtmlPath, 'utf-8');
  app.use('/*', serveStatic({ root: './dist' }));
  app.get('*', (c) => c.html(cachedIndexHtml));
}

// Initialize DB at startup
getDb();

const server = serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
  console.log(`spellmate listening on http://${info.address}:${info.port}`);
});

// Graceful shutdown: close HTTP server & flush SQLite WAL cleanly
function shutdown(signal: string): void {
  console.log(`received ${signal}, shutting down cleanly...`);
  server.close(() => {
    try {
      const db = getDb();
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      db.close();
    } catch {
      // ignore if already closed
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
