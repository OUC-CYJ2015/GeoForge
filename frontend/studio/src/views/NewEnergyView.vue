<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { PublishedSiteLayer } from '@/scene/PublishedSiteLayer'
import type { featureCollection } from '@/lib/newenergy/siteFeatures'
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
import HeadingCompass from '@/components/newenergy/HeadingCompass.vue'
import SiteDesignDialog from '@/components/newenergy/SiteDesignDialog.vue'
import PvShadowPanel from '@/components/newenergy/PvShadowPanel.vue'
import { shadowCandidates } from '@/lib/newenergy/shadowCandidates'
import type { Object3D } from 'three'
import { computeMetrics, ZONE_KIND_META } from '@/lib/newenergy/engine'
import { SERVICE_AREA_DWG, SERVICE_AREA_EXTENT, SERVICE_AREA_ID, SERVICE_AREA_IMAGERY, SERVICE_AREA_IMAGERY_DETAIL, SERVICE_AREA_LAYERS } from '@/lib/newenergy/serviceArea'
import { buildParkBuildings, type ParkBuilding } from '@/lib/newenergy/park'
import { fits, panelOutline, polygonArea, roofGeometry, type DetailedBuilding, type PlanPoint } from '@/lib/newenergy/buildingDetail'
import { addRoofPanels, maximizeRoofPanels, validateRoofPanels } from '@/lib/newenergy/roofPanels'
import { roofArrayDefaults } from '@/lib/newenergy/roofArraySettings'
import { moduleSize } from '@/scene/photovoltaic/ModuleModel'
import BuildingDetailEditor from '@/components/newenergy/BuildingDetailEditor.vue'
import { BuildingPlanPreview } from '@/scene/BuildingPlanPreview'
import type { SkyQuality } from '@/lib/sky/WorldSky'
import type { EnergyConstraints, EnergyFacility, EnergyObjectives, EnergyRecognitionResult, EnergyScheme, Extent, Project } from '@/types'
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
type PublishedFeatures = ReturnType<typeof featureCollection>
let publishedLayer: PublishedSiteLayer | undefined
const published = shallowRef<PublishedFeatures | null>(null)
function updatePublished(value: PublishedFeatures | null) {
  published.value = value
  publishedLayer?.setData(value)
}
const sourceTools = [
  { id: 'satellite', label: '卫星地图', icon: 'M4 4h16v16H4z M4 14l5-5 5 5 3-3 3 3' },
  { id: 'aerial', label: '实景地图', icon: 'M3 7h4l2-2h6l2 2h4v12H3z M15 13a3 3 0 1 0-6 0 3 3 0 0 0 6 0z' },
  { id: 'cad', label: 'CAD图纸导入', icon: 'M5 3h9l5 5v13H5z M14 3v5h5 M8 17l3-5 4 5z' },
] as const
type SourceTool = typeof sourceTools[number]['id']
type PlanWorkspace = 'survey' | Exclude<SourceTool, 'satellite'>
const planWorkspace = ref<PlanWorkspace>('survey')
const planRequest = ref(0)
const planBounds = shallowRef<Extent>()
const roofPanels = computed(() => facilities.value.filter((item) => item.kind === 'pv' && item.zoneId === 'A-BUILDING'))
const roofCapacity = computed(() => roofPanels.value.filter(p => !p.rooftop?.needsAdjustment).reduce((sum, item) => sum + (item.capacityKw ?? 0), 0))

// 首帧即有数据，避免三维图层空转
const initialProject = store.byId(id.value)
if (initialProject) ne.ensure(initialProject)

const record = computed(() => ne.of(id.value))
const zones = computed(() => record.value?.zones ?? [])
const detailed = computed(() => Object.values(record.value?.detailedBuildings ?? {}))
const detailedZones = computed(() => new Set(detailed.value.map(b => b.zoneId)))
const sceneZones = computed(() => zones.value.filter(z => !detailedZones.value.has(z.id)))
const schemes = computed(() => {
  const r = record.value
  if (!r) return []
  if (!detailed.value.length) return r.schemes
  const coordinates = panelCoordinates()
  const roofAssets = detailed.value.flatMap(building => {
    return coordinates ? validateRoofPanels(building,coordinates,r.constraints.roofSetbackM ?? 2) : building.panels
  })
  const usable = zones.value.filter(z => z.enabled && z.suitable)
  const coveredArea = usable.filter(zone=>!detailedZones.value.has(zone.id)).reduce((sum,z)=>sum+z.areaM2,0) +
    detailed.value.reduce((sum,b)=>sum+Math.abs(polygonArea(b.footprint)),0)
  const updated = r.schemes.map(item => {
    const facilities = item.shadowRoofLayout
      ? item.facilities.filter(f => f.kind !== 'pv' || !detailedZones.value.has(f.zoneId)).concat(
        detailed.value.flatMap(building => {
          const panels = item.facilities.filter(f => f.kind === 'pv' && f.zoneId === building.zoneId)
          return coordinates ? validateRoofPanels({ ...building, panels }, coordinates, item.constraints.roofSetbackM ?? 2) : panels
        }),
      )
      : item.facilities.filter(f => f.kind !== 'pv' || !detailedZones.value.has(f.zoneId)).concat(roofAssets)
    const metrics = computeMetrics(facilities.filter(f => !f.rooftop?.needsAdjustment),usable,item.constraints,item.objectives,
      coveredArea)
    return { ...item, facilities, metrics, recommended: false }
  })
  const best = updated.reduce<(typeof updated)[number] | undefined>((current,item) =>
    !current || item.metrics.score > current.metrics.score ? item : current, undefined)
  if (best) best.recommended = true
  return updated
})
const scheme = computed(() => schemes.value.find(item => item.id === record.value?.activeSchemeId) ?? schemes.value[0])
const facilities = computed(() => scheme.value?.facilities ?? [])
const shadowOpen = ref(false)
const shadowPreview = shallowRef<EnergyFacility[]>()
const renderedFacilities = computed(() => shadowPreview.value ?? facilities.value)
const shadowTerrainRevision = shallowRef<Object3D | null>(null)
const shadowRevision = computed(() => [buildings.value, zones.value, shadowTerrainRevision.value, scheme.value?.id])
const validFacilities = computed(() => facilities.value.filter(f=>!f.rooftop?.needsAdjustment))
const metrics = computed(() => scheme.value?.metrics ?? null)
const yieldFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 })
const annualYieldKwh = computed(() => metrics.value ? yieldFormat.format(metrics.value.annualYieldMwh * 1000) : '—')
const constraints = computed(() => record.value?.constraints)
const objectives = computed(() => record.value?.objectives)
const drawings = computed(() => store.drawingsOf(id.value))

