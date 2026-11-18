<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useProjectsStore } from '@/stores/projects'
import type { Drawing } from '@/types'
import { toast } from '@/lib/toast'
import { uid } from '@/lib/geo'

type BimKind = 'road' | 'interchange' | 'bridge' | 'embankment' | 'culvert' | 'tunnel'
type Mode = 'drawing' | 'parametric'

interface ShapeItem {
  id: string
  kind: string
  name: string
}

interface ParamDef {
  key: string
  label: string
  unit: string
  min: number
  max: number
  step: number
  value: number
  digits?: number
}

interface RecognizeOption {
  key: string
  label: string
  meta: string
  on: boolean
  result: string
  confidence: number
  kind: BimKind
  name: string
}

const props = defineProps<{
  projectId: string
  projectName: string
  activeModelName: string
  shapes: ShapeItem[]
}>()

const emit = defineEmits<{
  close: []
  generated: [shape: { id: string; kind: BimKind; name: string }]
  remove: [id: string]
}>()

/* ---------------- 图纸建模 ---------------- */

const store = useProjectsStore()
store.init()
const drawings = computed<Drawing[]>(() =>
  store.drawingsOf(props.projectId).filter((d) => d.status === 'ready'),
)
const drawingId = ref('')
watch(
  drawings,
  (list) => {
    if (!drawingId.value || !list.some((d) => d.id === drawingId.value)) {
      drawingId.value = list[0]?.id ?? ''
    }
  },
  { immediate: true },
)
const drawing = computed(() => drawings.value.find((d) => d.id === drawingId.value) ?? null)

const drawingMeta = computed(() => {
  const d = drawing.value
  if (!d) return '—'
  const cap = d.format === 'pdf' ? `${d.pages ?? '—'} 页` : `${d.layers?.length ?? '—'} 图层`
  return `${d.format.toUpperCase()} · ${d.category} · ${cap}`
})

const drawingOptions = reactive<RecognizeOption[]>([
  {
    key: 'centerline',
    label: '路线中心线与车道边线',
    meta: '1 主 + 8 边',
    on: true,
    result: '主线中心线 1 条 · 车道边线 8 条',
    confidence: 96,
    kind: 'road',
    name: '主线（图纸提取）',
  },
  {
    key: 'profile',
    label: '纵断面高程与纵坡',
    meta: '24 控制点',
    on: true,
    result: '高程控制点 24 个 · 最大纵坡 2.4%',
    confidence: 88,
    kind: 'road',
    name: '纵断线形（图纸提取）',
  },
  {
    key: 'bridge',
    label: '桥梁与涵洞构造物',
    meta: '2 桥 + 5 涵',
    on: true,
    result: '桥梁 2 座 · 涵洞 5 处',
    confidence: 90,
    kind: 'bridge',
    name: '桥涵构造物（图纸提取）',
  },
  {
    key: 'ramp',
    label: '互通匝道与变速车道',
    meta: '4 条',
    on: false,
    result: '互通匝道 4 条 · 变速车道 8 处',
    confidence: 86,
    kind: 'interchange',
    name: '互通匝道（图纸提取）',
  },
])

const enabledOptions = computed(() => drawingOptions.filter((o) => o.on))

const parsing = ref(false)
const parsed = ref(false)
const parseStage = ref('')
const parseProgress = ref(0)
const generatedOnce = ref(false)

let parseTimer: number | null = null
let generateTimer: number | null = null

function clearParseTimer() {
  if (parseTimer !== null) {
    window.clearInterval(parseTimer)
    parseTimer = null
  }
}

