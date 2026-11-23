import * as THREE from 'three'
import { SERVICE_AREA_CANOPY_HEIGHT, SERVICE_AREA_LAYERS, SERVICE_AREA_STALLS, SERVICE_AREA_STALL_WIDTH } from '@/lib/newenergy/serviceArea'
import type { TerrainScene } from './TerrainScene'
import type { EnergyFacility, EnergyZone, EnergyZoneKind } from '@/types'

export interface EnergyLayerVisibility {
  zones: boolean
  pv: boolean
  storage: boolean
  charger: boolean
  shadows: boolean
}

const ZONE_COLOR: Record<EnergyZoneKind, number> = {
  roof: 0x4a90e2,
  ground: 0x52c41a,
  carport: 0xf2a33c,
  parking: 0xa78bfa,
}

const PANEL_W = 2.278
const PANEL_D = 1.134

/**
 * 光储充总图三维图层：候选区域面、光伏阵列、储能柜、充电桩与投影阴影。
 * 数据坐标统一使用 WGS84，经 TerrainScene 转为项目局部米制坐标后渲染。
 */
export class EnergyLayer {
  private readonly terrain: TerrainScene
  private readonly root = new THREE.Group()
  private readonly siteGroup = new THREE.Group()
  private readonly zoneGroup = new THREE.Group()
  private readonly pvGroup = new THREE.Group()
  private readonly storageGroup = new THREE.Group()
  private readonly chargerGroup = new THREE.Group()
  private readonly shadowGroup = new THREE.Group()

  private zones: EnergyZone[] = []
  private facilities: EnergyFacility[] = []
  private visibility: EnergyLayerVisibility = {
    zones: true,
    pv: true,
    storage: true,
    charger: true,
    shadows: true,
  }
  private siteDisposables: Array<THREE.BufferGeometry | THREE.Material> = []
  private disposables: Array<THREE.BufferGeometry | THREE.Material> = []
  private pvFacilities: EnergyFacility[] = []
  private solidFacilities: Array<{
    facility: EnergyFacility
    height: number
    halfW: number
    halfD: number
    base: number
  }> = []
  /** 屋顶候选区域 → 屋面高程（由园区建筑图层计算） */
  private roofTops: Record<string, number> = {}
  private shadowMesh: THREE.Mesh | null = null
  private pvMesh: THREE.InstancedMesh | null = null
  private selectedPvId: string | null = null
  private pvHighlight: THREE.LineSegments | null = null

  constructor(terrain: TerrainScene) {
    this.terrain = terrain
    this.root.name = '光储充总图'
    this.root.add(this.siteGroup, this.zoneGroup, this.pvGroup, this.storageGroup, this.chargerGroup, this.shadowGroup)
    terrain.overlayRoot.add(this.root)
  }

  setData(zones: EnergyZone[], facilities: EnergyFacility[]) {
    this.zones = zones
    this.facilities = facilities
    this.rebuildServiceArea()
    this.rebuildZones()
    this.rebuildFacilities()
    this.updateShadows()
    this.applyVisibility()
  }

  setVisibility(patch: Partial<EnergyLayerVisibility>) {
    this.visibility = { ...this.visibility, ...patch }
    this.applyVisibility()
  }

  /** 设置屋顶高程表，使屋顶光伏与阴影落在建筑屋面上 */
  setRoofTops(roofTops: Record<string, number>) {
    this.roofTops = { ...roofTops }
    if (this.facilities.length) {
      this.rebuildZones()
      this.rebuildFacilities()
      this.updateShadows()
    }
  }

  private applyVisibility() {
    this.zoneGroup.visible = this.visibility.zones
    this.pvGroup.visible = this.visibility.pv
    this.storageGroup.visible = this.visibility.storage
    this.chargerGroup.visible = this.visibility.charger
    this.shadowGroup.visible = this.visibility.shadows
    if (this.pvHighlight) {
      this.pvHighlight.visible = this.visibility.pv && !!this.selectedPvId
    }
  }

  /** 可拾取对象（光伏组件实例网格） */
  get pickables(): THREE.Object3D[] {
    return this.pvMesh && this.visibility.pv ? [this.pvMesh] : []
  }

  /** 实例序号 → 光伏设施 */
  getPvFacility(instanceIndex: number): EnergyFacility | null {
    return this.pvFacilities[instanceIndex] ?? null
  }

