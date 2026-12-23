/** Metadata is optional. Never fetch a guest-supplied arbitrary URL. */
export type SongMetadata = { title?: string; artist?: string };
type MusicTarget = { provider: 'youtube' | 'spotify' | 'apple'; id: string; url: string; country?: string };

export function musicTarget(value: string): MusicTarget | null {
  let u: URL;
  try { u = new URL(value); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(host)) {
    const id = host === 'youtu.be' ? u.pathname.split('/')[1] : u.pathname === '/watch' ? u.searchParams.get('v') : /^\/(?:shorts|live|embed)\/([^/]+)/.exec(u.pathname)?.[1];
    if (id && /^[A-Za-z0-9_-]{11}$/.test(id)) return { provider: 'youtube', id, url: 'https://www.youtube.com/watch?v=' + id };
  }
  if (host === 'spotify.link' && /^\/[A-Za-z0-9_-]{4,100}\/?$/.test(u.pathname)) return { provider: 'spotify', id: '', url: 'https://spotify.link' + u.pathname };
  if (['open.spotify.com', 'spotify.com'].includes(host)) {
    const id = /^\/(?:intl-[a-z-]+\/)?(?:embed\/)?track\/([A-Za-z0-9]{22})\/?$/.exec(u.pathname)?.[1];
    if (id) return { provider: 'spotify', id, url: 'https://open.spotify.com/track/' + id };
  }
  if (['music.apple.com', 'itunes.apple.com', 'geo.music.apple.com'].includes(host)) {
    const id = u.searchParams.get('i') || /\/song\/[^/]+\/(\d+)\/?$/.exec(u.pathname)?.[1];
    const country = /^\/([a-z]{2})\//i.exec(u.pathname)?.[1] || 'us';
    if (id && /^\d{1,20}$/.test(id)) return { provider: 'apple', id, country, url: 'https://music.apple.com/' + country + '/song/' + id };
  }
  return null;
}

const str = (x: unknown): string | undefined => typeof x === 'string' && x.trim() ? x.trim().slice(0, 200) : undefined;
async function request(url: string): Promise<Response> {
  return fetch(url, { redirect: 'error', signal: AbortSignal.timeout(4500), headers: { Accept: 'application/json, text/html;q=0.9' } });
}
async function json(url: string): Promise<any> {
  try { const res = await request(url); return res.ok ? await res.json() : null; } catch { return null; }
}

export function youtubeMetadata(d: any): SongMetadata {
  const title = str(d?.title), uploader = str(d?.author_name);
  if (!title) return {};
  // A topic channel identifies the performing artist; an ordinary channel may not.
  if (uploader?.endsWith(' - Topic')) return { title, artist: uploader.slice(0, -8) };
  const common = /^(.{1,100}?)\s+[-–—]\s+(.+)$/.exec(title);
  if (common) return { title: common[2].replace(/\s*\((?:official (?:music )?video|official audio|lyrics?)\)$/i, '').trim(), artist: common[1] };
  return { title };
}

function decode(s: string): string {
  return s.replace(/&(?:amp|quot|apos|lt|gt|#39|#x27);/g, x => ({ '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&#39;': "'", '&#x27;': "'" }[x] || x));
}
export function spotifyEmbedMetadata(html: string): SongMetadata {
  const artistNames = (value: any): string | undefined => {
    if (typeof value === 'string') return str(value);
    const people = Array.isArray(value) ? value : value ? [value] : [];
    return str(people.map((a: any) => typeof a === 'string' ? a : a?.name || a?.profile?.name).filter(Boolean).join(', '));
  };
  let result: SongMetadata = {};
  const payload = /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (payload) {
    try {
      const entity = JSON.parse(payload)?.props?.pageProps?.state?.data?.entity;
      if (entity) {
        result = { title: str(entity.title || entity.name), artist: str(entity.subtitle) || artistNames(entity.artists || entity.artist) };
      }
    } catch { /* fall back to public page metadata */ }
  }
  // Read only a MusicRecording schema node; never mistake an album or playlist for the track.
  for (const script of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const item = JSON.parse(script[1]);
      const candidates = Array.isArray(item) ? item : item?.['@graph'] || [item];
      const track = candidates.find((x: any) => (Array.isArray(x?.['@type']) ? x['@type'] : [x?.['@type']]).includes('MusicRecording'));
      if (track) { result.title ||= str(track.name); result.artist ||= artistNames(track.byArtist); }
    } catch { /* optional metadata */ }
  }
  const meta = (property: string) => {
    for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
      if (new RegExp('(?:property|name)=["\']' + property + '["\']', 'i').test(tag)) {
        const value = /content=(["'])(.*?)\1/i.exec(tag)?.[2];
        if (value) return str(decode(value));
      }
    }
  };
  const title = meta('og:title');
  const description = meta('og:description') || meta('description');
  const artist = description?.match(/^Listen to .+? on Spotify\.\s*(.+?)\s*·\s*Song\b/i)?.[1]
    || description?.match(/^(.+?)\s*·\s*Song\s*·/i)?.[1];
  return { title: result.title || title, artist: result.artist || str(artist) };
}

async function spotifyPage(url: string): Promise<SongMetadata> {
  try {
    const res = await request(url);
    if (!res.ok || Number(res.headers.get('content-length')) > 2000000) return {};
    return spotifyEmbedMetadata((await res.text()).slice(0, 2000000));
  } catch { return {}; }
}
export async function lookupSong(value: string): Promise<SongMetadata> {
  const target = musicTarget(value);
  if (!target) return {};
  if (target.provider === 'youtube') return youtubeMetadata(await json('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(target.url)));
  if (target.provider === 'apple') {
    const data = await json('https://itunes.apple.com/lookup?id=' + target.id + '&country=' + target.country);
    const track = data?.results?.find((t: any) => String(t.trackId) === target.id);
    return { title: str(track?.trackName), artist: str(track?.artistName) };
  }
  // oEmbed returns a title but does not promise artist credit. Read the public
  // track's structured metadata and the official embed in parallel.
  const [oembed, embedded, track] = await Promise.all([
    json('https://open.spotify.com/oembed?url=' + encodeURIComponent(target.url)),
    target.id ? spotifyPage('https://open.spotify.com/embed/track/' + target.id) : Promise.resolve({} as SongMetadata),
    target.id ? spotifyPage('https://open.spotify.com/track/' + target.id) : Promise.resolve({} as SongMetadata),
  ]);
  return { title: str(oembed?.title) || embedded.title || track.title, artist: embedded.artist || track.artist };
}