function parseDrawing() {
  if (!drawing.value) {
    toast('请先选择一份可用图纸', 'warn')
    return
  }
  if (parsing.value) return
  clearParseTimer()
  parsing.value = true
  parsed.value = false
  generatedOnce.value = false
  parseProgress.value = 0
  const stages = ['读取 PDF / DWG 矢量数据', '识别图层与要素', '拟合平纵线形', '校核比例与坐标基准', '生成构件清单']
  let step = 0
  parseStage.value = stages[0]
  parseTimer = window.setInterval(() => {
    step += 1
    parseStage.value = stages[Math.min(step, stages.length - 1)]
    parseProgress.value = Math.round((Math.min(step + 1, stages.length) / stages.length) * 100)
    if (step >= stages.length - 1) {
      clearParseTimer()
      parsing.value = false
      parsed.value = true
      parseStage.value = '解析完成'
      toast(`图纸解析完成，提取 ${enabledOptions.value.length} 类构件`, 'ok')
    }
  }, 420)
}

watch(drawingId, () => {
  clearParseTimer()
  parsing.value = false
  parsed.value = false
  generatedOnce.value = false
  parseProgress.value = 0
  parseStage.value = ''
})

function generateFromDrawing() {
  if (!parsed.value || !enabledOptions.value.length) return
  generating.value = true
  generateTimer = window.setTimeout(() => {
    for (const opt of enabledOptions.value) {
      emit('generated', {
        id: uid('sh'),
        kind: opt.kind,
        name: `${props.activeModelName} · ${opt.name}`,
      })
    }
    generatedOnce.value = true
    generating.value = false
    toast(`已生成 ${enabledOptions.value.length} 类 BIM 构件并叠加到场景`, 'ok')
  }, 650)
}

/* ---------------- 参数化建模 ---------------- */

const kindList: BimKind[] = ['road', 'interchange', 'bridge', 'embankment', 'culvert', 'tunnel']
const kindMeta: Record<BimKind, { label: string; code: string }> = {
  road: { label: '道路', code: 'RD' },
  interchange: { label: '互通立交', code: 'IC' },
  bridge: { label: '桥梁', code: 'BR' },
  embankment: { label: '路基', code: 'EB' },
  culvert: { label: '涵洞', code: 'CV' },
  tunnel: { label: '隧道', code: 'TN' },
}

const paramDefs: Record<BimKind, ParamDef[]> = {
  road: [
    { key: 'lanes', label: '车道数', unit: '条', min: 2, max: 8, step: 2, value: 4 },
    { key: 'laneWidth', label: '单车道宽', unit: 'm', min: 3, max: 3.75, step: 0.25, value: 3.75, digits: 2 },
    { key: 'speed', label: '设计速度', unit: 'km/h', min: 40, max: 120, step: 10, value: 100 },
    { key: 'length', label: '路段长度', unit: 'm', min: 100, max: 3000, step: 50, value: 1200 },
    { key: 'radius', label: '平曲线半径', unit: 'm', min: 60, max: 1200, step: 20, value: 600 },
    { key: 'crown', label: '路拱横坡', unit: '%', min: 1, max: 3, step: 0.5, value: 2, digits: 1 },
  ],
  interchange: [
    { key: 'ramps', label: '匝道数', unit: '条', min: 2, max: 4, step: 1, value: 2 },
    { key: 'rampWidth', label: '匝道路基宽', unit: 'm', min: 7, max: 12, step: 0.5, value: 9, digits: 1 },
    { key: 'speed', label: '匝道设计速度', unit: 'km/h', min: 30, max: 60, step: 5, value: 40 },
    { key: 'radius', label: '最小转弯半径', unit: 'm', min: 30, max: 150, step: 5, value: 60 },
    { key: 'taper', label: '变速车道长', unit: 'm', min: 80, max: 300, step: 10, value: 180 },
  ],
  bridge: [
    { key: 'span', label: '标准跨径', unit: 'm', min: 20, max: 120, step: 5, value: 40 },
    { key: 'deckWidth', label: '桥面宽度', unit: 'm', min: 8, max: 24, step: 0.25, value: 12.75, digits: 2 },
    { key: 'girder', label: '梁高', unit: 'm', min: 1.2, max: 4, step: 0.1, value: 2, digits: 1 },
    { key: 'piers', label: '桥墩数', unit: '座', min: 1, max: 6, step: 1, value: 2 },
    { key: 'clearance', label: '桥下净空', unit: 'm', min: 5, max: 30, step: 0.5, value: 8, digits: 1 },
  ],
  embankment: [
    { key: 'height', label: '填方高度', unit: 'm', min: 0.5, max: 12, step: 0.5, value: 5, digits: 1 },
    { key: 'slope', label: '边坡坡比', unit: '1 :', min: 1, max: 2.5, step: 0.1, value: 1.5, digits: 1 },
    { key: 'width', label: '路基宽度', unit: 'm', min: 12, max: 42, step: 1, value: 28 },
    { key: 'length', label: '路段长度', unit: 'm', min: 100, max: 2000, step: 50, value: 800 },
  ],
  culvert: [
    { key: 'span', label: '单孔跨径', unit: 'm', min: 0.75, max: 4, step: 0.25, value: 2, digits: 2 },
    { key: 'cells', label: '孔数', unit: '孔', min: 1, max: 4, step: 1, value: 1 },
    { key: 'length', label: '涵长', unit: 'm', min: 10, max: 80, step: 2, value: 36 },
    { key: 'skew', label: '交角', unit: '°', min: 60, max: 120, step: 5, value: 90 },
  ],
  tunnel: [
    { key: 'length', label: '隧道长度', unit: 'm', min: 100, max: 4000, step: 50, value: 1200 },
    { key: 'netWidth', label: '净宽', unit: 'm', min: 9, max: 14, step: 0.5, value: 10.5, digits: 1 },
    { key: 'netHeight', label: '净高', unit: 'm', min: 5, max: 8, step: 0.5, value: 5.5, digits: 1 },
    { key: 'grade', label: '纵坡', unit: '%', min: 0.3, max: 3, step: 0.1, value: 1.5, digits: 1 },
  ],
}