  /** 选中单块光伏组件（传 null 取消） */
  selectPv(facilityId: string | null) {
    this.selectedPvId = facilityId
    if (!facilityId) {
      if (this.pvHighlight) this.pvHighlight.visible = false
      return
    }
    if (!this.pvHighlight) {
      const box = new THREE.BoxGeometry(PANEL_W + 0.16, 0.18, PANEL_D + 0.16)
      const edges = new THREE.EdgesGeometry(box)
      box.dispose()
      const material = new THREE.LineBasicMaterial({
        color: 0xf2a33c,
        depthTest: false,
        transparent: true,
      })
      this.pvHighlight = new THREE.LineSegments(edges, material)
      this.pvHighlight.renderOrder = 21
    }
    this.syncPvHighlight()
  }

  /** 拖动中的单块光伏位移（局部米制 XZ） */
  nudgePv(facilityId: string, dx: number, dz: number) {
    if (!this.pvMesh) return
    const index = this.pvFacilities.findIndex((facility) => facility.id === facilityId)
    if (index < 0) return
    const matrix = new THREE.Matrix4()
    this.pvMesh.getMatrixAt(index, matrix)
    matrix.elements[12] += dx
    matrix.elements[14] += dz
    this.pvMesh.setMatrixAt(index, matrix)
    this.pvMesh.instanceMatrix.needsUpdate = true
    this.syncPvHighlight()
  }

  /** 拖动建筑时同步平移该屋顶区域的光伏组件与区域面 */
  nudgeZone(zoneId: string, dx: number, dz: number) {
    if (this.pvMesh) {
      const matrix = new THREE.Matrix4()
      this.pvFacilities.forEach((facility, index) => {
        if (facility.zoneId !== zoneId) return
        this.pvMesh!.getMatrixAt(index, matrix)
        matrix.elements[12] += dx
        matrix.elements[14] += dz
        this.pvMesh!.setMatrixAt(index, matrix)
      })
      this.pvMesh.instanceMatrix.needsUpdate = true
    }
    for (const child of this.zoneGroup.children) {
      if (child.userData.zoneId !== zoneId) continue
      child.position.x += dx
      child.position.z += dz
    }
    this.syncPvHighlight()
  }

  private syncPvHighlight() {
    if (!this.pvHighlight) return
    const index = this.pvFacilities.findIndex((facility) => facility.id === this.selectedPvId)
    if (index < 0 || !this.pvMesh || !this.visibility.pv) {
      this.pvHighlight.visible = false
      return
    }
    this.pvHighlight.visible = true
    if (!this.pvHighlight.parent) this.pvGroup.add(this.pvHighlight)
    const matrix = new THREE.Matrix4()
    this.pvMesh.getMatrixAt(index, matrix)
    this.pvHighlight.matrix.copy(matrix)
    this.pvHighlight.matrixAutoUpdate = false
    this.pvHighlight.matrixWorldNeedsUpdate = true
  }

  private clearGroup(group: THREE.Group) {
    group.clear()
  }

