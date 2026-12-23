/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Ctx } from './env.ts';
import {
  ApiError, b64url, b64urlDecode, bad, bool, cleanHttpsUrl, cleanText, forbidden, intParam, json, newId, notFound, randomToken, readJson, sha256Hex,
} from './http.ts';
import {
  type Admin, auditStmt, changeStmt, DEFAULT_SETTINGS, getSettings, idempotent, keyedHash, normalizeCode, rateLimit, requireAdmin,
  requireGuest, requireReviewer, requireVisitor, settingStatements, softLimit, validateSettingsPatch, verifyMediaSig,
} from './core.ts';
import { IMAGE_MIMES, VIDEO_MIMES, dimensions, sniff, stripMetadata } from './media.ts';
import { lookupSong, musicTarget } from './music.ts';
import { searchCatalog } from './song-search.ts';
import { D1_MAX_FILE, mediaStore } from './storage.ts';
import { type AssetRow, derivativesFor, eligibleSlides, imageFor, publicSlide, servable, summary, WEB_MIMES } from './slides.ts';

type Handler = (ctx: Ctx) => Promise<Response>;
const routes: { method: string; re: RegExp; keys: string[]; h: Handler }[] = [];
function route(method: string, path: string, h: Handler) {
  const keys: string[] = [];
  const re = new RegExp('^' + path.replace(/:([a-z_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, h });
}

export function match(method: string, path: string): { h: Handler; params: Record<string, string> } | null {
  let pathMatched = false;
  for (const r of routes) {
    const m = path.match(r.re);
    if (!m) continue;
    pathMatched = true;
    if (r.method !== method && !(method === 'HEAD' && r.method === 'GET')) continue;
    const params: Record<string, string> = {};
    r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
    return { h: r.h, params };
  }
  if (pathMatched) throw new ApiError(405, 'bad_request', 'Method not allowed');
  return null;
}

const MAX_GUEST_UPLOAD = 15 * 1024 * 1024;
const MAX_ADMIN_UPLOAD = 60 * 1024 * 1024;
const LEASE_MS = 10 * 60 * 1000;
const WEB_IMAGE = ['image/jpeg', 'image/png', 'image/webp'];
const SERVABLE_SQL = `(a.mime IN ${WEB_MIMES} OR EXISTS (SELECT 1 FROM derivatives d WHERE d.asset_id = a.id AND d.variant = 'display'))`;

const origin = (ctx: Ctx) => ctx.env.PUBLIC_ORIGIN || ctx.url.origin;

// =====================================================================
// Public
// =====================================================================

route('GET', '/api/v1/public/config', async (ctx) => {
  const s = await getSettings(ctx);
  return json({
    site_mode: s.site_mode,
    event_mode: s.event_mode,
    requires_event_code: true,
    contributions_open: s.contributions_open && s.site_mode === 'open',
    songs_open: s.songs_open && s.site_mode === 'open',
    reactions_open: s.reactions_open && s.site_mode === 'open',
    slideshow: slideSettings(s),
    limits: { max_upload_bytes: MAX_GUEST_UPLOAD, max_memory_chars: 4000, accepted_types: IMAGE_MIMES },
    server_time: ctx.now,
  });
});

// Public invitation: write-only, reviewed before publication. Never grants guest access.
route('POST', '/api/v1/public/join', async (ctx) => {
  const settings = await getSettings(ctx);
  if (settings.site_mode === 'holding') throw new ApiError(404, 'site_not_open', 'The site is not open yet');
  if (settings.site_mode !== 'open') throw new ApiError(409, 'contributions_closed', 'New submissions are paused');
  const v = requireVisitor(ctx);
  return idempotent(ctx, v, async () => {
    await rateLimit(ctx.env, `public-join:${v}`, 10, 600);
    await rateLimit(ctx.env, `public-join-ip:${ctx.ipHash}`, 30, 600);
    const b = await readJson(ctx.req, 16 * 1024);
    const name = cleanText(b.name, 'name', 80, { singleLine: true });
    if (b.kind === 'message') {
      if (!settings.contributions_open) throw new ApiError(409, 'contributions_closed', 'Guestbook submissions are paused');
      const memory = cleanText(b.message, 'message', 4000, { required: true });
      const id = newId('con');
      await ctx.env.DB.batch([
        ctx.env.DB.prepare("INSERT INTO contributions (id, status, display_name, memory_text, visitor_hash, ip_hash, created_at, updated_at) VALUES (?, 'pending', ?, ?, ?, ?, ?, ?)")
          .bind(id, name, memory, v, ctx.ipHash, ctx.now, ctx.now),
        auditStmt(ctx.env, `public:${v.slice(0, 12)}`, 'contribution.create', id, { status: 'pending', source: 'public_join' }, ctx.now),
      ]);
      return json({ accepted: true }, 201);
    }
    if (b.kind === 'song') {
      if (!settings.songs_open) throw new ApiError(409, 'contributions_closed', 'Song suggestions are paused');
      const title = cleanText(b.title, 'title', 200, { singleLine: true });
      const artist = cleanText(b.artist, 'artist', 200, { singleLine: true });
      const url = cleanHttpsUrl(b.url, 'url');
      if (!title && !artist && !url) throw bad('Add a song title, artist, or music link', 'title');
      if (url && !musicTarget(url) && !/^https:\/\/spotify\.link\/[A-Za-z0-9_-]+$/.test(url)) throw bad('Use a YouTube, Spotify or Apple Music song link', 'url');
      const story = cleanText(b.story, 'story', 2000);
      const id = newId('sng');
      const group = title || artist ? songGroupKey(artist, title) : 'link:' + (musicTarget(url!)?.url || url);
      await ctx.env.DB.batch([
        ctx.env.DB.prepare('INSERT INTO songs (id, title, artist, url, contributor_name, story, group_key, visitor_hash, created_at, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)')
          .bind(id, title, artist, url, name, story, group, v, ctx.now),
        auditStmt(ctx.env, `public:${v.slice(0, 12)}`, 'song.create', id, { hidden: true, source: 'public_join' }, ctx.now),
      ]);
      return json({ accepted: true }, 201);
    }
    throw bad('Choose a guestbook message or song', 'kind');
  });
});

function slideSettings(s: typeof DEFAULT_SETTINGS) {
  return {
    slide_duration_ms: s.slide_duration_ms,
    memory_slide_duration_ms: s.memory_slide_duration_ms,
    transition_ms: s.transition_ms,
    poll_interval_ms: s.poll_interval_ms,
    live_priority_seconds: s.live_priority_seconds,
  };
}

route('POST', '/api/v1/session/check', async (ctx) => {
  await requireGuest(ctx);
  return json({ ok: true });
});

route('GET', '/api/v1/gallery', async (ctx) => {
  const { settings } = await requireGuest(ctx);
  const limit = intParam(ctx.url.searchParams.get('limit'), 50, 1, 100);
  const filter = ctx.url.searchParams.get('filter') || 'all';
  if (!['all', 'favorites', 'recent'].includes(filter)) throw bad('filter must be all, favorites or recent', 'filter');
  const offset = parseOffset(ctx.url.searchParams.get('cursor'));
  let slides = await eligibleSlides(ctx.env, ctx.visitorHash, undefined, settings.show_unreviewed_imports);
  if (filter === 'favorites') slides = slides.filter((s) => s.favorite);
  if (filter === 'recent') slides = slides.filter((s) => s.target_type === 'contribution').sort((a, b) => b.created_at.localeCompare(a.created_at));
  else slides.sort((a, b) => (a._sort! < b._sort! ? -1 : 1));
  const page = slides.slice(offset, offset + limit).map(publicSlide);
  return json({ items: page, next_cursor: offset + limit < slides.length ? `o_${offset + limit}` : null });
});

function parseOffset(c: string | null): number {
  if (!c) return 0;
  const m = c.match(/^o_(\d+)$/);
  if (!m) throw bad('invalid cursor', 'cursor');
  return Number(m[1]);
}

// =====================================================================
// First-party visit analytics (aggregate only; no raw IPs or profile details)
// =====================================================================

const ANALYTICS_PAGES = new Set(['/', '/memories', '/guestbook', '/share', '/music', '/slideshow']);
function analyticsDay(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso));
  const get = (name: string) => parts.find((p) => p.type === name)?.value || '';
  return [get('year'), get('month'), get('day')].join('-');
}

route('POST', '/api/v1/analytics/visit', async (ctx) => {
  const b = await readJson(ctx.req);
  const page = typeof b.page === 'string' ? b.page : '';
  if (!ANALYTICS_PAGES.has(page)) throw bad('Unknown page');
  if (page !== '/') await requireGuest(ctx);
  const visitor = requireVisitor(ctx);
  await rateLimit(ctx.env, `visit:${visitor}`, 90, 60);
  await rateLimit(ctx.env, `visit-ip:${ctx.ipHash}`, 1500, 60);
  const day = analyticsDay(ctx.now);
  // Rotate the anonymous identifier daily; do not connect a person's visits across different days.
  const hash = await keyedHash(ctx.env, `analytics:${day}:${visitor}`);
  await ctx.env.DB.prepare('INSERT INTO analytics_daily (day,page,browser_hash,views) VALUES (?,?,?,1) ON CONFLICT(day,page,browser_hash) DO UPDATE SET views=views+1').bind(day,page,hash).run();
  return json({ ok: true });
});

