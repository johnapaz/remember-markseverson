import { content } from '../content.ts';
import { browserSongMetadata } from '../lib/song-lookup.ts';
import { store, visitorId } from '../lib/id.ts';
import {
  DataError, type AdminItem, type Analytics, type DataAdapter, type Decision, type ErrorCode, type Feed, type Memory, type Photo,
  type RemovalRequest, type Settings, type Song, type TrackMatch,
} from './types.ts';

/** Talks to the Worker, as specified in docs/api-contract.md (v1). Nothing outside this file knows its shapes. */

interface ApiImage { display_url: string; thumb_url: string; width: number | null; height: number | null; alt: string | null }
interface ApiReactions { love: number; moved: number; mine?: { love: boolean; moved: boolean; removal_requested: boolean } }
interface ApiSlide {
  id: string; kind: string; target_type: 'asset' | 'contribution'; image: ApiImage | null; caption: string | null;
  memory_text: string | null; contributor_name: string | null; favorite: boolean; live: boolean; reactions: ApiReactions; created_at: string;
}
interface ApiSong { id: string; title: string | null; artist: string | null; url: string | null; contributor_name: string | null; story: string | null; created_at: string; hidden?: boolean }
interface ApiAsset { id: string; caption: string | null; review_state: string; favorite: boolean; visibility: string; image: ApiImage | null; created_at: string; media_type: string }
interface ApiContribution { id: string; status: 'live' | 'pending' | 'hidden'; display_name: string | null; memory_text: string | null; caption?: string | null; image: ApiImage | null; created_at: string }
interface ApiRemoval { id: string; target_type: 'asset' | 'contribution'; target_id: string; reason: string | null; created_at: string }
interface ApiConfig {
  site_mode: 'holding' | 'open' | 'closed'; contributions_open: boolean; songs_open: boolean;
  /** Requested additions. See docs/frontend/README.md. */
  livestream_url?: string | null;
  hero?: { asset_id: string; image: ApiImage; focus_x: number; focus_y: number } | null;
}
interface Paged<T> { items: T[]; next_cursor: string | null }

const CODES: Record<string, ErrorCode> = {
  unauthorized: 'unauthorized', forbidden: 'unauthorized', not_found: 'not_found', site_not_open: 'not_open',
  contributions_closed: 'paused', payload_too_large: 'too_large', unsupported_media_type: 'unreadable', rate_limited: 'rate_limited',
  conflict: 'conflict',
};
const CODE_KEY = 'rm.eventCode';
const SNAPSHOT_AGE = 6 * 3600_000; // Picture links last 12 hours; renew them well before that.
const ADMIN_LIST_AGE = 60_000;

const word = (v: string | null | undefined) => v ?? undefined;

