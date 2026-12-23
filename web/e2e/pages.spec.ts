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
