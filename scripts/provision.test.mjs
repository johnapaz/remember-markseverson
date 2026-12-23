import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const db='52c37783-32ce-40fa-9425-2f874e9cb9c0';
const mode=process.argv[2]||'ok';
process.env.CLOUDFLARE_API_TOKEN='test';
process.env.CLOUDFLARE_ACCOUNT_ID='test';
if(mode==='preview') process.env.DEPLOY_TARGET='preview';
globalThis.fetch=async(url,opts)=>{
 assert.equal(opts.method,undefined,'provision must not write');
 let result;
 if(url.endsWith('/workers/domains')) result=[{zone_name:'markseverson.net',hostname:'markseverson.net',service:mode==='wronghost'?'other':'remember-mark-platform',enabled:true},{zone_name:'markseverson.net',hostname:'platform.markseverson.net',service:'remember-mark-platform',enabled:true}];
 else if(url.endsWith('/settings')) result={bindings:[{name:'DB',type:'d1',id:mode==='wrongdb'?'other':db},{name:'ADMIN_EMAILS',type:'secret_text'}]};
 else if(url.includes('/d1/database?')) result=[{name:'remember-mark-platform',uuid:db}];
 else if(url.endsWith('/access/organizations')) result={auth_domain:'test.cloudflareaccess.com'};
 else if(url.endsWith('/access/apps')) result=mode==='noaccess'?[]:[{domain:'markseverson.net/admin',aud:'production-aud'},{domain:'platform.markseverson.net/admin',aud:'alias-aud'}];
 else throw Error('unexpected endpoint');
 return {ok:true,status:200,json:async()=>({success:true,result})};
};
try {
 await import('./provision.mjs');
 assert.equal(mode,'ok','must reject fixture');
 const cfg=readFileSync('wrangler.deploy.jsonc','utf8');
 const obj=JSON.parse(cfg.split('\n').filter(x=>!x.trim().startsWith('//')).join('\n'));
 assert.equal(obj.d1_databases[0].database_id,db);
 assert.equal(obj.name,'remember-mark-platform');
 assert.equal(obj.vars.PUBLIC_ORIGIN,'https://markseverson.net');
 assert.equal(obj.vars.ACCESS_AUD,'production-aud,alias-aud');
 assert.deepEqual(obj.routes.map(x=>x.pattern),['markseverson.net','platform.markseverson.net']);
 console.log('PASS production guard and config');
} catch(e) {
 if(mode==='ok'||e.name==='AssertionError') throw e;
 assert.match(e.message, {preview:/Preview deployments/,wronghost:/hostname is not bound/,wrongdb:/binding mismatch/,noaccess:/Missing or ambiguous production Access/}[mode]);
 console.log('PASS rejected',mode,':',e.message);
}
