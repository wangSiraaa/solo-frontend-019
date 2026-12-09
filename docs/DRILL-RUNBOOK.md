# 双片区停车处置 · 人工演练手册（Runbook）

本手册描述如何**手动**复现“东区误投 → 片区受限 → 核对 → 仅东区恢复”，以及如何用真实浏览器
观察交付身份。自动化等价流程见 `scripts/drill.mjs`，产物见 `var/drill/drill-report.latest.md`。

## 0. 准备

```bash
cd /workspace
npm install
npm run build-registry     # 生成 registry.json（已生成可跳过）
npm run reset              # 干净起点：清状态/缓存/回执，active 恢复登记版本
npm start                  # 终端 A：公开 8080 + 运维 8090（令牌写入 var/ops-token）
```

另开终端 B 执行 `node scripts/ops.mjs ...`（CLI 自动读取 `var/ops-token`；
也可 `export OPS_TOKEN=$(cat var/ops-token)` 后用 curl）。

浏览器（真实 Chrome/Chromium）并排打开：

- 东区入口 `http://127.0.0.1:8080/east/`
- 西区入口 `http://127.0.0.1:8080/west/`

建议在 DevTools → Network 勾选 Preserve log，筛选 `parking-detail.js`，
查看响应头 `x-delivery-id / x-content-sha256 / x-registered-sha256 / x-identity-match / x-cache`。

## 1. 两区正常（流水：两区正常）

1. 东区选 `E-02 东区市民中心停车楼` → 打开详情，看到完整分层车位与
   “资源指纹与东区投放登记一致”。
2. 西区选 `W-03 西市商圈停车场` → 打开详情，同样一致。
3. 再开一个东区标签选 `E-01 东港桥停车场`（用于验证已打开标签的跨标签同步）。
4. 运维观察：

```bash
node scripts/ops.mjs verify east        # verdict=MATCH，deliveryId=east-detail-20261209-v1
node scripts/ops.mjs verify west       # verdict=MATCH，deliveryId=west-detail-20261209-v1
node scripts/ops.mjs cache             # 共享缓存中的公开详情条目与身份
```

两个真实浏览器响应的体哈希应分别等于 `registry.json` 中
`east.sha256=e13f62b1…`、`west.sha256=965316bc…`。

## 2. 无核依据记录 → 待核（不得关片区）

```bash
node scripts/ops.mjs report \
  --text "值班口述：东西区同名 parking-detail.js 都报错，建议全站下线（无回执无哈希）" \
  --claimed east,west
# 返回 report.status = pending_verification, action = none
node scripts/ops.mjs state | grep -A2 districts   # east/west 均仍 open
```

记录原件在 `internal/reports/incoming.jsonl`，处理结果在
`internal/reports/processed/RPT-*.json`（仅内部可查，公开面 404）。

## 3. 东区误投（流水：东区误投）

```bash
node scripts/ops.mjs fault east wrong-package
```

该操作把 `releases/east/wrong/parking-detail.js`（与**西区登记产物字节一致**）
复制为东区 active 并清除东区缓存。

回到**已打开的东区 E-02 标签**，点详情面板的“刷新核对”（或重选 E-02）：

- Network 中 `/dist/east/parking-detail.js` 的真实响应：
  `x-delivery-id: west-detail-20261209-v1`、`x-identity-match: false`、
  体 SHA-256 = `965316bc…`（= 西区登记哈希）。
- 页面立即显示红色“东区停车详情暂受限”，拦截错误详情；
  横幅写明“您选择的停车场 E-02 东区市民中心停车楼 已保留”；
  详情区给出实际交付 vs 登记身份。
- 第二个东区标签（E-01）无需刷新，经 BroadcastChannel/storage 同步出现受限提示，
  且保留 E-01。
- 西区 W-03 标签点“刷新核对”仍为 MATCH，无任何受限提示，选择不变。

全新 Chrome 会话验证（“全新标签页”）：

```bash
# 用一个全新临时 profile 启动 Chrome 打开东区（示例路径按本机浏览器调整）
~/.cache/ms-playwright/chromium-1148/chrome-linux/chrome \
  --no-sandbox --user-data-dir=/tmp/chrome-east-fresh \
  --remote-debugging-port=9222 http://127.0.0.1:8080/east/
# 全新东区会话启动即应看到受限横幅（服务端状态驱动，不依赖本地缓存）
```

西区同样用全新 profile 打开 `/west/`，应正常查阅。

## 4. 核对与片区受限（流水：东区受限）

