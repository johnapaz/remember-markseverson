async function searchMusicBrainz(query){
  const q=query.replace(/[+\-!(){}\[\]^"~*?:\\/|&]/g,' ').trim();
  if(!q)return [];
  const url=new URL('https://musicbrainz.org/ws/2/recording/');
  url.search=new URLSearchParams({query:'recording:('+q+') OR artist:('+q+')',fmt:'json',limit:'15'}).toString();
  const r=await fetch(url,{signal:AbortSignal.timeout(4500),headers:{Accept:'application/json','User-Agent':'MarkMemorial/1.0 (https://markseverson.net)'}});
  if(!r.ok)throw Error('Catalog unavailable');
  const data=await r.json();
  const clean=v=>typeof v==='string'?v.trim().slice(0,200):'';
  const out=[],seen=new Set();
  for(const row of Array.isArray(data.recordings)?data.recordings:[]){
    if(!row || !/^[0-9a-f-]{36}$/i.test(row.id))continue;
    const title=clean(row.title),artist=clean((row['artist-credit']||[]).map(c=>c.name+(c.joinphrase||'')).join('')),album=clean(row.releases?.[0]?.title);
    const key=(title+'|'+artist).toLowerCase();if(!title||!artist||seen.has(key))continue;
    seen.add(key);out.push({id:row.id,title,artist,album,link:''});if(out.length>=12)break;
  }
  return out;
}
async function searchMemorialCatalog(ctx,query){
  const [apple,brainz]=await Promise.allSettled([searchCatalog(query),searchMusicBrainz(query)]);
  if(apple.status==='fulfilled' && apple.value.length)return {tracks:apple.value};
  if(brainz.status==='fulfilled' && brainz.value.length)return {tracks:brainz.value};
  // Always allow finding existing suggestions when both external providers are down.
  const term='%'+query.toLowerCase().replace(/[%_]/g,'')+'%';
  const rows=await ctx.env.DB.prepare("SELECT id,title,artist,url FROM songs WHERE hidden=0 AND title IS NOT NULL AND artist IS NOT NULL AND lower(title || ' ' || artist) LIKE ? ORDER BY created_at LIMIT 12").bind(term).all();
  return {tracks:rows.results.map(r=>({id:r.id,title:r.title,artist:r.artist,link:r.url||'',album:'Already shared'}))};
}
