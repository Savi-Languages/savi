// @vitest-environment jsdom
import {act, cleanup, renderHook} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
const mocks=vi.hoisted(()=>({study:vi.fn(),api:{baseUrl:'test',token:'dev:alice'}}));
vi.mock('./instances',()=>({api:mocks.api,daemonApi:{baseUrl:'local',token:'local'}}));
// Hold the React scope steady to exercise the token-change/cleanup window.
vi.mock('./episodeStudy',()=>({studyEpisode:mocks.study,refreshEpisodeCoverage:vi.fn(),studyAccountScope:()=> 'scope'}));
import {useEpisodeStudy} from './useEpisodeStudy';
const episode={source:'daemon',id:'ep',lang:'ja'} as any;
const sidecar={lang:'ja',lines:[{index:1,text:'猫'}]} as any;
const result={annotated:{lines:[{index:1,tokens:[{text:'猫'}],flagLemmas:['猫']}]}};
afterEach(()=>{cleanup();mocks.study.mockReset();mocks.api.token='dev:alice'});
it('keeps the request owner when the token changes before React cleanup',async()=>{
 let finish!:(v:typeof result)=>void;
 mocks.study.mockImplementation(()=>new Promise(r=>{finish=r}));
 const hook=renderHook(()=>useEpisodeStudy(episode,sidecar,true,0));
 mocks.api.token='dev:bob';
 await act(async()=>finish(result));
 expect(hook.result.current.flagLemmas.get(1)?.owner).toBe('alice');
});
it('keeps successful local analysis when no cloud account is signed in',async()=>{
 mocks.api.token='';mocks.study.mockResolvedValue(result);
 const hook=renderHook(()=>useEpisodeStudy(episode,sidecar,true,0));
 await act(async()=>{});
 expect(hook.result.current.annotated.get(1)?.[0].text).toBe('猫');
 expect(hook.result.current.studyError).toBeNull();
 expect(hook.result.current.flagLemmas.size).toBe(0);
});
