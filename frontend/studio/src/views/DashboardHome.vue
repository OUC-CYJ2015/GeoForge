<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import { useAuthStore, ROLE_META } from '@/stores/auth'
import { MODE_HOME_ROUTE, useSystemStore } from '@/stores/system'
import { APP_CONFIG } from '@/config/app'
import type { PlaceResult, Project, ProjectStatus } from '@/types'
import DashboardMap from '@/components/DashboardMap.vue'
import NewProjectDialog from '@/components/NewProjectDialog.vue'
import PlaceSearch from '@/components/PlaceSearch.vue'
import { crsById } from '@/lib/crs'
import { extentHeightKm, extentWidthKm, fmtArea, fmtRelative } from '@/lib/geo'
import { toast } from '@/lib/toast'

const router = useRouter()
const store = useProjectsStore()
const auth = useAuthStore()
const system = useSystemStore()
store.init()
system.init()

const mapRef = ref<InstanceType<typeof DashboardMap> | null>(null)
const drawerOpen = ref(window.innerWidth >= 1100)
const narrow = ref(window.innerWidth < 1100)
const query = ref('')
const selectedId = ref<string | null>(null)
const newOpen = ref(false)
const roads = ref(false)
const searchHit = ref<{ lon: number; lat: number; label: string } | null>(null)
const viewInfo = ref({ zoom: 5, lon: 105, lat: 36 })

const STATUS_META: Record<ProjectStatus, { label: string; cls: string }> = {
  ready: { label: '就绪', cls: 'is-ok' },
  downloading: { label: '下载中', cls: 'is-warn' },
  draft: { label: '草稿', cls: 'is-mute' },
  failed: { label: '失败', cls: 'is-error' },
}

const projects = computed(() => store.sorted)
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return projects.value
  return projects.value.filter(
    (p) =>
      p.name.toLowerCase().includes(q) ||
      p.code.toLowerCase().includes(q) ||
      p.subtitle.toLowerCase().includes(q) ||
      p.tags.some((t) => t.toLowerCase().includes(q)),
  )
})
const selected = computed(() => projects.value.find((p) => p.id === selectedId.value) ?? null)
const activeId = computed(() => selectedId.value ?? projects.value[0]?.id ?? null)
const totalArea = computed(() => projects.value.reduce((s, p) => s + p.areaSqKm, 0))
const downloading = computed(() => projects.value.filter((p) => p.status === 'downloading').length)

onMounted(() => {
  if (!selectedId.value) selectedId.value = projects.value[0]?.id ?? null
  nextTick(() => setTimeout(() => mapRef.value?.fitProjects(), 80))
  window.addEventListener('keydown', onKey)
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('resize', onResize)
})

function onResize() {
  narrow.value = window.innerWidth < 1100
  if (!narrow.value) drawerOpen.value = true
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') drawerOpen.value = false
}

function select(id: string) {
  selectedId.value = id
  if (narrow.value) drawerOpen.value = false
  const p = projects.value.find((x) => x.id === id)
  if (p) mapRef.value?.flyTo(p.center[0], p.center[1], 11)
}

function openProject(id: string) {
  router.push({ name: MODE_HOME_ROUTE[system.mode], params: { id } })
}

/** 切换产品线：项目库、品牌与默认入口同步切换 */
function switchSystem() {
  system.toggle()
  selectedId.value = projects.value[0]?.id ?? null
  nextTick(() => mapRef.value?.fitProjects())
  toast(`已切换到「${system.preset.label}」`, 'ok')
}

function onPlaceSelect(result: PlaceResult) {
  if (result.kind === 'project' && result.projectId) {
    searchHit.value = null
    select(result.projectId)
    return
  }
  searchHit.value = { lon: result.lon, lat: result.lat, label: result.label }
  mapRef.value?.flyTo(result.lon, result.lat, 12)
}

function clearSearchHit() {
  searchHit.value = null
}

function setupProject(id: string) {
  router.push({ name: 'setup', params: { id } })
}

