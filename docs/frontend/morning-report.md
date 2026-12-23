# Frontend morning report, December 23, 2026

> **Historical report:** Superseded by the production cutover. The live site uses `remember-mark-platform`; see the [backend audit](../platform/backend-audit-2026-12-23.md). Do not follow the outdated deployment recommendations below.

## 1. What is working

All seven pages: home, memories, share, music, slideshow, reviewer and admin. They run on Duet's backend (PR #1) in a local test, and also with no backend at all.

## 2. Where to see it

- A private preview page with sample content. The link is in the Claude conversation.
- Screenshots in [`docs/frontend/screenshots`](screenshots).
- `cd web && npm install && npm run dev` on any computer with Node 22.

It is **not** on markseverson.net.

## 3. What was tested

- 14 unit tests, plus browser tests of every page at 320, 360, 390, 690, 820, 1440 and 1920 pixels wide, in Chromium and in WebKit, the engine iPhones use.
- With Duet's Worker running locally: event code, uploads, live slideshow, reactions, removal requests, takedowns, approval, songs, and reviewing with undo.
- An hour of simulated slideshow, a network outage with recovery, takedowns during an outage, and uploads that fail halfway.

Not tested: physical phones, a real television, the venue's network, HEIC photographs from a real iPhone, screen readers, or Cloudflare's sign-in for admin.

## 4. What is unfinished

- No real photographs are in it. The homepage needs one of Mark.
- The livestream link and homepage photograph can't be saved from admin until the backend adds those fields. The livestream link can be set in `web/src/content.ts` meanwhile.
- The deploy workflow needs one step to build the frontend.

## 5. What needs the owner

1. **Choose one system.** markseverson.net currently serves Codex's separate version (PR #2), with its own database and API. This frontend runs on Duet's backend (PR #1), not on Codex's. Recommended: Duet's backend with this frontend. It is the pairing that was tested together, and it covers the brief. Photographs, songs or reviews already added on the live site would need moving before any switch.
2. **Allow Duet to deploy.** Its workflow needs two GitHub secrets, `CLOUDFLARE_API_TOKEN` and `ADMIN_EMAILS` (steps in `docs/platform/README.md` on `duet/platform`). It deploys to platform.markseverson.net and leaves the live site alone unless told otherwise, so this can be tried safely.
3. **Upload limits.** Duet's backend accepts 40 photographs every 10 minutes from one Wi-Fi network. That is too low for a room full of people. The request is with Duet.
4. **Confirm the words** on the homepage, in `web/src/content.ts`.
