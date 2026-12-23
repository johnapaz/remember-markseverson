import { expect, test, type Page, type Route } from '@playwright/test';
import { jpeg } from './helpers.ts';

/** The production build against a stand-in API, to see how it behaves when the network does not. */
test.use({ baseURL: 'http://localhost:4174' });

const photo = (id: string, over = {}) => ({
  id, kind: 'photo', target_type: 'asset', caption: null, memory_text: null, contributor_name: null, favorite: false, live: false,
  image: { display_url: `/media/${id}.svg`, thumb_url: `/media/${id}.svg`, width: 1600, height: 900, mime: 'image/jpeg', alt: null },
  reactions: { love: 0, moved: 0 }, created_at: '2026-12-23T00:00:00Z', ...over,
});
const words = (id: string, text: string) => photo(id, { kind: 'memory', target_type: 'contribution', image: null, memory_text: text });
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body });
const config = { site_mode: 'open', contributions_open: true, songs_open: true };
const refuse = (route: Route, code: string, status: number) => json(route, { error: { code, message: code } }, status);
const snapshot = (slides: unknown[]) => ({ mode: 'snapshot', slides, next_cursor: null, changes_cursor: 'c_1' });
const changes = (n: number, upserts: unknown[] = [], removed: string[] = []) => ({ mode: 'changes', upserts, removed, changes_cursor: `c_${n}`, reset: false });

/** Answers the calls every guest page makes, and passes the rest to the test. */
async function api(page: Page, handle: (route: Route, path: string, url: URL) => unknown) {
  await page.addInitScript(() => localStorage.setItem('rm.eventCode', 'TEST-CODE'));
  await page.route('**/api/v1/**', (r) => {
    const url = new URL(r.request().url());
    const path = url.pathname.replace('/api/v1', '');
    return handle(r, path, url);
  });
}

async function media(page: Page, broken: Set<string> = new Set()) {
  await page.route('**/media/*', (r) => {
    const id = r.request().url().split('/').pop()!.replace('.svg', '');
    if (broken.has(id)) return r.abort();
    return r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#765"/></svg>' });
  });
}

test('slideshow keeps going through an outage and picks up what it missed', async ({ page }) => {
  await page.clock.install();
  let down = false;
  let next = changes(1);
  const cursors: (string | null)[] = [];
  await media(page, new Set(['bad']));
  await api(page, (r, path, url) => {
    if (down) return r.abort();
    if (path === '/public/config') return json(r, config);
    if (path === '/session/check') return json(r, { ok: true });
    if (path !== '/slideshow') return refuse(r, 'not_found', 404);
    const since = url.searchParams.get('since');
    cursors.push(since);
    if (!since) return json(r, snapshot(['a', 'b', 'c', 'bad'].map((i) => photo(i))));
    return json(r, since === next.changes_cursor ? changes(Number(since.slice(2))) : next);
  });
  const current = () => page.locator('.slide-frame img').last().getAttribute('src');
  const seen: (string | null)[] = [];
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      await page.clock.runFor(1000);
      await page.waitForTimeout(15);
      if (!(await page.locator('.slide-frame').count())) continue;
      const now = await current();
      if (seen.at(-1) !== now) seen.push(now);
    }
  };
  await page.goto('/slideshow');
  await expect(page.locator('.slide').first()).toBeVisible();
  await run(40);
  expect([...new Set(seen)].sort()).toEqual(['/media/a.svg', '/media/b.svg', '/media/c.svg']);

  down = true;
  seen.length = 0;
  await run(60);
  expect(new Set(seen).size).toBe(3);

  down = false;
  next = changes(2, [photo('old-but-approved'), photo('fresh', { live: true })], ['a']);
  // During an outage the slideshow tries again every ten seconds at most.
  await run(11);
  expect(await current()).not.toBe('/media/a.svg');
  const early = [...seen];
  seen.length = 0;
  await run(80);
  expect(seen).not.toContain('/media/a.svg');
  expect(seen).toContain('/media/old-but-approved.svg');
  // What a guest has just shared comes ahead of everything else.
  const all = [...early, ...seen];
  expect(all).toContain('/media/fresh.svg');
  expect(all.indexOf('/media/fresh.svg')).toBeLessThan(all.indexOf('/media/old-but-approved.svg'));
  expect(cursors[0]).toBeNull();
  expect(cursors.filter((c) => !c)).toHaveLength(1);
  expect(cursors.at(-1)).toBe('c_2');

  // Reloading with no network carries on from what this browser already had.
  down = true;
  await page.reload();
  await expect(page.locator('.slide').first()).toBeVisible();
});

