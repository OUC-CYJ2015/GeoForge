// 新建项目：KML 圈选、区域校验、瓦片估算、提交与取消
import { test, expect } from '@playwright/test';
import { installApiMock, waitForApp, KML_VALID, KML_SELF_INTERSECT } from './support/fixtures.js';

const SSE_TERRAIN_PROGRESS = [
  'retry: 500',
  '',
  'event: snapshot',
  'data: {"id":"p-new-900","status":"queued","phase":"queued","progress":0,"message":"排队中"}',
  '',
  'event: progress',
  'data: {"seq":1,"phase":"terrain","progress":0.3,"message":"下载地形瓦片"}',
  '',
  '',
].join('\n');

async function openRegion(page, options = {}) {
  const state = await installApiMock(page, options);
  await page.goto('/#/new');
  await waitForApp(page);
  await expect(page.locator('.region-panel')).toBeVisible();
  await expect(page.locator('#btnSubmit')).toBeVisible();
  return state;
}

async function importKml(page, content, name = 'region.kml') {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('[data-tool="kml"]').click(),
  ]);
  await chooser.setFiles({
    name,
    mimeType: 'application/vnd.google-earth.kml+xml',
    buffer: Buffer.from(content, 'utf8'),
  });
}

test.describe('新建项目（圈选）', () => {
  test('KML 导入后区域校验通过并更新面板', async ({ page }) => {
    await openRegion(page);

    await expect(page.locator('#btnSubmit')).toBeDisabled();
    await expect(page.locator('#areaKm')).toHaveText('—');

    await importKml(page, KML_VALID);

    await expect(page.locator('#nameInput')).toHaveValue('测试区域');
    await expect(page.locator('#vertexCount')).toHaveText('4');
    await expect(page.locator('#areaKm')).toContainText('km²');
    await expect(page.locator('#periKm')).toContainText('km');
    await expect(page.locator('#bboxVal')).toContainText('116.100');
    await expect(page.locator('#validationBox')).toBeHidden();
    await expect(page.locator('#btnSubmit')).toBeEnabled();

    const terrainTiles = Number(await page.locator('#tileTerrain').textContent());
    const imageryTiles = Number(await page.locator('#tileImagery').textContent());
    expect(terrainTiles).toBeGreaterThan(0);
    expect(imageryTiles).toBeGreaterThan(0);
  });

  test('关闭“下载影像”后隐藏影像参数且影像瓦片归零', async ({ page }) => {
    await openRegion(page);
    await importKml(page, KML_VALID);

    await expect(page.locator('#imageryFields')).toBeVisible();
    await page.locator('#includeImagery').uncheck();
    await expect(page.locator('#imageryFields')).toBeHidden();
    await expect(page.locator('#tileImagery')).toHaveText('0');
  });

  test('自交区域被拦截：显示校验错误并禁用提交', async ({ page }) => {
    await openRegion(page);
    await importKml(page, KML_SELF_INTERSECT);

    await expect(page.locator('#validationBox')).toBeVisible();
    await expect(page.locator('#validationList')).toContainText('区域自交或重叠');
    await expect(page.locator('#btnSubmit')).toBeDisabled();
  });

  test('提交后展示进度面板，可取消下载', async ({ page }) => {
    const state = await openRegion(page, { sseBody: SSE_TERRAIN_PROGRESS });
    await importKml(page, KML_VALID);

    await page.fill('#nameInput', 'E2E 项目');
    await page.locator('#btnSubmit').click();

    const panel = page.locator('[data-dialog="progress"]');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('正在下载：E2E 项目');
    await expect(panel).toContainText('下载地形瓦片');

    expect(state.createCalls).toBe(1);
    expect(state.lastCreateBody.name).toBe('E2E 项目');
    expect(state.lastCreateBody.region.length).toBe(4);

    await panel.locator('.cancel-btn').click();
    await expect(page.getByText('已取消下载')).toBeVisible();
    await expect(panel).toHaveCount(0);
    expect(state.cancelCalls).toBe(1);
  });
});
