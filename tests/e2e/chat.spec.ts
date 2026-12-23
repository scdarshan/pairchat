import { expect, test } from '@playwright/test';
import { joinChat, msg, newUser, send, startChat } from './helpers';

test('two friends chat in real time with ticks, replies, reactions and delete', async ({ browser }) => {
  const a = await newUser(browser);
  const b = await newUser(browser);
  const bodies: string[] = [];
  a.page.on('request', (r) => r.url().includes('/rpc/chat_send') && bodies.push(r.postData() ?? ''));

  const invite = await startChat(a.page, 'Asha');
  expect(invite).toMatch(/#[A-Za-z0-9_-]{43}$/);
  await joinChat(b.page, invite, 'Ben');
  expect(b.page.url()).not.toContain('#'); // the key is removed from the address bar
  await expect(a.page.getByTestId('partner-name')).toHaveText('Ben');
  await expect(b.page.getByTestId('partner-name')).toHaveText('Asha');

  // A -> B, delivered quickly
  const t0 = Date.now();
  await send(a.page, 'hello Ben, secret-plan-42');
  await expect(msg(b.page, 'secret-plan-42')).toBeVisible();
  console.log('A->B delivery ms', Date.now() - t0);
  // what travelled to the server is ciphertext only
  expect(bodies.length).toBeGreaterThan(0);
  for (const body of bodies) expect(body).not.toContain('secret-plan');

  // ticks: B has the chat open, so the message becomes "read"
  await expect(msg(a.page, 'secret-plan-42').getByTestId('tick')).toHaveAttribute('data-state', 'read');

  // B -> A, with typing indicator first
  await b.page.getByTestId('msg-input').pressSequentially('typing now', { delay: 20 });
  await expect(a.page.getByTestId('typing')).toBeVisible();
  await b.page.getByTestId('msg-input').fill('');
  await send(b.page, 'got it!');
  await expect(msg(a.page, 'got it!')).toBeVisible();

  // reply
  await msg(a.page, 'got it!').first().hover();
  await msg(a.page, 'got it!').first().getByTestId('msg-menu').click();
  await a.page.getByTestId('act-reply').click();
  await send(a.page, 'great');
  await expect(msg(b.page, 'great')).toContainText('got it!');

  // reaction
  await msg(b.page, 'great').hover();
  await msg(b.page, 'great').getByTestId('msg-menu').click();
  await b.page.getByTestId('react-❤️').click();
  await expect(msg(a.page, 'great').getByTestId('reactions')).toContainText('❤️');

  // delete for everyone (own message only)
  await msg(a.page, 'secret-plan-42').hover();
  await msg(a.page, 'secret-plan-42').getByTestId('msg-menu').click();
  await a.page.getByTestId('act-delete').click();
  await expect(b.page.getByTestId('deleted')).toHaveCount(1);
  await expect(msg(b.page, 'secret-plan-42')).toHaveCount(0);
  await msg(b.page, 'got it!').first().hover();
  await msg(b.page, 'got it!').first().getByTestId('msg-menu').click();
  await expect(b.page.getByTestId('act-delete')).toBeVisible(); // own message offers delete...
  await b.page.keyboard.press('Escape');
  await b.page.mouse.click(5, 5);
  await msg(b.page, 'great').first().hover();
  await msg(b.page, 'great').first().getByTestId('msg-menu').click();
  await expect(b.page.getByTestId('act-delete')).toHaveCount(0); // ...but never someone else's

  await a.ctx.close();
  await b.ctx.close();
});

test('photo is encrypted in transit and decrypts for the friend', async ({ browser }) => {
  const a = await newUser(browser);
  const b = await newUser(browser);
  // record the first bytes of every file the browser uploads to storage
  await a.page.addInitScript(() => {
    const w = window as unknown as { __uploads: number[][] };
    w.__uploads = [];
    const orig = window.fetch;
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/object/chat/') && init?.body) {
        let blob: Blob | null = null;
        if (init.body instanceof FormData) for (const v of init.body.values()) if (v instanceof Blob) blob = v;
        if (!blob && init.body instanceof Blob) blob = init.body;
        if (blob) w.__uploads.push(Array.from(new Uint8Array(await blob.slice(0, 8).arrayBuffer())));
      }
      return orig(input, init);
    };
  });
  await joinChat(b.page, await startChat(a.page, 'Asha'), 'Ben');
  await a.page.getByTestId('attach-btn').click();
  await a.page.getByTestId('attach-input').setInputFiles('tests/fixtures/quad.png');
  const img = b.page.getByTestId('img-bubble');
  await expect(img).toHaveAttribute('data-loaded', '1');
  // the pixels are right (red top-left quadrant) after decrypting
  const px = await img.locator('img').evaluate(async (el: HTMLImageElement) => {
    await el.decode();
    const c = document.createElement('canvas');
    c.width = el.naturalWidth;
    c.height = el.naturalHeight;
    const g = c.getContext('2d')!;
    g.drawImage(el, 0, 0);
    return Array.from(g.getImageData(10, 10, 1, 1).data);
  });
  expect(px[0]).toBeGreaterThan(180);
  expect(px[1]).toBeLessThan(90);
  // what was uploaded is not a JPEG/PNG: encrypted bytes
  const uploads = await a.page.evaluate(() => (window as unknown as { __uploads: number[][] }).__uploads);
  expect(uploads.length).toBeGreaterThan(0);
  for (const u of uploads) {
    const isJpeg = u[0] === 0xff && u[1] === 0xd8;
    const isPng = u[0] === 0x89 && u[1] === 0x50;
    expect(isJpeg || isPng).toBe(false);
  }
  // lightbox opens
  await img.click();
  await expect(b.page.getByTestId('lightbox')).toBeVisible();
  await a.ctx.close();
  await b.ctx.close();
});

