import { SaviWordPanel } from './word-panel';

const panel = new SaviWordPanel();

function open(text: string, reading?: string, readings: string[] = [], term = text) {
    panel.show({
        term,
        token: { text, reading, lemma: term },
        entries: [{ kanji: [term], readings, senses: [] }],
        kanji: [],
        onMine: () => {},
    });
    panel.setContext(null, null, 'disabled');
    panel.setExplanation(null, 'disabled');
    return document.querySelector('.savi-word-panel')!.textContent;
}

afterEach(() => panel.destroy());

it('explains the change from くれ to ぐれ without a generated answer', () => {
    const text = open('夕暮れ', 'ユウグレ');
    expect(text).toContain('ゆうぐれ');
    expect(text).toContain('ぐれ');
    expect(text).toContain('くれ');
});

it('keeps the small っ explanation for equivalent local readings', () => {
    expect(open('切符', undefined, ['キップ', ' きっぷ '])).toContain('silent beat');
});

it('keeps 明日 together with separate meanings only for the selected あした', () => {
    const choices = ['あす', 'あした'];
    const first = open('明日', 'あした', choices);
    expect(first).toContain('whole word');
    expect(first).toContain('明 (bright)');
    expect(first).toContain('日 (day)');
    const second = open('明日', 'アス', choices);
    expect(second).toContain('あす');
    expect(second).not.toContain('あした');
    expect(second).not.toContain('whole word');
});

it('does not guess an ambiguous or missing reading', () => {
    expect(open('明日', undefined, ['あす', 'あした'])).not.toMatch(/あす|あした|whole word/);
    expect(open('切符')).not.toContain('silent beat');
    expect(open('夕暮れ', 'ゆうくれ')).not.toContain('ぐれ');
});

it('does not explain the lemma as if spoken in this line', () => {
    const text = open('暮れ', 'くれ', ['ゆうぐれ'], '夕暮れ');
    expect(text).toContain('In this line · 暮れ（くれ）');
    expect(text).not.toContain('rendaku');
});
