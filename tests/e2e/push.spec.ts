import { chromium, expect, test } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { joinChat, newUser, send, startChat } from './helpers';

// Real Web Push through the browser vendor's push service. Needs a non-incognito profile (no Push API in incognito).
test('friend gets an end-to-end encrypted notification while away', async ({ browser }) => {
  test.skip(test.info().project.name !== 'chromium', 'desktop only');
  test.setTimeout(120_000);
  const A = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'pc-push-a-')), { channel: 'chromium', permissions: ['notifications'] });
  const b = await newUser(browser);
  const wire: string[] = [];
  b.page.on('request', (r) => r.url().includes('/functions/v1/push') && r.method() === 'POST' && wire.push(r.postData() ?? ''));
  try {
    const a = await A.newPage();
    const invite = await startChat(a, 'Asha');
    await expect(a.getByTestId('notify-banner')).toBeVisible();
    await a.getByTestId('notify-yes').click();
    await a.getByTestId('top-menu').click();
    await expect(a.getByTestId('menu-notify')).toContainText('Notifications: on');
    await a.keyboard.press('Escape');
    await joinChat(b.page, invite, 'Ben');
    await expect(a.getByTestId('partner-name')).toHaveText('Ben');
    await a.goto('about:blank'); // Asha is away

    const shown = async () => {
      const w = A.serviceWorkers()[0];
      return w ? await w.evaluate(async () => (await (self as unknown as { registration: { getNotifications(): Promise<{ title: string; body: string }[]> } }).registration.getNotifications()).map((n) => `${n.title}|${n.body}`)) : [];
    };
    await send(b.page, 'lunch at one? top-secret-menu');
    await expect.poll(shown, { timeout: 40_000, intervals: [1000] }).toContain('Ben|lunch at one? top-secret-menu');
    // the server only ever saw ciphertext for the notification text
    expect(wire.length).toBeGreaterThan(0);
    for (const w of wire) {
      expect(w).not.toContain('top-secret');
      expect(w).not.toContain('Ben');
    }

    await b.page.getByTestId('attach-btn').click();
    await b.page.getByTestId('attach-input').setInputFiles('tests/fixtures/quad.png');
    await expect.poll(shown, { timeout: 40_000, intervals: [1000] }).toContain('Ben|\u{1F4F7} Photo');
  } finally {
    await A.close();
    await b.ctx.close();
  }
});
