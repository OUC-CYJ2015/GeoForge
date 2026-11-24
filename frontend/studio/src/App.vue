<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectsStore } from '@/stores/projects'
import { useAuthStore } from '@/stores/auth'
import { MODE_HOME_ROUTE, useSystemStore } from '@/stores/system'
import { APP_CONFIG } from '@/config/app'
import ToastHost from '@/components/ToastHost.vue'

const route = useRoute()
const router = useRouter()
const store = useProjectsStore()
const auth = useAuthStore()
const system = useSystemStore()
store.init()
system.init()

function logout() {
  auth.logout()
  router.replace({ name: 'login' })
}

const sceneTarget = computed(() => {
  const first = store.sorted[0]
  if (!first) return { name: 'library' }
  return { name: MODE_HOME_ROUTE[system.mode], params: { id: first.id } }
})

const isDashboard = computed(() => route.name === 'library')
const isLogin = computed(() => route.name === 'login')
const isInProject = computed(() => route.path.startsWith('/projects/'))
// rail 仅在独立页面显示：登录页、Dashboard、项目内 都不显示 rail
const showRail = computed(() => !isLogin.value && !isDashboard.value && !isInProject.value)

function newProject() {
  router.push({ name: 'library', query: { new: '1' } })
}
</script>

<template>
  <div class="shell">
    <aside v-if="showRail" class="rail">
      <router-link to="/" class="rail__brand" :title="APP_CONFIG.name">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M2 18c3.2-4.6 5.1-7 8-7s4.6 2.6 7 2.6c1.6 0 3.2-1 5-3" stroke="currentColor" stroke-width="1.2" opacity=".8" />
          <path d="M2 13.4c3.2-3.6 5-5.6 7.6-5.6 2.8 0 4.4 3 6.9 3 1.7 0 3.5-.9 5.5-2.8" stroke="currentColor" stroke-width="1.2" opacity=".45" />
          <path d="M2 21.4c3.4-2.4 5.2-3.8 8.2-3.8 2.7 0 4.5 1.4 6.8 1.4 1.7 0 3.3-.5 5-1.6" stroke="currentColor" stroke-width="1.2" opacity=".25" />
          <circle cx="18.4" cy="7.4" r="2.1" fill="currentColor" />
        </svg>
      </router-link>

      <nav class="rail__nav">
        <router-link
          to="/"
          class="rail__item"
          :class="{ 'is-active': route.name === 'library' }"
          :title="APP_CONFIG.name"
        >
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
            <rect x="2.5" y="2.5" width="6" height="6" stroke="currentColor" stroke-width="1.2" />
            <rect x="11.5" y="2.5" width="6" height="6" stroke="currentColor" stroke-width="1.2" />
            <rect x="2.5" y="11.5" width="6" height="6" stroke="currentColor" stroke-width="1.2" />
            <rect x="11.5" y="11.5" width="6" height="6" stroke="currentColor" stroke-width="1.2" opacity=".5" />
          </svg>
        </router-link>

        <router-link
          :to="sceneTarget"
          class="rail__item"
          :class="{ 'is-active': route.name === 'scene' }"
          title="三维场景"
        >
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
            <path d="M2 15.5 7.2 6l3.4 5.6L13 8l5 7.5H2Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
            <circle cx="15" cy="4.6" r="1.5" stroke="currentColor" stroke-width="1.2" />
          </svg>
        </router-link>

        <button class="rail__item" title="新建项目" @click="newProject">
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
            <path d="M10 4v12M4 10h12" stroke="currentColor" stroke-width="1.3" />
          </svg>
        </button>
      </nav>

      <div class="rail__bottom">
        <button class="rail__user" title="个人信息设置" @click="router.push({ name: 'profile' })">
          <span class="rail__user-avatar">{{ auth.currentUser.avatar }}</span>
        </button>
        <button class="rail__logout" title="退出登录" @click="logout">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M15 4h4v16h-4" />
            <path d="M10 8l-4 4 4 4" />
            <path d="M6 12h9" />
          </svg>
        </button>

        <div
          class="rail__status"
          :class="{ 'is-online': store.serviceOnline }"
          :title="store.serviceOnline ? 'geoforge-service 在线' : '未连接服务，使用本地演示高程'"
        >
          <span class="dot"></span>
          {{ store.serviceOnline ? 'SERVICE' : 'DEMO' }}
        </div>
      </div>
    </aside>

    <main class="page" :class="{ 'page--full': isDashboard || isInProject }">
      <router-view v-slot="{ Component }">
        <transition name="fade" mode="out-in" :duration="220">
          <component :is="Component" :key="$route.fullPath" />
        </transition>
      </router-view>
    </main>

    <ToastHost />
  </div>
</template>
