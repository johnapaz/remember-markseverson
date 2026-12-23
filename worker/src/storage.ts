import type { Env } from './env.ts';

/**
 * Media storage adapter. R2 when the MEDIA binding exists; otherwise chunked blobs in D1
 * (fallback for accounts without R2 enabled; fine for a few thousand photos within D1's free 5 GB).
 * Keys: originals/<asset_id>, derivatives/<asset_id>/<variant>
 */
export interface MediaStore {
  readonly backend: 'r2' | 'd1';
  put(key: string, bytes: Uint8Array, mime: string): Promise<void>;
  get(key: string): Promise<{ bytes: Uint8Array; mime: string } | null>;
}

const CHUNK = 1_900_000; // D1 row limit is 2 MB
const PARTS_PER_QUERY = 6;
/** Largest file the D1 fallback accepts, keeping writes well under the 50-queries-per-request limit. */
export const D1_MAX_FILE = 30 * 1024 * 1024;

class R2Store implements MediaStore {
  readonly backend = 'r2' as const;
  constructor(private bucket: R2Bucket) {}
  async put(key: string, bytes: Uint8Array, mime: string) {
    await this.bucket.put(key, bytes, { httpMetadata: { contentType: mime } });
  }
  async get(key: string) {
    const o = await this.bucket.get(key);
    if (!o) return null;
    return { bytes: new Uint8Array(await o.arrayBuffer()), mime: o.httpMetadata?.contentType || 'application/octet-stream' };
  }
}

class D1Store implements MediaStore {
  readonly backend = 'd1' as const;
  constructor(private db: D1Database) {}
  async put(key: string, bytes: Uint8Array, mime: string) {
    const parts = Math.max(1, Math.ceil(bytes.length / CHUNK));
    const stmts: D1PreparedStatement[] = [this.db.prepare('DELETE FROM blob_parts WHERE key = ?').bind(key)];
    for (let p = 0; p < parts; p++) {
      stmts.push(this.db.prepare('INSERT INTO blob_parts (key, part, data) VALUES (?, ?, ?)').bind(key, p, bytes.subarray(p * CHUNK, (p + 1) * CHUNK)));
    }
    stmts.push(
      this.db
        .prepare('INSERT INTO blobs (key, mime, bytes, parts) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET mime = excluded.mime, bytes = excluded.bytes, parts = excluded.parts')
        .bind(key, mime, bytes.length, parts),
    );
    await this.db.batch(stmts);
  }
  async get(key: string) {
    const meta = await this.db.prepare('SELECT mime, bytes, parts FROM blobs WHERE key = ?').bind(key).first<{ mime: string; bytes: number; parts: number }>();
    if (!meta) return null;
    const out = new Uint8Array(meta.bytes);
    let o = 0;
    for (let p = 0; p < meta.parts; p += PARTS_PER_QUERY) {
      const rows = await this.db.prepare('SELECT part, data FROM blob_parts WHERE key = ? AND part >= ? AND part < ? ORDER BY part').bind(key, p, p + PARTS_PER_QUERY).all<{ part: number; data: ArrayBuffer | number[] }>();
      for (const row of rows.results) {
        const chunk = row.data instanceof ArrayBuffer ? new Uint8Array(row.data) : new Uint8Array(row.data as number[]);
        out.set(chunk, o);
        o += chunk.length;
      }
    }
    if (o !== meta.bytes) return null;
    return { bytes: out, mime: meta.mime };
  }
}

export function mediaStore(env: Env): MediaStore {
  return env.MEDIA ? new R2Store(env.MEDIA) : new D1Store(env.DB);
}
