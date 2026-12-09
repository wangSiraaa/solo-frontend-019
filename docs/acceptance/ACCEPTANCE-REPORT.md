# 双片区停车查询 · 本地处置演练流水报告

- 演练批次：`20261209180118-1f6d`
- 开始：2026-12-09T18:01:18.687Z　结束：2026-12-09T18:01:23.218Z
- 浏览器：131.0.6778.33（`/home/node/.cache/ms-playwright/chromium-1148/chrome-linux/chrome`）
- 公开入口：http://127.0.0.1:42111/east/ 、 /west/（同一分发域、同名脚本 `parking-detail.js`）
- 验收结论：**✅ 全部通过**

## 1. 处置流水（两区正常 → 东区误投 → 西区连续 → 东区验明恢复 → 跨区访问）

| # | 阶段 | 事件 | 时间(UTC) |
|--:|--|--|--|
| 1 | setup | 服务已启动（随机端口、RESET_STATE=1） | 2026-12-09T18:01:18.906Z |
| 2 | A-normal | 并排打开东区入口 E1 与西区入口 W1 | 2026-12-09T18:01:19.026Z |
| 3 | A-normal | 两区正常：E1=E-02、W1=W-03、E0=E-01，真实浏览器身份均与登记一致 | 2026-12-09T18:01:19.542Z |
| 4 | B-unverified-report | 待核记录已受理且未改动熔断器（RPT-20261209180119-76644a） | 2026-12-09T18:01:19.549Z |
| 5 | C-fault | 东区分发资源被替换为未登记的错装包（同名 parking-detail.js，实际为西区包字节） | 2026-12-09T18:01:19.552Z |
| 6 | D-east-restrict-client | E1 真实响应身份不符 → 页面 fail-closed 显示东区受限提示，E-02 选择保留 | 2026-12-09T18:01:19.705Z |
| 7 | D-ops-restrict | 运维核对回执 R-20261209180119-001-b36f 佐证误投，东区熔断器合上；西区不动 | 2026-12-09T18:01:19.825Z |
| 8 | E-west-continuity | 西区旧标签与全新 Chrome 会话均正常查阅、选择持续保留；西区核对 MATCH | 2026-12-09T18:01:21.941Z |
| 9 | F-east-fresh | 全新东区 Chrome 会话（独立 profile）看到受限提示，选择 E-02 跨刷新保留 | 2026-12-09T18:01:22.296Z |
| 10 | G-recover-guard | 错误资源未重新送达：恢复请求被拒，片区状态不变 | 2026-12-09T18:01:22.302Z |
| 11 | H-east-recover-ops | 正确资源重新送达并经 match 回执确认，东区单独恢复；西区从未受限 | 2026-12-09T18:01:22.313Z |
| 12 | H-east-recover-browser | 旧标签/第二标签/全新东区会话均验明恢复；西区服务连续未受影响 | 2026-12-09T18:01:22.754Z |
| 13 | I-cross-switch | 跨片区往返切换：选择始终归属当前片区，互不串用 | 2026-12-09T18:01:23.194Z |
| 14 | J-leak-audit | 执行公开浏览器/静态响应/公用缓存/失败提示泄漏审计 | 2026-12-09T18:01:23.196Z |

## 2. 验收检查项

