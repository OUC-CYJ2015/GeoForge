import { defineConfig } from 'vite';
import cesium from 'vite-plugin-cesium';

export default defineConfig({
  base: './',
  plugins: [cesium()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8080',
    },
  },
  optimizeDeps: {
    exclude: ['cesium'],
    // Cesium 依赖的 CJS 包需要预构建，否则 dev 模式下缺少 default 导出
    include: [
      'mersenne-twister', 'urijs', 'pako', 'grapheme-splitter',
      'ktx-parse', 'lerc', 'topojson-client', 'rbush', 'jsep', 'bitmap-sdf',
      'nosleep.js', 'earcut', 'autolinker', 'dompurify', 'draco3d',
      'kdbush', 'meshoptimizer', 'protobufjs', '@tweenjs/tween.js',
    ],
  },
});
