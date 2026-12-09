#!/usr/bin/env node
/**
 * 运维 CLI：经回环内部运维面操作双片区处置。
 * 用法：
 *   node scripts/ops.mjs state
 *   node scripts/ops.mjs verify <east|west> [--browser-obs <json-file>]
 *   node scripts/ops.mjs restrict <district> --receipt <R-...>
 *   node scripts/ops.mjs recover  <district> --receipt <R-...>
 *   node scripts/ops.mjs fault <district> [wrong-package|cache-poison|restore]
 *   node scripts/ops.mjs report --text "..." [--claimed east,west] [--receipt R-...]
 *   node scripts/ops.mjs receipt <R-...>
 *   node scripts/ops.mjs receipts
 *   node scripts/ops.mjs cache
 *   node scripts/ops.mjs audit [--tail 50]
 *   node scripts/ops.mjs health
 * 令牌：环境变量 OPS_TOKEN，或 var/ops-token（npm start 首次启动生成）。
 * 说明：本 CLI 只操作内部运维面（默认 127.0.0.1:8090）；公开面在 8080，不提供任何内部材料。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.OPS_ADMIN_URL || 'http://127.0.0.1:8090';

async function token() {
  if (process.env.OPS_TOKEN) return process.env.OPS_TOKEN;
  try { return (await fs.readFile(path.join(ROOT, 'var', 'ops-token'), 'utf8')).trim(); }
  catch { throw new Error('找不到运维令牌：请先 npm start 生成 var/ops-token，或设置 OPS_TOKEN'); }
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = { _: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = rest[i + 1];
      if (next === undefined || next.startsWith('--')) { opts[key] = true; }
      else { opts[key] = next; i++; }
    } else opts._.push(a);
  }
  return { cmd, opts };
}

async function call(method, route, body) {
  const t = await token();
  const res = await fetch(`${BASE}${route}`, {
    method,
    headers: { 'x-ops-token': t, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} ${typeof json === 'string' ? json : JSON.stringify(json)}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

function out(obj) {
  console.log(typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2));
}

const { cmd, opts } = parseArgs(process.argv.slice(2));

try {
  switch (cmd) {
    case 'state':
      out(await call('GET', '/admin/state'));
      break;
    case 'receipt':
      out(await call('GET', `/admin/receipt/${opts._[0]}`));
      break;
    case 'receipts':
      out(await call('GET', '/admin/receipts'));
      break;
    case 'cache':
      out(await call('GET', '/admin/cache'));
      break;
    case 'audit':
      out(await call('GET', `/admin/audit?tail=${opts.tail || 100}`));
      break;
    case 'verify': {
      const district = opts._[0];
      let browserObservation = null;
      if (opts['browser-obs']) browserObservation = JSON.parse(await fs.readFile(opts['browser-obs'], 'utf8'));
      out(await call('POST', '/admin/verify', { district, browserObservation }));
      break;
    }
    case 'restrict':
      out(await call('POST', '/admin/restrict', { district: opts._[0], receiptId: opts.receipt }));
      break;
    case 'recover':
      out(await call('POST', '/admin/recover', { district: opts._[0], receiptId: opts.receipt }));
      break;
    case 'fault':
      out(await call('POST', '/admin/fault', { district: opts._[0], kind: opts._[1] || 'wrong-package' }));
      break;
    case 'report': {
      const evidence = opts.receipt ? { receiptId: opts.receipt } : null;
      const claimed = opts.claimed ? String(opts.claimed).split(',').map((s) => s.trim()).filter(Boolean) : [];
      out(await call('POST', '/admin/reports', { source: 'ops-cli', text: opts.text || '', claimedDistricts: claimed, evidence }));
      break;
    }
    case 'health':
      out(await fetch(`${BASE}/admin/health`).then((r) => r.json()));
      break;
    default:
      console.log('用法: ops.mjs [state|verify|restrict|recover|fault|report|receipt|receipts|cache|audit|health]');
      process.exit(2);
  }
} catch (err) {
  console.error(`[ops] ${err.message}`);
  process.exit(1);
}
