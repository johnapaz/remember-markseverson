/** Optional synchronization of exact YouTube submissions to an organizer-owned playlist.
 * No credentials => no action. No guest names/stories leave the site. */
export interface YouTubeConfig {
  DB: D1Database;
  YOUTUBE_PLAYLIST_ID?: string;
  YOUTUBE_CLIENT_ID?: string;
  YOUTUBE_CLIENT_SECRET?: string;
  YOUTUBE_REFRESH_TOKEN?: string;
}
export function youtubeVideoId(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    const host = url.hostname.toLowerCase();
    if (!["youtube.com","www.youtube.com","m.youtube.com","music.youtube.com","youtu.be"].includes(host)) return null;
    const id = host === "youtu.be" ? url.pathname.split("/")[1] : url.searchParams.get("v") || /^\/(?:shorts|embed|live)\/([^/]+)/.exec(url.pathname)?.[1];
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch { return null; }
}
export async function syncYouTubePlaylist(env: YouTubeConfig, request: typeof fetch = fetch): Promise<{ configured: boolean; added: number }> {
  const {YOUTUBE_PLAYLIST_ID: playlist, YOUTUBE_CLIENT_ID: client, YOUTUBE_CLIENT_SECRET: secret, YOUTUBE_REFRESH_TOKEN: refresh} = env;
  if (!playlist || !client || !secret || !refresh) return {configured:false,added:0};
  if (!/^[A-Za-z0-9_-]{10,150}$/.test(playlist)) throw new Error("Invalid playlist ID");
  const rows = await env.DB.prepare("SELECT url FROM songs WHERE hidden=0 AND url IS NOT NULL ORDER BY CASE WHEN id LIKE 'opening-song-%' THEN 0 ELSE 1 END, created_at, id").all<{url:string}>();
  const desired = [...new Set(rows.results.map(x=>youtubeVideoId(x.url)).filter((x):x is string=>!!x))];
  if (!desired.length) return {configured:true,added:0};
  const auth = await request("https://oauth2.googleapis.com/token", {
    method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},
    body:new URLSearchParams({client_id:client,client_secret:secret,refresh_token:refresh,grant_type:"refresh_token"}),
    signal:AbortSignal.timeout(15000)
  });
  if (!auth.ok) throw new Error("YouTube account authorization must be refreshed");
  const token = (await auth.json() as {access_token?:string}).access_token;
  if (!token) throw new Error("YouTube token response missing access token");
  const headers = {Authorization:"Bearer "+token,"Content-Type":"application/json"};
  const known = new Set<string>();
  let page: string|undefined;
  do {
    const url = new URL("https://www.googleapis.com/youtube/v3/playlistItems");
    url.search = new URLSearchParams({part:"contentDetails",playlistId:playlist,maxResults:"50",...(page?{pageToken:page}:{})}).toString();
    const res = await request(url,{headers,signal:AbortSignal.timeout(15000)});
    if (!res.ok) throw new Error("YouTube playlist read failed: "+res.status);
    const data = await res.json() as {items?:{contentDetails?:{videoId?:string}}[];nextPageToken?:string};
    for (const item of data.items || []) if (item.contentDetails?.videoId) known.add(item.contentDetails.videoId);
    page = data.nextPageToken;
  } while(page);
  let added = 0;
  // Bounded each run; next scheduled run continues. Existing songs are never removed or reordered.
  for (const videoId of desired.filter(id=>!known.has(id)).slice(0,10)) {
    const res = await request("https://www.googleapis.com/youtube/v3/playlistItems?part=snippet",{
      method:"POST",headers,signal:AbortSignal.timeout(15000),
      body:JSON.stringify({snippet:{playlistId:playlist,resourceId:{kind:"youtube#video",videoId}}})
    });
    if (!res.ok) throw new Error("YouTube playlist add failed: "+res.status);
    added++;
    known.add(videoId);
  }
  return {configured:true,added};
}
