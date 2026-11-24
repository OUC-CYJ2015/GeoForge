import * as THREE from 'three'
import { fits, heightAt, type Point, type RoofFace, type Panel } from '@/lib/newenergy/siteDesign'
import type { SiteFeature } from '@/lib/newenergy/siteFeatures'
import type { CadLayerObject } from '@/lib/newenergy/cadLayers'
import type { TerrainScene } from './TerrainScene'

interface CarportDrawing {
  ring: Point[]
  bays: Point[][]
  canopy: Point[]
  panels: Panel[]
  chargers: Array<{ point: Point; kind: 'pile' | 'stack' }>
}

interface SiteDrawing {
  roofs: RoofFace[]
  panels: Panel[]
  carports: CarportDrawing[]
  features: SiteFeature[]
  publishedFeatures: { features: { id: string }[] } | null
  layout: { tilt: number }
}

export class SiteDesignLayer {
  private readonly root = new THREE.Group()

  constructor(private readonly scene: TerrainScene) {
    this.root.name = '总图绘制模型'
    scene.scene.add(this.root)
  }

  setData(drawing: SiteDrawing, toLonLat: (point: Point) => Point, baseElevation: number, planView: boolean,
    cadObjects: readonly CadLayerObject[] = []) {
    this.clear()
    const batches = new Map<number, number[]>()
    const local = (point: Point) => this.scene.lonLatToLocal(...toLonLat(point))
    const ground = (point: Point) => {
      const { x, z } = local(point)
      return this.scene.sampleGroundHeightLocal(x, z)
    }
    function polygon(ring: Point[], holes: Point[][], altitude: (point: Point, index: number) => number, color: number) {
      if (ring.length < 3) return
      const toVector = ([x, y]: Point) => new THREE.Vector2(x, y)
      const triangles = THREE.ShapeUtils.triangulateShape(ring.map(toVector), holes.map(hole => hole.map(toVector)))
      const points = [...ring, ...holes.flat()]
      const batch = batches.get(color) ?? []
      for (const triangle of triangles) for (const i of triangle) {
        const { x, z } = local(points[i])
        batch.push(x, altitude(points[i], i), z)
      }
      batches.set(color, batch)
    }

    const roofHeight = (roof: RoofFace, point: Point) => roof.plane
      ? heightAt(roof, point) - baseElevation
      : ground(point) + 0.25
    const roofs = new Map(drawing.roofs.map(roof => [roof.id, roof]))
    for (const roof of planView ? [] : drawing.roofs) {
      polygon(roof.ring, roof.holes, point => roofHeight(roof, point), roof.plane ? 0x81949f : 0x509db0)
    }
    const tilt = Math.tan(drawing.layout.tilt * Math.PI / 180)
    for (const panel of planView ? [] : drawing.panels) {
      const roof = roofs.get(panel.roofFaceId)
      if (!roof) continue
      const [a, , , d] = panel.corners
      const rise = tilt * Math.hypot(d[0] - a[0], d[1] - a[1])
      polygon(panel.corners, [], (point, i) => roofHeight(roof, point) + 0.08 + (i < 2 ? rise : 0), 0x285c89)
    }
    const cadPoints: THREE.Vector3[] = []
    const cadSegments: THREE.Vector3[] = []
    for (const object of planView ? [] : cadObjects) {
      if (object.layer === 'ROOF') continue
      const ring = object.points.map(([x, y]): Point => [x, y])
      const altitude = (point: Point, i: number) => object.hasZ
        ? object.points[i][2] - baseElevation + 0.05
        : ground(point) + 0.25
      if (object.layer === 'MODULE') {
        const owner = object.hasZ ? undefined : drawing.roofs.find(roof => fits(roof, ring, 0))
        polygon(ring, [], owner ? point => roofHeight(owner, point) + 0.08 : altitude, 0x285c89)
        continue
      }
      const vertices = ring.map((point, i) => {
        const { x, z } = local(point)
        return new THREE.Vector3(x, altitude(point, i), z)
      })
      if (object.layer === 'TERRAIN_POINT') cadPoints.push(vertices[0])
      else {
        for (let i = 1; i < vertices.length; i++) cadSegments.push(vertices[i - 1], vertices[i])
        if (object.closed) cadSegments.push(vertices.at(-1)!, vertices[0])
      }
    }
    if (cadPoints.length) this.root.add(new THREE.Points(new THREE.BufferGeometry().setFromPoints(cadPoints),
      new THREE.PointsMaterial({ color: 0x7dd3fc, size: 5, sizeAttenuation: false })))
    if (cadSegments.length) this.root.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(cadSegments),
      new THREE.LineBasicMaterial({ color: 0x7dd3fc })))
    for (const site of drawing.carports) {
      if (!planView) {
        polygon(site.ring, [], point => ground(point) + 0.08, 0x4d6474)
        for (const bay of site.bays) polygon(bay, [], point => ground(point) + 0.12, 0x81949f)
      }
      if (site.canopy.length) {
        const roof = Math.max(...site.canopy.map(ground)) + 2.8
        polygon(site.canopy, [], () => roof, 0x567a92)
        for (const panel of planView ? [] : site.panels) polygon(panel.corners, [], () => roof + 0.08, 0x285c89)
      }
      for (const { point: [x, y], kind } of planView ? [] : site.chargers) {
        const size = kind === 'stack' ? 0.6 : 0.25
        polygon([[x-size,y-size], [x+size,y-size], [x+size,y+size], [x-size,y+size]], [],
          point => ground(point) + 0.21, kind === 'stack' ? 0xf7ba5e : 0x79eeb9)
      }
    }
    const published = new Set(drawing.publishedFeatures?.features.map(feature => feature.id))
    for (const feature of planView ? [] : drawing.features) {
      if (published.has(feature.id)) continue
      const { geometry, category } = feature
      const color = category === 'obstacle' ? 0xffa25b : category === 'parking' ? 0x51dfa7 : 0x65c9ef
      const lift = (point: Point) => {
        const { x, z } = local(point)
        return new THREE.Vector3(x, ground(point) + 0.4, z)
      }
      if (geometry.type === 'Point') {
        this.root.add(new THREE.Points(new THREE.BufferGeometry().setFromPoints([lift(geometry.coordinates)]),
          new THREE.PointsMaterial({ color, size: 7, sizeAttenuation: false })))
      } else {
        const paths = geometry.type === 'Polygon' ? geometry.coordinates : [geometry.coordinates]
        for (const path of paths) {
          const points = path.map(lift)
          if (geometry.type === 'Polygon' && points.length) points.push(points[0])
          this.root.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),
            new THREE.LineBasicMaterial({ color })))
        }
      }
    }
    for (const [color, batch] of batches) {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(batch, 3))
      const material = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })
      this.root.add(new THREE.Mesh(geometry, material))
    }
  }

  dispose() {
    this.clear()
    this.root.removeFromParent()
  }

  private clear() {
    for (const mesh of this.root.children as Array<THREE.Mesh<THREE.BufferGeometry, THREE.Material>>) {
      mesh.geometry.dispose()
      mesh.material.dispose()
    }
    this.root.clear()
  }
}
