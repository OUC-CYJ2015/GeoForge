<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import { APP_CONFIG } from '@/config/app'
import type { Extent, TerrainParams } from '@/types'
import MapCanvas from '@/components/MapCanvas.vue'
import { toast } from '@/lib/toast'
import {
  extentAreaSqKm,
  extentCenter,
  extentFromCenterSize,
  extentHeightKm,
  extentWidthKm,
  fmtArea,
  fmtDms,
} from '@/lib/geo'
import { CRS_LIST, centralMeridian, crsById, projectToMeters, zoneForLon } from '@/lib/crs'
import { countTiles } from '@/lib/api'

const route = useRoute()
const router = useRouter()
const store = useProjectsStore()
const mapRef = ref<InstanceType<typeof MapCanvas> | null>(null)

const id = computed(() => String(route.params.id))
const project = computed(() => store.byId(id.value))

const draft = reactive({
  name: '',
  subtitle: '',
  crs: 'wgs84',
  zone: 0 as number | null,
  extent: { west: 0, south: 0, east: 0, north: 0 } as Extent,
  params: {
    demLevel: 12,
    imageLevel: 16,
    includeImagery: true,
    threads: 4,
    mesh: { maxErrorMeters: 0, minAngleDeg: 15, maxEdgeMeters: 30, quantizeBits: 15 },
  } as TerrainParams,
  baseElevation: 1200,
  relief: 520,
})

const advancedOpen = ref(false)

// 先同步填入草稿，保证子组件（地图）首次挂载就能拿到有效范围
store.init()
resetFromProject()

function resetFromProject() {
  const p = project.value
  if (!p) return
  draft.name = p.name
  draft.subtitle = p.subtitle
  draft.crs = p.crs
  draft.zone = p.zone
  draft.extent = { ...p.extent }
  draft.params = JSON.parse(JSON.stringify(p.params))
  draft.baseElevation = p.baseElevation
  draft.relief = p.relief
}

onMounted(() => {
  store.init()
  if (!project.value) {
    toast('项目不存在或已删除', 'error')
    router.replace({ name: 'library' })
    return
  }
  resetFromProject()
})

watch(id, () => resetFromProject())

const crs = computed(() => crsById(draft.crs))
const areaSqKm = computed(() => extentAreaSqKm(draft.extent))
const widthKm = computed(() => extentWidthKm(draft.extent))
const heightKm = computed(() => extentHeightKm(draft.extent))
const center = computed(() => extentCenter(draft.extent))
const terrainTiles = computed(() => countTiles(draft.extent, draft.params.demLevel))
const imageryTiles = computed(() =>
  draft.params.includeImagery ? countTiles(draft.extent, draft.params.imageLevel) : 0,
)
const projectedCenter = computed(() => {
  if (!crs.value.projection) {
    return `${center.value[0].toFixed(5)}°, ${center.value[1].toFixed(5)}°`
  }
  const p = projectToMeters(center.value[0], center.value[1], crs.value, draft.zone ?? 0)
  return `E ${p.x.toFixed(2)} / N ${p.y.toFixed(2)} m`
})
const zoneText = computed(() => {
  if (!crs.value.projection) return '—'
  return `${draft.zone ?? 0} 带 · 中央子午线 ${centralMeridian(crs.value, draft.zone ?? 0)}°`
})

const dirty = computed(() => {
  const p = project.value
  if (!p) return false
  return (
    p.name !== draft.name ||
    p.subtitle !== draft.subtitle ||
    p.crs !== draft.crs ||
    p.zone !== draft.zone ||
    JSON.stringify(p.extent) !== JSON.stringify(draft.extent) ||
    JSON.stringify(p.params) !== JSON.stringify(draft.params) ||
    p.baseElevation !== draft.baseElevation ||
    p.relief !== draft.relief
  )
})

watch(
  () => [draft.extent.west, draft.crs],
  () => {
    if (crs.value.needsZone && draft.zone === null) draft.zone = zoneForLon(draft.extent.west, crs.value)
  },
)

