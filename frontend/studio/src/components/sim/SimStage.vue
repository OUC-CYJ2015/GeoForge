<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { SimScenario } from '@/types'
import { SimulationEngine, type EngineLogLevel, type SimFrame, type SimResult } from '@/simulation/engine'
import { buildScenarioSpec } from '@/simulation/scenario'

const props = defineProps<{ scenario: SimScenario | null }>()
const emit = defineEmits<{
  tick: [payload: { progress: number; t: number }]
  log: [payload: { level: EngineLogLevel; text: string }]
  finish: [result: SimResult]
}>()

const canvasEl = ref<HTMLCanvasElement | null>(null)
let engine: SimulationEngine | null = null
let resizeObserver: ResizeObserver | null = null
let alertTimer = 0
let lastEmit = 0

const running = ref(false)
const paused = ref(false)
const finished = ref(false)
const timeScale = ref(4)
const viewLabel = ref('第三人称')
const alert = ref<{ level: 'warn' | 'error'; text: string } | null>(null)

const frame = reactive<SimFrame>({
  t: 0,
  speedKmh: 0,
  ax: 0,
  ay: 0,
  ttc: Infinity,
  frontDistance: Infinity,
  laneOffsetCm: 0,
  progress: 0,
  distanceM: 0,
})

const statusLabel = computed(() => {
  if (!props.scenario) return '未选择工况'
  if (finished.value) return '仿真完成'
  if (running.value) return '仿真运行中'
  if (paused.value) return '已暂停'
  return '就绪'
})

const statusTone = computed(() => {
  if (!props.scenario) return 'idle'
  if (finished.value) return 'done'
  if (running.value) return 'live'
  if (paused.value) return 'hold'
  return 'idle'
})

function applyFrame(f: SimFrame) {
  Object.assign(frame, f)
  running.value = !!engine?.isRunning
  const now = performance.now()
  if (now - lastEmit > 500) {
    lastEmit = now
    emit('tick', { progress: f.progress, t: f.t })
  }
}

function showAlert(level: 'warn' | 'error', text: string) {
  alert.value = { level, text }
  window.clearTimeout(alertTimer)
  alertTimer = window.setTimeout(() => { alert.value = null }, 2600)
}

function run(scenario?: SimScenario | null) {
  const target = scenario ?? props.scenario
  if (!target || !engine) return
  engine.load(buildScenarioSpec(target))
  engine.start()
  running.value = true
  paused.value = false
  finished.value = false
  alert.value = null
}

function toggle() {
  if (!engine) return
  if (engine.isRunning) {
    engine.pause()
    running.value = false
    paused.value = true
  } else if (!engine.isFinished) {
    engine.resume()
    running.value = true
    paused.value = false
  } else {
    run()
  }
}

function reset() {
  engine?.reset()
  running.value = false
  paused.value = false
  finished.value = false
  alert.value = null
}

function switchView() {
  if (!engine) return
  viewLabel.value = engine.switchView()
}

/* 选中工况变化时刷新静态场景（运行中不打断） */
watch(
  () => props.scenario,
  (s) => {
    if (!s || !engine || engine.isRunning) return
    engine.load(buildScenarioSpec(s))
    running.value = false
    paused.value = false
    finished.value = false
    alert.value = null
  },
)

onMounted(() => {
  const canvas = canvasEl.value
  if (!canvas) return

  engine = new SimulationEngine(canvas)
  engine.timeScale = timeScale.value
  engine.onFrame = applyFrame
  engine.onLog = (level, text) => emit('log', { level, text })
  engine.onAlert = showAlert
  engine.onFinish = (result) => {
    running.value = false
    paused.value = false
    finished.value = true
    emit('finish', result)
  }

  if (props.scenario) engine.load(buildScenarioSpec(props.scenario))

  resizeObserver = new ResizeObserver(() => engine?.resize())
  resizeObserver.observe(canvas)
  engine.resize()
})

onBeforeUnmount(() => {
  window.clearTimeout(alertTimer)
  resizeObserver?.disconnect()
  resizeObserver = null
  engine?.dispose()
  engine = null
})

watch(timeScale, (v) => {
  if (engine) engine.timeScale = v
})

defineExpose({ run, pause: () => engine?.pause(), resume: () => engine?.resume(), reset, switchView })
</script>

