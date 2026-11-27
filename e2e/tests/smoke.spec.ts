// M0-07 skeleton smoke: Playwright 1.64.1 drives a browser. No synthetic sites or SDK yet.
import { expect, test } from '@playwright/test';

test('browser renders a page', async ({ page }) => {
  await page.setContent('<main><h1>trackmaru e2e</h1></main>');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('trackmaru e2e');
});
