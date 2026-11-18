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
import SystemAdminView from '@/views/SystemAdminView.vue'
import AdminProjects from '@/views/AdminProjects.vue'
import AdminRoles from '@/views/AdminRoles.vue'
import AdminUsers from '@/views/AdminUsers.vue'
import AdminOrg from '@/views/AdminOrg.vue'
import ProfileView from '@/views/ProfileView.vue'

const PUBLIC = ['login']

/** 需要平台运维角色（super_admin / system_admin）才能访问的路由名 */
const ADMIN_ROUTES = ['admin', 'admin-projects', 'admin-roles', 'admin-users', 'admin-org']

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    // —— 公开路由 ——
    { path: '/login', name: 'login', component: LoginView, meta: { public: true } },

    // —— 需登录 ——
    { path: '/', name: 'library', component: DashboardHome },

    // —— 个人信息设置（所有已登录用户）——
    { path: '/profile', name: 'profile', component: ProfileView },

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

    // —— 系统运维管理（仅 super_admin / system_admin）——
    {
      path: '/admin',
      name: 'admin',
      component: SystemAdminView,
      redirect: { name: 'admin-projects' },
      meta: { admin: true },
      children: [
        { path: 'projects', name: 'admin-projects', component: AdminProjects, meta: { admin: true } },
        { path: 'roles', name: 'admin-roles', component: AdminRoles, meta: { admin: true } },
        { path: 'users', name: 'admin-users', component: AdminUsers, meta: { admin: true } },
        { path: 'org', name: 'admin-org', component: AdminOrg, meta: { admin: true } },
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

  // 系统运维页 → 仅平台运维角色可访问
  if (ADMIN_ROUTES.includes(String(to.name)) && !auth.isPlatformAdmin) {
    return { name: 'library' }
  }

  return true
})

router.afterEach(() => {
  window.scrollTo({ top: 0 })
})

export default router
