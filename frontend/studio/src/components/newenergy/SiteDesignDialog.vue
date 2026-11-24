<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { TerrainScene } from '@/scene/TerrainScene'
import { SiteDesignLayer } from '@/scene/SiteDesignLayer'
import type { EnergyZone, Extent, Project } from '@/types'
import { authHeaders } from '@/lib/api'
import { centralMeridian, crsById } from '@/lib/crs'
import { cadLayers, definedCadLayer, placeCadObject, type CadLayerObject } from '@/lib/newenergy/cadLayers'
import { yangchenghuRoofCandidates } from '@/lib/newenergy/yangchenghuRoofs'
import { SERVICE_AREA_CENTER, SERVICE_AREA_ID, SERVICE_AREA_SIZE_KM } from '@/lib/newenergy/serviceArea'
import { area, defaultInverter, defaultModule, discontinuousRoofs, fits,
  planeFromPoints, splitRoof, validRing, type Circuit, type Panel, type Point, type Point3, type RoofFace } from '@/lib/newenergy/siteDesign'
import { affine, cadRings, perspective, registerControls, similarity, type CadEntity, type Control } from '@/lib/newenergy/siteRegistration'
import { categories, featureCollection, importSurvey, mapGeometry, type Category, type Geometry, type SiteFeature, type SiteSource } from '@/lib/newenergy/siteFeatures'

const props = defineProps<{ project: Project; legacyZones: EnergyZone[]; workspace: 'survey' | 'aerial' | 'cad'; workspaceRequest: number; editing: boolean; panTool?: boolean; plan: boolean; imageryOn: boolean; scene: TerrainScene | null; bounds?: Extent; planShapes?: { id: string; name: string; kind: string; ring: Point[] }[] }>()
const emit = defineEmits<{ published: [Design['publishedFeatures']] }>()
type Source = { name: string; data: string; controls: Control[]; kind: 'dxf' | 'photo'; scale?: number; epsg?: number; affine?: boolean }
const roofObjects = computed(() => props.planShapes?.filter(shape => shape.kind.startsWith('roof-')))
const baseShapes = computed(() => props.planShapes?.filter(shape => !shape.kind.startsWith('roof-')))

const projectKey = props.project.serviceProjectId || props.project.id
const isServiceArea = props.project.id === SERVICE_AREA_ID
const initialSpan = isServiceArea ? SERVICE_AREA_SIZE_KM * 1000 : 300
const maxSpan = isServiceArea ? initialSpan : 3000
type ChargingKind = 'pile' | 'stack'
type Carport = {
  id: string; ring: Point[]; bays: Point[][]; chargers: { point: Point; kind: ChargingKind }[];
  canopy: Point[]; panels: Panel[]; azimuth: number
}
const initial = () => ({ center: [...props.project.center] as Point, span: initialSpan, projectId: projectKey, name: '默认方案', roofs: [] as RoofFace[],
  panels: [] as Panel[], circuits: [] as Circuit[], sources: [] as Source[], module: { ...defaultModule },
  inverter: { ...defaultInverter }, low: -15, high: 70, inverterCount: 1, ratioMin: 0.8, ratioMax: 1.4,
  carports: [] as Carport[], siteSources: [] as SiteSource[], features: [] as SiteFeature[],
  publishedFeatures: null as ReturnType<typeof featureCollection> | null,
  layout: { azimuth: 180, tilt: 0, gap: 0.04, rowGap: 0.2, setback: 0.4, landscape: false } })
type Design = ReturnType<typeof initial>
const design = ref(initial())
const sheet = ref<SVGSVGElement>()
const selected = ref('')
const splitting = ref(false)
const splitVertex = ref<number>()
const draft = ref<Point[]>([])
const mode = ref<'roof' | 'hole' | 'measure' | 'select' | 'locate' | 'bounds' | 'feature'>('roof')
const featureCategory = ref<Category>('building')
const selectedFeature = ref('')
const feature = computed(() => design.value.features.find(({ id }) => id === selectedFeature.value))
const featureRing = computed(() => feature.value?.geometry.type === 'Polygon' ? feature.value.geometry.coordinates[0] : undefined)
let featureVertex: number | undefined
const featureSource = ref('')
const imageKind = ref<'satellite' | 'aerial'>('aerial')
const rasterKind = ref<'dem' | 'dom'>('dom')
const rasterEpsg = ref<number | ''>('')
const projectCrs = computed(() => crsById(props.project.crs))
const mapSources = computed(() => design.value.siteSources.filter(source => source.kind === 'aerial' && source.bounds))
const tolerance = ref(1)
const quality = ref<number[]>([])
const sourcePanel = ref(false)
const settingsOpen = ref(false)
const settingsToggle = ref<HTMLButtonElement>()
function closeSettings() {
  settingsOpen.value = false
  settingsToggle.value?.focus()
}
const cadMapping = ref<Record<string, Category | 'ignore' | ''>>({})
const surveyFile = ref<{ name: string; text: string }>()
const surveyEpsg = ref<number | ''>('')
const surveyElevationUnit = ref(1)
const surveyDatum = ref('')
const surveyControls = ref('')
let photoRender = 0
const raster = computed(() => design.value.siteSources.find(({ id }) => id === featureSource.value))
const rasterRect = computed(() => {
  const bounds = raster.value?.bounds
  if (!bounds) return
  const [west, south, east, north] = bounds
  const [x, y] = fromLonLat([west, north])
  const [right, bottom] = fromLonLat([east, south])
  return { x, y: -y, width: right - x, height: y - bottom }
})
const photoOverlay = ref('')
const imageryStatus = '项目场景底图'
const status = ref('')
const error = ref('')
const revision = ref(0)
const busy = ref(false)
const loaded = ref(false)
const site = ref({ center: [...props.project.center] as Point, span: initialSpan })
const detailView = ref<{ center: Point; span: number }>()
watch(() => props.editing, editing => {
  if (!editing) settingsOpen.value = false
})
watch(() => props.workspaceRequest, () => {
  const workspace = props.workspace
  resetDrawing()
  sourcePanel.value = true
  if (workspace !== 'survey') featureSource.value = workspace === 'aerial' ? mapSources.value.at(-1)?.id ?? '' : ''
  if (workspace === 'survey' && raster.value?.rasterKind === 'dem') featureSource.value = ''
  settingsOpen.value = true
})

function resetDrawing() {
  mode.value = 'select'
  draft.value = []
  photoControl.value = undefined
  splitting.value = false
  splitVertex.value = undefined
}


const cad = ref<CadEntity[]>([])
const cadEpsg = ref<number | ''>('')
const appliedEpsg = ref<number>()
const cadOverlay = ref<Point[][]>([])
const cadPosition = ref<'origin' | 'shared' | 'control'>('origin')
const cadPlacement = ref<{ objects: CadLayerObject[]; controls: Control[]; epsg?: number; residuals: number[] }>()
const cadInventory = computed(() => {
  const counts = new Map<string, number>()
  const ignored = new Set<string>()
  for (const { layer } of cad.value) {
    const code = definedCadLayer(layer)
    if (code) counts.set(code, (counts.get(code) ?? 0) + 1)
    else ignored.add(layer)
  }
  return { counts, ignored: [...ignored].sort() }
})
const importedCadObjects = computed(() => design.value.siteSources.flatMap(source => source.cadObjects ?? []))
const layer = ref('')
const layerRole = ref<'roof' | 'hole'>('roof')
const units = ref(1)
const zOffset = ref<number | '' | null>(null)
const importKind = ref<'dxf' | 'photo' | ''>('')
const showCadImport = computed(() => props.workspace === 'survey' || props.workspace === 'cad')
const visibleSources = computed(() => design.value.siteSources.filter(source =>
  source.rasterKind !== 'dem' && (props.workspace === 'survey' || source.kind === props.workspace)))
const workspaceTitle = computed(() => ({
  survey: '多源导入与识别',
  aerial: '实景地图',
  cad: 'CAD图纸导入',
})[props.workspace])
const pending = ref<{ name: string; data: string; sourceId?: string }>()
watch(() => props.workspace, (workspace, previous) => {
  if (workspace !== 'cad' && previous !== 'cad') return
  if (importKind.value === 'dxf') {
    pending.value = undefined
    importKind.value = ''
    cad.value = []
    cadOverlay.value = []
  }
})
const controlText = ref('')
const photoControl = ref<Point>()
const active = computed(() => design.value.roofs.find((roof) => roof.id === selected.value))
const layers = computed(() => [...new Set(cad.value.map(({ layer }) => layer))].sort())
const measurementLabels = computed(() => {
  if (mode.value !== 'measure') return []
  return draft.value.slice(1).map(([x, y], index) => {
    const [startX, startY] = draft.value[index]
    return {
      x: (startX + x) / 2,
      y: -(startY + y) / 2,
      distance: Math.hypot(x - startX, y - startY),
    }
  })
})
const sheetSize = computed(() => Math.max(20, Math.min(maxSpan, Number(design.value.span) || 300)))
const view = computed(() => {
  const bounds = props.bounds
  if (!bounds) return { x: -sheetSize.value / 2, y: -sheetSize.value / 2, width: sheetSize.value, height: sheetSize.value }
  const [west, north] = fromLonLat([bounds.west, bounds.north])
  const [east, south] = fromLonLat([bounds.east, bounds.south])
  return { x: west, y: -north, width: east - west, height: north - south }
})
const viewport = computed(() => [view.value.x, view.value.y, view.value.width, view.value.height].join(' '))
const markerSize = computed(() => view.value.height / 225)
const currentView = () => {
  const { x, y, width, height } = view.value
  return { center: [x + width / 2, -y - height / 2] as Point, span: height }
}
function focusView({ center, span }: { center: Point; span: number }) {
  const scene = props.scene
  if (!scene) return
  const [lon, lat] = toLonLat(center)
  const top = toLonLat([center[0], center[1] + span / 2])
  const bottom = toLonLat([center[0], center[1] - span / 2])
  const distance = Math.abs(scene.lonLatToLocal(...top).z - scene.lonLatToLocal(...bottom).z)
  scene.focusLonLat(lon, lat, distance, false)
}
function resetView() {
  detailView.value = undefined
  props.scene?.fitPlanView()
}
watch(detailView, value => { if (value && props.editing) focusView(value) })
const roofConflicts = computed(() => discontinuousRoofs(design.value.roofs))
const designId = ref(projectKey)
const designList = ref<Array<{ id: string; name: string; projectId: string; revision: number }>>([])
const endpoint = computed(() => `/api/v1/solar-designs/${encodeURIComponent(designId.value)}`)
let disposed = false
let model: SiteDesignLayer | undefined

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(path, { ...init, headers: { ...authHeaders(), ...init.headers } })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw Object.assign(new Error(data?.error?.message ?? `设计服务 HTTP ${res.status}`), { status: res.status })
  return data
}

