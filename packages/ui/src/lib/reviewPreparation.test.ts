import {beforeEach,expect,it,vi} from 'vitest';
const mocks=vi.hoisted(()=>({settings:vi.fn(),request:vi.fn()}));
vi.mock('./instances',()=>({api:{token:'test',getSettings:mocks.settings}}));
vi.mock('./watchReview',()=>({watchReviewRequest:mocks.request}));
import {prepareEpisodeVocabulary} from './reviewPreparation';
import type {LibraryEpisode} from './driveLibrary';
import type {Sidecar} from './types';
const episode={id:'netflix:1',captureId:'netflix_1',lang:'ja',title:'Episode'} as LibraryEpisode;
const sidecar={lines:[{index:0,text:'食べました',startMs:100,endMs:900,sourceStartMs:5000}]} as Sidecar;
beforeEach(()=>{vi.clearAllMocks();mocks.request.mockResolvedValue({analysisIds:["id"]});});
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