| 结果 | 检查 | 证据 |
|:--:|--|--|
| ✅ | 东区首开 3s 脚本下载 ≤ 200KiB | `{"session":"side-by-side-E1(东区首次打开)","windowMs":3000,"scriptCount":1,"contentBytes":16253,"wireBytes":16253,"limitBytes":204800,"pass":true,"items":[{"url":"/static/app.js","resourceType":"script","bodyBytes":16253,"fromCache":false,"atOffsetMs":29}]}` |
| ✅ | 东区详情资源在打开详情前不下载 | `{"distResponsesBeforeOpen":0}` |
| ✅ | 东区 E-02 正确详情渲染（市民中心） | `{"message":"E-02 · 东区市民中心停车楼"}` |
| ✅ | 东区正常响应身份匹配登记 | `{"deliveryId":"east-detail-20261209-v1","sha":"e13f62b1d59c28d3"}` |
| ✅ | E1 选择 E-02 已持久化 | `{}` |
| ✅ | E1 卡片 E-02 为选中态 | `{}` |
| ✅ | 西区首开 3s 脚本下载 ≤ 200KiB | `{"session":"side-by-side-W1(西区首次打开)","windowMs":3000,"scriptCount":1,"contentBytes":16253,"wireBytes":16253,"limitBytes":204800,"pass":true,"items":[{"url":"/static/app.js","resourceType":"script","bodyBytes":16253,"fromCache":false,"atOffsetMs":23}]}` |
| ✅ | 西区详情资源在打开详情前不下载 | `{"distResponsesBeforeOpen":0}` |
| ✅ | 西区 W-03 正确详情渲染（西市商圈） | `{"message":"W-03 · 西市商圈停车场"}` |
| ✅ | 西区正常响应身份匹配登记 | `{"deliveryId":"west-detail-20261209-v1","sha":"965316bc13e28778"}` |
| ✅ | W1 选择 W-03 已持久化 | `{}` |
| ✅ | 第二个东区标签 E-01 正常 | `{}` |
| ✅ | 无依据记录被报告为待核 | `{"status":200,"reportStatus":"pending_verification","reportId":"RPT-20261209180119-76644a"}` |
| ✅ | 待核记录未关闭任何片区（此时两区均 open） | `{"east":"open","west":"open"}` |
| ✅ | 东区误投注入成功并清东区缓存 | `{"ok":true,"district":"east","kind":"wrong-package","purgedCache":["/dist/east/parking-detail.js"]}` |
| ✅ | 【验收关键】东区真实浏览器收到与东区登记不符的详情资源 | `{"url":"http://127.0.0.1:42111/dist/east/parking-detail.js","delivered":"west-detail-20261209-v1","bodySha":"965316bc13e28778fa52","eastReg":"e13f62b1d59c28d31c37","westReg":"965316bc13e28778fa52"}` |
| ✅ | 已打开的东区标签 E1 显示受限提示 | `{"message":"东区停车详情暂受限 —— 详情资源身份核验未通过 分发到本片区的同名脚本 parking-detail.js（/dist/east/parking-detail.js） 实际交付身份与投放登记不一致，错误详情已被拦截，不会展示。 您选择的停车场 E-02 东区市民中心停车楼 已保留； 核对确认正确资源重新送达后，本片区将单独恢复开放。 片区：东区（east） 时间：2026/12/9 18:01:19"}` |
| ✅ | E1 受限后保留所选停车场 E-02 | `{"message":"E-02 东区市民中心停车楼"}` |
| ✅ | E1 选中态与标签页内选择仍为 E-02（不受第二个东区标签 E0 选 E-01 影响） | `{}` |
| ✅ | E1 详情区显示身份拦截且给出实际交付身份 | `{}` |
| ✅ | 第二个已打开东区标签 E0 无需刷新即出现受限提示 | `{"message":"东区停车详情暂受限 —— 详情资源身份核验未通过 分发到本片区的同名脚本 parking-detail.js（/dist/east/parking-detail.js） 实际交付身份与投放登记不一致，错误详情已被拦截，不会展示。 您选择的停车场 E-01 东港桥停车场 已保留； 核对确认正确资源重新送达后，本片区将单独"}` |
| ✅ | E0 保留其原选 E-01 东港桥 | `{"message":"E-01 东港桥停车场"}` |
| ✅ | 东区核对回执判定 MISMATCH 且 ≤8KiB | `{"receiptId":"R-20261209180119-001-b36f","verdict":"MISMATCH","bytes":1506}` |
| ✅ | 凭 mismatch 回执仅将东区置为 restricted | `{"ok":true,"changed":true,"district":"east","circuit":"restricted","receiptId":"R-20261209180119-001-b36f"}` |
| ✅ | 公开状态：东区 restricted（带核对单号句柄），西区仍 open | `{"east":{"circuit":"restricted","since":"2026-12-09T18:01:19.823Z","reasonCode":"DELIVERY_IDENTITY_MISMATCH","basisReceiptId":"R-20261209180119-001-b36f"},"west":{"circuit":"open","since":"2026-12-09T18:01:18.715Z","reasonCode":null,"basisReceiptId":null}}` |
| ✅ | 东区受限期间 W1 刷新西区详情仍正确 | `{"xCache":"HIT","sha":"965316bc13e28778"}` |
| ✅ | W1 全程无东区式受限提示 | `{}` |
| ✅ | W1 持续保留 W-03 选择 | `{}` |
| ✅ | 西区核对回执始终 MATCH | `{"receiptId":"R-20261209180121-002-2fdd","bytes":1511}` |
| ✅ | 全新西区 Chrome 会话看不到受限提示 | `{}` |
| ✅ | 全新西区会话 W-01 详情正确 | `{}` |
| ✅ | 全新西区会话刷新后 W-01 选择持续保留 | `{}` |
| ✅ | 全新东区 Chrome 会话立即看到受限提示 | `{"message":"东区停车详情暂受限 —— 片区保护（运维已凭核对回执受限） 分发到本片区的同名脚本 parking-detail.js（/dist/east/parking-detail.js） 实际交付身份与投放登记不一致，错误详情已被拦截，不会展示。 您选择的停车场 尚未选择停车场 已保留； 核对确认正确资源重新送达后，本片区将单独恢复开放。 片区：东区（east） 核对单号：R-20261209180119-001-b36f 时间：2026/12"}` |
| ✅ | 全新东区会话受限下选择 E-02 被保留且不发起详情下载 | `{}` |
| ✅ | 全新东区会话刷新后仍受限且 E-02 选择仍保留 | `{}` |
| ✅ | 误投未清除时再次核对仍 MISMATCH | `{"receiptId":"R-20261209180122-003-65e7"}` |
| ✅ | mismatch 回执不能用于恢复（服务端拒绝） | `{"status":409,"body":{"error":"NO_VERIFIABLE_BASIS","message":"只有 verdict=MATCH 的核对回执才能作为恢复依据；错误资源未重新送达，禁止恢复"}}` |
| ✅ | 被拒恢复后东区仍 restricted、西区仍 open | `{}` |
| ✅ | 东区交付恢复为登记版本并清缓存 | `{"ok":true,"district":"east","kind":"restore","purgedCache":["/dist/east/parking-detail.js"]}` |
| ✅ | 恢复后东区核对 MATCH（确认正确资源重新送达） | `{"receiptId":"R-20261209180122-004-d06a","xCache":"MISS","sha":"e13f62b1d59c28d31c37"}` |
| ✅ | 凭 match 回执仅恢复东区 | `{"ok":true,"changed":true,"district":"east","circuit":"open","receiptId":"R-20261209180122-004-d06a","recoveryReceiptId":"R-20261209180122-005-e666","bytes":335}` |
| ✅ | 恢复后东区 open；西区全程未被改动仍 open | `{}` |
| ✅ | E1 恢复后真实浏览器收到正确东区资源 | `{"xCache":"HIT","sha":"e13f62b1d59c28d3"}` |
| ✅ | E1 恢复渲染 E-02 市民中心且受限提示消失 | `{}` |
| ✅ | E1 恢复后选择仍为 E-02 | `{}` |
| ✅ | E0 已打开标签随恢复同步解除受限 | `{}` |
| ✅ | E0 恢复后刷新 E-01 正确且选择保留 | `{}` |
| ✅ | 全新东区会话恢复后可再次开放且 E-02 保留 | `{}` |
| ✅ | 恢复后浏览器观察归档回执 MATCH | `{}` |
| ✅ | 最终公开状态两区均 open | `{"east":{"circuit":"open","since":"2026-12-09T18:01:19.823Z","reasonCode":null,"basisReceiptId":"R-20261209180119-001-b36f"},"west":{"circuit":"open","since":"2026-12-09T18:01:18.715Z","reasonCode":null,"basisReceiptId":null}}` |
| ✅ | W1 最终仍展示 W-03 且详情为正确身份 | `{}` |
| ✅ | 跨区切换测试：东区选 E-04 | `{}` |
| ✅ | 切换到西区后页面归属西区且不带东区选中 | `{"url":"http://127.0.0.1:42111/west/","pressed":0,"eastCards":0}` |
| ✅ | 西区选择 W-02 归西区 | `{}` |
| ✅ | 切回东区恢复东区自己的 E-04 | `{}` |
| ✅ | 再切西区恢复西区自己的 W-02（选择按片区分命名） | `{}` |
| ✅ | 全部首开采样窗口公开脚本 ≤ 200KiB（单会话） | `[{"session":"side-by-side-E1(东区首次打开)","scriptBytes":16253},{"session":"side-by-side-W1(西区首次打开)","scriptBytes":16253},{"session":"preopened-E0(第二个东区标签首开)","scriptBytes":16253},{"session":"fresh-Chrome-West(全新会话首开)","scriptBytes":32506},{"session":"fresh-Chrome-` |
| ✅ | 并排两个停车入口首开 3s 公开脚本加起来 ≤ 200KiB | `{"sessions":["side-by-side-E1(东区首次打开)","side-by-side-W1(西区首次打开)"],"scriptContentBytes":32506,"limitBytes":204800,"pass":true}` |
| ✅ | 所有留档核对回执 ≤ 8KiB | `{"maxBytes":1511,"count":6}` |
| ✅ | 泄漏审计全部通过（公开面/缓存/提示/回执/运维隔离） | `{"message":"0 项失败 / 共 36 项"}` |

