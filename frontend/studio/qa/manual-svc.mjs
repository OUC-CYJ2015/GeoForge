import { chromium } from 'playwright-core'

/**
 * 前后端联通冒烟：Vite(5183) + mock geoforge-service(8080)。
 * 覆盖：服务在线 → 新建项目 → 提交作业（等待就绪）→ 服务 DEM 加载 → 场景交互。
 */
const out = 'F:/GeoForge/frontend/studio/qa'
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })
const errors = []
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message.slice(0, 300)}`))
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('500')) errors.push(`[console] ${m.text().slice(0, 200)}`)
})

await page.goto('http://localhost:5183/#/', { waitUntil: 'networkidle' })
await page.waitForTimeout(2500)

const online = await page.locator('.rail__status.is-online').count()
console.log('服务在线标识:', online > 0 ? 'SERVICE' : 'DEMO', `(${online})`)

// 新建项目
await page.locator('.hero__actions .btn--primary').click()
await page.waitForTimeout(800)
await page.locator('.modal input.input--text').first().fill('手工联调 · 服务 DEM')
await page.locator('.modal__foot .btn--primary').click()
await page.waitForTimeout(2200)
console.log('创建后 URL:', page.url())

// 提交下载（会先保存、再调后端建作业、然后跳场景）
await page.locator('.setup__foot .btn--primary').click()
await page.waitForTimeout(1200)
console.log('提交后 URL:', page.url())

// 等待场景切换为服务 DEM（作业 6 秒 + 瓦片加载）
let chip = ''
for (let i = 0; i < 40; i++) {
  await page.waitForTimeout(1000)
  chip = (await page.locator('.top__chips').innerText().catch(() => '')).replace(/\n/g, ' | ')
  if (/服务 DEM Z\d+/.test(chip)) break
}
console.log('顶栏状态:', chip)

const info = await page.evaluate(() => {
  const s = window.__geoforgeScene
  return {
    terrainKind: s?.terrainKind,
    vertices: s?.terrainVertexCount,
    elevation: s?.terrainElevationRange,
    hasImagery: s?.hasImagery,
    shadowsSupported: s?.shadowsSupported,
  }
})
console.log('场景数据:', JSON.stringify(info))
await page.screenshot({ path: `${out}/12-manual-service.png` })

// 交互：关/开影像、关/开等高线、复位视角
await page.evaluate(() => {
  const s = window.__geoforgeScene
  s.setImageryVisible(false)
  s.setContours(false)
})
await page.waitForTimeout(1500)
await page.evaluate(() => {
  const s = window.__geoforgeScene
  s.setImageryVisible(true)
  s.setContours(true)
  s.resetCamera()
})
await page.waitForTimeout(3000)
await page.screenshot({ path: `${out}/13-manual-service-toggled.png` })

console.log('errors:', errors.length ? errors.join('\n') : '(none)')
await browser.close()