function removeProject(p: Project, event?: Event) {
  event?.stopPropagation()
  if (!window.confirm(`删除项目「${p.name}」？该操作不可恢复。`)) return
  store.remove(p.id)
  if (selectedId.value === p.id) selectedId.value = projects.value[0]?.id ?? null
  toast('项目已删除', 'warn')
}

function fitAll() {
  drawerOpen.value = false
  mapRef.value?.fitProjects()
}

function onCreated(project: Project) {
  selectedId.value = project.id
}

function statusOf(p: Project) {
  return STATUS_META[p.status]
}

function widthText(p: Project) {
  return `${extentWidthKm(p.extent).toFixed(1)} × ${extentHeightKm(p.extent).toFixed(1)} km`
}

function logout() {
  auth.logout()
  router.replace({ name: 'login' })
  toast('已退出登录', 'ok')
}
</script>

<template>
  <div class="dashboard">
    <header class="dash-top">
      <button class="brand" type="button" title="全部项目" @click="fitAll">
        <span class="brand__mark">{{ APP_CONFIG.brandMark }}</span>
        <span class="brand__text">
          <span class="brand__title">{{ APP_CONFIG.name }}</span>
        </span>
      </button>

      <div class="top__search">
        <PlaceSearch :projects="projects" @select="onPlaceSelect" @clear="clearSearchHit" />
      </div>

      <div class="stats">
        <div class="stat">
          <span class="stat__value mono">{{ String(projects.length).padStart(2, '0') }}</span>
          <span class="stat__label">项目</span>
        </div>
        <div class="stat">
          <span class="stat__value mono">{{ totalArea.toFixed(1) }}</span>
          <span class="stat__label">km² 覆盖</span>
        </div>
        <div class="stat">
          <span class="stat__value mono">{{ String(downloading).padStart(2, '0') }}</span>
          <span class="stat__label">进行中</span>
        </div>
        <div class="stat stat--active">
          <span class="stat__value stat__value--text">{{ selected?.name ?? '未选择' }}</span>
          <span class="stat__label">当前项目</span>
        </div>
      </div>

      <div class="actions">
        <button
          class="btn btn--ghost btn--sm sys-switch"
          type="button"
          :title="`切换到「${system.isNewEnergy ? '公路安全性评价系统' : '新能源总图设计系统'}」`"
          @click="switchSystem"
        >
          ⇄ {{ system.isNewEnergy ? '公路安全评价' : '新能源总图' }}
        </button>

        <span class="service" :class="{ 'is-online': store.serviceOnline }">
          <i />{{ store.serviceOnline ? 'SERVICE' : 'DEMO' }}
        </span>

        <button
          v-if="auth.isPlatformAdmin"
          class="btn btn--ghost btn--sm admin-entry"
          type="button"
          @click="router.push({ name: 'admin-projects' })"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 2 4 5v7c0 5 3.5 8 8 10 4.5-2 8-5 8-10V5z" />
            <path d="M9 12l2 2 4-4" />
          </svg>
          系统运维
        </button>

        <div
          class="user-entry"
          role="button"
          tabindex="0"
          title="个人信息设置"
          @click="router.push({ name: 'profile' })"
          @keydown.enter="router.push({ name: 'profile' })"
        >
          <span class="user-entry__avatar">{{ auth.currentUser.avatar }}</span>
          <div class="user-entry__text">
            <span class="user-entry__name">{{ auth.currentUser.name }}</span>
            <span
              class="user-entry__role"
              :style="{ color: ROLE_META[auth.currentUser.primaryRole].tone }"
            >
              {{ ROLE_META[auth.currentUser.primaryRole].label }}
            </span>
          </div>
          <button
            class="user-entry__logout"
            type="button"
            title="退出登录"
            aria-label="退出登录"
            @click.stop="logout"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
              <path d="M15 4h4v16h-4" />
              <path d="M10 8l-4 4 4 4" />
              <path d="M6 12h9" />
            </svg>
          </button>
        </div>

        <button class="btn btn--primary" type="button" @click="newOpen = true">＋ 新建项目</button>
      </div>
    </header>

    <div class="body">
      <button
        v-show="!narrow || !drawerOpen"
        class="drawer-handle"
        :class="{ 'is-open': drawerOpen }"
        type="button"
        :title="drawerOpen ? '收起项目清单' : '展开项目清单'"
        :aria-label="drawerOpen ? '收起项目清单' : '展开项目清单'"
        @click="drawerOpen = !drawerOpen"
      >
        <svg
          class="drawer-handle__icon"
          :class="{ 'is-open': drawerOpen }"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M9 6l6 6-6 6" />
        </svg>
        <span class="drawer-handle__count mono">{{ projects.length }}</span>
      </button>

      <button v-if="drawerOpen && narrow" class="rail-scrim" type="button" aria-label="关闭项目清单" @click="drawerOpen = false" />

      <aside class="rail scroll-thin" :class="{ 'is-open': drawerOpen }">
        <div class="rail__head">
          <div>
            <span class="rail__kicker mono">PROJECT INDEX</span>
            <h2 class="rail__title">项目清单</h2>
          </div>
          <div class="rail__head-actions">
            <button type="button" title="刷新" @click="store.persist(); store.refreshService()">↻</button>
            <button type="button" title="收起" @click="drawerOpen = false">×</button>
          </div>
        </div>

        <label class="search">
          <span aria-hidden="true">⌕</span>
          <input v-model="query" type="search" placeholder="搜索项目 / 场址 / 标签" />
        </label>

        <div v-if="filtered.length" class="list">
          <button
            v-for="(p, i) in filtered"
            :key="p.id"
            type="button"
            class="pcard"
            :class="{ 'is-selected': p.id === selectedId }"
            @click="select(p.id)"
            @dblclick="openProject(p.id)"
          >
            <span class="pcard__index mono">{{ String(i + 1).padStart(2, '0') }}</span>
            <span class="pcard__body">
              <span class="pcard__topline">
                <span class="status" :class="statusOf(p).cls">{{ statusOf(p).label }}</span>
                <span class="pcard__code mono">{{ p.code }}</span>
              </span>
              <span class="pcard__name">{{ p.name }}</span>
              <span class="pcard__meta">
                <span class="mono">{{ fmtArea(p.areaSqKm) }}</span>
                <span class="sep">/</span>
                <span>{{ crsById(p.crs).short }}</span>
              </span>
              <span class="pcard__foot">
                <span class="mono">{{ fmtRelative(p.updatedAt) }}</span>
                <span class="pcard__open" @click.stop="openProject(p.id)">进入项目 →</span>
                <button
                  type="button"
                  class="pcard__del"
                  title="删除项目"
                  @click.stop="removeProject(p, $event)"
                >
                  ×
                </button>
              </span>
            </span>
          </button>
        </div>
        <div v-else class="empty">
          <span>◎</span>
          <strong>{{ projects.length ? '没有匹配的项目' : '还没有项目' }}</strong>
          <span>{{ projects.length ? '换个关键词试试' : '新建一个项目开始' }}</span>
        </div>

        <div class="rail__foot mono">
          <span>WGS84 / EPSG:4326</span>
          <span>TILE / XYZ MERCATOR</span>
        </div>
      </aside>

      <main class="map">
        <DashboardMap
          ref="mapRef"
          :projects="projects"
          :selected-id="selectedId"
          :active-id="activeId"
          :show-roads="roads"
          :search-hit="searchHit"
          @select="select"
          @open="openProject"
          @clear-search="clearSearchHit"
          @view="(v) => (viewInfo = v)"
        />

        <div class="caption">
          <span class="caption__kicker mono">SITE OVERVIEW</span>
          <span class="caption__sub">Esri World Imagery｜高程：本地演示 / geoforge-service DEM</span>
        </div>

        <div class="legend">
          <span class="legend__item"><i class="legend__dot legend__dot--on" /> 当前项目</span>
          <span class="legend__item"><i class="legend__dot" /> 项目位置</span>
        </div>

        <div class="tools">
          <button type="button" :class="{ 'is-on': roads }" @click="roads = !roads">路网</button>
          <button type="button" @click="fitAll">适配全部</button>
          <button type="button" @click="drawerOpen = true">清单</button>
        </div>

        <aside v-if="selected" class="site-card">
          <div class="site-card__head">
            <span class="status" :class="statusOf(selected).cls">{{ statusOf(selected).label }}</span>
            <span class="site-card__coords mono">
              {{ selected.center[0].toFixed(4) }}°E / {{ selected.center[1].toFixed(4) }}°N
            </span>
          </div>
          <h3 class="site-card__name">{{ selected.name }}</h3>
          <p class="site-card__location">{{ selected.subtitle }}</p>

          <div class="site-card__metrics">
            <div>
              <span class="site-card__value mono">{{ selected.areaSqKm.toFixed(1) }}</span>
              <span class="site-card__unit">km² 面积</span>
            </div>
            <div>
              <span class="site-card__value mono">{{ widthText(selected) }}</span>
              <span class="site-card__unit">范围尺寸</span>
            </div>
            <div>
              <span class="site-card__value mono">Z{{ selected.params.demLevel }}</span>
              <span class="site-card__unit">高程层级</span>
            </div>
          </div>

          <div class="site-card__terrain">
            {{ crsById(selected.crs).name }} · 基准 {{ selected.baseElevation }} m · 起伏 {{ selected.relief }} m
          </div>

          <div class="site-card__actions">
            <button class="btn btn--primary" type="button" @click="openProject(selected.id)">进入项目 →</button>
            <button class="btn btn--ghost btn--sm" type="button" @click="setupProject(selected.id)">范围设置</button>
            <button class="btn btn--ghost btn--sm btn--danger" type="button" @click="removeProject(selected)">删除</button>
          </div>
        </aside>

        <div class="attribution mono">
          Esri World Imagery{{ roads ? ' + World Transportation' : '' }} · WGS84 / EPSG:4326 · XYZ · Z{{ viewInfo.zoom }}
        </div>
      </main>
    </div>

    <NewProjectDialog v-model:open="newOpen" @created="onCreated" />
  </div>
