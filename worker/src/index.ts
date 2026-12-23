import type { Ctx, Env } from './env.ts';
import { ApiError, errorResponse, newId } from './http.ts';
import { getSettings, keyedHash, optionalAdmin } from './core.ts';
import { match } from './routes.ts';
import { addOwnershipLink, handleOwnership } from './ownership.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATIC_FILE = /\.(js|mjs|css|map|svg|png|jpg|jpeg|webp|ico|woff2?|ttf|txt|webmanifest|json)$/i;

const PAGE_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000',
};

function withHeaders(res: Response, extra: Record<string, string>): Response {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(extra)) if (!r.headers.has(k)) r.headers.set(k, v);
  return r;
}

async function buildCtx(req: Request, env: Env, url: URL): Promise<Ctx> {
  const vid = req.headers.get('X-Visitor-Id');
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  return {
    env, req, url, params: {},
    requestId: newId('req').slice(4, 20),
    now: new Date().toISOString(),
    visitorHash: vid && UUID.test(vid) ? await keyedHash(env, `visitor:${vid.toLowerCase()}`) : null,
    ipHash: await keyedHash(env, `ip:${ip}`),
  };
}

/**
 * Development only: count D1 queries per request and fail loudly past the Workers Free limit (50),
 * so tests catch request paths that would break in production on the free plan.
 */
const D1_FREE_LIMIT = 50;
function countingDb(db: D1Database, counter: { n: number }): D1Database {
  const bump = (k: number) => {
    counter.n += k;
    if (counter.n > D1_FREE_LIMIT) throw new ApiError(500, 'internal', `D1 query limit exceeded in development (${counter.n} > ${D1_FREE_LIMIT})`);
  };
  const wrapStmt = (st: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(st, {
      get(t, prop) {
        const v = Reflect.get(t, prop, t);
        if (prop === 'bind') return (...a: unknown[]) => wrapStmt((v as (...x: unknown[]) => D1PreparedStatement).apply(t, a));
        if (prop === 'first' || prop === 'run' || prop === 'all' || prop === 'raw') return (...a: unknown[]) => { bump(1); return (v as (...x: unknown[]) => unknown).apply(t, a); };
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
  const unwrap = new WeakMap<object, D1PreparedStatement>();
  return new Proxy(db, {
    get(t, prop) {
      const v = Reflect.get(t, prop, t);
      if (prop === 'prepare') return (sql: string) => { const raw = t.prepare(sql); const w = wrapStmt(raw); unwrap.set(w, raw); return w; };
      if (prop === 'batch') return (stmts: D1PreparedStatement[]) => { bump(stmts.length); return t.batch(stmts); };
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}

async function handleApi(req: Request, env: Env, url: URL): Promise<Response> {
  const counter = { n: 0 };
  if (env.ENVIRONMENT === 'development') env = { ...env, DB: countingDb(env.DB, counter) };
  const ctx = await buildCtx(req, env, url);
  try {
    // same-origin guard for state-changing browser requests
    const o = req.headers.get('Origin');
    if (o && req.method !== 'GET' && req.method !== 'HEAD') {
      const allowed = [url.origin, env.PUBLIC_ORIGIN].filter(Boolean);
      if (!allowed.includes(o)) throw new ApiError(403, 'forbidden', 'Cross-origin request refused');
    }
    const m = match(req.method, url.pathname);
    if (!m) throw new ApiError(404, 'not_found', 'No such endpoint');
    ctx.params = m.params;
    const res = await m.h(ctx);
    if (env.ENVIRONMENT === 'development') {
      const r = new Response(res.body, res);
      r.headers.set('X-Dev-D1-Queries', String(counter.n));
      return r;
    }
    return res;
  } catch (e) {
    if (e instanceof ApiError) return errorResponse(e, ctx.requestId);
    console.error(JSON.stringify({ request_id: ctx.requestId, path: url.pathname, error: String((e as Error)?.stack || e) }));
    return errorResponse(new ApiError(500, 'internal', 'Something went wrong'), ctx.requestId);
  }
}

async function handlePage(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname;
  const holdingPage = () => env.ASSETS.fetch(new Request(new URL('/_holding', url.origin), { method: 'GET' }));
  // Admin pages: Access protects them at the edge; the Worker checks again.
  if (path === '/admin' || path.startsWith('/admin/')) {
    const ctx = await buildCtx(req, env, url);
    const admin = await optionalAdmin(ctx).catch(() => null);
    if (!admin) return new Response('Sign-in required.', { status: 401, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...PAGE_HEADERS } });
    return withHeaders(await env.ASSETS.fetch(req), { ...PAGE_HEADERS, 'Cache-Control': 'no-store' });
  }
  if (path.startsWith('/review') || STATIC_FILE.test(path) || path === '/_holding') return withHeaders(await env.ASSETS.fetch(req), PAGE_HEADERS);
  const ctx = await buildCtx(req, env, url);
  const settings = await getSettings(ctx);
  if (settings.site_mode === 'holding') {
    const r = await holdingPage();
    return withHeaders(new Response(r.body, { status: 200, headers: r.headers }), { ...PAGE_HEADERS, 'Cache-Control': 'no-cache' });
  }
  return withHeaders(await env.ASSETS.fetch(req), PAGE_HEADERS);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.hostname.startsWith('www.')) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === '/my-contributions' || url.pathname.startsWith('/my-contributions/')) {
      try { return await handleOwnership(await buildCtx(req, env, url)); }
      catch (e) { return errorResponse(e instanceof ApiError ? e : new ApiError(500, 'internal', 'Could not load your additions'), newId('req')); }
    }
    if (url.pathname.startsWith('/api/')) return handleApi(req, env, url);
    const page = await handlePage(req, env, url);
    return env.CONTRIBUTOR_ACCESS_AUD && !/^\/(?:admin|review|slideshow)(?:\/|$)/.test(url.pathname) ? addOwnershipLink(page) : page;
  },
} satisfies ExportedHandler<Env>;
