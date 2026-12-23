# Memorial music playback and YouTube sync

The music page has a guest-facing live listening queue: click a song to play a YouTube video inline, or open a Spotify/Apple Music link in the provider. The playback queue automatically reflects new submissions and deduplicates YouTube video IDs. It refreshes every 30 seconds while the music page is visible and after a successful submission. The opening song stays first when returned first by the songs API. The existing guest gate is preserved.

A live queue is not a playlist saved to a YouTube account. To enable saved-playlist synchronization:

1. Create an unlisted playlist owned by the organizer, copy its playlist ID, and enable YouTube Data API v3 on an OAuth client in Google Cloud.
2. Have the organizer authorize that client for YouTube playlist writes (offline OAuth authorization with `https://www.googleapis.com/auth/youtube.force-ssl`). Obtain a refresh token by using the registered redirect URI and OAuth authorization flow. Never paste credentials into the repository or guest page.
3. Set Worker secrets `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN`, and `YOUTUBE_PLAYLIST_ID` securely.
4. Enable a cron trigger (e.g. `*/5 * * * *`) on the Worker and verify the first sync in Worker logs and on YouTube.

The scheduled handler is a no-op until all four configuration entries exist. Each invocation reads the remote playlist before appending missing unique exact YouTube video IDs, max 10 adds per invocation. It never removes or reorders playlist entries. Non-YouTube links remain playable via their providers and are not automatically matched to a potentially wrong recording. A matching YouTube link can be submitted separately.

Deployment note: production has additional changes not yet checked into main; the guest-visible player was deployed via a content-only Worker hotfix to preserve those changes and the live asset bindings. This branch captures that behavior and the optional saved-playlist sync implementation. Do not redeploy an older base over production without reconciling the existing live changes.

Validation: live opening song verified in its embedded player, and three local tests cover exact ID validation, absent credentials, and duplicate-safe sync with mocked Google API responses. Actual account sync needs OAuth authorization and live verification.
