import { detailedMeshes } from './DetailedBuildingMeshes'
import * as THREE from 'three'
import type { TerrainScene } from './TerrainScene'
import type { ParkBuilding, ParkBuildingKind } from '@/lib/newenergy/park'
import { detailServiceHall, SiteModel } from './ServiceAreaLayer'

interface BuildingStyle {
  wall: string
  band: string
  roof: string
}

const BUILDING_STYLE: Record<ParkBuildingKind, BuildingStyle> = {
  office: { wall: '#dbe3ea', band: '#8ba3b6', roof: '#aab4bd' },
  plant: { wall: '#d3d8dd', band: '#8f99a3', roof: '#a2aab1' },
  warehouse: { wall: '#e0e3e6', band: '#a4acb3', roof: '#b0b6bb' },
  aux: { wall: '#e0dacd', band: '#9b927f', roof: '#aaa396' },
  gate: { wall: '#c9d1d7', band: '#7d8a94', roof: '#98a1a8' },
}

function makeFacadeTexture(style: BuildingStyle, repeatX: number, repeatY: number) {
  const canvas = document.createElement('canvas')
  canvas.width = 32
  canvas.height = 32
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = style.wall
  ctx.fillRect(0, 0, 32, 32)
  // 窗带（每层一条，控制在层高的 1/4 左右，避免立面被横向色带切碎）
  ctx.fillStyle = style.band
  ctx.fillRect(0, 11, 32, 8)
  ctx.fillStyle = 'rgba(255,255,255,0.35)'
  ctx.fillRect(0, 11, 32, 1)
  // 层间楼板线
  ctx.fillStyle = 'rgba(0,0,0,0.13)'
  ctx.fillRect(0, 30, 32, 2)
  // 竖向窗框
  ctx.fillStyle = 'rgba(255,255,255,0.4)'
  for (let x = 4; x < 32; x += 7) ctx.fillRect(x, 11, 1, 8)

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(Math.max(1, repeatX), Math.max(1, repeatY))
  texture.anisotropy = 4
  return texture
}

/**
 * 园区建筑物图层。
 *
 * 以体块方式还原厂区建筑形态：立面按层高贴窗带，屋面为浅色平屋顶，
 * 顶部设女儿墙与楼梯间出屋面。建筑与屋顶候选区域一一对应，
 * 同时对外暴露屋面高程，供光储充设施布置在建筑之上。
 */
export class ParkLayer {
  private readonly terrain: TerrainScene
  private readonly root = new THREE.Group()
  private readonly buildingGroup = new THREE.Group()
  private readonly shadowGroup = new THREE.Group()
  private readonly hemi: THREE.HemisphereLight
  private readonly sunLight: THREE.DirectionalLight
  private readonly sunTarget = new THREE.Object3D()
  private readonly sunDir = new THREE.Vector3(0, 1, 0)
  private disposables: Array<{ dispose(): void }> = []

  /** 屋顶候选区域 → 屋面高程（局部米制坐标，未乘地形夸张） */
  readonly roofTops: Record<string, number> = {}

  private buildings: ParkBuilding[] = []
  private visible = true
  private shadowMesh: THREE.Mesh | null = null
  private readonly entries = new Map<
    string,
    { group: THREE.Group; building: ParkBuilding; x: number; z: number }
  >()
  private selectedId: string | null = null
  private selectionHelper: THREE.BoxHelper | null = null

  constructor(terrain: TerrainScene) {
    this.terrain = terrain
    this.root.name = '园区建筑物'
    this.buildingGroup.name = '建筑体块'
    this.shadowGroup.name = '建筑阴影'
    this.root.add(this.buildingGroup, this.shadowGroup)
    terrain.overlayRoot.add(this.root)

    this.hemi = new THREE.HemisphereLight(0xeaf2ff, 0x4a525a, 1.5)
    this.sunLight = new THREE.DirectionalLight(0xfff0dc, 1.15)
    this.sunLight.position.set(600, 1200, 800)
    this.sunLight.target = this.sunTarget
    this.terrain.scene.add(this.hemi, this.sunLight, this.sunTarget)
  }

  setBuildings(list: ParkBuilding[]) {
    this.buildings = list
    this.rebuild()
  }

  setVisible(on: boolean) {
    this.visible = on
    this.root.visible = on
  }

  /** 可拾取对象（建筑主体体块） */
  get pickables(): THREE.Object3D[] {
    return this.visible ? Array.from(this.entries.values(), entry => entry.group) : []
  }

  /** 建筑当前信息（含拖动后的实时位置） */
  getBuildingInfo(buildingId: string) {
    const entry = this.entries.get(buildingId)
    if (!entry) return null
    const { lon, lat } = this.terrain.localToLonLat(entry.x, entry.z)
    return {
      id: entry.building.id,
      name: entry.building.name,
      lon,
      lat,
      zoneId: entry.building.zoneId,
      widthM: entry.building.widthM,
      depthM: entry.building.depthM,
      heightM: entry.building.heightM,
    }
  }

