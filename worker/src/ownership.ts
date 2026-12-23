import type { Ctx } from './env.ts';
import { ApiError, bad, cleanHttpsUrl, cleanText, forbidden, json, notFound, readJson, unauthorized } from './http.ts';
import { auditStmt, changeStmt, getSettings, keyedHash, rateLimit, verifyAccessJwt } from './core.ts';
import { signMediaUrl } from './core.ts';
import { songGroupKey } from './routes.ts';

type Kind = 'contribution' | 'song';
const ROOT = '/my-contributions';
const visible = "c.status != 'hidden' AND (c.asset_id IS NULL OR EXISTS (SELECT 1 FROM assets a WHERE a.id=c.asset_id AND a.visibility='visible'))";
const nonhidden = (kind: Kind) => kind === 'song' ? 'c.hidden=0' : visible;
const table = (kind: Kind) => kind === 'song' ? 'songs' : 'contributions';

async function identity(ctx: Ctx): Promise<string> {
  const { env, req } = ctx;
  if (!env.CONTRIBUTOR_ACCESS_AUD || !env.ACCESS_TEAM_DOMAIN) throw new ApiError(503,'internal','Email sign-in is not available yet.');
  // Accept only the separate contributor application audience, never an arbitrary identity header.
  const token = req.headers.get('Cf-Access-Jwt-Assertion');
  const email = token && await verifyAccessJwt(token,env.ACCESS_TEAM_DOMAIN,[env.CONTRIBUTOR_ACCESS_AUD]);
  if (!email) throw unauthorized('Please sign in with your email again.');
  return keyedHash(env,'contributor-email:'+email.trim().toLowerCase());
}

