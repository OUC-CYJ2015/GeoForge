<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import { useNewEnergyStore } from '@/stores/newEnergy'
import { TerrainScene, type CameraPreset, type ScenePick, type SceneStats } from '@/scene/TerrainScene'
import { equipmentModel, PV_WIDTH_M, PV_DEPTH_M } from '@/lib/newenergy/equipment'
import { EnergyLayer, type EnergyLayerVisibility } from '@/scene/EnergyLayer'
import { ParkLayer } from '@/scene/ParkLayer'
import { ServiceAreaLayer } from '@/scene/ServiceAreaLayer'
import { ObjectEditor, type EditorSelection } from '@/scene/ObjectEditor'
import DrawingRecognitionDialog from '@/components/newenergy/DrawingRecognitionDialog.vue'
import SceneTreePanel from '@/components/newenergy/SceneTreePanel.vue'
import PvFeasibilityDialog from '@/components/newenergy/PvFeasibilityDialog.vue'
import SiteDesignDialog from '@/components/newenergy/SiteDesignDialog.vue'
import { ZONE_KIND_META } from '@/lib/newenergy/engine'
import { SERVICE_AREA_DWG, SERVICE_AREA_EXTENT, SERVICE_AREA_ID, SERVICE_AREA_IMAGERY, SERVICE_AREA_IMAGERY_DETAIL, SERVICE_AREA_LAYERS } from '@/lib/newenergy/serviceArea'
import { buildParkBuildings } from '@/lib/newenergy/park'
import type { SkyQuality } from '@/lib/sky/WorldSky'
import type { EnergyConstraints, EnergyFacility, EnergyObjectives, EnergyRecognitionResult, Project } from '@/types'
import { toast } from '@/lib/toast'
import { fmtDms } from '@/lib/geo'
import { formatDayOfYear } from '@/lib/sky/weather'

const route = useRoute()
const router = useRouter()
const store = useProjectsStore()
const ne = useNewEnergyStore()

store.init()
ne.init()

const id = computed(() => String(route.params.id))
const project = computed(() => store.byId(id.value))
const isServiceArea = computed(() => id.value === SERVICE_AREA_ID)
const drawingConfirmed = ref(false)
const feasibilityOpen = ref(false)
const siteDesignOpen = ref(false)
const siteSourcesOpen = ref(false)
const siteFeasibility = shallowRef<{ project: Project; facilities: EnergyFacility[] }>()
const roofPanels = computed(() => facilities.value.filter((item) => item.kind === 'pv' && item.zoneId === 'A-BUILDING'))
const roofCapacity = computed(() => roofPanels.value.reduce((sum, item) => sum + (item.capacityKw ?? 0), 0))

// 首帧即有数据，避免三维图层空转
const initialProject = store.byId(id.value)
if (initialProject) ne.ensure(initialProject)

const record = computed(() => ne.of(id.value))
const scheme = computed(() => (record.value ? ne.activeScheme(id.value) : null))
const zones = computed(() => record.value?.zones ?? [])
const facilities = computed(() => scheme.value?.facilities ?? [])
const metrics = computed(() => scheme.value?.metrics ?? null)
const constraints = computed(() => record.value?.constraints)
const objectives = computed(() => record.value?.objectives)
const drawings = computed(() => store.drawingsOf(id.value))

/** 园区建筑物：屋顶候选区域生成建筑实体，另补充配套建筑（含手动偏移） */
const buildings = computed(() => {
  const p = project.value
  return p ? buildParkBuildings(p, zones.value, record.value?.buildingOffsets ?? {}) : []
})

/** 南京市中心的近似坐标，用于筛选附近站址 */
const NANJING_CENTER: [number, number] = [118.7969, 32.0603]
const NANJING_SITE_ID = 'gf-nanjing-jiangning'

function distanceKm(a: [number, number], b: [number, number]) {
  const rad = Math.PI / 180
  const dLat = (b[1] - a[1]) * rad
  const dLon = (b[0] - a[0]) * rad
  const lat1 = a[1] * rad
  const lat2 = b[1] * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(h))
}

/** 南京市附近（≤150 km）的站址，当前项目始终保留 */
const siteOptions = computed(() =>
  store.projects
    .filter((p) => p.system === 'newenergy')
    .map((p) => ({ id: p.id, name: p.name, distance: distanceKm(p.center, NANJING_CENTER) }))
    .filter((p) => p.distance <= 150 || p.id === id.value)
    .sort((a, b) => a.distance - b.distance),
)

const isNanjingSite = computed(() => id.value === NANJING_SITE_ID)

function switchSite(event: Event) {
  const siteId = (event.target as HTMLSelectElement).value
  if (siteId && siteId !== id.value) router.push({ name: 'newenergy', params: { id: siteId } })
}

function openNanjingSite() {
  if (!isNanjingSite.value) router.push({ name: 'newenergy', params: { id: NANJING_SITE_ID } })
}

const sortedZones = computed(() => [...zones.value].sort((a, b) => b.score - a.score))
const enabledZones = computed(() => zones.value.filter((z) => z.enabled && z.suitable))

const analyzing = computed(() => record.value?.analyzing ?? false)
const progress = computed(() => record.value?.progress ?? 0)
const liveAdjust = computed(() => record.value?.liveAdjust ?? false)

/** 窄屏侧栏以抽屉方式开关 */
const leftOpen = ref(window.innerWidth >= 960)
const rightOpen = ref(window.innerWidth >= 960)

/** 左侧面板分组页签 */
type LeftTabKey = 'scene' | 'environment' | 'data' | 'zones'
const leftTab = ref<LeftTabKey>('scene')
const leftTabs = computed<Array<{ key: LeftTabKey; label: string; meta: string }>>(() => [
  { key: 'scene', label: '场景', meta: '' },
  { key: 'environment', label: '环境', meta: '' },
  { key: 'data', label: '数据', meta: String(record.value?.datasets.length ?? 0) },
  { key: 'zones', label: '区域', meta: `${enabledZones.value.length}/${zones.value.length}` },
])

function onWindowResize() {
  if (window.innerWidth < 960) {
    leftOpen.value = false
    rightOpen.value = false
  }
}

/* ============================================================
 *  三维场景
 * ============================================================ */
const container = ref<HTMLDivElement>()
const sceneRef = shallowRef<TerrainScene | null>(null)
const layerRef = shallowRef<EnergyLayer | null>(null)
const parkLayerRef = shallowRef<ParkLayer | null>(null)
let serviceAreaLayer: ServiceAreaLayer | undefined
const editorRef = shallowRef<ObjectEditor | null>(null)
const selection = ref<EditorSelection | null>(null)
const selectedEquipment = computed(() => {
  if (!selection.value || selection.value.type === 'building') return null
  const facility = facilities.value.find((item) => item.id === selection.value?.id)
  if (!facility) return null
  return {
    facility,
    model: equipmentModel(facility, zones.value.find((zone) => zone.id === facility.zoneId)?.kind),
  }
})
const selectionLabels = { building: '园区建筑', pv: '光伏组件', charger: '充电桩', storage: '储能柜' }
const mountingLabels = { ground: '地面支架', roof: '屋顶支架', canopy: '车棚安装' }

const webglError = ref('')

const day = ref(172)
const time = ref(15.2)
const stats = ref<SceneStats>({ fps: 0, triangles: 0, calls: 0, metersPerPixel: 10, headingDeg: 0 })
const pick = ref<ScenePick | null>(null)
const sun = ref({ elevation: 0, azimuth: 0 })
const sceneMode = ref<'2d' | '3d'>(isServiceArea.value ? '2d' : '3d')
const viewPreset = ref<CameraPreset | null>('drone')

/** 实际卫星底图 */
const imageryOn = ref(false)
const imageryState = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle')
const imageryProgress = ref(0)
const imageryZoom = ref<number>()
const downloadedImagery = ref(false)
const showConcept = ref(!isServiceArea.value)
let imageryRequest: AbortController | undefined

/** 场景图层显隐 */
const showBuildings = ref(true)
const showMarker = ref(!isServiceArea.value)
const contoursOn = ref(!isServiceArea.value)
const terrainShadowsOn = ref(true)

/** 环境设置 */
const cloud = ref(0.12)
const hazeOn = ref(true)
const exaggeration = ref(1.12)
const skyQuality = ref<SkyQuality>('medium')
const autoRotate = ref(false)

const visible = ref<EnergyLayerVisibility>({
  zones: true,
  pv: true,
  storage: true,
  charger: true,
  shadows: true,
})

