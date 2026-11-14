<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import type { Project, ProjectStatus } from '@/types'
import MapCanvas from '@/components/MapCanvas.vue'
import ContourMark from '@/components/ContourMark.vue'
import { toast } from '@/lib/toast'
import {
  extentAreaSqKm,
  extentFromCenterSize,
  fmtArea,
  fmtDate,
  fmtRelative,
} from '@/lib/geo'
import { CRS_LIST, crsById, zoneForLon } from '@/lib/crs'

const store = useProjectsStore()
const router = useRouter()
const route = useRoute()

store.init()

const STATUS_META: Record<ProjectStatus, { label: string; cls: string }> = {
  ready: { label: '就绪', cls: 'chip--ok' },
  downloading: { label: '下载中', cls: 'chip--warn' },
  draft: { label: '草稿', cls: 'chip--muted' },
  failed: { label: '失败', cls: 'chip--accent' },
}

const query = ref('')
const filter = ref<'all' | 'ready' | 'active' | 'draft'>('all')
const sort = ref<'updated' | 'area' | 'name'>('updated')
const createOpen = ref(false)
const formError = ref('')

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  let list = store.projects.filter((p) => {
    if (filter.value === 'ready' && p.status !== 'ready') return false
    if (filter.value === 'active' && p.status !== 'downloading') return false
    if (filter.value === 'draft' && p.status !== 'draft') return false
    if (!q) return true
    return (
      p.name.toLowerCase().includes(q) ||
      p.code.toLowerCase().includes(q) ||
      p.tags.some((t) => t.toLowerCase().includes(q))
    )
  })
  list = [...list]
  if (sort.value === 'updated') list.sort((a, b) => b.updatedAt - a.updatedAt)
  if (sort.value === 'area') list.sort((a, b) => b.areaSqKm - a.areaSqKm)
  if (sort.value === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  return list
})

const stats = computed(() => store.stats)

const crsOptions = CRS_LIST.map((c) => ({ id: c.id, name: c.name }))

const form = reactive({
  name: '',
  subtitle: '',
  lon: 100.352,
  lat: 38.421,
  widthKm: 16,
  heightKm: 12,
  crs: 'cgcs2000_gk',
  zone: 33,
  baseElevation: 2600,
  relief: 900,
  demLevel: 12,
  includeImagery: true,
  imageLevel: 16,
})

const formCrs = computed(() => crsById(form.crs))
const draftExtent = computed(() =>
  extentFromCenterSize([form.lon, form.lat], form.widthKm, form.heightKm),
)
const draftArea = computed(() => extentAreaSqKm(draftExtent.value))

watch(
  () => [form.lon, form.crs],
  () => {
    if (formCrs.value.needsZone) form.zone = zoneForLon(form.lon, formCrs.value)
  },
  { immediate: true },
)

watch(
  () => route.query.new,
  (v) => {
    if (v === '1') openCreate()
  },
  { immediate: true },
)

function openCreate() {
  formError.value = ''
  if (!form.name) {
    const n = store.projects.length + 1
    form.name = `地形项目 ${String(n).padStart(2, '0')}`
    form.subtitle = '新建 · 待下载地形'
  }
  createOpen.value = true
}

function closeCreate() {
  createOpen.value = false
  if (route.query.new) router.replace({ name: 'library' })
}

function submitCreate() {
  if (!form.name.trim()) {
    formError.value = '请填写项目名称'
    return
  }
  if (form.widthKm < 0.5 || form.heightKm < 0.5) {
    formError.value = '范围尺寸需大于 0.5 km'
    return
  }
  if (form.widthKm > 200 || form.heightKm > 200) {
    formError.value = '演示数据源支持的最大范围为 200 km'
    return
  }
  const project = store.create({
    name: form.name.trim(),
    subtitle: form.subtitle.trim() || '新建项目 · 待下载地形',
    center: [form.lon, form.lat],
    widthKm: form.widthKm,
    heightKm: form.heightKm,
    crs: form.crs,
    zone: formCrs.value.needsZone ? form.zone : null,
    params: {
      demLevel: form.demLevel,
      imageLevel: form.imageLevel,
      includeImagery: form.includeImagery,
      threads: 4,
    },
    baseElevation: Math.round(form.baseElevation),
    relief: Math.round(form.relief),
    tags: [formCrs.value.short, `${form.widthKm.toFixed(0)}×${form.heightKm.toFixed(0)} km`],
  })
  toast(`已创建「${project.name}」，可设置范围并下载地形`, 'ok')
  createOpen.value = false
  router.push({ name: 'setup', params: { id: project.id } })
  if (route.query.new) router.replace({ name: 'setup', params: { id: project.id } })
}

