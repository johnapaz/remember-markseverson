# Remember Mark — API contract (v1)

Status: **stable draft 1** (2026-12-23). Implemented in `worker/src/` on `duet/platform`; every endpoint below is covered by `scripts/e2e.mjs` unless noted. Owner: platform (backend/infrastructure).
Consumers: frontend (Claude), media processing and imports (Dot).

Changes to this file go through a PR on `duet/platform` or a PR that targets it.
Additive changes (new optional fields, new endpoints) are allowed without a version bump.
Breaking changes require `/api/v2` or explicit agreement in the PR.

## Contents

1. Conventions
2. Authorization scopes
3. Site modes and privacy gates
4. Errors
5. Object schemas
6. Public and guest endpoints
7. Reactions and removal requests
8. Guest contributions
9. Slideshow and live updates
10. Music
11. Photo review (invited reviewers)
12. Admin endpoints
13. Media files
14. Limits
15. Frontend integration notes
16. Import integration notes (Dot)

---

## 1. Conventions

- Root: `https://markseverson.net/api/v1` in production, `https://platform.markseverson.net/api/v1` on the preview host. Clients should use relative `/api/v1` paths. Same-origin only; no CORS for third-party origins.
- JSON bodies use `Content-Type: application/json; charset=utf-8`. Uploads use `multipart/form-data`.
- Timestamps are ISO 8601 UTC strings with milliseconds, e.g. `2026-12-23T18:04:05.123Z`.
- Identifiers are opaque, prefixed strings. Never parse them.

  | Prefix | Object |
  |---|---|
  | `ast_` | media asset (photo or video) |
  | `src_` | import source (album/provenance) |
  | `con_` | guest contribution |
  | `rmv_` | removal request |
  | `rvw_` | reviewer |
  | `dec_` | review decision |
  | `sng_` | song suggestion |
  | `key_` | admin API key |
  | `aud_` | audit entry |

- Every mutating public request **should** send `Idempotency-Key: <uuid>`. Replaying the same key with
  the same route within 24 h returns the original response with header `Idempotent-Replay: true`.
- Anonymous visitors send `X-Visitor-Id: <uuid v4>`. The frontend creates it once, keeps it in
  `localStorage` (`rm.visitorId`), and sends it on every request. The server stores only a keyed hash.
- Lists use cursor pagination: request `?cursor=<opaque>&limit=<n>`; response has `next_cursor` (string or `null`).
- Unknown request fields are ignored. Unknown response fields must be ignored by clients.

## 2. Authorization scopes

| Scope | How it is presented | Grants |
|---|---|---|
| `public` | nothing | `GET /public/config`, holding page |
| `guest` | header `X-Event-Code: <code>` (or `?code=` on the share link; the frontend should move it into storage `rm.eventCode` and send the header) | gallery, slideshow, reactions, removal requests, contributions, songs — only when the site mode allows it (§3) |
| `screen` | same as `guest`; screens are just guests with their own `X-Visitor-Id` | slideshow |
| `reviewer` | `Authorization: Bearer rv_<token>` from the private invite link `https://markseverson.net/review#t=rv_<token>` | `/review/*` only |
| `admin` | Cloudflare Access session (browser, header `Cf-Access-Jwt-Assertion` added by Cloudflare) **or** `Authorization: Bearer adm_<key>` (scripts, e.g. imports) | everything under `/admin/*`, plus all guest and reviewer reads |

- Event codes, reviewer tokens and admin keys are stored hashed. They are shown once, at creation.
- Reviewer tokens and admin keys are revocable. Revocation takes effect on the next request.
- The reviewer token is in the URL **fragment** (`#t=`) so it is not sent in `Referer` or logged by proxies.
  The frontend reads it, stores it in `sessionStorage` (`rm.reviewToken`), and sends it as a bearer token.
- Admin pages (`/admin*`) sit behind the Cloudflare Access login at the edge. `/api/v1/admin/*` is not behind the
  edge login (so `adm_` keys work for scripts); the Worker itself verifies either the Access session (the
  `CF_Authorization` cookie or `Cf-Access-Jwt-Assertion` header, RS256, audience-bound, email allow-list) or a hashed `adm_` key.

## 3. Site modes and privacy gates

`GET /public/config` tells the frontend what to show. Admin changes these with `PATCH /admin/settings`.