onMounted(() => {
  const p = project.value
  if (!p) {
    toast('项目不存在或已删除', 'error')
    router.replace({ name: 'library' })
    return
  }
  ne.ensure(p)
  window.addEventListener('resize', onWindowResize)
  if (!container.value) return
  try {
    const scene = new TerrainScene(container.value, {
      center: p.center,
      extent: p.extent,
      baseElevation: p.baseElevation,
      relief: p.relief,
      seed: p.seed,
      grid: 288,
      callbacks: {
        onStats: (value) => (stats.value = value),
        onPick: (value) => (pick.value = value),
        onSun: (value) => {
          sun.value = { elevation: value.elevation, azimuth: value.azimuth }
          scheduleShadows()
        },
        onInteract: () => {
          autoRotate.value = false
          viewPreset.value = null
        },
      },
    })
    sceneRef.value = scene
    scene.overlayRoot.visible = showConcept.value
    if (isServiceArea.value) serviceAreaLayer = new ServiceAreaLayer(scene)
    scene.setDate(day.value, time.value)
    scene.setContours(contoursOn.value)
    scene.setExaggeration(exaggeration.value)
    scene.setAutoRotate(autoRotate.value)
    // 光储充站址约 1 km 量级，直接聚焦到站址中心
    if (isServiceArea.value) scene.setCameraPreset('drone', false)
    else scene.focusLonLat(p.center[0], p.center[1], 1100, false)
    scene.setPlanView(sceneMode.value === '2d')

    // 园区建筑物先于设施创建，提供屋面高程
    const park = new ParkLayer(scene)
    parkLayerRef.value = park
    park.setBuildings(buildings.value)
    park.setVisible(showBuildings.value)
    park.updateSun(scene.sunDirection)

    const layer = new EnergyLayer(scene)
    layerRef.value = layer
    layer.setRoofTops(park.roofTops)
    layer.setData(zones.value, facilities.value)
    layer.setVisibility(visible.value)

    scene.setCloudCoverage(cloud.value)
    scene.setHaze(hazeOn.value)
    scene.setSkyQuality(skyQuality.value)
    scene.setShadows(terrainShadowsOn.value)
    scene.setMarkerVisible(showMarker.value)

    editorRef.value = new ObjectEditor(scene, park, layer, {
      onSelect: (value) => (selection.value = value),
      onMoveBuilding: (buildingId, dLon, dLat, zoneId) => {
        if (zoneId) ne.moveZone(p, zoneId, dLon, dLat)
        else ne.offsetBuilding(p, buildingId, dLon, dLat)
      },
      onMoveFacility: (facilityId, lon, lat) => ne.moveFacility(p, facilityId, lon, lat),
    })

    void loadSatellite()
  } catch (err) {
    webglError.value = err instanceof Error ? err.message : String(err)
  }
})

onBeforeUnmount(() => {
  imageryRequest?.abort()
  window.removeEventListener('resize', onWindowResize)
  const editor = editorRef.value
  editorRef.value = null
  editor?.dispose()
  const layer = layerRef.value
  layerRef.value = null
  layer?.dispose()
  const park = parkLayerRef.value
  parkLayerRef.value = null
  park?.dispose()
  serviceAreaLayer?.dispose()
  serviceAreaLayer = undefined
  const scene = sceneRef.value
  sceneRef.value = null
  try {
    scene?.destroy()
  } catch (err) {
    console.warn('[newenergy] scene dispose failed:', err)
  }
})

watch(
  () => [zones.value, facilities.value] as const,
  () => layerRef.value?.setData(zones.value, facilities.value),
)

watch(buildings, (list) => {
  const park = parkLayerRef.value
  if (!park) return
  park.setBuildings(list)
  layerRef.value?.setRoofTops(park.roofTops)
  layerRef.value?.setData(zones.value, facilities.value)
})

watch(
  visible,
  (value) => layerRef.value?.setVisibility(value),
  { deep: true },
)

watch(
  () => record.value?.analyzedAt,
  () => layerRef.value?.setData(zones.value, facilities.value),
)

let shadowTimer = 0
function scheduleShadows() {
  if (shadowTimer) return
  shadowTimer = window.setTimeout(() => {
    shadowTimer = 0
    const scene = sceneRef.value
    if (!scene) return
    parkLayerRef.value?.updateSun(scene.sunDirection)
    if (visible.value.shadows) layerRef.value?.updateShadows()
  }, 220)
}

function onSunInput() {
  sceneRef.value?.setDate(day.value, time.value)
}

function setView(preset: CameraPreset) {
  setSceneMode('3d')
  viewPreset.value = preset
  sceneRef.value?.setCameraPreset(preset, true, isServiceArea.value && preset === 'top' ? 1.68 : 1)
}

function setSceneMode(mode: '2d' | '3d') {
  if (sceneMode.value === mode) return
  sceneMode.value = mode
  autoRotate.value = false
  sceneRef.value?.setPlanView(mode === '2d')
}

function focusZone(zoneId: string) {
  const zone = zones.value.find((z) => z.id === zoneId)
  if (!zone) return
  sceneRef.value?.focusLonLat(zone.center[0], zone.center[1], isServiceArea.value ? (zone.kind === 'ground' ? 58 : 105) : 300,
    !isServiceArea.value, isServiceArea.value && zone.kind === 'roof')
}

/** 从场景树定位建筑物：选中并飞至其位置 */
function focusBuilding(buildingId: string) {
  const park = parkLayerRef.value
  const info = park?.getBuildingInfo(buildingId)
  if (!park || !info) return
  park.selectBuilding(buildingId)
  layerRef.value?.selectPv(null)
  selection.value = {
    type: 'building',
    id: info.id,
    name: info.name,
    lon: info.lon,
    lat: info.lat,
    zoneId: info.zoneId,
  }
  const span = Math.max(info.widthM, info.depthM, info.heightM * 2)
  sceneRef.value?.focusLonLat(info.lon, info.lat, Math.max(60, span * 2.2), true, isServiceArea.value)
}

/** 选中信息卡「定位查看」：相机飞至当前选中实体 */
function locateSelection() {
  const selected = selection.value
  if (!selected) return
  if (selected.type === 'building') {
    const info = parkLayerRef.value?.getBuildingInfo(selected.id)
    const span = info ? Math.max(info.widthM, info.depthM, info.heightM * 2) : 80
    sceneRef.value?.focusLonLat(selected.lon, selected.lat, Math.max(60, span * 2.2))
    return
  }
  sceneRef.value?.focusLonLat(selected.lon, selected.lat, 45)
}

function focusSite() {
  const p = project.value
  if (!p) return
  if (sceneMode.value === '2d') sceneRef.value?.fitPlanView()
  else if (isServiceArea.value) setView('top')
  else sceneRef.value?.focusLonLat(p.center[0], p.center[1], 1100)
}

function toggleConcept() {
  showConcept.value = !showConcept.value
  if (sceneRef.value) sceneRef.value.overlayRoot.visible = showConcept.value
}

/* ============================================================
 *  场景树 / 卫星底图 / 环境设置
 * ============================================================ */
type SceneNodeKey =
  | 'imagery'
  | 'buildings'
  | 'contours'
  | 'terrainShadows'
  | 'marker'
  | 'zones'
  | 'pv'
  | 'storage'
  | 'charger'
  | 'shadows'

const treeState = computed(() => ({
  imagery: imageryOn.value,
  buildings: showBuildings.value,
  contours: contoursOn.value,
  terrainShadows: terrainShadowsOn.value,
  marker: showMarker.value,
  zones: visible.value.zones,
  pv: visible.value.pv,
  storage: visible.value.storage,
  charger: visible.value.charger,
  shadows: visible.value.shadows,
}))

async function loadSatellite(force = false) {
  const scene = sceneRef.value
  const p = project.value
  if (!scene || !p) return
  if (!force && scene.hasImagery) {
    scene.setImageryVisible(true)
    imageryOn.value = true
    imageryState.value = 'ready'
    return
  }
  imageryState.value = 'loading'
  imageryProgress.value = 0
  imageryRequest?.abort()
  const request = imageryRequest = new AbortController()
  try {
    const useDownloaded = isServiceArea.value && (Object.keys(SERVICE_AREA_EXTENT) as (keyof typeof SERVICE_AREA_EXTENT)[])
      .every((key) => Math.abs(p.extent[key] - SERVICE_AREA_EXTENT[key]) < 1e-8)
    const localOk = useDownloaded && await scene.showDownloadedImagery(`${SERVICE_AREA_IMAGERY}?v=1`, request.signal)
    if (request.signal.aborted) return
    const ok = localOk || await scene.showExtentImagery(p.extent, (loaded, total) => {
      if (!request.signal.aborted) imageryProgress.value = total ? Math.round((loaded / total) * 100) : 0
    }, { detailedSatellite: isServiceArea.value, signal: request.signal })
    if (request.signal.aborted) return
    imageryState.value = ok || scene.hasImagery ? 'ready' : 'failed'
    if (ok || !scene.hasImagery) imageryOn.value = ok
    if (ok) downloadedImagery.value = localOk
    imageryZoom.value = scene.imageryZoom
    if (ok) toast('卫星影像底图已加载', 'ok')
    else toast(scene.hasImagery ? '卫星影像更新失败，已保留原底图' : '卫星影像不可用，已回退地形配色', 'warn')
  } catch {
    if (request.signal.aborted) return
    imageryState.value = scene.hasImagery ? 'ready' : 'failed'
    if (!scene.hasImagery) imageryOn.value = false
  }
}

function toggleImagery() {
  const scene = sceneRef.value
  if (!scene || imageryState.value === 'loading') return
  if (!scene.hasImagery) {
    void loadSatellite(true)
    return
  }
  imageryOn.value = !imageryOn.value
  scene.setImageryVisible(imageryOn.value)
}

