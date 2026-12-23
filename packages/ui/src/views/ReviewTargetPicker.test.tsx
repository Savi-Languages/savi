// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({fetch:vi.fn(),save:vi.fn()}));
vi.mock('../lib/instances',()=>({daemonApi:{baseUrl:'http://daemon',token:'test',fetchRaw:mocks.fetch}}));
vi.mock('../lib/watchReview',()=>({watchReviewRequest:mocks.save}));
import ReviewTargetPicker from './ReviewTargetPicker';
const item:any={id:'parent',lang:'ja',focus:'ありもしない',lineText:'検察官は ありもしない制約を 義務付けられる'};
afterEach(()=>{cleanup();vi.resetAllMocks();});
it('saves a target under one encoded review ID', async () => {
  mocks.fetch.mockResolvedValue({
    ok: true, json: async () => ({ tokens: [{ text: '鳥', lemma: '鳥' }] }),
  });
  mocks.save.mockResolvedValue({ items: [{ id: 'child' }] });
  const source = {
    ...item, id: 'track:青/鳥?x#%', lineText: '青い鳥', textTiming: 'untimed',
  };
  const added = vi.fn();
  render(<ReviewTargetPicker item={source} onAdded={added}/>);
  const button = (name: string) => screen.getByRole('button', { name });
  fireEvent.click(button('Other words I don’t know'));
  expect(screen.queryByText(/audio/i)).toBeNull();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '雨' } });
  fireEvent.click(button('Select expression'));
  expect(screen.getByRole('alert').textContent).toContain('from this line');
  fireEvent.click(await screen.findByRole('checkbox', { name: '鳥' }));
  fireEvent.click(button('Add 1 to this session'));
  await screen.findByRole('status');
  expect(mocks.save).toHaveBeenCalledWith(
    '/track%3A%E9%9D%92%2F%E9%B3%A5%3Fx%23%25/targets',
    'POST',
    { targets: [{ quote: '鳥', focus: '鳥' }] },
  );
  expect(added).toHaveBeenCalledWith([{ id: 'child' }]);
});

it('selects multiple unknown words and saves independent targets in the same episode',async()=>{
 mocks.fetch.mockResolvedValue({ok:true,json:async()=>({tokens:[{text:'検察官',lemma:'検察官'},{text:'制約',lemma:'制約'},{text:'義務付けられる',lemma:'義務付ける'}]})});
 mocks.save.mockResolvedValue({items:[{id:'a'},{id:'b'}]});const added=vi.fn();
 render(<ReviewTargetPicker item={item} onAdded={added}/>);
 expect(screen.getByRole('button',{name:'Other words I don’t know'}).getAttribute('aria-expanded')).toBe('false');
 expect(screen.getByText('Expand')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Other words I don’t know'}));
 expect(screen.getByText('Collapse')).toBeTruthy();
 fireEvent.click(await screen.findByRole('checkbox',{name:'検察官'}));
 fireEvent.click(screen.getByRole('checkbox',{name:'義務付けられる'}));
 fireEvent.click(screen.getByRole('button',{name:'Add 2 to this session'}));
 await screen.findByRole('status');
 expect(mocks.save).toHaveBeenCalledWith('/parent/targets','POST',{targets:[{quote:'検察官',focus:'検察官'},{quote:'義務付けられる',focus:'義務付ける'}]});
 expect(added).toHaveBeenCalledWith([{id:'a'},{id:'b'}]);
});
it('accepts a whole expression even when tokenization fails, and preserves selection on save failure',async()=>{
 mocks.fetch.mockRejectedValue(Error('offline'));mocks.save.mockRejectedValue(Error('retry'));
 render(<ReviewTargetPicker item={item} onAdded={()=>{}}/>);
 fireEvent.click(screen.getByRole('button',{name:'Other words I don’t know'}));
 fireEvent.change(screen.getByRole('textbox',{name:'Another word or expression'}),{target:{value:'ありもしない制約'}});
 fireEvent.click(screen.getByRole('button',{name:'Select expression'}));
 fireEvent.click(screen.getByRole('button',{name:'Add 1 to this session'}));
 await screen.findByRole('alert');
 expect(screen.getByRole('checkbox',{name:'ありもしない制約'}).getAttribute('aria-checked')).toBe('true');
});