route('GET', '/api/v1/admin/analytics', async (ctx) => {
  await requireAdmin(ctx);
  const day = analyticsDay(ctx.now);
  // Keep only the last 30 days of browser-level aggregates.
  const minDay = analyticsDay(new Date(Date.parse(ctx.now) - 29 * 86400000).toISOString());
  const db = ctx.env.DB;
  await db.prepare('DELETE FROM analytics_daily WHERE day < ?').bind(minDay).run();
  const [totals, today, pages, daily, engagement] = await db.batch([
    db.prepare('SELECT COALESCE(SUM(views),0) AS pageviews FROM analytics_daily'),
    db.prepare('SELECT COALESCE(SUM(views),0) AS pageviews, COUNT(DISTINCT browser_hash) AS browsers FROM analytics_daily WHERE day = ?').bind(day),
    db.prepare('SELECT page, SUM(views) AS pageviews FROM analytics_daily GROUP BY page ORDER BY pageviews DESC, page'),
    db.prepare('SELECT day, SUM(views) AS pageviews, COUNT(DISTINCT browser_hash) AS browsers FROM analytics_daily GROUP BY day ORDER BY day DESC'),
    db.prepare(`SELECT
      (SELECT COUNT(*) FROM contributions WHERE status = 'live' AND asset_id IS NULL AND memory_text IS NOT NULL) AS guestbook_entries,
      (SELECT COUNT(*) FROM contributions WHERE status = 'live' AND asset_id IS NOT NULL) AS guest_photos,
      (SELECT COUNT(*) FROM songs WHERE hidden = 0) AS song_suggestions,
      (SELECT COUNT(*) FROM reactions WHERE kind = 'love') AS hearts,
      (SELECT COUNT(*) FROM reactions WHERE kind = 'moved') AS tears,
      (SELECT COUNT(*) FROM removal_requests WHERE status = 'open') AS removal_requests`),
  ]);
  return json({ day, pageviews: (totals.results[0] as any).pageviews, today: today.results[0], pages: pages.results, daily: daily.results, engagement: engagement.results[0] });
});

// =====================================================================
// Reactions and removal requests
// =====================================================================

async function assertPublicTarget(ctx: Ctx, type: string, id: string) {
  if (type === 'asset') {
    const s = await getSettings(ctx);
    const r = await ctx.env.DB.prepare(`SELECT 1 AS x FROM assets WHERE id = ? AND origin = 'import' AND review_state != 'set_aside' AND (? OR review_state = 'approved') AND visibility = 'visible'`).bind(id, s.show_unreviewed_imports ? 1 : 0).first();
    if (!r) throw notFound('No such photo');
  } else if (type === 'contribution') {
    const r = await ctx.env.DB.prepare(`SELECT 1 AS x FROM contributions c LEFT JOIN assets a ON a.id = c.asset_id WHERE c.id = ? AND c.status = 'live' AND (c.asset_id IS NULL OR a.visibility = 'visible')`).bind(id).first();
    if (!r) throw notFound('No such contribution');
  } else throw bad('target_type must be asset or contribution', 'target_type');
}

async function reactionGate(ctx: Ctx) {
  const { admin, settings } = await requireGuest(ctx, { write: true });
  if (!admin && !settings.reactions_open) throw new ApiError(409, 'contributions_closed', 'Reactions are paused');
}

route('PUT', '/api/v1/reactions/:type/:id/:kind', async (ctx) => {
  await reactionGate(ctx);
  const v = requireVisitor(ctx);
  const { type, id, kind } = ctx.params;
  if (!['love', 'moved'].includes(kind)) throw bad('kind must be love or moved', 'kind');
  await assertPublicTarget(ctx, type, id);
  await rateLimit(ctx.env, `react:${v}`, 120, 60);
  const ins = await ctx.env.DB.prepare('INSERT OR IGNORE INTO reactions (target_type, target_id, visitor_hash, kind, created_at) VALUES (?, ?, ?, ?, ?)').bind(type, id, v, kind, ctx.now).run();
  if (ins.meta.changes) await changeStmt(ctx.env, id, ctx.now).run();
  return json(await summary(ctx.env, id, v));
});

route('DELETE', '/api/v1/reactions/:type/:id/:kind', async (ctx) => {
  await reactionGate(ctx);
  const v = requireVisitor(ctx);
  const { type, id, kind } = ctx.params;
  if (!['love', 'moved'].includes(kind)) throw bad('kind must be love or moved', 'kind');
  if (!['asset', 'contribution'].includes(type)) throw bad('target_type must be asset or contribution', 'target_type');
  await rateLimit(ctx.env, `react:${v}`, 120, 60);
  const del = await ctx.env.DB.prepare('DELETE FROM reactions WHERE target_type = ? AND target_id = ? AND visitor_hash = ? AND kind = ?').bind(type, id, v, kind).run();
  if (del.meta.changes) await changeStmt(ctx.env, id, ctx.now).run();
  return json(await summary(ctx.env, id, v));
});

route('POST', '/api/v1/removal-requests', async (ctx) => {
  await requireGuest(ctx); // allowed even when the site is closed: removal must always be possible
  const v = requireVisitor(ctx);
  return idempotent(ctx, v, async () => {
    const body = await readJson(ctx.req);
    const type = String(body.target_type || '');
    const id = String(body.target_id || '');
    const reason = cleanText(body.reason, 'reason', 1000);
    await assertPublicTarget(ctx, type, id);
    await rateLimit(ctx.env, `removal:${v}`, 20, 600);
    const existing = await ctx.env.DB.prepare("SELECT id FROM removal_requests WHERE target_id = ? AND visitor_hash = ? AND status = 'open'").bind(id, v).first<{ id: string }>();
    if (existing) return json({ id: existing.id, status: 'received' }, 202);
    const rid = newId('rmv');
    const stmts = [
      ctx.env.DB.prepare("INSERT INTO removal_requests (id, target_type, target_id, visitor_hash, reason, status, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?)").bind(rid, type, id, v, reason, ctx.now),
      auditStmt(ctx.env, `guest:${v.slice(0, 12)}`, 'removal_request.create', id, { request_id: rid }, ctx.now),
    ];
    await ctx.env.DB.batch(stmts);
    const s = await getSettings(ctx);
    if (s.removal_auto_hide_threshold > 0) {
      const n = await ctx.env.DB.prepare("SELECT COUNT(DISTINCT visitor_hash) AS n FROM removal_requests WHERE target_id = ? AND status = 'open'").bind(id).first<{ n: number }>();
      if ((n?.n || 0) >= s.removal_auto_hide_threshold) await hideTarget(ctx, type, id, 'system:auto_hide');
    }
    return json({ id: rid, status: 'received' }, 202);
  });
});

route('DELETE', '/api/v1/removal-requests/:id', async (ctx) => {
  await requireGuest(ctx);
  const v = requireVisitor(ctx);
  const r = await ctx.env.DB.prepare("UPDATE removal_requests SET status = 'withdrawn', resolved_at = ?, resolved_by = 'requester' WHERE id = ? AND visitor_hash = ? AND status = 'open'").bind(ctx.now, ctx.params.id, v).run();
  if (!r.meta.changes) {
    const e = await ctx.env.DB.prepare('SELECT status FROM removal_requests WHERE id = ? AND visitor_hash = ?').bind(ctx.params.id, v).first<{ status: string }>();
    if (!e) throw notFound('No such request');
  }
  return json({ id: ctx.params.id, status: 'withdrawn' });
});

async function hideTarget(ctx: Ctx, type: string, id: string, actor: string) {
  const stmts: D1PreparedStatement[] = [];
  if (type === 'asset') {
    const a = await ctx.env.DB.prepare('SELECT id, contribution_id FROM assets WHERE id = ?').bind(id).first<{ id: string; contribution_id: string | null }>();
    if (!a) throw notFound('No such asset');
    stmts.push(ctx.env.DB.prepare("UPDATE assets SET visibility = 'hidden', updated_at = ? WHERE id = ?").bind(ctx.now, id));
    stmts.push(ctx.env.DB.prepare('DELETE FROM review_leases WHERE asset_id = ?').bind(id));
    stmts.push(changeStmt(ctx.env, id, ctx.now));
    if (a.contribution_id) stmts.push(changeStmt(ctx.env, a.contribution_id, ctx.now));
  } else {
    const c = await ctx.env.DB.prepare('SELECT id, asset_id FROM contributions WHERE id = ?').bind(id).first<{ id: string; asset_id: string | null }>();
    if (!c) throw notFound('No such contribution');
    stmts.push(ctx.env.DB.prepare("UPDATE contributions SET status = 'hidden', updated_at = ? WHERE id = ?").bind(ctx.now, id));
    stmts.push(changeStmt(ctx.env, id, ctx.now));
  }
  stmts.push(auditStmt(ctx.env, actor, `${type}.hide`, id, null, ctx.now));
  await ctx.env.DB.batch(stmts);
}

// =====================================================================
// Contributions
// =====================================================================

interface StoredUpload { assetId: string; stmt: D1PreparedStatement; mime: string; web: boolean }

async function storeUpload(ctx: Ctx, file: File, opts: { origin: 'import' | 'guest'; maxBytes: number; allowVideo: boolean; contributionId?: string; meta?: Record<string, any>; assetId?: string }): Promise<StoredUpload & { sha: string; dims: { width: number | null; height: number | null; orientation: number } }> {
  const store = mediaStore(ctx.env);
  const maxBytes = store.backend === 'd1' ? Math.min(opts.maxBytes, D1_MAX_FILE) : opts.maxBytes;
  if (file.size > maxBytes) throw new ApiError(413, 'payload_too_large', `File is over ${Math.round(maxBytes / 1048576)} MB`);
  if (file.size === 0) throw bad('file is empty', 'file');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const s = sniff(bytes);
  const allowed = opts.allowVideo ? [...IMAGE_MIMES, ...VIDEO_MIMES] : IMAGE_MIMES;
  if (!s || !allowed.includes(s.mime)) throw new ApiError(415, 'unsupported_media_type', 'Please upload a JPEG, PNG, WebP or HEIC photo');
  const sha = await sha256Hex(bytes);
  const assetId = opts.assetId || newId('ast');
  const key = `originals/${assetId}`;
  const dims = dimensions(bytes, s.mime);
  await store.put(key, bytes, s.mime);
  const m = opts.meta || {};
  const stmt = ctx.env.DB.prepare(
    `INSERT INTO assets (id, media_type, mime, bytes, width, height, orientation, sha256, original_key, origin, source_id, source_ref, taken_at, caption, review_state, favorite, visibility, contribution_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'visible', ?, ?, ?)`,
  ).bind(assetId, s.media_type, s.mime, bytes.length, dims.width, dims.height, dims.orientation, sha, key, opts.origin, m.source_id ?? null, m.source_ref ?? null, m.taken_at ?? null, m.caption ?? null, m.review_state ?? (opts.origin === 'guest' ? 'approved' : 'unreviewed'), m.favorite ? 1 : 0, opts.contributionId ?? null, ctx.now, ctx.now);
  return { assetId, stmt, mime: s.mime, web: s.web_displayable, sha, dims };
}