test('a takedown survives a reload during an outage, and one made meanwhile applies on return', async ({ page }) => {
  await page.clock.install();
  let down = false;
  let taken = false;
  let listed = ['a', 'b', 'c', 'd'];
  await media(page);
  await api(page, (r, path, url) => {
    if (down) return r.abort();
    if (path === '/public/config') return json(r, config);
    if (path === '/session/check') return json(r, { ok: true });
    const since = url.searchParams.get('since');
    if (!since) return json(r, { ...snapshot(listed.map((i) => photo(i))), changes_cursor: taken ? 'c_9' : 'c_1' });
    return json(r, taken && since === 'c_1' ? changes(2, [], ['a']) : changes(Number(since.slice(2))));
  });
  const watch = async (seconds: number) => {
    const seen = new Set<string | null>();
    for (let i = 0; i < seconds; i++) {
      await page.clock.runFor(1000);
      await page.waitForTimeout(15);
      for (const img of await page.locator('.slide-frame img').all()) seen.add(await img.getAttribute('src').catch(() => null));
    }
    return seen;
  };
  await page.goto('/slideshow');
  await expect(page.locator('.slide').first()).toBeVisible();
  taken = true;
  await watch(8);

  down = true;
  await page.reload();
  await expect(page.locator('.slide').first()).toBeVisible();
  const offline = await watch(60);
  expect(offline).not.toContain('/media/a.svg');
  expect(offline).toContain('/media/b.svg');

  // An organizer takes down b while this screen is away.
  listed = ['c', 'd'];
  down = false;
  await watch(12);
  const back = await watch(50);
  expect([...back].filter(Boolean).sort()).toEqual(['/media/c.svg', '/media/d.svg']);
});

test('an hour unattended: keeps changing, shows everything, does not pile up', async ({ page }) => {
  test.setTimeout(300_000);
  await page.clock.install();
  await media(page);
  const long = Array.from({ length: 60 }, (_, n) => `This is test sentence ${n} of an ordinary length for a memory.`).join(' ');
  const photos = Array.from({ length: 60 }, (_, i) => photo(`p${i}`, i === 5 ? { memory_text: long } : {}));
  const text = Array.from({ length: 40 }, (_, n) => `Line ${n}`).join('\n');
  await api(page, (r, path, url) => {
    if (path === '/public/config') return json(r, config);
    if (path === '/session/check') return json(r, { ok: true });
    return json(r, url.searchParams.get('since') ? changes(1) : snapshot([...photos, words('m', text)]));
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/slideshow');
  await expect(page.locator('.slide').first()).toBeVisible();
  const seen = new Set<string>();
  let same = 0;
  let last = '';
  for (let i = 0; i < 1200; i++) {
    await page.clock.runFor(3000);
    await page.waitForTimeout(20); // Pictures load in real time, not in the test's sped-up time.
    const now = await page.evaluate(() => {
      const top = [...document.querySelectorAll('.slide')].at(-1);
      const words = top?.querySelector('.words');
      const text = words?.querySelector('p')?.getBoundingClientRect();
      return {
        layers: document.querySelectorAll('.slide').length,
        id: (top?.querySelector('.slide-frame img')?.getAttribute('src') ?? 'text') + (words?.textContent ?? ''),
        fits: !text || (text.top >= 0 && text.bottom <= innerHeight),
      };
    });
    expect(now.layers).toBeLessThanOrEqual(3);
    expect(now.fits, now.id).toBe(true);
    seen.add(now.id);
    same = now.id === last ? same + 1 : 0;
    last = now.id;
    expect(same).toBeLessThan(15);
  }
  expect([...seen].filter((s) => s.includes('test sentence'))).toHaveLength(4);
  expect([...seen].some((s) => s.includes('The rest is at'))).toBe(true);
  expect([...seen].filter((s) => s.startsWith('/media/') && s.endsWith('.svg')).length).toBe(59);
});

test('a failed upload keeps everything and a retry sends only what is missing', async ({ page }) => {
  let attempts = 0;
  const bodies: string[] = [];
  await api(page, (r, path) => {
    if (path === '/public/config') return json(r, config);
    if (path === '/session/check') return json(r, { ok: true });
    if (path !== '/contributions') return refuse(r, 'not_found', 404);
    attempts += 1;
    bodies.push(`${r.request().headers()['idempotency-key']}|${r.request().postDataBuffer()!.toString('latin1')}`);
    return attempts === 2 ? r.abort() : json(r, { id: `con_${attempts}`, status: 'pending' }, 201);
  });
  await page.goto('/share');
  await page.setInputFiles('#photos', await Promise.all(['#111', '#222', '#333'].map(async (c, i) => ({ name: `${i}.jpg`, mimeType: 'image/jpeg', buffer: await jpeg(page, 800, 600, c) }))));
  await expect(page.locator('.pick.ready')).toHaveCount(3);
  await page.getByLabel('A memory').fill('Words once.');
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('1 of your photographs arrived');
  await expect(page.getByLabel('A memory')).toHaveValue('Words once.');
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Thank you. We have your 3 photographs and your memory.' })).toBeVisible();
  expect(attempts).toBe(4);
  expect(bodies.filter((b) => b.includes('Words once.'))).toHaveLength(1);
  await expect(page.getByText('once someone looking after the site has approved them')).toBeVisible();
  const id = (b: string) => b.split('|')[0];
  expect(id(bodies[1]!)).toBe(id(bodies[2]!));
});

test('with no backend at all, every page says so plainly', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('rm.eventCode', 'TEST-CODE'));
  await page.route('**/api/v1/**', (r) => r.abort());
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Share a photo or memory' })).toBeVisible();
  await page.goto('/memories');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await page.goto('/admin');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});

