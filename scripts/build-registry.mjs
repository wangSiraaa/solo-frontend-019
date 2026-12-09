#!/usr/bin/env node
/**
 * 生成投放登记 registry.json：
 * 对每个片区“登记在册”的详情脚本计算 SHA-256，并读取其 deliveryId。
 * 公开页面启动配置与运维核对都以这份登记为准。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT, DISTRICTS, DIRS } from '../server/config.mjs';
import { sha256, extractDeliveryId, nowIso, writeJsonAtomic } from '../server/util.mjs';

const registry = {
  schema: 'parking-deployment-registry/v1',
  description: '双片区停车查询详情资源投放登记；同名脚本按片区路径+指纹区分身份',
  sharedDistributionOrigin: `http://127.0.0.1:${process.env.PUBLIC_PORT || 8080}`,
  resourceName: 'parking-detail.js',
  generatedAt: nowIso(),
  districts: {},
};

for (const key of Object.keys(DISTRICTS)) {
  const d = DISTRICTS[key];
  const body = await fs.readFile(d.registeredArtifact);
  const text = body.toString('utf8');
  registry.districts[key] = {
    district: key,
    districtName: d.name,
    detailUrl: d.detailUrl,
    resourceName: d.resourceName,
    deliveryId: extractDeliveryId(text),
    sha256: sha256(body),
    registeredArtifact: path.relative(ROOT, d.registeredArtifact),
  };
  console.log(
    `[registry] ${key.padEnd(5)} ${registry.districts[key].deliveryId} sha256=${registry.districts[key].sha256.slice(0, 20)}…`
  );
}

await writeJsonAtomic(DIRS.registry, registry);
console.log(`[registry] wrote ${path.relative(ROOT, DIRS.registry)}`);
