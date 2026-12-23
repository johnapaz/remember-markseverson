import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncYouTubePlaylist, youtubeVideoId } from '../src/youtube-playlist.ts';
const rows = [{url:'https://music.youtube.com/watch?v=H5m-0EmUmag'},{url:'https://youtu.be/H5m-0EmUmag'},{url:'https://youtube.com/watch?v=abcdefghijk'},{url:'https://open.spotify.com/track/123'},{url:'https://youtu.be/lmnopqrstuv'}];
const env = {DB:{prepare:()=>({all:async()=>({results:rows})})} as any,YOUTUBE_PLAYLIST_ID:'PLexample123',YOUTUBE_CLIENT_ID:'client',YOUTUBE_CLIENT_SECRET:'secret',YOUTUBE_REFRESH_TOKEN:'refresh'};
test('accepts only exact valid YouTube videos',()=>{
  assert.equal(youtubeVideoId(rows[0].url),'H5m-0EmUmag');
  assert.equal(youtubeVideoId('https://youtube.com.evil.test/watch?v=H5m-0EmUmag'),null);
  assert.equal(youtubeVideoId(rows[3].url),null);
});
test('unconfigured leaves submissions untouched',async()=>{
  assert.deepEqual(await syncYouTubePlaylist({DB:env.DB},()=>{throw Error('unexpected network')}),{configured:false,added:0});
});
test('appends exact unique IDs, checks remote duplicate membership, skips Spotify',async()=>{
  const added:string[]=[];
  const request=async(input:RequestInfo|URL,init?:RequestInit)=>{
    const url=String(input);
    if(url.includes('oauth2.googleapis.com'))return Response.json({access_token:'temporary'});
    if(init?.method==='POST'){
      const body=JSON.parse(String(init.body));
      added.push(body.snippet.resourceId.videoId);
      return Response.json({id:'added'});
    }
    return Response.json({items:[{contentDetails:{videoId:'abcdefghijk'}}]});
  };
  assert.deepEqual(await syncYouTubePlaylist(env,request),{configured:true,added:2});
  assert.deepEqual(added,['H5m-0EmUmag','lmnopqrstuv']);
});