route('POST', '/api/v1/contributions', async (ctx) => {
  const { admin, settings } = await requireGuest(ctx, { write: true });
  if (!admin && !settings.contributions_open) throw new ApiError(409, 'contributions_closed', 'Contributions are paused right now');
  const v = requireVisitor(ctx);
  return idempotent(ctx, v, async () => {
    await rateLimit(ctx.env, `contrib:${v}`, 10, 600);
    await rateLimit(ctx.env, `contrib-ip:${ctx.ipHash}`, 40, 600);
    const len = Number(ctx.req.headers.get('content-length') || '0');
    if (len > MAX_GUEST_UPLOAD + 64 * 1024) throw new ApiError(413, 'payload_too_large', 'Upload is over 15 MB');
    const ct = ctx.req.headers.get('content-type') || '';
    if (!ct.startsWith('multipart/form-data')) throw new ApiError(400, 'bad_request', 'Use multipart/form-data');
    const form = await ctx.req.formData();
    const fileField = form.get('file');
    const file = fileField && typeof fileField !== 'string' ? (fileField as File) : null;
    const memory = cleanText(form.get('memory_text'), 'memory_text', 4000);
    const name = cleanText(form.get('display_name'), 'display_name', 80, { singleLine: true });
    const caption = cleanText(form.get('caption'), 'caption', 300, { singleLine: true });
    if (!file && !memory) throw bad('Add a photo, a memory, or both', 'memory_text');
    if (form.getAll('file').length > 1) throw bad('One photo per contribution', 'file');

    const live = settings.event_mode === 'live' && settings.auto_publish && settings.contributions_open;
    const status = live ? 'live' : 'pending';
    const cid = newId('con');
    const liveUntil = live ? new Date(Date.now() + settings.live_priority_seconds * 1000).toISOString() : null;
    const stmts: D1PreparedStatement[] = [];
    let assetId: string | null = null;
    let up: Awaited<ReturnType<typeof storeUpload>> | null = null;
    if (file) {
      up = await storeUpload(ctx, file, { origin: 'guest', maxBytes: MAX_GUEST_UPLOAD, allowVideo: false, contributionId: cid, meta: { caption } });
      assetId = up.assetId;
      stmts.push(up.stmt);
    }
    stmts.push(
      ctx.env.DB.prepare('INSERT INTO contributions (id, status, display_name, memory_text, caption, asset_id, visitor_hash, ip_hash, live_until, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(cid, status, name, memory, caption, assetId, v, ctx.ipHash, liveUntil, ctx.now, ctx.now),
      changeStmt(ctx.env, cid, ctx.now),
      auditStmt(ctx.env, admin ? admin.actor : `guest:${v.slice(0, 12)}`, 'contribution.create', cid, { status, has_photo: !!file, has_memory: !!memory }, ctx.now),
    );
    await ctx.env.DB.batch(stmts);
    const body = await contributionView(ctx, cid, live ? 'public' : 'none');
    return json(body, 201, { Location: `/api/v1/contributions/${cid}` });
  });
});

async function contributionView(ctx: Ctx, id: string, imageMode: 'public' | 'admin' | 'none') {
  const c = await ctx.env.DB.prepare('SELECT * FROM contributions WHERE id = ?').bind(id).first<any>();
  if (!c) throw notFound();
  let image = null;
  if (c.asset_id && imageMode !== 'none') {
    const a = await ctx.env.DB.prepare('SELECT * FROM assets WHERE id = ?').bind(c.asset_id).first<AssetRow>();
    if (a) image = await imageFor(ctx.env, a, (await derivativesFor(ctx.env, [a.id])).get(a.id), c.caption, imageMode);
  }
  return { id: c.id, status: c.status, display_name: c.display_name, memory_text: c.memory_text, caption: c.caption, asset_id: c.asset_id, image, live_until: c.live_until, created_at: c.created_at };
}

route('GET', '/api/v1/contributions/:id', async (ctx) => {
  await requireGuest(ctx);
  const v = requireVisitor(ctx);
  const c = await ctx.env.DB.prepare('SELECT id, status FROM contributions WHERE id = ? AND visitor_hash = ?').bind(ctx.params.id, v).first<{ id: string; status: string }>();
  if (!c || c.status === 'hidden') throw notFound();
  return json(await contributionView(ctx, c.id, c.status === 'live' ? 'public' : 'none'));
});

// =====================================================================
// Slideshow
// =====================================================================

route('GET', '/api/v1/slideshow', async (ctx) => {
  const { settings } = await requireGuest(ctx);
  softLimit(`ss:${ctx.visitorHash || ctx.ipHash}`, 1500);
  const maxRow = await ctx.env.DB.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM slide_changes').first<{ m: number }>();
  const maxSeq = maxRow?.m || 0;
  const since = ctx.url.searchParams.get('since');
  const base = { settings: slideSettings(settings), server_time: ctx.now };
  if (since) {
    const m = since.match(/^c_(\d+)$/);
    const n = m ? Number(m[1]) : -1;
    if (n < 0 || n > maxSeq) return json({ mode: 'changes', upserts: [], removed: [], changes_cursor: `c_${maxSeq}`, reset: true, ...base });
    if (n === maxSeq) return json({ mode: 'changes', upserts: [], removed: [], changes_cursor: `c_${maxSeq}`, reset: false, ...base });
    const rows = await ctx.env.DB.prepare('SELECT DISTINCT slide_id FROM slide_changes WHERE seq > ? AND seq <= ? LIMIT 1001').bind(n, maxSeq).all<{ slide_id: string }>();
    if (rows.results.length > 1000) return json({ mode: 'changes', upserts: [], removed: [], changes_cursor: `c_${maxSeq}`, reset: true, ...base });
    const ids = new Set(rows.results.map((r) => r.slide_id));
    const slides = await eligibleSlides(ctx.env, ctx.visitorHash, ids, settings.show_unreviewed_imports);
    const present = new Set(slides.map((s) => s.id));
    return json({ mode: 'changes', upserts: slides.map(publicSlide), removed: [...ids].filter((i) => !present.has(i)), changes_cursor: `c_${maxSeq}`, reset: false, ...base });
  }
  const limit = intParam(ctx.url.searchParams.get('limit'), 500, 1, 500);
  // Snapshot pages use keyset pagination on the stable sort key, and every page reports the change
  // cursor of the first page, so anything hidden or added while paging arrives on the next poll.
  let after: string | null = null;
  let seq = maxSeq;
  const cur = ctx.url.searchParams.get('cursor');
  if (cur) {
    const m = cur.match(/^s(\d+)_([A-Za-z0-9_-]+)$/);
    if (!m) throw bad('invalid cursor', 'cursor');
    seq = Math.min(Number(m[1]), maxSeq);
    try { after = new TextDecoder().decode(b64urlDecode(m[2])); } catch { throw bad('invalid cursor', 'cursor'); }
  }
  const all = (await eligibleSlides(ctx.env, ctx.visitorHash, undefined, settings.show_unreviewed_imports)).sort((a, b) => (a._sort! < b._sort! ? -1 : 1));
  const rest = after === null ? all : all.filter((s) => s._sort! > after!);
  const pageSlides = rest.slice(0, limit);
  const last = pageSlides[pageSlides.length - 1];
  return json({
    mode: 'snapshot',
    slides: pageSlides.map(publicSlide),
    next_cursor: rest.length > limit && last ? `s${seq}_${b64url(new TextEncoder().encode(last._sort!))}` : null,
    changes_cursor: `c_${seq}`,
    ...base,
  });
});

// =====================================================================
// Music
// =====================================================================

export function songGroupKey(artist: string | null, title: string | null): string {
  const n = (s: string | null) => (s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();
  return `${n(artist)}|${n(title)}`;
}

route('GET', '/api/v1/songs/search', async (ctx) => {
  await requireGuest(ctx);
  const query = cleanText(ctx.url.searchParams.get('q'), 'q', 150, { singleLine: true, required: true });
  if (!query || query.length < 2) return json({ tracks: [] });
  await rateLimit(ctx.env, `songsearch:${ctx.ipHash}`, 20, 60);
  try { return json({ tracks: await searchCatalog(query) }); }
  catch { throw new ApiError(503, 'server', 'Song search is temporarily unavailable. You can still add a music link.'); }
});

route('POST', '/api/v1/songs/lookup', async (ctx) => {
  await requireGuest(ctx);
  await rateLimit(ctx.env, `songlookup:${ctx.ipHash}`, 60, 600);
  const b = await readJson(ctx.req);
  const url = cleanHttpsUrl(b.url, 'url');
  if (!url) return json({});
  const target = musicTarget(url);
  if (target?.id) {
    // Reuse already identified tracks, matching exact provider and ID rather than arbitrary text.
    const known = await ctx.env.DB.prepare('SELECT title, artist, url FROM songs WHERE hidden = 0 AND url LIKE ? AND title IS NOT NULL ORDER BY created_at LIMIT 30').bind('%' + target.id + '%').all<{ title: string; artist: string | null; url: string }>();
    const match = known.results.find((s) => { const other = musicTarget(s.url); return other?.provider === target.provider && other.id === target.id; });
    if (match?.title && match.artist) return json({ title: match.title, artist: match.artist });
  }
  return json(await lookupSong(url));
});

route('POST', '/api/v1/songs', async (ctx) => {
  const { admin, settings } = await requireGuest(ctx, { write: true });
  if (!admin && !settings.songs_open) throw new ApiError(409, 'contributions_closed', 'Song suggestions are paused');
  const v = requireVisitor(ctx);
  return idempotent(ctx, v, async () => {
    await rateLimit(ctx.env, `song:${v}`, 20, 600);
    const b = await readJson(ctx.req);
    const title = cleanText(b.title, 'title', 200, { singleLine: true });
    const artist = cleanText(b.artist, 'artist', 200, { singleLine: true });
    const url = cleanHttpsUrl(b.url, 'url');
    // A recognised link is enough even when the provider's metadata is unavailable.
    if (!title && !artist && !url) throw bad('Add a song title, artist, or music link', 'title');
    if (!title && !artist && url && !musicTarget(url) && !/^https:\/\/spotify\.link\/[A-Za-z0-9_-]+/.test(url)) throw bad('Use a YouTube, Spotify or Apple Music song link', 'url');
    const name = cleanText(b.contributor_name, 'contributor_name', 80, { singleLine: true });
    const story = cleanText(b.story, 'story', 2000);
    const id = newId('sng');
    const gk = title || artist ? songGroupKey(artist, title) : 'link:' + (musicTarget(url!)?.url || url);
    await ctx.env.DB.batch([
      ctx.env.DB.prepare('INSERT INTO songs (id, title, artist, url, contributor_name, story, group_key, visitor_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id, title, artist, url, name, story, gk, v, ctx.now),
      auditStmt(ctx.env, admin ? admin.actor : `guest:${v.slice(0, 12)}`, 'song.create', id, null, ctx.now),
    ]);
    return json({ id, title, artist, url, contributor_name: name, story, group_key: gk, created_at: ctx.now }, 201);
  });
});

async function songGroups(ctx: Ctx, includeHidden: boolean) {
  const rows = await ctx.env.DB.prepare(`SELECT id, title, artist, url, contributor_name, story, group_key, hidden, created_at FROM songs ${includeHidden ? '' : 'WHERE hidden = 0'} ORDER BY created_at`).all<any>();
  const groups = new Map<string, any>();
  for (const s of rows.results) {
    let g = groups.get(s.group_key);
    if (!g) {
      g = { group_key: s.group_key, title: s.title, artist: s.artist, count: 0, urls: [] as string[], suggestions: [] as any[], first_suggested_at: s.created_at };
      groups.set(s.group_key, g);
    }
    g.count++;
    g.title ||= s.title;
    g.artist ||= s.artist;
    if (s.url && !g.urls.includes(s.url)) g.urls.push(s.url);
    const { hidden, ...song } = s;
    g.suggestions.push(includeHidden ? { ...song, hidden: !!hidden } : song);
  }
  const opening = (g: any) => Number(g.suggestions.some((s: any) => s.id.startsWith('opening-song-')));
  return [...groups.values()].sort((a, b) => opening(b) - opening(a) || b.count - a.count || a.first_suggested_at.localeCompare(b.first_suggested_at));
}

route('GET', '/api/v1/songs', async (ctx) => {
  await requireGuest(ctx);
  return json({ groups: (await songGroups(ctx, false)).map(({ first_suggested_at, ...g }) => (void first_suggested_at, g)) });
});

// =====================================================================
// Review
// =====================================================================

async function progress(ctx: Ctx) {
  const now = ctx.now;
  const [states, fav, leased, revs] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(`SELECT review_state, COUNT(*) AS n FROM assets a WHERE origin = 'import' AND visibility = 'visible' AND media_type = 'image' AND ${SERVABLE_SQL} GROUP BY review_state`),
    ctx.env.DB.prepare(`SELECT COUNT(*) AS n FROM assets WHERE origin = 'import' AND visibility = 'visible' AND favorite = 1`),
    ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM review_leases WHERE expires_at > ?').bind(now),
    ctx.env.DB.prepare(`SELECT r.id, r.name, (SELECT COUNT(*) FROM review_decisions d WHERE d.reviewer_id = r.id AND d.undone_at IS NULL) AS decided FROM reviewers r WHERE r.revoked_at IS NULL ORDER BY r.created_at`),
  ]);
  const out: any = { total: 0, unreviewed: 0, approved: 0, set_aside: 0, unsure: 0, favorites: (fav.results[0] as any)?.n || 0, leased: (leased.results[0] as any)?.n || 0, reviewers: revs.results };
  for (const r of states.results as any[]) { out[r.review_state] = r.n; out.total += r.n; }
  return out;
}

route('GET', '/api/v1/review/me', async (ctx) => {
  const r = await requireReviewer(ctx);
  const rows = await ctx.env.DB.prepare('SELECT decision, COUNT(*) AS n FROM review_decisions WHERE reviewer_id = ? AND undone_at IS NULL GROUP BY decision').bind(r.id).all<{ decision: string; n: number }>();
  const stats: any = { decided: 0, approved: 0, set_aside: 0, unsure: 0, favorites: 0 };
  for (const x of rows.results) {
    stats.decided += x.n;
    if (x.decision === 'approve') stats.approved += x.n;
    if (x.decision === 'favorite') { stats.approved += x.n; stats.favorites += x.n; }
    if (x.decision === 'set_aside') stats.set_aside += x.n;
    if (x.decision === 'unsure') stats.unsure += x.n;
  }
  return json({ reviewer: r, stats, progress: await progress(ctx) });
});

route('GET', '/api/v1/review/progress', async (ctx) => {
  await requireReviewer(ctx);
  return json(await progress(ctx));
});

route('POST', '/api/v1/review/next', async (ctx) => {
  const r = await requireReviewer(ctx);
  const b = await readJson(ctx.req);
  const count = b.count === undefined ? 5 : Number(b.count);
  if (!Number.isInteger(count) || count < 1 || count > 20) throw bad('count must be 1-20', 'count');
  const now = ctx.now;
  const expires = new Date(Date.now() + LEASE_MS).toISOString();
  const db = ctx.env.DB;
  const eligible = `a.origin = 'import' AND a.visibility = 'visible' AND a.media_type = 'image' AND ${SERVABLE_SQL}`;
  // Drop this reviewer's leases on photos that were hidden or decided meanwhile, then top up.
  // Query count stays fixed regardless of batch size (D1 Free allows 50 queries per request).
  await db.batch([
    db.prepare(`DELETE FROM review_leases WHERE reviewer_id = ?1 AND asset_id IN (
                  SELECT a.id FROM assets a WHERE NOT (${eligible}) OR a.review_state NOT IN ('unreviewed', 'unsure'))`).bind(r.id),
    db.prepare(`INSERT INTO review_leases (asset_id, reviewer_id, expires_at)
                SELECT a.id, ?2, ?3 FROM assets a
                LEFT JOIN review_leases l ON l.asset_id = a.id AND l.expires_at > ?1
                WHERE ${eligible} AND l.asset_id IS NULL
                  AND (a.review_state = 'unreviewed'
                       OR (a.review_state = 'unsure' AND NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.asset_id = a.id AND d.reviewer_id = ?2 AND d.undone_at IS NULL)))
                  AND (?4 - (SELECT COUNT(*) FROM review_leases x WHERE x.reviewer_id = ?2 AND x.expires_at > ?1)) > 0
                ORDER BY (a.review_state = 'unsure'), random()
                LIMIT MAX(0, ?4 - (SELECT COUNT(*) FROM review_leases x WHERE x.reviewer_id = ?2 AND x.expires_at > ?1))
                ON CONFLICT(asset_id) DO UPDATE SET reviewer_id = excluded.reviewer_id, expires_at = excluded.expires_at
                WHERE review_leases.expires_at <= ?1`).bind(now, r.id, expires, count),
    db.prepare('UPDATE reviewers SET last_seen_at = ? WHERE id = ?').bind(now, r.id),
  ]);
  const rows = (await db.prepare(`SELECT a.*, l.expires_at AS lease_expires_at FROM review_leases l JOIN assets a ON a.id = l.asset_id
                                  WHERE l.reviewer_id = ? AND l.expires_at > ? ORDER BY l.expires_at, a.id LIMIT ?`).bind(r.id, now, count).all<AssetRow & { lease_expires_at: string }>()).results;
  const derivs = await derivativesFor(ctx.env, rows.map((a) => a.id));
  const items = [];
  for (const a of rows) {
    items.push({ asset_id: a.id, image: await imageFor(ctx.env, a, derivs.get(a.id), a.caption, 'review'), caption: a.caption, taken_at: a.taken_at, review_state: a.review_state, lease_expires_at: a.lease_expires_at });
  }
  const p = await progress(ctx);
  return json({ items, remaining: p.unreviewed + p.unsure });
});

const RECOMPUTE_SQL = `UPDATE assets SET
  review_state = COALESCE((SELECT CASE decision WHEN 'approve' THEN 'approved' WHEN 'favorite' THEN 'approved' WHEN 'set_aside' THEN 'set_aside' WHEN 'unsure' THEN 'unsure' ELSE 'unreviewed' END
                           FROM review_decisions WHERE asset_id = ?1 AND undone_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1), 'unreviewed'),
  favorite = COALESCE((SELECT CASE decision WHEN 'favorite' THEN 1 ELSE 0 END
                       FROM review_decisions WHERE asset_id = ?1 AND undone_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1), 0),
  updated_at = ?2
  WHERE id = ?1`;

async function assetState(ctx: Ctx, id: string) {
  return ctx.env.DB.prepare('SELECT id AS asset_id, review_state, favorite FROM assets WHERE id = ?').bind(id).first<any>().then((r) => r && { ...r, favorite: !!r.favorite });
}

route('POST', '/api/v1/review/decisions', async (ctx) => {
  const r = await requireReviewer(ctx);
  return idempotent(ctx, `rvw:${r.id}`, async () => {
    const b = await readJson(ctx.req);
    const assetId = String(b.asset_id || '');
    const decision = String(b.decision || '');
    if (!['approve', 'set_aside', 'favorite', 'unsure'].includes(decision)) throw bad('decision must be approve, set_aside, favorite or unsure', 'decision');
    const a = await ctx.env.DB.prepare(`SELECT id, review_state FROM assets WHERE id = ? AND origin = 'import' AND visibility = 'visible'`).bind(assetId).first<{ id: string; review_state: string }>();
    if (!a) throw notFound('No such photo');
    if (a.review_state === 'approved' || a.review_state === 'set_aside') {
      const last = await ctx.env.DB.prepare('SELECT reviewer_id FROM review_decisions WHERE asset_id = ? AND undone_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1').bind(assetId).first<{ reviewer_id: string | null }>();
      if (last && last.reviewer_id !== r.id) throw new ApiError(409, 'conflict', 'Someone already decided this photo', { review_state: a.review_state });
    }
    const id = newId('dec');
    const db = ctx.env.DB;
    const ifInserted = 'EXISTS (SELECT 1 FROM review_decisions WHERE id = ?)';
    // The conflict rule is re-checked inside the same transaction as the write, so two concurrent
    // reviewers cannot both record a final decision.
    const res = await db.batch([
      db.prepare(`INSERT INTO review_decisions (id, asset_id, actor, reviewer_id, decision, created_at)
                  SELECT ?1, ?2, ?3, ?4, ?5, ?6
                  WHERE (SELECT review_state FROM assets WHERE id = ?2) NOT IN ('approved', 'set_aside')
                     OR (SELECT reviewer_id FROM review_decisions WHERE asset_id = ?2 AND undone_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1) IS ?4`)
        .bind(id, assetId, `reviewer:${r.id}`, r.id, decision, ctx.now),
      db.prepare(RECOMPUTE_SQL).bind(assetId, ctx.now),
      db.prepare(`DELETE FROM review_leases WHERE asset_id = ? AND ${ifInserted}`).bind(assetId, id),
      db.prepare(`UPDATE reviewers SET last_seen_at = ? WHERE id = ?`).bind(ctx.now, r.id),
      db.prepare(`INSERT INTO slide_changes (slide_id, at) SELECT ?, ? WHERE ${ifInserted}`).bind(assetId, ctx.now, id),
      db.prepare(`INSERT INTO audit_log (id, at, actor, action, target, details) SELECT ?, ?, ?, 'review.decide', ?, ? WHERE ${ifInserted}`)
        .bind(newId('aud'), ctx.now, `reviewer:${r.id}`, assetId, JSON.stringify({ decision, decision_id: id }), id),
    ]);
    if (!res[0].meta.changes) {
      const cur = await assetState(ctx, assetId);
      throw new ApiError(409, 'conflict', 'Someone already decided this photo', { review_state: cur?.review_state });
    }
    const st = await assetState(ctx, assetId);
    return json({ id, decision, created_at: ctx.now, ...st }, 201);
  });
});

route('POST', '/api/v1/review/decisions/:id/undo', async (ctx) => {
  const r = await requireReviewer(ctx);
  const d = await ctx.env.DB.prepare('SELECT id, asset_id, undone_at FROM review_decisions WHERE id = ? AND reviewer_id = ?').bind(ctx.params.id, r.id).first<{ id: string; asset_id: string; undone_at: string | null }>();
  if (!d) throw notFound('No such decision');
  if (!d.undone_at) {
    await ctx.env.DB.batch([
      ctx.env.DB.prepare('UPDATE review_decisions SET undone_at = ? WHERE id = ?').bind(ctx.now, d.id),
      ctx.env.DB.prepare(RECOMPUTE_SQL).bind(d.asset_id, ctx.now),
      changeStmt(ctx.env, d.asset_id, ctx.now),
      auditStmt(ctx.env, `reviewer:${r.id}`, 'review.undo', d.asset_id, { decision_id: d.id }, ctx.now),
    ]);
  }
  return json({ id: d.id, undone: true, ...(await assetState(ctx, d.asset_id)) });
});

// =====================================================================
// Media files
// =====================================================================

route('GET', '/api/v1/media/:id/:variant', async (ctx) => {
  const { id, variant } = ctx.params;
  if (!['display', 'thumb', 'review', 'admin'].includes(variant)) throw notFound();
  if (!(await verifyMediaSig(ctx.env, id, variant, ctx.url.searchParams.get('exp'), ctx.url.searchParams.get('sig')))) throw notFound();
  const a = await ctx.env.DB.prepare('SELECT a.*, c.status AS c_status FROM assets a LEFT JOIN contributions c ON c.id = a.contribution_id WHERE a.id = ?').bind(id).first<any>();
  if (!a) throw notFound();
  if (variant !== 'admin') {
    if (a.visibility !== 'visible') throw notFound();
    if (variant === 'review' && a.origin !== 'import') throw notFound();
    const s = await getSettings(ctx);
    const importVisible = a.origin === 'import' && (a.review_state === 'approved' || (s.show_unreviewed_imports && a.review_state !== 'set_aside'));
    if ((variant === 'display' || variant === 'thumb') && !(importVisible || (a.origin === 'guest' && a.c_status === 'live'))) throw notFound();
    if (s.site_mode === 'holding' && (variant === 'display' || variant === 'thumb')) throw notFound();
  }
  const derivs = (await derivativesFor(ctx.env, [id])).get(id) || [];
  const store = mediaStore(ctx.env);
  const pick = (variant === 'thumb' && derivs.find((d) => d.variant === 'thumb')) || derivs.find((d) => d.variant === 'display');
  let out: { bytes: Uint8Array; mime: string } | null = null;
  if (pick) out = await store.get(`derivatives/${id}/${pick.variant}`);
  if (!out) {
    if (!servable(a, []) ) throw notFound();
    const orig = await store.get(a.original_key);
    if (!orig) throw new ApiError(503, 'storage_unavailable', 'Media not available');
    out = { bytes: stripMetadata(orig.bytes, a.mime), mime: a.mime };
  }
  return new Response(ctx.req.method === 'HEAD' ? null : out.bytes, {
    headers: {
      'Content-Type': out.mime,
      'Content-Length': String(out.bytes.length),
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': 'inline',
      'Referrer-Policy': 'no-referrer',
    },
  });
});

// =====================================================================
// Admin
// =====================================================================

async function assetView(ctx: Ctx, a: AssetRow, derivs?: Awaited<ReturnType<typeof derivativesFor>>, sources?: Map<string, any>, decisionCounts?: Map<string, number>) {
  const d = (derivs || (await derivativesFor(ctx.env, [a.id]))).get(a.id) || [];
  let source = null;
  if (a.source_id) {
    source = sources?.get(a.source_id) || (await ctx.env.DB.prepare('SELECT id, label, kind, url FROM sources WHERE id = ?').bind(a.source_id).first<any>());
  }
  const decided = decisionCounts
    ? decisionCounts.get(a.id) || 0
    : (await ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM review_decisions WHERE asset_id = ? AND undone_at IS NULL').bind(a.id).first<{ n: number }>())?.n || 0;
  return {
    id: a.id, media_type: a.media_type, mime: a.mime, bytes: a.bytes, width: a.width, height: a.height, sha256: a.sha256,
    origin: a.origin, source, source_ref: a.source_ref, taken_at: a.taken_at, caption: a.caption, review_state: a.review_state,
    favorite: !!a.favorite, visibility: a.visibility, contribution_id: a.contribution_id,
    derivatives: d.map((x) => ({ variant: x.variant, mime: x.mime, width: x.width, height: x.height })),
    image: await imageFor(ctx.env, a, d, a.caption, 'admin'),
    decisions: decided, created_at: a.created_at, updated_at: a.updated_at,
  };
}

function keyset(ctx: Ctx, def = 50, max = 200) {
  const limit = intParam(ctx.url.searchParams.get('limit'), def, 1, max);
  const cursor = ctx.url.searchParams.get('cursor');
  if (cursor && !/^[a-z]{3}_[0-9A-Z]{26}$/.test(cursor)) throw bad('invalid cursor', 'cursor');
  return { limit, cursor };
}

function page<T extends { id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  return { items, next_cursor: rows.length > limit ? items[items.length - 1].id : null };
}

route('GET', '/api/v1/admin/me', async (ctx) => json(await requireAdmin(ctx)));

route('GET', '/api/v1/admin/stats', async (ctx) => {
  await requireAdmin(ctx);
  const q = (sql: string) => ctx.env.DB.prepare(sql);
  const res = await ctx.env.DB.batch([
    q(`SELECT origin, review_state, visibility, COUNT(*) AS n FROM assets GROUP BY origin, review_state, visibility`),
    q(`SELECT status, COUNT(*) AS n FROM contributions GROUP BY status`),
    q(`SELECT COUNT(*) AS n FROM removal_requests WHERE status = 'open'`),
    q(`SELECT COUNT(*) AS n FROM songs WHERE hidden = 0`),
    q(`SELECT kind, COUNT(*) AS n FROM reactions GROUP BY kind`),
    q(`SELECT COUNT(*) AS n FROM reviewers WHERE revoked_at IS NULL`),
    q(`SELECT COUNT(*) AS n FROM assets a WHERE NOT EXISTS (SELECT 1 FROM derivatives d WHERE d.asset_id = a.id AND d.variant = 'display')`),
  ]);
  return json({
    assets: res[0].results, contributions: res[1].results, open_removal_requests: (res[2].results[0] as any).n,
    songs: (res[3].results[0] as any).n, reactions: res[4].results, active_reviewers: (res[5].results[0] as any).n,
    assets_without_display_derivative: (res[6].results[0] as any).n, storage_backend: mediaStore(ctx.env).backend,
    event_code_set: !!(await q("SELECT 1 AS x FROM secrets WHERE name = 'event_code_hash'").first()),
  });
});

route('GET', '/api/v1/admin/settings', async (ctx) => {
  await requireAdmin(ctx);
  return json(await getSettings(ctx));
});

route('PATCH', '/api/v1/admin/settings', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const patch = validateSettingsPatch(await readJson(ctx.req));
  const previous = await getSettings(ctx);
  const changes = patch.show_unreviewed_imports !== undefined && patch.show_unreviewed_imports !== previous.show_unreviewed_imports
    ? [ctx.env.DB.prepare("INSERT INTO slide_changes (slide_id, at) SELECT id, ? FROM assets WHERE origin = 'import' AND review_state IN ('unreviewed', 'unsure') AND visibility = 'visible'").bind(ctx.now)] : [];
  await ctx.env.DB.batch([...settingStatements(ctx.env, patch, admin.actor, ctx.now), ...changes, auditStmt(ctx.env, admin.actor, 'settings.update', null, patch, ctx.now)]);
  const rows = await ctx.env.DB.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const s: any = { ...DEFAULT_SETTINGS };
  for (const r of rows.results) if (r.key in s) s[r.key] = JSON.parse(r.value);
  return json(s);
});

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateCode(): string {
  const b = crypto.getRandomValues(new Uint8Array(8));
  const c = [...b].map((x) => CODE_ALPHABET[x % CODE_ALPHABET.length]).join('');
  return `MARK-${c.slice(0, 4)}-${c.slice(4)}`;
}

route('POST', '/api/v1/admin/event-code', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const b = await readJson(ctx.req);
  let code = generateCode();
  if (b.code !== undefined) {
    const c = cleanText(b.code, 'code', 40, { singleLine: true });
    if (!c || normalizeCode(c).length < 8) throw bad('code needs at least 8 letters or digits', 'code');
    code = c.toUpperCase();
  }
  const hash = await sha256Hex(`event:${normalizeCode(code)}`);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("INSERT INTO secrets (name, value, created_at) VALUES ('event_code_hash', ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, created_at = excluded.created_at").bind(hash, ctx.now),
    auditStmt(ctx.env, admin.actor, 'event_code.rotate', null, null, ctx.now),
  ]);
  return json({ code, share_url: `${origin(ctx)}/share?code=${encodeURIComponent(code)}` }, 201);
});

