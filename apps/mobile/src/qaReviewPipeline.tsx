// QA-only: real native playback and shared Review UI against the local Rust
// pipeline. No account login, production API, provider keys or learner history.
import {createRoot} from 'react-dom/client';
import {CapacitorHttp} from '@capacitor/core';
import {api,daemonApi} from '../../../packages/ui/src/lib/instances';
import {configureHostAudio} from '../../../packages/ui/src/lib/audioSource';
import {configurePlaybackElement} from '../../../packages/ui/src/lib/playbackElement';
import {setAppLang} from '../../../packages/ui/src/lib/appLang';
import WatchingReview from '../../../packages/ui/src/views/WatchingReview';
import {nativeAudio} from './nativeAudio';
import './style.css';
const backend='http://127.0.0.1:54585';
const episode={id:'qa-episode',title:'Synthetic episode',show:'Vocabulary QA',lang:'ja',source:'daemon' as const,lineCount:3,durationMs:30000,takeCount:1};
const texts=['食べました。','食べ物です。','図書館です。'];
const sidecar={title:episode.title,lang:'ja',source:'qa',spans:[],lines:texts.map((text,index)=>({index,text,startMs:1000+index*3000,endMs:3000+index*3000,sourceStartMs:1000+index*3000}))};
const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const transport:typeof fetch=async(input,init)=>{
 const request=new Request(input,init);const url=new URL(request.url);
 if(url.pathname.startsWith('/v2/watch-review')||url.pathname.startsWith('/v2/settings')){
  const result=await CapacitorHttp.request({url:backend+url.pathname+url.search,method:request.method,headers:Object.fromEntries(request.headers.entries()),...(request.method==='GET'?{}:{data:JSON.parse(await request.text())})});
  return response(result.data,result.status);
 }
 if(url.pathname==='/v2/episodes')return response({episodes:[episode]});
 if(url.pathname==='/v2/episodes/qa-episode')return response(sidecar);
 if(url.pathname==='/v2/review/card')return response({html:'<p>Synthetic card details for native Review testing.</p>',media:{},enriched:true,source:'qa'});
 if(url.pathname.startsWith('/v2/dict/'))return response({entries:[],kanji:[]});
 if(url.pathname==='/v2/ai/translate')return response({text:'Synthetic translation.'});
 if(url.pathname.startsWith('/v2/watch-context'))return response({available:false});
 throw new Error('Unexpected isolated Review request: '+url.pathname);
};
api.setBaseUrl(backend);api.setToken('dev:review-qa');api.setFetchFn(transport);
daemonApi.setBaseUrl(backend);daemonApi.setFetchFn(transport);
setAppLang('ja');configurePlaybackElement(nativeAudio);
configureHostAudio({audio:async()=>({url:new URL('/qa-audio.m4a',location.href).href}),sidecar:async()=>sidecar});
createRoot(document.getElementById('root')!).render(<main className="app"><p role="status" className="p-3 text-sm">Isolated Review QA · synthetic vocabulary and audio</p><WatchingReview onBack={()=>location.reload()}/></main>);
