import type { RoofArraySettings } from './roofArraySettings'
import type { EnergyFacility, EnergyFacilityModel } from '@/types'
import type { ParkBuilding } from './park'
import { equipmentModel } from './equipment'

export type PlanPoint = { x: number; z: number }
export type Facade = 'wall' | 'windows' | 'glass'
export type RoofLine = { a: PlanPoint; b: PlanPoint; kind: 'ridge' | 'division' }
export type RoofObject = { id: string; kind: 'vent' | 'obstacle'; points: PlanPoint[]; height: number }
export type Parapet = { edge: number; height: number; thickness: number }
export interface DetailedBuilding {
  id: string
  name: string
  kind: ParkBuilding['kind']
  zoneId: string
  footprint: PlanPoint[]
  floors: number
  floorHeight: number
  baseY: number
  facades: Facade[]
  lines: RoofLine[]
  heights: Record<string, number>
  parapets: Parapet[]
  objects: RoofObject[]
  panels: EnergyFacility[]
  array?: RoofArraySettings
  module: EnergyFacilityModel & { capacityKw: number }
}
export type RoofFace = { id: string; points: PlanPoint[]; height: (p: PlanPoint) => number; dx: number; dz: number }
export type Roof = { faces: RoofFace[]; vertices: PlanPoint[]; error?: string }

