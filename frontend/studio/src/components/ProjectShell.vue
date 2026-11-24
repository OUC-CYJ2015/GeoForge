<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import { useAuthStore, ROLE_META } from '@/stores/auth'
import { useSystemStore } from '@/stores/system'
import { APP_CONFIG } from '@/config/app'
import type { DomainKey } from '@/types'
import { createProjectGrid } from '@/lib/projectGrid'

const route = useRoute()
const router = useRouter()
const store = useProjectsStore()
const auth = useAuthStore()
const system = useSystemStore()
store.init()
system.init()

const id = computed(() => String(route.params.id))
const project = computed(() => store.byId(id.value))
const projectGrid = computed(() => project.value ? createProjectGrid(project.value.center) : null)
const projectInfo = ref<HTMLDialogElement | null>(null)

// —— 用户徽章下拉 ——
const dropdownOpen = ref(false)
const dropdownRef = ref<HTMLElement | null>(null)
function toggleDropdown() {
  dropdownOpen.value = !dropdownOpen.value
}
function closeDropdown() {
  dropdownOpen.value = false
}

function goProfile() {
  closeDropdown()
  router.push({ name: 'profile' })
}

function onDocClick(e: MouseEvent) {
  if (!dropdownRef.value) return
  if (!dropdownRef.value.contains(e.target as Node)) closeDropdown()
}
onMounted(() => document.addEventListener('click', onDocClick))
onBeforeUnmount(() => document.removeEventListener('click', onDocClick))

// —— 工程师业务域开关（仅 engineer 角色时显示）——
// 业务域跟随当前产品线，新能源与公路两个系统互不可见
const domains = computed<DomainKey[]>(() =>
  system.mode === 'newenergy'
    ? ['newenergy']
    : ['drawings', 'models', 'simulation', 'safety'],
)
const domainLabels: Record<DomainKey, string> = {
  drawings: '图纸管理',
  models: '三维模型',
  simulation: '驾驶仿真',
  safety: '安全评价',
  newenergy: '新能源总图',
}
const domainIconPaths: Record<DomainKey, string[]> = {
  drawings: ['M3.5 3h10l5 5v13h-15z', 'M13.5 3v5h5', 'M7.5 13h9M7.5 17h9'],
  models: ['M12 2 20 7v10l-8 5-8-5V7z', 'M20 7l-8 5-8-5', 'M12 12v10'],
  simulation: ['M5 16h14l-1.5-5h-11z', 'M7.5 11h9l1.5 5h-12z', 'M7 18a1.5 1.5 0 1 0 0 .01', 'M17 18a1.5 1.5 0 1 0 0 .01'],
  safety: ['M12 2 4 5v7c0 5 3.5 8 8 10 4.5-2 8-5 8-10V5z', 'M9.5 12l2 2 3.5-4'],
  newenergy: ['M12 3v3M12 18v3M4.2 7.5l2.6 1.5M17.2 15l2.6 1.5M4.2 16.5l2.6-1.5M17.2 9l2.6-1.5', 'M7 17V8l5-3 5 3v9z', 'M10 17v-4h4v4'],
}

const isEngineer = computed(() => auth.roleOf(id.value).role === 'engineer')
const currentDomains = computed(() => auth.roleOf(id.value).domains)
function flipDomain(d: DomainKey, on: boolean) {
  auth.toggleDomain(id.value, d, on)
}

// —— 当前角色元信息 ——
const roleMeta = computed(() => auth.roleLabel(id.value))

const ALL_TABS: Array<{
  name: string
  label: string
  perm?: string
  iconPaths: string[]
}> = [
  {
    name: 'drawings',
    label: '图纸管理',
    perm: 'drawings.view',
    iconPaths: ['M3.5 3h10l5 5v13h-15z', 'M13.5 3v5h5', 'M7.5 13h9M7.5 17h9'],
  },
  {
    name: 'models',
    label: '三维模型',
    perm: 'models.view',
    iconPaths: [
      'M12 2 20 7v10l-8 5-8-5V7z',
      'M20 7l-8 5-8-5',
      'M12 12v10',
    ],
  },
  {
    name: 'simulation',
    label: '驾驶仿真',
    perm: 'simulation.view',
    iconPaths: [
      'M5 16h14l-1.5-5h-11z',
      'M7.5 11h9l1.5 5h-12z',
      'M7 18a1.5 1.5 0 1 0 0 .01',
      'M17 18a1.5 1.5 0 1 0 0 .01',
    ],
  },
  {
    name: 'safety',
    label: '安全评价',
    perm: 'safety.view',
    iconPaths: [
      'M12 2 4 5v7c0 5 3.5 8 8 10 4.5-2 8-5 8-10V5z',
      'M9.5 12l2 2 3.5-4',
    ],
  },
  {
    name: 'newenergy',
    label: '新能源总图',
    perm: 'newenergy.view',
    iconPaths: [
      'M12 3v3M12 18v3M4.2 7.5l2.6 1.5M17.2 15l2.6 1.5M4.2 16.5l2.6-1.5M17.2 9l2.6-1.5',
      'M7 17V8l5-3 5 3v9z',
      'M10 17v-4h4v4',
    ],
  },
]

