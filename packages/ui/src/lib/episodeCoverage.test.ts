import {beforeEach,expect,it,vi} from 'vitest';
const post=vi.hoisted(()=>vi.fn());
vi.mock('./instances',()=>({api:{baseUrl:'test',token:'a',postJson:post},daemonApi:{}}));
import {api} from './instances';
const mockApi = api as unknown as {token: string};
import {ApiError} from './api';
import {refreshEpisodeCoverage} from './episodeStudy';
const ep={source:'drive',id:'ep',lang:'ja'} as const;
const sidecar={lang:'ja',lines:[{index:0,text:'食べた'}]};
const annotation=()=>({lang:'ja',lines:[{index:0,tokens:[{text:'食べ',reading:'たべ',lemma:'食べる'},{text:'食べ',reading:'たべ',lemma:'食べる'}]}]});
beforeEach(()=>{post.mockReset();mockApi.token=String(Math.random())});
it('deduplicates terms, patches labels while retaining readings, and uses the returned revision',async()=>{
 post.mockResolvedValueOnce({revision:'one',labels:[{bucket:'known',status:'known'}]});
 const next=await refreshEpisodeCoverage(annotation(),ep,sidecar);
 expect(post.mock.calls[0][1].terms).toHaveLength(1);expect(next.lines[0].tokens[0]).toMatchObject({reading:'たべ',bucket:'known',status:'known'});
 post.mockResolvedValueOnce({revision:'one'});
 expect(await refreshEpisodeCoverage(next,ep,sidecar)).toBe(next);
 expect(post.mock.calls[1][1].previous).toBe('one');
});
it('old servers never cause periodic full-transcript fallback; explicit corrections still work',async()=>{
 post.mockRejectedValueOnce(new ApiError(404,'missing','test'));
 const a=annotation();expect(await refreshEpisodeCoverage(a,ep,sidecar)).toBe(a);
 for(let n=0;n<20;n++)await refreshEpisodeCoverage(a,ep,sidecar);
 expect(post).toHaveBeenCalledTimes(1);
 post.mockResolvedValue({annotated:a,synthesis:{}});
 await refreshEpisodeCoverage(a,ep,sidecar,true);
 expect(post.mock.calls[1][0]).toBe('/v2/study/episode');
});
it('rejects account-switch responses and incomplete overlays',async()=>{
 let finish!:(x:any)=>void;post.mockImplementationOnce(()=>new Promise(r=>finish=r));
 const task=refreshEpisodeCoverage(annotation(),ep,sidecar);mockApi.token='other';finish({revision:'one',labels:[{bucket:'known'}]});
 await expect(task).rejects.toThrow('scope');
 post.mockResolvedValue({revision:'two',labels:[]});await expect(refreshEpisodeCoverage(annotation(),ep,sidecar)).rejects.toThrow('Invalid');
 post.mockResolvedValue({revision:'three'});await expect(refreshEpisodeCoverage(annotation(),ep,sidecar)).rejects.toThrow('Missing');
});
