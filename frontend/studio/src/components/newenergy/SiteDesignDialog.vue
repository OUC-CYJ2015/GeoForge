<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as THREE from 'three'
import type { EnergyFacility, EnergyZone, Project } from '@/types'
import { authHeaders } from '@/lib/api'
import { buildImageryMosaic } from '@/lib/terrain/imageryMosaic'
import { yangchenghuRoofCandidates } from '@/lib/newenergy/yangchenghuRoofs'
import { SERVICE_AREA_CENTER, SERVICE_AREA_EXTENT, SERVICE_AREA_ID, SERVICE_AREA_IMAGERY, SERVICE_AREA_SIZE_KM } from '@/lib/newenergy/serviceArea'
import { area, assignCircuits, defaultInverter, defaultModule, discontinuousRoofs, electricalLimits, fits, heightAt, layoutRoof,
  planeFromPoints, splitRoof, validRing, type Circuit, type Panel, type Point, type Point3, type RoofFace } from '@/lib/newenergy/siteDesign'
import { affine, cadRings, perspective, registerControls, similarity, type CadEntity, type Control } from '@/lib/newenergy/siteRegistration'
import { categories, featureCollection, importSurvey, mapGeometry, type Category, type Geometry, type SiteFeature, type SiteSource } from '@/lib/newenergy/siteFeatures'

const props = defineProps<{ project: Project; legacyZones: EnergyZone[]; showSources?: boolean }>()
const emit = defineEmits<{ close: []; feasibility: [Project, EnergyFacility[]] }>()
type Source = { name: string; data: string; controls: Control[]; kind: 'dxf' | 'photo'; scale?: number; epsg?: number; affine?: boolean }
const projectKey = props.project.serviceProjectId || props.project.id
const isServiceArea = props.project.id === SERVICE_AREA_ID
const initialSpan = isServiceArea ? SERVICE_AREA_SIZE_KM * 1000 : 300
const maxSpan = isServiceArea ? initialSpan : 3000
const initial = () => ({ center: [...props.project.center] as Point, span: initialSpan, projectId: projectKey, name: '默认方案', roofs: [] as RoofFace[],
  panels: [] as Panel[], circuits: [] as Circuit[], sources: [] as Source[], module: { ...defaultModule },
  inverter: { ...defaultInverter }, low: -15, high: 70, inverterCount: 1, ratioMin: 0.8, ratioMax: 1.4,
  siteSources: [] as SiteSource[], features: [] as SiteFeature[],
  publishedFeatures: null as ReturnType<typeof featureCollection> | null,
  layout: { azimuth: 180, tilt: 0, gap: 0.04, rowGap: 0.2, setback: 0.4, landscape: false } })
type Design = ReturnType<typeof initial>
const design = ref(initial())
const dialog = ref<HTMLDialogElement>()
const sheet = ref<SVGSVGElement>()
const preview = ref<HTMLCanvasElement>()
const selected = ref('')
const selectedCircuit = ref('')
const movingPanel = ref('')
const splitting = ref(false)
const splitVertex = ref<number>()
const highlight = computed(() => {
  if (selectedCircuit.value !== 'unassigned') return new Set(design.value.circuits.find(({ id }) => id === selectedCircuit.value)?.panelIds ?? [])
  const assigned = new Set(design.value.circuits.flatMap(({ panelIds }) => panelIds))
  return new Set(design.value.panels.filter(({ id }) => !assigned.has(id)).map(({ id }) => id))
})
const draft = ref<Point[]>([])
const mode = ref<'roof' | 'hole' | 'measure' | 'select' | 'locate' | 'bounds' | 'feature'>('roof')
const featureCategory = ref<Category>('building')
const selectedFeature = ref('')
const feature = computed(() => design.value.features.find(({ id }) => id === selectedFeature.value))
const featureRing = computed(() => feature.value?.geometry.type === 'Polygon' ? feature.value.geometry.coordinates[0] : undefined)
let featureVertex: number | undefined
const featureSource = ref('')
const imageKind = ref<'satellite' | 'aerial'>('aerial')
const tolerance = ref(1)
const quality = ref<number[]>([])
const sourcePanel = ref(props.showSources ?? false)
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
const basemap = ref('')
const localBasemap = ref(false)
const basemapRect = computed(() => {
  if (!localBasemap.value) return { x: -sheetSize.value / 2, y: -sheetSize.value / 2, width: sheetSize.value, height: sheetSize.value }
  const { west, east, south, north } = SERVICE_AREA_EXTENT
  const [x, y] = fromLonLat([west, north])
  const [right, bottom] = fromLonLat([east, south])
  return { x, y: -y, width: right - x, height: y - bottom }
})
const photoOverlay = ref('')
const imageryStatus = ref('')
const status = ref('')
const error = ref('')
const revision = ref(0)
const busy = ref(false)
const loaded = ref(false)
const site = ref({ center: [...props.project.center] as Point, span: initialSpan })
const detailView = ref<{ center: Point; span: number }>()
const tab = ref<'site' | 'layout' | 'electrical'>('site')
const cad = ref<CadEntity[]>([])
const cadEpsg = ref<number | ''>('')
const appliedEpsg = ref<number>()
const cadOverlay = ref<Point[][]>([])
const layer = ref('')
const layerRole = ref<'roof' | 'hole'>('roof')
const units = ref(1)
const zOffset = ref<number | null>(null)
const importKind = ref<'dxf' | 'photo' | ''>('')
const pending = ref<{ name: string; data: string; sourceId?: string }>()
const controlText = ref('')
const photoControl = ref<Point>()
const active = computed(() => design.value.roofs.find((roof) => roof.id === selected.value))
const layers = computed(() => [...new Set(cad.value.map(({ layer }) => layer))].sort())
const measure = computed(() => draft.value.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - draft.value[i][0], p[1] - draft.value[i][1]), 0))
const capacity = computed(() => design.value.panels.length * design.value.module.watts / 1000)
const sheetSize = computed(() => Math.max(20, Math.min(maxSpan, Number(design.value.span) || 300)))
const viewport = computed(() => {
  const { center: [x, y], span } = detailView.value ?? { center: [0, 0], span: sheetSize.value }
  return [x - span / 2, -y - span / 2, span, span].join(' ')
})
const markerSize = computed(() => (detailView.value?.span ?? sheetSize.value) / 225)
const roofConflicts = computed(() => discontinuousRoofs(design.value.roofs))
const designId = ref(projectKey)
const designList = ref<Array<{ id: string; name: string; projectId: string; revision: number }>>([])
const endpoint = computed(() => `/api/v1/solar-designs/${encodeURIComponent(designId.value)}`)
let imageryRequest: AbortController | undefined
let disposed = false
let renderer: THREE.WebGLRenderer | undefined