export function createApiAdapter(base: string): DataAdapter {
  const photos = new Map<string, Photo>();
  const targets = new Map<string, 'asset' | 'contribution'>();

  function fail(status: number, body: unknown): DataError {
    const code = (body as { error?: { code?: string } } | null)?.error?.code;
    return new DataError((code && CODES[code]) || (status === 401 ? 'unauthorized' : status === 404 ? 'not_found' : 'server'));
  }

  function headers(extra: Record<string, string> = {}): Record<string, string> {
    const code = store.get(CODE_KEY);
    return { 'X-Visitor-Id': visitorId(), ...(code ? { 'X-Event-Code': code } : {}), ...extra };
  }

  async function call<T>(method: string, path: string, body?: unknown, extra: Record<string, string> = {}, timeout = 15000): Promise<T> {
    let response: Response;
    try {
      response = await fetch(base + path, {
        method,
        credentials: 'same-origin',
        redirect: 'manual', // An expired admin sign-in redirects to another site; that must read as signed out.
        headers: headers({ ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...extra }),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new DataError('offline');
    }
    if (response.type === 'opaqueredirect') throw new DataError('unauthorized');
    const isJson = response.headers.get('Content-Type')?.includes('json');
    const data: unknown = isJson ? await response.json().catch(() => null) : null;
    if (!response.ok) throw fail(response.status, data);
    if (!data) throw new DataError('server', 'The API did not answer with JSON');
    return data as T;
  }

  const once = (key: string) => ({ 'Idempotency-Key': key });
  const enc = encodeURIComponent;

  function toPhoto(s: ApiSlide): Photo {
    const old = photos.get(s.id);
    const { mine } = s.reactions;
    const photo: Photo = {
      id: s.id, url: s.image!.display_url, thumbUrl: s.image!.thumb_url,
      width: s.image!.width || 4, height: s.image!.height || 3,
      by: word(s.contributor_name), caption: word(s.caption), story: word(s.memory_text),
      favorite: s.favorite, live: s.live, createdAt: s.created_at, love: s.reactions.love, moved: s.reactions.moved,
      mine: mine ? { love: mine.love, moved: mine.moved, removal: mine.removal_requested } : (old?.mine ?? { love: false, moved: false, removal: false }),
    };
    photos.set(s.id, photo);
    targets.set(s.id, s.target_type);
    return photo;
  }
  const toMemory = (s: ApiSlide): Memory => ({ id: s.id, text: s.memory_text ?? '', by: word(s.contributor_name), live: s.live, createdAt: s.created_at });
  const toSong = (s: ApiSong): Song => ({
    id: s.id, title: word(s.title), artist: word(s.artist), link: word(s.url), by: word(s.contributor_name), story: word(s.story), createdAt: s.created_at,
  });
  const fromImage = (id: string, i: ApiImage, rest: Partial<Photo>): Photo => ({
    id, url: i.display_url, thumbUrl: i.thumb_url, width: i.width || 4, height: i.height || 3,
    favorite: false, createdAt: '', love: 0, moved: 0, mine: { love: false, moved: false, removal: false }, ...rest,
  });

  const gallery = (filter: string, cursor?: string) =>
    call<Paged<ApiSlide>>('GET', `/gallery?filter=${filter}&limit=60${cursor ? `&cursor=${enc(cursor)}` : ''}`);

  /** The gallery mixes photographs and writing. This reads on until it has something of the wanted sort. */
  async function sift<T>(filter: string, keep: (s: ApiSlide) => T | null, cursor?: string) {
    for (;;) {
      const page = await gallery(filter, cursor);
      const items = page.items.map(keep).filter((x): x is T & {} => x !== null);
      if (items.length || !page.next_cursor) return { items, nextCursor: page.next_cursor };
      cursor = page.next_cursor;
    }
  }
  const onlyPhotos = (s: ApiSlide) => (s.image ? toPhoto(s) : null);
  const onlyWords = (s: ApiSlide) => (!s.image && s.memory_text ? toMemory(s) : null);

  async function settings(): Promise<Settings> {
    const c = await call<ApiConfig>('GET', '/public/config');
    let { hero } = c;
    if (hero === undefined && c.site_mode !== 'holding' && store.get(CODE_KEY)) {
      // Until an organizer can choose, open with the first wide favorite.
      const wide = await gallery('favorites').then((g) => g.items.find((s) => s.image && (s.image.width ?? 0) > (s.image.height ?? 0)), () => undefined);
      if (wide) hero = { asset_id: wide.id, image: wide.image!, focus_x: 0.5, focus_y: 0.35 };
    }
    return {
      livestreamUrl: c.livestream_url ?? content.livestreamUrl,
      hero: hero
        ? { photoId: hero.asset_id, url: hero.image.display_url, width: hero.image.width ?? 4, height: hero.image.height ?? 3, focusX: hero.focus_x, focusY: hero.focus_y }
        : null,
      submissionsPaused: !c.contributions_open, songsPaused: !c.songs_open, approveFirst: false,
      canSet: { livestream: c.livestream_url !== undefined, hero: c.hero !== undefined },
    };
  }

  // --- slideshow -------------------------------------------------------
  const gone = new Set<string>();
  const counts = new Map<string, { love: number; moved: number }>();
  let snapshotAt = 0;

  function tally(slides: ApiSlide[], announce: boolean): Feed['reactions'] {
    const events: Feed['reactions'] = [];
    for (const s of slides) {
      const before = counts.get(s.id);
      counts.set(s.id, { love: s.reactions.love, moved: s.reactions.moved });
      if (!announce || !before) continue;
      if (s.reactions.love > before.love) events.push({ photoId: s.id, type: 'love' });
      if (s.reactions.moved > before.moved) events.push({ photoId: s.id, type: 'moved' });
    }
    return events;
  }
  const toFeed = (slides: ApiSlide[], cursor: string, reactions: Feed['reactions']): Feed => ({
    cursor, photos: slides.filter((s) => s.image).map(toPhoto), memories: slides.filter((s) => !s.image && s.memory_text).map(toMemory),
    hiddenIds: [...gone], reactions,
  });

  async function snapshot(): Promise<Feed> {
    type Snapshot = { slides: ApiSlide[]; next_cursor: string | null; changes_cursor: string };
    const first = await call<Snapshot>('GET', '/slideshow');
    const slides = [...first.slides];
    for (let next = first.next_cursor; next; ) {
      await new Promise((r) => setTimeout(r, 2100)); // The limit is one request every two seconds.
      const page = await call<Snapshot>('GET', `/slideshow?cursor=${enc(next)}`);
      slides.push(...page.slides);
      next = page.next_cursor;
    }
    // Anything known before and missing now was taken down while this screen was away.
    const present = new Set(slides.map((s) => s.id));
    for (const id of counts.keys()) if (!present.has(id)) gone.add(id);
    for (const id of present) gone.delete(id);
    tally(slides, false);
    snapshotAt = Date.now();
    // The first page's cursor: changes made while reading the rest are then picked up by the next poll.
    return toFeed(slides, first.changes_cursor, []);
  }

  // --- reviewing -------------------------------------------------------
  const decisions = new Map<string, string>();
  const TOKEN = 'rm.reviewToken';
  const token = {
    get: () => { try { return sessionStorage.getItem(TOKEN); } catch { return null; } },
    set: (v: string) => { try { sessionStorage.setItem(TOKEN, v); } catch { /* lasts until the page closes */ } },
  };
  let bearer = token.get();
  const review = <T>(method: string, path: string, body?: unknown, extra = {}) =>
    call<T>(method, `/review${path}`, body, { ...extra, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) });

  // --- admin -----------------------------------------------------------
  let library: { at: number; items: ApiAsset[] } | null = null;
  const contributions = new Map<string, ApiContribution>();

  async function every<T>(path: string): Promise<T[]> {
    const all: T[] = [];
    for (let cursor: string | null = ''; cursor !== null; ) {
      const page: Paged<T> = await call('GET', `${path}${path.includes('?') ? '&' : '?'}limit=200${cursor ? `&cursor=${enc(cursor)}` : ''}`);
      all.push(...page.items);
      cursor = page.next_cursor;
    }
    return all;
  }
  const assetItem = (a: ApiAsset): AdminItem => ({
    kind: 'photo', id: a.id, createdAt: a.created_at, hidden: a.visibility === 'hidden',
    pending: a.review_state === 'unreviewed' || a.review_state === 'unsure', setAside: a.review_state === 'set_aside', canFavorite: true,
    photo: a.image ? fromImage(a.id, a.image, { caption: word(a.caption), favorite: a.favorite, createdAt: a.created_at }) : undefined,
  });
  const contributionItem = (c: ApiContribution): AdminItem => ({
    kind: c.image ? 'photo' : 'memory', id: c.id, createdAt: c.created_at, contributed: true, hidden: c.status === 'hidden', pending: c.status === 'pending',
    photo: c.image ? fromImage(c.id, c.image, { by: word(c.display_name), caption: word(c.caption), story: word(c.memory_text), createdAt: c.created_at }) : undefined,
    memory: c.image ? undefined : { id: c.id, text: c.memory_text ?? 'A photograph this browser can’t show yet', by: word(c.display_name), createdAt: c.created_at },
  });

  function submit(form: FormData, key: string, onProgress: (f: number) => void): Promise<ApiContribution> {
    // fetch cannot report upload progress, XMLHttpRequest can.
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${base}/contributions`);
      for (const [k, v] of Object.entries(headers(once(key)))) xhr.setRequestHeader(k, v);
      xhr.responseType = 'json';
      xhr.timeout = 180000;
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 && xhr.response?.id ? resolve(xhr.response) : reject(fail(xhr.status, xhr.response)));
      xhr.onerror = xhr.ontimeout = () => reject(new DataError('offline'));
      xhr.send(form);
    });
  }

  const requestRemoval = (photoId: string, reason?: string) =>
    call<{ id: string }>('POST', '/removal-requests', { target_type: targets.get(photoId) ?? 'asset', target_id: photoId, reason });

  const adapter: DataAdapter = {
    local: false,
    tracksScreen: false,

    async access() {
      try {
        const c = await call<ApiConfig>('GET', '/public/config');
        if (c.site_mode === 'holding') return 'holding';
        if (!store.get(CODE_KEY)) return 'code';
        await call('POST', '/session/check', {});
        return 'ok';
      } catch (e) {
        if (e instanceof DataError && e.code === 'unauthorized') return 'code';
        throw e;
      }
    },
    async enter(code) {
      const before = store.get(CODE_KEY);
      store.set(CODE_KEY, code.trim());
      try {
        await call('POST', '/session/check', {});
        return true;
      } catch (e) {
        if (before) store.set(CODE_KEY, before);
        else store.remove(CODE_KEY);
        if (e instanceof DataError && e.code === 'unauthorized') return false;
        throw e;
      }
    },

    settings,
    recordVisit: async (page) => { await call('POST', '/analytics/visit', { page }); },
    analytics: () => call<Analytics>('GET', '/admin/analytics'),
    photos: (cursor) => sift('all', onlyPhotos, cursor),
    async recentPhotos() {
      const shared = await sift('recent', onlyPhotos);
      if (shared.items.length) return shared.items;
      const favorites = await sift('favorites', onlyPhotos);
      return favorites.items.length ? favorites.items : (await sift('all', onlyPhotos)).items;
    },
    async photo(id) {
      const known = photos.get(id);
      if (known) return known;
      for (let cursor: string | null | undefined; cursor !== null; ) {
        const page = await sift('all', onlyPhotos, cursor);
        const found = page.items.find((p) => p.id === id);
        if (found) return found;
        cursor = page.nextCursor;
      }
      throw new DataError('not_found');
    },
    memories: (cursor) => sift('recent', onlyWords, cursor),
    async songs() {
      const { groups } = await call<{ groups: { suggestions: ApiSong[] }[] }>('GET', '/songs');
      return { items: groups.flatMap((g) => g.suggestions).map(toSong).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), nextCursor: null };
    },

    async react(photoId, type, on) {
      const r = await call<ApiReactions>(on ? 'PUT' : 'DELETE', `/reactions/${targets.get(photoId) ?? 'asset'}/${enc(photoId)}/${type}`);
      const photo = photos.get(photoId)!;
      const next = { ...photo, love: r.love, moved: r.moved, mine: { love: !!r.mine?.love, moved: !!r.mine?.moved, removal: !!r.mine?.removal_requested } };
      photos.set(photoId, next);
      return next;
    },
    requestRemoval: async (photoId, reason) => void (await requestRemoval(photoId, reason)),
    async cancelRemoval(photoId) {
      // Asking again returns the request that is already open, which gives us its id.
      const { id } = await requestRemoval(photoId);
      await call('DELETE', `/removal-requests/${enc(id)}`);
    },

    async uploadPhoto(photo, onProgress) {
      const form = new FormData();
      if (photo.by) form.set('display_name', photo.by);
      if (photo.story) form.set('memory_text', photo.story);
      form.set('file', photo.full, 'photo.jpg');
      return { live: (await submit(form, photo.clientId, onProgress)).status === 'live' };
    },
    async addMemory({ clientId, text, by }) {
      const form = new FormData();
      form.set('memory_text', text);
      if (by) form.set('display_name', by);
      return { live: (await submit(form, clientId, () => {})).status === 'live' };
    },
    async searchSongs(query) {
      const { tracks } = await call<{ tracks: TrackMatch[] }>('GET', '/songs/search?q=' + enc(query), undefined, {}, 9500);
      return tracks;
    },
    async lookupSong(url) {
      const [server, browser] = await Promise.all([
        call<{ title?: string; artist?: string }>('POST', '/songs/lookup', { url }, {}, 6500).catch(() => ({} as { title?: string; artist?: string })),
        browserSongMetadata(url),
      ]);
      return { title: server.title || browser.title, artist: server.artist || browser.artist };
    },
    addSong: async ({ clientId, title, artist, link, by, story }) =>
      toSong(await call<ApiSong>('POST', '/songs', { title, artist, url: link, contributor_name: by, story }, once(clientId))),

    async feed(cursor) {
      if (!cursor || Date.now() - snapshotAt > SNAPSHOT_AGE) return snapshot();
      const c = await call<{ upserts: ApiSlide[]; removed: string[]; changes_cursor: string; reset: boolean }>('GET', `/slideshow?since=${enc(cursor)}`, undefined, {}, 10000);
      if (c.reset) {
        await new Promise((r) => setTimeout(r, 2100));
        return snapshot();
      }
      for (const id of c.removed) gone.add(id);
      for (const s of c.upserts) gone.delete(s.id);
      return toFeed(c.upserts, c.changes_cursor, tally(c.upserts, true));
    },
    reportShowing: async () => {},

    async reviewSession(invite) {
      if (invite) {
        bearer = invite;
        token.set(invite);
      }
      if (!bearer) return null;
      try {
        await review('GET', '/me');
        return {};
      } catch (e) {
        if (e instanceof DataError && e.code === 'unauthorized') return null;
        throw e;
      }
    },
    async reviewQueue() {
      const [next, me] = await Promise.all([
        review<{ items: { asset_id: string; image: ApiImage | null; caption: string | null }[]; remaining: number }>('POST', '/next', { count: 12 }),
        review<{ stats: { decided: number } }>('GET', '/me'),
      ]);
      const items = next.items.filter((i) => i.image).map((i) => fromImage(i.asset_id, i.image!, { caption: word(i.caption) }));
      return { items, remaining: Math.max(items.length, next.remaining), decided: me.stats.decided };
    },
    async decide(photoId, decision) {
      const made = decisions.get(photoId);
      if (!decision) {
        if (made) await review('POST', `/decisions/${enc(made)}/undo`, {});
        decisions.delete(photoId);
        return;
      }
      const names: Record<Decision, string> = { approve: 'approve', aside: 'set_aside', favorite: 'favorite', unsure: 'unsure' };
      try {
        decisions.set(photoId, (await review<{ id: string }>('POST', '/decisions', { asset_id: photoId, decision: names[decision] })).id);
      } catch (e) {
        // Someone else settled this one, or it was taken down. Either way there is nothing left to save.
        if (!(e instanceof DataError) || (e.code !== 'conflict' && e.code !== 'not_found')) throw e;
      }
    },

    async adminSession() {
      try {
        await call('GET', '/admin/me');
        return true;
      } catch (e) {
        if (e instanceof DataError && e.code === 'unauthorized') return false;
        throw e;
      }
    },
    async adminSettings() {
      const [shown, s] = await Promise.all([settings(), call<{ contributions_open: boolean; songs_open: boolean; auto_publish: boolean; event_mode: string }>('GET', '/admin/settings')]);
      return { ...shown, submissionsPaused: !s.contributions_open, songsPaused: !s.songs_open, approveFirst: !s.auto_publish || s.event_mode !== 'live' };
    },
    async adminItems() {
      const [shared, songs] = await Promise.all([
        every<ApiContribution>('/admin/contributions'), call<{ groups: { suggestions: ApiSong[] }[] }>('GET', '/admin/songs'),
      ]);
      // The imported library is large and changes slowly, so it is read again only now and then.
      if (!library || Date.now() - library.at > ADMIN_LIST_AGE) library = { at: Date.now(), items: await every<ApiAsset>('/admin/media?origin=import') };
      contributions.clear();
      for (const c of shared) contributions.set(c.id, c);
      return [
        ...shared.map(contributionItem),
        ...library.items.filter((a) => a.media_type === 'image').map(assetItem),
        ...songs.groups.flatMap((g) => g.suggestions).map((s): AdminItem => ({ kind: 'song', id: s.id, hidden: !!s.hidden, createdAt: s.created_at, song: toSong(s) })),
      ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async removalRequests() {
      const open = await every<ApiRemoval>('/admin/removal-requests?status=open');
      const grouped = new Map<string, RemovalRequest>();
      for (const r of open) {
        const known = grouped.get(r.target_id);
        if (known) {
          known.requestIds.push(r.id);
          if (r.reason) known.reasons.push(r.reason);
          continue;
        }
        const item = contributions.has(r.target_id)
          ? contributionItem(contributions.get(r.target_id)!)
          : r.target_type === 'asset'
            ? assetItem(library?.items.find((a) => a.id === r.target_id) ?? (await call<ApiAsset>('GET', `/admin/media/${enc(r.target_id)}`)))
            : { kind: 'memory' as const, id: r.target_id, hidden: false, createdAt: r.created_at };
        grouped.set(r.target_id, { item, requestIds: [r.id], reasons: r.reason ? [r.reason] : [], latestAt: r.created_at });
      }
      return [...grouped.values()];
    },
    async resolveRemoval(request, takeDown) {
      for (const [i, id] of request.requestIds.entries())
        await call('PATCH', `/admin/removal-requests/${enc(id)}`, { status: takeDown ? 'actioned' : 'dismissed', hide_target: takeDown && i === 0 });
      library = null;
    },
    nowShowing: async () => null,
    async setHidden(item, hidden) {
      if (item.kind === 'song') await call('PATCH', `/admin/songs/${enc(item.id)}`, { hidden });
      else if (item.contributed) await call('PATCH', `/admin/contributions/${enc(item.id)}`, { status: hidden ? 'hidden' : 'live' });
      else {
        await call('POST', `/admin/media/${enc(item.id)}/${hidden ? 'hide' : 'unhide'}`, {});
        library = null;
      }
    },
    async publish(item) {
      if (item.contributed) await call('PATCH', `/admin/contributions/${enc(item.id)}`, { status: 'live', relive: true });
      else {
        await call('PATCH', `/admin/media/${enc(item.id)}`, { review_state: 'approved' });
        library = null;
      }
    },
    async setFavorite(photoId, favorite) {
      await call('PATCH', `/admin/media/${enc(photoId)}`, { favorite });
      library = null;
    },
    async updateSettings(patch) {
      const body: Record<string, unknown> = {};
      if (patch.submissionsPaused !== undefined) body.contributions_open = !patch.submissionsPaused;
      if (patch.songsPaused !== undefined) body.songs_open = !patch.songsPaused;
      if (patch.approveFirst !== undefined) {
        body.auto_publish = !patch.approveFirst;
        if (!patch.approveFirst) body.event_mode = 'live';
      }
      if (patch.livestreamUrl !== undefined) body.livestream_url = patch.livestreamUrl;
      if (patch.hero !== undefined) {
        body.homepage_asset_id = patch.hero?.photoId ?? null;
        if (patch.hero) Object.assign(body, { homepage_focus_x: patch.hero.focusX, homepage_focus_y: patch.hero.focusY });
      }
      await call('PATCH', '/admin/settings', body);
    },
    async stopEverything() {
      await call('POST', '/admin/emergency-stop', { hide_live: true });
    },
  };
  return adapter;
}