function onTreeToggle(key: SceneNodeKey) {
  switch (key) {
    case 'imagery':
      toggleImagery()
      return
    case 'buildings':
      showBuildings.value = !showBuildings.value
      parkLayerRef.value?.setVisible(showBuildings.value)
      return
    case 'contours':
      contoursOn.value = !contoursOn.value
      sceneRef.value?.setContours(contoursOn.value)
      return
    case 'terrainShadows':
      terrainShadowsOn.value = !terrainShadowsOn.value
      sceneRef.value?.setShadows(terrainShadowsOn.value)
      return
    case 'marker':
      showMarker.value = !showMarker.value
      sceneRef.value?.setMarkerVisible(showMarker.value)
      return
    default: {
      const layerKey = key as keyof EnergyLayerVisibility
      visible.value[layerKey] = !visible.value[layerKey]
      if (layerKey === 'shadows' && visible.value.shadows) layerRef.value?.updateShadows()
    }
  }
}

function onCloudInput() {
  sceneRef.value?.setCloudCoverage(cloud.value)
}

function toggleHaze() {
  hazeOn.value = !hazeOn.value
  sceneRef.value?.setHaze(hazeOn.value)
}

function onExaggerationInput() {
  sceneRef.value?.setExaggeration(exaggeration.value)
}

function onSkyQualityChange(event: Event) {
  skyQuality.value = (event.target as HTMLSelectElement).value as SkyQuality
  sceneRef.value?.setSkyQuality(skyQuality.value)
}

function toggleAutoRotate() {
  autoRotate.value = !autoRotate.value
  sceneRef.value?.setAutoRotate(autoRotate.value)
}

/* —— 多源数据导入 —— */
/* ============================================================
 *  业务动作
 * ============================================================ */
async function runAnalysis() {
  const p = project.value
  if (!p) return
  try {
    const result = await ne.analyze(p)
    layerRef.value?.setData(result, facilities.value)
    toast(`环境识别完成：${result.length} 个候选区域`, 'ok')
  } catch (err) {
    toast(`环境识别失败：${err instanceof Error ? err.message : String(err)}`, 'error')
  }
}

function generateSchemes() {
  const p = project.value
  if (!p) return
  const list = ne.generateSchemes(p)
  toast(`已生成 ${list.length} 套布局方案`, 'ok')
}

function selectScheme(schemeId: string) {
  ne.setActiveScheme(id.value, schemeId)
}

let patchTimer = 0
function patchConstraint<K extends keyof EnergyConstraints>(key: K, value: EnergyConstraints[K]) {
  const p = project.value
  const state = record.value
  if (!p || !state) return
  state.constraints = { ...state.constraints, [key]: value }
  window.clearTimeout(patchTimer)
  patchTimer = window.setTimeout(() => ne.updateConstraints(p, { [key]: value } as Partial<EnergyConstraints>), 180)
}

function patchObjective<K extends keyof EnergyObjectives>(key: K, value: number) {
  const p = project.value
  const state = record.value
  if (!p || !state) return
  state.objectives = { ...state.objectives, [key]: value }
  window.clearTimeout(patchTimer)
  patchTimer = window.setTimeout(() => ne.updateObjectives(p, { [key]: value }), 180)
}

function toggleLiveAdjust(on: boolean) {
  const p = project.value
  if (!p) return
  ne.setLiveAdjust(p, on)
  if (on) ne.reoptimize(p)
}

function toggleZone(zoneId: string) {
  const p = project.value
  if (!p) return
  ne.toggleZone(p, zoneId)
}

/* —— 图纸识别 —— */
const recognitionOpen = ref(false)
function onRecognitionApply(result: EnergyRecognitionResult) {
  const p = project.value
  if (!p) return
  ne.applyRecognition(p, result, true)
  toast(`已同步图纸识别结果：${result.items.length} 类设施`, 'ok')
}

