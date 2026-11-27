/**
 * Lightweight local development server for SCAN PRO.
 * Serves static frontend assets and executes Vercel /api/*.js handlers locally.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';
import { pathToFileURL } from 'node:url';

if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}

const ROOT = process.cwd();
const PORT = Number(process.env.PORT) || 3000;

// Load .env and .env.local if present
for (const envFile of ['.env', '.env.local']) {
  const envPath = path.join(ROOT, envFile);
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    }
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = decodeURIComponent(urlObj.pathname);

  // Route /api/* to Vercel handler modules
  if (pathname.startsWith('/api/')) {
    const fnName = pathname.replace(/^\/api\//, '').replace(/[^a-z0-9_-]/gi, '');
    const fnPath = path.join(ROOT, 'api', `${fnName}.js`);
    if (!fs.existsSync(fnPath)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'NOT_FOUND', message: 'API route not found' }));
      return;
    }
    try {
      req.query = Object.fromEntries(urlObj.searchParams.entries());
      const mod = await import(pathToFileURL(fnPath).href);
      await mod.default(req, res);
    } catch (err) {
      console.error('[DEV API ERROR]', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'INTERNAL_ERROR', message: err.message }));
      }
    }
    return;
  }

  // Static files
  let relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let fullPath = path.resolve(ROOT, relPath);
  if (!fullPath.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()) {
    fullPath = path.join(fullPath, 'index.html');
  }

  if (!fs.existsSync(fullPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(fullPath).toLowerCase();
  const cacheControl =
    ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.svg' || ext === '.ico'
      ? 'public, max-age=86400'
      : ext === '.css' || ext === '.js'
        ? 'public, max-age=300'
        : 'no-cache';

  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': cacheControl
  });
  fs.createReadStream(fullPath).pipe(res);
});

server.listen(PORT, () => {
  console.log(`SCAN PRO local server running at http://localhost:${PORT}`);
});
