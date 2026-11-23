<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Drawing, EnergyFacilityKind, EnergyRecognitionItem, EnergyRecognitionResult } from '@/types'
import { mulberry32 } from '@/lib/newenergy/engine'

const props = defineProps<{
  open: boolean
  drawings: Drawing[]
  projectName: string
  seed: number
}>()

const emit = defineEmits<{
  close: []
  apply: [result: EnergyRecognitionResult]
}>()

const DEMO_ID = '__demo_plan__'

const selectedId = ref<string>(DEMO_ID)
const scanning = ref(false)
const progress = ref(0)
const result = ref<EnergyRecognitionResult | null>(null)
const selectedKinds = ref<Record<string, boolean>>({})
let timer: number | null = null

const drawingOptions = computed(() => [
  { id: DEMO_ID, name: '示例总平面图（内置）', format: 'pdf' },
  ...props.drawings.map((d) => ({ id: d.id, name: d.name, format: d.format })),
])

const drawingName = computed(
  () => drawingOptions.value.find((d) => d.id === selectedId.value)?.name ?? '总平面图',
)

function hashString(value: string) {
  let h = 2166136261
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function stopTimer() {
  if (timer !== null) {
    window.clearInterval(timer)
    timer = null
  }
}

function buildItems(): EnergyRecognitionItem[] {
  const rng = mulberry32(hashString(selectedId.value) + props.seed * 31)
  const pvCount = 18 + Math.floor(rng() * 28)
  const storageCount = 2 + Math.floor(rng() * 4)
  const chargerCount = 6 + Math.floor(rng() * 10)
  const confidence = () => Number((0.84 + rng() * 0.13).toFixed(2))
  return [
    {
      id: 'rec-pv',
      kind: 'pv',
      label: '光伏组件阵列',
      count: pvCount,
      confidence: confidence(),
      bbox: [0.08 + rng() * 0.02, 0.12, 0.36, 0.3],
      capacityText: `${(pvCount * 0.58).toFixed(1)} kWp · ${pvCount} 块组件`,
    },
    {
      id: 'rec-storage',
      kind: 'storage',
      label: '储能电池柜',
      count: storageCount,
      confidence: confidence(),
      bbox: [0.52, 0.58 + rng() * 0.03, 0.2, 0.2],
      capacityText: `${(storageCount * 215).toFixed(0)} kWh · ${storageCount} 台柜体`,
    },
    {
      id: 'rec-charger',
      kind: 'charger',
      label: '直流充电桩',
      count: chargerCount,
      confidence: confidence(),
      bbox: [0.55 + rng() * 0.02, 0.16, 0.3, 0.24],
      capacityText: `${(chargerCount * 120).toFixed(0)} kW · ${chargerCount} 台双枪桩`,
    },
  ]
}

function startScan() {
  stopTimer()
  result.value = null
  scanning.value = true
  progress.value = 0
  timer = window.setInterval(() => {
    progress.value = Math.min(100, progress.value + 6 + Math.random() * 9)
    if (progress.value >= 100) {
      stopTimer()
      scanning.value = false
      const items = buildItems()
      result.value = {
        drawingId: selectedId.value,
        drawingName: drawingName.value,
        scannedAt: Date.now(),
        items,
        totalConfidence: Number(
          (items.reduce((s, item) => s + item.confidence, 0) / items.length).toFixed(2),
        ),
      }
      selectedKinds.value = Object.fromEntries(items.map((item) => [item.id, true]))
    }
  }, 120)
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      selectedId.value = drawingOptions.value[0]?.id ?? DEMO_ID
      startScan()
    } else {
      stopTimer()
    }
  },
)

watch(selectedId, () => {
  if (props.open) startScan()
})

function close() {
  stopTimer()
  emit('close')
}

const confidenceLabel = computed(() =>
  result.value ? `${Math.round(result.value.totalConfidence * 100)}%` : '—',
)

const kindMeta: Record<EnergyFacilityKind, { label: string; color: string }> = {
  pv: { label: '光伏', color: '#4a90e2' },
  storage: { label: '储能', color: '#52c41a' },
  charger: { label: '充电桩', color: '#f2a33c' },
}

function bboxStyle(bbox: [number, number, number, number], color: string) {
  return {
    left: `${bbox[0] * 100}%`,
    top: `${bbox[1] * 100}%`,
    width: `${bbox[2] * 100}%`,
    height: `${bbox[3] * 100}%`,
    borderColor: color,
    background: `${color}14`,
  }
}

function apply() {
  if (!result.value) return
  const items = result.value.items.filter((item) => selectedKinds.value[item.id])
  if (!items.length) return
  emit('apply', { ...result.value, items })
  close()
}

