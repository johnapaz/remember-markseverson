import { test } from 'node:test';
import assert from 'node:assert/strict';
import { musicTarget, youtubeMetadata, spotifyEmbedMetadata } from '../src/music.ts';

test('music link normalization accepts YouTube Music, YouTube and Spotify', () => {
  const yt = 'https://www.youtube.com/watch?v=H5m-0EmUmag';
  assert.equal(musicTarget('https://music.youtube.com/watch?v=H5m-0EmUmag&si=x')?.url, yt);
  assert.equal(musicTarget('https://youtu.be/H5m-0EmUmag?t=2')?.url, yt);
  assert.equal(musicTarget('https://open.spotify.com/track/4u7EnebtmKWzUH433cf5Qv?si=x')?.url, 'https://open.spotify.com/track/4u7EnebtmKWzUH433cf5Qv');
  assert.equal(musicTarget('https://spotify.link/abcdefgh')?.provider, 'spotify');
  assert.equal(musicTarget('https://example.com/track/4u7EnebtmKWzUH433cf5Qv'), null);
  assert.equal(musicTarget('https://www.youtube.com@evil.example/watch?v=H5m-0EmUmag'), null);
  assert.equal(musicTarget('https://youtube.com:8443/watch?v=H5m-0EmUmag'), null);
});

test('YouTube metadata preserves title and identifies Topic channel artists', () => {
  assert.deepEqual(youtubeMetadata({ title: 'My Dawg', author_name: 'Lil Baby - Topic' }), { title: 'My Dawg', artist: 'Lil Baby' });
  assert.deepEqual(youtubeMetadata({ title: 'Artist - Song (Official Video)', author_name: 'Label' }), { title: 'Song', artist: 'Artist' });
  assert.deepEqual(youtubeMetadata({ title: 'Track name', author_name: 'Some channel' }), { title: 'Track name' });
});

test('Spotify metadata reads the public embed and does not invent an artist', () => {
  const entity = { title: 'Test song', subtitle: 'Test artist' };
  const html = '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({ props:{pageProps:{state:{data:{entity}}}}}) + '</script>';
  assert.deepEqual(spotifyEmbedMetadata(html), { title: 'Test song', artist: 'Test artist' });
  assert.deepEqual(spotifyEmbedMetadata('<meta property="og:title" content="A &amp; B"><meta property="og:description" content="Artist · Song · 2020">'), { title: 'A & B', artist: 'Artist' });
});

test('reads artist from track structured data even when the embed gives only a title', () => {
  const entity = { title: 'Example' };
  const ld = { '@type': 'MusicRecording', name:'Example', byArtist: [{name:'Artist One'}, {name:'Artist Two'}] };
  const html = '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({props:{pageProps:{state:{data:{entity}}}}}) + '</script>'
    + '<script type="application/ld+json">' + JSON.stringify(ld) + '</script>';
  assert.deepEqual(spotifyEmbedMetadata(html), {title:'Example',artist:'Artist One, Artist Two'});
  assert.deepEqual(spotifyEmbedMetadata('<meta property="og:title" content="Example"><meta name="description" content="Listen to Example on Spotify. Example Artist · Song · 2026">'), {title:'Example',artist:'Example Artist'});
});
