import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export function sha256(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function sha256Short(data, n = 16) {
  return sha256(data).slice(0, n);
}

export function nowIso() {
  return new Date().toISOString();
}

export function epochMs() {
  return Date.now();
}

export async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export async function readJson(file, fallback = null) {
  try {
    const text = await fs.readFile(file, 'utf8');
    return JSON.parse(text);
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

export async function writeJsonAtomic(file, obj) {
  await ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  await fs.writeFile(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
}

export async function appendJsonl(file, entry) {
  await ensureDir(path.dirname(file));
  await fs.appendFile(file, JSON.stringify({ ts: nowIso(), ...entry }) + '\n', 'utf8');
}

export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/** 从详情脚本正文里提取 deliveryId（与投放登记核对用，兼容单/双引号） */
export function extractDeliveryId(jsText) {
  const m = jsText.match(/deliveryId\s*:\s*['"]([^'"]+)['"]/);
  return m ? m[1] : null;
}

/** 极简 HTML 转义，用于把业务文本安全插进服务端注入片段以外的 DOM（前端自行处理） */
export function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