route('POST', '/api/v1/admin/emergency-stop', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const b = await readJson(ctx.req);
  const patch = { contributions_open: false, auto_publish: false, reactions_open: false, songs_open: false };
  const db = ctx.env.DB;
  // Pause first, in its own transaction, so guest activity stops even if anything after this fails.
  await db.batch([...settingStatements(ctx.env, patch, admin.actor, ctx.now), auditStmt(ctx.env, admin.actor, 'emergency_stop', null, b, ctx.now)]);
  let hidden: string[] = [];
  if (b.hide_live === true) {
    // Set-based: a fixed number of queries however many contributions are in the live lane.
    const res = await db.batch([
      db.prepare("SELECT id FROM contributions WHERE status = 'live' AND live_until > ?1").bind(ctx.now),
      db.prepare("INSERT INTO slide_changes (slide_id, at) SELECT id, ?2 FROM contributions WHERE status = 'live' AND live_until > ?1").bind(ctx.now, ctx.now),
      db.prepare("UPDATE contributions SET status = 'hidden', updated_at = ?2 WHERE status = 'live' AND live_until > ?1").bind(ctx.now, ctx.now),
    ]);
    hidden = (res[0].results as { id: string }[]).map((r) => r.id);
  }
  return json({ ok: true, settings: patch, hidden });
});

