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

async function at(day, time, shadows, name) {
  const ms = await page.evaluate(
    ({ day, time, shadows }) => {
      const s = window.__geoforgeScene
      if (!s) return -1
      const t0 = performance.now()
      s.setDate(day, time)
      s.setShadows(shadows)
      return performance.now() - t0
    },
    { day, time, shadows },
  )
  await page.waitForTimeout(11000)
  await page.screenshot({ path: `${out}/${name}.png` })
  console.log('shot', name, 'shadowms', Math.round(ms))
}

await at(172, 17.6, true, 'sh-1760')
await at(172, 18.4, true, 'sh-1840')
await at(172, 18.4, false, 'sh-1840-off')

await browser.close()
