import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

// The browser's speech service is replaced here by one that hears what the test tells it to.
// Everything after that is the real page and the real Ask.

interface Speech {
  started: number;
  readAloud: string[];
  hear: (text: string) => void;
  end: (error?: string) => void;
}
type WithSpeech = Window & typeof globalThis & { speech: Speech };

const install = (page: Page) =>
  page.addInitScript(() => {
    type Handler = ((event: unknown) => void) | null;
    let active: { onresult: Handler; onerror: Handler; onend: (() => void) | null } | null = null;
    const speech: Speech = {
      started: 0,
      readAloud: [],
      hear: (transcript) => active?.onresult?.({ results: [[{ transcript }]] }),
      end: (error) => {
        if (error) active?.onerror?.({ error });
        active?.onend?.();
      },
    };
    class SpeechRecognition {
      onresult: Handler = null;
      onerror: Handler = null;
      onend: (() => void) | null = null;
      start() {
        speech.started += 1;
        active = this;
      }
      abort() {
        this.onend?.();
      }
    }
    Object.assign(window, { SpeechRecognition, speech });
    window.speechSynthesis.speak = ({ text }) => speech.readAloud.push(text);
  });

const hear = (page: Page, text: string) =>
  page.evaluate((words) => (window as WithSpeech).speech.hear(words), text);
const end = (page: Page, error?: string) =>
  page.evaluate((reason) => (window as WithSpeech).speech.end(reason), error);
const speechOf = (page: Page) =>
  page.evaluate(() => {
    const { started, readAloud } = (window as WithSpeech).speech;
    return { started, readAloud };
  });

test('a spoken question is sent only when the fan sends it, and is answered aloud', async ({
  page,
}) => {
  await install(page);
  await page.goto('/#ask');
  const microphone = page.getByRole('button', { name: 'Ask by voice' });
  const question = page.getByRole('textbox', { name: 'Question' });

  await microphone.click();
  await expect(page.getByText('Before you speak.')).toBeVisible();
  expect((await speechOf(page)).started).toBe(0);
  await page.getByRole('button', { name: 'Use the microphone' }).click();
  await expect(microphone).toHaveAttribute('aria-pressed', 'true');

  await hear(page, 'who is the');
  await expect(question).toHaveValue('who is the');
  await hear(page, 'who is the top scorer');
  await end(page);
  await expect(microphone).toHaveAttribute('aria-pressed', 'false');
  await expect(question).toHaveValue('who is the top scorer');
  await expect(page.locator('.question')).toHaveCount(0);

  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  const answer = page.locator('.answer p').first();
  await expect(page.getByRole('button', { name: /As of ball #\d+/ })).toBeVisible();
  expect(await speechOf(page)).toEqual({ started: 1, readAloud: [await answer.textContent()] });

  // The explanation is for the first time only.
  await microphone.click();
  await expect(microphone).toHaveAttribute('aria-pressed', 'true');
  expect((await speechOf(page)).started).toBe(2);
});

test('a blocked microphone leaves typing as it was, and typed questions are not read out', async ({
  page,
}) => {
  await install(page);
  await page.goto('/#ask');
  await page.getByRole('button', { name: 'Ask by voice' }).click();
  await page.getByRole('button', { name: 'Use the microphone' }).click();
  await end(page, 'not-allowed');
  await expect(page.getByRole('alert')).toHaveText(
    'The microphone is blocked for this site. You can still type.',
  );

  await page.getByRole('textbox', { name: 'Question' }).fill('What is the score?');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: /As of ball #\d+/ })).toBeVisible();
  expect((await speechOf(page)).readAloud).toEqual([]);
});

test('a browser without speech recognition shows no microphone', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { SpeechRecognition: undefined, webkitSpeechRecognition: undefined });
  });
  await page.goto('/#ask');
  await expect(page.getByRole('textbox', { name: 'Question' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Ask by voice' })).toHaveCount(0);
});