const eps = 0.001
export const pointKey = (p: PlanPoint) => `${Math.round(p.x / eps)},${Math.round(p.z / eps)}`
export const distance = (a: PlanPoint, b: PlanPoint) => Math.hypot(a.x - b.x, a.z - b.z)
export const edges = (p: PlanPoint[]) => p.map((a, i) => [a, p[(i + 1) % p.length]] as const)
const cross = (a: PlanPoint, b: PlanPoint, c: PlanPoint) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)
export const polygonArea = (p: PlanPoint[]) => edges(p).reduce((sum, [a,b]) => sum + a.x * b.z - b.x * a.z, 0) / 2
export function projectToEdge(p: PlanPoint, a: PlanPoint, b: PlanPoint) {
  const length = distance(a, b)
  const t = length < eps ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / length ** 2))
  return { x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) }
}
const onEdge = (p: PlanPoint, a: PlanPoint, b: PlanPoint) => distance(p, projectToEdge(p, a, b)) < eps
export function contains(poly: PlanPoint[], p: PlanPoint) {
  let inside = false
  for (const [a,b] of edges(poly)) {
    if (onEdge(p, a, b)) return true
    if ((a.z > p.z) !== (b.z > p.z) && p.x < a.x + (b.x - a.x) * (p.z - a.z) / (b.z - a.z)) inside = !inside
  }
  return inside
}
function intersection(a: PlanPoint, b: PlanPoint, c: PlanPoint, d: PlanPoint) {
  const det = (b.x - a.x) * (d.z - c.z) - (b.z - a.z) * (d.x - c.x)
  if (Math.abs(det) < 1e-9) return null
  const t = cross(c, d, a) / det
  const p = { x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) }
  return onEdge(p, a, b) && onEdge(p, c, d) ? p : null
}
export function validPolygon(points: PlanPoint[]) {
  if (points.length < 3 || !points.every(p => Number.isFinite(p.x) && Number.isFinite(p.z)) || Math.abs(polygonArea(points)) < 0.05) return false
  const sides = edges(points)
  return sides.every(([a,b], i) => distance(a,b) > 0.02 && sides.every(([c,d], j) => {
    if (i === j) return true
    if (Math.abs(i-j) === 1 || Math.abs(i-j) === sides.length - 1) {
      const shared = b === c || b === d ? b : a
      return !onEdge(shared === a ? b : a, c, d) && !onEdge(shared === c ? d : c, a, b)
    }
    return !intersection(a,b,c,d) && !onEdge(a,c,d) && !onEdge(b,c,d) && !onEdge(c,a,b) && !onEdge(d,a,b)
  }))
}
function segmentParts(a: PlanPoint, b: PlanPoint, sides: ReturnType<typeof edges>) {
  return [a, b, ...sides.flatMap(([c,d]) => [c, d, intersection(a,b,c,d)].filter((p): p is PlanPoint => p != null && onEdge(p,a,b)))]
    .sort((p,q) => distance(a,p) - distance(a,q))
}
function segmentInside(poly: PlanPoint[], a: PlanPoint, b: PlanPoint) {
  const points = segmentParts(a,b,edges(poly))
  return points.every((p,i) => contains(poly,p) && (!i || contains(poly, { x: (p.x + points[i-1].x)/2, z: (p.z + points[i-1].z)/2 })))
}
export function fits(poly: PlanPoint[], outline: PlanPoint[]) {
  return edges(outline).every(([a,b]) => segmentInside(poly,a,b))
}
export function roofGeometry(building: DetailedBuilding): Roof {
  const { footprint, lines, heights } = building
  if (!validPolygon(footprint)) return { faces: [], vertices: [], error: '建筑轮廓需要闭合且不能自交' }
  const sides = [...edges(footprint), ...lines.map(({a,b}) => [a,b] as const)]
  const points = new Map<string, PlanPoint>()
  const adjacent = new Map<string, Set<string>>()
  for (const [a,b] of sides) {
    const keys = [...new Set(segmentParts(a,b,sides).map(p => {
      const key = pointKey(p)
      if (!points.has(key)) points.set(key,p)
      if (!adjacent.has(key)) adjacent.set(key,new Set())
      return key
    }))]
    for (let i=1; i<keys.length; i++) {
      adjacent.get(keys[i-1])!.add(keys[i])
      adjacent.get(keys[i])!.add(keys[i-1])
    }
  }
  const vertices = [...points.values()]
  const fail = (error: string): Roof => ({ faces: [], vertices, error })
  if (lines.some(({a,b}) => distance(a,b) < 0.02 || !segmentInside(footprint,a,b))) return fail('屋脊与分区线须位于建筑轮廓内')
  const ordered = new Map([...adjacent].map(([key, neighbors]) => {
    const p = points.get(key)!
    const angle = (k: string) => Math.atan2(points.get(k)!.z-p.z,points.get(k)!.x-p.x)
    return [key,[...neighbors].sort((a,b) => angle(a)-angle(b))] as const
  }))
  const visited = new Map<string, number>()
  const faces: RoofFace[] = []
  const used = new Set<string>()
  let covered = 0
  const elevation = (p: PlanPoint) => (heights[pointKey(p)] ?? 0) + building.floors * building.floorHeight
  for (const [start, neighbors] of ordered) for (const end of neighbors) {
    if (visited.has(`${start}:${end}`)) continue
    const ring: string[] = []
    let a = start, b = end
    while (!visited.has(`${a}:${b}`)) {
      visited.set(`${a}:${b}`, faces.length)
      ring.push(a)
      const next = ordered.get(b)!
      ;[a,b] = [b,next[(next.indexOf(a)+next.length-1)%next.length]]
    }
    const polygon = ring.map(k => points.get(k)!)
    const size = polygonArea(polygon)
    if (size <= eps) continue
    if (new Set(ring).size !== ring.length) return fail('屋面线包含悬空端点，请连接屋檐或其他屋面线')
    ring.forEach(k => used.add(k))
    const p = polygon[0], q = polygon[1], r = polygon.find(v => Math.abs(cross(p,q,v)) > eps)
    if (!r) return fail('屋面分区面积过小')
    const determinant = cross(p,q,r)
    const hp = elevation(p), hq = elevation(q)-hp, hr = elevation(r)-hp
    const dx = (hq*(r.z-p.z)-hr*(q.z-p.z))/determinant
    const dz = (hr*(q.x-p.x)-hq*(r.x-p.x))/determinant
    const height = (v: PlanPoint) => hp + dx*(v.x-p.x) + dz*(v.z-p.z)
    const id = [...ring].sort().join('/')
    if (!polygon.every(v => Number.isFinite(elevation(v)) && Math.abs(elevation(v)-height(v)) < 0.015)) return fail(`屋面 ${faces.length+1} 的顶点不共面`)
    faces.push({ id, points: polygon, height, dx, dz })
    covered += size
  }
  if (Math.abs(covered - Math.abs(polygonArea(footprint))) > 0.02 || used.size !== points.size) return fail('屋面分区须连通并完整覆盖建筑')
  return { faces, vertices }
}

