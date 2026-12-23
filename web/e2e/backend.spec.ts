import { expect, test } from '@playwright/test';
import { jpeg } from './helpers.ts';

/**
 * The real frontend on the real Worker. Start the platform Worker with this build in its public/
 * folder and seeded data, then set BACKEND_URL. See docs/frontend/README.md.
 */
const BASE = process.env.BACKEND_URL ?? '';
test.skip(!BASE, 'BACKEND_URL is not set');
test.use({ baseURL: BASE });
test.describe.configure({ mode: 'serial' });

const ADMIN = { 'X-Dev-Admin': '1' };

test('the event code: asked for, checked, and taken from a printed link', async ({ page }) => {
  await page.goto('/memories');
  await page.getByLabel('Code').fill('WRONG-CODE-1');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toContainText('didn’t work');
  await page.getByLabel('Code').fill('dev-code-0000');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('.wall img').first()).toBeVisible();

  await page.evaluate(() => localStorage.clear());
  await page.goto('/share?code=DEV-CODE-0000');
  await expect(page.getByText('Choose photographs')).toBeVisible();
  expect(page.url()).toBe(`${BASE}/share`);
});

test('guest, slideshow and organizer together', async ({ browser }) => {
  const guests = await browser.newContext({ baseURL: BASE });
  const screens = await browser.newContext({ baseURL: BASE });
  const office = await browser.newContext({ baseURL: BASE, extraHTTPHeaders: ADMIN });
  const show = await screens.newPage();
  await show.goto('/slideshow?code=DEV-CODE-0000');
  await expect(show.locator('.slide').first()).toBeVisible();
  await expect.poll(() => show.locator('.slide-frame img').last().evaluate((i: HTMLImageElement) => i.naturalWidth), { timeout: 40000 }).toBeGreaterThan(0);

  const guest = await guests.newPage();
  await guest.goto('/share?code=DEV-CODE-0000');
  await expect(guest.getByText('Choose photographs')).toBeVisible();
  const mark = `Backend test ${Date.now()}`;
  await guest.setInputFiles('#photos', await Promise.all(['#345', '#543'].map(async (c, i) => ({ name: `${i}.jpg`, mimeType: 'image/jpeg', buffer: await jpeg(guest, 1200, 900 + (Date.now() % 97) + i, c) }))));
  await expect(guest.locator('.pick.ready')).toHaveCount(2);
  await guest.getByLabel('A memory').fill(mark);
  await guest.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(guest.getByRole('heading', { name: 'Thank you. We have your 2 photographs and your memory.' })).toBeVisible();
  await expect(guest.getByText('on the site now')).toBeVisible();
  await expect(show.getByText(mark)).toBeVisible({ timeout: 40000 });

  // React, undo, and ask for removal, on the photograph just shared.
  await guest.goto('/memories');
  await guest.locator('.wall button').last().click();
  const love = guest.getByRole('button', { name: /Love/ });
  await love.click();
  await expect(love).toContainText('1');
  await love.click();
  await expect(love).not.toContainText('1');
  await guest.getByRole('button', { name: 'Request removal' }).click();
  await guest.getByLabel(/Reason/).fill('Reason one');
  await guest.getByRole('button', { name: 'Request removal' }).click();
  await expect(guest.getByText('Removal requested.')).toBeVisible();
  await guest.getByRole('button', { name: 'Undo removal request' }).click();
  await expect(guest.getByText('withdrawn')).toBeVisible();
  await guest.getByRole('button', { name: 'Request removal' }).click();
  await guest.getByLabel(/Reason/).fill('Reason two');
  await guest.getByRole('button', { name: 'Request removal' }).click();
  await expect(guest.getByText('Removal requested.')).toBeVisible();
  const before = await guest.request.get('/api/v1/gallery', { headers: { 'X-Event-Code': 'DEV-CODE-0000' } }).then((r) => r.json());

  const admin = await office.newPage();
  await admin.goto('/admin');
  // Taking the story down clears it from the screen.
  await admin.locator('.item', { hasText: mark }).getByRole('button', { name: 'Take down' }).click();
  await expect(show.getByText(mark)).toHaveCount(0, { timeout: 10000 });
  await admin.getByRole('button', { name: /Removal requests/ }).click();
  await expect(admin.getByText('Reason two')).toBeVisible();
  await expect(admin.getByText('Reason one')).toHaveCount(0);
  await admin.locator('.item', { hasText: 'Reason two' }).getByRole('button', { name: 'Take down' }).click();
  await expect(admin.getByText('Nobody has asked')).toBeVisible();
  const after = await guest.request.get('/api/v1/gallery', { headers: { 'X-Event-Code': 'DEV-CODE-0000' } }).then((r) => r.json());
  expect(after.items.length).toBeLessThan(before.items.length);

  // Hold, then publish.
  await admin.getByRole('switch', { name: 'Hold new arrivals' }).click();
  await expect(admin.getByRole('switch', { name: 'Hold new arrivals' })).toBeChecked();
  await guest.goto('/share');
  await guest.getByLabel('A memory').fill(`${mark} held`);
  await guest.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(guest.getByText('has approved it')).toBeVisible();
  await admin.getByRole('button', { name: 'On screen' }).click();
  await admin.locator('.item', { hasText: `${mark} held` }).getByRole('button', { name: 'Publish' }).click({ timeout: 15000 });
  await expect(show.getByText(`${mark} held`)).toBeVisible({ timeout: 40000 });
  await admin.getByRole('switch', { name: 'Hold new arrivals' }).click();
  await expect(admin.getByRole('switch', { name: 'Hold new arrivals' })).not.toBeChecked();

  // Songs, including pausing them.
  await guest.goto('/music');
  await guest.getByLabel('Song', { exact: true }).fill(mark);
  await guest.getByRole('button', { name: 'Add this song' }).click();
  await expect(guest.getByRole('heading', { name: mark })).toBeVisible();
  await admin.getByRole('switch', { name: 'Pause new submissions' }).click();
  await expect(admin.getByRole('switch', { name: 'Pause new submissions' })).toBeChecked();
  await guest.goto('/share');
  await expect(guest.getByText('paused for the moment')).toBeVisible();
  await admin.getByRole('switch', { name: 'Pause new submissions' }).click();
  await expect(admin.getByRole('switch', { name: 'Pause new submissions' })).not.toBeChecked();
  await Promise.all([guests.close(), screens.close(), office.close()]);
});

test('reviewer: private link, decide, undo, finish', async ({ page, request }) => {
  const made = await request.post('/api/v1/admin/reviewers', { headers: ADMIN, data: { name: 'Browser test' } }).then((r) => r.json());
  await page.goto('/review');
  await expect(page.getByText('private invitation')).toBeVisible();
  await page.goto('about:blank');
  await page.goto(`/review#t=${made.token}`);
  await expect(page.locator('.review-card:not(.under) img')).toBeVisible();
  expect(page.url()).not.toContain('rv_');
  const state = () => request.get('/api/v1/review/progress', { headers: { Authorization: `Bearer ${made.token}` } }).then((r) => r.json());
  const start = await state();
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await state()).approved).toBe(start.approved + 1);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await state()).approved).toBe(start.approved);
  for (let i = 0; i < start.unreviewed; i++) {
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(500);
  }
  await expect(page.getByText('That’s all of them')).toBeVisible();
  await expect.poll(async () => (await state()).set_aside).toBe(start.set_aside + start.unreviewed);
});