| Setting | Values | Default | Meaning |
|---|---|---|---|
| `site_mode` | `holding`, `open`, `closed` | `holding` | `holding`: only the holding page and admin/reviewer flows work; all guest endpoints return `404 site_not_open`. `open`: guest flows work with a valid event code. `closed`: read-only for guests (no new contributions, reactions or songs). |
| `event_mode` | `pre_event`, `live`, `post_event` | `pre_event` | `live`: valid contributions publish immediately. `pre_event`/`post_event`: contributions go to moderation (`pending`). |
| `contributions_open` | bool | `false` | Master switch for `POST /contributions`. |
| `auto_publish` | bool | `true` | Even in `live`, `false` sends new contributions to `pending`. |
| `songs_open` | bool | `true` | Master switch for `POST /songs`. |
| `reactions_open` | bool | `true` | Master switch for reactions. |
| `live_priority_seconds` | int | `300` | How long a new contribution stays in the high-priority live lane. |
| `slide_duration_ms` | int | `8000` | Default photo slide duration. |
| `memory_slide_duration_ms` | int | `12000` | Default text-memory slide duration. |
| `transition_ms` | int | `1200` | Crossfade length. |
| `poll_interval_ms` | int | `5000` | Suggested polling interval for slideshow screens. |
| `removal_auto_hide_threshold` | int | `0` | If > 0, an item with this many open removal requests from distinct visitors is hidden automatically. `0` = off. |

Privacy rules the server enforces (clients must not rely on hiding things themselves):

