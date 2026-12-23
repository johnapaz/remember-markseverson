// Contact sheet of states the page tests don't reach. Run against `npm run preview`.
import { chromium } from '@playwright/test';
const out = process.argv[2] ?? 'screenshots/extra';
const b = await chromium.launch();
const open = async (w, h, mobile = false) => {
  const c = await b.newContext({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
  const p = await c.newPage();
  p.setDefaultTimeout(8000);
  return p;
};
const at = (p, path) => p.goto('http://localhost:4173' + path).then(() => p.waitForTimeout(700));
const hero = async (p) => {
  await at(p, '/admin');
  await p.getByRole('button', { name: 'Contributions' }).click();
  await p.getByRole('button', { name: 'Use on homepage' }).nth(3).click();
  await p.getByText('Now the homepage photograph').waitFor();
};
for (const [name, w, h, m] of [['phone', 390, 844, true], ['desktop', 1440, 900, false]]) {
  const p = await open(w, h, m);
  await hero(p);
  await at(p, '/');
  await p.screenshot({ path: `${out}/${name}-home-hero.png`, fullPage: true });
  await at(p, '/memories');
  await p.screenshot({ path: `${out}/${name}-memories-full.png`, fullPage: true });
}
const tv = await open(1920, 1080);
const want = new Set(['words', 'memory', 'portrait', 'caption', 'invite']);
await at(tv, '/slideshow?invite=9');
for (let i = 0; i < 60 && want.size; i++) {
  const kind = await tv.evaluate(() => {
    const s = [...document.querySelectorAll('.slide')].at(-1);
    if (!s) return null;
    if (s.matches('.slide-invite')) return 'invite';
    if (s.matches('.slide-memory')) return 'memory';
    if (s.matches('.with-words')) return 'words';
    const i = s.querySelector('.slide-frame img');
    if (i.naturalHeight > i.naturalWidth) return 'portrait';
    return s.querySelector('.slide-caption') ? 'caption' : null;
  });
  if (want.delete(kind)) {
    await tv.waitForTimeout(2300);
    await tv.screenshot({ path: `${out}/tv-${kind}.png` });
  }
  await tv.keyboard.press('ArrowRight');
  await tv.waitForTimeout(150);
}
await b.close();
