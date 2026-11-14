import { chromium } from 'playwright-core'

const out = 'F:/GeoForge/frontend/studio/qa'
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader'] })

for (const [w, h, tag] of [
  [1440, 900, '1440'],
  [1280, 800, '1280'],
]) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 })
  await page.goto('http://localhost:5183/#/', { waitUntil: 'networkidle' })
  await page.waitForTimeout(4000)
  await page.screenshot({ path: `${out}/resp-home-${tag}.png` })
  await page.goto('http://localhost:5183/#/projects/gf-qilian/setup', { waitUntil: 'networkidle' })
  await page.waitForTimeout(3500)
  await page.screenshot({ path: `${out}/resp-setup-${tag}.png` })
  await page.close()
  console.log('captured', tag)
}

await browser.close()