</template>

<style scoped>
.dashboard {
  --amber: #f2a33c;
  --amber-dim: #b87a26;
  --dash-text: #e6eef7;
  --dash-dim: #9db0c6;
  --dash-mute: #6b7f96;
  --dash-line: rgba(148, 178, 208, 0.16);
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: #070a0e;
  color: var(--dash-text);
  overflow: hidden;
}

/* 顶栏 */
.dash-top {
  height: 62px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 22px;
  padding: 0 18px;
  border-bottom: 1px solid var(--dash-line);
  background: linear-gradient(180deg, #0a0f14, #070a0e);
  z-index: 40;
}
.top__search {
  width: 248px;
  flex: none;
}
.brand {
  display: flex;
  align-items: center;
  gap: 11px;
  text-align: left;
  flex: none;
}
.brand__mark {
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border: 1px solid rgba(242, 163, 60, 0.55);
  color: var(--amber);
  font-family: var(--font-mono);
  font-size: 15px;
  font-weight: 500;
  background: rgba(242, 163, 60, 0.08);
}
.brand__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.brand__title {
  font-family: var(--font-ui);
  font-size: 22px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--dash-text);
  line-height: 1.1;
}

.stats {
  display: flex;
  align-items: stretch;
  gap: 0;
  flex: 1;
  min-width: 0;
}
.stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0 16px;
  border-left: 1px solid var(--dash-line);
  min-width: 0;
}
.stat:first-child {
  border-left: none;
  padding-left: 4px;
}
.stat__value {
  font-size: 18px;
  line-height: 1.15;
  color: var(--dash-text);
  white-space: nowrap;
}
.stat__value--text {
  font-size: 14px;
  color: var(--amber);
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.stat__label {
  font-family: var(--font-mono);
  font-size: 8.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--dash-mute);
}

.actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}
.admin-entry {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--amber) !important;
  border-color: rgba(242, 163, 60, 0.4) !important;
}
.admin-entry:hover {
  border-color: var(--amber) !important;
  background: rgba(242, 163, 60, 0.1) !important;
}
.service {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.12em;
  color: var(--dash-mute);
}
.service i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--dash-mute);
}
.service.is-online {
  color: #4ade80;
}
.service.is-online i {
  background: #4ade80;
  box-shadow: 0 0 8px rgba(74, 222, 128, 0.6);
}

/* 用户条目（右上角） */
.user-entry {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 5px 8px 5px 5px;
  border: 1px solid var(--dash-line);
  border-radius: 20px;
  background: rgba(255, 255, 255, 0.02);
  transition: border-color 0.16s;
  cursor: pointer;
}
.user-entry:hover {
  border-color: rgba(242, 163, 60, 0.35);
}
.user-entry__avatar {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.06);
  display: grid;
  place-items: center;
  font-size: 14px;
}
.user-entry__text {
  display: flex;
  flex-direction: column;
  gap: 0;
  line-height: 1.2;
}
.user-entry__name {
  font-size: 12px;
  color: var(--dash-text);
}
.user-entry__role {
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.08em;
}
.user-entry__logout {
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 1px solid transparent;
  color: var(--dash-mute);
  transition: color 0.16s, border-color 0.16s, background 0.16s;
}
.user-entry__logout:hover {
  color: #f87171;
  border-color: rgba(248, 113, 113, 0.4);
  background: rgba(248, 113, 113, 0.1);
}

