import type { Ctx, Env } from './env.ts';
import { ApiError, b64urlDecode, forbidden, hmacHex, json, newId, randomToken, sha256Hex, timingSafeEqual, unauthorized } from './http.ts';

// ---------------- settings ----------------

export const DEFAULT_SETTINGS = {
  site_mode: 'holding' as 'holding' | 'open' | 'closed',
  event_mode: 'pre_event' as 'pre_event' | 'live' | 'post_event',
  contributions_open: false,
  auto_publish: true,
  songs_open: true,
  reactions_open: true,
  live_priority_seconds: 300,
  slide_duration_ms: 8000,
  memory_slide_duration_ms: 12000,
  transition_ms: 1200,
  poll_interval_ms: 5000,
  removal_auto_hide_threshold: 0,
};
export type Settings = typeof DEFAULT_SETTINGS;

const ENUMS: Record<string, string[]> = {
  site_mode: ['holding', 'open', 'closed'],
  event_mode: ['pre_event', 'live', 'post_event'],
};
const INT_RANGES: Record<string, [number, number]> = {
  live_priority_seconds: [0, 86400],
  slide_duration_ms: [1000, 120000],
  memory_slide_duration_ms: [1000, 300000],
  transition_ms: [0, 10000],
  poll_interval_ms: [2000, 60000],
  removal_auto_hide_threshold: [0, 1000],
};

const settingsCache = new WeakMap<Request, Settings>();

export async function getSettings(ctx: Ctx): Promise<Settings> {
  const hit = settingsCache.get(ctx.req);
  if (hit) return hit;
  const rows = await ctx.env.DB.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const s: Settings = { ...DEFAULT_SETTINGS };
  for (const r of rows.results) {
    if (r.key in s) {
      try {
        (s as Record<string, unknown>)[r.key] = JSON.parse(r.value);
      } catch {
        /* keep default */
      }
    }
  }
  settingsCache.set(ctx.req, s);
  return s;
}

export function validateSettingsPatch(patch: Record<string, unknown>): Partial<Settings> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_SETTINGS)) throw new ApiError(400, 'validation_failed', `Unknown setting ${k}`, { field: k });
    const def = (DEFAULT_SETTINGS as Record<string, unknown>)[k];
    if (ENUMS[k]) {
      if (typeof v !== 'string' || !ENUMS[k].includes(v)) throw new ApiError(400, 'validation_failed', `${k} must be one of ${ENUMS[k].join(', ')}`, { field: k });
    } else if (typeof def === 'boolean') {
      if (typeof v !== 'boolean') throw new ApiError(400, 'validation_failed', `${k} must be boolean`, { field: k });
    } else if (typeof def === 'number') {
      const [min, max] = INT_RANGES[k];
      if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new ApiError(400, 'validation_failed', `${k} must be an integer ${min}-${max}`, { field: k });
    }
    out[k] = v;
  }
  return out as Partial<Settings>;
}

export function settingStatements(env: Env, patch: Partial<Settings>, actor: string, now: string): D1PreparedStatement[] {
  return Object.entries(patch).map(([k, v]) =>
    env.DB.prepare('INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by').bind(k, JSON.stringify(v), now, actor),
  );
}

// ---------------- server secrets ----------------

const secretCache = new Map<string, string>();

/** Server-generated secret, created on first use and kept in D1 (no deploy-time secrets needed). */
export async function serverSecret(env: Env, name: 'signing_key' | 'hash_salt'): Promise<string> {
  const c = secretCache.get(name);
  if (c) return c;
  await env.DB.prepare('INSERT OR IGNORE INTO secrets (name, value, created_at) VALUES (?, ?, ?)').bind(name, randomToken(32), new Date().toISOString()).run();
  const row = await env.DB.prepare('SELECT value FROM secrets WHERE name = ?').bind(name).first<{ value: string }>();
  if (!row) throw new ApiError(500, 'internal', 'secret unavailable');
  secretCache.set(name, row.value);
  return row.value;
}

