# Backend consolidation — 2026-12-23

## Authoritative deployment

- Production: `https://markseverson.net`; Worker `remember-mark-platform`, D1 database `remember-mark-platform`.
- `platform.markseverson.net` is an existing alias to the same production Worker and data, not an independent preview. Retain it for continuity during the service; do not send it as the canonical link.
- Production admin login is controlled by Cloudflare Access and the Worker's `ADMIN_EMAILS` secret. The old shared ADMIN/EVENT credentials are not supported.

## Completed live retirement

The obsolete `remember-markseverson` Worker had no attached domain, traditional route, workers.dev URL, preview URL, schedule, or binding from the canonical Worker. It was deleted without force. The apex and canonical Worker remained unchanged.

The old D1 database contained exactly 540 pending imported images, no guest media, no names or stories on those rows, no songs or reactions, one old review invitation, and two mutually reversing audit events. The current database contained exactly 540 corresponding imports plus a new asset and newer memorial activity.

Validation before database deletion:

- 540/540 exact source-reference matches; 540/540 decoded byte-length matches.
- 540/540 legacy JPEG SHA-256 hashes matched the live asset SHA-256 values.
- 540/540 actual live stored image bytes independently hashed to those same values.
- 541/541 live asset blobs existed and matched recorded byte lengths at audit time.
- All 20 account Workers checked; zero bindings to the legacy D1 database.

After these checks, the obsolete D1 database was deleted. Cloudflare confirmed the old Worker and D1 database were absent and production Worker and D1 database remained present. No other project resources, live domain, Access applications, or active data were changed.

## Repository retirement

Remove `service/` and its separate CI test. Keep historical code in Git history. Use the root Worker + frontend as the only supported implementation. Deploy only to the existing production Worker, with checks against the expected domain, existing database and existing Access app(s). Do not create an alternate backend; test locally with synthetic data.

## Remaining hardening

- Keep the preview alias only for existing links/ongoing work; later replace it with an explicit redirect to the apex once no one depends on the alternate admin URL. It is not data isolation.
- Add/remove named administrators through the existing Access policy and Worker allowlist; use limited reviewer links where appropriate. No shared admin secret or ad hoc public admin invitation should be used.
- Production is receiving contributions during the service. Other open feature PRs must continue to use the root Worker/Frontend API and must not deploy the legacy service.