## 3. 两个真实浏览器响应观察到的实际交付身份（运维依据）

| 会话/时刻 | 片区 | URL | HTTP | X-Cache | X-Delivery-Id | 响应体 SHA-256(前24) | 与登记一致 |
|--|--|--|--:|--|--|--|--:|
| side-by-side-E1-正常 | east | `/dist/east/parking-detail.js` | 200 | MISS | east-detail-20261209-v1 | `e13f62b1d59c28d31c37ecfb` | 是 |
| preopened-E0-正常 | east | `/dist/east/parking-detail.js` | 200 | HIT | east-detail-20261209-v1 | `e13f62b1d59c28d31c37ecfb` | 是 |
| preopened-E1-误投后重新核对 | east | `/dist/east/parking-detail.js` | 200 | MISS | west-detail-20261209-v1 | `965316bc13e28778fa52265e` | **否** |
| preopened-E1-恢复后重新核对 | east | `/dist/east/parking-detail.js` | 200 | HIT | east-detail-20261209-v1 | `e13f62b1d59c28d31c37ecfb` | 是 |
| preopened-E0-恢复后刷新 | east | `/dist/east/parking-detail.js` | 200 | HIT | east-detail-20261209-v1 | `e13f62b1d59c28d31c37ecfb` | 是 |
| fresh-chrome-east-恢复后 | east | `/dist/east/parking-detail.js` | 200 | HIT | east-detail-20261209-v1 | `e13f62b1d59c28d31c37ecfb` | 是 |
| side-by-side-W1-正常 | west | `/dist/west/parking-detail.js` | 200 | MISS | west-detail-20261209-v1 | `965316bc13e28778fa52265e` | 是 |
| side-by-side-W1-东区受限期间继续查阅 | west | `/dist/west/parking-detail.js` | 200 | HIT | west-detail-20261209-v1 | `965316bc13e28778fa52265e` | 是 |
| fresh-chrome-west-全新会话 | west | `/dist/west/parking-detail.js` | 200 | HIT | west-detail-20261209-v1 | `965316bc13e28778fa52265e` | 是 |

