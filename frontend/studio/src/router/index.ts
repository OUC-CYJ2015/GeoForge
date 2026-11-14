import { createRouter, createWebHashHistory } from 'vue-router'
import DashboardHome from '@/views/DashboardHome.vue'
import ProjectSetup from '@/views/ProjectSetup.vue'
import SceneView from '@/views/SceneView.vue'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'library', component: DashboardHome },
    { path: '/projects/:id/setup', name: 'setup', component: ProjectSetup },
    { path: '/projects/:id/scene', name: 'scene', component: SceneView },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

router.afterEach(() => {
  window.scrollTo({ top: 0 })
})

export default router
