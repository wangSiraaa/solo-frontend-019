import fs from 'node:fs/promises';
import {
  ROOT, DIRS, DISTRICTS, DISTRICT_KEYS, PUBLIC_PORT, ADMIN_PORT, PUBLIC_HOST, ADMIN_HOST,
} from './config.mjs';
import { readJson, writeJsonAtomic, ensureDir, randomToken } from './util.mjs';
import { DistributionCache } from './cache.mjs';
import { OpsState } from './state.mjs';
import { startPublicServer } from './public-server.mjs';
import { startAdminServer } from './admin-server.mjs';

async function loadToken() {
  if (process.env.OPS_TOKEN) return process.env.OPS_TOKEN;
  await ensureDir(DIRS.var);
  const existing = await readJson(DIRS.token, null).catch(() => null);
  // token 文件是纯文本而非 JSON
  try {
    const t = (await fs.readFile(DIRS.token, 'utf8')).trim();
    if (t) return t;
  } catch { /* fallthrough */ }
  const token = randomToken(24);
  await fs.writeFile(DIRS.token, token + '\n', 'utf8');
  return token;
}

async function syncActiveArtifacts() {
  // 每次启动都以投放登记产物作为 active 基线；运行期故障注入才会改写 active。
  for (const key of DISTRICT_KEYS) {
    const d = DISTRICTS[key];
    await ensureDir(pathDir(d.activeArtifact));
    await fs.copyFile(d.registeredArtifact, d.activeArtifact);
  }
}
function pathDir(p) {
  return p.slice(0, p.lastIndexOf('/'));
}

async function main() {
  await ensureDir(DIRS.var);
  await ensureDir(DIRS.cache);
  await ensureDir(DIRS.evidence);
  await ensureDir(DIRS.reports);
  await ensureDir(DIRS.reportProcessed);
  await ensureDir(DIRS.drillRuns);

  const registry = await readJson(DIRS.registry, null);
  if (!registry || !registry.districts) {
    throw new Error('缺少 registry.json，请先运行 npm run build-registry');
  }

  const reset = process.env.RESET_STATE === '1';
  const token = await loadToken();

  const cache = new DistributionCache(DIRS.cache);
  await cache.init();
  if (reset) await cache.clearAll();

  const state = new OpsState();
  await state.init({ reset });

  await syncActiveArtifacts();
  if (reset) await cache.clearAll(); // 同步基线后再清一次，保证首请求 MISS 且落盘的是正确产物

  const publicServer = await startPublicServer({ port: PUBLIC_PORT, host: PUBLIC_HOST, registry, cache, state });
  const adminServer = await startAdminServer({ port: ADMIN_PORT, token, registry, cache, state, publicPort: PUBLIC_PORT });

  console.log('[index] 双片区停车处置演练系统已启动');
  console.log(`[index] 公开入口:  http://127.0.0.1:${PUBLIC_PORT}/east/  /west/  (门户 /)`);
  console.log(`[index] 内部运维面: http://${ADMIN_HOST}:${ADMIN_PORT}/admin/state （回环+令牌，令牌见 var/ops-token 或 OPS_TOKEN）`);

  const shutdown = async (sig) => {
    console.log(`[index] 收到 ${sig}，关闭服务…`);
    await new Promise((r) => publicServer.close(r)).catch(() => {});
    await new Promise((r) => adminServer.close(r)).catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[index] 启动失败:', err);
  process.exit(1);
});
