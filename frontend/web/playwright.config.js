import fs from 'node:fs';
import { defineConfig, devices, chromium } from '@playwright/test';

// 未安装 Playwright 自带浏览器时，自动复用本机 Chrome，保证本地开箱可用。
function resolveChannel() {
  if (process.env.PLAYWRIGHT_CHANNEL) return process.env.PLAYWRIGHT_CHANNEL;
  try {
    if (fs.existsSync(chromium.executablePath())) return undefined;
  } catch {}
  return 'chrome';
}

// 前端自动化回归：Vite dev server + 测试内 mock /api，不依赖真实后端与瓦片网络。
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 45000,
  expect: { timeout: 10000 },
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    // 默认用 Playwright 自带的 Chromium；未安装或指定 PLAYWRIGHT_CHANNEL 时复用系统浏览器。
    channel: resolveChannel(),
    baseURL: 'http://127.0.0.1:5173',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      // 无头环境下用 SwiftShader 提供 WebGL，保证 Cesium 能初始化
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
    },
  },
  webServer: {
    command: 'npm run dev -- --port 5173 --strictPort',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: true,
    timeout: 180000,
  },
});
