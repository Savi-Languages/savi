import { useEffect, useRef, useState } from 'react';
import { reviewCardPrompt, regenerateReviewCard, type RichReviewCard } from '../lib/reviewCard';
import type { WatchReviewItem } from '../lib/watchReview';
export default function ReviewPromptEditor({item,card,onRegenerated,disabled=false}:{item:WatchReviewItem;card:RichReviewCard;onRegenerated:(card:RichReviewCard)=>void;disabled?:boolean}) {
  const [open,setOpen]=useState(false);
  const [draft,setDraft]=useState('');
  const [status,setStatus]=useState(card.promptStatus);
  const [dirty,setDirty]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  async function load(reset=false) {
    setBusy(true);setError('');setMessage('');
    try {
      const result=!reset&&card.prompt?card:await reviewCardPrompt(item,reset);
      if(!result.prompt)throw Error('A prompt could not be prepared. Try again.');
      if(alive.current){setDraft(result.prompt);setStatus(result.promptStatus);setDirty(false);}
    }catch(e){if(alive.current)setError(String(e));}
    finally{if(alive.current)setBusy(false);}
  }
  async function regenerate() {
    setBusy(true);setError('');setMessage('');
    try {
      const result=await regenerateReviewCard(item,draft);
      if(alive.current){onRegenerated(result);setStatus('sent');setDirty(false);setMessage('Explanation updated. This prompt is saved with this card on this device.');}
    }catch(e){if(alive.current)setError(String(e));}
    finally{if(alive.current)setBusy(false);}
  }
  return <div className="mb-3 rounded-xl border border-border p-3 text-sm">
    <button type="button" disabled={disabled||busy} className="flex w-full items-center justify-between gap-3 text-accent disabled:opacity-50" aria-expanded={open} onClick={()=>{setOpen(!open);if(!open&&!draft)void load();}}>
      <span>View / edit AI prompt</span><span>{open?'Collapse ▴':'Expand ▾'}</span>
    </button>
    {open&&<div className="mt-3 space-y-3">
      <p className="text-muted">{dirty?'Edited draft — not sent yet.':status==='sent'?'Exact user-message prompt used for this explanation.':'The original prompt was not saved with this explanation. This is the prompt prepared for regeneration.'}</p>
      <p className="text-muted">Edits apply to this card. Keep the JSON output instructions so Savi can display the result. Regeneration also updates this card’s other AI details.</p>
      <label className="block font-medium">AI prompt<textarea aria-label="AI prompt" rows={16} disabled={busy} value={draft} maxLength={60000} onChange={e=>{setDraft(e.target.value);setDirty(true);setMessage('');}} className="mt-2 w-full rounded-lg border border-border bg-surface-2 p-3 font-mono text-sm leading-relaxed"/></label>
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={busy||!draft.trim()} onClick={()=>void regenerate()} className="rounded-lg bg-accent px-4 py-2 font-medium text-background disabled:opacity-50">{busy?'Working…':'Regenerate explanation'}</button>
        <button type="button" disabled={busy} onClick={()=>void load(true)} className="rounded-lg border border-border px-3 py-2">Reset to default</button>
      </div>
      {error&&<p role="alert" className="text-red-300">{error}</p>}
      {message&&<p role="status" className="text-accent">{message}</p>}
    </div>}
  </div>;
}
