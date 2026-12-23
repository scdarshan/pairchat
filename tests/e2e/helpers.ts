import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

export async function newUser(browser: Browser, extra: Parameters<Browser['newContext']>[0] = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'], ...extra });
  return { ctx, page: await ctx.newPage() };
}

/** Starts a new chat as `name` and returns the invite link. */
export async function startChat(page: Page, name: string): Promise<string> {
  await page.goto('./');
  await page.getByTestId('name-input').fill(name);
  await page.getByTestId('start-chat').click();
  const input = page.getByTestId('invite-link');
  await expect(input).toBeVisible();
  return input.inputValue();
}

export async function joinChat(page: Page, invite: string, name: string): Promise<void> {
  await page.goto(invite);
  await page.getByTestId('name-input').fill(name);
  await page.getByTestId('join-chat').click();
  await expect(page.getByTestId('chat')).toBeVisible();
}

export const msg = (page: Page, text: string) => page.getByTestId('msg').filter({ hasText: text });

export async function send(page: Page, text: string): Promise<void> {
  await page.getByTestId('msg-input').fill(text);
  await page.getByTestId('send-btn').click();
}
