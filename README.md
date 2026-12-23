# Remember Mark Severson

The memorial at [markseverson.net](https://markseverson.net) has one supported backend: `remember-mark-platform` (Cloudflare Worker + existing D1 database), with the frontend under `web/`.

- `worker/src/`: the production API and service routes.
- `web/`: the memorial frontend.
- `migrations/`: production D1 schema changes.
- `docs/platform/README.md`: production operations, administrator access and deployment.
- `docs/platform/backend-audit-2026-12-23.md`: the legacy-backend retirement and migration audit.

The separate standalone backend formerly under `service/` is retired. Do not deploy, recreate, or target it. Its implementation remains recoverable in Git history, not in the active tree.
