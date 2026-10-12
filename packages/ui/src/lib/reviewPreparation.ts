import { api } from './instances';
import { watchReviewRequest } from './watchReview';
import type { LibraryEpisode } from './driveLibrary';
import type { Sidecar } from './types';
// Metadata only: never persist a JWT or subtitle text in the revision cursor.
const revisions = new Map<string, number>();
function revisionKey(token: string, sourceId: string): string | null {
  try {
    const claims=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
    if(typeof claims.iss!=='string'||typeof claims.sub!=='string') return null;
    return `savi.review-content:${JSON.stringify([api.baseUrl,claims.iss,claims.sub,sourceId])}`;
  } catch { return null; }
}
function readRevision(key:string):number {
  try { const n=Number(localStorage.getItem(key)); if(Number.isSafeInteger(n)&&n>0)return n; } catch { /* Memory fallback retains safety; a later restart may require source reconciliation. */ }
  return revisions.get(key)??0;
}
function saveRevision(key:string,revision:number) {
  revisions.set(key,revision);
  try { localStorage.setItem(key,String(revision)); } catch { /* The server still rejects stale replacement. */ }
}
/** Reading/capture continues independently. The server deduplicates durable jobs. */
export async function prepareEpisodeVocabulary(episode: Pick<LibraryEpisode, 'id' | 'captureId' | 'lang' | 'title' | 'show'>, sidecar: Sidecar): Promise<boolean> {
  if (episode.lang?.split(/[-_]/)[0] !== 'ja') return true;
  if (!api.token) return false;
  const token=api.token;
  const episodeId=episode.captureId??episode.id;
  const sourceId=`captured:${episodeId}`;
  const key=revisionKey(token,sourceId);
  if(!key)return false;
  const expectedRevision=readRevision(key);
  const {settings}=await api.getSettings();
  if (api.token!==token) return false;
  if (settings.saviBackgroundReview?.value!==true) return true;
  // Only transmit the user's captured transcript, never ambient audio or metadata
  // to analytics. No admission occurs until an explicit hover for the same line.
  const lines=sidecar.lines.filter(l=>Number.isFinite(l.sourceStartMs)&&Number.isFinite(l.endMs)&&l.endMs>l.startMs);
  const analysisIds:string[]=[];
  for(let offset=0;offset<lines.length;offset+=100){
    if(api.token!==token) return false;
    const receipt=await watchReviewRequest<{analysisIds:string[];contentVersioning?:number;status?:string}>('/prepare','POST',{staged:true,lines:lines.slice(offset,offset+100).map((l,n)=>({
      lang:'ja',episodeId:episode.captureId??episode.id,show:episode.show??'',episodeTitle:episode.title,
      lineStartMs:l.sourceStartMs,lineEndMs:l.sourceStartMs+(l.endMs-l.startMs),lineText:l.text,
      context:lines.slice(Math.max(0,offset+n-2),offset+n).map(v=>v.text),kind:'hover',focus:'',meaning:'',reason:'',dwellMs:0,
    }))});
    if (receipt.contentVersioning!==1 || receipt.status!=="staged" || !Array.isArray(receipt.analysisIds) || receipt.analysisIds.length !== Math.min(100, lines.length-offset)) throw new Error('Vocabulary preparation was not acknowledged');
    analysisIds.push(...receipt.analysisIds);
  }
  if(api.token!==token)return false;
  const ids=[...new Set(analysisIds)].sort();
  const manifest=await watchReviewRequest<{sourceId:string;revision:number;analysisIds:string[]}>('/content','PUT',{sourceId,episodeId,expectedRevision,analysisIds:ids});
  if(api.token!==token)return false;
  if(manifest.sourceId!==sourceId || !Number.isSafeInteger(manifest.revision) || manifest.revision<1 || !Array.isArray(manifest.analysisIds) || manifest.analysisIds.length!==ids.length || manifest.analysisIds.some(id=>!ids.includes(id))) throw new Error('Vocabulary source snapshot was not acknowledged');
  saveRevision(key,manifest.revision);
  return true;
}

/** Explicit deletion is fenced before media removal, so an offline upload cannot revive it. */
export async function retireEpisodeVocabulary(episode: Pick<LibraryEpisode,'id'|'captureId'|'lang'>):Promise<void> {
  if(episode.lang?.split(/[-_]/)[0]!=='ja'||!api?.token)return;
  const token=api.token;
  const {settings}=await api.getSettings();
  const active=settings.saviBackgroundReview?.value===true || settings.saviVocabularyBootstrapped?.value===true;
  if(api.token!==token)throw new Error('Account changed before deleting vocabulary context');
  const episodeId=episode.captureId??episode.id;
  const sourceId=`captured:${episodeId}`;
  let current:{revision:number}|null;
  try{current=await watchReviewRequest<{revision:number}|null>(`/content?sourceId=${encodeURIComponent(sourceId)}`);}
  catch(error){if(!active && error instanceof ApiError && error.status===404)return;throw error;}
  if(!current&&!active)return;
  if(api.token!==token)throw new Error('Account changed before deleting vocabulary context');
  const manifest=await watchReviewRequest<{sourceId:string;revision:number;deleted:boolean}>('/content','PUT',{
    sourceId,episodeId,expectedRevision:current?.revision??0,analysisIds:[],deleted:true,
  });
  if(api.token!==token||manifest.sourceId!==sourceId||manifest.deleted!==true)throw new Error('Vocabulary source deletion was not acknowledged; media has not been removed');
  const key=revisionKey(token,sourceId);if(key)saveRevision(key,manifest.revision);
}
