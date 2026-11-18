<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import type { ScenarioDifficulty, ScenarioTraffic, ScenarioWeather, SimRun, SimScenario } from '@/types'
import SimStage from '@/components/sim/SimStage.vue'
import type { EngineLogLevel, SimResult } from '@/simulation/engine'
import { toast } from '@/lib/toast'

const route = useRoute()
const router = useRouter()
const store = useProjectsStore()
store.init()

const id = computed(() => String(route.params.id))
const scenarios = computed(() => store.scenariosOf(id.value))
const runs = computed(() => store.runsOf(id.value))

const selectedScenarioId = ref<string | null>(null)
const selectedRun = ref<SimRun | null>(null)

const stageRef = ref<InstanceType<typeof SimStage> | null>(null)
const runningRunId = ref<string | null>(null)

// 默认选中第一个未执行/最新运行的工况
watch(
  () => [scenarios.value.length, runs.value.length],
  () => {
    if (!selectedScenarioId.value && scenarios.value.length > 0) {
      selectedScenarioId.value = scenarios.value[0].id
    }
    if (!selectedRun.value && runs.value.length > 0) {
      selectedRun.value = runs.value.find((r) => r.status !== 'completed') ?? runs.value[0]
    }
  },
  { immediate: true },
)

const selectedScenario = computed(() =>
  scenarios.value.find((s) => s.id === selectedScenarioId.value) ?? null,
)

/* 新工况表单 */
const formOpen = ref(false)
const form = ref({
  name: '',
  type: '跟车',
  difficulty: 'normal' as ScenarioDifficulty,
  weather: 'clear' as ScenarioWeather,
  traffic: 'medium' as ScenarioTraffic,
  targetSpeedKmh: 80,
  durationSec: 80,
})

const TYPE_PRESETS = ['跟车', '变道', '交叉口直行', '匝道汇入', '紧急避险', '夜间会车']

function submitForm() {
  if (!form.value.name.trim()) {
    form.value.name = `${form.value.type} · ${form.value.weather}`
  }
  const s = store.addScenario({
    projectId: id.value,
    name: form.value.name.trim(),
    type: form.value.type,
    difficulty: form.value.difficulty,
    weather: form.value.weather,
    traffic: form.value.traffic,
    targetSpeedKmh: form.value.targetSpeedKmh,
    durationSec: form.value.durationSec,
  })
  selectedScenarioId.value = s.id
  formOpen.value = false
  form.value = {
    name: '',
    type: '跟车',
    difficulty: 'normal',
    weather: 'clear',
    traffic: 'medium',
    targetSpeedKmh: 80,
    durationSec: 80,
  }
  toast('已新建工况', 'ok')
}

/* 一键智能生成 —— 同时生成 5 个典型工况 */
function aiGenerate() {
  const presets: Array<Omit<typeof form.value, 'name'> & { name: string }> = [
    { name: '雨天跟车', type: '跟车', difficulty: 'normal', weather: 'rain', traffic: 'medium', targetSpeedKmh: 80, durationSec: 90 },
    { name: '夜间变道', type: '变道', difficulty: 'hard', weather: 'night', traffic: 'light', targetSpeedKmh: 90, durationSec: 70 },
    { name: '匝道汇入', type: '匝道汇入', difficulty: 'hard', weather: 'clear', traffic: 'heavy', targetSpeedKmh: 60, durationSec: 80 },
    { name: '交叉口直行', type: '交叉口直行', difficulty: 'normal', weather: 'clear', traffic: 'medium', targetSpeedKmh: 60, durationSec: 60 },
    { name: '紧急避险', type: '紧急避险', difficulty: 'extreme', weather: 'clear', traffic: 'medium', targetSpeedKmh: 80, durationSec: 45 },
  ]
  let last: SimScenario | null = null
  for (const p of presets) {
    last = store.addScenario({
      projectId: id.value,
      name: p.name,
      type: p.type,
      difficulty: p.difficulty,
      weather: p.weather,
      traffic: p.traffic,
      targetSpeedKmh: p.targetSpeedKmh,
      durationSec: p.durationSec,
    })
  }
  if (last) selectedScenarioId.value = last.id
  toast('AI 已生成 5 个典型工况', 'ok')
}

