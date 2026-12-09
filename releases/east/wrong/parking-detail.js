/*
 * 市政停车查询 - 西区片区详情分发资源（投放登记在册的正确版本）
 * 资源名（与东区同名）: parking-detail.js
 * 分发路径: /dist/west/parking-detail.js
 * 本文件为公开静态分发产物，不含内部核对材料。
 */
window.__PARKING_DETAIL__ = Object.assign(window.__PARKING_DETAIL__ || {}, {
  district: 'west',
  districtName: '西区',
  resourceName: 'parking-detail.js',
  deliveryId: 'west-detail-20261209-v1',
  registeredAt: '2026-12-09T08:00:00Z',
  lots: {
    'W-01': {
      lotId: 'W-01', name: '西津渡停车场', address: '西津区渡口街21号',
      businessArea: '西津渡古渡口景区', openHours: '00:00-24:00',
      total: 150, available: 52, feePerHour: 5,
      levels: [{ level: '地面', total: 90, available: 30 }, { level: '地下B1', total: 60, available: 22 }],
      tags: ['古渡口景区', '新能源充电'], contact: '0571-7700-0101'
    },
    'W-02': {
      lotId: 'W-02', name: '西区人民医院停车楼', address: '西津区健康路66号',
      businessArea: '西区医疗片区', openHours: '00:00-24:00',
      total: 320, available: 28, feePerHour: 4,
      levels: [{ level: 'L1-L4 停车楼', total: 320, available: 28 }],
      tags: ['就医优先', '无障碍车位'], contact: '0571-7700-0202'
    },
    'W-03': {
      lotId: 'W-03', name: '西市商圈停车场', address: '西津区西市街100号',
      businessArea: '西市商圈', openHours: '07:00-24:00',
      total: 420, available: 96, feePerHour: 7,
      levels: [{ level: 'B1', total: 210, available: 40 }, { level: 'B2', total: 210, available: 56 }],
      tags: ['商圈联动', '充电设施'], contact: '0571-7700-0303'
    },
    'W-04': {
      lotId: 'W-04', name: '西山公园停车场', address: '西津区环山北路3号',
      businessArea: '西山公园片区', openHours: '06:00-22:00',
      total: 110, available: 63, feePerHour: 3,
      levels: [{ level: '地面', total: 110, available: 63 }],
      tags: ['公园旁', '周末便民'], contact: '0571-7700-0404'
    },
    'W-05': {
      lotId: 'W-05', name: '西站枢纽P2', address: '西津区站西路9号',
      businessArea: '西站枢纽片区', openHours: '00:00-24:00',
      total: 460, available: 210, feePerHour: 6,
      levels: [{ level: 'P2 地面', total: 200, available: 90 }, { level: 'P2 高架', total: 260, available: 120 }],
      tags: ['高铁换乘', '24小时'], contact: '0571-7700-0505'
    }
  }
});
