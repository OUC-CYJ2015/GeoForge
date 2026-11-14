import { chromium } from 'playwright-core'
import fs from 'node:fs'

const out = 'F:/GeoForge/frontend/studio/qa'
fs.mkdirSync(out, { recursive: true })

const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })
const logs = []
page.on('console', (m) => {
  if (['error', 'warning'].includes(m.type())) logs.push(`[${m.type()}] ${m.text().slice(0, 300)}`)
})
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message.slice(0, 400)}`))

async function shot(name) {
  await page.screenshot({ path: `${out}/${name}.png` })
  console.log('shot', name)
}

await page.goto('http://localhost:5183/#/', { waitUntil: 'networkidle' })
await page.waitForTimeout(4000)
await shot('01-library')

await page.goto('http://localhost:5183/#/projects/gf-qilian/setup', { waitUntil: 'networkidle' })
await page.waitForTimeout(3000)
await shot('02-setup')

await page.goto('http://localhost:5183/#/projects/gf-qilian/scene', { waitUntil: 'networkidle' })
await page.waitForTimeout(14000)
await shot('03-scene')

const info = await page.evaluate(() => {
  const canvases = [...document.querySelectorAll('canvas')].map((c) => ({ w: c.width, h: c.height }))
  const chips = [...document.querySelectorAll('.chip')].map((c) => c.textContent?.trim())
  const bottom = document.querySelector('.bottom')?.textContent?.trim()
  return { canvases, chips, bottom }
})
console.log('INFO', JSON.stringify(info, null, 2))
console.log('LOGS\n' + (logs.join('\n') || '(none)'))
await browser.close()

