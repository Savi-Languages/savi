// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import NetflixAiReview from './NetflixAiReview';
import type { NetflixShowGroup } from '../lib/netflixPreview';
afterEach(cleanup);
const group: NetflixShowGroup = { key:'tv:1',title:'Sample',mediaType:'tv',ready:0,imported:0,skipped:0,needsReview:1,entries:[{index:7,value:{row:{title:'Sample: Hometown',date:'2025-01-01',ordinal:0,line:2},identity:null,status:'needs-match'}}] };
const result = {suggestions:[{index:7,identity:{mediaType:'tv' as const,tmdbId:1,title:'Sample',season:2,episode:1,runtimeMinutes:24},episodeTitle:'Home',reason:'Equivalent translated name'}],candidates:24,unresolved:0};
it('shows evidence without applying until the user explicitly accepts', async()=>{
 const apply=vi.fn().mockResolvedValue(undefined); const suggest=vi.fn().mockResolvedValue(result);
 render(createElement(NetflixAiReview,{group,busy:false,onSuggest:suggest,onApply:apply}));
 fireEvent.click(screen.getByRole('button',{name:'Suggest matches with AI'}));
 await screen.findByText('Equivalent translated name'); expect(apply).not.toHaveBeenCalled();
 expect(screen.getByText(/S2E1.*Home.*24 min/)).toBeTruthy();
 fireEvent.click(screen.getByRole('checkbox')); expect((screen.getByRole('button',{name:'Apply 0 selected matches'}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(screen.getByRole('checkbox')); fireEvent.click(screen.getByRole('button',{name:'Apply 1 selected match'}));
 await waitFor(()=>expect(apply).toHaveBeenCalledWith(result.suggestions));
});
it('surfaces provider failures and permits retry',async()=>{
 const suggest=vi.fn().mockRejectedValueOnce(new Error('Provider unavailable')).mockResolvedValue({suggestions:[],candidates:0,unresolved:1});
 render(createElement(NetflixAiReview,{group,busy:false,onSuggest:suggest,onApply:vi.fn()}));
 fireEvent.click(screen.getByRole('button',{name:'Suggest matches with AI'}));
 await screen.findByRole('alert'); fireEvent.click(screen.getByRole('button',{name:'Suggest matches with AI'}));
 await screen.findByText(/No supported matches/); expect(suggest).toHaveBeenCalledTimes(2);
});
it('disables starting or applying AI review during another write',()=>{
 render(createElement(NetflixAiReview,{group,busy:true,onSuggest:vi.fn(),onApply:vi.fn()}));
 expect((screen.getByRole('button',{name:'Suggest matches with AI'}) as HTMLButtonElement).disabled).toBe(true);
});
