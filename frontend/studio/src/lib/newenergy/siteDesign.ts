export type Point = [number, number]
export type Point3 = [number, number, number]
export interface RoofFace {
  id: string
  name: string
  ring: Point[]
  holes: Point[][]
  /** Height at the first vertex and rise per metre east and north. */
  plane: [number, number, number] | null
  source: 'satellite' | 'dxf' | 'photo'
  heightSource?: 'drawing' | 'manual'
}
export interface ModuleSpec {
  width: number; length: number; watts: number; voc: number; vmp: number; isc: number; imp: number
  vocCoeff: number; vmpCoeff: number
}
export interface InverterSpec {
  maxVoltage: number; mpptMin: number; mpptMax: number; maxCurrent: number; maxShortCircuit: number
  mppts: number; inputsPerMppt: number; acKw: number
}
export interface Panel { id: string; roofFaceId: string; corners: Point[] }
export interface Circuit { id: string; inverter: number; mppt: number; panelIds: string[] }
export const defaultModule: ModuleSpec = { width: 1.134, length: 2.278, watts: 580, voc: 51,
  vmp: 43, isc: 14.3, imp: 13.5, vocCoeff: -0.25, vmpCoeff: -0.3 }
export const defaultInverter: InverterSpec = { maxVoltage: 1100, mpptMin: 200, mpptMax: 1000, maxCurrent: 32,
  maxShortCircuit: 40, mppts: 8, inputsPerMppt: 2, acKw: 100 }

const cross = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])
const edges = (ring: Point[]) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]] as [Point, Point])
const eps = 1e-7
function pointDistance(p: Point, a: Point, b: Point) {
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)))
  return distance(p, [a[0] + t * dx, a[1] + t * dy])
}
function intersects(a: Point, b: Point, c: Point, d: Point) {
  return (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) ||
    Math.min(pointDistance(a, c, d), pointDistance(b, c, d), pointDistance(c, a, b), pointDistance(d, a, b)) < eps
}
export function area(ring: Point[]) {
  return Math.abs(edges(ring).reduce((sum, [[x, y], [u, v]]) => sum + x * v - y * u, 0)) / 2
}
export function validRing(ring: Point[]) {
  if (ring.length < 3 || ring.some((point) => point.some((v) => !Number.isFinite(v))) || area(ring) < 0.01) return false
  const segments = edges(ring)
  return segments.every(([a, b], i) => distance(a, b) > eps && segments.every(([c, d], j) =>
    j <= i + 1 || (i === 0 && j === segments.length - 1) || !intersects(a, b, c, d)))
}
function contains(ring: Point[], [x, y]: Point) {
  let inside = false
  for (const [[a, b], [c, d]] of edges(ring)) {
    if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) inside = !inside
  }
  return inside
}
function ringsOverlap(a: Point[], b: Point[]) {
  return a.some((p) => contains(b, p)) || b.some((p) => contains(a, p)) ||
    edges(a).some(([p, q]) => edges(b).some(([u, v]) => intersects(p, q, u, v)))
}
export function fits(roof: RoofFace, footprint: Point[], setback: number, others: Panel[] = []) {
  if (!footprint.every((p) => contains(roof.ring, p))) return false
  for (const [a, b] of edges(footprint)) {
    for (const [c, d] of edges(roof.ring)) {
      if (intersects(a, b, c, d) || Math.min(pointDistance(a, c, d), pointDistance(b, c, d),
        pointDistance(c, a, b), pointDistance(d, a, b)) < setback - eps) return false
    }
  }
  return !roof.holes.some((hole) => ringsOverlap(hole, footprint) || !edges(footprint).every(([a, b]) =>
    edges(hole).every(([c, d]) => Math.min(pointDistance(a, c, d), pointDistance(b, c, d),
      pointDistance(c, a, b), pointDistance(d, a, b)) >= setback - eps))) &&
    !others.some((panel) => ringsOverlap(panel.corners, footprint))
}