/* 主体 */
.body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
}
.map {
  position: relative;
  flex: 1;
  min-width: 0;
  overflow: hidden;
}

/* 抽屉 */
.drawer-handle {
  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  z-index: 26;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 12px 7px;
  background: rgba(8, 12, 16, 0.9);
  border: 1px solid var(--dash-line);
  border-left: none;
  color: var(--dash-dim);
  backdrop-filter: blur(8px);
  transition: left 0.28s cubic-bezier(0.2, 0.8, 0.2, 1), color 0.16s, border-color 0.16s;
}
.drawer-handle.is-open {
  left: 344px;
  border-left: 1px solid var(--dash-line);
  border-right: none;
}
.drawer-handle:hover {
  color: var(--amber);
  border-color: rgba(242, 163, 60, 0.4);
}
.drawer-handle__icon {
  transition: transform 0.28s cubic-bezier(0.2, 0.8, 0.2, 1);
}
.drawer-handle__icon.is-open {
  transform: rotate(180deg);
}
.drawer-handle__count {
  font-size: 10px;
  color: var(--amber);
}
.rail-scrim {
  position: absolute;
  inset: 0;
  z-index: 29;
  background: rgba(2, 5, 8, 0.45);
}
.rail {
  position: relative;
  flex: none;
  width: 344px;
  margin-left: -344px;
  z-index: 30;
  display: flex;
  flex-direction: column;
  background: #0a0f14;
  border-right: 1px solid var(--dash-line);
  transition: margin-left 0.28s cubic-bezier(0.2, 0.8, 0.2, 1);
  overflow-y: auto;
}
.rail.is-open {
  margin-left: 0;
}
.rail__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 18px 18px 12px;
}
.rail__kicker {
  font-size: 8.5px;
  letter-spacing: 0.2em;
  color: var(--dash-mute);
}
.rail__title {
  font-family: var(--font-ui);
  font-size: 18px;
  font-weight: 600;
  margin: 4px 0 0;
}
.rail__head-actions {
  display: flex;
  gap: 2px;
}
.rail__head-actions button {
  width: 26px;
  height: 26px;
  color: var(--dash-mute);
  font-size: 14px;
  line-height: 1;
  border: 1px solid transparent;
}
.rail__head-actions button:hover {
  color: var(--amber);
  border-color: rgba(242, 163, 60, 0.35);
}

.search {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 18px 12px;
  padding: 0 10px;
  height: 32px;
  border: 1px solid var(--dash-line);
  color: var(--dash-mute);
  background: rgba(255, 255, 255, 0.015);
}
.search:focus-within {
  border-color: rgba(242, 163, 60, 0.5);
  color: var(--amber);
}
.search input {
  flex: 1;
  border: none;
  background: none;
  outline: none;
  font-size: 12px;
  color: var(--dash-text);
}
.search input::placeholder {
  color: var(--dash-mute);
}