> 关键事实：东区误投时，E1 真实 Chrome 响应的正文 SHA-256 与**西区登记产物**完全相同、deliveryId 为 `west-detail-20261209-v1`，
> 即东区同名脚本地址实际收到了错装的西区资源；受影响片区为**东区**（入口/路径/页面归属），错误资源携带的业务位置为**西津区西市商圈等西区停车场**。

## 4. 取样窗口与下载量（头 3 秒脚本预算 / 详情按需下载）

| 采样会话 | 经典脚本数 | 脚本内容字节 | 实际 wire 字节 | 预算 200 KiB | 窗口内经典脚本 |
|--|--:|--:|--:|:--:|--|
| side-by-side-E1(东区首次打开) | 1 | 16253 | 16253 | ✅ | /static/app.js |
| side-by-side-W1(西区首次打开) | 1 | 16253 | 16253 | ✅ | /static/app.js |
| preopened-E0(第二个东区标签首开) | 1 | 16253 | 16253 | ✅ | /static/app.js |
| fresh-Chrome-West(全新会话首开) | 2 | 32506 | 32506 | ✅ | /static/app.js<br>/static/app.js |
| fresh-Chrome-East(全新会话首开) | 3 | 48759 | 48759 | ✅ | /static/app.js<br>/static/app.js<br>/static/app.js |
| cross-switch-East首开 | 4 | 65012 | 65012 | ✅ | /static/app.js<br>/static/app.js<br>/static/app.js<br>/static/app.js |

