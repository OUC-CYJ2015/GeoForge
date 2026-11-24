<script setup lang="ts">
import { roofArrayDefaults, roofPresets, type RoofType } from '@/lib/newenergy/roofArraySettings'
import type { EnergyFacility } from '@/types'
import { computed, ref, watch } from 'vue'
import {
  distance, edges, fits, pointKey, projectToEdge, roofGeometry, validPolygon,
  type DetailedBuilding, type Facade, type PlanPoint, type RoofLine, type RoofObject,
} from '@/lib/newenergy/buildingDetail'

const props = defineProps<{ draft: DetailedBuilding; panels: EnergyFacility[]; message: string; componentsOnly: boolean; newBuilding: boolean }>()
const emit = defineEmits<{ close: []; save: []; layout: [replace: boolean]; panelPick: [p: PlanPoint, id: string]; objectPick: [p: PlanPoint, id: string] }>()
type Mode = 'idle' | 'footprint' | 'vertex' | 'ridge' | 'division' | 'vent' | 'obstacle' | 'level' | 'panel' | 'object'
const mode = ref<Mode>('footprint')
const pending = ref<PlanPoint[]>([])
const index = ref(0)
const selectedLevel = ref('')
const error = ref('')
const selectedPanel = ref('')
const selectedObject = ref('')
const title = computed(() => props.componentsOnly ? '光伏组件' : props.newBuilding ? '新建建筑' : '建筑深化')
const onlyAffected = ref(false)
const panelQuery = ref('')
const matchingPanels = computed(() => props.panels.filter(p=>
  (!onlyAffected.value || p.rooftop?.needsAdjustment) && p.id.includes(panelQuery.value.trim())))

const listedPanels = computed(() => matchingPanels.value.slice(0,150))
const affectedPanels = computed(() => props.panels.filter(p=>p.rooftop?.needsAdjustment).length)
const moduleReady = computed(() => !!draft.value.module.code.trim() && [draft.value.module.widthM,draft.value.module.depthM,
  draft.value.module.heightM,draft.value.module.capacityKw].every(n=>Number.isFinite(n) && n > 0))

const draft = computed(() => props.draft)
const array = computed(() => draft.value.array)
const arrayReady = computed(() => {
  const value = array.value
  if (!value) return false
  return [value.tilt, value.azimuth, value.edge, value.obstacleGap, value.height, value.rowGap, value.columnGap]
    .every(n => Number.isFinite(n) && n >= 0) && value.tilt <= 65 && value.azimuth <= 360
})
function changeRoofType(event: Event) {
  const type = (event.target as HTMLSelectElement).value as RoofType
  draft.value.array = roofArrayDefaults(type, array.value?.azimuth)
}
const roof = computed(() => roofGeometry(draft.value))
const detached = computed(() => draft.value.objects.filter(o => !roof.value.faces.some(f => fits(f.points,o.points))))
const level = computed({
  get: () => draft.value.heights[selectedLevel.value] ?? 0,
  set: (value: number) => { if (selectedLevel.value) draft.value.heights[selectedLevel.value] = value },
})
const usable = computed(() => !roof.value.error && Number.isInteger(draft.value.floors) && draft.value.floors > 0 &&
  draft.value.floors <= 100 && Number.isFinite(draft.value.floorHeight) && draft.value.floorHeight > 0 && Number.isFinite(draft.value.baseY) &&
  roof.value.vertices.every(p => (draft.value.heights[pointKey(p)] ?? 0) >= 0) &&
  draft.value.parapets.every(w => Number.isFinite(w.height) && w.height > 0 && Number.isFinite(w.thickness) && w.thickness > 0) &&
  draft.value.objects.every(o => Number.isFinite(o.height) && o.height > 0))
watch(() => props.draft.id, () => {
  mode.value = !props.draft.footprint.length ? 'footprint' : props.newBuilding ? 'vertex' : 'idle'
  pending.value = []
  index.value = 0
  selectedLevel.value = ''
  error.value = ''
}, { immediate: true })
watch(() => props.componentsOnly, () => { mode.value = 'idle'; pending.value = [] })
watch(mode, () => { pending.value = []; error.value = '' })

