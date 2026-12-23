# Live search and bulk song submission (December 23, 2026)

The native search feature is implemented in the web and worker sources. Production also has a content-only release adapter because several live changes were being delivered concurrently. The `live-patches` source files record that adapter; integrate or retire it when the live changes are consolidated.

- Search requests use the Apple catalog and MusicBrainz; when both providers are unavailable, match published existing suggestions instead. Public catalog searches failed in the production browser during verification, but the existing-song fallback returned a matching result.
- The bulk panel accepts up to ten unique lines of track names (optionally `Title - Artist`) or approved-provider track links. Review before submitting. The existing single-link flow remains intact.
- The production page was verified in a browser: two manually entered tracks appeared in the review, and the button read "Add 2 songs". No fake songs were submitted. Also verified search for 2Pac returned Life Goes On, marked already shared, and the playlist, service, and attribution links remained present.
- Worker typecheck and nine unit tests passed; web build and fourteen unit tests passed. Local end-to-end Chromium launch failed because the executable was absent. The initial static asset release took time to render, so it was rolled back; production subsequently loaded the updated native search app with the isolated content-only compatibility adapter. Do not blindly redeploy old repository versions over current production.
- Playlist synchronization for non-YouTube results remains separate; no OAuth credentials were added.
