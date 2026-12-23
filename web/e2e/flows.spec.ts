import { expect, test } from '@playwright/test';
import { jpeg } from './helpers.ts';

test('share several photographs with a memory, then find them in the gallery', async ({ page }) => {
  await page.goto('/share');
  const files = [
    { name: 'a.jpg', mimeType: 'image/jpeg', buffer: await jpeg(page, 4000, 3000, '#446') },
    { name: 'b.jpg', mimeType: 'image/jpeg', buffer: await jpeg(page, 900, 1600, '#644') },
    { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') },
  ];
  await page.setInputFiles('#photos', files);
  await expect(page.getByText('can’t open this one')).toBeVisible();
  await expect(page.locator('.pick.ready')).toHaveCount(2);
  await page.getByLabel('A memory').fill('Test words.');
  await page.getByLabel('Your name').fill('Tester');
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Thank you. We have your 2 photographs and your memory.' })).toBeFocused();
  await page.getByRole('link', { name: 'See the photographs' }).click();
  await expect(page.getByAltText('Photograph shared by Tester')).toHaveCount(2);
  const first = page.getByAltText('Photograph shared by Tester').last();
  expect(await first.getAttribute('width')).toBe('2560');
});

test('text alone is enough, and nothing at all is not', async ({ page }) => {
  await page.goto('/share');
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Add a photograph or write a few words');
  await page.getByLabel('A memory').fill('Only words <b>here</b>.');
  await page.reload();
  await expect(page.getByLabel('A memory')).toHaveValue('Only words <b>here</b>.');
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Thank you. We have your memory.' })).toBeVisible();
  await page.goto('/memories');
  await expect(page.getByText('Only words <b>here</b>.')).toBeVisible();
});

test('photo viewer: swipe, react, undo, private removal, back button', async ({ page }) => {
  await page.goto('/memories');
  await page.locator('.wall button').first().click();
  const viewer = page.getByRole('dialog');
  await expect(viewer).toHaveAccessibleName('Photograph 1 of 18');
  await page.locator('.viewer-strip').evaluate((el) => el.scrollTo({ left: el.clientWidth }));
  await expect(viewer).toHaveAccessibleName('Photograph 2 of 18');
  await page.keyboard.press('ArrowRight');
  await expect(viewer).toHaveAccessibleName('Photograph 3 of 18');

  const love = page.getByRole('button', { name: /Love/ });
  await love.click();
  await expect(love).toHaveAttribute('aria-pressed', 'true');
  await expect(love).toContainText('1');
  await love.click();
  await expect(love).toHaveAttribute('aria-pressed', 'false');
  await expect(love).not.toContainText('1');

  await page.getByRole('button', { name: 'Request removal' }).click();
  await page.getByLabel(/Reason/).fill('Test reason');
  await page.getByRole('button', { name: 'Request removal' }).click();
  await expect(page.getByText('Removal requested.')).toBeVisible();
  await page.getByRole('button', { name: 'Undo removal request' }).click();
  await expect(page.getByText('Removal request withdrawn.')).toBeVisible();

  await page.goBack();
  await expect(viewer).toBeHidden();
  await expect(page).toHaveURL(/\/memories$/);
});

test('songs: accepts a title, artist or music link, checks links, lists the result', async ({ page }) => {
  await page.goto('/music');
  await page.getByRole('button', { name: 'Add song', exact:true }).click();
  await expect(page.getByLabel('Paste a song link')).toBeFocused();
  await page.getByRole('button', { name: 'Don’t have a link? Enter a song by name' }).click();
  await page.getByLabel('Artist').fill('Test Artist');
  await page.getByLabel('Paste a song link').fill('https://example.com/x');
  await page.getByRole('button', { name: 'Add song', exact:true }).click();
  await expect(page.getByRole('alert')).toContainText('Spotify, Apple Music or YouTube');
  await page.getByLabel('Paste a song link').fill('https://open.spotify.com/track/4u7EnebtmKWzUH433cf5Qv');
  await expect(page.getByRole('button', { name: 'Add song', exact:true })).toBeEnabled();
  await page.getByLabel('Artist').fill('Test Artist');
  await page.getByRole('button', { name: 'Add song', exact:true }).click();
  await expect(page.getByText('Test Artist is on the list')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Listen on Spotify: Test Artist' })).toBeVisible();
  await page.getByLabel('Paste a song link').fill('https://music.youtube.com/watch?v=H5m-0EmUmag');
  await expect(page.getByRole('button', { name: 'Add song', exact:true })).toBeEnabled();
  await page.getByRole('button', { name: 'Add song', exact:true }).click();
  await expect(page.getByText('Your song is on the list')).toBeVisible();
  await expect(page.getByRole('link', { name: /Listen on YouTube:/ })).toBeVisible();
});

test('reviewer: swipe each way, undo, keyboard, enlarge, progress survives a reload', async ({ page }) => {
  await page.goto('/review');
  await expect(page.getByText('0 of 18')).toBeVisible();
  const swipe = async (dx: number, dy: number) => {
    const box = (await page.locator('.review-card:not(.under):not(.gone)').boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    await page.mouse.up();
  };
  const status = page.locator('.review-note');
  for (const [dx, dy, label, n] of [[160, 0, 'Approve', 1], [-160, 0, 'Set aside', 2], [0, -160, 'Favorite', 3], [0, 160, 'Not sure', 4]] as const) {
    await swipe(dx, dy);
    await expect(status).toHaveText(label);
    await expect(page.getByText(`${n} of 18`)).toBeVisible();
    await page.waitForTimeout(350);
  }
  await swipe(30, 0);
  await expect(page.getByText('4 of 18')).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('3 of 18')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByText('4 of 18')).toBeVisible();
  await swipe(0, 0);
  await expect(page.getByRole('dialog', { name: 'Enlarged photograph' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.waitForTimeout(300);
  await page.reload();
  await expect(page.getByText('4 of 18')).toBeVisible();
});

test('admin controls a slideshow in another tab: take down, restore, pause, removal request', async ({ context }) => {
  const show = await context.newPage();
  await show.goto('/slideshow');
  await expect(show.locator('.slide').first()).toBeVisible();
  const admin = await context.newPage();
  await admin.goto('/admin');
  const now = admin.locator('.now');
  await expect(now).toBeVisible({ timeout: 15000 });
  const src = await show.locator('.slide').last().locator('img').first().getAttribute('src').catch(() => null);
  await now.getByRole('button', { name: 'Take down' }).click();
  if (src) await expect(show.locator(`.slide img[src="${src}"]`)).toHaveCount(0, { timeout: 8000 });
  await expect(show.locator('.slide').first()).toBeVisible();

  await admin.getByRole('button', { name: 'Contributions' }).click();
  await admin.getByLabel('Show').selectOption('Taken down');
  await admin.getByRole('button', { name: 'Restore' }).click();
  await expect(admin.getByText('Back on the site.')).toBeVisible();

  // A new memory goes to the front of the slideshow without a refresh.
  const guest = await context.newPage();
  await guest.goto('/share');
  await guest.getByLabel('A memory').fill('Fresh from the room.');
  await guest.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(show.getByText('Fresh from the room.')).toBeVisible({ timeout: 35000 });

  await admin.bringToFront();
  await admin.getByRole('switch', { name: 'Pause new submissions' }).click();
  await expect(admin.getByRole('switch', { name: 'Pause new submissions' })).toBeChecked();
  await guest.goto('/share');
  await expect(guest.getByText('paused for the moment')).toBeVisible();

  await guest.goto('/memories?photo=sample-5');
  await guest.getByRole('button', { name: 'Request removal' }).click();
  await guest.getByRole('button', { name: 'Request removal' }).click();
  await expect(guest.getByText('Removal requested.')).toBeVisible();
  await admin.bringToFront();
  await expect(admin.getByRole('button', { name: /Removal requests\s*1/ })).toBeVisible({ timeout: 10000 });
  await admin.getByRole('button', { name: /Removal requests/ }).click();
  await admin.getByRole('button', { name: 'Take down' }).click();
  await expect(admin.getByText('Nobody has asked')).toBeVisible();
  await guest.goto('/memories?photo=sample-5');
  await expect(guest.getByText('no longer here')).toBeVisible();
});

test('livestream link and homepage photograph appear on the homepage', async ({ page }) => {
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel('Link to the livestream').fill('youtube.com/live/test');
  await page.getByRole('button', { name: 'Save link' }).click();
  await expect(page.getByText('Livestream link saved')).toBeVisible();
  await page.getByRole('button', { name: 'Contributions' }).click();
  await page.getByRole('button', { name: 'Use on homepage' }).first().click();
  await expect(page.getByText('Now the homepage photograph')).toBeVisible();
  await page.goto('/');
  await expect(page.locator('.hero-photo')).toBeVisible();
  await expect(page.getByRole('link', { name: /Watch the service/ })).toHaveAttribute('href', 'https://youtube.com/live/test');
  await expect(page.getByRole('link', { name: /GoFundMe/ }).first()).toHaveAttribute('href', 'https://gofund.me/06fb65601');
});

test('held arrivals wait for approval, and stopping takes down what just came in', async ({ context }) => {
  const admin = await context.newPage();
  await admin.goto('/admin');
  await admin.getByRole('switch', { name: 'Hold new arrivals' }).click();
  await expect(admin.getByRole('switch', { name: 'Hold new arrivals' })).toBeChecked();
  const guest = await context.newPage();
  await guest.goto('/share');
  await guest.getByLabel('A memory').fill('Waiting its turn.');
  await guest.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(guest.getByText('once someone looking after the site has approved it')).toBeVisible();
  await guest.goto('/memories');
  await expect(guest.getByText('Sample memory').first()).toBeVisible();
  await expect(guest.getByText('Waiting its turn.')).toHaveCount(0);
  await admin.bringToFront();
  await admin.getByRole('button', { name: 'Publish' }).click({ timeout: 10000 });
  await expect(admin.getByText('Published.')).toBeVisible();
  await guest.reload();
  await expect(guest.getByText('Waiting its turn.')).toBeVisible();
  await admin.getByRole('button', { name: 'Stop everything new' }).click();
  await admin.getByRole('button', { name: 'Stop now' }).click();
  await expect(admin.getByRole('switch', { name: 'Pause new submissions' })).toBeChecked();
  await guest.reload();
  await expect(guest.getByText('Sample memory').first()).toBeVisible();
  await expect(guest.getByText('Waiting its turn.')).toHaveCount(0);
});

test('guest book lets family sign and see their message', async ({ page }) => {
  await page.goto('/guestbook');
  await page.getByLabel('Your name').fill('Guest');
  await page.getByLabel('Your message').fill('Thinking of you and your family.');
  await page.getByRole('button', { name: 'Sign the guest book' }).click();
  await expect(page.getByText('Your message is in the guest book', { exact: false })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Messages for Mark' }).getByText('Thinking of you and your family.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Thinking of you and your family.')).toBeVisible();
});