/* —— 导出方案 —— */
function exportScheme() {
  const p = project.value
  const current = scheme.value
  if (!p || !current) return
  const payload = {
    project: { id: p.id, code: p.code, name: p.name, extent: p.extent, center: p.center },
    scheme: {
      name: current.name,
      strategy: current.strategy,
      constraints: current.constraints,
      objectives: current.objectives,
      metrics: current.metrics,
      facilitySummary: {
        pv: current.facilities.filter((f) => f.kind === 'pv').length,
        storage: current.facilities.filter((f) => f.kind === 'storage').length,
        charger: current.facilities.filter((f) => f.kind === 'charger').length,
      },
      facilities: current.facilities.map((f) => ({
        model: equipmentModel(f, zones.value.find((zone) => zone.id === f.zoneId)?.kind),
        kind: f.kind,
        name: f.name,
        lon: Number(f.lon.toFixed(6)),
        lat: Number(f.lat.toFixed(6)),
        rotationDeg: f.rotationDeg,
        tiltDeg: f.tiltDeg,
        capacityKw: f.capacityKw,
        energyKwh: f.energyKwh,
        powerKw: f.powerKw,
        zoneId: f.zoneId,
        status: f.status,
      })),
    },
    zones: zones.value.filter((z) => z.enabled).map((z) => ({
      id: z.id,
      name: z.name,
      kind: z.kind,
      areaM2: z.areaM2,
      score: z.score,
      slopeDeg: z.slopeDeg,
      shadingRatio: z.shadingRatio,
    })),
    exportedAt: new Date().toISOString(),
  }
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${p.code}-${current.name}-总图方案.json`
  anchor.click()
  URL.revokeObjectURL(url)
  toast('总图方案已导出', 'ok')
}

/* ============================================================
 *  展示辅助
 * ============================================================ */
const dayLabel = computed(() => formatDayOfYear(day.value))
const timeLabel = computed(() => {
  const h = Math.floor(time.value)
  const m = Math.round((time.value - h) * 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
})

const coordLabel = computed(() => {
  if (!pick.value) return '经度 — / 纬度 — / 高程 —'
  const p = pick.value
  return `${fmtDms(p.lon, false)}  ${fmtDms(p.lat, true)}  ·  ${Math.round(p.elev)} m`
})

const scaleBar = computed(() => {
  const mpp = Math.max(0.0001, stats.value.metersPerPixel)
  const target = 118
  const raw = mpp * target
  const pow = Math.pow(10, Math.floor(Math.log10(raw)))
  const candidates = [1, 2, 5, 10].map((m) => m * pow)
  const nice = candidates.reduce((best, c) => (Math.abs(c - raw) < Math.abs(best - raw) ? c : best), candidates[0])
  return {
    width: Math.max(24, Math.min(240, nice / mpp)),
    label: nice >= 1000 ? `${(nice / 1000).toFixed(nice >= 10000 ? 0 : 1)} km` : `${Math.round(nice)} m`,
  }
})

const facilityCount = computed(() => ({
  pv: facilities.value.filter((f) => f.kind === 'pv').length,
  storage: facilities.value.filter((f) => f.kind === 'storage').length,
  charger: facilities.value.filter((f) => f.kind === 'charger').length,
  recognized: facilities.value.filter((f) => f.status === 'recognized').length,
}))

function zoneBadge(kind: keyof typeof ZONE_KIND_META) {
  return ZONE_KIND_META[kind]
}

function pct(value: number, digits = 0) {
  return `${(value * 100).toFixed(digits)}%`
}
</script>

<template>
  <div class="ne">
    <div ref="container" class="ne__canvas" />

    <div v-if="webglError" class="ne__fail">
      <p class="display">无法初始化三维总图</p>
      <p class="mono">{{ webglError }}</p>
      <router-link class="btn" :to="{ name: 'library' }">返回项目库</router-link>
    </div>

    <template v-else-if="project && record">
      <!-- 顶部信息条 -->
      <header class="ne-head">
        <div class="ne-head__ident">
          <span class="eyebrow mono">NEW ENERGY MASTER PLAN</span>
          <h2 class="display">{{ isServiceArea ? project.name : "新能源总图设计" }}</h2>
          <p class="mono ne-head__sub">光储充微电网 · 环境识别 → 智能布局 → 三维校核 → 投资测算</p>
          <button v-if="!isNanjingSite && !isServiceArea" class="ne-quick mono" type="button" @click="openNanjingSite">
            切换南京示范站
          </button>
        </div>

        <div class="ne-head__kpis">
          <div class="ne-kpi">
            <span class="ne-kpi__value mono">{{ metrics?.pvCapacityKwp.toFixed(0) ?? '—' }}</span>
            <span class="ne-kpi__label">kWp 装机</span>
          </div>
          <div class="ne-kpi">
            <span class="ne-kpi__value mono">{{ metrics?.storageKwh.toFixed(0) ?? '—' }}</span>
            <span class="ne-kpi__label">kWh 储能</span>
          </div>
          <div class="ne-kpi">
            <span class="ne-kpi__value mono">{{ metrics?.chargerCount ?? '—' }}</span>
            <span class="ne-kpi__label">充电桩</span>
          </div>
          <div class="ne-kpi ne-kpi--accent">
            <span class="ne-kpi__value mono">{{ metrics?.score.toFixed(1) ?? '—' }}</span>
            <span class="ne-kpi__label">综合评分</span>
          </div>
        </div>

        <div class="ne-head__actions">
          <button v-if="!isServiceArea" class="btn btn--ghost btn--sm" type="button" @click="recognitionOpen = true">图纸识别</button>
          <button class="btn btn--ghost btn--sm" type="button" @click="siteSourcesOpen = false; siteDesignOpen = true">底图设计</button>
          <button class="btn btn--ghost btn--sm" type="button" :disabled="!scheme" @click="feasibilityOpen = true">光伏可研</button>
          <button class="btn btn--ghost btn--sm" type="button" @click="exportScheme">导出</button>
        </div>
      </header>
      <SiteDesignDialog v-if="siteDesignOpen && project" :project="project" :legacy-zones="zones" :show-sources="siteSourcesOpen" @close="siteDesignOpen = false"
        @feasibility="(siteProject, siteFacilities) => siteFeasibility = { project: siteProject, facilities: siteFacilities }" />
      <PvFeasibilityDialog v-if="siteFeasibility" :project="siteFeasibility.project" scheme-id="site-design"
        :facilities="siteFeasibility.facilities" :zones="[]" @close="siteFeasibility = undefined" />
      <PvFeasibilityDialog v-if="feasibilityOpen && project && scheme" :key="`${project.id}/${scheme.id}`"
        :project="project" :scheme-id="scheme.id" :facilities="facilities" :zones="zones" @close="feasibilityOpen = false" />

      <!-- 左侧：按场景 / 数据 / 区域 / 图纸分组 -->
      <aside class="ne-left scroll-thin" :class="{ 'is-open': leftOpen }">
        <nav class="ne-left__tabs">
          <button
            v-for="tab in leftTabs"
            :key="tab.key"
            class="ne-left__tab"
            :class="{ 'is-on': leftTab === tab.key }"
            type="button"
            @click="leftTab = tab.key"
          >
            <span class="ne-left__tab-label">{{ tab.label }}</span>
            <span v-if="tab.meta" class="ne-left__tab-meta mono">{{ tab.meta }}</span>
          </button>
        </nav>

        <div class="ne-left__body scroll-thin">
          <template v-if="leftTab === 'scene'">
            <SceneTreePanel
          :zones="sortedZones"
          :buildings="buildings"
          :counts="{
            buildings: buildings.length,
            pv: facilityCount.pv,
            storage: facilityCount.storage,
            charger: facilityCount.charger,
          }"
          :state="treeState"
          :imagery-status="imageryState"
          :imagery-progress="imageryProgress"
          :imagery-zoom="isServiceArea ? imageryZoom : undefined"
          :imagery-detail="downloadedImagery ? SERVICE_AREA_IMAGERY_DETAIL : undefined"
          @toggle="onTreeToggle"
          @toggle-zone="toggleZone"
          @focus="focusZone"
          @focus-building="focusBuilding"
          @reload-imagery="loadSatellite(true)"
        />
          </template>

          <template v-else-if="leftTab === 'environment'">
        <section class="ne-section">
          <div class="ne-section__head">
            <span class="mono">环境设置</span>
            <span class="ne-section__meta mono">光照与大气</span>
          </div>
          <div class="ne-ctrl">
            <div class="ne-ctrl__head">
              <span>云量</span>
              <span class="mono">{{ Math.round(cloud * 100) }}%</span>
            </div>
            <input
              class="range"
              type="range"
              min="0"
              max="1"
              step="0.02"
              :value="cloud"
              @input="cloud = Number(($event.target as HTMLInputElement).value); onCloudInput()"
            />
          </div>
          <div class="ne-ctrl">
            <div class="ne-ctrl__head">
              <span>地形高程夸张</span>
              <span class="mono">{{ exaggeration.toFixed(2) }}×</span>
            </div>
            <input
              class="range"
              type="range"
              min="1"
              max="1.8"
              step="0.02"
              :value="exaggeration"
              @input="exaggeration = Number(($event.target as HTMLInputElement).value); onExaggerationInput()"
            />
          </div>
          <div class="ne-grid2 ne-grid2--env">
            <div class="ne-field ne-field--switch">
              <span class="mono">大气雾</span>
              <button class="switch" :class="{ 'is-on': hazeOn }" type="button" @click="toggleHaze" />
            </div>
            <div class="ne-field ne-field--switch">
              <span class="mono">自动旋转</span>
              <button class="switch" :class="{ 'is-on': autoRotate }" type="button" @click="toggleAutoRotate" />
            </div>
            <label class="ne-field">
              <span class="mono">天空质量</span>
              <select class="input" :value="skyQuality" @change="onSkyQualityChange">
                <option value="low">低</option>
                <option value="medium">中</option>
                <option value="high">高</option>
              </select>
            </label>
            <label class="ne-field">
              <span class="mono">太阳高度</span>
              <span class="ne-env-value mono">{{ sun.elevation.toFixed(1) }}°</span>
            </label>
          </div>
          <p class="ne-hint mono">卫星底图、园区建筑、候选区域与光储充设施的图层显隐，可在「场景」页签的场景树中调整</p>
        </section>
          </template>

          <template v-else-if="leftTab === 'data'">
        <section class="ne-section">
          <div class="ne-section__head">
            <span class="mono">新能源站址</span>
            <span class="ne-section__meta mono">南京 150 km 内</span>
          </div>
          <select class="input ne-site-select" :value="id" @change="switchSite">
            <option v-for="site in siteOptions" :key="site.id" :value="site.id">
              {{ site.name }} · {{ site.distance.toFixed(0) }} km
            </option>
          </select>
          <p class="ne-hint mono">主推南京江宁示范园区，可按站址独立保存识别结果与布局方案</p>
        </section>

        <section class="ne-section">
          <div class="ne-section__head">
            <span class="mono">环境数据源</span>
            <span class="ne-head-tools">
              <span class="ne-section__meta mono">{{ record.datasets.length }} 条旧记录</span>
              <button class="ne-link mono" type="button" @click="siteSourcesOpen = true; siteDesignOpen = true">+ 多源导入</button>
            </span>
          </div>
          <div class="ne-datasets">
            <div v-for="dataset in record.datasets" :key="dataset.id" class="ne-dataset">
              <span class="ne-dataset__kind mono">{{ dataset.kind.toUpperCase() }}</span>
              <div class="ne-dataset__main">
                <span class="ne-dataset__name">{{ dataset.name }}</span>
                <span class="ne-dataset__meta mono">{{ dataset.resolution }} · {{ dataset.coverage }}</span>
              </div>
              <span class="ne-dataset__state mono">未配准</span>
            </div>
          </div>
          <p class="ne-hint mono">在底图设计中导入卫星图、航拍正射图、地面测绘或 DXF，复核并发布建筑、障碍物和车位。</p>
        </section>
          </template>

          <template v-else-if="leftTab === 'zones'">
        <section class="ne-section">
          <div class="ne-section__head">
            <span class="mono">候选布置区域</span>
            <span class="ne-section__meta mono">{{ enabledZones.length }} / {{ zones.length }} 启用</span>
          </div>
          <div class="ne-zones">
            <button
              v-for="zone in sortedZones"
              :key="zone.id"
              type="button"
              class="ne-zone"
              :class="{ 'is-off': !zone.enabled || !zone.suitable }"
              @click="focusZone(zone.id)"
            >
              <div class="ne-zone__top">
                <span
                  class="ne-zone__kind mono"
                  :style="{ color: zoneBadge(zone.kind).tone, borderColor: zoneBadge(zone.kind).tone }"
                >
                  {{ zoneBadge(zone.kind).short }}
                </span>
                <span class="ne-zone__name">{{ zone.name }}</span>
                <span class="ne-zone__score mono">{{ zone.score }}</span>
              </div>
              <div class="ne-zone__meta mono">
                {{ zone.areaM2 }} m² · 坡度 {{ zone.slopeDeg }}° · 遮挡 {{ pct(zone.shadingRatio) }}
              </div>
              <div class="ne-zone__foot">
                <span v-if="!zone.suitable" class="ne-zone__reason mono">{{ zone.excludedReason }}</span>
                <span v-else class="ne-zone__ok mono">适宜 · {{ zone.source.toUpperCase() }} 识别</span>
                <span class="ne-zone__check" @click.stop>
                  <button
                    class="switch"
                    :class="{ 'is-on': zone.enabled }"
                    type="button"
                    :title="zone.enabled ? '从布局中排除' : '纳入布局'"
                    @click.stop="toggleZone(zone.id)"
                  />
                </span>
              </div>
            </button>
          </div>
        </section>
          </template>
        </div>
      </aside>

      <!-- 右侧：目标 / 约束 / 方案 / 指标 -->
      <aside class="ne-right scroll-thin" :class="{ 'is-open': rightOpen }">
        <section class="ne-section">
          <div class="ne-section__head">
            <span class="mono">设计目标</span>
            <label class="ne-live mono">
              <input type="checkbox" :checked="liveAdjust" @change="toggleLiveAdjust(($event.target as HTMLInputElement).checked)" />
              实时联动
            </label>
          </div>
          <div class="ne-ctrl" v-for="item in [
            { key: 'efficiency', label: '能源利用效率' },
            { key: 'cost', label: '系统成本控制' },
            { key: 'stability', label: '稳定性与可持续' },
            { key: 'roi', label: '投资回报' },
          ]" :key="item.key">
            <div class="ne-ctrl__head">
              <span>{{ item.label }}</span>
              <span class="mono">{{ objectives?.[item.key as keyof EnergyObjectives] }}</span>
            </div>
            <input
              class="range"
              type="range"
              min="0"
              max="100"
              step="1"
              :value="objectives?.[item.key as keyof EnergyObjectives] ?? 50"
              @input="patchObjective(item.key as keyof EnergyObjectives, Number(($event.target as HTMLInputElement).value))"
            />
          </div>
        </section>

        <section v-if="isServiceArea" class="ne-section service-roof">
          <div class="ne-section__head">
            <span class="mono">服务大厅屋顶</span>
            <button type="button" class="ne-link" @click="focusZone('A-BUILDING')">定位屋顶</button>
          </div>
          <div class="ne-grid2">
            <label class="ne-field" v-for="field in [
              { key: 'roofSetbackM', name: '屋面退让 m', initial: 2, min: 0.5, max: 8 },
            ] as const" :key="field.key">
              <span>{{ field.name }}</span>
              <input class="input" type="number" :min="field.min" :max="field.max" step="0.001"
                :value="constraints?.[field.key] ?? field.initial"
                @change="patchConstraint(field.key, Math.max(field.min, Math.min(field.max, Number(($event.target as HTMLInputElement).value))))" />
            </label>
            <label class="ne-field">
              <span>阵列朝向</span>
              <select class="input" :value="constraints?.roofAzimuthDeg ?? 0" @change="patchConstraint('roofAzimuthDeg', Number(($event.target as HTMLSelectElement).value))">
                <option :value="0">朝南</option>
                <option :value="90">朝东</option>
              </select>
            </label>
          </div>
          <p class="mono" data-testid="roof-count">{{ roofPanels.length }} 块 · {{ roofCapacity.toFixed(1) }} kWp</p>
        </section>

        <section class="ne-section">
          <div class="ne-section__head">
            <span class="mono">设计约束</span>
            <span class="ne-section__meta mono">{{ enabledZones.length }} 区域可布置</span>
          </div>
          <div class="ne-grid2">
            <label class="ne-field" v-for="field in [
              { key: 'panelWidthM', name: '组件宽度 m', initial: PV_WIDTH_M, min: 0.5, max: 4 },
              { key: 'panelDepthM', name: '组件深度 m', initial: PV_DEPTH_M, min: 0.5, max: 3 },
            ] as const" :key="field.key">
              <span>{{ field.name }}</span>
              <input class="input" type="number" :min="field.min" :max="field.max" step="0.001"
                :value="constraints?.[field.key] ?? field.initial"
                @change="patchConstraint(field.key, Math.max(field.min, Math.min(field.max, Number(($event.target as HTMLInputElement).value))))" />
            </label>
          </div>
          <div class="ne-ctrl">
            <div class="ne-ctrl__head"><span>组件倾角</span><span class="mono">{{ constraints?.tiltDeg }}°</span></div>
            <input class="range" type="range" min="5" max="40" step="1" :value="constraints?.tiltDeg" @input="patchConstraint('tiltDeg', Number(($event.target as HTMLInputElement).value))" />
          </div>
          <div class="ne-ctrl">
            <div class="ne-ctrl__head"><span>阵列行间距</span><span class="mono">{{ constraints?.rowSpacingM.toFixed(1) }} m</span></div>
            <input class="range" type="range" min="0.4" max="4" step="0.1" :value="constraints?.rowSpacingM" @input="patchConstraint('rowSpacingM', Number(($event.target as HTMLInputElement).value))" />
          </div>
          <div class="ne-ctrl">
            <div class="ne-ctrl__head"><span>最大布置坡度</span><span class="mono">{{ constraints?.maxSlopeDeg }}°</span></div>
            <input class="range" type="range" min="2" max="25" step="1" :value="constraints?.maxSlopeDeg" @input="patchConstraint('maxSlopeDeg', Number(($event.target as HTMLInputElement).value))" />
          </div>
          <div class="ne-ctrl">
            <div class="ne-ctrl__head"><span>充电车位占比</span><span class="mono">{{ pct(constraints?.chargerRatio ?? 0) }}</span></div>
            <input class="range" type="range" min="0" max="0.8" step="0.05" :value="constraints?.chargerRatio" @input="patchConstraint('chargerRatio', Number(($event.target as HTMLInputElement).value))" />
          </div>
          <div class="ne-grid2">
            <label class="ne-field">
              <span class="mono">并网容量 kW</span>
              <input class="input" type="number" min="0" step="50" :value="constraints?.gridCapacityKw" @change="patchConstraint('gridCapacityKw', Number(($event.target as HTMLInputElement).value))" />
            </label>
            <label class="ne-field">
              <span class="mono">投资上限 万元</span>
              <input class="input" type="number" min="0" step="20" :value="constraints?.maxInvestmentWan" @change="patchConstraint('maxInvestmentWan', Number(($event.target as HTMLInputElement).value))" />
            </label>
            <label class="ne-field">
              <span class="mono">最小面积 m²</span>
              <input class="input" type="number" min="0" step="100" :value="constraints?.minAreaM2" @change="patchConstraint('minAreaM2', Number(($event.target as HTMLInputElement).value))" />
            </label>
            <div class="ne-field ne-field--switch">
              <span class="mono">仅屋顶布置</span>
              <button class="switch" :class="{ 'is-on': constraints?.roofOnly }" type="button" @click="patchConstraint('roofOnly', !constraints?.roofOnly)" />
            </div>
          </div>
        </section>

        <section class="ne-section">
          <div class="ne-section__head">
            <span class="mono">布局方案</span>
            <button class="ne-link mono" type="button" @click="generateSchemes">重新生成 4 套</button>
          </div>
          <div class="ne-schemes">
            <button
              v-for="item in record.schemes"
              :key="item.id"
              type="button"
              class="ne-scheme"
              :class="{ 'is-on': item.id === record.activeSchemeId }"
              @click="selectScheme(item.id)"
            >
              <div class="ne-scheme__top">
                <span class="ne-scheme__name">{{ item.name }}</span>
                <span class="ne-scheme__score mono">{{ item.metrics.score.toFixed(1) }}</span>
              </div>
              <p class="ne-scheme__strategy">{{ item.strategy }}</p>
              <div class="ne-scheme__meta mono">
                <span>{{ item.metrics.pvCapacityKwp.toFixed(0) }} kWp</span>
                <span>{{ item.metrics.storageKwh.toFixed(0) }} kWh</span>
                <span>{{ item.metrics.chargerCount }} 桩</span>
                <span>{{ item.metrics.capexWan.toFixed(0) }} 万</span>
              </div>
              <span v-if="item.recommended" class="ne-scheme__badge mono">推荐</span>
            </button>
          </div>
        </section>

        <section class="ne-section" v-if="metrics">
          <div class="ne-section__head">
            <span class="mono">方案指标</span>
            <span class="ne-section__meta mono">{{ scheme?.name }}</span>
          </div>
          <div class="ne-metrics">
            <div class="ne-metric">
              <span class="ne-metric__label mono">年发电量</span>
              <span class="ne-metric__value mono">{{ metrics.annualYieldMwh.toFixed(0) }} <small>MWh</small></span>
            </div>
            <div class="ne-metric">
              <span class="ne-metric__label mono">自发自用率</span>
              <span class="ne-metric__value mono">{{ pct(metrics.selfConsumptionRatio) }}</span>
            </div>
            <div class="ne-metric">
              <span class="ne-metric__label mono">阴影损失</span>
              <span class="ne-metric__value mono">{{ pct(metrics.shadowLossRatio, 1) }}</span>
            </div>
            <div class="ne-metric">
              <span class="ne-metric__label mono">总投资</span>
              <span class="ne-metric__value mono">{{ metrics.capexWan.toFixed(0) }} <small>万元</small></span>
            </div>
            <div class="ne-metric">
              <span class="ne-metric__label mono">LCOE</span>
              <span class="ne-metric__value mono">{{ metrics.lcoe.toFixed(3) }} <small>元/kWh</small></span>
            </div>
            <div class="ne-metric">
              <span class="ne-metric__label mono">IRR</span>
              <span class="ne-metric__value mono">{{ pct(metrics.irr, 1) }}</span>
            </div>
            <div class="ne-metric">
              <span class="ne-metric__label mono">静态回收期</span>
              <span class="ne-metric__value mono">{{ metrics.paybackYears.toFixed(1) }} <small>年</small></span>
            </div>
            <div class="ne-metric">
              <span class="ne-metric__label mono">年减排</span>
              <span class="ne-metric__value mono">{{ metrics.co2Tons.toFixed(0) }} <small>tCO₂</small></span>
            </div>
            <div class="ne-metric">
              <span class="ne-metric__label mono">设施覆盖率</span>
              <span class="ne-metric__value mono">{{ pct(metrics.coverageRatio) }}</span>
            </div>
            <div class="ne-metric">
              <span class="ne-metric__label mono">全周期 ROI</span>
              <span class="ne-metric__value mono">{{ pct(metrics.roiRatio) }}</span>
            </div>
          </div>
        </section>
      </aside>

      <!-- 场景工具条 -->
      <div class="ne-toolbar">
        <div class="ne-toolbar__group ne-toolbar__group--layers">
          <button class="ne-tool" :class="{ 'is-on': imageryOn }" type="button" @click="toggleImagery">卫星</button>
          <button v-if="isServiceArea" class="ne-tool" :class="{ 'is-on': showConcept }" type="button" :aria-pressed="showConcept" @click="toggleConcept">概念模型</button>
          <button class="ne-tool" :class="{ 'is-on': showBuildings }" type="button" @click="onTreeToggle('buildings')">建筑</button>
          <button class="ne-tool" :class="{ 'is-on': visible.zones }" type="button" @click="visible.zones = !visible.zones">区域</button>
          <button class="ne-tool" :class="{ 'is-on': visible.pv }" type="button" @click="visible.pv = !visible.pv">光伏</button>
          <button class="ne-tool" :class="{ 'is-on': visible.storage }" type="button" @click="visible.storage = !visible.storage">储能</button>
          <button class="ne-tool" :class="{ 'is-on': visible.charger }" type="button" @click="visible.charger = !visible.charger">充电桩</button>
          <button class="ne-tool" :class="{ 'is-on': visible.shadows }" type="button" @click="visible.shadows = !visible.shadows; layerRef?.updateShadows()">阴影</button>
        </div>
        <div class="ne-toolbar__group">
          <button class="ne-tool" :class="{ 'is-on': sceneMode === '2d' }" :aria-pressed="sceneMode === '2d'" type="button" @click="setSceneMode('2d')">2D</button>
          <button class="ne-tool" :class="{ 'is-on': sceneMode === '3d' }" :aria-pressed="sceneMode === '3d'" type="button" @click="setSceneMode('3d')">3D</button>
          <button class="ne-tool" type="button" @click="focusSite">总图</button>
          <template v-if="sceneMode === '3d'">
            <button class="ne-tool" :class="{ 'is-on': viewPreset === 'overview' }" type="button" @click="setView('overview')">全景</button>
            <button class="ne-tool" :class="{ 'is-on': viewPreset === 'drone' }" type="button" @click="setView('drone')">无人机</button>
            <button class="ne-tool" :class="{ 'is-on': viewPreset === 'top' }" type="button" @click="setView('top')">俯视</button>
          </template>
        </div>
        <div class="ne-toolbar__sun">
          <span class="mono">{{ dayLabel }} {{ timeLabel }}</span>
          <input class="range" type="range" min="1" max="365" step="1" :value="day" @input="day = Number(($event.target as HTMLInputElement).value); onSunInput()" />
          <input class="range" type="range" min="4" max="21" step="0.1" :value="time" @input="time = Number(($event.target as HTMLInputElement).value); onSunInput()" />
        </div>
      </div>

      <!-- 识别进度遮罩 -->
      <div v-if="analyzing" class="ne-progress">
        <div class="ne-progress__head mono">
          <span>多源环境识别中</span>
          <span>{{ Math.round(progress) }}%</span>
        </div>
        <div class="ne-progress__bar"><i :style="{ width: `${progress}%` }" /></div>
        <p class="mono">建筑轮廓 · 坡度 · 遮挡 · 地类 · 停车位</p>
      </div>

      <!-- 图例 -->
      <div class="ne-legend mono">
        <span><i class="dot dot--pv" />光伏阵列 ×{{ facilityCount.pv }}</span>
        <span><i class="dot dot--storage" />储能柜 ×{{ facilityCount.storage }}</span>
        <span><i class="dot dot--charger" />充电桩 ×{{ facilityCount.charger }}</span>
        <span v-if="facilityCount.recognized">图纸识别 {{ facilityCount.recognized }}</span>
        <span class="ne-legend__img">{{ imageryOn ? (downloadedImagery ? '阳澄湖服务区 · 本地高清影像' : isServiceArea && imageryZoom !== undefined ? `卫星影像 · Z${imageryZoom}` : '卫星影像') : '演示地形' }}</span>
        <a v-if="isServiceArea && imageryOn" class="ne-legend__hint" href="https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9" target="_blank" rel="noopener noreferrer">Esri World Imagery</a>
        <span v-if="isServiceArea && showConcept" class="ne-legend__hint">概念模型 · 样例布局</span>
        <span v-if="showConcept" class="ne-legend__hint">点击建筑 / 光伏可拖动</span>
      </div>

      <!-- 选中实体信息 -->
      <div v-if="selection && (selection.type === 'building' || selectedEquipment)" class="ne-selected">
        <div class="ne-selected__head">
          <span class="mono">{{ selectionLabels[selection.type] }}</span>
          <button class="ne-selected__close" type="button" @click="editorRef?.clearSelection()">×</button>
        </div>
        <strong class="ne-selected__name">{{ selection.name }}</strong>
        <span class="ne-selected__coord mono">
          {{ selection.lon.toFixed(6) }}, {{ selection.lat.toFixed(6) }}
        </span>
        <dl v-if="selectedEquipment" class="ne-selected__spec">
          <dt>设备型号</dt><dd>{{ selectedEquipment.model.code }}</dd>
          <dt>宽 × 深 × 高</dt>
          <dd>{{ selectedEquipment.model.widthM }} × {{ selectedEquipment.model.depthM }} × {{ selectedEquipment.model.heightM }} m</dd>
          <template v-if="selectedEquipment.model.mounting">
            <dt>安装方式</dt><dd>{{ mountingLabels[selectedEquipment.model.mounting] }}</dd>
          </template>
          <template v-if="selectedEquipment.facility.tiltDeg != null">
            <dt>安装倾角</dt><dd>{{ selectedEquipment.facility.tiltDeg }}°</dd>
          </template>
          <template v-if="selectedEquipment.facility.capacityKw != null">
            <dt>单板额定功率</dt><dd>{{ selectedEquipment.facility.capacityKw }} kWp</dd>
          </template>
          <template v-if="selectedEquipment.facility.powerKw != null">
            <dt>额定功率</dt><dd>{{ Number(selectedEquipment.facility.powerKw.toFixed(1)) }} kW</dd>
          </template>
          <template v-if="selectedEquipment.facility.energyKwh != null">
            <dt>储能容量</dt><dd>{{ selectedEquipment.facility.energyKwh }} kWh</dd>
          </template>
          <template v-if="selectedEquipment.model.connectorCount != null">
            <dt>枪口数</dt><dd>{{ selectedEquipment.model.connectorCount }}</dd>
          </template>
        </dl>
        <div class="ne-selected__foot">
          <button class="ne-selected__locate" type="button" @click="locateSelection">定位查看</button>
          <span class="ne-selected__hint">{{ selection.type === 'building' || selection.type === 'pv' ? '拖动可调整位置 · Esc 取消' : 'Esc 取消' }}</span>
        </div>
      </div>

      <!-- 窄屏侧栏开关 -->
      <button class="ne-edge ne-edge--left" type="button" @click="leftOpen = !leftOpen">
        {{ leftOpen ? '收起环境' : '环境' }}
      </button>
      <button class="ne-edge ne-edge--right" type="button" @click="rightOpen = !rightOpen">
        {{ rightOpen ? '收起参数' : '参数' }}
      </button>

      <!-- 底栏 -->
      <footer class="ne-foot">
        <div class="ne-foot__coords mono">{{ coordLabel }}</div>
        <div class="ne-foot__sun mono">太阳高度 {{ sun.elevation.toFixed(1) }}° · 方位 {{ sun.azimuth.toFixed(0) }}°</div>
        <div class="ne-foot__spacer" />
        <div class="ne-foot__scale">
          <div class="ne-foot__bar" :style="{ width: `${scaleBar.width}px` }"><span /><span /></div>
          <span class="mono">{{ scaleBar.label }}</span>
        </div>
        <div class="ne-foot__stats mono">
          <span>{{ stats.fps || '—' }} FPS</span>
          <span>{{ (stats.triangles / 1000).toFixed(0) }}k 面</span>
        </div>
      </footer>
    </template>

    <div v-else class="ne__empty">
      <p class="display">项目不存在</p>
      <router-link class="btn" :to="{ name: 'library' }">返回项目库</router-link>
    </div>

    <Teleport to="body">
      <div v-if="isServiceArea && recognitionOpen" class="sa-drawing-overlay" @click.self="recognitionOpen = false">
        <section class="sa-drawing" role="dialog" aria-modal="true" aria-label="DWG 样例识别建模">
          <header>
            <div><h2>DWG 样例识别建模</h2><p>{{ SERVICE_AREA_DWG }} · 已整理的样例图层映射</p></div>
            <button type="button" class="btn btn--ghost" @click="recognitionOpen = false">关闭</button>
          </header>
          <p>坐标基准为项目局部坐标，X 向东、Z 向南，图形单位为米。</p>
          <svg viewBox="-76 -53 168 88" role="img" aria-label="服务区样例平面">
            <g v-for="layer in SERVICE_AREA_LAYERS" :key="layer.layer">
              <rect :x="layer.x - layer.w / 2" :y="layer.z - layer.d / 2" :width="layer.w" :height="layer.d"
                :fill="ZONE_KIND_META[layer.kind].tone" fill-opacity=".2" :stroke="ZONE_KIND_META[layer.kind].tone" stroke-width=".5" />
              <text :x="layer.x" :y="layer.z + 1" text-anchor="middle" fill="white" font-size="3.6">{{ layer.layer }}</text>
            </g>
          </svg>
          <ul><li v-for="layer in SERVICE_AREA_LAYERS" :key="layer.layer"><b>{{ layer.layer }}</b><span>{{ layer.name }} · {{ layer.w }} × {{ layer.d }} m</span></li></ul>
          <footer>
            <p>{{ drawingConfirmed ? '图层、单位与局部坐标已确认，可生成样例场景。' : '本演示使用预整理几何，DWG 原生解析待对接。' }}</p>
            <button v-if="!drawingConfirmed" class="btn btn--primary" type="button" @click="drawingConfirmed = true">确认图层与坐标</button>
            <button v-else class="btn btn--primary" type="button" @click="recognitionOpen = false; runAnalysis(); focusSite()">生成样例场景</button>
          </footer>
        </section>
      </div>
    </Teleport>

    <DrawingRecognitionDialog
      v-if="project && !isServiceArea" 
      :open="recognitionOpen"
      :drawings="drawings"
      :project-name="project.name"
      :seed="project.seed"
      @close="recognitionOpen = false"
      @apply="onRecognitionApply"
    />

  </div>
</template>

<style scoped>
.service-roof p { margin: 8px 0 0; color: var(--accent); }
.sa-drawing-overlay { position: fixed; inset: 0; z-index: 100; display: grid; place-items: center; background: #070a12c9; padding: 20px; }
.sa-drawing { width: min(760px, 100%); max-height: 95vh; overflow: auto; color: #f2f6ff; background: #111a29; border: 1px solid #4a6079; padding: 24px; }
.sa-drawing header, .sa-drawing footer, .sa-drawing li { display: flex; justify-content: space-between; align-items: center; gap: 16px; }
.sa-drawing h2, .sa-drawing p { margin: 0 0 8px; }
.sa-drawing svg { display: block; width: 100%; max-height: 315px; background: #0b1320; }
.sa-drawing ul { padding: 0; }
.sa-drawing li { padding: 7px 0; border-bottom: 1px solid #334257; }

.ne {
  position: relative;
  height: 100%;
  overflow: hidden;
  background: #070a0e;
}
.ne__canvas {
  position: absolute;
  inset: 0;
}

/* —— 顶部 —— */
.ne-head {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 20;
  display: flex;
  align-items: flex-start;
  gap: 24px;
  padding: 14px 22px 16px;
  background: linear-gradient(180deg, rgba(6, 10, 14, 0.94), rgba(6, 10, 14, 0));
  pointer-events: none;
}
.ne-head > * {
  pointer-events: auto;
}
.ne-head__ident {
  min-width: 260px;
}
.ne-head__ident h2 {
  margin: 2px 0 3px;
  font-size: 26px;
  line-height: 1.1;
}
.ne-head__sub {
  margin: 0;
  font-size: 9.5px;
  color: var(--muted-2);
  letter-spacing: 0.06em;
}
.ne-quick {
  display: inline-block;
  margin-top: 6px;
  padding: 2px 7px;
  border: 1px solid rgba(242, 163, 60, 0.4);
  border-radius: 2px;
  background: rgba(242, 163, 60, 0.08);
  color: var(--accent);
  font-size: 9px;
  letter-spacing: 0.05em;
  cursor: pointer;
}
.ne-quick:hover {
  background: rgba(242, 163, 60, 0.16);
}
.ne-site-select {
  width: 100%;
  padding: 5px 6px;
  font-size: 10.5px;
}
.ne-head__kpis {
  display: flex;
  gap: 8px;
  flex: 1;
}
.ne-kpi {
  min-width: 92px;
  padding: 7px 12px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(8, 12, 16, 0.6);
  backdrop-filter: blur(8px);
}
.ne-kpi--accent {
  border-color: rgba(242, 163, 60, 0.45);
  background: rgba(242, 163, 60, 0.08);
}
.ne-kpi__value {
  display: block;
  font-size: 18px;
  color: var(--text);
  line-height: 1.1;
}
.ne-kpi--accent .ne-kpi__value {
  color: var(--accent);
}
.ne-kpi__label {
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  color: var(--muted-2);
}
.ne-head__actions {
  display: flex;
  gap: 6px;
}

/* —— 侧栏公共 —— */
.ne-left,
.ne-right {
  position: absolute;
  top: 96px;
  bottom: 48px;
  width: 294px;
  z-index: 15;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: 3px;
  background: rgba(8, 12, 16, 0.84);
  backdrop-filter: blur(14px);
}
.ne-left {
  left: 16px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.ne-left__tabs {
  flex: none;
  display: flex;
  gap: 2px;
  padding: 6px 6px 0;
  border-bottom: 1px solid var(--line);
  background: rgba(6, 10, 14, 0.5);
}
.ne-left__tab {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 7px 4px 8px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  letter-spacing: 0.08em;
  cursor: pointer;
  transition: color 0.16s ease, border-color 0.16s ease;
}
.ne-left__tab:hover {
  color: var(--text-dim);
}
.ne-left__tab.is-on {
  color: var(--accent);
  border-bottom-color: var(--accent);
}
.ne-left__tab-meta {
  font-size: 8.5px;
  color: var(--muted-2);
}
.ne-left__tab.is-on .ne-left__tab-meta {
  color: rgba(242, 163, 60, 0.78);
}
.ne-left__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.ne-right {
  right: 16px;
  width: 316px;
}
.ne-section {
  padding: 12px 14px;
  border-bottom: 1px solid var(--line);
}
.ne-section:last-child {
  border-bottom: none;
}
.ne-section__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
  font-size: 10px;
  letter-spacing: 0.14em;
  color: var(--accent);
}
.ne-section__meta {
  font-size: 9px;
  color: var(--muted-2);
  letter-spacing: 0.04em;
}
.ne-head-tools {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.ne-grid2--env {
  align-items: end;
}
.ne-env-value {
  display: flex;
  align-items: center;
  height: 24px;
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: 2px;
  font-size: 10px;
  color: var(--accent);
}
.ne-hint {
  margin: 8px 0 0;
  font-size: 9px;
  line-height: 1.7;
  color: var(--muted-2);
}
.ne-link {
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 9px;
  letter-spacing: 0.06em;
  cursor: pointer;
}
.ne-link:hover {
  text-decoration: underline;
}

/* —— 数据源 —— */
.ne-datasets {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.ne-dataset {
  display: grid;
  grid-template-columns: 54px 1fr auto;
  gap: 8px;
  align-items: center;
  padding: 6px 7px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.02);
}
.ne-dataset__kind {
  font-size: 8px;
  letter-spacing: 0.08em;
  color: var(--muted);
  border: 1px solid var(--line);
  border-radius: 2px;
  text-align: center;
  padding: 2px 0;
}
.ne-dataset__name {
  display: block;
  font-size: 11px;
  color: var(--text-dim);
}
.ne-dataset__meta {
  display: block;
  font-size: 8.5px;
  color: var(--muted-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ne-dataset__state {
  font-size: 9px;
  color: var(--muted-2);
}
.ne-dataset__state.is-ready {
  color: #86efac;
}
.ne-dataset__state.is-busy {
  color: var(--accent);
}

/* —— 候选区域 —— */
.ne-zones {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ne-zone {
  width: 100%;
  text-align: left;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.02);
  cursor: pointer;
  transition: border-color 0.16s, background 0.16s, opacity 0.16s;
}
.ne-zone:hover {
  border-color: rgba(242, 163, 60, 0.4);
  background: rgba(255, 255, 255, 0.04);
}
.ne-zone.is-off {
  opacity: 0.48;
}
.ne-zone__top {
  display: flex;
  align-items: center;
  gap: 7px;
}
.ne-zone__kind {
  font-size: 8px;
  padding: 1px 5px;
  border: 1px solid;
  border-radius: 2px;
  letter-spacing: 0.06em;
}
.ne-zone__name {
  flex: 1;
  font-size: 11.5px;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ne-zone__score {
  font-size: 13px;
  color: var(--accent);
}
.ne-zone__meta {
  margin-top: 4px;
  font-size: 9px;
  color: var(--muted-2);
}
.ne-zone__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 4px;
}
.ne-zone__ok {
  font-size: 8.5px;
  color: rgba(134, 239, 172, 0.8);
}
.ne-zone__reason {
  font-size: 8.5px;
  color: rgba(248, 113, 113, 0.85);
}
.ne-zone__check {
  display: inline-flex;
}

/* —— 图纸识别摘要 —— */
.ne-rec-title {
  margin: 0 0 6px;
  font-size: 11px;
  color: var(--text-dim);
}
.ne-rec-list {
  list-style: none;
  padding: 0;
  margin: 0 0 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ne-rec-list li {
  display: flex;
  justify-content: space-between;
  font-size: 9.5px;
  color: var(--muted);
  padding: 3px 0;
  border-bottom: 1px dashed rgba(148, 178, 208, 0.12);
}

/* —— 目标 / 约束 —— */
.ne-live {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 9px;
  color: var(--muted-2);
  letter-spacing: 0;
  cursor: pointer;
}
.ne-live input {
  accent-color: var(--accent);
}
.ne-ctrl {
  margin-bottom: 9px;
}
.ne-ctrl__head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 10.5px;
  color: var(--text-dim);
  margin-bottom: 3px;
}
.ne-ctrl__head .mono {
  font-size: 9.5px;
  color: var(--accent);
}
.ne-grid2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-top: 4px;
}
.ne-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ne-field .mono {
  font-size: 8.5px;
  color: var(--muted-2);
  letter-spacing: 0.04em;
}
.ne-field .input {
  padding: 4px 6px;
  font-size: 10px;
}
.ne-field--switch {
  justify-content: flex-end;
}

/* —— 方案 —— */
.ne-schemes {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ne-scheme {
  position: relative;
  width: 100%;
  text-align: left;
  padding: 8px 9px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.02);
  cursor: pointer;
  transition: border-color 0.16s, background 0.16s;
}
.ne-scheme:hover {
  border-color: rgba(242, 163, 60, 0.35);
}
.ne-scheme.is-on {
  border-color: rgba(242, 163, 60, 0.55);
  background: rgba(242, 163, 60, 0.08);
}
.ne-scheme__top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}
.ne-scheme__name {
  font-size: 12px;
  color: var(--text);
}
.ne-scheme__score {
  font-size: 14px;
  color: var(--accent);
}
.ne-scheme__strategy {
  margin: 3px 0 5px;
  font-size: 9.5px;
  line-height: 1.5;
  color: var(--muted-2);
}
.ne-scheme__meta {
  display: flex;
  gap: 9px;
  flex-wrap: wrap;
  font-size: 8.5px;
  color: var(--muted);
}
.ne-scheme__badge {
  position: absolute;
  top: -1px;
  right: 8px;
  font-size: 8px;
  padding: 1px 5px;
  color: #0b1118;
  background: var(--accent);
  border-radius: 0 0 2px 2px;
}

/* —— 指标 —— */
.ne-metrics {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px;
  background: var(--line);
  border: 1px solid var(--line);
}
.ne-metric {
  padding: 7px 8px;
  background: rgba(8, 12, 16, 0.9);
}
.ne-metric__label {
  display: block;
  font-size: 8.5px;
  color: var(--muted-2);
  letter-spacing: 0.04em;
}
.ne-metric__value {
  display: block;
  margin-top: 2px;
  font-size: 14px;
  color: var(--text);
}
.ne-metric__value small {
  font-size: 8.5px;
  color: var(--muted-2);
}

/* —— 工具条 —— */
.ne-toolbar {
  position: absolute;
  top: 104px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 18;
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 14px;
  padding: 5px 8px;
  border: 1px solid rgba(148, 178, 208, 0.18);
  border-radius: 3px;
  background: rgba(8, 12, 16, 0.72);
  backdrop-filter: blur(8px);
  max-width: calc(100% - 40px);
}
.ne-toolbar__group {
  display: flex;
  gap: 2px;
  flex: none;
}
.ne-tool {
  flex: none;
  padding: 4px 8px;
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  white-space: nowrap;
  color: var(--muted);
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  cursor: pointer;
  transition: color 0.16s, border-color 0.16s, background 0.16s;
}
.ne-tool:hover {
  color: var(--text);
}
.ne-tool.is-on {
  color: var(--accent);
  border-color: rgba(242, 163, 60, 0.4);
  background: rgba(242, 163, 60, 0.1);
}
.ne-toolbar__sun {
  display: flex;
  flex: none;
  align-items: center;
  gap: 7px;
  padding-left: 12px;
  border-left: 1px solid var(--line);
}
.ne-toolbar__sun .mono {
  font-size: 9px;
  color: var(--muted-2);
  white-space: nowrap;
}
.ne-toolbar__sun .range {
  width: 92px;
}

/* —— 进度 —— */
.ne-progress {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  z-index: 30;
  width: 340px;
  padding: 16px 18px;
  border: 1px solid rgba(242, 163, 60, 0.35);
  border-radius: 3px;
  background: rgba(8, 12, 16, 0.94);
  box-shadow: 0 16px 50px rgba(0, 0, 0, 0.55);
}
.ne-progress__head {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  letter-spacing: 0.1em;
  color: var(--accent);
}
.ne-progress__bar {
  height: 3px;
  margin: 9px 0 7px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}
.ne-progress__bar i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, rgba(242, 163, 60, 0.45), var(--accent));
  transition: width 0.2s ease;
}
.ne-progress p {
  margin: 0;
  font-size: 8.5px;
  color: var(--muted-2);
  letter-spacing: 0.04em;
}

/* —— 图例 —— */
.ne-legend {
  position: absolute;
  left: 16px;
  bottom: 50px;
  z-index: 17;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 5px 10px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(8, 12, 16, 0.72);
  backdrop-filter: blur(6px);
  font-size: 9px;
  color: var(--muted);
}
.ne-legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 1px;
  display: inline-block;
}
.dot--pv { background: #3f7fbf; }
.dot--storage { background: #d8e2e8; }
.dot--charger { background: #52c41a; }
.ne-legend__img {
  padding-left: 10px;
  border-left: 1px solid var(--line);
  color: var(--muted-2);
}
.ne-legend__hint {
  padding-left: 10px;
  border-left: 1px solid var(--line);
  color: var(--accent);
  opacity: 0.85;
}

/* —— 选中实体 —— */
.ne-selected {
  position: absolute;
  left: 16px;
  bottom: 86px;
  z-index: 19;
  width: 238px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 9px 11px 10px;
  border: 1px solid rgba(242, 163, 60, 0.42);
  border-radius: 3px;
  background: rgba(10, 15, 21, 0.92);
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(8px);
}
.ne-selected__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.ne-selected__head .mono {
  font-size: 8.5px;
  letter-spacing: 0.14em;
  color: var(--accent);
}
.ne-selected__close {
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}
.ne-selected__close:hover {
  color: var(--text);
}
.ne-selected__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.ne-selected__coord {
  font-size: 8.5px;
  letter-spacing: 0.04em;
  color: var(--muted-2);
}
.ne-selected__hint {
  margin-top: 2px;
  font-size: 9px;
  line-height: 1.6;
  color: var(--muted);
}
.ne-selected__spec {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 12px;
  margin: 4px 0;
  font-size: 12px;
}
.ne-selected__spec dd {
  margin: 0;
}
.ne-selected__foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 5px;
}
.ne-selected__locate {
  flex: none;
  padding: 3px 9px;
  border: 1px solid rgba(242, 163, 60, 0.45);
  border-radius: 2px;
  background: rgba(242, 163, 60, 0.1);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.06em;
  cursor: pointer;
}
.ne-selected__locate:hover {
  background: rgba(242, 163, 60, 0.2);
}

/* —— 底栏 —— */
.ne-foot {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 10px 22px;
  background: linear-gradient(0deg, rgba(6, 10, 14, 0.94), rgba(6, 10, 14, 0));
  font-size: 9.5px;
}
.ne-foot__coords {
  color: var(--text-dim);
  letter-spacing: 0.04em;
}
.ne-foot__sun {
  color: var(--muted-2);
}
.ne-foot__spacer {
  flex: 1;
}
.ne-foot__scale {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--muted);
}
.ne-foot__bar {
  position: relative;
  height: 8px;
  border-bottom: 1px solid rgba(230, 238, 247, 0.55);
}
.ne-foot__bar span {
  position: absolute;
  bottom: 0;
  width: 1px;
  height: 6px;
  background: rgba(230, 238, 247, 0.55);
}
.ne-foot__bar span:first-child { left: 0; }
.ne-foot__bar span:last-child { right: 0; }
.ne-foot__stats {
  display: flex;
  gap: 12px;
  color: var(--muted-2);
}

.ne-edge {
  display: none;
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 19;
  padding: 8px 6px;
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  color: var(--accent);
  background: rgba(8, 12, 16, 0.85);
  border: 1px solid rgba(242, 163, 60, 0.35);
  border-radius: 3px;
  cursor: pointer;
  writing-mode: vertical-rl;
}
.ne-edge--left { left: 6px; }
.ne-edge--right { right: 6px; }

.ne__fail,
.ne__empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  gap: 10px;
  text-align: center;
  background: radial-gradient(circle at 50% 40%, #0d131a, #070a0e 70%);
}
.ne__fail .display,
.ne__empty .display {
  font-size: 32px;
  margin: 0;
}
.ne__fail .mono {
  color: var(--muted);
  font-size: 11px;
  max-width: 520px;
}

@media (max-width: 1400px) {
  .ne-head__kpis { display: none; }
}
@media (max-width: 1180px) {
  .ne-left { width: 250px; }
  .ne-right { width: 270px; }
  .ne-toolbar__sun .range { width: 64px; }
  /* 中窄屏隐藏图层快捷组，避免与左侧面板重叠；图层控制仍可在场景树中操作 */
  .ne-toolbar__group--layers { display: none; }
  .ne-left__tab {
    padding: 7px 2px 8px;
    font-size: 10.5px;
  }
  .ne-left__tab-meta { display: none; }
}
@media (max-width: 960px) {
  .ne-left,
  .ne-right {
    display: none;
    top: 88px;
    bottom: 44px;
    width: min(300px, 84vw);
  }
  .ne-left.is-open {
    display: flex;
    left: 8px;
  }
  .ne-right.is-open {
    display: block;
    right: 8px;
  }
  .ne-edge { display: block; }
  .ne-toolbar { top: 88px; }
  .ne-toolbar__sun { display: none; }
}
</style>
