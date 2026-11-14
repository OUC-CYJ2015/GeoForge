import { chromium } from 'playwright-core'

const out = 'F:/GeoForge/frontend/studio/qa'
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('500')) errors.push(m.text().slice(0, 200))
})

await page.goto('http://localhost:5183/#/', { waitUntil: 'networkidle' })
await page.waitForTimeout(2500)

// 1. new project dialog
await page.locator('.hero__actions .btn--primary').click()
await page.waitForTimeout(1200)
await page.screenshot({ path: `${out}/04-create-modal.png` })
console.log('modal visible:', await page.locator('.modal').isVisible())

// 2. fill name and create
await page.locator('.modal input.input--text').first().fill('昆仑山口 · 测试场')
await page.locator('.modal__foot .btn--primary').click()
await page.waitForTimeout(2500)
console.log('url after create:', page.url())
await page.screenshot({ path: `${out}/05-created-setup.png` })

// 3. setup: apply extent preset
const before = await page.locator('.coord-grid input').first().inputValue()
await page.getByRole('button', { name: '20 × 15 km' }).click()
await page.waitForTimeout(900)
const after = await page.locator('.coord-grid input').first().inputValue()
console.log('west before/after preset:', before, after)

// 4. submit download job
await page.locator('.setup__foot .btn--primary').click()
await page.waitForTimeout(6000)
console.log('url after download:', page.url())
const progress = await page.evaluate(() => document.querySelector('.setup__job-pct')?.textContent ?? null)
console.log('progress:', progress)
await page.screenshot({ path: `${out}/06-job-running.png` })

// 5. already navigated to 3D scene by the download action
await page.waitForTimeout(12000)
await page.screenshot({ path: `${out}/07-new-project-scene.png` })
const sceneText = await page.evaluate(() => document.body.innerText.slice(0, 220))
console.log('scene text:', sceneText.replace(/\n/g, ' | '))

// 6. back to library
await page.locator('.rail__item[title="项目库"]').click()
await page.waitForTimeout(3000)
await page.screenshot({ path: `${out}/08-library-after.png` })
console.log('cards:', await page.locator('.card').count())

console.log('errors:', errors.length ? errors.join('\n') : '(none)')
await browser.close()