function runScenario(target?: SimScenario) {
  const sc = target ?? selectedScenario.value
  if (!sc) return
  if (runningRunId.value) {
    toast('已有仿真在运行，请先等待完成或取消', 'warn')
    return
  }
  const queryModel = route.query.modelId as string | undefined
  const run = store.startRun({
    scenarioId: sc.id,
    modelId: queryModel,
    auto: false,
  })
  selectedScenarioId.value = sc.id
  selectedRun.value = run
  runningRunId.value = run.id
  stageRef.value?.run(sc)
  toast(`仿真已启动 · ${sc.name}`, 'ok')
}

function onStageTick(payload: { progress: number; t: number }) {
  if (!runningRunId.value) return
  store.updateRun(runningRunId.value, { progress: Math.min(99, Math.round(payload.progress)) })
}

function onStageLog(payload: { level: EngineLogLevel; text: string }) {
  if (!runningRunId.value) return
  store.pushRunLog(runningRunId.value, payload.level, payload.text)
}

function onStageFinish(result: SimResult) {
  const runId = runningRunId.value
  if (!runId) return
  store.finishRun(runId, {
    metrics: result.metrics,
    collision: result.collision,
    takeover: result.takeover,
  })
  runningRunId.value = null
  toast(
    result.collision ? '仿真完成 · 检测到碰撞冲突风险' : '仿真完成 · 真实运行指标已归档',
    result.collision ? 'warn' : 'ok',
  )
}

function cancelRun(r: SimRun) {
  store.cancelRun(r.id)
  if (runningRunId.value === r.id) {
    runningRunId.value = null
    stageRef.value?.reset()
  }
}

function goSafety(r: SimRun) {
  if (r.status !== 'completed') {
    toast('仿真尚未完成，无法生成安全评价', 'warn')
    return
  }
  router.push({ name: 'safety', params: { id: id.value }, query: { runId: r.id } })
}

function removeScenario(s: SimScenario) {
  store.removeScenario(s.id)
  if (selectedScenarioId.value === s.id) selectedScenarioId.value = scenarios.value[0]?.id ?? null
}