export function layoutRoof(roof: RoofFace, module: ModuleSpec, options: {
  azimuth: number; gap: number; rowGap: number; setback: number; landscape: boolean; tilt: number
}) {
  if (!roof.plane || !validRing(roof.ring)) return []
  const { azimuth, gap, rowGap, setback, landscape, tilt } = options
  if (![module.width, module.length].every((n) => Number.isFinite(n) && n >= 0.1) ||
    ![gap, rowGap, setback].every((n) => Number.isFinite(n) && n >= 0) ||
    !Number.isFinite(azimuth) || !Number.isFinite(tilt) || tilt < 0 || tilt > 75) throw new Error('请检查排布尺寸及角度')
  const a = azimuth * Math.PI / 180, c = Math.cos(a), s = Math.sin(a)
  const forward = ([x, y]: Point): Point => [x * c - y * s, x * s + y * c]
  const backward = ([x, y]: Point): Point => [x * c + y * s, -x * s + y * c]
  const [width, length] = landscape ? [module.length, module.width] : [module.width, module.length]
  const [, east, north] = roof.plane
  const w = width / Math.hypot(1, east * c - north * s)
  const h = length / Math.hypot(1, east * s + north * c - Math.tan(tilt * Math.PI / 180))
  const ring = roof.ring.map(forward)
  const [xmin, xmax] = [Math.min(...ring.map((p) => p[0])), Math.max(...ring.map((p) => p[0]))]
  const [ymin, ymax] = [Math.min(...ring.map((p) => p[1])), Math.max(...ring.map((p) => p[1]))]
  if ((xmax - xmin) / w * (ymax - ymin) / h > 100000) throw new Error('屋面范围过大，请分区排布')
  const panels: Panel[] = []
  for (let y = ymin + Math.max(setback, 0.001); y + h <= ymax; y += h + Math.max(rowGap, 0.001)) {
    for (let x = xmin + Math.max(setback, 0.001); x + w <= xmax; x += w + Math.max(gap, 0.001)) {
      const corners = ([[x, y], [x + w, y], [x + w, y + h], [x, y + h]] as Point[]).map(backward)
      if (fits(roof, corners, setback)) panels.push({ id: `${roof.id}-${panels.length + 1}`, roofFaceId: roof.id, corners })
    }
  }
  return panels
}

export function planeFromPoints([a, b, c]: [Point3, Point3, Point3], origin: Point): RoofFace['plane'] {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const [ex, ey] = [c[0] - a[0], c[1] - a[1]]
  const denominator = dx * ey - dy * ex
  if (Math.abs(denominator) < eps) return null
  const east = ((b[2] - a[2]) * ey - (c[2] - a[2]) * dy) / denominator
  const north = (dx * (c[2] - a[2]) - ex * (b[2] - a[2])) / denominator
  return [a[2] + (origin[0] - a[0]) * east + (origin[1] - a[1]) * north, east, north]
}
export function heightAt(roof: RoofFace, [x, y]: Point) {
  const [h, east, north] = roof.plane ?? [0, 0, 0]
  return h + (x - roof.ring[0][0]) * east + (y - roof.ring[0][1]) * north
}

export function discontinuousRoofs(roofs: RoofFace[], tolerance = 0.03) {
  const conflicts: string[] = []
  for (const [i, a] of roofs.entries()) {
    if (!a.plane) continue
    for (const b of roofs.slice(i + 1)) {
      if (!b.plane) continue
      const discontinuous = edges(a.ring).some(([p, q]) => edges(b.ring).some(([u, v]) => {
        const shared = (distance(p, u) < 0.025 && distance(q, v) < 0.025) ||
          (distance(p, v) < 0.025 && distance(q, u) < 0.025)
        return shared && [p, q].some((point) => Math.abs(heightAt(a, point) - heightAt(b, point)) > tolerance)
      }))
      if (discontinuous) conflicts.push(`${a.name} 与 ${b.name} 的共享边标高差超过 ${tolerance} m`)
    }
  }
  return conflicts
}