function nearest(p: PlanPoint, candidates: PlanPoint[], range: number) {
  return candidates.reduce((best,q) => distance(p,q) < distance(p,best) ? q : best,
    { x: p.x+range, z: p.z })
}
function snap(p: PlanPoint, range: number) {
  const sides = [...edges(draft.value.footprint), ...draft.value.lines.map(l => [l.a,l.b] as const)]
  const vertex = nearest(p,roof.value.vertices,range)
  if (roof.value.vertices.includes(vertex)) return vertex
  const edge = nearest(p,sides.map(([a,b])=>projectToEdge(p,a,b)),range)
  return distance(edge,p) < range ? edge : p
}
function pick(p: PlanPoint, tolerance: number) {
  if (mode.value === 'idle' || (props.componentsOnly && mode.value !== 'panel')) return
  error.value = ''
  const d = draft.value
  if (mode.value === 'panel') { emit('panelPick',p,selectedPanel.value); return }
  if (mode.value === 'object') { emit('objectPick',p,selectedObject.value); return }
  if (mode.value === 'level') {
    const v = nearest(p,roof.value.vertices,tolerance)
    if (roof.value.vertices.includes(v)) selectedLevel.value = pointKey(v)
    else error.value = '请点击屋面顶点'
    return
  }
  if (mode.value === 'vertex') {
    const a = d.footprint[index.value]
    if (!a) return
    const old = edges(d.footprint)
    const next = d.footprint.map((q,i)=>i === index.value ? p : q)
    if (!validPolygon(next)) { error.value = '该位置会使建筑轮廓自交'; return }
    const newEdges = edges(next)
    const move = (v: PlanPoint) => {
      for (const [[s,t],i] of old.map((e,i)=>[e,i] as const)) {
        if (distance(v,projectToEdge(v,s,t)) >= 0.001) continue
        const [u,w] = newEdges[i]
        const ratio = distance(s,v)/distance(s,t)
        return { x:u.x+(w.x-u.x)*ratio, z:u.z+(w.z-u.z)*ratio }
      }
      return v
    }
    const lines = d.lines.map(l=>({...l,a:move(l.a),b:move(l.b)}))
    const vertices = roofGeometry({...d,footprint:next,lines,heights:{}}).vertices
    const heights: Record<string,number> = {}
    const touches = (p: PlanPoint,line: RoofLine) => distance(p,projectToEdge(p,line.a,line.b)) < 0.001
    for (const v of roof.value.vertices) {
      const height = d.heights[pointKey(v)]
      if (height == null) continue
      const oldLines = d.lines.map((line,i)=>touches(v,line) ? i : -1).filter(i=>i >= 0)
      const expected = move(v)
      const match = vertices.find(q=>distance(q,expected) < 0.001) ??
        (oldLines.length >= 2 ? vertices.find(q=>oldLines.every(i=>touches(q,lines[i]))) : undefined)
      if (match) heights[pointKey(match)] = height
    }
    d.heights = heights
    d.lines = lines
    d.footprint = next
    return
  }
  if (mode.value === 'ridge' || mode.value === 'division') {
    const q = snap(p,tolerance)
    if (!pending.value.length) { pending.value = [q]; return }
    const [a] = pending.value
    if (distance(a,q) < 0.02) return
    d.lines.push({ a,b:q,kind:mode.value as RoofLine['kind'] })
    pending.value = []
    return
  }
  pending.value.push(mode.value === 'footprint' ? p : snap(p,tolerance))
}
function finish() {
  if (!validPolygon(pending.value)) { error.value = '请绘制至少三个不自交的顶点'; return }
  const points = pending.value
  if (mode.value === 'footprint') {
    draft.value.footprint = points
    index.value = 0
    mode.value = 'vertex'
  } else {
    if (!roof.value.faces.some(f=>fits(f.points,points))) { error.value = '请将附属物放在同一屋面内'; return }
    draft.value.objects.push({ id: crypto.randomUUID(), kind: mode.value as RoofObject['kind'], points, height: 1 })
  }
  pending.value = []
}
function addParapet() {
  if (index.value < draft.value.footprint.length && !draft.value.parapets.some(w=>w.edge === index.value)) {
    draft.value.parapets.push({ edge:index.value, height:0.75, thickness:0.35 })
  }
}
defineExpose({ pick, pending, mode, selectedLevel, selectedPanel, index })
const tools: Array<[Mode,string]> = [['ridge','屋脊'],['division','分区'],['level','节点标高'],['vent','气楼'],['obstacle','障碍物']]
const facadeLabels: Record<Facade,string> = { wall:'实墙',windows:'带窗墙面',glass:'玻璃幕墙' }
</script>

