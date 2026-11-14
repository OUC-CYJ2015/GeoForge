import { chromium } from 'playwright-core'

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
await page.waitForTimeout(5500)

// 1. 地点搜索（不与项目重名，走 Photon）
await page.locator('.psearch__input').fill('泰山')
await page.waitForTimeout(3200)
const groups = await page.locator('.psearch__group').allInnerTexts()
console.log('search groups:', groups, 'items:', await page.locator('.psearch__item').count())
await page.screenshot({ path: `${out}/20-search.png` })

await page.keyboard.press('Enter')
await page.waitForTimeout(3500)
const hit = await page.evaluate(() => document.querySelector('.marker--search .marker__name')?.textContent ?? null)
console.log('search hit marker:', hit)
await page.screenshot({ path: `${out}/21-search-result.png` })

// 2. 点击搜索结果标记清除
await page.locator('.marker--search').click()
await page.waitForTimeout(900)
console.log('after clear:', await page.locator('.marker--search').count())

// 3. 路网图层
await page.getByRole('button', { name: '路网' }).click()
await page.waitForTimeout(5000)
console.log('road tiles on:', await page.locator('.dmap__tile--roads').count())
await page.screenshot({ path: `${out}/22-roads.png` })
await page.getByRole('button', { name: '路网' }).click()
await page.waitForTimeout(800)
console.log('road tiles off:', await page.locator('.dmap__tile--roads').count())

// 4. 项目搜索（本地项目优先）
await page.locator('.psearch__input').fill('祁连')
await page.waitForTimeout(1500)
console.log('project results:', await page.locator('.psearch__item').count(), await page.locator('.psearch__group').allInnerTexts())
await page.screenshot({ path: `${out}/23-project-search.png` })
await page.keyboard.press('Enter')
await page.waitForTimeout(2500)
console.log('selected card:', await page.locator('.site-card__name').innerText().catch(() => '-'))

// 5. 琥珀色系：设置页与场景
await page.goto('http://localhost:5183/#/projects/gf-qilian/setup', { waitUntil: 'networkidle' })
await page.waitForTimeout(4500)
await page.screenshot({ path: `${out}/24-setup-amber.png` })
await page.goto('http://localhost:5183/#/projects/gf-qilian/scene', { waitUntil: 'networkidle' })
await page.waitForTimeout(14000)
await page.screenshot({ path: `${out}/25-scene-amber.png` })

console.log('errors:', errors.length ? errors.join('\n') : '(none)')
await browser.close()