test('voice note: record, send, friend plays it', async ({ browser }) => {
  const a = await newUser(browser);
  const b = await newUser(browser);
  await joinChat(b.page, await startChat(a.page, 'Asha'), 'Ben');
  await a.page.getByTestId('mic-btn').click();
  await expect(a.page.getByTestId('recorder')).toBeVisible();
  await a.page.waitForTimeout(2200);
  await a.page.getByTestId('rec-send').click();
  const v = b.page.getByTestId('voice-bubble');
  await expect(v).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(v).toContainText(/0:0[1-3]/);
  await v.getByTestId('voice-play').click();
  await expect(v.getByTestId('voice-play')).toHaveAttribute('aria-label', 'Pause');
  // cancel path sends nothing
  await a.page.getByTestId('mic-btn').click();
  await a.page.waitForTimeout(900);
  await a.page.getByTestId('rec-cancel').click();
  await expect(a.page.getByTestId('voice-bubble')).toHaveCount(1);
  await a.ctx.close();
  await b.ctx.close();
});

test('only two devices can ever join; messages sent while away arrive on return', async ({ browser }) => {
  const a = await newUser(browser);
  const b = await newUser(browser);
  const invite = await startChat(a.page, 'Asha');
  await joinChat(b.page, invite, 'Ben');
  await send(b.page, 'before');
  await expect(msg(a.page, 'before')).toBeVisible();

  const c = await newUser(browser);
  await c.page.goto(invite);
  await c.page.getByTestId('name-input').fill('Eve');
  await c.page.getByTestId('join-chat').click();
  await expect(c.page.getByText('already has two people')).toBeVisible();
  await c.ctx.close();

  // B goes away (tab closed); A keeps talking; B comes back and catches up
  await b.page.goto('about:blank');
  await send(a.page, 'while you were away');
  await b.page.goto('./');
  await expect(msg(b.page, 'while you were away')).toBeVisible();
  await expect(msg(b.page, 'before')).toBeVisible();
  await expect(msg(a.page, 'while you were away').getByTestId('tick')).toHaveAttribute('data-state', 'read');
  await a.ctx.close();
  await b.ctx.close();
});

test('messages arrive fast (median under 0.6 s end to end)', async ({ browser }) => {
  const a = await newUser(browser);
  const b = await newUser(browser);
  await joinChat(b.page, await startChat(a.page, 'Asha'), 'Ben');
  await expect(a.page.getByTestId('partner-name')).toHaveText('Ben');
  const times: number[] = [];
  for (let i = 0; i < 7; i++) {
    const tag = `probe-${i}`;
    await b.page.evaluate((t) => {
      const w = window as unknown as { __seen: Promise<number> };
      w.__seen = new Promise((res) => {
        const o = new MutationObserver(() => {
          if (document.body.innerText.includes(t)) {
            o.disconnect();
            res(Date.now());
          }
        });
        o.observe(document.body, { subtree: true, childList: true, characterData: true });
      });
    }, tag);
    await a.page.getByTestId('msg-input').fill(tag);
    const t0 = await a.page.evaluate(() => Date.now());
    await a.page.getByTestId('send-btn').click();
    const t1 = await b.page.evaluate(() => (window as unknown as { __seen: Promise<number> }).__seen);
    times.push(t1 - t0);
  }
  times.sort((x, y) => x - y);
  console.log('A->B ms (sorted)', times.join(', '));
  expect(times[3]).toBeLessThan(600);
  await a.ctx.close();
  await b.ctx.close();
});