// --- sources ---

route('POST', '/api/v1/admin/sources', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const b = await readJson(ctx.req);
  const label = cleanText(b.label, 'label', 200, { required: true, singleLine: true })!;
  const kind = String(b.kind || 'other');
  if (!['facebook', 'instagram', 'google_photos', 'upload', 'other'].includes(kind)) throw bad('invalid kind', 'kind');
  const url = cleanHttpsUrl(b.url, 'url');
  const notes = cleanText(b.notes, 'notes', 2000);
  const id = newId('src');
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('INSERT INTO sources (id, label, kind, url, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, label, kind, url, notes, ctx.now),
    auditStmt(ctx.env, admin.actor, 'source.create', id, { label, kind }, ctx.now),
  ]);
  return json({ id, label, kind, url, notes, created_at: ctx.now }, 201);
});

route('GET', '/api/v1/admin/sources', async (ctx) => {
  await requireAdmin(ctx);
  const r = await ctx.env.DB.prepare('SELECT s.*, (SELECT COUNT(*) FROM assets a WHERE a.source_id = s.id) AS asset_count FROM sources s ORDER BY created_at').all();
  return json({ items: r.results });
});

// --- media ---

route('POST', '/api/v1/admin/media', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const ct = ctx.req.headers.get('content-type') || '';
  if (!ct.startsWith('multipart/form-data')) throw new ApiError(400, 'bad_request', 'Use multipart/form-data');
  const len = Number(ctx.req.headers.get('content-length') || '0');
  if (len > MAX_ADMIN_UPLOAD + 256 * 1024) throw new ApiError(413, 'payload_too_large', 'File is over 60 MB');
  const form = await ctx.req.formData();
  const f = form.get('file');
  if (!f || typeof f === 'string') throw bad('file is required', 'file');
  const file = f as File;
  let meta: Record<string, any> = {};
  const metaRaw = form.get('meta');
  if (typeof metaRaw === 'string' && metaRaw.trim()) {
    try { meta = JSON.parse(metaRaw); } catch { throw bad('meta must be JSON', 'meta'); }
  }
  const clean: Record<string, any> = {
    source_id: meta.source_id ? String(meta.source_id) : null,
    source_ref: cleanText(meta.source_ref, 'source_ref', 300, { singleLine: true }),
    caption: cleanText(meta.caption, 'caption', 300, { singleLine: true }),
    taken_at: meta.taken_at ? isoOrThrow(meta.taken_at, 'taken_at') : null,
  };
  if (clean.source_id && !(await ctx.env.DB.prepare('SELECT 1 AS x FROM sources WHERE id = ?').bind(clean.source_id).first())) throw bad('unknown source_id', 'source_id');
  let decision: string | null = null;
  if (meta.review_state !== undefined) {
    if (!['unreviewed', 'approved', 'set_aside', 'unsure'].includes(meta.review_state)) throw bad('invalid review_state', 'review_state');
    decision = meta.review_state === 'approved' ? (meta.favorite ? 'favorite' : 'approve') : meta.review_state === 'unreviewed' ? null : meta.review_state;
  }
  // dedupe before storing
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha = await sha256Hex(bytes);
  const dup = await ctx.env.DB.prepare("SELECT * FROM assets WHERE sha256 = ? AND origin = 'import'").bind(sha).first<AssetRow>();
  if (dup) return json({ ...(await assetView(ctx, dup)), duplicate: true }, 200);
  const up = await storeUpload(ctx, new File([bytes], file.name || 'upload', { type: file.type }), { origin: 'import', maxBytes: MAX_ADMIN_UPLOAD, allowVideo: true, meta: clean });
  const stmts = [up.stmt, auditStmt(ctx.env, admin.actor, 'media.import', up.assetId, { source_id: clean.source_id, source_ref: clean.source_ref }, ctx.now)];
  if (decision) {
    stmts.push(
      ctx.env.DB.prepare('INSERT INTO review_decisions (id, asset_id, actor, reviewer_id, decision, created_at) VALUES (?, ?, ?, NULL, ?, ?)').bind(newId('dec'), up.assetId, admin.actor, decision, ctx.now),
      ctx.env.DB.prepare(RECOMPUTE_SQL).bind(up.assetId, ctx.now),
      changeStmt(ctx.env, up.assetId, ctx.now),
    );
  }
  await ctx.env.DB.batch(stmts);
  const a = await ctx.env.DB.prepare('SELECT * FROM assets WHERE id = ?').bind(up.assetId).first<AssetRow>();
  return json({ ...(await assetView(ctx, a!)), duplicate: false }, 201);
});