const mode = ref<Mode>('drawing')
const kind = ref<BimKind>('road')
const generating = ref(false)

const values = reactive({} as Record<BimKind, Record<string, number>>)
for (const k of kindList) {
  values[k] = Object.fromEntries(paramDefs[k].map((d) => [d.key, d.value]))
}

const currentDefs = computed(() => paramDefs[kind.value])

function normalize(k: BimKind, def: ParamDef) {
  const raw = Number(values[k][def.key])
  values[k][def.key] = Number.isFinite(raw)
    ? Math.min(def.max, Math.max(def.min, raw))
    : def.value
}

const v = (key: string) => values[kind.value][key] ?? 0

interface Metric {
  label: string
  value: string
  unit: string
}

function fmt(value: number, digits = 0) {
  return value.toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
}

function metric(label: string, value: number, unit: string, digits = 0): Metric {
  return { label, value: fmt(value, digits), unit }
}

const metrics = computed<Metric[]>(() => {
  switch (kind.value) {
    case 'road': {
      const width = v('lanes') * v('laneWidth') + 3
      const area = v('length') * width
      return [
        metric('路基宽度', width, 'm', 1),
        metric('路面面积', area, '㎡'),
        metric('路基土方', area * 0.65, 'm³'),
      ]
    }
    case 'interchange': {
      const rampLength = v('radius') * 1.8 + v('taper')
      const area = rampLength * v('rampWidth') * v('ramps')
      return [
        metric('匝道总长', rampLength * v('ramps'), 'm'),
        metric('匝道路面', area, '㎡'),
        metric('路基土方', area * 0.55, 'm³'),
      ]
    }
    case 'bridge': {
      const total = v('span') * (v('piers') + 1)
      const area = total * v('deckWidth')
      return [
        metric('桥梁全长', total, 'm'),
        metric('桥面面积', area, '㎡'),
        metric('上部混凝土', area * v('girder') * 0.45, 'm³'),
      ]
    }
    case 'embankment': {
      const fill = v('length') * v('height') * (v('width') + v('height') * v('slope'))
      const slopeArea = 2 * v('length') * Math.hypot(v('height'), v('height') * v('slope'))
      return [
        metric('填方量', fill, 'm³'),
        metric('边坡面积', slopeArea, '㎡'),
        metric('占地', (v('width') + 2 * v('height') * v('slope')) * v('length') / 666.67, '亩', 1),
      ]
    }
    case 'culvert': {
      const flow = v('span') * v('cells') * v('span') * 0.75
      const concrete = v('length') * v('cells') * (v('span') + 1.2) * 0.8
      return [
        metric('过水断面', flow, '㎡', 2),
        metric('涵身混凝土', concrete, 'm³', 1),
        metric('涵洞总长', v('length'), 'm'),
      ]
    }
    default: {
      const excavation = v('length') * v('netWidth') * v('netHeight') * 1.18
      const lining = v('length') * (v('netWidth') + 2 * v('netHeight')) * 0.6
      return [
        metric('洞身开挖', excavation, 'm³'),
        metric('衬砌混凝土', lining, 'm³'),
        metric('路面面积', v('length') * v('netWidth'), '㎡'),
      ]
    }
  }
})

