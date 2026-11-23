import * as THREE from 'three'
import { SERVICE_AREA_LAYOUT as layout } from '@/lib/newenergy/serviceArea'
import type { TerrainScene } from './TerrainScene'

type Point = [number, number]
type Ground = (x: number, z: number) => number

/** Batch repeated site parts by material while keeping the block dimensions in metres. */
export class SiteModel {
  private readonly cube = new THREE.BoxGeometry()
  private readonly crown = new THREE.IcosahedronGeometry(1, 1)
  private readonly matrices = new Map<number, THREE.Matrix4[]>()
  private readonly surfaces = new Map<number, number[]>()
  private readonly trees: THREE.Matrix4[] = []
  private readonly resources: Array<THREE.BufferGeometry | THREE.Material | THREE.Texture> = [this.cube, this.crown]
  private readonly pose = new THREE.Object3D()

  constructor(private readonly root: THREE.Group, private readonly ground: Ground) {}

  box(x: number, y: number, z: number, w: number, h: number, d: number, color: number, yaw = 0) {
    const matrices = this.matrices.get(color) ?? []
    matrices.push(this.matrix(x, y, z, w, h, d, yaw))
    this.matrices.set(color, matrices)
  }

  private matrix(x: number, y: number, z: number, w: number, h: number, d: number, yaw = 0) {
    this.pose.position.set(x, y, z)
    this.pose.scale.set(w, h, d)
    this.pose.rotation.y = yaw
    this.pose.updateMatrix()
    return this.pose.matrix.clone()
  }

  tree(x: number, z: number, size: number) {
    const y = this.ground(x, z)
    this.box(x, y + size * 0.48, z, 0.22, size * 0.96, 0.22, 0x715644)
    this.trees.push(this.matrix(x, y + size, z, size * 0.52, size * 0.6, size * 0.49, x))
  }

  surface(points: Point[], height: number, color: number) {
    const outline = points.map(([x, z]) => new THREE.Vector2(x, z))
    const positions = this.surfaces.get(color) ?? []
    for (const face of THREE.ShapeUtils.triangulateShape(outline, [])) {
      for (const index of face) {
        const [x, z] = points[index]
        positions.push(x, this.ground(x, z) + height, z)
      }
    }
    this.surfaces.set(color, positions)
  }

  strip(path: Point[], width: number, height: number, color: number) {
    const directions = path.slice(1).map(([x, z], i) => {
      const dx = x - path[i][0]
      const dz = z - path[i][1]
      const length = Math.hypot(dx, dz)
      return new THREE.Vector2(-dz / length, dx / length)
    })
    const edges = path.map(([x, z], i) => {
      const before = directions[Math.max(0, i - 1)]
      const after = directions[Math.min(i, directions.length - 1)]
      const offset = before.clone().add(after).normalize()
      offset.multiplyScalar(width / (2 * Math.max(0.5, offset.dot(after))))
      return { left: [x + offset.x, z + offset.y] as Point, right: [x - offset.x, z - offset.y] as Point }
    })
    for (let i = 1; i < edges.length; i++) {
      this.surface([edges[i - 1].left, edges[i].left, edges[i].right, edges[i - 1].right], height, color)
    }
  }

  mark(x: number, z: number, width: number, length: number, color = 0xf5f3df, height = 0.20) {
    this.box(x, this.ground(x, z) + height, z, width, 0.018, length, color)
  }

