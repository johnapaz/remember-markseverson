import { musicService } from './links.ts';

type Metadata = { title?: string; artist?: string };
const word = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : undefined;

/** First-party oEmbed fallback for guests' browsers; never forwards site credentials. */
export async function browserSongMetadata(link: string): Promise<Metadata> {
  const service = musicService(link);
  if (!service) return {};
  const u = new URL(service.url);
  if (u.username || u.password || u.port) return {};
  let endpoint: string;
  if (service.service === 'YouTube') {
    const id = u.hostname === 'youtu.be' ? u.pathname.split('/')[1] : u.pathname === '/watch' ? u.searchParams.get('v') : /^\/(?:shorts|live|embed)\/([^/]+)/.exec(u.pathname)?.[1];
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return {};
    endpoint = 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id);
  } else if (service.service === 'Spotify') {
    const id = /^\/(?:intl-[a-z-]+\/)?(?:embed\/)?track\/([A-Za-z0-9]{22})\/?$/.exec(u.pathname)?.[1];
    const canonical = u.hostname === 'spotify.link' && /^\/[A-Za-z0-9_-]{4,100}\/?$/.test(u.pathname) ? 'https://spotify.link' + u.pathname : id ? 'https://open.spotify.com/track/' + id : null;
    if (!canonical) return {};
    endpoint = 'https://open.spotify.com/oembed?url=' + encodeURIComponent(canonical);
  } else {
    return {};
  }
  try {
    const response = await fetch(endpoint, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(4000) });
    if (!response.ok) return {};
    const result = await response.json();
    const title = word(result.title), uploader = word(result.author_name);
    if (!title) return {};
    if (service.service === 'Spotify') return { title, artist: word(result.author_name) };
    if (uploader?.endsWith(' - Topic')) return { title, artist: uploader.slice(0, -8) };
    const common = /^(.{1,100}?)\s+[-–—]\s+(.+)$/.exec(title);
    if (common) return { title: common[2].replace(/\s*\((?:official (?:music )?video|official audio|lyrics?)\)$/i, '').trim(), artist: common[1] };
    return { title };
  } catch { return {}; }
}
