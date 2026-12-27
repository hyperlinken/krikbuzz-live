import { bucketFor, pointsFor } from '@krikbuzz/cricket';
import type { Locator } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { openTab, scorecardAt, shownScore, signUp, storedBalls } from './fan.ts';

// T12 on a phone: every journey a fan takes through the match.

test('the score is live, and matches the stored balls', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByText('Live demo')).toBeVisible();
  const before = await shownScore(page);
  await expect.poll(() => shownScore(page)).not.toEqual(before);
  const shown = await shownScore(page);
  const balls = await storedBalls(request);
  const matching = balls.filter(
    ({ score }) => `${score.runs}/${score.wickets}` === shown.score && score.overs === shown.overs,
  );
  expect(matching.length).toBeGreaterThan(0);
});

test('every ball gets a line that says whether the model wrote it', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.tag-ai').first()).toBeVisible();
  // The newest ball has the score feed's line until the model's line arrives.
  await expect(page.locator('.ball-detail').first()).toHaveText(/^Score feed · ball #\d+$/);
  const lines = await page
    .locator('.ball')
    .evaluateAll((balls) => balls.map((ball) => ball.querySelector('.ball-line')?.textContent));
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.filter((line) => !/^(AI \S.+|Score feed · ball #\d+)$/.test(line ?? ''))).toEqual(
    [],
  );
});

/** An over that starts between the two clicks takes the choice away, so a fan chooses again. */
const pickSixToTen = (card: Locator) =>
  expect(async () => {
    await card.getByRole('radio', { name: '6–10' }).check({ timeout: 1000 });
    await card.getByRole('button', { name: 'Lock in 6–10' }).click({ timeout: 1000 });
  }).toPass();

test('a choice that was not locked in is dropped when its over starts', async ({ page }) => {
  await page.goto('/');
  const card = page.getByRole('region', { name: /Pick total runs/ });
  const lockIn = card.getByRole('button', { name: 'Lock in 6–10' });
  await expect(async () => {
    await card.getByRole('radio', { name: '6–10' }).check({ timeout: 1000 });
    await expect(lockIn).toBeVisible({ timeout: 1000 });
  }).toPass();
  const over = await card.getByRole('heading').innerText();
  await expect(card.getByRole('heading')).not.toHaveText(over, { timeout: 20_000 });
  await expect(card.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(lockIn).toHaveCount(0);
  await pickSixToTen(card);
});

test('a guest picks, signs in, and the same pick is locked, scored and ranked', async ({
  page,
}) => {
  await page.goto('/');
  const card = page.getByRole('region', { name: /Pick total runs/ });
  await pickSixToTen(card);
  await signUp(page, 'Pick Fan');
  // The card moves on with the match, so a pick made just in time may already be the over in play.
  const accepted = card.getByText(/6–10 runs locked in|You picked 6–10|Your 6–10 earned/);
  const changed = card.getByText(/has started. Please pick again/);
  await expect(accepted.or(changed).first()).toBeVisible();
  if (await changed.isVisible()) {
    // The over began during sign-up. The old choice must not have moved to the next one.
    await expect(card.getByRole('radio', { checked: true })).toHaveCount(0);
    await pickSixToTen(card);
    await expect(accepted.first()).toBeVisible();
  }

  const result = card.getByText(/^Over \d+ went for/);
  await expect(result).toBeVisible({ timeout: 30_000 });
  const [, runs, points] =
    /went for (\d+)\. Your 6–10 earned (\d+) points?/.exec((await result.textContent()) ?? '') ??
    [];
  expect(Number(points)).toBe(pointsFor('6-10', bucketFor(Number(runs))));

  await openTab(page, 'Ranks');
  const own = page.getByRole('row').filter({ hasText: 'You' });
  await expect(own).toContainText('Pick Fan');
  await expect(own.getByRole('cell').last()).toHaveText(points ?? '');
  await expect(page.getByRole('heading', { name: 'Your picks' })).toBeVisible();
});

test('chat reaches other fans, and refusals stay private with the draft kept', async ({
  page,
  browser,
}) => {
  const other = await browser.newPage();
  await other.goto('/#chat');
  await expect(other.getByText('Live demo')).toBeVisible();

  await page.goto('/#chat');
  const message = page.getByRole('textbox', { name: 'Message' });
  const greeting = `Good over from here ${Date.now()}`;
  await message.fill(greeting);
  await message.press('Enter');
  await signUp(page, 'Chat Fan');
  await expect(page.getByText(greeting)).toHaveCount(1);
  await expect(other.getByText(greeting)).toHaveCount(1);
  await expect(message).toHaveValue('');

  await message.fill('please block me now');
  await message.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Only you can see this.');
  await expect(message).toHaveValue('please block me now');
  await expect(other.getByText('please block me now')).toHaveCount(0);

  // Two attempts so far. Three more are allowed within the ten seconds, and then it closes.
  for (const text of ['one', 'two', 'three', 'four']) {
    await message.fill(`${greeting} ${text}`);
    await message.press('Enter');
    if (text !== 'four') await expect(message).toHaveValue('');
  }
  await expect(page.locator('.send')).toHaveText(/\d+ s/);
  await expect(message).toHaveValue(`${greeting} four`);
  await expect(page.locator('.send')).toBeEnabled({ timeout: 12_000 });
  await message.press('Enter');
  await expect(other.getByText(`${greeting} four`)).toHaveCount(1);
  await other.close();
});

test('Ask answers from stored data and shows the scorecard it used', async ({ page, request }) => {
  await page.goto('/#ask');
  await page.getByRole('button', { name: 'What is the score?' }).click();
  const answer = page.locator('.answer').first();
  const link = answer.getByRole('button', { name: /As of ball #\d+/ });
  await expect(link).toBeVisible();
  const seq = Number(/#(\d+)/.exec((await link.textContent()) ?? '')?.[1]);
  const innings = (await scorecardAt(request, seq)).scorecard?.innings.at(-1);
  await expect(answer).toContainText(`${innings?.runs}/${innings?.wickets}`);

  await link.click();
  const evidence = page.getByRole('dialog', { name: `Scorecard after ball #${seq}` });
  await expect(evidence.locator('.innings-total').first()).toContainText(
    `${innings?.runs}/${innings?.wickets}`,
  );
  await page.keyboard.press('Escape');
  await expect(evidence).toBeHidden();
  await expect(link).toBeFocused();

  await page.getByRole('textbox', { name: 'Question' }).fill('Who will win tomorrow?');
  await page.keyboard.press('Enter');
  await expect(page.locator('.answer').nth(1)).toContainText(
    'answer that from the recorded deliveries',
  );
});

test('reading older balls holds the list still until the fan goes back', async ({ page }) => {
  await page.goto('/');
  await expect.poll(() => page.locator('.ball').count(), { timeout: 40_000 }).toBeGreaterThan(20);
  await page.locator('.ball').nth(14).scrollIntoViewIfNeeded();
  await page.mouse.move(195, 600);
  await page.mouse.wheel(0, 500);
  const jump = page.getByRole('button', { name: /new balls? · Jump to live/ });
  await expect(jump).toBeVisible();
  const count = await page.locator('.ball').count();
  // Where the rows are on the screen. The page above them may change height in the meantime.
  const place = () =>
    page
      .locator('.ball')
      .nth(14)
      .evaluate((row) => Math.round(row.getBoundingClientRect().top));
  const before = await place();
  await page.waitForTimeout(2500);
  expect(await page.locator('.ball').count()).toBe(count);
  expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1);
  await jump.click();
  await expect(jump).toBeHidden();
  await expect.poll(() => page.locator('.ball').count()).toBeGreaterThan(count);
});

test('the page works by keyboard alone', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Live' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Scorecard' })).toBeFocused();
  await expect(page.getByRole('tabpanel', { name: 'Scorecard' })).toBeVisible();
  await page.keyboard.press('End');
  await expect(page.getByRole('tab', { name: 'Ask' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(page.getByRole('tabpanel', { name: 'Live' })).toBeVisible();

  const account = page.getByRole('button', { name: 'Sign in' });
  await account.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(account).toBeFocused();
});
