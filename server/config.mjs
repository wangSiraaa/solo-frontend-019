import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 仓库根目录（server/ 的上一级） */
export const ROOT = process.env.PARKING_ROOT
  ? path.resolve(process.env.PARKING_ROOT)
  : path.resolve(__dirname, '..');

export const PUBLIC_HOST = process.env.PUBLIC_HOST || '127.0.0.1';
export const PUBLIC_PORT = Number(process.env.PUBLIC_PORT || 8080);
export const ADMIN_HOST = '127.0.0.1'; // 内部运维面只允许回环
export const ADMIN_PORT = Number(process.env.ADMIN_PORT || 8090);

export const DIRS = {
  public: path.join(ROOT, 'public'),
  entryTemplate: path.join(ROOT, 'public', 'entry.html'),
  portal: path.join(ROOT, 'public', 'index.html'),
  static: path.join(ROOT, 'public', 'static'),
  data: path.join(ROOT, 'data'),
  releases: path.join(ROOT, 'releases'),
  registry: path.join(ROOT, 'registry.json'),
  internal: path.join(ROOT, 'internal'),
  evidence: path.join(ROOT, 'internal', 'evidence'),
  reports: path.join(ROOT, 'internal', 'reports'),
  reportProcessed: path.join(ROOT, 'internal', 'reports', 'processed'),
  auditLog: path.join(ROOT, 'internal', 'audit.log'),
  verifyKit: path.join(ROOT, 'internal', 'verify-kit'),
  var: path.join(ROOT, 'var'),
  cache: path.join(ROOT, 'var', 'cache'),
  state: path.join(ROOT, 'var', 'state.json'),
  token: path.join(ROOT, 'var', 'ops-token'),
  drillRuns: path.join(ROOT, 'var', 'drill'),
};

/**
 * 两个相邻片区。共用同一个静态资源分发域（同一个 origin），
 * 详情脚本同名 parking-detail.js，靠片区路径 + 投放登记指纹区分交付身份。
 */
export const DISTRICTS = {
  east: {
    key: 'east',
    name: '东区',
    short: '东',
    entryPath: '/east/',
    lotsApi: '/api/public/lots/east',
    detailUrl: '/dist/east/parking-detail.js',
    resourceName: 'parking-detail.js',
    lotsFile: path.join(DIRS.data, 'lots.east.json'),
    registeredArtifact: path.join(DIRS.releases, 'east', 'registered', 'parking-detail.js'),
    wrongArtifact: path.join(DIRS.releases, 'east', 'wrong', 'parking-detail.js'),
    activeArtifact: path.join(DIRS.releases, 'east', 'active', 'parking-detail.js'),
  },
  west: {
    key: 'west',
    name: '西区',
    short: '西',
    entryPath: '/west/',
    lotsApi: '/api/public/lots/west',
    detailUrl: '/dist/west/parking-detail.js',
    resourceName: 'parking-detail.js',
    lotsFile: path.join(DIRS.data, 'lots.west.json'),
    registeredArtifact: path.join(DIRS.releases, 'west', 'registered', 'parking-detail.js'),
    wrongArtifact: path.join(DIRS.releases, 'west', 'wrong', 'parking-detail.js'),
    activeArtifact: path.join(DIRS.releases, 'west', 'active', 'parking-detail.js'),
  },
};

export const DISTRICT_KEYS = Object.keys(DISTRICTS);

/** 单次运维核对回执的硬上限（字节） */
export const RECEIPT_MAX_BYTES = 8 * 1024;

export function publicBaseUrl(port = PUBLIC_PORT, host = PUBLIC_HOST) {
  return `http://${host}:${port}`;
}

export function adminBaseUrl(port = ADMIN_PORT) {
  return `http://${ADMIN_HOST}:${port}`;
}
