<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import ProjectShell from '@/components/ProjectShell.vue'
import type { ModelKind, RoadModel } from '@/types'
import { toast } from '@/lib/toast'

const route = useRoute()
const router = useRouter()
const store = useProjectsStore()
store.init()

const id = computed(() => String(route.params.id))
const models = computed(() => store.modelsOf(id.value))

function goScene(m: RoadModel) {
  store.updateModel(m.id, { sceneId: m.id })
  router.push({ name: 'scene', params: { id: id.value } })
}

function goSimulation(m: RoadModel) {
  router.push({ name: 'simulation', params: { id: id.value }, query: { modelId: m.id } })
}

function goSafety(m: RoadModel) {
  router.push({ name: 'safety', params: { id: id.value }, query: { modelId: m.id } })
}

function createQuick() {
  const project = store.byId(id.value)
  if (!project) return
  const kinds: ModelKind[] = ['road', 'intersection', 'bridge']
  const kind = kinds[Math.floor(Math.random() * kinds.length)]
  const model = store.addModel({
    projectId: id.value,
    name: `${project.name} · 新建 ${kind === 'road' ? '道路' : kind === 'intersection' ? '交叉口' : '桥梁'} 模型`,
    kind,
    terrainSeed: project.seed,
    lengthKm: 3,
    lanes: 2,
    designSpeedKmh: 80,
  })
  toast(`已创建 ${model.name}`, 'ok')
}

function remove(m: RoadModel) {
  store.removeModel(m.id)
  toast('已删除模型', 'ok')
}

function kindLabel(k: ModelKind) {
  return { terrain: '地形底座', road: '道路', bridge: '桥梁', intersection: '交叉口', scenario: '场景' }[k]
}
</script>

<template>
  <ProjectShell>
    <div class="models scroll-thin">
      <header class="page-head">
        <div>
          <h2 class="display">模型库</h2>
          <p class="mono">地形底座 · 道路 · 桥梁 · 交叉口</p>
        </div>
        <div class="page-head__actions">
          <button class="btn" @click="router.push({ name: 'scene', params: { id } })">打开三维场景</button>
          <button class="btn btn--primary" @click="createQuick()" v-permission="'models.create'">快速创建模型</button>
        </div>
      </header>

      <section v-if="models.length === 0" class="empty">
        <p class="display">尚未建模</p>
        <p class="mono">基于地形底座创建道路 / 交叉口 / 桥梁模型，再进入驾驶仿真</p>
      </section>

      <section v-else class="cards">
        <article v-for="m in models" :key="m.id" class="mcard">
          <div class="mcard__cover" :class="`kind-${m.kind}`">
            <span class="mcard__icon">{{
              { terrain: '⛰', road: '🛣', bridge: '🌉', intersection: '✚', scenario: '🏙' }[m.kind]
            }}</span>
          </div>
          <div class="mcard__body">
            <div class="mcard__head">
              <h3>{{ m.name }}</h3>
              <span
                class="chip"
                :class="
                  m.status === 'ready' ? 'chip--ok' : m.status === 'building' ? 'chip--warn' : 'chip--muted'
                "
              >
                {{ m.status === 'ready' ? '就绪' : m.status === 'building' ? '构建中' : '草稿' }}
              </span>
            </div>
            <div class="mcard__meta mono">
              <span>{{ kindLabel(m.kind) }}</span>
              <span v-if="m.lengthKm">· {{ m.lengthKm.toFixed(1) }} km</span>
              <span v-if="m.lanes">· {{ m.lanes }} 车道</span>
              <span v-if="m.designSpeedKmh">· {{ m.designSpeedKmh }} km/h</span>
            </div>
          </div>
          <div class="mcard__foot">
            <button class="btn btn--sm" @click="goScene(m)">打开场景</button>
            <button class="btn btn--sm" @click="goSimulation(m)">驾驶仿真</button>
            <button class="btn btn--sm btn--ghost" @click="goSafety(m)">安全评价</button>
            <button class="btn btn--sm btn--ghost" @click="remove(m)" v-permission="'models.delete'">删除</button>
          </div>
        </article>
      </section>

      <section class="capability">
        <div class="capability__head">
          <span class="section-title">建模能力路线图</span>
        </div>
        <div class="capability__grid">
          <div class="cap">
            <span class="cap__tag cap__tag--done">已有</span>
            <h4>地形底座</h4>
            <p>从 DEM 瓦片构建三维地形网格，程序化纹理与卫星影像镶嵌。</p>
          </div>
          <div class="cap">
            <span class="cap__tag cap__tag--now">开发中</span>
            <h4>道路模板</h4>
            <p>基于参数化道路模板自动生成路面、车道线、路肩与路拱。</p>
          </div>
          <div class="cap">
            <span class="cap__tag">规划</span>
            <h4>交叉口</h4>
            <p>T 型 / 十字 / 环岛自动建模与信号配时预演。</p>
          </div>
          <div class="cap">
            <span class="cap__tag">规划</span>
            <h4>桥梁与附属</h4>
            <p>梁桥 / 拱桥 / 高架桥模板，护栏与照明布置。</p>
          </div>
        </div>
      </section>
    </div>
  </ProjectShell>
