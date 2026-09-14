// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({load:vi.fn()}));
vi.mock('../lib/reviewCard',async original=>({...await original<typeof import('../lib/reviewCard')>(),loadReviewCard:mocks.load}));
vi.mock('../lib/watchReview',()=>({watchReviewRequest:async()=>({})}));
import ReviewCardDetails from './ReviewCardDetails';
import { readCardDisplay } from '../lib/reviewCard';
import type { WatchReviewItem } from '../lib/watchReview';
const item={id:'one',lang:'ja',focus:'著しい',lineText:'著しく低下した',meaning:'marked',episodeId:'ep'} as WatchReviewItem;
const dictionary={html:'<div class="reading">いちじるしい</div>',source:'savi' as const,enriched:false,media:{}};
afterEach(()=>{cleanup();vi.resetAllMocks();});
it('shows generation progress in the empty context section until the answer arrives',async()=>{
  let finish!:(value:typeof dictionary)=>void;
  mocks.load.mockResolvedValueOnce(dictionary).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  render(<ReviewCardDetails item={item} display={readCardDisplay()}/>);
  const context=await screen.findByRole('region',{name:'In-context explanation'});
  expect(within(context).getByRole('status').textContent).toContain('AI is generating');
  await act(async()=>finish({...dictionary,enriched:true,html:'<div class="section"><div class="section-title">In Context</div><p>A marked decrease.</p></div>'}));
  expect(within(context).queryByRole('status')).toBeNull();
  expect(within(context).getByText('A marked decrease.')).toBeTruthy();
});
it('stops showing generation progress when the provider fails and keeps dictionary details',async()=>{
  let fail!:(error:Error)=>void;
  mocks.load.mockResolvedValueOnce(dictionary).mockImplementationOnce(()=>new Promise((_resolve,reject)=>{fail=reject;}));
  render(<ReviewCardDetails item={item} display={readCardDisplay()}/>);
  const context=await screen.findByRole('region',{name:'In-context explanation'});
  expect(within(context).getByRole('status')).toBeTruthy();
  await act(async()=>fail(Error('Provider unavailable')));
  expect(within(context).queryByRole('status')).toBeNull();
  expect(screen.getByText('いちじるしい')).toBeTruthy();
  expect(screen.getByRole('button',{name:'Retry AI details'})).toBeTruthy();
});
