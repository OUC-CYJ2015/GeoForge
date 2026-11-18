<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore, ROLE_META } from '@/stores/auth'
import { APP_CONFIG } from '@/config/app'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

const roleMeta = computed(() => ROLE_META[auth.currentUser.primaryRole])

interface AdminNavItem {
  name: string
  label: string
  desc: string
  iconPaths: string[]
}

const navItems: AdminNavItem[] = [
  {
    name: 'admin-projects',
    label: '项目列表',
    desc: '全量项目索引 · 状态 · 删除',
    iconPaths: [
      'M3 7l9-4 9 4-9 4-9-4z',
      'M3 7v10l9 4 9-4V7',
      'M12 11v10',
    ],
  },
  {
    name: 'admin-roles',
    label: '角色设置',
    desc: '功能模块权限矩阵',
    iconPaths: [
      'M12 2 4 5v7c0 5 3.5 8 8 10 4.5-2 8-5 8-10V5z',
      'M9 12l2 2 4-4',
    ],
  },
  {
    name: 'admin-users',
    label: '用户设置',
    desc: '账号 · 角色 · 数据权限',
    iconPaths: [
      'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
      'M4 21a8 8 0 0 1 16 0',
    ],
  },
  {
    name: 'admin-org',
    label: '机构设置',
    desc: '组织机构 · 启用状态',
    iconPaths: [
      'M3 21h18',
      'M5 21V7l8-4v18',
      'M19 21V11l-6-4',
      'M9 9v.01M9 12v.01M9 15v.01M9 18v.01',
    ],
  },
]

const activeName = computed(() => String(route.name ?? ''))

function goHome() {
  router.push({ name: 'library' })
}
</script>

<template>
  <div class="admin-shell">
    <header class="admin-bar">
      <button class="admin-bar__back" @click="goHome">
        <span>←</span> {{ APP_CONFIG.shortName }}
      </button>
      <div class="admin-bar__ident">
        <span class="eyebrow mono">SYSTEM ADMINISTRATION</span>
        <h1 class="display admin-bar__title">系统运维管理</h1>
      </div>
      <div class="admin-bar__chips">
        <span class="chip chip--warn">
          <span class="dot" />仅 {{ ROLE_META.super_admin.label }} / {{ ROLE_META.system_admin.label }} 可访问
        </span>
      </div>
      <div class="admin-user" role="button" tabindex="0" title="个人信息设置" @click="router.push({ name: 'profile' })">
        <span class="admin-user__avatar">{{ auth.currentUser.avatar }}</span>
        <span class="admin-user__name">{{ auth.currentUser.name }}</span>
        <span class="chip chip--role" :style="{ color: roleMeta.tone, borderColor: roleMeta.tone }">
          {{ roleMeta.label }}
        </span>
      </div>
    </header>

    <div class="admin-body">
      <nav class="admin-nav">
        <router-link
          v-for="item in navItems"
          :key="item.name"
          :to="{ name: item.name }"
          class="admin-nav__item"
          :class="{ 'is-active': activeName === item.name }"
        >
          <svg class="admin-nav__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path v-for="(p, i) in item.iconPaths" :key="i" :d="p" />
          </svg>
          <span class="admin-nav__text">
            <span class="admin-nav__label">{{ item.label }}</span>
            <span class="admin-nav__desc">{{ item.desc }}</span>
          </span>
        </router-link>
      </nav>

      <main class="admin-content scroll-thin">
        <router-view v-slot="{ Component }">
          <transition name="fade" mode="out-in" :duration="200">
            <component :is="Component" />
          </transition>
        </router-view>
      </main>
    </div>
  </div>
</template>

<style scoped>
.admin-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 620px;
}

.admin-bar {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 14px 30px;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(180deg, rgba(10, 15, 20, 0.95), rgba(8, 12, 16, 0.9));
  flex: none;
}
.admin-bar__back {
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
.admin-bar__back:hover {
  color: var(--text);
}
.admin-bar__ident {
  flex: 1;
  min-width: 0;
}
.admin-bar__title {
  font-size: 22px;
  margin: 2px 0 0;
}
.admin-bar__chips {
  display: flex;
  gap: 6px;
}

.admin-user {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 6px 12px 6px 6px;
  border: 1px solid var(--line);
  border-radius: 20px;
  background: rgba(255, 255, 255, 0.025);
  cursor: pointer;
  transition: border-color 0.16s;
}
.admin-user:hover {
  border-color: rgba(242, 163, 60, 0.4);
}
.admin-user__avatar {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.06);
  font-size: 14px;
}
.admin-user__name {
  font-size: 13px;
  color: var(--text);
}
.chip--role {
  font-family: var(--font-mono);
  font-size: 9px;
  padding: 2px 8px;
  letter-spacing: 0.08em;
}

.admin-body {
  flex: 1;
  min-height: 0;
  display: flex;
}

.admin-nav {
  width: 240px;
  flex: none;
  border-right: 1px solid var(--line);
  background: var(--bg-2);
  padding: 16px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow-y: auto;
}
.admin-nav__item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 12px;
  border: 1px solid transparent;
  border-left: 2px solid transparent;
  transition: all 0.16s;
}
.admin-nav__item:hover {
  background: rgba(255, 255, 255, 0.03);
  border-color: var(--line);
}
.admin-nav__item.is-active {
  background: var(--accent-soft);
  border-left-color: var(--accent);
}
.admin-nav__icon {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  color: var(--muted);
}
.admin-nav__item.is-active .admin-nav__icon {
  color: var(--accent);
}
.admin-nav__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.admin-nav__label {
  font-size: 13px;
  color: var(--text);
  font-weight: 500;
}
.admin-nav__desc {
  font-size: 10px;
  color: var(--muted-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.admin-content {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  padding: 24px 32px;
}
</style>
