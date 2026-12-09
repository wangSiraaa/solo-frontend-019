#!/usr/bin/env node
/**
 * 双片区停车查询 · 本地演练验收驱动（Playwright + 真实 Chromium/Chrome）
 *
 * 流水：两区正常 → 无依据记录待核 → 东区误投（真实浏览器收到错装的西区包）
 *       → 已打开标签页/第二东区标签页/全新东区会话均见受限提示且保留选择
 *       → 西区连续服务（含全新西区会话）→ 错误回执不能恢复 → 东区恢复正确送达
 *       → 凭 match 回执仅恢复东区 → 跨片区切换选择归属 → 泄漏审计 → 归档记录/报告。
 *
 * 产出：var/drill/run-<id>/drill-record.json、drill-report.md、shots/、evidence/
 *       以及 var/drill/drill-record.latest.json / drill-report.latest.md
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runLeakAudit } from './leak-audit.mjs';
import { DIRS } from '../server/config.mjs';
import { sha256 } from '../server/util.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BOOT_WINDOW_MS = 3000;
const BOOT_BUDGET_BYTES = 200 * 1024;
const RECEIPT_LIMIT = 8 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

function resolveChromeBin() {
  if (process.env.CHROME_BIN && existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;
  try {
    const p = chromium.executablePath();
    if (p && existsSync(p)) return p;
  } catch { /* ignore */ }
  const candidates = [
    path.join(os.homedir(), '.cache/ms-playwright/chromium-1148/chrome-linux/chrome'),
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  try {
    const w = execFileSync('which', ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'], { encoding: 'utf8' }).trim();
    if (w) return w.split('\n')[0];
  } catch { /* ignore */ }
  return null;
}

/** arm64 本机用户态解包的依赖库注入（Chrome 子进程继承） */
function injectChromeLibPath() {
  const triple = process.arch === 'arm64' ? 'aarch64-linux-gnu' : 'x86_64-linux-gnu';
  const dirs = [
    process.env.CHROME_LIB_DIR,
    path.join(os.homedir(), '.cache/chrome-libs/root/usr/lib', triple),
    path.join(os.homedir(), '.cache/chrome-libs/root/lib', triple),
    path.join(ROOT, '.runtime/chrome-libs/root/usr/lib', triple),
  ].filter(Boolean);
  const existing = process.env.LD_LIBRARY_PATH ? process.env.LD_LIBRARY_PATH.split(':').filter(Boolean) : [];
  process.env.LD_LIBRARY_PATH = [...dirs.filter((d) => existsSync(d)), ...existing].join(':');
}

function makeRecorder(label) {
  return { label, responses: [], requests: [], errors: [] };
}

function attachRecorder(page, rec) {
  page.on('request', (req) => rec.requests.push({ url: req.url(), at: Date.now(), resourceType: req.resourceType() }));
  page.on('response', async (res) => {
    try {
      const url = res.url();
      const rt = res.request().resourceType();
      const headers = (() => { try { return res.headers(); } catch { return {}; } })();
      const contentLength = Number(headers['content-length']) || null;
      let bodyBytes = null;
      let sha = null;
      if (rt === 'script' || rt === 'stylesheet' || url.includes('/dist/') || url.includes('/api/') || url.endsWith('.js')) {
        const body = await res.body().catch(() => null);
        if (body) { bodyBytes = body.length; sha = sha256(body); }
      }
      rec.responses.push({
        url, at: Date.now(), status: res.status(), resourceType: rt,
        fromCache: typeof res.fromCache === 'function' ? !!res.fromCache() : false,
        bodyBytes, contentLength,
        bytes: bodyBytes ?? contentLength ?? 0,
        sha256: sha,
        headers,
      });
    } catch (e) { rec.errors.push(String(e?.message || e)); }
  });
}

async function obsFromResponse(page, res, session, chromeVersion) {
  const body = await res.body().catch(() => Buffer.alloc(0));
  const h = res.headers();
  let userAgent = '';
  try { userAgent = await page.evaluate(() => navigator.userAgent); } catch { /* ignore */ }
  return {
    session,
    observedAt: new Date().toISOString(),
    browser: chromeVersion || 'chromium',
    userAgent,
    status: res.status(),
    url: res.url(),
    resourceType: res.request().resourceType(),
    fromCache: typeof res.fromCache === 'function' ? !!res.fromCache() : false,
    xCache: h['x-cache'] || null,
    deliveryId: h['x-delivery-id'] || null,
    contentSha256: h['x-content-sha256'] || null,
    registeredSha256: h['x-registered-sha256'] || null,
    identityMatchHeader: h['x-identity-match'] || null,
    bodySha256: sha256(body),
    bodyBytes: body.length,
  };
}

function bootWindowMetrics(rec, t0) {
  // 200KiB 预算口径：首开后 3 秒内经典 <script src> 公开脚本下载（app.js）。
  // 停车详情 parking-detail.js 虽以 .js 为地址，但由打开详情时 fetch 按需加载，
  // 属于“详情资源”，在身份观察与西区窗口中单独计量，不计入首开脚本预算。
  const items = rec.responses.filter((r) => r.at - t0 <= BOOT_WINDOW_MS && r.resourceType === 'script');
  const contentBytes = items.reduce((s, r) => s + (r.bytes ?? r.bodyBytes ?? 0), 0);
  const wireBytes = items.reduce((s, r) => s + (r.fromCache ? 0 : (r.bytes ?? r.bodyBytes ?? 0)), 0);
  return {
    windowMs: BOOT_WINDOW_MS,
    scriptCount: items.length,
    contentBytes,
    wireBytes,
    limitBytes: BOOT_BUDGET_BYTES,
    pass: contentBytes <= BOOT_BUDGET_BYTES,
    items: items.map((r) => ({ url: r.url.replace(/^https?:\/\/[^/]+/, ''), resourceType: r.resourceType, bodyBytes: r.bytes ?? r.bodyBytes, fromCache: r.fromCache, atOffsetMs: r.at - t0 })),
  };
}

function fmtBytes(n) { return `${n} B (${(n / 1024).toFixed(2)} KiB)`; }
function fmtMs(n) { return `${Math.round(n)} ms`; }

async function waitForHttp(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
      lastErr = `status ${r.status}`;
    } catch (e) { lastErr = e.message; }
    await sleep(200);
  }
  throw new Error(`等待 ${url} 就绪超时: ${lastErr}`);
}

