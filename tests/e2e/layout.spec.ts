import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { openTab } from './fan.ts';

const TABS = ['Live', 'Scorecard', 'Chat', 'Ranks', 'Ask'];

for (const width of [320, 390]) {
  test(`every tab fits a ${width} px screen`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 760 });
    await page.goto('/');
    await expect(page.getByText('Live demo')).toBeVisible();
    for (const tab of TABS) {
      await openTab(page, tab);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${tab} is wider than the screen`).toBeLessThanOrEqual(0);
      await page.screenshot({ path: info.outputPath(`${width}-${tab}.png`) });
    }
  });
}

test('no tab has an accessibility error', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Live demo')).toBeVisible();
  for (const tab of TABS) {
    await openTab(page, tab);
    const { violations } = await new AxeBuilder({ page }).analyze();
    const found = violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`);
    expect(found, tab).toEqual([]);
  }
  await page.getByRole('button', { name: 'Sign in' }).click();
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`)).toEqual([]);
});
