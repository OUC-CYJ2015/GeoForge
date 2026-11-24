import { Box3, Matrix4, Ray, Vector3 } from 'three'
import type { ShadowJob, ShadowPanel, ShadowResult } from './pvShadow'

interface Triangle {
  a: Vector3
  b: Vector3
  c: Vector3
  self?: string
}
interface Node {
  bounds: Box3
  left?: Node
  right?: Node
  triangles?: Triangle[]
}

function tree(triangles: Triangle[]): Node {
  const bounds = new Box3()
  for (const { a, b, c } of triangles) bounds.expandByPoint(a).expandByPoint(b).expandByPoint(c)
  if (triangles.length <= 12) return { bounds, triangles }
  const size = bounds.getSize(new Vector3())
  const axis = size.x >= size.y && size.x >= size.z ? 'x' : size.y >= size.z ? 'y' : 'z'
  const mid = triangles.length >> 1
  triangles.sort((l, r) => l.a[axis] + l.b[axis] + l.c[axis] - r.a[axis] - r.b[axis] - r.c[axis])
  return { bounds, left: tree(triangles.slice(0, mid)), right: tree(triangles.slice(mid)) }
}

const intersection = new Vector3()
function blocked(node: Node, ray: Ray, id: string): boolean {
  if (!ray.intersectsBox(node.bounds)) return false
  if (node.triangles) return node.triangles.some(({ a, b, c, self }) =>
    self !== id && ray.intersectTriangle(a, b, c, false, intersection) !== null)
  return blocked(node.left!, ray, id) || blocked(node.right!, ray, id)
}

function analyze(panels: ShadowPanel[], sun: Vector3[], scene: Node, progress: (fraction: number) => void): ShadowResult {
  const surfaces = panels.map(panel => {
    const matrix = new Matrix4().fromArray(panel.matrix)
    const point = (x: number, z: number) => new Vector3(x, 0.5, z).applyMatrix4(matrix)
    const a = point(-0.5, -0.5), b = point(0.5, -0.5), c = point(0.5, 0.5), d = point(-0.5, 0.5)
    const points = []
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) points.push(point((i + 0.5) / 4 - 0.5, (j + 0.5) / 4 - 0.5))
    return { id: panel.id, points, area: b.clone().sub(a).cross(d.clone().sub(a)).length(),
      faces: [{ a, b, c, self: panel.id }, { a, b: c, c: d, self: panel.id }] }
  })
  const modules = tree(surfaces.flatMap(surface => surface.faces))
  const scores: Record<string, number> = Object.create(null)
  const ray = new Ray()
  let weighted = 0, area = 0, shaded = 0
  for (const [index, surface] of surfaces.entries()) {
    let hits = 0
    for (const direction of sun) {
      ray.direction.copy(direction)
      for (const point of surface.points) {
        ray.origin.copy(point).addScaledVector(direction, 0.0005)
        if (blocked(scene, ray, surface.id) || blocked(modules, ray, surface.id)) hits++
      }
    }
    const score = hits / (sun.length * surface.points.length)
    scores[surface.id] = score
    if (hits) shaded++
    weighted += score * surface.area
    area += surface.area
    if (index % 16 === 0) progress((index + 1) / surfaces.length)
  }
  return { scores, mean: area ? weighted / area : 0, shaded, samples: sun.length }
}

self.onmessage = ({ data }: MessageEvent<ShadowJob>) => {
  try {
    const triangles: Triangle[] = []
    for (let index = 0; index < data.triangles.length; index += 9) {
      triangles.push({ a: new Vector3().fromArray(data.triangles, index),
        b: new Vector3().fromArray(data.triangles, index + 3), c: new Vector3().fromArray(data.triangles, index + 6) })
    }
    const scene = tree(triangles)
    const sun = data.sun.map(direction => new Vector3().fromArray(direction))
    const results = data.layouts.map((layout, index) => analyze(layout, sun, scene,
      fraction => self.postMessage({ progress: (index + fraction) / data.layouts.length })))
    self.postMessage({ results })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
