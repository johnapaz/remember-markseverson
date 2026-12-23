import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
let src=readFileSync('worker.mjs','utf8').replace("import page from './page.html'","const page='test'")
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'))
const db=new DatabaseSync(':memory:')
db.exec(readFileSync('schema.sql','utf8'))
const env={ADMIN:'admin',EVENT:'event',DB:{prepare(sql){let st=db.prepare(sql);return {bind(...params){return {first:()=>st.get(...params)||null,all:()=>({results:st.all(...params)}),run:()=>({meta:st.run(...params)})}}}},batch:arr=>arr.map(a=>a.run())}}
async function api(path,token='',data,status=200,who='a'){
 const req=new Request('https://example.org/api/'+path,{method:data?'POST':'GET',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'X-Visitor':who.repeat(24)},body:data?JSON.stringify(data):undefined})
 let r=await worker.fetch(req,env)
 assert.equal(r.status,status,path+' '+r.status)
 return path.startsWith('photo')?r:r.json()
}
await api('manage','event',null,403);await api('list','',null,403)
await api('share','',{story:'private'},403)
await api('song','',{title:'Example'});assert.equal((await api('songs','admin')).length,1)
let {code}=await api('invite','admin',{})
let {id}=await api('share','admin',{batch:true,jpeg:'/9j/2Q=='})
await api('photo/'+id,'event',null,404)
assert.equal((await api('next',code,{})).item.id,id)
assert.equal((await api('next',code,{},200,'b')).item,null)
await api('decide',code,{id,kind:'aside'});await api('decide',code,{id,kind:'undo'})
await api('next',code,{});await api('decide',code,{id,kind:'favorite'})
await api('photo/'+id,'event')
for(let kind of ['remove','heart','tear'])await api('vote','event',{kind,on:true,id})
assert.equal((await api('list','event',null,200,'b')).votes.length,2)
assert.equal((await api('manage','admin'))[0].flags,1)
await api('decide','admin',{id,kind:'hidden'});assert.equal((await api('list','event')).items.length,0)
await api('share','event',{story:'Hello'});assert.equal((await api('list','event')).items.length,1)
await api('settings','admin',{kind:'paused',value:'1'});await api('share','event',{story:'Hello'},409)
await api('revoke','admin',{});await api('next',code,{},403)
console.log('Passed access, songs, review leases, undo, favorite, reactions, moderation, live contributions, pause and revocation')