function openProject(p: Project) {
  if (p.status === 'ready') router.push({ name: 'scene', params: { id: p.id } })
  else router.push({ name: 'setup', params: { id: p.id } })
}

function editProject(p: Project, event: Event) {
  event.stopPropagation()
  router.push({ name: 'setup', params: { id: p.id } })
}

function removeProject(p: Project, event: Event) {
  event.stopPropagation()
  if (!window.confirm(`删除项目「${p.name}」？该操作不可恢复。`)) return
  store.remove(p.id)
  toast('项目已删除', 'warn')
}

function statusOf(p: Project) {
  return STATUS_META[p.status]
}

function pad(n: number) {
  return String(n).padStart(2, '0')
}

onMounted(() => {
  if (route.query.new === '1') openCreate()
})
</script>

<template>
  <section class="home">
    <header class="hero">
      <div class="hero__text rise">
        <p class="eyebrow">GeoForge Studio — 三维地形工程台</p>
        <h1 class="display hero__title">
          项目库<sup class="hero__count">{{ pad(stats.total) }}</sup>
        </h1>
        <p class="hero__lede">
          每个项目是一块独立的地形沙盘。范围与坐标系在此定义，高程与卫星影像按需下载，
          随后进入三维场景，在物理大气与体积云之下检视地貌。
        </p>
        <div class="hero__actions">
          <button class="btn btn--primary" @click="openCreate">新建项目</button>
          <router-link class="btn" :to="store.sorted[0] ? { name: 'scene', params: { id: store.sorted[0].id } } : { name: 'library' }">
            进入最近场景
          </router-link>
          <span class="hero__service">
            <span class="dot" :class="{ 'is-on': store.serviceOnline }" />
            {{ store.serviceOnline ? 'geoforge-service 在线' : '本地演示高程' }}
          </span>
        </div>
      </div>
      <div class="hero__mark rise" style="animation-delay: 0.08s">
        <ContourMark />
        <div class="hero__mark-caption mono">DEM · IMAGERY · THREE.JS</div>
      </div>
    </header>

    <div class="stats rise" style="animation-delay: 0.12s">
      <div class="stat">
        <span class="stat__label">项目</span>
        <span class="stat__value num">{{ pad(stats.total) }}</span>
        <span class="stat__unit">个</span>
      </div>
      <div class="stat">
        <span class="stat__label">覆盖范围</span>
        <span class="stat__value num">{{ stats.area.toFixed(1) }}</span>
        <span class="stat__unit">km²</span>
      </div>
      <div class="stat">
        <span class="stat__label">地形瓦片</span>
        <span class="stat__value num">{{ stats.terrainTiles.toLocaleString('zh-CN') }}</span>
        <span class="stat__unit">片</span>
      </div>
      <div class="stat">
        <span class="stat__label">影像瓦片</span>
        <span class="stat__value num">{{ stats.imageryTiles.toLocaleString('zh-CN') }}</span>
        <span class="stat__unit">片</span>
      </div>
      <div class="stat stat--accent">
        <span class="stat__label">进行中</span>
        <span class="stat__value num">{{ pad(stats.downloading) }}</span>
        <span class="stat__unit">任务</span>
      </div>
    </div>

    <div class="toolbar rise" style="animation-delay: 0.16s">
      <label class="search">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <circle cx="7" cy="7" r="4.6" stroke="currentColor" stroke-width="1.2" />
          <path d="m10.6 10.6 3 3" stroke="currentColor" stroke-width="1.2" />
        </svg>
        <input v-model="query" type="search" placeholder="搜索项目名称 / 编号 / 标签" />
      </label>

      <div class="filters">
        <button
          v-for="f in [
            { id: 'all', label: '全部' },
            { id: 'ready', label: '就绪' },
            { id: 'active', label: '进行中' },
            { id: 'draft', label: '草稿' },
          ]"
          :key="f.id"
          class="filters__item"
          :class="{ 'is-active': filter === f.id }"
          @click="filter = f.id as typeof filter"
        >
          {{ f.label }}
        </button>
      </div>

      <select v-model="sort" class="input sort">
        <option value="updated">最近更新</option>
        <option value="area">面积从大到小</option>
        <option value="name">名称</option>
      </select>
    </div>

    <div class="grid">
      <article
        v-for="(p, i) in filtered"
        :key="p.id"
        class="card rise"
        :style="{ animationDelay: `${0.05 + i * 0.04}s` }"
        @click="openProject(p)"
      >
        <div class="card__media">
          <img v-if="p.thumbnail" :src="p.thumbnail" :alt="p.name" class="card__thumb" />
          <MapCanvas v-else :extent="p.extent" compact :show-handles="false" :interactive="false" :accent="'#f06a3c'" />
          <span class="card__index mono">{{ pad(i + 1) }}</span>
          <span class="card__status chip" :class="statusOf(p).cls">
            <span class="dot" />{{ statusOf(p).label }}
          </span>
          <div v-if="p.status === 'downloading'" class="card__progress">
            <span :style="{ width: `${p.progress}%` }" />
          </div>
          <div class="card__hover">
            <span>{{ p.status === 'ready' ? '打开三维场景' : '设置范围与下载' }}</span>
            <span>→</span>
          </div>
        </div>

        <div class="card__body">
          <div class="card__head">
            <p class="card__code mono">{{ p.code }}</p>
            <button class="card__remove" title="删除项目" @click="removeProject(p, $event)">×</button>
          </div>
          <h2 class="card__title display">{{ p.name }}</h2>
          <p class="card__sub">{{ p.subtitle }}</p>

          <div class="card__meta">
            <div>
              <span class="k">面积</span>
              <span class="v num">{{ fmtArea(p.areaSqKm) }}</span>
            </div>
            <div>
              <span class="k">坐标系</span>
              <span class="v">{{ crsById(p.crs).short }}</span>
            </div>
            <div>
              <span class="k">地形 / 影像</span>
              <span class="v num">Z{{ p.params.demLevel }} / {{ p.params.includeImagery ? `Z${p.params.imageLevel}` : '—' }}</span>
            </div>
          </div>
        </div>

        <footer class="card__foot">
          <div class="card__tags">
            <span v-for="t in p.tags.slice(0, 2)" :key="t" class="tag">{{ t }}</span>
          </div>
          <div class="card__meta-time mono">
            <span>{{ fmtRelative(p.updatedAt) }}</span>
            <button class="card__edit" @click="editProject(p, $event)">设置</button>
          </div>
        </footer>
      </article>
    </div>

    <div v-if="!filtered.length" class="empty">
      <p class="display">没有匹配的项目</p>
      <p class="empty__hint">调整筛选条件，或新建一个地形项目。</p>
      <button class="btn" @click="openCreate">新建项目</button>
    </div>

    <!-- 新建项目 -->
    <transition name="fade">
      <div v-if="createOpen" class="modal" @click.self="closeCreate">
        <div class="modal__panel panel">
          <header class="modal__head">
            <div>
              <p class="eyebrow">New terrain project</p>
              <h2 class="display modal__title">新建地形项目</h2>
            </div>
            <button class="btn btn--ghost btn--icon" @click="closeCreate">×</button>
          </header>

          <div class="modal__body">
            <div class="modal__form">
              <div class="field">
                <label class="field__label">项目名称</label>
                <input v-model="form.name" class="input input--text" maxlength="40" placeholder="如：祁连山北麓 · 黑河源区" />
              </div>
              <div class="field">
                <label class="field__label">副标题</label>
                <input v-model="form.subtitle" class="input input--text" maxlength="60" placeholder="地貌特征、用途等" />
              </div>

              <div class="field">
                <label class="field__label">中心点（WGS84）</label>
                <div class="row2">
                  <input v-model.number="form.lon" class="input" type="number" step="0.001" />
                  <input v-model.number="form.lat" class="input" type="number" step="0.001" />
                </div>
              </div>

              <div class="field">
                <label class="field__label">范围尺寸（km）</label>
                <div class="row2">
                  <input v-model.number="form.widthKm" class="input" type="number" min="0.5" step="0.5" />
                  <input v-model.number="form.heightKm" class="input" type="number" min="0.5" step="0.5" />
                </div>
              </div>

              <div class="field">
                <label class="field__label">坐标系</label>
                <select v-model="form.crs" class="input">
                  <option v-for="c in crsOptions" :key="c.id" :value="c.id">{{ c.name }}</option>
                </select>
                <p v-if="formCrs.needsZone" class="field__hint">
                  投影分带 {{ form.zone }} · 中央子午线 {{ form.zone * (formCrs.id === 'wgs84_utm' ? 6 : 3) - (formCrs.id === 'wgs84_utm' ? 183 : 0) }}°
                  <span v-if="formCrs.requiresHelmert"> · 需七参数</span>
                </p>
              </div>

              <div class="row2">
                <div class="field">
                  <label class="field__label">基准高程（m）</label>
                  <input v-model.number="form.baseElevation" class="input" type="number" step="50" />
                </div>
                <div class="field">
                  <label class="field__label">起伏（m）</label>
                  <input v-model.number="form.relief" class="input" type="number" step="50" />
                </div>
              </div>

              <div class="row2">
                <div class="field">
                  <label class="field__label">高程层级</label>
                  <select v-model.number="form.demLevel" class="input">
                    <option v-for="z in [10, 11, 12, 13, 14]" :key="z" :value="z">Z{{ z }}</option>
                  </select>
                </div>
                <div class="field">
                  <label class="field__label">影像层级</label>
                  <select v-model.number="form.imageLevel" class="input" :disabled="!form.includeImagery">
                    <option v-for="z in [14, 15, 16, 17, 18]" :key="z" :value="z">Z{{ z }}</option>
                  </select>
                </div>
              </div>

              <label class="inline-toggle">
                <button class="switch" :class="{ 'is-on': form.includeImagery }" @click.prevent="form.includeImagery = !form.includeImagery" />
                <span>同时下载卫星影像</span>
              </label>

              <p v-if="formError" class="form-error">{{ formError }}</p>
            </div>

            <aside class="modal__preview">
              <div class="modal__map">
                <MapCanvas :extent="draftExtent" compact :show-handles="false" :interactive="false" />
              </div>
              <div class="modal__facts">
                <div class="kv">
                  <span class="kv__k">覆盖面积</span>
                  <span class="kv__v">{{ fmtArea(draftArea) }}</span>
                </div>
                <div class="kv">
                  <span class="kv__k">四至</span>
                  <span class="kv__v">
                    {{ draftExtent.west.toFixed(3) }}° ~ {{ draftExtent.east.toFixed(3) }}°<br />
                    {{ draftExtent.south.toFixed(3) }}° ~ {{ draftExtent.north.toFixed(3) }}°
                  </span>
                </div>
                <div class="kv">
                  <span class="kv__k">高程范围</span>
                  <span class="kv__v num">
                    {{ Math.round(form.baseElevation - form.relief / 2) }} ~
                    {{ Math.round(form.baseElevation + form.relief / 2) }} m
                  </span>
                </div>
                <div class="kv">
                  <span class="kv__k">数据源</span>
                  <span class="kv__v">{{ store.serviceOnline ? 'geoforge-service' : '本地演示高程' }}</span>
                </div>
              </div>
              <p class="modal__note">
                创建后进入「范围与坐标系」页，可拖拽控制点精调四至，再提交地形下载。
              </p>
            </aside>
          </div>

          <footer class="modal__foot">
            <span class="modal__created mono">{{ fmtDate(Date.now()) }}</span>
            <div class="modal__foot-actions">
              <button class="btn btn--ghost" @click="closeCreate">取消</button>
              <button class="btn btn--primary" @click="submitCreate">创建并设置范围</button>
            </div>
          </footer>
        </div>
      </div>
    </transition>
  </section>