function describe(k: BimKind) {
  switch (k) {
    case 'road':
      return `${values.road.lanes} 车道 · ${values.road.length} m`
    case 'interchange':
      return `${values.interchange.ramps} 匝道 · R${values.interchange.radius} m`
    case 'bridge':
      return `${values.bridge.span} m 跨 · ${values.bridge.piers + 1} 孔`
    case 'embankment':
      return `H${values.embankment.height} m · ${values.embankment.length} m`
    case 'culvert':
      return `${values.culvert.cells} 孔 × ${values.culvert.span} m`
    default:
      return `${values.tunnel.length} m · 净宽 ${values.tunnel.netWidth} m`
  }
}

function generateParametric() {
  if (generating.value) return
  generating.value = true
  generateTimer = window.setTimeout(() => {
    emit('generated', {
      id: uid('sh'),
      kind: kind.value,
      name: `${props.activeModelName} · ${kindMeta[kind.value].label}（${describe(kind.value)}）`,
    })
    generating.value = false
    toast(`${kindMeta[kind.value].label}参数化建模完成，已叠加到场景`, 'ok')
  }, 650)
}

onBeforeUnmount(() => {
  clearParseTimer()
  if (generateTimer !== null) window.clearTimeout(generateTimer)
})

const footerHint = computed(() => {
  if (mode.value === 'drawing') {
    if (parsing.value) return parseStage.value
    if (!parsed.value) return '先解析图纸，再生成构件'
    return `已识别 ${enabledOptions.value.length} 类构件 · ${props.activeModelName}`
  }
  return `${kindMeta[kind.value].label} · ${currentDefs.value.length} 项参数 · ${props.projectName.slice(0, 12)}`
})

const canGenerate = computed(() =>
  mode.value === 'drawing'
    ? parsed.value && enabledOptions.value.length > 0 && !parsing.value
    : true,
)

function generate() {
  if (mode.value === 'drawing') generateFromDrawing()
  else generateParametric()
}
</script>

