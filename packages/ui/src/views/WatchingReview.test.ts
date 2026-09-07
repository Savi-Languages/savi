// @vitest-environment jsdom
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({request: vi.fn(),putSetting:vi.fn()}));
vi.mock('../lib/appLang', () => ({useAppLang: () => 'ja'}));
vi.mock('../lib/instances', () => ({api:{getSettings: async()=>({settings:{saviRecordedHistoryComplete:{value:true}}}),putSetting:mocks.putSetting}}));
vi.mock('../lib/watchReview', async original => ({...(await original<typeof import('../lib/watchReview')>()),watchReviewRequest:mocks.request}));
import WatchingReview from './WatchingReview';
const common = {lang:'ja',episodeId:'episode',show:'Show',episodeTitle:'Episode',lineStartMs:0,lineEndMs:1000,lineText:'こんにちは',meaning:'Hello',reason:'Practice',kind:'learn',createdAtMs:1,dueAtMs:1,dismissed:false};
afterEach(()=>{cleanup();vi.clearAllMocks();});
it('shows and updates the learner-selected complete history baseline',async()=>{
 mocks.request.mockResolvedValue({items:[],savePausedHovers:true,aiDecisions:[]});
 mocks.putSetting.mockResolvedValue({value:false});
 render(createElement(WatchingReview,{onBack:()=>{}}));
 const choice=await screen.findByRole('checkbox',{name:'Treat my Anki and Savi history as everything I know'});
 expect((choice as HTMLInputElement).checked).toBe(true);
 fireEvent.click(choice);
 expect(mocks.putSetting).toHaveBeenCalledWith('saviRecordedHistoryComplete',false,expect.any(Number));
});
it('brings the selected saved item into view and keeps it selected after admission',async()=>{
 const scroll = vi.fn(); HTMLElement.prototype.scrollIntoView=scroll;
 const candidate={...common,id:'candidate',focus:'Test candidate',state:'candidate'};
 mocks.request.mockImplementation(async(_path='',method='GET')=>method==='PUT'?{...candidate,state:'scheduled'}:{items:[{...common,id:'due',focus:'Due item',state:'scheduled'},candidate],savePausedHovers:false});
 render(createElement(WatchingReview,{onBack:()=>{}}));
 await screen.findByRole('heading',{name:'Due item'});
 fireEvent.click(screen.getByRole('button',{name:'Browse saved items'}));
 fireEvent.click(screen.getByRole('button',{name:/Test candidate · candidate/}));
 expect(screen.getByRole('heading',{name:'Test candidate'})).toBeTruthy();
 expect(scroll).toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Add to review'}));
 await screen.findByRole('button',{name:/Test candidate · scheduled/});
 expect(screen.getByRole('heading',{name:'Test candidate'})).toBeTruthy();
});