<template>
  <aside class="building-editor" :aria-label="title">
    <header>
      <h2>{{ title }}</h2>
      <button class="close" type="button" aria-label="关闭" title="关闭" @click="emit('close')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button>
    </header>
    <p>按住 Shift 拖动底图，滚轮缩放。</p>
    <template v-if="!componentsOnly && newBuilding">
    <label>名称 <input v-model.trim="draft.name" /></label>
    <div class="fields">
      <label>层数 <input v-model.number="draft.floors" type="number" min="1" max="100" /></label>
      <label>层高 m <input v-model.number="draft.floorHeight" type="number" min="0.1" step="0.1" /></label>
      <label>基底标高 m <input v-model.number="draft.baseY" type="number" step="0.1" /></label>
    </div>
    </template>
    <strong v-else>{{ draft.name }}</strong>
    <template v-if="!componentsOnly && !draft.footprint.length">
      <p>在底图上依次点击建筑轮廓顶点。</p>
      <div class="actions">
        <button type="button" @click="pending.pop()">撤销顶点</button>
        <button type="button" @click="finish">闭合轮廓</button>
      </div>
    </template>
    <template v-else>
      <section v-if="!componentsOnly">
        <h3>{{ newBuilding ? '轮廓与立面' : '屋面边缘与女儿墙' }}</h3>
        <label>顶点与起始边
          <select v-model.number="index">
            <option v-for="(_,i) in draft.footprint" :key="i" :value="i">{{ i+1 }}</option>
          </select>
        </label>
        <label v-if="newBuilding">立面
          <select aria-label="立面" :value="draft.facades[index] ?? 'windows'" @change="draft.facades[index] = ($event.target as HTMLSelectElement).value as Facade">
            <option v-for="(label,key) in facadeLabels" :key="key" :value="key">{{ label }}</option>
          </select>
        </label>
        <div class="actions">
          <button v-if="newBuilding" type="button" :aria-pressed="mode === 'vertex'" @click="mode = 'vertex'">移动顶点</button>
          <button type="button" @click="addParapet">为此边加女儿墙</button>
        </div>
        <p v-if="mode === 'vertex'">在底图上点击所选顶点的新位置。</p>
        <div v-for="(wall,i) in draft.parapets" :key="wall.edge" class="fields detail">
          <span>边 {{ wall.edge+1 }}</span>
          <label>墙高 m <input v-model.number="wall.height" type="number" min="0.01" step="0.1" /></label>
          <label>厚度 m <input v-model.number="wall.thickness" type="number" min="0.01" step="0.05" /></label>
          <button type="button" @click="draft.parapets.splice(i,1)">移除</button>
        </div>
      </section>
      <section v-if="!componentsOnly">
        <h3>屋面</h3>
        <div class="actions">
          <button v-for="[key,label] in tools" :key="key" type="button" :aria-pressed="mode === key" @click="mode = key">{{ label }}</button>
        </div>
        <p v-if="mode === 'ridge' || mode === 'division'">{{ pending.length ? '点击另一端' : '点击线段的起点' }}，靠近节点或线段时自动捕捉。</p>
        <template v-if="mode === 'level'">
          <label>节点
            <select v-model="selectedLevel">
              <option value="" disabled>选择节点</option>
              <option v-for="(p,i) in roof.vertices" :key="pointKey(p)" :value="pointKey(p)">{{ i+1 }}</option>
            </select>
          </label>
          <label v-if="selectedLevel">高出檐口 m <input v-model.number="level" type="number" min="0" step="0.1" /></label>
        </template>
        <template v-if="mode === 'vent' || mode === 'obstacle'">
          <p>在同一屋面上绘制附属物轮廓。</p>
          <div class="actions">
            <button type="button" @click="pending.pop()">撤销顶点</button>
            <button type="button" @click="finish">闭合轮廓</button>
          </div>
        </template>
        <div v-for="(line,i) in draft.lines" :key="i" class="detail">
          <span>{{ line.kind === 'ridge' ? '屋脊' : '分区线' }} {{ i+1 }}</span>
          <button type="button" @click="draft.lines.splice(i,1)">移除</button>
        </div>
        <div v-for="(object,i) in draft.objects" :key="object.id" class="detail">
          <span>{{ object.kind === 'vent' ? '气楼' : '障碍物' }} {{ i+1 }}{{ detached.includes(object) ? ' · 待调整' : '' }}</span>
          <label>高度 m <input v-model.number="object.height" type="number" min="0.01" step="0.1" /></label>
          <button type="button" @click="selectedObject=object.id; mode='object'">调整位置</button>
          <button type="button" @click="draft.objects.splice(i,1)">移除</button>
        </div>
      </section>
      <section v-if="componentsOnly">
        <template v-if="array">
          <label>安装预设
            <select aria-label="安装预设" :value="array.type" @change="changeRoofType">
              <option v-for="(preset, type) in roofPresets" :key="type" :value="type">{{ preset.label }}</option>
            </select>
          </label>
          <div class="fields">
            <label>组件倾角 ° <input v-model.number="array.tilt" type="number" min="0" max="65" /></label>
            <label>方阵方向角 ° <input v-model.number="array.azimuth" type="number" min="0" max="360" /></label>
          </div>
          <p>方向角以正北为 0°，顺时针增加。</p>
          <label>安装方向 <select v-model="array.orientation"><option value="landscape">横装</option><option value="portrait">竖装</option></select></label>
          <details>
            <summary>退让、离屋面高度与间距</summary>
            <div class="fields">
              <label>屋面边缘退让 m <input v-model.number="array.edge" type="number" min="0" step="0.05" /></label>
              <label>附属物净距 m <input v-model.number="array.obstacleGap" type="number" min="0" step="0.05" /></label>
              <label>离屋面高度 m <input v-model.number="array.height" type="number" min="0" step="0.01" /></label>
              <label>行间距 m <input v-model.number="array.rowGap" type="number" min="0" step="0.05" /></label>
              <label>列间距 m <input v-model.number="array.columnGap" type="number" min="0" step="0.01" /></label>
            </div>
          </details>
        </template>
        <p>{{ panels.length }} 块 · {{ affectedPanels }} 块待调整</p>
        <label>新组件型号 <input v-model.trim="draft.module.code" /></label>
        <div class="fields">
          <label>宽 m <input v-model.number="draft.module.widthM" type="number" min="0.01" step="0.001" /></label>
          <label>深 m <input v-model.number="draft.module.depthM" type="number" min="0.01" step="0.001" /></label>
          <label>厚 m <input v-model.number="draft.module.heightM" type="number" min="0.001" step="0.001" /></label>
          <label>功率 kWp <input v-model.number="draft.module.capacityKw" type="number" min="0.001" step="0.001" /></label>
        </div>
        <label v-if="panels.length > 150">按编号搜索 <input v-model.trim="panelQuery" @input="selectedPanel=''" /></label>
        <p v-if="matchingPanels.length > 150">当前显示前 150 块，可按编号筛选。</p>
        <label>组件
          <select v-model="selectedPanel">
            <option value="">新组件</option>
            <option v-for="p in listedPanels" :key="p.id" :value="p.id">{{ p.id }}{{ p.rooftop?.needsAdjustment ? ' · 待调整' : '' }}</option>
          </select>
        </label>
        <label v-if="affectedPanels"><input v-model="onlyAffected" type="checkbox" @change="selectedPanel=''"/>仅显示待调整组件</label>
        <div class="actions">
          <button type="button" :disabled="!usable || !moduleReady || !arrayReady" :aria-pressed="mode === 'panel'" @click="mode='panel'">{{ selectedPanel ? '调整组件位置' : '放置单块组件' }}</button>
          <button v-if="selectedPanel" type="button" @click="draft.panels = draft.panels.filter(p=>p.id!==selectedPanel); selectedPanel=''">移除组件</button>
        </div>
        <p v-if="mode === 'panel'">在屋面点击新的中心位置。</p>
        <div class="actions">
          <button type="button" :disabled="!usable || !moduleReady || !arrayReady" @click="emit('layout', true)">最大化排布</button>
          <button type="button" :disabled="!usable || !moduleReady || !arrayReady" @click="emit('layout', false)">补排屋面组件</button>
        </div>
        <p>最大化排布会重排当前建筑的计划组件，保留已识别及锁定组件。</p>
      </section>
    </template>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="error || (draft.footprint.length && roof.error)" role="alert">{{ error || roof.error }}</p>
    <footer><button type="button" :disabled="!usable || (componentsOnly && (!moduleReady || !arrayReady)) || !draft.name" @click="emit('save')">保存建筑</button></footer>
  </aside>