</template>

<style scoped>
.home {
  padding: 44px 48px 72px;
  max-width: 1560px;
  width: 100%;
  margin: 0 auto;
}

/* Hero */
.hero {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 360px;
  gap: 40px;
  align-items: center;
  padding-bottom: 30px;
  border-bottom: 1px solid var(--line);
}
.hero__title {
  font-size: clamp(52px, 6.4vw, 88px);
  margin: 14px 0 18px;
  color: var(--text);
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.hero__title em {
  font-style: italic;
  color: var(--accent);
}
.hero__count {
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.1em;
  color: var(--accent);
  margin-top: 12px;
}
.hero__lede {
  max-width: 620px;
  color: var(--muted);
  font-size: 14.5px;
  line-height: 1.75;
  margin: 0 0 26px;
}
.hero__actions {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}
.hero__service {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--muted-2);
}
.hero__service .dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--muted-2);
}
.hero__service .dot.is-on {
  background: var(--ok);
  box-shadow: 0 0 8px rgba(158, 194, 127, 0.6);
}
.hero__mark {
  position: relative;
  padding: 8px;
}
.hero__mark-caption {
  text-align: center;
  font-size: 9px;
  letter-spacing: 0.24em;
  color: var(--muted-2);
  margin-top: 4px;
}

/* Stats */
.stats {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  border-bottom: 1px solid var(--line);
}
.stat {
  padding: 22px 22px 20px 0;
  border-right: 1px solid var(--line-soft);
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
}
.stat:last-child {
  border-right: none;
}
.stat__label {
  width: 100%;
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--muted-2);
  margin-bottom: 6px;
}
.stat__value {
  font-size: 30px;
  color: var(--text);
  letter-spacing: -0.03em;
  line-height: 1;
}
.stat__unit {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--muted-2);
  letter-spacing: 0.08em;
}
.stat--accent .stat__value {
  color: var(--accent);
}