.list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 0 12px 12px;
  overflow-y: auto;
}
.pcard {
  display: flex;
  gap: 10px;
  padding: 11px 12px;
  text-align: left;
  border: 1px solid transparent;
  border-left: 2px solid transparent;
  background: rgba(255, 255, 255, 0.02);
  transition: all 0.16s;
}
.pcard:hover {
  border-color: rgba(148, 178, 208, 0.2);
  background: rgba(255, 255, 255, 0.04);
}
.pcard.is-selected {
  border-left-color: var(--amber);
  background: rgba(242, 163, 60, 0.07);
}
.pcard__index {
  font-size: 9.5px;
  color: var(--dash-mute);
  padding-top: 2px;
}
.pcard__body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.pcard__topline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pcard__code {
  font-size: 8.5px;
  letter-spacing: 0.1em;
  color: var(--dash-mute);
}
.pcard__name {
  font-size: 13px;
  color: var(--dash-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pcard__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  color: var(--dash-dim);
}
.pcard__meta .sep {
  color: var(--dash-mute);
}
.pcard__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 2px;
  font-size: 8.5px;
  color: var(--dash-mute);
}
.pcard__open {
  color: var(--amber);
  cursor: pointer;
  padding: 1px 2px;
}
.pcard__open:hover {
  text-decoration: underline;
}
.pcard__del {
  width: 18px;
  height: 18px;
  border: none;
  background: none;
  color: var(--dash-mute);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  border-radius: 2px;
  padding: 0;
  transition: color 0.16s, background 0.16s;
  margin-left: auto;
}
.pcard__del:hover {
  color: #f87171;
  background: rgba(248, 113, 113, 0.12);
}

.status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 6px;
  font-family: var(--font-mono);
  font-size: 8.5px;
  letter-spacing: 0.08em;
  border: 1px solid currentColor;
  color: var(--dash-mute);
}
.status::before {
  content: '';
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
}
.status.is-ok {
  color: #4ade80;
}
.status.is-warn {
  color: var(--amber);
}
.status.is-error {
  color: #f87171;
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 40px 20px;
  color: var(--dash-mute);
  font-size: 11px;
}
.empty strong {
  font-size: 13px;
  color: var(--dash-dim);
  font-weight: 500;
}
.empty span:first-child {
  font-size: 22px;
  opacity: 0.5;
}
.rail__foot {
  margin-top: auto;
  display: flex;
  justify-content: space-between;
  padding: 12px 18px;
  border-top: 1px solid var(--dash-line);
  font-size: 8px;
  letter-spacing: 0.1em;
  color: var(--dash-mute);
}

/* 地图叠层 */
.caption {
  position: absolute;
  top: 16px;
  left: 18px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 11px 14px;
  background: rgba(8, 12, 16, 0.72);
  border: 1px solid var(--dash-line);
  border-left: 2px solid var(--amber);
  backdrop-filter: blur(8px);
  pointer-events: none;
  max-width: 360px;
}
.caption__kicker {
  font-size: 8px;
  letter-spacing: 0.2em;
  color: var(--amber);
}
.caption__sub {
  font-size: 10px;
  color: var(--dash-mute);
}

.legend {
  position: absolute;
  top: 16px;
  right: 18px;
  display: flex;
  gap: 14px;
  padding: 8px 12px;
  background: rgba(8, 12, 16, 0.66);
  border: 1px solid var(--dash-line);
  font-size: 10px;
  color: var(--dash-dim);
  backdrop-filter: blur(8px);
}
.legend__item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.legend__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: rgba(230, 238, 247, 0.85);
}
.legend__dot--on {
  background: var(--amber);
  box-shadow: 0 0 8px rgba(242, 163, 60, 0.7);
}