<template>
  <aside class="bim-panel">
    <header class="bim-head">
      <div>
        <p class="bim-head__eyebrow mono">BIM MODELING</p>
        <h3 class="bim-head__title">建模工作台</h3>
      </div>
      <button class="bim-head__close" type="button" title="关闭" @click="emit('close')">×</button>
    </header>

    <div class="bim-body scroll-thin">
      <div class="mode">
        <button
          class="mode__btn"
          :class="{ 'is-on': mode === 'drawing' }"
          type="button"
          @click="mode = 'drawing'"
        >
          图纸建模
        </button>
        <button
          class="mode__btn"
          :class="{ 'is-on': mode === 'parametric' }"
          type="button"
          @click="mode = 'parametric'"
        >
          参数化建模
        </button>
      </div>
      <p class="mode__hint mono">
        {{ mode === 'drawing' ? '从 PDF / DWG 图纸提取线形与构造物' : '按道路工程参数生成标准构件' }}
      </p>

      <!-- 图纸建模 -->
      <template v-if="mode === 'drawing'">
        <section class="sec">
          <h4 class="sec__title">图纸来源</h4>
          <select v-model="drawingId" class="input sec__select" :disabled="!drawings.length">
            <option v-if="!drawings.length" value="">项目暂无可用图纸</option>
            <option v-for="d in drawings" :key="d.id" :value="d.id">{{ d.name }}</option>
          </select>
          <div class="kv">
            <span>图纸信息</span>
            <b class="mono">{{ drawingMeta }}</b>
          </div>
          <div class="kv">
            <span>关联道路</span>
            <b class="mono">{{ drawing?.roadName ?? '未标注' }}</b>
          </div>
          <p v-if="!drawings.length" class="tip">
            请先在「图纸库」上传 PDF / DWG，解析完成后再回到场景进行 BIM 建模。
          </p>
        </section>

        <section class="sec">
          <h4 class="sec__title">识别内容</h4>
          <label v-for="opt in drawingOptions" :key="opt.key" class="check">
            <input v-model="opt.on" type="checkbox" />
            <span class="check__label">{{ opt.label }}</span>
            <span class="check__meta">{{ opt.meta }}</span>
          </label>
        </section>

        <section class="sec">
          <h4 class="sec__title">解析与校核</h4>
          <div class="kv">
            <span>比例校核</span>
            <b class="mono">自动 · 图面比例 1:2000</b>
          </div>
          <div class="kv">
            <span>坐标基准</span>
            <b class="mono">{{ projectName }} · 项目 CRS</b>
          </div>

          <div v-if="parsing" class="progress">
            <div class="progress__bar" :style="{ width: `${parseProgress}%` }" />
          </div>
          <p v-if="parsing" class="tip mono">{{ parseStage }} · {{ parseProgress }}%</p>

          <button
            class="btn btn--block"
            type="button"
            :disabled="parsing || !drawing"
            @click="parseDrawing"
          >
            {{ parsing ? '解析中…' : parsed ? '重新解析图纸' : '解析图纸' }}
          </button>

          <div v-if="parsed" class="recog">
            <div v-for="opt in enabledOptions" :key="opt.key" class="recog__row">
              <span>{{ opt.result }}</span>
              <span class="recog__conf mono">{{ opt.confidence }}%</span>
            </div>
            <p v-if="!enabledOptions.length" class="recog__empty mono">未勾选识别内容</p>
          </div>
        </section>
      </template>

      <!-- 参数化建模 -->
      <template v-else>
        <section class="sec">
          <h4 class="sec__title">构件类型</h4>
          <div class="kind-grid">
            <button
              v-for="k in kindList"
              :key="k"
              class="kind"
              :class="{ 'is-on': kind === k }"
              type="button"
              @click="kind = k"
            >
              <span class="kind__label">{{ kindMeta[k].label }}</span>
              <span class="kind__code mono">{{ kindMeta[k].code }}</span>
            </button>
          </div>
        </section>

        <section class="sec">
          <h4 class="sec__title">设计参数</h4>
          <div v-for="def in currentDefs" :key="def.key" class="param">
            <div class="param__head">
              <span class="param__label">{{ def.label }}</span>
              <span class="param__box">
                <input
                  v-model.number="values[kind][def.key]"
                  class="param__input"
                  type="number"
                  :min="def.min"
                  :max="def.max"
                  :step="def.step"
                  @change="normalize(kind, def)"
                />
                <span class="param__unit mono">{{ def.unit }}</span>
              </span>
            </div>
            <input
              v-model.number="values[kind][def.key]"
              class="range"
              type="range"
              :min="def.min"
              :max="def.max"
              :step="def.step"
            />
          </div>
        </section>

        <section class="sec">
          <h4 class="sec__title">工程量估算</h4>
          <div class="metrics">
            <div v-for="m in metrics" :key="m.label" class="metric">
              <span class="metric__label">{{ m.label }}</span>
              <span class="metric__value mono">{{ m.value }}<i>{{ m.unit }}</i></span>
            </div>
          </div>
        </section>
      </template>

      <section v-if="shapes.length" class="sec">
        <h4 class="sec__title">场景构件（{{ shapes.length }}）</h4>
        <div class="shape-list">
          <div v-for="s in shapes" :key="s.id" class="shape-item">
            <span class="shape-item__dot" :class="`shape-item__dot--${s.kind}`" />
            <span class="shape-item__name">{{ s.name }}</span>
            <button class="shape-item__del" type="button" title="移除" @click="emit('remove', s.id)">×</button>
          </div>
        </div>
      </section>
    </div>

    <footer class="bim-foot">
      <p class="bim-foot__hint mono">{{ footerHint }}</p>
      <button
        class="btn btn--primary bim-foot__btn"
        type="button"
        :disabled="generating || !canGenerate"
        @click="generate"
      >
        {{
          generating
            ? '生成中…'
            : mode === 'drawing'
              ? generatedOnce
                ? '重新生成 BIM 模型'
                : '生成 BIM 模型'
              : `生成${kindMeta[kind].label}模型`
        }}
      </button>
    </footer>
  </aside>
