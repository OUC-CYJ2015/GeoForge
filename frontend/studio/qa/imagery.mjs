import { chromium } from 'playwright-core'

const out = 'F:/GeoForge/frontend/studio/qa'
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })
page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 300)))
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('500')) console.log('[console]', m.text().slice(0, 200))
})

await page.goto('http://localhost:5183/#/projects/gf-qilian/scene', { waitUntil: 'networkidle' })
await page.waitForTimeout(22000)

const state = await page.evaluate(() => {
  const s = window.__geoforgeScene
  return s ? { hasImagery: s.hasImagery } : null
})
console.log('imagery:', JSON.stringify(state))
await page.screenshot({ path: `${out}/09-scene-imagery.png` })

// 关掉影像对比
await page.evaluate(() => window.__geoforgeScene?.setImageryVisible(false))
await page.waitForTimeout(3000)
await page.screenshot({ path: `${out}/10-scene-no-imagery.png` })
console.log('done')
await browser.close()