<template>
  <div class="stage">
    <canvas ref="canvasEl" class="stage__canvas" @dblclick="switchView" />

    <div class="stage__hud">
      <div class="hud__top">
        <span class="hud__status" :class="`is-${statusTone}`">
          <span class="hud__dot" />{{ statusLabel }}
        </span>
        <span class="hud__scenario mono">
          {{ scenario ? `${scenario.type} · ${scenario.targetSpeedKmh} km/h` : '在下方选择一个工况' }}
        </span>
        <span class="hud__view mono">视角 {{ viewLabel }}</span>
      </div>

      <div class="hud__bottom">
        <div class="hud__stats">
          <div class="hud__stat">
            <span class="hud__value">{{ frame.speedKmh.toFixed(0) }}</span>
            <span class="hud__unit mono">km/h</span>
          </div>
          <div class="hud__stat">
            <span class="hud__value">{{ Number.isFinite(frame.ttc) ? frame.ttc.toFixed(1) : '—' }}</span>
            <span class="hud__unit mono">TTC s</span>
          </div>
          <div class="hud__stat">
            <span class="hud__value">{{ Number.isFinite(frame.frontDistance) ? frame.frontDistance.toFixed(0) : '∞' }}</span>
            <span class="hud__unit mono">前车 m</span>
          </div>
          <div class="hud__stat">
            <span class="hud__value">{{ Math.round(frame.progress) }}</span>
            <span class="hud__unit mono">%</span>
          </div>
          <div class="hud__stat hud__stat--dim">
            <span class="hud__value">{{ frame.distanceM >= 1000 ? (frame.distanceM / 1000).toFixed(2) : frame.distanceM.toFixed(0) }}</span>
            <span class="hud__unit mono">{{ frame.distanceM >= 1000 ? 'km' : 'm' }}</span>
          </div>
        </div>

        <div class="hud__controls">
          <button class="hud__btn" @click="toggle">{{ running ? '暂停' : finished ? '重新运行' : '继续' }}</button>
          <button class="hud__btn hud__btn--ghost" @click="reset">重置</button>
          <select v-model.number="timeScale" class="hud__select mono">
            <option :value="1">1×</option>
            <option :value="2">2×</option>
            <option :value="4">4×</option>
            <option :value="8">8×</option>
          </select>
          <button class="hud__btn hud__btn--ghost" @click="switchView">切换视角</button>
        </div>
      </div>
    </div>

    <transition name="alert">
      <div v-if="alert" class="stage__alert" :class="`is-${alert.level}`">{{ alert.text }}</div>
    </transition>

    <div v-if="!scenario" class="stage__empty">
      <p class="display">三维仿真视窗</p>
      <p class="mono">选择工况后点击「执行仿真」</p>
    </div>
  </div>
</template>

<style scoped>
.stage {
  position: relative;
  height: 400px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
  background: #070b0f;
  margin-bottom: 18px;
}
.stage__canvas {
  display: block;
  width: 100%;
  height: 100%;
  cursor: crosshair;
}
.stage__hud {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 12px 14px;
  pointer-events: none;
  background:
    linear-gradient(180deg, rgba(5, 8, 11, 0.72), transparent 22%),
    linear-gradient(0deg, rgba(5, 8, 11, 0.82), transparent 32%);
}
.hud__top {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 11px;
  color: var(--text-dim);
}
.hud__status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border: 1px solid var(--line);
  border-radius: 100px;
  font-size: 10px;
  letter-spacing: 0.08em;
  background: rgba(10, 15, 20, 0.6);
}
.hud__dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--muted-2);
}
.hud__status.is-live { color: var(--accent); border-color: rgba(242, 163, 60, 0.5); }
.hud__status.is-live .hud__dot { background: var(--accent); box-shadow: 0 0 8px rgba(242, 163, 60, 0.7); animation: pulse 1.4s infinite; }
.hud__status.is-done { color: var(--ok); border-color: rgba(62, 230, 160, 0.4); }
.hud__status.is-done .hud__dot { background: var(--ok); }
.hud__status.is-hold { color: var(--accent); }
.hud__scenario {
  font-size: 10px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hud__view {
  margin-left: auto;
  font-size: 10px;
  color: var(--muted-2);
}
.hud__bottom {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
}
.hud__stats {
  display: flex;
  align-items: flex-end;
  gap: 20px;
}
.hud__stat {
  display: flex;
  align-items: baseline;
  gap: 4px;
}
.hud__value {
  font-family: var(--font-mono);
  font-size: 24px;
  line-height: 1;
  color: var(--text);
  letter-spacing: -0.02em;
}
.hud__stat--dim .hud__value {
  font-size: 16px;
  color: var(--text-dim);
}
.hud__unit {
  font-size: 9px;
  color: var(--muted-2);
  letter-spacing: 0.06em;
}
.hud__controls {
  display: flex;
  gap: 6px;
  pointer-events: auto;
}
.hud__btn {
  padding: 5px 11px;
  font-size: 11px;
  color: var(--text);
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 2px;
  background: rgba(12, 18, 24, 0.85);
  transition: border-color 0.16s, color 0.16s;
}
.hud__btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.hud__btn--ghost {
  color: var(--text-dim);
  background: rgba(12, 18, 24, 0.6);
}
.hud__select {
  padding: 4px 6px;
  font-size: 10px;
  color: var(--text-dim);
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 2px;
  background: rgba(12, 18, 24, 0.85);
}
.stage__alert {
  position: absolute;
  top: 52px;
  left: 50%;
  transform: translateX(-50%);
  padding: 7px 16px;
  font-size: 12px;
  letter-spacing: 0.04em;
  border-radius: 2px;
  white-space: nowrap;
  pointer-events: none;
}
.stage__alert.is-warn {
  color: #1a1a1a;
  background: rgba(242, 163, 60, 0.94);
}
.stage__alert.is-error {
  color: #fff;
  background: rgba(214, 69, 69, 0.94);
}
.stage__empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--muted);
  background: rgba(7, 11, 15, 0.55);
  pointer-events: none;
}
.stage__empty .display {
  font-size: 20px;
  color: var(--muted);
}
.stage__empty .mono {
  font-size: 10px;
  color: var(--muted-2);
}
@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
.alert-enter-active,
.alert-leave-active {
  transition: opacity 0.25s, transform 0.25s;
}
.alert-enter-from,
.alert-leave-to {
  opacity: 0;
  transform: translate(-50%, -6px);
}
</style>
