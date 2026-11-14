// 三维沙盘：就绪项目可打开并展示控制项
import { test, expect } from '@playwright/test';
import { installApiMock, waitForApp } from './support/fixtures.js';

test.describe('三维沙盘', () => {
  test('就绪项目打开后渲染工具面板与显示开关', async ({ page }) => {
    await installApiMock(page);
    await page.goto('/#/project/p-ready-001');
    await waitForApp(page);

    const view = page.locator('[data-view="sandbox"]');
    await expect(view).toHaveCount(1);
    await expect(view.locator('.brand-name')).toHaveText('北京 示范区');
    await expect(page.locator('#btnScreenshot')).toBeVisible();

    await expect(page.locator('#toggleOutline')).toBeChecked();
    await expect(page.locator('#toggleLight')).toBeChecked();
    await expect(page.locator('#toggleGrid')).not.toBeChecked();
    await expect(page.locator('#btnScreenshot')).toBeVisible();
    await expect(page.locator('#btnReset')).toBeVisible();

    await page.locator('#toggleGrid').check();
    await expect(page.locator('#toggleGrid')).toBeChecked();
  });
});
