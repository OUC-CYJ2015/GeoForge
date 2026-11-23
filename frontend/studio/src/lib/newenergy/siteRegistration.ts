import type { Point, Point3 } from './siteDesign'

export interface CadEntity { id: string; layer: string; hasZ: boolean; points: Point3[] }
export interface Control { source: Point; target: Point }

export function affine([a, b, c]: Control[]) {
  const dx = b.source[0] - a.source[0], dy = b.source[1] - a.source[1]
  const ex = c.source[0] - a.source[0], ey = c.source[1] - a.source[1]
  const det = dx * ey - dy * ex
  if (Math.abs(det) < 1e-8 * Math.max(1, Math.hypot(dx, dy) * Math.hypot(ex, ey))) {
    throw new Error('仿射拟合点共线或距离过近')
  }
  return ([x, y]: Point): Point => {
    const u = x - a.source[0], v = y - a.source[1]
    const p = (u * ey - v * ex) / det, q = (dx * v - dy * u) / det
    return [
      a.target[0] + p * (b.target[0] - a.target[0]) + q * (c.target[0] - a.target[0]),
      a.target[1] + p * (b.target[1] - a.target[1]) + q * (c.target[1] - a.target[1]),
    ]
  }
}

export function registerControls(controls: Control[], method: 'affine' | 'similarity') {
  const count = method === 'affine' ? 3 : 2
  if (controls.length <= count) throw new Error(`需要 ${count} 对拟合点和至少一对独立检查点`)
  for (const [i, point] of controls.entries()) {
    if (controls.slice(0, i).some(({ source, target }) =>
      Math.hypot(source[0] - point.source[0], source[1] - point.source[1]) < 1e-6 ||
      Math.hypot(target[0] - point.target[0], target[1] - point.target[1]) < 1e-6)) {
      throw new Error(`第 ${i + 1} 对控制点与已有点重复`)
    }
  }
  const fit = controls.slice(0, count)
  if (method === 'affine') affine(fit.map(({ source, target }) => ({ source: target, target: source })))
  const transform = method === 'affine' ? affine(fit) : similarity(fit)
  const residuals = controls.slice(count).map(({ source, target }) => {
    const [x, y] = transform(source)
    return Math.hypot(x - target[0], y - target[1])
  })
  return { transform, residuals }
}

export function similarity([a, b]: Control[]) {
  const dx = b.source[0] - a.source[0], dy = b.source[1] - a.source[1]
  const ex = b.target[0] - a.target[0], ey = b.target[1] - a.target[1]
  const divisor = dx * dx + dy * dy
  if (divisor < 1e-12 || Math.hypot(ex, ey) < 1e-6) throw new Error('控制点间距过小')
  const p = (dx * ex + dy * ey) / divisor, q = (dx * ey - dy * ex) / divisor
  return ([x, y]: Point): Point => {
    const u = x - a.source[0], v = y - a.source[1]
    return [a.target[0] + p * u - q * v, a.target[1] + q * u + p * v]
  }
}

export function perspective(controls: Control[]) {
  if (controls.length !== 4) throw new Error('透视配准需要四组控制点')
  const equations = controls.flatMap(({ source: [x, y], target: [u, v] }) => [
    [x, y, 1, 0, 0, 0, -x * u, -y * u, u], [0, 0, 0, x, y, 1, -x * v, -y * v, v],
  ])
  for (let i = 0; i < 8; i++) {
    let pivot = i
    for (let j = i + 1; j < 8; j++) if (Math.abs(equations[j][i]) > Math.abs(equations[pivot][i])) pivot = j
    if (Math.abs(equations[pivot][i]) < 1e-10) throw new Error('控制点共线或重复')
    const swap = equations[i]
    equations[i] = equations[pivot]
    equations[pivot] = swap
    const divisor = equations[i][i]
    equations[i] = equations[i].map((entry) => entry / divisor)
    for (let j = 0; j < 8; j++) {
      if (j === i) continue
      const factor = equations[j][i]
      equations[j] = equations[j].map((value, k) => value - factor * equations[i][k])
    }
  }
  const [a, b, c, d, e, f, g, h] = equations.map((row) => row[8])
  return ([x, y]: Point): Point => [(a * x + b * y + c) / (g * x + h * y + 1), (d * x + e * y + f) / (g * x + h * y + 1)]
}

export function cadRings(entities: CadEntity[], tolerance: number) {
  const pending = entities.filter(({ points }) => points.length >= 2).map((entity) => ({ ...entity, points: [...entity.points] }))
  const result: Array<{ points: Point3[]; ids: string[]; hasZ: boolean; closed: boolean }> = []
  const near = (a: Point3, b: Point3) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= tolerance
  while (pending.length) {
    const { points, id, hasZ } = pending.pop()!
    const chain = { points, ids: [id], hasZ, closed: false }
    while (points.length < 3 || !near(points[0], points.at(-1)!)) {
      const end = points.at(-1)!
      const next = pending.findIndex(({ points: part }) => near(end, part[0]) || near(end, part.at(-1)!))
      if (next < 0) break
      const item = pending.splice(next, 1)[0]
      if (!near(end, item.points[0])) item.points.reverse()
      chain.hasZ &&= item.hasZ
      chain.ids.push(item.id)
      points.push(...item.points.slice(1))
    }
    chain.closed = points.length >= 4 && near(points[0], points.at(-1)!)
    if (chain.closed) points.pop()
    result.push(chain)
  }
  return result
}
