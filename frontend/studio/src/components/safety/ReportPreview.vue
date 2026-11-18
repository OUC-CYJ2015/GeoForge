/**
 * 报告预览 —— 按 A4 报告版式渲染整份安全评价报告
 * 支持打印 / 另存为 PDF（浏览器打印），含专家意见附录
 */
<script setup lang="ts">
import { computed } from 'vue'
import type { SafetyReport, SafetyLevel } from '@/types'

const props = defineProps<{ report: SafetyReport }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const levelLabel: Record<SafetyLevel, string> = {
  excellent: '优秀',
  good: '良好',
  average: '一般',
  poor: '较差',
  critical: '危险',
}

const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二']

const chapters = computed(() => props.report.sections.filter((s) => (s.level ?? 1) === 1))
const opinions = computed(() => props.report.expertOpinions ?? [])

function heading(sec: { sectionNo: string; title: string; level?: number }) {
  if ((sec.level ?? 1) === 1) {
    const n = Number(sec.sectionNo.split('.')[0])
    return sec.sectionNo ? `第${CN_NUM[n] ?? n}章  ${sec.title}` : sec.title
  }
  return `${sec.sectionNo}  ${sec.title}`
}

function printDoc() {
  window.print()
}
</script>

<template>
  <div class="rp-overlay">
    <div class="rp-toolbar">
      <div class="rp-toolbar__title">
        <span class="mono">报告预览</span>
        <strong>{{ report.name }}</strong>
      </div>
      <div class="rp-toolbar__actions">
        <button class="btn btn--sm" @click="printDoc">打印 / 导出 PDF</button>
        <button class="btn btn--sm btn--ghost" @click="emit('close')">关闭</button>
      </div>
    </div>

    <div class="rp-scroll scroll-thin">
      <article class="rp-doc">
        <!-- 封面 -->
        <section class="rp-cover">
          <p class="rp-cover__proj">{{ report.projectName || report.name }}</p>
          <p class="rp-cover__phase">{{ report.phase || '初步设计阶段' }}</p>
          <h1 class="rp-cover__title">安全性评价报告</h1>
          <p class="rp-cover__org">{{ report.compiler || 'GeoForge 安全评价中心' }}</p>
          <p class="rp-cover__date">
            {{ new Date(report.generatedAt).toLocaleDateString('zh-CN') }}
          </p>
          <p class="rp-cover__no">报告编号：{{ report.id }}</p>
        </section>

        <!-- 目录 -->
        <section class="rp-page">
          <h2 class="rp-toc-title">目　　录</h2>
          <div v-for="c in chapters" :key="c.sectionNo || c.title" class="rp-toc-row">
            <span>{{ heading(c) }}</span>
          </div>
          <div v-if="report.sections.length === 0" class="rp-note">
            （报告正文尚未生成，请在“正文编辑”中初始化章节）
          </div>
        </section>

        <!-- 正文 -->
        <section v-for="sec in report.sections" :key="sec.sectionNo || sec.title" class="rp-page">
          <h1 v-if="(sec.level ?? 1) === 1" class="rp-h1">{{ heading(sec) }}</h1>
          <h2 v-else-if="sec.level === 2" class="rp-h2">{{ heading(sec) }}</h2>
          <h3 v-else class="rp-h3">{{ heading(sec) }}</h3>

          <p v-for="(line, i) in sec.body.split('\n').filter((x) => x.trim())" :key="i" class="rp-p">
            {{ line }}
          </p>

          <template v-for="(t, ti) in sec.tables ?? []" :key="ti">
            <div class="rp-caption">{{ t.caption }}</div>
            <table class="rp-table">
              <thead>
                <tr>
                  <th v-for="(h, hi) in t.headers" :key="hi">{{ h }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, ri) in t.rows" :key="ri">
                  <td v-for="(cell, ci) in row" :key="ci">{{ cell }}</td>
                </tr>
              </tbody>
            </table>
          </template>
        </section>

        <!-- 专家意见 -->
        <section v-if="opinions.length" class="rp-page">
          <h1 class="rp-h1">附件　专家评审意见</h1>
          <p class="rp-p">
            本次评价共收到专家意见 {{ opinions.length }} 条，其中采纳
            {{ opinions.filter((o) => o.adopted).length }} 条，逐条处理情况见下表。
          </p>
          <table class="rp-table">
            <thead>
              <tr>
                <th style="width: 8%">序号</th>
                <th style="width: 16%">专家</th>
                <th style="width: 14%">单位</th>
                <th>意见内容</th>
                <th style="width: 10%">是否采纳</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(o, i) in opinions" :key="o.id">
                <td>{{ i + 1 }}</td>
                <td>{{ o.expertName }}{{ o.title ? `（${o.title}）` : '' }}</td>
                <td>{{ o.organization || '—' }}</td>
                <td style="text-align: left">
                  {{ o.content }}
                  <div v-if="o.reply" class="rp-reply">处理说明：{{ o.reply }}</div>
                </td>
                <td>{{ o.adopted ? '采纳' : '未采纳' }}</td>
              </tr>
            </tbody>
          </table>
        </section>
      </article>
    </div>
  </div>
