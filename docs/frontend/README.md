# Frontend

Everything visitors, reviewers and organizers see. Lives in `web/`. Built against [the v1 API contract](../api-contract.md) on `duet/platform`.

## Run it

```bash
cd web
npm install
npm run dev          # works with no backend: sample content, saved in this browser only
npm run dev:api      # against the platform Worker on localhost:8787
npm test             # slideshow order, timing, link checks
npm run test:e2e     # browser tests at every screen size, Chromium and WebKit
```

`npx playwright install chromium webkit` is needed once before the browser tests.

## Ship it

```bash
cd web && npm ci && npm run build:platform   # writes into public/, keeps _holding.html and admin/ops
```

The platform deploy workflow needs that step before `wrangler deploy`. Built files are not committed.

To test the build on the real Worker, seed it as `docs/platform/README.md` describes, then:

```bash
BACKEND_URL=http://localhost:8787 npx playwright test --project=backend
```

## How it is put together

TypeScript, Preact and Vite. Preact and two self-hosted fonts are the only runtime dependencies. A guest's phone downloads about 20 KB of script; the slideshow, reviewer and admin pages load only when opened.

| Path | What |
|---|---|
| `src/content.ts` | Every word about Mark, the fundraiser link and a stopgap livestream link |
| `src/data/types.ts` | `DataAdapter`, the only door between the interface and the data |
| `src/data/api.ts` | The adapter for the v1 API |
| `src/data/local.ts` | The adapter that keeps everything in one browser |
| `src/lib/slide-queue.ts` | What the slideshow shows next |
| `src/lib/slideshow-engine.ts` | Timing, preloading, live updates, outages |
| `src/pages/` | One file per page |

A production build never falls back to local mode. If the API is unreachable the pages say so and keep what the person typed.

## Slideshow

Open `/slideshow?code=EVENT-CODE` on the computer driving the screen. It starts by itself.

| Key | Does |
|---|---|
| `F` or double-click | Fullscreen |
| `Space` | Pause or play |
| `←` `→` | Back, next |
| `H` | Hide this one on this screen, even with no connection |
| `R` | Reactions on or off |

Moving the mouse or tapping shows the same controls for a few seconds.

- `?invite=15` adds a "Do you have a photograph of Mark?" slide with a QR code after every 15 slides.
- `?reactions=0` starts with reactions off.
- Times follow the brief: 6 seconds, 9 for favorites, 12 for new photographs. Writing stays up at a slow reading pace. A long story gets up to four screens, then points to the site. These override the server's `slide_duration_ms` settings.
- Checks for changes every 3 seconds, and at least every 10 while the connection is failing.
- With no connection it keeps cycling through the photographs already loaded, about 40.

**On the day:** set the computer's own display sleep to "never", open the slideshow before guests arrive and leave it a few minutes so photographs load.

## QR codes

`web/public/qr-home.svg` opens the homepage and `qr-share.svg` opens the share page. Neither contains the event code, so guests are asked for it once. For a printed card, a QR of the `share_url` from the setup console skips that step.

## Requests for the platform

1. **Raise the upload limits before the service.** Contributions are limited to 10 per visitor and 40 per IP address in 10 minutes, and each photograph is one contribution. Everyone on the venue's Wi-Fi shares one IP address, so the whole room could send only 40 photographs in 10 minutes. Suggested while `event_mode=live`: 60 per visitor and 2,000 per IP.
2. **`livestream_url`** (https or `null`) in `/public/config` and `PATCH /admin/settings`. The admin form appears by itself once the field exists.
3. **Homepage photograph:** `hero: { asset_id, image, focus_x, focus_y } | null` in `/public/config`, and `homepage_asset_id`, `homepage_focus_x`, `homepage_focus_y` in `PATCH /admin/settings`. The admin picker appears by itself. Until then the homepage uses the first wide favorite, and only for visitors with the event code.
4. `GET /gallery/{id}` for shared photograph links. Today the page reads through the gallery to find one.
5. Optional: let organizers mark a guest's photograph as a favorite. The API always returns `favorite: false` for contributions.
6. Optional: `PUT` and `GET /admin/now-showing`, so the admin page can show what is on the big screen.

## Assumptions

- The tribute uses only the owner's words from the brief. Fireworks are not mentioned or used as decoration, because the circumstances of Mark's death were not given.
- When several photographs are sent with one memory, the writing goes with the first one that arrives.
- "Pause live slideshow updates" is **Hold new arrivals for approval**: new contributions wait, and an organizer publishes them one at a time. Photographs that reviewers approve still join the slideshow.
- Photographs are resized to 2,560 pixels on the phone, which also removes location data.
- Search engines are asked not to list the site.
- Sample photographs are plain colored plates. There are no pictures of real or generated people in the repository.
