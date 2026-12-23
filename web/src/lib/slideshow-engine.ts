import type { DataAdapter, Feed, Memory, Photo } from '../data/types.ts';
import { store } from './id.ts';
import { SlideQueue } from './slide-queue.ts';
import { paginate, photoSeconds, readingSeconds } from './timing.ts';

type Item = { id: string; kind: 'photo'; photo: Photo } | { id: string; kind: 'memory'; memory: Memory };

export type Slide =
  | { key: number; kind: 'photo'; id: string; photo: Photo; words?: string; more?: boolean; seconds: number; quick?: boolean }
  | { key: number; kind: 'memory'; id: string; words: string; more?: boolean; by?: string; seconds: number; quick?: boolean }
  | { key: number; kind: 'invite'; id: 'invite'; seconds: number; quick?: boolean };

export interface EngineState {
  slide: Slide | null;
  paused: boolean;
  online: boolean;
  count: number;
}

const POLL = 3000;
const POLL_SLOWEST = 10000;
const LOAD_TIMEOUT = 12000;
const KEEP_IMAGES = 40;
/** A new photograph that would not load is tried again as new after this long. */
const RETRY_NEW = 20000;
/** One long story should not hold the room for minutes. The rest is on the site. */
const MOST_PARTS = 4;
const SAVED_FEED = 'slideshow-feed';
const BLOCKED_HERE = 'slideshow-hidden-here';

/** Runs the slideshow for hours unattended. The page only draws what this says. */
export class SlideshowEngine {
  private queue = new SlideQueue<Item>();
  private images = new Map<string, Promise<HTMLImageElement>>();
  private ready = new Set<string>();
  private retryNew = new Map<string, number>();
  private parts: Slide[] = [];
  private history: Slide[] = [];
  private back = 0;
  private cursor: string | undefined;
  private hidden = new Set<string>();
  private hiddenHere: Set<string>;
  private timer = 0;
  private pollTimer = 0;
  private failures = 0;
  private turn = 0;
  private key = 0;
  private sinceInvite = 0;
  private stopped = false;
  private reportable = false;
  private state: EngineState = { slide: null, paused: false, online: true, count: 0 };
  private api: DataAdapter;
  private onState: (s: EngineState) => void;
  private onReactions: (r: Feed['reactions']) => void;
  private inviteEvery: number;

  constructor(options: {
    api: DataAdapter;
    onState: (s: EngineState) => void;
    onReactions: (r: Feed['reactions']) => void;
    /** Show the "share a photo" slide after this many slides. 0 leaves it out. */
    inviteEvery: number;
  }) {
    this.api = options.api;
    this.onState = options.onState;
    this.onReactions = options.onReactions;
    this.inviteEvery = options.inviteEvery;
    this.hiddenHere = new Set(JSON.parse(store.get(BLOCKED_HERE) ?? '[]') as string[]);
  }

