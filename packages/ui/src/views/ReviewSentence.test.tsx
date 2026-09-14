// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, cleanup, act } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
const fetchRaw=vi.hoisted(()=>vi.fn());
vi.mock('../lib/instances',()=>({daemonApi:{hasBaseUrl:true,baseUrl:'http://daemon',token:'test',fetchRaw}}));
import ReviewSentence from './ReviewSentence';
afterEach(()=>{cleanup();vi.resetAllMocks();});
const tokens=[{text:'手中',lemma:'手中',reading:'しゅちゅう'},{text:'に'},{text:' '},{text:'ある',lemma:'ある'},{text:'？'}];
const entry=(meaning:string)=>({entries:[{readings:['しゅちゅう'],senses:[{pos:[],glosses:[meaning]}]}]});
const response=(value:unknown)=>({ok:true,json:async()=>value});
it('preserves sentence spaces and provides hover, keyboard and tap lookup without grading',async()=>{
 fetchRaw.mockImplementation(async(url:string)=>response(url.endsWith('tokenize')?{tokens}:entry('in one’s hands')));
 render(<ReviewSentence text="手中に ある？" lang="ja"/>);
 const word=await screen.findByRole('button',{name:'Look up 手中'});
 expect(word.closest('p')?.textContent).toBe('手中に ある？');
 fireEvent.mouseEnter(word);expect(await screen.findByText('in one’s hands')).toBeTruthy();
 expect(fetchRaw.mock.calls[1][0]).toContain('/dict/ja/');
 fireEvent.keyDown(word,{key:'Escape'});expect(screen.queryByLabelText('Word definition')).toBeNull();
 fireEvent.focus(word);expect(await screen.findByText('in one’s hands')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Close word definition'}));
 fireEvent.click(word);expect(await screen.findByText('in one’s hands')).toBeTruthy();
 expect(fetchRaw).toHaveBeenCalledTimes(2);
});
const tokens = [
  { text: "手中", lemma: "手中", reading: "しゅちゅう" },
  { text: "に" },
  { text: " " },
  { text: "ある", lemma: "ある" },
  { text: "？" },
];
const entry = (meaning: string) => ({
  entries: [
    { readings: ["しゅちゅう"], senses: [{ pos: [], glosses: [meaning] }] },
  ],
});
const response = (value: unknown) => ({ ok: true, json: async () => value });
it(
  "preserves sentence spaces and provides hover, keyboard and tap lookup " +
    "without grading",
  async () => {
    fetchRaw.mockImplementation(async (url: string) =>
      response(url.endsWith("tokenize") ? { tokens } : entry("in one’s hands")),
    );
    render(<ReviewSentence text="手中に ある？" lang="ja" />);
    const word = await screen.findByRole("button", { name: "Look up 手中" });
    expect(word.closest("p")?.textContent).toBe("手中に ある？");
    fireEvent.mouseEnter(word);
    expect(await screen.findByText("in one’s hands")).toBeTruthy();
    expect(fetchRaw.mock.calls[1][0]).toContain("/dict/ja/");
    fireEvent.keyDown(word, { key: "Escape" });
    expect(screen.queryByLabelText("Word definition")).toBeNull();
    fireEvent.focus(word);
    expect(await screen.findByText("in one’s hands")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Close word definition" }),
    );
    fireEvent.click(word);
    expect(await screen.findByText("in one’s hands")).toBeTruthy();
    expect(fetchRaw).toHaveBeenCalledTimes(2);
  },
);
it("ignores a slow definition after moving to another word", async () => {
  let resolve!: (r: unknown) => void;
  fetchRaw.mockImplementation(async (url: string) =>
    url.endsWith("tokenize")
      ? response({ tokens })
      : url.endsWith(encodeURIComponent("手中"))
        ? new Promise((r) => {
            resolve = r;
          })
        : response(entry("to exist")),
  );
  render(<ReviewSentence text="手中に ある？" lang="ja" />);
  fireEvent.mouseEnter(
    await screen.findByRole("button", { name: "Look up 手中" }),
  );
  fireEvent.mouseEnter(screen.getByRole("button", { name: "Look up ある" }));
  expect(await screen.findByText("to exist")).toBeTruthy();
  await act(async () => resolve(response(entry("stale meaning"))));
  expect(screen.queryByText("stale meaning")).toBeNull();
});
it(
  "keeps the original sentence when " + "tokenization fails and retries",
  async () => {
    fetchRaw
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce(response({ tokens }));
    render(<ReviewSentence text="手中に ある？" lang="ja" />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Word lookup unavailable/ }),
    );
    expect(
      await screen.findByRole("button", { name: "Look up 手中" }),
    ).toBeTruthy();
  },
);
it("reports lookup failures and lets the same word retry", async () => {
  fetchRaw
    .mockResolvedValueOnce(response({ tokens }))
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce(response(entry("recovered")));
  render(<ReviewSentence text="手中に ある？" lang="ja" />);
  const word = await screen.findByRole("button", { name: "Look up 手中" });
  fireEvent.click(word);
  await screen.findByText(/Definition could not load/);
  fireEvent.click(word);
  await waitFor(() => expect(screen.getByText("recovered")).toBeTruthy());
});

it(
  "shows kanji meanings, readings and components with RTK stories only, " +
    "including cached lookups",
  async () => {
    const result = {
      ...entry("superior"),
      kanji: [
        {
          kanji: "優",
          keyword: "tenderness",
          on: ["ユウ"],
          kun: ["すぐ.れる"],
          components: ["person", "melancholy"],
          story: "Private Mine story",
          communityStory: "RTK memory aid",
        },
        {
          kanji: "秀",
          keyword: "excel",
          on: ["シュウ"],
          kun: ["ひい.でる"],
          components: [],
        },
      ],
    };
    fetchRaw.mockImplementation(async (url: string) =>
      response(
        url.endsWith("tokenize") ? { tokens: [{ text: "優秀" }] } : result,
      ),
    );
    render(<ReviewSentence text="優秀" lang="ja" />);
    const word = await screen.findByRole("button", { name: "Look up 優秀" });
    fireEvent.click(word);
    expect(
      await screen.findByRole("heading", { name: "Kanji breakdown" }),
    ).toBeTruthy();
    expect(screen.getByText("tenderness")).toBeTruthy();
    expect(screen.getByText("excel")).toBeTruthy();
    expect(screen.getByText(/person · melancholy/)).toBeTruthy();
    expect(screen.getByText(/すぐ.れる/)).toBeTruthy();
    expect(screen.getByText("RTK memory aid")).toBeTruthy();
    expect(screen.queryByText("Private Mine story")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Close word definition" }),
    );
    fireEvent.click(word);
    expect(await screen.findByText("tenderness")).toBeTruthy();
    expect(fetchRaw).toHaveBeenCalledTimes(2);
  },
);