async function load(missingIsDraft = true) {
  busy.value = true
  error.value = ''
  try {
    const response = await api(endpoint.value)
    if (!response?.design || !Array.isArray(response.design.roofs) || !Number.isInteger(response.revision)) throw new Error('设计数据格式无效')
    design.value = { ...initial(), ...response.design }
    emit('published', design.value.publishedFeatures)
    if (isServiceArea && design.value.span === 2100 && design.value.center.every((value, i) => value === SERVICE_AREA_CENTER[i])) {
      design.value.span = initialSpan
    }
    featureSource.value = visibleSources.value.at(-1)?.id ?? ''
    selectedFeature.value = ''
    detailView.value = undefined
    site.value = { center: [...design.value.center], span: design.value.span }
    revision.value = response.revision
    selected.value = design.value.roofs[0]?.id ?? ''
    loaded.value = true
    status.value = `已载入版本 ${revision.value}`
    await showSavedPhoto()
  } catch (cause) {
    if (missingIsDraft && (cause as { status?: number }).status === 404) { loaded.value = true; emit('published', null) }
    else error.value = String(cause)
  } finally { busy.value = false }
}

async function save(payload: Design = design.value) {
  if (!loaded.value || busy.value) return false
  busy.value = true
  error.value = ''
  try {
    const saved = await api(endpoint.value, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: revision.value, design: payload }) })
    revision.value = saved.revision
    status.value = `已保存版本 ${saved.revision}`
    await listDesigns()
    return true
  } catch (cause) { error.value = String(cause); return false }
  finally { busy.value = false }
}

async function listDesigns() {
  try {
    const result = await api('/api/v1/solar-designs')
    designList.value = result.designs
  } catch { /* Reading and saving a known design can still work. */ }
}

function newCopy() {
  designId.value = `solar-${crypto.randomUUID()}`
  revision.value = 0
  design.value.projectId = projectKey
  design.value.name = `${design.value.name} 副本`
  design.value.publishedFeatures = null
  emit('published', null)
  status.value = '正在编辑新副本，保存后可跨设备打开'
}

async function openDesign(event: Event) {
  const input = event.target as HTMLSelectElement
  if (!input.value) return
  const previous = { id: designId.value, revision: revision.value, loaded: loaded.value }
  designId.value = input.value
  revision.value = 0
  loaded.value = false
  await load(false)
  if (!loaded.value) {
    designId.value = previous.id
    revision.value = previous.revision
    loaded.value = previous.loaded
    input.value = previous.id
    return
  }
  if (!disposed && loaded.value) void map()
}

function importLegacy() {
  const [lon, lat] = design.value.center
  for (const zone of props.legacyZones.filter(({ kind }) => kind === 'roof')) {
    if (design.value.roofs.some((roof) => (roof as RoofFace & { sourceId?: string }).sourceId === zone.id)) continue
    const ring = zone.boundary.map(([x, y]): Point => [(x - lon) * 111319.49 * Math.cos(lat * Math.PI / 180), (y - lat) * 111319.49])
    if (validRing(ring)) {
      addRoof(ring, 'satellite', null, zone.id)
      if (active.value) active.value.name = zone.name
    }
  }
  status.value = '已有方案屋面已复制为待定高草稿'
}

async function map() {
  const [lon, lat] = site.value.center
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) >= 180 || Math.abs(lat) >= 85) {
    error.value = '请输入有效的经纬度'; return
  }
  if (!Number.isFinite(site.value.span) || site.value.span < 20 || site.value.span > maxSpan) {
    error.value = `设计范围应为 20 至 ${maxSpan} m`; return
  }
  error.value = ''
  if (hasSpatialData() && (lon !== design.value.center[0] || lat !== design.value.center[1])) {
    error.value = '已有屋面或配准底图；保留当前原点'; return
  }
  design.value.center = [lon, lat]
  design.value.span = site.value.span
  if (props.editing) focusView({ center: [0, 0], span: sheetSize.value })
  await showSavedPhoto()
}
const hasSpatialData = () => design.value.carports.length || design.value.roofs.length || design.value.sources.length || design.value.siteSources.length || design.value.features.length

function svgPoint(event: MouseEvent): Point | null {
  const matrix = sheet.value?.getScreenCTM()?.inverse()
  if (!matrix) return null
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix)
  const snap = (value: number) => event.altKey ? value : Math.round(value * 10) / 10
  return [snap(point.x), snap(-point.y)]
}

const drawingTools = [
  ['roof', '标定可装屋面', 'M3 11 12 4l9 7v9H3z'],
  ['hole', '标定障碍物／遮挡区', 'M4 4h16v16H4z M5 19 19 5'],
  ['measure', '测距', 'm3 15 12-12 6 6L9 21z M9 9l2 2m1-5 2 2m-8 4 2 2'],
  ['select', '选择 / 编辑', 'm5 3 14 9-7 1-3 7z'],
  ['locate', '图上定位', 'M12 21S6 15 6 10a6 6 0 1 1 12 0c0 5-6 11-6 11z M12 10h.01'],
  ['bounds', '框选范围', 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5'],
] as const
const toolIcons = {
  done: 'm4 12 5 5L20 6',
  undo: 'm9 5-5 5 5 5 M4 10h10a5 5 0 0 1 0 10',
  reset: drawingTools[5][2],
  feature: 'M4 5h6l10 7-5 7H4z',
  satellite: 'M4 16 16 4l4 4L8 20z M3 4l5 5m7 7 5 5 M17 5l2-2',
  replace: 'M4 8h16m-4-4 4 4-4 4 M20 16H4m4-4-4 4 4 4',
  fit: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5 M9 9h6v6H9z',
}
const isPanGesture = (event: PointerEvent) => event.button === 1 || (event.button === 2 && props.panTool) ||
  (event.button === 0 && (props.panTool || event.shiftKey))

function capturePan(event: PointerEvent) {
  if (!isPanGesture(event)) return
  event.stopPropagation()
  startDrawing(event)
}

let panStart: { client: Point; center: Point; span: number; scale: Point } | undefined
function startDrawing(event: PointerEvent) {
  if (isPanGesture(event)) {
    const matrix = sheet.value?.getScreenCTM()
    if (!matrix) return
    event.preventDefault()
    panStart = { client: [event.clientX, event.clientY], ...currentView(), scale: [matrix.a, matrix.d] }
    sheet.value?.setPointerCapture(event.pointerId)
    return
  }
  pick(event)
}

function moveDrawing(event: PointerEvent) {
  if (!panStart) { moveVertex(event); return }
  const { client, center, span, scale } = panStart
  focusView({ center: [center[0] - (event.clientX - client[0]) / scale[0],
    center[1] + (event.clientY - client[1]) / scale[1]], span })
}

function endDrawing(event: PointerEvent) {
  if (panStart) panStart = undefined
  else endVertex(event)
}

function zoomDrawing(event: WheelEvent) {
  const { center, span } = currentView()
  const nextSpan = Math.max(5, Math.min(maxSpan * 2, span * Math.exp(Math.sign(event.deltaY) * 0.18)))
  const point = svgPoint(event)
  const ratio = nextSpan / span
  focusView({ center: point ? [point[0] + (center[0] - point[0]) * ratio,
    point[1] + (center[1] - point[1]) * ratio] : center, span: nextSpan })
}

function pick(event: PointerEvent) {
  if (event.button !== 0 || event.shiftKey) return
  if (photoControl.value) {
    const target = svgPoint(event)
    if (!target) return
    controlText.value = [controlText.value.trim(), [...photoControl.value, ...target].join(', ')].filter(Boolean).join('\n')
    photoControl.value = undefined
    return
  }
  if (mode.value === 'locate') {
    if (hasSpatialData()) { error.value = '已有屋面或配准底图；保留当前原点'; return }
    const point = svgPoint(event)
    if (!point) return
    site.value.center = toLonLat(point)
    mode.value = 'select'
    void map()
    return
  }
  if (mode.value === 'bounds') {
    if (hasSpatialData()) { error.value = '请在绘制或导入前框选站址'; return }
    const point = svgPoint(event)
    if (!point) return
    if (!draft.value.length) { draft.value = [point]; return }
    const [a] = draft.value
    site.value.center = toLonLat([(a[0] + point[0]) / 2, (a[1] + point[1]) / 2])
    site.value.span = Math.ceil(Math.max(20, Math.abs(a[0] - point[0]), Math.abs(a[1] - point[1])))
    draft.value = []
    mode.value = 'select'
    detailView.value = undefined
    void map()
    return
  }
  if (mode.value === 'select') return
  const point = svgPoint(event)
  if (point) draft.value.push(point)
}

function pickPhotoControl(event: MouseEvent) {
  const image = event.currentTarget as HTMLImageElement
  const rect = image.getBoundingClientRect()
  if (!rect.width || !rect.height || !image.naturalWidth) return
  photoControl.value = [Math.round((event.clientX - rect.left) * image.naturalWidth / rect.width),
    Math.round((event.clientY - rect.top) * image.naturalHeight / rect.height)]
}

function toLonLat([east, north]: Point): Point {
  const [lon, lat] = design.value.center
  return [lon + east / (111319.49 * Math.cos(lat * Math.PI / 180)), lat + north / 111319.49]
}

function fitRoof() {
  if (!active.value) return
  const xs = active.value.ring.map(([x]) => x), ys = active.value.ring.map(([, y]) => y)
  const [west, east, south, north] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  detailView.value = { center: [(west + east) / 2, (south + north) / 2], span: Math.max(5, (east - west) * 1.22, (north - south) * 1.22) }
}



let vertex: { index: number; roofId: string; original: Point } | undefined
function startVertex(event: PointerEvent, index: number) {
  if (event.button !== 0 || event.shiftKey) { startDrawing(event); return }
  if (!active.value) return
  if (splitting.value) {
    if (splitVertex.value === undefined) { splitVertex.value = index; return }
    try {
      const roof = active.value
      const faces = splitRoof(roof, splitVertex.value, index)
      design.value.roofs.splice(design.value.roofs.findIndex(({ id }) => id === roof.id), 1, ...faces)
      invalidate(roof.id)
      splitting.value = false
      error.value = ''
    } catch (cause) { error.value = String(cause) }
    splitVertex.value = undefined
    return
  }
  vertex = { index, roofId: active.value.id, original: active.value.ring[index] }
  sheet.value?.setPointerCapture(event.pointerId)
}
function moveVertex(event: PointerEvent) {
  if (featureVertex !== undefined && featureRing.value && feature.value) {
    const point = svgPoint(event)
    if (point) {
      featureRing.value[featureVertex] = point
      if (featureVertex === 0) featureRing.value[featureRing.value.length - 1] = point
      feature.value.reviewed = false
    }
    return
  }
  if (!vertex || active.value?.id !== vertex.roofId) return
  const point = svgPoint(event)
  if (point) active.value.ring[vertex.index] = point
}
function endVertex(event: PointerEvent) {
  if (featureVertex !== undefined) {
    featureVertex = undefined
    return
  }
  if (!vertex || active.value?.id !== vertex.roofId) return
  const roof = active.value
  if (event.type === 'pointercancel' || !validRing(roof.ring) ||
    roof.holes.some((hole) => !fits({ ...roof, holes: [] }, hole, 0))) {
    roof.ring[vertex.index] = vertex.original
    error.value = '顶点移动会形成无效轮廓'
  } else {
    if (roof.plane && vertex.index === 0) roof.plane[0] += (roof.ring[0][0] - vertex.original[0]) * roof.plane[1] +
      (roof.ring[0][1] - vertex.original[1]) * roof.plane[2]
    invalidate(roof.id)
  }
  vertex = undefined
}

function startFeatureVertex(event: PointerEvent, index: number) {
  if (event.button !== 0 || event.shiftKey) { startDrawing(event); return }
  featureVertex = index
  sheet.value?.setPointerCapture(event.pointerId)
}

function polygon(points: Point[]) { return points.map(([x, y]) => `${x},${-y}`).join(' ') }
function path(roof: RoofFace) {
  return [roof.ring, ...roof.holes].map((ring) => `M${polygon(ring)}Z`).join(' ')
}
function invalidate(id?: string) {
  design.value.panels = id ? design.value.panels.filter((panel) => panel.roofFaceId !== id) : []
  design.value.circuits = []
}
function addRoof(ring: Point[], source: RoofFace['source'], plane: RoofFace['plane'] = null, sourceId?: string) {
  const id = crypto.randomUUID()
  const roof: RoofFace & { sourceId?: string } = { id, ring, holes: [], source, plane, sourceId,
    name: `屋面 ${design.value.roofs.length + 1}`, ...(plane ? { heightSource: 'drawing' } : {}) }
  design.value.roofs.push(roof)
  selected.value = id
}
function finish() {
  error.value = ''
  if (!validRing(draft.value)) { error.value = '轮廓需要至少三个不共线的点，且不可自交'; return }
  if (mode.value === 'hole') {
    if (!active.value || !fits(active.value, draft.value, 0)) { error.value = '禁布区必须完整落在所选屋面内'; return }
    active.value.holes.push(draft.value)
    invalidate(active.value.id)
  } else addRoof(draft.value, photoOverlay.value ? 'photo' : 'satellite')
  draft.value = []
  mode.value = 'select'
}

function commitPlane(event: SubmitEvent) {
  if (!active.value) return
  const data = new FormData(event.target as HTMLFormElement)
  const values = ['height', 'slope', 'azimuth'].map((name) => Number(data.get(name)))
  const [height, slope, azimuth] = values
  const r = azimuth * Math.PI / 180, rise = Math.tan(slope * Math.PI / 180)
  active.value.plane = [height, -Math.sin(r) * rise, -Math.cos(r) * rise]
  active.value.heightSource = 'manual'
  invalidate(active.value.id)
}

async function readSource(event: Event, kind: 'dxf' | 'photo') {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  input.value = ''
  const strictCad = kind === 'dxf' && props.workspace === 'cad'
  if (strictCad) {
    pending.value = undefined
    cad.value = []
  }
  busy.value = true
  error.value = ''
  try {
    if (file.size > 8 * 1024 * 1024) throw new Error('每个源文件须小于 8 MB')
    if (kind === 'photo' && !/\.(jpe?g|png)$/i.test(file.name)) throw new Error('拍摄图仅支持 JPG 和 PNG')
    if (kind === 'dxf' && !/\.dxf$/i.test(file.name)) throw new Error('请先将图纸另存为 DXF')
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file)
    })
    if (kind === 'dxf') {
      const endpoint = strictCad ? '/api/v1/solar-designs/import-dxf?layers=defined' : '/api/v1/solar-designs/import-dxf'
      const parsed = await api(endpoint, { method: 'POST', body: file })
      if (strictCad !== (props.workspace === 'cad')) return
      cad.value = parsed.entities
      layer.value = layers.value[0] ?? ''
      cadMapping.value = Object.fromEntries(layers.value.map((name) => [name,
        (Object.keys(categories) as Category[]).find((key) => key === name.toLowerCase() || categories[key] === name) ?? '']))
      cadEpsg.value = ''
      appliedEpsg.value = undefined
      cadOverlay.value = []
    } else await loadImage(data)
    pending.value = { name: file.name, data }
    importKind.value = kind
    controlText.value = ''
    photoControl.value = undefined
  } catch (cause) { error.value = String(cause) }
  finally { busy.value = false }
}