test('slideshow lets a guest react to the photo on screen and withdraw a private removal request', async ({ page }) => {
  const mine = { love: false, moved: false, removal_requested: false };
  const reactions = () => ({ love: Number(mine.love), moved: Number(mine.moved), mine: { ...mine } });
  await media(page);
  await api(page, (r, path, url) => {
    if (path === '/public/config') return json(r, config);
    if (path === '/session/check') return json(r, { ok: true });
    if (path === '/slideshow') return json(r, url.searchParams.has('since')
      ? changes(1) : snapshot([photo('current', { reactions: reactions() })]));
    if (path === '/reactions/asset/current/love' || path === '/reactions/asset/current/moved') {
      const kind = path.endsWith('love') ? 'love' : 'moved';
      mine[kind] = r.request().method() === 'PUT';
      return json(r, reactions());
    }
    if (path === '/removal-requests') {
      expect(r.request().postDataJSON()).toMatchObject({ target_type: 'asset', target_id: 'current' });
      mine.removal_requested = true;
      return json(r, { id: 'request-1' }, 202);
    }
    if (path === '/removal-requests/request-1' && r.request().method() === 'DELETE') {
      mine.removal_requested = false;
      return json(r, { status: 'withdrawn' });
    }
    return refuse(r, 'not_found', 404);
  });
  await page.goto('/slideshow');
  const love = page.getByRole('button', { name: /Love/ });
  const moved = page.getByRole('button', { name: /Moved/ });
  await expect(love).toBeVisible();
  await love.click();
  await expect(love).toHaveAttribute('aria-pressed', 'true');
  await moved.click();
  await expect(moved).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /Remove\?/ }).click();
  await expect(page.getByText('Removal requested privately.')).toBeVisible();
  await page.getByRole('button', { name: /Undo request/ }).click();
  await expect(page.getByText('Removal request withdrawn.')).toBeVisible();
  await page.reload();
  await expect(love).toHaveAttribute('aria-pressed', 'true');
  await love.click();
  await expect(love).toHaveAttribute('aria-pressed', 'false');
  expect(mine).toEqual({ love: false, moved: true, removal_requested: false });
});