  private rebuildZones() {
    this.clearGroup(this.zoneGroup)
    for (const zone of this.zones) {
      const local = zone.boundary.map(([lon, lat]) => this.terrain.lonLatToLocal(lon, lat))
      if (local.length < 3) continue
      const center = local.reduce((acc, p) => ({ x: acc.x + p.x / local.length, z: acc.z + p.z / local.length }), { x: 0, z: 0 })
      const shape = new THREE.Shape()
      local.forEach((p, index) => {
        const x = p.x - center.x
        const y = -(p.z - center.z)
        if (index === 0) shape.moveTo(x, y)
        else shape.lineTo(x, y)
      })
      shape.closePath()
      const geometry = new THREE.ShapeGeometry(shape)
      const color = ZONE_COLOR[zone.kind] ?? 0x7fb7c9
      const material = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: zone.enabled && zone.suitable ? 0.24 : 0.07,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.rotation.x = -Math.PI / 2
      mesh.userData.zoneId = zone.id
      const outlinePoints = local.map((p) => new THREE.Vector3(p.x, 0, p.z))
      outlinePoints.push(outlinePoints[0].clone())
      mesh.position.set(
        center.x,
        (this.roofTops[zone.id] ?? this.zoneGroundHeight(center.x, center.z, local)) + 0.9,
        center.z,
      )
      this.zoneGroup.add(mesh)
      this.disposables.push(geometry, material)

      const lineGeometry = new THREE.BufferGeometry().setFromPoints(outlinePoints)
      const lineMaterial = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: zone.enabled && zone.suitable ? 0.85 : 0.28,
        depthWrite: false,
      })
      const line = new THREE.Line(lineGeometry, lineMaterial)
      line.userData.zoneId = zone.id
      line.position.y = mesh.position.y + 0.5
      this.zoneGroup.add(line)
      this.disposables.push(lineGeometry, lineMaterial)
    }
  }

  private zoneGroundHeight(cx: number, cz: number, points: Array<{ x: number; z: number }>) {
    const heights = points.map((p) => this.terrain.sampleGroundHeightLocal(p.x, p.z))
    heights.sort((a, b) => a - b)
    const median = heights[Math.floor(heights.length / 2)] ?? this.terrain.sampleGroundHeightLocal(cx, cz)
    const max = heights[heights.length - 1] ?? median
    return Math.max(median, max * 0.35 + median * 0.65)
  }

  private rebuildServiceArea() {
    this.siteGroup.clear()
    for (const item of this.siteDisposables) item.dispose()
    this.siteDisposables = []

    const materials = new Map<number, THREE.MeshBasicMaterial>()
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, color: number) => {
      let material = materials.get(color)
      if (!material) {
        material = new THREE.MeshBasicMaterial({ color })
        materials.set(color, material)
        this.siteDisposables.push(material)
      }
      const geometry = new THREE.BoxGeometry(w, h, d)
      this.siteDisposables.push(geometry)
      const mesh = new THREE.Mesh(geometry, material)
      mesh.position.set(x, y, z)
      this.siteGroup.add(mesh)
    }

    for (const layer of SERVICE_AREA_LAYERS) {
      const zone = this.zones.find((item) => item.id === layer.layer)
      if (!zone) continue
      const { x, z } = this.terrain.lonLatToLocal(...zone.center)
      const ground = this.terrain.sampleGroundHeightLocal(x, z)
      const { w, d } = layer
      if (layer.kind === 'roof') {
        box(x, ground + 0.11, z, w + 12, 0.22, d + 12, 0xa6adb0)
      } else if (layer.kind === 'carport') {
        box(x, ground + 0.14, z + 5, w + 6, 0.28, d + 13, 0x333c49)
        box(x - 34, ground + 0.12, z + 21, 154, 0.24, 9, 0x3d4550)
        box(x - 69, ground + 0.13, z - 5, 8, 0.26, 48, 0x3d4550)
        box(x + 52, ground + 0.13, z - 3, 7, 0.26, 53, 0x3d4550)
        for (let offset = -100; offset <= 39; offset += 6) {
          box(x + offset, ground + 0.255, z + 21, 3.2, 0.03, 0.12, 0xe2c265)
        }
        for (let i = 0; i <= SERVICE_AREA_STALLS; i++) {
          const lx = x + (i - SERVICE_AREA_STALLS / 2) * SERVICE_AREA_STALL_WIDTH
          box(lx, ground + 0.3, z + 3.5, 0.12, 0.04, 6.6, 0xf3f5f0)
        }
        box(x, ground + 0.3, z + 6.8, 60, 0.04, 0.12, 0xf3f5f0)
        box(x, ground + SERVICE_AREA_CANOPY_HEIGHT, z, w, 0.22, d, 0x66778b)
        for (let offset = -27; offset <= 27; offset += 9) {
          for (const edge of [-5.6, 5.6]) {
            box(x + offset, ground + SERVICE_AREA_CANOPY_HEIGHT / 2, z + edge, 0.3, SERVICE_AREA_CANOPY_HEIGHT, 0.3, 0xb7c3cc)
          }
        }
      } else {
        box(x, ground + 0.13, z, w, 0.26, d, 0x535b66)
        box(x, ground + 0.28, z + 4, w - 4, 0.04, 2.5, 0xd7a54a)
        for (const edge of [-1, 1]) {
          box(x + edge * w / 2, ground + 0.55, z, 0.18, 1.1, d, 0x8b9ca9)
          box(x, ground + 0.55, z + edge * d / 2, w, 1.1, 0.18, 0x8b9ca9)
        }
      }
    }
  }

  private rebuildFacilities() {
    this.clearGroup(this.pvGroup)
    this.clearGroup(this.storageGroup)
    this.clearGroup(this.chargerGroup)
    this.pvFacilities = []
    this.solidFacilities = []
    this.pvMesh = null

    const pvList = this.facilities.filter((f) => f.kind === 'pv')
    const storageList = this.facilities.filter((f) => f.kind === 'storage')
    const chargerList = this.facilities.filter((f) => f.kind === 'charger')

    // —— 光伏组件：实例化渲染 ——
    if (pvList.length) {
      const geometry = new THREE.BoxGeometry(PANEL_W, 0.07, PANEL_D)
      const material = new THREE.MeshBasicMaterial({ color: 0x3f7fbf })
      const mesh = new THREE.InstancedMesh(geometry, material, pvList.length)
      const dummy = new THREE.Object3D()
      pvList.forEach((facility, index) => {
        const { x, z } = this.terrain.lonLatToLocal(facility.lon, facility.lat)
        const ground = this.terrain.sampleGroundHeightLocal(x, z)
        const canopy = facility.zoneId === 'A-CANOPY' ? SERVICE_AREA_CANOPY_HEIGHT : 0
        const base = this.roofTops[facility.zoneId] ?? ground + canopy
        const depth = facility.panelDepthM ?? PANEL_D
        const tilt = THREE.MathUtils.degToRad(facility.tiltDeg ?? 22)
        const yaw = THREE.MathUtils.degToRad(facility.rotationDeg)
        dummy.position.set(x, base + 0.9 + Math.sin(tilt) * depth * 0.5, z)
        dummy.rotation.set(tilt, facility.zoneId === "A-BUILDING" ? -yaw : yaw, 0, 'YXZ')
        dummy.scale.set((facility.panelWidthM ?? PANEL_W) / PANEL_W, 1, depth / PANEL_D)
        dummy.updateMatrix()
        mesh.setMatrixAt(index, dummy.matrix)
      })
      mesh.instanceMatrix.needsUpdate = true
      this.pvGroup.add(mesh)
      this.disposables.push(geometry, material)
      this.pvFacilities = pvList
      this.pvMesh = mesh
    }

    // —— 储能柜 ——
    if (storageList.length) {
      const geometry = new THREE.BoxGeometry(1.8, 2.2, 1.2)
      const material = new THREE.MeshBasicMaterial({ color: 0xd8e2e8 })
      const mesh = new THREE.InstancedMesh(geometry, material, storageList.length)
      const dummy = new THREE.Object3D()
      storageList.forEach((facility, index) => {
        const { x, z } = this.terrain.lonLatToLocal(facility.lon, facility.lat)
        const ground = this.terrain.sampleGroundHeightLocal(x, z)
        const base = this.roofTops[facility.zoneId] ?? ground
        dummy.position.set(x, base + 1.1, z)
        dummy.rotation.set(0, THREE.MathUtils.degToRad(facility.rotationDeg), 0)
        dummy.updateMatrix()
        mesh.setMatrixAt(index, dummy.matrix)
        this.solidFacilities.push({ facility, height: 2.2, halfW: 0.9, halfD: 0.6, base })
      })
      mesh.instanceMatrix.needsUpdate = true
      this.storageGroup.add(mesh)
      this.disposables.push(geometry, material)
    }

    // —— 充电桩（立柱 + 充电头）——
    if (chargerList.length) {
      const postGeometry = new THREE.BoxGeometry(0.34, 1.5, 0.34)
      const postMaterial = new THREE.MeshBasicMaterial({ color: 0x9da8b3 })
      const headGeometry = new THREE.BoxGeometry(0.5, 0.72, 0.28)
      const headMaterial = new THREE.MeshBasicMaterial({ color: 0x52c41a })
      const posts = new THREE.InstancedMesh(postGeometry, postMaterial, chargerList.length)
      const heads = new THREE.InstancedMesh(headGeometry, headMaterial, chargerList.length)
      const dummy = new THREE.Object3D()
      chargerList.forEach((facility, index) => {
        const { x, z } = this.terrain.lonLatToLocal(facility.lon, facility.lat)
        const ground = this.terrain.sampleGroundHeightLocal(x, z)
        const base = this.roofTops[facility.zoneId] ?? ground
        const yaw = THREE.MathUtils.degToRad(facility.rotationDeg)
        dummy.position.set(x, base + 0.75, z)
        dummy.rotation.set(0, yaw, 0)
        dummy.updateMatrix()
        posts.setMatrixAt(index, dummy.matrix)
        dummy.position.set(x, base + 1.6, z)
        dummy.updateMatrix()
        heads.setMatrixAt(index, dummy.matrix)
        this.solidFacilities.push({ facility, height: 1.9, halfW: 0.3, halfD: 0.3, base })
      })
      posts.instanceMatrix.needsUpdate = true
      heads.instanceMatrix.needsUpdate = true
      this.chargerGroup.add(posts, heads)
      this.disposables.push(postGeometry, postMaterial, headGeometry, headMaterial)
    }

    this.syncPvHighlight()
  }

  /** 按当前太阳方向重建阴影投影，用于阴影影响可视化 */
  updateShadows() {
    this.clearGroup(this.shadowGroup)
    if (this.shadowMesh) {
      this.shadowMesh.geometry.dispose()
      ;(this.shadowMesh.material as THREE.Material).dispose()
      this.shadowMesh = null
    }
    if (!this.visibility.shadows) return
    const sun = this.terrain.sunDirection
    if (sun.y <= 0.06) return

    const positions: number[] = []
    const pushQuad = (corners: Array<{ x: number; y: number; z: number }>) => {
      const projected = corners.map((c) => {
        const t = Math.max(0, c.y - 0.2) / sun.y
        const x = c.x - sun.x * t
        const z = c.z - sun.z * t
        return { x, z, y: this.terrain.sampleGroundHeightLocal(x, z) + 0.9 }
      })
      const order = [0, 1, 2, 0, 2, 3]
      for (const idx of order) {
        positions.push(projected[idx].x, projected[idx].y, projected[idx].z)
      }
    }

    // 光伏阵列投影（按组件外框）
    for (const facility of this.pvFacilities) {
      const { x, z } = this.terrain.lonLatToLocal(facility.lon, facility.lat)
      const ground = this.terrain.sampleGroundHeightLocal(x, z)
      const base = this.roofTops[facility.zoneId] ?? ground
      const tilt = THREE.MathUtils.degToRad(facility.tiltDeg ?? 22)
      const yaw = THREE.MathUtils.degToRad(facility.rotationDeg)
      const cos = Math.cos(yaw)
      const sin = Math.sin(yaw)
      const y = base + 0.9 + Math.sin(tilt) * PANEL_D * 0.5
      const corners = [
        [-PANEL_W / 2, 0, -PANEL_D / 2],
        [PANEL_W / 2, 0, -PANEL_D / 2],
        [PANEL_W / 2, 0, PANEL_D / 2],
        [-PANEL_W / 2, 0, PANEL_D / 2],
      ].map(([u, , v]) => {
        const dx = u * cos - v * sin
        const dz = u * sin + v * cos
        return { x: x + dx, y, z: z + dz }
      })
      pushQuad(corners)
    }

    // 储能 / 充电桩投影（矩形水平投影）
    for (const item of this.solidFacilities) {
      const { x, z } = this.terrain.lonLatToLocal(item.facility.lon, item.facility.lat)
      const yaw = THREE.MathUtils.degToRad(item.facility.rotationDeg)
      const cos = Math.cos(yaw)
      const sin = Math.sin(yaw)
      const y = item.base + item.height
      const corners = [
        [-item.halfW, -item.halfD],
        [item.halfW, -item.halfD],
        [item.halfW, item.halfD],
        [-item.halfW, item.halfD],
      ].map(([u, v]) => {
        const dx = u * cos - v * sin
        const dz = u * sin + v * cos
        return { x: x + dx, y, z: z + dz }
      })
      pushQuad(corners)
    }

    if (!positions.length) return
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    const material = new THREE.MeshBasicMaterial({
      color: 0x05070a,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    const mesh = new THREE.Mesh(geometry, material)
    this.shadowMesh = mesh
    this.shadowGroup.add(mesh)
  }

  dispose() {
    for (const item of this.siteDisposables) item.dispose()
    this.siteGroup.clear()
    this.clearGroup(this.zoneGroup)
    this.clearGroup(this.pvGroup)
    this.clearGroup(this.storageGroup)
    this.clearGroup(this.chargerGroup)
    this.clearGroup(this.shadowGroup)
    if (this.shadowMesh) {
      this.shadowMesh.geometry.dispose()
      ;(this.shadowMesh.material as THREE.Material).dispose()
      this.shadowMesh = null
    }
    if (this.pvHighlight) {
      this.pvHighlight.geometry.dispose()
      ;(this.pvHighlight.material as THREE.Material).dispose()
      this.pvHighlight = null
    }
    this.pvMesh = null
    for (const item of this.disposables) item.dispose()
    this.disposables = []
    this.terrain.overlayRoot.remove(this.root)
  }
}
