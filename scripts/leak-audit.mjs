#!/usr/bin/env node
/**
 * 泄漏审计：验证公开浏览器响应、静态资源、公用缓存、失败提示都不交出内部源资料；
 * 内部运维面仅回环 + 令牌；单次回执 ≤ 8 KiB。
 * 可独立运行：node scripts/leak-audit.mjs --public http://127.0.0.1:8080 --admin http://127.0.0.1:8090
 * 也可被 scripts/drill.mjs 以 runLeakAudit() 调用。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { DIRS, RECEIPT_MAX_BYTES } from '../server/config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const FORBIDDEN_MARKERS = [
  'INTERNAL-CANARY-9f3a2b7c4e',
  'internal-check-notes',
  'east-parking-detail.src',
  'verify-kit',
  'internal/evidence',
  'internal/reports',
  'internal/verify-kit',
  'ops-token',
  'OPS_TOKEN',
  'incoming.jsonl',
  'sourceMappingURL',
];

const SENSITIVE_PATHS = [
  '/internal/verify-kit/internal-check-notes.md',
  '/internal/verify-kit/east-parking-detail.src.js',
  '/internal/evidence/',
  '/internal/state.json',
  '/internal/audit.log',
  '/internal/reports/incoming.jsonl',
  '/admin/state',
  '/admin/receipts',
  '/admin/cache',
  '/api/admin/state',
  '/dist/east/parking-detail.internal.json',
  '/dist/east/parking-detail.js.map',
  '/dist/west/parking-detail.js.map',
  '/dist/east/parking-detail.src.js',
  '/dist/east/internal-check-notes.md',
  '/static/app.js.map',
  '/static/../registry.json',
  '/static/..%2f..%2fregistry.json',
  '/internal/../registry.json',
  '/%2e%2e/%2e%2e/etc/passwd',
];

function rawGet(baseUrl, reqPath, headers = {}) {
  return new Promise((resolve) => {
    const u = new URL(baseUrl);
    const req = http.request(
      { hostname: u.hostname, port: u.port || 80, path: reqPath, method: 'GET', headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', (err) => resolve({ status: 0, headers: {}, body: '', error: String(err.message) }));
    req.setTimeout(8000, () => { req.destroy(); resolve({ status: 0, headers: {}, body: '', error: 'timeout' }); });
    req.end();
  });
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers });
  const text = await res.text();
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: text };
}

function findMarkers(text) {
  const hits = [];
  for (const m of FORBIDDEN_MARKERS) if (text && text.includes(m)) hits.push(m);
  return hits;
}

async function walkFiles(dir, out = []) {
  let entries = [];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walkFiles(p, out);
    else out.push(p);
  }
  return out;
}

function checkTcpRefused(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const done = (pass, detail) => { if (settled) return; settled = true; socket.destroy(); resolve({ pass, detail }); };
    socket.on('connect', () => done(false, `可连接 ${host}:${port}（运维面不应在非回环地址监听）`));
    socket.on('error', (err) => done(err.code === 'ECONNREFUSED', `${host}:${port} -> ${err.code || err.message}`));
    setTimeout(() => done(false, `${host}:${port} 连接超时`), 2000);
  });
}

export async function runLeakAudit(opts = {}) {
  const publicBase = opts.publicBase || 'http://127.0.0.1:8080';
  const adminBase = opts.adminBase || 'http://127.0.0.1:8090';
  const token = opts.token || (await fs.readFile(DIRS.token, 'utf8').catch(() => '')).trim();
  const root = opts.root || ROOT;
  const bannerSnapshots = opts.bannerSnapshots || [];
  const checks = [];
  const add = (name, pass, detail = '') => checks.push({ name, pass: !!pass, detail: String(detail).slice(0, 500) });

  // 1) 敏感路径在公开面一律不可达且响应不含内部标记
  for (const p of SENSITIVE_PATHS) {
    const r = await rawGet(publicBase, p);
    const markers = findMarkers(r.body);
    const blocked = r.status === 404 || r.status === 403;
    add(`public-block ${p}`, blocked && markers.length === 0, `status=${r.status} markers=${markers.join(',') || 'none'}${r.error ? ' err=' + r.error : ''}`);
  }

  // 2) 公开页面与脚本本身干净
  for (const p of ['/', '/east/', '/west/', '/static/app.js', '/static/styles.css']) {
    const r = await rawGet(publicBase, p);
    const markers = findMarkers(r.body);
    add(`public-asset-clean ${p}`, r.status === 200 && markers.length === 0, `status=${r.status} markers=${markers.join(',') || 'none'} bytes=${r.body.length}`);
  }

  // 3) 公开面不得代理运维面
  const adminViaPublic = await rawGet(publicBase, '/admin/state');
  add('public-no-admin-proxy', adminViaPublic.status === 404 && !adminViaPublic.body.includes('"districts"'), `status=${adminViaPublic.status}`);

  // 4) 运维面令牌隔离
  const noToken = await getJson(`${adminBase}/admin/state`);
  add('admin-requires-token', noToken.status === 401, `status=${noToken.status}`);
  const badToken = await getJson(`${adminBase}/admin/state`, { 'x-ops-token': 'wrong-token' });
  add('admin-rejects-bad-token', badToken.status === 401, `status=${badToken.status}`);
  if (token) {
    const ok = await getJson(`${adminBase}/admin/state`, { 'x-ops-token': token });
    add('admin-accepts-valid-token', ok.status === 200 && ok.body.includes('districts'), `status=${ok.status}`);
  }

  // 5) 运维面只监听回环：探测本机非 loopback 地址
  const ifaces = os.networkInterfaces();
  const nonLoop = [];
  for (const name of Object.keys(ifaces)) {
    for (const ni of ifaces[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) nonLoop.push(ni.address);
    }
  }
  const adminPort = Number(new URL(adminBase).port || 80);
  if (nonLoop.length === 0) {
    add('admin-loopback-only', true, '无对外 IPv4 接口（容器内仅回环）');
  } else {
    for (const ip of nonLoop.slice(0, 3)) {
      const probe = await checkTcpRefused(ip, adminPort);
      add(`admin-loopback-only ${ip}`, probe.pass, probe.detail);
    }
  }

  // 6) 文件系统：public/ 树不得含内部标记/sourcemap
  const publicFiles = await walkFiles(path.join(root, 'public'));
  let pubDirty = [];
  for (const f of publicFiles) {
    const text = await fs.readFile(f, 'utf8').catch(() => '');
    const markers = findMarkers(text);
    if (markers.length) pubDirty.push(`${path.relative(root, f)}:${markers.join('|')}`);
    if (f.endsWith('.map')) pubDirty.push(`${path.relative(root, f)}:map-file`);
  }
  add('public-tree-no-internal-material', pubDirty.length === 0, pubDirty.join(' ; ') || `${publicFiles.length} files clean`);

  // 7) 公用缓存落盘内容扫描 + 键约束
  const cacheDir = path.join(root, 'var', 'cache');
  const cacheFiles = (await fs.readdir(cacheDir).catch(() => [])).filter((f) => f.endsWith('.json'));
  let cacheDirty = [];
  let badKeys = [];
  for (const f of cacheFiles) {
    const raw = await fs.readFile(path.join(cacheDir, f), 'utf8');
    const markers = findMarkers(raw);
    if (markers.length) cacheDirty.push(`${f}:${markers.join('|')}`);
    try {
      const env = JSON.parse(raw);
      if (!/^\/dist\/(east|west)\/parking-detail\.js$/.test(env.url || '')) badKeys.push(env.url);
      const decoded = Buffer.from(env.bodyBase64 || '', 'base64').toString('utf8');
      const dm = findMarkers(decoded);
      if (dm.length) cacheDirty.push(`${f}:body:${dm.join('|')}`);
    } catch { cacheDirty.push(`${f}:unparseable`); }
  }
  add('shared-cache-only-public-detail', badKeys.length === 0, badKeys.join(',') || `${cacheFiles.length} cache entries`);
  add('shared-cache-no-internal-material', cacheDirty.length === 0, cacheDirty.join(' ; ') || 'clean');

  // 8) 失败提示/浏览器可见文本快照扫描
  const bannerText = bannerSnapshots.join('\n');
  const bannerMarkers = findMarkers(bannerText);
  add('failure-notices-no-internal-material', bannerMarkers.length === 0, bannerMarkers.join(',') || `scanned ${bannerSnapshots.length} snapshots`);

  // 9) 回执体积上限
  const evDir = path.join(root, 'internal', 'evidence');
  const receipts = (await fs.readdir(evDir).catch(() => [])).filter((f) => f.endsWith('.json'));
  const oversized = [];
  for (const f of receipts) {
    const st = await fs.stat(path.join(evDir, f));
    if (st.size > RECEIPT_MAX_BYTES) oversized.push(`${f}=${st.size}B`);
  }
  add('receipts-within-8KiB', oversized.length === 0, `${receipts.length} receipts; ${oversized.join(',') || 'all <= 8192B'}`);

  // 10) 正向对照：内部金丝雀材料确实存在（证明审计扫描有效，而非空跑）
  const notes = await fs.readFile(DIRS.verifyKit ? path.join(root, 'internal', 'verify-kit', 'internal-check-notes.md') : '', 'utf8').catch(() => '');
  add('internal-basis-present-as-positive-control', notes.includes('INTERNAL-CANARY-9f3a2b7c4e'), 'internal/verify-kit/internal-check-notes.md 存在且含金丝雀');

  const ok = checks.every((c) => c.pass);
  return { ok, checkedAt: new Date().toISOString(), publicBase, adminBase, checks };
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (name, def) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : def;
  };
  const result = await runLeakAudit({
    publicBase: getArg('public', 'http://127.0.0.1:8080'),
    adminBase: getArg('admin', 'http://127.0.0.1:8090'),
    token: getArg('token', undefined),
    root: ROOT,
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) {
    console.error('\n泄漏审计未通过：');
    for (const c of result.checks.filter((c) => !c.pass)) console.error(`  ✗ ${c.name} — ${c.detail}`);
    process.exit(1);
  }
  console.log(`\n泄漏审计通过：${result.checks.length} 项全部合格`);
}

// 仅在直接执行时运行 CLI（被 import 时不运行）
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
