import { extentFromCenterSize } from '@/lib/geo'

export const SERVICE_AREA_ID = 'gf-highway-service-area'
export const SERVICE_AREA_NAME = '高速公路服务区'
export const SERVICE_AREA_LEGACY_CENTER: [number, number] = [118.93, 31.91]
export const SERVICE_AREA_CENTER: [number, number] = [120.781, 31.377]
export const SERVICE_AREA_PREVIOUS_EXTENT = { west: 120.7705, south: 31.3735, east: 120.7915, north: 31.3805 }
export const SERVICE_AREA_SIZE_KM = 5
export const SERVICE_AREA_EXTENT = extentFromCenterSize(SERVICE_AREA_CENTER, SERVICE_AREA_SIZE_KM, SERVICE_AREA_SIZE_KM)
export const SERVICE_AREA_IMAGERY = '/imagery/yangchenghu-service-area-5km.jpg'
export const SERVICE_AREA_IMAGERY_DETAIL = '6144 × 5280'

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

type Point = [number, number]
export const SERVICE_AREA_LAYOUT = {
  halfWidth: 140,
  mainline: [{ z: -8, direction: -1, width: 8.6 }, { z: 3, direction: 1, width: 8.6 }],
  rampWidth: 5.4,
  loopWidth: 7.4,
  exteriorWidth: 6.2,
  ramps: [
    [[130, -8], [114, -12], [91, -25], [91, -65]],
    [[-90, -65], [-90, -25], [-112, -12], [-131, -8]],
    [[-130, 3], [-114, 9], [-92, 26], [-92, 58]],
    [[90, 58], [90, 29], [112, 9], [131, 3]],
  ] as Point[][],
  loops: [
    [[-90,-65],[-90,-77],[-79,-87],[79,-87],[91,-77],[91,-65],[85,-58],[-82,-58],[-90,-65]],
    [[-92,58],[-92,78],[-81,88],[77,88],[90,77],[90,58],[78,49],[-81,49],[-92,58]],
  ] as Point[][],
  paving: [
    { x: -43, z: -33, w: 58, d: 30 }, { x: 21, z: 32, w: 71, d: 40 },
    { x: -48, z: 65, w: 69, d: 25 }, { x: 20, z: -73, w: 97, d: 20 },
    { x: 56, z: 67, w: 43, d: 28 },
  ],
  truckParking: [{ x: 20, z: -74, count: 14 }, { x: 57, z: 67, count: 7 }],
  landscaping: [
    { x: -52, z: 19, w: 60, d: 15 }, { x: 68, z: 19, w: 24, d: 14 },
    { x: 8, z: -31, w: 31, d: 20 }, { x: -51, z: -72, w: 46, d: 12 },
    { x: 0, z: 70, w: 25, d: 20 },
  ],
  southHall: { x: -48, z: 67, width: 44, depth: 17, height: 6.4 },
  exterior: [[[-91, -79], [-104, -96], [-110, -105]], [[88, 79], [104, 94], [112, 105]]] as Point[][],
  connectors: [
    { path: [[-91, 43], [89, 43]], width: 7.2, height: 0.15 },
    { path: [[-90, -54], [89, -54]], width: 6.2, height: 0.16 },
    { path: [[68, -54], [68, -39.5]], width: 4, height: 0.145 },
    { path: [[-21, -81], [-21, -87]], width: 5.8, height: 0.14 },
    { path: [[65, -81], [65, -87]], width: 5.8, height: 0.14 },
  ] as Array<{ path: Point[]; width: number; height: number }>,
  hallWalkways: [[[-43, -54], [-43, -45]], [[-48, 49], [-48, 56]]] as Point[][],
  crossings: [[-43, -56], [-48, 51], [65, 43]] as Point[],
  lights: { x: [-79, -22, 33, 78], z: [-52, 47, 85] },
  signs: [
    { x: -106, z: 24, label: '服务区入口 →' },
    { x: 103, z: -23, label: '← 服务区入口' },
    { x: 74, z: 55, label: '大车停车区' },
  ],
}
