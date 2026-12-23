/** Search public catalog metadata, never download or proxy audio. */
export type TrackMatch = { id: string; title: string; artist: string; album?: string; link: string };

export function normalizeCatalog(input: unknown): TrackMatch[] {
  if (!input || typeof input !== 'object' || !Array.isArray((input as { results?: unknown }).results)) return [];
  const rows = (input as { results: unknown[] }).results;
  const tracks: TrackMatch[] = [];
  const seen = new Set<string>();
  const clean = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 200) : '';
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    if (r.kind !== 'song' || !Number.isSafeInteger(r.trackId) || Number(r.trackId) <= 0) continue;
    const id = String(r.trackId), title = clean(r.trackName), artist = clean(r.artistName), album = clean(r.collectionName);
    if (!title || !artist || seen.has(id)) continue;
    // This canonical link is constructed only from a validated numeric catalog ID.
    seen.add(id);
    tracks.push({ id, title, artist, album: album || undefined, link: 'https://music.apple.com/us/song/' + id });
    if (tracks.length === 12) break;
  }
  return tracks;
}

export async function searchCatalog(query: string): Promise<TrackMatch[]> {
  const url = new URL('https://itunes.apple.com/search');
  url.search = new URLSearchParams({ term: query, country: 'US', media: 'music', entity: 'song', limit: '20' }).toString();
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(6000), headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('Catalog unavailable');
  return normalizeCatalog(await response.json());
}
