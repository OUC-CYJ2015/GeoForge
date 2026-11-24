export const roofPresets = {
  concrete: { label: '混凝土', tilt: 25, edge: 0.65, obstacleGap: 0.3, height: 0.18, columnGap: 0.055, rowGap: 0.55 },
  steel: { label: '彩钢瓦', tilt: 10, edge: 0.4, obstacleGap: 0.25, height: 0.1, columnGap: 0.035, rowGap: 0.12 },
  ridge: { label: '屋脊坡屋顶', tilt: 15, edge: 0.5, obstacleGap: 0.3, height: 0.12, columnGap: 0.045, rowGap: 0.18 },
  sunroom: { label: '阳光房', tilt: 8, edge: 0.45, obstacleGap: 0.3, height: 0.14, columnGap: 0.05, rowGap: 0.22 },
  awning: { label: '雨棚', tilt: 6, edge: 0.35, obstacleGap: 0.2, height: 0.09, columnGap: 0.035, rowGap: 0.12 },
  carport: { label: '车棚', tilt: 8, edge: 0.35, obstacleGap: 0.2, height: 0.09, columnGap: 0.035, rowGap: 0.15 },
} as const

export type RoofType = keyof typeof roofPresets
export interface RoofArraySettings {
  type: RoofType
  tilt: number
  azimuth: number
  edge: number
  obstacleGap: number
  height: number
  columnGap: number
  rowGap: number
  orientation: 'landscape' | 'portrait'
}

export function roofArrayDefaults(type: RoofType, azimuth = 180): RoofArraySettings {
  const { tilt, edge, obstacleGap, height, columnGap, rowGap } = roofPresets[type]
  return { type, tilt, azimuth, edge, obstacleGap, height, columnGap, rowGap, orientation: 'landscape' }
}
