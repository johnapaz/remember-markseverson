import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { handleOwnership } from '../src/ownership.ts';
import { b64url } from '../src/http.ts';

test('verified contributor can claim only original-browser items; later edit by email; moderation stays intact', async () => {
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync('migrations/0001_init.sql','utf8'));
  sql.exec(readFileSync('migrations/0003_contribution_owners.sql','utf8'));
  for(const [key,value] of [['site_mode','"open"'],['songs_open','true'],['contributions_open','true']])sql.prepare('INSERT INTO settings(key,value,updated_at) VALUES (?,?,?)').run(key,value,'2026-12-23');
  const con=sql.prepare('INSERT INTO contributions(id,status,display_name,memory_text,visitor_hash,created_at,updated_at) VALUES (?,?,?,?,?,?,?)');
  con.run('con_A','live','A','Original','browser-a','2026-12-23','2026-12-23');
  con.run('con_B','live','B','Other','browser-b','2026-12-23','2026-12-23');
  con.run('con_C','hidden','A','Moderated','browser-a','2026-12-23','2026-12-23');
  sql.prepare('INSERT INTO songs(id,title,artist,group_key,visitor_hash,created_at) VALUES (?,?,?,?,?,?)').run('sng_A','Old title','Artist','artist|old title','browser-a','2026-12-23');
  const db={
    prepare(query:string){
      const stmt=sql.prepare(query);
      const make=(args: any[])=>({bind:(...a:any[])=>make(a),first:async()=>stmt.get(...args)??null,all:async()=>({results:stmt.all(...args)}),run:async()=>({meta:{changes:Number(stmt.run(...args).changes)}})});
      return make([]);
    },
    async batch(stmts:any[]){const out=[];sql.exec('BEGIN');try{for(const stmt of stmts){try{out.push(await stmt.all());}catch{out.push(await stmt.run());}}sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}
  };
  // D1 returns changes for batch writes, so distinguish SELECTs and writes in the mock.
  db.batch=async (stmts:any[])=>{const out=[];sql.exec('BEGIN');try{for(const st of stmts)out.push(await st.exec());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}};
  const orig=db.prepare.bind(db);
  db.prepare=(query:string)=>{const stmt=orig(query);const decorate=(st:any)=>({...st,bind:(...a:any[])=>decorate(st.bind(...a)),exec:()=>/^SELECT/i.test(query.trim())?st.all():st.run()});return decorate(stmt);};
  const {privateKey,publicKey}=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const jwk={...await crypto.subtle.exportKey('jwk',publicKey),kid:'test-key'};
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async()=>Response.json({keys:[jwk]});
  const team='test.cloudflareaccess.com',aud='contributors';
  async function jwt(email:string,audience=aud){const h=b64url(new TextEncoder().encode(JSON.stringify({alg:'RS256',kid:'test-key'}))),p=b64url(new TextEncoder().encode(JSON.stringify({iss:'https://'+team,aud:[audience],email,exp:Math.floor(Date.now()/1000)+600})));const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',privateKey,new TextEncoder().encode(h+'.'+p));return h+'.'+p+'.'+b64url(sig);}
  const call=async (email:string,visitorHash:string|null,path='/api',body?:any,audience=aud,withToken=true,origin='https://markseverson.net')=>{
    const url=new URL('https://markseverson.net/my-contributions'+path);
    const req=new Request(url,{method:body?'PATCH':'GET',headers:{Origin:origin,...(withToken?{'Cf-Access-Jwt-Assertion':await jwt(email,audience)}:{})},...(body?{body:JSON.stringify(body)}:{})});
    return handleOwnership({req,url,env:{DB:db,ACCESS_TEAM_DOMAIN:team,CONTRIBUTOR_ACCESS_AUD:aud},visitorHash,ipHash:'test',params:{},requestId:'test',now:'2026-12-23T12:00:00Z'} as any);
  };
  try {
    await assert.rejects(call('a@example.test','browser-a','/api',undefined,aud,false),/sign in/);
    await assert.rejects(call('a@example.test','browser-a','/api',undefined,'admin'),/sign in/);
    let res=await call('a@example.test','browser-a'); assert.deepEqual((await res.json()).items.map((x:any)=>x.id).sort(),['con_A','sng_A']);
    await assert.rejects(call('a@example.test','browser-a','/api/contribution/con_B',{memory_text:'Tampered'}),/not available/);
    await assert.rejects(call('a@example.test','browser-a','/api/contribution/con_C',{memory_text:'Tampered'}),/not available/);
    await assert.rejects(call('a@example.test','browser-a','/api/contribution/con_A',{memory_text:'Tampered'},aud,true,'https://other.example'),/from this site/);
    await call('a@example.test','browser-a','/api/contribution/con_A',{memory_text:'Edited',display_name:'A'});
    assert.equal(sql.prepare("SELECT memory_text FROM contributions WHERE id='con_A'").get()?.memory_text,'Edited');
    assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM slide_changes WHERE slide_id='con_A'").get()?.n,1);
    res=await call('a@example.test','browser-new');assert.deepEqual((await res.json()).items.map((x:any)=>x.id),['con_A']);
    await assert.rejects(call('b@example.test','browser-a','/api/contribution/con_A',{memory_text:'Tampered'}),/not available/);
    await call('a@example.test','browser-a','/api/song/sng_A',{title:'New title',artist:'Artist',url:'https://youtu.be/example'});
    assert.equal(sql.prepare("SELECT group_key FROM songs WHERE id='sng_A'").get()?.group_key,'artist|new title');
    assert.notEqual(sql.prepare("SELECT owner_hash FROM contribution_owners WHERE item_id='con_A'").get()?.owner_hash,'a@example.test');
    sql.prepare("UPDATE contributions SET status='hidden' WHERE id='con_A'").run();
    await assert.rejects(call('a@example.test','browser-new','/api/contribution/con_A',{memory_text:'Restore'}),/not available/);
    res=await call('a@example.test','browser-new');assert.deepEqual((await res.json()).items.map((x:any)=>x.id),['sng_A']);
  }finally{globalThis.fetch=oldFetch;sql.close();}
});
