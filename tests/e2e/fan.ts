import type { BallEvent, ScorecardAt } from '@krikbuzz/contracts';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect } from '@playwright/test';

let fans = 0;

/** Creates an account through the page, the way a new fan would. The dialog must be open. */
export async function signUp(page: Page, name: string): Promise<void> {
  fans += 1;
  const dialog = page.getByRole('dialog', { name: 'Create your fan account' });
  await dialog.getByLabel('Name other fans will see').fill(name);
  await dialog.getByLabel('Email').fill(`fan-${process.pid}-${Date.now()}-${fans}@test.example`);
  await dialog.getByLabel('Password').fill('correct horse');
  await dialog.getByRole('button', { name: 'Create account' }).click();
  await expect(dialog).toBeHidden();
}

export const openTab = (page: Page, name: string) => page.getByRole('tab', { name }).click();

export interface ShownScore {
  score: string;
  overs: string;
}

/** The big score and its overs, read in one step so that a new ball cannot come in between. */
export const shownScore = (page: Page): Promise<ShownScore> =>
  page.evaluate(() => ({
    score: document.querySelector('.score [aria-hidden]')?.textContent ?? '',
    overs: document.querySelector('.rates strong')?.textContent ?? '',
  }));

export async function storedBalls(request: APIRequestContext, since = 0): Promise<BallEvent[]> {
  const response = await request.get(`/api/matches/demo/balls?since=${since}`);
  return ((await response.json()) as { balls: BallEvent[] }).balls;
}

export async function scorecardAt(request: APIRequestContext, seq: number): Promise<ScorecardAt> {
  const response = await request.get(`/api/matches/demo/scorecard?atSeq=${seq}`);
  return (await response.json()) as ScorecardAt;
}
