import test from 'node:test';
import assert from 'node:assert/strict';
import { memorialPage, memorialVideo } from '../src/memorial-pages.ts';

test('service page exists with an honest waiting state', async () => {
  const res = memorialPage('/service/');
  assert.ok(res);
  const html = await res.text();
  assert.match(html, /stream isn’t available yet/);
  assert.match(html, /3:00 PM/);
  assert.doesNotMatch(html, /<iframe/);
});
test('YouTube and public Facebook video links resolve to allowlisted embeds', async () => {
  assert.equal(memorialVideo('https://youtu.be/H5m-0EmUmag')?.embed, 'https://www.youtube-nocookie.com/embed/H5m-0EmUmag');
  const fb = 'https://www.facebook.com/mark/videos/1234567/';
  assert.ok(memorialVideo(fb)?.embed?.startsWith('https://www.facebook.com/plugins/video.php?'));
  assert.equal(memorialVideo('https://fb.watch/abc/')?.embed, null);
  assert.equal(memorialVideo('https://evil.example/x'), null);
  assert.equal(memorialVideo('javascript:alert(1)'), null);
  assert.equal(memorialVideo('https://www.youtube.com@evil.example/watch?v=H5m-0EmUmag'), null);
  const html = await memorialPage('/service', fb)!.text();
  assert.match(html, /<iframe title="Mark Severson memorial service"/);
  assert.match(html, /Watch on Facebook/);
});
test('attribution is public, includes source and supplied socials', async () => {
  const html = await memorialPage('/about')!.text();
  assert.match(html, /John Paz/);
  assert.match(html, /best friend since eighth grade/);
  assert.match(html, /github\.com\/johnapaz\/remember-markseverson/);
  assert.match(html, /instagram\.com\/og_l0k1/);
  assert.match(html, /tiktok\.com\/@og_l0ki/);
  assert.equal(memorialPage('/admin'), null);
});