function fmtDuration(sec: number) {
  if (sec < 60) return `${sec} s`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}′${String(s).padStart(2, '0')}″`
}

const weatherLabel: Record<ScenarioWeather, string> = {
  clear: '晴', cloudy: '多云', rain: '雨', snow: '雪', fog: '雾', night: '夜间',
}
const trafficLabel: Record<ScenarioTraffic, string> = {
  light: '稀疏', medium: '中等', heavy: '拥堵',
}
const diffColor: Record<ScenarioDifficulty, string> = {
  easy: 'var(--sage)',
  normal: 'var(--ok)',
  hard: 'var(--accent)',
  extreme: 'var(--danger)',
}
</script>

<template>
  <div class="sim">
      <section class="sim__main scroll-thin">
        <header class="page-head">
          <div>
            <h2 class="display">驾驶模拟仿真</h2>
            <p class="mono">工况智能生成 · L4 自动驾驶仿真执行</p>
          </div>
          <div class="page-head__actions">
            <button class="btn" @click="formOpen = !formOpen" v-permission="'simulation.generate_scenario'">
              {{ formOpen ? '关闭表单' : '新建工况' }}
            </button>
            <button class="btn btn--primary" @click="aiGenerate()" v-permission="'simulation.generate_scenario'">✨ AI 一键生成 5 工况</button>
          </div>
        </header>

        <SimStage
          ref="stageRef"
          :scenario="selectedScenario"
          @tick="onStageTick"
          @log="onStageLog"
          @finish="onStageFinish"
        />

        <div v-if="formOpen" class="form-card">
          <div class="form-card__head">
            <span class="section-title">新建工况</span>
            <button class="btn btn--sm btn--ghost" @click="formOpen = false">取消</button>
          </div>
          <div class="form-grid">
            <div class="field">
              <label class="field__label">工况名称</label>
              <input v-model="form.name" class="input input--text" placeholder="留空将按类型+天气命名" />
            </div>
            <div class="field">
              <label class="field__label">工况类型</label>
              <select v-model="form.type" class="input">
                <option v-for="t in TYPE_PRESETS" :key="t" :value="t">{{ t }}</option>
              </select>
            </div>
            <div class="field">
              <label class="field__label">难度</label>
              <select v-model="form.difficulty" class="input">
                <option value="easy">轻松</option>
                <option value="normal">常规</option>
                <option value="hard">困难</option>
                <option value="extreme">极端</option>
              </select>
            </div>
            <div class="field">
              <label class="field__label">天气</label>
              <select v-model="form.weather" class="input">
                <option value="clear">晴</option>
                <option value="cloudy">多云</option>
                <option value="rain">雨</option>
                <option value="snow">雪</option>
                <option value="fog">雾</option>
                <option value="night">夜间</option>
              </select>
            </div>
            <div class="field">
              <label class="field__label">交通密度</label>
              <select v-model="form.traffic" class="input">
                <option value="light">稀疏</option>
                <option value="medium">中等</option>
                <option value="heavy">拥堵</option>
              </select>
            </div>
            <div class="field">
              <label class="field__label">设计速度 km/h</label>
              <input v-model.number="form.targetSpeedKmh" class="input" type="number" min="20" max="200" />
            </div>
            <div class="field">
              <label class="field__label">持续时长 s</label>
              <input v-model.number="form.durationSec" class="input" type="number" min="10" max="600" />
            </div>
          </div>
          <div class="form-card__foot">
            <span class="mono">提示：L4 仿真将以本车目标速度沿规划轨迹行驶，并根据交通密度随机生成干扰车辆。</span>
            <button class="btn btn--primary" @click="submitForm()" v-permission="'simulation.generate_scenario'">创建工况</button>
          </div>
        </div>

        <div v-if="scenarios.length === 0" class="empty">
          <p class="display">还没有工况</p>
          <p class="mono">点击 “AI 一键生成 5 工况” 或 “新建工况” 开始</p>
        </div>

        <div v-else class="scenario-grid">
          <article
            v-for="s in scenarios"
            :key="s.id"
            class="s-card"
            :class="{ 'is-on': selectedScenarioId === s.id }"
            @click="selectedScenarioId = s.id"
          >
            <div class="s-card__top">
              <h3>{{ s.name }}</h3>
              <span
                class="chip"
                :style="{ color: diffColor[s.difficulty], borderColor: diffColor[s.difficulty] }"
              >
                {{
                  { easy: '轻松', normal: '常规', hard: '困难', extreme: '极端' }[s.difficulty]
                }}
              </span>
            </div>
            <div class="s-card__meta mono">
              <span>{{ s.type }}</span>
              <span>· {{ weatherLabel[s.weather] }}</span>
              <span>· {{ trafficLabel[s.traffic] }}</span>
              <span>· {{ s.targetSpeedKmh }} km/h</span>
              <span>· {{ fmtDuration(s.durationSec) }}</span>
            </div>
            <div class="s-card__foot" @click.stop>
              <button class="btn btn--sm btn--primary" @click="runScenario(s)" v-permission="'simulation.run'">执行仿真</button>
              <button class="btn btn--sm btn--ghost" @click="removeScenario(s)" v-permission="'simulation.delete'">删除</button>
            </div>
          </article>
        </div>

        <div v-if="runs.length > 0" class="runs-block">
          <span class="section-title">历史仿真运行</span>
          <div class="run-list">
            <button
              v-for="r in runs"
              :key="r.id"
              class="run-item"
              :class="{ 'is-on': selectedRun?.id === r.id }"
              @click="selectedRun = r"
            >
              <span class="run-item__dot" :class="`dot-${r.status}`" />
              <span class="run-item__name">{{ r.scenarioName }}</span>
              <span class="mono run-item__pct">
                {{
                  r.status === 'completed'
                    ? '完成'
                    : r.status === 'running'
                      ? `${r.progress}%`
                      : r.status === 'failed'
                        ? '失败'
                        : '—'
                }}
              </span>
            </button>
          </div>
        </div>
      </section>

      <aside class="sim__side scroll-thin">
        <div v-if="!selectedRun" class="side-empty">
          <p class="display">选择或执行一次仿真</p>
          <p class="mono">运行结果、日志、指标会显示在这里</p>
        </div>

        <div v-else class="side-run">
          <div class="side-run__head">
            <span class="eyebrow mono">运行 · {{ selectedRun.id.slice(-6) }}</span>
            <h3>{{ selectedRun.scenarioName }}</h3>
            <div class="side-run__status">
              <span class="chip" :class="{
                'chip--ok': selectedRun.status === 'completed',
                'chip--warn': selectedRun.status === 'running' || selectedRun.status === 'paused',
                'chip--muted': selectedRun.status === 'draft' || selectedRun.status === 'generating' || selectedRun.status === 'ready',
                'chip--accent': selectedRun.status === 'failed',
              }">
                <span class="dot" />{{
                  {
                    draft: '草稿', generating: '生成中', ready: '就绪',
                    running: '运行中', paused: '暂停', completed: '完成', failed: '失败',
                  }[selectedRun.status]
                }}
              </span>
            </div>
          </div>

          <div v-if="selectedRun.status === 'running'" class="side-run__progress">
            <div class="side-run__track">
              <span :style="{ width: `${selectedRun.progress}%` }" />
            </div>
            <span class="mono">{{ selectedRun.progress }}%</span>
            <button class="btn btn--sm btn--ghost" @click="cancelRun(selectedRun)" v-permission="'simulation.cancel'">取消</button>
          </div>

          <div v-if="selectedRun.status === 'completed'" class="side-run__metrics">
            <span class="section-title">仿真指标</span>
            <div class="metrics-grid">
              <div class="metric">
                <span class="metric__label">平均速度</span>
                <span class="metric__num">{{ selectedRun.metrics?.avgSpeedKmh.toFixed(0) ?? '—' }}</span>
                <span class="metric__unit mono">km/h</span>
              </div>
              <div class="metric">
                <span class="metric__label">峰值速度</span>
                <span class="metric__num">{{ selectedRun.metrics?.maxSpeedKmh.toFixed(0) ?? '—' }}</span>
                <span class="metric__unit mono">km/h</span>
              </div>
              <div class="metric">
                <span class="metric__label">TTC 最小</span>
                <span class="metric__num">{{ selectedRun.metrics?.minTtcSec.toFixed(1) ?? '—' }}</span>
                <span class="metric__unit mono">s</span>
              </div>
              <div class="metric">
                <span class="metric__label">车头时距</span>
                <span class="metric__num">{{ selectedRun.metrics?.headwaySec.toFixed(1) ?? '—' }}</span>
                <span class="metric__unit mono">s</span>
              </div>
              <div class="metric">
                <span class="metric__label">横向偏离</span>
                <span class="metric__num">{{ selectedRun.metrics?.laneDeviationCm.toFixed(0) ?? '—' }}</span>
                <span class="metric__unit mono">cm</span>
              </div>
              <div class="metric">
                <span class="metric__label">制动次数</span>
                <span class="metric__num">{{ selectedRun.metrics?.brakeCount ?? '—' }}</span>
                <span class="metric__unit mono">次</span>
              </div>
            </div>
            <button class="btn btn--primary" style="width: 100%" @click="goSafety(selectedRun)">
              基于本次运行生成安全评价 →
            </button>
          </div>

          <div class="side-run__logs">
            <span class="section-title">运行日志</span>
            <div class="log-stream" ref="logStream">
              <div
                v-for="(log, i) in selectedRun.logs"
                :key="i"
                class="log-line"
                :class="`log-${log.level}`"
              >
                <span class="mono log-line__t">{{ new Date(log.t).toLocaleTimeString('zh-CN') }}</span>
                <span class="log-line__text">{{ log.text }}</span>
              </div>
            </div>
          </div>
        </div>
      </aside>
    </div>
</template>

<style scoped>
.sim {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 460px;
  height: 100%;
}
.sim__main {
  padding: 22px 30px 30px;
  overflow-y: auto;
}
.sim__side {
  border-left: 1px solid var(--line);
  background: rgba(8, 12, 16, 0.55);
  padding: 22px 22px 30px;
  overflow-y: auto;
}

.page-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 20px;
  margin-bottom: 18px;
}
.page-head h2 {
  font-size: 24px;
  margin: 0 0 4px;
}
.page-head .mono {
  font-size: 10px;
  color: var(--muted-2);
}
.page-head__actions {
  display: flex;
  gap: 10px;
}

.form-card {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: rgba(14, 20, 28, 0.5);
  margin-bottom: 18px;
}
.form-card__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  border-bottom: 1px dashed var(--line);
}
.form-card__head .section-title {
  margin-bottom: 0;
}
.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 12px;
  padding: 14px 16px;
}
.form-card__foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  border-top: 1px dashed var(--line);
}
.form-card__foot .mono {
  font-size: 10px;
  color: var(--muted-2);
}

.scenario-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 12px;
}
.s-card {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: linear-gradient(180deg, rgba(14, 20, 28, 0.55), rgba(10, 15, 20, 0.55));
  padding: 14px;
  cursor: pointer;
  transition: border-color 0.16s, box-shadow 0.16s;
}
.s-card:hover {
  border-color: rgba(242, 163, 60, 0.35);
}
.s-card.is-on {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px rgba(242, 163, 60, 0.25);
}
.s-card__top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.s-card__top h3 {
  margin: 0;
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.s-card__meta {
  margin-top: 4px;
  font-size: 10px;
  color: var(--muted);
  letter-spacing: 0.04em;
}
.s-card__foot {
  display: flex;
  gap: 6px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--line);
}

.runs-block {
  margin-top: 28px;
}
.run-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 6px;
}
.run-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 2px;
  font-size: 12px;
  color: var(--text-dim);
  text-align: left;
  transition: background 0.16s;
}
.run-item:hover {
  background: rgba(255, 255, 255, 0.03);
}
.run-item.is-on {
  background: var(--accent-soft);
  color: var(--text);
}
.run-item__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--muted-2);
}
.dot-running { background: var(--accent); box-shadow: 0 0 8px rgba(242,163,60,.5); }
.dot-completed { background: var(--ok); }
.dot-failed { background: var(--danger); }
.run-item__name {
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.run-item__pct {
  font-size: 10px;
  color: var(--muted);
}

.empty {
  padding: 80px 30px;
  text-align: center;
  color: var(--muted);
}
.empty .display {
  font-size: 22px;
  color: var(--muted);
}
.empty .mono {
  font-size: 10px;
  margin-top: 6px;
}

.side-empty {
  padding: 60px 20px;
  text-align: center;
  color: var(--muted-2);
}
.side-empty .display {
  font-size: 20px;
  color: var(--muted);
}
.side-empty .mono {
  font-size: 10px;
  margin-top: 6px;
}

.side-run__head h3 {
  margin: 4px 0 10px;
  font-size: 18px;
}
.side-run__progress {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px dashed var(--line);
  border-bottom: 1px dashed var(--line);
  margin: 10px 0;
}
.side-run__track {
  flex: 1;
  height: 4px;
  background: rgba(255, 255, 255, 0.06);
}
.side-run__track span {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.3s linear;
}
.side-run__progress .mono {
  font-size: 10px;
  color: var(--muted);
  min-width: 36px;
}

.side-run__metrics {
  padding: 14px 0;
  border-bottom: 1px dashed var(--line);
}
.metrics-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px 14px;
  margin-bottom: 14px;
}
.metric {
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 2px;
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 4px 8px;
  background: rgba(255, 255, 255, 0.015);
}
.metric__label {
  font-size: 10px;
  color: var(--muted-2);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.metric__num {
  grid-row: 2;
  font-family: var(--font-mono);
  font-size: 20px;
  color: var(--accent);
  letter-spacing: -0.02em;
}
.metric__unit {
  grid-row: 2;
  grid-column: 2;
  font-size: 10px;
  color: var(--muted);
  align-self: end;
}

.side-run__logs {
  padding-top: 14px;
}
.log-stream {
  margin-top: 10px;
  max-height: 360px;
  overflow-y: auto;
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid var(--line);
  border-radius: 2px;
  padding: 8px;
}
.log-line {
  display: flex;
  gap: 10px;
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 2px 0;
  line-height: 1.5;
}
.log-line__t {
  color: var(--muted-2);
  flex: none;
}
.log-line__text {
  color: var(--text-dim);
}
.log-warn .log-line__text { color: var(--accent); }
.log-error .log-line__text { color: var(--danger); }
.log-ok .log-line__text { color: var(--ok); }

@media (max-width: 1180px) {
  .sim {
    display: block;
    height: 100%;
    overflow-y: auto;
  }
  .sim__main,
  .sim__side {
    height: auto;
    overflow: visible;
  }
  .sim__side {
    border-left: none;
    border-top: 1px solid var(--line);
  }
}
</style>
