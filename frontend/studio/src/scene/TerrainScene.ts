import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { Extent, TerrainMeshData } from '@/types'
import { buildDemoTerrain } from '@/lib/terrain/procedural'
import { buildImageryMosaic } from '@/lib/terrain/imageryMosaic'
import { computeTerrainShadow } from '@/lib/terrain/shadows'
import { createTerrainMaterial } from './terrainMaterial'
import { WorldSky, type SkyQuality } from '@/lib/sky/WorldSky'
import { SunClock, makeWorldFrame } from '@/lib/sky/weather'
import { createProjectGrid, type ProjectGrid } from '@/lib/projectGrid'

export interface SceneStats {
  fps: number
  triangles: number
  calls: number
  /** 屏幕中心处每像素地面米数（近似，用于比例尺） */
  metersPerPixel: number
  /** 相机朝向（正北为 0，顺时针） */
  headingDeg: number
}

export interface ScenePick {
  lon: number
  lat: number
  elev: number
}

export interface SceneCallbacks {
  onHeading?: (degrees: number) => void
  onStats?: (s: SceneStats) => void
  onPlanViewport?: (bounds: Extent) => void
  onPick?: (p: ScenePick | null) => void
  onSun?: (info: { day: number; time: number; elevation: number; azimuth: number }) => void
  onSkyReady?: () => void
  onSkyError?: (message: string) => void
  onInteract?: () => void
}

export type CameraPreset = 'overview' | 'drone' | 'human' | 'top'

interface CameraPose {
  position: THREE.Vector3
  target: THREE.Vector3
}

export interface TerrainSceneOptions {
  center: [number, number]
  extent: Extent
  baseElevation: number
  relief: number
  seed: number
  grid?: number
  callbacks?: SceneCallbacks
}

const NICE_INTERVALS = [5, 10, 20, 25, 50, 100, 200, 250, 500]

/**
 * 单个项目的三维地形场景。
 *
 * 组合：Three.js WebGL2 渲染器 + 程序化/服务地形网格 + takram 物理大气与体积云 +
 * 自定义地形着色器（等高线、坡度色带、按屏幕 UV 取天空色的大气雾）。
 * 世界系：X 东 / Y 天顶 / Z 南（与 takram ECEF 参考一致）。
 */
