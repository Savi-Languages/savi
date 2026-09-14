import {beforeEach,expect,it,vi} from 'vitest';
const mock=vi.hoisted(()=>({callback:null as null|((s:any)=>void),load:vi.fn().mockResolvedValue(undefined),play:vi.fn().mockResolvedValue(undefined),pause:vi.fn().mockResolvedValue(undefined),seek:vi.fn().mockResolvedValue(undefined),rate:vi.fn().mockResolvedValue(undefined),stop:vi.fn().mockResolvedValue(undefined),remove:vi.fn()}));
vi.mock('@capacitor/core',()=>({registerPlugin:()=>({...mock,addListener:async(_e:string,cb:any)=>{mock.callback=cb;return{remove:mock.remove};}})}));
import {nativeAudio} from './nativeAudio';
beforeEach(()=>vi.clearAllMocks());
it('keeps the native clipping contract and ignores another players state',async()=>{
 const audio=nativeAudio('file:///synthetic.m4a',{startMs:2000,endMs:5000});audio.load();await Promise.resolve();await Promise.resolve();
 const id=mock.load.mock.calls.at(-1)![0].id;
 expect(mock.load).toHaveBeenCalledWith({id,url:'file:///synthetic.m4a',startMs:2000,endMs:5000});
 const end=vi.fn();audio.addEventListener('ended',end);
 const state={id,position:5,duration:10,ready:true,playing:false,ended:true};mock.callback!({...state,id:'other'});expect(audio.currentTime).toBe(0);
 mock.callback!(state);mock.callback!(state);expect(audio.currentTime).toBe(5);expect(end).toHaveBeenCalledTimes(1);
 (audio as any).dispose();await Promise.resolve();expect(mock.stop).toHaveBeenCalledWith({id});expect(mock.remove).toHaveBeenCalledOnce();
});
it('assigns each load a new generation so stale media cannot update a new source',async()=>{
 const audio=nativeAudio('file:///first.m4a');audio.load();await Promise.resolve();await Promise.resolve();const first=mock.load.mock.calls.at(-1)![0].id;
 audio.src='file:///second.m4a';audio.load();await Promise.resolve();await Promise.resolve();const second=mock.load.mock.calls.at(-1)![0].id;expect(second).not.toBe(first);
 mock.callback!({id:first,position:9,duration:10,ready:true,playing:true,ended:false});expect(audio.currentTime).toBe(0);
});
