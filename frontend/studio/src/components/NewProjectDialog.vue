<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import { MODE_HOME_ROUTE } from '@/stores/system'
import type { Extent, Project, TerrainParams } from '@/types'
import MapCanvas from '@/components/MapCanvas.vue'
import TerrainDownloadFields from '@/components/TerrainDownloadFields.vue'
import { toast } from '@/lib/toast'
import { extentAreaSqKm, extentCenter, extentFromCenterSize, extentHeightKm, extentWidthKm, fmtArea } from '@/lib/geo'
import { CRS_LIST, crsById, zoneForLon } from '@/lib/crs'
import { extentFromKml } from '@/lib/kml'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ (e: 'update:open', v: boolean): void; (e: 'created', p: Project): void }>()

const router = useRouter()
const store = useProjectsStore()
const error = ref('')
const map = ref<InstanceType<typeof MapCanvas>>()
const kmlInput = ref<HTMLInputElement>()
const selectedExtent = ref<Extent>()
const drawing = ref(false)
let importRevision = 0

const form = reactive({
  name: '',
  subtitle: '',
  lon: 100.352,
  lat: 38.421,
  widthKm: 16,
  heightKm: 12,
  crs: 'cgcs2000_gk',
  zone: 33,
  baseElevation: 2600,
  relief: 900,
  demLevel: 12,
  imageLevel: 16,
  includeImagery: true,
  mapSource: 'ArcGIS' as TerrainParams['mapSource'],
  threads: 4,
})

const crs = computed(() => crsById(form.crs))
const draftExtent = computed(() => selectedExtent.value ?? extentFromCenterSize([form.lon, form.lat], form.widthKm, form.heightKm))
const draftArea = computed(() => extentAreaSqKm(draftExtent.value))

watch(
  () => props.open,
  (open) => {
    if (!open) {
      drawing.value = false
      importRevision++
      return
    }
    error.value = ''
    if (!form.name) {
      form.name = `地形项目 ${String(store.projects.length + 1).padStart(2, '0')}`
      form.subtitle = ''
    }
  },
)

watch(
  () => [form.lon, form.crs],
  () => {
    if (crs.value.needsZone) form.zone = zoneForLon(form.lon, crs.value)
  },
  { immediate: true },
)

function close() {
  emit('update:open', false)
}

function onKey(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !props.open) return
  if (drawing.value) drawing.value = false
  else close()
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

function setExtent(extent: Extent) {
  importRevision++
  selectedExtent.value = extent
  const [lon, lat] = extentCenter(extent)
  form.lon = Number(lon.toFixed(6))
  form.lat = Number(lat.toFixed(6))
  form.widthKm = Number(extentWidthKm(extent).toFixed(3))
  form.heightKm = Number(extentHeightKm(extent).toFixed(3))
  drawing.value = false
  error.value = ''
}

async function fitMap() {
  await nextTick()
  map.value?.fit()
}

function editCoordinates() {
  importRevision++
  selectedExtent.value = undefined
  error.value = ''
  void fitMap()
}

async function importKml(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const revision = ++importRevision
  try {
    const extent = extentFromKml(await file.text())
    if (revision !== importRevision || !props.open) return
    setExtent(extent)
    await fitMap()
  } catch (cause) {
    if (revision === importRevision && props.open) {
      error.value = cause instanceof Error ? cause.message : '读取 KML 文件失败'
    }
  }
}

function submit(destination: 'project' | 'setup') {
  if (!form.name.trim()) {
    error.value = '请填写项目名称'
    return
  }
  const extent = draftExtent.value
  if (![form.lon, form.lat, form.widthKm, form.heightKm].every(Number.isFinite) ||
      Math.abs(form.lon) > 180 || Math.abs(form.lat) > 85 ||
      extent.west < -180 || extent.east > 180 || extent.east <= extent.west ||
      extent.south < -85 || extent.north > 85 || extent.north <= extent.south) {
    error.value = '请设置有效的地图范围（纬度 ±85°，范围不能跨越日期变更线）'
    return
  }
  const width = selectedExtent.value ? extentWidthKm(extent) : form.widthKm
  const height = selectedExtent.value ? extentHeightKm(extent) : form.heightKm
  if (Math.min(width, height) < 0.5 || Math.max(width, height) > 200) {
    error.value = '范围宽度和高度均需在 0.5–200 km 之间'
    return
  }
  const project = store.create({
    name: form.name.trim(),
    subtitle: form.subtitle.trim() || '新建项目',
    center: [form.lon, form.lat],
    widthKm: form.widthKm,
    heightKm: form.heightKm,
    extent,
    crs: form.crs,
    zone: crs.value.needsZone ? form.zone : null,
    params: {
      demLevel: form.demLevel,
      imageLevel: form.imageLevel,
      includeImagery: form.includeImagery,
      mapSource: form.mapSource,
      threads: form.threads,
    },
    baseElevation: Math.round(form.baseElevation),
    relief: Math.round(form.relief),
    tags: [crs.value.short, `${form.widthKm.toFixed(0)}×${form.heightKm.toFixed(0)} km`],
  })
  toast(`已创建「${project.name}」`, 'ok')
  emit('created', project)
  emit('update:open', false)
  router.push({
    name: destination === 'setup' ? 'setup' : MODE_HOME_ROUTE[project.system],
    params: { id: project.id },
  })
}
</script>

