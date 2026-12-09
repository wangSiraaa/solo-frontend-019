# 双片区停车查询 · 误投隔离与核对恢复本地演练系统

同一套市政停车查询页在**东、西两个相邻片区**投放，两片区共用一个静态资源分发域，
详情脚本**同名** `parking-detail.js`。本系统把“某一片区偶尔收到与投放登记不一致的详情资源、
以前只能全站撤下、公开分发还曾带出内部核对材料”的处置过程，做成一套可在本地反复演练、
可自动验收、可留档复查的系统。

核心原则：

1. **身份先于文件名**：同名脚本按 `片区路径 + X-Delivery-Id + 响应体 SHA-256` 与 `registry.json`
   投放登记比对，不以文件名判断归属。
2. **片区级熔断**：只有身份不符的片区进入 `restricted`，另一片区照常服务、选择持续保留；
   绝不再因同名脚本而全站下线。
3. **无依据即待核**：没有可核依据（回执/哈希/可复查响应）的记录只登记为 `pending_verification`，
   不关闭任何片区。
4. **恢复凭证据且只作用于确认恢复的片区**：`recover` 只接受 `verdict=MATCH` 的核对回执；
   MISMATCH 回执恢复会被服务端拒绝（HTTP 409）。
5. **内部材料永不公开**：公开浏览器、公开静态响应、公用缓存、失败提示四个通道都不含内部源资料；
   内部依据只在 `internal/` 与回环+令牌运维面保留。

---

## 1. 快速开始

要求：Node.js ≥ 20（本机为 v20.20.2，无需任何第三方服务/数据库）。

```bash
# 1) 安装依赖（仅 playwright 一个运行时依赖，用于驱动真实 Chrome/Chromium）
npm install

# 2) 准备真实浏览器（本机已装好；其他机器可用脚本自动下载 Chromium + 解包运行库）
npm run setup:browser
#    或使用系统 Chrome： CHROME_BIN=/usr/bin/google-chrome npm run drill

# 3) 生成投放登记（计算两区登记详情脚本的 SHA-256 / deliveryId）
npm run build-registry

# 4) 一键验收演练（自动起服务、开真实 Chrome、跑完整流水、出报告）
npm run drill
```

`npm run drill` 结束后：

- 控制台打印结论与关键用时/下载量；
- 完整报告：`var/drill/drill-report.latest.md`
- 结构化记录：`var/drill/drill-record.latest.json`
- 当次批次目录：`var/drill/run-<时间戳>-<随机>/`（报告、记录、11 张截图 `shots/`、回执副本 `evidence/`、`server.log`）

最近一次验收的归档副本见 [`docs/acceptance/`](docs/acceptance/)。

### 手动运行系统（用于人工体验/排查）

```bash
npm run reset     # 可选：清空运行态并把两区 active 资源恢复为登记版本
npm start         # 公开面 http://127.0.0.1:8080 ；内部运维面 http://127.0.0.1:8090（仅回环+令牌）
```

- 门户：<http://127.0.0.1:8080/>（东/西两个入口卡片）
- 东区：<http://127.0.0.1:8080/east/>　西区：<http://127.0.0.1:8080/west/>
- 运维令牌：首次启动写入 `var/ops-token`（也可用环境变量 `OPS_TOKEN`）。
- 独立泄漏审计：`npm run leak-audit`（默认探 8080/8090，自动读令牌）。

人工处置命令见 [`docs/DRILL-RUNBOOK.md`](docs/DRILL-RUNBOOK.md)。

---

## 2. 场景与验收映射

演练脚本 `scripts/drill.mjs` 用 Playwright 驱动**真实 Chromium 131（Chrome 内核）**，
并排打开东/西两个停车入口（同一浏览器两个标签页），并另用两个**全新临时 Chrome 会话
（独立 user-data-dir 的 `launchPersistentContext`）**分别重做东区、西区检查。

