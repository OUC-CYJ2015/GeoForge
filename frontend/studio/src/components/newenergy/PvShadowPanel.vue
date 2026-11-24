<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { Object3D } from 'three'
import type { EnergyFacility } from '@/types'
import type { TerrainScene } from '@/scene/TerrainScene'
import type { EnergyLayer } from '@/scene/EnergyLayer'
import { shadowTriangles } from '@/scene/shadowGeometry'
import { shadowGradient, shadowTimes, type ShadowJob, type ShadowResult, type ShadowSettings } from '@/lib/newenergy/pvShadow'

const props = defineProps<{
  scene: TerrainScene
  layer: EnergyLayer
  facilities: EnergyFacility[]
  obstacles: () => Object3D[]
  candidates: () => { facilities: EnergyFacility[]; distance: number }[]
  revision: unknown
  selected?: string
}>()
const emit = defineEmits<{
  close: []
  preview: [facilities?: EnergyFacility[]]
  save: [facilities: EnergyFacility[]]
}>()
const sceneTime = props.scene.sunClock
const date = new Date(Date.UTC(2026, 0, sceneTime.dayOfYear)).toISOString().slice(0, 10)
const minute = Math.floor(sceneTime.timeOfDay * 60)
const instantTime = [Math.floor(minute / 60), minute % 60].map(value => String(value).padStart(2, '0')).join(':')
const settings = ref<ShadowSettings>({ mode: 'instant', start: date, end: date, from: instantTime, to: '17:00', days: 1, minutes: 30 })
const color = ref(true)
const busy = ref(false)
const progress = ref(0)
const message = ref('')
const result = shallowRef<ShadowResult>()
const best = shallowRef<{ facilities: EnergyFacility[]; result: ShadowResult }>()
const preview = ref(false)
const displayed = computed(() => preview.value ? best.value?.result : result.value)
const selectedScore = computed(() => props.selected ? displayed.value?.scores[props.selected] : undefined)
let worker: Worker | undefined
let timer: ReturnType<typeof setTimeout> | undefined

function stop() {
  clearTimeout(timer)
  worker?.terminate()
  worker = undefined
  busy.value = false
}
function clearPreview() {
  if (preview.value) emit('preview')
  preview.value = false
  best.value = undefined
}
function updateHeatmap() {
  props.layer.setShadowHeatmap(color.value ? displayed.value?.scores : undefined,
    preview.value ? best.value?.facilities : props.facilities)
}
function setMode(mode: ShadowSettings['mode']) {
  if (mode === settings.value.mode) return
  settings.value.mode = mode
  settings.value.from = mode === 'range' ? '08:00' : instantTime
}
function start(optimize: boolean) {
  stop()
  clearPreview()
  message.value = ''
  progress.value = 0
  try {
    const sun = shadowTimes(settings.value).map(time => props.scene.sunClock.directionAtLocalSolarTime(time))
      .filter(direction => direction.y > 0).map(direction => direction.toArray())
    if (!props.facilities.some(item => item.kind === 'pv')) {
      message.value = '当前方案没有光伏组件'
      return
    }
    if (!sun.length) {
      message.value = '所选时段无日照'
      return
    }
    const candidates = optimize ? props.candidates() : []
    if (optimize && !candidates.length) {
      message.value = '未找到保持装机量且降低遮挡的方案'
      return
    }
    const layouts = (optimize ? candidates.map(candidate => candidate.facilities) : [props.facilities])
      .map(facilities => props.layer.shadowPanels(facilities))
    const job: ShadowJob = { triangles: shadowTriangles(props.obstacles(), props.scene.shadowTerrain), sun, layouts }
    const current = new Worker(new URL('../../lib/newenergy/pvShadow.worker.ts', import.meta.url), { type: 'module' })
    worker = current
    busy.value = true
    current.onerror = () => {
      if (worker !== current) return
      stop()
      message.value = '阴影分析计算失败'
    }
    current.onmessage = ({ data }: MessageEvent<{ progress?: number; results?: ShadowResult[]; error?: string }>) => {
      if (worker !== current) return
      if (data.progress != null) progress.value = data.progress
      if (!data.results && !data.error) return
      stop()
      if (!data.results) {
        message.value = `阴影分析计算失败（${data.error}）`
        return
      }
      if (!optimize) {
        result.value = data.results[0]
        return
      }
      const ranked = data.results.map((item, index) => ({ ...candidates[index], result: item }))
        .sort((a, b) => a.result.mean - b.result.mean || a.distance - b.distance)
      if (result.value && ranked[0].result.mean < result.value.mean) best.value = ranked[0]
      else message.value = '未找到保持装机量且降低遮挡的方案'
    }
    current.postMessage(job, [job.triangles.buffer])
  } catch (error) {
    stop()
    message.value = error instanceof Error ? error.message : '阴影分析计算失败'
  }
}

function togglePreview() {
  if (!best.value) return
  preview.value = !preview.value
  emit('preview', preview.value ? best.value.facilities : undefined)
}

watch([settings, () => props.facilities, () => props.revision], () => {
  stop()
  clearPreview()
  result.value = undefined
  message.value = ''
  timer = setTimeout(() => start(false), 250)
}, { deep: true, immediate: true })
watch([color, displayed, preview], updateHeatmap, { flush: 'post' })
onBeforeUnmount(() => {
  stop()
  clearPreview()
  props.layer.setShadowHeatmap()
})
const percent = (value: number) => `${(value * 100).toFixed(1)}%`
const count = computed(() => props.facilities.filter(item => item.kind === 'pv').length)
const capacity = computed(() => props.facilities.reduce((sum, item) => sum + (item.kind === 'pv' ? item.capacityKw ?? 0 : 0), 0))
</script>