function onCrsChange() {
  if (crs.value.needsZone) draft.zone = zoneForLon(center.value[0], crs.value)
  else draft.zone = null
}

function onExtentUpdate(v: Extent) {
  draft.extent = { ...v }
}

function setEdge(edge: 'west' | 'east' | 'south' | 'north', raw: string) {
  const v = Number(raw)
  if (!Number.isFinite(v)) return
  const next = { ...draft.extent, [edge]: v }
  if (edge === 'west' && next.west >= next.east) next.west = next.east - 0.001
  if (edge === 'east' && next.east <= next.west) next.east = next.west + 0.001
  if (edge === 'south' && next.south >= next.north) next.south = next.north - 0.001
  if (edge === 'north' && next.north <= next.south) next.north = next.south + 0.001
  next.west = Number(next.west.toFixed(5))
  next.east = Number(next.east.toFixed(5))
  next.south = Number(next.south.toFixed(5))
  next.north = Number(next.north.toFixed(5))
  draft.extent = next
}

function applySize(width: number, height: number) {
  draft.extent = extentFromCenterSize(center.value, width, height)
}

function recenter(lon: number, lat: number) {
  draft.extent = extentFromCenterSize([lon, lat], widthKm.value, heightKm.value)
}

function save(silent = false) {
  if (!project.value) return false
  if (!draft.name.trim()) {
    toast('项目名称不能为空', 'error')
    return false
  }
  store.update(id.value, {
    name: draft.name.trim(),
    subtitle: draft.subtitle.trim(),
    crs: draft.crs,
    zone: crs.value.needsZone ? draft.zone : null,
    extent: { ...draft.extent },
    params: JSON.parse(JSON.stringify(draft.params)),
    baseElevation: Math.round(draft.baseElevation),
    relief: Math.round(draft.relief),
  })
  if (!silent) toast('范围与坐标系已保存', 'ok')
  return true
}

async function download() {
  if (!save(true)) return
  await store.startDownload(id.value)
  toast('已提交地形下载任务', 'ok')
  router.push({ name: 'scene', params: { id: id.value } })
}

function openScene() {
  if (dirty.value) save(true)
  router.push({ name: 'scene', params: { id: id.value } })
}

const presets = [
  { label: '5 × 5 km', w: 5, h: 5 },
  { label: '10 × 8 km', w: 10, h: 8 },
  { label: '20 × 15 km', w: 20, h: 15 },
  { label: '40 × 30 km', w: 40, h: 30 },
]
</script>

