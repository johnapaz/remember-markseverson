#!/usr/bin/env node
/** Seed a LOCAL dev Worker with synthetic data for frontend work. Refuses to run against production. */
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
const BASE = process.env.BASE || 'http://localhost:8787';
if (!/localhost|127\.0\.0\.1/.test(BASE)) { console.error('seed-dev only runs against a local Worker'); process.exit(2); }
const FIX = 'test-fixtures';
if (!existsSync(`${FIX}/photo1.jpg`)) execFileSync('python3', ['scripts/make-fixtures.py', FIX]);
const A = { 'X-Dev-Admin': '1' };
const j = async (m, p, body, h = A) => (await fetch(BASE + p, { method: m, headers: { ...h, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json();
await j('PATCH', '/api/v1/admin/settings', { site_mode: 'open', event_mode: 'live', contributions_open: true, auto_publish: true });
await j('POST', '/api/v1/admin/event-code', { code: 'DEV-CODE-0000' });
const ids = [];
for (let i = 1; i <= 6; i++) {
  const f = new FormData();
  f.append('file', new Blob([readFileSync(`${FIX}/photo${i}.jpg`)], { type: 'image/jpeg' }), `p${i}.jpg`);
  f.append('meta', JSON.stringify({ caption: `Synthetic photo ${i}`, review_state: i <= 4 ? 'approved' : 'unreviewed', favorite: i === 1 }));
  ids.push((await (await fetch(BASE + '/api/v1/admin/media', { method: 'POST', headers: A, body: f })).json()).id);
}
const G = { 'X-Event-Code': 'DEV-CODE-0000', 'X-Visitor-Id': randomUUID() };
const f = new FormData();
f.append('memory_text', 'A synthetic memory for layout testing.');
f.append('display_name', 'Test Friend');
await fetch(BASE + '/api/v1/contributions', { method: 'POST', headers: G, body: f });
await j('POST', '/api/v1/songs', { title: 'Synthetic Song', artist: 'Test Artist', story: 'For layout only' }, G);
const rv = await j('POST', '/api/v1/admin/reviewers', { name: 'Dev Reviewer' });
console.log(`Seeded. Event code DEV-CODE-0000. Reviewer link: ${BASE}/review#t=${rv.token}`);
