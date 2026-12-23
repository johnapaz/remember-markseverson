(()=>{
'use strict';
const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e;};
const group=node('section','mark-bulk');group.id='mark-bulk-songs';
const toggle=node('button','mark-bulk-toggle','+ Add multiple songs');toggle.type='button';toggle.setAttribute('aria-expanded','false');
const content=node('div','mark-bulk-content');content.hidden=true;
const label=node('label','','One song per line');label.htmlFor='mark-bulk-text';
const text=node('textarea');text.id='mark-bulk-text';text.rows=4;text.maxLength=5000;text.placeholder='Song title - artist\nAnother song\nhttps://youtu.be/...';
const hint=node('p','hint','Paste several music links, song names, or a mix.');
const review=node('button','button quiet','Review songs');review.type='button';review.disabled=true;
const preview=node('div','mark-bulk-preview');preview.hidden=true;
const status=node('p','hint');status.setAttribute('role','status');
const error=node('p','form-error');error.setAttribute('role','alert');
content.append(label,text,hint,review,preview,status,error);group.append(toggle,content);
let tracks=[], busy=false, by='', generation=0, scheduled=false, mounted=false;
const get=k=>{try{return localStorage.getItem(k)||'';}catch{return '';}};const set=(k,v)=>{try{localStorage.setItem(k,v);}catch{}};
let visitor=get('rm.visitorId')||crypto.randomUUID();set('rm.visitorId',visitor);by=get('name');
function headers(extra={}){const code=get('rm.eventCode');return {'X-Visitor-Id':visitor,...(code?{'X-Event-Code':code}:{}),...extra};}
async function call(path,body,key,timeout=10000){
 const r=await fetch('/api/v1'+path,{method:'POST',credentials:'same-origin',headers:headers({'Content-Type':'application/json',...(key?{'Idempotency-Key':key}:{})}),body:JSON.stringify(body),signal:AbortSignal.timeout(timeout)});
 if(!r.ok)throw Error(r.status===429?'Too many requests. Please wait a moment.':'Could not save the song.');
 return r.json();
}
const parse=line=>{
 let url;try{url=new URL(/^https?:\/\//i.test(line)?line:'https://'+line);}catch{}
 if(url&&/^(?:open\.)?spotify\.(?:com|link)$|^(?:www\.|music\.|m\.)?youtube\.com$|^youtu\.be$|^(?:geo\.)?(?:music|itunes)\.apple\.com$/i.test(url.hostname)&&!url.username&&!url.password&&!url.port){url.protocol='https:';return {clientId:crypto.randomUUID(),link:url.href};}
 const parts=line.split(/\s+[-–—]\s+/);return {clientId:crypto.randomUUID(),title:parts.shift().trim().slice(0,200),artist:parts.join(' - ').trim().slice(0,200)||undefined};
};
function draw(){
 preview.replaceChildren();preview.hidden=!tracks.length;review.disabled=busy||!text.value.trim();text.disabled=busy;
 if(!tracks.length)return;
 const list=node('ul','mark-bulk-list');for(const track of tracks){
 const li=node('li'), info=node('span','',track.title?(track.title+(track.artist?' · '+track.artist:'')):(track.link||'Song link'));
 const remove=node('button','button quiet compact','×');remove.type='button';remove.disabled=busy;remove.setAttribute('aria-label','Remove '+(track.title||'song link'));remove.onclick=()=>{tracks=tracks.filter(t=>t.clientId!==track.clientId);draw();};li.append(info,remove);list.append(li);
 }preview.append(list);
 const nlabel=node('label','','Your name (optional)');nlabel.htmlFor='mark-bulk-by';const n=node('input');n.id='mark-bulk-by';n.value=by;n.maxLength=80;n.disabled=busy;n.autocomplete='name';n.oninput=()=>{by=n.value;};preview.append(nlabel,n);
 const add=node('button','button big',busy?'Adding…':'Add '+tracks.length+(tracks.length===1?' song':' songs'));add.type='button';add.disabled=busy;add.onclick=save;preview.append(add);
}
toggle.onclick=()=>{content.hidden=!content.hidden;toggle.setAttribute('aria-expanded',String(!content.hidden));if(!content.hidden)text.focus();};
text.oninput=()=>{generation++;tracks=[];status.textContent='';error.textContent='';draw();};
review.onclick=async()=>{
 if(busy)return;const lines=[...new Set(text.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean))];if(lines.length>10){error.textContent='Please enter up to 10 songs at a time.';return;}
 if(!lines.length)return;const n=++generation;tracks=[];busy=true;error.textContent='';status.textContent='Getting song details…';draw();
 const items=lines.map(parse);
 await Promise.all(items.map(async t=>{if(t.link)try{const d=await call('/songs/lookup',{url:t.link},undefined,6500);t.title=d.title;t.artist=d.artist;}catch{}}));
 if(n!==generation)return;tracks=items;busy=false;status.textContent='Review your selections below.';draw();
};
async function save(){
 if(busy||!tracks.length)return;busy=true;status.textContent='';error.textContent='';draw();let count=0;
 for(const t of [...tracks]){try{await call('/songs',{title:t.title,artist:t.artist,url:t.link,contributor_name:by.trim()||undefined},t.clientId);tracks=tracks.filter(x=>x.clientId!==t.clientId);count++;}catch(e){error.textContent=e.message+' Your remaining songs are still here. Try again.';break;}}
 busy=false;if(count){set('name',by.trim());status.textContent=count+(count===1?' song added. Thank you!':' songs added. Thank you!');}
 if(count&&!tracks.length){try{sessionStorage.setItem('mark-bulk-success',status.textContent);}catch{}location.reload();return;}draw();
}
function mount(){scheduled=false;if(location.pathname.replace(/\/$/,'')!=='/music')return;const f=document.querySelector('.music-entry > form.music-form')||document.querySelector('.music > form.music-form');if(!f||group.isConnected)return;f.before(group);if(!mounted){mounted=true;try{const previous=sessionStorage.getItem('mark-bulk-success');if(previous){sessionStorage.removeItem('mark-bulk-success');group.append(node('p','mark-bulk-done',previous));}}catch{}}}
const schedule=()=>{if(!scheduled){scheduled=true;requestAnimationFrame(mount);}};
new MutationObserver(schedule).observe(document.documentElement,{subtree:true,childList:true});window.addEventListener('popstate',schedule);schedule();
})();