<template>
  <div v-if="project" class="setup">
    <header class="setup__bar">
      <button class="back" @click="router.push({ name: 'library' })">
        <span>←</span> {{ APP_CONFIG.shortName }}
      </button>
      <div class="setup__ident">
        <span class="eyebrow mono">{{ project.code }}</span>
        <h1 class="display setup__title">{{ draft.name || project.name }}</h1>
      </div>
      <div class="setup__bar-right">
        <span class="chip" :class="project.status === 'ready' ? 'chip--ok' : project.status === 'downloading' ? 'chip--warn' : 'chip--muted'">
          <span class="dot" />{{
            project.status === 'ready' ? '地形就绪' : project.status === 'downloading' ? `下载中 ${project.progress}%` : '草稿'
          }}
        </span>
        <div class="top__nav">
          <router-link class="top__nav-link" :to="{ name: 'drawings', params: { id: project.id } }">图纸</router-link>
          <router-link class="top__nav-link" :to="{ name: 'models', params: { id: project.id } }">模型</router-link>
          <router-link class="top__nav-link" :to="{ name: 'simulation', params: { id: project.id } }">仿真</router-link>
          <router-link class="top__nav-link" :to="{ name: 'safety', params: { id: project.id } }">安全</router-link>
        </div>
        <button class="btn" @click="openScene">三维场景</button>
        <button class="btn btn--primary" @click="download">
          {{ project.status === 'ready' ? '重新下载' : '下载地形与影像' }}
        </button>
      </div>
    </header>

    <div v-if="project.status === 'downloading'" class="setup__job">
      <span class="setup__job-label mono">{{ project.message }}</span>
      <div class="setup__job-track"><span :style="{ width: `${project.progress}%` }" /></div>
      <span class="setup__job-pct num">{{ project.progress }}%</span>
    </div>

    <div class="setup__body">
      <aside class="setup__side scroll-thin">
        <section class="side-block">
          <div class="section-title">项目信息</div>
          <div class="field">
            <label class="field__label">名称</label>
            <input v-model="draft.name" class="input input--text" maxlength="40" />
          </div>
          <div class="field">
            <label class="field__label">副标题</label>
            <input v-model="draft.subtitle" class="input input--text" maxlength="60" />
          </div>
        </section>

        <section class="side-block">
          <div class="section-title">坐标系</div>
          <div class="field">
            <label class="field__label">坐标参考系</label>
            <select v-model="draft.crs" class="input" @change="onCrsChange">
              <option v-for="c in CRS_LIST" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
            <p class="field__hint">{{ crs.note }}</p>
          </div>
          <div v-if="crs.needsZone" class="field">
            <label class="field__label">投影分带</label>
            <div class="row2">
              <input v-model.number="draft.zone" class="input" type="number" min="1" max="60" />
              <span class="inline-readout mono">{{ zoneText }}</span>
            </div>
          </div>
          <p v-if="crs.requiresHelmert" class="warn-note">
            该坐标系需项目七参数才能严谨换算，当前仅按椭球做高斯投影近似，成果不可直接用于施工放样。
          </p>
        </section>

        <section class="side-block">
          <div class="section-title">范围（WGS84 经纬度）</div>
          <div class="coord-grid">
            <div class="field">
              <label class="field__label">西 W</label>
              <input
                class="input"
                type="number"
                step="0.001"
                :value="draft.extent.west.toFixed(5)"
                @change="setEdge('west', ($event.target as HTMLInputElement).value)"
              />
            </div>
            <div class="field">
              <label class="field__label">东 E</label>
              <input
                class="input"
                type="number"
                step="0.001"
                :value="draft.extent.east.toFixed(5)"
                @change="setEdge('east', ($event.target as HTMLInputElement).value)"
              />
            </div>
            <div class="field">
              <label class="field__label">南 S</label>
              <input
                class="input"
                type="number"
                step="0.001"
                :value="draft.extent.south.toFixed(5)"
                @change="setEdge('south', ($event.target as HTMLInputElement).value)"
              />
            </div>
            <div class="field">
              <label class="field__label">北 N</label>
              <input
                class="input"
                type="number"
                step="0.001"
                :value="draft.extent.north.toFixed(5)"
                @change="setEdge('north', ($event.target as HTMLInputElement).value)"
              />
            </div>
          </div>

          <div class="size-row">
            <div class="field">
              <label class="field__label">东西 (km)</label>
              <input
                :value="widthKm.toFixed(2)"
                class="input"
                type="number"
                step="0.5"
                min="0.5"
                @change="applySize(Number(($event.target as HTMLInputElement).value), heightKm)"
              />
            </div>
            <div class="field">
              <label class="field__label">南北 (km)</label>
              <input
                :value="heightKm.toFixed(2)"
                class="input"
                type="number"
                step="0.5"
                min="0.5"
                @change="applySize(widthKm, Number(($event.target as HTMLInputElement).value))"
              />
            </div>
          </div>

          <div class="field">
            <label class="field__label">中心点</label>
            <div class="row2">
              <input
                class="input"
                type="number"
                step="0.001"
                :value="center[0].toFixed(4)"
                @change="recenter(Number(($event.target as HTMLInputElement).value), center[1])"
              />
              <input
                class="input"
                type="number"
                step="0.001"
                :value="center[1].toFixed(4)"
                @change="recenter(center[0], Number(($event.target as HTMLInputElement).value))"
              />
            </div>
          </div>

          <div class="presets">
            <button
              v-for="p in presets"
              :key="p.label"
              class="preset"
              @click="applySize(p.w, p.h)"
            >
              {{ p.label }}
            </button>
          </div>
        </section>

        <section class="side-block">
          <div class="section-title">地形数据</div>
          <div class="row2">
            <div class="field">
              <label class="field__label">高程层级</label>
              <select v-model.number="draft.params.demLevel" class="input">
                <option v-for="z in [9, 10, 11, 12, 13, 14, 15]" :key="z" :value="z">Z{{ z }}</option>
              </select>
            </div>
            <div class="field">
              <label class="field__label">线程</label>
              <select v-model.number="draft.params.threads" class="input">
                <option v-for="t in [2, 4, 8, 16]" :key="t" :value="t">{{ t }} 线程</option>
              </select>
            </div>
          </div>

          <label class="toggle-row">
            <span>下载卫星影像</span>
            <button
              class="switch"
              :class="{ 'is-on': draft.params.includeImagery }"
              @click.prevent="draft.params.includeImagery = !draft.params.includeImagery"
            />
          </label>

          <div v-if="draft.params.includeImagery" class="field">
            <label class="field__label">影像层级</label>
            <select v-model.number="draft.params.imageLevel" class="input">
              <option v-for="z in [13, 14, 15, 16, 17, 18, 19]" :key="z" :value="z">Z{{ z }}</option>
            </select>
          </div>

          <div class="row2">
            <div class="field">
              <label class="field__label">基准高程 (m)</label>
              <input v-model.number="draft.baseElevation" class="input" type="number" step="50" />
            </div>
            <div class="field">
              <label class="field__label">起伏 (m)</label>
              <input v-model.number="draft.relief" class="input" type="number" step="50" />
            </div>
          </div>

          <button class="advanced-toggle" @click="advancedOpen = !advancedOpen">
            {{ advancedOpen ? '收起网格参数' : '展开网格参数' }}
            <span>{{ advancedOpen ? '−' : '+' }}</span>
          </button>
          <div v-if="advancedOpen" class="advanced">
            <div class="row2">
              <div class="field">
                <label class="field__label">最大误差 (m)</label>
                <input v-model.number="draft.params.mesh.maxErrorMeters" class="input" type="number" />
              </div>
              <div class="field">
                <label class="field__label">最小角度 (°)</label>
                <input v-model.number="draft.params.mesh.minAngleDeg" class="input" type="number" />
              </div>
              <div class="field">
                <label class="field__label">最大边长 (m)</label>
                <input v-model.number="draft.params.mesh.maxEdgeMeters" class="input" type="number" />
              </div>
              <div class="field">
                <label class="field__label">量化位数</label>
                <input v-model.number="draft.params.mesh.quantizeBits" class="input" type="number" />
              </div>
            </div>
          </div>
        </section>

        <section class="side-block side-block--facts">
          <div class="section-title">工程量预估</div>
          <div class="kv"><span class="kv__k">覆盖面积</span><span class="kv__v">{{ fmtArea(areaSqKm) }}</span></div>
          <div class="kv"><span class="kv__k">地形瓦片</span><span class="kv__v">{{ terrainTiles.toLocaleString('zh-CN') }} 片</span></div>
          <div class="kv"><span class="kv__k">影像瓦片</span><span class="kv__v">{{ imageryTiles.toLocaleString('zh-CN') }} 片</span></div>
          <div class="kv"><span class="kv__k">数据源</span><span class="kv__v">{{ project.source === 'service' ? 'geoforge-service' : '本地演示高程' }}</span></div>
          <p v-if="!store.serviceOnline" class="warn-note">
            geoforge-service 未连接：提交的下载任务将以浏览器本地演示数据完成，瓦片数量为按层级估算值。
            启动服务后重新下载即可接入真实 DEM 与影像。
          </p>
        </section>
      </aside>

      <section class="setup__map">
        <MapCanvas
          ref="mapRef"
          :extent="draft.extent"
          interactive
          :show-handles="true"
          @update:extent="onExtentUpdate"
        />

        <div class="hud hud--tl">
          <p class="eyebrow">范围</p>
          <p class="hud__big num">{{ widthKm.toFixed(2) }} × {{ heightKm.toFixed(2) }} <span>km</span></p>
          <p class="hud__sub">{{ fmtArea(areaSqKm) }}</p>
        </div>

        <div class="hud hud--tr">
          <button class="btn btn--sm" @click="mapRef?.fit()">适配范围</button>
          <span class="hud__hint mono">滚轮缩放 · 拖拽四至</span>
        </div>

        <div class="hud hud--bl">
          <div class="hud__row"><span class="k">西北</span><span class="v mono">{{ fmtDms(draft.extent.west, false) }} / {{ fmtDms(draft.extent.north, true) }}</span></div>
          <div class="hud__row"><span class="k">东南</span><span class="v mono">{{ fmtDms(draft.extent.east, false) }} / {{ fmtDms(draft.extent.south, true) }}</span></div>
          <div class="hud__row"><span class="k">中心</span><span class="v mono">{{ center[0].toFixed(5) }}°, {{ center[1].toFixed(5) }}°</span></div>
        </div>

        <div class="hud hud--br">
          <p class="eyebrow">{{ crs.short }} · {{ crs.epsg }}</p>
          <p class="hud__sub mono">{{ zoneText }}</p>
          <p class="hud__coord mono">{{ projectedCenter }}</p>
        </div>
      </section>
    </div>

    <footer class="setup__foot">
      <div class="setup__foot-left">
        <span class="mono">WGS84 存储 · {{ crs.short }} 出图</span>
        <span v-if="dirty" class="dirty-dot">未保存的修改</span>
        <span v-else class="mono saved">已同步</span>
      </div>
      <div class="setup__foot-right">
        <button class="btn" :disabled="!dirty" @click="save()">保存</button>
        <button class="btn btn--primary" @click="download">
          {{ project.status === 'ready' ? '重新下载地形' : '下载地形与影像' }}
        </button>
      </div>
    </footer>
  </div>

  <div v-else class="loading">
    <span class="mono">正在装载项目…</span>
  </div>
