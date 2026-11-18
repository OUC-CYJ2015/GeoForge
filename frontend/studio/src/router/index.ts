import { createRouter, createWebHashHistory } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import LoginView from '@/views/LoginView.vue'
import DashboardHome from '@/views/DashboardHome.vue'
import ProjectShell from '@/components/ProjectShell.vue'
import SceneView from '@/views/SceneView.vue'
import DrawingsView from '@/views/DrawingsView.vue'
import ModelsView from '@/views/ModelsView.vue'
import SimulationView from '@/views/SimulationView.vue'
import SafetyView from '@/views/SafetyView.vue'

const PUBLIC = ['login']

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    // —— 公开路由 ——
    { path: '/login', name: 'login', component: LoginView, meta: { public: true } },

    // —— 需登录 ——
    { path: '/', name: 'library', component: DashboardHome },

    // —— 项目统一外壳（4 业务域 tab + scene 作为 models 的子视图）——
    {
      path: '/projects/:id',
      component: ProjectShell,
      redirect: (to) => ({ name: 'drawings', params: to.params }),
      children: [
        { path: 'drawings', name: 'drawings', component: DrawingsView },
        { path: 'models', name: 'models', component: ModelsView },
        { path: 'scene', name: 'scene', component: SceneView },
        { path: 'simulation', name: 'simulation', component: SimulationView },
        { path: 'safety', name: 'safety', component: SafetyView },
      ],
    },

    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

/** 全局登录守卫 */
router.beforeEach((to) => {
  // Pinia 在路由加载时已经初始化
  const auth = useAuthStore()

  // 公开页 → 已登录则重定向回首页
  if (PUBLIC.includes(String(to.name))) {
    if (auth.isAuthenticated) return { name: 'library' }
    return true
  }

  // 需登录页 → 未登录跳 login，并带 redirect
  if (!auth.isAuthenticated) {
    return { name: 'login', query: { redirect: to.fullPath } }
  }

  return true
})

router.afterEach(() => {
  window.scrollTo({ top: 0 })
})

export default router