function isoOrThrow(v: unknown, field: string): string {
  const d = new Date(String(v));
  if (isNaN(d.getTime())) throw bad(`${field} must be an ISO date`, field);
  return d.toISOString();
}

route('GET', '/api/v1/admin/media', async (ctx) => {
  await requireAdmin(ctx);
  const { limit, cursor } = keyset(ctx);
  const p = ctx.url.searchParams;
  const where: string[] = [];
  const binds: unknown[] = [];
  const eq = (col: string, name: string, allowed: string[]) => {
    const v = p.get(name);
    if (v === null) return;
    if (!allowed.includes(v)) throw bad(`invalid ${name}`, name);
    where.push(`a.${col} = ?`);
    binds.push(v);
  };
  eq('review_state', 'review_state', ['unreviewed', 'approved', 'set_aside', 'unsure']);
  eq('visibility', 'visibility', ['visible', 'hidden']);
  eq('origin', 'origin', ['import', 'guest']);
  if (p.get('source_id')) { where.push('a.source_id = ?'); binds.push(p.get('source_id')); }
  if (p.get('favorite') !== null) { where.push('a.favorite = ?'); binds.push(p.get('favorite') === 'true' ? 1 : 0); }
  if (p.get('has_derivative') !== null) where.push(`${p.get('has_derivative') === 'true' ? '' : 'NOT '}EXISTS (SELECT 1 FROM derivatives d WHERE d.asset_id = a.id AND d.variant = 'display')`);
  if (cursor) { where.push('a.id < ?'); binds.push(cursor); }
  const rows = await ctx.env.DB.prepare(`SELECT a.* FROM assets a ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT ?`).bind(...binds, limit + 1).all<AssetRow>();
  const pg = page(rows.results, limit);
  const derivs = await derivativesFor(ctx.env, pg.items.map((a) => a.id));
  const [srcRows, decRows] = await ctx.env.DB.batch([
    ctx.env.DB.prepare('SELECT id, label, kind, url FROM sources'),
    ctx.env.DB.prepare(`SELECT asset_id, COUNT(*) AS n FROM review_decisions WHERE undone_at IS NULL AND asset_id IN (SELECT a.id FROM assets a ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT ?) GROUP BY asset_id`).bind(...binds, limit + 1),
  ]);
  const sources = new Map((srcRows.results as any[]).map((s) => [s.id, s]));
  const decisionCounts = new Map((decRows.results as any[]).map((d) => [d.asset_id, d.n]));
  const items = [];
  for (const a of pg.items) items.push(await assetView(ctx, a, derivs, sources, decisionCounts));
  return json({ items, next_cursor: pg.next_cursor });
});