export async function keyedHash(env: Env, value: string): Promise<string> {
  return (await hmacHex(await serverSecret(env, 'hash_salt'), value)).slice(0, 40);
}

// ---------------- audit, changes ----------------

export function auditStmt(env: Env, actor: string, action: string, target: string | null, details: unknown, now: string): D1PreparedStatement {
  return env.DB.prepare('INSERT INTO audit_log (id, at, actor, action, target, details) VALUES (?, ?, ?, ?, ?, ?)').bind(newId('aud'), now, actor, action, target, details === undefined ? null : JSON.stringify(details));
}

export function changeStmt(env: Env, slideId: string, now: string): D1PreparedStatement {
  return env.DB.prepare('INSERT INTO slide_changes (slide_id, at) VALUES (?, ?)').bind(slideId, now);
}

// ---------------- rate limiting ----------------

/** Fixed-window limiter stored in D1. */
export async function rateLimit(env: Env, bucket: string, limit: number, windowSec: number): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);
  const start = nowSec - (nowSec % windowSec);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT(bucket) DO UPDATE SET
       count = CASE WHEN rate_limits.window_start = excluded.window_start THEN rate_limits.count + 1 ELSE 1 END,
       window_start = excluded.window_start
     RETURNING count`,
  ).bind(bucket, start).first<{ count: number }>();
  if (row && row.count > limit) {
    const retry = start + windowSec - nowSec;
    throw new ApiError(429, 'rate_limited', 'Too many requests, please wait a moment', { retry_after: retry }, { 'Retry-After': String(retry) });
  }
}

const memLimiter = new Map<string, number>();
/** In-isolate limiter for hot read paths (no D1 writes). Approximate by design. */
export function softLimit(key: string, minIntervalMs: number) {
  const now = Date.now();
  const last = memLimiter.get(key) || 0;
  if (now - last < minIntervalMs) throw new ApiError(429, 'rate_limited', 'Polling too fast', { retry_after: 2 }, { 'Retry-After': '2' });
  memLimiter.set(key, now);
  if (memLimiter.size > 5000) memLimiter.clear();
}

// ---------------- idempotency ----------------

export async function idempotent(ctx: Ctx, actorKey: string, fn: () => Promise<Response>): Promise<Response> {
  const raw = ctx.req.headers.get('Idempotency-Key');
  if (!raw) return fn();
  if (raw.length > 100) throw new ApiError(400, 'bad_request', 'Idempotency-Key too long');
  const key = await sha256Hex(`${ctx.req.method} ${ctx.url.pathname} ${actorKey} ${raw}`);
  const db = ctx.env.DB;
  // Claim the key atomically before doing any work; status 0 means "in progress".
  const claim = await db.prepare("INSERT OR IGNORE INTO idempotency (key, status, body, created_at) VALUES (?, 0, '', ?)").bind(key, ctx.now).run();
  if (!claim.meta.changes) {
    const prior = await db.prepare('SELECT status, body FROM idempotency WHERE key = ?').bind(key).first<{ status: number; body: string }>();
    if (prior && prior.status > 0) {
      return new Response(prior.body, { status: prior.status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Idempotent-Replay': 'true', 'Cache-Control': 'no-store' } });
    }
    throw new ApiError(409, 'conflict', 'The same request is still being processed; retry shortly', { retry_after: 1 }, { 'Retry-After': '1' });
  }
  let res: Response;
  try {
    res = await fn();
  } catch (e) {
    await db.prepare('DELETE FROM idempotency WHERE key = ? AND status = 0').bind(key).run();
    throw e;
  }
  if (res.ok) {
    const body = await res.clone().text();
    await db.prepare('UPDATE idempotency SET status = ?, body = ? WHERE key = ?').bind(res.status, body, key).run();
  } else {
    await db.prepare('DELETE FROM idempotency WHERE key = ? AND status = 0').bind(key).run();
  }
  return res;
}

// ---------------- auth ----------------

export interface Admin {
  actor: string;
  via: 'access' | 'key' | 'dev';
}

export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Wrong event codes allowed per network per 10 minutes. A whole venue can share one address. */
const CODE_FAILURES_PER_WINDOW = 150;

export async function checkEventCode(ctx: Ctx): Promise<boolean> {
  const code = ctx.req.headers.get('X-Event-Code') || ctx.url.searchParams.get('code');
  if (!code) return false;
  const bucket = `codefail:${ctx.ipHash}`;
  const now = Math.floor(Date.now() / 1000);
  const start = now - now % 600;
  const attempts = await ctx.env.DB.prepare(
    'SELECT count FROM rate_limits WHERE bucket = ? AND window_start = ?'
  ).bind(bucket, start).first<{ count: number }>();
  if (attempts && attempts.count >= CODE_FAILURES_PER_WINDOW) {
    const retry = start + 600 - now;
    throw new ApiError(429, 'rate_limited', 'Too many requests, please wait a moment', { retry_after: retry }, { 'Retry-After': String(retry) });
  }
  const row = await ctx.env.DB.prepare("SELECT value FROM secrets WHERE name = 'event_code_hash'").first<{ value: string }>();
  if (!row) return false;
  const h = await sha256Hex(`event:${normalizeCode(code)}`);
  if (timingSafeEqual(h, row.value)) return true;
  await rateLimit(ctx.env, bucket, CODE_FAILURES_PER_WINDOW, 600);
  return false;
}

/** Guest access. Admins pass too. `write` additionally requires site_mode=open. */
export async function requireGuest(ctx: Ctx, opts: { write?: boolean } = {}): Promise<{ admin: Admin | null; settings: Settings }> {
  const settings = await getSettings(ctx);
  const admin = await optionalAdmin(ctx);
  if (admin) return { admin, settings };
  if (settings.site_mode === 'holding') throw new ApiError(404, 'site_not_open', 'The site is not open yet');
  if (!(await checkEventCode(ctx))) throw unauthorized('Event code missing or invalid');
  if (opts.write && settings.site_mode !== 'open') throw new ApiError(409, 'contributions_closed', 'The site is read-only now');
  return { admin: null, settings };
}

export function requireVisitor(ctx: Ctx): string {
  if (!ctx.visitorHash) throw new ApiError(400, 'bad_request', 'X-Visitor-Id header is required');
  return ctx.visitorHash;
}

export interface Reviewer {
  id: string;
  name: string;
}

export async function requireReviewer(ctx: Ctx): Promise<Reviewer> {
  const auth = ctx.req.headers.get('Authorization') || '';
  const m = auth.match(/^Bearer (rv_[A-Za-z0-9_-]{20,})$/);
  if (!m) throw unauthorized('Reviewer link missing or invalid');
  const hash = await sha256Hex(`reviewer:${m[1]}`);
  const r = await ctx.env.DB.prepare('SELECT id, name, revoked_at FROM reviewers WHERE token_hash = ?').bind(hash).first<{ id: string; name: string; revoked_at: string | null }>();
  if (!r) throw unauthorized('Reviewer link missing or invalid');
  if (r.revoked_at) throw forbidden('This review link has been turned off');
  return { id: r.id, name: r.name };
}

export async function requireAdmin(ctx: Ctx): Promise<Admin> {
  const a = await optionalAdmin(ctx);
  if (!a) throw unauthorized('Administrator sign-in required');
  return a;
}

const adminCache = new WeakMap<Request, Admin | null>();

export async function optionalAdmin(ctx: Ctx): Promise<Admin | null> {
  if (adminCache.has(ctx.req)) return adminCache.get(ctx.req)!;
  const a = await resolveAdmin(ctx);
  adminCache.set(ctx.req, a);
  return a;
}

async function resolveAdmin(ctx: Ctx): Promise<Admin | null> {
  const { env, req } = ctx;
  if (env.ENVIRONMENT === 'development' && req.headers.get('X-Dev-Admin') === '1') return { actor: 'admin:dev@localhost', via: 'dev' };
  const auth = req.headers.get('Authorization') || '';
  const km = auth.match(/^Bearer (adm_[A-Za-z0-9_-]{20,})$/);
  if (km) {
    const hash = await sha256Hex(`apikey:${km[1]}`);
    const k = await env.DB.prepare('SELECT id, revoked_at FROM api_keys WHERE key_hash = ?').bind(hash).first<{ id: string; revoked_at: string | null }>();
    if (!k || k.revoked_at) throw unauthorized('API key invalid or revoked');
    return { actor: `key:${k.id}`, via: 'key' };
  }
  const jwt = req.headers.get('Cf-Access-Jwt-Assertion') || cookie(req, 'CF_Authorization');
  if (jwt && env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD) {
    const email = await verifyAccessJwt(jwt, env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD.split(',').map((s) => s.trim()));
    if (!email) return null;
    const allow = (env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (allow.length && !allow.includes(email.toLowerCase())) throw forbidden('This account is not an administrator');
    return { actor: `admin:${email}`, via: 'access' };
  }
  return null;
}

function cookie(req: Request, name: string): string | null {
  const c = req.headers.get('Cookie') || '';
  for (const part of c.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

let certCache: { at: number; keys: Map<string, CryptoKey> } | null = null;

async function accessKeys(team: string): Promise<Map<string, CryptoKey>> {
  if (certCache && Date.now() - certCache.at < 10 * 60 * 1000) return certCache.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new ApiError(503, 'internal', 'Access certificates unavailable');
  const body = (await res.json()) as { keys: (JsonWebKey & { kid: string })[] };
  const keys = new Map<string, CryptoKey>();
  for (const k of body.keys) {
    keys.set(k.kid, await crypto.subtle.importKey('jwk', k, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
  }
  certCache = { at: Date.now(), keys };
  return keys;
}

async function verifyAccessJwt(token: string, team: string, auds: string[]): Promise<string | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
    if (header.alg !== 'RS256') return null;
    const key = (await accessKeys(team)).get(header.kid);
    if (!key) return null;
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlDecode(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return null;
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp < now) return null;
    if (payload.nbf && payload.nbf > now + 60) return null;
    if (payload.iss !== `https://${team}`) return null;
    const aud: string[] = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!aud.some((a) => auds.includes(a))) return null;
    return typeof payload.email === 'string' ? payload.email : null;
  } catch {
    return null;
  }
}

// ---------------- media URL signing ----------------

export type Variant = 'display' | 'thumb' | 'review' | 'admin';

export async function signMediaUrl(env: Env, assetId: string, variant: Variant): Promise<string> {
  // Expire 24-36 h out on an hour boundary, so URLs are stable (cacheable) within the hour.
  const exp = Math.ceil(Date.now() / 3_600_000) * 3600 + 24 * 3600;
  const sig = (await hmacHex(await serverSecret(env, 'signing_key'), `${assetId}:${variant}:${exp}`)).slice(0, 32);
  return `/api/v1/media/${assetId}/${variant}?exp=${exp}&sig=${sig}`;
}

export async function verifyMediaSig(env: Env, assetId: string, variant: string, exp: string | null, sig: string | null): Promise<boolean> {
  if (!exp || !sig || !/^\d+$/.test(exp)) return false;
  if (Number(exp) < Date.now() / 1000) return false;
  const want = (await hmacHex(await serverSecret(env, 'signing_key'), `${assetId}:${variant}:${exp}`)).slice(0, 32);
  return timingSafeEqual(want, sig);
}

export { json };