  /** 选中描边（传 null 取消） */
  selectBuilding(buildingId: string | null) {
    this.selectedId = buildingId
    this.releaseSelection()
    if (buildingId) this.applySelection(buildingId)
  }

  private applySelection(buildingId: string) {
    const entry = this.entries.get(buildingId)
    if (!entry) return
    const helper = new THREE.BoxHelper(entry.group, 0xf2a33c)
    helper.material.depthTest = false
    helper.material.transparent = true
    helper.renderOrder = 20
    this.terrain.scene.add(helper)
    this.selectionHelper = helper
  }

  private releaseSelection() {
    if (!this.selectionHelper) return
    this.terrain.scene.remove(this.selectionHelper)
    this.selectionHelper.geometry.dispose()
    ;(this.selectionHelper.material as THREE.Material).dispose()
    this.selectionHelper = null
  }

  /** 太阳方向变化时同步平行光方位与地面投影 */
  updateSun(direction: THREE.Vector3) {
    this.sunDir.copy(direction)
    this.sunLight.position.copy(direction).multiplyScalar(2600)
    this.sunLight.target = this.sunTarget
    this.rebuildShadows()
  }

  private clear() {
    this.buildingGroup.clear()
    this.entries.clear()
    this.releaseSelection()
    this.shadowGroup.clear()
    if (this.shadowMesh) {
      this.shadowMesh.geometry.dispose()
      ;(this.shadowMesh.material as THREE.Material).dispose()
      this.shadowMesh = null
    }
    for (const item of this.disposables) item.dispose()
    this.disposables = []
    for (const key of Object.keys(this.roofTops)) delete this.roofTops[key]
  }

  private rebuild() {
    this.clear()

    for (const building of this.buildings) {
      const { x, z } = this.terrain.lonLatToLocal(building.center[0], building.center[1])
      if (building.detail) {
        const group = new THREE.Group()
        detailedMeshes(building.detail, group, this.disposables)
        group.userData.buildingId = building.id
        this.buildingGroup.add(group)
        this.entries.set(building.id, { group, building, x, z })
        if (building.zoneId) this.roofTops[building.zoneId] = building.detail.baseY + building.heightM
        continue
      }
      const yaw = THREE.MathUtils.degToRad(-building.rotationDeg)
      const cos = Math.cos(yaw)
      const sin = Math.sin(yaw)
      const local = (u: number, v: number) => ({ x: x + u * cos + v * sin, z: z - u * sin + v * cos })

      // 建筑基底取四角地面高程均值，避免坡地上出现过大的悬空 / 埋深
      const corners = [
        local(-building.widthM / 2, -building.depthM / 2),
        local(building.widthM / 2, -building.depthM / 2),
        local(building.widthM / 2, building.depthM / 2),
        local(-building.widthM / 2, building.depthM / 2),
      ]
      const baseY =
        corners.reduce((sum, p) => sum + this.terrain.sampleGroundHeightLocal(p.x, p.z), 0) / corners.length
      if (building.zoneId) {
        this.roofTops[building.zoneId] = baseY + building.heightM
      }

      const style = BUILDING_STYLE[building.kind]
      const geometry = new THREE.BoxGeometry(building.widthM, building.heightM, building.depthM)
      geometry.translate(0, building.heightM / 2, 0)

      const frontTex = makeFacadeTexture(style, Math.round(building.widthM / 7), building.floors)
      const sideTex = makeFacadeTexture(style, Math.round(building.depthM / 7), building.floors)
      if (frontTex) this.disposables.push(frontTex)
      if (sideTex) this.disposables.push(sideTex)

      const frontMat = new THREE.MeshLambertMaterial({ map: frontTex ?? undefined, color: frontTex ? 0xffffff : style.wall })
      const sideMat = new THREE.MeshLambertMaterial({ map: sideTex ?? undefined, color: sideTex ? 0xffffff : style.wall })
      const roofMat = new THREE.MeshLambertMaterial({ color: style.roof })
      this.disposables.push(frontMat, sideMat, roofMat, geometry)

      const group = new THREE.Group()
      group.userData.buildingId = building.id
      group.position.set(x, baseY, z)
      group.rotation.y = yaw

      const mesh = new THREE.Mesh(geometry, [
        sideMat, // +X
        sideMat, // -X
        roofMat, // +Y
        roofMat, // -Y
        frontMat, // +Z
        frontMat, // -Z
      ])
      mesh.name = building.name
      mesh.userData.buildingId = building.id
      group.add(mesh)

      // 女儿墙（建筑组内局部坐标，随建筑整体移动）
      const parapetMat = new THREE.MeshLambertMaterial({ color: style.roof })
      this.disposables.push(parapetMat)
      const parapetHeight = 0.75
      const parapetThickness = 0.35
      const longGeo = new THREE.BoxGeometry(building.widthM, parapetHeight, parapetThickness)
      const sideGeo = new THREE.BoxGeometry(parapetThickness, parapetHeight, building.depthM)
      this.disposables.push(longGeo, sideGeo)
      const parapetY = building.heightM + parapetHeight / 2
      const edges: Array<[number, number, THREE.BufferGeometry]> = [
        [0, building.depthM / 2 - parapetThickness / 2, longGeo],
        [0, -building.depthM / 2 + parapetThickness / 2, longGeo],
        [building.widthM / 2 - parapetThickness / 2, 0, sideGeo],
        [-building.widthM / 2 + parapetThickness / 2, 0, sideGeo],
      ]
      for (const [ex, ez, edgeGeo] of edges) {
        const parapet = new THREE.Mesh(edgeGeo, parapetMat)
        parapet.position.set(ex, parapetY, ez)
        group.add(parapet)
      }

      // 楼梯间出屋面（办公 / 厂房 / 仓储）
      if (building.kind !== 'gate') {
        const stairGeo = new THREE.BoxGeometry(4.2, 2.8, 3.4)
        const stairMat = new THREE.MeshLambertMaterial({ color: style.roof })
        this.disposables.push(stairGeo, stairMat)
        const stair = new THREE.Mesh(stairGeo, stairMat)
        stair.position.set(
          -building.widthM / 2 + 3.2,
          building.heightM + 1.4,
          -building.depthM / 2 + 2.8,
        )
        group.add(stair)
      }

      if (building.zoneId === 'A-BUILDING' || building.id === 'bld-service-area-south') {
        const details = new THREE.Group()
        group.add(details)
        const model = new SiteModel(details, () => 0)
        detailServiceHall(model, building.widthM, building.depthM, building.heightM, false)
        model.finish()
        this.disposables.push(model)
      }

      this.buildingGroup.add(group)
      this.entries.set(building.id, { group, building, x, z })
    }

    this.root.visible = this.visible
    if (this.selectedId) this.applySelection(this.selectedId)
    this.rebuildShadows()
  }

