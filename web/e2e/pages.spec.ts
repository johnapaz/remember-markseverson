import { expect, test } from '@playwright/test';

for (const path of ['/', '/memories', '/memories?photo=sample-3', '/share', '/music', '/slideshow', '/review', '/admin', '/nowhere']) {
  test(`${path} fits the screen without errors`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.goto(path);
    await expect(page.locator('h1').first()).toBeAttached();
    await page.waitForTimeout(500);
    const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: innerWidth }));
    expect(scroll).toBeLessThanOrEqual(width);
    expect(errors).toEqual([]);

    // Clipped text does not make a page scroll, so measure the headings themselves.
    const cut = await page.evaluate(() =>
      [...document.querySelectorAll('h1:not(.sr), h2, h3')].filter((h) => {
        const range = document.createRange();
        range.selectNodeContents(h);
        const box = range.getBoundingClientRect();
        return box.width > 0 && (box.right > innerWidth || box.left < 0);
      }).map((h) => h.textContent),
    );
    expect(cut).toEqual([]);

    // Everything that can be tapped is big enough to tap.
    const small = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('main button, main a.button, dialog button')]
        .filter((el) => el.offsetParent && el.getBoundingClientRect().height < 40)
        .map((el) => el.textContent),
    );
    expect(small).toEqual([]);
    const name = path.replace(/\W+/g, '-').replace(/^-|-$/g, '') || 'home';
    await page.screenshot({ path: `screenshots/${info.project.name}/${name}.png` });
  });
}


test('memorial name stays inside the hero when the in-app browser enlarges text', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero-name')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const geometry = await page.locator('.hero-name').evaluate((heading) => {
    const h = heading as HTMLElement;
    h.style.fontSize = `${parseFloat(getComputedStyle(h).fontSize) * 1.25}px`;
    const hero = h.closest('.hero')!.getBoundingClientRect();
    const nav = h.closest('.hero')!.querySelector('.top-over')!.getBoundingClientRect();
    const names = [...h.querySelectorAll('span')].map((span) => {
      const range = document.createRange();
      range.selectNodeContents(span);
      const rect = range.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, lines: range.getClientRects().length };
    });
    return { hero: { left: hero.left, right: hero.right, bottom: hero.bottom }, navBottom: nav.bottom, names, width: innerWidth };
  });
  for (const name of geometry.names) {
    expect(name.left).toBeGreaterThanOrEqual(geometry.hero.left - 1);
    expect(name.right).toBeLessThanOrEqual(geometry.hero.right + 1);
    expect(name.top).toBeGreaterThanOrEqual(geometry.navBottom - 1);
    expect(name.bottom).toBeLessThanOrEqual(geometry.hero.bottom + 1);
    if (geometry.width <= 480) expect(name.lines).toBe(1);
  }
});
