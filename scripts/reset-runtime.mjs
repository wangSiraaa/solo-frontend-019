#!/usr/bin/env node
/**
 * 重置演练运行态：清空 var/ 缓存与状态、internal 回执/审计/待核记录，
 * 并把两区 active 详情脚本恢复为投放登记版本。
 * 不删除 internal/verify-kit 内部核对材料。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIRS, DISTRICTS, DISTRICT_KEYS } from '../server/config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function rmIf(p) { await fs.rm(p, { recursive: true, force: true }); }

await rmIf(DIRS.state);
await rmIf(DIRS.cache);
await fs.mkdir(DIRS.cache, { recursive: true });
await rmIf(DIRS.auditLog);
await rmIf(path.join(DIRS.reports, 'incoming.jsonl'));
await rmIf(DIRS.reportProcessed);
await fs.mkdir(DIRS.reportProcessed, { recursive: true });
const ev = await fs.readdir(DIRS.evidence).catch(() => []);
await Promise.all(ev.filter((f) => f.endsWith('.json')).map((f) => fs.rm(path.join(DIRS.evidence, f), { force: true })));
for (const k of DISTRICT_KEYS) {
  await fs.mkdir(path.dirname(DISTRICTS[k].activeArtifact), { recursive: true });
  await fs.copyFile(DISTRICTS[k].registeredArtifact, DISTRICTS[k].activeArtifact);
}
console.log('[reset] 运行态已重置，两区 active 资源恢复为登记版本');
console.log('[reset] ROOT =', ROOT);
