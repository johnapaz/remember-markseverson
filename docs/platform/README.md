# Platform: backend, infrastructure and deployment

**Canonical production system:** `remember-mark-platform` serves [markseverson.net](https://markseverson.net). The older standalone `remember-markseverson` implementation under `service/` was retired. See [backend audit](backend-audit-2026-12-23.md).

## Layout

| Path | What |
|---|---|
| `worker/src/` | Cloudflare Worker: API, access controls, settings, slides and media |
| `web/` | Preact frontend; production assets build into `public/` |
| `migrations/` | D1 schema |
| `scripts/` | guarded deploy configuration, local test and fixture utilities |
| `.github/workflows/` | CI and manual production-only deployment |

## Production resources

| Resource | Canonical use |
|---|---|
| Worker | `remember-mark-platform` |
| Domain | `markseverson.net`; `platform.markseverson.net` is an existing alias to the same Worker, not a separate environment |
| D1 database | `remember-mark-platform`; authoritative memorial data and media |
| R2 | Not enabled for this deployment. Do not change storage without a tested migration. |
| Access | Existing production admin application, plus the existing alias application's audience where applicable |

## Giving a person admin access

1. In Cloudflare Zero Trust, find the existing Access application for `markseverson.net/admin` and its **Memorial administrators** Allow policy. Add the person's exact email address, preserving existing entries.
2. Update the Worker secret `ADMIN_EMAILS` for `remember-mark-platform` to the complete comma-separated authorized email list, preserving existing administrators. Access and the Worker's verified-JWT allowlist must both permit the person.
3. If preserving admin access through the alias, update its policy too.
4. Send the person https://markseverson.net/admin. They authenticate using their own email, not a shared administrator secret.
5. To revoke access, remove their email from both the policy and Worker secret; revoke active Access sessions where applicable.

For limited media review use the admin console's reviewer invitations instead. Never share an `adm_` automation key as a human login.

## Deploying

The manually triggered **Deploy memorial platform** workflow is production-only. It reads the existing Cloudflare resource bindings, refuses to operate if the canonical domain or D1 binding differs, preserves currently attached aliases and verifies existing Access protection. It does not create or take over infrastructure or overwrite the administrator allowlist.

The workflow requires the existing `CLOUDFLARE_API_TOKEN` repository secret with suitable account read permissions and the permissions to apply D1 migrations and deploy the existing Worker. Configure the Worker and Access policies explicitly outside deployment when administrator membership changes.

Use local synthetic data for development and test. A true preview environment would require independent Worker, database, Access policy, and storage; do not point a preview at production.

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
