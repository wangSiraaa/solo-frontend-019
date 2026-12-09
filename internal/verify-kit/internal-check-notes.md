# 内部核对材料 — 双片区停车详情分发

> 密级：内部核对专用（INTERNAL ONLY）。本目录不得进入公开静态根、不得被公用缓存收录、不得出现在失败提示中。
> 金丝雀标记：`INTERNAL-CANARY-9f3a2b7c4e`（泄漏审计用，公开任何响应/缓存/提示中出现即判泄漏）。

## 投放登记核对口径

- 两个片区共用静态资源分发域（同一 origin），详情脚本**同名** `parking-detail.js`。
- 身份不能只看文件名，必须同时核对：片区路径（`/dist/<district>/`）、`X-Delivery-Id`、
  响应体 SHA-256 与 `registry.json` 中该片区登记指纹。
- 东区登记产物：`releases/east/registered/parking-detail.js`，deliveryId `east-detail-20261209-v1`。
- 西区登记产物：`releases/west/registered/parking-detail.js`，deliveryId `west-detail-20261209-v1`。
- 演练设定的东区误投包 `releases/east/wrong/parking-detail.js` 与西区登记产物字节一致
  （SHA-256 `965316bc13e28778fa52265e10931133b576c853373dc8194335738437fd8b73`），
  用于复现“同名脚本 + 共享分发域 + 跨片区错装”。

## 历史泄漏教训（公开分发曾在额外资源响应中给出内部核对材料）

- 旧分发配置曾为东区额外挂出 `/dist/east/parking-detail.internal.json` 与
  `/dist/east/parking-detail.js.map`，响应体包含本文件所在核对清单与未压缩源映射，
  导致公开浏览器直接拿到内部源资料。
- 现行约束：公开服务只路由 `public/` 与 `/dist/<district>/parking-detail.js`；
  不存在任何 `.map`、`.internal.*`、`/internal/` 路由；公用缓存只缓存公开详情响应；
  受限提示只给片区、原因码、核对单号与保留的车位，不给内部路径/源码/回执正文。

## 处置原则

1. 任何片区出现身份不符 → 只对该片区执行受限（circuit=restricted），禁止全站下线。
2. 没有可核依据（无回执号/无哈希/无可复查响应）的记录 → 登记为“待核”，不触发任何片区关闭。
3. 恢复只作用于重新送达正确资源、且有 match 核对回执的片区。
4. 每次核对生成 ≤ 8 KiB 的回执，留档于 `internal/evidence/`，仅经回环运维面（带令牌）或本机文件复查。
