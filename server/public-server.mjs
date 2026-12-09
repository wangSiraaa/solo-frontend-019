import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DIRS, DISTRICTS } from './config.mjs';
import { sha256, extractDeliveryId, nowIso } from './util.mjs';
import { districtFromDetailUrl } from './cache.mjs';

const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, ...extraHeaders });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, { 'content-type': contentType, 'content-length': body.length, ...extraHeaders });
  res.end(body);
}

const NOT_FOUND_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>404</title></head>
<body style="font-family:sans-serif;padding:2rem"><h1>404</h1><p>资源不存在或未公开。</p></body></html>`;

export function startPublicServer({ port, host, registry, cache, state }) {
  let entryTemplate = null;
  const entryCache = new Map();

  async function renderEntry(district) {
    if (!entryTemplate) entryTemplate = await fs.readFile(DIRS.entryTemplate, 'utf8');
    if (entryCache.has(district)) return entryCache.get(district);
    const cfg = {
      district,
      districtName: DISTRICTS[district].name,
      entryPath: DISTRICTS[district].entryPath,
      otherEntryPath: DISTRICTS[district].entryPath === '/east/' ? '/west/' : '/east/',
      otherDistrictName: district === 'east' ? '西区' : '东区',
      lotsUrl: DISTRICTS[district].lotsApi,
      statusUrl: '/api/public/status',
      detail: {
        url: DISTRICTS[district].detailUrl,
        fileName: DISTRICTS[district].resourceName,
        deliveryId: registry.districts[district].deliveryId,
        sha256: registry.districts[district].sha256,
      },
    };
    // 防止 </script> 注入；配置内容均为受控常量
    const json = JSON.stringify(cfg).replaceAll('<', '\\u003c');
    const html = entryTemplate
      .replaceAll('__BOOT_CONFIG__', json)
      .replaceAll('__DISTRICT_KEY__', district)
      .replaceAll('__DISTRICT_NAME__', DISTRICTS[district].name)
      .replaceAll('__DETAIL_URL__', DISTRICTS[district].detailUrl);
    entryCache.set(district, html);
    return html;
  }

  async function serveStatic(req, res, pathname) {
    const rel = pathname.startsWith('/static/') ? pathname.slice('/static/'.length) : '';
    const filePath = path.normalize(path.join(DIRS.static, rel));
    if (!filePath.startsWith(DIRS.static + path.sep) && filePath !== DIRS.static) {
      sendText(res, 403, 'forbidden');
      return;
    }
    let body;
    try {
      body = await fs.readFile(filePath);
    } catch {
      sendText(res, 404, NOT_FOUND_HTML, 'text/html; charset=utf-8');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      'content-type': MIME[ext] || 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'cache-control': ext === '.js' || ext === '.css' ? 'public, max-age=300' : 'no-store',
    };
    res.writeHead(200, { ...headers, 'content-length': body.length });
    res.end(body);
  }

  async function serveDetail(req, res, pathname, district) {
    const dcfg = DISTRICTS[district];
    const cached = await cache.get(pathname);
    if (cached) {
      const headers = { ...cached.headers };
      headers['x-cache'] = 'HIT';
      const body = Buffer.from(cached.bodyBase64, 'base64');
      res.writeHead(cached.status || 200, { ...headers, 'content-length': body.length });
      res.end(body);
      return;
    }

    let body;
    try {
      body = await fs.readFile(dcfg.activeArtifact);
    } catch {
      sendJson(res, 500, { error: 'delivery_unavailable' });
      return;
    }
    const text = body.toString('utf8');
    const actualSha = sha256(body);
    const registered = registry.districts[district];
    const deliveryId = extractDeliveryId(text) || 'unknown';
    const headers = {
      'content-type': MIME['.js'],
      'cache-control': 'public, max-age=30',
      'x-content-type-options': 'nosniff',
      'x-district': district,
      'x-resource-name': dcfg.resourceName,
      'x-delivery-id': deliveryId,
      'x-content-sha256': actualSha,
      'x-registered-sha256': registered.sha256,
      'x-identity-match': actualSha === registered.sha256 ? 'true' : 'false',
      'x-cache': 'MISS',
    };
    await cache.put({
      url: pathname,
      district,
      status: 200,
      headers,
      bodyBase64: body.toString('base64'),
      cachedAt: nowIso(),
    });
    res.writeHead(200, { ...headers, 'content-length': body.length });
    res.end(body);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'method_not_allowed' });
        return;
      }

      if (pathname === '/healthz') {
        sendJson(res, 200, { ok: true, service: 'parking-public-distribution', time: nowIso() });
        return;
      }

      if (pathname === '/') {
        const html = await fs.readFile(DIRS.portal, 'utf8');
        sendText(res, 200, html, 'text/html; charset=utf-8', { 'cache-control': 'no-store' });
        return;
      }

      if (pathname === '/east' || pathname === '/west') {
        res.writeHead(302, { location: `${pathname}/` });
        res.end();
        return;
      }

      if (pathname === '/east/' || pathname === '/west/') {
        const district = pathname === '/east/' ? 'east' : 'west';
        const html = await renderEntry(district);
        sendText(res, 200, html, 'text/html; charset=utf-8', { 'cache-control': 'no-store', 'x-district': district });
        return;
      }

      if (pathname.startsWith('/static/')) {
        await serveStatic(req, res, pathname);
        return;
      }

      if (pathname === '/api/public/status') {
        sendJson(res, 200, state.publicStatus(), { 'cache-control': 'no-store' });
        return;
      }

      const lotsMatch = pathname.match(/^\/api\/public\/lots\/(east|west)$/);
      if (lotsMatch) {
        const district = lotsMatch[1];
        const data = await fs.readFile(DISTRICTS[district].lotsFile);
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-district': district,
          'content-length': data.length,
        });
        res.end(data);
        return;
      }

      const detailDistrict = districtFromDetailUrl(pathname);
      if (detailDistrict) {
        await serveDetail(req, res, pathname, detailDistrict);
        return;
      }

      // 其余一切路径（/internal、/admin、sourcemap、穿越尝试等）一律 404，不回显内部信息
      if (pathname.startsWith('/api/') || pathname.startsWith('/admin') || pathname.startsWith('/internal')) {
        sendJson(res, 404, { error: 'not_found' });
      } else {
        sendText(res, 404, NOT_FOUND_HTML, 'text/html; charset=utf-8');
      }
    } catch (err) {
      // 不把内部错误细节抛给公开响应
      console.error('[public] request error:', err?.message || err);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
      else res.end();
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      console.log(`[public] 公开分发服务 listening on http://${addr.address}:${addr.port}`);
      resolve(server);
    });
  });
}
