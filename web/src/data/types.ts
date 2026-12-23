export type ReactionType = 'love' | 'moved';

export interface Photo {
  id: string;
  url: string;
  thumbUrl: string;
  width: number;
  height: number;
  by?: string;
  caption?: string;
  story?: string;
  favorite: boolean;
  /** Just shared: the slideshow shows it ahead of everything else. */
  live?: boolean;
  createdAt: string;
  love: number;
  moved: number;
  /** What this visitor has done. Never another person's. */
  mine: { love: boolean; moved: boolean; removal: boolean };
}

export interface Memory {
  id: string;
  text: string;
  by?: string;
  live?: boolean;
  createdAt: string;
}

export interface TrackMatch { id: string; title: string; artist: string; album?: string; link: string }

export interface Song {
  id: string;
  title?: string;
  artist?: string;
  link?: string;
  by?: string;
  story?: string;
  createdAt: string;
}

export interface Settings {
  livestreamUrl: string | null;
  hero: { photoId: string; url: string; width: number; height: number; focusX: number; focusY: number } | null;
  submissionsPaused: boolean;
  songsPaused: boolean;
  /** New photographs and memories wait for an organizer before anyone sees them. */
  approveFirst: boolean;
  /** Which of these the backend can store. */
  canSet: { livestream: boolean; hero: boolean };
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Feed {
  cursor: string;
  photos: Photo[];
  memories: Memory[];
  /** Every id that must not be on screen, in full on every response. */
  hiddenIds: string[];
  reactions: { photoId: string; type: ReactionType }[];
}

export interface PreparedPhoto {
  clientId: string;
  full: Blob;
  thumb: Blob;
  width: number;
  height: number;
}

export interface PhotoUpload extends PreparedPhoto {
  by?: string;
  story?: string;
}

export type Decision = 'approve' | 'aside' | 'favorite' | 'unsure';

export interface ReviewQueue {
  items: Photo[];
  /** Still to decide, these included. */
  remaining: number;
  /** Decided by this reviewer so far. */
  decided: number;
}

export interface Sent {
  /** On the site now, rather than waiting for approval. */
  live: boolean;
}

export type ItemKind = 'photo' | 'memory' | 'song';

export interface AdminItem {
  kind: ItemKind;
  id: string;
  hidden: boolean;
  createdAt: string;
  /** Waiting for approval. */
  pending?: boolean;
  setAside?: boolean;
  /** Sent in by a guest, not part of the imported collection. */
  contributed?: boolean;
  canFavorite?: boolean;
  photo?: Photo;
  memory?: Memory;
  song?: Song;
}

export interface RemovalRequest {
  item: AdminItem;
  requestIds: string[];
  reasons: string[];
  latestAt: string;
}

export interface NowShowing {
  kind: 'photo' | 'memory';
  id: string;
  at: string;
}

export interface Analytics {
  day: string;
  pageviews: number;
  today: { pageviews: number; browsers: number };
  pages: { page: string; pageviews: number }[];
  daily: { day: string; pageviews: number; browsers: number }[];
  engagement: { guestbook_entries: number; guest_photos: number; song_suggestions: number; hearts: number; tears: number; removal_requests: number };
}

/** The only door between the interface and the data. Swap the implementation in data/index.ts. */
export interface DataAdapter {
  /** True when everything stays on this device. The interface says so to visitors. */
  readonly local: boolean;
  /** Whether the admin page can see what a slideshow is displaying. */
  readonly tracksScreen: boolean;

  /** 'code' asks the visitor for the event code; 'holding' means the site has not opened yet. */
  access(): Promise<'ok' | 'code' | 'holding'>;
  enter(code: string): Promise<boolean>;

  settings(): Promise<Settings>;
  recordVisit(page: string): Promise<void>;
  analytics(): Promise<Analytics | null>;
  photos(cursor?: string): Promise<Page<Photo>>;
  recentPhotos(): Promise<Photo[]>;
  photo(id: string): Promise<Photo>;
  memories(cursor?: string): Promise<Page<Memory>>;
  songs(cursor?: string): Promise<Page<Song>>;

  react(photoId: string, type: ReactionType, on: boolean): Promise<Photo>;
  requestRemoval(photoId: string, reason?: string): Promise<void>;
  cancelRemoval(photoId: string): Promise<void>;

  uploadPhoto(photo: PhotoUpload, onProgress: (fraction: number) => void): Promise<Sent>;
  addMemory(input: { clientId: string; text: string; by?: string }): Promise<Sent>;
  searchSongs(query: string): Promise<TrackMatch[]>;
  lookupSong(link: string): Promise<{ title?: string; artist?: string }>;
  addSong(input: { clientId: string } & Omit<Song, 'id' | 'createdAt'>): Promise<Song>;

  feed(cursor?: string): Promise<Feed>;
  reportShowing(now: Omit<NowShowing, 'at'>): Promise<void>;

  reviewSession(token?: string): Promise<object | null>;
  reviewQueue(): Promise<ReviewQueue>;
  decide(photoId: string, decision: Decision | null): Promise<void>;

  adminSession(): Promise<boolean>;
  adminSettings(): Promise<Settings>;
  adminItems(): Promise<AdminItem[]>;
  removalRequests(): Promise<RemovalRequest[]>;
  nowShowing(): Promise<NowShowing | null>;
  setHidden(item: AdminItem, hidden: boolean): Promise<void>;
  /** Approve something that is waiting. */
  publish(item: AdminItem): Promise<void>;
  setFavorite(photoId: string, favorite: boolean): Promise<void>;
  resolveRemoval(request: RemovalRequest, takeDown: boolean): Promise<void>;
  updateSettings(patch: SettingsPatch): Promise<void>;
  /** Closes everything to guests and takes down whatever has just arrived. */
  stopEverything(): Promise<void>;
}

export type SettingsPatch = Partial<Omit<Settings, 'hero' | 'canSet'>> & {
  hero?: { photoId: string; focusX: number; focusY: number } | null;
};

export type ErrorCode = 'offline' | 'paused' | 'not_open' | 'unreadable' | 'conflict' | 'too_large' | 'unauthorized' | 'not_found' | 'rate_limited' | 'server';

export class DataError extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode, message: string = code) {
    super(message);
    this.code = code;
  }
}

export function explain(error: unknown): string {
  const code = error instanceof DataError ? error.code : 'server';
  switch (code) {
    case 'offline':
      return 'There’s no connection right now. Check your signal or Wi-Fi, then try again.';
    case 'paused':
      return 'New submissions are paused for the moment. Please try again a little later.';
    case 'not_open':
      return 'The site isn’t open yet. Please come back a little later.';
    case 'unreadable':
      return 'That file isn’t a photograph we can show. Try a JPEG.';
    case 'too_large':
      return 'That photograph is too large to send. Try a smaller copy.';
    case 'unauthorized':
      return 'You’re signed out. Open the link you were given again.';
    case 'not_found':
      return 'That’s no longer here.';
    case 'rate_limited':
      return 'Many people are sharing at once. Wait a few minutes, then try again.';
    default:
      return 'Something went wrong on our side. Try again in a moment.';
  }
}