test('music automatically fills a pasted link, blocks premature saving, supports editing, and falls back safely', async ({ page }) => {
  let submitted: any;
  let resolveLookup!: () => void;
  const gate = new Promise<void>((r) => { resolveLookup = r; });
  await page.route('https://www.youtube.com/oembed?**', (r) => r.abort());
  await api(page, async (r, path) => {
    if (path === '/public/config') return json(r, config);
    if (path === '/session/check') return json(r, { ok: true });
    if (path === '/analytics/visit') return json(r, { ok: true });
    if (path === '/songs/lookup') {
      if (r.request().postDataJSON().url.includes('H5m-0EmUmag')) { await gate; return json(r, {title:'A favorite song', artist:'A favorite artist'}); }
      return json(r, {});
    }
    if (path === '/songs' && r.request().method() === 'POST') {
      submitted = r.request().postDataJSON();
      return json(r, {id:'test-song', ...submitted, created_at:'2026-12-23T00:00:00Z'}, 201);
    }
    if (path === '/songs') return json(r, { groups: [] });
    return refuse(r, 'not_found', 404);
  });
  await page.goto('/music');
  await expect(page.getByRole('heading', {name:'Music for Mark'})).toBeVisible();
  await expect(page.getByLabel('Song title')).toHaveCount(0);
  await page.getByLabel('Paste a song link').fill('https://music.youtube.com/watch?v=H5m-0EmUmag&si=example');
  await expect(page.getByRole('button', { name: 'Finding song…' })).toBeDisabled();
  resolveLookup();
  await expect(page.locator('.song-preview')).toContainText('A favorite song');
  await expect(page.locator('.song-preview')).toContainText('A favorite artist');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByLabel('Song title')).toHaveValue('A favorite song');
  await page.getByLabel('Song title').fill('Corrected song name');
  await page.getByRole('button', { name: 'Add song', exact: true }).click();
  await expect(page.getByText('Corrected song name is on the list')).toBeVisible();
  expect(submitted.title).toBe('Corrected song name');
  expect(submitted.artist).toBe('A favorite artist');
  await expect(page.getByRole('link', { name: 'Listen on YouTube: Corrected song name' })).toHaveAttribute('href', /H5m-0EmUmag/);
  await page.getByLabel('Paste a song link').fill('https://youtu.be/aaaaaaaaaaa');
  await expect(page.getByText('We couldn’t find the song details.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add song', exact:true })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('music search lets guests pick across searches and retry only unsaved choices', async ({ page }) => {
  const first = { id:'1', title:'First song', artist:'First artist', link:'https://music.apple.com/us/song/1' };
  const second = { id:'2', title:'Second song', artist:'Second artist', link:'https://music.apple.com/us/song/2' };
  const posted: { id: string; key: string }[] = [];
  let fail = true;
  await api(page, (r, path, url) => {
    if (path === '/public/config') return json(r, config);
    if (path === '/session/check') return json(r, { ok: true });
    if (path === '/analytics/visit') return json(r, { ok: true });
    if (path === '/songs/search') return json(r, { tracks: url.searchParams.get('q') === 'first' ? [first] : [second] });
    if (path === '/songs' && r.request().method() === 'POST') {
      const body = r.request().postDataJSON(), key = r.request().headers()['idempotency-key'];
      posted.push({ id: body.title, key });
      if (body.title === second.title && fail) { fail = false; return refuse(r, 'server', 503); }
      return json(r, { id: body.title, ...body, created_at:'2026-12-23T00:00:00Z' }, 201);
    }
    if (path === '/songs') return json(r, { groups: [] });
    return refuse(r, 'not_found', 404);
  });
  await page.setViewportSize({ width:320, height:640 });
  await page.goto('/music');
  await page.getByLabel('Song or artist').fill('first');
  await page.getByRole('button', { name:'Search', exact:true }).click();
  await page.getByRole('button', { name:'First song First artist' }).click();
  await page.getByLabel('Song or artist').fill('second');
  await page.getByRole('button', { name:'Search', exact:true }).click();
  await page.getByRole('button', { name:'Second song Second artist' }).click();
  await expect(page.getByRole('heading', { name:'2 songs selected' })).toBeVisible();
  await page.getByRole('button', { name:'Add 2 songs' }).click();
  await expect(page.getByRole('heading', { name:'1 song selected' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('remaining selections');
  await page.getByRole('button', { name:'Add 1 song' }).click();
  await expect(page.getByRole('status').filter({ hasText:'1 song added. Thank you!' })).toBeVisible();
  expect(posted.map((x) => x.id)).toEqual(['First song','Second song','Second song']);
  expect(posted[1].key).toBe(posted[2].key);
  expect(posted[0].key).not.toBe(posted[1].key);
  await expect(page.getByRole('link', { name:'Listen on Apple Music: First song' })).toBeVisible();
  await expect(page.getByRole('link', { name:'Listen on Apple Music: Second song' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
