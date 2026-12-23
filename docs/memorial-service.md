# Memorial service and attribution

Public routes: `/service` and `/about`. The existing holding mode still applies, and reviewer/admin/slideshow pages do not get public navigation. The pages are server-rendered and do not access private media. Public navigation is added without rebuilding the gallery/music SPA. The homepage service card is linked to `/service`.

Set the production Worker's `MEMORIAL_VIDEO_URL` variable to the public Facebook video permalink (for example `https://www.facebook.com/<profile>/videos/<id>/`) or a YouTube watch/live URL. Public, embeddable content will display in the player; a direct platform link is always available as a fallback. Facebook share-shortlinks can be linked but need a canonical public video permalink to embed. Leave the variable unset until the service stream is available. Use the same official video URL for replay after the livestream ends.

Contact details currently point to John's public GitHub profile until he supplies the preferred public contact method. Mark's TikTok and Instagram links come from the owner's provided handles. Add other verified social profiles only when supplied.

Test: `node --experimental-strip-types --test worker/test/memorial-pages.test.ts`.