</template>

<style scoped>
.setup {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 620px;
}

.setup__bar {
  display: flex;
  align-items: center;
  gap: 22px;
  padding: 16px 30px;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(180deg, rgba(10, 15, 20, 0.95), rgba(8, 12, 16, 0.9));
}
.back {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  color: var(--muted);
  text-transform: uppercase;
  transition: color 0.16s;
}
.back:hover {
  color: var(--text);
}
.setup__ident {
  flex: 1;
  min-width: 0;
}
.setup__title {
  font-size: 26px;
  margin: 2px 0 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.setup__bar-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.setup__job {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 9px 30px;
  border-bottom: 1px solid var(--line);
  background: rgba(242, 163, 60, 0.05);
  font-size: 11px;
}
.setup__job-label {
  letter-spacing: 0.08em;
  color: var(--accent);
  min-width: 190px;
}
.setup__job-track {
  flex: 1;
  height: 3px;
  background: rgba(255, 255, 255, 0.07);
}
.setup__job-track span {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.4s linear;
}
.setup__job-pct {
  font-size: 11px;
  color: var(--text-dim);
  width: 42px;
  text-align: right;
}

.setup__body {
  flex: 1;
  display: grid;
  grid-template-columns: 372px minmax(0, 1fr);
  min-height: 0;
}

.setup__side {
  border-right: 1px solid var(--line);
  overflow-y: auto;
  padding: 20px 20px 28px;
  background: rgba(10, 15, 20, 0.55);
}
.side-block {
  padding-bottom: 20px;
  margin-bottom: 20px;
  border-bottom: 1px dashed rgba(148, 178, 208, 0.12);
}
.side-block:last-child {
  border-bottom: none;
}
.side-block > .field + .field,
.side-block > .field + .row2,
.side-block > .row2 + .field,
.side-block > .row2 + .row2,
.side-block > .field + .toggle-row,
.side-block > .toggle-row + .field,
.side-block > .field + .advanced-toggle {
  margin-top: 12px;
}
.side-block--facts .kv {
  padding: 5px 0;
}
.row2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.coord-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.size-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-top: 12px;
}
.inline-readout {
  display: flex;
  align-items: center;
  font-size: 9.5px;
  color: var(--muted-2);
  letter-spacing: 0.04em;
}
.presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 12px;
}
.preset {
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  color: var(--muted);
  border: 1px solid var(--line);
  padding: 3px 8px;
  border-radius: 2px;
  transition: all 0.16s;
}
.preset:hover {
  color: var(--accent);
  border-color: rgba(242, 163, 60, 0.5);
}
.toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-dim);
  cursor: pointer;
  padding: 4px 0;
}
.warn-note {
  font-size: 11px;
  line-height: 1.6;
  color: #f2a33c;
  border-left: 2px solid rgba(242, 163, 60, 0.5);
  padding-left: 9px;
  margin: 10px 0 0;
}
.advanced-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  margin-top: 12px;
  padding: 6px 0;
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.12em;
  color: var(--muted);
  border-top: 1px dashed rgba(148, 178, 208, 0.12);
}
.advanced-toggle:hover {
  color: var(--text);
}
.advanced {
  margin-top: 10px;
}