function controls(text = controlText.value): Control[] {
  if (!text.trim()) return []
  return text.trim().split(/\r?\n/).map((line) => {
    const values = line.trim().split(/[\s,]+/).map(Number)
    if (values.length !== 4 || values.some((n) => !Number.isFinite(n))) throw new Error('每行请填写四个坐标')
    return { source: [values[0], values[1]], target: [values[2], values[3]] }
  })
}

function fromLonLat([lon, lat]: Point): Point {
  const [x, y] = design.value.center
  return [(lon - x) * 111319.49 * Math.cos(y * Math.PI / 180), (lat - y) * 111319.49]
}

function verified(points: Control[], method: 'affine' | 'similarity') {
  quality.value = []
  const registration = registerControls(points, method)
  quality.value = registration.residuals
  if (!Number.isFinite(tolerance.value) || tolerance.value <= 0) throw new Error('请填写大于零的检查点误差限值')
  if (quality.value.some((error) => !Number.isFinite(error) || error > tolerance.value)) {
    throw new Error('检查点误差超限，请复核对应点或坐标')
  }
  return registration
}

function addSource(source: Omit<SiteSource, 'id'>) {
  const id = crypto.randomUUID()
  design.value.siteSources.push({ ...source, id })
  featureSource.value = id
  return id
}

function addFeature(sourceId: string, category: Category | '', geometry: Geometry, sourceKey: string,
  issue?: string, attributes?: Record<string, unknown>) {
  const id = crypto.randomUUID()
  design.value.features.push({ id, sourceId, category, geometry, sourceKey, issue, attributes, reviewed: false })
  selectedFeature.value = id
}

function loadSatelliteRoofs() {
  const pairs = yangchenghuRoofCandidates.map((item) => ({ ...item, local: item.ring.map(fromLonLat) }))
  let source = design.value.siteSources.find(({ id }) => id === 'yangchenghu-roof-visual-review')
  if (!source) {
    source = { id: 'yangchenghu-roof-visual-review', name: '阳澄湖卫星影像判读', kind: 'satellite',
      reference: 'Esri World Imagery · 本地 5 km 高清影像 · 人工判读' }
    design.value.siteSources.push(source)
  }
  featureSource.value = source.id
  const existing = new Set(design.value.features.filter(({ sourceId }) => sourceId === source.id).map(({ sourceKey }) => sourceKey))
  for (const { id, name, style, evidence, local } of pairs) {
    if (existing.has(id)) continue
    addFeature(source.id, 'building', { type: 'Polygon', coordinates: [[...local, local[0]]] }, id, '卫星判读待复核',
      { name, roofStyle: style, roofEvidence: evidence, geometryBasis: '屋檐或顶盖投影' })
  }
  const outline = pairs.flatMap(({ local }) => local)
  const east = outline.map(([x]) => x), north = outline.map(([, y]) => y)
  const [xmin, xmax, ymin, ymax] = [Math.min(...east), Math.max(...east), Math.min(...north), Math.max(...north)]
  detailView.value = { center: [(xmin + xmax) / 2, (ymin + ymax) / 2], span: Math.max(xmax - xmin, ymax - ymin) * 1.2 }
  sourcePanel.value = true
  mode.value = 'select'
  selectedFeature.value = design.value.features.find(({ sourceId }) => sourceId === source.id)?.id ?? ''
  status.value = `已载入 ${pairs.length} 处屋顶候选 · 人工影像判读，待复核`
}

function checkExtent(geometries: Geometry[]) {
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity
  for (const geometry of geometries) mapGeometry(geometry, ([x, y]) => {
    west = Math.min(west, x); east = Math.max(east, x)
    south = Math.min(south, y); north = Math.max(north, y)
    return [x, y]
  })
  const half = sheetSize.value / 2
  if (![west, east, south, north].every(Number.isFinite) || west > half || east < -half || south > half || north < -half) {
    throw new Error('导入要素与设计范围不相交，请检查坐标系、控制点和站址')
  }
}

function drawFeature() {
  if (!validRing(draft.value)) { error.value = '请绘制有效的闭合轮廓'; return }
  if (!featureSource.value && !props.imageryOn) { error.value = '请先加载卫星底图或选择影像来源'; return }
  if (!featureSource.value) addSource({ name: '项目卫星底图', kind: 'satellite', reference: imageryStatus })
  const source = design.value.siteSources.find(({ id }) => id === featureSource.value)
  if (source?.kind !== 'satellite' && source?.kind !== 'aerial') {
    error.value = '请为手绘要素选择影像来源'; return
  }
  const ring = [...draft.value, draft.value[0]]
  addFeature(source.id, featureCategory.value, { type: 'Polygon', coordinates: [ring] }, 'manual')
  draft.value = []
  error.value = ''
}

function confirmFeature() {
  const item = feature.value
  if (!item?.category) { error.value = '请先为要素选择类别'; return }
  const geometry = item.geometry
  if (geometry.type === 'Polygon' && !geometry.coordinates.every((ring) => validRing(ring.slice(0, -1)))) {
    error.value = '面轮廓无效，请重新绘制'; return
  }
  if (item.issue && geometry.type !== 'Polygon') { error.value = '请在图上重绘闭合轮廓后确认'; return }
  item.reviewed = true
  item.issue = undefined
  error.value = ''
}

function redrawFeature() {
  if (!feature.value || !validRing(draft.value)) { error.value = '请选择要素并绘制有效轮廓'; return }
  feature.value.geometry = { type: 'Polygon', coordinates: [[...draft.value, draft.value[0]]] }
  feature.value.reviewed = false
  draft.value = []
  error.value = ''
}

