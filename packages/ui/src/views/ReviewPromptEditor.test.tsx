// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({load:vi.fn(),regenerate:vi.fn()}));
vi.mock('../lib/reviewCard',()=>({reviewCardPrompt:mocks.load,regenerateReviewCard:mocks.regenerate}));
import ReviewPromptEditor from './ReviewPromptEditor';
import type { WatchReviewItem } from '../lib/watchReview';
const item={id:'one',focus:'教授',lineText:'教授を目指してる',episodeId:'ep'} as WatchReviewItem;
const card={html:'original',source:'savi' as const,enriched:true,media:{},prompt:'Original prompt',promptStatus:'prepared' as const};
afterEach(()=>{cleanup();vi.resetAllMocks();});
it('sends the edited prompt verbatim only after explicit regeneration',async()=>{
 const onRegenerated=vi.fn();mocks.regenerate.mockResolvedValue({...card,html:'new',prompt:'Edited prompt',promptStatus:'sent'});
 render(<ReviewPromptEditor item={item} card={card} onRegenerated={onRegenerated}/>);
 expect(screen.queryByRole('textbox')).toBeNull();fireEvent.click(screen.getByRole('button',{name:/View \/ edit/}));
 const editor=await screen.findByRole('textbox',{name:'AI prompt'});expect((editor as HTMLTextAreaElement).value).toBe('Original prompt');
 fireEvent.change(editor,{target:{value:'Edited prompt'}});expect(mocks.regenerate).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Regenerate explanation'}));
 await screen.findByRole('status');expect(mocks.regenerate).toHaveBeenCalledWith(item,'Edited prompt');expect(onRegenerated).toHaveBeenCalledOnce();
});
it('keeps the existing card and draft on provider failure',async()=>{
 const onRegenerated=vi.fn();mocks.regenerate.mockRejectedValue(Error('Provider unavailable'));
 render(<ReviewPromptEditor item={item} card={card} onRegenerated={onRegenerated}/>);
 fireEvent.click(screen.getByRole('button',{name:/View \/ edit/}));await screen.findByRole('textbox');
 fireEvent.click(screen.getByRole('button',{name:'Regenerate explanation'}));await screen.findByRole('alert');
 expect(onRegenerated).not.toHaveBeenCalled();expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Original prompt');
});
it('prepares a default prompt for legacy cards and resets without generating',async()=>{
 mocks.load.mockResolvedValue(card);
 render(<ReviewPromptEditor item={item} card={{...card,prompt:undefined}} onRegenerated={vi.fn()}/>);
 fireEvent.click(screen.getByRole('button',{name:/View \/ edit/}));await screen.findByDisplayValue('Original prompt');
 fireEvent.click(screen.getByRole('button',{name:'Reset to default'}));
 expect(mocks.load).toHaveBeenLastCalledWith(item,true);expect(mocks.regenerate).not.toHaveBeenCalled();
});