</template>

<style scoped>
.bim-panel {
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
.bim-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px 10px;
  border-bottom: 1px solid var(--line);
}
.bim-head__eyebrow {
  margin: 0;
  font-size: 8px;
  letter-spacing: 0.2em;
  color: var(--muted-2);
}
.bim-head__title {
  margin: 3px 0 0;
  font-size: 14px;
  font-weight: 500;
  color: var(--text);
  letter-spacing: 0.02em;
}
.bim-head__close {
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
.bim-head__close:hover {
  color: var(--text);
  border-color: var(--line);
}
.bim-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-bottom: 6px;
}

.mode {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 3px;
  margin: 12px 14px 0;
  padding: 3px;
  border: 1px solid var(--line);
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.02);
}
.mode__btn {
  height: 28px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--muted);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 2px;
  cursor: pointer;
  transition: color 0.16s, background 0.16s, border-color 0.16s;
}
.mode__btn.is-on {
  color: var(--accent);
  border-color: rgba(242, 163, 60, 0.38);
  background: rgba(242, 163, 60, 0.1);
}
.mode__hint {
  margin: 0 14px;
  padding: 7px 0 2px;
  font-size: 9px;
  letter-spacing: 0.02em;
  color: var(--muted-2);
}

.sec {
  padding: 12px 14px 0;
  margin-top: 10px;
  border-top: 1px solid var(--line-soft);
}
.sec:first-of-type {
  margin-top: 6px;
}
.sec__title {
  margin: 0 0 8px;
  font-family: var(--font-mono);
  font-size: 9px;
  font-weight: 400;
  letter-spacing: 0.18em;
  color: var(--muted-2);
}
.sec__select {
  height: 30px;
  margin-bottom: 8px;
  font-family: var(--font-mono);
  font-size: 11px;
}

.kv {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 28px;
  font-size: 11.5px;
  color: var(--text-dim);
}
.kv b {
  font-weight: 400;
  font-size: 10px;
  color: var(--accent);
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tip {
  margin: 8px 0 2px;
  font-size: 10px;
  line-height: 1.6;
  color: var(--muted-2);
}
.tip.mono {
  font-size: 9px;
}

.check {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  border-top: 1px dashed var(--line-soft);
  cursor: pointer;
}
.check:first-of-type {
  border-top: none;
}
.check input {
  flex: none;
  width: 13px;
  height: 13px;
  margin: 0;
  appearance: none;
  -webkit-appearance: none;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.03);
  cursor: pointer;
  position: relative;
}
.check input:checked {
  border-color: rgba(242, 163, 60, 0.65);
  background: rgba(242, 163, 60, 0.16);
}
.check input:checked::after {
  content: '';
  position: absolute;
  left: 3.5px;
  top: 0.5px;
  width: 4px;
  height: 8px;
  border-right: 1.5px solid var(--accent);
  border-bottom: 1.5px solid var(--accent);
  transform: rotate(40deg);
}
.check__label {
  flex: 1;
  font-size: 11.5px;
  color: var(--text-dim);
}
.check__meta {
  font-family: var(--font-mono);
  font-size: 9px;
  color: var(--muted-2);
  white-space: nowrap;
}

