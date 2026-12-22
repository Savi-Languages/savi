import {beforeEach,expect,it,vi} from 'vitest';
const mocks=vi.hoisted(()=>({settings:vi.fn(),request:vi.fn()}));
vi.mock('./instances',()=>({api:{baseUrl:'https://test.invalid',token:'e30.eyJpc3MiOiJ0ZXN0Iiwic3ViIjoidXNlciJ9.test',getSettings:mocks.settings}}));
vi.mock('./watchReview',()=>({watchReviewRequest:mocks.request}));
import {prepareEpisodeVocabulary} from './reviewPreparation';
import type {LibraryEpisode} from './driveLibrary';
import type {Sidecar} from './types';
const episode={id:'netflix:1',captureId:'netflix_1',lang:'ja',title:'Episode'} as LibraryEpisode;
const sidecar={lines:[{index:0,text:'食べました',startMs:100,endMs:900,sourceStartMs:5000}]} as Sidecar;
beforeEach(()=>{vi.clearAllMocks();mocks.request.mockImplementation(async(path:string,_method:string,body:Record<string,unknown>)=>path==='/prepare'?{analysisIds:["id"],status:"staged",contentVersioning:1}:{sourceId:body.sourceId,analysisIds:body.analysisIds,revision:1});});
it('does not transmit transcript text without the background preference',async()=>{
  mocks.settings.mockResolvedValue({settings:{}});await prepareEpisodeVocabulary(episode,sidecar);expect(mocks.request).not.toHaveBeenCalled();
});
it('prepares source timings without claiming a hover or admitting practice',async()=>{
  mocks.settings.mockResolvedValue({settings:{saviBackgroundReview:{value:true}}});await prepareEpisodeVocabulary(episode,sidecar);
  const [path,method,body]=mocks.request.mock.calls[0];expect(path).toBe('/prepare');expect(method).toBe('POST');expect(body.lines[0]).toMatchObject({lineText:'食べました',lineStartMs:5000,lineEndMs:5800,dwellMs:0});
});

it('requires a receipt before allowing local reclamation',async()=>{
 mocks.settings.mockResolvedValue({settings:{saviBackgroundReview:{value:true}}});
 mocks.request.mockResolvedValue({});
 await expect(prepareEpisodeVocabulary(episode,sidecar)).rejects.toThrow('not acknowledged');
});
it('allows cleanup when the user has disabled preparation',async()=>{
 mocks.settings.mockResolvedValue({settings:{}});
 expect(await prepareEpisodeVocabulary(episode,sidecar)).toBe(true);
});

it('requires the complete snapshot acknowledgment before reclaiming media',async()=>{
 mocks.settings.mockResolvedValue({settings:{saviBackgroundReview:{value:true}}});
 mocks.request.mockImplementation(async(path:string)=>{if(path==='/prepare')return {analysisIds:['id'],status:'staged',contentVersioning:1};throw Error('Source conflict');});
 await expect(prepareEpisodeVocabulary(episode,sidecar)).rejects.toThrow('Source conflict');
 expect(mocks.request.mock.calls[1][0]).toBe('/content');
 expect(mocks.request.mock.calls[1][2].analysisIds).toEqual(['id']);
});

it('fences explicit source deletion before allowing media deletion',async()=>{
 const {retireEpisodeVocabulary}=await import('./reviewPreparation');
 mocks.settings.mockResolvedValue({settings:{saviBackgroundReview:{value:true}}});
 mocks.request.mockImplementation(async(path:string,_method:string,body:Record<string,unknown>)=>path.startsWith('/content?')?{revision:7}:{sourceId:body.sourceId,revision:8,deleted:true});
 await retireEpisodeVocabulary(episode);
 expect(mocks.request.mock.calls[1][2]).toMatchObject({expectedRevision:7,analysisIds:[],deleted:true});
 mocks.request.mockRejectedValueOnce(Error('offline'));
 await expect(retireEpisodeVocabulary(episode)).rejects.toThrow('offline');
});

it('keeps raw neighboring context consistent with native preparation and rejects malformed cues',async()=>{
 const {preparationLines}=await import('./reviewPreparation');
 const data={lines:[{text:'前',sourceStartMs:0,startMs:0,endMs:100},{text:'時刻なし',startMs:100,endMs:200},{text:'食べない',sourceStartMs:900,startMs:200,endMs:400},{text:'長い',sourceStartMs:1000,startMs:0,endMs:130000}]} as Sidecar;
 const lines=preparationLines(episode,data);
 expect(lines).toHaveLength(2);expect(lines[1].context).toEqual(['前','時刻なし']);expect(lines[1].lineEndMs).toBe(1100);
});

it('never replaces a complete manifest with an empty or partial transcript',async()=>{
 mocks.settings.mockResolvedValue({settings:{saviBackgroundReview:{value:true}}});
 for(const lines of [[],[...sidecar.lines,{text:'missing timing',startMs:0,endMs:100}]]){
  await expect(prepareEpisodeVocabulary(episode,{...sidecar,lines} as Sidecar)).rejects.toThrow('incomplete source timing');
 }
 expect(mocks.request).not.toHaveBeenCalled();
});

it('retires an existing managed source even after background processing is disabled',async()=>{
 const {retireEpisodeVocabulary}=await import('./reviewPreparation');
 mocks.settings.mockResolvedValue({settings:{}});
 mocks.request.mockImplementation(async(path:string,_method:string,body:Record<string,unknown>)=>path.startsWith('/content?')?{revision:3}:{sourceId:body.sourceId,revision:4,deleted:true});
 await retireEpisodeVocabulary(episode);
 expect(mocks.request.mock.calls[1][2]).toMatchObject({expectedRevision:3,deleted:true});
});

it.each(["edited", "replaced", "rejected"])(
  "requires an independent receipt for an %s in-flight episode",
  async change => {
    const enabled = { settings: { saviBackgroundReview: { value: true } } };
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    mocks.settings.mockResolvedValue(enabled).mockImplementationOnce(async () => {
      await gate;
      return enabled;
    });
    const first = prepareEpisodeVocabulary(episode, sidecar);
    const updated = change === "replaced" ? { ...episode, captureId: "other" } : episode;
    const next = change === "replaced" ? sidecar : {
      ...sidecar, lines: [{ ...sidecar.lines[0], text: "new" }],
    };
    const current = prepareEpisodeVocabulary(updated, next);
    if (change === "rejected") {
      mocks.request.mockImplementation(async (path, _method, body) => {
        if (path === "/prepare") {
          if (body.lines[0].lineText === "new") throw Error("offline");
          return { analysisIds: ["id"], status: "staged", contentVersioning: 1 };
        }
        return { sourceId: body.sourceId, analysisIds: body.analysisIds, revision: 1 };
      });
    }
    resume();
    await expect(first).resolves.toBe(true);
    if (change === "rejected") await expect(current).rejects.toThrow("offline");
    else await expect(current).resolves.toBe(true);
    const requests = mocks.request.mock.calls.filter(([url]) => url === "/prepare");
    expect(requests).toHaveLength(2);
    expect(requests.some(([, , body]) =>
      body.lines[0].episodeId === updated.captureId &&
      body.lines[0].lineText === next.lines[0].text
    )).toBe(true);
  },
);
