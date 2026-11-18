<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import ProjectShell from '@/components/ProjectShell.vue'
import type { SafetyLevel, SafetyReport } from '@/types'
import { toast } from '@/lib/toast'

const route = useRoute()
const store = useProjectsStore()
store.init()

const id = computed(() => String(route.params.id))
const reports = computed(() => store.reportsOf(id.value))
const runs = computed(() => store.runsOf(id.value))
const drawings = computed(() => store.drawingsOf(id.value))

const selectedId = ref<string | null>(null)
const generateTargetRunId = ref<string | null>((route.query.runId as string) ?? null)

// 默认选中最新报告
const selected = computed<SafetyReport | null>(() => {
  if (selectedId.value) return reports.value.find((r) => r.id === selectedId.value) ?? null
  return reports.value[0] ?? null
})

function generate() {
  const report = store.generateReport({
    projectId: id.value,
    runId: generateTargetRunId.value ?? undefined,
  })
  selectedId.value = report.id
  toast('安全评价报告已生成', 'ok')
}

function remove(r: SafetyReport) {
  store.removeReport(r.id)
  if (selectedId.value === r.id) selectedId.value = reports.value[0]?.id ?? null
  toast('已删除报告', 'ok')
}

function exportPdf(r: SafetyReport) {
  // 浏览器端占位：打印页面
  toast('PDF 导出已提交（后端接入后自动下载）', 'ok')
  console.info('[safety] export as PDF', r.id)
}