async function list(ctx: Ctx, owner: string) {
  const db=ctx.env.DB, visitor=ctx.visitorHash || '';
  const join = (kind: Kind) => `LEFT JOIN contribution_owners o ON o.kind='${kind}' AND o.item_id=c.id WHERE ${nonhidden(kind)} AND (o.owner_hash=? OR (o.owner_hash IS NULL AND c.visitor_hash=?)) ORDER BY c.created_at DESC LIMIT 200`;
  const [con, songs] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT c.id,c.display_name,c.memory_text,c.caption,c.asset_id,c.status,c.created_at, o.owner_hash IS NOT NULL AS linked FROM contributions c ${join('contribution')}`).bind(owner,visitor),
    db.prepare(`SELECT c.id,c.title,c.artist,c.url,c.contributor_name,c.story,c.created_at,o.owner_hash IS NOT NULL AS linked FROM songs c ${join('song')}`).bind(owner,visitor),
  ]);
  const items=await Promise.all(con.results.map(async row => {
    const c=row as { asset_id?: string; status?: string };
    return {...row,kind:'contribution',photo_url:c.asset_id&&c.status==='live'?await signMediaUrl(ctx.env,c.asset_id,'thumb'):null};
  }));
  return json({items:[...items,...songs.results.map(row=>({...row,kind:'song'}))]});
}

async function mutate(ctx: Ctx, owner: string, kind: Kind, id: string) {
  if (ctx.req.headers.get('Origin') !== ctx.url.origin) throw forbidden('Please submit changes from this site.');
  const db=ctx.env.DB, visitor=ctx.visitorHash || '';
  await rateLimit(ctx.env,'owner-edit:'+owner,40,600);
  const settings=await getSettings(ctx);
  if (settings.site_mode!=='open') throw new ApiError(409,'contributions_closed','Edits are paused right now.');
  const body=await readJson(ctx.req,16*1024);
  const fields = kind==='song'
    ? ['id','title','artist','url','contributor_name','story']
    : ['id','display_name','memory_text','caption','asset_id'];
  const current=await db.prepare(`SELECT ${fields.map(f=>'c.'+f).join(',')},o.owner_hash IS NOT NULL AS linked FROM ${table(kind)} c LEFT JOIN contribution_owners o ON o.kind=? AND o.item_id=c.id WHERE c.id=? AND ${nonhidden(kind)} AND (o.owner_hash=? OR (o.owner_hash IS NULL AND c.visitor_hash=?))`).bind(kind,id,owner,visitor).first<Record<string,unknown>>();
  if(!current) throw notFound('This addition is not available to edit.');
  // Claim only a previously unlinked submission from the original browser. Never transfer ownership.
  const claim=db.prepare(`INSERT OR IGNORE INTO contribution_owners(kind,item_id,owner_hash,linked_at) SELECT ?,c.id,?,? FROM ${table(kind)} c WHERE c.id=? AND c.visitor_hash=? AND ${nonhidden(kind)}`).bind(kind,owner,ctx.now,id,visitor);
  if(body.link_only===true){
    await claim.run();
    const linked=await db.prepare('SELECT 1 AS linked FROM contribution_owners WHERE kind=? AND item_id=? AND owner_hash=?').bind(kind,id,owner).first();
    if(!linked) throw notFound('This addition is not available to edit.');
    return json({id,linked:true});
  }
  if((kind==='song'&&!settings.songs_open) || (kind==='contribution'&&!settings.contributions_open)) throw new ApiError(409,'contributions_closed','Edits are paused right now.');
  const val=(f:string)=>Object.hasOwn(body,f)?body[f]:current[f];
  const access="EXISTS (SELECT 1 FROM contribution_owners o WHERE o.kind=? AND o.item_id=c.id AND o.owner_hash=?)";
  let update: D1PreparedStatement;
  if(kind==='song'){
    const title=cleanText(val('title'),'title',200,{singleLine:true}), artist=cleanText(val('artist'),'artist',200,{singleLine:true});
    const url=cleanHttpsUrl(val('url'),'url');
    const by=cleanText(val('contributor_name'),'contributor_name',80,{singleLine:true}), story=cleanText(val('story'),'story',2000);
    if(!title&&!artist&&!url)throw bad('Add a title, artist, or music link.','title');
    // Only allow music-provider links. Existing links may be kept unchanged.
    if(url&&url!==current.url&&!/^(open\.spotify\.com|spotify\.link|(?:www\.|m\.|music\.)?youtube\.com|youtu\.be|(?:geo\.)?(?:music|itunes)\.apple\.com)$/i.test(new URL(url).hostname))throw bad('Use a YouTube, Spotify or Apple Music link.','url');
    update=db.prepare(`UPDATE songs AS c SET title=?,artist=?,url=?,contributor_name=?,story=?,group_key=? WHERE c.id=? AND ${nonhidden(kind)} AND ${access}`).bind(title,artist,url,by,story,songGroupKey(artist,title),id,kind,owner);
  }else{
    const name=cleanText(val('display_name'),'display_name',80,{singleLine:true}), memory=cleanText(val('memory_text'),'memory_text',4000),caption=cleanText(val('caption'),'caption',300,{singleLine:true});
    if(!memory&&!current.asset_id)throw bad('Write a memory before saving.','memory_text');
    update=db.prepare(`UPDATE contributions AS c SET display_name=?,memory_text=?,caption=?,updated_at=? WHERE c.id=? AND ${nonhidden(kind)} AND ${access}`).bind(name,memory,caption,ctx.now,id,kind,owner);
  }
  const results=await db.batch([claim,update]);
  if(!results[1].meta.changes)throw notFound('This addition is not available to edit.');
  await db.batch([...(kind==='contribution'?[changeStmt(ctx.env,id,ctx.now)]:[]),auditStmt(ctx.env,'contributor:'+owner.slice(0,12),kind+'.owner_edit',id,null,ctx.now)]);
  return json({id,linked:true,saved:true});
}

export async function handleOwnership(ctx: Ctx): Promise<Response> {
  const path=ctx.url.pathname.replace(/\/+$/,'');
  const owner=await identity(ctx);
  if(ctx.req.method==='GET'&&path===ROOT)return ownershipPage();
  if(ctx.req.method==='GET'&&path===ROOT+'/api')return list(ctx,owner);
  const match=path.match(/^\/my-contributions\/api\/(song|contribution)\/((?:sng|con)_[0-9A-Z]+)$/);
  if(ctx.req.method==='PATCH'&&match)return mutate(ctx,owner,match[1] as Kind,match[2]);
  throw notFound();
}

/** Standalone page: no frontend rebuild necessary; deliberately uses textContent for guest data. */
function ownershipPage() {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>My additions | Remembering Mark</title><style>
  *{box-sizing:border-box}body{font:18px/1.5 system-ui,sans-serif;background:#f8f4ed;color:#292725;margin:0}main{max-width:720px;padding:1.3rem;margin:auto}a{color:#684c3c}h1,h2{font-family:Georgia,serif;line-height:1.15}h1{font-size:2.5rem}h2{font-size:1.3rem}article{background:#fffdf9;border:1px solid #ddd4ca;border-radius:9px;padding:1rem;margin:1rem 0}label{display:grid;gap:.3rem;margin:.7rem 0}input,textarea{font:inherit;width:100%;padding:.6rem;border:1px solid #b7ada2;border-radius:5px;background:white;color:inherit}textarea{min-height:5rem}button{font:inherit;font-weight:600;background:#684c3c;color:white;border:0;border-radius:5px;padding:.65rem 1rem;cursor:pointer}button:disabled{opacity:.6}small{display:block;color:#665b52}img{max-width:100%;max-height:220px;object-fit:contain;border-radius:5px}#status{color:#684c3c}article p{white-space:pre-wrap;overflow-wrap:anywhere}nav{display:flex;justify-content:space-between;gap:1rem}footer{margin-top:2rem}
  </style></head><body><main><nav><a href="/">← Remembering Mark</a><a href="/cdn-cgi/access/logout">Sign out</a></nav><h1>My additions</h1><p>You're signed in with your email. Edit only the memories, guest book notes and songs you personally shared. Saving links an addition to this email so you can edit it on another device later.</p><p id="status" role="status">Loading your additions…</p><div id="items"></div><footer><a href="/share">Share a memory</a> · <a href="/music">Add songs</a> · <a href="/guestbook">Guest book</a></footer></main><script>
  const root='/my-contributions/api', el=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;};
  const status=document.getElementById('status'), items=document.getElementById('items');
  let visitor='';try{visitor=localStorage.getItem('rm.visitorId')||'';}catch{}
  const headers={'Content-Type':'application/json',...(visitor?{'X-Visitor-Id':visitor}:{})};
  async function request(url,options={}){const r=await fetch(url,{credentials:'same-origin',...options,headers});if(r.status===401||r.redirected)throw Error('Your sign-in has expired. Refresh this page and sign in again.');const j=await r.json();if(!r.ok)throw Error(j.error?.message||'Could not save. Try again.');return j;}
  function row(item){const article=el('article'),song=item.kind==='song';article.append(el('h2',song?(item.title||item.artist||'Song suggestion'):(item.asset_id?'Photograph / memory':'Memory / guest book note')));
  const date=new Date(item.created_at);article.append(el('small',(item.linked?'Linked to your email':'Added on this browser · not linked yet')+' · '+date.toLocaleDateString()));
  if(item.photo_url){const img=el('img');img.src=item.photo_url;img.alt='Your shared photograph';article.append(img);}
  const form=el('form'),fields=song?[['title','Song title',200],['artist','Artist',200],['url','Music link',500],['contributor_name','Your name',80],['story','Why this song?',2000,true]]:[['display_name','Your name',80],['memory_text','Your memory or comment',4000,true],...(item.asset_id?[['caption','Photo caption',300]]:[])];
  const inputs={};for(const [key,label,max,area] of fields){const l=el('label',label),input=el(area?'textarea':'input');input.maxLength=max;input.value=item[key]||'';l.append(input);form.append(l);inputs[key]=input;}
  const save=el('button',item.linked?'Save changes':'Save and link to my email'),feedback=el('p');feedback.setAttribute('role','status');form.append(save,feedback);form.onsubmit=async e=>{e.preventDefault();save.disabled=true;feedback.textContent='Saving…';try{const body={};for(const key in inputs)body[key]=inputs[key].value;await request(root+'/'+item.kind+'/'+encodeURIComponent(item.id),{method:'PATCH',body:JSON.stringify(body)});save.textContent='Save changes';article.querySelector('small').textContent='Linked to your email · '+date.toLocaleDateString();feedback.textContent='Saved.';}catch(e){feedback.textContent=e.message;}finally{save.disabled=false;}};article.append(form);return article;}
  request(root).then(data=>{status.textContent=data.items.length?'Choose an addition to edit.':'No additions linked to this email or added in this browser yet. Use the browser you originally shared from, then sign in and save the addition.';items.replaceChildren(...data.items.map(row));}).catch(e=>{status.textContent=e.message;});
  </script></body></html>`,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"}});
}

/** Full-page link works across SPA navigation and direct visits; the Access challenge must not be intercepted by the SPA router. */
export function addOwnershipLink(res: Response) {
  if(!res.ok||!res.headers.get('Content-Type')?.includes('text/html'))return res;
  return new HTMLRewriter().on('body',{element(e){e.append(`<div id="mark-my-additions" style="padding:1rem;text-align:center"><a href="/my-contributions/" style="color:inherit;text-decoration:underline">Edit your additions · Sign in with email</a></div><script>(()=>{const node=document.getElementById('mark-my-additions');const update=()=>{node.hidden=/^\\/(?:admin|review|slideshow)(?:\\/|$)/.test(location.pathname);};update();addEventListener('popstate',update);const historyPush=history.pushState;history.pushState=function(...args){const result=historyPush.apply(this,args);update();return result;};})();</script>`,{html:true});}}).transform(res);
}
