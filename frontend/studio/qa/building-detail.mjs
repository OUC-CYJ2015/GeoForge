import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const origin = process.env.STUDIO_URL ?? 'http://127.0.0.1:5183'
const park = 'gf-nanjing-jiangning'
const serviceArea = 'gf-highway-service-area'
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
})

try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  page.setDefaultTimeout(30000)
  await page.addInitScript(() => {
    window.requestAnimationFrame = callback => window.setTimeout(() => callback(performance.now()), 100)
    window.cancelAnimationFrame = window.clearTimeout.bind(window)
  })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const open = id => page.goto(`${origin}/#/projects/${id}/newenergy`, { waitUntil: 'domcontentloaded' })
  await open(park)
  await page.locator('[autocomplete=username]').fill('admin')
  await page.locator('[autocomplete=current-password]').fill('123456')
  await page.locator('.panel__submit').click()

  const newBuilding = page.getByRole('button', { name: '新建建筑', exact: true })
  await newBuilding.waitFor()
  assert(await newBuilding.isEnabled(), 'WebGL scene initialized')
  assert.equal(await page.getByRole('button', { name: '3D 场景搭建与屋面／场地识别', exact: true }).count(), 0)
  for (const name of ['CAD图纸导入', '实景地图']) {
    await page.getByRole('button', { name, exact: true }).click()
    await page.getByRole('heading', { name, exact: true }).waitFor()
    assert.equal(await page.getByLabel('CAD 图纸', { exact: true }).count(), Number(name === 'CAD图纸导入'))
    assert.equal(await page.getByLabel('GeoTIFF 文件', { exact: true }).count(), Number(name === '实景地图'))
    if (name === 'CAD图纸导入') {
      const panel = page.locator('#ne-plan-settings-panel')
      assert.deepEqual(await panel.getByRole('rowheader').locator('code').allTextContents(),
        ['TERRAIN_POINT', 'CONTOUR', 'ROOF', 'MODULE', 'SPLIT_LINE', 'OBSTACLE'])
      assert.deepEqual(await panel.getByLabel('定位方式').locator('option').allTextContents(),
        ['原点到原点', '按共享坐标', '控制点对准'])
      assert(await panel.getByRole('button', { name: '导入定义图层' }).isDisabled())
    }
  }
  assert.deepEqual(await page.getByLabel('数据类型', { exact: true }).locator('option').allTextContents(), ['DOM 正射影像', 'DEM 高程数据'])
  assert.equal(await page.getByLabel('源坐标系 EPSG', { exact: true }).count(), 1)
  assert.equal(await page.getByRole('heading', { name: '屋面确认' }).count(), 0)
  assert.equal(await page.getByRole('heading', { name: '复核与发布' }).count(), 0)
  assert.equal(await page.getByRole('button', { name: '绘制要素' }).count(), 0)
  await page.getByRole('button', { name: 'CAD图纸导入', exact: true }).click()
  await page.getByRole('button', { name: '标定障碍物／遮挡区' }).waitFor()
  assert.equal(await page.getByRole('button', { name: '电气初设' }).count(), 0)
  assert.equal(await page.getByRole('button', { name: '3D 设计与组件／微电网布设', exact: true }).count(), 0)
  assert.equal(await page.getByRole('button', { name: '电气初设' }).count(), 0)
  await page.getByRole('button', { name: '卫星地图', exact: true }).click()
  await page.waitForURL(url => url.hash.startsWith(`#/projects/${park}/setup?imagery=1`))
  assert.equal(await page.getByLabel('同时下载影像').isChecked(), true)
  await open(park)
  await newBuilding.click()
  console.log('Opened building editor')
  const editor = page.getByRole('complementary', { name: '新建建筑' })
  await editor.getByRole('heading', { name: '新建建筑', exact: true }).waitFor()
  await editor.getByRole('button', { name: '关闭', exact: true }).click()
  await editor.waitFor({ state: 'hidden' })
  await newBuilding.click()
  const click = name => editor.getByRole('button', { name, exact: true }).click()
  const field = name => editor.getByLabel(name, { exact: true })
  assert.equal(await editor.getByLabel('组件倾角 °').count(), 0)
  await field('名称').fill('试验多屋脊厂房')

  const canvas = await page.locator('.ne__canvas canvas').boundingBox()
  const corners = [[600,375], [630,375], [630,405], [600,405]]
  const pick = ([x,y]) => page.mouse.click(canvas.x+x,canvas.y+y)
  for (const corner of corners) await pick(corner)
  await click('闭合轮廓')
  assert.equal(await editor.getByRole('alert').count(), 0, await editor.innerText())
  await field('层数').fill('3')
  await field('立面').selectOption('glass')
  await click('为此边加女儿墙')
  await click('屋脊')
  await pick(corners[0]); await pick(corners[2])
  await pick(corners[1]); await pick(corners[3])
  console.log('Drew roof lines')
  await click('节点标高')
  await pick([615,390])
  await field('高出檐口 m').fill('6')
  const route = page.url()
  await page.getByRole('button', { name: '光伏组件', exact: true }).click()
  const components = page.getByRole('complementary', { name: '光伏组件' })
  assert.equal(page.url(), route)
  await components.getByLabel('安装预设', { exact: true }).selectOption('concrete')
  await components.getByLabel('组件倾角 °').fill('18')
  await components.getByLabel('方阵方向角 °').fill('112')
  await components.getByRole('button', { name: '最大化排布', exact: true }).click()
  assert.match(await components.getByRole('status').innerText(), /已排布 [1-9]\d* 块组件/)
  console.log('Placed roof panels')
  await components.getByRole('button', { name: '保存建筑', exact: true }).click()
  await components.waitFor({ state: 'hidden' })

  const readBuilding = () => page.evaluate(projectId => {
    const saved = JSON.parse(localStorage.getItem('geoforge.studio.newenergy.v1'))
    return Object.values(saved.projects[projectId].detailedBuildings)[0]
  }, park)
  const saved = await readBuilding()
  console.log('Saved building')
  assert.equal(saved.name, '试验多屋脊厂房')
  assert.equal(saved.floors, 3)
  assert.equal(saved.facades[0], 'glass')
  assert.equal(saved.lines.length, 2)
  assert.equal(saved.parapets.length, 1)
  assert(saved.panels.length > 0)
  assert.equal(saved.array.type, 'concrete')
  assert(saved.panels.every(panel => panel.roofMount.tilt === 18 && panel.roofMount.azimuth === 112 &&
    !panel.rooftop.needsAdjustment))
  assert.equal(new Set(saved.panels.map(panel => panel.id)).size, saved.panels.length)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await newBuilding.waitFor()
  assert.deepEqual(await readBuilding(), saved)

  await page.evaluate(async () => {
    const { roofGeometry, validPolygon, pointKey } = await import('/src/lib/newenergy/buildingDetail.ts')
    const { addRoofPanels, validateRoofPanels } = await import('/src/lib/newenergy/roofPanels.ts')
    const point = (x, z) => ({ x, z })
    const assert = (condition, message) => { if (!condition) throw new Error(message) }
    const footprint = [point(0, 0), point(30, 0), point(30, 30), point(0, 30)]
    const lines = [
      { a: footprint[0], b: footprint[2], kind: 'ridge' },
      { a: footprint[1], b: footprint[3], kind: 'ridge' },
    ]
    const center = point(15, 15)
    const building = {
      id: 'building', zoneId: 'roof', name: '厂房', footprint, lines,
      floors: 2, floorHeight: 4, baseY: 10, parapets: [], objects: [], panels: [],
      heights: { [pointKey(center)]: 5 },
    }
    const roof = roofGeometry(building)
    assert(!roof.error && roof.faces.length === 4 && roof.vertices.length === 5, 'Crossing ridges must yield four faces')
    assert(roof.faces.every(face => Math.abs(face.height(center) - 13) < 1e-6), 'All faces must share the ridge intersection')
    assert(validPolygon([point(0, 0), point(7, 0), point(7, 3), point(3, 3), point(3, 7), point(0, 7)]), 'Concave footprint')
    assert(!validPolygon([point(0, 0), point(4, 6), point(0, 4), point(6, 0)]), 'Reject self-intersection')
    assert(roofGeometry({ ...building, lines: [], heights: { [pointKey(footprint[0])]: 3 } }).error, 'Reject nonplanar face')
    assert(roofGeometry({ ...building, lines: [{ a: footprint[0], b: center }] }).error, 'Reject disconnected ridge end')
    const coordinates = {
      toLocal: (x, z) => ({ x, z }),
      toWorld: (lon, lat) => ({ lon, lat }),
    }
    building.panels = addRoofPanels(building, { kind: 'pv', rotationDeg: 0, capacityKw: 0.58 }, coordinates, 2)
    const layout = validateRoofPanels(building, coordinates, 2)
    assert(layout.length > 0 && layout.every(p => p.tiltDeg > 0 && !p.rooftop.needsAdjustment), 'Automatic layout follows the roof slopes')
    const { lon: x, lat: z } = layout[0]
    building.objects.push({
      id: 'obstacle', kind: 'obstacle', height: 1,
      points: [point(x-0.5,z-0.5),point(x+0.5,z-0.5),point(x+0.5,z+0.5),point(x-0.5,z+0.5)],
    })
    const updated = validateRoofPanels(building, coordinates, 2)
    assert(updated[0].rooftop.needsAdjustment, 'Obstacle marks the affected panel for adjustment')
    assert(updated.every((p, i) => p.id === layout[i].id), 'Asset IDs survive roof changes')
  })

  await page.close()
  const legacy = await context.newPage()
  legacy.on('pageerror', error => errors.push(error.message))
  await legacy.goto(`${origin}/#/projects/${serviceArea}/newenergy`, { waitUntil: 'domcontentloaded' })
  const roofCount = legacy.getByTestId('roof-count')
  await roofCount.waitFor({ state: 'attached' })
  assert.match(await roofCount.textContent(), /[1-9]\d* 块/)
  await legacy.getByRole('button', { name: '3D', exact: true }).click()
  await legacy.getByRole('button', { name: '设计面板', exact: true }).waitFor()
  assert.equal(await legacy.locator('.ne__fail').count(), 0)
  assert.deepEqual(errors, [])
  console.log(`Building detail smoke test passed with ${saved.panels.length} persisted PV assets.`)
} finally {
  await browser.close()
}
