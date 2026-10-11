import { beforeEach, expect, it, vi } from 'vitest';
import type { WatchReviewItem } from './watchReview';
const daemon=vi.hoisted(()=>({hasBaseUrl:true,baseUrl:'http://daemon',token:'account-a',fetchRaw:vi.fn()}));
vi.mock('./instances',()=>({daemonApi:daemon}));
const item={id:'one',episodeId:'episode',focus:'著しい',lineText:'著しく低下した',context:[]} as unknown as WatchReviewItem;
const dictionary={html:'dictionary',source:'savi',enriched:false,media:{}};
const enriched={...dictionary,html:'AI explanation',enriched:true};
const response=(card:typeof dictionary)=>({ok:true,json:async()=>card});
beforeEach(()=>{vi.resetModules();daemon.fetchRaw.mockReset();daemon.token='account-a';});
it('reuses explicitly generated details when reopening without another AI request',async()=>{
  const {loadReviewCard}=await import('./reviewCard');
  daemon.fetchRaw.mockResolvedValueOnce(response(dictionary)).mockResolvedValueOnce(response(enriched));
  expect(await loadReviewCard(item)).toEqual(dictionary);
  expect(await loadReviewCard(item,true)).toEqual(enriched);
  expect(await loadReviewCard(item)).toEqual(enriched);
  expect(daemon.fetchRaw).toHaveBeenCalledTimes(2);
});
beforeEach(() => {
  vi.resetModules();
  daemon.fetchRaw.mockReset();
  daemon.token = "account-a";
});

it('does not send non-Japanese cards to the Japanese generator', async () => {
  const { loadReviewCard } = await import('./reviewCard');
  await expect(loadReviewCard({ lang: 'es', episodeId: 'es', lineText: 'hola', focus: 'hola' } as never, true)).rejects.toThrow('Japanese');
});
