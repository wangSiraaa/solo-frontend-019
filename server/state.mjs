import fs from 'node:fs/promises';
import path from 'node:path';
import { DIRS, DISTRICT_KEYS, RECEIPT_MAX_BYTES } from './config.mjs';
import { ensureDir, readJson, writeJsonAtomic, appendJsonl, nowIso, randomToken } from './util.mjs';

function defaultState() {
  const districts = {};
  for (const d of DISTRICT_KEYS) {
    districts[d] = {
      circuit: 'open', // open | restricted
      since: nowIso(),
      updatedAt: nowIso(),
      reasonCode: null,
      basisReceiptId: null,
      recoveredReceiptId: null,
      history: [],
    };
  }
  return { schema: 'parking-ops-state/v1', seq: 0, districts };
}

/**
 * 运维处置状态：片区级熔断器 + 可复查回执 + 审计流水 + 待核记录。
 * 所有状态/回执/审计都在 internal/ 与 var/ 下，公开服务不挂载这些路径。
 */
export class OpsState {
  constructor() {
    this.state = null;
    this.receiptSeq = 0;
  }

  async init({ reset = false } = {}) {
    await ensureDir(DIRS.var);
    await ensureDir(DIRS.evidence);
    await ensureDir(DIRS.reports);
    await ensureDir(DIRS.reportProcessed);
    if (reset) {
      await fs.rm(DIRS.state, { force: true });
      await fs.rm(DIRS.auditLog, { force: true });
      await fs.rm(path.join(DIRS.reports, 'incoming.jsonl'), { force: true });
      await fs.rm(DIRS.reportProcessed, { recursive: true, force: true });
      await ensureDir(DIRS.reportProcessed);
      const evFiles = await fs.readdir(DIRS.evidence).catch(() => []);
      await Promise.all(evFiles.filter((f) => f.endsWith('.json')).map((f) => fs.rm(path.join(DIRS.evidence, f), { force: true })));
    }
    this.state = (await readJson(DIRS.state)) || defaultState();
    this.state.districts ??= defaultState().districts;
    for (const d of DISTRICT_KEYS) this.state.districts[d] ??= defaultState().districts[d];
    await this.persist();
    const evFiles = await fs.readdir(DIRS.evidence).catch(() => []);
    this.receiptSeq = evFiles.length;
  }

  async persist() {
    await writeJsonAtomic(DIRS.state, this.state);
  }

  async audit(event, detail = {}) {
    this.state.seq += 1;
    const entry = { seq: this.state.seq, event, ...detail };
    await appendJsonl(DIRS.auditLog, entry);
    return entry;
  }