  sign(x: number, y: number, z: number, text: string, angle = 0) {
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 128
    const context = canvas.getContext('2d')
    if (!context) return
    context.fillStyle = '#174c40'
    context.fillRect(0, 0, 512, 128)
    context.strokeStyle = '#f4f0dd'
    context.lineWidth = 5
    context.strokeRect(8, 8, 496, 112)
    context.fillStyle = '#f4f0dd'
    context.font = 'bold 57px sans-serif'
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillText(text, 256, 65, 462)
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    const geometry = new THREE.PlaneGeometry(6, 1.5)
    const material = new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide })
    const sign = new THREE.Mesh(geometry, material)
    sign.position.set(x, y, z)
    sign.rotation.y = angle
    this.root.add(sign)
    this.resources.push(texture, geometry, material)
  }

  finish() {
    for (const [color, positions] of this.surfaces) {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      const material = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })
      this.resources.push(geometry, material)
      this.root.add(new THREE.Mesh(geometry, material))
    }
    const batch = (geometry: THREE.BufferGeometry, color: number, matrices: THREE.Matrix4[]) => {
      if (!matrices.length) return
      const material = new THREE.MeshStandardMaterial({ color, roughness: 0.82 })
      const mesh = new THREE.InstancedMesh(geometry, material, matrices.length)
      matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix))
      this.root.add(mesh)
      this.resources.push(material)
    }
    for (const [color, matrices] of this.matrices) batch(this.cube, color, matrices)
    batch(this.crown, 0x557841, this.trees)
  }

  dispose() {
    for (const child of this.root.children) if (child instanceof THREE.InstancedMesh) child.dispose()
    this.root.clear()
    for (const resource of this.resources) resource.dispose()
  }
}

export function detailServiceHall(model: SiteModel, width: number, depth: number, height: number, southFacing = true) {
  const face = southFacing ? 1 : -1
  const front = face * (depth / 2 + 0.09)
  const glass = 0x426476
  const frame = 0xbbc9cc
  for (let x = -width / 2 + 2.3; x < width / 2 - 1; x += 3.6) {
    model.box(x, 2.2, front, 3.33, 3.65, 0.19, glass)
    model.box(x, 2.2, front + face * 0.11, 0.11, 3.7, 0.07, frame)
    model.box(x, 3.27, front + face * 0.11, 3.36, 0.1, 0.07, frame)
    model.box(x, height - 1.26, front, 3.33, 1.28, 0.16, glass)
    model.box(x, height + 0.025, 0, 0.045, 0.05, depth - 1, 0x78878b)
  }
  model.box(0, 3.85, front + 1.45 * face, 13.8, 0.26, 3.1, 0x406778)
  model.box(0, 1.48, front + 0.15 * face, 4.3, 2.92, 0.19, 0x263f4a)
  model.box(0, 1.48, front + 0.27 * face, 0.09, 2.92, 0.12, frame)
  for (const x of [-6, 6]) model.box(x, 1.9, front + 2.65 * face, 0.24, 3.8, 0.24, frame)
  model.box(0, 0.14, front + 1.8 * face, 14.7, 0.26, 3.8, 0xa8a397)
  model.sign(0, 5.1, front + face * 0.23, '服务大厅', southFacing ? 0 : Math.PI)
  for (const x of [width / 2 - 4.1, width / 2 - 2.2]) {
    model.box(x, height + 0.38, -depth / 2 + 2.4, 1.35, 0.76, 1.4, 0x7c898a)
  }
}

export class ServiceAreaLayer {
  private readonly root = new THREE.Group()
  private readonly model: SiteModel

