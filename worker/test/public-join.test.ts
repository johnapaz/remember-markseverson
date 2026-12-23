import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { match } from '../src/routes.ts';
import type { Ctx } from '../src/env.ts';

test('public invitation is write-only, moderated, idempotent and respects privacy gates', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../../migrations/0001_init.sql', import.meta.url), 'utf8'));
  const db = {
    prepare(sql: string) {
      const stmt = sqlite.prepare(sql);
      const bound = (...args: any[]) => ({
        bind: (...params: any[]) => bound(...params),
        first: async () => stmt.get(...args) ?? null,
        all: async () => ({ results: stmt.all(...args) }),
        run: async () => ({ meta: { changes: Number(stmt.run(...args).changes) } }),
      });
      return bound();
    },
    async batch(stmts: any[]) {
      sqlite.exec('BEGIN');
      try { const results = []; for (const stmt of stmts) results.push(await stmt.run()); sqlite.exec('COMMIT'); return results; }
      catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    },
  };
  const set = (key: string, value: unknown) => sqlite.prepare('INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES (?,?,?)').run(key, JSON.stringify(value), 'now');
  const call = async (method: string, path: string, body?: unknown, idempotency = crypto.randomUUID()) => {
    const url = new URL(path, 'https://markseverson.net');
    const req = new Request(url, { method, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotency }, body: body ? JSON.stringify(body) : undefined });
    const route = match(method, path)!;
    const ctx = { env: { DB: db }, req, url, params: route.params, requestId: 'test', now: new Date().toISOString(), visitorHash: 'visitor', ipHash: 'ip' } as unknown as Ctx;
    return route.h(ctx);
  };
  try {
    set('site_mode', 'holding');
    await assert.rejects(call('POST', '/api/v1/public/join', { kind: 'message', message: 'Synthetic' }), { status: 404 });
    set('site_mode', 'open'); set('contributions_open', true); set('songs_open', true);
    set('event_mode', 'live'); set('auto_publish', true);
    const key = crypto.randomUUID();
    const body = { kind: 'message', message: 'Synthetic guestbook note' };
    const first = await call('POST', '/api/v1/public/join', body, key);
    assert.equal(first.status, 201); assert.deepEqual(await first.json(), { accepted: true });
    const retry = await call('POST', '/api/v1/public/join', body, key);
    assert.equal(retry.headers.get('Idempotent-Replay'), 'true');
    assert.deepEqual(sqlite.prepare('SELECT status, asset_id FROM contributions').all().map(x => ({...x})), [{ status: 'pending', asset_id: null }]);
    assert.equal((await call('POST', '/api/v1/public/join', { kind: 'song', url: 'https://www.youtube.com/watch?v=H5m-0EmUmag' })).status, 201);
    assert.equal(sqlite.prepare('SELECT hidden FROM songs').get()?.hidden, 1);
    await assert.rejects(call('POST', '/api/v1/public/join', { kind: 'song', url: 'https://example.com/song' }), { status: 400 });
    await assert.rejects(call('GET', '/api/v1/gallery'), { status: 401 });
    await assert.rejects(call('GET', '/api/v1/slideshow'), { status: 401 });
    await assert.rejects(call('GET', '/api/v1/songs'), { status: 401 });
    await assert.rejects(call('GET', '/api/v1/admin/stats'), { status: 401 });
    await assert.rejects(call('GET', '/api/v1/public/join'), { status: 405 });
    set('contributions_open', false);
    await assert.rejects(call('POST', '/api/v1/public/join', body), { status: 409 });
    set('songs_open', false);
    await assert.rejects(call('POST', '/api/v1/public/join', { kind: 'song', title: 'Synthetic' }), { status: 409 });
  } finally { sqlite.close(); }
});
