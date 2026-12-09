/*
 * 市政停车查询站 —— 双片区同一套前端（public/static/app.js）
 * 职责：片区列表、按片区分命名的选择持久化、详情按需下载、
 *       交付资源身份（SHA-256 + deliveryId）核验、片区受限提示与跨标签页同步。
 * 公开代码，不含任何内部路径/令牌/核对回执正文。
 */
(() => {
  'use strict';
  const boot = window.__BOOT__;
  if (!boot || !boot.district) {
    console.error('[parking] 缺少启动配置 __BOOT__');
    return;
  }

  const D = boot.district;
  const SEL_KEY = `parking:selection:${D}`;
  const SIGNAL_KEY = `parking:restriction-signal:${D}`;
  const CHANNEL_NAME = 'parking-dual-district-drill-v1';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  document.title = `市政停车查询 · ${boot.districtName}`;
  document.body.dataset.district = D;
  const addrEl = $('[data-testid="delivery-address"]');
  if (addrEl) addrEl.textContent = boot.detail.url;
  const titleEl = $('#district-title');
  if (titleEl) titleEl.textContent = `${boot.districtName}停车场`;
  $$('.district-tab').forEach((a) => {
    if (a.getAttribute('href') === boot.entryPath) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });

  /** @type {{lotId:string,name:string,address:string,available:number,total:number,feePerHour:number,tags:string[]}[]} */
  let lots = [];
  let currentLotId = localStorage.getItem(SEL_KEY) || null;
  let circuit = 'open'; // 服务端片区熔断状态（来自 /api/public/status）
  let guard = null; // 本标签页内容核验状态 {state:'mismatch'|'ok', at, ...}
  let lastDetail = null;

  let channel = null;
  try { channel = new BroadcastChannel(CHANNEL_NAME); } catch { channel = null; }

  function postMessage(msg) {
    try { channel?.postMessage({ ...msg, district: D, at: Date.now() }); } catch { /* ignore */ }
  }

  function writeSignal(state, extra = {}) {
    try {
      localStorage.setItem(SIGNAL_KEY, JSON.stringify({ state, at: Date.now(), ...extra }));
    } catch { /* ignore */ }
  }

  channel?.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || m.district !== D) return;
    if (m.type === 'restricted') {
      guard = { state: 'mismatch', at: m.at || Date.now(), source: 'cross-tab' };
      renderBanner();
      renderBlocked(currentLotId, { source: 'cross-tab' });
    } else if (m.type === 'recovered') {
      guard = { state: 'ok', at: m.at || Date.now(), source: 'cross-tab' };
      circuit = 'open';
      renderBanner();
      if (lastDetail) renderDetail(lastDetail);
    }
  });

  // storage 事件只在“其他”标签页触发，作为 BroadcastChannel 不可用时的兜底。
  // 注意：选择（currentLotId）是每个标签页自己的运行态，localStorage 仅用于
  // 刷新/全新会话恢复“本片区上次选择”；其他标签页改选择不得改写本页正在保留的车位。
  window.addEventListener('storage', (e) => {
    if (e.key === SIGNAL_KEY && e.newValue) {
      try {
        const v = JSON.parse(e.newValue);
        if (v.state === 'restricted') {
          guard = { state: 'mismatch', at: v.at, source: 'storage' };
          renderBanner();
          renderBlocked(currentLotId, { source: 'storage' });
        } else if (v.state === 'open') {
          guard = { state: 'ok', at: v.at };
          circuit = 'open';
          renderBanner();
        }
      } catch { /* ignore */ }
    }
  });

  function escapeHtml(s) {
    return String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '\\u003c')
      .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  }

  function lotById(id) { return lots.find((l) => l.lotId === id) || null; }

  function renderSelection() {
    $$('.lot-card', $('#lot-list')).forEach((card) => {
      const on = card.dataset.lotId === currentLotId;
      card.classList.toggle('selected', on);
      card.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function renderLots() {
    const list = $('#lot-list');
    list.innerHTML = lots.map((l) => `
      <li>
        <button type="button" class="lot-card" data-testid="lot-card" data-lot-id="${escapeHtml(l.lotId)}" aria-pressed="false">
          <span class="lot-main">
            <span class="lot-name">${escapeHtml(l.lotId)} · ${escapeHtml(l.name)}</span>
            <span class="lot-addr">${escapeHtml(l.address)}</span>
            <span class="lot-tags">${(l.tags || []).map((t) => `<em>${escapeHtml(t)}</em>`).join('')}</span>
          </span>
          <span class="lot-meta">
            <span class="lot-avail ${l.available <= 15 ? 'tight' : ''}">余位 <strong>${l.available}</strong>/${l.total}</span>
            <span class="lot-fee">¥${l.feePerHour}/小时</span>
            <span class="lot-cta">查看详情 →</span>
          </span>
        </button>
      </li>`).join('');
    renderSelection();
  }

  function renderBanner() {
    const banner = $('#circuit-banner');
    const restricted = circuit === 'restricted' || guard?.state === 'mismatch';
    if (!restricted) {
      banner.hidden = true;
      banner.innerHTML = '';
      return;
    }
    const lot = lotById(currentLotId);
    const lotText = lot ? `${lot.lotId} ${lot.name}` : (currentLotId ? currentLotId : '尚未选择停车场');
    const reason = circuit === 'restricted' ? '片区保护（运维已凭核对回执受限）' : '详情资源身份核验未通过';
    const receipt = circuit === 'restricted' ? window.__PUBLIC_STATUS__?.districts?.[D]?.basisReceiptId : null;
    banner.hidden = false;
    banner.innerHTML = `
      <div class="notice notice-restricted" data-testid="restricted-notice" role="alert">
        <div class="notice-title">${boot.districtName}停车详情暂受限 —— ${reason}</div>
        <p>分发到本片区的同名脚本 <code>${escapeHtml(boot.detail.fileName)}</code>（<code>${escapeHtml(boot.detail.url)}</code>）
          实际交付身份与投放登记不一致，错误详情已被拦截，不会展示。</p>
        <p class="notice-keep">您选择的停车场 <strong data-testid="preserved-selection">${escapeHtml(lotText)}</strong> 已保留；
          核对确认正确资源重新送达后，本片区将单独恢复开放。</p>
        <p class="notice-meta">片区：${boot.districtName}（${D}）${receipt ? `　核对单号：${escapeHtml(receipt)}` : ''}　时间：${new Date().toLocaleString('zh-CN')}</p>
      </div>`;
  }

  function setPanel(open) {
    const panel = $('#detail-panel');
    panel.hidden = !open;
  }

  function renderLoading(id) {
    const lot = lotById(id);
    $('#detail-body').innerHTML = `
      <div class="detail-loading" data-testid="detail-loading">
        正在按需下载 ${escapeHtml(boot.detail.url)}（打开详情才会发起该资源下载）…
        ${lot ? `<p>${escapeHtml(lot.lotId)} ${escapeHtml(lot.name)}</p>` : ''}
      </div>`;
    setPanel(true);
  }

  function renderDetail(detail) {
    lastDetail = detail;
    const d = detail.lots?.[currentLotId];
    if (!d) { renderBlocked(currentLotId, { reason: 'detail-missing' }); return; }
    const body = $('#detail-body');
    body.innerHTML = `
      <article class="detail-card" data-testid="detail-card">
        <div class="detail-top">
          <div>
            <h3 data-testid="detail-name">${escapeHtml(d.lotId)} · ${escapeHtml(d.name)}</h3>
            <p class="detail-addr" data-testid="detail-address">${escapeHtml(d.address)}（${escapeHtml(d.businessArea || boot.districtName)}）</p>
          </div>
          <span class="detail-delivery" data-testid="detail-delivery">交付身份 ${escapeHtml(deliveryIdOf(detail))}</span>
        </div>
        <dl class="detail-grid">
          <div><dt>开放时间</dt><dd>${escapeHtml(d.openHours || '—')}</dd></div>
          <div><dt>收费</dt><dd>¥${d.feePerHour}/小时</dd></div>
          <div><dt>总车位 / 余位</dt><dd><strong data-testid="detail-available">${d.total}</strong> / <strong data-testid="detail-free">${d.available}</strong></dd></div>
          <div><dt>联系电话</dt><dd>${escapeHtml(d.contact || '—')}</dd></div>
        </dl>
        <h4>分层车位</h4>
        <table class="level-table">
          <thead><tr><th>楼层/区域</th><th>总车位</th><th>可用</th></tr></thead>
          <tbody>${(d.levels || []).map((lv) => `<tr><td>${escapeHtml(lv.level)}</td><td>${lv.total}</td><td>${lv.available}</td></tr>`).join('')}</tbody>
        </table>
        <p class="detail-tags">${(d.tags || []).map((t) => `<em>${escapeHtml(t)}</em>`).join('')}</p>
        <p class="detail-ok" data-testid="detail-verified">✓ 资源指纹与 ${boot.districtName}投放登记一致（SHA-256 ${escapeHtml(boot.detail.sha256.slice(0, 24))}…）</p>
      </article>`;
    setPanel(true);
  }

  function deliveryIdOf(detail) {
    return detail.deliveryId || 'unknown';
  }

  function renderBlocked(id, info = {}) {
    const lot = lotById(id);
    const observed = info.observed || guard || {};
    const body = $('#detail-body');
    body.innerHTML = `
      <div class="detail-blocked" data-testid="detail-blocked">
        <h3>详情资源核对未通过，已拦截</h3>
        <p>地址 <code>${escapeHtml(boot.detail.url)}</code> 的同名脚本 <code>${escapeHtml(boot.detail.fileName)}</code>
           没有通过 ${boot.districtName}投放登记身份核验，疑似错投/缓存异常。</p>
        <p class="blocked-identity" data-testid="blocked-identity">
          实际交付：${escapeHtml(observed.deliveryId || '未知')} ／ ${escapeHtml((observed.sha || '').slice(0, 24) || '—')}…<br>
          登记身份：${escapeHtml(boot.detail.deliveryId)} ／ ${escapeHtml(boot.detail.sha256.slice(0, 24))}…
        </p>
        <p>受影响片区：<strong>${boot.districtName}（${D}）</strong>；所选停车场
          <strong data-testid="blocked-lot">${escapeHtml(lot ? `${lot.lotId} ${lot.name}` : (id || '未选择'))}</strong> 已保留。</p>
        <div class="blocked-actions">
          <button type="button" class="btn btn-primary" data-testid="recheck-delivery">重新核对交付资源</button>
          <span class="recheck-result" data-testid="recheck-result"></span>
        </div>
        <p class="hint">片区恢复须由运维依据 match 核对回执单独执行；本提示与缓存均不包含内部核对材料。</p>
      </div>`;
    setPanel(true);
  }

  async function sha256Hex(buf) {
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  /** 下载并核验详情脚本；只有打开详情/显式重核时才调用 */
  async function fetchAndVerify(id) {
    renderLoading(id);
    let res;
    let text;
    try {
      // no-store：每次都拿分发层当前响应，确保演练观察到“实际交付身份”；服务端共享缓存仍生效
      res = await fetch(boot.detail.url, { cache: 'no-store', headers: { 'x-drill-recheck': '1' } });
      text = await res.text();
    } catch (err) {
      renderBlocked(id, { reason: 'network', observed: { deliveryId: '网络错误', sha: '' } });
      return { ok: false, error: String(err) };
    }
    const sha = await sha256Hex(new TextEncoder().encode(text));
    let parsed = null;
    try {
      const sandbox = {};
      // 仅在哈希核验通过后才会走到下面的执行；这里先解析包装数据用于业务校验
      new Function('window', text)(sandbox);
      parsed = sandbox.__PARKING_DETAIL__ || null;
    } catch { parsed = null; }

    const detailObj = parsed && parsed.lots ? parsed : null;
    const hashOk = sha === boot.detail.sha256;
    const districtOk = !parsed || parsed.district === D;
    const deliveryOk = !parsed || !parsed.deliveryId || parsed.deliveryId === boot.detail.deliveryId;
    const lotOk = !!(detailObj && detailObj.lots[id]);
    const ok = hashOk && districtOk && deliveryOk && lotOk;

    if (!ok) {
      guard = {
        state: 'mismatch', at: Date.now(), sha,
        deliveryId: res.headers.get('x-delivery-id') || parsed?.deliveryId || 'unknown',
        headerSha: res.headers.get('x-content-sha256'),
        xCache: res.headers.get('x-cache'),
      };
      writeSignal('restricted', { sha });
      postMessage({ type: 'restricted', observedSha: sha });
      renderBanner();
      renderBlocked(id, { observed: guard });
      return { ok: false, sha, deliveryId: guard.deliveryId, xCache: guard.xCache, status: res.status };
    }

    guard = { state: 'ok', at: Date.now(), sha, deliveryId: parsed.deliveryId, xCache: res.headers.get('x-cache') };
    writeSignal('open', { sha });
    postMessage({ type: 'recovered' });
    // 显式核对通过后立即同步服务端片区熔断状态：若运维已凭 match 回执恢复，提示即刻收起
    await refreshStatus();
    renderBanner();
    renderDetail(parsed);
    const resultEl = $('[data-testid="recheck-result"]');
    if (resultEl) {
      resultEl.textContent = `核对通过：${parsed.deliveryId}（${res.headers.get('x-cache') || ''}）`;
      resultEl.dataset.state = 'passed';
    }
    return { ok: true, sha, deliveryId: parsed.deliveryId, xCache: res.headers.get('x-cache') };
  }

  async function openLot(id) {
    currentLotId = id;
    try { localStorage.setItem(SEL_KEY, id); } catch { /* ignore */ }
    renderSelection();
    if (circuit === 'restricted' && guard?.state !== 'ok') {
      renderBanner();
      renderBlocked(id, { observed: guard || { deliveryId: '片区保护中', sha: '' } });
      return;
    }
    await fetchAndVerify(id);
  }

  async function refreshStatus() {
    try {
      const r = await fetch(boot.statusUrl, { cache: 'no-store' });
      const data = await r.json();
      window.__PUBLIC_STATUS__ = data;
      const s = data.districts?.[D];
      if (!s) return;
      const next = s.circuit === 'restricted' ? 'restricted' : 'open';
      if (next !== circuit) {
        circuit = next;
        if (circuit === 'restricted') {
          // 服务端运维保护优先；若本页尚未做过内容核验，给出服务端来源的受限态
          if (!guard || guard.state === 'ok') guard = { state: 'mismatch', at: Date.now(), source: 'server-status' };
        } else if (guard?.state !== 'mismatch') {
          guard = { state: 'ok', at: Date.now(), source: 'server-status' };
        }
        renderBanner();
      } else {
        renderBanner();
      }
    } catch { /* 状态轮询失败不打断查询 */ }
  }

  // 事件绑定（事件委托）
  $('#lot-list').addEventListener('click', (e) => {
    const card = e.target.closest('.lot-card');
    if (!card) return;
    openLot(card.dataset.lotId);
  });
  $('[data-testid="detail-close"]').addEventListener('click', () => setPanel(false));
  $('[data-testid="refresh-detail"]').addEventListener('click', () => {
    if (currentLotId) fetchAndVerify(currentLotId);
  });
  $('#detail-body').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-testid="recheck-delivery"]');
    if (btn && currentLotId) fetchAndVerify(currentLotId);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshStatus();
  });
  window.addEventListener('focus', refreshStatus);

  async function init() {
    try {
      const r = await fetch(boot.lotsUrl, { cache: 'no-store' });
      const data = await r.json();
      lots = data.lots || [];
    } catch (err) {
      $('#lot-list').innerHTML = '<li class="list-error">停车场列表暂时不可用，请稍后刷新。</li>';
      console.error('[parking] lots load failed', err);
    }
    renderLots();
    await refreshStatus();
    // 2 秒轻量轮询片区熔断状态，保证运维受限/恢复后已打开标签页快速收敛
    setInterval(refreshStatus, 2000);
    window.__PARKING_APP_READY__ = true;
    window.__PARKING_APP__ = { openLot, refreshStatus, fetchAndVerify, getState: () => ({ D, circuit, guard, currentLotId, lots }) };
  }

  init();
})();
