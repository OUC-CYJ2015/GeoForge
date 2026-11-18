<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { SafetyReport, SafetyReportSection } from '@/types'

/**
 * 正文编辑智能体对话框（mock）
 *
 * 当前不依赖后端 Agent 服务，按章节上下文返回模拟回复：
 * 起草初稿 / 润色正文 / 检索条文 / 归纳风险点，可将结果应用到所选章节。
 */
const props = defineProps<{
  report: SafetyReport
  section: SafetyReportSection | null
}>()

const emit = defineEmits<{
  (e: 'apply', payload: { text: string; mode: 'replace' | 'append' }): void
}>()

interface AgentMessage {
  id: number
  role: 'user' | 'agent'
  text: string
  apply?: { text: string; mode: 'replace' | 'append' }
}

const LEVEL_CN: Record<string, string> = {
  excellent: '优秀',
  good: '良好',
  average: '一般',
  poor: '较差',
  critical: '危险',
}

const SEVERITY_CN: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
  critical: '严重',
}

const quickPrompts = ['生成本节初稿', '润色本节文字', '检索规范条文', '解释主要风险']

const messages = ref<AgentMessage[]>([])
const input = ref('')
const pending = ref(false)
const logEl = ref<HTMLDivElement>()
let seq = 0

const sectionLabel = computed(() =>
  props.section ? `${props.section.sectionNo || '附件'}　${props.section.title}` : '未选择章节',
)

const welcome = (): AgentMessage => ({
  id: ++seq,
  role: 'agent',
  text:
    '我是安全评价智能体，当前聚焦「' + sectionLabel.value + '」。\n' +
    '可以帮你起草本节初稿、润色已有正文、检索规范条文，或归纳相关风险点。',
})

function reset() {
  seq = 0
  messages.value = [welcome()]
  pending.value = false
}

watch(() => props.report.id, reset, { immediate: true })

async function scrollBottom() {
  await nextTick()
  const el = logEl.value
  if (el) el.scrollTop = el.scrollHeight
}

function polish(text: string) {
  return text
    .split('\n')
    .map((line) => line.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .map((line) => line.replace(/，{2,}/g, '，').replace(/。{2,}/g, '。'))
    .join('\n')
}

function composeDraft(sec: SafetyReportSection | null) {
  if (!sec) return '请先在左侧选择一个章节。'
  const project = props.report.projectName || props.report.name
  const phase = props.report.phase ?? '初步设计阶段'
  const level = LEVEL_CN[props.report.level] ?? props.report.level

  if (sec.sectionNo === '12.9' || sec.title.includes('主要问题')) {
    const rows = props.report.hazards
      .slice(0, 3)
      .map((h, i) => `（${i + 1}）${h.title}：${h.suggestion ?? '建议下阶段结合现场条件优化设计。'}`)
    return (
      `本项目综合评价得分 ${props.report.totalScore} 分（百分制），安全等级为“${level}”。` +
      (rows.length ? `主要问题及建议措施如下：\n${rows.join('\n')}` : '本次评价未发现影响行车安全的突出问题。')
    )
  }

  const related = props.report.hazards.filter(
    (h) => sec.title.includes(h.category) || sec.title.includes('平面') && h.category === '平面线形',
  )
  const relatedText = related.length
    ? `本节涉及的风险点包括：${related.map((h) => h.title).join('；')}，建议在下阶段设计中逐项落实优化措施。`
    : '本节相关指标总体满足规范要求，建议下阶段结合现场条件复核。'

  return (
    `依据《公路项目安全性评价规范》（JTG B05—2015），结合${project}${phase}设计文件及驾驶模拟仿真结果，` +
    `对${sec.title}相关内容进行核查。\n` +
    `本次评价综合得分 ${props.report.totalScore} 分，安全等级为“${level}”。${relatedText}`
  )
}

function retrieveClauses(sec: SafetyReportSection | null) {
  const no = sec?.sectionNo ?? ''
  const D20 = '《公路路线设计规范》（JTG D20—2017）'
  if (no.startsWith('6')) {
    return (
      `检索到与「${sec?.title}」相关的条文：\n` +
      `${D20} §3.1.2：圆曲线最小半径应满足设计速度对应的一般值要求。\n` +
      `${D20} §3.3.1：最大纵坡不应大于规范规定的限值。\n` +
      `${D20} §3.4：竖曲线半径及长度应满足停车视距与行车舒适性要求。\n` +
      `${D20} §5：各级公路应保证相应的停车视距。`
    )
  }
  if (no.startsWith('5')) {
    return (
      `检索到与运行速度相关的条文：\n` +
      '《公路工程技术标准》（JTG B01—2014）§3.3：设计速度与运行速度应保持协调。\n' +
      '《智能运输系统 自适应巡航控制系统 性能要求与检测方法》（ISO 15622）：TTC 应满足安全阈值要求。'
    )
  }
  return (
    `检索到与「${sec?.title ?? '报告正文'}」相关的条文：\n` +
    '《公路项目安全性评价规范》（JTG B05—2015）§5：初步设计阶段应对路线、路基路面、桥梁、交叉工程及交通工程进行安全性评价。\n' +
    '《公路项目安全性评价规范》（JTG B05—2015）§6：应结合运行速度与线形指标提出设计优化建议。'
  )
}

function summarizeHazards() {
  const rank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 }
  const list = [...props.report.hazards].sort((a, b) => (rank[a.severity] ?? 4) - (rank[b.severity] ?? 4)).slice(0, 3)
  if (!list.length) return '本次评价未识别到显著风险点，建议下阶段结合现场调查补充核查。'
  return (
    `本次评价共识别风险点 ${props.report.hazards.length} 处，优先级较高的包括：\n` +
    list
      .map((h, i) => `${i + 1}. ${h.title}（${h.category} · ${SEVERITY_CN[h.severity] ?? h.severity}）`)
      .join('\n') +
    '\n可结合 12.9 节“主要问题及建议措施”表逐项落实。'
  )
}