.tools {
  position: absolute;
  right: 18px;
  top: 58px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  border: 1px solid var(--dash-line);
  background: rgba(8, 12, 16, 0.8);
  backdrop-filter: blur(8px);
}
.tools button {
  width: 76px;
  padding: 8px 0;
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--dash-dim);
  border-bottom: 1px solid rgba(148, 178, 208, 0.1);
  transition: color 0.15s, background 0.15s;
}
.tools button:last-child {
  border-bottom: none;
}
.tools button:hover {
  color: var(--amber);
  background: rgba(242, 163, 60, 0.07);
}
.tools button.is-on {
  color: var(--amber);
}

/* 选中项目卡 */
.site-card {
  position: absolute;
  left: 18px;
  bottom: 18px;
  width: 356px;
  padding: 14px 16px 15px;
  background: rgba(8, 12, 16, 0.9);
  border: 1px solid var(--dash-line);
  border-top: 2px solid var(--amber);
  backdrop-filter: blur(12px);
  box-shadow: 0 22px 48px rgba(0, 0, 0, 0.45);
  z-index: 20;
}
.site-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.site-card__coords {
  font-size: 9px;
  color: var(--dash-mute);
}
.site-card__name {
  font-family: var(--font-ui);
  font-size: 18px;
  font-weight: 600;
  margin: 9px 0 3px;
}
.site-card__location {
  margin: 0;
  font-size: 11px;
  color: var(--dash-dim);
}
.site-card__metrics {
  display: grid;
  grid-template-columns: 1fr 1.25fr 0.85fr;
  gap: 8px;
  margin: 13px 0 10px;
  padding-top: 11px;
  border-top: 1px dashed rgba(148, 178, 208, 0.14);
}
.site-card__metrics > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.site-card__value {
  font-size: 13.5px;
  color: var(--dash-text);
  line-height: 1.25;
  white-space: nowrap;
}
.site-card__unit {
  font-size: 8.5px;
  letter-spacing: 0.08em;
  color: var(--dash-mute);
}
.site-card__terrain {
  font-size: 10px;
  line-height: 1.5;
  color: var(--dash-mute);
  padding: 8px 0 0;
  border-top: 1px dashed rgba(148, 178, 208, 0.14);
}
.site-card__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
}
.site-card__actions .btn--primary {
  background: var(--amber);
  border-color: var(--amber);
  color: #14100a;
}
.site-card__actions .btn--primary:hover {
  background: #ffb857;
  border-color: #ffb857;
  color: #14100a;
}
.btn--danger {
  color: #f87171 !important;
}
.btn--danger:hover {
  border-color: rgba(248, 113, 113, 0.5) !important;
}

.attribution {
  position: absolute;
  right: 18px;
  bottom: 8px;
  font-size: 8px;
  letter-spacing: 0.08em;
  color: rgba(230, 238, 247, 0.4);
  pointer-events: none;
}

/* 本页控件覆盖全局绿色调 */
.dashboard :deep(.btn) {
  border-color: var(--dash-line);
  color: var(--dash-dim);
}
.dashboard :deep(.btn:hover) {
  color: var(--dash-text);
  border-color: rgba(148, 178, 208, 0.34);
}
.dashboard :deep(.btn--primary) {
  background: var(--amber);
  border-color: var(--amber);
  color: #14100a;
}
.dashboard :deep(.btn--primary:hover) {
  background: #ffb857;
  border-color: #ffb857;
}
.dashboard :deep(.eyebrow) {
  color: var(--dash-mute);
}

@media (max-width: 1460px) {
  .stats .stat:nth-child(3) {
    display: none;
  }
}
@media (max-width: 1180px) {
  .stats {
    display: none;
  }
  .top__search {
    width: 210px;
  }
}
@media (max-width: 1099px) {
  .rail {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    margin-left: 0;
    transform: translateX(-100%);
    transition: transform 0.28s cubic-bezier(0.2, 0.8, 0.2, 1);
    width: min(88vw, 344px);
  }
  .rail.is-open {
    transform: translateX(0);
  }
}
@media (max-width: 760px) {
  .caption,
  .legend {
    display: none;
  }
  .site-card {
    left: 10px;
    right: 10px;
    bottom: 10px;
    width: auto;
  }
}
</style>