  constructor(private readonly terrain: TerrainScene) {
    const ground: Ground = (x, z) => terrain.sampleGroundHeightLocal(x, z)
    const model = this.model = new SiteModel(this.root, ground)
    this.root.name = '高速公路服务区总平面'
    terrain.overlayRoot.add(this.root)
    const asphalt = 0x30383d
    const pavement = 0x555d5e
    const white = 0xf5f3df
    const yellow = 0xf0c365
    for (const { x, z, w, d } of layout.paving) {
      model.box(x, ground(x, z) + 0.06, z, w, 0.12, d, pavement)
    }
    for (const { x, z, w, d } of layout.landscaping) {
      const y = ground(x, z)
      model.box(x, y + 0.05, z, w, 0.10, d, 0xb4b09a)
      model.box(x, y + 0.09, z, w - 0.44, 0.09, d - 0.44, 0x82915d)
      for (let offset = -w / 2 + 4; offset < w / 2 - 2; offset += 8) {
        model.tree(x + offset, z + Math.sin(offset) * 2, 2.6 + 0.30 * Math.sin(offset * 2))
      }
    }
    for (const path of layout.exterior) model.strip(path, layout.exteriorWidth, 0.13, asphalt)
    for (const path of layout.ramps) {
      model.strip(path, layout.rampWidth, 0.14, asphalt)
      const [x, z] = path[2]
      const direction = Math.sign(path[3][1] - path[0][1])
      model.surface([[x, z + direction * 2], [x - 0.75, z], [x - 0.24, z], [x - 0.24, z - direction * 1.5],
        [x + 0.24, z - direction * 1.5], [x + 0.24, z], [x + 0.75, z]], 0.18, white)
    }
    for (const path of layout.loops) model.strip(path, layout.loopWidth, 0.15, asphalt)
    for (const { path, width, height } of layout.connectors) model.strip(path, width, height, asphalt)
    for (const path of layout.hallWalkways) model.strip(path, 3.4, 0.17, 0xb7ad98)
    const w = layout.halfWidth
    for (const { z, direction, width } of layout.mainline) {
      model.strip([[-w, z], [w, z]], width, 0.16, asphalt)
      for (const side of [-1, 1]) {
        const edge = z + side * (width / 2 - 0.5)
        model.strip([[-w, edge], [w, edge]], 0.13, 0.185, white)
      }
      for (let x = -134; x <= 134; x += 12) model.mark(x, z, 5.2, 0.15)
      for (const x of [-62, 0, 61]) {
        const lane = z + 1.78
        model.surface([[x + direction * 2.5, lane], [x, lane - 0.68], [x, lane - 0.18],
          [x - direction * 2.2, lane - 0.18], [x - direction * 2.2, lane + 0.18],
          [x, lane + 0.18], [x, lane + 0.68]], 0.2, white)
      }
    }
    model.strip([[-w, -2.5], [w, -2.5]], 1.6, 0.17, 0x6b745c)
    for (const z of [-3.03, -1.97]) {
      model.box(0, ground(0, z) + 0.78, z, 280, 0.19, 0.12, 0xb6c1c2)
      for (let x = -138; x < 140; x += 4) model.box(x, ground(x, z) + 0.44, z, 0.10, 0.88, 0.13, 0x859292)
    }
    for (const [x, z] of [[-119, 9], [119, -14], [-117, -14], [119, 9]]) {
      for (let i = 0; i < 5; i++) model.box(x + i * 1.0, ground(x, z) + 0.195, z, 1.4, 0.02, 0.13, yellow, -0.55)
    }
    for (const { x, z, count } of layout.truckParking) {
      for (let i = 0; i <= count; i++) model.mark(x + (i - count / 2) * 4.1, z, 0.13, 11.8)
      model.mark(x, z - 5.9, count * 4.1, 0.13)
    }
    for (const [x, z] of layout.crossings) {
      for (let i = -4; i <= 4; i++) model.mark(x + i * 0.53, z, 0.29, 4.7)
    }
    for (const z of [-49, 53, 78]) {
      model.strip([[-73, z], [-16, z]], 2.2, 0.16, 0xb7ad98)
      model.strip([[-73, z - 1.08], [-16, z - 1.08]], 0.18, 0.22, 0xd6cbb5)
    }
    model.strip([[35, -64], [62, -64]], 4, 0.165, 0x777878)
    model.mark(48.5, -64, 27, 0.14, yellow)
    for (const z of [-95, 96]) {
      for (let x = -131; x < 132; x += 8) {
        if (Math.abs(x) > 95 && Math.abs(x) < 118) continue
        model.tree(x, z + Math.sin(x) * 2, 2.4 + Math.sin(x * 2) * 0.55)
      }
    }
    for (const z of layout.lights.z) {
      for (const x of layout.lights.x) {
        const y = ground(x, z)
        model.box(x, y + 3.65, z, 0.15, 7.3, 0.15, 0x79888b)
        model.box(x + 0.61, y + 7.31, z, 1.4, 0.14, 0.16, 0x79888b)
        model.box(x + 1.38, y + 7.22, z, 0.62, 0.12, 0.34, 0xd7d5b5)
      }
    }
    for (const { x, z, label } of layout.signs) {
      const y = ground(x, z)
      for (const u of [-2.4, 2.4]) model.box(x + u, y + 1.55, z, 0.14, 3.1, 0.16, 0x8c9a9e)
      model.sign(x, y + 3.1, z + 0.11, label)
    }
    model.finish()
  }

  dispose() {
    this.model.dispose()
    this.terrain.overlayRoot.remove(this.root)
  }
}