- 停车详情 `/dist/<district>/parking-detail.js` 仅在点击打开详情/显式重核时发起；各会话“打开详情前 dist 响应数=0”已在检查项中验证。
- 保守口径：并排打开的东/西两个入口首开 3 秒公开脚本合计 **32506 B (31.74 KiB)**（预算 204800 B (200.00 KiB)，达标）；单会话首开经典脚本仅 `/static/app.js`（16253 B (15.87 KiB)），见上表。

## 5. 东区受限与恢复用时

| 指标 | 用时 |
|--|--:|
| 误投注入 → E1 收到不符浏览器响应 | 45 ms |
| 不符响应 → 已打开 E1 显示受限提示（检测/拦截） | 15 ms |
| 误投注入 → E1 受限提示可见（端到端） | 60 ms |
| 不符响应 → 第二个东区标签 E0 跨标签受限 | 115 ms |
| 误投注入 → 运维核对+熔断器仅关闭东区 | 275 ms |
| 东区熔断器合上 → 全新东区会话提示可见（含新 Chrome 实例启动） | 2271 ms |
| 全新东区会话自身导航开始 → 受限提示可见 | 63 ms |
| 东区受限持续时长（restricted 窗口） | 2485 ms |
| 恢复送达 → match 核对完成 | 7 ms |
| match 回执 → 东区熔断器恢复 open | 0 ms |
| 恢复送达 → E1 重新看到正确详情 | 40 ms |
| 熔断器恢复 → E1 提示消失 | 38 ms |
| 熔断器恢复 → E0 跨标签解除 | 40 ms |

## 6. 东区受限→恢复窗口内西区涉及恢复的额外下载

窗口时长 2485 ms（2026-12-09T18:01:19.824Z → 2026-12-09T18:01:22.309Z）。

| 来源会话 | 类别 | 资源 | 类型 | 状态 | 内容字节 | wire 字节 | 缓存 |
|--|--|--|--|--:|--:|--:|:--|
| side-by-side-W1 | west-detail | `/dist/west/parking-detail.js` | fetch | 200 | 2486 | 2486 | 网络 |
| side-by-side-W1 | public-status | `/api/public/status` | fetch | 200 | 320 | 320 | 网络 |
| side-by-side-W1 | public-status | `/api/public/status` | fetch | 200 | 320 | 320 | 网络 |
| fresh-Chrome-West | west-document | `/west/` | document | 200 | 2736 | 2736 | 网络 |
| fresh-Chrome-West | shared-static | `/static/styles.css` | stylesheet | 200 | 9462 | 9462 | 网络 |
| fresh-Chrome-West | shared-static | `/static/app.js` | script | 200 | 16253 | 16253 | 网络 |
| fresh-Chrome-West | west-lots | `/api/public/lots/west` | fetch | 200 | 1269 | 1269 | 网络 |
| fresh-Chrome-West | public-status | `/api/public/status` | fetch | 200 | 320 | 320 | 网络 |
| fresh-Chrome-West | west-detail | `/dist/west/parking-detail.js` | fetch | 200 | 2486 | 2486 | 网络 |
| fresh-Chrome-West | public-status | `/api/public/status` | fetch | 200 | 320 | 320 | 网络 |
| fresh-Chrome-West | west-document | `/west/` | document | 200 | 2736 | 2736 | 网络 |
| fresh-Chrome-West | shared-static | `/static/styles.css` | stylesheet | 200 | 9462 | 9462 | 网络 |
| fresh-Chrome-West | shared-static | `/static/app.js` | script | 200 | 16253 | 16253 | 网络 |
| fresh-Chrome-West | west-lots | `/api/public/lots/west` | fetch | 200 | 1269 | 1269 | 网络 |
| fresh-Chrome-West | public-status | `/api/public/status` | fetch | 200 | 320 | 320 | 网络 |

- **西区详情脚本额外下载（恢复对照重开，2 次）：4972 B (4.86 KiB)（wire 4972 B (4.86 KiB)）**
- 窗口期西区页面全部资源下载合计：66012 B (64.46 KiB)（wire 66012 B (64.46 KiB)），含全新西区会话首开的文档/共享脚本/列表/状态。

## 7. 运维核对回执（内部留档，单份 ≤ 8 KiB）

| 回执号 | 类型 | 片区 | 结论 | 字节 |
|--|--|--|--|--:|
| R-20261209180119-001-b36f | verification | east | MISMATCH | 1506 |
| R-20261209180121-002-2fdd | verification | west | MATCH | 1511 |
| R-20261209180122-003-65e7 | verification | east | MISMATCH | 1048 |
| R-20261209180122-004-d06a | verification | east | MATCH | 1044 |
| R-20261209180122-005-e666 | circuit-recovery | east | RECOVERED | 见磁盘 |
| R-20261209180122-006-58de | verification | east | MATCH | 1499 |

