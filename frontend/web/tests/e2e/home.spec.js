// 首页项目库：渲染、搜索、失败提示、删除确认、未授权提示
import { test, expect } from '@playwright/test';
import { installApiMock, waitForApp } from './support/fixtures.js';

test.describe('项目库（首页）', () => {
  test('渲染卡片、搜索过滤与空状态', async ({ page }) => {
    await installApiMock(page);
    await page.goto('/');
    await waitForApp(page);

    await expect(page.locator('.project-card')).toHaveCount(3);
    await expect(page.locator('.project-card[data-id="p-ready-001"] .card-title')).toHaveText('北京 示范区');
    await expect(page.locator('.project-card[data-id="p-ready-001"] .status-chip')).toHaveText('就绪');
    await expect(page.locator('.project-card[data-id="p-failed-002"] .status-chip')).toHaveText('失败');
    await expect(page.locator('.project-card[data-id="p-run-003"] .progress-fill')).toHaveAttribute('style', /42(\.\d+)?%/);
    await expect(page.locator('#sideBottom')).toHaveText('1 个项目在运行中');

    await page.fill('#search', '北京');
    await expect(page.locator('.project-card')).toHaveCount(1);
    await expect(page.locator('.empty-hint')).toBeHidden();

    await page.fill('#search', '不存在的项目');
    await expect(page.locator('.project-card')).toHaveCount(0);
    await expect(page.locator('.empty-hint')).toBeVisible();
  });

  test('点击失败项目给出状态提示', async ({ page }) => {
    await installApiMock(page);
    await page.goto('/');
    await waitForApp(page);

    await page.locator('.project-card[data-id="p-failed-002"]').click();
    await expect(page.getByText('项目状态：失败')).toBeVisible();
  });

  test('删除项目：确认框 → 调用 DELETE → 列表刷新', async ({ page }) => {
    await installApiMock(page);
    await page.goto('/');
    await waitForApp(page);

    await page.locator('.project-card[data-id="p-failed-002"] .del-btn').click();

    const dialog = page.locator('[data-dialog="confirm"]');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('删除项目');

    await dialog.locator('[data-action="confirm"]').click();
    await expect(page.getByText('已删除')).toBeVisible();
    await expect(page.locator('.project-card')).toHaveCount(2);
    await expect(page.locator('.project-card[data-id="p-failed-002"]')).toHaveCount(0);
  });

  test('未授权时提示补充访问令牌', async ({ page }) => {
    await installApiMock(page, { unauthorized: true });
    await page.goto('/');
    await waitForApp(page);
    await expect(page.getByText('需要访问令牌：请在 URL 后添加 ?token=...')).toBeVisible();
  });
});
