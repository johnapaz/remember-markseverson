#!/usr/bin/env node
/**
 * End-to-end flow test against a running Worker (local `npm run dev` by default).
 * Uses only synthetic images from scripts/make-fixtures.py and the local dev admin bypass.
 * Never point this at production: it creates records.
 *   BASE=http://localhost:8787 node scripts/e2e.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const BASE = process.env.BASE || 'http://localhost:8787';
if (/markseverson\.net/.test(BASE)) { console.error('Refusing to run e2e against production.'); process.exit(2); }
const FIX = 'test-fixtures';
if (!existsSync(`${FIX}/bulk/b59.jpg`)) execFileSync('python3', ['scripts/make-fixtures.py', FIX]);

let passed = 0;
const results = [];
function check(name, cond, extra) {
  if (!cond) { console.error(`FAIL ${name}`, extra ?? ''); results.push(`FAIL ${name}`); process.exitCode = 1; }
  else { passed++; results.push(`ok   ${name}`); }
}

const ADMIN = { 'X-Dev-Admin': '1' };
async function call(method, path, { headers = {}, body, form, raw } = {}) {
  const h = { ...headers };
  let b;
  if (form) b = form;
  else if (raw) b = raw;
  else if (body !== undefined) { b = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
  const res = await fetch(BASE + path, { method, headers: h, body: b, redirect: 'manual' });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : new Uint8Array(await res.arrayBuffer());
  return { status: res.status, data, headers: res.headers };
}
const file = (name, type) => new Blob([readFileSync(`${FIX}/${name}`)], { type });

// ---------------------------------------------------------------------------
// 1. Holding mode hides everything
await call('PATCH', '/api/v1/admin/settings', { headers: ADMIN, body: { site_mode: 'holding', event_mode: 'pre_event', contributions_open: false } });
let r = await call('GET', '/');
check('holding page served at /', r.status === 200 && new TextDecoder().decode(r.data).includes('Remembering Mark'));
r = await call('GET', '/slideshow');
check('holding page served for app routes', r.status === 200 && new TextDecoder().decode(r.data).includes('being prepared'));
r = await call('GET', '/api/v1/gallery', { headers: { 'X-Event-Code': 'anything' } });
check('guest API closed in holding mode', r.status === 404 && r.data.error.code === 'site_not_open');
r = await call('GET', '/api/v1/public/config');
check('public config readable', r.status === 200 && r.data.site_mode === 'holding');

// 2. Unauthorized admin access
r = await call('GET', '/api/v1/admin/stats');
check('admin API without credentials is 401', r.status === 401);
r = await call('GET', '/api/v1/admin/stats', { headers: { Authorization: 'Bearer adm_' + 'x'.repeat(30) } });
check('admin API with bogus key is 401', r.status === 401);
r = await call('GET', '/api/v1/admin/stats', { headers: { 'Cf-Access-Jwt-Assertion': 'a.b.c' } });
check('admin API with forged Access JWT is 401', r.status === 401);
r = await call('GET', '/admin');
check('admin page without credentials is 401', r.status === 401);
r = await call('POST', '/api/v1/admin/reviewers', { headers: { ...ADMIN, Origin: 'https://evil.example' }, body: { name: 'x' } });
check('cross-origin write refused', r.status === 403);

// 3. Import media
r = await call('POST', '/api/v1/admin/sources', { headers: ADMIN, body: { label: 'Synthetic album', kind: 'other', url: 'https://example.com/private-album' } });
check('create source', r.status === 201, r.data);
const sourceId = r.data.id;
const imported = [];
for (let i = 1; i <= 6; i++) {
  const f = new FormData();
  f.append('file', file(`photo${i}.jpg`, 'image/jpeg'), `photo${i}.jpg`);
  f.append('meta', JSON.stringify({ source_id: sourceId, source_ref: `Synthetic_${i}.jpg` }));
  r = await call('POST', '/api/v1/admin/media', { headers: ADMIN, form: f });
  if (r.status === 201 || (r.status === 200 && r.data.duplicate)) imported.push(r.data.id);
  else check(`import photo${i}`, false, r.data);
}
check('imported 6 photos (or found existing)', imported.length === 6);
{
  const f = new FormData();
  f.append('file', file('photo1.jpg', 'image/jpeg'), 'again.jpg');
  r = await call('POST', '/api/v1/admin/media', { headers: ADMIN, form: f });
  check('re-import dedupes by sha256', r.status === 200 && r.data.duplicate === true && r.data.id === imported[0]);
  const g = new FormData();
  g.append('file', file('not-an-image.jpg', 'image/jpeg'), 'evil.jpg');
  r = await call('POST', '/api/v1/admin/media', { headers: ADMIN, form: g });
  check('executable disguised as .jpg rejected (415)', r.status === 415);
}
// reset review state of the imported set so the test is repeatable
for (const id of imported) await call('PATCH', `/api/v1/admin/media/${id}`, { headers: ADMIN, body: { review_state: 'unreviewed', favorite: false, visibility: 'visible' } });
await call('POST', '/api/v1/admin/review/release-leases', { headers: ADMIN });

// derivative upload (Dot's step) on a separate, pre-approved import so reviewer leases never touch it
let derivId;
{
  const f = new FormData();
  f.append('file', file('photo.png', 'image/png'), 'deriv-source.png');
  f.append('meta', JSON.stringify({ source_id: sourceId, source_ref: 'Synthetic_png', review_state: 'approved' }));
  r = await call('POST', '/api/v1/admin/media', { headers: ADMIN, form: f });
  derivId = r.data.id;
  check('import pre-approved photo', (r.status === 201 || r.status === 200) && r.data.review_state === 'approved', r.data);
}
r = await call('PUT', `/api/v1/admin/media/${derivId}/derivatives/display`, { headers: { ...ADMIN, 'Content-Type': 'image/webp' }, raw: readFileSync(`${FIX}/photo.webp`) });
check('upload display derivative', r.status === 200 && r.data.derivatives.some((d) => d.variant === 'display'), r.data);

// 4. Reviewers
r = await call('POST', '/api/v1/admin/reviewers', { headers: ADMIN, body: { name: 'Reviewer A' } });
check('create reviewer A with private link', r.status === 201 && r.data.invite_url.includes('/review#t=rv_'));
const A = { Authorization: `Bearer ${r.data.token}` };
const reviewerAId = r.data.reviewer.id;
r = await call('POST', '/api/v1/admin/reviewers', { headers: ADMIN, body: { name: 'Reviewer B' } });
const B = { Authorization: `Bearer ${r.data.token}` };
const reviewerBId = r.data.reviewer.id;

r = await call('POST', '/api/v1/review/next', { headers: A, body: { count: 3 } });
check('reviewer A leased 3', r.status === 200 && r.data.items.length === 3, r.data);
const leasedA = r.data.items.map((i) => i.asset_id);
check('review items have no source provenance', r.data.items.every((i) => !('source' in i) && !('source_ref' in i)));
r = await call('POST', '/api/v1/review/next', { headers: B, body: { count: 3 } });
const leasedB = r.data.items.map((i) => i.asset_id);
check('reviewer B leased 3 different photos (no duplicate work)', leasedB.length === 3 && leasedB.every((id) => !leasedA.includes(id)), { leasedA, leasedB });
r = await call('POST', '/api/v1/review/next', { headers: A, body: { count: 3 } });
check('refresh returns the same leases', JSON.stringify(r.data.items.map((i) => i.asset_id).sort()) === JSON.stringify([...leasedA].sort()));
const reviewImg = await call('GET', (await call('POST', '/api/v1/review/next', { headers: A, body: { count: 1 } })).data.items[0].image.display_url);
check('reviewer can load photo (metadata stripped)', reviewImg.status === 200 && !Buffer.from(reviewImg.data).includes('SyntheticCam'));

r = await call('POST', '/api/v1/review/decisions', { headers: A, body: { asset_id: leasedA[0], decision: 'approve' } });
check('approve photo', r.status === 201 && r.data.review_state === 'approved', r.data);
r = await call('POST', '/api/v1/review/decisions', { headers: A, body: { asset_id: leasedA[1], decision: 'favorite' } });
check('favorite photo', r.status === 201 && r.data.favorite === true);
r = await call('POST', '/api/v1/review/decisions', { headers: A, body: { asset_id: leasedA[2], decision: 'set_aside' } });
check('set aside photo', r.status === 201 && r.data.review_state === 'set_aside');
r = await call('POST', '/api/v1/review/decisions', { headers: B, body: { asset_id: leasedA[0], decision: 'set_aside' } });
check('conflicting decision by another reviewer is 409', r.status === 409);
r = await call('POST', '/api/v1/review/decisions', { headers: B, body: { asset_id: leasedB[0], decision: 'unsure' } });
const unsureDecision = r.data.id;
check('unsure', r.status === 201 && r.data.review_state === 'unsure');
r = await call('POST', `/api/v1/review/decisions/${unsureDecision}/undo`, { headers: B });
check('undo returns photo to unreviewed', r.status === 200 && r.data.review_state === 'unreviewed');
r = await call('POST', '/api/v1/review/decisions', { headers: B, body: { asset_id: leasedB[1], decision: 'approve' } });
const approveB = r.data.id;
r = await call('PATCH', `/api/v1/admin/media/${derivId}`, { headers: ADMIN, body: { review_state: 'approved', favorite: false } });
check('admin override keeps the derivative photo approved', r.status === 200 && r.data.review_state === 'approved', r.data);
r = await call('GET', '/api/v1/review/progress', { headers: A });
check('progress statistics', r.status === 200 && r.data.approved >= 3 && r.data.set_aside >= 1 && r.data.favorites >= 1, r.data);
r = await call('GET', '/api/v1/review/me', { headers: A });
check('reviewer stats', r.data.stats.decided === 3 && r.data.stats.favorites === 1, r.data.stats);

// concurrent final decisions on the same photo: exactly one wins
{
  await call('POST', '/api/v1/admin/review/release-leases', { headers: ADMIN });
  const target = leasedB[2];
  const [x, y] = await Promise.all([
    call('POST', '/api/v1/review/decisions', { headers: A, body: { asset_id: target, decision: 'approve' } }),
    call('POST', '/api/v1/review/decisions', { headers: B, body: { asset_id: target, decision: 'set_aside' } }),
  ]);
  const codes = [x.status, y.status].sort();
  const winner = x.status === 201 ? x : y;
  const state = (await call('GET', `/api/v1/admin/media/${target}`, { headers: ADMIN })).data.review_state;
  check('concurrent decisions: one 201 and one 409, state matches winner', codes[0] === 201 && codes[1] === 409 && state === winner.data.review_state, { codes, state });
  await call('PATCH', `/api/v1/admin/media/${target}`, { headers: ADMIN, body: { review_state: 'unreviewed' } });
}

// 5. Open the event
r = await call('PATCH', '/api/v1/admin/settings', { headers: ADMIN, body: { site_mode: 'open', event_mode: 'live', contributions_open: true, auto_publish: true, reactions_open: true, songs_open: true, live_priority_seconds: 300 } });
check('open site, live event', r.status === 200 && r.data.site_mode === 'open');
r = await call('POST', '/api/v1/admin/event-code', { headers: ADMIN, body: {} });
check('generate event code', r.status === 201 && /^MARK-/.test(r.data.code) && r.data.share_url.includes('/share?code='));
const CODE = r.data.code;
const visitor = randomUUID();
const G = { 'X-Event-Code': CODE, 'X-Visitor-Id': visitor };
const G2 = { 'X-Event-Code': CODE, 'X-Visitor-Id': randomUUID() };

r = await call('GET', '/api/v1/slideshow', { headers: { 'X-Visitor-Id': randomUUID() } });
check('slideshow requires event code', r.status === 401);
r = await call('GET', '/api/v1/slideshow', { headers: { 'X-Event-Code': 'WRONG-CODE-1', 'X-Visitor-Id': randomUUID() } });
check('wrong event code rejected', r.status === 401);

// 6. Slideshow collection
const screen1 = { 'X-Event-Code': CODE, 'X-Visitor-Id': randomUUID() };
const screen2 = { 'X-Event-Code': CODE, 'X-Visitor-Id': randomUUID() };
r = await call('GET', '/api/v1/slideshow', { headers: screen1 });
const snapIds = r.data.slides.map((s) => s.id);
check('snapshot includes approved photos', [leasedA[0], leasedA[1], leasedB[1], derivId].every((id) => snapIds.includes(id)), snapIds);
check('snapshot excludes set-aside and unreviewed', !snapIds.includes(leasedA[2]) && !snapIds.includes(leasedB[0]), { setAside: snapIds.includes(leasedA[2]), unreviewed: snapIds.includes(leasedB[0]), leasedA, leasedB });
check('favorite has extra weight', r.data.slides.find((s) => s.id === leasedA[1]).weight > 1);
check('slides expose no source URL', !JSON.stringify(r.data).includes('private-album') && !JSON.stringify(r.data).includes('Synthetic_'));
// Preload mode leaves the review queue intact while exposing pending imports until set aside.
const preloadCursor = r.data.changes_cursor;
await call('PATCH', '/api/v1/admin/settings', { headers: ADMIN, body: { show_unreviewed_imports: true } });
const preloaded = await call('GET', '/api/v1/slideshow', { headers: screen1 });
check('preload displays unreviewed imports but not set-aside photos', preloaded.data.slides.some(s => s.id === leasedB[0]) && !preloaded.data.slides.some(s => s.id === leasedA[2]));
const preloadImage = preloaded.data.slides.find(s => s.id === leasedB[0]);
check('preloaded photo is served', (await call('GET', preloadImage.image.display_url)).status === 200);
const preloadGallery = await call('GET', '/api/v1/gallery', {headers: screen1});
check('preloaded photo is in gallery', preloadGallery.data.items.some(s => s.id === leasedB[0]));
const preloadChanges = await call('GET', '/api/v1/slideshow?since=' + preloadCursor, {headers: screen1});
check('preloading updates running slideshows', preloadChanges.data.upserts.some(s => s.id === leasedB[0]));
const reactHeaders = {...screen1, 'X-Visitor-Id': randomUUID()};
check('preloaded photo accepts hearts', (await call('PUT', '/api/v1/reactions/asset/' + leasedB[0] + '/love', {headers: reactHeaders, body:{}})).status === 200);
await call('DELETE', '/api/v1/reactions/asset/' + leasedB[0] + '/love', {headers: reactHeaders});
await call('PATCH', '/api/v1/admin/settings', { headers: ADMIN, body: { show_unreviewed_imports: false } });
check('disabling preload removes the unreviewed photo on poll', (await call('GET', '/api/v1/slideshow?since=' + preloadChanges.data.changes_cursor, {headers: screen1})).data.removed.includes(leasedB[0]));
r = await call('GET', '/api/v1/slideshow', {headers: screen1});
const cursor1 = r.data.changes_cursor;
r = await call('GET', '/api/v1/slideshow', { headers: screen2 });
const cursor2 = r.data.changes_cursor;
const pub = await call('GET', r.data.slides.find((s) => s.id === leasedA[0]).image.display_url);
check('public image served without EXIF', pub.status === 200 && !Buffer.from(pub.data).includes('SyntheticCam') && !Buffer.from(pub.data).includes('Model-X'));
check('public image security headers', pub.headers.get('x-content-type-options') === 'nosniff' && (pub.headers.get('cache-control') || '').startsWith('private'));
const derivSlide = r.data.slides.find((s) => s.id === derivId);
check('derivative used for display', derivSlide.image.mime === 'image/webp');

// snapshot paging stays consistent when a slide is hidden between pages
{
  const scr = { 'X-Event-Code': CODE, 'X-Visitor-Id': randomUUID() };
  const p1 = await call('GET', '/api/v1/slideshow?limit=1', { headers: scr });
  const first = p1.data.slides[0].id;
  await call('POST', `/api/v1/admin/media/${first}/hide`, { headers: ADMIN });
  const seen = [first];
  let next = p1.data.next_cursor;
  let lastCursor = p1.data.changes_cursor;
  while (next) {
    await new Promise((res) => setTimeout(res, 1600));
    const p = await call('GET', `/api/v1/slideshow?limit=1&cursor=${next}`, { headers: scr });
    seen.push(...p.data.slides.map((x) => x.id));
    next = p.data.next_cursor;
    lastCursor = p.data.changes_cursor;
  }
  await new Promise((res) => setTimeout(res, 1600));
  const full = (await call('GET', '/api/v1/slideshow', { headers: { 'X-Event-Code': CODE, 'X-Visitor-Id': randomUUID() } })).data.slides.map((x) => x.id);
  check('paged snapshot skips nothing after a mid-paging hide', full.every((id) => seen.includes(id)), { seen, full });
  const poll = await call('GET', `/api/v1/slideshow?since=${lastCursor}`, { headers: scr });
  check('paged screen then learns about the hide', poll.data.removed.includes(first), poll.data);
  await call('POST', `/api/v1/admin/media/${first}/unhide`, { headers: ADMIN });
}

// 7. Guest contribution goes live
const t0 = Date.now();
{
  const f = new FormData();
  f.append('file', file('photo.png', 'image/png'), 'guest.png');
  f.append('memory_text', 'He always <b>laughed</b> first.\u0007');
  f.append('display_name', 'Test Guest');
  r = await call('POST', '/api/v1/contributions', { headers: { ...G, 'Idempotency-Key': 'k-' + visitor }, form: f });
}
check('guest contribution accepted live', r.status === 201 && r.data.status === 'live' && r.data.image, r.data);
const conId = r.data.id;
check('user text stored as plain text (control chars removed)', r.data.memory_text === 'He always <b>laughed</b> first.');
{
  const f = new FormData();
  f.append('memory_text', 'He always <b>laughed</b> first.');
  const again = await call('POST', '/api/v1/contributions', { headers: { ...G, 'Idempotency-Key': 'k-' + visitor }, form: f });
  check('idempotent replay returns the same contribution', again.data.id === conId && again.headers.get('idempotent-replay') === 'true');
}
await new Promise((res) => setTimeout(res, 1600));
r = await call('GET', `/api/v1/slideshow?since=${cursor1}`, { headers: screen1 });
const latency = Date.now() - t0;
check('screen 1 receives contribution in live lane', r.data.mode === 'changes' && r.data.upserts.some((s) => s.id === conId && s.live === true), r.data);
check(`contribution visible within 10 s (took ${latency} ms incl. 1.6 s wait)`, latency < 10000);
const cursor1b = r.data.changes_cursor;
r = await call('GET', `/api/v1/slideshow?since=${cursor2}`, { headers: screen2 });
check('screen 2 independently receives the same update', r.data.upserts.some((s) => s.id === conId));
{
  const f = new FormData();
  f.append('memory_text', 'A memory without a photo.');
  r = await call('POST', '/api/v1/contributions', { headers: G2, form: f });
  check('memory-only contribution', r.status === 201 && r.data.status === 'live' && r.data.image === null);
}
{
  const f = new FormData();
  f.append('file', file('not-an-image.jpg', 'image/jpeg'), 'x.jpg');
  r = await call('POST', '/api/v1/contributions', { headers: G2, form: f });
  check('guest executable upload rejected', r.status === 415);
  r = await call('POST', '/api/v1/contributions', { headers: G2, form: new FormData() });
  check('empty contribution rejected', r.status === 400);
}

// 8. Reactions
const target = `/api/v1/reactions/asset/${leasedA[0]}`;
r = await call('PUT', `${target}/love`, { headers: G });
r = await call('PUT', `${target}/love`, { headers: G });
check('love is idempotent', r.status === 200 && r.data.love === 1 && r.data.mine.love === true, r.data);
r = await call('PUT', `${target}/love`, { headers: G2 });
check('second visitor love counts', r.data.love === 2);
r = await call('PUT', `${target}/moved`, { headers: G });
check('moved reaction', r.data.moved === 1);
r = await call('DELETE', `${target}/love`, { headers: G });
check('undo love', r.data.love === 1 && r.data.mine.love === false);
r = await call('PUT', `/api/v1/reactions/contribution/${conId}/love`, { headers: G2 });
check('react to a contribution', r.status === 200 && r.data.love === 1);
r = await call('PUT', `/api/v1/reactions/asset/${leasedA[2]}/love`, { headers: G });
check('cannot react to a set-aside photo', r.status === 404);
r = await call('PUT', `${target}/love`, { headers: { 'X-Event-Code': CODE } });
check('reaction requires visitor id', r.status === 400);

// 9. Removal request (private)
r = await call('POST', '/api/v1/removal-requests', { headers: G2, body: { target_type: 'asset', target_id: leasedA[0], reason: 'Please remove' } });
check('removal request received', r.status === 202 && r.data.id.startsWith('rmv_'));
const rmvId = r.data.id;
r = await call('GET', '/api/v1/gallery', { headers: G });
const gSlide = r.data.items.find((s) => s.id === leasedA[0]);
check('no public removal count', gSlide && !JSON.stringify(gSlide).toLowerCase().includes('remov') ? true : !('removal' in gSlide.reactions) && gSlide.reactions.mine.removal_requested === false, gSlide);
r = await call('GET', '/api/v1/gallery', { headers: G2 });
check('requester sees own removal flag only', r.data.items.find((s) => s.id === leasedA[0]).reactions.mine.removal_requested === true);
r = await call('GET', '/api/v1/admin/removal-requests?status=open', { headers: ADMIN });
check('admin sees removal request', r.data.items.some((x) => x.id === rmvId));

// 10. Hide photo, verify removal from public results
const displayUrl = (await call('GET', '/api/v1/slideshow', { headers: { 'X-Event-Code': CODE, 'X-Visitor-Id': randomUUID() } })).data.slides.find((s) => s.id === leasedA[0]).image.display_url;
r = await call('PATCH', `/api/v1/admin/removal-requests/${rmvId}`, { headers: ADMIN, body: { status: 'actioned', hide_target: true } });
check('admin actions request and hides photo', r.status === 200);
await new Promise((res) => setTimeout(res, 1600));
r = await call('GET', `/api/v1/slideshow?since=${cursor1b}`, { headers: screen1 });
check('hidden photo appears in removed list', r.data.removed.includes(leasedA[0]), r.data);
r = await call('GET', '/api/v1/slideshow', { headers: { 'X-Event-Code': CODE, 'X-Visitor-Id': randomUUID() } });
check('hidden photo gone from snapshot', !r.data.slides.some((s) => s.id === leasedA[0]));
r = await call('GET', '/api/v1/gallery', { headers: G });
check('hidden photo gone from gallery', !r.data.items.some((s) => s.id === leasedA[0]));
r = await call('GET', displayUrl);
check('signed URL stops working once hidden', r.status === 404);
r = await call('PUT', `${target}/love`, { headers: G });
check('cannot react to hidden photo', r.status === 404);
r = await call('GET', `/api/v1/admin/media/${leasedA[0]}/original`, { headers: ADMIN });
check('admin can still fetch the original (no physical deletion)', r.status === 200 && Buffer.from(r.data).includes('SyntheticCam'));
r = await call('POST', `/api/v1/admin/media/${leasedA[0]}/unhide`, { headers: ADMIN });
check('unhide', r.data.visibility === 'visible');

// undo an approval removes from slideshow
const cur = (await call('GET', '/api/v1/slideshow', { headers: screen2 })).data.changes_cursor;
await call('POST', `/api/v1/review/decisions/${approveB}/undo`, { headers: B });
await new Promise((res) => setTimeout(res, 1600));
r = await call('GET', `/api/v1/slideshow?since=${cur}`, { headers: screen2 });
check('undone approval leaves circulation', r.data.removed.includes(leasedB[1]));

// 11. Music
r = await call('POST', '/api/v1/songs', { headers: G, body: { title: 'Into the Mystic', artist: 'Van Morrison', url: 'https://example.com/track', contributor_name: 'Dana', story: 'Road trips' } });
check('submit song', r.status === 201);
r = await call('POST', '/api/v1/songs', { headers: G2, body: { title: 'into the mystic', artist: 'van morrison' } });
r = await call('POST', '/api/v1/songs', { headers: G2, body: { title: 'Free Bird', artist: 'Lynyrd Skynyrd' } });
r = await call('POST', '/api/v1/songs', { headers: G2, body: { title: 'x', url: 'javascript:alert(1)' } });
check('non-https song link rejected', r.status === 400);
{
  const key = 'song-' + randomUUID();
  const hdr = { ...G2, 'Idempotency-Key': key };
  const rs = await Promise.all([1, 2, 3].map(() => call('POST', '/api/v1/songs', { headers: hdr, body: { title: 'Concurrent Song', artist: 'Retry Band' } })));
  const ok = rs.filter((x) => x.status === 201 || x.status === 200);
  await new Promise((res) => setTimeout(res, 300));
  const replay = await call('POST', '/api/v1/songs', { headers: hdr, body: { title: 'Concurrent Song', artist: 'Retry Band' } });
  const ids = new Set([...ok.map((x) => x.data.id), replay.data.id]);
  const groups = (await call('GET', '/api/v1/songs', { headers: G })).data.groups;
  const g = groups.find((x) => x.group_key === 'retry band|concurrent song');
  check('concurrent retries with one idempotency key create one song', ids.size === 1 && g && g.count === 1 && rs.every((x) => [200, 201, 409].includes(x.status)), { statuses: rs.map((x) => x.status), count: g?.count });
}
r = await call('GET', '/api/v1/songs', { headers: G });
const mystic = r.data.groups.find((g) => g.group_key === 'van morrison|into the mystic');
check('duplicate suggestions grouped', mystic && mystic.count >= 2, r.data.groups);
r = await call('GET', '/api/v1/admin/songs/export?format=csv', { headers: ADMIN });
const csv = new TextDecoder().decode(r.data);
check('export playlist CSV', r.status === 200 && csv.startsWith('group_key,title,artist,count') && csv.includes('Into the Mystic'));
r = await call('GET', '/api/v1/admin/songs/export?format=json', { headers: ADMIN });
check('export playlist JSON', r.status === 200 && Array.isArray(r.data.groups));
r = await call('GET', '/api/v1/admin/songs/export?format=csv', { headers: G });
check('guests cannot export playlist', r.status === 401);

// 12. Admin controls
r = await call('POST', '/api/v1/admin/emergency-stop', { headers: ADMIN, body: {} });
check('emergency stop', r.status === 200);
{
  const f = new FormData();
  f.append('memory_text', 'after stop');
  r = await call('POST', '/api/v1/contributions', { headers: G, form: f });
  check('contributions refused after stop', r.status === 409);
}
await call('PATCH', '/api/v1/admin/settings', { headers: ADMIN, body: { contributions_open: true, auto_publish: true, event_mode: 'post_event' } });
{
  const f = new FormData();
  f.append('memory_text', 'post event memory');
  r = await call('POST', '/api/v1/contributions', { headers: G2, form: f });
  check('post-event contributions go to moderation', r.status === 201 && r.data.status === 'pending');
  const pid = r.data.id;
  const ss = await call('GET', '/api/v1/slideshow', { headers: screen1 });
  check('pending contribution not on slideshow', !ss.data.slides.some((s) => s.id === pid));
  r = await call('PATCH', `/api/v1/admin/contributions/${pid}`, { headers: ADMIN, body: { status: 'live' } });
  check('admin approves pending contribution', r.data.status === 'live');
}
r = await call('DELETE', `/api/v1/admin/reviewers/${reviewerAId}`, { headers: ADMIN });
r = await call('GET', '/api/v1/review/me', { headers: A });
check('revoked review link stops working', r.status === 403);
r = await call('GET', '/api/v1/admin/audit?limit=200', { headers: ADMIN });
check('audit history recorded', r.status === 200 && ['review.decide', 'contribution.create', 'asset.hide', 'settings.update'].every((a) => r.data.items.some((x) => x.action === a)));
r = await call('GET', '/api/v1/admin/stats', { headers: ADMIN });
check('admin stats', r.status === 200 && typeof r.data.storage_backend === 'string', r.data);
console.log(`storage backend: ${r.data.storage_backend}`);
void reviewerBId;

// 13. Scale: request paths must stay under the Workers Free D1 limit (enforced by the dev server)
{
  const bulk = [];
  for (let i = 0; i < 60; i++) {
    const f = new FormData();
    f.append('file', file(`bulk/b${String(i).padStart(2, '0')}.jpg`, 'image/jpeg'), `b${i}.jpg`);
    const x = await call('POST', '/api/v1/admin/media', { headers: ADMIN, form: f });
    if (x.status === 201 || x.status === 200) bulk.push(x.data.id);
  }
  check('bulk import of 60 photos', bulk.length === 60);
  r = await call('GET', '/api/v1/admin/media?limit=200', { headers: ADMIN });
  check('admin media list of 60+ items within query limit', r.status === 200 && r.data.items.length >= 60, r.status === 200 ? r.data.items.length : r.data);
  r = await call('GET', '/api/v1/admin/media', { headers: ADMIN });
  check('admin media default page (50) within query limit', r.status === 200 && r.data.items.length === 50);
  r = await call('GET', '/api/v1/admin/contributions?limit=200', { headers: ADMIN });
  check('admin contributions list within query limit', r.status === 200);
  r = await call('POST', '/api/v1/admin/reviewers', { headers: ADMIN, body: { name: 'Reviewer C' } });
  const C = { Authorization: `Bearer ${r.data.token}` };
  r = await call('POST', '/api/v1/review/next', { headers: C, body: { count: 20 } });
  check('reviewer gets 20 leases within query limit', r.status === 200 && r.data.items.length === 20, r.status === 200 ? r.data.items.length : r.data);
  const leasedC = r.data.items.map((i) => i.asset_id);
  await call('PATCH', `/api/v1/admin/media/${leasedC[0]}`, { headers: ADMIN, body: { visibility: 'hidden' } });
  await call('PATCH', `/api/v1/admin/media/${leasedC[1]}`, { headers: ADMIN, body: { review_state: 'set_aside' } });
  r = await call('POST', '/api/v1/review/next', { headers: C, body: { count: 20 } });
  const again = r.data.items.map((i) => i.asset_id);
  check('hidden or admin-decided photos leave the reviewer queue', !again.includes(leasedC[0]) && !again.includes(leasedC[1]) && again.length === 20, { len: again.length });
  r = await call('GET', '/api/v1/slideshow', { headers: { 'X-Event-Code': CODE, 'X-Visitor-Id': randomUUID() } });
  check('slideshow snapshot within query limit', r.status === 200);
  await call('PATCH', '/api/v1/admin/settings', { headers: ADMIN, body: { site_mode: 'open', event_mode: 'live', contributions_open: true, auto_publish: true, live_priority_seconds: 600 } });
  let made = 0;
  for (let i = 0; i < 30; i++) {
    const g = new FormData();
    g.append('memory_text', `Synthetic live memory ${i}`);
    const x = await call('POST', '/api/v1/contributions', { headers: { 'X-Event-Code': CODE, 'X-Visitor-Id': randomUUID() }, form: g });
    if (x.status === 201 && x.data.status === 'live') made++;
  }
  check('30 live contributions accepted', made === 30, made);
  r = await call('POST', '/api/v1/admin/emergency-stop', { headers: ADMIN, body: { hide_live: true } });
  check('emergency stop hides a busy live lane within query limit', r.status === 200 && r.data.hidden.length >= 30, r.status === 200 ? r.data.hidden.length : r.data);
  r = await call('GET', '/api/v1/slideshow', { headers: { 'X-Event-Code': CODE, 'X-Visitor-Id': randomUUID() } });
  check('no live-lane contributions remain on the slideshow', !r.data.slides.some((x) => x.live));
  r = await call('GET', '/api/v1/admin/settings', { headers: ADMIN });
  check('emergency stop paused guest activity', r.data.contributions_open === false && r.data.reactions_open === false);
  const f = new FormData();
  f.append('file', file('big.jpg', 'image/jpeg'), 'big.jpg');
  r = await call('POST', '/api/v1/admin/media', { headers: ADMIN, form: f });
  const bigId = r.data.id;
  r = await call('GET', `/api/v1/admin/media/${bigId}/original`, { headers: ADMIN });
  check('large original round-trips byte-identical', r.status === 200 && Buffer.compare(Buffer.from(r.data), readFileSync(`${FIX}/big.jpg`)) === 0);
}

// 9. Analytics records anonymous visits and remains private to organizers.
{
  const prior = await call('GET', '/api/v1/admin/analytics', { headers: ADMIN });
  const visitor = { 'X-Event-Code': CODE, 'X-Visitor-Id': randomUUID() };
  const visit = await call('POST', '/api/v1/analytics/visit', { headers: visitor, body: { page: '/guestbook' } });
  check('guestbook visit recorded', visit.status === 200);
  await call('POST', '/api/v1/analytics/visit', { headers: visitor, body: { page: '/guestbook' } });
  await call('POST', '/api/v1/analytics/visit', { headers: visitor, body: { page: '/' } });
  const after = await call('GET', '/api/v1/admin/analytics', { headers: ADMIN });
  check('analytics separates page views from daily unique browsers', after.status === 200 && after.data.pageviews === prior.data.pageviews + 3 && after.data.today.browsers === prior.data.today.browsers + 1);
  check('analytics only returns aggregates', !JSON.stringify(after.data).includes('browser_hash') && !JSON.stringify(after.data).includes(visitor['X-Visitor-Id']));
  check('analytics admin gate', (await call('GET', '/api/v1/admin/analytics')).status === 401);
  check('private page tracking needs code', (await call('POST', '/api/v1/analytics/visit', { headers: { 'X-Visitor-Id': randomUUID() }, body: { page: '/guestbook' } })).status === 401);
}
// restore holding
await call('PATCH', '/api/v1/admin/settings', { headers: ADMIN, body: { site_mode: 'holding', event_mode: 'pre_event', contributions_open: false } });

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${results.filter((x) => x.startsWith('FAIL')).length} failed`);