async function loadAsset(ctx: Ctx): Promise<AssetRow> {
  const a = await ctx.env.DB.prepare('SELECT * FROM assets WHERE id = ?').bind(ctx.params.id).first<AssetRow>();
  if (!a) throw notFound('No such asset');
  return a;
}

route('GET', '/api/v1/admin/media/:id', async (ctx) => {
  await requireAdmin(ctx);
  return json(await assetView(ctx, await loadAsset(ctx)));
});

route('PATCH', '/api/v1/admin/media/:id', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const a = await loadAsset(ctx);
  const b = await readJson(ctx.req);
  const stmts: D1PreparedStatement[] = [];
  const sets: string[] = [];
  const binds: unknown[] = [];
  if ('caption' in b) { sets.push('caption = ?'); binds.push(cleanText(b.caption, 'caption', 300, { singleLine: true })); }
  if ('taken_at' in b) { sets.push('taken_at = ?'); binds.push(b.taken_at ? isoOrThrow(b.taken_at, 'taken_at') : null); }
  if ('visibility' in b) {
    if (!['visible', 'hidden'].includes(b.visibility as string)) throw bad('invalid visibility', 'visibility');
    sets.push('visibility = ?'); binds.push(b.visibility);
    if (b.visibility === 'hidden') stmts.push(ctx.env.DB.prepare('DELETE FROM review_leases WHERE asset_id = ?').bind(a.id));
  }
  if (sets.length) stmts.push(ctx.env.DB.prepare(`UPDATE assets SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...binds, ctx.now, a.id));
  if ('review_state' in b || 'favorite' in b) {
    const state = (b.review_state as string) ?? a.review_state;
    const fav = 'favorite' in b ? bool(b.favorite, 'favorite') : !!a.favorite;
    if (!['unreviewed', 'approved', 'set_aside', 'unsure'].includes(state)) throw bad('invalid review_state', 'review_state');
    if (fav && state !== 'approved' && 'review_state' in b) throw bad('favorite requires review_state approved', 'favorite');
    const finalState = fav ? 'approved' : state;
    const decision = finalState === 'approved' ? (fav ? 'favorite' : 'approve') : finalState === 'unreviewed' ? 'reset' : finalState;
    stmts.push(
      ctx.env.DB.prepare('INSERT INTO review_decisions (id, asset_id, actor, reviewer_id, decision, created_at) VALUES (?, ?, ?, NULL, ?, ?)').bind(newId('dec'), a.id, admin.actor, decision, ctx.now),
      ctx.env.DB.prepare(RECOMPUTE_SQL).bind(a.id, ctx.now),
    );
  }
  if (!stmts.length) throw bad('nothing to update');
  stmts.push(changeStmt(ctx.env, a.id, ctx.now), auditStmt(ctx.env, admin.actor, 'media.update', a.id, b, ctx.now));
  if (a.contribution_id) stmts.push(changeStmt(ctx.env, a.contribution_id, ctx.now));
  await ctx.env.DB.batch(stmts);
  return json(await assetView(ctx, await loadAsset(ctx)));
});

route('POST', '/api/v1/admin/media/:id/hide', async (ctx) => {
  const admin = await requireAdmin(ctx);
  await hideTarget(ctx, 'asset', ctx.params.id, admin.actor);
  return json(await assetView(ctx, await loadAsset(ctx)));
});

route('POST', '/api/v1/admin/media/:id/unhide', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const a = await loadAsset(ctx);
  const stmts = [
    ctx.env.DB.prepare("UPDATE assets SET visibility = 'visible', updated_at = ? WHERE id = ?").bind(ctx.now, a.id),
    changeStmt(ctx.env, a.id, ctx.now),
    auditStmt(ctx.env, admin.actor, 'asset.unhide', a.id, null, ctx.now),
  ];
  if (a.contribution_id) stmts.push(changeStmt(ctx.env, a.contribution_id, ctx.now));
  await ctx.env.DB.batch(stmts);
  return json(await assetView(ctx, await loadAsset(ctx)));
});

route('GET', '/api/v1/admin/media/:id/original', async (ctx) => {
  await requireAdmin(ctx);
  const a = await loadAsset(ctx);
  const o = await mediaStore(ctx.env).get(a.original_key);
  if (!o) throw new ApiError(503, 'storage_unavailable', 'Original not available');
  return new Response(o.bytes, { headers: { 'Content-Type': a.mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename="${a.id}"` } });
});

route('PUT', '/api/v1/admin/media/:id/derivatives/:variant', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const a = await loadAsset(ctx);
  const variant = ctx.params.variant;
  if (!['display', 'thumb'].includes(variant)) throw bad('variant must be display or thumb', 'variant');
  const len = Number(ctx.req.headers.get('content-length') || '0');
  if (len > 20 * 1024 * 1024) throw new ApiError(413, 'payload_too_large', 'Derivative over 20 MB');
  const bytes = new Uint8Array(await ctx.req.arrayBuffer());
  if (bytes.length > 20 * 1024 * 1024) throw new ApiError(413, 'payload_too_large', 'Derivative over 20 MB');
  const s = sniff(bytes);
  if (!s || !WEB_IMAGE.includes(s.mime)) throw new ApiError(415, 'unsupported_media_type', 'Derivatives must be JPEG, PNG or WebP');
  const clean = stripMetadata(bytes, s.mime);
  const dims = dimensions(clean, s.mime);
  const hw = Number(ctx.req.headers.get('X-Width')) || dims.width;
  const hh = Number(ctx.req.headers.get('X-Height')) || dims.height;
  const key = `derivatives/${a.id}/${variant}`;
  await mediaStore(ctx.env).put(key, clean, s.mime);
  const stmts = [
    ctx.env.DB.prepare(`INSERT INTO derivatives (asset_id, variant, key, mime, width, height, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(asset_id, variant) DO UPDATE SET key = excluded.key, mime = excluded.mime, width = excluded.width, height = excluded.height, bytes = excluded.bytes, created_at = excluded.created_at`)
      .bind(a.id, variant, key, s.mime, hw, hh, clean.length, ctx.now),
    changeStmt(ctx.env, a.id, ctx.now),
    auditStmt(ctx.env, admin.actor, 'media.derivative', a.id, { variant, bytes: clean.length }, ctx.now),
  ];
  if (a.contribution_id) stmts.push(changeStmt(ctx.env, a.contribution_id, ctx.now));
  await ctx.env.DB.batch(stmts);
  return json(await assetView(ctx, a), 200);
});

// --- contributions ---