/* Toolbar */
.toolbar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 22px 0;
  flex-wrap: wrap;
}
.search {
  display: flex;
  align-items: center;
  gap: 9px;
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--muted-2);
  flex: 1;
  min-width: 240px;
  max-width: 380px;
  background: rgba(255, 255, 255, 0.012);
}
.search:focus-within {
  border-color: rgba(240, 106, 60, 0.55);
  color: var(--accent);
}
.search input {
  flex: 1;
  border: none;
  background: none;
  outline: none;
  font-size: 12.5px;
  color: var(--text);
}
.search input::placeholder {
  color: var(--muted-2);
}
.filters {
  display: flex;
  gap: 2px;
  border: 1px solid var(--line);
  padding: 2px;
  border-radius: var(--radius);
}
.filters__item {
  height: 26px;
  padding: 0 12px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.12em;
  color: var(--muted);
  border-radius: 1px;
  transition: all 0.16s;
}
.filters__item:hover {
  color: var(--text);
}
.filters__item.is-active {
  background: var(--accent-soft);
  color: var(--accent);
}
.sort {
  width: 150px;
  height: 34px;
  margin-left: auto;
}

/* Grid */
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(330px, 1fr));
  gap: 20px;
}
.card {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
  cursor: pointer;
  transition: border-color 0.2s, transform 0.2s, box-shadow 0.2s;
  display: flex;
  flex-direction: column;
  position: relative;
}
.card:hover {
  border-color: rgba(240, 106, 60, 0.45);
  transform: translateY(-3px);
  box-shadow: 0 22px 48px rgba(0, 0, 0, 0.45);
}
.card__media {
  position: relative;
  aspect-ratio: 16 / 10;
  background: #0a0e0c;
  overflow: hidden;
  border-bottom: 1px solid var(--line);
}
.card__thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.5s cubic-bezier(0.2, 0.7, 0.2, 1);
}
.card:hover .card__thumb {
  transform: scale(1.04);
}
.card__index {
  position: absolute;
  top: 10px;
  left: 12px;
  font-size: 10px;
  letter-spacing: 0.16em;
  color: rgba(233, 227, 212, 0.65);
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.8);
}
.card__status {
  position: absolute;
  top: 8px;
  right: 8px;
  background: rgba(8, 11, 9, 0.82);
  backdrop-filter: blur(4px);
}
.card__progress {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: rgba(255, 255, 255, 0.08);
}
.card__progress span {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.4s linear;
}
.card__hover {
  position: absolute;
  inset: auto 0 0 0;
  padding: 26px 14px 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text);
  background: linear-gradient(180deg, transparent, rgba(6, 9, 7, 0.92));
  opacity: 0;
  transform: translateY(6px);
  transition: all 0.22s ease;
}
.card:hover .card__hover {
  opacity: 1;
  transform: translateY(0);
}
.card__body {
  padding: 16px 16px 12px;
  flex: 1;
}
.card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.card__code {
  font-size: 9.5px;
  letter-spacing: 0.16em;
  color: var(--muted-2);
}
.card__remove {
  width: 20px;
  height: 20px;
  line-height: 1;
  color: var(--muted-2);
  opacity: 0;
  transition: all 0.16s;
  font-size: 15px;
}
.card:hover .card__remove {
  opacity: 1;
}
.card__remove:hover {
  color: var(--danger);
}
.card__title {
  font-size: 22px;
  margin: 6px 0 4px;
  line-height: 1.18;
}
.card__sub {
  font-size: 11.5px;
  color: var(--muted);
  margin: 0;
  min-height: 20px;
}
.card__meta {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 8px;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed rgba(166, 184, 168, 0.12);
}
.card__meta .k {
  display: block;
  font-family: var(--font-mono);
  font-size: 8.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--muted-2);
  margin-bottom: 3px;
}
.card__meta .v {
  font-size: 11.5px;
  color: var(--text-dim);
}
.card__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-top: 1px solid var(--line-soft);
  background: rgba(0, 0, 0, 0.18);
}
.card__tags {
  display: flex;
  gap: 6px;
}
.tag {
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.08em;
  color: var(--muted);
  border: 1px solid var(--line);
  padding: 1px 6px;
  border-radius: 2px;
}
.card__meta-time {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 9.5px;
  letter-spacing: 0.08em;
  color: var(--muted-2);
}
.card__edit {
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.12em;
  color: var(--muted);
  border-bottom: 1px solid transparent;
}
.card__edit:hover {
  color: var(--accent);
  border-color: var(--accent);
}