function buildReply(question: string): { text: string; apply?: AgentMessage['apply'] } {
  const sec = props.section
  if (question.includes('润色')) {
    const source = sec?.body?.trim()
    if (!source) {
      return { text: '本节暂无正文内容。可以先让我“生成本节初稿”，再基于初稿进行润色。' }
    }
    const polished = polish(source)
    return {
      text: `第 ${sec?.sectionNo || '附件'} 节润色完成，已统一标点与句式，可替换本节原稿：\n\n${polished}`,
      apply: { text: polished, mode: 'replace' },
    }
  }
  if (question.includes('生成') || question.includes('初稿')) {
    const draft = composeDraft(sec)
    return {
      text: `已根据评价结果起草第 ${sec?.sectionNo || '附件'} 节，可插入本节后继续修改：\n\n${draft}`,
      apply: { text: draft, mode: 'append' },
    }
  }
  if (question.includes('条文')) {
    return { text: retrieveClauses(sec) }
  }
  if (question.includes('风险')) {
    return { text: summarizeHazards() }
  }
  return {
    text:
      `收到。围绕「${sec?.title ?? '报告正文'}」，我可以：\n` +
      '（1）按评价结果起草本节初稿；\n' +
      '（2）润色并规范化现有正文；\n' +
      '（3）检索 JTG B05—2015 等规范条文；\n' +
      '（4）归纳相关风险点。\n' +
      '直接点击下方快捷指令即可开始。',
  }
}

function send(text?: string) {
  const question = (text ?? input.value).trim()
  if (!question || pending.value) return
  messages.value.push({ id: ++seq, role: 'user', text: question })
  input.value = ''
  pending.value = true
  scrollBottom()
  window.setTimeout(() => {
    const reply = buildReply(question)
    messages.value.push({ id: ++seq, role: 'agent', ...reply })
    pending.value = false
    scrollBottom()
  }, 650)
}

function onEnter(event: KeyboardEvent) {
  if (event.shiftKey) return
  event.preventDefault()
  send()
}

function apply(message: AgentMessage) {
  if (!message.apply) return
  emit('apply', message.apply)
}
</script>