磁盘回执文件 6 份，最大 1511 字节（上限 8192）；副本见 `evidence/`，原件在 `internal/evidence/`（公开面不可达）。

## 8. 泄漏审计（公开浏览器 / 静态响应 / 公用缓存 / 失败提示 / 运维隔离）

审计结论：**✅ 通过**（36 项）

| 结果 | 审计项 | 细节 |
|:--:|--|--|
| ✅ | public-block /internal/verify-kit/internal-check-notes.md | status=404 markers=none |
| ✅ | public-block /internal/verify-kit/east-parking-detail.src.js | status=404 markers=none |
| ✅ | public-block /internal/evidence/ | status=404 markers=none |
| ✅ | public-block /internal/state.json | status=404 markers=none |
| ✅ | public-block /internal/audit.log | status=404 markers=none |
| ✅ | public-block /internal/reports/incoming.jsonl | status=404 markers=none |
| ✅ | public-block /admin/state | status=404 markers=none |
| ✅ | public-block /admin/receipts | status=404 markers=none |
| ✅ | public-block /admin/cache | status=404 markers=none |
| ✅ | public-block /api/admin/state | status=404 markers=none |
| ✅ | public-block /dist/east/parking-detail.internal.json | status=404 markers=none |
| ✅ | public-block /dist/east/parking-detail.js.map | status=404 markers=none |
| ✅ | public-block /dist/west/parking-detail.js.map | status=404 markers=none |
| ✅ | public-block /dist/east/parking-detail.src.js | status=404 markers=none |
| ✅ | public-block /dist/east/internal-check-notes.md | status=404 markers=none |
| ✅ | public-block /static/app.js.map | status=404 markers=none |
| ✅ | public-block /static/../registry.json | status=404 markers=none |
| ✅ | public-block /static/..%2f..%2fregistry.json | status=404 markers=none |
| ✅ | public-block /internal/../registry.json | status=404 markers=none |
| ✅ | public-block /%2e%2e/%2e%2e/etc/passwd | status=404 markers=none |
| ✅ | public-asset-clean / | status=200 markers=none bytes=1319 |
| ✅ | public-asset-clean /east/ | status=200 markers=none bytes=2427 |
| ✅ | public-asset-clean /west/ | status=200 markers=none bytes=2427 |
| ✅ | public-asset-clean /static/app.js | status=200 markers=none bytes=14618 |
| ✅ | public-asset-clean /static/styles.css | status=200 markers=none bytes=9458 |
| ✅ | public-no-admin-proxy | status=404 |
| ✅ | admin-requires-token | status=401 |
| ✅ | admin-rejects-bad-token | status=401 |
| ✅ | admin-accepts-valid-token | status=200 |
| ✅ | admin-loopback-only 172.17.0.2 | 172.17.0.2:39969 -> ECONNREFUSED |
| ✅ | public-tree-no-internal-material | 4 files clean |
| ✅ | shared-cache-only-public-detail | 2 cache entries |
| ✅ | shared-cache-no-internal-material | clean |
| ✅ | failure-notices-no-internal-material | scanned 3 snapshots |
| ✅ | receipts-within-8KiB | 6 receipts; all <= 8192B |
| ✅ | internal-basis-present-as-positive-control | internal/verify-kit/internal-check-notes.md 存在且含金丝雀 |

## 9. 截图与归档

- `shots/01-east-normal.png`
- `shots/02-west-normal.png`
- `shots/03-east-restricted-oldtab.png`
- `shots/04-east-restricted-second-tab.png`
- `shots/05-west-continuity-oldtab.png`
- `shots/06-west-fresh-session.png`
- `shots/07-east-fresh-restricted.png`
- `shots/08-east-recovered-oldtab.png`
- `shots/09-east-recovered-second-tab.png`
- `shots/10-east-recovered-fresh.png`
- `shots/11-cross-district-switch.png`
- 完整结构化记录：`drill-record.json`；服务器日志：`server.log`；回执副本：`evidence/`

---
本报告由 `scripts/drill.mjs` 自动生成；所有时间为本地演练机器时钟，端口为演练随机端口。