</template>

<style scoped>
.building-editor {
  position:absolute; z-index:24; top:88px; right:18px;
  box-sizing:border-box; width:min(350px,calc(100% - 36px)); max-height:calc(100% - 145px);
  overflow:auto; padding:16px; color:var(--text,#e5edf2); background:#101b24f5;
  border:1px solid #334651; border-radius:8px; font-size:13px; line-height:1.5;
  display:grid; align-content:start; gap:14px;
}
header, .detail { display:flex; align-items:center; justify-content:space-between; gap:8px; }
header, footer, section { border-color:#334651; border-style:solid; border-width:0; }
header { border-bottom-width:1px; padding-bottom:10px; }
footer, section { border-top-width:1px; padding-top:14px; }
section { display:grid; gap:12px; }
h2,h3,p { margin:0; }
h2 { font-size:16px; }
h3 { font-size:14px; }
label { display:grid; gap:5px; min-width:0; }
label:has(input[type=checkbox]) { display:flex; align-items:center; }
input,select,button { color:inherit; background:#182833; border:1px solid #405562; border-radius:5px; padding:6px 9px; font:inherit; min-height:34px; }
input:not([type=checkbox]),select { box-sizing:border-box; width:100%; min-width:0; }
input[type=checkbox] { min-height:0; }
.fields { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(92px,100%),1fr)); gap:10px; }
.detail { flex-wrap:wrap; border-top:1px solid #334651; padding-top:10px; }
.detail > span { flex:1 0 100%; }
.detail > label { flex:1 1 75px; }
.detail > button { align-self:end; }
.actions { display:flex; flex-wrap:wrap; gap:8px; }
details[open] > summary { margin-bottom:10px; }
button { cursor:pointer; }
button[aria-pressed=true] { border-color:var(--accent,#54c5a4); }
footer button { width:100%; border-color:var(--accent,#54c5a4); background:#173a37; }
.close { display:grid; place-items:center; flex:none; width:34px; padding:0; background:transparent; border-color:transparent; }
.close:hover { background:#182833; border-color:#405562; }
.close svg { width:17px; height:17px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; }
input:focus-visible,select:focus-visible,button:focus-visible { outline:2px solid var(--accent,#54c5a4); outline-offset:2px; }
button:disabled { cursor:default; opacity:.5; }
[role=alert] { color:#ffb37c; }
</style>