async function publishFeatures() {
  const draftFeatures = design.value.features.filter(({ reviewed }) => reviewed)
  if (!draftFeatures.length) { error.value = '请至少复核一个要素'; return }
  const version = (design.value.publishedFeatures?.version ?? 0) + 1
  const publishedFeatures = featureCollection(draftFeatures, design.value.siteSources, version, toLonLat)
  if (await save({ ...design.value, publishedFeatures })) {
    design.value.publishedFeatures = publishedFeatures
    emit('published', publishedFeatures)
    status.value = `已发布第 ${version} 版，${publishedFeatures.features.length} 项`
  }
}

function downloadSource(name: string, content: string, mime: string) {
  const href = URL.createObjectURL(new Blob([content], { type: mime }))
  const link = document.createElement('a')
  link.href = href
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(href), 1000)
}

function downloadTemplate() {
  const records = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES']
  Object.keys(categories).forEach((name, index) => {
    records.push('0', 'POLYLINE', '8', name, '66', '1', '70', '1', '10', '0', '20', '0', '30', '0')
    for (const [x, y] of [[0, 0], [8, 0], [8, 4], [0, 4]]) {
      records.push('0', 'VERTEX', '8', name, '10', String(x + index * 12), '20', String(y), '30', '0')
    }
    records.push('0', 'SEQEND', '8', name)
  })
  downloadSource('geoforge-site-template.dxf', [...records, '0', 'ENDSEC', '0', 'EOF', ''].join('\r\n'), 'application/dxf')
}

function downloadDefinedCadTemplate() {
  const records = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', String(cadLayers.length + 1)]
  for (const name of ['0', ...cadLayers.map(({ code }) => code)]) {
    records.push('0', 'LAYER', '2', name, '70', '0', '62', '7', '6', 'CONTINUOUS')
  }
  records.push('0', 'ENDTAB', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', '0', 'ENDSEC', '0', 'EOF', '')
  downloadSource('geoforge-cad-layers.dxf', records.join('\r\n'), 'application/dxf')
}

function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

async function readRaster(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const realMap = props.workspace === 'aerial'
  if (!realMap && !/\.tiff?$/i.test(file.name)) { await readSource(event, 'photo'); return }
  const kind = realMap ? rasterKind.value : undefined
  const override = realMap && rasterEpsg.value !== '' ? rasterEpsg.value : undefined
  input.value = ''
  busy.value = true
  error.value = ''
  try {
    if (file.size > 8 * 1024 * 1024) throw new Error('GeoTIFF 文件必须在 8 MB 以内')
    if (override !== undefined && (!Number.isInteger(override) || override <= 0)) throw new Error('请输入有效的源 EPSG 编号')
    const query = new URLSearchParams()
    if (kind === 'dem') query.set('kind', kind)
    if (override !== undefined) query.set('epsg', String(override))
    const response = await fetch(`/api/v1/solar-designs/import-geotiff?${query}`, { method: 'POST', headers: authHeaders(), body: file })
    if (!response.ok) throw new Error((await response.json()).error?.message ?? 'GeoTIFF 导入失败')
    const bounds = JSON.parse(response.headers.get('X-GeoForge-Bounds') ?? 'null')
    if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite) ||
      bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) throw new Error('GeoTIFF 范围无效')
    const [west, south] = fromLonLat([bounds[0], bounds[1]])
    const [east, north] = fromLonLat([bounds[2], bounds[3]])
    const half = sheetSize.value / 2
    if (west > half || east < -half || south > half || north < -half) throw new Error('GeoTIFF 与项目范围不相交，请检查坐标系和站址')
    const epsg = Number(response.headers.get('X-GeoForge-Source-EPSG')) || undefined
    addSource({ name: file.name, kind: realMap ? 'aerial' : imageKind.value, data: await dataUrl(file),
      rasterKind: kind, preview: kind === 'dem' ? undefined : await dataUrl(await response.blob()), bounds, epsg,
      reference: epsg ? `GeoTIFF EPSG:${epsg} → EPSG:4326` : 'GeoTIFF → EPSG:4326' })
    status.value = kind === 'dem' ? 'DEM 已导入，请核对范围' : realMap ? 'DOM 已叠加，请核对位置' : 'GeoTIFF 已叠加，可绘制并分类要素'
  } catch (cause) { error.value = String(cause) }
  finally { busy.value = false }
}

async function stageSurvey(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    if (file.size > 8 * 1024 * 1024) throw new Error('测绘文件必须在 8 MB 以内')
    surveyFile.value = { name: file.name, text: await file.text() }
    surveyEpsg.value = /\.geojson$/i.test(file.name) ? 4326 : ''
    surveyControls.value = ''
    error.value = ''
  } catch (cause) { error.value = String(cause) }
}

async function applySurvey() {
  if (!surveyFile.value || busy.value) return
  const { name, text } = surveyFile.value
  busy.value = true
  error.value = ''
  try {
    const rows = importSurvey(text, /\.csv$/i.test(name))
    const epsg = surveyEpsg.value || undefined
    const points = controls(surveyControls.value)
    let transform: (p: Point) => Point
    if (epsg) {
      const coordinates: Point[] = []
      rows.forEach(({ geometry }) => mapGeometry(geometry, ([x, y]) => { coordinates.push([x, y]); return [x, y] }))
      const result = epsg === 4326 ? { points: coordinates } : await api('/api/v1/solar-designs/project-points', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ epsg, points: coordinates }),
      })
      if (result.points.some(([x, y]: Point) => Math.abs(x) > 180 || Math.abs(y) >= 85)) throw new Error('测绘经纬度超出范围')
      let cursor = 0
      transform = () => fromLonLat(result.points[cursor++])
    } else transform = verified(points, 'similarity').transform
    const staged = rows.map((row) => ({ ...row, geometry: mapGeometry(row.geometry, transform) }))
    checkExtent(staged.map(({ geometry }) => geometry))
    const id = addSource({ name, kind: 'survey', data: text, epsg, controls: epsg ? undefined : points,
      residuals: epsg ? undefined : [...quality.value], tolerance: epsg ? undefined : tolerance.value,
      verticalDatum: surveyDatum.value || undefined })
    for (const { geometry, attributes, key } of staged) {
      const label = String(attributes.category ?? '')
      const category = (Object.keys(categories) as Category[]).find((kind) => kind === label || categories[kind] === label) ?? ''
      addFeature(id, category, geometry, key, undefined, { ...attributes,
        ...(typeof attributes.elevation === 'number' ? { elevation: attributes.elevation * surveyElevationUnit.value,
          verticalDatum: surveyDatum.value || '未确认' } : {}) })
    }
    surveyFile.value = undefined
    status.value = `已提取 ${staged.length} 项测绘要素，请复核`
  } catch (cause) { error.value = String(cause) }
  finally { busy.value = false }
}

function applyCadFeatures() {
  if (!pending.value) return
  error.value = ''
  try {
    const points = controls()
    const epsg = appliedEpsg.value
    if (cadEpsg.value && cadEpsg.value !== epsg) throw new Error('请先应用 CAD 坐标系')
    const transform = epsg ? cadTransform(points) : verified(points, 'similarity').transform
    const staged = layers.value.filter((name) => cadMapping.value[name] !== 'ignore').flatMap((name) => {
      const entities = cad.value.filter(({ layer }) => layer === name).map((item) => ({
        ...item, points: item.points.map(([x, y, z]): Point3 => [...transform([x, y]), z]),
      }))
      return cadRings(entities, 0.025).map((ring) => ({ name, ring }))
    })
    if (!staged.length) throw new Error('图纸未提取到可复核轮廓')
    checkExtent(staged.map(({ ring }) => ({ type: 'LineString', coordinates: ring.points.map(([x, y]) => [x, y]) })))
    const id = addSource({ name: pending.value.name, data: pending.value.data, kind: 'cad', epsg,
      controls: epsg ? undefined : points, residuals: epsg ? undefined : [...quality.value],
      tolerance: epsg ? undefined : tolerance.value })
    for (const { name, ring } of staged) {
      const path = ring.points.map(([x, y]): Point => [x, y])
      const closed = ring.closed && validRing(path)
      const geometry: Geometry = closed ? { type: 'Polygon', coordinates: [[...path, path[0]]] } :
        { type: 'LineString', coordinates: ring.closed ? [...path, path[0]] : path }
      const mapped = cadMapping.value[name]
      const category = mapped && mapped !== 'ignore' ? mapped : ''
      addFeature(id, category, geometry, `${name}/${ring.ids.join(',')}`,
        closed ? (!category ? '未映射图层' : undefined) : ring.closed ? '无效轮廓' : '未闭合轮廓', { layer: name })
    }
    status.value = `已提取 ${staged.length} 项 CAD 要素，请复核`
  } catch (cause) { error.value = String(cause) }
}
function remember(source: Source) {
  const existing = design.value.sources.findIndex((item) => item.data === source.data)
  if (existing < 0) design.value.sources.push(source)
  else design.value.sources[existing] = source
}

async function applyCadCrs() {
  if (!pending.value) return
  error.value = ''
  busy.value = true
  try {
    const epsg = cadEpsg.value === '' ? undefined : Number(cadEpsg.value)
    if (epsg !== undefined && (!Number.isInteger(epsg) || epsg <= 0)) throw new Error('请输入有效的 EPSG 编号')
    const data = await (await fetch(pending.value.data)).blob()
    const result = await api(`/api/v1/solar-designs/import-dxf${epsg ? `?epsg=${epsg}` : ''}`, { method: 'POST', body: data })
    cad.value = result.entities
    appliedEpsg.value = epsg
    if (!layers.value.includes(layer.value)) layer.value = layers.value[0] ?? ''
    cadOverlay.value = []
    status.value = epsg ? `已转换 EPSG:${epsg}，请预览配准位置` : '已切换为局部图纸坐标'
  } catch (cause) { error.value = String(cause) }
  finally { busy.value = false }
}

function cadTransform(points: Control[]) {
  if (appliedEpsg.value) {
    const [lon, lat] = design.value.center
    return ([x, y]: Point): Point => [(x - lon) * 111319.49 * Math.cos(lat * Math.PI / 180), (y - lat) * 111319.49]
  }
  if (points.length === 1 || points.length > 3) throw new Error('请留空或填写两至三组控制点')
  return points.length ? similarity(points) : ([x, y]: Point): Point => [x * units.value, y * units.value]
}

function previewCad() {
  try {
    const points = controls()
    const transform = cadTransform(points)
    cadOverlay.value = cad.value.filter((item) => item.layer === layer.value).slice(0, 2000)
      .map(({ points: chain }) => chain.map(([x, y]) => transform([x, y])))
  } catch (cause) { error.value = String(cause) }
}

watch(() => [pending.value, cadPosition.value, cadEpsg.value, units.value, zOffset.value,
  controlText.value, tolerance.value, design.value.center[0], design.value.center[1], sheetSize.value], () => {
  cadPlacement.value = undefined
  if (props.workspace === 'cad') quality.value = []
}, { flush: 'sync' })

