import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { openTab } from './fan.ts';

test('a wide screen shows the match and the fan zone together, over one socket', async ({
  page,
}) => {
  const sockets: string[] = [];
  page.on('websocket', (socket) => sockets.push(socket.url()));
  await page.goto('/');
  await expect(page.getByText('Live demo')).toBeVisible();
  await expect(page.getByRole('tabpanel', { name: 'Live' })).toBeVisible();
  await expect(page.getByRole('tabpanel', { name: 'Chat' })).toBeVisible();
  await expect(page.getByRole('region', { name: /Pick total runs/ })).toBeVisible();
  for (const tab of ['Scorecard', 'Ranks', 'Ask', 'Live', 'Chat']) {
    await openTab(page, tab);
    await expect(page.getByRole('tabpanel', { name: tab })).toBeVisible();
  }
  expect(sockets).toHaveLength(1);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`)).toEqual([]);
});

test('signing in lasts across a reload, and signing out ends it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Create an account' }).click();
  const email = `desk-${Date.now()}@test.example`;
  await dialog.getByLabel('Name other fans will see').fill('Desk Fan');
  await dialog.getByLabel('Email').fill(email);
  await dialog.getByLabel('Password').fill('correct horse');
  await dialog.getByRole('button', { name: 'Create account' }).click();
  const account = page.getByRole('button', { name: 'Desk Fan' });
  await expect(account).toBeVisible();
  // Nothing a script could steal is kept where scripts can read it.
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(stored).not.toMatch(/eyJ|token/i);

  await page.reload();
  await expect(account).toBeVisible();
  await account.click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();

  await page.getByRole('button', { name: 'Sign in' }).click();
  await dialog.getByLabel('Email').fill(email);
  await dialog.getByLabel('Password').fill('wrong password');
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByLabel('Password').fill('correct horse');
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await expect(account).toBeVisible();
});
