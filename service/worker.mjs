import page from './page.html'
const headers={'cache-control':'private, no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff','x-frame-options':'DENY','content-security-policy':"default-src 'none'; img-src 'self' blob: data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self' blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"}
export default {async fetch(req,env){
 const url=new URL(req.url),path=url.pathname,db=env.DB
 const reply=(x,s=200)=>Response.json(x,{status:s,headers}),bad=(m='This link does not have access.',s=403)=>reply({error:m},s)
 if(!path.startsWith('/api/'))return new Response(page,{headers:{...headers,'content-type':'text/html;charset=utf-8','x-robots-tag':'noindex'}})
 try{
 const now=Date.now(),token=req.headers.get('Authorization')?.slice(7),admin=!!token&&token===env.ADMIN,guest=admin||!!token&&token===env.EVENT,who=req.headers.get('X-Visitor')||''
 const stmt=(sql,...p)=>db.prepare(sql).bind(...p),all=async(...p)=>(await stmt(...p).all()).results,one=(...p)=>stmt(...p).first(),run=(...p)=>stmt(...p).run()
 const review=admin||!!token&&!guest&&!!await one('SELECT code FROM invites WHERE code=? AND expires>?',token,now)
 const cfg=Object.fromEntries((await all('SELECT * FROM config')).map(x=>[x.k,x.v]))
 const op=path.slice(5),post=req.method==='POST'
 if(op==='session')return reply({admin,guest,review,paused:cfg.paused==='1',frozen:cfg.frozen==='1',live:cfg.live||''})
 if(!post&&op.startsWith('photo/')){
 if(!guest&&!review)return bad()
 const row=await one("SELECT jpeg FROM pictures JOIN media USING(id) WHERE id=? AND (? OR (state='pending' AND held=? AND ?=1) OR state IN ('approved','favorite'))",op.slice(6),Number(admin),who,Number(review))
 if(!row)return bad('Unavailable',404)
 return new Response(Uint8Array.from(atob(row.jpeg),c=>c.charCodeAt(0)),{headers:{...headers,'content-type':'image/jpeg'}})
 }
 if(!post&&op==='songs'&&admin)return reply(await all('SELECT * FROM songs ORDER BY created DESC'))
 if(!post&&op==='list'&&guest){
 const items=await all("SELECT id,name,story,state,created,guest,haspic FROM media WHERE state IN ('approved','favorite') ORDER BY created DESC")
 const votes=await all("SELECT id,kind,count(*) n,max(who=?) mine FROM reactions WHERE kind!='remove' OR who=? GROUP BY id,kind",who,who)
 return reply({items,votes,frozen:cfg.frozen==='1'})
 }
 if(!post&&op==='manage'&&admin)return reply(await all("SELECT m.*, (SELECT count(*) FROM reactions r WHERE m.id=r.id AND kind='remove') flags FROM media m ORDER BY flags DESC,created DESC"))
 if(!post||req.headers.get('Content-Type')!=='application/json'||!/^[-a-z0-9]{20,60}$/i.test(who))return bad()
 if(Number(req.headers.get('content-length')||0)>950000)return bad('File too large',413)
 const body=await req.json(),str=(k,n=120)=>String(body[k]||'').trim().slice(0,n),id=str('id'),name=str('name',70),story=str('story',1600),kind=str('kind')
 if(!admin&&['song','share','vote'].includes(op)){
 const k=[op,Math.floor(now/3600000),req.headers.get('CF-Connecting-IP')||'local'].join('/')
 const limit=await one('INSERT INTO limits VALUES (?,1) ON CONFLICT(k) DO UPDATE SET n=n+1 RETURNING n',k)
 if(limit.n>(op==='vote'?1500:op==='song'?100:250))return bad('Please try again later.',429)
 }
 if(op==='song'){
 const title=str('title'),artist=str('artist'),link=str('link',400)
 if(!title&&!artist)return bad('Enter a song or artist.',400)
 if(link&&!/^https:\/\/(open\.spotify\.com|spotify\.link|music\.apple\.com|(?:www\.|music\.)?youtube\.com|youtu\.be)\//i.test(link))return bad('Use a Spotify, Apple Music or YouTube link, or leave it blank.',400)
 await run('INSERT INTO songs VALUES (?,?,?,?,?,?,?)',crypto.randomUUID(),title,artist,link,name,story,now)
 }else if(op==='share'&&guest){
 if(!admin&&cfg.paused==='1')return bad('Submissions are paused.',409)
 const pic=str('jpeg',910000),batch=admin&&body.batch===true,mid=crypto.randomUUID()
 if(!batch&&story.length>450)return bad('Please keep the memory to 450 characters.',400)
 if(!story&&!pic)return bad('Please add a memory or photo.',400)
 if(pic&&(!/^\/9j\/[A-Za-z0-9+/]+=*$/.test(pic)||!atob(pic).endsWith('\xff\xd9')))return bad('Invalid image',400)
 if((await one('SELECT count(*) n FROM media')).n>=2400)return bad('Collection full',409)
 const writes=[stmt('INSERT INTO media(id,state,name,story,created,guest,haspic) VALUES (?,?,?,?,?,?,?)',mid,batch?'pending':'approved',name,story,now,Number(!batch),Number(!!pic))]
 if(pic)writes.push(stmt('INSERT INTO pictures VALUES (?,?)',mid,pic))
 await db.batch(writes);return reply({id:mid})
 }else if(op==='vote'&&guest&&['heart','tear','remove'].includes(kind)){
 if(body.on)await run("INSERT OR IGNORE INTO reactions SELECT id,?,? FROM media WHERE id=? AND state IN ('approved','favorite')",who,kind,id)
 else await run('DELETE FROM reactions WHERE id=? AND who=? AND kind=?',id,who,kind)
 }else if(op==='next'&&review){
 const item=await one("UPDATE media SET held=?,untiltime=? WHERE id=(SELECT id FROM media WHERE state='pending' AND (held=? OR untiltime<?) ORDER BY held=? DESC,random() LIMIT 1) RETURNING id,name,story,haspic",who,now+180000,who,now,who)
 return reply({item,counts:await all('SELECT state,count(*) n FROM media GROUP BY state')})
 }else if(op==='decide'&&review){
 let state=kind
 const m=await one('SELECT * FROM media WHERE id=?',id)
 if(!m)return bad()
 if(kind==='undo'){
 const last=await one('SELECT * FROM audit WHERE id=? ORDER BY rowid DESC LIMIT 1',id)
 if(!last||last.who!==who||last.afterstate!==m.state||last.beforestate!=='pending')return bad('Already changed.',409)
 state='pending'
 }else if(!admin&&(m.held!==who||m.state!=='pending'||!['approved','favorite','aside','unsure'].includes(kind)))return bad()
 if(!['approved','favorite','aside','unsure','hidden','pending'].includes(state))return bad()
 const result=await db.batch([stmt('UPDATE media SET state=?,held=NULL,untiltime=0 WHERE id=? AND state=? AND held IS ?',state,id,m.state,m.held),stmt('INSERT INTO audit SELECT ?,?,?,?,? WHERE changes()=1',id,who,m.state,state,now)])
 if(!result[0].meta.changes)return bad('Already changed.',409)
 }else if(op==='settings'&&admin&&['paused','frozen','live'].includes(kind)){
 const v=str('value',500)
 if(kind==='live'&&v&&!/^https:\/\//.test(v))return bad('Use an HTTPS link.',400)
 await run('INSERT OR REPLACE INTO config VALUES (?,?)',kind,v)
 }else if(op==='invite'&&admin){
 const code=crypto.randomUUID();await run('INSERT INTO invites VALUES (?,?)',code,now+7*86400000);return reply({code})
 }else if(op==='revoke'&&admin)await run('DELETE FROM invites')
 else if(op==='dismiss'&&admin)await run("DELETE FROM reactions WHERE id=? AND kind='remove'",id)
 else return bad()
 return reply({ok:true})
 }catch{return bad('Could not save or load this item. Please retry.',500)}
}}