async function previewDefinedCad() {
  const file = pending.value
  if (!file || importKind.value !== 'dxf' || busy.value) return
  busy.value = true
  error.value = ''
  cadPlacement.value = undefined
  try {
    const scale = units.value
    const offset = zOffset.value === '' ? 0 : zOffset.value ?? 0
    if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(offset)) throw new Error('请检查图纸单位和高程偏移')
    let entities = cad.value
    let points: Control[] = []
    let epsg: number | undefined
    const [east, north] = fromLonLat(props.project.center)
    let transform = ([x, y]: Point): Point => [east + x * scale, north + y * scale]
    if (cadPosition.value === 'shared') {
      epsg = Number(cadEpsg.value)
      if (!Number.isInteger(epsg) || epsg <= 0) throw new Error('请输入有效的源坐标系 EPSG 编号')
      const data = await (await fetch(file.data)).blob()
      const result = await api(`/api/v1/solar-designs/import-dxf?layers=defined&epsg=${epsg}`, { method: 'POST', body: data })
      if (pending.value !== file || props.workspace !== 'cad') return
      entities = result.entities
      transform = fromLonLat
    } else if (cadPosition.value === 'control') {
      points = controls()
      transform = verified(points, 'similarity').transform
    }
    const objects: CadLayerObject[] = []
    const invalid = new Map<string, number>()
    for (const entity of entities) {
      const layer = definedCadLayer(entity.layer)
      if (!layer) continue
      const object = placeCadObject(entity, layer, transform, scale, offset)
      if (object) objects.push(object)
      else invalid.set(layer, (invalid.get(layer) ?? 0) + 1)
    }
    if (invalid.size) throw new Error(`请修正几何类型或高程 · ${[...invalid].map(([name, count]) => `${name} ${count} 项`).join('、')}`)
    if (!objects.length) throw new Error('DXF 中没有符合定义的图层实体')
    checkExtent(objects.map(({ points }) => points.length === 1
      ? { type: 'Point', coordinates: [points[0][0], points[0][1]] } as const
      : { type: 'LineString', coordinates: points.map(([x, y]): Point => [x, y]) }))
    cadPlacement.value = { objects, controls: points, epsg, residuals: points.length ? [...quality.value] : [] }
    status.value = `已预览 ${objects.length} 项，请核对叠加位置后导入`
  } catch (cause) { error.value = String(cause) }
  finally { busy.value = false }
}

function importDefinedCad() {
  const file = pending.value
  const placement = cadPlacement.value
  if (!file || !placement || !loaded.value || busy.value) return
  error.value = ''
  if (design.value.siteSources.some(source => source.cadObjects && source.data === file.data)) {
    error.value = '当前方案已导入此图纸'
    return
  }
  const { objects, epsg, controls, residuals } = placement
  const sourceId = addSource({ ...file, kind: 'cad', epsg, cadObjects: objects, controls, residuals,
    reference: cadPosition.value === 'shared' ? `共享坐标 EPSG:${epsg}` :
      cadPosition.value === 'origin' ? '原点到原点' : '控制点对准' })
  for (const [index, { layer, points, hasZ }] of objects.entries()) {
    if (layer !== 'ROOF') continue
    const ring = points.map(([x, y]): Point => [x, y])
    let plane: RoofFace['plane'] = null
    if (hasZ) {
      for (let i = 2; i < points.length && !plane; i++) plane = planeFromPoints([points[0], points[1], points[i]], ring[0])
      if (plane && points.some(([x, y, z]) => Math.abs(z - plane![0] -
        (x - ring[0][0]) * plane![1] - (y - ring[0][1]) * plane![2]) > 0.03)) plane = null
    }
    addRoof(ring, 'dxf', plane, `${sourceId}/${index}`)
  }
  cadPlacement.value = undefined
  status.value = `已导入 ${objects.length} 项 CAD 图层对象，请保存方案`
}

function importCad() {
  if (!pending.value) return
  error.value = ''
  try {
    const points = controls()
    const transform = cadTransform(points)
    const scale = !appliedEpsg.value && points.length >= 2 ? Math.hypot(...transform([1, 0]).map((value, index) => value - transform([0, 0])[index])) : units.value
    if (points[2] && !appliedEpsg.value) {
      const [x, y] = transform(points[2].source)
      status.value = `校核点残差 ${Math.hypot(x - points[2].target[0], y - points[2].target[1]).toFixed(3)} m`
    } else status.value = 'DXF 图层已处理'
    const hasOffset = typeof zOffset.value === 'number' && Number.isFinite(zOffset.value)
    const entities = cad.value.filter((item) => item.layer === layer.value)
      .map((item) => ({ ...item, points: item.points.map(([x, y, z]): Point3 => [...transform([x, y]), z * units.value + (hasOffset ? Number(zOffset.value) : 0)]) }))
    const rings = cadRings(entities, 0.025)
    let accepted = 0
    for (const candidate of rings) {
      const ring = candidate.points.map(([x, y]): Point => [x, y])
      if (!candidate.closed || ring.length > 1000 || !validRing(ring) ||
        !ring.some(([x, y]) => Math.abs(x) <= sheetSize.value / 2 && Math.abs(y) <= sheetSize.value / 2)) continue
      if (layerRole.value === 'hole') {
        const owner = design.value.roofs.find((roof) => fits(roof, ring, 0))
        if (!owner) continue
        owner.holes.push(ring)
        invalidate(owner.id)
      } else {
        const sourceId = `${pending.value.name}:${layer.value}:${candidate.ids.sort().join(',')}`
        if (design.value.roofs.some((roof) => (roof as RoofFace & { sourceId?: string }).sourceId === sourceId)) continue
        let plane = null
        if (candidate.hasZ && hasOffset) {
          for (let i = 2; i < candidate.points.length && !plane; i++) plane = planeFromPoints([candidate.points[0], candidate.points[1], candidate.points[i]], ring[0])
          if (plane && candidate.points.some(([x, y, z]) => Math.abs(z - plane![0] - (x - ring[0][0]) * plane![1] - (y - ring[0][1]) * plane![2]) > 0.03)) plane = null
        }
        addRoof(ring, 'dxf', plane, sourceId)
      }
      accepted++
    }
    remember({ ...pending.value, controls: appliedEpsg.value ? [] : points, kind: 'dxf', scale, epsg: appliedEpsg.value })
    status.value += ` · 导入 ${accepted} 项，${rings.length - accepted} 项需复核或已存在`
  } catch (cause) { error.value = String(cause) }
}

async function loadImage(src: string) {
  const image = new Image()
  image.src = src
  await image.decode()
  return image
}
async function renderPhoto(source: Source) {
  const request = ++photoRender
  const mapToImage = source.controls.map(({ source, target }) => ({ source: target, target: source }))
  const transform = source.affine ? affine(mapToImage) : mapToImage.length === 4 ? perspective(mapToImage) : similarity(mapToImage)
  const image = await loadImage(source.data)
  if (request !== photoRender || disposed) return
  const pixels = document.createElement('canvas')
  const ratio = Math.min(1, 1600 / Math.max(image.width, image.height))
  pixels.width = Math.max(1, Math.round(image.width * ratio))
  pixels.height = Math.max(1, Math.round(image.height * ratio))
  const sourceContext = pixels.getContext('2d')!
  sourceContext.drawImage(image, 0, 0, pixels.width, pixels.height)
  const original = sourceContext.getImageData(0, 0, pixels.width, pixels.height)
  const canvas = document.createElement('canvas')
  const size = canvas.width = canvas.height = 900
  const ctx = canvas.getContext('2d')!
  const output = ctx.createImageData(size, size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const [u, v] = transform([(x / size - 0.5) * sheetSize.value, (0.5 - y / size) * sheetSize.value])
    const a = Math.round(u * ratio), b = Math.round(v * ratio)
    if (!Number.isFinite(a + b) || a < 0 || b < 0 || a >= pixels.width || b >= pixels.height) continue
    const target = (y * size + x) * 4, from = (b * pixels.width + a) * 4
    output.data.set(original.data.subarray(from, from + 4), target)
  }
  ctx.putImageData(output, 0, 0)
  photoOverlay.value = canvas.toDataURL()
}
async function showSavedPhoto() {
  const current = sourcePanel.value ? raster.value : undefined
  const photo = current?.controls && current.data && !current.bounds && (current.kind === 'aerial' || current.kind === 'satellite')
    ? { name: current.name, data: current.data, kind: 'photo' as const, controls: current.controls.slice(0, 3), affine: true }
    : !current ? design.value.sources.filter(({ kind }) => kind === 'photo').at(-1) : undefined
  if (photo) await renderPhoto(photo)
  else { photoRender++; photoOverlay.value = '' }
}
watch([featureSource, sourcePanel], () => { void showSavedPhoto().catch((cause) => { error.value = String(cause) }) })
async function importPhoto() {
  if (!pending.value) return
  error.value = ''
  try {
    const points = controls()
    if (sourcePanel.value) {
      verified(points, 'affine')
      await renderPhoto({ ...pending.value, kind: 'photo', controls: points.slice(0, 3), affine: true })
      addSource({ ...pending.value, kind: imageKind.value, controls: points, residuals: [...quality.value], tolerance: tolerance.value })
      status.value = '正射图已配准，可绘制并分类要素'
      return
    }
    if (points.length !== 2 && points.length !== 4) throw new Error('俯拍图需要两组对应点，斜拍平面需要四组')
    const source: Source = { ...pending.value, kind: 'photo', controls: points }
    await renderPhoto(source)
    remember(source)
    status.value = '拍摄图已配准，可在图上绘制屋面'
  } catch (cause) { error.value = String(cause) }
}

function refreshModel() {
  model?.setData(design.value, toLonLat, props.project.baseElevation, props.plan, importedCadObjects.value)
}
watch(() => props.scene, scene => {
  model?.dispose()
  model = scene ? new SiteDesignLayer(scene) : undefined
  refreshModel()
}, { immediate: true })
watch(() => [props.plan, design.value.roofs, design.value.panels, design.value.carports,
  design.value.center, design.value.layout.tilt, design.value.features, design.value.publishedFeatures,
  importedCadObjects.value] as const, refreshModel, { deep: true, flush: 'post' })
onMounted(async () => { await Promise.all([load(), listDesigns()]) })
onBeforeUnmount(() => { disposed = true; model?.dispose() })
</script>

