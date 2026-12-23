export interface Env {
  DB: D1Database;
  /** Optional. When absent, media is stored in D1 (chunked) instead. */
  MEDIA?: R2Bucket;
  ASSETS: Fetcher;
  ENVIRONMENT?: string;
  /** Public origin used in share/invite links, e.g. https://markseverson.net */
  PUBLIC_ORIGIN?: string;
  /** Cloudflare Access team domain, e.g. myteam.cloudflareaccess.com */
  ACCESS_TEAM_DOMAIN?: string;
  /** Cloudflare Access application audience tag(s), comma separated */
  ACCESS_AUD?: string;
  /** Comma-separated admin email allowlist, checked after Access JWT verification */
  ADMIN_EMAILS?: string;
  /** Dedicated email-OTP Access application audience for contributors, never accepted for admin access. */
  CONTRIBUTOR_ACCESS_AUD?: string;
}

export type Scope = 'public' | 'guest' | 'reviewer' | 'admin';

export interface Ctx {
  env: Env;
  req: Request;
  url: URL;
  params: Record<string, string>;
  requestId: string;
  now: string;
  visitorHash: string | null;
  ipHash: string;
}