<template>
  <aside class="agent">
    <header class="agent__head">
      <span class="agent__avatar">AI</span>
      <div class="agent__id">
        <strong>安全评价智能体</strong>
        <span class="mono">DeepSeek · mock</span>
      </div>
      <span class="agent__status mono"><i />在线</span>
    </header>

    <div class="agent__ctx mono">
      <span>当前章节</span>
      <strong>{{ sectionLabel }}</strong>
    </div>

    <div ref="logEl" class="agent__log scroll-thin">
      <div
        v-for="m in messages"
        :key="m.id"
        class="msg"
        :class="`msg--${m.role}`"
      >
        <div class="msg__bubble">{{ m.text }}</div>
        <div v-if="m.apply" class="msg__actions">
          <button type="button" class="btn btn--sm" @click="apply(m)">应用到本节</button>
        </div>
      </div>
      <div v-if="pending" class="msg msg--agent">
        <div class="msg__bubble agent__typing">
          <i /><i /><i /> 正在生成建议…
        </div>
      </div>
    </div>

    <div class="agent__quick">
      <button
        v-for="p in quickPrompts"
        :key="p"
        type="button"
        class="agent__quick-btn"
        :disabled="pending"
        @click="send(p)"
      >
        {{ p }}
      </button>
    </div>

    <div class="agent__input">
      <textarea
        v-model="input"
        class="input"
        rows="2"
        placeholder="向智能体提问，Enter 发送 / Shift+Enter 换行"
        @keydown.enter="onEnter"
      />
      <button type="button" class="btn btn--primary" :disabled="pending || !input.trim()" @click="send()">
        发送
      </button>
    </div>
  </aside>
</template>

<style scoped>
.agent {
  position: sticky;
  top: 0;
  display: flex;
  flex-direction: column;
  height: min(700px, calc(100vh - 230px));
  min-height: 420px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel);
  overflow: hidden;
}

.agent__head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 14px;
  border-bottom: 1px solid var(--line);
}

.agent__avatar {
  width: 28px;
  height: 28px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 1px solid rgba(242, 163, 60, 0.35);
  background: var(--accent-soft);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.06em;
}

.agent__id {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.agent__id strong {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text);
}

.agent__id .mono {
  font-size: 9px;
  color: var(--muted-2);
  letter-spacing: 0.08em;
}

.agent__status {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 9px;
  color: var(--ok);
  letter-spacing: 0.08em;
}

.agent__status i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ok);
  box-shadow: 0 0 6px currentColor;
}

.agent__ctx {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 14px;
  border-bottom: 1px solid var(--line);
  font-size: 9.5px;
  color: var(--muted-2);
  letter-spacing: 0.04em;
}

.agent__ctx strong {
  font-weight: 400;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agent__log {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.msg {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 94%;
}

.msg--user {
  align-self: flex-end;
  align-items: flex-end;
}

.msg__bubble {
  padding: 9px 12px;
  border-radius: 10px;
  font-size: 12.5px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
}

.msg--agent .msg__bubble {
  background: rgba(255, 255, 255, 0.035);
  border: 1px solid var(--line);
  border-top-left-radius: 3px;
  color: var(--text-dim);
}

.msg--user .msg__bubble {
  background: var(--accent-soft);
  border: 1px solid rgba(242, 163, 60, 0.32);
  border-top-right-radius: 3px;
  color: var(--text);
}

.msg__actions {
  display: flex;
  gap: 8px;
}

.agent__typing {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--muted);
}

.agent__typing i {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--accent);
  animation: agentBlink 1.1s infinite ease-in-out;
}

.agent__typing i:nth-child(2) {
  animation-delay: 0.16s;
}

.agent__typing i:nth-child(3) {
  animation-delay: 0.32s;
}

@keyframes agentBlink {
  0%,
  70%,
  100% {
    opacity: 0.25;
  }
  35% {
    opacity: 1;
  }
}

.agent__quick {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 0 14px 10px;
}

.agent__quick-btn {
  padding: 4px 9px;
  border: 1px solid var(--line);
  border-radius: 999px;
  font-size: 10.5px;
  color: var(--muted);
  transition: border-color 0.15s, color 0.15s, background 0.15s;
}

.agent__quick-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}

.agent__quick-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.agent__input {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 10px 12px 12px;
  border-top: 1px solid var(--line);
}

.agent__input textarea {
  flex: 1;
  min-height: 54px;
  max-height: 120px;
  resize: none;
  line-height: 1.6;
  font-family: inherit;
}

.agent__input .btn {
  height: 54px;
}
</style>
