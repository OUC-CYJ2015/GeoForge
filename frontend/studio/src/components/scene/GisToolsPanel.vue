<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Project } from '@/types'
import type { ScenePick } from '@/scene/TerrainScene'
import { crsById } from '@/lib/crs'
import { clamp, fmtDms, fmtNumber } from '@/lib/geo'
import { toast } from '@/lib/toast'

const props = defineProps<{
  project: Project
  pick: ScenePick | null
  contours: boolean
  imageryOn: boolean
  imageryState: 'idle' | 'loading' | 'ready' | 'failed'
}>()

const emit = defineEmits<{
  close: []
  'toggle-contours': []
  'toggle-imagery': []
  'reset-camera': []
}>()

const crs = computed(() => crsById(props.project.crs))

/* ---------------- 量算 ---------------- */

type MeasureMode = 'distance' | 'area' | 'height'
const mode = ref<MeasureMode>('distance')
const points = ref<ScenePick[]>([])
const measureModes: Array<{ k: MeasureMode; l: string }> = [
  { k: 'distance', l: '距离' },
  { k: 'area', l: '面积' },
  { k: 'height', l: '高差' },
]
const modeLabel: Record<MeasureMode, string> = {
  distance: '距离',
  area: '面积',
  height: '高差',
}

const maxPoints = computed(() => (mode.value === 'area' ? 6 : 2))

watch(mode, () => {
  points.value = []
})

function recordPoint() {
  if (!props.pick) {
    toast('未拾取到地形点，请将光标移到地形表面后再取点', 'warn')
    return
  }
  if (points.value.length >= maxPoints.value) {
    toast(`最多记录 ${maxPoints.value} 个点，请先清空或撤销`, 'warn')
    return
  }
  points.value.push({ ...props.pick })
  toast(`已记录第 ${points.value.length} 个点`, 'ok')
}

function undoPoint() {
  points.value.pop()
}

function clearPoints() {
  points.value = []
}

const DEG = Math.PI / 180
const R = 6371008.8