| 任务要求 | 系统中的实现与验收证据 |
|--|--|
| 两片区公开入口、停车选择、区域详情同时可用 | `/east/`、`/west/` 同一套 `public/entry.html + app.js`；60 项自动检查全过 |
| 更换片区时选择始终归当前片区 | 选择按 `parking:selection:<district>` 分命名持久化；独立上下文往返切换 E-04↔W-02 验证 |
| 东区实际收到与东区投放不符的详情资源 | 故障注入把 `releases/east/wrong/parking-detail.js`（**与西区登记产物字节一致**）放到东区 active；E1 真实 Chrome 响应 bodySha=`965316bc…`=西区登记哈希，`x-delivery-id=west-detail-20261209-v1`，而东区登记为 `e13f62b1…` |
| 西区仍持续收到正确资源 | W1 与全新西区会话全程 `x-identity-match=true`、哈希 `965316bc…`；西区核对回执 MATCH |
| 已打开标签页与全新标签页都看到东区受限提示 | E1（检测后即时横幅）、E0（第二预开东区标签，BroadcastChannel/storage 跨标签同步）、Ef（全新东区会话，启动即读 `/api/public/status` 见 restricted，导航后约 90ms 可见） |
| 保留所选停车场 | E1 全程保留 E-02 东区市民中心；E0 保留 E-01 东港桥；全新东区会话选 E-02 后跨刷新保留；恢复后仍在 |
| 接受核对后的再次开放 | 恢复正确送达 → match 回执 → `recover east` → E1 点“重新核对”收到正确资源（约 20ms 级收敛）、E0 跨标签解除、全新东区会话重载后可打开 E-02 |
| 西区照常查阅、持续保留选择 | W1 刷新 W-03 详情正确且选择不变；全新西区会话 W-01 打开并跨刷新保留 |
| 运维从两个真实浏览器响应观察实际交付身份、说明受影响片区与业务位置 | 报告 §3 身份表记录 9 条真实浏览器响应（URL/状态/X-Cache/X-Delivery-Id/体哈希/UA）；关键结论：受影响片区=东区，错装资源携带的业务位置=西区（西津区西市商圈等） |
| 无核依据记录报告待核、不能关闭任一片区 | `POST /admin/reports` 无证据记录 → `pending_verification`；受理前后两区熔断器均为 open |
| 恢复只作用于确认重新送达正确资源的片区 | mismatch 回执调 recover → 409 `NO_VERIFIABLE_BASIS`；restore+verify MATCH 后只 recover east；west 始终 open 且 `basisReceiptId=null` |
| 公开浏览器/静态响应/公用缓存/失败提示不得交出内部源资料 | `scripts/leak-audit.mjs` 36 项：20 个敏感/穿越路径全 404 且无金丝雀标记；public 树扫描；缓存信封与解码正文扫描；横幅文本快照扫描；运维面 401/令牌/仅回环（探测容器 IP `172.17.0.2:8090` ECONNREFUSED）；内部金丝雀正向对照 |
| 内部保留可复查依据、公开始终拿不到 | 回执写 `internal/evidence/R-*.json`（每份 ≤ 8 KiB，实测最大 ~1.5 KiB）+ `internal/audit.log` + `internal/reports/`；仅回环 8090 令牌 API/本机文件可读；8080 无任何 internal/admin 路由 |
| 头 3 秒公开脚本合计 ≤ 200 KiB | 每会话首开仅加载 `/static/app.js`（≈15.6 KiB）；并排 E1+W1 经典脚本合计 31.2 KiB；跨切换会话最大 62.4 KiB，均远低于 200 KiB |
| 详情只有打开后才有资源下载 | 每个会话“打开详情前 `/dist/` 响应数=0”断言；详情脚本仅在点击卡片/重核时 `fetch` |
| 单次留档核对回执 ≤ 8 KiB | `OpsState.writeReceipt` 硬校验 8192 字节，超限抛 `RECEIPT_TOO_LARGE`；磁盘终检全部通过 |
| 记录东区受限/恢复用时、窗口期西区涉及恢复的额外下载量 | 报告 §5 时序表、§6 西区窗口逐资源计量（西区详情重开 2 次共 4972 B；窗口西区全部下载约 64–66 KiB，含全新西区会话首开） |

---

## 3. 架构与目录