/** 当前产品线可见的项目内 Tab */
const tabs = computed(() =>
  ALL_TABS.filter((t) =>
    system.mode === 'newenergy'
      ? t.name === 'newenergy' || t.name === 'drawings'
      : t.name !== 'newenergy',
  ),
)

const activeName = computed(() => String(route.name ?? ''))

function canView(name: string): boolean {
  const t = tabs.value.find((x) => x.name === name)
  if (!t?.perm) return true
  return auth.hasPermission(id.value, t.perm as never)
}
</script>

<template>
  <div
    v-if="project"
    class="project-shell"
    :data-active-project="project.id"
  >
    <header class="shell-bar">
      <button class="shell-bar__back" @click="router.push({ name: 'library' })">
        <span>←</span> {{ APP_CONFIG.shortName }}
      </button>
      <div class="shell-bar__ident">
        <span class="eyebrow mono">{{ project.code }}</span>
        <h1 class="display shell-bar__title">{{ project.name }}</h1>
      </div>
      <div class="shell-bar__chips">
        <span
          class="chip"
          :class="
            project.status === 'ready'
              ? 'chip--ok'
              : project.status === 'downloading'
                ? 'chip--warn'
                : 'chip--muted'
          "
        >
          <span class="dot" />{{
            project.status === 'ready'
              ? '地形就绪'
              : project.status === 'downloading'
                ? `下载中 ${project.progress}%`
                : project.status === 'failed'
                  ? '下载失败'
                  : '草稿'
          }}
        </span>
        <button class="btn btn--sm btn--ghost" type="button" @click="projectInfo?.showModal()">项目信息</button>
      </div>

      <!-- 用户徽章 + 角色切换 -->
      <div class="shell-user" ref="dropdownRef">
        <button class="shell-user__badge" @click.stop="toggleDropdown">
          <span class="shell-user__avatar">{{ auth.currentUser.avatar }}</span>
          <span class="shell-user__name">{{ auth.currentUser.name }}</span>
          <span
            class="chip chip--role"
            :style="{ color: roleMeta.tone, borderColor: roleMeta.tone }"
          >
            {{ roleMeta.label }}
          </span>
          <span class="shell-user__caret">▾</span>
        </button>

        <div v-if="dropdownOpen" class="shell-user__dropdown" @click.stop>
          <div class="dropdown__section">
            <span class="dropdown__title mono">当前登录 · 切换角色</span>
            <div class="dropdown__users">
              <button
                v-for="u in auth.users"
                :key="u.id"
                class="dropdown__user"
                :class="{ 'is-on': auth.currentUserId === u.id }"
                @click="auth.switchUser(u.id); closeDropdown()"
              >
                <span class="dropdown__avatar">{{ u.avatar }}</span>
                <div class="dropdown__u-info">
                  <span class="dropdown__u-name">{{ u.name }}</span>
                  <span class="dropdown__u-title mono">{{ u.title }}</span>
                </div>
                <span
                  class="dropdown__u-role"
                  :style="{ color: ROLE_META[u.primaryRole].tone }"
                >
                  {{ ROLE_META[u.primaryRole].label }}
                </span>
              </button>
            </div>
          </div>

          <!-- 工程师业务域裁剪（仅 engineer 角色显示） -->
          <div v-if="isEngineer" class="dropdown__section">
            <span class="dropdown__title mono">本项目 · 业务域裁剪</span>
            <p class="dropdown__hint">工程师角色按项目可裁剪业务域，未勾选域的所有写操作按钮将被禁用。</p>
            <div class="dropdown__domains">
              <label
                v-for="d in domains"
                :key="d"
                class="domain-toggle"
                :class="{ 'is-off': !(currentDomains?.[d] ?? true) }"
              >
                <input
                  type="checkbox"
                  :checked="currentDomains?.[d] ?? true"
                  @change="flipDomain(d, ($event.target as HTMLInputElement).checked)"
                />
                <svg class="domain-toggle__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                  <path v-for="(p, i) in domainIconPaths[d]" :key="i" :d="p" />
                </svg>
                <span class="domain-toggle__label">{{ domainLabels[d] }}</span>
              </label>
            </div>
          </div>

          <!-- 权限总览 -->
          <div class="dropdown__section dropdown__section--meta">
            <span class="mono" style="font-size: 10px; color: var(--muted-2)">
              当前项目 {{ project.name }} · 角色 {{ roleMeta.label }} ·
              {{ isEngineer ? `业务域 ${domains.filter((d) => currentDomains?.[d]).length}/${domains.length}` : '—' }}
            </span>
          </div>

          <!-- 个人入口 -->
          <div class="dropdown__section dropdown__section--foot">
            <button class="btn btn--sm btn--ghost" @click="goProfile">个人信息设置</button>
            <button class="btn btn--sm btn--ghost" @click="router.push({ name: 'library' })">返回项目库</button>
          </div>
        </div>
      </div>
    </header>

    <nav class="shell-tabs">
      <router-link
        v-for="t in tabs"
        :key="t.name"
        :to="{ name: t.name, params: { id: project.id } }"
        class="shell-tab"
        :class="{ 'is-active': activeName === t.name, 'is-blocked': !canView(t.name) }"
        :title="canView(t.name) ? '' : `无权限：${ROLE_META[auth.roleOf(project.id).role].label} 不可访问此模块`"
      >
        <svg class="shell-tab__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <path v-for="(p, i) in t.iconPaths" :key="i" :d="p" />
        </svg>
        <span>{{ t.label }}</span>
      </router-link>
    </nav>

    <div class="shell-body">
      <router-view />
    </div>
    <dialog v-if="projectGrid" ref="projectInfo" class="project-info" aria-labelledby="project-info-title">
      <header class="project-info__head">
        <h2 id="project-info-title">项目信息</h2>
        <form method="dialog">
          <button class="btn btn--sm btn--ghost" type="submit">关闭</button>
        </form>
      </header>
      <dl class="project-info__facts">
        <dt>项目</dt><dd>{{ project.name }} · {{ project.code }}</dd>
        <dt>场景坐标系</dt><dd>{{ projectGrid.crs.name }}</dd>
        <dt>分带</dt><dd>第 {{ projectGrid.zone }} 带 · 中央子午线 {{ projectGrid.centralMeridian }}°</dd>
        <dt>项目中心经纬度</dt><dd>{{ project.center[0].toFixed(7) }}°, {{ project.center[1].toFixed(7) }}°</dd>
        <dt>场景平面原点</dt><dd>(0, 0) m</dd>
        <dt>原点东坐标 E</dt><dd>{{ projectGrid.origin.x.toFixed(3) }} m</dd>
        <dt>原点北坐标 N</dt><dd>{{ projectGrid.origin.y.toFixed(3) }} m</dd>
      </dl>
      <p>东坐标含 500,000 m 假东移。场景 X 向东，Z 向南，Y 为高程方向。</p>
    </dialog>
  </div>