function haversine(a: ScenePick, b: ScenePick) {
  const dLat = (b.lat - a.lat) * DEG
  const dLon = (b.lon - a.lon) * DEG
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

function polygonArea(list: ScenePick[]) {
  if (list.length < 3) return 0
  const lat0 = list.reduce((sum, p) => sum + p.lat, 0) / list.length
  const lon0 = list.reduce((sum, p) => sum + p.lon, 0) / list.length
  const cos = Math.max(0.05, Math.cos(lat0 * DEG))
  const xy = list.map((p) => [((p.lon - lon0) * 111320 * cos), (p.lat - lat0) * 110574] as const)
  let area = 0
  for (let i = 0; i < xy.length; i++) {
    const [x1, y1] = xy[i]
    const [x2, y2] = xy[(i + 1) % xy.length]
    area += x1 * y2 - x2 * y1
  }
  return Math.abs(area / 2)
}

const measureResult = computed<Array<{ label: string; value: string }>>(() => {
  const pts = points.value
  if (mode.value === 'distance' && pts.length >= 2) {
    const horizontal = haversine(pts[0], pts[1])
    const dz = pts[1].elev - pts[0].elev
    return [
      { label: '平面距离', value: `${fmtNumber(horizontal, 1)} m` },
      { label: '空间距离', value: `${fmtNumber(Math.hypot(horizontal, dz), 1)} m` },
      { label: '高差', value: `${dz >= 0 ? '+' : ''}${fmtNumber(dz, 1)} m` },
    ]
  }
  if (mode.value === 'area' && pts.length >= 3) {
    const area = polygonArea(pts)
    const perimeter = pts.reduce((sum, p, i) => sum + haversine(p, pts[(i + 1) % pts.length]), 0)
    return [
      { label: '投影面积', value: `${fmtNumber(area, 1)} ㎡` },
      { label: '折合', value: `${fmtNumber(area / 666.67, 2)} 亩` },
      { label: '周长', value: `${fmtNumber(perimeter, 1)} m` },
    ]
  }
  if (mode.value === 'height' && pts.length >= 2) {
    const dz = pts[1].elev - pts[0].elev
    return [
      { label: '高差', value: `${dz >= 0 ? '+' : ''}${fmtNumber(dz, 1)} m` },
      { label: '坡度', value: `${fmtNumber(Math.atan2(Math.abs(dz), Math.max(1, haversine(pts[0], pts[1]))) * 180 / Math.PI, 1)}°` },
    ]
  }
  return []
})

async function copyCoord() {
  const p = props.pick
  if (!p) {
    toast('当前没有可复制的坐标', 'warn')
    return
  }
  const text = `${p.lon.toFixed(6)}, ${p.lat.toFixed(6)}, ${p.elev.toFixed(1)}`
  try {
    await navigator.clipboard.writeText(text)
    toast('坐标已复制到剪贴板', 'ok')
  } catch {
    toast('浏览器拒绝剪贴板访问', 'warn')
  }
}

/* ---------------- 空间分析 ---------------- */

const designElev = ref(Math.round(props.project.baseElevation + props.project.relief * 0.4))
const waterLevel = ref(Math.round(props.project.baseElevation + props.project.relief * 0.25))
const cutFill = ref<null | { cut: number; fill: number; net: number }>(null)
const flood = ref<null | { areaSqKm: number; ratio: number }>(null)

function runCutFill() {
  const area = props.project.areaSqKm * 1e6
  const mean = props.project.baseElevation + props.project.relief * 0.4
  const diff = designElev.value - mean
  const volume = Math.abs(diff) * area
  cutFill.value = {
    cut: diff < 0 ? volume : 0,
    fill: diff > 0 ? volume : 0,
    net: volume * Math.sign(diff),
  }
  toast('挖填方估算完成', 'ok')
}

function runFlood() {
  const ratio = clamp(
    (waterLevel.value - props.project.baseElevation) / Math.max(1, props.project.relief),
    0,
    1,
  )
  flood.value = { areaSqKm: props.project.areaSqKm * ratio, ratio }
  toast('淹没范围估算完成', 'ok')
}

/* ---------------- 成果导出 ---------------- */

function download(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

function ensurePoints() {
  if (!points.value.length) {
    toast('暂无量算点，先在地形上记录至少 1 个点', 'warn')
    return false
  }
  return true
}

function exportGeoJson() {
  if (!ensurePoints()) return
  const { extent } = props.project
  const features = [
    {
      type: 'Feature',
      properties: { name: '项目范围', kind: 'extent' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [extent.west, extent.south],
            [extent.east, extent.south],
            [extent.east, extent.north],
            [extent.west, extent.north],
            [extent.west, extent.south],
          ],
        ],
      },
    },
    ...points.value.map((p, i) => ({
      type: 'Feature',
      properties: { name: `量算点 ${i + 1}`, kind: 'measure', elevation: Number(p.elev.toFixed(2)) },
      geometry: { type: 'Point', coordinates: [Number(p.lon.toFixed(7)), Number(p.lat.toFixed(7))] },
    })),
  ]
  download(
    `${props.project.code || 'geoforge'}-gis.geojson`,
    JSON.stringify({ type: 'FeatureCollection', features }, null, 2),
    'application/geo+json',
  )
  toast('GeoJSON 已导出', 'ok')
}

