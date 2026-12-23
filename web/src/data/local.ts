import { newId } from '../lib/id.ts';
import { samplePhotos, sampleMemories } from './samples.ts';
import {
  DataError, type AdminItem, type DataAdapter, type Decision, type Memory, type NowShowing, type Page, type Photo,
  type ReactionType, type Song,
} from './types.ts';

/**
 * Keeps everything in this browser, with no server. It serves two purposes: building the interface
 * before the backend exists, and running the slideshow from a single laptop if the network fails.
 * Tabs of the same browser stay in step, so /admin in one tab controls /slideshow in another.
 */

type Rev = { rev: number; hidden?: boolean; pending?: boolean; sample?: boolean };
type StoredPhoto = Photo & Rev & { clientId?: string; blob?: boolean };

interface State {
  rev: number;
  photos: StoredPhoto[];
  memories: (Memory & Rev)[];
  songs: (Song & Rev)[];
  reactions: { rev: number; photoId: string; type: ReactionType }[];
  removals: Record<string, { reasons: string[]; at: string }>;
  decisions: Record<string, Decision>;
  showing: NowShowing | null;
  livestreamUrl: string | null;
  hero: { photoId: string; focusX: number; focusY: number } | null;
  submissionsPaused: boolean;
  songsPaused: boolean;
  approveFirst: boolean;
}

interface SavedBytes {
  full: ArrayBuffer;
  thumb: ArrayBuffer;
}

const PAGE = 40;
/** How long something counts as new, matching the backend's live lane. */
const isRecent = (at: string) => Date.now() - Date.parse(at) < 300_000;

function firstState(): State {
  return {
    rev: 1,
    photos: samplePhotos().map((p) => ({ ...p, rev: 1, sample: true })),
    memories: sampleMemories().map((m) => ({ ...m, rev: 1, sample: true })),
    songs: [], reactions: [], removals: {}, decisions: {}, showing: null,
    livestreamUrl: null, hero: null, submissionsPaused: false, songsPaused: false, approveFirst: false,
  };
}

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function openDb(): Promise<IDBDatabase | null> {
  try {
    const open = indexedDB.open('remember-mark', 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('state');
      open.result.createObjectStore('blobs');
    };
    const db = await request(open);
    void navigator.storage?.persist?.();
    return db;
  } catch {
    return null; // Private window: works until the tab closes.
  }
}