</template>

<style scoped>
.project-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 620px;
}

.shell-bar {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 14px 30px;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(180deg, rgba(10, 15, 20, 0.95), rgba(8, 12, 16, 0.9));
}
.shell-bar__back {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  color: var(--muted);
  text-transform: uppercase;
  transition: color 0.16s;
}
.shell-bar__back:hover {
  color: var(--text);
}
.shell-bar__ident {
  flex: 1;
  min-width: 0;
}
.shell-bar__title {
  font-size: 24px;
  margin: 2px 0 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.shell-bar__chips {
  display: flex;
  gap: 6px;
}
.project-info {
  width: min(520px, calc(100% - 32px));
  padding: 20px 24px;
  margin: auto;
  border: 1px solid var(--line);
  color: var(--text);
  background: #0c1116;
}
.project-info::backdrop {
  background: rgb(4 8 12 / 75%);
}
.project-info__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.project-info__head h2 {
  margin: 0;
  font-size: 20px;
}
.project-info__facts {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 10px 18px;
  padding-block: 14px;
  border-block: 1px solid var(--line);
}
.project-info__facts dt,
.project-info p {
  color: var(--text-dim);
}
.project-info__facts dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}

/* ===== 用户徽章 ===== */
.shell-user {
  position: relative;
}
.shell-user__badge {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 6px 12px 6px 6px;
  border: 1px solid var(--line);
  border-radius: 20px;
  background: rgba(255, 255, 255, 0.025);
  transition: border-color 0.16s, background 0.16s;
}
.shell-user__badge:hover {
  border-color: rgba(242, 163, 60, 0.4);
  background: var(--accent-soft);
}
.shell-user__avatar {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.06);
  font-size: 14px;
}
.shell-user__name {
  font-size: 13px;
  color: var(--text);
  white-space: nowrap;
}
.chip--role {
  font-family: var(--font-mono);
  font-size: 9px;
  padding: 2px 8px;
  letter-spacing: 0.08em;
}
.shell-user__caret {
  color: var(--muted-2);
  font-size: 10px;
}

