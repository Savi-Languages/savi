import { alignTranslations, captionLabel, rememberedCaption, withTranslations, youtubeOrigin } from './caption-source';
import { selectNativeTrack, selectTrackForLanguage } from './track-select';

const creator = {
    id: 'editor',
    url: 'https://example.test/c?lang=ja',
    language: 'ja',
    label: 'Japanese',
    extension: 'ytsrv3',
    captionSource: 'creator' as const,
};
const auto = { ...creator, id: 'auto', url: creator.url + '&kind=asr', captionSource: 'automatic' as const };
const tracks = withTranslations([auto, creator], ['pt-BR', 'ja', 'pt-BR'], (t) => t.url as string);

test('separates creator and automatic captions with identical labels', () => {
    expect(youtubeOrigin({}, new URL(auto.url))).toBe('automatic');
    expect(youtubeOrigin({ vssId: 'a.ja' }, new URL(creator.url))).toBe('automatic');
    expect(youtubeOrigin({ vssId: '.ja' }, new URL(creator.url))).toBe('creator');
    expect(youtubeOrigin({}, new URL(creator.url))).toBe('unknown');
    expect(youtubeOrigin({ kind: 'other' }, new URL(creator.url))).toBe('unknown');
    expect(captionLabel(auto)).toContain('Auto-generated');
    expect(captionLabel(creator)).toContain('Creator-provided');
    expect(rememberedCaption(auto)).not.toBe(rememberedCaption(creator));
    expect(selectTrackForLanguage(tracks, 'ja')).toBe(creator);
});
test('does not label an automatic URL as creator-provided when player metadata is partial', () => {
    expect(youtubeOrigin({ kind: '', vssId: '.ja' }, new URL(auto.url))).toBe('automatic');
    expect(youtubeOrigin({ kind: 'standard' }, new URL(auto.url))).toBe('automatic');
    expect(youtubeOrigin({ kind: 'standard' }, new URL(creator.url))).toBe('creator');
    expect(youtubeOrigin({ kind: 'other', vssId: '.ja' }, new URL(creator.url))).toBe('unknown');
});

test('offers one translation per language tag and ignores blank targets', () => {
    const result = withTranslations([creator], [' pt-BR ', 'pt-br', ' JA ', ' '], (t) => t.url as string);
    expect(result.map((t) => t.language)).toEqual(['ja', 'pt-BR_from_ja']);
    expect(new URL(result[1].url as string).searchParams.get('tlang')).toBe('pt-BR');
    expect(result[1].translationOf).toBe(creator.id);
});

test('prefers the requested region among translations of the selected source', () => {
    const options = withTranslations([auto, creator], ['pt-PT', 'pt-BR'], (t) => t.url as string);
    expect(selectNativeTrack(options, 'pt-br', 'ja', creator)).toBe(options[5]);
    expect(selectNativeTrack(options, 'pt', 'ja', creator)).toBe(options[4]);
    const native = { ...creator, language: 'pt', id: 'portuguese' };
    expect(selectNativeTrack([...options, native], 'pt-BR', 'ja', creator)).toBe(native);
    expect(selectNativeTrack(options, 'ja-JP', 'ja', creator)).toBeUndefined();
});

test('keeps a switched translation when only the tag capitalization differs', () => {
    const mixed = tracks.map((t) => (t === tracks[3] ? { ...t, translatedLanguage: 'pt-br' } : t));
    expect(alignTranslations(mixed, [creator.id, tracks[1].id])).toEqual([creator.id, tracks[3].id]);
});

test('a changed regional target takes precedence over an old source preference', () => {
    const previous = { ...creator, language: 'pt-PT' };
    const current = { ...auto, language: 'pt-BR' };
    expect(selectTrackForLanguage([previous, current], 'pt-BR', rememberedCaption(previous))).toBe(current);
    expect(selectTrackForLanguage([previous, current], 'pt', rememberedCaption(previous))).toBe(previous);
    expect(selectTrackForLanguage([previous, current], 'pt-BR')).toBe(current);
});

test('translation follows the precise selected track and clears when unavailable', () => {
    expect(tracks).toHaveLength(4);
    expect(captionLabel(tracks[1])).toContain('YouTube auto-translation of Japanese [ja]');
    expect(selectTrackForLanguage(tracks, 'pt')).toBeUndefined();
    expect(selectNativeTrack(tracks, 'pt-BR', 'ja', creator)).toBe(tracks[3]);
    expect(alignTranslations(tracks, [creator.id, tracks[1].id])).toEqual([creator.id, tracks[3].id]);
    expect(alignTranslations(tracks.slice(0, 3), [creator.id, tracks[1].id])).toEqual([creator.id, '-']);
    expect(alignTranslations(tracks, ['-', tracks[1].id])).toEqual(['-', '-']);
    expect(alignTranslations([], ['a', 'b'])).toEqual(['-', '-']);
    expect(withTranslations([{ ...creator, canTranslate: false }], ['en'], (t) => t.id)).toHaveLength(1);
});
