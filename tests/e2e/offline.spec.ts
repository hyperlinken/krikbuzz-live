import { expect, test } from '@playwright/test';
import { openTab, scorecardAt, shownScore, storedBalls } from './fan.ts';

// T12 without a network, and M3 in a real browser: the page must recover by itself.

test('the scorecard opens with no network, then catches up without a gap', async ({
  page,
  context,
  request,
}) => {
  await page.goto('/');
  await expect(page.getByText('Live demo')).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await expect
    .poll(() => page.evaluate(async () => (await caches.match('/')) !== undefined))
    .toBe(true);
  await expect.poll(async () => (await shownScore(page)).overs).not.toBe('0.0');

  await context.setOffline(true);
  await expect(page.getByText(/^Offline · saved at/)).toBeVisible();
  const kept = await shownScore(page);

  // A whole new page, from nothing but what is stored on the device.
  await page.reload();
  await expect(page.getByText(/^Offline · saved at/)).toBeVisible();
  expect(await shownScore(page)).toEqual(kept);
  await openTab(page, 'Scorecard');
  await expect(page.getByRole('table', { name: /batting/ }).first()).toBeVisible();
  await openTab(page, 'Chat');
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeDisabled();
  const requests: string[] = [];
  page.on('request', (sent) => requests.push(`${sent.method()} ${sent.url()}`));
  await page.waitForTimeout(3000);
  expect(await shownScore(page)).toEqual(kept);
  expect(requests.filter((line) => line.startsWith('POST'))).toEqual([]);

  await context.setOffline(false);
  await expect(page.getByText('Live demo')).toBeVisible({ timeout: 20_000 });
  await openTab(page, 'Live');
  await expect(page.locator('.recap').getByText(/You missed \d+ balls/)).toBeVisible();

  // Every ball in the feed is there once, in order, and adds up to the stored scorecard.
  await expect
    .poll(async () => {
      const { score, overs } = await shownScore(page);
      const latest = (await storedBalls(request)).findLast(
        (ball) =>
          `${ball.score.runs}/${ball.score.wickets}` === score && ball.score.overs === overs,
      );
      if (!latest) return 'no such ball';
      const card = (await scorecardAt(request, latest.seq)).scorecard?.innings.at(-1);
      return `${card?.runs}/${card?.wickets}` === score ? 'same' : 'different';
    })
    .toBe('same');
  const numbers = await page
    .locator('.ball')
    .evaluateAll((rows) => rows.map((row) => Number(row.getAttribute('data-seq'))));
  expect(numbers.length).toBeGreaterThan(3);
  expect(numbers).toEqual(numbers.map((_, index) => (numbers[0] ?? 0) - index));
});

test('a first visit without a network says so and offers a retry', async ({ page, context }) => {
  // The page arrives, but the match does not. The page also keeps trying by itself, so once the
  // network is back its replies are held until the button has been pressed.
  let isDown = true;
  const { promise: pressed, resolve: press } = Promise.withResolvers<void>();
  await page.route('**/api/**', async (route) => {
    if (isDown) return route.abort();
    await pressed;
    await route.continue();
  });
  await page.goto('/');
  await expect(page.getByText(/cannot reach the match/)).toBeVisible();
  await expect(page.locator('.score')).toHaveCount(0);
  isDown = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  press();
  await expect(page.getByText('Live demo')).toBeVisible();
  await context.close();
});