```bash
BAD=$(node scripts/ops.mjs verify east | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).receiptId))')
#   回执 verdict=MISMATCH，内含服务端探针身份；可把浏览器观察摘要附给 API：
#   curl -X POST localhost:8090/admin/verify -H "x-ops-token: $(cat var/ops-token)" \
#        -d '{"district":"east","browserObservation":{...真实 Chrome 响应摘录...}}'
node scripts/ops.mjs restrict east --receipt "$BAD"
node scripts/ops.mjs state     # east.circuit=restricted, basisReceiptId=$BAD；west 仍 open
curl -s localhost:8080/api/public/status
```

回执文件 `internal/evidence/$BAD.json` 体积 ≤ 8 KiB，是可复查处置依据
（含时间、URL、状态、身份头、双方哈希、判定）。

## 5. 恢复护栏（错误未清除时禁止恢复）

```bash
node scripts/ops.mjs verify east                         # 仍 MISMATCH
node scripts/ops.mjs recover east --receipt "$BAD"       # HTTP 409 NO_VERIFIABLE_BASIS
# 状态不变：east=restricted, west=open
```

## 6. 验明恢复（流水：东区验明恢复；西区连续）

```bash
node scripts/ops.mjs fault east restore                  # 正确登记版本回到 active + 清缓存
GOOD=$(node scripts/ops.mjs verify east | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).receiptId))')
#   verdict=MATCH, deliveryId=east-detail-20261209-v1
node scripts/ops.mjs recover east --receipt "$GOOD"      # 仅 east -> open，并生成 circuit-recovery 回执
```

回到东区标签点“重新核对交付资源”：真实浏览器收到 `e13f62b1…` 正确资源，
详情渲染 E-02，横幅收起；第二东区标签跨标签解除并可刷新 E-01；
全新东区会话刷新后可正常打开 E-02（选择仍在）。西区全程未受限。

## 7. 跨区切换（流水：跨区访问）

在任一东区页点头部“西区”→ URL 变为 `/west/`，列表全部是 W 车位、
不携带任何 E 选中；选 W-02 后点“东区”→ 回到 `/east/` 且恢复东区自己的选择；
再切西区恢复 W-02。选择键按片区命名（`parking:selection:east|west`），互不串用。

## 8. 泄漏审计与收尾

```bash
node scripts/leak-audit           # 36 项：敏感路径 404、缓存/提示/公开树无内部标记、回执≤8KiB、运维隔离
npm run reset                     # 清理演练运行态（不删 internal/verify-kit 内部材料）
```

## 指标定义（与 `scripts/drill.mjs` 报告一致）

- **3 秒脚本预算**：以每个会话首次导航为 t0，统计 3000 ms 内 `resourceType=script`
  的经典脚本响应字节（首开仅 `/static/app.js`）；另给并排 E1+W1 合计的保守口径。
- **详情按需下载**：打开任意详情前，该页 recorder 中 `/dist/<district>/parking-detail.js` 响应数必须为 0。
- **回执上限**：每份 `internal/evidence/*.json` 字节数 ≤ 8192（服务端写入时硬校验）。
- **东区受限用时**：
  - 检测时延 = 误投详情响应到达 → E1 受限提示可见；
  - 处置时延 = 故障注入提交 → 东区熔断器 `restricted`；
  - 全新会话提示时延 = 全新东区会话导航开始 → 受限提示可见（剔除 Chrome 实例启动的口径另列）。
- **东区恢复用时**：恢复交付提交 → E1 重新收到正确详情；match 回执 → 熔断器 open；
  熔断器恢复 → 各标签提示消失。
- **西区窗口额外下载**：取 `[eastCircuitRestrictedAt, eastCircuitRecoveredAt]` 窗口内
  W1 与全新西区会话的全部响应，按 `west-detail / west-document / west-lots / public-status / shared-static`
  分类汇总；其中 `west-detail` 为恢复对照重开的详情脚本额外下载。

## 如何看“两个真实浏览器响应”

自动演练中每个关键响应都由 Playwright 在真实 Chrome 页面上捕获
（`page.waitForResponse` + `response.body()` 重算 SHA-256），摘录进
`drill-record.json` 的 `identities` 与回执的 `browserObservation`。
人工观察则用 DevTools Network 响应头，或直接：

```bash
curl -sD - -o /tmp/e.js http://127.0.0.1:8080/dist/east/parking-detail.js | grep -i x-
sha256sum /tmp/e.js
```

注意：curl 只验证分发层；“真实浏览器响应身份”以 Chrome DevTools / Playwright 捕获为准
（两者在本系统中对同一响应体哈希一致）。