/** 园区建筑物：屋顶候选区域生成建筑实体，另补充配套建筑（含手动偏移） */
const buildings = computed(() => {
  const p = project.value
  if (!p) return []
  const concepts = buildParkBuildings(p,zones.value,record.value?.buildingOffsets ?? {})
  const scene = sceneRef.value
  if (!scene) return concepts
  const detailedIds = new Set(detailed.value.map(b => b.id))
  return [...concepts.filter(b => !detailedIds.has(b.id)), ...detailed.value.map((b): ParkBuilding => {
    const xs = b.footprint.map(v=>v.x), zs = b.footprint.map(v=>v.z)
    const x = (Math.min(...xs)+Math.max(...xs))/2, z = (Math.min(...zs)+Math.max(...zs))/2
    const { lon,lat } = scene.localToLonLat(x,z)
    return { id:b.id,name:b.name,kind:b.kind,zoneId:b.zoneId,center:[lon,lat],
      widthM:Math.max(...xs)-Math.min(...xs),depthM:Math.max(...zs)-Math.min(...zs),
      rotationDeg:0,heightM:b.floors*b.floorHeight, floors:b.floors, detail:b }
  })]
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

const designPanelOpen = ref(false)
const comparison = ref<HTMLDialogElement>()
const schemeEditor = ref<HTMLDialogElement>()
const schemeDraft = ref({ projectId: '', id: '', name: '', strategy: '' })
const panTool = ref(false)
const designPanelToggle = ref<HTMLButtonElement>()

function closeDesignPanel() {
  designPanelOpen.value = false
  designPanelToggle.value?.focus()
}
type LeftTabKey = 'scene' | 'data' | 'zones' | 'design'
const leftTab = ref<LeftTabKey>('scene')
const leftTabs = computed<Array<{ key: LeftTabKey; label: string; meta: string }>>(() => [
  { key: 'scene', label: '场景', meta: '' },
  { key: 'data', label: '数据', meta: String(record.value?.datasets.length ?? 0) },
  { key: 'zones', label: '区域', meta: `${enabledZones.value.length}/${zones.value.length}` },
  { key: 'design', label: '参数', meta: '' },
])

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
const buildingDraft = ref<DetailedBuilding>()
const buildingEditor = ref<InstanceType<typeof BuildingDetailEditor>>()
const draftMessage = ref('')
const componentsOnly = ref(false)
const newBuilding = ref(false)
const pickingComponentRoof = ref(false)
let planPreview: BuildingPlanPreview | undefined
let previousSceneMode: '2d' | '3d' = '3d'

function panelCoordinates() {
  const scene = sceneRef.value
  if (!scene) return
  return {
    toLocal: (lon: number, lat: number) => scene.lonLatToLocal(lon,lat),
    toWorld: (x: number, z: number) => scene.localToLonLat(x,z),
  }
}
const draftPanels = computed(() => {
  const coordinates = panelCoordinates()
  return buildingDraft.value && coordinates
    ? validateRoofPanels(buildingDraft.value,coordinates,record.value?.constraints.roofSetbackM ?? 2) : []
})

function startBuilding(building?: ParkBuilding, onlyComponents = false) {
  const scene = sceneRef.value
  if (!scene || buildingDraft.value) return
  const id = building?.id ?? `bld-${crypto.randomUUID()}`
  const zoneId = building?.zoneId ?? `roof-${id}`
  if (building?.detail) buildingDraft.value = JSON.parse(JSON.stringify(building.detail)) as DetailedBuilding
  else {
    const center = building ? scene.lonLatToLocal(...building.center) : {x:0,z:0}
    const yaw = (building?.rotationDeg ?? 0)*Math.PI/180
    const footprint = building ? panelOutline(center, building.widthM, building.depthM, yaw) : []
    const localFeature = (offsetX: number, offsetZ: number, width: number, depth: number) => panelOutline({
      x: footprint[0].x + offsetX*Math.cos(yaw) - offsetZ*Math.sin(yaw),
      z: footprint[0].z + offsetX*Math.sin(yaw) + offsetZ*Math.cos(yaw),
    }, width, depth, yaw)
    const objects: DetailedBuilding['objects'] = []
    if (building && building.kind !== 'gate') {
      const points = localFeature(3.2, 2.8, 4.2, 3.4)
      if (fits(footprint, points)) objects.push({ id: `${id}-stairs`, kind: 'obstacle', height: 2.8, points })
    }
    if (building?.zoneId === 'A-BUILDING' || building?.id === 'bld-service-area-south') {
      for (const offset of [4.1, 2.2]) {
        const points = localFeature(building.widthM - offset, 2.4, 1.35, 1.4)
        if (fits(footprint, points)) objects.push({ id: `${id}-vent-${offset}`, kind: 'vent', height: 0.76, points })
      }
    }
    const baseY = footprint.length ? footprint.reduce((sum,p)=>sum+scene.sampleGroundHeightLocal(p.x,p.z),0)/footprint.length : 0
    const inherited = facilities.value.filter(f => f.kind === 'pv' && f.zoneId === zoneId)
    const module = { code: 'PV-1722', widthM: moduleSize.width, depthM: moduleSize.height, heightM: moduleSize.thickness, mounting: 'roof' as const }
    buildingDraft.value = {
      id,zoneId, name:building?.name ?? '新建建筑',kind:building?.kind ?? 'plant',
      footprint,baseY,floors:building?.floors ?? 1,floorHeight:building ? building.heightM/building.floors : 4,
      facades: footprint.map(()=> 'windows'), lines:[],heights:{},
      parapets: footprint.map((_,edge) => ({ edge, height:0.75, thickness:0.35 })),
      objects,
      panels: inherited.map(f => JSON.parse(JSON.stringify(f)) as EnergyFacility),
      module: { ...module, capacityKw: 0.43 },
    }
  }
  const draft = buildingDraft.value
  const roofType = draft.lines.some(line => line.kind === 'ridge') ? 'ridge' :
    draft.kind === 'plant' || draft.kind === 'warehouse' ? 'steel' : 'concrete'
  draft.array ??= roofArrayDefaults(roofType, ((building?.rotationDeg ?? 0) + 180 + 360) % 360)
  newBuilding.value = !building
  componentsOnly.value = onlyComponents
  pickingComponentRoof.value = false
  draftMessage.value = ''
  previousSceneMode = sceneMode.value
  setSceneMode('2d')
  if (building) scene.focusLonLat(...building.center,Math.max(35,building.widthM,building.depthM)*1.8,false)
  planPreview = new BuildingPlanPreview(scene)
}
function openRoofComponents() {
  if (buildingDraft.value) { componentsOnly.value = true; return }
  const selected = selection.value
  const building = buildings.value.find(item => selected?.type === 'building'
    ? item.id === selected.id
    : selected?.type === 'pv' && selected.zoneId != null && item.zoneId === selected.zoneId)
  if (building) { startBuilding(building, true); return }
  pickingComponentRoof.value = !pickingComponentRoof.value
  if (!pickingComponentRoof.value) return
  setSceneMode('3d')
  showConcept.value = true
  showBuildings.value = true
  if (sceneRef.value) sceneRef.value.overlayRoot.visible = true
  parkLayerRef.value?.setVisible(true)
  toast('点击三维场景中的建筑，开始布设光伏组件', 'ok')
}
function closeBuilding() {
  buildingDraft.value = undefined
  planPreview?.dispose()
  planPreview = undefined
  setSceneMode(previousSceneMode)
}
function saveBuilding() {
  const p = project.value
  const b = buildingDraft.value
  if (!p || !b || roofGeometry(b).error) return
  const details = JSON.parse(JSON.stringify({
    ...b, panels: b.panels.map((panel, index) => ({ ...panel, model: equipmentModel(panel,'roof'), rooftop: draftPanels.value[index]?.rooftop })),
  })) as DetailedBuilding
  if (!ne.saveDetailedBuilding(p,details)) {
    draftMessage.value = '保存失败，浏览器项目存储不可用或空间不足'
    return
  }
  showConcept.value = true
  showBuildings.value = true
  parkLayerRef.value?.setVisible(true)
  previousSceneMode = '3d'
  closeBuilding()
  void nextTick(() => focusBuilding(b.id))
}
function layoutBuilding(point?: PlanPoint, selectedId?: string, replace = false) {
  const b = buildingDraft.value
  const coordinates = panelCoordinates()
  if (!b || !coordinates) return
  const setback = record.value?.constraints.roofSetbackM ?? 2
  if (point && selectedId) {
    const moved = { ...b, panels: b.panels.map(p => p.id === selectedId
      ? { ...p, ...coordinates.toWorld(point.x,point.z) } : p) }
    const checked = validateRoofPanels(moved,coordinates,setback)
    const previouslyInvalid = new Set(draftPanels.value.filter(p=>p.rooftop?.needsAdjustment).map(p=>p.id))
    const newlyInvalid = checked.some(p => p.rooftop?.needsAdjustment &&
      (p.id === selectedId || !previouslyInvalid.has(p.id)))
    if (newlyInvalid) { draftMessage.value = '该位置未通过屋面、退让或组件间距检查'; return }
    b.panels = moved.panels
    draftMessage.value = '已调整组件位置'
    return
  }
  const array = b.array
  if (!array) return
  const { capacityKw, ...module } = b.module
  const portrait = array.orientation === 'portrait'
  const model = portrait ? { ...module, widthM: module.depthM, depthM: module.widthM } : module
  const { tilt, azimuth, edge, obstacleGap, height } = array
  const seed: EnergyFacility = {
    id:'',kind:'pv',name:'',zoneId:b.zoneId,lon:0,lat:0,rotationDeg:-(record.value?.constraints.roofAzimuthDeg ?? 0),
    model,roofMount: { tilt, azimuth, edge, obstacleGap, height, portrait },capacityKw,costWan:capacityKw*0.32,status:'planned',
  }
  const next = replace ? maximizeRoofPanels(b,seed,coordinates,setback) : addRoofPanels(b,seed,coordinates,setback,point)
  if (!next) { draftMessage.value = '当前屋面和参数下没有可排布位置'; return }
  if (replace) {
    b.panels = next
    draftMessage.value = `已排布 ${next.length} 块组件（含保留组件）`
    return
  }
  draftMessage.value = point && next.length === b.panels.length
    ? '该位置未通过屋面、退让或组件间距检查' : `新增 ${next.length-b.panels.length} 块组件`
  b.panels = next
}
function moveRoofObject(point: PlanPoint, id: string) {
  const b = buildingDraft.value
  const object = b?.objects.find(o=>o.id === id)
  if (!b || !object) return
  const mean = object.points.reduce((sum,p)=>({x:sum.x+p.x/object.points.length,z:sum.z+p.z/object.points.length}),{x:0,z:0})
  const points = object.points.map(p=>({x:p.x+point.x-mean.x,z:p.z+point.z-mean.z}))
  if (!roofGeometry(b).faces.some(f=>fits(f.points,points))) {
    draftMessage.value = '请将附属物放在同一屋面内'
    return
  }
  object.points = points
  draftMessage.value = '已调整附属物位置'
}
function pickBuildingPlan(event: PointerEvent) {
  const scene = sceneRef.value
  const editor = buildingEditor.value
  const draft = buildingDraft.value
  if (!scene || !editor || !draft || event.shiftKey) return false
  const hit = scene.pickTerrainPoint(event.clientX,event.clientY)
  if (!hit) return true
  const p = {x:hit.x,z:hit.z}
  if (!draft.footprint.length && editor.pending.length === 0) draft.baseY = scene.sampleGroundHeightLocal(p.x,p.z)
  editor.pick(p,scene.planPickTolerance())
  return true
}
watch(() => [buildingDraft.value,buildingEditor.value?.pending,buildingEditor.value?.index,buildingEditor.value?.selectedLevel,buildingEditor.value?.selectedPanel,draftPanels.value] as const,
  ([building,pending,edge,level]) => {
    if (!building) return
    const scene = sceneRef.value
    const panelMarkers = scene ? draftPanels.value.map(panel => {
      const center = scene.lonLatToLocal(panel.lon, panel.lat)
      const model = equipmentModel(panel, 'roof')
      const tilt = (panel.tiltDeg ?? 0)*Math.PI/180
      const depth = model.depthM*Math.cos(tilt) + model.heightM*Math.sin(tilt)
      return { outline: panelOutline(center, model.widthM, depth, panel.rotationDeg*Math.PI/180),
        invalid: !!panel.rooftop?.needsAdjustment, selected: panel.id === buildingEditor.value?.selectedPanel }
    }) : []
    planPreview?.update(building,pending ?? [],edge ?? -1,level ?? '',panelMarkers)
  },{ deep:true,flush:'post' })

const selectedEquipment = computed(() => {
  if (!selection.value || selection.value.type === 'building') return null
  const facility = facilities.value.find((item) => item.id === selection.value?.id)
  if (!facility) return null
  return {
    facility,
    model: equipmentModel(facility, zones.value.find((zone) => zone.id === facility.zoneId)?.kind),
  }
})
const selectedRoofFace = computed(() => {
  const asset = selectedEquipment.value?.facility.rooftop
  const building = detailed.value.find(b => b.id === asset?.buildingId)
  if (!building || !asset?.faceId) return '—'
  const index = roofGeometry(building).faces.findIndex(f => f.id === asset.faceId)
  return index < 0 ? '—' : `屋面 ${index+1}`
})
const selectionLabels = { building: '园区建筑', pv: '光伏组件', charger: '充电桩', storage: '储能柜' }
const mountingLabels = { ground: '地面支架', roof: '屋顶支架', canopy: '车棚安装' }

const webglError = ref('')

const day = ref(172)
const time = ref(15.2)
const cameraHeading = ref(0)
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
const showConcept = ref(!isServiceArea.value || detailed.value.length > 0)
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
        onHeading: degrees => { cameraHeading.value = degrees },
        onStats: (value) => {
          stats.value = value
          shadowTerrainRevision.value = sceneRef.value?.shadowTerrain ?? null
        },
        onPlanViewport: bounds => { planBounds.value = bounds },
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
    shadowTerrainRevision.value = scene.shadowTerrain
    publishedLayer = new PublishedSiteLayer(scene)
    publishedLayer.setData(published.value)
    scene.overlayRoot.visible = sceneMode.value === '2d' || showConcept.value
    if (isServiceArea.value) serviceAreaLayer = new ServiceAreaLayer(scene)
    scene.setDate(day.value, time.value)
    scene.setContours(contoursOn.value)
    scene.setExaggeration(exaggeration.value)
    scene.setAutoRotate(autoRotate.value)
    // 光储充站址约 1 km 量级，直接聚焦到站址中心
    if (isServiceArea.value) scene.setCameraPreset('drone', false)
    else scene.focusLonLat(p.center[0], p.center[1], 1100, false)
    scene.setPlanView(sceneMode.value === '2d', false)

    // 园区建筑物先于设施创建，提供屋面高程
    const park = new ParkLayer(scene)
    parkLayerRef.value = park
    park.setBuildings(buildings.value)
    park.setVisible(showBuildings.value)
    park.updateSun(scene.sunDirection)

    const layer = new EnergyLayer(scene)
    layerRef.value = layer
    layer.setRoofTops(park.roofTops)
    layer.setData(sceneZones.value, facilities.value)
    layer.setPlanView(sceneMode.value === '2d')
    layer.setVisibility(visible.value)

    scene.setCloudCoverage(cloud.value)
    scene.setHaze(hazeOn.value)
    scene.setSkyQuality(skyQuality.value)
    scene.setShadows(terrainShadowsOn.value)
    scene.setMarkerVisible(showMarker.value)

    editorRef.value = new ObjectEditor(scene, park, layer, {
      onSelect: value => {
        selection.value = value
        if (pickingComponentRoof.value && value && (value.type === 'building' ||
          (value.type === 'pv' && buildings.value.some(building => building.zoneId === value.zoneId)))) openRoofComponents()
      },
      onPlanPick: pickBuildingPlan,
      onMoveFacility: (facilityId, lon, lat) => ne.moveFacility(p, facilityId, lon, lat),
    })

    void loadSatellite()
  } catch (err) {
    webglError.value = err instanceof Error ? err.message : String(err)
  }
})