route('GET', '/api/v1/admin/contributions', async (ctx) => {
  await requireAdmin(ctx);
  const { limit, cursor } = keyset(ctx);
  const status = ctx.url.searchParams.get('status');
  if (status && !['live', 'pending', 'hidden'].includes(status)) throw bad('invalid status', 'status');
  const where = [status ? 'c.status = ?' : null, cursor ? 'c.id < ?' : null].filter(Boolean);
  const binds = [status, cursor].filter(Boolean);
  const rows = await ctx.env.DB.prepare(
    `SELECT c.*, (SELECT COUNT(*) FROM removal_requests r WHERE r.target_id = c.id AND r.status = 'open') AS open_removal_requests
     FROM contributions c ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.id DESC LIMIT ?`,
  ).bind(...binds, limit + 1).all<any>();
  const pg = page(rows.results, limit);
  const assetIds = pg.items.map((c) => c.asset_id).filter(Boolean) as string[];
  const assets = new Map<string, AssetRow>();
  for (let i = 0; i < assetIds.length; i += 90) {
    const chunk = assetIds.slice(i, i + 90);
    const res = await ctx.env.DB.prepare(`SELECT * FROM assets WHERE id IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).all<AssetRow>();
    for (const a of res.results) assets.set(a.id, a);
  }
  const derivs = await derivativesFor(ctx.env, assetIds.length <= 90 ? assetIds : undefined);
  const items = [];
  for (const c of pg.items) {
    const a = c.asset_id ? assets.get(c.asset_id) : undefined;
    items.push({
      id: c.id, status: c.status, display_name: c.display_name, memory_text: c.memory_text, caption: c.caption, asset_id: c.asset_id,
      image: a ? await imageFor(ctx.env, a, derivs.get(a.id), c.caption, 'admin') : null,
      live_until: c.live_until, created_at: c.created_at, open_removal_requests: c.open_removal_requests,
    });
  }
  return json({ items, next_cursor: pg.next_cursor });
});

route('PATCH', '/api/v1/admin/contributions/:id', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const b = await readJson(ctx.req);
  const c = await ctx.env.DB.prepare('SELECT id, asset_id FROM contributions WHERE id = ?').bind(ctx.params.id).first<{ id: string; asset_id: string | null }>();
  if (!c) throw notFound('No such contribution');
  const status = String(b.status || '');
  if (!['live', 'pending', 'hidden'].includes(status)) throw bad('status must be live, pending or hidden', 'status');
  const s = await getSettings(ctx);
  const relive = b.relive === true;
  const stmts = [
    relive && status === 'live'
      ? ctx.env.DB.prepare('UPDATE contributions SET status = ?, live_until = ?, updated_at = ? WHERE id = ?').bind(status, new Date(Date.now() + s.live_priority_seconds * 1000).toISOString(), ctx.now, c.id)
      : ctx.env.DB.prepare('UPDATE contributions SET status = ?, updated_at = ? WHERE id = ?').bind(status, ctx.now, c.id),
    changeStmt(ctx.env, c.id, ctx.now),
    auditStmt(ctx.env, admin.actor, 'contribution.update', c.id, { status, relive }, ctx.now),
  ];
  if (status !== 'hidden' && c.asset_id) stmts.push(ctx.env.DB.prepare("UPDATE assets SET visibility = 'visible', updated_at = ? WHERE id = ?").bind(ctx.now, c.asset_id));
  await ctx.env.DB.batch(stmts);
  return json(await contributionView(ctx, c.id, 'admin'));
});

// --- removal requests ---

route('GET', '/api/v1/admin/removal-requests', async (ctx) => {
  await requireAdmin(ctx);
  const { limit, cursor } = keyset(ctx);
  const status = ctx.url.searchParams.get('status') || 'open';
  if (!['open', 'withdrawn', 'actioned', 'dismissed', 'all'].includes(status)) throw bad('invalid status', 'status');
  const where = [status !== 'all' ? 'status = ?' : null, cursor ? 'id < ?' : null].filter(Boolean);
  const binds = [status !== 'all' ? status : null, cursor].filter(Boolean);
  const rows = await ctx.env.DB.prepare(`SELECT id, target_type, target_id, reason, status, created_at, resolved_at, resolved_by FROM removal_requests ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`).bind(...binds, limit + 1).all<any>();
  return json(page(rows.results, limit));
});

route('PATCH', '/api/v1/admin/removal-requests/:id', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const b = await readJson(ctx.req);
  const status = String(b.status || '');
  if (!['actioned', 'dismissed'].includes(status)) throw bad('status must be actioned or dismissed', 'status');
  const r = await ctx.env.DB.prepare('SELECT * FROM removal_requests WHERE id = ?').bind(ctx.params.id).first<any>();
  if (!r) throw notFound('No such request');
  if (b.hide_target === true) await hideTarget(ctx, r.target_type, r.target_id, admin.actor);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('UPDATE removal_requests SET status = ?, resolved_at = ?, resolved_by = ? WHERE id = ?').bind(status, ctx.now, admin.actor, r.id),
    auditStmt(ctx.env, admin.actor, 'removal_request.resolve', r.target_id, { request_id: r.id, status, hide_target: b.hide_target === true }, ctx.now),
  ]);
  return json({ ...r, visitor_hash: undefined, status, resolved_at: ctx.now, resolved_by: admin.actor });
});

// --- songs ---

route('GET', '/api/v1/admin/songs', async (ctx) => {
  await requireAdmin(ctx);
  return json({ groups: await songGroups(ctx, true) });
});

route('PATCH', '/api/v1/admin/songs/:id', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const b = await readJson(ctx.req);
  const hidden = bool(b.hidden, 'hidden');
  const r = await ctx.env.DB.prepare('UPDATE songs SET hidden = ? WHERE id = ?').bind(hidden ? 1 : 0, ctx.params.id).run();
  if (!r.meta.changes) throw notFound('No such song');
  await auditStmt(ctx.env, admin.actor, 'song.update', ctx.params.id, { hidden }, ctx.now).run();
  return json({ id: ctx.params.id, hidden });
});

route('GET', '/api/v1/admin/songs/export', async (ctx) => {
  await requireAdmin(ctx);
  const format = ctx.url.searchParams.get('format') || 'csv';
  const groups = await songGroups(ctx, false);
  const stamp = ctx.now.slice(0, 10);
  if (format === 'json') {
    return new Response(JSON.stringify({ exported_at: ctx.now, groups }, null, 2), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="mark-playlist-${stamp}.json"`, 'Cache-Control': 'no-store' } });
  }
  if (format !== 'csv') throw bad('format must be csv or json', 'format');
  const esc = (v: unknown) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection guard
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = ['group_key,title,artist,count,urls,contributors,stories,first_suggested_at'];
  for (const g of groups) {
    lines.push([
      g.group_key, g.title, g.artist, g.count, g.urls.join(' '),
      g.suggestions.map((s: any) => s.contributor_name).filter(Boolean).join('; '),
      g.suggestions.map((s: any) => s.story).filter(Boolean).join(' | '),
      g.first_suggested_at,
    ].map(esc).join(','));
  }
  return new Response(lines.join('\n') + '\n', { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="mark-playlist-${stamp}.csv"`, 'Cache-Control': 'no-store' } });
});

// --- reviewers ---

route('POST', '/api/v1/admin/reviewers', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const b = await readJson(ctx.req);
  const name = cleanText(b.name, 'name', 80, { required: true, singleLine: true })!;
  const token = `rv_${randomToken(24)}`;
  const id = newId('rvw');
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('INSERT INTO reviewers (id, name, token_hash, created_at, created_by) VALUES (?, ?, ?, ?, ?)').bind(id, name, await sha256Hex(`reviewer:${token}`), ctx.now, admin.actor),
    auditStmt(ctx.env, admin.actor, 'reviewer.create', id, { name }, ctx.now),
  ]);
  return json({ reviewer: { id, name, created_at: ctx.now }, token, invite_url: `${origin(ctx)}/review#t=${token}` }, 201);
});

route('GET', '/api/v1/admin/reviewers', async (ctx) => {
  await requireAdmin(ctx);
  const r = await ctx.env.DB.prepare(`SELECT r.id, r.name, r.created_at, r.revoked_at, r.last_seen_at,
     (SELECT COUNT(*) FROM review_decisions d WHERE d.reviewer_id = r.id AND d.undone_at IS NULL) AS decided
     FROM reviewers r ORDER BY r.created_at`).all();
  return json({ items: r.results, progress: await progress(ctx) });
});

route('DELETE', '/api/v1/admin/reviewers/:id', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const r = await ctx.env.DB.prepare('UPDATE reviewers SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?').bind(ctx.now, ctx.params.id).run();
  if (!r.meta.changes) throw notFound('No such reviewer');
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('DELETE FROM review_leases WHERE reviewer_id = ?').bind(ctx.params.id),
    auditStmt(ctx.env, admin.actor, 'reviewer.revoke', ctx.params.id, null, ctx.now),
  ]);
  return json({ id: ctx.params.id, revoked: true });
});

route('POST', '/api/v1/admin/review/release-leases', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const r = await ctx.env.DB.prepare('DELETE FROM review_leases').run();
  await auditStmt(ctx.env, admin.actor, 'review.release_leases', null, { released: r.meta.changes }, ctx.now).run();
  return json({ released: r.meta.changes });
});

// --- api keys ---

route('POST', '/api/v1/admin/api-keys', async (ctx) => {
  const admin = await requireAdmin(ctx);
  if (admin.via === 'key') throw forbidden('API keys cannot create API keys; sign in as the owner');
  const b = await readJson(ctx.req);
  const label = cleanText(b.label, 'label', 80, { required: true, singleLine: true })!;
  const key = `adm_${randomToken(32)}`;
  const id = newId('key');
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('INSERT INTO api_keys (id, label, key_hash, created_at, created_by) VALUES (?, ?, ?, ?, ?)').bind(id, label, await sha256Hex(`apikey:${key}`), ctx.now, admin.actor),
    auditStmt(ctx.env, admin.actor, 'api_key.create', id, { label }, ctx.now),
  ]);
  return json({ id, label, key, created_at: ctx.now }, 201);
});

route('GET', '/api/v1/admin/api-keys', async (ctx) => {
  await requireAdmin(ctx);
  const r = await ctx.env.DB.prepare('SELECT id, label, created_at, created_by, revoked_at, last_used_at FROM api_keys ORDER BY created_at').all();
  return json({ items: r.results });
});

route('DELETE', '/api/v1/admin/api-keys/:id', async (ctx) => {
  const admin = await requireAdmin(ctx);
  const r = await ctx.env.DB.prepare('UPDATE api_keys SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?').bind(ctx.now, ctx.params.id).run();
  if (!r.meta.changes) throw notFound('No such key');
  await auditStmt(ctx.env, admin.actor, 'api_key.revoke', ctx.params.id, null, ctx.now).run();
  return json({ id: ctx.params.id, revoked: true });
});

// --- audit ---

route('GET', '/api/v1/admin/audit', async (ctx) => {
  await requireAdmin(ctx);
  const { limit, cursor } = keyset(ctx, 100, 500);
  const rows = await ctx.env.DB.prepare(`SELECT id, at, actor, action, target, details FROM audit_log ${cursor ? 'WHERE id < ?' : ''} ORDER BY id DESC LIMIT ?`).bind(...(cursor ? [cursor] : []), limit + 1).all<any>();
  const pg = page(rows.results.map((r) => ({ ...r, details: r.details ? JSON.parse(r.details) : null })), limit);
  return json(pg);
});

export type { Admin };
