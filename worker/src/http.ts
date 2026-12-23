export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, unknown>,
    public headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export const bad = (message: string, field?: string) =>
  new ApiError(400, 'validation_failed', message, field ? { field } : undefined);
export const notFound = (what = 'Not found') => new ApiError(404, 'not_found', what);
export const unauthorized = (m = 'Credential missing or invalid') => new ApiError(401, 'unauthorized', m);
export const forbidden = (m = 'Not allowed') => new ApiError(403, 'forbidden', m);

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, ...headers },
  });
}

export function errorResponse(e: ApiError, requestId: string): Response {
  const details = e.status >= 500 ? { ...(e.details || {}), request_id: requestId } : e.details;
  return json({ error: { code: e.code, message: e.message, ...(details ? { details } : {}) } }, e.status, e.headers || {});
}

export async function readJson<T = Record<string, unknown>>(req: Request, maxBytes = 64 * 1024): Promise<T> {
  const len = Number(req.headers.get('content-length') || '0');
  if (len > maxBytes) throw new ApiError(413, 'payload_too_large', `Body over ${maxBytes} bytes`);
  const text = await req.text();
  if (text.length > maxBytes) throw new ApiError(413, 'payload_too_large', `Body over ${maxBytes} bytes`);
  if (!text.trim()) return {} as T;
  try {
    const v = JSON.parse(text);
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not object');
    return v as T;
  } catch {
    throw new ApiError(400, 'bad_request', 'Body must be a JSON object');
  }
}

/** Plain-text cleanup: NFC, CRLF->LF, strip control chars (except \n \t), trim, enforce length. */
export function cleanText(v: unknown, field: string, max: number, opts: { required?: boolean; singleLine?: boolean } = {}): string | null {
  if (v === undefined || v === null || v === '') {
    if (opts.required) throw bad(`${field} is required`, field);
    return null;
  }
  if (typeof v !== 'string') throw bad(`${field} must be a string`, field);
  let s = v.normalize('NFC').replace(/\r\n?/g, '\n');
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '');
  if (opts.singleLine) s = s.replace(/\s+/g, ' ');
  s = s.trim();
  if (!s) {
    if (opts.required) throw bad(`${field} is required`, field);
    return null;
  }
  if ([...s].length > max) throw bad(`${field} is too long (max ${max})`, field);
  return s;
}

export function cleanHttpsUrl(v: unknown, field: string): string | null {
  const s = cleanText(v, field, 500, { singleLine: true });
  if (!s) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw bad(`${field} must be a valid https URL`, field);
  }
  if (u.protocol !== 'https:' || u.username || u.password) throw bad(`${field} must be a valid https URL`, field);
  return u.toString();
}

export function intParam(v: string | null, def: number, min: number, max: number): number {
  if (v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`value must be an integer ${min}-${max}`);
  return n;
}

export function bool(v: unknown, field: string): boolean {
  if (typeof v !== 'boolean') throw bad(`${field} must be true or false`, field);
  return v;
}

// --- ids, hashing, encoding ---

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Time-sortable id: prefix + 10 chars time + 16 chars random (ULID layout). */
export function newId(prefix: string, ms = Date.now()): string {
  let t = '';
  let time = ms;
  for (let i = 0; i < 10; i++) {
    t = CROCKFORD[time % 32] + t;
    time = Math.floor(time / 32);
  }
  const rnd = crypto.getRandomValues(new Uint8Array(16));
  let r = '';
  for (const b of rnd) r += CROCKFORD[b % 32];
  return `${prefix}_${t}${r}`;
}

export function randomToken(bytes = 24): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function b64url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(s: string): Uint8Array {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(data: string | ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return hex(await crypto.subtle.digest('SHA-256', bytes));
}

export async function hmacHex(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg)));
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