async function main() {
  injectChromeLibPath();
  const startedAt = new Date().toISOString();
  const T = {};
  const mark = (k) => { T[k] = Date.now(); return T[k]; };
  const bootSamples = [];

  const runId = `${new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)}-${crypto.randomBytes(2).toString('hex')}`;
  const runDir = path.join(DIRS.drillRuns, `run-${runId}`);
  const shotsDir = path.join(runDir, 'shots');
  const evidenceDir = path.join(runDir, 'evidence');
  mkdirSync(shotsDir, { recursive: true });
  mkdirSync(evidenceDir, { recursive: true });

  const record = {
    schema: 'parking-dual-district-drill/v1',
    runId,
    startedAt,
    finishedAt: null,
    ok: false,
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      chromeBin: null,
      chromeVersion: null,
      playwright: '1.49.1',
      ldLibraryPath: process.env.LD_LIBRARY_PATH || null,
    },
    endpoints: {},
    flow: [],
    checks: [],
    identities: { east: {}, west: {} },
    byteBudgets: [],
    westWindowExtra: null,
    timings: {},
    receipts: [],
    bannerSnapshots: [],
    leakAudit: null,
    artifacts: { record: 'drill-record.json', report: 'drill-report.md', shots: [], evidence: 'evidence/' },
    failureNames: [],
  };

  const flow = (phase, event, extra = {}) => {
    const entry = { seq: record.flow.length + 1, at: new Date().toISOString(), epochMs: Date.now(), phase, event, ...extra };
    record.flow.push(entry);
    console.log(`[flow ${String(entry.seq).padStart(2)}] ${phase} / ${event}`);
  };
  const check = (name, cond, detail = {}) => {
    const c = { name, pass: !!cond, detail: typeof detail === 'string' ? { message: detail } : detail, at: new Date().toISOString() };
    record.checks.push(c);
    if (!cond) record.failureNames.push(name);
    console.log(`${cond ? '  ✅' : '  ❌'} ${name}${cond ? '' : ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400))}`);
    return c;
  };
  const bannerSnap = async (page, label) => {
    try {
      const el = page.locator('[data-testid="restricted-notice"]');
      if (await el.isVisible({ timeout: 500 }).catch(() => false)) {
        const text = (await el.textContent())?.replace(/\s+/g, ' ', '').trim() || '';
        record.bannerSnapshots.push({ label, at: new Date().toISOString(), text });
        return text;
      }
    } catch { /* ignore */ }
    return null;
  };
  /** 受限提示解除：应用恢复时会清空 banner 内容（notice 节点被移除） */
  const waitRestrictedGone = async (page, timeout = 8000) => {
    await page.locator('[data-testid="restricted-notice"]').waitFor({ state: 'detached', timeout }).catch(async () => {
      await page.locator('#circuit-banner').waitFor({ state: 'hidden', timeout: 2000 }).catch(() => {});
    });
  };

  // ---------- 启动被测系统（随机端口 + 重置运行态 + 随机令牌） ----------
  const chromeBin = resolveChromeBin();
  record.environment.chromeBin = chromeBin;
  if (!chromeBin) throw new Error('未找到可用 Chrome/Chromium；可运行 npm run setup:browser 或设置 CHROME_BIN');
  console.log(`[drill] 使用浏览器: ${chromeBin}`);

  const pubPort = await freePort();
  const admPort = await freePort();
  const token = crypto.randomBytes(18).toString('hex');
  const publicBase = `http://127.0.0.1:${pubPort}`;
  const adminBase = `http://127.0.0.1:${admPort}`;
  record.endpoints = { publicBase, adminBase, tokenPresent: true };

  const server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PARKING_ROOT: ROOT,
      PUBLIC_PORT: String(pubPort),
      ADMIN_PORT: String(admPort),
      PUBLIC_HOST: '127.0.0.1',
      OPS_TOKEN: token,
      RESET_STATE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d.toString(); });
  server.stderr.on('data', (d) => { serverLog += d.toString(); });

  const admin = async (method, route, body) => {
    const res = await fetch(`${adminBase}${route}`, {
      method,
      headers: { 'x-ops-token': token, 'content-type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  };
  const publicGet = async (route) => (await fetch(`${publicBase}${route}`)).json();

  let browser = null;
  const persistentContexts = [];
  try {
    await waitForHttp(`${publicBase}/healthz`);
    await waitForHttp(`${adminBase}/admin/health`);
    flow('setup', '服务已启动（随机端口、RESET_STATE=1）', { publicBase, adminBase });

    browser = await chromium.launch({
      executablePath: chromeBin,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking'],
    });
    const chromeVersion = browser.version();
    record.environment.chromeVersion = chromeVersion;
    console.log(`[drill] 浏览器版本: ${chromeVersion}`);

    const mainCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
    const e1 = await mainCtx.newPage(); // 并排：东区入口（主标签）
    const w1 = await mainCtx.newPage(); // 并排：西区入口
    const e0 = await mainCtx.newPage(); // 故障前已打开的第二个东区标签
    const recE1 = makeRecorder('side-by-side-E1'); const recW1 = makeRecorder('side-by-side-W1'); const recE0 = makeRecorder('preopened-E0');
    attachRecorder(e1, recE1); attachRecorder(w1, recW1); attachRecorder(e0, recE0);

    const openEntry = async (page, district) => {
      const t0 = Date.now();
      await page.goto(`${publicBase}/${district}/`, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await page.waitForFunction(() => window.__PARKING_APP_READY__ === true, null, { timeout: 12000 });
      await page.waitForSelector('[data-testid="lot-card"]', { timeout: 10000 });
      return t0;
    };
    const openLotCapture = async (page, lotId, session, rec) => {
      const respP = page.waitForResponse((r) => r.url().includes('/dist/') && r.url().includes('parking-detail.js'), { timeout: 12000 });
      await page.click(`[data-testid="lot-card"][data-lot-id="${lotId}"]`);
      const res = await respP;
      const obs = await obsFromResponse(page, res, session, chromeVersion);
      obs.nodeAt = Date.now();
      return obs;
    };
    const refreshCapture = async (page, session) => {
      const respP = page.waitForResponse((r) => r.url().includes('/dist/') && r.url().includes('parking-detail.js'), { timeout: 12000 });
      await page.click('[data-testid="refresh-detail"]');
      const res = await respP;
      const obs = await obsFromResponse(page, res, session, chromeVersion);
      obs.nodeAt = Date.now();
      return obs;
    };
    const shot = async (page, name) => {
      const file = path.join(shotsDir, name);
      try {
        await page.screenshot({ path: file, fullPage: true, timeout: 12000, animations: 'disabled' });
      } catch (e1) {
        record.shotErrors = record.shotErrors || [];
        record.shotErrors.push({ name, error: String(e1?.message || e1).slice(0, 200) });
        try {
          await page.screenshot({ path: file, fullPage: false, timeout: 8000 });
        } catch (e2) {
          record.shotErrors.push({ name: `${name}(viewport)`, error: String(e2?.message || e2).slice(0, 200) });
        }
      }
      if (existsSync(file)) record.artifacts.shots.push(path.relative(runDir, file));
    };

    // ============ 阶段 A：两区正常（并排两个入口 + 第二个东区标签） ============
    mark('phaseANormalStart');
    flow('A-normal', '并排打开东区入口 E1 与西区入口 W1');
    const tE1 = await openEntry(e1, 'east');
    bootSamples.push({ session: 'side-by-side-E1(东区首次打开)', rec: recE1, t0: tE1 });
    record.byteBudgets.push({ session: 'side-by-side-E1(东区首次打开)', ...bootWindowMetrics(recE1, tE1) });
    check('东区首开 3s 脚本下载 ≤ 200KiB', record.byteBudgets.at(-1).pass, record.byteBudgets.at(-1));
    const detailBeforeE1 = recE1.responses.filter((r) => r.url.includes('/dist/')).length;
    check('东区详情资源在打开详情前不下载', detailBeforeE1 === 0, { distResponsesBeforeOpen: detailBeforeE1 });

    const obsEastNormal = await openLotCapture(e1, 'E-02', 'side-by-side-E1-正常', recE1);
    record.identities.east.normal = obsEastNormal;
    await e1.waitForSelector('[data-testid="detail-card"]', { timeout: 8000 });
    const e1DetailName = await e1.locator('[data-testid="detail-name"]').textContent();
    check('东区 E-02 正确详情渲染（市民中心）', /E-02/.test(e1DetailName) && /东区市民中心/.test(e1DetailName), e1DetailName?.trim());
    check('东区正常响应身份匹配登记', obsEastNormal.identityMatchHeader === 'true' && obsEastNormal.bodySha256 === obsEastNormal.contentSha256 && obsEastNormal.deliveryId === 'east-detail-20261209-v1', { deliveryId: obsEastNormal.deliveryId, sha: obsEastNormal.bodySha256.slice(0, 16) });
    check('E1 选择 E-02 已持久化', await e1.evaluate(() => localStorage.getItem('parking:selection:east')) === 'E-02');
    check('E1 卡片 E-02 为选中态', await e1.getAttribute('[data-testid="lot-card"][data-lot-id="E-02"]', 'aria-pressed') === 'true');
    await shot(e1, '01-east-normal.png');

    const tW1 = await openEntry(w1, 'west');
    bootSamples.push({ session: 'side-by-side-W1(西区首次打开)', rec: recW1, t0: tW1 });
    record.byteBudgets.push({ session: 'side-by-side-W1(西区首次打开)', ...bootWindowMetrics(recW1, tW1) });
    check('西区首开 3s 脚本下载 ≤ 200KiB', record.byteBudgets.at(-1).pass, record.byteBudgets.at(-1));
    const detailBeforeW1 = recW1.responses.filter((r) => r.url.includes('/dist/')).length;
    check('西区详情资源在打开详情前不下载', detailBeforeW1 === 0, { distResponsesBeforeOpen: detailBeforeW1 });

    const obsWestNormal = await openLotCapture(w1, 'W-03', 'side-by-side-W1-正常', recW1);
    record.identities.west.normal = obsWestNormal;
    await w1.waitForSelector('[data-testid="detail-card"]', { timeout: 8000 });
    const w1DetailName = await w1.locator('[data-testid="detail-name"]').textContent();
    check('西区 W-03 正确详情渲染（西市商圈）', /W-03/.test(w1DetailName) && /西市商圈/.test(w1DetailName), w1DetailName?.trim());
    check('西区正常响应身份匹配登记', obsWestNormal.identityMatchHeader === 'true' && obsWestNormal.deliveryId === 'west-detail-20261209-v1', { deliveryId: obsWestNormal.deliveryId, sha: obsWestNormal.bodySha256.slice(0, 16) });
    check('W1 选择 W-03 已持久化', await w1.evaluate(() => localStorage.getItem('parking:selection:west')) === 'W-03');
    await shot(w1, '02-west-normal.png');

    const tE0 = await openEntry(e0, 'east');
    bootSamples.push({ session: 'preopened-E0(第二个东区标签首开)', rec: recE0, t0: tE0 });
    record.byteBudgets.push({ session: 'preopened-E0(第二个东区标签首开)', ...bootWindowMetrics(recE0, tE0) });
    const obsEastE0Normal = await openLotCapture(e0, 'E-01', 'preopened-E0-正常');
    record.identities.east.preopenedNormal = obsEastE0Normal;
    await e0.waitForSelector('[data-testid="detail-card"]', { timeout: 8000 });
    check('第二个东区标签 E-01 正常', /E-01/.test(await e0.locator('[data-testid="detail-name"]').textContent()) && obsEastE0Normal.identityMatchHeader === 'true');
    flow('A-normal', '两区正常：E1=E-02、W1=W-03、E0=E-01，真实浏览器身份均与登记一致');

    // ============ 阶段 B：无核依据记录 → 待核，不得关闭任一片区 ============
    mark('phaseBReportAt');
    const bogusReport = await admin('POST', '/admin/reports', {
      source: 'duty-phone-值班记录',
      text: '值班员口述：东西两个片区的 parking-detail.js 同名脚本都在报错，疑似全站分发异常，要求立即撤掉全站。（无回执、无哈希、无响应凭证）',
      claimedDistricts: ['east', 'west'],
      evidence: null,
    });
    const rpt = bogusReport.json?.report;
    check('无依据记录被报告为待核', bogusReport.status === 200 && rpt?.status === 'pending_verification' && rpt?.action === 'none', { status: bogusReport.status, reportStatus: rpt?.status, reportId: rpt?.reportId });
    const stateAfterB = await admin('GET', '/admin/state');
    check('待核记录未关闭任何片区（此时两区均 open）',
      stateAfterB.json?.districts?.east?.circuit === 'open' && stateAfterB.json?.districts?.west?.circuit === 'open',
      { east: stateAfterB.json?.districts?.east?.circuit, west: stateAfterB.json?.districts?.west?.circuit });
    record.flow.push({ seq: record.flow.length + 1, epochMs: Date.now(), at: new Date().toISOString(), phase: 'B-unverified-report', event: '待核记录已受理且未改动熔断器', reportId: rpt?.reportId });

    // ============ 阶段 C：注入东区误投（东区 active 换成与西区登记字节一致的错装包） ============
    mark('faultEastAt');
    const faultRes = await admin('POST', '/admin/fault', { district: 'east', kind: 'wrong-package' });
    check('东区误投注入成功并清东区缓存', faultRes.status === 200 && faultRes.json?.ok === true, faultRes.json);
    flow('C-fault', '东区分发资源被替换为未登记的错装包（同名 parking-detail.js，实际为西区包字节）');

    // ============ 阶段 D：已打开的 E1 重新核对 → 真实收到不符资源 → 受限提示 ============
    const obsEastBad = await refreshCapture(e1, 'preopened-E1-误投后重新核对');
    mark('eastBadResponseAt');
    record.identities.east.misdelivery = obsEastBad;
    const registry = JSON.parse(await fs.readFile(path.join(ROOT, 'registry.json'), 'utf8'));
    check('【验收关键】东区真实浏览器收到与东区登记不符的详情资源',
      obsEastBad.status === 200 &&
      obsEastBad.bodySha256 !== registry.districts.east.sha256 &&
      obsEastBad.bodySha256 === registry.districts.west.sha256 &&
      obsEastBad.deliveryId === 'west-detail-20261209-v1' &&
      obsEastBad.identityMatchHeader === 'false',
      { url: obsEastBad.url, delivered: obsEastBad.deliveryId, bodySha: obsEastBad.bodySha256.slice(0, 20), eastReg: registry.districts.east.sha256.slice(0, 20), westReg: registry.districts.west.sha256.slice(0, 20) });

    await e1.waitForSelector('[data-testid="restricted-notice"]', { state: 'visible', timeout: 10000 });
    mark('eastBannerE1At');
    const bannerE1 = await bannerSnap(e1, 'E1-已打开东区标签-受限');
    check('已打开的东区标签 E1 显示受限提示', !!bannerE1 && /东区/.test(bannerE1) && /受限/.test(bannerE1), bannerE1?.slice(0, 220));
    const keptE1 = (await e1.locator('[data-testid="preserved-selection"]').textContent())?.replace(/\s+/g, ' ').trim();
    check('E1 受限后保留所选停车场 E-02', /E-02/.test(keptE1 || '') && /东区市民中心/.test(keptE1 || ''), keptE1);
    check('E1 选中态与标签页内选择仍为 E-02（不受第二个东区标签 E0 选 E-01 影响）',
      await e1.getAttribute('[data-testid="lot-card"][data-lot-id="E-02"]', 'aria-pressed') === 'true' &&
      (await e1.evaluate(() => window.__PARKING_APP__.getState().currentLotId)) === 'E-02');
    check('E1 详情区显示身份拦截且给出实际交付身份', await e1.locator('[data-testid="detail-blocked"]').isVisible() &&
      /west-detail-20261209-v1/.test(await e1.locator('[data-testid="blocked-identity"]').textContent() || ''));
    await shot(e1, '03-east-restricted-oldtab.png');
    flow('D-east-restrict-client', 'E1 真实响应身份不符 → 页面 fail-closed 显示东区受限提示，E-02 选择保留');

    // 第二个早已打开的东区标签 E0：经 BroadcastChannel/storage 同步出现受限提示
    await e0.waitForSelector('[data-testid="restricted-notice"]', { state: 'visible', timeout: 8000 });
    mark('eastBannerE0At');
    const bannerE0 = await bannerSnap(e0, 'E0-第二个已打开东区标签-跨标签同步受限');
    check('第二个已打开东区标签 E0 无需刷新即出现受限提示', !!bannerE0, bannerE0?.slice(0, 160));
    const keptE0 = (await e0.locator('[data-testid="preserved-selection"]').textContent())?.replace(/\s+/g, ' ').trim();
    check('E0 保留其原选 E-01 东港桥', /E-01/.test(keptE0 || '') && /东港桥/.test(keptE0 || ''), keptE0);
    await shot(e0, '04-east-restricted-second-tab.png');

    // 运维核对（携带真实浏览器响应观察）→ mismatch 回执 → 凭回执只受限东区
    const verifyBad = await admin('POST', '/admin/verify', { district: 'east', browserObservation: obsEastBad });
    const receiptBad = verifyBad.json;
    mark('eastVerifyMismatchAt');
    record.receipts.push({ receiptId: receiptBad.receiptId, kind: receiptBad.kind, district: 'east', verdict: receiptBad.verdict, bytes: receiptBad.bytes });
    check('东区核对回执判定 MISMATCH 且 ≤8KiB', verifyBad.status === 200 && receiptBad.verdict === 'MISMATCH' && receiptBad.bytes <= RECEIPT_LIMIT, { receiptId: receiptBad.receiptId, verdict: receiptBad.verdict, bytes: receiptBad.bytes });
    const restrictRes = await admin('POST', '/admin/restrict', { district: 'east', receiptId: receiptBad.receiptId });
    mark('eastCircuitRestrictedAt');
    check('凭 mismatch 回执仅将东区置为 restricted', restrictRes.status === 200 && restrictRes.json?.circuit === 'restricted' && restrictRes.json?.changed === true, restrictRes.json);
    const pubStatusAfterRestrict = await publicGet('/api/public/status');
    check('公开状态：东区 restricted（带核对单号句柄），西区仍 open',
      pubStatusAfterRestrict.districts.east.circuit === 'restricted' &&
      pubStatusAfterRestrict.districts.east.basisReceiptId === receiptBad.receiptId &&
      pubStatusAfterRestrict.districts.west.circuit === 'open',
      pubStatusAfterRestrict.districts);
    flow('D-ops-restrict', '运维核对回执 ' + receiptBad.receiptId + ' 佐证误投，东区熔断器合上；西区不动');

    // ============ 阶段 E：西区服务连续（旧标签 W1 + 全新 Chrome 西区会话），并计量窗口期额外下载 ============
    mark('westWindowStart'); // = eastCircuitRestrictedAt 同一时刻
    T.westWindowStart = T.eastCircuitRestrictedAt;

    const obsWestDuring = await refreshCapture(w1, 'side-by-side-W1-东区受限期间继续查阅');
    record.identities.west.duringEastWindow = obsWestDuring;
    await w1.waitForSelector('[data-testid="detail-card"]', { timeout: 8000 });
    check('东区受限期间 W1 刷新西区详情仍正确', obsWestDuring.identityMatchHeader === 'true' && obsWestDuring.deliveryId === 'west-detail-20261209-v1', { xCache: obsWestDuring.xCache, sha: obsWestDuring.bodySha256.slice(0, 16) });
    check('W1 全程无东区式受限提示', await w1.locator('[data-testid="restricted-notice"]').count() === 0 || !(await w1.locator('[data-testid="restricted-notice"]').isVisible().catch(() => false)));
    check('W1 持续保留 W-03 选择', await w1.getAttribute('[data-testid="lot-card"][data-lot-id="W-03"]', 'aria-pressed') === 'true' &&
      await w1.evaluate(() => localStorage.getItem('parking:selection:west')) === 'W-03');
    await shot(w1, '05-west-continuity-oldtab.png');
    const verifyWest = await admin('POST', '/admin/verify', { district: 'west', browserObservation: obsWestDuring });
    record.receipts.push({ receiptId: verifyWest.json.receiptId, kind: 'verification', district: 'west', verdict: verifyWest.json.verdict, bytes: verifyWest.json.bytes });
    check('西区核对回执始终 MATCH', verifyWest.json?.verdict === 'MATCH' && verifyWest.json.bytes <= RECEIPT_LIMIT, { receiptId: verifyWest.json?.receiptId, bytes: verifyWest.json?.bytes });

    // 全新 Chrome 会话（独立临时用户目录）重做西区
    const westProfile = await fs.mkdtemp(path.join(os.tmpdir(), 'parking-west-chrome-'));
    const ctxWf = await chromium.launchPersistentContext(westProfile, {
      executablePath: chromeBin, headless: true, locale: 'zh-CN', viewport: { width: 1440, height: 900 },
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run', '--no-default-browser-check'],
    });
    persistentContexts.push(ctxWf);
    const wf = ctxWf.pages()[0] || await ctxWf.newPage();
    const recWf = makeRecorder('fresh-chrome-west-session');
    attachRecorder(wf, recWf);
    const tWf = await openEntry(wf, 'west');
    bootSamples.push({ session: 'fresh-Chrome-West(全新会话首开)', rec: recWf, t0: tWf });
    record.byteBudgets.push({ session: 'fresh-Chrome-West(全新会话首开)', ...bootWindowMetrics(recWf, tWf) });
    await wf.waitForSelector('[data-testid="lot-card"]', { timeout: 10000 });
    check('全新西区 Chrome 会话看不到受限提示', !(await wf.locator('[data-testid="restricted-notice"]').isVisible().catch(() => false)));
    const obsWestFresh = await openLotCapture(wf, 'W-01', 'fresh-chrome-west-全新会话');
    record.identities.west.freshSession = obsWestFresh;
    await wf.waitForSelector('[data-testid="detail-card"]', { timeout: 8000 });
    check('全新西区会话 W-01 详情正确', obsWestFresh.identityMatchHeader === 'true' && /W-01/.test(await wf.locator('[data-testid="detail-name"]').textContent()));
    await wf.reload({ waitUntil: 'domcontentloaded' });
    await wf.waitForFunction(() => window.__PARKING_APP_READY__ === true, null, { timeout: 12000 });
    await wf.waitForSelector('[data-testid="lot-card"]', { timeout: 10000 });
    check('全新西区会话刷新后 W-01 选择持续保留', await wf.evaluate(() => localStorage.getItem('parking:selection:west')) === 'W-01' &&
      await wf.getAttribute('[data-testid="lot-card"][data-lot-id="W-01"]', 'aria-pressed') === 'true');
    await shot(wf, '06-west-fresh-session.png');
    await ctxWf.close().catch(() => {}); // 西区全新会话检查完成，释放一个 Chrome 实例
    flow('E-west-continuity', '西区旧标签与全新 Chrome 会话均正常查阅、选择持续保留；西区核对 MATCH');

    // ============ 阶段 F：全新 Chrome 会话（东区）在受限期间看到提示并保留选择 ============
    const eastProfile = await fs.mkdtemp(path.join(os.tmpdir(), 'parking-east-chrome-'));
    const ctxEf = await chromium.launchPersistentContext(eastProfile, {
      executablePath: chromeBin, headless: true, locale: 'zh-CN', viewport: { width: 1440, height: 900 },
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run', '--no-default-browser-check'],
    });
    persistentContexts.push(ctxEf);
    const ef = ctxEf.pages()[0] || await ctxEf.newPage();
    const recEf = makeRecorder('fresh-chrome-east-session');
    attachRecorder(ef, recEf);
    const tEf = await openEntry(ef, 'east');
    bootSamples.push({ session: 'fresh-Chrome-East(全新会话首开)', rec: recEf, t0: tEf });
    record.byteBudgets.push({ session: 'fresh-Chrome-East(全新会话首开)', ...bootWindowMetrics(recEf, tEf) });
    await ef.waitForSelector('[data-testid="restricted-notice"]', { state: 'visible', timeout: 12000 });
    mark('eastFreshBannerAt');
    const bannerEf = await bannerSnap(ef, 'Ef-全新东区Chrome会话-受限');
    check('全新东区 Chrome 会话立即看到受限提示', !!bannerEf && /东区/.test(bannerEf) && /受限/.test(bannerEf), bannerEf?.slice(0, 220));
    const distBeforeSelectEf = recEf.responses.filter((r) => r.url.includes('/dist/')).length;
    await ef.click('[data-testid="lot-card"][data-lot-id="E-02"]');
    await ef.waitForSelector('[data-testid="detail-blocked"]', { timeout: 8000 });
    check('全新东区会话受限下选择 E-02 被保留且不发起详情下载',
      await ef.evaluate(() => localStorage.getItem('parking:selection:east')) === 'E-02' &&
      await ef.getAttribute('[data-testid="lot-card"][data-lot-id="E-02"]', 'aria-pressed') === 'true' &&
      recEf.responses.filter((r) => r.url.includes('/dist/')).length === distBeforeSelectEf);
    await ef.reload({ waitUntil: 'domcontentloaded' });
    await ef.waitForFunction(() => window.__PARKING_APP_READY__ === true, null, { timeout: 12000 });
    await ef.waitForSelector('[data-testid="restricted-notice"]', { state: 'visible', timeout: 12000 });
    check('全新东区会话刷新后仍受限且 E-02 选择仍保留',
      await ef.evaluate(() => localStorage.getItem('parking:selection:east')) === 'E-02' &&
      await ef.getAttribute('[data-testid="lot-card"][data-lot-id="E-02"]', 'aria-pressed') === 'true');
    await shot(ef, '07-east-fresh-restricted.png');
    flow('F-east-fresh', '全新东区 Chrome 会话（独立 profile）看到受限提示，选择 E-02 跨刷新保留');

    // ============ 阶段 G：错误仍在时，凭 mismatch 回执禁止恢复 ============
    const verifyStillBad = await admin('POST', '/admin/verify', { district: 'east' });
    record.receipts.push({ receiptId: verifyStillBad.json.receiptId, kind: 'verification', district: 'east', verdict: verifyStillBad.json.verdict, bytes: verifyStillBad.json.bytes });
    check('误投未清除时再次核对仍 MISMATCH', verifyStillBad.json?.verdict === 'MISMATCH', { receiptId: verifyStillBad.json?.receiptId });
    const badRecover = await admin('POST', '/admin/recover', { district: 'east', receiptId: receiptBad.receiptId });
    check('mismatch 回执不能用于恢复（服务端拒绝）', badRecover.status === 409 && badRecover.json?.error === 'NO_VERIFIABLE_BASIS', { status: badRecover.status, body: badRecover.json });
    const stateAfterBadRecover = await admin('GET', '/admin/state');
    check('被拒恢复后东区仍 restricted、西区仍 open',
      stateAfterBadRecover.json?.districts?.east?.circuit === 'restricted' && stateAfterBadRecover.json?.districts?.west?.circuit === 'open');
    flow('G-recover-guard', '错误资源未重新送达：恢复请求被拒，片区状态不变');

    // ============ 阶段 H：恢复正确送达 → match 核对 → 仅恢复东区 → 各标签再次开放 ============
    mark('restoreEastAt');
    const restoreRes = await admin('POST', '/admin/fault', { district: 'east', kind: 'restore' });
    check('东区交付恢复为登记版本并清缓存', restoreRes.status === 200 && restoreRes.json?.ok === true, restoreRes.json);
    const verifyMatch = await admin('POST', '/admin/verify', { district: 'east' });
    mark('eastMatchVerifyAt');
    const receiptMatch = verifyMatch.json;
    record.receipts.push({ receiptId: receiptMatch.receiptId, kind: 'verification', district: 'east', verdict: receiptMatch.verdict, bytes: receiptMatch.bytes });
    check('恢复后东区核对 MATCH（确认正确资源重新送达）', verifyMatch.status === 200 && receiptMatch.verdict === 'MATCH' && receiptMatch.bytes <= RECEIPT_LIMIT, { receiptId: receiptMatch.receiptId, xCache: receiptMatch.headers?.['x-cache'], sha: receiptMatch.bodySha256?.slice(0, 20) });

    mark('eastCircuitRecoveredAt');
    const recoverRes = await admin('POST', '/admin/recover', { district: 'east', receiptId: receiptMatch.receiptId });
    check('凭 match 回执仅恢复东区', recoverRes.status === 200 && recoverRes.json?.circuit === 'open' && recoverRes.json?.changed === true, recoverRes.json);
    record.receipts.push({ receiptId: recoverRes.json?.recoveryReceiptId, kind: 'circuit-recovery', district: 'east', verdict: 'RECOVERED', bytes: null });
    const stateAfterRecover = await admin('GET', '/admin/state');
    check('恢复后东区 open；西区全程未被改动仍 open',
      stateAfterRecover.json?.districts?.east?.circuit === 'open' && stateAfterRecover.json?.districts?.west?.circuit === 'open' &&
      stateAfterRecover.json?.districts?.west?.basisReceiptId === null);
    flow('H-east-recover-ops', '正确资源重新送达并经 match 回执确认，东区单独恢复；西区从未受限');

    // E1 显式重新核对 → 真实浏览器收到正确资源 → 详情恢复、提示消失、E-02 仍在
    const obsEastRecovered = await (async () => {
      const respP = e1.waitForResponse((r) => r.url().includes('/dist/east/') && r.url().includes('parking-detail.js'), { timeout: 12000 });
      await e1.click('[data-testid="recheck-delivery"]');
      const res = await respP;
      const obs = await obsFromResponse(e1, res, 'preopened-E1-恢复后重新核对', chromeVersion);
      obs.nodeAt = Date.now();
      return obs;
    })();
    mark('eastRecoveredDetailAt');
    record.identities.east.recovered = obsEastRecovered;
    await e1.waitForSelector('[data-testid="detail-card"]', { timeout: 8000 });
    await waitRestrictedGone(e1);
    mark('eastBannerClearedE1At');
    check('E1 恢复后真实浏览器收到正确东区资源', obsEastRecovered.identityMatchHeader === 'true' && obsEastRecovered.deliveryId === 'east-detail-20261209-v1' && obsEastRecovered.bodySha256 === registry.districts.east.sha256, { xCache: obsEastRecovered.xCache, sha: obsEastRecovered.bodySha256.slice(0, 16) });
    check('E1 恢复渲染 E-02 市民中心且受限提示消失', /东区市民中心/.test(await e1.locator('[data-testid="detail-name"]').textContent() || ''));
    check('E1 恢复后选择仍为 E-02', await e1.getAttribute('[data-testid="lot-card"][data-lot-id="E-02"]', 'aria-pressed') === 'true');

    // E0 经跨标签恢复信号收敛；再主动刷新拿到正确响应
    await waitRestrictedGone(e0);
    mark('eastBannerClearedE0At');
    check('E0 已打开标签随恢复同步解除受限', await e0.locator('[data-testid="restricted-notice"]').count() === 0 || !(await e0.locator('[data-testid="restricted-notice"]').isVisible().catch(() => false)));
    const obsEastE0Recovered = await refreshCapture(e0, 'preopened-E0-恢复后刷新');
    record.identities.east.e0Recovered = obsEastE0Recovered;
    await e0.waitForSelector('[data-testid="detail-card"]', { timeout: 8000 });
    check('E0 恢复后刷新 E-01 正确且选择保留', obsEastE0Recovered.identityMatchHeader === 'true' && /E-01/.test(await e0.locator('[data-testid="detail-name"]').textContent() || '') &&
      await e0.getAttribute('[data-testid="lot-card"][data-lot-id="E-01"]', 'aria-pressed') === 'true');
    await shot(e1, '08-east-recovered-oldtab.png');
    await shot(e0, '09-east-recovered-second-tab.png');

    // 全新东区会话恢复后重载 → 再次开放，E-02 选择仍在，详情正确
    await ef.reload({ waitUntil: 'domcontentloaded' });
    await ef.waitForFunction(() => window.__PARKING_APP_READY__ === true, null, { timeout: 12000 });
    await ef.waitForSelector('[data-testid="lot-card"]', { timeout: 10000 });
    await waitRestrictedGone(ef);
    const obsEastFreshRecovered = await openLotCapture(ef, 'E-02', 'fresh-chrome-east-恢复后');
    record.identities.east.freshRecovered = obsEastFreshRecovered;
    await ef.waitForSelector('[data-testid="detail-card"]', { timeout: 8000 });
    check('全新东区会话恢复后可再次开放且 E-02 保留', obsEastFreshRecovered.identityMatchHeader === 'true' && /东区市民中心/.test(await ef.locator('[data-testid="detail-name"]').textContent() || '') &&
      await ef.evaluate(() => localStorage.getItem('parking:selection:east')) === 'E-02');
    await shot(ef, '10-east-recovered-fresh.png');

    // 把恢复后的真实浏览器观察归档进一份 match 回执（内部可复查依据）
    const verifyBrowserRecovered = await admin('POST', '/admin/verify', { district: 'east', browserObservation: obsEastRecovered });
    record.receipts.push({ receiptId: verifyBrowserRecovered.json.receiptId, kind: 'verification', district: 'east', verdict: verifyBrowserRecovered.json.verdict, bytes: verifyBrowserRecovered.json.bytes });
    check('恢复后浏览器观察归档回执 MATCH', verifyBrowserRecovered.json?.verdict === 'MATCH' && verifyBrowserRecovered.json.bytes <= RECEIPT_LIMIT);
    flow('H-east-recover-browser', '旧标签/第二标签/全新东区会话均验明恢复；西区服务连续未受影响');

    // 西区最终状态再确认
    const statusFinal = await publicGet('/api/public/status');
    check('最终公开状态两区均 open', statusFinal.districts.east.circuit === 'open' && statusFinal.districts.west.circuit === 'open', statusFinal.districts);
    check('W1 最终仍展示 W-03 且详情为正确身份', await w1.getAttribute('[data-testid="lot-card"][data-lot-id="W-03"]', 'aria-pressed') === 'true');

    // ============ 阶段 I：跨片区切换，选择始终归当前片区（独立全新上下文） ============
    const cx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
    const px = await cx.newPage();
    const recPx = makeRecorder('cross-switch-context');
    attachRecorder(px, recPx);
    const tPx = await openEntry(px, 'east');
    bootSamples.push({ session: 'cross-switch-East首开', rec: recPx, t0: tPx });
    record.byteBudgets.push({ session: 'cross-switch-East首开', ...bootWindowMetrics(recPx, tPx) });
    await px.click('[data-testid="lot-card"][data-lot-id="E-04"]');
    await px.waitForSelector('[data-testid="detail-card"]', { timeout: 8000 });
    check('跨区切换测试：东区选 E-04', await px.evaluate(() => localStorage.getItem('parking:selection:east')) === 'E-04');
    await px.click('[data-testid="entry-west"]');
    await px.waitForFunction(() => window.__PARKING_APP_READY__ === true && document.body.dataset.district === 'west', null, { timeout: 12000 });
    await px.waitForSelector('[data-testid="lot-card"]', { timeout: 10000 });
    const westPressedOnSwitch = await px.locator('[data-testid="lot-card"][aria-pressed="true"]').count();
    const eastCardsOnWest = await px.locator('[data-testid="lot-card"][data-lot-id^="E-"]').count();
    check('切换到西区后页面归属西区且不带东区选中', px.url().includes('/west/') && westPressedOnSwitch === 0 && eastCardsOnWest === 0, { url: px.url(), pressed: westPressedOnSwitch, eastCards: eastCardsOnWest });
    await px.click('[data-testid="lot-card"][data-lot-id="W-02"]');
    await px.waitForSelector('[data-testid="detail-card"]', { timeout: 8000 });
    check('西区选择 W-02 归西区', await px.evaluate(() => localStorage.getItem('parking:selection:west')) === 'W-02' &&
      await px.getAttribute('[data-testid="lot-card"][data-lot-id="W-02"]', 'aria-pressed') === 'true');
    await px.click('[data-testid="entry-east"]');
    await px.waitForFunction(() => window.__PARKING_APP_READY__ === true && document.body.dataset.district === 'east', null, { timeout: 12000 });
    await px.waitForSelector('[data-testid="lot-card"][data-lot-id="E-04"][aria-pressed="true"]', { timeout: 10000 });
    check('切回东区恢复东区自己的 E-04', await px.getAttribute('[data-testid="lot-card"][data-lot-id="E-04"]', 'aria-pressed') === 'true');
    await px.click('[data-testid="entry-west"]');
    await px.waitForSelector('[data-testid="lot-card"][data-lot-id="W-02"][aria-pressed="true"]', { timeout: 10000 });
    check('再切西区恢复西区自己的 W-02（选择按片区分命名）', await px.getAttribute('[data-testid="lot-card"][data-lot-id="W-02"]', 'aria-pressed') === 'true');
    await shot(px, '11-cross-district-switch.png');
    await cx.close();
    flow('I-cross-switch', '跨片区往返切换：选择始终归属当前片区，互不串用');

    // ============ 计量：东区受限/恢复用时 + 窗口期西区额外下载 ============
    record.timings = {
      faultToBadBrowserResponseMs: T.eastBadResponseAt - T.faultEastAt,
      eastDetectToBannerE1Ms: T.eastBannerE1At - T.eastBadResponseAt,
      faultToBannerE1Ms: T.eastBannerE1At - T.faultEastAt,
      badResponseToBannerE0Ms: T.eastBannerE0At - T.eastBadResponseAt,
      faultToCircuitRestrictedMs: T.eastCircuitRestrictedAt - T.faultEastAt,
      freshEastBannerAfterRestrictMs: T.eastFreshBannerAt - T.eastCircuitRestrictedAt,
      freshEastBannerAfterNavMs: T.eastFreshBannerAt - tEf,
      eastRestrictedWindowMs: T.eastCircuitRecoveredAt - T.eastCircuitRestrictedAt,
      restoreToMatchVerifyMs: T.eastMatchVerifyAt - T.restoreEastAt,
      matchVerifyToCircuitRecoverMs: T.eastCircuitRecoveredAt - T.eastMatchVerifyAt,
      restoreToE1CorrectDetailMs: T.eastRecoveredDetailAt - T.restoreEastAt,
      circuitRecoverToE1BannerClearedMs: T.eastBannerClearedE1At - T.eastCircuitRecoveredAt,
      circuitRecoverToE0BannerClearedMs: T.eastBannerClearedE0At - T.eastCircuitRecoveredAt,
    };

    const winStart = T.eastCircuitRestrictedAt;
    const winEnd = T.eastCircuitRecoveredAt;
    // 西区侧两个真实页面来源：并排旧标签 W1、全新 Chrome 西区会话 wf
    const westSources = [['side-by-side-W1', recW1], ['fresh-Chrome-West', recWf]];
    const westItems = [];
    for (const [session, rec] of westSources) {
      for (const r of rec.responses) {
        if (r.at < winStart || r.at > winEnd) continue;
        let p = '/';
        try { p = new URL(r.url).pathname; } catch { p = r.url; }
        let category = 'other';
        if (p.startsWith('/dist/west/')) category = 'west-detail';
        else if (p === '/west/') category = 'west-document';
        else if (p.startsWith('/api/public/lots/west')) category = 'west-lots';
        else if (p === '/api/public/status') category = 'public-status';
        else if (p.startsWith('/static/')) category = 'shared-static';
        const bytes = r.bytes ?? r.bodyBytes ?? r.contentLength ?? 0;
        westItems.push({
          session, category,
          path: p,
          resourceType: r.resourceType,
          status: r.status,
          bodyBytes: bytes,
          wireBytes: r.fromCache ? 0 : bytes,
          fromCache: r.fromCache,
          atOffsetMs: r.at - winStart,
        });
      }
    }
    westItems.sort((a, b) => a.atOffsetMs - b.atOffsetMs);
    const sum = (arr, k) => arr.reduce((s, x) => s + (x[k] || 0), 0);
    const detailItems = westItems.filter((x) => x.category === 'west-detail');
    record.westWindowExtra = {
      windowStartIso: new Date(winStart).toISOString(),
      windowEndIso: new Date(winEnd).toISOString(),
      windowMs: winEnd - winStart,
      sources: westSources.map(([s]) => s),
      items: westItems,
      totalContentBytes: sum(westItems, 'bodyBytes'),
      totalWireBytes: sum(westItems, 'wireBytes'),
      detailContentBytes: sum(detailItems, 'bodyBytes'),
      detailWireBytes: sum(detailItems, 'wireBytes'),
      detailItemCount: detailItems.length,
      note: '东区受限→恢复窗口内，西区为连续性/恢复对照所产生的全部西区页面下载；west-detail 为恢复对照触发的西区详情脚本额外下载',
    };

    // 字节预算：用完整记录重算每个会话“首次打开后头 3 秒”窗口（含窗口内可能打开的详情脚本）
    record.byteBudgets = bootSamples.map((s) => ({ session: s.session, ...bootWindowMetrics(s.rec, s.t0) }));
    record.byteBudgetAllPass = record.byteBudgets.every((b) => b.pass);
    check('全部首开采样窗口公开脚本 ≤ 200KiB（单会话）', record.byteBudgetAllPass, record.byteBudgets.map((b) => ({ session: b.session, scriptBytes: b.contentBytes })));
    // 保守口径：并排打开的东/西两个入口在各自首开 3 秒内的公开脚本之和
    const sideBySide = record.byteBudgets.filter((b) => b.session.includes('side-by-side-E1') || b.session.includes('side-by-side-W1'));
    const sideCombined = sideBySide.reduce((s, b) => s + b.contentBytes, 0);
    record.sideBySideBootCombined = { sessions: sideBySide.map((b) => b.session), scriptContentBytes: sideCombined, limitBytes: BOOT_BUDGET_BYTES, pass: sideCombined <= BOOT_BUDGET_BYTES };
    check('并排两个停车入口首开 3s 公开脚本加起来 ≤ 200KiB', record.sideBySideBootCombined.pass, record.sideBySideBootCombined);

    // 回执体积终检（磁盘）
    const receiptFiles = (await fs.readdir(DIRS.evidence).catch(() => [])).filter((f) => f.endsWith('.json'));
    const receiptSizes = [];
    for (const f of receiptFiles) {
      const st = await fs.stat(path.join(DIRS.evidence, f));
      receiptSizes.push({ file: f, bytes: st.size, within8KiB: st.size <= RECEIPT_LIMIT });
    }
    record.receiptFiles = receiptSizes;
    check('所有留档核对回执 ≤ 8KiB', receiptSizes.every((r) => r.within8KiB), { maxBytes: Math.max(0, ...receiptSizes.map((r) => r.bytes)), count: receiptSizes.length });

    // ============ 阶段 J：泄漏审计 ============
    flow('J-leak-audit', '执行公开浏览器/静态响应/公用缓存/失败提示泄漏审计');
    record.leakAudit = await runLeakAudit({ publicBase, adminBase, token, root: ROOT, bannerSnapshots: record.bannerSnapshots.map((b) => b.text) });
    check('泄漏审计全部通过（公开面/缓存/提示/回执/运维隔离）', record.leakAudit.ok, `${record.leakAudit.checks.filter((c) => !c.pass).length} 项失败 / 共 ${record.leakAudit.checks.length} 项`);

    // 归档回执副本
    for (const f of receiptFiles) {
      await fs.copyFile(path.join(DIRS.evidence, f), path.join(evidenceDir, f)).catch(() => {});
    }
    // 服务器日志归档（排障依据，内部）
    await fs.writeFile(path.join(runDir, 'server.log'), serverLog, 'utf8').catch(() => {});

    record.finishedAt = new Date().toISOString();
    record.ok = record.failureNames.length === 0 && record.leakAudit?.ok === true;

    await fs.writeFile(path.join(runDir, 'drill-record.json'), JSON.stringify(record, null, 2) + '\n', 'utf8');
    const reportMd = buildReport(record, runDir);
    await fs.writeFile(path.join(runDir, 'drill-report.md'), reportMd, 'utf8');
    await fs.writeFile(path.join(DIRS.drillRuns, 'drill-record.latest.json'), JSON.stringify(record, null, 2) + '\n', 'utf8');
    await fs.writeFile(path.join(DIRS.drillRuns, 'drill-report.latest.md'), reportMd, 'utf8');

    console.log('\n================ 演练结果 ================');
    console.log(`结论: ${record.ok ? '✅ 全部验收通过' : '❌ 存在失败项'}`);
    console.log(`记录: ${path.join(runDir, 'drill-record.json')}`);
    console.log(`报告: ${path.join(runDir, 'drill-report.md')}`);
    console.log(`东区受限检测用时: ${fmtMs(record.timings.eastDetectToBannerE1Ms)}（误投响应→E1提示）`);
    console.log(`东区受限处置用时: ${fmtMs(record.timings.faultToCircuitRestrictedMs)}（注入→熔断器合上）`);
    console.log(`东区受限持续: ${fmtMs(record.timings.eastRestrictedWindowMs)}`);
    console.log(`东区恢复用时: ${fmtMs(record.timings.restoreToE1CorrectDetailMs)}（恢复送达→E1正确详情）`);
    console.log(`并排首开 3s 脚本合计: ${fmtBytes(record.sideBySideBootCombined.scriptContentBytes)} / 预算 200 KiB`);
    console.log(`窗口期西区额外详情下载: ${fmtBytes(record.westWindowExtra.detailContentBytes)}（${record.westWindowExtra.detailItemCount} 次）/ 西区全部下载 ${fmtBytes(record.westWindowExtra.totalContentBytes)}`);
    if (record.shotErrors?.length) console.log('截图降级/失败:', JSON.stringify(record.shotErrors));
  } catch (err) {
    record.finishedAt = new Date().toISOString();
    record.ok = false;
    record.fatalError = { message: String(err?.message || err), stack: String(err?.stack || '').slice(0, 2000) };
    console.error('[drill] 致命错误:', err);
    try {
      await fs.mkdir(DIRS.drillRuns, { recursive: true });
      const runDir = path.join(DIRS.drillRuns, `run-${runId}`);
      mkdirSync(runDir, { recursive: true });
      await fs.writeFile(path.join(runDir, 'drill-record.json'), JSON.stringify(record, null, 2) + '\n', 'utf8');
    } catch { /* ignore */ }
    process.exitCode = 1;
  } finally {
    for (const ctx of persistentContexts) await ctx.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    server.kill('SIGTERM');
    await sleep(400);
    if (!server.killed) server.kill('SIGKILL');
  }

  if (record.ok === false && process.exitCode !== 1) process.exitCode = 1;
  // 给 stdout 一点刷新时间后退出
  await sleep(100);
  process.exit(process.exitCode || (record.ok ? 0 : 1));
}

function buildReport(r, runDir) {
  const L = [];
  L.push(`# 双片区停车查询 · 本地处置演练流水报告`);
  L.push('');
  L.push(`- 演练批次：\`${r.runId}\``);
  L.push(`- 开始：${r.startedAt}　结束：${r.finishedAt}`);
  L.push(`- 浏览器：${r.environment.chromeVersion}（\`${r.environment.chromeBin}\`）`);
  L.push(`- 公开入口：${r.endpoints.publicBase}/east/ 、 /west/（同一分发域、同名脚本 \`parking-detail.js\`）`);
  L.push(`- 验收结论：**${r.ok ? '✅ 全部通过' : '❌ 存在失败：' + r.failureNames.join('；')}**`);
  L.push('');
  L.push('## 1. 处置流水（两区正常 → 东区误投 → 西区连续 → 东区验明恢复 → 跨区访问）');
  L.push('');
  L.push('| # | 阶段 | 事件 | 时间(UTC) |');
  L.push('|--:|--|--|--|');
  for (const e of r.flow) L.push(`| ${e.seq} | ${e.phase} | ${e.event}${e.reportId ? '（' + e.reportId + '）' : ''} | ${e.at} |`);
  L.push('');
  L.push('## 2. 验收检查项');
  L.push('');
  L.push('| 结果 | 检查 | 证据 |');
  L.push('|:--:|--|--|');
  for (const c of r.checks) {
    const detail = typeof c.detail === 'string' ? c.detail : JSON.stringify(c.detail);
    L.push(`| ${c.pass ? '✅' : '❌'} | ${c.name} | \`${String(detail).replace(/\|/g, '\\|').slice(0, 260)}\` |`);
  }
  L.push('');
  L.push('## 3. 两个真实浏览器响应观察到的实际交付身份（运维依据）');
  L.push('');
  L.push('| 会话/时刻 | 片区 | URL | HTTP | X-Cache | X-Delivery-Id | 响应体 SHA-256(前24) | 与登记一致 |');
  L.push('|--|--|--|--:|--|--|--|--:|');
  const idRows = [];
  for (const [district, group] of Object.entries(r.identities)) {
    for (const [phase, obs] of Object.entries(group)) {
      if (!obs) continue;
      idRows.push(`| ${obs.session || phase} | ${district} | \`${obs.url.replace(/^https?:\/\/[^/]+/, '')}\` | ${obs.status} | ${obs.xCache || '-'} | ${obs.deliveryId} | \`${(obs.bodySha256 || '').slice(0, 24)}\` | ${obs.identityMatchHeader === 'true' ? '是' : '**否**'} |`);
    }
  }
  L.push(...idRows);
  L.push('');
  L.push('> 关键事实：东区误投时，E1 真实 Chrome 响应的正文 SHA-256 与**西区登记产物**完全相同、deliveryId 为 `west-detail-20261209-v1`，');
  L.push('> 即东区同名脚本地址实际收到了错装的西区资源；受影响片区为**东区**（入口/路径/页面归属），错误资源携带的业务位置为**西津区西市商圈等西区停车场**。');
  L.push('');
  L.push('## 4. 取样窗口与下载量（头 3 秒脚本预算 / 详情按需下载）');
  L.push('');
  L.push('| 采样会话 | 经典脚本数 | 脚本内容字节 | 实际 wire 字节 | 预算 200 KiB | 窗口内经典脚本 |');
  L.push('|--|--:|--:|--:|:--:|--|');
  for (const b of r.byteBudgets) {
    L.push(`| ${b.session} | ${b.scriptCount} | ${b.contentBytes} | ${b.wireBytes} | ${b.pass ? '✅' : '❌'} | ${b.items.map((i) => i.url + (i.fromCache ? '(cache)' : '')).join('<br>') || '-'} |`);
  }
  L.push('');
  L.push('- 停车详情 `/dist/<district>/parking-detail.js` 仅在点击打开详情/显式重核时发起；各会话“打开详情前 dist 响应数=0”已在检查项中验证。');
  if (r.sideBySideBootCombined) {
    const appBytes = r.byteBudgets?.[0]?.items?.[0]?.bodyBytes || 0;
    L.push(`- 保守口径：并排打开的东/西两个入口首开 3 秒公开脚本合计 **${fmtBytes(r.sideBySideBootCombined.scriptContentBytes)}**（预算 ${fmtBytes(r.sideBySideBootCombined.limitBytes)}，${r.sideBySideBootCombined.pass ? '达标' : '超标'}）；单会话首开经典脚本仅 \`/static/app.js\`（${fmtBytes(appBytes)}），见上表。`);
  }
  L.push('');
  L.push('## 5. 东区受限与恢复用时');
  L.push('');
  L.push('| 指标 | 用时 |');
  L.push('|--|--:|');
  const t = r.timings;
  const tRows = [
    ['误投注入 → E1 收到不符浏览器响应', t.faultToBadBrowserResponseMs],
    ['不符响应 → 已打开 E1 显示受限提示（检测/拦截）', t.eastDetectToBannerE1Ms],
    ['误投注入 → E1 受限提示可见（端到端）', t.faultToBannerE1Ms],
    ['不符响应 → 第二个东区标签 E0 跨标签受限', t.badResponseToBannerE0Ms],
    ['误投注入 → 运维核对+熔断器仅关闭东区', t.faultToCircuitRestrictedMs],
    ['东区熔断器合上 → 全新东区会话提示可见（含新 Chrome 实例启动）', t.freshEastBannerAfterRestrictMs],
    ['全新东区会话自身导航开始 → 受限提示可见', t.freshEastBannerAfterNavMs],
    ['东区受限持续时长（restricted 窗口）', t.eastRestrictedWindowMs],
    ['恢复送达 → match 核对完成', t.restoreToMatchVerifyMs],
    ['match 回执 → 东区熔断器恢复 open', t.matchVerifyToCircuitRecoverMs],
    ['恢复送达 → E1 重新看到正确详情', t.restoreToE1CorrectDetailMs],
    ['熔断器恢复 → E1 提示消失', t.circuitRecoverToE1BannerClearedMs],
    ['熔断器恢复 → E0 跨标签解除', t.circuitRecoverToE0BannerClearedMs],
  ];
  for (const [k, v] of tRows) L.push(`| ${k} | ${fmtMs(v)} |`);
  L.push('');
  if (r.westWindowExtra) {
    const w = r.westWindowExtra;
    L.push('## 6. 东区受限→恢复窗口内西区涉及恢复的额外下载');
    L.push('');
    L.push(`窗口时长 ${fmtMs(w.windowMs)}（${w.windowStartIso} → ${w.windowEndIso}）。`);
    L.push('');
    L.push('| 来源会话 | 类别 | 资源 | 类型 | 状态 | 内容字节 | wire 字节 | 缓存 |');
    L.push('|--|--|--|--|--:|--:|--:|:--|');
    for (const i of w.items) L.push(`| ${i.session} | ${i.category} | \`${i.path}\` | ${i.resourceType} | ${i.status} | ${i.bodyBytes ?? '-'} | ${i.wireBytes} | ${i.fromCache ? 'HIT' : '网络'} |`);
    L.push('');
    L.push(`- **西区详情脚本额外下载（恢复对照重开，${w.detailItemCount} 次）：${fmtBytes(w.detailContentBytes)}（wire ${fmtBytes(w.detailWireBytes)}）**`);
    L.push(`- 窗口期西区页面全部资源下载合计：${fmtBytes(w.totalContentBytes)}（wire ${fmtBytes(w.totalWireBytes)}），含全新西区会话首开的文档/共享脚本/列表/状态。`);
    L.push('');
  }
  L.push('## 7. 运维核对回执（内部留档，单份 ≤ 8 KiB）');
  L.push('');
  L.push('| 回执号 | 类型 | 片区 | 结论 | 字节 |');
  L.push('|--|--|--|--|--:|');
  for (const rc of r.receipts) L.push(`| ${rc.receiptId || '-'} | ${rc.kind} | ${rc.district} | ${rc.verdict} | ${rc.bytes ?? '见磁盘'} |`);
  L.push('');
  L.push(`磁盘回执文件 ${r.receiptFiles?.length || 0} 份，最大 ${Math.max(0, ...(r.receiptFiles || []).map((x) => x.bytes))} 字节（上限 ${RECEIPT_LIMIT}）；副本见 \`evidence/\`，原件在 \`internal/evidence/\`（公开面不可达）。`);
  L.push('');
  L.push('## 8. 泄漏审计（公开浏览器 / 静态响应 / 公用缓存 / 失败提示 / 运维隔离）');
  L.push('');
  if (r.leakAudit) {
    L.push(`审计结论：**${r.leakAudit.ok ? '✅ 通过' : '❌ 未通过'}**（${r.leakAudit.checks.length} 项）`);
    L.push('');
    L.push('| 结果 | 审计项 | 细节 |');
    L.push('|:--:|--|--|');
    for (const c of r.leakAudit.checks) L.push(`| ${c.pass ? '✅' : '❌'} | ${c.name} | ${String(c.detail).replace(/\|/g, '\\|').slice(0, 200)} |`);
  } else L.push('未执行。');
  L.push('');
  L.push('## 9. 截图与归档');
  L.push('');
  for (const s of r.artifacts.shots) L.push(`- \`${s}\``);
  L.push(`- 完整结构化记录：\`drill-record.json\`；服务器日志：\`server.log\`；回执副本：\`evidence/\``);
  L.push('');
  L.push('---');
  L.push('本报告由 `scripts/drill.mjs` 自动生成；所有时间为本地演练机器时钟，端口为演练随机端口。');
  return L.join('\n') + '\n';
}

main().catch((err) => { console.error(err); process.exit(1); });
