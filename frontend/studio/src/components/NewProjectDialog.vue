<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import type { Project } from '@/types'
import MapCanvas from '@/components/MapCanvas.vue'
import { toast } from '@/lib/toast'
import { extentAreaSqKm, extentFromCenterSize, fmtArea } from '@/lib/geo'
import { CRS_LIST, crsById, zoneForLon } from '@/lib/crs'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ (e: 'update:open', v: boolean): void; (e: 'created', p: Project): void }>()

const router = useRouter()
const store = useProjectsStore()
const error = ref('')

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
})

const crs = computed(() => crsById(form.crs))
const draftExtent = computed(() => extentFromCenterSize([form.lon, form.lat], form.widthKm, form.heightKm))
const draftArea = computed(() => extentAreaSqKm(draftExtent.value))

watch(
  () => props.open,
  (open) => {
    if (!open) return
    error.value = ''
    if (!form.name) {
      form.name = `地形项目 ${String(store.projects.length + 1).padStart(2, '0')}`
      form.subtitle = '新建 · 待下载地形'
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
  if (event.key === 'Escape' && props.open) close()
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

function submit() {
  if (!form.name.trim()) {
    error.value = '请填写项目名称'
    return
  }
  if (form.widthKm < 0.5 || form.heightKm < 0.5) {
    error.value = '范围尺寸需大于 0.5 km'
    return
  }
  if (form.widthKm > 200 || form.heightKm > 200) {
    error.value = '演示数据源支持的最大范围为 200 km'
    return
  }
  const project = store.create({
    name: form.name.trim(),
    subtitle: form.subtitle.trim() || '新建项目 · 待下载地形',
    center: [form.lon, form.lat],
    widthKm: form.widthKm,
    heightKm: form.heightKm,
    crs: form.crs,
    zone: crs.value.needsZone ? form.zone : null,
    params: {
      demLevel: form.demLevel,
      imageLevel: form.imageLevel,
      includeImagery: form.includeImagery,
      threads: 4,
    },
    baseElevation: Math.round(form.baseElevation),
    relief: Math.round(form.relief),
    tags: [crs.value.short, `${form.widthKm.toFixed(0)}×${form.heightKm.toFixed(0)} km`],
  })
  toast(`已创建「${project.name}」，可设置范围并下载地形`, 'ok')
  emit('created', project)
  emit('update:open', false)
  router.push({ name: 'setup', params: { id: project.id } })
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
                <input v-model.number="form.lon" class="input" type="number" step="0.001" />
                <input v-model.number="form.lat" class="input" type="number" step="0.001" />
              </div>
            </div>

            <div class="field">
              <label class="field__label">范围尺寸（km）</label>
              <div class="row2">
                <input v-model.number="form.widthKm" class="input" type="number" min="0.5" step="0.5" />
                <input v-model.number="form.heightKm" class="input" type="number" min="0.5" step="0.5" />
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

            <div class="row2">
              <div class="field">
                <label class="field__label">高程层级</label>
                <select v-model.number="form.demLevel" class="input">
                  <option v-for="z in [10, 11, 12, 13, 14]" :key="z" :value="z">Z{{ z }}</option>
                </select>
              </div>
              <div class="field">
                <label class="field__label">影像层级</label>
                <select v-model.number="form.imageLevel" class="input" :disabled="!form.includeImagery">
                  <option v-for="z in [14, 15, 16, 17, 18]" :key="z" :value="z">Z{{ z }}</option>
                </select>
              </div>
            </div>

            <label class="inline-toggle">
              <button class="switch" :class="{ 'is-on': form.includeImagery }" @click.prevent="form.includeImagery = !form.includeImagery" />
              <span>同时下载卫星影像</span>
            </label>

            <p v-if="error" class="form-error">{{ error }}</p>
          </div>

          <aside class="modal__preview">
            <div class="modal__map">
              <MapCanvas :extent="draftExtent" compact :show-handles="false" :interactive="false" />
            </div>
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
            <p class="modal__note">创建后进入「范围与坐标系」页，可拖拽控制点精调四至，再提交地形下载。</p>
          </aside>
        </div>

        <footer class="modal__foot">
          <span class="modal__created mono">WGS84 · XYZ MERCATOR</span>
          <div class="modal__foot-actions">
            <button class="btn btn--ghost" @click="close">取消</button>
            <button class="btn btn--primary" @click="submit">创建并设置范围</button>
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
.inline-toggle {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
  color: #9db0c6;
  cursor: pointer;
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
  gap: 10px;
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
@media (max-width: 1080px) {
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