<template>
  <section v-show="plan" class="site-design" :class="{ editing, 'is-panning': panTool }" aria-label="平面绘图工具">
    <div v-if="editing" class="site-status"><span>{{ imageryStatus }}</span><span role="status">{{ status }}</span><span v-if="error" role="alert">{{ error }}</span></div>
    <div class="site-body">
      <div class="drawing">
        <Teleport defer to="#ne-drawing-tools">
          <div v-if="editing">
            <div class="drawing-toolbar" role="group" aria-label="二维方案操作">
              <button ref="settingsToggle" class="btn btn--ghost" type="button" aria-label="绘图设置" title="绘图设置"
                :aria-expanded="settingsOpen" aria-controls="ne-plan-settings-panel" @click="settingsOpen = !settingsOpen">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16M8 5v4m8 1v4m-6 1v4" /></svg>
              </button>
              <button class="btn btn--ghost" type="button" aria-label="保存方案" title="保存方案"
                :disabled="busy || !loaded" @click="save()">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3h13l3 3v15H4z M8 3v6h8V3M8 21v-7h8v7" /></svg>
              </button>
            </div>
        <div v-if="workspace !== 'aerial'" class="drawing-toolbar" role="group" aria-label="绘图工具">
          <button v-for="[key, label, icon] in drawingTools" :key="key"
            type="button" class="btn btn--ghost" :aria-pressed="mode === key" @click="mode = key; draft = []" :aria-label="label" :title="label"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="icon" /></svg></button>
          <button v-if="mode === 'roof' || mode === 'hole'" type="button" class="btn btn--primary" @click="finish" aria-label="完成轮廓" title="完成轮廓"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="toolIcons.done" /></svg></button>
          <button type="button" class="btn btn--ghost" :aria-pressed="mode === 'feature'" @click="mode = 'feature'; sourcePanel = true; draft = []" aria-label="绘制要素" title="绘制要素"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="toolIcons.feature" /></svg></button>
          <button v-if="isServiceArea && workspace === 'survey'" type="button" class="btn btn--ghost" @click="loadSatelliteRoofs" aria-label="卫星屋顶判读" title="卫星屋顶判读"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="toolIcons.satellite" /></svg></button>
          <select class="drawing-category" v-if="mode === 'feature'" v-model="featureCategory" aria-label="绘制类别"><option v-for="(label, key) in categories" :key="key" :value="key">{{ label }}</option></select>
          <button v-if="mode === 'feature'" type="button" class="btn btn--primary" @click="drawFeature" aria-label="添加轮廓" title="添加轮廓"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="toolIcons.done" /></svg></button>
          <button v-if="mode === 'feature' && feature" type="button" class="btn btn--ghost" @click="redrawFeature" aria-label="替换所选轮廓" title="替换所选轮廓"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="toolIcons.replace" /></svg></button>
          <button v-if="draft.length" type="button" class="btn btn--ghost" @click="draft.pop()" aria-label="撤销一点" title="撤销一点"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="toolIcons.undo" /></svg></button>
          <button v-if="active" type="button" class="btn btn--ghost" @click="fitRoof" aria-label="适配屋面" title="适配屋面"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="toolIcons.fit" /></svg></button>
          <button v-if="detailView" type="button" class="btn btn--ghost" @click="resetView" aria-label="返回总图" title="返回总图"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="toolIcons.reset" /></svg></button>
        </div>
          </div>
        </Teleport>
        <svg ref="sheet" class="plot" :viewBox="viewport" preserveAspectRatio="none"
          aria-label="光伏设计平面图" tabindex="0"
          @contextmenu="panTool && $event.preventDefault()" @pointerdown.capture="capturePan" @pointerdown="startDrawing" @pointermove="moveDrawing" @pointerup="endDrawing"
          @pointercancel="endDrawing" @wheel.prevent="zoomDrawing">
          <image opacity="0.65" v-if="editing && photoOverlay" :href="photoOverlay" :x="-sheetSize/2" :y="-sheetSize/2" :width="sheetSize" :height="sheetSize" preserveAspectRatio="none" />
          <image opacity="0.65" v-if="editing && sourcePanel && raster?.preview && rasterRect" :href="raster.preview" v-bind="rasterRect" preserveAspectRatio="none" />
          <rect v-if="editing && workspace === 'aerial' && raster?.rasterKind === 'dem' && rasterRect"
            v-bind="rasterRect" class="dem-footprint" />
          <polygon v-for="shape in baseShapes" :key="shape.kind + '/' + shape.id"
            :class="['plan-shape', 'plan-shape--' + shape.kind]" :points="polygon(shape.ring.map(fromLonLat))">
            <title>{{ shape.name }}</title>
          </polygon>
          <polyline v-for="(line, index) in editing && showCadImport ? cadOverlay : []" :key="index" :points="polygon(line)" class="cad-line" />
          <g v-for="(item, index) in workspace === 'cad' && editing && cadPlacement
            ? cadPlacement.objects : importedCadObjects.filter(object => object.layer !== 'ROOF')" :key="'cad-object-' + index"
            :class="['cad-object', 'cad-object--' + item.layer]">
            <title>{{ item.layer }}{{ item.hasZ ? ' · 高程 ' + item.points[0][2].toFixed(3) + ' m' : '' }}</title>
            <circle v-if="item.points.length === 1" :cx="item.points[0][0]" :cy="-item.points[0][1]" :r="markerSize * 0.65" />
            <polygon v-else-if="item.closed" :points="polygon(item.points.map(([x, y]) => [x, y]))" />
            <polyline v-else :points="polygon(item.points.map(([x, y]) => [x, y]))" />
          </g>
          <g v-for="site in design.carports" :key="site.id">
            <polygon :points="polygon(site.ring)" class="carport-site" />
            <polygon v-if="site.canopy.length" :points="polygon(site.canopy)" class="carport-canopy" />
            <polygon v-for="(bay, index) in site.bays" :key="index" :points="polygon(bay)" class="carport-bay" />
            <polygon v-for="panel in site.panels" :key="panel.id" :points="polygon(panel.corners)" class="panel" />
            <circle v-for="({ point, kind }, index) in site.chargers" :key="'charger-' + index"
              :cx="point[0]" :cy="-point[1]" :r="Math.max(markerSize * 0.55, kind === 'stack' ? 0.6 : 0.25)"
              :class="['carport-charger', kind]"><title>{{ kind === 'stack' ? '充电堆' : '充电桩' }} {{ index + 1 }}</title></circle>
          </g>
          <path v-for="roof in design.roofs" :key="roof.id" :d="path(roof)" fill-rule="evenodd"
            :class="['roof', { active: selected === roof.id, unconfirmed: !roof.plane }]" @pointerdown="mode === 'select' && (selected = roof.id)" />
          <polygon v-for="panel in design.panels" :key="panel.id" :points="polygon(panel.corners)"
            class="panel" />
          <g v-for="item in !editing || (sourcePanel) ? design.features : []" :key="item.id"
            :class="['site-feature', item.category, { 'is-selected': selectedFeature === item.id, 'needs-review': !item.reviewed }]"
            @pointerdown="mode === 'select' && (selectedFeature = item.id)">
            <circle v-if="item.geometry.type === 'Point'" :cx="item.geometry.coordinates[0]" :cy="-item.geometry.coordinates[1]" :r="markerSize * 1.5" />
            <polyline v-else-if="item.geometry.type === 'LineString'" :points="polygon(item.geometry.coordinates)" fill="none" />
            <path v-else :d="item.geometry.coordinates.map((ring) => 'M ' + polygon(ring) + ' Z').join(' ')" fill-rule="evenodd" />
          </g>
          <polygon v-for="shape in roofObjects" :key="shape.kind + '/' + shape.id"
            :class="['plan-shape', 'plan-shape--' + shape.kind]" :points="polygon(shape.ring.map(fromLonLat))">
            <title>{{ shape.name }}</title>
          </polygon>
          <polyline v-if="draft.length" :points="polygon(draft)" class="draft" />
          <circle v-for="(point, index) in draft" :key="index" :cx="point[0]" :cy="-point[1]" :r="markerSize * .8" class="draft-point" />
          <text v-for="(label, index) in measurementLabels" :key="index" class="measurement-label"
            :x="label.x" :y="label.y - markerSize * 2" :font-size="markerSize * 4"
            :stroke-width="markerSize">{{ label.distance.toFixed(2) }} m</text>
          <template v-if="mode === 'select' && active">
            <circle v-for="(point, index) in active.ring" :key="index" :cx="point[0]" :cy="-point[1]" :r="markerSize"
              :class="['vertex', { 'split-vertex': splitVertex === index }]" @pointerdown.stop="startVertex($event, index)" />
          </template>
          <template v-if="mode === 'select' && sourcePanel && featureRing">
            <circle v-for="(point, index) in featureRing.slice(0, -1)" :key="index" :cx="point[0]" :cy="-point[1]"
              :r="markerSize" class="vertex" @pointerdown.stop="startFeatureVertex($event, index)" />
          </template>
        </svg>
        <p v-if="editing && mode === 'bounds'">依次点击设计范围的两个对角点。</p>
      </div>
      <Teleport defer to="#ne-plan-settings">
      <aside v-if="editing" v-show="settingsOpen" id="ne-plan-settings-panel" class="design-tools"
        aria-label="绘图设置" @keydown.esc.stop="closeSettings">
        <header class="site-head">
          <div><h2>{{ workspaceTitle }}</h2><p v-if="workspace === 'survey'">{{ design.roofs.length }} 片屋面</p></div>
          <button type="button" class="btn btn--ghost settings-close" @click="closeSettings">收起</button>
          <div class="actions">
            <button type="button" class="btn btn--ghost" :disabled="busy" @click="load()">读取方案</button>
            <button type="button" class="btn btn--ghost" :disabled="busy || !loaded" @click="newCopy">另存副本</button>
            <button type="button" class="btn btn--primary" :disabled="busy || !loaded" @click="save()">保存方案</button>
          </div>
        </header>
        <section v-if="workspace === 'aerial'">
          <h3>GeoTIFF 导入与坐标核对</h3>
          <p>项目坐标系 · {{ projectCrs.name }}</p>
          <p v-if="projectCrs.needsZone && project.zone !== null">
            {{ project.zone }} 带 · 中央子午线 {{ centralMeridian(projectCrs, project.zone) }}°
          </p>
          <label>数据类型<select v-model="rasterKind" aria-label="数据类型" :disabled="busy"><option value="dom">DOM 正射影像</option><option value="dem">DEM 高程数据</option></select></label>
          <label>源坐标系 EPSG<input v-model.number="rasterEpsg" type="number" min="1" step="1" :disabled="busy" placeholder="留空读取文件坐标系" /></label>
          <label>GeoTIFF 文件<input type="file" accept=".tif,.tiff" :disabled="busy" @change="readRaster" /></label>
          <label>预览数据<select v-model="featureSource" aria-label="预览数据"><option value="">项目底图</option>
            <option v-for="source in mapSources" :key="source.id" :value="source.id">{{ source.rasterKind === 'dem' ? 'DEM' : 'DOM' }} · {{ source.name }}</option>
          </select></label>
          <p v-if="raster?.reference">{{ raster.reference }}</p>
          <p v-if="raster?.rasterKind === 'dem'">蓝框显示 DEM 覆盖范围</p>
        </section>
        <template v-else-if="workspace === 'cad'">
          <section>
            <h3>选择图纸</h3>
            <label>CAD 图纸<input type="file" accept=".dxf" :disabled="busy" @change="readSource($event, 'dxf')" /></label>
            <p v-if="pending && importKind === 'dxf'" class="cad-filename">{{ pending.name }}</p>
            <p v-else>支持 DXF，单个文件最大 8 MB。DWG 请另存为 DXF。</p>
            <button type="button" class="btn btn--ghost" @click="downloadDefinedCadTemplate">下载六类图层模板</button>
          </section>
          <section>
            <h3>图层定义</h3>
            <table class="cad-layers">
              <thead><tr><th scope="col">图层名称</th><th scope="col">几何要求</th><th scope="col">检测数量</th></tr></thead>
              <tbody>
                <tr v-for="{ code, label, geometry } in cadLayers" :key="code">
                  <th scope="row">{{ label }}<code>{{ code }}</code></th>
                  <td>{{ geometry }}</td>
                  <td>{{ pending && importKind === 'dxf' ? cadInventory.counts.get(code) ?? 0 : '—' }}</td>
                </tr>
              </tbody>
            </table>
            <p v-if="pending && importKind === 'dxf' && cadInventory.ignored.length" class="cad-filename">
              已跳过未定义图层 · {{ cadInventory.ignored.join('、') }}
            </p>
          </section>
          <section>
            <h3>坐标对准</h3>
            <p>项目坐标系 · {{ projectCrs.name }}<template v-if="projectCrs.needsZone && project.zone !== null"> · {{ project.zone }} 带</template></p>
            <label>定位方式<select v-model="cadPosition" aria-label="定位方式" :disabled="busy">
              <option value="origin">原点到原点</option>
              <option value="shared">按共享坐标</option>
              <option value="control">控制点对准</option>
            </select></label>
            <p v-if="cadPosition === 'origin'">将 CAD 世界坐标原点放到项目中心，X 朝东，Y 朝北。</p>
            <template v-else-if="cadPosition === 'shared'">
              <label>源坐标系 EPSG<input v-model.number="cadEpsg" type="number" min="1" step="1" :disabled="busy" /></label>
              <p>平面坐标按源坐标系定义的单位转换。</p>
            </template>
            <template v-else>
              <label>对应点<textarea v-model="controlText" :disabled="busy" placeholder="CAD X, CAD Y, 设计局部东 m, 设计局部北 m" /></label>
              <p>每行一对。前两对拟合平移、旋转和比例，其余点用于误差检查，至少填写三对。</p>
              <label>检查点误差限值（m）<input v-model.number="tolerance" type="number" min="0.001" step="any" :disabled="busy" /></label>
              <p v-if="quality.length">检查点误差 · {{ quality.map(value => value.toFixed(3)).join(' / ') }} m</p>
            </template>
            <div class="fields">
              <label>{{ cadPosition === 'origin' ? '图纸单位' : '高程单位' }}<select v-model.number="units" :disabled="busy">
                <option :value="1">米</option><option :value="0.001">毫米</option>
                <option :value="0.01">厘米</option><option :value="0.3048">英尺</option>
              </select></label>
              <label>高程偏移（m）<input v-model.number="zOffset" type="number" step="any" placeholder="0" :disabled="busy" /></label>
            </div>
            <div class="actions">
              <button type="button" class="btn btn--ghost" :disabled="busy || !pending || importKind !== 'dxf'" @click="previewDefinedCad">预览对准</button>
              <button type="button" class="btn btn--primary" :disabled="busy || !loaded || !cadPlacement" @click="importDefinedCad">导入定义图层</button>
            </div>
          </section>
        </template>
        <template v-else>
        <section>
          <h3>站址定位</h3>
          <div class="fields">
            <label>工作区中的方案<select :value="designId" :disabled="busy" @change="openDesign">
              <option v-if="!designList.some(({ id }) => id === designId)" :value="designId">当前草稿</option>
              <option v-for="item in designList" :key="item.id" :value="item.id">{{ item.name }} · {{ item.projectId }}</option>
            </select></label>
            <label>当前方案名称<input v-model.trim="design.name" maxlength="100" /></label>
          </div>
          <form class="fields" @submit.prevent="map">
            <label>经度<input v-model.number="site.center[0]" type="number" step="any" required /></label>
            <label>纬度<input v-model.number="site.center[1]" type="number" step="any" required /></label>
            <label>设计范围边长（m）<input v-model.number="site.span" type="number" min="20" :max="maxSpan" required /></label>
            <button type="submit" class="btn btn--ghost">定位并加载</button>
          </form>
        </section>
        <section>
          <h3>导入底图</h3>
          <label v-if="workspace === 'survey'"><input v-model="sourcePanel" type="checkbox" /> 多源要素提取与配准</label>
          <template v-if="sourcePanel">
            <label>显示影像／要素来源<select v-model="featureSource"><option value="">项目卫星底图</option>
              <option v-for="source in visibleSources" :key="source.id" :value="source.id">{{ source.name }}</option></select></label>
            <p v-if="raster?.reference">{{ raster.reference }}</p>
            <p v-if="raster?.residuals">已归档检查误差（m）：{{ raster.residuals.map((value) => value.toFixed(3)).join(' / ') }}</p>
            <label v-if="workspace === 'survey'">待导入影像类型<select v-model="imageKind"><option value="satellite">卫星影像</option><option value="aerial">航拍正射影像</option></select></label>
            <label>正射影像<input type="file" accept=".tif,.tiff,.jpg,.jpeg,.png" :disabled="busy" @change="readRaster" /></label>
            <label v-if="workspace === 'survey'">地面测绘<input type="file" accept=".geojson,.csv" :disabled="busy" @change="stageSurvey" /></label>
            <template v-if="workspace === 'survey' && surveyFile">
              <p>{{ surveyFile.name }}</p>
              <label>测绘 EPSG<input v-model.number="surveyEpsg" type="number" min="1" placeholder="留空使用局部控制点" /></label>
              <label v-if="!surveyEpsg">测绘控制点（前两对拟合，其余独立检查）<textarea v-model="surveyControls" placeholder="源 X, 源 Y, 东 m, 北 m" /></label>
              <label>测点高程单位<select v-model.number="surveyElevationUnit"><option :value="1">米</option><option :value="0.001">毫米</option></select></label>
              <label>测绘高程基准<input v-model.trim="surveyDatum" placeholder="未知时留空" /></label>
              <button class="btn btn--primary" type="button" :disabled="busy" @click="applySurvey">提取测绘要素</button>
            </template>
            <label>检查点误差限值（m）<input v-model.number="tolerance" type="number" min="0.001" step="any" /></label>
            <p v-if="quality.length">独立检查点误差（m）：{{ quality.map((value) => value.toFixed(3)).join(' / ') }}</p>
            <button v-if="showCadImport" class="btn btn--ghost" type="button" @click="downloadTemplate">下载 DXF 图层模板</button>
          </template>
          <label v-if="showCadImport">CAD 图纸<input type="file" accept=".dxf" :disabled="busy" @change="readSource($event, 'dxf')" /></label>
          <label v-if="!sourcePanel">拍摄图<input type="file" accept="image/png,image/jpeg" :disabled="busy" @change="readSource($event, 'photo')" /></label>
          <template v-if="pending && importKind">
            <p>{{ pending.name }}</p>
            <template v-if="importKind === 'photo'">
              <img :src="pending.data" alt="待配准拍摄图" class="photo-source" @click="pickPhotoControl" />
              <p>{{ photoControl ? '在平面图上点击对应位置。' : '可点击照片取点，再到平面图选对应位置。' }}</p>
            </template>
            <template v-else>
              <div class="fields">
                <label>CAD 图层<select v-model="layer"><option v-for="item in layers" :key="item">{{ item }}</option></select></label>
                <label v-if="!sourcePanel">用途<select v-model="layerRole"><option value="roof">屋面轮廓</option><option value="hole">禁布区</option></select></label>
                <label>图纸单位<select v-model.number="units"><option :value="1">米</option><option :value="0.001">毫米</option></select></label>
                <label>高程加值（m，留空待确认）<input v-model.number="zOffset" type="number" step="any" /></label>
                <label>平面坐标系 EPSG<input v-model.number="cadEpsg" type="number" min="1" placeholder="留空使用局部控制点" /></label>
                <button class="btn btn--ghost" type="button" :disabled="busy" @click="applyCadCrs">应用坐标系</button>
              </div>
              <template v-if="sourcePanel">
                <label v-for="name in layers" :key="name">{{ name }}<select v-model="cadMapping[name]"><option value="">待复核</option>
                  <option value="ignore">忽略</option><option v-for="(label, key) in categories" :key="key" :value="key">{{ label }}</option></select></label>
              </template>
            </template>
            <label v-if="importKind === 'photo' || !appliedEpsg">控制点，每行「源 X, 源 Y, 东 m, 北 m」<textarea v-model="controlText" rows="4"
              :placeholder="sourcePanel ? (importKind === 'photo' ? '前三对拟合，其余独立检查' : '前两对拟合，其余独立检查') : (importKind === 'photo' ? '源坐标为像素，输入 2 或 4 对' : '输入 2–3 对，项目局部坐标可留空')" /></label>
            <div class="actions">
              <template v-if="importKind === 'dxf'">
                <button class="btn btn--ghost" type="button" @click="previewCad">预览图层</button>
                <button v-if="sourcePanel" class="btn btn--primary" type="button" @click="applyCadFeatures">提取图层要素</button>
                <button v-else class="btn btn--primary" type="button" @click="importCad">应用图层</button>
              </template>
              <button v-else class="btn btn--primary" type="button" @click="importPhoto">配准照片</button>
              <button class="btn btn--ghost" type="button" @click="pending = undefined; photoControl = undefined; cad = []; cadOverlay = []; importKind = ''">关闭导入</button>
            </div>
          </template>
        </section>
        <section v-if="sourcePanel">
          <h3>复核与发布</h3>
          <label>要素<select v-model="selectedFeature" aria-label="要素"><option value="">请选择</option>
            <option v-for="(item, index) in design.features" :key="item.id" :value="item.id">
              {{ index + 1 }} · {{ item.category ? categories[item.category] : '待分类' }} · {{ item.reviewed ? '已复核' : item.issue || '待复核' }}
            </option></select></label>
          <template v-if="feature">
            <p v-if="feature.attributes?.roofStyle"><strong>{{ feature.attributes.name }} · {{ feature.attributes.roofStyle }}</strong><br />{{ feature.attributes.roofEvidence }}</p>
            <label>类别<select v-model="feature.category" @change="feature.reviewed = false"><option value="">待分类</option>
              <option v-for="(label, key) in categories" :key="key" :value="key">{{ label }}</option></select></label>
            <div class="actions">
              <button class="btn btn--ghost" type="button" @click="confirmFeature">确认要素</button>
              <button class="btn btn--ghost" type="button" @click="design.features = design.features.filter(({ id }) => id !== selectedFeature); selectedFeature = ''">移除草稿要素</button>
            </div>
          </template>
          <div class="actions">
            <button class="btn btn--primary" type="button" :disabled="busy || !loaded" @click="publishFeatures">发布已复核要素</button>
            <button v-if="design.publishedFeatures" class="btn btn--ghost" type="button"
              @click="downloadSource('site-features.geojson', JSON.stringify(design.publishedFeatures, null, 2), 'application/geo+json')">导出第 {{ design.publishedFeatures.version }} 版</button>
          </div>
        </section>
        <section>
          <h3>屋面确认</h3>
          <button v-if="legacyZones.some(({kind}) => kind === 'roof')" type="button" class="btn btn--ghost" @click="importLegacy">复制项目已有屋面</button>
          <p v-for="conflict in roofConflicts" :key="conflict" class="design-error">{{ conflict }}</p>
          <label>屋面<select v-model="selected"><option value="">请选择</option><option v-for="roof in design.roofs" :key="roof.id" :value="roof.id">{{ roof.name }}{{ roof.plane ? '' : ' · 待定高' }}</option></select></label>
          <template v-if="active">
            <label>名称<input v-model.trim="active.name" /></label>
            <p>{{ active.source }} · {{ (area(active.ring) - active.holes.reduce((sum, ring) => sum + area(ring), 0)).toFixed(1) }} m² · {{ active.heightSource === 'drawing' ? '图纸标高' : active.heightSource === 'manual' ? '人工确认' : '待定高' }}</p>
            <form :key="active.id" class="fields" @submit.prevent="commitPlane">
              <label>首顶点标高（m）<input name="height" type="number" step="any" :value="active.plane?.[0]" required /></label>
              <label>坡度（°）<input name="slope" type="number" min="0" max="70" step="any" :value="active.plane ? Math.atan(Math.hypot(active.plane[1], active.plane[2])) * 180 / Math.PI : 0" required /></label>
              <label>下坡方位（°）<input name="azimuth" type="number" min="0" max="360" step="any" :value="active.plane ? (Math.atan2(-active.plane[1], -active.plane[2]) * 180 / Math.PI + 360) % 360 : 180" required /></label>
              <button type="submit" class="btn btn--primary">确认屋面</button>
            </form>
            <button type="button" class="btn btn--ghost" @click="splitting = !splitting; splitVertex = undefined; mode = 'select'">{{ splitting ? '取消屋脊分片' : '沿屋脊拆分' }}</button>
            <p v-if="splitting">在屋面边界依次点击两个屋脊端点，拆分后分别确认坡度与标高。</p>
            <button type="button" class="btn btn--ghost" @click="invalidate(active.id); design.roofs = design.roofs.filter(({id}) => id !== selected); selected = ''">删除屋面</button>
          </template>
        </section>
        </template>
      </aside>
      </Teleport>
    </div>
  </section>
