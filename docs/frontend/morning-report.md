# Frontend morning report, December 23, 2026

## 1. What is working

All seven pages: home, memories, share, music, slideshow, reviewer and admin. They run on Duet's backend (PR #1) in a local test, and also with no backend at all.

## 2. Where to see it

- A private preview page with sample content. The link is in the Claude conversation.
- Screenshots in [`docs/frontend/screenshots`](screenshots).
- `cd web && npm install && npm run dev` on any computer with Node 22.

It is **not** on markseverson.net.

## 3. What was tested

- 13 unit tests, plus browser tests of every page at 320, 360, 390, 690, 820, 1440 and 1920 pixels wide, in Chromium and in WebKit, the engine iPhones use.
- With Duet's Worker running locally: event code, uploads, live slideshow, reactions, removal requests, takedowns, approval, songs, and reviewing with undo.
- An hour of simulated slideshow, a network outage with recovery, a reload while offline, and uploads that fail halfway.

Not tested: physical phones, a real television, the venue's network, HEIC photographs from a real iPhone, screen readers, or Cloudflare's sign-in for admin.

## 4. What is unfinished

- No real photographs are in it. The homepage needs one of Mark.
- The livestream link and homepage photograph can't be saved from admin until the backend adds those fields. The livestream link can be set in `web/src/content.ts` meanwhile.
- The deploy workflow needs one step to build the frontend.

## 5. What needs the owner

1. **Choose one system.** markseverson.net currently serves Codex's separate version (PR #2). Duet's backend (PR #1) uses the same Worker name, domain and database name, so deploying it replaces Codex's site. The two store data differently: anything guests or reviewers have already added there would need moving first.
2. **Upload limits.** Duet's backend accepts 40 photographs every 10 minutes from one Wi-Fi network. That is too low for a room full of people. The request is with Duet.
3. **Confirm the words** on the homepage, in `web/src/content.ts`.