.setup__map {
  position: relative;
  min-height: 0;
  overflow: hidden;
}
.hud {
  position: absolute;
  pointer-events: none;
  font-size: 11px;
}
.hud--tl {
  top: 18px;
  left: 20px;
  background: rgba(8, 12, 16, 0.72);
  backdrop-filter: blur(8px);
  border: 1px solid var(--line);
  padding: 12px 16px;
  border-radius: 2px;
}
.hud__big {
  margin: 4px 0 0;
  font-size: 24px;
  color: var(--text);
  letter-spacing: -0.02em;
}
.hud__big span {
  font-size: 11px;
  color: var(--muted);
}
.hud__sub {
  margin: 2px 0 0;
  color: var(--muted);
  font-size: 10.5px;
}
.hud--tr {
  top: 18px;
  right: 20px;
  display: flex;
  align-items: center;
  gap: 10px;
  pointer-events: auto;
}
.hud__hint {
  font-size: 9px;
  letter-spacing: 0.1em;
  color: var(--muted-2);
  background: rgba(8, 12, 16, 0.6);
  padding: 4px 8px;
  border: 1px solid var(--line-soft);
}
.hud--bl {
  left: 20px;
  bottom: 18px;
  background: rgba(8, 12, 16, 0.72);
  backdrop-filter: blur(8px);
  border: 1px solid var(--line);
  padding: 10px 14px;
  border-radius: 2px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.hud__row {
  display: flex;
  align-items: baseline;
  gap: 14px;
}
.hud__row .k {
  color: var(--muted-2);
  font-size: 9.5px;
  letter-spacing: 0.12em;
  width: 34px;
}
.hud__row .v {
  font-size: 10.5px;
  color: var(--text-dim);
}
.hud--br {
  right: 20px;
  bottom: 18px;
  text-align: right;
  background: rgba(8, 12, 16, 0.72);
  backdrop-filter: blur(8px);
  border: 1px solid var(--line);
  padding: 10px 14px;
  border-radius: 2px;
}
.hud__coord {
  margin: 2px 0 0;
  font-size: 10.5px;
  color: var(--text-dim);
}

.setup__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 30px;
  border-top: 1px solid var(--line);
  background: rgba(8, 12, 16, 0.92);
}
.setup__foot-left {
  display: flex;
  align-items: center;
  gap: 16px;
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--muted-2);
}
.dirty-dot {
  color: var(--accent);
}
.dirty-dot::before {
  content: '';
  display: inline-block;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--accent);
  margin-right: 6px;
  vertical-align: middle;
}
.saved {
  color: var(--muted-2);
}
.setup__foot-right {
  display: flex;
  gap: 10px;
}

.loading {
  height: 100vh;
  display: grid;
  place-items: center;
  color: var(--muted-2);
  font-size: 11px;
  letter-spacing: 0.2em;
}

@media (max-width: 1080px) {
  .setup__body {
    grid-template-columns: 1fr;
    grid-template-rows: auto 380px;
    overflow: auto;
  }
  .setup__side {
    border-right: none;
    border-bottom: 1px solid var(--line);
  }
  .hud--bl,
  .hud--br {
    display: none;
  }
}
</style>