function exportKml() {
  if (!ensurePoints()) return
  const placemarks = points.value
    .map(
      (p, i) =>
        `    <Placemark><name>量算点 ${i + 1}</name><Point><coordinates>${p.lon.toFixed(7)},${p.lat.toFixed(7)},${p.elev.toFixed(2)}</coordinates></Point></Placemark>`,
    )
    .join('\n')
  const kml = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n  <Document>\n    <name>${props.project.name}</name>\n${placemarks}\n  </Document>\n</kml>\n`
  download(`${props.project.code || 'geoforge'}-gis.kml`, kml, 'application/vnd.google-earth.kml+xml')
  toast('KML 已导出', 'ok')
}

function exportCsv() {
  if (!ensurePoints()) return
  const lines = ['序号,经度,纬度,高程(m)']
  points.value.forEach((p, i) => {
    lines.push(`${i + 1},${p.lon.toFixed(7)},${p.lat.toFixed(7)},${p.elev.toFixed(2)}`)
  })
  download(`${props.project.code || 'geoforge'}-gis.csv`, lines.join('\n'), 'text/csv;charset=utf-8')
  toast('CSV 已导出', 'ok')
}
</script>

<template>
  <aside class="gis-panel">
    <header class="gis-head">
      <div>
        <p class="gis-head__eyebrow mono">GIS TOOLS</p>
        <h3 class="gis-head__title">空间工具台</h3>
      </div>
      <button class="gis-head__close" type="button" title="关闭" @click="emit('close')">×</button>
    </header>

    <div class="gis-body scroll-thin">
      <section class="sec">
        <h4 class="sec__title">坐标与定位</h4>
        <div class="crs-card">
          <div class="crs-card__row">
            <span>坐标参考</span>
            <b class="mono">{{ crs?.short ?? project.crs }}</b>
          </div>
          <div class="crs-card__row">
            <span>投影</span>
            <b class="mono">{{ crs?.epsg ?? 'EPSG:4326' }} · 米制</b>
          </div>
        </div>

        <div class="coord">
          <div class="coord__row">
            <span>经度</span>
            <b class="mono">{{ pick ? `${pick.lon.toFixed(6)}°` : '—' }}</b>
          </div>
          <div class="coord__row">
            <span>纬度</span>
            <b class="mono">{{ pick ? `${pick.lat.toFixed(6)}°` : '—' }}</b>
          </div>
          <div class="coord__row">
            <span>高程</span>
            <b class="mono">{{ pick ? `${pick.elev.toFixed(1)} m` : '—' }}</b>
          </div>
          <p class="coord__dms mono">{{ pick ? `${fmtDms(pick.lon, false)} ${fmtDms(pick.lat, true)}` : '将光标移到地形上拾取坐标' }}</p>
        </div>

        <div class="btn-row">
          <button class="btn btn--sm" type="button" :disabled="!pick" @click="copyCoord">复制坐标</button>
          <button class="btn btn--sm" type="button" @click="emit('reset-camera')">定位项目中心</button>
        </div>
      </section>

      <section class="sec">
        <h4 class="sec__title">地形量算</h4>
        <div class="seg">
          <button
            v-for="item in measureModes"
            :key="item.k"
            class="seg__btn"
            :class="{ 'is-on': mode === item.k }"
            type="button"
            @click="mode = item.k"
          >
            {{ item.l }}
          </button>
        </div>
        <p class="tip mono">在地形上移动光标，点击「记录当前点」（{{ points.length }}/{{ maxPoints }}）</p>
        <div class="btn-row">
          <button class="btn btn--sm btn--primary" type="button" :disabled="!pick" @click="recordPoint">
            记录当前点
          </button>
          <button class="btn btn--sm" type="button" :disabled="!points.length" @click="undoPoint">撤销</button>
          <button class="btn btn--sm btn--ghost" type="button" :disabled="!points.length" @click="clearPoints">清空</button>
        </div>

        <div v-if="measureResult.length" class="result">
          <div v-for="r in measureResult" :key="r.label" class="result__row">
            <span>{{ r.label }}</span>
            <b class="mono">{{ r.value }}</b>
          </div>
          <p class="result__mode mono">{{ modeLabel[mode] }}量算 · WGS84 球面近似</p>
        </div>
        <p v-else class="tip">切换量算模式会清空已记录的点。</p>
      </section>

      <section class="sec">
        <h4 class="sec__title">空间分析</h4>
        <div class="analysis">
          <div class="analysis__head">
            <span>挖填方估算</span>
            <span class="mono">{{ fmtNumber(project.areaSqKm, 2) }} km²</span>
          </div>
          <div class="field-inline">
            <span>设计标高</span>
            <span class="field-inline__box">
              <input v-model.number="designElev" class="field-inline__input" type="number" step="1" />
              <i class="mono">m</i>
            </span>
          </div>
          <button class="btn btn--sm btn--block" type="button" @click="runCutFill">计算挖填方</button>
          <div v-if="cutFill" class="result result--tight">
            <div class="result__row"><span>挖方</span><b class="mono">{{ fmtNumber(cutFill.cut) }} m³</b></div>
            <div class="result__row"><span>填方</span><b class="mono">{{ fmtNumber(cutFill.fill) }} m³</b></div>
          </div>
        </div>

        <div class="analysis">
          <div class="analysis__head">
            <span>淹没范围估算</span>
            <span class="mono">按地形起伏</span>
          </div>
          <div class="field-inline">
            <span>水位高程</span>
            <span class="field-inline__box">
              <input v-model.number="waterLevel" class="field-inline__input" type="number" step="1" />
              <i class="mono">m</i>
            </span>
          </div>
          <button class="btn btn--sm btn--block" type="button" @click="runFlood">计算淹没范围</button>
          <div v-if="flood" class="result result--tight">
            <div class="result__row"><span>淹没面积</span><b class="mono">{{ fmtNumber(flood.areaSqKm, 2) }} km²</b></div>
            <div class="result__row"><span>占项目范围</span><b class="mono">{{ fmtNumber(flood.ratio * 100, 1) }}%</b></div>
          </div>
        </div>
      </section>

      <section class="sec">
        <h4 class="sec__title">图层</h4>
        <div class="row">
          <span>等高线</span>
          <button class="switch" :class="{ 'is-on': contours }" type="button" @click="emit('toggle-contours')" />
        </div>
        <div class="row">
          <span>卫星影像</span>
          <span class="row__meta mono">
            {{ imageryState === 'loading' ? '镶嵌中' : imageryState === 'failed' ? '不可用' : imageryState === 'idle' ? '未加载' : '已加载' }}
          </span>
          <button
            class="switch"
            :class="{ 'is-on': imageryOn }"
            type="button"
            :disabled="imageryState === 'failed' || imageryState === 'loading'"
            @click="emit('toggle-imagery')"
          />
        </div>
        <p class="tip">图层显示与左侧「地形 / 视图」面板共用同一状态。</p>
      </section>

      <section class="sec">
        <h4 class="sec__title">成果导出</h4>
        <div class="export">
          <button class="btn btn--sm" type="button" @click="exportGeoJson">GeoJSON</button>
          <button class="btn btn--sm" type="button" @click="exportKml">KML</button>
          <button class="btn btn--sm" type="button" @click="exportCsv">CSV</button>
        </div>
        <p class="tip">导出量算点与项目范围，坐标采用 WGS84 经纬度。</p>
      </section>
    </div>

    <footer class="gis-foot mono">
      <span>{{ project.code }} · {{ project.name }}</span>
      <span>{{ points.length }} 个采样点</span>
    </footer>
  </aside>
</template>

<style scoped>
.gis-panel {
  position: absolute;
  top: 56px;
  right: 14px;
  bottom: 14px;
  z-index: 19;
  width: 332px;
  display: flex;
  flex-direction: column;
  border: 1px solid rgba(148, 178, 208, 0.18);
  border-radius: 4px;
  background: rgba(8, 12, 16, 0.94);
  backdrop-filter: blur(12px);
  color: var(--text);
  overflow: hidden;
}
.gis-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px 10px;
  border-bottom: 1px solid var(--line);
}
.gis-head__eyebrow {
  margin: 0;
  font-size: 8px;
  letter-spacing: 0.2em;
  color: var(--muted-2);
}
.gis-head__title {
  margin: 3px 0 0;
  font-size: 14px;
  font-weight: 500;
  letter-spacing: 0.02em;
}
.gis-head__close {
  flex: none;
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  font-size: 17px;
  line-height: 1;
  color: var(--muted);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 2px;
  cursor: pointer;
}
.gis-head__close:hover {
  color: var(--text);
  border-color: var(--line);
}
.gis-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 0 10px;
}
.sec {
  padding: 12px 14px 0;
  margin-top: 10px;
  border-top: 1px solid var(--line-soft);
}
.sec:first-of-type {
  margin-top: 6px;
  border-top: none;
}
.sec__title {
  margin: 0 0 8px;
  font-family: var(--font-mono);
  font-size: 9px;
  font-weight: 400;
  letter-spacing: 0.18em;
  color: var(--muted-2);
}

.crs-card {
  padding: 7px 9px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.02);
}
.crs-card__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 22px;
  font-size: 10.5px;
  color: var(--muted-2);
}
.crs-card__row b {
  font-weight: 400;
  font-size: 9.5px;
  color: var(--text-dim);
  text-align: right;
}

.coord {
  margin-top: 7px;
  padding: 7px 9px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.02);
}
.coord__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 22px;
  font-size: 10.5px;
  color: var(--muted-2);
}
.coord__row b {
  font-weight: 400;
  font-size: 11px;
  color: var(--accent);
}
.coord__dms {
  margin: 5px 0 0;
  padding-top: 5px;
  border-top: 1px dashed var(--line-soft);
  font-size: 8.5px;
  line-height: 1.5;
  color: var(--muted-2);
}

.btn-row {
  display: flex;
  gap: 5px;
  margin-top: 8px;
}
.btn-row .btn {
  flex: 1;
  padding: 0 6px;
  white-space: nowrap;
}

.seg {
  display: flex;
  gap: 2px;
}
.seg__btn {
  flex: 1;
  height: 26px;
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--muted);
  background: rgba(255, 255, 255, 0.02);
  border: 1px solid var(--line);
  cursor: pointer;
}
.seg__btn:first-child {
  border-radius: 2px 0 0 2px;
}
.seg__btn:last-child {
  border-radius: 0 2px 2px 0;
}
.seg__btn.is-on {
  color: var(--accent);
  border-color: rgba(242, 163, 60, 0.42);
  background: rgba(242, 163, 60, 0.08);
}

.tip {
  margin: 7px 0;
  font-size: 10px;
  line-height: 1.6;
  color: var(--muted-2);
}
.tip.mono {
  font-size: 8.8px;
  line-height: 1.5;
}

.btn--block {
  width: 100%;
  margin-top: 6px;
}

.result {
  margin-top: 8px;
  padding: 7px 9px;
  border: 1px solid rgba(242, 163, 60, 0.28);
  border-radius: 2px;
  background: rgba(242, 163, 60, 0.06);
}
.result--tight {
  margin-top: 6px;
  padding: 6px 8px;
}
.result__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 22px;
  font-size: 10.5px;
  color: var(--text-dim);
}
.result__row b {
  font-weight: 400;
  color: var(--accent);
}
.result__mode {
  margin: 5px 0 0;
  font-size: 8px;
  color: var(--muted-2);
}

.analysis {
  padding: 8px 9px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.02);
}
.analysis + .analysis {
  margin-top: 7px;
}
.analysis__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  font-size: 10.5px;
  color: var(--text-dim);
}
.analysis__head .mono {
  font-size: 8.5px;
  color: var(--muted-2);
}
.field-inline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 26px;
  font-size: 10.5px;
  color: var(--muted-2);
}
.field-inline__box {
  display: flex;
  align-items: center;
  gap: 4px;
}
.field-inline__input {
  width: 66px;
  height: 24px;
  padding: 0 6px;
  text-align: right;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--accent);
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid var(--line);
  border-radius: 2px;
}
.field-inline__input:focus {
  outline: none;
  border-color: rgba(242, 163, 60, 0.55);
}
.field-inline__box i {
  font-style: normal;
  font-size: 9px;
  color: var(--muted-2);
}

.row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  font-size: 11.5px;
  color: var(--text-dim);
}
.row > span:first-child {
  flex: 1;
}
.row__meta {
  font-size: 8.5px;
  color: var(--muted-2);
}

.export {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}
.export .btn {
  padding: 0 4px;
}

.gis-foot {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  border-top: 1px solid var(--line);
  font-size: 8.5px;
  color: var(--muted-2);
  background: rgba(8, 12, 16, 0.98);
}
.gis-foot span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 900px) {
  .gis-panel {
    width: 300px;
  }
}
</style>
