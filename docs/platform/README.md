# Platform: backend, infrastructure and deployment

Owner: platform (Claude, backend). Frontend and media-import agents build against [the API contract](../api-contract.md).

## Layout

| Path | What |
|---|---|
| `worker/src/` | Cloudflare Worker (TypeScript, no framework). `index.ts` entry and page gating, `routes.ts` API, `core.ts` auth/settings/rate limits, `slides.ts` slideshow eligibility, `media.ts` file sniffing + metadata stripping, `storage.ts` R2/D1 media adapter |
| `migrations/` | D1 schema (`0001_init.sql`) |
| `public/` | Static assets served by the Worker. `_holding.html` is the holding page; the frontend build goes here too |
| `scripts/` | `provision.mjs` (deploy-time Cloudflare setup), `e2e.mjs` (full-flow test), `seed-dev.mjs`, `make-fixtures.py` (synthetic test images) |
| `.github/workflows/` | `ci.yml` (PRs: typecheck, unit, local end-to-end), `deploy.yml` (manual production deploy) |

## Resources (all named for this project only)

| Resource | Name | Notes |
|---|---|---|
| Worker | `remember-mark-platform` | preview: `platform.markseverson.net`; production (owner's choice): `markseverson.net` + `www` (www redirects); `workers.dev` and preview URLs off |
| D1 | `remember-mark-platform` | data, settings, audit, server-generated signing key; media fallback store |
| R2 | `remember-mark-platform-media` | private originals and derivatives; never public. Optional: without R2 the Worker stores media in D1 |
| Access app | `Remember Mark platform admin (<host>)` | edge login for `<host>/admin*` pages, allow-list from the `ADMIN_EMAILS` secret. `/api/v1/admin*` is verified by the Worker (Access session or `adm_` key) |

Names differ on purpose from the `remember-markseverson` Worker and D1 database that the `codex/service` branch (PR #2) already deployed to `markseverson.net`. The two never share a database, and this workflow refuses to move a hostname that another Worker holds unless the owner passes `take_over_apex=yes`.

Free-tier fit: Workers free (100k requests/day), D1 free (5 GB, 5M reads/day, 100k writes/day), R2 free tier (10 GB) if R2 is enabled. Nothing here starts a paid plan.

## Deploying

Production deploys run from GitHub Actions (`Deploy to markseverson.net`, manual trigger). One-time setup by the owner:

1. Create a Cloudflare API token (dash → My Profile → API Tokens → Create Token → Custom) with:
   - Account · Workers Scripts · Edit
   - Account · D1 · Edit
   - Account · Workers R2 Storage · Edit
   - Account · Access: Apps and Policies · Edit
   - Account · Access: Organizations, Identity Providers, and Groups · Read
   - Account · Account Settings · Read
   - Zone (markseverson.net only) · Workers Routes · Edit
   - Zone (markseverson.net only) · DNS · Edit
   - Zone (markseverson.net only) · Zone · Read
2. In the GitHub repo → Settings → Secrets and variables → Actions → New repository secret:
   - `CLOUDFLARE_API_TOKEN` = the token
   - `ADMIN_EMAILS` = the email(s) allowed into admin, comma separated
3. Actions → Deploy memorial platform → Run workflow (branch `duet/platform` until PR #1 merges, then `main`).
   - `target=preview` (default) deploys to `platform.markseverson.net`, held behind the holding page.
   - `target=production` plus `take_over_apex=yes` moves `markseverson.net` to this Worker. Only do this once you've chosen this backend over the one on PR #2.

The workflow provisions D1/R2/Access idempotently, applies migrations, deploys, sets the admin allow-list as a Worker secret, and smoke-tests the holding page and the admin lock.
If the domain already has an A/AAAA/CNAME record on `markseverson.net` or `www`, the custom-domain step fails; delete those records (they would be left from the Hover setup) and re-run.

## Privacy gates (server enforced)

- `site_mode=holding` (the default after deploy): every page except `/admin` and `/review` shows the holding page; guest APIs answer `404 site_not_open`; public media URLs are refused.
- Guest APIs need the event code. Reviewers need their private link. Admin needs Access (or an `adm_` API key created by a signed-in admin).
- Images are served only through short-lived signed URLs, re-checked on every request, with location/camera metadata removed.
- Originals never leave admin endpoints. Nothing is physically deleted by review or hiding.

## Running the memorial (owner runbook)

All of these are admin API calls today (`/admin` UI from the frontend, or the platform ops page at `/admin/ops/`):

1. Before: `POST /admin/event-code` → print the share link/QR. Add reviewers with `POST /admin/reviewers` and send each their link.
2. Opening: `PATCH /admin/settings {"site_mode":"open","event_mode":"live","contributions_open":true}`.
3. Something wrong on screen: `POST /admin/media/{id}/hide` or `PATCH /admin/contributions/{id} {"status":"hidden"}` — screens drop it on their next poll (≈5 s).
4. Everything wrong: `POST /admin/emergency-stop {"hide_live":true}`.
5. After: `PATCH /admin/settings {"event_mode":"post_event"}` (new contributions wait for approval), or `{"site_mode":"closed"}` (read-only).

## Local development

```bash
npm install
npm run db:migrate:local
npm run dev            # http://localhost:8787, ENVIRONMENT=development
npm run seed:dev       # synthetic data, event code DEV-CODE-0000, prints a reviewer link
npm run check          # typecheck + unit tests
npm run test:e2e       # full flow against the local Worker (synthetic data only)
```

Local admin: send header `X-Dev-Admin: 1` (only honoured when `ENVIRONMENT=development`).

In development the Worker counts D1 queries per request and fails any request over 50, the Workers Free limit, so the end-to-end test catches paths that would break in production.
