export interface Queued {
  id: string;
}

/**
 * Decides what the slideshow shows next. New arrivals go first, in the order they came. Everything
 * else is dealt from a shuffled deck, so nothing repeats until all of it has been seen.
 */
export class SlideQueue<T extends Queued> {
  private items = new Map<string, T>();
  private deck: string[] = [];
  private priority: string[] = [];
  private blocked = new Set<string>();
  private last: string | null = null;
  private random: () => number;

  constructor(random: () => number = Math.random) {
    this.random = random;
  }

  get size(): number {
    return this.items.size;
  }

  has(id: string): boolean {
    return this.items.has(id);
  }

  get(id: string): T | undefined {
    return this.items.get(id);
  }

  /** Adds or updates. With `fresh`, items not seen before go to the front. Returns the ids that were new. */
  add(items: T[], fresh: boolean): string[] {
    const added: string[] = [];
    for (const item of items) {
      if (this.blocked.has(item.id)) continue;
      const known = this.items.has(item.id);
      this.items.set(item.id, item);
      if (known) continue;
      added.push(item.id);
      if (fresh) this.priority.push(item.id);
      else this.deck.splice(Math.floor(this.random() * (this.deck.length + 1)), 0, item.id);
    }
    return added;
  }

  /** Replaces the set of ids that must not be shown. */
  block(ids: Iterable<string>): void {
    this.blocked = new Set(ids);
    this.keep((id) => !this.blocked.has(id));
  }

  /** Drops everything the test refuses. */
  keep(wanted: (id: string) => boolean): void {
    for (const id of [...this.items.keys()]) if (!wanted(id)) this.items.delete(id);
    const alive = (id: string) => this.items.has(id);
    this.priority = this.priority.filter(alive);
    this.deck = this.deck.filter(alive);
  }

  next(): { item: T; isNew: boolean } | null {
    if (!this.items.size) return null;
    const isNew = this.priority.length > 0;
    if (!isNew) this.refill(1);
    const id = (isNew ? this.priority : this.deck).shift()!;
    this.last = id;
    return { item: this.items.get(id)!, isNew };
  }

  /** What is coming, without taking it. Used to load photographs ahead of time. */
  peek(count: number): T[] {
    this.refill(count - this.priority.length);
    return [...this.priority, ...this.deck].slice(0, count).map((id) => this.items.get(id)!);
  }

  /** Moves something to the front line again, such as a new photograph that would not load earlier. */
  promote(id: string): void {
    if (!this.items.has(id) || this.priority.includes(id)) return;
    this.deck = this.deck.filter((d) => d !== id);
    this.priority.push(id);
  }

  private refill(needed: number): void {
    if (this.deck.length >= needed || this.deck.length > 0) return;
    const waiting = new Set(this.priority);
    const ids = [...this.items.keys()].filter((id) => !waiting.has(id));
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    }
    // The first card of a new round must not be the last card of the old one.
    if (ids.length > 1 && ids[0] === this.last) ids.push(ids.shift()!);
    this.deck = ids;
  }
}