export class TerrainScene {
  readonly renderer: THREE.WebGLRenderer
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  readonly controls: OrbitControls
  private readonly mapCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 400000)
  private readonly mapControls: OrbitControls
  private planView = false
  private panTool = false
  private suspended = false
  private controlsEnabled = true
  readonly sky: WorldSky
  readonly sunClock: SunClock
  readonly projectGrid: ProjectGrid

  private readonly options: TerrainSceneOptions
  private readonly callbacks: SceneCallbacks
  private readonly container: HTMLElement
  private readonly material: THREE.ShaderMaterial
  private readonly terrainGroup = new THREE.Group()
  /** 业务图层挂载点（随地形高程夸张一起缩放） */
  readonly overlayRoot = new THREE.Group()
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointer = new THREE.Vector2()
  private readonly clock = new THREE.Clock()
  private readonly boundaryLine: THREE.Line
  private readonly marker: THREE.Group
  private skirt: THREE.Mesh | null = null

  private terrainMesh: THREE.Mesh | null = null
  private terrainData: TerrainMeshData | null = null
  private shadowAttr: THREE.BufferAttribute | null = null
  private readonly lastShadowSun = new THREE.Vector3(0, 1, 0)
  private lastShadowAt = 0
  private imagery: THREE.Texture | null = null
  private imageryVisible = false
  private resizeObserver: ResizeObserver | null = null
  private frames = 0
  private lastStatsAt = 0
  private elapsed = 0
  private pointerDirty = false
  private pointerInside = false
  private disposed = false
  private maxDim = 1000
  private terrainWidth = 1000
  private terrainHeight = 1000
  private lastHeading = -1
  private headingTurn: { start: number; delta: number; elapsed: number } | null = null
  private flight: { from: CameraPose; to: CameraPose; elapsed: number; duration: number } | null = null

  animateTime = false
  timeSpeed = 0.35
  cloudCoverage = 0
  haze = true
  exaggeration = 1.15
  wireframe = false
  contours = true
  shadowsEnabled = true
  shadowsSupported = true

  constructor(container: HTMLElement, options: TerrainSceneOptions) {
    this.container = container
    this.options = options
    this.projectGrid = createProjectGrid(options.center)
    this.callbacks = options.callbacks ?? {}

    const width = Math.max(1, container.clientWidth)
    const height = Math.max(1, container.clientHeight)

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.setSize(width, height, false)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 0.98
    this.renderer.setClearColor(0x070a0e, 1)
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    container.appendChild(this.renderer.domElement)

    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(50, width / height, 5, 400000)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.mapCamera.up.set(0, 0, -1)
    this.mapCamera.position.set(0, 50000, 0)
    this.mapControls = new OrbitControls(this.mapCamera, this.renderer.domElement)
    this.mapControls.enabled = false
    this.mapControls.enableRotate = false
    this.mapControls.screenSpacePanning = true
    this.mapControls.mouseButtons.LEFT = THREE.MOUSE.PAN
    this.mapControls.touches.ONE = THREE.TOUCH.PAN
    this.mapControls.minZoom = 0.3
    this.mapControls.maxZoom = 150
    this.mapControls.addEventListener('change', this.reportPlanViewport)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.075
    this.controls.minDistance = 1
    this.controls.maxDistance = 160000
    this.controls.maxPolarAngle = Math.PI * 0.5
    this.controls.autoRotateSpeed = 0.28
    this.controls.autoRotate = true
    this.controls.target.set(0, 0, 0)
    this.controls.addEventListener('start', () => {
      this.headingTurn = null
      this.flight = null
      this.controls.autoRotate = false
      this.callbacks.onInteract?.()
    })

    const frame = makeWorldFrame(options.center[0], options.center[1])
    this.sunClock = new SunClock(frame, options.center[0], 172, 17.6)
    this.sky = new WorldSky(this.renderer, this.camera, frame)
    this.scene.add(this.sky.mesh)

    this.material = createTerrainMaterial()
    this.scene.add(this.terrainGroup)
    this.overlayRoot.name = '业务图层'
    this.terrainGroup.add(this.overlayRoot)

    const accent = 0xf2a33c
    this.boundaryLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.85 }),
    )
    this.boundaryLine.name = '范围边界'
    this.terrainGroup.add(this.boundaryLine)

    this.marker = this.createMarker(accent)
    this.terrainGroup.add(this.marker)

    this.sky.ready
      .then(() => {
        if (this.disposed) return
        this.material.uniforms.uSkyTex.value = this.sky.texture
        this.material.uniforms.uUseSkyFog.value = 1
        this.callbacks.onSkyReady?.()
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        this.material.uniforms.uUseSkyFog.value = 0
        this.callbacks.onSkyError?.(message)
      })

    this.terrainGroup.scale.y = this.exaggeration
    this.material.uniforms.uExaggeration.value = this.exaggeration

    this.setSize()
    this.resizeObserver = new ResizeObserver(() => this.setSize())
    this.resizeObserver.observe(container)
    this.renderer.domElement.addEventListener('pointermove', this.onPointerMove)
    this.renderer.domElement.addEventListener('pointerleave', this.onPointerLeave)
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown)

    this.buildTerrain()
    this.applyLighting()
    this.resetCamera()
    this.renderer.setAnimationLoop(this.tick)
  }

  private createMarker(color: number) {
    const group = new THREE.Group()
    group.name = '场址标记'
    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(3.2, 3.2, 240, 8, 1, true),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false }),
    )
    post.position.y = 120
    group.add(post)
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(52, 60, 64),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.75,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    )
    ring.rotation.x = -Math.PI / 2
    ring.position.y = 4
    group.add(ring)
    return group
  }

  private buildTerrain() {
    const { extent, seed, baseElevation, relief, grid } = this.options
    const data = buildDemoTerrain({ extent, seed, baseElevation, relief, grid: grid ?? 256 }, this.projectGrid)
    this.setTerrain(data, baseElevation)
  }

  setTerrain(data: TerrainMeshData, baseElevation: number, extent?: Extent) {
    if (extent) this.options.extent = extent
    this.options.baseElevation = baseElevation
    const isDemo = data.kind === 'demo'
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3))
    geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3))
    geometry.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2))
    geometry.setAttribute('aElev', new THREE.BufferAttribute(data.elevations, 1))
    const shadowArray = new Float32Array(data.positions.length / 3).fill(1)
    const shadowAttr = new THREE.BufferAttribute(shadowArray, 1)
    geometry.setAttribute('aShadow', shadowAttr)
    this.shadowAttr = shadowAttr
    this.terrainData = data
    geometry.setIndex(new THREE.BufferAttribute(data.indices, 1))
    geometry.computeBoundingSphere()

    if (this.terrainMesh) {
      this.terrainGroup.remove(this.terrainMesh)
      this.terrainMesh.geometry.dispose()
    }
    const mesh = new THREE.Mesh(geometry, this.material)
    mesh.name = '地形网格'
    this.terrainMesh = mesh
    this.terrainGroup.add(mesh)

    const u = this.material.uniforms
    u.uMinElev.value = data.minElev
    u.uMaxElev.value = data.maxElev
    const range = Math.max(1, data.maxElev - data.minElev)
    u.uContourInterval.value = NICE_INTERVALS.find((v) => range / v <= 13) ?? 500

    this.maxDim = Math.max(data.widthM, data.heightM)
    this.terrainWidth = data.widthM
    this.terrainHeight = data.heightM
    u.uFogDensity.value = 0.3 / this.maxDim

    // 范围边界 / 切割侧壁：仅适用于规则网格（演示高程）
    const grid = Math.round(Math.sqrt(data.positions.length / 3))
    if (isDemo) {
      this.boundaryLine.visible = true
      const pts: number[] = []
      const push = (idx: number) => {
        pts.push(
          data.positions[idx * 3],
          data.positions[idx * 3 + 1] + 2,
          data.positions[idx * 3 + 2],
        )
      }
      for (let i = 0; i < grid; i++) push(i)
      for (let j = 1; j < grid; j++) push(j * grid + grid - 1)
      for (let i = grid - 2; i >= 0; i--) push((grid - 1) * grid + i)
      for (let j = grid - 2; j >= 1; j--) push(j * grid)
      push(0)
      this.boundaryLine.geometry.dispose()
      this.boundaryLine.geometry = new THREE.BufferGeometry()
      this.boundaryLine.geometry.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(pts, 3),
      )
      this.buildSkirt(grid, data)
    } else {
      this.boundaryLine.visible = false
      if (this.skirt) {
        this.terrainGroup.remove(this.skirt)
        this.skirt.geometry.dispose()
        ;(this.skirt.material as THREE.Material).dispose()
        this.skirt = null
      }
    }

    // 在项目坐标原点放置场址标记。
    if (isDemo) {
      this.marker.position.set(0, this.sampleGroundHeightLocal(0, 0), 0)
    } else {
      const count = data.positions.length / 3
      let bestY = 0
      let bestD = Infinity
      for (let i = 0; i < count; i++) {
        const x = data.positions[i * 3]
        const z = data.positions[i * 3 + 2]
        const d = x * x + z * z
        if (d < bestD) {
          bestD = d
          bestY = data.positions[i * 3 + 1]
        }
      }
      this.marker.position.set(0, bestY, 0)
    }
    this.marker.scale.setScalar(Math.max(0.1, this.maxDim / 18000))

    this.shadowsSupported = isDemo
    this.material.uniforms.uShadowOn.value = isDemo && this.shadowsEnabled ? 1 : 0

    this.applyExaggeration()
    this.refreshShadow(true)
    this.resetCamera()
  }

  setImagery(url: string | null, onError?: () => void) {
    this.clearImagery()
    if (!url) return
    new THREE.TextureLoader().load(
      url,
      (texture) => this.applyImageryTexture(texture),
      undefined,
      () => {
        this.clearImagery()
        onError?.()
      },
    )
  }

  async showDownloadedImagery(url: string, signal: AbortSignal): Promise<boolean> {
    try {
      const texture = await new THREE.TextureLoader().loadAsync(url)
      if (this.disposed || signal.aborted) { texture.dispose(); return false }
      this.applyImageryTexture(texture, true)
      return true
    } catch {
      return false
    }
  }

  /** 按项目范围抓取卫星瓦片并拼成镶嵌图，贴合到地形上（本地链路） */
  async showExtentImagery(
    extent: Extent,
    onProgress?: (loaded: number, total: number) => void,
    options?: { detailedSatellite: boolean; signal: AbortSignal },
  ): Promise<boolean> {
    if (!options?.detailedSatellite) this.clearImagery()
    const texture = await buildImageryMosaic({ extent, onProgress, signal: options?.signal,
      size: options?.detailedSatellite ? Math.min(4096, this.renderer.capabilities.maxTextureSize) : 2048,
      maxZoom: options?.detailedSatellite ? 19 : 15, satelliteOnly: options?.detailedSatellite })
    if (!texture || this.disposed || options?.signal.aborted) {
      texture?.dispose()
      return false
    }
    this.applyImageryTexture(texture)
    return true
  }

  private applyImageryTexture(texture: THREE.Texture, unlit = false) {
    this.imagery?.dispose()
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy())
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping
    this.imagery = texture
    this.material.uniforms.uImagery.value = texture
    this.imageryVisible = true
    this.material.uniforms.uHasImagery.value = 1
    this.material.uniforms.uUnlitImagery.value = unlit ? 1 : 0
  }

  get imageryZoom(): number | undefined {
    return this.imagery?.userData.zoom
  }

  setImageryVisible(on: boolean) {
    this.imageryVisible = on
    this.material.uniforms.uHasImagery.value = on && this.imagery ? 1 : 0
  }

  get hasImagery() {
    return !!this.imagery
  }

  get terrainKind() {
    return this.terrainData?.kind ?? 'none'
  }

  get terrainVertexCount() {
    return this.terrainData ? this.terrainData.positions.length / 3 : 0
  }

  get terrainElevationRange() {
    return this.terrainData ? [this.terrainData.minElev, this.terrainData.maxElev] : null
  }

  /** 当前地形对应的经纬度范围 */
  get terrainExtent(): Extent {
    return this.options.extent
  }

  /** 地形在局部米制坐标中的尺寸 */
  get terrainSize(): { widthM: number; heightM: number } {
    return { widthM: this.terrainWidth, heightM: this.terrainHeight }
  }

  /** 太阳方向（世界系单位向量，X 东 / Y 天顶 / Z 南） */
  get shadowTerrain() {
    return this.terrainMesh
  }

  get sunDirection(): THREE.Vector3 {
    return this.sunClock.sunDirection
  }

  /** 经纬度 → 场景局部米制坐标（X 东 / Z 南） */
  lonLatToLocal(lon: number, lat: number): { x: number; z: number } {
    return this.projectGrid.toLocal(lon, lat)
  }

  /** 场景局部米制坐标 → 经纬度 */
  localToLonLat(x: number, z: number): { lon: number; lat: number } {
    return this.projectGrid.toLonLat(x, z)
  }

  /** 采样地形表面高程（局部米制坐标，未乘高程夸张） */
  sampleGroundHeightLocal(x: number, z: number): number {
    const data = this.terrainData
    if (!data) return 0
    if (data.kind === 'demo') {
      const grid = Math.round(Math.sqrt(data.positions.length / 3))
      if (grid < 2) return 0
      const { lon, lat } = this.localToLonLat(x, z)
      const { west, south, east, north } = this.options.extent
      const tx = THREE.MathUtils.clamp((lon - west) / (east - west) * (grid - 1), 0, grid - 1)
      const tz = THREE.MathUtils.clamp((north - lat) / (north - south) * (grid - 1), 0, grid - 1)
      const i0 = Math.floor(tx)
      const j0 = Math.floor(tz)
      const i1 = Math.min(grid - 1, i0 + 1)
      const j1 = Math.min(grid - 1, j0 + 1)
      const fx = tx - i0
      const fz = tz - j0
      const y = (i: number, j: number) => data.positions[(j * grid + i) * 3 + 1]
      const y00 = y(i0, j0)
      const y10 = y(i1, j0)
      const y01 = y(i0, j1)
      const y11 = y(i1, j1)
      return y00 * (1 - fx) * (1 - fz) + y10 * fx * (1 - fz) + y01 * (1 - fx) * fz + y11 * fx * fz
    }
    return this.groundHeightAt(x, z) / Math.max(0.01, this.exaggeration)
  }

  /** 画布 DOM 元素（供业务层挂接拾取与拖拽交互） */
  get domElement(): HTMLCanvasElement {
    return this.renderer.domElement
  }

  /** 拾取指定对象集合（支持 InstancedMesh，命中结果按距离排序） */
  raycastAt(clientX: number, clientY: number, objects: THREE.Object3D[]): THREE.Intersection[] {
    if (!objects.length) return []
    this.raycaster.setFromCamera(this.ndcFromClient(clientX, clientY), this.activeCamera)
    return this.raycaster.intersectObjects(objects, true)
  }

  /** 屏幕坐标拾取地形表面，返回局部米制 XZ 与经纬度 */
  pickTerrainPoint(
    clientX: number,
    clientY: number,
  ): { x: number; z: number; lon: number; lat: number } | null {
    if (!this.terrainMesh) return null
    this.raycaster.setFromCamera(this.ndcFromClient(clientX, clientY), this.activeCamera)
    const hit = this.raycaster.intersectObject(this.terrainMesh, false)[0]
    if (!hit) return null
    const { lon, lat } = this.localToLonLat(hit.point.x, hit.point.z)
    return { x: hit.point.x, z: hit.point.z, lon, lat }
  }

  planPickTolerance(pixels = 10) {
    return (this.mapCamera.top - this.mapCamera.bottom) / this.mapCamera.zoom *
      pixels / Math.max(1, this.domElement.getBoundingClientRect().height)
  }

  /** 拖拽实体时临时关闭相机交互 */
  setControlsEnabled(on: boolean) {
    this.controlsEnabled = on
    this.controls.enabled = on && !this.planView
    this.mapControls.enabled = on && this.planView
    if (!on) this.controls.autoRotate = false
  }

  setPanTool(enabled: boolean) {
    this.panTool = enabled
    this.controls.mouseButtons.LEFT = enabled ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE
    this.controls.touches.ONE = enabled ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE
  }

  isCameraPanGesture(event: PointerEvent) {
    return !this.planView && (this.panTool || event.shiftKey || event.ctrlKey || event.metaKey)
  }

  zoomBy(factor: number) {
    this.headingTurn = null
    if (this.planView) {
      this.mapCamera.zoom = THREE.MathUtils.clamp(
        this.mapCamera.zoom * factor, this.mapControls.minZoom, this.mapControls.maxZoom,
      )
      this.mapCamera.updateProjectionMatrix()
      this.reportPlanViewport()
    } else {
      this.flight = null
      this.controls.autoRotate = false
      const target = this.controls.target
      const distance = THREE.MathUtils.clamp(
        this.controls.getDistance() / factor, this.controls.minDistance, this.controls.maxDistance,
      )
      this.camera.position.sub(target).setLength(distance).add(target)
      this.controls.update()
    }
    this.pointerDirty = true
  }
  private get headingDeg() {
    if (this.planView) return 0
    const offset = this.camera.position
    const target = this.controls.target
    return (THREE.MathUtils.radToDeg(Math.atan2(target.x - offset.x, offset.z - target.z)) + 360) % 360
  }

  private rotateToHeading(degrees: number) {
    const target = this.controls.target
    const dx = this.camera.position.x - target.x
    const dz = this.camera.position.z - target.z
    const radius = Math.hypot(dx, dz)
    const angle = THREE.MathUtils.degToRad(degrees)
    this.camera.position.x = target.x - Math.sin(angle) * radius
    this.camera.position.z = target.z + Math.cos(angle) * radius
    this.pointerDirty = true
  }

  setHeading(degrees: number, animate: boolean) {
    if (this.planView || !this.controls.enabled) return
    this.flight = null
    this.controls.autoRotate = false
    this.callbacks.onInteract?.()
    const start = this.headingDeg
    const delta = THREE.MathUtils.euclideanModulo(degrees - start + 180, 360) - 180
    this.headingTurn = animate ? { start, delta, elapsed: 0 } : null
    if (!animate) this.rotateToHeading(degrees)
  }

  private get activeCamera() {
    return this.planView ? this.mapCamera : this.camera
  }

  setPlanView(on: boolean, link = true) {
    if (on === this.planView) return
    const target = on ? this.controls.target : this.mapControls.target
    const { lon, lat } = this.localToLonLat(target.x, target.z)
    const perspectiveFactor = 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))
    const span = on ? this.camera.position.distanceTo(target) * perspectiveFactor :
      (this.mapCamera.top - this.mapCamera.bottom) / this.mapCamera.zoom
    this.planView = on
    this.sky.mesh.visible = !on
    this.material.uniforms.uPlanView.value = on ? 1 : 0
    this.headingTurn = null
    this.flight = null
    this.controls.autoRotate = false
    this.setControlsEnabled(this.controlsEnabled)
    this.pointerDirty = true
    if (link) this.focusLonLat(lon, lat, on ? span : span / perspectiveFactor, false)
    else if (on) this.fitPlanView()
  }

  getPlanViewport() {
    const camera = this.mapCamera
    const { x, z } = camera.position
    const corners = [camera.left, camera.right].flatMap(dx => [camera.top, camera.bottom].map(
      dy => this.localToLonLat(x + dx / camera.zoom, z - dy / camera.zoom),
    ))
    return {
      west: Math.min(...corners.map(point => point.lon)),
      east: Math.max(...corners.map(point => point.lon)),
      south: Math.min(...corners.map(point => point.lat)),
      north: Math.max(...corners.map(point => point.lat)),
    }
  }

  private reportPlanViewport = () => {
    if (this.planView) this.callbacks.onPlanViewport?.(this.getPlanViewport())
  }

  fitPlanView() {
    this.mapControls.target.set(0, 0, 0)
    this.mapCamera.position.set(0, 50000, 0)
    this.mapCamera.zoom = 1
    this.resizePlanCamera(this.camera.aspect)
    this.mapControls.update()
    this.reportPlanViewport()
  }

  private resizePlanCamera(aspect: number) {
    const half = Math.max(this.terrainHeight / 2, this.terrainWidth / (2 * aspect)) * 1.12
    this.mapCamera.left = -half * aspect
    this.mapCamera.right = half * aspect
    this.mapCamera.top = half
    this.mapCamera.bottom = -half
    this.mapCamera.updateProjectionMatrix()
  }

  private ndcFromClient(clientX: number, clientY: number) {
    const rect = this.renderer.domElement.getBoundingClientRect()
    return new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    )
  }

  clearImagery() {
    this.imagery?.dispose()
    this.imagery = null
    this.imageryVisible = false
    this.material.uniforms.uImagery.value = null
    this.material.uniforms.uHasImagery.value = 0
  }

  /** 由时间与云量重新计算光照、天空与雾 */
  applyLighting() {    const daylight = this.sunClock.daylight
    this.sky.setLighting(this.sunClock.sunDirection, this.cloudCoverage, daylight, this.haze)

    const u = this.material.uniforms
    u.uSunDir.value.copy(this.sunClock.sunDirection)
    const sunColor = new THREE.Color()
    this.sky.sunLightColor(sunColor)
    u.uSunColor.value.copy(sunColor)
    u.uDaylight.value = daylight

    const night = new THREE.Color(0.05, 0.07, 0.11)
    const day = new THREE.Color(0.28, 0.33, 0.38)
    const dusk = new THREE.Color(0.35, 0.24, 0.2)
    const duskWeight = Math.max(0, 1 - Math.abs(daylight - 0.32) / 0.32)
    const ambient = night.clone().lerp(day, daylight).lerp(dusk, duskWeight * 0.55)
    u.uAmbient.value.copy(ambient)
    u.uFogColor.value.copy(ambient).multiplyScalar(1.45)
    u.uSkyFogGain.value = 0.28

    this.refreshShadow()
    if (!this.planView) this.sky.update(this.elapsed * 1000, true)
    this.callbacks.onSun?.({
      day: this.sunClock.dayOfYear,
      time: this.sunClock.timeOfDay,
      elevation: this.sunClock.sunElevationDeg,
      azimuth: this.sunClock.sunAzimuthDeg,
    })
  }

  setDate(dayOfYear: number, timeOfDay: number) {
    this.sunClock.setDate(dayOfYear, timeOfDay)
    this.applyLighting()
  }

  setAnimateTime(on: boolean) {
    this.animateTime = on
  }

  setTimeSpeed(speed: number) {
    this.timeSpeed = speed
  }

  setCloudCoverage(value: number) {
    this.cloudCoverage = value
    this.applyLighting()
  }

  setHaze(on: boolean) {
    this.haze = on
    this.applyLighting()
  }

  setContours(on: boolean) {
    this.contours = on
    this.material.uniforms.uShowContour.value = on ? 1 : 0
  }

  setWireframe(on: boolean) {
    this.wireframe = on
    this.material.wireframe = on
  }

  setExaggeration(value: number) {
    this.exaggeration = value
    this.applyExaggeration()
  }

  private applyExaggeration() {
    this.terrainGroup.scale.y = this.exaggeration
    this.material.uniforms.uExaggeration.value = this.exaggeration
    if (this.terrainData) this.refreshShadow(true)
  }

  setShadows(on: boolean) {
    this.shadowsEnabled = on
    this.material.uniforms.uShadowOn.value = on ? 1 : 0
    if (on) this.refreshShadow(true)
  }

  /**
   * 重新烘焙地形自阴影。太阳角度变化超过约 1° 或强制时重算，
   * 限流 300 ms，避免时间流动时每帧重算。
   */
  private refreshShadow(force = false) {
    const data = this.terrainData
    const attr = this.shadowAttr
    if (!data || !attr || !this.shadowsEnabled || !this.shadowsSupported) return
    const sun = this.sunClock.sunDirection
    const now = performance.now()
    if (!force) {
      if (this.lastShadowSun.angleTo(sun) < 0.017) return
      if (now - this.lastShadowAt < 300) return
    }
    const grid = Math.round(Math.sqrt(data.positions.length / 3))
    const shadows = computeTerrainShadow({
      positions: data.positions,
      grid,
      widthM: data.widthM,
      heightM: data.heightM,
      // 高度被夸张后的等效太阳高度角
      sunX: sun.x,
      sunY: sun.y / Math.max(0.2, this.exaggeration),
      sunZ: sun.z,
    })
    ;(attr.array as Float32Array).set(shadows)
    attr.needsUpdate = true
    this.lastShadowSun.copy(sun)
    this.lastShadowAt = now
  }

  /**
   * 切割侧壁：沿场地边界向下延伸，让地形呈现为一块有厚度的实体模型，
   * 而不是一张悬空的片。
   */
  private buildSkirt(grid: number, data: TerrainMeshData) {
    if (this.skirt) {
      this.terrainGroup.remove(this.skirt)
      this.skirt.geometry.dispose()
      ;(this.skirt.material as THREE.Material).dispose()
      this.skirt = null
    }
    const loop: number[] = []
    for (let i = 0; i < grid; i++) loop.push(i)
    for (let j = 1; j < grid; j++) loop.push(j * grid + grid - 1)
    for (let i = grid - 2; i >= 0; i--) loop.push((grid - 1) * grid + i)
    for (let j = grid - 2; j >= 1; j--) loop.push(j * grid)

    const depth = Math.max(200, this.options.relief * 0.5)
    const positions: number[] = []
    const colors: number[] = []
    const indices: number[] = []
    const n = loop.length

    for (let i = 0; i < n; i++) {
      const idx = loop[i]
      const x = data.positions[idx * 3]
      const y = data.positions[idx * 3 + 1]
      const z = data.positions[idx * 3 + 2]
      positions.push(x, y, z)
      colors.push(0.19, 0.21, 0.24)
      positions.push(x, y - depth, z)
      colors.push(0.03, 0.04, 0.06)
    }
    for (let i = 0; i < n; i++) {
      const a = i * 2
      const b = ((i + 1) % n) * 2
      indices.push(a, b, a + 1, b, b + 1, a + 1)
    }

    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
    geometry.setIndex(indices)
    const material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      toneMapped: true,
    })
    this.skirt = new THREE.Mesh(geometry, material)
    this.skirt.name = '地形侧壁'
    this.terrainGroup.add(this.skirt)
  }

  setSkyQuality(quality: SkyQuality) {
    this.sky.configure(quality)
  }

  setAutoRotate(on: boolean) {
    this.controls.autoRotate = on
  }

  /** 场址标记显隐 */
  setMarkerVisible(on: boolean) {
    this.marker.visible = on
  }

  /** 复位到进入场景时的默认机位（低空无人机视角） */
  resetCamera() {
    this.setCameraPreset('drone', false)
  }

  /** 切换预设机位；animate 为 false 时立即跳转（首次进入场景） */
  setCameraPreset(preset: CameraPreset, animate = true, framing = 1) {
    this.headingTurn = null
    const pose = this.cameraPose(preset)
    pose.position.sub(pose.target).multiplyScalar(framing).add(pose.target)
    if (!animate) {
      this.flight = null
      this.camera.position.copy(pose.position)
      this.controls.target.copy(pose.target)
      this.controls.update()
      return
    }
    this.flight = {
      from: { position: this.camera.position.clone(), target: this.controls.target.clone() },
      to: pose,
      elapsed: 0,
      duration: 1100,
    }
  }
  /** 聚焦到指定经纬度（用于候选区域定位） */
  focusLonLat(lon: number, lat: number, distance = 420, animate = true, fromNorth = false, elevation?: number) {
    this.headingTurn = null
    const { x, z } = this.lonLatToLocal(lon, lat)
    if (this.planView) {
      this.mapControls.target.set(x, 0, z)
      this.mapCamera.position.set(x, 50000, z)
      this.mapCamera.zoom = THREE.MathUtils.clamp((this.mapCamera.top - this.mapCamera.bottom) / distance, 0.3, 150)
      this.mapCamera.updateProjectionMatrix()
      this.mapControls.update()
      this.reportPlanViewport()
      return
    }
    const height = elevation ?? this.sampleGroundHeightLocal(x, z) * this.exaggeration
    const target = new THREE.Vector3(x, height, z)
    const position = new THREE.Vector3(x + distance * 0.42, height + distance * 0.55, z + distance * (fromNorth ? -0.68 : 0.68))
    this.controls.autoRotate = false
    if (!animate) {
      this.flight = null
      this.camera.position.copy(position)
      this.controls.target.copy(target)
      this.controls.update()
      return
    }
    this.flight = {
      from: { position: this.camera.position.clone(), target: this.controls.target.clone() },
      to: { position, target },
      elapsed: 0,
      duration: 900,
    }
  }
  private cameraPose(preset: CameraPreset): CameraPose {
    const d = this.maxDim
    switch (preset) {
      case 'overview':
        return {
          position: new THREE.Vector3(d * 0.03, d * 0.34, d * 0.98),
          target: new THREE.Vector3(0, 0, 0),
        }
      case 'top':
        return {
          position: new THREE.Vector3(0, d * 0.72, d * 0.02),
          target: new THREE.Vector3(0, 0, 0),
        }
      case 'human': {
        const z = d * 0.22
        const ground = this.groundHeightAt(0, z)
        return {
          // 人眼高 1.7 m，目标略低于视点以保持接近水平的视线
          position: new THREE.Vector3(0, ground + 1.7, z),
          target: new THREE.Vector3(0, ground + 1.4, 0),
        }
      }
      case 'drone':
      default:
        return {
          // 低空航拍：绕场址斜视，比全景机位低一个数量级
          position: new THREE.Vector3(d * 0.3, d * 0.1, d * 0.62),
          target: new THREE.Vector3(0, 0, 0),
        }
    }
  }

  /** 取地形表面高程（世界坐标），用于人高视角落地 */
  private groundHeightAt(x: number, z: number) {
    if (!this.terrainMesh) return 0
    this.terrainGroup.updateMatrixWorld(true)
    this.raycaster.set(
      new THREE.Vector3(x, this.maxDim * 3, z),
      new THREE.Vector3(0, -1, 0),
    )
    const hit = this.raycaster.intersectObject(this.terrainMesh, false)[0]
    return hit ? hit.point.y : 0
  }

  private onPointerMove = (event: PointerEvent) => {
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    )
    this.pointerInside = true
    this.pointerDirty = true
  }

  private onPointerLeave = () => {
    this.pointerInside = false
    this.callbacks.onPick?.(null)
  }

  private onPointerDown = () => {
    this.controls.autoRotate = false
  }

  private pick() {
    if (!this.terrainMesh || !this.pointerInside) return
    this.raycaster.setFromCamera(this.pointer, this.activeCamera)
    const hits = this.raycaster.intersectObject(this.terrainMesh, false)
    if (!hits.length) {
      this.callbacks.onPick?.(null)
      return
    }
    const p = hits[0].point
    const { lon, lat } = this.localToLonLat(p.x, p.z)
    const elev = p.y / this.exaggeration + this.options.baseElevation
    this.callbacks.onPick?.({ lon, lat, elev })
  }

  private setSize() {
    if (this.suspended) return
    const width = Math.max(1, this.container.clientWidth)
    const height = Math.max(1, this.container.clientHeight)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.resizePlanCamera(this.camera.aspect)
    this.renderer.setSize(width, height, false)
    this.sky.setSize(width, height)
    this.reportPlanViewport()
  }

  setSuspended(on: boolean) {
    if (this.disposed || this.suspended === on) return
    this.suspended = on
    this.renderer.setAnimationLoop(on ? null : this.tick)
    if (on) this.onPointerLeave()
    else {
      this.clock.getDelta()
      this.setSize()
    }
  }

  private tick = () => {
    if (this.disposed) return
    const dt = Math.min(0.1, this.clock.getDelta())
    this.elapsed += dt

    if (this.animateTime) {
      this.sunClock.advance(dt, this.timeSpeed)
      this.applyLighting()
    }

    if (this.flight) {
      const f = this.flight
      f.elapsed += dt * 1000
      const t = Math.min(1, f.elapsed / f.duration)
      const k = t * t * (3 - 2 * t)
      this.camera.position.lerpVectors(f.from.position, f.to.position, k)
      this.controls.target.lerpVectors(f.from.target, f.to.target, k)
      if (t >= 1) this.flight = null
    }

    const turn = this.headingTurn
    if (turn) {
      turn.elapsed += dt
      const t = Math.min(1, turn.elapsed / 0.45)
      this.rotateToHeading(turn.start + turn.delta * (t * t * (3 - 2 * t)))
      if (t === 1) this.headingTurn = null
    }

    if (this.planView) this.mapControls.update()
    else {
      this.controls.update()
      // Keep the overview depth precision while allowing meter-scale inspection.
      const near = THREE.MathUtils.clamp(this.controls.getDistance() * 0.02, 0.05, 5)
      if (this.camera.near !== near) {
        this.camera.near = near
        this.camera.updateProjectionMatrix()
      }
    }
    const headingDeg = this.headingDeg
    if (headingDeg !== this.lastHeading) {
      this.lastHeading = headingDeg
      this.callbacks.onHeading?.(headingDeg)
    }
    if (this.pointerDirty) {
      this.pointerDirty = false
      this.pick()
    }

    if (!this.planView) this.sky.update(this.elapsed * 1000)
    this.renderScene()

    this.frames++
    const now = performance.now()
    if (now - this.lastStatsAt > 500) {
      const fps = Math.round((this.frames * 1000) / (now - this.lastStatsAt))
      const distance = this.camera.position.distanceTo(this.controls.target)
      const metersPerPixel =
        (this.planView ? (this.mapCamera.top - this.mapCamera.bottom) / this.mapCamera.zoom :
          2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2) * distance) /
        Math.max(1, this.container.clientHeight)
      this.callbacks.onStats?.({
        fps,
        triangles: this.renderer.info.render.triangles,
        calls: this.renderer.info.render.calls,
        metersPerPixel,
        headingDeg,
      })
      this.frames = 0
      this.lastStatsAt = now
    }
  }

  private renderScene() {
    this.renderer.render(this.scene, this.activeCamera)
    if (!this.planView) this.sky.composite()
  }

  capture(): string {
    this.renderScene()
    return this.renderer.domElement.toDataURL('image/jpeg', 0.9)
  }

  destroy() {
    this.disposed = true
    try {
      this.renderer.setAnimationLoop(null)
      this.resizeObserver?.disconnect()
      this.renderer.domElement.removeEventListener('pointermove', this.onPointerMove)
      this.renderer.domElement.removeEventListener('pointerleave', this.onPointerLeave)
      this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown)
      this.controls.dispose()
      this.mapControls.dispose()
      this.sky.dispose()
      this.terrainMesh?.geometry.dispose()
      this.material.dispose()
      this.imagery?.dispose()
      this.boundaryLine.geometry.dispose()
      ;(this.boundaryLine.material as THREE.Material).dispose()
      this.skirt?.geometry.dispose()
      ;(this.skirt?.material as THREE.Material | undefined)?.dispose()
      this.renderer.dispose()
    } catch (err) {
      console.warn('[terrain] dispose error:', err)
    } finally {
      this.renderer.domElement.remove()
    }
  }
}