  start() {
    addEventListener('online', this.pollNow);
    void this.poll();
    if (!this.api.tracksScreen) return;
    this.api.adminSession().then((ok) => {
      this.reportable = ok;
      if (this.state.slide) this.report(this.state.slide);
    }, () => {});
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.pollTimer);
    removeEventListener('online', this.pollNow);
  }

  togglePause() {
    this.set({ paused: !this.state.paused });
    clearTimeout(this.timer);
    if (!this.state.paused) this.schedule(2);
  }

  next = () => {
    if (this.back > 0) {
      this.back -= 1;
      this.present(this.history[this.history.length - 1 - this.back]!);
    } else void this.advance();
  };

  previous = () => {
    if (this.back + 1 >= this.history.length) return;
    this.back += 1;
    this.present(this.history[this.history.length - 1 - this.back]!);
  };

  /** Works with no connection at all. The item stays off this screen until the browser's data is cleared. */
  hideHere() {
    const { slide } = this.state;
    if (!slide || slide.kind === 'invite') return;
    this.hiddenHere.add(slide.id);
    store.set(BLOCKED_HERE, JSON.stringify([...this.hiddenHere]));
    this.enforce();
  }

  private pollNow = () => {
    clearTimeout(this.pollTimer);
    void this.poll();
  };

  private async poll() {
    const mine = ++this.turn;
    try {
      const feed = await this.api.feed(this.cursor);
      if (this.stopped || mine !== this.turn) return;
      this.failures = 0;
      this.apply(feed);
      this.set({ online: true });
    } catch {
      if (this.stopped || mine !== this.turn) return;
      this.failures += 1;
      if (this.cursor === undefined && !this.queue.size) this.restore();
      if (this.failures > 1) this.set({ online: false });
    }
    this.pollTimer = window.setTimeout(() => void this.poll(), Math.min(POLL_SLOWEST, POLL * (1 + this.failures)));
  }

  private apply(feed: Feed) {
    const first = this.cursor === undefined;
    const newlyHidden = feed.hiddenIds.some((id) => !this.hidden.has(id));
    this.hidden = new Set(feed.hiddenIds);
    const items: Item[] = [
      ...feed.photos.map((photo): Item => ({ id: photo.id, kind: 'photo', photo })),
      ...feed.memories.map((memory): Item => ({ id: memory.id, kind: 'memory', memory })),
    ];
    // Lift old blocks first: something restored by an organizer may be in this same update.
    this.queue.block(this.blocked());
    items.sort((a, b) => created(a).localeCompare(created(b)));
    if (first) {
      // A full list. Anything restored earlier that is missing from it was taken down meanwhile.
      const listed = new Set(items.map((i) => i.id));
      this.queue.keep((id) => listed.has(id));
    }
    this.queue.add(items.filter(isLive), true);
    this.queue.add(items.filter((i) => !isLive(i)), false);
    this.cursor = feed.cursor;
    if (this.api.local) {
      /* already kept on this device */
    } else if (first) store.set(SAVED_FEED, JSON.stringify({ ...feed, reactions: [] }));
    else if (items.length || newlyHidden) this.save();
    this.enforce();
    if (feed.reactions.length) this.onReactions(feed.reactions);
    this.set({ count: this.queue.size });
    if (!this.state.slide) void this.advance();
    else this.prefetch();
  }

  private blocked = () => [...this.hidden, ...this.hiddenHere];

  private enforce() {
    this.queue.block(this.blocked());
    const off = (s: Slide) => s.kind !== 'invite' && !this.queue.has(s.id);
    if (this.history.some(off)) {
      this.history = this.history.filter((s) => !off(s));
      this.back = 0;
    }
    this.parts = this.parts.filter((s) => !off(s));
    for (const id of this.blocked()) this.forget(id);
    if (this.state.slide && off(this.state.slide)) {
      // Clear the screen first. What replaces it can take a moment to load.
      this.set({ slide: null });
      void this.advance(true);
    }
  }

  private save() {
    const all = this.queue.peek(Number.MAX_SAFE_INTEGER);
    const saved = JSON.parse(store.get(SAVED_FEED) ?? 'null') as Feed | null;
    const photos = new Map(saved?.photos.map((p) => [p.id, p]));
    const memories = new Map(saved?.memories.map((m) => [m.id, m]));
    for (const i of all) i.kind === 'photo' ? photos.set(i.id, i.photo) : memories.set(i.id, i.memory);
    store.set(SAVED_FEED, JSON.stringify({
      cursor: this.cursor ?? '', photos: [...photos.values()], memories: [...memories.values()],
      hiddenIds: [...this.hidden], reactions: [],
    } satisfies Feed));
  }

  /** If the browser is reloaded while the network is down, carry on with what was known before. */
  private restore() {
    if (this.api.local) return;
    try {
      const saved = JSON.parse(store.get(SAVED_FEED) ?? 'null') as Feed | null;
      if (!saved) return;
      this.apply(saved);
      this.cursor = undefined;
    } catch {
      /* start empty and keep trying */
    }
  }

  private advancing = false;

  private async advance(quick = false) {
    if (this.advancing) return;
    this.advancing = true;
    clearTimeout(this.timer);
    try {
      this.back = 0;
      const part = this.parts.shift();
      if (part) return this.show(part, quick);
      if (this.inviteEvery && this.sinceInvite >= this.inviteEvery) {
        this.sinceInvite = 0;
        return this.show({ key: ++this.key, kind: 'invite', id: 'invite', seconds: 12 }, quick);
      }
      for (const [id, due] of this.retryNew) {
        if (due > Date.now()) continue;
        this.retryNew.delete(id);
        this.queue.promote(id);
      }
      // If a photograph will not load, move on. It gets another chance in the next round.
      const tries = Math.min(6, this.queue.size);
      for (let i = 0; i < tries; i++) {
        const next = this.queue.next();
        if (!next) break;
        const { item, isNew } = next;
        if (item.kind === 'photo') {
          try {
            await this.image(item.photo);
          } catch {
            this.forget(item.id);
            if (isNew) this.retryNew.set(item.id, Date.now() + RETRY_NEW);
            if (i < 1) continue;
            // Two failures together look like an outage. Use something already loaded.
            const loaded = this.alreadyLoaded();
            if (!loaded) continue;
            const [slide, ...others] = this.slides(loaded, false);
            this.parts = others;
            return this.show(slide!, quick);
          }
          if (this.stopped) return;
          if (!this.queue.has(item.id)) continue; // Taken down while it was loading.
        }
        this.sinceInvite += 1;
        const [first, ...rest] = this.slides(item, isNew);
        this.parts = rest;
        return this.show(first!, quick);
      }
      this.schedule(this.queue.size ? 4 : 3600);
    } finally {
      this.advancing = false;
    }
  }

  private slides(item: Item, isNew: boolean): Slide[] {
    if (item.kind === 'memory') {
      const { memory } = item;
      return screens(memory.text).map(({ words, more }) => ({
        key: ++this.key, more, kind: 'memory', id: item.id, words, by: memory.by, seconds: readingSeconds(words),
      }));
    }
    const { photo } = item;
    const least = photoSeconds(photo, isNew);
    const base = { kind: 'photo', id: item.id, photo } as const;
    if (!photo.story) return [{ ...base, key: ++this.key, seconds: Math.max(least, photo.caption ? readingSeconds(photo.caption, least) : 0) }];
    return screens(photo.story).map(({ words, more }) => ({ ...base, key: ++this.key, more, words, seconds: readingSeconds(words, least) }));
  }

  private show(slide: Slide, quick: boolean) {
    const shown = { ...slide, quick };
    this.history = [...this.history.slice(-30), shown];
    this.present(shown);
    this.prefetch();
  }

  private present(slide: Slide) {
    this.set({ slide });
    this.report(slide);
    if (!this.state.paused) this.schedule(slide.seconds);
  }

  private report(slide: Slide) {
    if (this.reportable && slide.kind !== 'invite')
      this.api.reportShowing({ kind: slide.kind, id: slide.id }).catch(() => {});
  }

  private schedule(seconds: number) {
    clearTimeout(this.timer);
    if (!this.stopped) this.timer = window.setTimeout(this.next, seconds * 1000);
  }

  private forget(id: string) {
    this.images.delete(id);
    this.ready.delete(id);
  }

  /** The loaded photograph that has waited longest. */
  private alreadyLoaded(): Item | undefined {
    for (const [id, image] of this.images) {
      if (!this.ready.has(id) || id === this.state.slide?.id) continue;
      this.images.delete(id);
      this.images.set(id, image);
      return this.queue.get(id);
    }
    return undefined;
  }

  private prefetch() {
    for (const item of this.queue.peek(4)) if (item.kind === 'photo') this.image(item.photo).catch(() => this.forget(item.id));
    for (const id of this.images.keys()) {
      if (this.images.size <= KEEP_IMAGES) break;
      this.forget(id);
    }
  }

  private image(photo: Photo): Promise<HTMLImageElement> {
    const known = this.images.get(photo.id);
    if (known) return known;
    const loading = new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      const late = setTimeout(() => reject(new Error('slow')), LOAD_TIMEOUT);
      img.onload = () => {
        clearTimeout(late);
        this.ready.add(photo.id);
        img.decode().then(() => resolve(img), () => resolve(img));
      };
      img.onerror = () => {
        clearTimeout(late);
        reject(new Error('failed'));
      };
      img.src = photo.url;
    });
    this.images.set(photo.id, loading);
    return loading;
  }

  private set(patch: Partial<EngineState>) {
    this.state = { ...this.state, ...patch };
    if (!this.stopped) this.onState(this.state);
  }
}

function screens(text: string): { words: string; more: boolean }[] {
  const parts = paginate(text);
  return parts.slice(0, MOST_PARTS).map((words, i) => ({ words, more: i === MOST_PARTS - 1 && parts.length > MOST_PARTS }));
}

const isLive = (i: Item) => !!(i.kind === 'photo' ? i.photo.live : i.memory.live);
const created = (i: Item) => (i.kind === 'photo' ? i.photo.createdAt : i.memory.createdAt);
