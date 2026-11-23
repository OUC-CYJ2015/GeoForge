export const SERVICE_AREA_ID = 'gf-highway-service-area'

/** 经人工核对的 DWG 样例图层映射，坐标为项目局部米制坐标（X 东、Z 南）。 */
export const SERVICE_AREA_LAYERS = [
  { layer: 'A-BUILDING', kind: 'roof', name: '服务大厅屋顶', x: -43, z: -31, w: 46, d: 24 },
  { layer: 'A-CANOPY', kind: 'carport', name: '小客车停车区与光伏雨棚', x: 21, z: 17, w: 62, d: 13 },
  { layer: 'E-STORAGE', kind: 'ground', name: '东侧储能电站', x: 68, z: -29, w: 32, d: 21 },
] as const

export const SERVICE_AREA_DWG = '服务区总平面.dwg'
export const SERVICE_AREA_STALLS = 20
export const SERVICE_AREA_STALL_WIDTH = 3
export const SERVICE_AREA_CANOPY_HEIGHT = 4.6
