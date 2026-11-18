import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { vPermission, vPermissionProject } from './directives/permission'
import './styles/main.css'

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.directive('permission', vPermission)
app.directive('permission-project', vPermissionProject)
app.mount('#app')