- Hidden items, unapproved photos and `pending` contributions are never returned by guest endpoints.
- Originals and source URLs are never returned outside admin endpoints.
- Removal requests never affect public counts and are never returned to guests (except the requester's own `mine.removal_requested` flag).
- Public image bytes come from derivatives or from an on-the-fly metadata-stripped copy (§13).

## 4. Errors

Every non-2xx response has this body:

```json
{ "error": { "code": "validation_failed", "message": "memory_text is too long (max 4000)", "details": { "field": "memory_text" } } }
```

| HTTP | `code` | When |
|---|---|---|
| 400 | `bad_request` | malformed JSON, missing header |
| 400 | `validation_failed` | field invalid; `details.field` names it |
| 401 | `unauthorized` | missing/invalid credential (event code, reviewer token, admin) |
| 403 | `forbidden` | credential valid but not allowed, or revoked |
| 404 | `not_found` | unknown id, or hidden from this scope |
| 404 | `site_not_open` | guest endpoint while `site_mode=holding` |
| 409 | `conflict` | e.g. review decision on an asset already decided by someone else |
| 409 | `contributions_closed` | contributions/songs/reactions switched off or `site_mode=closed` |
| 413 | `payload_too_large` | file or body over limit (§14) |
| 415 | `unsupported_media_type` | file type not allowed (checked by content, not extension) |
| 429 | `rate_limited` | header `Retry-After: <seconds>` |
| 503 | `storage_unavailable` | media store not reachable |
| 500 | `internal` | anything else; `details.request_id` is included |

## 5. Object schemas

### Image

```json
{
  "display_url": "/api/v1/media/ast_01HX.../display?exp=1767052800&sig=Zm9v",
  "thumb_url": "/api/v1/media/ast_01HX.../thumb?exp=1767052800&sig=YmFy",
  "width": 2048,
  "height": 1365,
  "mime": "image/jpeg",
  "alt": "Mark laughing on a boat"
}
```

URLs are relative, signed and valid for at least 12 hours. Refetch the list to refresh them.
`width`/`height` may be `null` when unknown. `alt` is the caption or `null`.

### Reactions summary

```json
{ "love": 12, "moved": 4, "mine": { "love": true, "moved": false, "removal_requested": false } }
```

`mine` is present only when `X-Visitor-Id` was sent. There is never a public removal count.

### Slide (used by gallery and slideshow)

```json
{
  "id": "ast_01HXAMPLE",
  "kind": "photo",
  "target_type": "asset",
  "image": { "...": "Image" },
  "caption": "Lake Tahoe, 2019",
  "memory_text": null,
  "contributor_name": null,
  "favorite": true,
  "weight": 2.5,
  "live": false,
  "live_until": null,
  "reactions": { "...": "Reactions summary" },
  "created_at": "2026-12-23T04:00:00.000Z",
  "updated_at": "2026-12-23T05:10:00.000Z"
}
```

- `kind`: `photo` (approved imported photo), `contribution_photo` (guest photo, optional memory text), `memory` (guest text only, `image` is `null`).
- `id` is an `ast_` id for imported photos and a `con_` id for contributions. `target_type` is `asset` or `contribution` and is what reaction endpoints take.
- `weight` ≥ 1. Base 1; favorite +1; love adds up to +1.5 (`min(1.5, log2(1 + love) / 2)`); moved adds up to +0.5.
- `live` is true while `now < live_until`.

### Contribution (as returned to the submitter and to admin)

```json
{
  "id": "con_01HXAMPLE",
  "status": "live",
  "display_name": "Sam",
  "memory_text": "He taught me to fish...",
  "asset_id": "ast_01HXAMPLE",
  "image": { "...": "Image or null" },
  "live_until": "2026-12-23T19:05:00.000Z",
  "created_at": "2026-12-23T19:00:00.000Z"
}
```

`status`: `live` (published), `pending` (awaiting moderation), `hidden`.

### Asset (admin and reviewer view)

```json
{
  "id": "ast_01HXAMPLE",
  "media_type": "image",
  "mime": "image/jpeg",
  "bytes": 3481234,
  "width": 4032,
  "height": 3024,
  "sha256": "9f2c...",
  "origin": "import",
  "source": { "id": "src_01HX", "label": "Facebook tagged photos", "kind": "facebook" },
  "source_ref": "Mark_014.jpg",
  "taken_at": "2019-07-04T00:00:00.000Z",
  "caption": null,
  "review_state": "approved",
  "favorite": false,
  "visibility": "visible",
  "derivatives": [ { "variant": "display", "mime": "image/jpeg", "width": 2048, "height": 1536, "bytes": 512000 } ],
  "image": { "...": "Image" },
  "decisions": 1,
  "created_at": "2026-12-23T03:00:00.000Z",
  "updated_at": "2026-12-23T05:00:00.000Z"
}
```

- `review_state`: `unreviewed`, `approved`, `set_aside`, `unsure`.
- `visibility`: `visible`, `hidden`. Hidden always wins over approved.
- Slideshow-eligible = `review_state = approved` AND `visibility = visible` AND media_type `image`.
- `source.url` and `source_ref` appear in admin responses only, never to reviewers.

### Song

```json
{
  "id": "sng_01HXAMPLE",
  "title": "Into the Mystic",
  "artist": "Van Morrison",
  "url": "https://open.spotify.com/track/...",
  "contributor_name": "Dana",
  "story": "Every road trip...",
  "group_key": "van morrison|into the mystic",
  "created_at": "2026-12-23T19:00:00.000Z"
}
```

## 6. Public and guest endpoints

### `GET /public/config` — scope `public`

```json
{
  "site_mode": "holding",
  "event_mode": "pre_event",
  "requires_event_code": true,
  "contributions_open": false,
  "songs_open": true,
  "reactions_open": true,
  "slideshow": { "slide_duration_ms": 8000, "memory_slide_duration_ms": 12000, "transition_ms": 1200, "poll_interval_ms": 5000 },
  "limits": { "max_upload_bytes": 15728640, "max_memory_chars": 4000, "accepted_types": ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"] },
  "server_time": "2026-12-23T09:00:00.000Z"
}
```

### `POST /session/check` — scope `guest`

Validates an event code without side effects. Body `{}`. `200 { "ok": true }` or `401 unauthorized`.

### `GET /gallery` — scope `guest`

Query: `cursor`, `limit` (1–100, default 50), `filter` = `all` | `favorites` | `recent` (contributions only).
Response `{ "items": [Slide], "next_cursor": null }`, ordered by `created_at` descending for `recent`, otherwise by `taken_at`/`created_at` ascending.

## 7. Reactions and removal requests — scope `guest`, requires `X-Visitor-Id`

### `PUT /reactions/{target_type}/{target_id}/{kind}`

`target_type`: `asset` | `contribution`. `kind`: `love` | `moved`. Body empty.
Idempotent: setting an already-set reaction is a no-op. `200` with the Reactions summary.

### `DELETE /reactions/{target_type}/{target_id}/{kind}`

Undo. Idempotent. `200` with the Reactions summary.

### `POST /removal-requests`

```json
{ "target_type": "asset", "target_id": "ast_01HXAMPLE", "reason": "optional, max 1000 chars" }
```

`202 { "id": "rmv_01HXAMPLE", "status": "received" }`. One open request per visitor per target (repeat returns the same id).
Shown to the requester as `mine.removal_requested = true`. Never counted publicly. Admin sees it immediately in `GET /admin/removal-requests`.

### `DELETE /removal-requests/{id}`

The same visitor withdraws their request. `200 { "id": "rmv_...", "status": "withdrawn" }`.

## 8. Guest contributions — scope `guest`

### `POST /contributions` (multipart/form-data)

Fields:

| Field | Required | Notes |
|---|---|---|
| `file` | one of `file` / `memory_text` | one image, ≤ `max_upload_bytes`; type checked by content |
| `memory_text` | one of `file` / `memory_text` | ≤ 4000 chars, plain text |
| `display_name` | no | ≤ 80 chars |
| `caption` | no | ≤ 300 chars, for the photo |

`201` with a Contribution. Header `Location: /api/v1/contributions/{id}`.
When `event_mode=live`, `auto_publish=true`, `contributions_open=true`: `status=live` and the slide appears in
`/slideshow` changes within one poll (target ≤ 10 s end to end). Otherwise `status=pending`.

Frontend guidance: before upload, resize to ≤ 2560 px on the long side and re-encode as JPEG (quality ≈ 0.85)
with a canvas. This strips camera metadata on the device and keeps uploads small. The server strips metadata
again regardless. HEIC that the browser cannot decode may be sent as-is; it is stored but only displayed once a
derivative exists (Dot's pipeline), so the response has `image: null` and the memory text (if any) is shown alone.

### `GET /contributions/{id}` — scope `guest`

Returns the Contribution only to the visitor that created it (same `X-Visitor-Id`), otherwise `404`.

## 9. Slideshow and live updates — scope `guest`/`screen`

### `GET /slideshow`

Query: `since` (cursor from a previous response; omit for a full snapshot), `limit` (snapshot page size, 1–500, default 500), `cursor` (snapshot pagination).

Full snapshot (no `since`):

```json
{
  "mode": "snapshot",
  "slides": [Slide],
  "next_cursor": null,
  "changes_cursor": "c_1842",
  "settings": { "slide_duration_ms": 8000, "memory_slide_duration_ms": 12000, "transition_ms": 1200, "poll_interval_ms": 5000, "live_priority_seconds": 300 },
  "server_time": "2026-12-23T19:00:00.000Z"
}
```

If `next_cursor` is non-null, fetch more pages with `?cursor=`. Then poll with `?since=<changes_cursor>`.

Incremental (`since=c_1842`):

```json
{
  "mode": "changes",
  "upserts": [Slide],
  "removed": ["ast_01HXAMPLE", "con_01HXAMPLE"],
  "changes_cursor": "c_1849",
  "settings": { "...": "as above" },
  "reset": false,
  "server_time": "2026-12-23T19:00:05.000Z"
}
```

- Cursors are per client. The server keeps no per-screen queue, so screens never consume each other's updates.
  Any number of screens can poll the same endpoint independently.
- `upserts` contains new or changed slides (new contribution, newly approved photo, favorite toggled, caption edit).
- `removed` lists ids that must leave circulation immediately (hidden, unapproved, contribution hidden). Remove them
  even if they are on screen right now.
- `reset: true` means the cursor is too old or invalid: discard state and take a new snapshot.
- Suggested poll: every `poll_interval_ms` (5 s). Back off to 30 s on errors.

Playback rules (client side, recommended):

1. Live lane first: any slide with `live = true` that this screen has not shown yet plays next, oldest first.
2. Then the normal deck: shuffle all slides, give each `ceil(weight)` tickets, never show the same id twice
   within the last 20 slides, and rebuild the deck when exhausted. Every slide appears at least once per cycle.
3. Durations: `memory` slides use `memory_slide_duration_ms`, others `slide_duration_ms`.

## 10. Music — scope `guest` (submit/list), `admin` (export)

### `POST /songs`

```json
{ "title": "Into the Mystic", "artist": "Van Morrison", "url": "https://...", "contributor_name": "Dana", "story": "..." }
```

At least one of `title` / `artist`. `url` must be `https://` (any host; it is shown as text plus link, never embedded).
`201` with a Song.

### `GET /songs`

`{ "groups": [ { "group_key": "van morrison|into the mystic", "title": "Into the Mystic", "artist": "Van Morrison", "count": 3, "urls": ["https://..."], "suggestions": [Song] } ] }`
ordered by `count` descending, then first suggestion time. Hidden songs are excluded.

### `GET /admin/songs/export?format=csv|json`

CSV columns: `group_key,title,artist,count,urls,contributors,stories,first_suggested_at`. `Content-Disposition: attachment`.

## 11. Photo review — scope `reviewer`

Invite link: `https://markseverson.net/review#t=rv_<token>`. No account needed.

### `GET /review/me`

```json
{ "reviewer": { "id": "rvw_01HX", "name": "Aunt Jo" }, "stats": { "decided": 40, "approved": 31, "set_aside": 6, "unsure": 3, "favorites": 5 }, "progress": { "...": "Progress" } }
```

### `POST /review/next`

Body `{ "count": 5 }` (1–20). Leases up to `count` photos to this reviewer for 10 minutes.
Photos chosen: `unreviewed` first, then `unsure` not yet marked unsure by this reviewer; skip photos leased to others.
Calling again returns this reviewer's still-valid leases first, so refreshes do not lose work.

```json
{ "items": [ { "asset_id": "ast_01HX", "image": { "...": "Image" }, "caption": null, "lease_expires_at": "2026-12-23T09:20:00.000Z" } ], "remaining": 212 }
```

### `POST /review/decisions`

```json
{ "asset_id": "ast_01HX", "decision": "approve" }
```

`decision`: `approve` | `set_aside` | `favorite` | `unsure`. `favorite` = approve + favorite.
`201 { "id": "dec_01HX", "asset_id": "...", "decision": "approve", "review_state": "approved", "favorite": false, "created_at": "..." }`.
`409 conflict` if another reviewer already gave a final decision (`approve`/`set_aside`/`favorite`) after this lease; the response includes `details.review_state`.
Releases the lease. Approved photos become slideshow-eligible immediately (they appear in `/slideshow` changes).

### `POST /review/decisions/{id}/undo`

Reviewer may undo their own decision (any age). The asset returns to the state implied by the latest remaining decision
(or `unreviewed`), and is removed from the slideshow if it is no longer approved. `200` with the updated asset state.

### `GET /review/progress`

`{ "total": 300, "unreviewed": 120, "approved": 150, "set_aside": 20, "unsure": 10, "favorites": 25, "leased": 8, "reviewers": [ { "id": "rvw_..", "name": "..", "decided": 40 } ] }`

## 12. Admin endpoints — scope `admin`

All writes are recorded in the audit log with the actor (`admin:<email>` or `key:<key id>`).

| Method & path | Purpose |
|---|---|
| `GET /admin/me` | who you are: `{ "actor": "admin:john@...", "via": "access" }` |
| `GET /admin/stats` | counts of everything, open removal requests, storage backend |
| `GET /admin/settings` · `PATCH /admin/settings` | read/update any §3 setting; body is a partial object |
| `POST /admin/event-code` | generate a new event code (shown once): `{ "code": "MARK-7Q4K-2PZD", "share_url": "https://markseverson.net/share?code=MARK-7Q4K-2PZD" }`; old code stops working. Body may set `{ "code": "custom" }` (≥ 8 chars) |
| `POST /admin/emergency-stop` | one call: `contributions_open=false`, `auto_publish=false`, `reactions_open=false`, `songs_open=false`. Optional body `{ "hide_live": true }` hides every contribution still in the live lane |
| `POST /admin/sources` · `GET /admin/sources` | create/list import sources `{ "label", "kind": "facebook|instagram|google_photos|upload|other", "url" (private), "notes" }` |
| `POST /admin/media` | import one original (multipart: `file`, optional `meta` JSON: `{ "source_id", "source_ref", "caption", "taken_at", "review_state", "favorite" }`). Dedupes on sha256: an identical file returns `200` with the existing asset and `"duplicate": true`; new → `201` |
| `GET /admin/media` | list; filters `review_state`, `visibility`, `origin`, `source_id`, `favorite`, `has_derivative`, `cursor`, `limit` (≤ 200) |
| `GET /admin/media/{id}` | one asset (admin view) |
| `PATCH /admin/media/{id}` | `{ "caption", "taken_at", "favorite", "review_state", "visibility" }` — admin override; recorded as decision by admin |
| `PUT /admin/media/{id}/derivatives/{variant}` | upload a processed derivative (raw body, `Content-Type` image mime, headers `X-Width`, `X-Height`). Variants: `display` (≤ 2560 px long side), `thumb` (≤ 480 px). Server strips metadata again |
| `GET /admin/media/{id}/original` | download the original (admin only) |
| `POST /admin/media/{id}/hide` · `POST /admin/media/{id}/unhide` | remove from / return to circulation at once |
| `GET /admin/contributions` · `PATCH /admin/contributions/{id}` | list (filter `status`) / set `{ "status": "live|pending|hidden" }`; `live` restarts the live lane only if `{ "relive": true }` |
| `GET /admin/removal-requests` · `PATCH /admin/removal-requests/{id}` | list (filter `status=open|actioned|dismissed`) / `{ "status": "actioned|dismissed", "hide_target": true }` |
| `GET /admin/songs` · `PATCH /admin/songs/{id}` | list all, `{ "hidden": true }` |
| `POST /admin/reviewers` | `{ "name": "Aunt Jo" }` → `{ "reviewer": {...}, "token": "rv_...", "invite_url": "https://markseverson.net/review#t=rv_..." }` (token shown once) |
| `GET /admin/reviewers` · `DELETE /admin/reviewers/{id}` | list with stats / revoke |
| `POST /admin/review/release-leases` | clear all leases |
| `POST /admin/api-keys` · `GET /admin/api-keys` · `DELETE /admin/api-keys/{id}` | script keys `{ "label": "Dot import" }` → `{ "key": "adm_...", ... }` shown once |
| `GET /admin/audit` | audit history, newest first, `cursor`, `limit` |

## 13. Media files

`GET /media/{asset_id}/{variant}?exp=&sig=` — variant `display` | `thumb` | `review`.

- The signature (HMAC-SHA256, server secret) binds asset id, variant and expiry. No other auth is needed, so `<img>` tags work.
- A signed URL is issued only to a scope allowed to see the asset at that moment. On every fetch the server re-checks
  visibility: once hidden, even a valid URL returns `404`.
- Served bytes: the stored derivative if present; otherwise a copy of the original with metadata removed (JPEG APP1/APP13/COM
  segments, PNG text/eXIf chunks, WebP EXIF/XMP chunks). HEIC/video without derivative → `404`.
- `Cache-Control: private, max-age=3600`. Originals are never served here.

## 14. Limits

| Item | Limit |
|---|---|
| Guest upload | 15 MiB, one file per contribution; jpeg, png, webp, heic/heif |
| Admin import | 60 MiB per file with R2 (30 MiB with the D1 fallback store); images above plus mp4/mov (`video/mp4`, `video/quicktime`) |
| Memory text | 4000 chars; caption 300; display name 80; song fields 200; song story 2000; removal reason 1000 |
| Rate limits (per visitor and per IP) | contributions 10 / 10 min per visitor and 600 / 10 min per network; reactions 120 / min; removal requests 20 / 10 min; songs 20 / 10 min; event-code failures 150 / 10 min per network (after that, even the right code waits) |
| Slideshow poll | 1 request / 2 s per visitor (faster gets `429`) |

Text is stored as plain text: control characters removed, length enforced, HTML never interpreted.
Clients must render user text as text (no `innerHTML`).

## 15. Frontend integration notes

- Static frontend is served by the same Worker from `public/` (Workers static assets). The frontend build should
  output into `public/` (keep `public/_holding.html`; platform owns `wrangler.jsonc`).
- All requests reach the Worker first. While `site_mode=holding`, every page except `/admin*` and `/review*` (and static files such as `.js`/`.css`) is answered with the holding page, so an unfinished frontend is never exposed.
- Media URLs live under `/api/v1/media/…` and come only from API responses.
- `/admin/ops/` is a small platform-owned fallback console (settings presets, event code, reviewers, removal requests, contributions, playlist export, API keys). The frontend owns the rest of `/admin`.
- Pages to provide: `/` (landing/gallery), `/share` (contribute, reads `?code=`), `/slideshow` (fullscreen screen),
  `/review` (reviewer, reads `#t=`), `/music`, `/admin` (behind Access).
- When `GET /public/config` reports `site_mode=holding`, show only the holding message.
- Local development: `npm run dev` serves the Worker with seed data (`npm run seed:dev`), event code `DEV-CODE-0000`,
  and an admin bypass header for local only (`X-Dev-Admin: 1`, ignored outside `ENVIRONMENT=development`).

## 16. Import integration notes (Dot)

1. Ask the owner (admin UI) for an API key, or use the one created for imports. Send `Authorization: Bearer adm_...`.
2. `POST /admin/sources` once per album (keep the album URL in `url`; it never leaves admin).
3. For each original: `POST /admin/media` with `meta.source_id` and `meta.source_ref` (e.g. `Mark_014.jpg`). Re-running is safe (sha256 dedupe).
4. For each asset: `PUT /admin/media/{id}/derivatives/display` and `/thumb` (stripped, sRGB, JPEG or WebP).
5. Video frames chosen as stills: import each frame as its own image asset with `source_ref` like `IG_abc123@00:01:12.500`.
6. `GET /admin/media?has_derivative=false` lists what still needs processing.
