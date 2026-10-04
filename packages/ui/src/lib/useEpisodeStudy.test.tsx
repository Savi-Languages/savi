// @vitest-environment jsdom
import {act,renderHook,waitFor,cleanup} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
const study=vi.hoisted(()=>vi.fn());
vi.mock('./episodeStudy',()=>({studyEpisode:study}));
vi.mock('./instances',()=>({api:{baseUrl:'test',token:'test'},daemonApi:{baseUrl:'local',token:'local'}}));
import {useEpisodeStudy} from './useEpisodeStudy';
import {notifyKnowledgeChanged} from './knowledgeChanges';
const episode={source:'drive',id:'test',lang:'ja'} as any;
const sidecar={lang:'ja',lines:[{index:1,text:'食べない'}]} as any;
afterEach(()=>{cleanup();vi.useRealTimers();study.mockReset()});
it('library object refreshes do not reanalyze, content and knowledge changes do',async()=>{
 study.mockResolvedValue({annotated:{lines:[]}});
 const {rerender}=renderHook(({ep,sc})=>useEpisodeStudy(ep,sc,true,0),{initialProps:{ep:episode,sc:sidecar}});
 await waitFor(()=>expect(study).toHaveBeenCalledTimes(1));
 for(let n=0;n<100;n++)rerender({ep:{...episode,title:String(n)},sc:{...sidecar,lines:[...sidecar.lines]}});
 expect(study).toHaveBeenCalledTimes(1);
 act(()=>notifyKnowledgeChanged());await waitFor(()=>expect(study).toHaveBeenCalledTimes(2));
 rerender({ep:episode,sc:{...sidecar,lines:[{index:1,text:'食べた'}]}});
 await waitFor(()=>expect(study).toHaveBeenCalledTimes(3));
});
it('refreshes visible coverage at a bounded interval',async()=>{
 vi.useFakeTimers();study.mockResolvedValue({annotated:{lines:[]}});
 renderHook(()=>useEpisodeStudy(episode,sidecar,true,0));await act(async()=>{});
 for(let n=0;n<100;n++)act(()=>window.dispatchEvent(new Event('focus')));
 expect(study).toHaveBeenCalledTimes(1);
 await act(async()=>{vi.advanceTimersByTime(60000)});expect(study).toHaveBeenCalledTimes(2);
});
it('an older request cannot overwrite a knowledge correction',async()=>{
 let finish!:(x:unknown)=>void;study.mockImplementationOnce(()=>new Promise(r=>{finish=r}));
 const {result}=renderHook(()=>useEpisodeStudy(episode,sidecar,true,0));
 study.mockResolvedValue({annotated:{lines:[{index:1,tokens:[{text:'known'}]}]}});
 act(()=>notifyKnowledgeChanged());await waitFor(()=>expect(result.current.annotated.get(1)?.[0].text).toBe('known'));
 await act(async()=>finish({annotated:{lines:[{index:1,tokens:[{text:'stale'}]}]}}));expect(result.current.annotated.get(1)?.[0].text).toBe('known');
});