</template>

<style>
/* 打印：仅保留报告正文 */
@media print {
  body * {
    visibility: hidden;
  }
  .rp-doc,
  .rp-doc * {
    visibility: visible;
  }
  .rp-doc {
    position: absolute;
    left: 0;
    top: 0;
    width: 100%;
    box-shadow: none;
    margin: 0;
  }
  .rp-toolbar {
    display: none !important;
  }
  .rp-scroll {
    overflow: visible !important;
    padding: 0 !important;
  }
  .rp-page {
    page-break-after: always;
  }
}
</style>

<style scoped>
.rp-overlay {
  position: fixed;
  inset: 0;
  z-index: 80;
  background: rgba(8, 12, 16, 0.72);
  backdrop-filter: blur(4px);
  display: flex;
  flex-direction: column;
}

.rp-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 18px;
  border-bottom: 1px solid var(--line, #24303a);
  background: var(--panel, #131a20);
}

.rp-toolbar__title {
  display: flex;
  align-items: baseline;
  gap: 12px;
  color: var(--text, #e6edf3);
  font-size: 13px;
}

.rp-toolbar__actions {
  display: flex;
  gap: 8px;
}

.rp-scroll {
  flex: 1;
  overflow: auto;
  padding: 26px 0 60px;
}

.rp-doc {
  width: 21cm;
  min-height: 29.7cm;
  margin: 0 auto;
  background: #fff;
  color: #111;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
  font-family: 'SimSun', '宋体', 'Songti SC', serif;
  font-size: 12pt;
  line-height: 1.95;
}

.rp-cover {
  min-height: 29.7cm;
  padding: 4.2cm 3.2cm 2.5cm;
  text-align: center;
  page-break-after: always;
}

.rp-cover__proj {
  font-family: 'SimHei', '黑体', sans-serif;
  font-size: 22pt;
  font-weight: 700;
  margin: 0 0 18pt;
  text-indent: 0;
}

.rp-cover__phase {
  font-family: 'SimHei', '黑体', sans-serif;
  font-size: 18pt;
  font-weight: 700;
  margin: 0;
  text-indent: 0;
}

.rp-cover__title {
  font-family: 'SimHei', '黑体', sans-serif;
  font-size: 34pt;
  font-weight: 700;
  letter-spacing: 4px;
  margin: 14pt 0 120pt;
}

.rp-cover__org {
  font-family: 'SimHei', '黑体', sans-serif;
  font-size: 16pt;
  margin: 0 0 10pt;
  text-indent: 0;
}

.rp-cover__date,
.rp-cover__no {
  font-size: 12pt;
  margin: 4pt 0;
  text-indent: 0;
}

.rp-page {
  padding: 2.5cm 3.2cm;
}

.rp-toc-title {
  font-family: 'SimHei', '黑体', sans-serif;
  font-size: 16pt;
  text-align: center;
  letter-spacing: 6px;
  margin: 0 0 22pt;
}

.rp-toc-row {
  font-size: 12pt;
  line-height: 2.1;
  border-bottom: 1px dotted #999;
}

.rp-note {
  margin-top: 18pt;
  color: #777;
  font-size: 11pt;
}

.rp-h1 {
  font-family: 'SimHei', '黑体', sans-serif;
  font-size: 15pt;
  font-weight: 700;
  text-align: center;
  margin: 0 0 16pt;
  page-break-before: always;
}

.rp-page:first-of-type .rp-h1 {
  page-break-before: avoid;
}

.rp-h2 {
  font-family: 'SimHei', '黑体', sans-serif;
  font-size: 13.5pt;
  font-weight: 700;
  margin: 16pt 0 8pt;
}

.rp-h3 {
  font-family: 'SimHei', '黑体', sans-serif;
  font-size: 12pt;
  font-weight: 700;
  margin: 10pt 0 6pt;
}

.rp-p {
  margin: 0 0 6pt;
  text-indent: 2em;
  text-align: justify;
  white-space: pre-wrap;
}

.rp-caption {
  text-align: center;
  font-size: 10.5pt;
  font-weight: 700;
  margin: 10pt 0 4pt;
}

.rp-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 10.5pt;
  margin-bottom: 12pt;
}

.rp-table th,
.rp-table td {
  border: 0.5pt solid #000;
  padding: 4pt 6pt;
  text-align: center;
  vertical-align: middle;
  line-height: 1.7;
}

.rp-table th {
  font-weight: 700;
}

.rp-reply {
  margin-top: 4pt;
  color: #555;
  font-size: 10pt;
}
</style>