.progress {
  height: 2px;
  margin: 8px 0 0;
  background: rgba(148, 178, 208, 0.14);
  overflow: hidden;
}
.progress__bar {
  height: 100%;
  background: var(--accent);
  transition: width 0.3s ease;
}

.btn--block {
  width: 100%;
  margin-top: 8px;
}

.recog {
  margin-top: 10px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.02);
  overflow: hidden;
}
.recog__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  font-size: 10.5px;
  color: var(--text-dim);
  border-top: 1px solid var(--line-soft);
}
.recog__row:first-child {
  border-top: none;
}
.recog__conf {
  flex: none;
  font-size: 9px;
  color: #4ade80;
}
.recog__empty {
  margin: 0;
  padding: 8px 9px;
  font-size: 9px;
  color: var(--muted-2);
}

.kind-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}
.kind {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  padding: 6px 8px;
  background: rgba(255, 255, 255, 0.02);
  border: 1px solid var(--line);
  border-radius: 2px;
  cursor: pointer;
  transition: border-color 0.16s, background 0.16s;
}
.kind:hover {
  border-color: rgba(148, 178, 208, 0.4);
}
.kind.is-on {
  border-color: rgba(242, 163, 60, 0.5);
  background: rgba(242, 163, 60, 0.08);
}
.kind__label {
  font-size: 11px;
  color: var(--text-dim);
}
.kind.is-on .kind__label {
  color: var(--accent);
}
.kind__code {
  font-size: 8px;
  letter-spacing: 0.12em;
  color: var(--muted-2);
}

.param {
  padding: 7px 0 8px;
  border-top: 1px dashed var(--line-soft);
}
.param:first-of-type {
  border-top: none;
  padding-top: 0;
}
.param__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
}
.param__label {
  font-size: 11.5px;
  color: var(--text-dim);
}
.param__box {
  display: flex;
  align-items: center;
  gap: 5px;
}
.param__input {
  width: 64px;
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
.param__input:focus {
  outline: none;
  border-color: rgba(242, 163, 60, 0.55);
}
.param__input::-webkit-outer-spin-button,
.param__input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
.param__input {
  -moz-appearance: textfield;
  appearance: textfield;
}
.param__unit {
  min-width: 30px;
  font-size: 9px;
  color: var(--muted-2);
}
.param .range {
  display: block;
  width: 100%;
  margin: 0;
}

.metrics {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}
.metric {
  min-width: 0;
  padding: 7px 8px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.02);
}
.metric__label {
  display: block;
  font-family: var(--font-mono);
  font-size: 8px;
  letter-spacing: 0.08em;
  color: var(--muted-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.metric__value {
  display: block;
  margin-top: 4px;
  font-size: 13px;
  color: var(--accent);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.metric__value i {
  margin-left: 2px;
  font-style: normal;
  font-size: 8px;
  color: var(--muted-2);
}

.shape-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.shape-item {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.02);
}
.shape-item__dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 6px rgba(242, 163, 60, 0.7);
}
.shape-item__dot--bridge {
  background: #d97706;
}
.shape-item__dot--interchange {
  background: #9b6cdc;
}
.shape-item__dot--embankment {
  background: #d8a15a;
}
.shape-item__dot--culvert {
  background: #4a90e2;
}
.shape-item__dot--tunnel {
  background: #52c41a;
}
.shape-item__name {
  flex: 1;
  min-width: 0;
  font-size: 10.5px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.shape-item__del {
  flex: none;
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  font-size: 13px;
  line-height: 1;
  color: var(--muted-2);
  background: transparent;
  border: none;
  cursor: pointer;
}
.shape-item__del:hover {
  color: var(--accent);
}

.bim-foot {
  flex: none;
  padding: 9px 14px 12px;
  border-top: 1px solid var(--line);
  background: rgba(8, 12, 16, 0.98);
}
.bim-foot__hint {
  margin: 0 0 7px;
  font-size: 9px;
  letter-spacing: 0.02em;
  color: var(--muted-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bim-foot__btn {
  width: 100%;
}

@media (max-width: 900px) {
  .bim-panel {
    width: 300px;
  }
}
</style>