export function splitRoof(roof: RoofFace, from: number, to: number): RoofFace[] {
  const [a, b] = [Math.min(from, to), Math.max(from, to)]
  const midpoint: Point = [(roof.ring[a][0] + roof.ring[b][0]) / 2, (roof.ring[a][1] + roof.ring[b][1]) / 2]
  if (!contains(roof.ring, midpoint)) throw new Error('屋脊连线须位于屋面内部')
  const rings = [roof.ring.slice(a, b + 1), [...roof.ring.slice(b), ...roof.ring.slice(0, a + 1)]]
  if (rings.some((ring) => !validRing(ring)) || roof.holes.some((hole) =>
    edges(hole).some(([p, q]) => intersects(roof.ring[a], roof.ring[b], p, q)))) throw new Error('屋脊会形成无效分片或穿越禁布区')
  return rings.map((ring, i) => ({ ...roof, id: i ? crypto.randomUUID() : roof.id,
    name: `${roof.name} · 坡面 ${i + 1}`, plane: null, heightSource: undefined, ring,
    holes: roof.holes.filter((hole) => contains(ring, hole[0])) }))
}

export function electricalLimits(module: ModuleSpec, inverter: InverterSpec, low: number, high: number) {
  if (Object.entries(module).some(([key, value]) => !Number.isFinite(value) || (!key.endsWith('Coeff') && value <= 0)) ||
    Object.values(inverter).some((value) => !Number.isFinite(value) || value <= 0) ||
    !Number.isInteger(inverter.mppts) || !Number.isInteger(inverter.inputsPerMppt) || !Number.isFinite(low) || !Number.isFinite(high) || low > high) {
    throw new Error('请检查设备铭牌参数和组件温度范围')
  }
  const voltage = (nominal: number, coefficient: number, temp: number) => nominal * (1 + coefficient / 100 * (temp - 25))
  const voc = Math.max(voltage(module.voc, module.vocCoeff, low), voltage(module.voc, module.vocCoeff, high))
  const work = [voltage(module.vmp, module.vmpCoeff, low), voltage(module.vmp, module.vmpCoeff, high)]
  if (Math.min(voc, ...work) <= 0 || inverter.mpptMin >= inverter.mpptMax) throw new Error('电压参数或温度范围不合理')
  return { min: Math.ceil(inverter.mpptMin / Math.min(...work)),
    max: Math.floor(Math.min(inverter.maxVoltage / voc, inverter.mpptMax / Math.max(...work))),
    parallel: Math.min(inverter.inputsPerMppt, Math.floor(inverter.maxCurrent / module.imp), Math.floor(inverter.maxShortCircuit / module.isc)) }
}

export function assignCircuits(panels: Panel[], limits: ReturnType<typeof electricalLimits>, inverter: InverterSpec) {
  if (limits.min > limits.max || limits.parallel < 1) throw new Error('所选设备无法组成合规组串')
  const groups = new Map<string, Panel[]>()
  for (const panel of panels) {
    const group = groups.get(panel.roofFaceId) ?? []
    group.push(panel)
    groups.set(panel.roofFaceId, group)
  }
  const circuits: Circuit[] = []
  let tracker = 0
  for (const group of groups.values()) {
    const quantity = Math.ceil(group.length / limits.max)
    const usable = Math.min(group.length, (group.length >= quantity * limits.min ? quantity : quantity - 1) * limits.max)
    const strings = Math.ceil(usable / limits.max)
    const trackers = new Map<number, { index: number; count: number }>()
    let cursor = 0
    for (let i = 0; i < strings; i++) {
      const size = Math.ceil((usable - cursor) / (strings - i))
      let slot = trackers.get(size)
      if (!slot || slot.count >= limits.parallel) {
        slot = { index: tracker++, count: 0 }
        trackers.set(size, slot)
      }
      circuits.push({ id: `S${circuits.length + 1}`, inverter: Math.floor(slot.index / inverter.mppts) + 1,
        mppt: slot.index % inverter.mppts + 1, panelIds: group.slice(cursor, cursor + size).map(({ id }) => id) })
      slot.count++
      cursor += size
    }
  }
  return circuits
}
