import { expect, test } from '@playwright/test';
import { joinChat, msg, newUser, send, startChat } from './helpers';

test('phone layout: no sideways scroll, composer reachable, photos and menu work', async ({ browser }) => {
  const a = await newUser(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const b = await newUser(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await joinChat(b.page, await startChat(a.page, 'Asha'), 'Ben');
  await send(a.page, 'a'.repeat(300));
  await send(a.page, 'short one');
  await expect(msg(b.page, 'short one')).toBeVisible();
  for (const p of [a.page, b.page]) {
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }
  const box = await a.page.getByTestId('msg-input').boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(844);
  await a.page.getByTestId('attach-btn').click();
  await a.page.getByTestId('attach-input').setInputFiles('tests/fixtures/quad.png');
  await expect(b.page.getByTestId('img-bubble')).toHaveAttribute('data-loaded', '1');
  await a.page.getByTestId('top-menu').click();
  await expect(a.page.getByTestId('menu-safety')).toBeVisible();
  await a.page.getByTestId('menu-safety').click();
  await expect(a.page.getByTestId('safety-code')).toHaveText(/^\d{4}( \d{4}){4}$/);
  await a.ctx.close();
  await b.ctx.close();
});