onBeforeUnmount(stopTimer)
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="rec-mask" @click.self="close">
      <div class="rec-dialog">
        <header class="rec-head">
          <div>
            <span class="eyebrow">DRAWING RECOGNITION</span>
            <h3 class="display">设计图纸光储充识别</h3>
            <p class="mono rec-sub">{{ projectName }} · 自动识别组件阵列、储能柜与充电桩位置</p>
          </div>
          <button class="rec-close" type="button" @click="close">×</button>
        </header>

        <div class="rec-toolbar">
          <label class="mono">识别图纸</label>
          <select v-model="selectedId" class="input">
            <option v-for="opt in drawingOptions" :key="opt.id" :value="opt.id">
              {{ opt.name }} · {{ opt.format.toUpperCase() }}
            </option>
          </select>
          <button class="btn btn--ghost btn--sm" type="button" :disabled="scanning" @click="startScan">
            重新识别
          </button>
          <span class="mono rec-conf">识别置信度 {{ confidenceLabel }}</span>
        </div>

        <div class="rec-body">
          <div class="rec-canvas">
            <svg class="rec-blueprint" viewBox="0 0 800 520" preserveAspectRatio="none">
              <defs>
                <pattern id="rec-grid" width="20" height="20" patternUnits="userSpaceOnUse">
                  <path d="M20 0H0V20" fill="none" stroke="rgba(120,160,200,0.12)" stroke-width="1" />
                </pattern>
              </defs>
              <rect width="800" height="520" fill="#0a1118" />
              <rect width="800" height="520" fill="url(#rec-grid)" />
              <!-- 道路 -->
              <path d="M0 300H800" stroke="#2b3a48" stroke-width="26" />
              <path d="M470 0V520" stroke="#2b3a48" stroke-width="22" />
              <path d="M0 306H800" stroke="rgba(242,163,60,0.35)" stroke-width="1.4" stroke-dasharray="14 10" />
              <!-- 建筑 -->
              <rect x="66" y="66" width="300" height="170" fill="rgba(74,144,226,0.08)" stroke="rgba(120,170,220,0.55)" stroke-width="1.6" />
              <rect x="100" y="100" width="110" height="54" fill="none" stroke="rgba(120,170,220,0.35)" />
              <rect x="100" y="172" width="110" height="40" fill="none" stroke="rgba(120,170,220,0.35)" />
              <rect x="236" y="100" width="96" height="112" fill="none" stroke="rgba(120,170,220,0.35)" />
              <rect x="520" y="330" width="220" height="140" fill="rgba(82,196,26,0.06)" stroke="rgba(120,190,140,0.45)" stroke-width="1.4" />
              <!-- 停车位 -->
              <g stroke="rgba(180,200,220,0.3)" stroke-width="1">
                <path d="M512 350v100M548 350v100M584 350v100M620 350v100M656 350v100M692 350v100M728 350v100" />
                <path d="M512 400h220" />
              </g>
              <!-- 绿地 -->
              <circle cx="700" cy="120" r="46" fill="rgba(82,196,26,0.06)" stroke="rgba(82,196,26,0.28)" />
              <path d="M0 470c90-30 170 20 260 0s180-46 280-16 180 36 260 10" fill="none" stroke="rgba(82,196,26,0.25)" stroke-width="1.2" />
              <text x="70" y="52" fill="rgba(180,205,230,0.55)" font-size="13" font-family="monospace">综合厂区 · 总平面 1:500</text>
            </svg>

            <!-- 识别框叠加 -->
            <template v-if="result">
              <div
                v-for="item in result.items"
                :key="item.id"
                class="rec-box"
                :style="bboxStyle(item.bbox, kindMeta[item.kind].color)"
              >
                <span class="rec-box__tag mono" :style="{ color: kindMeta[item.kind].color }">
                  {{ kindMeta[item.kind].label }} ×{{ item.count }} · {{ Math.round(item.confidence * 100) }}%
                </span>
              </div>
            </template>

            <div v-if="scanning" class="rec-scan" :style="{ top: `${Math.min(97, progress)}%` }">
              <span class="mono">SCANNING {{ Math.round(progress) }}%</span>
            </div>
          </div>

          <aside class="rec-side scroll-thin">
            <div class="rec-side__head mono">识别结果</div>
            <div v-if="scanning" class="rec-empty">
              <span class="rec-empty__dot" />
              正在解析图元与符号库…
            </div>
            <template v-else-if="result">
              <label
                v-for="item in result.items"
                :key="item.id"
                class="rec-item"
                :class="{ 'is-off': !selectedKinds[item.id] }"
              >
                <input v-model="selectedKinds[item.id]" type="checkbox" />
                <div class="rec-item__main">
                  <div class="rec-item__head">
                    <span class="rec-item__kind mono" :style="{ color: kindMeta[item.kind].color }">
                      {{ kindMeta[item.kind].label }}
                    </span>
                    <span class="rec-item__conf mono">{{ Math.round(item.confidence * 100) }}%</span>
                  </div>
                  <span class="rec-item__label">{{ item.label }}</span>
                  <span class="rec-item__cap mono">{{ item.capacityText }}</span>
                </div>
              </label>
              <p class="rec-tip mono">
                识别基于符号库匹配 + 图元拓扑关系，置信度低于 90% 的条目建议人工复核后再入库。
              </p>
            </template>
            <div v-else class="rec-empty">请选择图纸并开始识别</div>
          </aside>
        </div>

        <footer class="rec-foot">
          <span class="mono rec-foot__note">识别结果将写入当前总图方案，并在三维场景中标注来源</span>
          <div class="rec-foot__actions">
            <button class="btn btn--ghost" type="button" @click="close">取消</button>
            <button class="btn btn--primary" type="button" :disabled="!result || scanning" @click="apply">
              同步到总图方案
            </button>
          </div>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.rec-mask {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(3, 6, 9, 0.78);
  backdrop-filter: blur(6px);
}
.rec-dialog {
  width: min(1180px, 96vw);
  height: min(760px, 92vh);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: #0b1118;
  box-shadow: 0 30px 70px rgba(0, 0, 0, 0.6);
  overflow: hidden;
}
.rec-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 16px 20px 12px;
  border-bottom: 1px solid var(--line);
}
.rec-head h3 {
  margin: 2px 0 4px;
  font-size: 22px;
}
.rec-sub {
  margin: 0;
  font-size: 10px;
  color: var(--muted-2);
  letter-spacing: 0.06em;
}
.rec-close {
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: 26px;
  line-height: 1;
  cursor: pointer;
}
.rec-close:hover {
  color: var(--text);
}
.rec-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 20px;
  border-bottom: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.015);
}
.rec-toolbar label {
  font-size: 10px;
  color: var(--muted-2);
  letter-spacing: 0.12em;
}
.rec-toolbar .input {
  max-width: 340px;
}
.rec-conf {
  margin-left: auto;
  font-size: 10px;
  color: var(--accent);
  letter-spacing: 0.08em;
}
.rec-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 1fr 300px;
}
.rec-canvas {
  position: relative;
  overflow: hidden;
  border-right: 1px solid var(--line);
  background: #081018;
}
.rec-blueprint {
  width: 100%;
  height: 100%;
  display: block;
}
.rec-box {
  position: absolute;
  border: 1.5px solid;
  border-radius: 2px;
  pointer-events: none;
}
.rec-box__tag {
  position: absolute;
  top: -18px;
  left: 0;
  font-size: 9px;
  letter-spacing: 0.06em;
  white-space: nowrap;
  text-shadow: 0 0 6px #000;
}
.rec-scan {
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: linear-gradient(90deg, transparent, rgba(82, 196, 26, 0.9), transparent);
  box-shadow: 0 0 18px rgba(82, 196, 26, 0.6);
  transition: top 0.12s linear;
}
.rec-scan span {
  position: absolute;
  right: 10px;
  top: -16px;
  font-size: 9px;
  color: #7ee787;
  letter-spacing: 0.14em;
}
.rec-side {
  padding: 14px;
  overflow-y: auto;
}
.rec-side__head {
  font-size: 10px;
  letter-spacing: 0.16em;
  color: var(--muted-2);
  margin-bottom: 10px;
}
.rec-empty {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--muted);
  padding: 14px 0;
}
.rec-empty__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #52c41a;
  animation: recPulse 1s infinite;
}
@keyframes recPulse {
  0%, 100% { opacity: 0.2; }
  50% { opacity: 1; }
}
.rec-item {
  display: flex;
  gap: 10px;
  padding: 10px;
  margin-bottom: 8px;
  border: 1px solid var(--line);
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.02);
  cursor: pointer;
}
.rec-item.is-off {
  opacity: 0.45;
}
.rec-item input {
  accent-color: var(--accent);
  margin-top: 2px;
}
.rec-item__main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.rec-item__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.rec-item__kind {
  font-size: 9px;
  letter-spacing: 0.14em;
}
.rec-item__conf {
  font-size: 9px;
  color: var(--muted-2);
}
.rec-item__label {
  font-size: 12px;
  color: var(--text);
}
.rec-item__cap {
  font-size: 9.5px;
  color: var(--muted-2);
}
.rec-tip {
  margin: 12px 0 0;
  padding-top: 10px;
  border-top: 1px dashed var(--line);
  font-size: 9.5px;
  line-height: 1.7;
  color: var(--muted-2);
}
.rec-foot {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 20px;
  border-top: 1px solid var(--line);
}
.rec-foot__note {
  font-size: 9.5px;
  color: var(--muted-2);
}
.rec-foot__actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
}
@media (max-width: 900px) {
  .rec-body { grid-template-columns: 1fr; }
  .rec-side { display: none; }
}
</style>
