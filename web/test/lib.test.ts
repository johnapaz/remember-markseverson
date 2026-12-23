import assert from 'node:assert/strict';
import { test } from 'node:test';
import { musicService, safeUrl } from '../src/lib/links.ts';
import { paginate, photoSeconds, readingSeconds } from '../src/lib/timing.ts';

test('photograph times follow the brief', () => {
  assert.equal(photoSeconds({ favorite: false }, false), 6);
  assert.equal(photoSeconds({ favorite: true }, false), 9);
  assert.equal(photoSeconds({ favorite: true }, true), 12);
});

test('longer writing stays up longer', () => {
  assert.equal(readingSeconds('Hi'), 8);
  assert.ok(readingSeconds('word '.repeat(50)) >= 25);
  assert.equal(readingSeconds('Hi', 12), 12);
});

test('pagination keeps every word, in order, within the limit', () => {
  const samples = [
    'One. Two! Three? ' + 'A sentence of ordinary length goes here. '.repeat(30),
    'x'.repeat(1000),
    'no punctuation at all '.repeat(60),
    'First paragraph.\n\nSecond paragraph, "quoted." Then more…\n\n' + 'Long one. '.repeat(80),
    '...',
    'Short line\n'.repeat(40),
    '😀'.repeat(400),
    'He was 6.5 feet tall. Visit example.com/a.b for more.',
  ];
  for (const text of samples) {
    const parts = paginate(text);
    for (const p of parts) assert.ok(p.length <= 300 && p.length > 0, `length ${p.length}`);
    assert.equal(parts.join('').replace(/\s/g, ''), text.replace(/\s/g, ''));
  }
  assert.ok(paginate('Hi\n'.repeat(60)).every((p) => p.split('\n').length <= 10), 'many short lines still fit');
  assert.deepEqual(paginate('Short.'), ['Short.']);
  assert.deepEqual(paginate('One.\n\nTwo.'), ['One.\n\nTwo.']);
  assert.equal(paginate('It cost 3.50 then.')[0], 'It cost 3.50 then.');
});

test('only real music links are accepted', () => {
  assert.equal(musicService('https://open.spotify.com/track/abc')?.service, 'Spotify');
  assert.equal(musicService('youtu.be/abc')?.url, 'https://youtu.be/abc');
  assert.equal(musicService('https://music.apple.com/us/album/1')?.service, 'Apple Music');
  for (const bad of ['javascript:alert(1)', 'https://spotify.com.evil.net/x', 'https://example.com', 'https://evilyoutube.com/x', ''])
    assert.equal(musicService(bad), null, bad);
});

test('livestream links must be web addresses', () => {
  assert.equal(safeUrl('youtube.com/live/x'), 'https://youtube.com/live/x');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'hello', '']) assert.equal(safeUrl(bad), null, bad);
});
