import { validRing, type Point, type Point3 } from './siteDesign'
import type { CadEntity } from './siteRegistration'

export const cadLayers = [
  { code: 'TERRAIN_POINT', label: '地形点', geometry: '带高程的点' },
  { code: 'CONTOUR', label: '等高线', geometry: '带高程的等高线' },
  { code: 'ROOF', label: '屋面', geometry: '闭合轮廓' },
  { code: 'MODULE', label: '组件', geometry: '闭合轮廓' },
  { code: 'SPLIT_LINE', label: '分割线', geometry: '线或多段线' },
  { code: 'OBSTACLE', label: '障碍物', geometry: '闭合轮廓' },
] as const

export type CadLayer = typeof cadLayers[number]['code']
export type CadLayerObject = { layer: CadLayer; points: Point3[]; closed: boolean; hasZ: boolean }

export function definedCadLayer(name: string): CadLayer | undefined {
  const trimmed = name.trim()
  return cadLayers.find(({ code, label }) => code === trimmed.toUpperCase() ||
    label === trimmed || `${label}图层` === trimmed)?.code
}

export function placeCadObject(entity: CadEntity, layer: CadLayer, transform: (point: Point) => Point,
  elevationScale: number, elevationOffset: number): CadLayerObject | undefined {
  if (entity.points.some(point => !point.every(Number.isFinite))) return
  const points = entity.points.map(([x, y, z]): Point3 =>
    [...transform([x, y]), entity.hasZ ? z * elevationScale + elevationOffset : 0])
  if (points.some(point => !point.every(Number.isFinite))) return
  const hasZ = entity.hasZ
  if (layer === 'TERRAIN_POINT') return points.length === 1 && hasZ ? { layer, points, closed: false, hasZ } : undefined
  if (points.length < 2 || !points.some(([x, y]) => x !== points[0][0] || y !== points[0][1])) return
  if (layer === 'CONTOUR' && (!hasZ || points.some(([, , z]) => Math.abs(z - points[0][2]) > 0.001))) return
  const closed = points.length >= 4 &&
    Math.hypot(points[0][0] - points.at(-1)![0], points[0][1] - points.at(-1)![1]) <= 0.001
  if (closed) points.pop()
  if (layer === 'ROOF' || layer === 'MODULE' || layer === 'OBSTACLE') {
    if (!closed || points.length > 1000 || !validRing(points.map(([x, y]) => [x, y]))) return
  }
  return { layer, points, closed, hasZ }
}
