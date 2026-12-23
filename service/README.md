# Remember Mark Severson

The memorial runs on a Cloudflare Worker with D1. The public home and music form are open to everyone. The other pages require private links. Keep access links, original files and exports outside this repository.

## Service operations

- Open the organizer link to issue seven-day reviewer invitations, revoke all invitations, manage photos, set a livestream URL and export song submissions. Use Import photos privately to queue a new batch.
- Reviewers use arrows, buttons or swipes. Left sets aside, right approves, up marks a favorite and down marks unsure. A reservation lasts three minutes. The most recent review can be undone.
- Guest links grant access to the approved gallery and live slideshow. Event uploads bypass review. New contributions take priority on the next slide after a seven-second poll. Hide removes an item on the next successful poll. Refresh the organizer to check private removal requests.
- Use Pause submissions to stop new guest uploads. Freeze updates holds additions on running displays. Hide still applies. To retire guest access, rotate EVENT and reload displays. Previously downloaded files remain independent.
- After review, use Save approved photos offline on the organizer page. Keep that tab open until the download completes. Test the downloaded HTML in a browser before the service. Offline snapshots exclude text and later changes.
- Space pauses playback. Left and right navigate. Check display power settings and connectivity before the event.

## Engineering

Run node test.mjs with Node 24 for isolated SQLite tests. The worker imports page.html as text. Apply schema.sql to a new D1 database before first deployment. Configure ADMIN and EVENT as different high-entropy Worker secrets outside version control. The fragment on /admin, /share, /review or /slideshow is consumed into session storage. Never put secrets in query strings. Use a separate test database and domain for development.

The API under /api uses bearer authorization and an X-Visitor client ID for writes. The page implements the client. Pictures are compressed JPEG derivatives in a separate D1 table. Guest uploads are resized in the browser. The initial service has a 2400-item application cap and is subject to database capacity. It does not synchronize with Google Photos. Use a dedicated media store before scaling beyond the event.
