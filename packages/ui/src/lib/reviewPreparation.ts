import { api } from './instances';
import { watchReviewRequest } from './watchReview';
import type { LibraryEpisode } from './driveLibrary';
import type { Sidecar } from './types';
/** Reading/capture continues independently. The server deduplicates durable jobs. */
export async function prepareEpisodeVocabulary(episode: Pick<LibraryEpisode, 'id' | 'captureId' | 'lang' | 'title' | 'show'>, sidecar: Sidecar): Promise<boolean> {
  if (episode.lang?.split(/[-_]/)[0] !== 'ja') return true;
  if (!api.token) return false;
  const token=api.token;
  const {settings}=await api.getSettings();
  if (api.token!==token) return false;
  if (settings.saviBackgroundReview?.value!==true) return true;
  // Only transmit the user's captured transcript, never ambient audio or metadata
  // to analytics. No admission occurs until an explicit hover for the same line.
  const lines=sidecar.lines.filter(l=>Number.isFinite(l.sourceStartMs)&&Number.isFinite(l.endMs)&&l.endMs>l.startMs);
  for(let offset=0;offset<lines.length;offset+=100){
    if(api.token!==token) return false;
    const receipt=await watchReviewRequest<{analysisIds:string[]}>('/prepare','POST',{lines:lines.slice(offset,offset+100).map((l,n)=>({
      lang:'ja',episodeId:episode.captureId??episode.id,show:episode.show??'',episodeTitle:episode.title,
      lineStartMs:l.sourceStartMs,lineEndMs:l.sourceStartMs+(l.endMs-l.startMs),lineText:l.text,
      context:lines.slice(Math.max(0,offset+n-2),offset+n).map(v=>v.text),kind:'hover',focus:'',meaning:'',reason:'',dwellMs:0,
    }))});
    if (!Array.isArray(receipt.analysisIds) || receipt.analysisIds.length !== Math.min(100, lines.length-offset)) throw new Error('Vocabulary preparation was not acknowledged');
  }
  return api.token===token;
}