```
workspace/
├── package.json                 # npm 脚本与 playwright 依赖
├── registry.json                # 投放登记（build-registry 生成；两区 detail 的 deliveryId+sha256）
├── public/                      # 唯一公开 Web 根（公开服务只挂载这里 + /dist 详情路由）
│   ├── index.html               # 门户：东/西两个入口卡片
│   ├── entry.html               # 同一套片区页模板（服务端注入 __BOOT_CONFIG__）
│   └── static/
│       ├── app.js               # 列表/选择持久化/详情按需下载/哈希核验/受限提示/跨标签同步/状态轮询
│       └── styles.css
├── data/
│   ├── lots.east.json           # 东区停车场列表（公开业务数据）
│   └── lots.west.json           # 西区停车场列表
├── releases/                    # 分发产物（不在 public 根下，由 /dist 路由受控读取）
│   ├── east/registered/         # 东区登记正确版本 parking-detail.js
│   ├── east/wrong/              # 东区误投包（演练用：内容=西区登记包字节）
│   ├── east/active/             # 东区当前实际分发版本（启动=registered；故障注入改写）
│   ├── west/registered|wrong|active/
├── server/
│   ├── config.mjs               # 路径/端口/片区表/8KiB 上限
│   ├── util.mjs                 # sha256、原子写、JSONL、常量时间令牌比较
│   ├── registry 由 registry.json 提供
│   ├── cache.mjs                # 共享分发缓存（内存+ var/cache 磁盘信封，只缓存公开详情）
│   ├── state.mjs                # 片区熔断器、回执（≤8KiB）、审计、待核记录
│   ├── public-server.mjs       # 8080 公开面：入口/静态/列表/状态/同名详情+身份头/缓存
│   ├── admin-server.mjs         # 8090 回环运维面：verify/restrict/recover/fault/reports/查阅
│   └── index.mjs                # 组装启动（RESET_STATE=1 可重置）
├── scripts/
│   ├── drill.mjs                # 验收演练主驱动（Playwright 真实 Chrome + 计量 + 报告）
│   ├── leak-audit.mjs           # 泄漏审计（可独立运行，也被 drill 调用）
│   ├── ops.mjs                  # 运维 CLI
│   ├── build-registry.mjs       # 生成 registry.json
│   ├── reset-runtime.mjs        # 重置运行态/恢复 active
│   └── setup-browser.sh         # 无 root 准备 Chromium + 用户态依赖库
├── internal/                    # 内部区：公开面永不路由（泄漏审计重点保护对象）
│   ├── verify-kit/              # 内部核对材料 + 未压缩源 + 金丝雀标记
│   ├── evidence/R-*.json       # 核对/恢复回执（运行时生成，≤8KiB）
│   ├── reports/                 # 原始受理 incoming.jsonl + processed/RPT-*.json（待核记录）
│   └── audit.log               # 处置审计流水
├── var/                         # 运行态（gitignore）：state.json、cache/、ops-token、drill/ 报告
└── docs/
    ├── DRILL-RUNBOOK.md         # 人工演练手册与指标定义
    └── acceptance/               # 最近一次自动验收报告/记录/截图副本
```

### 身份核验链路

- 公开详情响应带响应头：`X-District`、`X-Resource-Name: parking-detail.js`、
  `X-Delivery-Id`、`X-Content-Sha256`（实际体哈希）、`X-Registered-Sha256`（登记哈希）、
  `X-Identity-Match`、`X-Cache: HIT|MISS`。
- 页面打开详情时 `fetch` 脚本正文 → 浏览器 `crypto.subtle.digest('SHA-256')` →
  与页面启动配置中来自 `registry.json` 的登记指纹比对，并校验 `deliveryId` 与载荷片区/车位存在；
  任一不符即 fail-closed：不渲染详情、显示受限提示、广播跨标签、写受限信号。
- 运维 `POST /admin/verify` 经公开 URL 做独立服务端探针（同样过共享缓存），
  并可附真实浏览器响应观察摘要，生成带双方证据的回执。

### 故障注入模型

`POST /admin/fault {district:'east', kind:'wrong-package'}` 把未登记错装包复制到
`releases/east/active/parking-detail.js` 并 purge 东区缓存；`kind:'restore'` 复制回登记版本并清缓存；
`kind:'cache-poison'` 直接向共享缓存写入错误信封（模拟缓存层投毒）。西区在整个演练中不注入任何故障。

---

## 4. 验收指标（最近一次自动演练实测）