</template>

<style scoped>
.models {
  padding: 22px 30px 30px;
  height: 100%;
  overflow-y: auto;
}
.page-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 20px;
  margin-bottom: 20px;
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

.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 14px;
}
.mcard {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: linear-gradient(180deg, rgba(14, 20, 28, 0.6), rgba(10, 15, 20, 0.6));
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.mcard__cover {
  height: 110px;
  display: grid;
  place-items: center;
  background: linear-gradient(135deg, rgba(242, 163, 60, 0.14), rgba(127, 183, 201, 0.1));
  border-bottom: 1px solid var(--line);
  position: relative;
  overflow: hidden;
}
.mcard__cover::before {
  content: '';
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(rgba(148, 178, 208, 0.06) 1px, transparent 1px),
    linear-gradient(90deg, rgba(148, 178, 208, 0.06) 1px, transparent 1px);
  background-size: 24px 24px;
}
.mcard__icon {
  font-size: 36px;
  color: var(--accent);
  text-shadow: 0 2px 18px rgba(242, 163, 60, 0.3);
}
.kind-terrain .mcard__icon {
  color: #7fb7c9;
}
.kind-bridge .mcard__icon {
  color: #f2a33c;
}
.mcard__body {
  padding: 14px 14px 10px;
}
.mcard__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.mcard__head h3 {
  margin: 0;
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mcard__meta {
  margin-top: 4px;
  font-size: 10px;
  color: var(--muted);
  letter-spacing: 0.04em;
}
.mcard__foot {
  display: flex;
  gap: 6px;
  padding: 10px 14px 14px;
  border-top: 1px dashed var(--line);
}
.mcard__foot .btn {
  flex: 1;
  height: 28px;
  padding: 0 8px;
  font-size: 9px;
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

.capability {
  margin-top: 36px;
}
.capability__head .section-title {
  color: var(--muted-2);
}
.capability__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 10px;
}
.cap {
  border: 1px dashed var(--line);
  padding: 14px;
  border-radius: var(--radius);
  position: relative;
}
.cap h4 {
  margin: 4px 0 6px;
  font-size: 13px;
}
.cap p {
  margin: 0;
  font-size: 12px;
  color: var(--muted);
  line-height: 1.5;
}
.cap__tag {
  display: inline-block;
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  padding: 2px 8px;
  border-radius: 2px;
  color: var(--muted-2);
  border: 1px solid var(--line);
}
.cap__tag--now {
  color: var(--accent);
  border-color: rgba(242, 163, 60, 0.4);
}
.cap__tag--done {
  color: var(--ok);
  border-color: rgba(74, 222, 128, 0.3);
}
</style>
