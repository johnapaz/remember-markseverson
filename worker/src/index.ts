import type { Ctx, Env } from './env.ts';
import { ApiError, errorResponse, newId } from './http.ts';
import { getSettings, keyedHash, optionalAdmin } from './core.ts';
import { match } from './routes.ts';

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

async function handleApi(req: Request, env: Env, url: URL): Promise<Response> {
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
    return await m.h(ctx);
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
    if (url.pathname.startsWith('/api/')) return handleApi(req, env, url);
    return handlePage(req, env, url);
  },
} satisfies ExportedHandler<Env>;
