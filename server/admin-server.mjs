import http from 'node:http';
import fs from 'node:fs/promises';
import { DIRS, DISTRICTS, ADMIN_HOST, ADMIN_PORT, publicBaseUrl } from './config.mjs';
import { sha256, extractDeliveryId, nowIso, timingSafeEqualStr } from './util.mjs';
import { compactObservation } from './state.mjs';

const MAX_BODY = 64 * 1024;

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj, null, 2), 'utf8');
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length });
  res.end(body);
}

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { code: 'BODY_TOO_LARGE' });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function startAdminServer({ port = ADMIN_PORT, token, registry, cache, state, publicPort }) {
  async function verifyDistrict(district, browserObservation) {
    const dcfg = DISTRICTS[district];
    const reg = registry.districts[district];
    const url = `${publicBaseUrl(publicPort)}${dcfg.detailUrl}`;
    const started = Date.now();
    const resp = await fetch(url, { headers: { 'cache-control': 'no-cache' } });
    const body = Buffer.from(await resp.arrayBuffer());
    const text = body.toString('utf8');
    const actualSha = sha256(body);
    const deliveryId = extractDeliveryId(text) || 'unknown';
    const h = Object.fromEntries(resp.headers.entries());
    const match = actualSha === reg.sha256 && deliveryId === reg.deliveryId;
    const saved = await state.writeReceipt({
      kind: 'verification',
      district,
      url,
      resourceName: dcfg.resourceName,
      probe: 'distribution-http-probe',
      probeMs: Date.now() - started,
      httpStatus: resp.status,
      deliveredDeliveryId: deliveryId,
      headers: {
        'x-delivery-id': h['x-delivery-id'] ?? null,
        'x-content-sha256': h['x-content-sha256'] ?? null,
        'x-registered-sha256': h['x-registered-sha256'] ?? null,
        'x-identity-match': h['x-identity-match'] ?? null,
        'x-cache': h['x-cache'] ?? null,
      },
      bodySha256: actualSha,
      registeredSha256: reg.sha256,
      match,
      verdict: match ? 'MATCH' : 'MISMATCH',
      browserObservation: browserObservation ? compactObservation(browserObservation) : null,
      basis: '以 registry.json 投放登记 SHA-256 + deliveryId 为准；browserObservation 为真实 Chrome 响应摘录',
    });
    await state.audit('verify.completed', {
      district,
      verdict: saved.receipt.verdict,
      receiptId: saved.receipt.receiptId,
      xCache: h['x-cache'] ?? null,
      bytes: saved.bytes,
    });
    return saved;
  }

  async function applyFault(district, kind) {
    const dcfg = DISTRICTS[district];
    if (!dcfg) throw Object.assign(new Error('unknown district'), { code: 'BAD_DISTRICT' });
    if (kind === 'wrong-package') {
      await fs.copyFile(dcfg.wrongArtifact, dcfg.activeArtifact);
      const purged = await cache.purgeDistrict(district);
      await state.audit('fault.inject', { district, kind, active: 'releases/' + district + '/active/parking-detail.js <- wrong', purgedCache: purged });
      return { ok: true, district, kind, purgedCache: purged };
    }
    if (kind === 'restore') {
      await fs.copyFile(dcfg.registeredArtifact, dcfg.activeArtifact);
      const purged = await cache.purgeDistrict(district);
      await state.audit('fault.restore', { district, kind, active: 'registered', purgedCache: purged });
      return { ok: true, district, kind, purgedCache: purged };
    }
    if (kind === 'cache-poison') {
      const body = await fs.readFile(dcfg.wrongArtifact);
      const wrongSha = sha256(body);
      const reg = registry.districts[district];
      const urlPath = dcfg.detailUrl;
      const headers = {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'public, max-age=30',
        'x-district': district,
        'x-resource-name': dcfg.resourceName,
        'x-delivery-id': extractDeliveryId(body.toString('utf8')) || 'unknown',
        'x-content-sha256': wrongSha,
        'x-registered-sha256': reg.sha256,
        'x-identity-match': 'false',
        'x-cache': 'MISS',
      };
      await cache.put({ url: urlPath, district, status: 200, headers, bodyBase64: body.toString('base64'), cachedAt: nowIso() });
      await state.audit('fault.cache-poison', { district, url: urlPath, wrongSha });
      return { ok: true, district, kind, poisonedKey: cache.keyFor(urlPath) };
    }
    throw Object.assign(new Error(`unknown fault kind: ${kind}`), { code: 'BAD_FAULT_KIND' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${ADMIN_HOST}:${port}`);
    const pathname = url.pathname;
    try {
      if (pathname === '/admin/health') {
        sendJson(res, 200, { ok: true, service: 'parking-ops-admin', time: nowIso() });
        return;
      }

      const provided = req.headers['x-ops-token'] || url.searchParams.get('token') || '';
      if (!timingSafeEqualStr(provided, token)) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }

      if (req.method === 'GET' && pathname === '/admin/state') {
        sendJson(res, 200, state.fullState());
        return;
      }
      if (req.method === 'GET' && pathname === '/admin/receipts') {
        sendJson(res, 200, { receipts: await state.listReceipts() });
        return;
      }
      let m = pathname.match(/^\/admin\/receipt\/(R-[A-Za-z0-9_-]+)$/);
      if (req.method === 'GET' && m) {
        const r = await state.getReceipt(m[1]);
        if (!r) sendJson(res, 404, { error: 'receipt_not_found' });
        else sendJson(res, 200, r);
        return;
      }
      if (req.method === 'GET' && pathname === '/admin/audit') {
        const tail = Number(url.searchParams.get('tail') || 100);
        sendJson(res, 200, { audit: await state.readAudit(tail) });
        return;
      }
      if (req.method === 'GET' && pathname === '/admin/cache') {
        sendJson(res, 200, { cache: cache.list() });
        return;
      }

      if (req.method === 'POST' && pathname === '/admin/verify') {
        const body = await readJsonBody(req);
        if (!DISTRICTS[body.district]) return sendJson(res, 400, { error: 'bad_district' });
        const saved = await verifyDistrict(body.district, body.browserObservation || null);
        sendJson(res, 200, { ok: true, ...saved.receipt, bytes: saved.bytes });
        return;
      }

      if (req.method === 'POST' && pathname === '/admin/restrict') {
        const body = await readJsonBody(req);
        const out = await state.restrictDistrict(body.district, body.receiptId);
        sendJson(res, 200, { ok: true, ...out });
        return;
      }

      if (req.method === 'POST' && pathname === '/admin/recover') {
        const body = await readJsonBody(req);
        const out = await state.recoverDistrict(body.district, body.receiptId, body.browserObservation || null);
        sendJson(res, 200, { ok: true, ...out });
        return;
      }

      if (req.method === 'POST' && pathname === '/admin/fault') {
        const body = await readJsonBody(req);
        const out = await applyFault(body.district, body.kind);
        sendJson(res, 200, out);
        return;
      }

      if (req.method === 'POST' && pathname === '/admin/reports') {
        const body = await readJsonBody(req);
        const record = await state.intakeReport(body);
        sendJson(res, 200, { ok: true, report: record });
        return;
      }

      sendJson(res, 404, { error: 'not_found' });
    } catch (err) {
      const status =
        err.code === 'RECEIPT_NOT_FOUND' ? 404 :
        err.code === 'NO_VERIFIABLE_BASIS' || err.code === 'DISTRICT_MISMATCH' || err.code === 'BAD_DISTRICT' || err.code === 'BAD_FAULT_KIND' || err.code === 'BODY_TOO_LARGE' ? 409 :
        err.code === 'RECEIPT_TOO_LARGE' ? 500 : 500;
      console.error('[admin] error:', err?.code || '', err?.message || err);
      if (!res.headersSent) sendJson(res, status, { error: err.code || 'internal_error', message: err.message || 'internal error' });
      else res.end();
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, ADMIN_HOST, () => {
      const addr = server.address();
      console.log(`[admin] 内部运维面 listening on http://${addr.address}:${addr.port} (loopback only, token required)`);
      resolve(server);
    });
  });
}
