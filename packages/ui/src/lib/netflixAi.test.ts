import { expect, it, vi } from 'vitest';
import { createNetflixAi, validateNetflixSuggestions, type NetflixCandidate } from './netflixAi';
import type { NetflixShowGroup } from './netflixPreview';
const group: NetflixShowGroup = { key:'tv:1', title:'Sample', mediaType:'tv', ready:0, imported:0, skipped:0, needsReview:1, entries:[{index:7,value:{row:{title:'Sample: Season 2: Hometown',date:'2025-01-01',ordinal:0,line:2},identity:null,status:'needs-match'}}] };
const candidate: NetflixCandidate = { key:'tv:1:S2E1', identity:{mediaType:'tv',tmdbId:1,title:'Sample',season:2,episode:1,runtimeMinutes:24}, episodeTitle:'Home', airDate:'2024-01-01' };
it('validates catalog identities and takes runtimes only from the catalog', () => {
 const result=validateNetflixSuggestions({matches:[{record:7,candidate:candidate.key,reason:'Equivalent translated episode name',runtimeMinutes:999}]},group,[candidate]);
 expect(result[0]).toMatchObject({index:7,identity:{runtimeMinutes:24},reason:'Equivalent translated episode name'});
});
it.each([
 {matches:[{record:7,candidate:'invented',reason:'Guess'}]},
 {matches:[{record:999,candidate:candidate.key,reason:'Wrong row'}]},
 {matches:[{record:7,candidate:candidate.key,reason:'x'},{record:7,candidate:candidate.key,reason:'x'}]},
 {matches:'bad'},
])('rejects invalid model output', value=>expect(()=>validateNetflixSuggestions(value,group,[candidate])).toThrow());
it('rejects an episode that aired after the viewing date',()=>expect(()=>validateNetflixSuggestions({matches:[{record:7,candidate:candidate.key,reason:'x'}]},group,[{...candidate,airDate:'2026-01-01'}])).toThrow());
it('permits an explicit unknown result',()=>expect(validateNetflixSuggestions({matches:[{record:7,candidate:null,reason:'Not enough evidence'}]},group,[candidate])).toEqual([]));
it('blocks guesses between versions for a numbered episode',()=>{
 const numbered={...group,entries:[{...group.entries[0],value:{...group.entries[0].value,row:{...group.entries[0].value.row,title:'Sample: Episode 1'}}}]};
 expect(()=>validateNetflixSuggestions({matches:[{record:7,candidate:candidate.key,reason:'Likely'}]},numbered,[candidate,{...candidate,key:'tv:2:S1E1',identity:{...candidate.identity,tmdbId:2,season:1}}])).toThrow();
});
it('caches successful suggestions and does not transmit the profile or viewing date',async()=>{
 const postJson=vi.fn(async(_path,body)=>{
  expect(JSON.stringify(body)).not.toContain('2025-01-01');
  return {text:JSON.stringify({matches:[{record:7,candidate:candidate.key,reason:'Translated title'}]}),truncated:false,provider:'test',model:'test'};
 });
 const api={postJson,getJson:vi.fn(async(path:string)=>path.includes('search')?{results:[{tmdbId:1,title:'Sample'}]}:{show:{title:'Sample',seasons:[{seasonNumber:2}]},season:{episodes:[{episodeNumber:1,name:'Home',runtimeMinutes:24,airDate:'2024-01-01'}]}})};
 const suggest=createNetflixAi(api as any);
 expect((await suggest(group)).suggestions).toHaveLength(1);
 await suggest(group); expect(postJson).toHaveBeenCalledTimes(1);
});
it('never caches truncated responses and allows retry after failure',async()=>{
 const postJson=vi.fn().mockResolvedValueOnce({text:'{}',truncated:true}).mockResolvedValue({text:'{"matches":[]}',truncated:false});
 const api={postJson,getJson:async(path:string)=>path.includes('search')?{results:[{tmdbId:1,title:'Sample'}]}:{show:{title:'Sample',seasons:[{seasonNumber:2}]},season:{episodes:[{episodeNumber:1,name:'Home',runtimeMinutes:24}]}}};
 const suggest=createNetflixAi(api as any); await expect(suggest(group)).rejects.toThrow(/incomplete/i); await suggest(group); expect(postJson).toHaveBeenCalledTimes(2);
});
it('rejects inconsistent choices for repeated instances of the same title',()=>{
 const repeated={...group,entries:[...group.entries,{...group.entries[0],index:8}]};
 const other={...candidate,key:'tv:1:S2E2',identity:{...candidate.identity,episode:2}};
 expect(()=>validateNetflixSuggestions({matches:[{record:7,candidate:candidate.key,reason:'x'},{record:8,candidate:other.key,reason:'x'}]},repeated,[candidate,other])).toThrow(/conflicting/);
});
it('retrieves a shorter catalog title when a film subtitle yields no hits',async()=>{
 const movieGroup={...group,title:'Sample Film - A Subtitle -',mediaType:'movie' as const,entries:[{...group.entries[0],value:{...group.entries[0].value,row:{...group.entries[0].value.row,title:'Sample Film - A Subtitle -'}}}]};
 const getJson=vi.fn(async(path:string)=>path.includes('q=Sample%20Film%20-')?{results:[]}:path.includes('search')?{results:[{tmdbId:9,title:'Sample Film'}]}:{title:'Sample Film',year:2024,runtimeMinutes:100});
 const postJson=vi.fn().mockResolvedValue({text:'{"matches":[{"record":7,"candidate":"movie:9","reason":"Alternate film subtitle"}]}',truncated:false});
 const result=await createNetflixAi({getJson,postJson} as any)(movieGroup);
 expect(result.suggestions[0].identity).toMatchObject({mediaType:'movie',tmdbId:9,runtimeMinutes:100});
 expect(getJson).toHaveBeenCalledWith('/v2/media/search?type=movie&q=Sample%20Film');
});
const renumberedGroup={...group,entries:[{...group.entries[0],value:{...group.entries[0].value,row:{...group.entries[0].value.row,title:'Sample: Season 3: Episode 1'}}}]};
const special={...candidate,key:'tv:1:S0E1',identity:{...candidate.identity,season:0},overview:'A reunion special.',seasonName:'Specials'};
const research={text:'The service lists this reunion special as season 3.',sources:[{url:'https://example.com/official',title:'Official episode guide'}]};
it('permits a sourced numbering-change proposal and labels it for confirmation',()=>{
 const result=validateNetflixSuggestions({matches:[{record:7,candidate:special.key,reason:'The guide identifies the reunion special.',sources:[research.sources[0].url]}]},renumberedGroup,[special],research);
 expect(result[0]).toMatchObject({numberingChanged:true,sources:research.sources,overview:'A reunion special.'});
});
it('rejects numbered proposals with missing or invented research citations',()=>{
 for(const sources of [[],['https://invented.example']]) expect(()=>validateNetflixSuggestions({matches:[{record:7,candidate:special.key,reason:'A guess',sources}]},renumberedGroup,[special],research)).toThrow();
});
it('does not use research as permission to guess between remakes',()=>{
 expect(()=>validateNetflixSuggestions({matches:[{record:7,candidate:special.key,reason:'Likely',sources:[research.sources[0].url]}]},renumberedGroup,[special,{...special,key:'tv:2:S0E1',identity:{...special.identity,tmdbId:2}}],research)).toThrow();
});
it('researches numbered mismatches, includes all seasons, and caches the investigation',async()=>{
 const getJson=vi.fn(async(path:string)=>path.includes('search')?{results:[{tmdbId:1,title:'Sample'}]}:{show:{title:'Sample',seasons:[{seasonNumber:0,name:'Specials'},{seasonNumber:1,name:'Season 1'}]},season:{episodes:path.endsWith('/0')?[{episodeNumber:1,name:'Reunion',overview:'A reunion special.',airDate:'2024-01-01'}]:[]}});
 const postJson=vi.fn(async(path:string,body:any)=>{
  if(path.endsWith('/research')) return {...research,truncated:false};
  expect(JSON.stringify(body)).toContain('A reunion special.');
  return {text:JSON.stringify({matches:[{record:7,candidate:special.key,reason:'Guide confirms numbering.',sources:[research.sources[0].url]}]}),truncated:false};
 });
 const suggest=createNetflixAi({getJson,postJson} as any);
 expect((await suggest(renumberedGroup)).suggestions[0].numberingChanged).toBe(true);
 await suggest(renumberedGroup); expect(postJson).toHaveBeenCalledTimes(2);
});
it('retains research explaining a split special even when there is no single-episode match',async()=>{
 const getJson=async(path:string)=>path.includes('search')?{results:[{tmdbId:1,title:'Sample'}]}:{show:{title:'Sample',seasons:[{seasonNumber:0}]},season:{episodes:[{episodeNumber:1,name:'Part 1'},{episodeNumber:2,name:'Part 2'}]}};
 const postJson=vi.fn(async(path:string)=>path.endsWith('/research')?{...research,text:'The Netflix record may combine both parts.',truncated:false}:{text:'{"matches":[{"record":7,"candidate":null}]}',truncated:false});
 const result=await createNetflixAi({getJson,postJson} as any)(renumberedGroup);
 expect(result.suggestions).toEqual([]); expect(result.research?.text).toContain('both parts');
});
it('discards truncated research and retries without accepting uncited changes',async()=>{
 const getJson=async(path:string)=>path.includes('search')?{results:[{tmdbId:1,title:'Sample'}]}:{show:{title:'Sample',seasons:[{seasonNumber:0}]},season:{episodes:[{episodeNumber:1,name:'Special'}]}};
 let attempts=0;
 const postJson=vi.fn(async(path:string)=>path.endsWith('/research')?{...research,truncated:++attempts===1}:{text:'{"matches":[]}',truncated:false});
 const suggest=createNetflixAi({getJson,postJson} as any);
 await expect(suggest(renumberedGroup)).rejects.toThrow('Research was incomplete');
 expect((await suggest(renumberedGroup)).research?.sources).toEqual(research.sources);
 expect(attempts).toBe(2);
});
