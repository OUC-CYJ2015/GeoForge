import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// GeoForge Studio —— 前端开发服务器。
// /api 代理到本地 geoforge-service（默认 127.0.0.1:8848），
// 服务未启动时前端自动进入「演示高程」数据源，不影响界面与三维场景。
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 5183,
    watch: {
      // 编辑器/工具写入时的临时目录会触发 Windows 文件锁（EBUSY），显式忽略
      ignored: ['**/.tmpdir/**', '**/*.tmpdir/**', '**/*.tmp'],
    },
    proxy: {
      '/api': {
        target: process.env.GEOFORGE_SERVICE || 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2600,
  },
})