const moduleFields = { width: '宽（m）', length: '长（m）', watts: '功率（W）', voc: 'Voc（V）', vmp: 'Vmp（V）',
  isc: 'Isc（A）', imp: 'Imp（A）', vocCoeff: 'Voc 温度系数（%/°C）', vmpCoeff: 'Vmp 温度系数（%/°C）' } as const
const inverterFields = { maxVoltage: '最大直流电压（V）', mpptMin: 'MPPT 最低工作电压（V）', mpptMax: 'MPPT 最高工作电压（V）',
  maxCurrent: '单路 MPPT 工作电流（A）', maxShortCircuit: '单路 MPPT 短路电流（A）', mppts: 'MPPT 数量', inputsPerMppt: '每 MPPT 输入路数', acKw: 'AC 功率（kW）' } as const

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(path, { ...init, headers: { ...authHeaders(), ...init.headers } })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw Object.assign(new Error(data?.error?.message ?? `设计服务 HTTP ${res.status}`), { status: res.status })
  return data
}

async function load() {
  busy.value = true
  error.value = ''
  try {
    const response = await api(endpoint.value)
    if (!response?.design || !Array.isArray(response.design.roofs) || !Number.isInteger(response.revision)) throw new Error('设计数据格式无效')
    design.value = { ...initial(), ...response.design }
    if (isServiceArea && design.value.span === 2100 && design.value.center.every((value, i) => value === SERVICE_AREA_CENTER[i])) {
      design.value.span = initialSpan
    }
    featureSource.value = design.value.siteSources.at(-1)?.id ?? ''
    selectedFeature.value = ''
    detailView.value = undefined
    site.value = { center: [...design.value.center], span: design.value.span }
    origin = undefined
    revision.value = response.revision
    selected.value = design.value.roofs[0]?.id ?? ''
    loaded.value = true
    status.value = `已载入版本 ${revision.value}`
    await showSavedPhoto()
    if (origin === undefined && basemap.value) void map()
  } catch (cause) {
    if ((cause as { status?: number }).status === 404) loaded.value = true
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
  status.value = '正在编辑新副本，保存后可跨设备打开'
}

async function openDesign(event: Event) {
  const input = event.target as HTMLSelectElement
  if (!input.value) return
  designId.value = input.value
  revision.value = 0
  loaded.value = false
  await load()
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
  if (lon !== design.value.center[0] || lat !== design.value.center[1] || site.value.span !== design.value.span) basemap.value = ''
  design.value.center = [lon, lat]
  design.value.span = site.value.span
  origin = [lon, lat]
  imageryRequest?.abort()
  const request = imageryRequest = new AbortController()
  imageryStatus.value = '正在加载卫星底图'
  const half = sheetSize.value / 2
  const dx = half / (111319.49 * Math.cos(lat * Math.PI / 180)), dy = half / 111319.49
  try {
    const { west, south, east, north } = SERVICE_AREA_EXTENT
    if (props.project.id === SERVICE_AREA_ID && lon >= west && lon <= east && lat >= south && lat <= north) {
      const url = `${SERVICE_AREA_IMAGERY}?v=1`
      const image = await loadImage(url).catch(() => null)
      if (request.signal.aborted) return
      if (image) {
        basemap.value = url
        localBasemap.value = true
        imageryStatus.value = '阳澄湖服务区 · 本地高清影像'
        await showSavedPhoto()
        return
      }
    }
    const texture = await buildImageryMosaic({ extent: { west: lon - dx, east: lon + dx, south: lat - dy, north: lat + dy },
      maxZoom: 19, size: 2048, satelliteOnly: true, signal: request.signal })
    if (!request.signal.aborted) {
      localBasemap.value = false
      basemap.value = texture ? (texture.image as HTMLCanvasElement).toDataURL('image/jpeg', 0.85) : ''
      imageryStatus.value = texture ? `卫星影像 Z${texture.userData.zoom}` : '卫星影像不可用，可继续使用绘图网格'
      await showSavedPhoto()
    }
    texture?.dispose()
  } catch (cause) { if (!request.signal.aborted) imageryStatus.value = String(cause) }
}
let origin: Point | undefined
const hasSpatialData = () => design.value.roofs.length || design.value.sources.length || design.value.siteSources.length || design.value.features.length

function svgPoint(event: PointerEvent): Point | null {
  const matrix = sheet.value?.getScreenCTM()?.inverse()
  if (!matrix) return null
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix)
  const snap = (value: number) => event.altKey ? value : Math.round(value * 10) / 10
  return [snap(point.x), snap(-point.y)]
}

