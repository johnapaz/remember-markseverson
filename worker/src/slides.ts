import type { Env } from './env.ts';
import { signMediaUrl } from './core.ts';

export const WEB_MIMES = "('image/jpeg','image/png','image/webp')";

export interface AssetRow {
  id: string;
  media_type: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  sha256: string;
  origin: string;
  source_id: string | null;
  source_ref: string | null;
  taken_at: string | null;
  caption: string | null;
  review_state: string;
  favorite: number;
  visibility: string;
  contribution_id: string | null;
  created_at: string;
  updated_at: string;
  original_key: string;
  orientation: number;
}

export interface Reactions {
  love: number;
  moved: number;
  mine?: { love: boolean; moved: boolean; removal_requested: boolean };
}

export interface Slide {
  id: string;
  kind: 'photo' | 'contribution_photo' | 'memory';
  target_type: 'asset' | 'contribution';
  image: Image | null;
  caption: string | null;
  memory_text: string | null;
  contributor_name: string | null;
  favorite: boolean;
  weight: number;
  live: boolean;
  live_until: string | null;
  reactions: Reactions;
  created_at: string;
  updated_at: string;
  /** internal sort key, removed before output */
  _sort?: string;
}

export interface Image {
  display_url: string;
  thumb_url: string;
  width: number | null;
  height: number | null;
  mime: string;
  alt: string | null;
}

interface DerivRow { asset_id: string; variant: string; mime: string; width: number | null; height: number | null }