  async readAudit(tail = 100) {
    try {
      const lines = (await fs.readFile(DIRS.auditLog, 'utf8')).trim().split('\n').filter(Boolean);
      return lines.slice(-tail).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  }

  /** 写单次核对回执；硬限制 8 KiB，超限直接失败（不允许留档超大回执） */
  async writeReceipt(receipt) {
    this.receiptSeq += 1;
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    const id = `R-${stamp}-${String(this.receiptSeq).padStart(3, '0')}-${randomToken(2)}`;
    const full = { receiptId: id, archivedAt: nowIso(), ...receipt };
    const bytes = Buffer.byteLength(JSON.stringify(full, null, 2) + '\n', 'utf8');
    if (bytes > RECEIPT_MAX_BYTES) {
      const err = new Error(`回执 ${id} 为 ${bytes} 字节，超过 ${RECEIPT_MAX_BYTES} 字节上限`);
      err.code = 'RECEIPT_TOO_LARGE';
      throw err;
    }
    await writeJsonAtomic(path.join(DIRS.evidence, `${id}.json`), full);
    await this.audit('receipt.archived', { receiptId: id, kind: full.kind, district: full.district, verdict: full.verdict, bytes });
    return { receipt: full, bytes };
  }

  async getReceipt(id) {
    if (!/^R-[A-Za-z0-9_-]+$/.test(id)) return null;
    return readJson(path.join(DIRS.evidence, `${id}.json`), null);
  }

  async listReceipts() {
    const files = await fs.readdir(DIRS.evidence).catch(() => []);
    const out = [];
    for (const f of files.filter((x) => x.endsWith('.json')).sort()) {
      const r = await readJson(path.join(DIRS.evidence, f), null);
      if (r) out.push({ receiptId: r.receiptId, kind: r.kind, district: r.district, verdict: r.verdict, bytes: Buffer.byteLength(JSON.stringify(r)) });
    }
    return out;
  }

  /** 凭“可核依据（mismatch 核对回执）”只关闭指定片区 */
  async restrictDistrict(district, receiptId) {
    const r = await this.getReceipt(receiptId);
    if (!r) throw Object.assign(new Error(`核对回执不存在: ${receiptId}`), { code: 'RECEIPT_NOT_FOUND' });
    if (r.district !== district) throw Object.assign(new Error('回执所属片区与操作片区不一致'), { code: 'DISTRICT_MISMATCH' });
    if (r.kind !== 'verification' || r.verdict !== 'MISMATCH') {
      throw Object.assign(new Error('只有 verdict=MISMATCH 的核对回执才能作为受限依据'), { code: 'NO_VERIFIABLE_BASIS' });
    }
    const d = this.state.districts[district];
    if (d.circuit === 'restricted') {
      return { changed: false, district, circuit: d.circuit, note: 'already_restricted' };
    }
    d.circuit = 'restricted';
    d.since = nowIso();
    d.updatedAt = d.since;
    d.reasonCode = 'DELIVERY_IDENTITY_MISMATCH';
    d.basisReceiptId = receiptId;
    d.history.push({ at: d.since, action: 'restrict', receiptId });
    await this.persist();
    await this.audit('circuit.restrict', { district, receiptId, reasonCode: d.reasonCode });
    return { changed: true, district, circuit: 'restricted', receiptId };
  }

  /** 凭“match 核对回执”只恢复指定片区；其他片区状态不动 */
  async recoverDistrict(district, receiptId, browserObservation = null) {
    const r = await this.getReceipt(receiptId);
    if (!r) throw Object.assign(new Error(`核对回执不存在: ${receiptId}`), { code: 'RECEIPT_NOT_FOUND' });
    if (r.district !== district) throw Object.assign(new Error('回执所属片区与操作片区不一致'), { code: 'DISTRICT_MISMATCH' });
    if (r.kind !== 'verification' || r.verdict !== 'MATCH') {
      throw Object.assign(new Error('只有 verdict=MATCH 的核对回执才能作为恢复依据；错误资源未重新送达，禁止恢复'), { code: 'NO_VERIFIABLE_BASIS' });
    }
    const d = this.state.districts[district];
    if (d.circuit === 'open') {
      return { changed: false, district, circuit: 'open', note: 'already_open' };
    }
    const at = nowIso();
    d.circuit = 'open';
    d.updatedAt = at;
    d.reasonCode = null;
    d.recoveredReceiptId = receiptId;
    d.history.push({ at, action: 'recover', receiptId, browserConfirmed: !!browserObservation });
    await this.persist();
    await this.audit('circuit.recover', { district, receiptId, browserConfirmed: !!browserObservation });

    // 恢复动作本身也留一份 ≤8KiB 的处置回执（可附真实浏览器响应观察摘要）
    const recoveryReceipt = {
      kind: 'circuit-recovery',
      district,
      verdict: 'RECOVERED',
      basisReceiptId: receiptId,
      browserObservation: browserObservation ? compactObservation(browserObservation) : null,
      note: '恢复仅作用于经 match 回执确认重新送达正确资源的片区',
    };
    const saved = await this.writeReceipt(recoveryReceipt);
    return { changed: true, district, circuit: 'open', receiptId, recoveryReceiptId: saved.receipt.receiptId, bytes: saved.bytes };
  }

  publicStatus() {
    const out = {};
    for (const d of DISTRICT_KEYS) {
      const s = this.state.districts[d];
      out[d] = {
        circuit: s.circuit,
        since: s.since,
        reasonCode: s.reasonCode,
        basisReceiptId: s.basisReceiptId, // 只是核对单号句柄，回执正文不公开
      };
    }
    return { ok: true, serverTime: nowIso(), districts: out };
  }

  fullState() {
    return { ...this.state, publicStatus: this.publicStatus() };
  }

  /**
   * 外来记录受理：没有可核依据（无已知回执、无可用证据块）→ 待核。
   * 待核记录绝不改动任何片区熔断器。
   */
  async intakeReport(input) {
    const reportId = `RPT-${new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)}-${randomToken(3)}`;
    const hasReceiptRef = input.evidence?.receiptId && /^R-[A-Za-z0-9_-]+$/.test(input.evidence.receiptId);
    const receipt = hasReceiptRef ? await this.getReceipt(input.evidence.receiptId) : null;
    const selfContained = input.evidence?.url && /^\/dist\/(east|west)\/parking-detail\.js$/.test(input.evidence.url) && /^[a-f0-9]{64}$/.test(input.evidence.sha256 || '');

    let status;
    let corroboration = null;
    if (receipt) {
      status = receipt.verdict === 'MISMATCH' ? 'corroborated_mismatch' : 'corroborated_match';
      corroboration = { receiptId: receipt.receiptId, verdict: receipt.verdict, district: receipt.district };
    } else if (selfContained) {
      status = 'pending_verification'; // 自报哈希也需系统复核，不能直接关闭片区
      corroboration = null;
    } else {
      status = 'pending_verification';
    }

    const record = {
      reportId,
      receivedAt: nowIso(),
      source: input.source || 'unknown',
      text: String(input.text || '').slice(0, 4000),
      claimedDistricts: Array.isArray(input.claimedDistricts) ? input.claimedDistricts : [],
      evidence: input.evidence || null,
      status,
      corroboration,
      action: 'none',
      actionReason:
        status === 'pending_verification'
          ? '无可核依据：登记为待核，不据此关闭任一片区'
          : '已有系统核对回执佐证；片区处置仍以 verify/restrict/recover 流程为准',
    };
    await appendJsonl(path.join(DIRS.reports, 'incoming.jsonl'), { kind: 'report-intake', reportId, status });
    await writeJsonAtomic(path.join(DIRS.reportProcessed, `${reportId}.json`), record);
    await this.audit('report.intake', { reportId, status, claimedDistricts: record.claimedDistricts });
    return record;
  }
}

export function compactObservation(obs) {
  if (!obs || typeof obs !== 'object') return null;
  return {
    session: obs.session || null,
    observedAt: obs.observedAt || null,
    browser: obs.browser || null,
    status: obs.status ?? null,
    url: obs.url || null,
    xCache: obs.xCache || null,
    deliveryId: obs.deliveryId || null,
    contentSha256: obs.contentSha256 || null,
    bodySha256: obs.bodySha256 || null,
  };
}
