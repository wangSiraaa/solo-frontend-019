/*
 * 市政停车查询 - 东区片区详情分发资源（投放登记在册的正确版本）
 * 资源名（与西区同名）: parking-detail.js
 * 分发路径: /dist/east/parking-detail.js
 * 本文件为公开静态分发产物，不含内部核对材料。
 */
window.__PARKING_DETAIL__ = Object.assign(window.__PARKING_DETAIL__ || {}, {
  district: 'east',
  districtName: '东区',
  resourceName: 'parking-detail.js',
  deliveryId: 'east-detail-20261209-v1',
  registeredAt: '2026-12-09T08:00:00Z',
  lots: {
    'E-01': {
      lotId: 'E-01', name: '东港桥停车场', address: '东港区滨江路12号',
      businessArea: '东港桥滨江片区', openHours: '00:00-24:00',
      total: 120, available: 34, feePerHour: 5,
      levels: [{ level: '地面', total: 60, available: 18 }, { level: '地下B1', total: 60, available: 16 }],
      tags: ['新能源充电', '无障碍车位'], contact: '0571-8800-0101'
    },
    'E-02': {
      lotId: 'E-02', name: '东区市民中心停车楼', address: '东港区政通大道88号',
      businessArea: '东区政务中心片区', openHours: '06:30-22:00',
      total: 260, available: 71, feePerHour: 4,
      levels: [{ level: 'L1-L3 立体楼', total: 260, available: 71 }],
      tags: ['立体停车', '政务服务直达'], contact: '0571-8800-0202'
    },
    'E-03': {
      lotId: 'E-03', name: '东湾商圈地下车库', address: '东港区东湾路6号',
      businessArea: '东湾商圈', openHours: '07:00-24:00',
      total: 380, available: 12, feePerHour: 8,
      levels: [{ level: 'B1', total: 190, available: 6 }, { level: 'B2', total: 190, available: 6 }],
      tags: ['商圈联动', '夜间优惠'], contact: '0571-8800-0303'
    },
    'E-04': {
      lotId: 'E-04', name: '东湖公园停车场', address: '东港区环湖东路1号',
      businessArea: '东湖公园片区', openHours: '06:00-22:30',
      total: 90, available: 45, feePerHour: 3,
      levels: [{ level: '地面', total: 90, available: 45 }],
      tags: ['公园旁', '大巴位'], contact: '0571-8800-0404'
    },
    'E-05': {
      lotId: 'E-05', name: '东站交通枢纽P1', address: '东港区站前路1号',
      businessArea: '东站枢纽片区', openHours: '00:00-24:00',
      total: 500, available: 188, feePerHour: 6,
      levels: [{ level: 'P1 地面', total: 220, available: 80 }, { level: 'P1 夹层', total: 280, available: 108 }],
      tags: ['高铁换乘', '24小时'], contact: '0571-8800-0505'
    }
  }
});
