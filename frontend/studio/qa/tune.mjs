import { chromium } from 'playwright-core'

const out = 'F:/GeoForge/frontend/studio/qa'
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })
page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 300)))

await page.goto('http://localhost:5183/#/projects/gf-qilian/scene', { waitUntil: 'networkidle' })
await page.waitForTimeout(14000)

async function variant(name, opts) {
  await page.evaluate((o) => {
    const s = window.__geoforgeScene
    if (!s) return
    s.sky.exposure = o.exposure
    s.cloudCoverage = o.coverage
    s.haze = o.haze
    s.applyLighting()
  }, opts)
  await page.waitForTimeout(11000)
  await page.screenshot({ path: `${out}/${name}.png` })
  console.log('shot', name)
}

await variant('v1-c22', { exposure: 9, coverage: 0.22, haze: true })
await variant('v2-c22-nohaze', { exposure: 9, coverage: 0.22, haze: false })
await variant('v3-c30', { exposure: 9, coverage: 0.3, haze: true })

await browser.close()
