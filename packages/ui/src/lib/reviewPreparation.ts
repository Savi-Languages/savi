import { api } from './instances';
import { watchReviewRequest } from './watchReview';
import type { LibraryEpisode } from './driveLibrary';
import type { Sidecar } from './types';
/** Reading/capture continues independently. The server deduplicates durable jobs. */
export async function prepareEpisodeVocabulary(episode: LibraryEpisode, sidecar: Sidecar): Promise<void> {
  if (episode.lang !== 'ja' || !api.token) return;
  const token=api.token;
  const {settings}=await api.getSettings();
  if (api.token!==token || settings.saviBackgroundReview?.value!==true) return;
  // Only transmit the user's captured transcript, never ambient audio or metadata
  // to analytics. No admission occurs until an explicit hover for the same line.
  const lines=sidecar.lines.filter(l=>Number.isFinite(l.sourceStartMs)&&Number.isFinite(l.endMs)&&l.endMs>l.startMs);
  for(let offset=0;offset<lines.length;offset+=100){
    if(api.token!==token) return;
    await watchReviewRequest('/prepare','POST',{lines:lines.slice(offset,offset+100).map((l,n)=>({
      lang:'ja',episodeId:episode.captureId??episode.id,show:episode.show??'',episodeTitle:episode.title,
      lineStartMs:l.sourceStartMs,lineEndMs:l.sourceStartMs+(l.endMs-l.startMs),lineText:l.text,
      context:lines.slice(Math.max(0,offset+n-2),offset+n).map(v=>v.text),kind:'hover',focus:'',meaning:'',reason:'',dwellMs:0,
    }))});
  }
}
