import { createRouter, createWebHashHistory } from 'vue-router'
import DashboardHome from '@/views/DashboardHome.vue'
import ProjectSetup from '@/views/ProjectSetup.vue'
import SceneView from '@/views/SceneView.vue'
import DrawingsView from '@/views/DrawingsView.vue'
import ModelsView from '@/views/ModelsView.vue'
import SimulationView from '@/views/SimulationView.vue'
import SafetyView from '@/views/SafetyView.vue'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'library', component: DashboardHome },

    // 项目基础：范围/坐标系设置 + 三维场景（保持原有）
    { path: '/projects/:id/setup', name: 'setup', component: ProjectSetup },
    { path: '/projects/:id/scene', name: 'scene', component: SceneView },

    // 项目扩展四大模块
    { path: '/projects/:id/drawings', name: 'drawings', component: DrawingsView },
    { path: '/projects/:id/models', name: 'models', component: ModelsView },
    { path: '/projects/:id/simulation', name: 'simulation', component: SimulationView },
    { path: '/projects/:id/safety', name: 'safety', component: SafetyView },

    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

router.afterEach(() => {
  window.scrollTo({ top: 0 })
})

export default router