function downloadJson(r: SafetyReport) {
  const blob = new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${r.name}.json`
  a.click()
  URL.revokeObjectURL(url)
  toast('JSON 报告已下载', 'ok')
}

const levelInfo: Record<SafetyLevel, { label: string; color: string; bg: string }> = {
  excellent: { label: '优秀', color: 'var(--ok)', bg: 'rgba(74, 222, 128, 0.12)' },
  good: { label: '良好', color: '#86efac', bg: 'rgba(134, 239, 172, 0.12)' },
  average: { label: '一般', color: 'var(--sage)', bg: 'rgba(127, 183, 201, 0.14)' },
  poor: { label: '较差', color: 'var(--accent)', bg: 'var(--accent-soft)' },
  critical: { label: '危险', color: 'var(--danger)', bg: 'rgba(248, 113, 113, 0.14)' },
}

const severityColor = {
  low: '#86efac',
  medium: '#fbbf24',
  high: '#f2a33c',
  critical: '#f87171',
} as const
const severityLabel = { low: '低', medium: '中', high: '高', critical: '严重' } as const
</script>

<template>
  <ProjectShell>
    <div class="safety">
      <section class="safety__main scroll-thin">
        <header class="page-head">
          <div>
            <h2 class="display">安全性评价</h2>
            <p class="mono">基于仿真运行 + 图纸几何 · 自动生成综合安全报告</p>
          </div>
          <div class="page-head__actions">
            <button class="btn btn--primary" @click="generate()" v-permission="'safety.generate_report'">⚡ 生成新报告</button>
          </div>
        </header>

        <div class="generate-panel">
          <div class="generate-panel__head">
            <span class="section-title">生成配置</span>
          </div>
          <div class="generate-panel__body">
            <div class="field">
              <label class="field__label">基于仿真运行（可选）</label>
              <select v-model="generateTargetRunId" class="input">
                <option :value="null">— 不关联运行（仅几何） —</option>
                <option
                  v-for="r in runs.filter(x => x.status === 'completed')"
                  :key="r.id"
                  :value="r.id"
                >
                  {{ r.scenarioName }} · 完成 · {{ new Date(r.endedAt ?? 0).toLocaleString('zh-CN') }}
                </option>
              </select>
              <p class="field__hint">选择一次已完成的仿真运行后，评价将纳入 TTC、横向偏离、制动次数等动态指标。</p>
            </div>
          </div>
        </div>

        <div v-if="!selected" class="empty">
          <p class="display">暂无安全报告</p>
          <p class="mono">点击 “⚡ 生成新报告” 开始；建议先在 “驾驶仿真” 完成一次运行</p>
        </div>

        <template v-else>
          <section class="report-hero">
            <div class="report-hero__left">
              <p class="eyebrow mono">{{ new Date(selected.generatedAt).toLocaleDateString('zh-CN') }}</p>
              <h1 class="display report-hero__title">{{ selected.name }}</h1>
              <p class="report-hero__summary">{{ selected.summary }}</p>
            </div>
            <div
              class="report-hero__score"
              :style="{
                color: levelInfo[selected.level].color,
                background: levelInfo[selected.level].bg,
                borderColor: levelInfo[selected.level].color,
              }"
            >
              <div class="score-num num">{{ selected.totalScore }}</div>
              <div class="score-unit">/ 100</div>
              <div class="score-level">{{ levelInfo[selected.level].label }}</div>
            </div>
          </section>

          <section class="report-metrics">
            <span class="section-title">分项指标</span>
            <div class="metrics-list">
              <div v-for="m in selected.metrics" :key="m.key" class="m-row">
                <div class="m-row__meta">
                  <div class="m-row__name">{{ m.label }}</div>
                  <div class="m-row__note mono">{{ m.note ?? '' }}</div>
                </div>
                <div class="m-row__bar">
                  <div class="m-row__fill" :style="{ width: `${m.score}%` }" :data-score="m.score" />
                </div>
                <div class="m-row__right">
                  <span class="m-row__score num">{{ m.score }}</span>
                  <span class="m-row__weight mono">× {{ m.weight.toFixed(2) }}</span>
                </div>
              </div>
            </div>
          </section>

          <section class="report-hazards">
            <span class="section-title">风险点定位（{{ selected.hazards.length }}）</span>
            <div class="hazards">
              <article v-for="(h, i) in selected.hazards" :key="i" class="h-card">
                <div class="h-card__top">
                  <h4>{{ h.title }}</h4>
                  <span class="chip" :style="{ color: severityColor[h.severity], borderColor: severityColor[h.severity] }">
                    {{ severityLabel[h.severity] }}级风险
                  </span>
                </div>
                <p class="h-card__cat mono">{{ h.category }}</p>
                <p class="h-card__desc">{{ h.description }}</p>
                <div v-if="h.suggestion" class="h-card__sug">
                  <span class="mono">建议</span>
                  <p>{{ h.suggestion }}</p>
                </div>
              </article>
            </div>
          </section>

          <section class="report-footer">
            <button class="btn" @click="downloadJson(selected)" v-permission="'safety.export_json'">下载 JSON</button>
            <button class="btn btn--primary" @click="exportPdf(selected)" v-permission="'safety.export_pdf'">导出 PDF 报告</button>
          </section>
        </template>
      </section>

      <aside class="safety__side scroll-thin">
        <span class="section-title">历史报告 · {{ reports.length }}</span>
        <div v-if="reports.length === 0" class="side-empty">
          <p class="mono">还没有报告</p>
        </div>
        <div v-else class="rlist">
          <button
            v-for="r in reports"
            :key="r.id"
            class="rlist__item"
            :class="{ 'is-on': selectedId === r.id || (selectedId == null && reports[0].id === r.id) }"
            @click="selectedId = r.id"
          >
            <div
              class="rlist__dot"
              :style="{ background: levelInfo[r.level].color }"
            />
            <div class="rlist__body">
              <div class="rlist__name">{{ r.name }}</div>
              <div class="rlist__sub mono">{{ new Date(r.generatedAt).toLocaleDateString('zh-CN') }} · {{ levelInfo[r.level].label }}</div>
            </div>
            <div class="rlist__score num">{{ r.totalScore }}</div>
          </button>
        </div>

        <div v-if="selected" class="side-actions">
          <button class="btn btn--sm btn--ghost" style="width: 100%" @click="remove(selected)" v-permission="'safety.delete_report'">
            删除此报告
          </button>
        </div>
      </aside>
    </div>
  </ProjectShell>
</template>

<style scoped>
.safety {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  height: 100%;
}
.safety__main {
  padding: 22px 30px 30px;
  overflow-y: auto;
}
.safety__side {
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

.generate-panel {
  border: 1px dashed var(--line);
  border-radius: var(--radius);
  margin-bottom: 22px;
  overflow: hidden;
}
.generate-panel__head {
  padding: 10px 16px;
  border-bottom: 1px dashed var(--line);
}
.generate-panel__head .section-title {
  margin-bottom: 0;
}
.generate-panel__body {
  padding: 14px 16px;
}

.report-hero {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 200px;
  gap: 22px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: linear-gradient(180deg, rgba(14, 20, 28, 0.55), rgba(10, 15, 20, 0.55));
  padding: 22px;
  margin-bottom: 22px;
  position: relative;
}
.report-hero__title {
  font-size: 28px;
  margin: 4px 0 10px;
}
.report-hero__summary {
  font-size: 13px;
  line-height: 1.75;
  color: var(--text-dim);
  white-space: pre-line;
  margin: 0;
}
.report-hero__score {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border: 2px solid transparent;
  border-radius: 4px;
  padding: 18px 12px;
  text-align: center;
}
.score-num {
  font-size: 54px;
  letter-spacing: -0.04em;
}
.score-unit {
  font-family: var(--font-mono);
  font-size: 11px;
  opacity: 0.6;
}
.score-level {
  font-size: 14px;
  margin-top: 6px;
  letter-spacing: 0.12em;
}

.report-metrics {
  margin-bottom: 22px;
}
.metrics-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 12px 14px;
}
.m-row {
  display: grid;
  grid-template-columns: 180px minmax(0, 1fr) 110px;
  align-items: center;
  gap: 14px;
  padding: 8px 4px;
}
.m-row__meta {
  min-width: 0;
}
.m-row__name {
  font-size: 13px;
  color: var(--text-dim);
}
.m-row__note {
  font-size: 10px;
  color: var(--muted-2);
  margin-top: 2px;
}
.m-row__bar {
  height: 6px;
  background: rgba(255, 255, 255, 0.06);
  border-radius: 3px;
  overflow: hidden;
}
.m-row__fill {
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--sage));
  transition: width 0.4s ease;
}
.m-row__fill[data-score^="9"],
.m-row__fill[data-score="100"] {
  background: linear-gradient(90deg, #4ade80, #22d3ee);
}
.m-row__fill[data-score^="5"],
.m-row__fill[data-score^="4"],
.m-row__fill[data-score^="3"],
.m-row__fill[data-score^="2"],
.m-row__fill[data-score^="1"] {
  background: linear-gradient(90deg, var(--danger), var(--accent));
}
.m-row__right {
  display: flex;
  justify-content: flex-end;
  align-items: baseline;
  gap: 8px;
}
.m-row__score {
  font-size: 16px;
  color: var(--accent);
}
.m-row__weight {
  font-size: 10px;
  color: var(--muted-2);
}

.report-hazards {
  margin-bottom: 22px;
}
.hazards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 12px;
  margin-top: 4px;
}
.h-card {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 14px;
  background: rgba(14, 20, 28, 0.4);
}
.h-card__top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.h-card__top h4 {
  margin: 0;
  font-size: 14px;
  color: var(--text);
}
.h-card__cat {
  font-size: 10px;
  color: var(--muted-2);
  margin-top: 4px;
}
.h-card__desc {
  font-size: 12.5px;
  color: var(--text-dim);
  line-height: 1.7;
  margin: 10px 0 0;
}
.h-card__sug {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--line);
}
.h-card__sug .mono {
  font-size: 9.5px;
  letter-spacing: 0.1em;
  color: var(--ok);
}
.h-card__sug p {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-dim);
  line-height: 1.6;
}

.report-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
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
  padding: 30px 10px;
  text-align: center;
}
.rlist {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 4px;
}
.rlist__item {
  display: grid;
  grid-template-columns: 8px 1fr auto;
  gap: 10px;
  align-items: center;
  padding: 10px 12px;
  border: 1px solid transparent;
  border-radius: var(--radius);
  text-align: left;
  transition: border-color 0.16s, background 0.16s;
}
.rlist__item:hover {
  border-color: var(--line);
  background: rgba(255, 255, 255, 0.025);
}
.rlist__item.is-on {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.rlist__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.rlist__body {
  min-width: 0;
}
.rlist__name {
  font-size: 12px;
  color: var(--text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rlist__sub {
  font-size: 10px;
  color: var(--muted-2);
  margin-top: 2px;
}
.rlist__score {
  font-size: 16px;
  color: var(--accent);
}
.side-actions {
  margin-top: 20px;
  padding-top: 14px;
  border-top: 1px dashed var(--line);
}
</style>