> 精确数字以 [`docs/acceptance/ACCEPTANCE-REPORT.md`](docs/acceptance/ACCEPTANCE-REPORT.md)
> （与 `var/drill/drill-report.latest.md` 同源）为准；下列为发布归档那一轮
> （批次 `run-20261209180118-1f6d`，本机 arm64 Chromium 131、随机端口）的实测值，所有硬性阈值均达标。

- 检查：**60/60 通过**；泄漏审计 **36/36 通过**；截图 11 张；无截图降级。
- 首开 3 秒经典脚本：每会话仅 `app.js`（16,253 B ≈ 15.9 KiB）；并排 E1+W1 合计 **32,506 B（31.7 KiB）≤ 200 KiB**。
- 详情脚本按需下载：打开前 `/dist/` 请求数为 0；东区正确详情 2,495 B、西区 2,486 B。
- 东区受限（误投响应 → 已打开 E1 提示可见）：**15 ms**；误投注入 → E1 提示端到端 **60 ms**；
  误投注入 → 运维核对回执 + 熔断器仅关闭东区：**275 ms**；
  全新东区会话自身导航 → 受限提示可见：**63 ms**（含新 Chrome 实例启动的口径为 2.27 s）。
- 东区恢复（恢复送达 → E1 重新收到正确详情）：**40 ms**；
  match 回执 → 熔断器 open：**0 ms**；熔断器恢复 → E1/E0 提示收敛：**38–40 ms**。
- 东区受限窗口时长（restricted→recovered）：**2,485 ms**（自动化编排含全新 Chrome 实例启动，非系统响应耗时）。
- 窗口期西区额外下载：西区详情重开 2 次共 **4,972 B（4.86 KiB）**；
  窗口内西区页面全部资源合计 **66,012 B（64.5 KiB，15 个响应）**，含全新西区会话首开的文档/CSS/app/列表/状态。
- 回执：6 份，最大 **1,511 B ≤ 8,192 B**；待核记录 1 份（`pending_verification`，`RPT-*`）。

---

## 5. 安全边界（防内部资料外泄）

- 公开服务（8080）只路由：`/`、`/east/`、`/west/`、`/static/*`（限定 `public/static` 内）、
  `/api/public/*`（状态与列表，仅公开字段）、`/dist/<east|west>/parking-detail.js`、`/healthz`。
  对 `/internal/*`、`/admin/*`、`/api/admin/*`、`*.map`、`*.internal.*`、路径穿越/编码穿越一律 404。
- 运维服务（8090）**只 bind 127.0.0.1**，所有 `/admin/*`（除 health）要求 `X-Ops-Token` 常量时间校验；
  不提供内部文件下载路由，回执只能经鉴权 JSON API 读取。
- 共享缓存只缓存公开详情响应；缓存信封落盘 `var/cache/`，泄漏审计会扫描其原始内容与解码正文。
- 失败提示只出现：片区名、原因码、脚本地址、实际/登记 deliveryId 与哈希前缀、核对单号句柄、保留车位；
  不出现内部路径、令牌、回执正文、源码、审计内容。
- `internal/verify-kit/` 内含唯一金丝雀 `INTERNAL-CANARY-9f3a2b7c4e` 与内部源，
  审计把“公开响应/缓存/提示/public 树中出现该标记或 `verify-kit`、`ops-token`、`sourceMappingURL` 等”判为泄漏。

---

## 6. 环境备注（本机 arm64 / 无 root）

- 本环境为 aarch64 Debian 12、无 sudo；已通过 `scripts/setup-browser.sh` 等价步骤把
  Playwright Chromium 131（build 1148）从 npmmirror 下载解包到 `~/.cache/ms-playwright/chromium-1148/`，
  并把 Chrome 运行所需 deb（libnss3/libgbm1/libatk 等 29 个包）解包到 `~/.cache/chrome-libs/root`；
  `scripts/drill.mjs` 会自动把该库目录注入 `LD_LIBRARY_PATH`，并自动探测 Chrome 路径
  （`CHROME_BIN` > Playwright 注册表 > 常见系统路径）。
- 另安装了文泉驿正黑字体到 `~/.fonts`，保证截图中文可读（DOM 断言不依赖字体）。
- 若在有系统 Chrome 的 x86/arm 机器上，通常 `npm install && npm run setup:browser` 即可；
  也可直接 `CHROME_BIN=$(which google-chrome) npm run drill`。
