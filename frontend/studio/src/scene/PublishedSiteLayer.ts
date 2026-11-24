import * as THREE from 'three'
import type { featureCollection } from '@/lib/newenergy/siteFeatures'
import type { TerrainScene } from './TerrainScene'

const colors: Record<string, number> = { building: 0x65c9ef, obstacle: 0xffa25b, parking: 0x51dfa7 }

export class PublishedSiteLayer {
  private readonly root = new THREE.Group()

  constructor(private readonly terrain: TerrainScene) {
    this.root.name = '已发布的二维要素'
    terrain.overlayRoot.parent?.add(this.root)
  }

  setData(collection: ReturnType<typeof featureCollection> | null) {
    this.clear()
    for (const { geometry, properties } of collection?.features ?? []) {
      const color = colors[String(properties.category)] ?? 0xf3e593
      const position = ([lon, lat]: number[]) => {
        const { x, z } = this.terrain.lonLatToLocal(lon, lat)
        return { x, z }
      }
      const lift = (x: number, z: number) => new THREE.Vector3(x, this.terrain.sampleGroundHeightLocal(x, z) + 0.5, z)
      if (geometry.type === 'Point') {
        const { x, z } = position(geometry.coordinates)
        const mesh = new THREE.Points(new THREE.BufferGeometry().setFromPoints([lift(x, z)]),
          new THREE.PointsMaterial({ color, size: 7, sizeAttenuation: false }))
        this.root.add(mesh)
        continue
      }
      const paths = geometry.type === 'Polygon' ? geometry.coordinates : [geometry.coordinates]
      for (const path of paths) {
        const points = path.map(position)
        if (points.length < 2) continue
        if (geometry.type === 'Polygon' && !points.every((point) => Number.isFinite(point.x + point.z))) continue
        if (geometry.type === 'Polygon') points.push(points[0])
        const sampled = [lift(points[0].x, points[0].z)]
        for (let i = 1; i < points.length; i++) {
          const { x, z } = points[i - 1]
          const dx = points[i].x - x, dz = points[i].z - z
          const steps = Math.max(1, Math.min(256, Math.ceil(Math.hypot(dx, dz) / 10)))
          for (let j = 1; j <= steps; j++) sampled.push(lift(x + dx * j / steps, z + dz * j / steps))
        }
        this.root.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(sampled), new THREE.LineBasicMaterial({ color })))
      }
    }
  }

  private clear() {
    for (const child of this.root.children) {
      if (child instanceof THREE.Line || child instanceof THREE.Points) {
        child.geometry.dispose()
        child.material.dispose()
      }
    }
    this.root.clear()
  }

  dispose() {
    this.clear()
    this.root.removeFromParent()
  }
}