  /** 建筑投影：沿太阳方向把屋顶轮廓投到地面，形成园区日照阴影 */
  private rebuildShadows() {
    this.shadowGroup.clear()
    if (this.shadowMesh) {
      this.shadowGroup.remove(this.shadowMesh)
      this.shadowMesh.geometry.dispose()
      ;(this.shadowMesh.material as THREE.Material).dispose()
      this.shadowMesh = null
    }
    if (this.sunDir.y <= 0.08 || !this.buildings.length) return

    const positions: number[] = []
    for (const entry of this.entries.values()) {
      const { x, z, building } = entry
      const yaw = THREE.MathUtils.degToRad(-building.rotationDeg)
      const cos = Math.cos(yaw)
      const sin = Math.sin(yaw)
      const t = building.heightM / this.sunDir.y
      const base = building.detail?.footprint ?? [
        [-building.widthM / 2, -building.depthM / 2],
        [building.widthM / 2, -building.depthM / 2],
        [building.widthM / 2, building.depthM / 2],
        [-building.widthM / 2, building.depthM / 2],
      ].map(([u, v]) => ({ x: x + u * cos + v * sin, z: z - u * sin + v * cos }))

      const projected = base.map((p) => {
        const px = p.x - this.sunDir.x * t
        const pz = p.z - this.sunDir.z * t
        return { x: px, z: pz, y: this.terrain.sampleGroundHeightLocal(px, pz) + 0.35 }
      })

      for (let i = 0; i < base.length; i++) {
        const b0 = base[i]
        const b1 = base[(i + 1) % base.length]
        const p0 = projected[i]
        const p1 = projected[(i + 1) % base.length]
        const y0 = this.terrain.sampleGroundHeightLocal(b0.x, b0.z) + 0.3
        const y1 = this.terrain.sampleGroundHeightLocal(b1.x, b1.z) + 0.3
        positions.push(b0.x, y0, b0.z, b1.x, y1, b1.z, p1.x, p1.y, p1.z)
        positions.push(b0.x, y0, b0.z, p1.x, p1.y, p1.z, p0.x, p0.y, p0.z)
      }
    }

    if (!positions.length) return
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    const material = new THREE.MeshBasicMaterial({
      color: 0x05070a,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    const mesh = new THREE.Mesh(geometry, material)
    this.shadowMesh = mesh
    this.shadowGroup.add(mesh)
  }

  dispose() {
    this.clear()
    this.terrain.overlayRoot.remove(this.root)
    this.terrain.scene.remove(this.hemi, this.sunLight, this.sunTarget)
  }
}