<template>
  <transition name="fade">
    <div v-if="open" class="modal" @click.self="close">
      <div class="modal__panel">
        <header class="modal__head">
          <div>
            <p class="eyebrow">New terrain project</p>
            <h2 class="display modal__title">新建地形项目</h2>
          </div>
          <button class="modal__close" @click="close">×</button>
        </header>

        <div class="modal__body">
          <div class="modal__form">
            <div class="field">
              <label class="field__label">项目名称</label>
              <input v-model="form.name" class="input input--text" maxlength="40" placeholder="如：祁连山北麓 · 黑河源区" />
            </div>
            <div class="field">
              <label class="field__label">副标题</label>
              <input v-model="form.subtitle" class="input input--text" maxlength="60" placeholder="地貌特征、用途等" />
            </div>

            <div class="field">
              <label class="field__label">中心点（WGS84）</label>
              <div class="row2">
                <input v-model.number="form.lon" aria-label="中心经度" class="input" type="number" step="any" @change="editCoordinates" />
                <input v-model.number="form.lat" aria-label="中心纬度" class="input" type="number" step="any" @change="editCoordinates" />
              </div>
            </div>

            <div class="field">
              <label class="field__label">范围尺寸（km）</label>
              <div class="row2">
                <input v-model.number="form.widthKm" aria-label="范围宽度" class="input" type="number" min="0.5" step="any" @change="editCoordinates" />
                <input v-model.number="form.heightKm" aria-label="范围高度" class="input" type="number" min="0.5" step="any" @change="editCoordinates" />
              </div>
            </div>

            <div class="field">
              <label class="field__label">坐标系</label>
              <select v-model="form.crs" class="input">
                <option v-for="c in CRS_LIST" :key="c.id" :value="c.id">{{ c.name }}</option>
              </select>
              <p v-if="crs.needsZone" class="field__hint">
                投影分带 {{ form.zone }} · 中央子午线
                {{ form.zone * (crs.id === 'wgs84_utm' ? 6 : 3) - (crs.id === 'wgs84_utm' ? 183 : 0) }}°
                <span v-if="crs.requiresHelmert"> · 需七参数</span>
              </p>
            </div>

            <div class="row2">
              <div class="field">
                <label class="field__label">基准高程（m）</label>
                <input v-model.number="form.baseElevation" class="input" type="number" step="50" />
              </div>
              <div class="field">
                <label class="field__label">起伏（m）</label>
                <input v-model.number="form.relief" class="input" type="number" step="50" />
              </div>
            </div>

            <fieldset class="modal__download">
              <legend class="field__label">地形下载参数</legend>
              <TerrainDownloadFields
                v-model:dem-level="form.demLevel"
                v-model:image-level="form.imageLevel"
                v-model:include-imagery="form.includeImagery"
                v-model:map-source="form.mapSource"
                v-model:threads="form.threads"
              />
            </fieldset>
          </div>

          <aside class="modal__preview">
            <div class="modal__map-actions">
              <button class="btn btn--sm" type="button" :aria-pressed="drawing" @click="drawing = !drawing">
                {{ drawing ? '取消绘制' : '绘制矩形' }}
              </button>
              <button class="btn btn--sm" type="button" @click="kmlInput?.click()">导入 KML</button>
              <button class="btn btn--sm" type="button" @click="fitMap">定位范围</button>
              <input ref="kmlInput" type="file" accept=".kml,application/vnd.google-earth.kml+xml" hidden @change="importKml" />
            </div>
            <div class="modal__map">
              <MapCanvas ref="map" :extent="draftExtent" compact interactive :drawing="drawing"
                @update:extent="setExtent" @draw:extent="setExtent" />
            </div>
            <p class="modal__note" aria-live="polite">
              {{ drawing ? '在地图上拖拽，松开后完成矩形。' : '可拖动范围框和控制点。导入 KML 后采用其经纬度外接矩形。' }}
            </p>
            <div class="modal__facts">
              <div class="kv"><span class="kv__k">覆盖面积</span><span class="kv__v">{{ fmtArea(draftArea) }}</span></div>
              <div class="kv">
                <span class="kv__k">四至</span>
                <span class="kv__v">
                  {{ draftExtent.west.toFixed(3) }}° ~ {{ draftExtent.east.toFixed(3) }}°<br />
                  {{ draftExtent.south.toFixed(3) }}° ~ {{ draftExtent.north.toFixed(3) }}°
                </span>
              </div>
              <div class="kv">
                <span class="kv__k">高程范围</span>
                <span class="kv__v num">
                  {{ Math.round(form.baseElevation - form.relief / 2) }} ~ {{ Math.round(form.baseElevation + form.relief / 2) }} m
                </span>
              </div>
              <div class="kv">
                <span class="kv__k">数据源</span>
                <span class="kv__v">{{ store.serviceOnline ? 'geoforge-service' : '本地演示高程' }}</span>
              </div>
            </div>
          </aside>
        </div>

        <footer class="modal__foot">
          <p v-if="error" class="form-error" role="alert">{{ error }}</p>
          <span v-else class="modal__created mono">WGS84 · XYZ MERCATOR</span>
          <div class="modal__foot-actions">
            <button class="btn btn--ghost" type="button" @click="close">取消</button>
            <button class="btn" type="button" @click="submit('project')">不下载地形，直接进入项目</button>
            <button class="btn btn--primary" type="button" @click="submit('setup')">创建并进入下载设置</button>
          </div>
        </footer>
      </div>
    </div>
  </transition>