/* ===== 下拉面板 ===== */
.shell-user__dropdown {
  position: absolute;
  right: 0;
  top: calc(100% + 10px);
  width: 420px;
  max-height: 80vh;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: rgba(14, 20, 28, 0.98);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.55);
  z-index: 1000;
}
.dropdown__section {
  padding: 14px 16px;
  border-bottom: 1px dashed var(--line);
}
.dropdown__section:last-child {
  border-bottom: none;
}
.dropdown__section--meta {
  padding-top: 10px;
  padding-bottom: 10px;
  background: rgba(0, 0, 0, 0.2);
}
.dropdown__section--foot {
  display: flex;
  gap: 8px;
}
.dropdown__title {
  display: block;
  font-size: 10px;
  letter-spacing: 0.16em;
  color: var(--muted-2);
  margin-bottom: 10px;
}
.dropdown__hint {
  font-size: 11px;
  color: var(--muted);
  margin: -6px 0 10px;
  line-height: 1.6;
}
.dropdown__users {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 320px;
  overflow-y: auto;
}
.dropdown__user {
  display: grid;
  grid-template-columns: 34px 1fr auto;
  gap: 10px;
  align-items: center;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 2px;
  text-align: left;
  transition: border-color 0.16s, background 0.16s;
}
.dropdown__user:hover {
  border-color: var(--line);
  background: rgba(255, 255, 255, 0.025);
}
.dropdown__user.is-on {
  border-color: rgba(242, 163, 60, 0.5);
  background: var(--accent-soft);
}
.dropdown__avatar {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.06);
  font-size: 13px;
}
.dropdown__u-info {
  min-width: 0;
}
.dropdown__u-name {
  font-size: 12px;
  color: var(--text);
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dropdown__u-title {
  font-size: 10px;
  color: var(--muted-2);
  margin-top: 1px;
}
.dropdown__u-role {
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
}

/* ===== 业务域开关 ===== */
.dropdown__domains {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
}
.domain-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 2px;
  font-size: 12px;
  color: var(--text-dim);
  cursor: pointer;
  user-select: none;
  transition: border-color 0.16s, background 0.16s, color 0.16s;
}
.domain-toggle input {
  accent-color: var(--accent);
}
.domain-toggle__icon {
  font-size: 14px;
}
.domain-toggle.is-off {
  opacity: 0.4;
  border-style: dashed;
}
.domain-toggle.is-off .domain-toggle__label {
  color: var(--muted-2);
}

/* ===== Tab 导航 ===== */
.shell-tabs {
  display: flex;
  gap: 2px;
  padding: 0 30px;
  border-bottom: 1px solid var(--line);
  background: rgba(10, 15, 20, 0.6);
  overflow-x: auto;
}
.shell-tab {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 12px 18px;
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.14em;
  color: var(--muted);
  border-bottom: 2px solid transparent;
  transition: color 0.16s, border-color 0.16s, opacity 0.16s;
  white-space: nowrap;
}
.shell-tab:hover {
  color: var(--text);
}
.shell-tab.is-active {
  color: var(--accent);
  border-bottom-color: var(--accent);
}
.shell-tab.is-blocked {
  opacity: 0.35;
  cursor: not-allowed;
  text-decoration: line-through;
}
.shell-tab__icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}
.domain-toggle__icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.shell-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
</style>