function pick(event: PointerEvent) {
  if (event.button !== 0) return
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
  if (movingPanel.value) {
    const target = svgPoint(event)
    const panel = design.value.panels.find(({ id }) => id === movingPanel.value)
    const roof = design.value.roofs.find(({ id }) => id === panel?.roofFaceId)
    if (!target || !panel || !roof) return
    const [x, y] = panel.corners[0]
    const next = panel.corners.map(([a, b]): Point => [a + target[0] - x, b + target[1] - y])
    if (!fits(roof, next, design.value.layout.setback, design.value.panels.filter(({ id, roofFaceId }) => id !== panel.id && roofFaceId === roof.id))) {
      error.value = '组件越界、与障碍物冲突或发生重叠'; return
    }
    panel.corners = next
    movingPanel.value = ''
    error.value = ''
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

function showFeasibility() {
  const roofs = new Map(design.value.roofs.map((roof) => [roof.id, roof]))
  const facilities: EnergyFacility[] = design.value.panels.flatMap((panel) => {
    const roof = roofs.get(panel.roofFaceId)
    if (!roof?.plane) return []
    const p: Point = [(panel.corners[0][0] + panel.corners[2][0]) / 2, (panel.corners[0][1] + panel.corners[2][1]) / 2]
    const [lon, lat] = toLonLat(p)
    const a = design.value.layout.azimuth * Math.PI / 180
    const extra = Math.tan(design.value.layout.tilt * Math.PI / 180)
    const east = roof.plane[1] - Math.sin(a) * extra
    const north = roof.plane[2] - Math.cos(a) * extra
    return [{ id: panel.id, name: roof.name, kind: 'pv', zoneId: roof.id, lon, lat,
      rotationDeg: (Math.atan2(-east, -north) * 180 / Math.PI + 360) % 360,
      tiltDeg: Math.atan(Math.hypot(east, north)) * 180 / Math.PI, capacityKw: design.value.module.watts / 1000,
      status: 'planned', costWan: 0 }]
  })
  emit('feasibility', { ...props.project, center: design.value.center }, facilities)
}

function pickPanel(event: PointerEvent, id: string) {
  if (event.button !== 0 || mode.value !== 'select' || tab.value !== 'layout' || movingPanel.value) return
  event.stopPropagation()
  movingPanel.value = id
}

let vertex: { index: number; roofId: string; original: Point } | undefined
function startVertex(event: PointerEvent, index: number) {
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
  if (event.button !== 0 || event.shiftKey) return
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
      const parsed = await api('/api/v1/solar-designs/import-dxf', { method: 'POST', body: file })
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
  tab.value = 'site'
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
  if (!featureSource.value && !basemap.value) { error.value = '请先加载卫星底图或选择影像来源'; return }
  if (!featureSource.value) addSource({ name: '项目卫星底图', kind: 'satellite', reference: imageryStatus.value })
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
  if (!/\.tiff?$/i.test(file.name)) { await readSource(event, 'photo'); return }
  input.value = ''
  busy.value = true
  error.value = ''
  try {
    if (file.size > 8 * 1024 * 1024) throw new Error('GeoTIFF 文件必须在 8 MB 以内')
    const response = await fetch('/api/v1/solar-designs/import-geotiff', { method: 'POST', headers: authHeaders(), body: file })
    if (!response.ok) throw new Error((await response.json()).error?.message ?? 'GeoTIFF 导入失败')
    const bounds = JSON.parse(response.headers.get('X-GeoForge-Bounds') ?? 'null')
    if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite) ||
      bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) throw new Error('GeoTIFF 范围无效')
    const [west, south] = fromLonLat([bounds[0], bounds[1]])
    const [east, north] = fromLonLat([bounds[2], bounds[3]])
    const half = sheetSize.value / 2
    if (west > half || east < -half || south > half || north < -half) throw new Error('GeoTIFF 与项目范围不相交，请检查坐标系和站址')
    const epsg = Number(response.headers.get('X-GeoForge-Source-EPSG')) || undefined
    addSource({ name: file.name, kind: imageKind.value, data: await dataUrl(file),
      preview: await dataUrl(await response.blob()), bounds, epsg,
      reference: epsg ? `GeoTIFF EPSG:${epsg} → EPSG:4326` : 'GeoTIFF → EPSG:4326' })
    status.value = 'GeoTIFF 已叠加，可绘制并分类要素'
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

function place() {
  error.value = ''
  try {
    if (roofConflicts.value.length) throw new Error(roofConflicts.value[0])
    const panels = design.value.roofs.flatMap((roof) => layoutRoof(roof, design.value.module, design.value.layout))
    design.value.panels = panels
    design.value.circuits = []
    status.value = `${panels.length} 块组件已排布`
  } catch (cause) { error.value = String(cause) }
}

function removePanel(id: string) {
  design.value.panels = design.value.panels.filter((panel) => panel.id !== id)
  design.value.circuits = []
}

function circuitWarnings() {
  if (!design.value.circuits.length) return []
  try {
    const { module, inverter, low, high, circuits, inverterCount } = design.value
    const limits = electricalLimits(module, inverter, low, high)
    const trackers = new Map<string, Circuit[]>()
    for (const row of circuits) {
      const key = `${row.inverter}/${row.mppt}`
      const group = trackers.get(key) ?? []
      group.push(row)
      trackers.set(key, group)
    }
    const result: string[] = []
    for (const [key, rows] of trackers) {
      if (rows.some((r) => r.panelIds.length < limits.min || r.panelIds.length > limits.max ||
        !Number.isInteger(r.inverter) || r.inverter < 1 || r.inverter > inverterCount ||
        !Number.isInteger(r.mppt) || r.mppt < 1 || r.mppt > inverter.mppts) || rows.length > limits.parallel ||
        new Set(rows.map((r) => r.panelIds.length)).size > 1 ||
        new Set(rows.map((r) => r.panelIds[0]?.replace(/-\d+$/, ''))).size > 1) result.push(`逆变器 / MPPT ${key} 的分配超限或组串不匹配`)
    }
    return result
  } catch (cause) { return [String(cause)] }
}
const warnings = computed(circuitWarnings)
const topology = computed(() => {
  const inverters = new Map<number, Map<number, Circuit[]>>()
  for (const row of design.value.circuits) {
    const trackers = inverters.get(row.inverter) ?? new Map<number, Circuit[]>()
    const strings = trackers.get(row.mppt) ?? []
    strings.push(row)
    trackers.set(row.mppt, strings)
    inverters.set(row.inverter, trackers)
  }
  return [...inverters].sort(([a], [b]) => a - b).map(([index, trackers]) => ({ index, trackers: [...trackers].sort(([a], [b]) => a - b) }))
})

function circuit() {
  error.value = ''
  try {
    const { module, inverter, panels, low, high } = design.value
    const limits = electricalLimits(module, inverter, low, high)
    if (!Number.isInteger(design.value.inverterCount) || design.value.inverterCount < 1) throw new Error('逆变器数量必须为正整数')
    const assigned = assignCircuits(panels, limits, inverter).filter((item) => item.inverter <= design.value.inverterCount)
    design.value.circuits = assigned
    status.value = `允许 ${limits.min}–${limits.max} 块/串，${limits.parallel} 串/MPPT`
  } catch (cause) { error.value = String(cause) }
}
const assignedCount = computed(() => design.value.circuits.reduce((sum, item) => sum + item.panelIds.length, 0))
const ratios = computed(() => {
  const groups = new Map<number, number>()
  for (const { inverter, panelIds } of design.value.circuits) groups.set(inverter, (groups.get(inverter) ?? 0) + panelIds.length)
  return [...groups].map(([index, count]) => ({ index, ratio: count * design.value.module.watts / 1000 / design.value.inverter.acKw }))
})
function exportCircuits() {
  const csv = ['组串,逆变器,MPPT,组件数,组件ID', ...design.value.circuits.map((row) =>
    `${row.id},${row.inverter},${row.mppt},${row.panelIds.length},${row.panelIds.join(' ')}`)].join('\r\n')
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'solar-strings.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function renderThree() {
  if (!preview.value || disposed) return
  const roofs = design.value.roofs.filter(({ plane }) => plane)
  if (!roofs.length) { renderer?.clear(); return }
  try { renderer ??= new THREE.WebGLRenderer({ canvas: preview.value, antialias: true, alpha: true }) }
  catch { return }
  renderer.setSize(420, 200, false)
  const scene = new THREE.Scene()
  const roofMaterial = new THREE.MeshBasicMaterial({ color: 0x81949f, side: THREE.DoubleSide })
  const panelMaterial = new THREE.MeshBasicMaterial({ color: 0x285c89, side: THREE.DoubleSide })
  const geometries: THREE.BufferGeometry[] = []
  function mesh(points: Point[], holes: Point[][], roof: RoofFace, material: THREE.Material, lift: number) {
    const vector = ([x, y]: Point) => new THREE.Vector2(x, y)
    const indices = THREE.ShapeUtils.triangulateShape(points.map(vector), holes.map((ring) => ring.map(vector))).flat()
    const geom = new THREE.BufferGeometry()
    geom.setAttribute('position', new THREE.Float32BufferAttribute([...points, ...holes.flat()].flatMap((p) =>
      [p[0], heightAt(roof, p) + lift, -p[1]]), 3))
    geom.setIndex(indices)
    geometries.push(geom)
    scene.add(new THREE.Mesh(geom, material))
  }
  for (const roof of roofs) mesh(roof.ring, roof.holes, roof, roofMaterial, 0)
  const byId = new Map(roofs.map((roof) => [roof.id, roof]))
  const panelVertices: number[] = []
  for (const panel of design.value.panels) {
    const roof = byId.get(panel.roofFaceId)
    if (!roof) continue
    const extra = Math.tan(design.value.layout.tilt * Math.PI / 180) *
      Math.hypot(panel.corners[3][0] - panel.corners[0][0], panel.corners[3][1] - panel.corners[0][1])
    for (const vertex of [0, 1, 2, 0, 2, 3]) {
      const p = panel.corners[vertex]
      panelVertices.push(p[0], heightAt(roof, p) + 0.08 + (vertex < 2 ? extra : 0), -p[1])
    }
  }
  const panelGeometry = new THREE.BufferGeometry()
  panelGeometry.setAttribute('position', new THREE.Float32BufferAttribute(panelVertices, 3))
  geometries.push(panelGeometry)
  scene.add(new THREE.Mesh(panelGeometry, panelMaterial))
  const bounds = new THREE.Box3().setFromObject(scene)
  if (!bounds.isEmpty()) {
    const center = bounds.getCenter(new THREE.Vector3()), size = bounds.getSize(new THREE.Vector3()).length() || 1
    const camera = new THREE.OrthographicCamera(-size * 0.9, size * 0.9, size * 0.43, -size * 0.43, 0.1, size * 8)
    camera.position.copy(center).add(new THREE.Vector3(size, size, size))
    camera.lookAt(center)
    renderer.render(scene, camera)
  }
  geometries.forEach((geom) => geom.dispose())
  roofMaterial.dispose()
  panelMaterial.dispose()
}
watch(() => [design.value.roofs, design.value.panels, preview.value], renderThree, { deep: true, flush: 'post' })
onMounted(async () => { dialog.value?.showModal(); await Promise.all([load(), listDesigns()]); if (!disposed) void map() })
onBeforeUnmount(() => { disposed = true; imageryRequest?.abort(); renderer?.dispose(); renderer?.forceContextLoss() })
</script>

<template>
  <dialog ref="dialog" class="site-design" @close="emit('close')">
    <header class="site-head">
      <div><h2>光伏底图设计</h2><p>{{ project.name }} · {{ design.roofs.length }} 片屋面 · {{ capacity.toFixed(2) }} kWp</p></div>
      <div class="actions">
        <button type="button" class="btn btn--ghost" :disabled="busy" @click="load">读取方案</button>
        <button type="button" class="btn btn--ghost" :disabled="busy || !loaded" @click="newCopy">另存副本</button>
        <button type="button" class="btn btn--primary" :disabled="busy || !loaded" @click="save()">保存方案</button>
        <button type="button" class="btn btn--ghost" @click="dialog?.close()">关闭</button>
      </div>
    </header>
    <div class="site-status"><span>{{ imageryStatus }}</span><span role="status">{{ status }}</span><span v-if="error" role="alert">{{ error }}</span></div>
    <div class="site-body">
      <div class="drawing">
        <div class="actions">
          <button v-for="[key, label] in ([['roof','绘制屋面'],['hole','绘制禁布区'],['measure','测距'],['select','选择 / 编辑'],['locate','图上定位'],['bounds','框选范围']] as const)" :key="key"
            type="button" class="btn btn--ghost" :aria-pressed="mode === key" @click="mode = key; draft = []; movingPanel = ''">{{ label }}</button>
          <button v-if="mode === 'roof' || mode === 'hole'" type="button" class="btn btn--primary" @click="finish">完成轮廓</button>
          <button type="button" class="btn btn--ghost" :aria-pressed="mode === 'feature'" @click="mode = 'feature'; tab = 'site'; sourcePanel = true; draft = []; movingPanel = ''">绘制要素</button>
          <button v-if="isServiceArea" type="button" class="btn btn--ghost" @click="loadSatelliteRoofs">卫星屋顶判读</button>
          <select v-if="mode === 'feature'" v-model="featureCategory" aria-label="绘制类别"><option v-for="(label, key) in categories" :key="key" :value="key">{{ label }}</option></select>
          <button v-if="mode === 'feature'" type="button" class="btn btn--primary" @click="drawFeature">添加轮廓</button>
          <button v-if="mode === 'feature' && feature" type="button" class="btn btn--ghost" @click="redrawFeature">替换所选轮廓</button>
          <button v-if="draft.length" type="button" class="btn btn--ghost" @click="draft.pop()">撤销一点</button>
          <button v-if="active" type="button" class="btn btn--ghost" @click="fitRoof">适配屋面</button>
          <button v-if="detailView" type="button" class="btn btn--ghost" @click="detailView = undefined">返回总图</button>
          <span v-if="mode === 'measure'">{{ measure.toFixed(2) }} m</span>
        </div>
        <svg ref="sheet" class="plot" :viewBox="viewport"
          aria-label="光伏屋面平面图" @pointerdown="pick" @pointermove="moveVertex" @pointerup="endVertex" @pointercancel="endVertex">
          <defs><pattern id="pv-grid" width="10" height="10" patternUnits="userSpaceOnUse"><path d="M0,10 L0,0 L10,0" fill="none" stroke="#698698" stroke-width="0.19" /></pattern></defs>
          <rect :x="-sheetSize/2" :y="-sheetSize/2" :width="sheetSize" :height="sheetSize" fill="url(#pv-grid)" />
          <image v-if="basemap" :href="basemap" v-bind="basemapRect" preserveAspectRatio="none" />
          <image v-if="photoOverlay" :href="photoOverlay" :x="-sheetSize/2" :y="-sheetSize/2" :width="sheetSize" :height="sheetSize" preserveAspectRatio="none" />
          <image v-if="sourcePanel && raster?.preview && rasterRect" :href="raster.preview" v-bind="rasterRect" preserveAspectRatio="none" />
          <polyline v-for="(line, index) in cadOverlay" :key="index" :points="polygon(line)" class="cad-line" />
          <path v-for="roof in design.roofs" :key="roof.id" :d="path(roof)" fill-rule="evenodd"
            :class="['roof', { active: selected === roof.id, unconfirmed: !roof.plane }]" @pointerdown="mode === 'select' && (selected = roof.id)" />
          <polygon v-for="panel in design.panels" :key="panel.id" :points="polygon(panel.corners)"
            :class="['panel', { highlighted: highlight.has(panel.id), moving: movingPanel === panel.id }]"
            @pointerdown="pickPanel($event, panel.id)" @contextmenu.prevent="tab === 'layout' && removePanel(panel.id)" />
          <g v-for="item in tab === 'site' && sourcePanel ? design.features : []" :key="item.id"
            :class="['site-feature', item.category, { 'is-selected': selectedFeature === item.id, 'needs-review': !item.reviewed }]"
            @pointerdown="mode === 'select' && (selectedFeature = item.id)">
            <circle v-if="item.geometry.type === 'Point'" :cx="item.geometry.coordinates[0]" :cy="-item.geometry.coordinates[1]" :r="markerSize * 1.5" />
            <polyline v-else-if="item.geometry.type === 'LineString'" :points="polygon(item.geometry.coordinates)" fill="none" />
            <path v-else :d="item.geometry.coordinates.map((ring) => 'M ' + polygon(ring) + ' Z').join(' ')" fill-rule="evenodd" />
          </g>
          <polyline v-if="draft.length" :points="polygon(draft)" class="draft" />
          <circle v-for="(point, index) in draft" :key="index" :cx="point[0]" :cy="-point[1]" :r="markerSize * .8" class="draft-point" />
          <template v-if="mode === 'select' && active">
            <circle v-for="(point, index) in active.ring" :key="index" :cx="point[0]" :cy="-point[1]" :r="markerSize"
              :class="['vertex', { 'split-vertex': splitVertex === index }]" @pointerdown.stop="startVertex($event, index)" />
          </template>
          <template v-if="mode === 'select' && sourcePanel && featureRing">
            <circle v-for="(point, index) in featureRing.slice(0, -1)" :key="index" :cx="point[0]" :cy="-point[1]"
              :r="markerSize" class="vertex" @pointerdown.stop="startFeatureVertex($event, index)" />
          </template>
        </svg>
        <p v-if="movingPanel">点击组件左下角的新位置，或点击「选择 / 编辑」取消。</p>
        <p v-else-if="mode === 'bounds'">依次点击设计范围的两个对角点。</p>
        <p v-else-if="tab === 'layout'">选择模式下点击组件可移动，右键可移除。</p>
      </div>
      <aside class="design-tools">
        <nav class="actions" aria-label="设计步骤">
          <button type="button" class="btn btn--ghost" :aria-pressed="tab === 'site'" @click="tab = 'site'">底图与屋面</button>
          <button type="button" class="btn btn--ghost" :aria-pressed="tab === 'layout'" @click="tab = 'layout'; mode = 'select'">组件布局</button>
          <button type="button" class="btn btn--ghost" :aria-pressed="tab === 'electrical'" @click="tab = 'electrical'; mode = 'select'">电气初设</button>
        </nav>
        <template v-if="tab === 'site'">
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
            <label><input v-model="sourcePanel" type="checkbox" /> 多源要素提取与配准</label>
            <template v-if="sourcePanel">
              <label>显示影像／要素来源<select v-model="featureSource"><option value="">项目卫星底图</option>
                <option v-for="source in design.siteSources" :key="source.id" :value="source.id">{{ source.name }}</option></select></label>
              <p v-if="raster?.reference">{{ raster.reference }}</p>
              <p v-if="raster?.residuals">已归档检查误差（m）：{{ raster.residuals.map((value) => value.toFixed(3)).join(' / ') }}</p>
              <label>待导入影像类型<select v-model="imageKind"><option value="satellite">卫星影像</option><option value="aerial">航拍正射影像</option></select></label>
              <label>正射影像<input type="file" accept=".tif,.tiff,.jpg,.jpeg,.png" :disabled="busy" @change="readRaster" /></label>
              <label>地面测绘<input type="file" accept=".geojson,.csv" :disabled="busy" @change="stageSurvey" /></label>
              <template v-if="surveyFile">
                <p>{{ surveyFile.name }}</p>
                <label>测绘 EPSG<input v-model.number="surveyEpsg" type="number" min="1" placeholder="留空使用局部控制点" /></label>
                <label v-if="!surveyEpsg">测绘控制点（前两对拟合，其余独立检查）<textarea v-model="surveyControls" placeholder="源 X, 源 Y, 东 m, 北 m" /></label>
                <label>测点高程单位<select v-model.number="surveyElevationUnit"><option :value="1">米</option><option :value="0.001">毫米</option></select></label>
                <label>测绘高程基准<input v-model.trim="surveyDatum" placeholder="未知时留空" /></label>
                <button class="btn btn--primary" type="button" :disabled="busy" @click="applySurvey">提取测绘要素</button>
              </template>
              <label>检查点误差限值（m）<input v-model.number="tolerance" type="number" min="0.001" step="any" /></label>
              <p v-if="quality.length">独立检查点误差（m）：{{ quality.map((value) => value.toFixed(3)).join(' / ') }}</p>
              <button class="btn btn--ghost" type="button" @click="downloadTemplate">下载 DXF 图层模板</button>
            </template>
            <label>CAD 图纸<input type="file" accept=".dxf" :disabled="busy" @change="readSource($event, 'dxf')" /></label>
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
        <template v-if="tab === 'layout'">
          <section>
            <h3>组件与排布参数</h3>
            <form class="fields" @submit.prevent="place">
              <label>组件宽（m）<input v-model.number="design.module.width" type="number" min="0.1" step="any" required @change="invalidate()" /></label>
              <label>组件长（m）<input v-model.number="design.module.length" type="number" min="0.1" step="any" required @change="invalidate()" /></label>
              <label>组件功率（W）<input v-model.number="design.module.watts" type="number" min="1" step="any" required @change="design.circuits = []" /></label>
              <label>组件方位（°）<input v-model.number="design.layout.azimuth" type="number" step="any" required @change="invalidate()" /></label>
              <label>附加倾角（°）<input v-model.number="design.layout.tilt" type="number" min="0" max="75" step="any" required @change="invalidate()" /></label>
              <label>行间距（m）<input v-model.number="design.layout.rowGap" type="number" min="0" step="any" required @change="invalidate()" /></label>
              <label>列间距（m）<input v-model.number="design.layout.gap" type="number" min="0" step="any" required @change="invalidate()" /></label>
              <label>退距（m）<input v-model.number="design.layout.setback" type="number" min="0" step="any" required @change="invalidate()" /></label>
              <label class="check"><input v-model="design.layout.landscape" type="checkbox" @change="invalidate()" />横装</label>
              <button class="btn btn--primary" type="submit">生成组件布局</button>
            </form>
            <div v-for="roof in design.roofs" :key="roof.id" class="roof-count">{{ roof.name }} · {{ design.panels.filter(({roofFaceId}) => roofFaceId === roof.id).length }} 块{{ roof.plane ? '' : ' · 待定高' }}</div>
            <button class="btn btn--ghost" type="button" :disabled="!design.panels.length || !!roofConflicts.length" @click="showFeasibility">使用此布局测算发电</button>
          </section>
        </template>
        <template v-if="tab === 'electrical'">
          <section>
            <h3>设备铭牌与设计条件</h3>
            <div class="fields">
              <label v-for="(label, key) in moduleFields" :key="key">组件 {{ label }}<input v-model.number="design.module[key]" type="number" step="any" @change="key === 'width' || key === 'length' ? invalidate() : design.circuits = []" /></label>
              <label v-for="(label, key) in inverterFields" :key="key">{{ label }}<input v-model.number="design.inverter[key]" type="number" step="any" @change="design.circuits = []" /></label>
              <label>最低组件温度（°C）<input v-model.number="design.low" type="number" @change="design.circuits = []" /></label>
              <label>最高组件温度（°C）<input v-model.number="design.high" type="number" @change="design.circuits = []" /></label>
              <label>逆变器数量<input v-model.number="design.inverterCount" type="number" min="1" @change="design.circuits = []" /></label>
              <label>DC/AC 比下限<input v-model.number="design.ratioMin" type="number" step="any" /></label>
              <label>DC/AC 比上限<input v-model.number="design.ratioMax" type="number" step="any" /></label>
            </div>
            <div class="actions">
              <button type="button" class="btn btn--primary" @click="circuit">建议组串与 MPPT</button>
              <button type="button" class="btn btn--ghost" :disabled="!design.circuits.length || warnings.length > 0" @click="exportCircuits">导出组串 CSV</button>
            </div>
            <p>已分配 {{ assignedCount }} 块 · 未分配 {{ design.panels.length - assignedCount }} 块</p>
            <button v-if="design.panels.length > assignedCount" type="button" class="btn btn--ghost" @click="selectedCircuit = 'unassigned'">在图中标记未分配组件</button>
            <p v-for="row in ratios" :key="row.index">逆变器 {{ row.index }} · DC/AC {{ row.ratio.toFixed(2) }} {{ row.ratio < design.ratioMin || row.ratio > design.ratioMax ? '超出目标范围' : '' }}</p>
            <p v-for="warning in warnings" :key="warning" class="design-error">{{ warning }}</p>
            <div v-if="topology.length" class="topology">
              <h3>直流单线拓扑</h3>
              <details v-for="device in topology" :key="device.index" open>
                <summary>逆变器 {{ device.index }}</summary>
                <div v-for="[mppt, strings] in device.trackers" :key="mppt" class="tracker">
                  <strong>MPPT {{ mppt }}</strong>
                  <div v-for="row in strings" :key="row.id" class="circuit-row">
                    <button type="button" class="btn btn--ghost" @click="selectedCircuit = row.id">{{ row.id }} · {{ row.panelIds.length }} 块</button>
                    <label>逆变器<input :value="row.inverter" type="number" min="1" @change="row.inverter = Number(($event.target as HTMLInputElement).value)" /></label>
                    <label>MPPT<input :value="row.mppt" type="number" min="1" @change="row.mppt = Number(($event.target as HTMLInputElement).value)" /></label>
                  </div>
                </div>
              </details>
            </div>
          </section>
        </template>
        <section v-show="tab !== 'electrical' && design.roofs.some(({plane}) => plane)">
          <h3>屋面三维预览</h3><canvas ref="preview" class="roof-preview" aria-label="三维屋面与组件" />
        </section>
      </aside>
    </div>
  </dialog>
</template>

<style scoped>
.site-feature { fill: #38bdf84d; stroke: #38bdf8; stroke-width: 0.35; }
.site-feature.obstacle { fill: #fb923c59; stroke: #fb923c; }
.site-feature.parking { fill: #34d39955; stroke: #34d399; }
.site-feature.needs-review { stroke-dasharray: 1 0.7; }
.site-feature.is-selected { stroke: #fef08a; stroke-width: 0.65; }
.site-design { width: min(1360px, calc(100% - 1.3rem)); max-height: 94vh; padding: 1rem; background: #111e28; color: #edf5fa; border: 1px solid #50616d; border-radius: .55rem; }
.site-design::backdrop { background: #050d15d9; }
.site-head, .actions, .site-status { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
.site-head { justify-content: space-between; }
h2, h3, p { margin: 0 0 .4rem; }
.site-head p, .site-status, .drawing p { color: #b7c9d3; }
.site-status { min-height: 2rem; gap: 1rem; }
[role=alert], .design-error { color: #ffb49f; }
.site-body { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(320px, 1fr); gap: 1rem; }
.plot { width: 100%; height: min(68vh, 660px); background: #0a161f; touch-action: none; cursor: crosshair; }
.drawing .actions { margin-bottom: .5rem; }
.design-tools { overflow: auto; max-height: 74vh; padding-right: .4rem; }
.design-tools nav { position: sticky; top: 0; background: #111e28; padding-bottom: .5rem; z-index: 1; }
section { padding: .7rem 0; border-top: 1px solid #344b5b; }
label { display: grid; gap: .2rem; margin-bottom: .35rem; color: #dce7ed; }
label.check { display: flex; align-items: center; }
input, select, textarea { border: 1px solid #526873; background: #0a171f; color: inherit; padding: .4rem; min-width: 0; max-width: 100%; }
.fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .3rem .6rem; align-items: end; }
.roof { fill: #65c9ef40; stroke: #7bd8f5; stroke-width: 1.5px; vector-effect: non-scaling-stroke; }
.roof.active { stroke: #f7ba5e; }
.roof.unconfirmed { stroke-dasharray: 4 3; }
.panel { fill: #15487d; stroke: #a4c7ea; stroke-width: .45px; vector-effect: non-scaling-stroke; }
.panel.highlighted, .panel.moving { fill: #edaf4e; }
.draft { fill: none; stroke: #f7ba5e; stroke-width: 2px; vector-effect: non-scaling-stroke; }
.draft-point, .vertex { fill: #f7ba5e; }
.vertex { cursor: grab; }
.vertex.split-vertex { fill: #fff; }
.cad-line { fill: none; stroke: #f4c478; stroke-width: 1px; vector-effect: non-scaling-stroke; pointer-events: none; }
.photo-source { display: block; width: auto; height: auto; max-width: 100%; max-height: 140px; cursor: crosshair; }
.roof-preview { width: 100%; height: auto; background: #0a171f; }
.roof-count, .circuit-row { padding: .25rem 0; border-bottom: 1px solid #344b5b; }
.circuit-row { display: grid; grid-template-columns: 1.2fr 1fr 1fr; align-items: center; gap: .45rem; }
.topology { margin-top: .7rem; }
.tracker { margin-left: .6rem; padding-left: .6rem; border-left: 1px solid #647d8d; }
.btn[aria-pressed=true] { color: #ffc878; border-color: #a97935; }
@media (max-width: 850px) { .site-body { grid-template-columns: 1fr; } .design-tools { max-height: none; } .plot { height: 50vh; } }
</style>
