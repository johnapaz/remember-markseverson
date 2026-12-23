(()=>{
'use strict';
const LIMIT=10, id='mark-song-finder';
const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e;};
const onMusic=()=>location.pathname.replace(/\/$/,'')==='/music';
let selected=[], results=[], saved=new Set(), searching=false, busy=false, epoch=0, queried=false, error='', message='', pending=false, box;
const heading=node('h2','', 'Find songs');
const form=node('form','mark-search-form');
const label=node('label','', 'Song or artist');label.htmlFor='mark-song-query';
const input=node('input');input.id='mark-song-query';input.type='search';input.placeholder='e.g. 2Pac';input.maxLength=150;input.autocomplete='off';
const searchButton=node('button','button','Search');searchButton.type='submit';searchButton.disabled=true;
const inputRow=node('div','mark-search-input');inputRow.append(input,searchButton);form.append(label,inputRow);
const status=node('p','mark-search-status');status.setAttribute('role','status');
const list=node('ul','mark-search-results');list.setAttribute('aria-label','Search results');
const cart=node('div','mark-search-cart');
const feedback=node('p','mark-search-feedback');feedback.setAttribute('role','alert');
const success=node('p','mark-search-success');success.setAttribute('role','status');
let optionalName='';try{optionalName=localStorage.getItem('name')||'';}catch{}
let showName=false;
const get=(key)=>{try{return localStorage.getItem(key)||'';}catch{return '';}};
const set=(key,value)=>{try{localStorage.setItem(key,value);}catch{}};
let visitor=get('rm.visitorId')||crypto.randomUUID();set('rm.visitorId',visitor);
const headers=(extra={})=>{const code=get('rm.eventCode');return {'X-Visitor-Id':visitor,...(code?{'X-Event-Code':code}:{}),...extra};};
async function api(path,opts={}){
 const r=await fetch('/api/v1'+path,{credentials:'same-origin',...opts,headers:headers(opts.headers),signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error(r.status===429?'Too many requests. Please wait a moment and try again.':'Something went wrong. Please try again.');
 return r.json();
}
function render(){
 searchButton.disabled=searching||busy||input.value.trim().length<2;
 searchButton.textContent=searching?'Searching…':'Search';input.disabled=busy;
 status.textContent=searching?'Looking for songs…':queried&&!results.length?'No matches. Try another title or paste a link below.':results.length?'Tap the songs you want to add.':'';
 feedback.textContent=error;success.textContent=message;
 list.replaceChildren();
 for(const track of results){
  const picked=selected.some(t=>t.id===track.id),added=saved.has(track.id);
  const row=node('li'),button=node('button','mark-search-track'+(picked?' picked':''));button.type='button';button.setAttribute('aria-pressed',String(picked));button.disabled=busy||added||(!picked&&selected.length>=LIMIT);
  const info=node('span','mark-search-info');info.append(node('strong','',track.title),node('span','',track.artist+(track.album?' · '+track.album:'')));
  const mark=node('span','mark-search-check',added?'Added':picked?'✓':'+');mark.setAttribute('aria-hidden','true');
  button.append(info,mark);button.onclick=()=>{if(picked)selected=selected.filter(t=>t.id!==track.id);else if(selected.length<LIMIT)selected.push({...track,clientId:crypto.randomUUID()});message='';error='';render();};row.append(button);list.append(row);
 }
 cart.replaceChildren();cart.hidden=!selected.length;
 if(!selected.length)return;
 const chosen=node('h3','',selected.length+(selected.length===1?' song selected':' songs selected'));cart.append(chosen);
 const picks=node('ul','mark-search-picks');for(const track of selected){
  const row=node('li');const remove=node('button','button quiet compact','×');remove.type='button';remove.disabled=busy;remove.setAttribute('aria-label','Remove '+track.title);remove.onclick=()=>{selected=selected.filter(t=>t.id!==track.id);render();};row.append(node('span','',track.title+' · '+track.artist),remove);picks.append(row);
 }cart.append(picks);
 if(selected.length===LIMIT)cart.append(node('p','hint','Add these 10 songs, then you can choose more.'));
 if(showName){
  const nlabel=node('label','','Your name (optional)');nlabel.htmlFor='mark-search-name';const field=node('input');field.id='mark-search-name';field.value=optionalName;field.autocomplete='name';field.maxLength=80;field.disabled=busy;field.oninput=()=>{optionalName=field.value;};cart.append(nlabel,field);
 }else{const nbutton=node('button','music-disclosure','+ Add your name (optional)');nbutton.type='button';nbutton.disabled=busy;nbutton.onclick=()=>{showName=true;render();document.getElementById('mark-search-name')?.focus();};cart.append(nbutton);}
 const add=node('button','button big',busy?'Adding…':'Add '+selected.length+(selected.length===1?' song':' songs'));add.type='button';add.disabled=busy;add.onclick=addSongs;cart.append(add);
}
async function addSongs(){
 if(busy||!selected.length)return;busy=true;error='';message='';render();
 let count=0;
 for(const item of [...selected]){
  try{
    await api('/songs',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':item.clientId},body:JSON.stringify({title:item.title,artist:item.artist,url:item.link,contributor_name:optionalName.trim()||undefined})});
    count++;saved.add(item.id);selected=selected.filter(t=>t.id!==item.id);
  }catch(e){error=(e.message||'Could not add a song.')+' Your remaining selections are still here. Try again.';break;}
 }
 busy=false;
 if(count){set('name',optionalName.trim());message=count+(count===1?' song added. Thank you!':' songs added. Thank you!');}
 if(count&&!selected.length){try{sessionStorage.setItem('mark-song-added',message);}catch{}location.reload();return;}
 render();
}
form.onsubmit=async e=>{
 e.preventDefault();if(searching||busy||input.value.trim().length<2)return;
 const n=++epoch;searching=true;queried=false;results=[];error='';render();
 try{const data=await api('/songs/search?q='+encodeURIComponent(input.value.trim()));if(n!==epoch)return;results=Array.isArray(data.tracks)?data.tracks:[];queried=true;}
 catch{if(n!==epoch)return;error='Song search is unavailable right now. Try again or paste a link below.';}
 finally{if(n===epoch){searching=false;render();}}
};
input.oninput=()=>{epoch++;searching=false;queried=false;results=[];error='';render();};
box=node('section','mark-song-search');box.id=id;box.setAttribute('aria-labelledby','mark-search-heading');heading.id='mark-search-heading';box.append(heading,form,status,list,cart,success,feedback);
try{message=sessionStorage.getItem('mark-song-added')||'';sessionStorage.removeItem('mark-song-added');}catch{}
function mount(){
 pending=false;if(!onMusic())return;
 const target=document.querySelector('.music > form.music-form');
 if(!target || document.querySelector('.music .song-search'))return;
 if(!box.isConnected){target.before(box);render();}
}
const schedule=()=>{if(!pending){pending=true;requestAnimationFrame(mount);}};
new MutationObserver(schedule).observe(document.documentElement,{subtree:true,childList:true});window.addEventListener('popstate',schedule);schedule();
})();