export function createLocalAdapter(): DataAdapter {
  const dbReady = openDb();
  let state = firstState();
  let loaded = false;
  let stale = true;
  const urls = new Map<string, { url: string; thumbUrl: string }>();
  const memoryBlobs = new Map<string, { full: Blob; thumb: Blob }>();
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('remember-mark');
  if (channel) channel.onmessage = () => (stale = true);

  async function load() {
    if (loaded && !stale) return;
    const db = await dbReady;
    stale = false;
    if (db) state = (await request(db.transaction('state').objectStore('state').get('state'))) ?? state;
    loaded = true;
    for (const p of state.photos) {
      if (!p.blob || urls.has(p.id)) continue;
      const kept = memoryBlobs.get(p.id);
      const saved = kept ? undefined : ((await (db && request(db.transaction('blobs').objectStore('blobs').get(p.id)))) as SavedBytes | null);
      const jpeg = (bytes: ArrayBuffer) => new Blob([bytes], { type: 'image/jpeg' });
      const blobs = kept ?? (saved && { full: jpeg(saved.full), thumb: jpeg(saved.thumb) });
      if (blobs) urls.set(p.id, { url: URL.createObjectURL(blobs.full), thumbUrl: URL.createObjectURL(blobs.thumb) });
    }
  }

  async function read<T>(fn: (s: State) => T): Promise<T> {
    await load();
    return fn(state);
  }

  let chain: Promise<unknown> = Promise.resolve();
  function write<T>(fn: (s: State) => T, blobs?: { id: string; full: Blob; thumb: Blob }): Promise<T> {
    const run = async () => {
      stale = true;
      await load();
      state.rev += 1;
      const result = fn(state);
      const db = await dbReady;
      // Safari's private windows refuse Blobs in the database, but take plain bytes.
      const bytes: SavedBytes | undefined = blobs && { full: await blobs.full.arrayBuffer(), thumb: await blobs.thumb.arrayBuffer() };
      if (blobs) memoryBlobs.set(blobs.id, blobs);
      if (db) {
        const tx = db.transaction(['state', 'blobs'], 'readwrite');
        if (blobs) tx.objectStore('blobs').put(bytes, blobs.id);
        tx.objectStore('state').put(state, 'state');
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onerror = tx.onabort = () => reject(new DataError('too_large', 'storage full'));
        });
      }
      channel?.postMessage('changed');
      return result;
    };
    const locked = () => (navigator.locks ? navigator.locks.request('remember-mark', run) : run());
    const next = chain.then(locked, locked) as Promise<T>;
    chain = next.catch(() => {});
    return next;
  }

  function out(p: StoredPhoto): Photo {
    const { rev: _r, hidden: _h, pending: _p, sample, clientId: _c, blob: _b, ...photo } = p;
    return { ...photo, live: !sample && isRecent(p.createdAt), ...urls.get(p.id) };
  }
  function plain<T extends Memory | Song>(item: T & Rev): T {
    const { rev: _r, hidden: _h, pending: _p, sample, ...rest } = item;
    return { ...rest, live: !sample && isRecent(item.createdAt) } as unknown as T;
  }
  function page<T extends { id: string; createdAt: string }>(items: T[], cursor?: string): Page<T> {
    const sorted = [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const start = cursor ? sorted.findIndex((i) => i.id === cursor) + 1 : 0;
    const slice = sorted.slice(start, start + PAGE);
    return { items: slice, nextCursor: start + PAGE < sorted.length ? slice.at(-1)!.id : null };
  }
  const visible = <T extends Rev>(items: T[]) => items.filter((i) => !i.hidden && !i.pending);
  function find(s: State, id: string): StoredPhoto {
    const p = s.photos.find((x) => x.id === id);
    if (!p) throw new DataError('not_found');
    return p;
  }
  const photoItem = (p: StoredPhoto): AdminItem => ({
    kind: 'photo', id: p.id, hidden: !!p.hidden, pending: !!p.pending, canFavorite: true, contributed: !p.sample, createdAt: p.createdAt, photo: out(p),
  });
  function stored(s: State, { kind, id }: AdminItem): Rev {
    const list: ({ id: string } & Rev)[] = kind === 'photo' ? s.photos : kind === 'memory' ? s.memories : s.songs;
    const item = list.find((x) => x.id === id);
    if (!item) throw new DataError('not_found');
    return item;
  }
  const settingsOf = (s: State) => {
    const chosen = s.hero && s.photos.find((p) => p.id === s.hero!.photoId && !p.hidden && !p.pending);
    const photo = chosen && out(chosen);
    return {
      livestreamUrl: s.livestreamUrl,
      hero: photo
        ? { photoId: photo.id, url: photo.url, width: photo.width, height: photo.height, focusX: s.hero!.focusX, focusY: s.hero!.focusY }
        : null,
      submissionsPaused: s.submissionsPaused,
      songsPaused: s.songsPaused,
      approveFirst: s.approveFirst,
      canSet: { livestream: true, hero: true },
    };
  };
  const open = (s: State) => {
    if (s.submissionsPaused) throw new DataError('paused');
  };

  return {
    local: true,
    tracksScreen: true,
    access: async () => 'ok',
    enter: async () => true,
    settings: () => read(settingsOf),
    photos: (cursor) => read((s) => page(visible(s.photos).map(out), cursor)),
    recentPhotos: () => read((s) => page(visible(s.photos).map(out)).items),
    photo: (id) =>
      read((s) => {
        const p = find(s, id);
        if (p.hidden || p.pending) throw new DataError('not_found');
        return out(p);
      }),
    memories: (cursor) => read((s) => page(visible(s.memories).map(plain<Memory>), cursor)),
    songs: (cursor) => read((s) => page(visible(s.songs).map(plain<Song>), cursor)),

    react: (photoId, type, on) =>
      write((s) => {
        const p = find(s, photoId);
        if (p.mine[type] !== on) {
          p.mine[type] = on;
          p[type] += on ? 1 : -1;
          if (on) s.reactions = [...s.reactions.slice(-200), { rev: s.rev, photoId, type }];
        }
        return out(p);
      }),
    requestRemoval: (photoId, reason) =>
      write((s) => {
        find(s, photoId).mine.removal = true;
        s.removals[photoId] = { reasons: reason ? [reason] : [], at: new Date().toISOString() };
      }),
    cancelRemoval: (photoId) =>
      write((s) => {
        find(s, photoId).mine.removal = false;
        delete s.removals[photoId];
      }),

    async uploadPhoto(upload, onProgress) {
      onProgress(0.5);
      const id = newId();
      const live = await write((s) => {
        open(s);
        if (s.photos.some((p) => p.clientId === upload.clientId)) return !s.approveFirst;
        const p: StoredPhoto = {
          id, clientId: upload.clientId, blob: true, rev: s.rev, pending: s.approveFirst, url: '', thumbUrl: '',
          width: upload.width, height: upload.height, by: upload.by, story: upload.story,
          favorite: false, createdAt: new Date().toISOString(), love: 0, moved: 0,
          mine: { love: false, moved: false, removal: false },
        };
        s.photos.push(p);
        return !s.approveFirst;
      }, { id, full: upload.full, thumb: upload.thumb });
      onProgress(1);
      stale = true;
      return { live };
    },
    addMemory: ({ clientId, text, by }) =>
      write((s) => {
        open(s);
        if (!s.memories.some((x) => x.id === clientId))
          s.memories.push({ id: clientId, text, by, createdAt: new Date().toISOString(), rev: s.rev, pending: s.approveFirst });
        return { live: !s.approveFirst };
      }),
    searchSongs: (query) => read((s) => s.songs.filter((song) => song.title && song.artist && song.link && (song.title + ' ' + song.artist).toLowerCase().includes(query.toLowerCase())).map((song) => ({ id: song.id, title: song.title!, artist: song.artist!, link: song.link! }))),
    lookupSong: async () => ({}),
    addSong: ({ clientId, ...song }) =>
      write((s) => {
        if (s.songsPaused) throw new DataError('paused');
        const x = s.songs.find((y) => y.id === clientId) ?? { ...song, id: clientId, createdAt: new Date().toISOString(), rev: s.rev };
        if (!s.songs.includes(x)) s.songs.push(x);
        return plain<Song>(x);
      }),

    feed: (cursor) =>
      read((s) => {
        const since = Number(cursor ?? 0);
        const fresh = <T extends Rev>(items: T[]) => items.filter((i) => i.rev > since && !i.hidden && !i.pending);
        return {
          cursor: String(s.rev),
          photos: fresh(s.photos).map(out),
          memories: fresh(s.memories).map(plain<Memory>),
          hiddenIds: [...s.photos, ...s.memories].filter((i) => i.hidden).map((i) => i.id),
          reactions: cursor ? s.reactions.filter((r) => r.rev > since) : [],
        };
      }),
    reportShowing: (now) => write((s) => void (s.showing = { ...now, at: new Date().toISOString() })),

    reviewSession: async () => ({}),
    reviewQueue: () =>
      read((s) => {
        const all = visible(s.photos);
        const items = all.filter((p) => !s.decisions[p.id]);
        return { items: items.map(out), remaining: items.length, decided: all.length - items.length };
      }),
    decide: (photoId, decision) =>
      write((s) => {
        if (decision) s.decisions[photoId] = decision;
        else delete s.decisions[photoId];
      }),

    recordVisit: async () => {},
    analytics: async () => null,
    adminSession: async () => true,
    adminSettings: () => read(settingsOf),
    adminItems: () =>
      read((s) => {
        const items: AdminItem[] = [
          ...s.photos.map((p): AdminItem => ({
            ...photoItem(p), setAside: s.decisions[p.id] === 'aside',
          })),
          ...s.memories.map((m): AdminItem => ({ kind: 'memory', id: m.id, hidden: !!m.hidden, pending: !!m.pending, contributed: !m.sample, createdAt: m.createdAt, memory: plain<Memory>(m) })),
          ...s.songs.map((x): AdminItem => ({ kind: 'song', id: x.id, hidden: !!x.hidden, createdAt: x.createdAt, song: plain<Song>(x) })),
        ];
        return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      }),
    removalRequests: () =>
      read((s) =>
        Object.entries(s.removals).map(([id, r]) => {
          return { item: photoItem(find(s, id)), requestIds: [id], reasons: r.reasons, latestAt: r.at };
        }),
      ),
    nowShowing: () => read((s) => s.showing),
    setHidden: (item, hidden) =>
      write((s) => {
        const x = stored(s, item);
        x.hidden = hidden;
        x.rev = s.rev;
      }),
    publish: (item) =>
      write((s) => {
        const x = stored(s, item);
        x.pending = false;
        x.rev = s.rev;
      }),
    setFavorite: (photoId, favorite) =>
      write((s) => {
        const p = find(s, photoId);
        p.favorite = favorite;
        p.rev = s.rev;
      }),
    resolveRemoval: ({ item }, takeDown) =>
      write((s) => {
        delete s.removals[item.id];
        const p = find(s, item.id);
        p.mine.removal = false;
        p.hidden = takeDown;
        p.rev = s.rev;
      }),
    updateSettings: (patch) =>
      write((s) => {
        Object.assign(s, patch);
      }),
    stopEverything: () =>
      write((s) => {
        s.submissionsPaused = s.songsPaused = s.approveFirst = true;
        for (const x of [...s.photos, ...s.memories]) {
          if (x.sample || !isRecent(x.createdAt)) continue;
          x.hidden = true;
          x.rev = s.rev;
        }
      }),
  };
}

/** Local mode only: drop the sample plates once real photographs are in. */
export async function clearSamples(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const state = (await request(db.transaction('state').objectStore('state').get('state'))) as State | undefined;
  const next = state ?? firstState();
  next.photos = next.photos.filter((p) => !p.sample);
  next.memories = next.memories.filter((m) => !m.sample);
  for (const id of Object.keys(next.removals)) if (!next.photos.some((p) => p.id === id)) delete next.removals[id];
  next.rev += 1;
  const tx = db.transaction('state', 'readwrite');
  tx.objectStore('state').put(next, 'state');
  await new Promise((resolve) => (tx.oncomplete = resolve));
}