/* Empty */
.empty {
  padding: 90px 0;
  text-align: center;
  border: 1px dashed var(--line);
  margin-top: 8px;
}
.empty .display {
  font-size: 30px;
  color: var(--text-dim);
  margin: 0 0 8px;
}
.empty__hint {
  color: var(--muted-2);
  font-size: 13px;
  margin: 0 0 20px;
}

/* Modal */
.modal {
  position: fixed;
  inset: 0;
  z-index: 120;
  background: rgba(4, 6, 5, 0.78);
  backdrop-filter: blur(6px);
  display: grid;
  place-items: center;
  padding: 28px;
}
.modal__panel {
  width: min(920px, 100%);
  max-height: calc(100vh - 56px);
  display: flex;
  flex-direction: column;
  background: var(--panel);
  overflow: hidden;
}
.modal__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 22px 24px 18px;
  border-bottom: 1px solid var(--line);
}
.modal__title {
  font-size: 30px;
  margin: 6px 0 0;
}
.modal__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 24px;
  padding: 22px 24px;
  overflow: auto;
}
.modal__form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.row2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.inline-toggle {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
  color: var(--text-dim);
  margin-top: 2px;
  cursor: pointer;
}
.form-error {
  color: var(--danger);
  font-size: 12px;
  margin: 0;
}
.modal__preview {
  border-left: 1px solid var(--line);
  padding-left: 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.modal__map {
  aspect-ratio: 4 / 3;
  border: 1px solid var(--line);
  overflow: hidden;
}
.modal__facts {
  margin-top: 4px;
}
.modal__note {
  font-size: 11px;
  color: var(--muted-2);
  line-height: 1.6;
  margin: 4px 0 0;
}
.modal__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 24px;
  border-top: 1px solid var(--line);
  background: rgba(0, 0, 0, 0.2);
}
.modal__created {
  font-size: 10px;
  letter-spacing: 0.1em;
  color: var(--muted-2);
}
.modal__foot-actions {
  display: flex;
  gap: 10px;
}

@media (max-width: 1180px) {
  .hero {
    grid-template-columns: 1fr;
  }
  .hero__mark {
    display: none;
  }
  .stats {
    grid-template-columns: repeat(3, 1fr);
  }
  .modal__body {
    grid-template-columns: 1fr;
  }
  .modal__preview {
    border-left: none;
    padding-left: 0;
    border-top: 1px solid var(--line);
    padding-top: 16px;
  }
}

@media (max-width: 700px) {
  .home {
    padding: 28px 20px 56px;
  }
  .stats {
    grid-template-columns: repeat(2, 1fr);
  }
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
