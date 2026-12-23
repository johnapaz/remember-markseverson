/** Small server-rendered pages, isolated from the gallery/music SPA and its private data. */
const repoUrl = 'https://github.com/johnapaz/remember-markseverson';
const contactUrl = 'https://github.com/johnapaz';
const socialLinks = [
  { name: 'TikTok', handle: '@og_l0ki', url: 'https://www.tiktok.com/@og_l0ki' },
  { name: 'Instagram', handle: '@og_l0k1', url: 'https://www.instagram.com/og_l0k1/' },
];
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const external = (url: string, label: string) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)} <span aria-hidden="true">↗</span></a>`;
const socials = () => socialLinks.map(s => external(s.url, s.name + ' ' + s.handle)).join('');

export function memorialVideo(raw?: string): { url: string; embed: string | null; provider: string } | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const host = u.hostname.toLowerCase();
    if (['facebook.com','www.facebook.com','m.facebook.com','fb.watch'].includes(host)) {
      // Facebook's player renders public video posts; account and event URLs are not video embeds.
      const canonical = host === 'fb.watch' ? false : /(?:\/videos\/\d+|\/reel\/\d+|\/live\/\d+)/.test(u.pathname) ||
        (['/watch','/watch/','/video.php','/live','/live/'].includes(u.pathname) && /^\d+$/.test(u.searchParams.get('v') || ''));
      return { url: u.href, embed: canonical ? 'https://www.facebook.com/plugins/video.php?href=' + encodeURIComponent(u.href) + '&show_text=false&width=800&allowfullscreen=true' : null, provider: 'Facebook' };
    }
    if (['youtube.com','www.youtube.com','m.youtube.com','youtu.be'].includes(host)) {
      const candidate = host === 'youtu.be' ? u.pathname.split('/')[1] : u.searchParams.get('v') || u.pathname.match(/^\/(?:live|embed|shorts)\/([^/]+)/)?.[1];
      if (!candidate || !/^[\w-]{11}$/.test(candidate)) return null;
      return { url: 'https://www.youtube.com/watch?v=' + candidate, embed: 'https://www.youtube-nocookie.com/embed/' + candidate, provider: 'YouTube' };
    }
  } catch { /* Invalid or unsupported link. */ }
  return null;
}

const navStyles = `
.rm-site-nav,.rm-site-footer{box-sizing:border-box;font:inherit;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:.5rem 1.25rem;padding:.65rem clamp(1rem,4vw,3rem);text-align:center;background:#2b3a4c;color:#fff}
.rm-site-nav a,.rm-site-footer a{color:inherit;display:inline-flex;align-items:center;min-height:44px;text-decoration:underline;text-underline-offset:.2em;gap:.3em}
.rm-site-nav a:first-child{font-weight:700}.rm-site-nav a:focus-visible,.rm-site-footer a:focus-visible{outline:3px solid #f2c063;outline-offset:3px}
.rm-site-footer{background:#ece7de;color:#2a211d;padding:1.25rem;gap:.5rem 1rem}
.rm-site-footer strong{flex-basis:100%;font-family:Georgia,serif}
[hidden].rm-site-nav,[hidden].rm-site-footer,.rm-service-original{display:none!important}
@media(max-width:400px){.rm-site-nav,.rm-site-footer{font-size:.96rem;gap:.3rem .9rem}}
`;
const nav = `<nav class="rm-site-nav" aria-label="Memorial information"><a href="/service">Watch the service</a><a href="/about">About this memorial</a></nav>`;
const footer = () => `<footer class="rm-site-footer" aria-label="Mark’s social profiles"><strong>Find Mark online</strong>${socials()}<a href="/about">About this site</a></footer>`;
const enhancer = `(() => {
  function enhance() {
    const path = location.pathname.replace(/\\/+$/, '') || '/';
    const privateView = /^\\/(admin|review|slideshow)(\\/|$)/.test(path);
    for(const el of document.querySelectorAll('.rm-site-nav,.rm-site-footer')) el.hidden = privateView;
    if(path !== '/') return;
    for(const row of document.querySelectorAll('.paths .path')) {
      if(row.dataset.memorialService || row.classList.contains('rm-service-original') || !row.querySelector('strong')?.textContent?.includes('Watch the service')) continue;
      row.classList.add('rm-service-original');
      const link = document.createElement('a');
      link.className = 'path'; link.href = '/service'; link.dataset.memorialService = 'true';
      const strong = document.createElement('strong'); strong.textContent = 'Watch the service';
      const help = document.createElement('span'); help.textContent = 'Join the memorial livestream or watch the recording';
      link.append(strong, help); row.before(link);
    }
  }
  document.addEventListener('DOMContentLoaded', () => {
    enhance(); const root = document.getElementById('app'); if(root) new MutationObserver(enhance).observe(root,{childList:true,subtree:true});
    addEventListener('popstate',enhance);
  });
})();`;
export function addMemorialNavigation(res: Response, path: string): Response {
  if (!res.ok || !res.headers.get('content-type')?.includes('text/html') ||
    /^\/(admin|review|slideshow|_holding)(\/|$)/.test(path)) return res;
  return new HTMLRewriter()
    .on('head',{element(e){e.append(`<style>${navStyles}</style><script>${enhancer}</script>`,{html:true});}})
    .on('body',{element(e){e.prepend(nav,{html:true}); e.append(footer(),{html:true});}})
    .transform(res);
}

const pageStyles = `
:root{--mat:#d9d1c5;--paper:#ece7de;--ink:#2a211d;--muted:#57483f;--dusk:#2b3a4c;--line:#b3a797}
*{box-sizing:border-box}body{margin:0;background:var(--mat);color:var(--ink);font:1.125rem/1.6 system-ui,sans-serif}
a{color:inherit;text-underline-offset:.2em}a:focus-visible{outline:3px solid var(--dusk);outline-offset:4px}h1,h2{font-family:Georgia,serif;line-height:1.12;letter-spacing:-.025em;margin:0;text-wrap:balance}
.site-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.5rem 1.25rem;max-width:70rem;margin:auto;padding:1rem clamp(1rem,4vw,3rem)}.site-head a{display:inline-flex;align-items:center;min-height:44px}.site-head .brand{font:700 1.2rem Georgia,serif;text-decoration:none}.site-head nav{display:flex;flex-wrap:wrap;gap:.25rem 1.25rem}
main{max-width:58rem;margin:auto;padding:clamp(1.2rem,4vw,3rem) clamp(1.1rem,4vw,3rem) 3rem}h1{font-size:clamp(2.4rem,8vw,4.65rem)}h2{font-size:1.65rem;margin-bottom:.6rem}p{margin:.8rem 0;max-width:66ch}.lead{font-size:clamp(1.15rem,3vw,1.4rem);color:var(--muted)}
.panel{background:var(--paper);border:1px solid var(--line);border-radius:.65rem;padding:clamp(1rem,3vw,2rem);margin:1.5rem 0}.player{background:#17120f;color:#f3ece1;border-radius:.55rem;overflow:hidden;aspect-ratio:16/9;display:grid;place-items:center;text-align:center}.player iframe{width:100%;height:100%;border:0}.player div{padding:1rem;max-width:30rem}.player strong{display:block;font:700 clamp(1.2rem,4vw,1.8rem) Georgia,serif}.player p{margin:.5rem 0;font-size:.95rem}
.button{display:inline-flex;min-height:48px;align-items:center;justify-content:center;background:var(--dusk);border:2px solid var(--dusk);border-radius:.3rem;color:white;padding:.65rem 1rem;font-weight:650;text-decoration:none;text-align:center}.secondary{background:transparent;color:var(--dusk)}.actions{display:flex;flex-wrap:wrap;gap:.6rem;margin-top:1rem}.schedule{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr));gap:1rem;margin:1rem 0}.schedule div{border-left:3px solid var(--line);padding:0 .8rem}.schedule strong{display:block;font-size:1.25rem}.schedule span{color:var(--muted)}.social-list{display:grid;gap:.5rem}.social-list a{padding:.45rem 0;overflow-wrap:anywhere}
`;
function standalone(title: string, body: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} | Mark Severson</title><meta name="description" content="Remembering Mark Severson, together."><style>${navStyles}${pageStyles}</style></head><body><header class="site-head"><a class="brand" href="/">Mark Severson</a><nav aria-label="Main"><a href="/">Home</a><a href="/service">Service</a><a href="/guestbook">Guest book</a><a href="/about">About</a></nav></header><main>${body}</main>${footer()}</body></html>`;
  return new Response(html, {headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-src https://www.facebook.com https://www.youtube-nocookie.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
}

export function memorialPage(path: string, videoUrl?: string): Response | null {
  const normalized = path.replace(/\/+$/, '') || '/';
  if (normalized === '/about') return standalone('About this memorial', `
<h1>About this memorial</h1><p class="lead">Made with love for Mark, and for everyone who misses him.</p>
<section class="panel"><h2>From Mark’s best friend</h2><p>This site was created by John Paz, Mark’s best friend since eighth grade. John loved Mark like family. Their friendship spanned decades of growing up together, laughing, getting into trouble, and sharing the ups and downs of life.</p><p>Mark had an extraordinary mind and an even bigger heart. He was a humble genius, a gentle giant, and a friend who showed up for the people he loved. John built this memorial because he wanted Mark’s daughters, family and friends to have a place to remember him together—not just today, but for years to come.</p><p>Every photo, song, memory and message adds another piece of who Mark was. Thank you for helping keep his memory alive.</p></section>
<section class="panel"><h2>How it was built</h2><p>John, a technical writer and independent app builder, created the site with AI-assisted development. The project uses a Cloudflare Worker, a database for contributions, and a web interface designed to make it easy for family and friends to share memories, photos and songs.</p><p>The code is available on GitHub. The repository is for the software, not a public archive of private family media.</p><div class="actions"><a class="button" href="${repoUrl}" target="_blank" rel="noopener noreferrer">View the GitHub repository ↗</a></div></section>
<section class="panel"><h2>Contact John</h2><p>Get in touch about the memorial or the project.</p><p>${external(contactUrl,'John Paz on GitHub')}</p></section>
<section class="panel"><h2>Mark’s social profiles</h2><div class="social-list">${socials()}</div></section>`);
  if (normalized !== '/service') return null;
  const video = memorialVideo(videoUrl);
  const player = video?.embed
    ? `<iframe title="Mark Severson memorial service" src="${escapeHtml(video.embed)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`
    : video
      ? `<div><strong>Watch the memorial service on ${video.provider}</strong><p>Open the video using the link below.</p></div>`
      : `<div><strong>The stream isn’t available yet</strong><p>The video will appear here once the public livestream link is available. Refresh this page if you’re waiting for it to begin.</p></div>`;
  return standalone('Memorial service', `
<h1>Mark’s memorial service</h1><p class="lead">Join us as we celebrate Mark’s life and remember the friend, father and family member we love.</p>
<section class="panel"><h2>Watch the service</h2><div class="player">${player}</div>
<div class="actions">${video ? `<a class="button" href="${escapeHtml(video.url)}" target="_blank" rel="noopener noreferrer">Watch on ${video.provider} ↗</a>` : '<a class="button" href="/service">Refresh this page</a>'}</div>
${video ? '<p>If the player does not load, use the direct viewing link above.</p>' : ''}</section>
<section class="panel"><h2>Service details</h2><p>Wednesday, December 23, 2026 · Eastern time</p><div class="schedule"><div><strong>2:00 PM</strong><span>Viewing for close family and friends</span></div><div><strong>3:00 PM</strong><span>Memorial service</span></div></div></section>
<p>Even if you can’t be here in person, you’re part of this day.</p><div class="actions"><a class="button" href="/guestbook">Sign the guest book</a><a class="button secondary" href="/share">Share a memory</a></div>`);
}