onBeforeUnmount(() => {
  planPreview?.dispose()
  publishedLayer?.dispose()
  imageryRequest?.abort()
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

watch([buildings, sceneZones, renderedFacilities], ([list, sceneZones, facilities], [previous]) => {
  const park = parkLayerRef.value
  if (park && list !== previous) {
    park.setBuildings(list)
    layerRef.value?.setRoofTops(park.roofTops)
  }
  layerRef.value?.setData(sceneZones, facilities)
})

function analysisObstacles() {
  return [parkLayerRef.value?.buildingGroup, serviceAreaLayer?.root, ...(layerRef.value?.shadowObstacles ?? [])]
    .filter((item): item is NonNullable<typeof item> => !!item)
}

function analysisCandidates() {
  const coordinates = panelCoordinates()
  return coordinates && scheme.value ? shadowCandidates(scheme.value, zones.value, detailed.value, coordinates) : []
}

function saveAnalysisScheme(facilities: EnergyFacility[]) {
  const source = scheme.value
  if (!source) return
  const usable = zones.value.filter(zone => zone.enabled && zone.suitable)
  const area = usable.filter(zone => !detailedZones.value.has(zone.id)).reduce((sum, zone) => sum + zone.areaM2, 0) +
    detailed.value.reduce((sum, building) => sum + Math.abs(polygonArea(building.footprint)), 0)
  const metrics = computeMetrics(facilities.filter(item => !item.rooftop?.needsAdjustment),
    usable, source.constraints, source.objectives, area)
  if (ne.saveShadowScheme(id.value, source, facilities, metrics)) shadowPreview.value = undefined
  else toast('优化方案保存失败')
}

watch(
  visible,
  (value) => layerRef.value?.setVisibility(value),
  { deep: true },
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

const planShapes = computed(() => {
  const scene = sceneRef.value
  if (!scene || sceneMode.value !== '2d') return []
  const toRing = (points: PlanPoint[]): [number, number][] => points.map(({ x, z }) => {
    const { lon, lat } = scene.localToLonLat(x, z)
    return [lon, lat]
  })
  const buildingsOnPlan = (showBuildings.value ? buildings.value : []).map(building => ({
    id: building.id, name: building.name, kind: 'building',
    ring: toRing(building.detail?.footprint ?? panelOutline(scene.lonLatToLocal(...building.center),
      building.widthM, building.depthM, building.rotationDeg * Math.PI / 180)),
  }))
  const zoneKinds = new Map(zones.value.map(zone => [zone.id, zone.kind]))
  const equipmentOnPlan = validFacilities.value.filter(facility => visible.value[facility.kind]).map(facility => {
    const model = equipmentModel(facility, zoneKinds.get(facility.zoneId))
    const portrait = facility.kind === 'pv' && facility.roofMount?.portrait
    const yaw = facility.rotationDeg * Math.PI / 180
    const depth = facility.kind === 'pv' ? model.depthM * Math.cos((facility.tiltDeg ?? 22) * Math.PI / 180) : model.depthM
    const ring = panelOutline(scene.lonLatToLocal(facility.lon, facility.lat),
      portrait ? depth : model.widthM, portrait ? model.widthM : depth, yaw)
    return { id: facility.id, name: facility.name, kind: facility.kind, ring: toRing(ring) }
  })
  const draft = buildingDraft.value
  const roofsOnPlan = (showBuildings.value ? detailed.value : []).filter(roof => roof.id !== draft?.id)
  const roofObjectsOnPlan = (draft ? [...roofsOnPlan, draft] : roofsOnPlan).flatMap(roof =>
    roof.objects.map(object => ({
      id: `${roof.id}/${object.id}`,
      name: `${roof.name} · ${object.kind === 'vent' ? '气楼' : '障碍物'}`,
      kind: object.kind === 'vent' ? 'roof-vent' : 'roof-obstacle',
      ring: toRing(object.points),
    })),
  )
  return [...buildingsOnPlan, ...equipmentOnPlan, ...roofObjectsOnPlan]
})

function togglePanTool() {
  panTool.value = !panTool.value
  sceneRef.value?.setPanTool(panTool.value)
}

function setSceneMode(mode: '2d' | '3d') {
  if (sceneMode.value === mode || (buildingDraft.value && mode === '3d')) return
  sceneMode.value = mode
  if (mode === '2d') {
    designPanelOpen.value = false
    pickingComponentRoof.value = false
  }
  const scene = sceneRef.value
  scene?.setPlanView(mode === '2d')
  layerRef.value?.setPlanView(mode === '2d')
  if (scene) scene.overlayRoot.visible = mode === '2d' || showConcept.value
}

function openPlanTools(workspace: PlanWorkspace) {
  if (buildingDraft.value) return
  planWorkspace.value = workspace
  planRequest.value++
  setSceneMode('2d')
}

function openSourceTool(tool: SourceTool) {
  if (tool === 'satellite') {
    void router.push({ name: 'setup', params: { id: id.value }, query: { imagery: '1' } })
    return
  }
  openPlanTools(tool)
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
  if (pickingComponentRoof.value) { openRoofComponents(); return }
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
  const equipment = selectedEquipment.value
  if (selected.type === 'pv' && equipment) {
    const distance = Math.max(4, Math.max(equipment.model.widthM, equipment.model.depthM) * 2.5)
    const elevation = layerRef.value?.getPvElevation(selected.id)
    sceneRef.value?.focusLonLat(selected.lon, selected.lat, distance, true, false, elevation)
    return
  }
  sceneRef.value?.focusLonLat(selected.lon, selected.lat, 45)
}

function focusSite() {
  const p = project.value
  if (!p) return
  if (sceneMode.value === '3d' && isServiceArea.value) setView('top')
  else sceneRef.value?.focusLonLat(p.center[0], p.center[1], 1100)
}

function toggleConcept() {
  showConcept.value = !showConcept.value
  if (sceneRef.value && !buildingDraft.value) sceneRef.value.overlayRoot.visible = sceneMode.value === '2d' || showConcept.value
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

function editScheme(item?: EnergyScheme) {
  schemeDraft.value = {
    projectId: id.value,
    id: item?.id ?? '',
    name: item?.name ?? '',
    strategy: item?.strategy ?? '',
  }
  schemeEditor.value?.showModal()
}

function saveScheme() {
  const p = project.value
  const draft = schemeDraft.value
  if (!p || p.id !== draft.projectId || !draft.name.trim()) return
  if (!ne.saveScheme(p, draft, draft.id || undefined)) {
    toast('方案保存失败', 'error')
    return
  }
  schemeEditor.value?.close()
  toast(draft.id ? '方案已修改' : '方案已新增', 'ok')
}

function deleteScheme(item: EnergyScheme) {
  if (!window.confirm(`删除方案「${item.name}」？`)) return
  if (!ne.deleteScheme(id.value, item.id)) {
    toast('方案删除失败', 'error')
    return
  }
  toast('方案已删除', 'ok')
}

type SchemeMetrics = NonNullable<typeof metrics.value>
const comparisonRows: [string, (m: SchemeMetrics) => string | number][] = [
  ['综合评分', m => m.score.toFixed(1)],
  ['光伏装机（kWp）', m => m.pvCapacityKwp.toFixed(1)],
  ['储能容量（kWh）', m => m.storageKwh.toFixed(0)],
  ['充电桩（台）', m => m.chargerCount],
  ['预计年发电量（kWh）', m => yieldFormat.format(m.annualYieldMwh * 1000)],
  ['自发自用率', m => pct(m.selfConsumptionRatio)],
  ['阴影损失', m => pct(m.shadowLossRatio, 1)],
  ['总投资（万元）', m => m.capexWan.toFixed(0)],
  ['LCOE（元/kWh）', m => m.lcoe.toFixed(3)],
  ['IRR', m => pct(m.irr, 1)],
  ['静态回收期（年）', m => m.paybackYears.toFixed(1)],
  ['年减排（tCO₂）', m => m.co2Tons.toFixed(0)],
  ['设施覆盖率', m => pct(m.coverageRatio)],
  ['全周期 ROI', m => pct(m.roiRatio)],
]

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
      detailedBuildings: detailed.value,
      name: current.name,
      strategy: current.strategy,
      constraints: current.constraints,
      objectives: current.objectives,
      metrics: current.metrics,
      facilitySummary: {
        pv: validFacilities.value.filter(f => f.kind === 'pv').length,
        pvNeedsAdjustment: current.facilities.filter(f => f.rooftop?.needsAdjustment).length,
        storage: current.facilities.filter((f) => f.kind === 'storage').length,
        charger: current.facilities.filter((f) => f.kind === 'charger').length,
      },
      facilities: current.facilities.map((f) => ({
        model: equipmentModel(f, zones.value.find((zone) => zone.id === f.zoneId)?.kind),
        id: f.id,
        rooftop: f.rooftop,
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
    <div ref="container" class="ne__canvas" :class="{ 'is-panning': panTool }" />

    <div v-if="webglError" class="ne__fail">
      <p class="display">无法初始化三维总图</p>
      <p class="mono">{{ webglError }}</p>
      <router-link class="btn" :to="{ name: 'library' }">返回项目库</router-link>
    </div>

    <template v-if="project && record">
      <!-- 顶部信息条 -->
      <header class="ne-head">
        <div class="ne-head__row">
        <div class="ne-yield" title="当前选中方案的预计年发电量">
          <span>预计年发电量</span>
          <strong class="mono">{{ annualYieldKwh }}</strong>
          <span>kWh</span>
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
          <div class="ne-scheme-controls">
            <select class="input ne-scheme-select" aria-label="当前方案" :value="scheme?.id ?? ''" :disabled="!schemes.length"
              @change="selectScheme(($event.target as HTMLSelectElement).value)">
              <option v-if="!schemes.length" value="">暂无方案</option>
              <option v-for="item in schemes" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select>
            <button class="ne-tool" type="button" aria-label="新增方案" title="新增方案" aria-haspopup="dialog" @click="editScheme()">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            </button>
            <button class="ne-tool" type="button" aria-label="删除当前方案" title="删除当前方案" :disabled="!scheme" @click="scheme && deleteScheme(scheme)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5" /></svg>
            </button>
            <button class="ne-tool" type="button" aria-label="方案管理" title="方案管理" aria-haspopup="dialog" @click="comparison?.showModal()">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14v16H5z M8 8h8M8 12h8M8 16h5" /></svg>
            </button>
          </div>
        </div>

        <HeadingCompass class="ne-heading-compass" :heading="sceneMode === '2d' ? 0 : cameraHeading"
          :interactive="sceneMode === '3d' && !!sceneRef && !webglError" @turn="(heading, animate) => sceneRef?.setHeading(heading, animate)" />
        <div class="ne-view-controls">
          <nav v-if="!webglError" class="ne-view-tools" aria-label="场景浏览工具">
            <button class="ne-tool" type="button" @click="focusSite" aria-label="总图" title="总图"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5 M9 9h6v6H9z" /></svg></button>
            <button class="ne-tool" type="button" :aria-pressed="panTool"
              :class="{ 'is-on': panTool }"
              @click="togglePanTool" aria-label="平移" title="平移"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M3 12h18m-12-6 3-3 3 3m-6 12 3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3" /></svg></button>
            <button class="ne-tool" type="button" aria-label="放大" title="放大" @click="sceneRef?.zoomBy(1.25)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5v14" /></svg>
            </button>
            <button class="ne-tool" type="button" aria-label="缩小" title="缩小" @click="sceneRef?.zoomBy(0.8)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" /></svg>
            </button>
            <details class="ne-view-tools__details">
              <summary class="ne-tool" aria-label="图层" title="图层"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 8 9-5 9 5-9 5z M3 12l9 5 9-5M3 16l9 5 9-5" /></svg></summary>
              <div class="ne-view-tools__popover">
                <div class="ne-toolbar__group ne-toolbar__group--layers">
                  <button class="ne-tool" :class="{ 'is-on': imageryOn }" type="button" @click="toggleImagery">卫星</button>
                  <button v-if="isServiceArea" :disabled="sceneMode !== '3d'" class="ne-tool" :class="{ 'is-on': showConcept }" type="button" :aria-pressed="showConcept" @click="toggleConcept">建筑与设施</button>
                  <button class="ne-tool" :class="{ 'is-on': showBuildings }" type="button" @click="onTreeToggle('buildings')">建筑</button>
                  <button class="ne-tool" :disabled="sceneMode !== '3d'" :class="{ 'is-on': visible.zones }" type="button" @click="visible.zones = !visible.zones">区域</button>
                  <button class="ne-tool" :class="{ 'is-on': visible.pv }" type="button" @click="visible.pv = !visible.pv">光伏</button>
                  <button class="ne-tool" :class="{ 'is-on': visible.storage }" type="button" @click="visible.storage = !visible.storage">储能</button>
                  <button class="ne-tool" :class="{ 'is-on': visible.charger }" type="button" @click="visible.charger = !visible.charger">充电桩</button>
                  <button class="ne-tool" :disabled="sceneMode !== '3d'" :class="{ 'is-on': visible.shadows }" type="button" @click="visible.shadows = !visible.shadows; layerRef?.updateShadows()">阴影</button>
                </div>
              </div>
            </details>
            <details v-if="sceneMode === '3d'" class="ne-view-tools__details">
              <summary class="ne-tool" aria-label="视角" title="视角"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z" /></svg></summary>
              <div class="ne-view-tools__popover">
                <div class="ne-toolbar__group" role="group" aria-label="视角预设">
                  <button class="ne-tool" :aria-pressed="viewPreset === 'overview'" :class="{ 'is-on': viewPreset === 'overview' }" type="button" @click="setView('overview')">全景</button>
                  <button class="ne-tool" :aria-pressed="viewPreset === 'drone'" :class="{ 'is-on': viewPreset === 'drone' }" type="button" @click="setView('drone')">无人机</button>
                  <button class="ne-tool" :aria-pressed="viewPreset === 'top'" :class="{ 'is-on': viewPreset === 'top' }" type="button" @click="setView('top')">俯视</button>
                </div>
              </div>
            </details>
            <details v-if="sceneMode === '3d'" class="ne-view-tools__details">
              <summary class="ne-tool" aria-label="环境" title="环境"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4m0-12.8L17 7M7 17l-1.4 1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z" /></svg></summary>
              <div class="ne-view-tools__popover ne-view-tools__popover--environment">
                <section class="ne-section" aria-label="环境设置">
                  <div class="ne-section__head">
                    <span class="mono">环境设置</span>
                    <span class="ne-section__meta mono">光照与大气</span>
                  </div>
                  <label class="ne-ctrl">
                    <span class="ne-ctrl__head">
                      <span>日期</span>
                      <span class="mono">{{ dayLabel }}</span>
                    </span>
                    <input class="range" aria-label="日期" type="range" min="1" max="365" step="1" :value="day" @input="day = Number(($event.target as HTMLInputElement).value); onSunInput()" />
                  </label>
                  <label class="ne-ctrl">
                    <span class="ne-ctrl__head">
                      <span>时间</span>
                      <span class="mono">{{ timeLabel }}</span>
                    </span>
                    <input class="range" aria-label="时间" type="range" min="4" max="21" step="0.1" :value="time" @input="time = Number(($event.target as HTMLInputElement).value); onSunInput()" />
                  </label>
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
              </div>
            </details>
          </nav>
          <div class="ne-view-mode" role="group" aria-label="2D 与 3D 视图">
            <button class="btn btn--ghost btn--sm" :aria-pressed="sceneMode === '2d'" type="button" @click="setSceneMode('2d')">2D</button>
            <button class="btn btn--ghost btn--sm" :aria-pressed="sceneMode === '3d'" type="button" :disabled="!!buildingDraft" @click="setSceneMode('3d')">3D</button>
          </div>
        </div>
        </div>
        <nav class="ne-rail" aria-label="场景工具栏">
        <div class="ne-rail__group" role="group" aria-label="场景搭建与微电网设计工具">
          <button :disabled="sceneMode !== '3d' || !!webglError" class="ne-tool" type="button"
            ref="designPanelToggle" :aria-expanded="designPanelOpen" aria-controls="ne-design-panel" @click="designPanelOpen = !designPanelOpen" aria-label="设计面板" title="设计面板"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h18v16H3z M9 4v16" /></svg></button>
          <button v-if="!isNanjingSite && !isServiceArea" class="ne-tool" type="button" @click="openNanjingSite" aria-label="切换南京示范站" title="切换南京示范站"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8h17m-4-4 4 4-4 4 M21 16H4m4-4-4 4 4 4" /></svg></button>
          <button v-if="!isServiceArea" class="ne-tool" type="button" @click="recognitionOpen = true" aria-label="图纸识别" title="图纸识别"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3h12l4 4v14H4z M8 11h8m-8 5h5" /></svg></button>
          <button v-for="tool in sourceTools" :key="tool.id" class="ne-tool" type="button"
            :disabled="!!buildingDraft || (tool.id !== 'satellite' && (!sceneRef || !!webglError))"
            :aria-pressed="sceneMode === '2d' && planWorkspace === tool.id"
            :aria-label="tool.label" :title="tool.label" @click="openSourceTool(tool.id)"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="tool.icon" /></svg></button>
          <button class="ne-tool" type="button" :disabled="!sceneRef || !!buildingDraft" @click="startBuilding()" aria-label="新建建筑" title="新建建筑"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 21V7h11v14M7 11h1m3 0h1m-5 4h1m3 0h1m7-8v6m-3-3h6" /></svg></button>
          <button class="ne-tool" type="button" :disabled="!sceneRef || (!!buildingDraft && !buildingDraft.footprint.length)" :aria-pressed="pickingComponentRoof || (!!buildingDraft && componentsOnly)" @click="openRoofComponents" aria-label="光伏组件" title="光伏组件"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14l2 12H3z M4 11h16 M9 5l-1 12m7-12 1 12m-4 0v4" /></svg></button>
          <button class="ne-tool" type="button" :disabled="!sceneRef || sceneMode !== '3d' || !!buildingDraft"
            :aria-expanded="shadowOpen" aria-label="阴影分析" title="阴影分析" @click="shadowOpen = !shadowOpen; if (shadowOpen) visible.pv = true">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20h18M4 16h8l4-5H8zM18 3v2m4 2h-2m-5 2-1 1m3-4a2 2 0 1 1 3 2" /></svg>
          </button>
          <button class="ne-tool" type="button" @click="exportScheme" aria-label="导出" title="导出"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5" /></svg></button>
        </div>
          <div id="ne-drawing-tools"></div>
</nav>

        <div id="ne-plan-settings"></div>
        <PvShadowPanel v-if="shadowOpen && sceneMode === '3d' && !buildingDraft && sceneRef && layerRef"
          :scene="sceneRef" :layer="layerRef" :facilities="facilities" :obstacles="analysisObstacles"
          :candidates="analysisCandidates" :revision="shadowRevision" :selected="selection?.type === 'pv' ? selection.id : undefined"
          @close="shadowOpen = false" @preview="shadowPreview = $event" @save="saveAnalysisScheme" />
        <Transition name="ne-drawer">
      <aside v-show="designPanelOpen && sceneMode === '3d' && !webglError" id="ne-design-panel" class="ne-left" aria-label="设计面板" @keydown.esc.stop="closeDesignPanel">
        <div class="ne-drawer-heading">
          <strong>设计面板</strong>
          <button class="btn btn--ghost btn--sm" type="button" @click="closeDesignPanel">关闭</button>
        </div>
        <nav class="ne-left__tabs">
          <button
            v-for="tab in leftTabs"
            :key="tab.key"
            class="ne-left__tab"
            :class="{ 'is-on': leftTab === tab.key }"
            :aria-pressed="leftTab === tab.key"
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
              <button class="ne-link mono" type="button" @click="openPlanTools('survey')">+ 多源导入</button>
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
          <p class="ne-hint mono">在场景搭建与识别中导入卫星图、航拍正射图、地面测绘或 DXF，并标定可装区和障碍物。</p>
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
          <div v-show="leftTab === 'design'">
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

          </div>
        </div>
      </aside>

        </Transition>
      </header>
      <dialog ref="comparison" class="ne-comparison" aria-labelledby="ne-comparison-title">
        <header class="ne-comparison__head">
          <h2 id="ne-comparison-title">方案管理与对比</h2>
          <div>
            <button class="ne-tool" type="button" aria-label="新增方案" title="新增方案" aria-haspopup="dialog" @click="editScheme()">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            </button>
            <button class="btn btn--ghost btn--sm" type="button" @click="generateSchemes">重新生成 4 套</button>
            <button class="btn btn--ghost btn--sm" type="button" autofocus @click="comparison?.close()">关闭</button>
          </div>
        </header>
        <div v-if="schemes.length" class="ne-comparison__scroll" tabindex="0" aria-label="方案指标表">
          <table>
            <thead>
              <tr>
                <th scope="col">指标</th>
                <th v-for="item in schemes" :key="item.id" scope="col" :class="{ 'is-current': item.id === scheme?.id }">
                  <strong>{{ item.name }}</strong>
                  <span v-if="item.recommended" class="ne-comparison__recommended">推荐</span>
                  <p>{{ item.strategy }}</p>
                  <button class="btn btn--ghost btn--sm" type="button" :disabled="item.id === scheme?.id"
                    @click="selectScheme(item.id)">{{ item.id === scheme?.id ? '当前方案' : '使用此方案' }}</button>
                  <div class="ne-scheme-actions">
                    <button class="btn btn--ghost btn--sm" type="button" :aria-label="'修改方案 ' + item.name" @click="editScheme(item)">修改</button>
                    <button class="btn btn--ghost btn--sm" type="button" :aria-label="'删除方案 ' + item.name" @click="deleteScheme(item)">删除</button>
                  </div>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="[label, format] in comparisonRows" :key="label">
                <th scope="row">{{ label }}</th>
                <td v-for="item in schemes" :key="item.id" :class="{ 'is-current': item.id === scheme?.id }">{{ format(item.metrics) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="ne-comparison__empty">暂无可对比的方案。</p>
      </dialog>
      <dialog ref="schemeEditor" class="ne-comparison ne-scheme-editor" aria-labelledby="ne-scheme-editor-title">
        <header class="ne-comparison__head">
          <h2 id="ne-scheme-editor-title">{{ schemeDraft.id ? '修改方案' : '新增方案' }}</h2>
        </header>
        <form @submit.prevent="saveScheme">
          <label>方案名称 <input v-model="schemeDraft.name" class="input" required maxlength="80" autofocus /></label>
          <label>策略说明 <textarea v-model="schemeDraft.strategy" class="input" rows="3" maxlength="300" /></label>
          <div class="ne-scheme-actions">
            <button class="btn btn--ghost btn--sm" type="button" @click="schemeEditor?.close()">取消</button>
            <button class="btn btn--sm" type="submit" :disabled="!schemeDraft.name.trim()">保存</button>
          </div>
        </form>
      </dialog>
      <SiteDesignDialog :project="project" :legacy-zones="zones" :workspace="planWorkspace" :workspace-request="planRequest"
        :scene="sceneRef" :bounds="planBounds" :plan-shapes="planShapes" :pan-tool="panTool" :imagery-on="imageryOn" :plan="sceneMode === '2d'"
        :editing="sceneMode === '2d' && !buildingDraft && !webglError"
        @published="updatePublished" />

      <BuildingDetailEditor v-if="buildingDraft" class="ne-building-editor" ref="buildingEditor" :draft="buildingDraft"
        :panels="draftPanels" :message="draftMessage" :components-only="componentsOnly" :new-building="newBuilding" @save="saveBuilding" @close="closeBuilding"
        @layout="replace => layoutBuilding(undefined, undefined, replace)" @panel-pick="layoutBuilding" @object-pick="moveRoofObject" />

      <div v-show="sceneMode === '3d' && !webglError" class="ne-scene-ui">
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
        <span v-if="isServiceArea && showConcept" class="ne-legend__hint">建筑与设施</span>
        <span v-if="showConcept" class="ne-legend__hint">点击建筑或组件查看详情</span>
      </div>



      <!-- 选中实体信息 -->
      <div v-if="!buildingDraft && selection && (selection.type === 'building' || selectedEquipment)" class="ne-selected">
        <div class="ne-selected__head">
          <span class="mono">{{ selectionLabels[selection.type] }}</span>
          <button class="ne-selected__close" type="button" @click="editorRef?.clearSelection()">×</button>
        </div>
        <strong class="ne-selected__name">{{ selection.name }}</strong>
        <span class="ne-selected__coord mono">
          {{ selection.lon.toFixed(6) }}, {{ selection.lat.toFixed(6) }}
        </span>
        <dl v-if="selectedEquipment" class="ne-selected__spec">
          <template v-if="selectedEquipment.facility.rooftop">
            <dt>组件编号</dt><dd class="asset-id">{{ selectedEquipment.facility.id }}</dd>
            <dt>所属建筑</dt><dd>{{ detailed.find(b=>b.id===selectedEquipment?.facility.rooftop?.buildingId)?.name }}</dd>
            <dt>所属屋面</dt><dd>{{ selectedRoofFace }}</dd>
            <dt>安装标高</dt><dd>{{ selectedEquipment.facility.rooftop.elevation?.toFixed(2) ?? '—' }} m</dd>
            <dt>安装方位角</dt><dd>{{ ((selectedEquipment.facility.rotationDeg+540)%360).toFixed(1) }}°</dd>
            <dt>布设状态</dt><dd>{{ selectedEquipment.facility.rooftop.needsAdjustment ? '待调整' : '有效' }}</dd>
          </template>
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
          <button v-if="selection.type === 'building'" class="ne-selected__locate" type="button"
            @click="startBuilding(buildings.find(b=>b.id===selection?.id))">深化建筑</button>
          <button v-else-if="selectedEquipment?.facility.rooftop" class="ne-selected__locate" type="button"
            @click="startBuilding(buildings.find(b=>b.id===selectedEquipment?.facility.rooftop?.buildingId), true)">光伏组件</button>
          <span v-else class="ne-selected__hint">Esc 取消</span>
        </div>
      </div>

      <!-- 底栏 -->
      <footer class="ne-foot">
        <div class="ne-foot__coords mono">{{ coordLabel }}</div>
        <div v-if="published?.features.length" class="ne-foot__sun mono">已发布要素 {{ published.features.length }}</div>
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
      </div>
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
.ne__canvas.is-panning { cursor: grab; }
.ne__canvas.is-panning:active { cursor: grabbing; }
.ne-scene-ui { display: contents; }
.ne-view-mode [aria-pressed='true'] { color: #ffc878; border-color: #a97935; }

/* —— 顶部 —— */
.ne-head {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 20;
  padding: 8px 12px;
  background: linear-gradient(180deg, rgba(6, 10, 14, 0.94), rgba(6, 10, 14, 0));
  pointer-events: none;
}
.ne-head__row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
}
.ne .ne-building-editor { left: 60px; right: auto; width: min(350px, calc(100% - 72px)); }
.ne-head__row > *, .ne-rail, .ne-left { pointer-events: auto; }
.ne-site-select {
  width: 100%;
  padding: 5px 6px;
  font-size: 10.5px;
}
.ne-head__kpis {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.ne-kpi {
  display: flex;
  align-items: baseline;
  gap: 5px;
  padding: 5px 8px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(8, 12, 16, 0.6);
  backdrop-filter: blur(8px);
}
.ne-kpi__value {
  display: block;
  font-size: 14px;
  color: var(--text);
  line-height: 1.1;
}
.ne-kpi__label {
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  color: var(--muted-2);
}
.ne-view-controls {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
}
.ne-view-tools, .ne-view-mode {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 4px;
  background: #101820e8;
  border-radius: 3px;
}
.ne-heading-compass { position: absolute; top: calc(100% + 8px); right: 12px; }
.ne-tool:disabled { opacity: .42; cursor: default; }
.ne-yield {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid var(--line);
  border-radius: 3px;
  background: rgba(8, 12, 16, 0.84);
  font-size: 12px;
  white-space: nowrap;
}
.ne-yield strong { color: var(--accent); font-size: 15px; }


/* —— 侧栏公共 —— */
.ne-left {
  position: absolute;
  top: 100%;
  max-height: max(180px, calc(100dvh - 250px));
  width: min(316px, calc(100% - 32px));
  z-index: 15;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: 3px;
  background: #101820;
  box-shadow: 10px 12px 36px #0007;
}
.ne-left {
  left: 60px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.ne-drawer-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
}
.ne-drawer-enter-active, .ne-drawer-leave-active { transition: transform 180ms ease; }
.ne-drawer-enter-from, .ne-drawer-leave-to { transform: translateX(-100%); }
@media (prefers-reduced-motion: reduce) {
  .ne-drawer-enter-active, .ne-drawer-leave-active { transition: none; }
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
  display: block;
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
.ne-scheme-controls { display: flex; align-items: center; gap: 6px; }
.ne-scheme-controls .ne-tool, .ne-comparison__head .ne-tool {
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  vertical-align: middle;
}
.ne-scheme-controls .ne-tool {
  color: #edf5fa;
  background: #101820;
  border-color: var(--line);
}
.ne-scheme-controls .ne-tool:hover:not(:disabled) {
  border-color: var(--accent);
}
.ne-scheme-controls .ne-tool svg, .ne-comparison__head .ne-tool svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.ne-scheme-select { width: clamp(100px, 11vw, 170px); height: 30px; padding: 2px 6px; }
.ne-comparison {
  width: min(1000px, calc(100% - 24px));
  max-height: 88dvh;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: #101820;
  color: var(--text);
}
.ne-comparison::backdrop { background: #05090dc4; }
.ne-comparison__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 16px;
}
.ne-comparison__head h2 { margin: 0; font-size: 18px; }
.ne-comparison__head .btn + .btn { margin-left: 6px; }
.ne-comparison__scroll { overflow: auto; max-height: 72dvh; }
.ne-comparison table { width: 100%; border-collapse: collapse; font-size: 12px; }
.ne-comparison th, .ne-comparison td {
  min-width: 105px;
  padding: 8px 12px;
  border: 1px solid var(--line);
  text-align: left;
  vertical-align: top;
}
.ne-comparison thead th { background: #16222d; }
.ne-comparison thead th p { min-height: 2.8em; margin: 6px 0; color: var(--muted); font-weight: normal; }
.ne-comparison th.is-current, .ne-comparison td.is-current { background: #2a251c; }
.ne-comparison__recommended { margin-left: 5px; color: var(--accent); font-size: 10px; }
.ne-comparison__empty { padding: 0 16px 12px; }
.ne-scheme-actions { display: flex; gap: 6px; margin-top: 8px; }
.ne-scheme-editor { width: min(420px, calc(100% - 24px)); }
.ne-scheme-editor form { display: grid; gap: 12px; padding: 0 16px 16px; }
.ne-scheme-editor label { display: grid; gap: 5px; }
.ne-scheme-editor textarea { height: auto; resize: vertical; }
.ne-scheme-editor .ne-scheme-actions { justify-content: flex-end; }

/* —— 工具条 —— */
.ne-rail {
  position: absolute;
  top: 100%;
  left: 12px;
  padding: 4px;
  border: 1px solid #364554;
  border-radius: 5px;
  background: #101820;
}
.ne-rail__group { display: grid; gap: 2px; }
.ne-rail__group > .ne-tool,
.ne-view-tools > .ne-tool, .ne-view-tools__details > summary {
  display: grid;
  place-items: center;
  box-sizing: border-box;
  width: 30px;
  height: 27px;
  padding: 0;
  color: #edf5fa;
}
.ne-rail svg, .ne-view-tools svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linejoin: round; stroke-linecap: round; }
.ne-rail__group > .ne-tool[aria-expanded='true'], .ne-rail__group > .ne-tool[aria-pressed='true'] { color: var(--accent); background: #2c2720; }
.ne-view-tools__details { position: relative; }
.ne-view-tools__details > summary::-webkit-details-marker { display: none; }
.ne-view-tools__popover {
  position: absolute;
  z-index: 2;
  padding: 6px;
  border: 1px solid #364554;
  border-radius: 4px;
  background: #101820;
}
.ne-view-tools__popover { right: 0; top: calc(100% + 6px); }
.ne-view-tools__popover--environment {
  width: min(300px, calc(100vw - 80px));
  max-height: min(70dvh, 420px);
  overflow-y: auto;
  padding: 8px 12px;
}
.ne-view-tools__popover--environment > .ne-section { padding: 0; border: 0; }
.ne-view-tools > .ne-tool[aria-pressed='true'], .ne-view-tools__details[open] > summary {
  color: var(--accent);
  background: #2c2720;
}
.ne-toolbar__group--layers { display: grid; grid-template-columns: repeat(2, max-content); }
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
.asset-id { overflow-wrap:anywhere; }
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

@media (max-width: 1180px) {
  .ne-left__tab {
    padding: 7px 2px 8px;
    font-size: 10.5px;
  }
  .ne-left__tab-meta { display: none; }
}
@media (max-width: 960px) {
  .ne-left { width: min(300px, 84vw); }
}
@media (max-width: 680px) {
  .ne-head__kpis { order: 1; flex-basis: 100%; }
}
</style>