export async function derivativesFor(env: Env, ids?: string[]): Promise<Map<string, DerivRow[]>> {
  const rows = ids && ids.length <= 90
    ? await env.DB.prepare(`SELECT asset_id, variant, mime, width, height FROM derivatives WHERE asset_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<DerivRow>()
    : await env.DB.prepare('SELECT asset_id, variant, mime, width, height FROM derivatives').all<DerivRow>();
  const m = new Map<string, DerivRow[]>();
  for (const r of rows.results) {
    const l = m.get(r.asset_id) || [];
    l.push(r);
    m.set(r.asset_id, l);
  }
  return m;
}

/** Whether we can show this asset in a browser (directly after stripping, or via a derivative). */
export function servable(a: { mime: string; media_type: string }, derivs: DerivRow[] | undefined): boolean {
  if (derivs?.some((d) => d.variant === 'display')) return true;
  return a.media_type === 'image' && ['image/jpeg', 'image/png', 'image/webp'].includes(a.mime);
}

export async function imageFor(env: Env, a: AssetRow, derivs: DerivRow[] | undefined, alt: string | null, mode: 'public' | 'review' | 'admin' = 'public'): Promise<Image | null> {
  if (!servable(a, derivs)) return null;
  const display = derivs?.find((d) => d.variant === 'display');
  const variantMain = mode === 'public' ? 'display' : mode;
  const variantThumb = mode === 'public' ? 'thumb' : mode;
  return {
    display_url: await signMediaUrl(env, a.id, variantMain),
    thumb_url: await signMediaUrl(env, a.id, variantThumb),
    width: display?.width ?? a.width,
    height: display?.height ?? a.height,
    mime: display?.mime ?? a.mime,
    alt,
  };
}

export async function reactionCounts(env: Env): Promise<Map<string, { love: number; moved: number }>> {
  const rows = await env.DB.prepare('SELECT target_id, kind, COUNT(*) AS n FROM reactions GROUP BY target_id, kind').all<{ target_id: string; kind: string; n: number }>();
  const m = new Map<string, { love: number; moved: number }>();
  for (const r of rows.results) {
    const e = m.get(r.target_id) || { love: 0, moved: 0 };
    if (r.kind === 'love') e.love = r.n;
    else if (r.kind === 'moved') e.moved = r.n;
    m.set(r.target_id, e);
  }
  return m;
}

export async function mineFor(env: Env, visitorHash: string | null): Promise<Map<string, { love: boolean; moved: boolean; removal_requested: boolean }> | null> {
  if (!visitorHash) return null;
  const [r, rr] = await env.DB.batch([
    env.DB.prepare('SELECT target_id, kind FROM reactions WHERE visitor_hash = ?').bind(visitorHash),
    env.DB.prepare("SELECT target_id FROM removal_requests WHERE visitor_hash = ? AND status = 'open'").bind(visitorHash),
  ]);
  const m = new Map<string, { love: boolean; moved: boolean; removal_requested: boolean }>();
  const get = (id: string) => {
    let e = m.get(id);
    if (!e) { e = { love: false, moved: false, removal_requested: false }; m.set(id, e); }
    return e;
  };
  for (const row of r.results as { target_id: string; kind: string }[]) get(row.target_id)[row.kind as 'love' | 'moved'] = true;
  for (const row of rr.results as { target_id: string }[]) get(row.target_id).removal_requested = true;
  return m;
}

export function weightOf(favorite: boolean, love: number, moved: number): number {
  const w = 1 + (favorite ? 1 : 0) + Math.min(1.5, Math.log2(1 + love) / 2) + Math.min(0.5, Math.log2(1 + moved) / 4);
  return Math.round(w * 100) / 100;
}

export async function summary(env: Env, targetId: string, visitorHash: string | null): Promise<Reactions> {
  const [counts, mine, rr] = await env.DB.batch([
    env.DB.prepare('SELECT kind, COUNT(*) AS n FROM reactions WHERE target_id = ? GROUP BY kind').bind(targetId),
    env.DB.prepare('SELECT kind FROM reactions WHERE target_id = ? AND visitor_hash = ?').bind(targetId, visitorHash || ''),
    env.DB.prepare("SELECT 1 AS x FROM removal_requests WHERE target_id = ? AND visitor_hash = ? AND status = 'open' LIMIT 1").bind(targetId, visitorHash || ''),
  ]);
  const out: Reactions = { love: 0, moved: 0 };
  for (const r of counts.results as { kind: string; n: number }[]) out[r.kind as 'love' | 'moved'] = r.n;
  if (visitorHash) {
    const kinds = (mine.results as { kind: string }[]).map((r) => r.kind);
    out.mine = { love: kinds.includes('love'), moved: kinds.includes('moved'), removal_requested: rr.results.length > 0 };
  }
  return out;
}

/**
 * Every slide guests may currently see. The privacy gate for guest endpoints lives here:
 * imported photos must be approved (or not set aside when preload is enabled), visible and displayable; contributions must be live and,
 * if they carry a photo, that photo must be visible.
 */
export async function eligibleSlides(env: Env, visitorHash: string | null, onlyIds?: Set<string>, showUnreviewed = false): Promise<Slide[]> {
  const now = new Date().toISOString();
  const [assetsRes, contribRes] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM assets WHERE origin = 'import' AND review_state != 'set_aside' AND (? OR review_state = 'approved') AND visibility = 'visible' AND media_type = 'image'`).bind(showUnreviewed ? 1 : 0),
    env.DB.prepare(`SELECT c.id, c.display_name, c.memory_text, c.caption, c.asset_id, c.live_until, c.created_at, c.updated_at,
                           a.id AS a_id, a.visibility AS a_visibility
                    FROM contributions c LEFT JOIN assets a ON a.id = c.asset_id
                    WHERE c.status = 'live'`),
  ]);
  const assets = assetsRes.results as unknown as AssetRow[];
  const contribs = contribRes.results as unknown as {
    id: string; display_name: string | null; memory_text: string | null; caption: string | null; asset_id: string | null;
    live_until: string | null; created_at: string; updated_at: string; a_id: string | null; a_visibility: string | null;
  }[];
  const derivs = await derivativesFor(env);
  const counts = await reactionCounts(env);
  const mine = await mineFor(env, visitorHash);
  const slides: Slide[] = [];

  for (const a of assets) {
    if (onlyIds && !onlyIds.has(a.id)) continue;
    const d = derivs.get(a.id);
    const image = await imageFor(env, a, d, a.caption);
    if (!image) continue;
    const c = counts.get(a.id) || { love: 0, moved: 0 };
    slides.push({
      id: a.id, kind: 'photo', target_type: 'asset', image, caption: a.caption, memory_text: null, contributor_name: null,
      favorite: !!a.favorite, weight: weightOf(!!a.favorite, c.love, c.moved), live: false, live_until: null,
      reactions: { ...c, ...(mine ? { mine: mine.get(a.id) || { love: false, moved: false, removal_requested: false } } : {}) },
      created_at: a.created_at, updated_at: a.updated_at, _sort: `${a.taken_at || a.created_at}|${a.id}`,
    });
  }

  // One query for all guest photos (fixed query count however many contributions there are).
  const cAssets = new Map<string, AssetRow>();
  if (contribs.some((c) => c.asset_id)) {
    const r = await env.DB.prepare(`SELECT * FROM assets WHERE origin = 'guest' AND visibility = 'visible'`).all<AssetRow>();
    for (const row of r.results) cAssets.set(row.id, row);
  }
  for (const c of contribs) {
    if (onlyIds && !onlyIds.has(c.id)) continue;
    let image: Image | null = null;
    if (c.asset_id) {
      if (c.a_visibility !== 'visible') continue; // photo hidden: whole contribution leaves circulation
      const a = cAssets.get(c.asset_id);
      if (a) image = await imageFor(env, a, derivs.get(a.id), c.caption || c.memory_text?.slice(0, 120) || null);
    }
    if (!image && !c.memory_text) continue; // nothing displayable yet (e.g. HEIC awaiting a derivative)
    const cnt = counts.get(c.id) || { love: 0, moved: 0 };
    slides.push({
      id: c.id, kind: image ? 'contribution_photo' : 'memory', target_type: 'contribution', image, caption: c.caption,
      memory_text: c.memory_text, contributor_name: c.display_name, favorite: false, weight: weightOf(false, cnt.love, cnt.moved),
      live: !!c.live_until && c.live_until > now, live_until: c.live_until,
      reactions: { ...cnt, ...(mine ? { mine: mine.get(c.id) || { love: false, moved: false, removal_requested: false } } : {}) },
      created_at: c.created_at, updated_at: c.updated_at, _sort: `${c.created_at}|${c.id}`,
    });
  }
  return slides;
}

export function publicSlide(s: Slide): Slide {
  const { _sort, ...rest } = s;
  void _sort;
  return rest;
}
