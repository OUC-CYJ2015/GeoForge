import { chromium } from 'playwright-core'

const out = 'F:/GeoForge/frontend/studio/qa'
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })
const errors = []
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message.slice(0, 300)}`))
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('500')) errors.push(`[console] ${m.text().slice(0, 200)}`)
})

await page.goto('http://localhost:5183/#/', { waitUntil: 'networkidle' })
await page.waitForTimeout(6000)
await page.screenshot({ path: `${out}/14-dashboard.png` })
console.log('markers:', await page.locator('.marker').count())
console.log('cards:', await page.locator('.pcard').count())
console.log('selected:', await page.locator('.site-card__name').innerText().catch(() => '-'))

// 收起清单：地图优先视图
await page.getByRole('button', { name: '收起清单' }).click()
await page.waitForTimeout(2500)
await page.screenshot({ path: `${out}/19-dashboard-closed.png` })
await page.getByRole('button', { name: '项目清单' }).first().click()
await page.waitForTimeout(1200)

const markers = page.locator('.marker')
if ((await markers.count()) > 1) {
  await markers.nth(1).click()
  await page.waitForTimeout(3500)
  console.log('after marker click:', await page.locator('.site-card__name').innerText().catch(() => '-'))
  await page.screenshot({ path: `${out}/15-dashboard-selected.png` })
}

await page.getByRole('button', { name: /新建项目/ }).first().click()
await page.waitForTimeout(1500)
await page.screenshot({ path: `${out}/16-dashboard-new.png` })
console.log('dialog visible:', await page.locator('.modal').isVisible())
await page.locator('.modal__close').click()
await page.waitForTimeout(500)
console.log('dialog closed:', (await page.locator('.modal').count()) === 0)

// 进入三维设计（验证首页 → 场景的跳转仍然可用）
await page.locator('.site-card .btn--primary').click()
await page.waitForTimeout(9000)
const scene = await page.evaluate(() => ({
  url: location.hash,
  canvas: !!document.querySelector('canvas'),
  chips: [...document.querySelectorAll('.chip')].map((c) => c.textContent?.trim()).slice(0, 4),
}))
console.log('scene:', JSON.stringify(scene))
await page.screenshot({ path: `${out}/18-dashboard-to-scene.png` })

// 返回首页
await page.locator('.top__back').click()
await page.waitForTimeout(3500)
console.log('back home:', page.url())
await page.setViewportSize({ width: 1280, height: 800 })
await page.waitForTimeout(6000)
await page.screenshot({ path: `${out}/17-dashboard-1280.png` })

console.log('errors:', errors.length ? errors.join('\n') : '(none)')
await browser.close()
