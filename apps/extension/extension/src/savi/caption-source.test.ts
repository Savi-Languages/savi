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
