import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { DIRS, DISTRICT_KEYS } from './config.mjs';
import { ensureDir } from './util.mjs';

/**
 * 共享静态分发缓存（模拟两片区共用的分发域缓存层）。
 * 只缓存公开的 /dist/<district>/parking-detail.js 响应；
 * 内部运维面不经过它，内部材料永远不会进入缓存。
 * 磁盘信封格式保证泄漏审计可以扫描缓存落盘内容。
 */
export class DistributionCache {
  constructor(cacheDir = DIRS.cache) {
    this.dir = cacheDir;
    this.memory = new Map(); // key -> envelope
  }

  keyFor(urlPath) {
    return crypto.createHash('sha256').update(urlPath).digest('hex');
  }

  fileFor(urlPath) {
    return path.join(this.dir, `${this.keyFor(urlPath)}.json`);
  }

  async init() {
    await ensureDir(this.dir);
    const files = await fs.readdir(this.dir).catch(() => []);
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      try {
        const env = JSON.parse(await fs.readFile(path.join(this.dir, f), 'utf8'));
        if (env?.key) this.memory.set(env.key, env);
      } catch {
        // 损坏的缓存条目直接忽略
      }
    }
  }

  async get(urlPath) {
    const k = this.keyFor(urlPath);
    if (this.memory.has(k)) return this.memory.get(k);
    try {
      const env = JSON.parse(await fs.readFile(this.fileFor(urlPath), 'utf8'));
      this.memory.set(k, env);
      return env;
    } catch {
      return null;
    }
  }

  /** envelope: {key,url,district,status,headers,bodyBase64,cachedAt} */
  async put(envelope) {
    await ensureDir(this.dir);
    envelope.key = this.keyFor(envelope.url);
    envelope.cachedAt = envelope.cachedAt || new Date().toISOString();
    this.memory.set(envelope.key, envelope);
    const tmp = this.fileFor(envelope.url) + `.tmp-${process.pid}`;
    await fs.writeFile(tmp, JSON.stringify(envelope, null, 2), 'utf8');
    await fs.rename(tmp, this.fileFor(envelope.url));
    return envelope;
  }

  async delete(urlPath) {
    this.memory.delete(this.keyFor(urlPath));
    await fs.rm(this.fileFor(urlPath), { force: true });
  }

  async purgeDistrict(district) {
    const prefix = `/dist/${district}/`;
    const removed = [];
    for (const [key, env] of [...this.memory.entries()]) {
      if (env.url && env.url.startsWith(prefix)) {
        await this.delete(env.url);
        removed.push(env.url);
      }
    }
    return removed;
  }

  async clearAll() {
    this.memory.clear();
    const files = await fs.readdir(this.dir).catch(() => []);
    await Promise.all(files.filter((f) => f.endsWith('.json')).map((f) => fs.rm(path.join(this.dir, f), { force: true })));
  }

  list() {
    return [...this.memory.values()].map((e) => ({
      url: e.url,
      district: e.district,
      status: e.status,
      cachedAt: e.cachedAt,
      bodyBytes: e.bodyBase64 ? Math.floor((e.bodyBase64.length * 3) / 4) : 0,
      deliveryId: e.headers?.['x-delivery-id'] || null,
      contentSha256: e.headers?.['x-content-sha256'] || null,
    }));
  }

  /** 审计用：返回全部信封（含解码正文），供泄漏扫描 */
  async allEnvelopes() {
    return [...this.memory.values()];
  }
}

export function districtFromDetailUrl(urlPath) {
  const m = urlPath.match(/^\/dist\/(east|west)\/parking-detail\.js$/);
  return m && DISTRICT_KEYS.includes(m[1]) ? m[1] : null;
}
