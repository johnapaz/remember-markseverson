import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCatalog, searchCatalog } from '../src/song-search.ts';

test('catalog keeps only valid, unique tracks with safe playable links', () => {
  const track = { kind: 'song', trackId: 123, trackName: 'Song', artistName: 'Artist', collectionName: 'Album' };
  assert.deepEqual(normalizeCatalog({ results: [track, track, {...track, trackId: 'bad'}, {...track, trackId: 124, artistName: ''}, {...track, trackId: 125, kind: 'music-video'}] }), [{ id: '123', title: 'Song', artist: 'Artist', album: 'Album', link: 'https://music.apple.com/us/song/123' }]);
  assert.deepEqual(normalizeCatalog(null), []);
});
test('catalog encodes query and avoids user-controlled upstream URLs', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    assert.equal(url.origin, 'https://itunes.apple.com');
    assert.equal(url.pathname, '/search');
    assert.equal(url.searchParams.get('term'), 'AC/DC & friends');
    assert.equal(url.searchParams.get('entity'), 'song');
    return Response.json({ results: [] });
  });
  assert.deepEqual(await searchCatalog('AC/DC & friends'), []);
});