export function overlaps(a: PlanPoint[], b: PlanPoint[]) {
  return a.some(p => contains(b,p)) || b.some(p => contains(a,p)) ||
    edges(a).some(([p,q]) => edges(b).some(([r,s]) => intersection(p,q,r,s)))
}
export function parapetOutline(building: DetailedBuilding, wall: Parapet) {
  const side = edges(building.footprint)[wall.edge]
  if (!side) return []
  const [a,b] = side
  const d = wall.thickness / distance(a,b) * Math.sign(polygonArea(building.footprint))
  const dx = -(b.z-a.z)*d, dz = (b.x-a.x)*d
  return [a,b,{x:b.x+dx,z:b.z+dz},{x:a.x+dx,z:a.z+dz}]
}
export function separation(a: PlanPoint[], b: PlanPoint[]) {
  let space = Infinity
  for (const [p, q] of edges(a)) for (const [r, s] of edges(b)) {
    if (intersection(p, q, r, s)) return 0
    space = Math.min(space, distance(p, projectToEdge(p,r,s)), distance(q, projectToEdge(q,r,s)),
      distance(r, projectToEdge(r,p,q)), distance(s, projectToEdge(s,p,q)))
  }
  return space
}

export function panelOutline(center: PlanPoint, width: number, depth: number, yaw: number): PlanPoint[] {
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const w = width / 2, d = depth / 2
  return [[-w,-d], [w,-d], [w,d], [-w,d]].map(([u, v]) => ({
    x: center.x + u*c - v*s, z: center.z + u*s + v*c,
  }))
}

export function panelPlacement(building: DetailedBuilding, roof: Roof, panel: EnergyFacility, center: PlanPoint, setback: number) {
  const face = roof.faces.find(f => contains(f.points, center))
  const model = equipmentModel(panel, 'roof')
  const mount = panel.roofMount
  const slope = face ? Math.hypot(face.dx, face.dz) : 0
  const tilt = mount ? mount.tilt * Math.PI / 180 : Math.atan(slope)
  // Yaw is the existing renderer's rotation. Compass azimuth points downslope.
  const yaw = mount ? (mount.azimuth - 180) * Math.PI / 180 :
    face && slope ? Math.atan2(face.dx, -face.dz) : panel.rotationDeg * Math.PI / 180
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const sinTilt = Math.sin(tilt), cosTilt = Math.cos(tilt)
  const w = model.widthM / 2
  const d = (model.depthM * cosTilt + model.heightM * sinTilt) / 2
  const outline = panelOutline(center, 2*w, 2*d, yaw)
  const clearOf = (shape: PlanPoint[]) => !overlaps(outline, shape) &&
    (!mount?.obstacleGap || separation(outline, shape) + eps >= mount.obstacleGap)
  const valid = !!face && fits(face.points, outline) && separation(outline, building.footprint) + eps >= (mount?.edge ?? setback) &&
    building.objects.every(object => clearOf(object.points)) &&
    building.parapets.every(wall => clearOf(parapetOutline(building, wall)))
  const surfaceElevation = face ? building.baseY + face.height(center) : undefined
  const slopeX = face?.dx ?? 0, slopeZ = face?.dz ?? 0
  // Lift the lowest point of the module underside above the roof plane.
  const slopeAcross = slopeX*c + slopeZ*s
  const slopeDown = -slopeX*s + slopeZ*c
  const lift = Math.abs(slopeAcross)*w + Math.abs(sinTilt + slopeDown*cosTilt)*model.depthM/2 +
    Math.abs(cosTilt - slopeDown*sinTilt)*model.heightM/2
  return { outline, valid, width: 2*w, depth: 2*d, faceId: face?.id, pitch: tilt*180/Math.PI, yaw: yaw*180/Math.PI,
    surfaceElevation, slopeX, slopeZ, elevation: surfaceElevation == null ? undefined :
      surfaceElevation + (mount ? mount.height + lift : 0.28 + model.heightM/2) }
}
