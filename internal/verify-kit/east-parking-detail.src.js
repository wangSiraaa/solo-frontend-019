/*
 * INTERNAL ONLY — 东区 parking-detail.js 的内部源版本（未压缩、含核对注释）
 * 金丝雀: INTERNAL-CANARY-9f3a2b7c4e
 * 该文件只保存在 internal/verify-kit/，公开分发、公用缓存、失败提示均不得给出本文件内容。
 * 公开产物由本源经发布步骤生成到 releases/east/registered/parking-detail.js。
 */
const EAST_DETAIL_SOURCE = {
  district: 'east',
  districtName: '东区',
  resourceName: 'parking-detail.js', // 与西区同名 —— 历史误判根源
  deliveryId: 'east-detail-20261209-v1',
  // 内部核对字段：登记指纹由 scripts/build-registry.mjs 计算并写入 registry.json
  registryNote: '核对时以 registry.json 的 sha256 为准，不以文件名为凭',
  lots: [
    { lotId: 'E-01', name: '东港桥停车场', address: '东港区滨江路12号' },
    { lotId: 'E-02', name: '东区市民中心停车楼', address: '东港区政通大道88号' },
    { lotId: 'E-03', name: '东湾商圈地下车库', address: '东港区东湾路6号' },
    { lotId: 'E-04', name: '东湖公园停车场', address: '东港区环湖东路1号' },
    { lotId: 'E-05', name: '东站交通枢纽P1', address: '东港区站前路1号' }
  ]
};

// 发布包装：把数据挂到 window.__PARKING_DETAIL__，供公开页面 fetch 后哈希核验再执行。
module.exports = EAST_DETAIL_SOURCE;