</template>

<style scoped>
.cad-layers { width: 100%; border-collapse: collapse; text-align: left; font-size: 12px; }
.cad-layers th, .cad-layers td { padding: 6px 4px; border-bottom: 1px solid #344b5b; }
.cad-layers th[scope="row"] { font-weight: 500; }
.cad-layers code { display: block; color: #aac2d2; font-size: 10px; }
.cad-layers :is(th, td):last-child { text-align: right; }
.cad-filename { overflow-wrap: anywhere; }
.cad-object { fill: none; stroke: #7dd3fc; }
.cad-object > :is(polyline, polygon, circle) { stroke-width: 1.3px; vector-effect: non-scaling-stroke; }
.cad-object--TERRAIN_POINT { fill: #7dd3fc; }
.cad-object--CONTOUR { opacity: .65; }
.cad-object--SPLIT_LINE { stroke-dasharray: 4 3; }
.cad-object--MODULE, .cad-object--OBSTACLE { fill: #7dd3fc30; }
.dem-footprint { fill: #38bdf826; stroke: #38bdf8; stroke-width: 2; vector-effect: non-scaling-stroke; pointer-events: none; }
.site-feature { fill: #38bdf84d; stroke: #38bdf8; stroke-width: 0.35; }
.site-feature.obstacle { fill: #fb923c59; stroke: #fb923c; }
.site-feature.parking { fill: #34d39955; stroke: #34d399; }
.site-feature.needs-review { stroke-dasharray: 1 0.7; }
.site-feature.is-selected { stroke: #fef08a; stroke-width: 0.65; }
.site-design { position:absolute; inset:0; z-index:16; padding:0; border:0; pointer-events:none; color:#edf5fa; }
.site-head, .actions, .site-status { display:flex; flex-wrap:wrap; align-items:center; gap:.4rem; }
.site-head { padding-bottom:9px; margin-bottom:8px; border-bottom:1px solid #344b5b; }
.site-head h2 { font-size:15px; }
.settings-close { margin-left: auto; }
.site-head > .actions { flex-basis: 100%; }
h2, h3, p { margin:0 0 .4rem; }
.site-head p, .site-status, .drawing p { color:#b7c9d3; font-size:12px; }
.site-status { position:absolute; z-index:2; bottom:14px; left:18px; max-width:60%; padding:6px 9px; background:#111e28; border-radius:4px; }
[role=alert], .design-error { color:#ffb49f; }
.site-body,.drawing { display:contents; }
.plot { position:absolute; z-index:0; inset:0; width:100%; height:100%; touch-action:none; pointer-events:none; }
.editing .plot { cursor:crosshair; pointer-events:auto; }
.drawing-toolbar {
  position: relative;
  display: grid; gap: 2px;
  margin-top: 4px; padding-top: 4px;
  border-top: 1px solid var(--line);
}
.drawing-toolbar .btn { width: 30px; height: 26px; padding: 0; }
.drawing-toolbar .btn svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.drawing-category {
  position: absolute; left: calc(100% + 6px); top: 0; width: max-content; max-width: none;
  padding: 4px 6px; border-radius: 3px; background: #111e28; white-space: nowrap;
}
.is-panning.editing .plot { cursor: grab; }
.is-panning.editing .plot:active { cursor: grabbing; }
.drawing > p { position:absolute; bottom:45px; left:18px; max-width:55%; padding:5px 8px; background:#111e28; }
.design-tools {
  position: absolute; z-index: 1; top: 100%; left: 60px;
  width: min(370px, calc(100% - 72px)); max-height: min(680px, calc(100dvh - 235px));
  padding: 10px 12px; overflow: auto; box-sizing: border-box;
  color: #edf5fa; background: #111e28; border: 1px solid #50616d; border-radius: 6px;
  box-shadow: 10px 12px 28px #0006; pointer-events: auto;
}
.design-tools nav { position:sticky; top:-10px; background:#111e28; padding-bottom:.5rem; z-index:1; }
section { padding: .7rem 0; border-top: 1px solid #344b5b; }
label { display: grid; gap: .2rem; margin-bottom: .35rem; color: #dce7ed; }
label.check { display: flex; align-items: center; }
input, select, textarea { border: 1px solid #526873; background: #0a171f; color: inherit; padding: .4rem; min-width: 0; max-width: 100%; }
.fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .3rem .6rem; align-items: end; }
.roof { fill: #65c9ef40; stroke: #7bd8f5; stroke-width: 1.5px; vector-effect: non-scaling-stroke; }
.roof.active { stroke: #f7ba5e; }
.roof.unconfirmed { stroke-dasharray: 4 3; }
.plan-shape { vector-effect: non-scaling-stroke; stroke-width: 1; pointer-events: none; }
.plan-shape--building { fill: none; stroke: #d9ebf3; stroke-width: 1.5; }
.plan-shape--pv { fill: #245f96; stroke: #95caff; }
.plan-shape--storage { fill: #d2bd88; stroke: #fff1c7; }
.plan-shape--charger { fill: #46997c; stroke: #b6fce1; }
.plan-shape--roof-vent { fill: #235969; stroke: #8ef1ee; stroke-width: 1.5; }
.plan-shape--roof-obstacle { fill: #864425; stroke: #ffd29c; stroke-width: 1.5; stroke-dasharray: 4 2; }
.carport-site { fill: #2867af55; stroke: #7da6d7; }
.carport-active .carport-site { stroke: #f7ba5e; }
.carport-canopy { fill: none; stroke: #8abfff; stroke-dasharray: 3 2; }
.carport-bay { fill: #6f9acd20; stroke: #d5e9fb; }
.carport-edge { stroke: #ffd183; stroke-width: 3; pointer-events: none; }
.carport-charger { fill: #79eeb9; stroke: #103f35; }
.carport-charger.stack { fill: #f7ba5e; }
.carport-site, .carport-bay, .carport-canopy, .carport-charger, .carport-edge { vector-effect: non-scaling-stroke; }
.panel { fill: #15487d; stroke: #a4c7ea; stroke-width: .45px; vector-effect: non-scaling-stroke; }
.panel.highlighted, .panel.moving { fill: #edaf4e; }
.draft { fill: none; stroke: #f7ba5e; stroke-width: 2px; vector-effect: non-scaling-stroke; }
.measurement-label {
  fill: #ffe0a6;
  stroke: #101820;
  stroke-linejoin: round;
  paint-order: stroke;
  text-anchor: middle;
  font-weight: 650;
  pointer-events: none;
}
.draft-point, .vertex { fill: #f7ba5e; }
.vertex { cursor: grab; }
.vertex.split-vertex { fill: #fff; }
.cad-line { fill: none; stroke: #f4c478; stroke-width: 1px; vector-effect: non-scaling-stroke; pointer-events: none; }
.photo-source { display: block; width: auto; height: auto; max-width: 100%; max-height: 140px; cursor: crosshair; }
.roof-count, .circuit-row { padding: .25rem 0; border-bottom: 1px solid #344b5b; }
.circuit-row { display: grid; grid-template-columns: 1.2fr 1fr 1fr; align-items: center; gap: .45rem; }
.topology { margin-top: .7rem; }
.tracker { margin-left: .6rem; padding-left: .6rem; border-left: 1px solid #647d8d; }
.btn[aria-pressed=true] { color: #ffc878; border-color: #a97935; }
</style>