<template>
  <aside class="shadow-panel" aria-label="阴影分析" @keydown.esc.stop="emit('close')">
    <header><strong>阴影分析</strong><button type="button" class="btn btn--ghost btn--sm" @click="emit('close')">关闭</button></header>
    <div class="shadow-modes" role="group" aria-label="分析模式">
      <button v-for="mode in (['instant', 'range'] as const)" :key="mode" type="button" class="btn btn--ghost btn--sm"
        :aria-pressed="settings.mode === mode" @click="setMode(mode)">{{ mode === 'instant' ? '单时刻' : '时段累计' }}</button>
    </div>
    <div class="shadow-fields">
      <label><span>{{ settings.mode === 'instant' ? '日期' : '开始日期' }}</span><input v-model="settings.start" class="input" type="date"></label>
      <label v-if="settings.mode === 'range'"><span>结束日期</span><input v-model="settings.end" class="input" type="date" :min="settings.start"></label>
      <label><span>{{ settings.mode === 'instant' ? '模拟时间' : '每日开始' }}</span><input v-model="settings.from" class="input" type="time"></label>
      <template v-if="settings.mode === 'range'">
        <label><span>每日结束</span><input v-model="settings.to" class="input" type="time"></label>
        <label><span>日期间隔（天）</span><input v-model.number="settings.days" class="input" type="number" min="1" step="1"></label>
        <label><span>时间步长（分钟）</span><input v-model.number="settings.minutes" class="input" type="number" min="1" step="1"></label>
      </template>
    </div>
    <small>模拟时区为项目当地平太阳时（按经度换算）</small>
    <label class="shadow-toggle"><input v-model="color" type="checkbox">显示组件云图</label>
    <div class="shadow-legend" aria-label="组件遮挡率图例">
      <span>直射光遮挡率</span>
      <div class="shadow-gradient" :style="{ background: shadowGradient }"></div>
      <div class="shadow-ticks"><span v-for="value in [0, 25, 50, 75, 100]" :key="value">{{ value }}%</span></div>
    </div>
    <div v-if="busy" class="shadow-actions"><progress :value="progress" max="1" aria-label="计算进度"></progress>
      <button type="button" class="btn btn--ghost btn--sm" @click="stop(); message = '计算已取消'">取消</button></div>
    <p v-if="message" role="status">{{ message }}</p>
    <dl v-if="displayed" aria-live="polite">
      <dt>方案平均遮挡率</dt><dd>{{ percent(displayed.mean) }}</dd>
      <dt>受遮挡组件</dt><dd>{{ displayed.shaded }} / {{ count }}</dd>
      <dt>有效日照样本</dt><dd>{{ displayed.samples }}</dd>
      <template v-if="selectedScore != null"><dt>选中组件遮挡率</dt><dd>{{ percent(selectedScore) }}</dd></template>
    </dl>
    <div v-if="best && result" class="shadow-comparison">
      <div>平均遮挡率 {{ percent(result.mean) }} → {{ percent(best.result.mean) }}</div>
      <div>原方案与优化方案均为 {{ count }} 块 · {{ capacity.toFixed(2) }} kWp</div>
      <div class="shadow-actions">
        <button type="button" class="btn btn--ghost btn--sm" @click="togglePreview">{{ preview ? '查看原方案' : '预览优化方案' }}</button>
        <button type="button" class="btn btn--sm" @click="emit('save', best.facilities)">保存为新方案</button>
      </div>
    </div>
    <div v-else class="shadow-actions">
      <button v-if="!result && !busy && message === '计算已取消'" type="button" class="btn btn--ghost btn--sm" @click="start(false)">重新分析</button>
      <button type="button" class="btn btn--sm" :disabled="busy || !result" @click="start(true)">一键优化</button>
    </div>
  </aside>
</template>

<style scoped>
.shadow-panel { position: absolute; z-index: 12; top: 62px; right: 16px; width: min(316px, calc(100% - 72px));
  max-height: calc(100% - 82px); overflow: auto; display: grid; gap: 12px; padding: 15px;
  color: #ebf0f6; background: #131d2af5; border: 1px solid #66799180; border-radius: 10px; }
header, .shadow-actions, .shadow-ticks { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.shadow-modes { display: flex; gap: 8px; }
[aria-pressed="true"] { background: #334c69; }
.shadow-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.shadow-fields label { display: grid; gap: 4px; font-size: 12px; }
.shadow-fields input { min-width: 0; width: 100%; color-scheme: dark; }
small, .shadow-ticks { color: #bdc9d7; }
.shadow-toggle { display: flex; align-items: center; gap: 8px; }
.shadow-legend { display: grid; gap: 5px; font-size: 12px; }
.shadow-gradient { height: 10px; border-radius: 3px; }
dl { margin: 0; display: grid; grid-template-columns: 1fr auto; gap: 5px 12px; font-size: 13px; }
dd, p { margin: 0; }
.shadow-comparison { display: grid; gap: 8px; font-size: 13px; }
progress { flex: 1; min-width: 0; }
</style>