</template>

<style scoped>
.modal {
  position: fixed;
  inset: 0;
  z-index: 160;
  display: grid;
  place-items: center;
  padding: 26px;
  background: rgba(4, 8, 12, 0.78);
  backdrop-filter: blur(6px);
}
.modal__panel {
  width: min(940px, 100%);
  max-height: calc(100vh - 52px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #0c1116;
  border: 1px solid rgba(148, 178, 208, 0.18);
  border-radius: 2px;
  color: #e6eef7;
}
.modal__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 20px 24px 16px;
  border-bottom: 1px solid rgba(148, 178, 208, 0.14);
}
.modal__title {
  font-size: 28px;
  margin: 6px 0 0;
}
.modal__close {
  width: 28px;
  height: 28px;
  font-size: 18px;
  line-height: 1;
  color: #6b7f96;
  border: 1px solid transparent;
}
.modal__close:hover {
  color: #f2a33c;
  border-color: rgba(242, 163, 60, 0.4);
}
.modal__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 24px;
  padding: 20px 24px;
  overflow: auto;
}
.modal__form {
  display: flex;
  flex-direction: column;
  gap: 13px;
}
.row2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.modal__download {
  border: 1px solid rgba(148, 178, 208, 0.18);
  margin: 0;
  padding: 10px;
  min-width: 0;
}
.modal__map-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.modal__map-actions button[aria-pressed="true"] {
  border-color: #f2a33c;
  color: #f2a33c;
}
.form-error {
  color: #f87171;
  font-size: 12px;
  margin: 0;
}
.modal__preview {
  border-left: 1px solid rgba(148, 178, 208, 0.14);
  padding-left: 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.modal__map {
  aspect-ratio: 4 / 3;
  border: 1px solid rgba(148, 178, 208, 0.16);
  overflow: hidden;
}
.modal__facts .kv {
  border-bottom: 1px dashed rgba(148, 178, 208, 0.12);
}
.modal__note {
  font-size: 11px;
  color: #6b7f96;
  line-height: 1.6;
  margin: 2px 0 0;
}
.modal__foot {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 14px 24px;
  border-top: 1px solid rgba(148, 178, 208, 0.14);
  background: rgba(0, 0, 0, 0.18);
}
.modal__created {
  font-size: 9.5px;
  letter-spacing: 0.12em;
  color: #6b7f96;
}
.modal__foot-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-left: auto;
}
.modal :deep(.btn--primary) {
  background: #f2a33c;
  border-color: #f2a33c;
  color: #14100a;
}
.modal :deep(.btn--primary:hover) {
  background: #ffb857;
  border-color: #ffb857;
}
@media (max-width: 720px) {
  .modal__body {
    grid-template-columns: 1fr;
  }
  .modal__preview {
    border-left: none;
    border-top: 1px solid rgba(148, 178, 208, 0.14);
    padding: 16px 0 0;
  }
}
</style>
