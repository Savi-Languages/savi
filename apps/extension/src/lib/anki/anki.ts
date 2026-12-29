import { AudioClip } from '@/lib/audio-clip';
import { AnkiExportMode, CardModel, MediaFragment } from '@/lib';
import { AnkiSettings } from '@/lib/settings';
import { extractText, sourceString } from '@/lib/util';
import { Anki } from './client';
export { Anki } from './client';

export { escapeAnkiQuery, escapeAnkiDeckQuery } from './export/query';
export { inheritHtmlMarkup, type ExportParams } from './export/media';
export { type CreateModelParams, DuplicateNoteError, type CardInfo, type NoteInfo } from './export/model';

export async function exportCard(
    card: CardModel,
    ankiSettings: AnkiSettings,
    exportMode: AnkiExportMode = 'default'
): Promise<string> {
    const anki = new Anki(ankiSettings);
    const source = sourceString(card.subtitleFileName, card.mediaTimestamp);
    let audioClip =
        card.audio === undefined
            ? undefined
            : AudioClip.fromBase64(
                  source,
                  card.subtitle.start,
                  card.subtitle.end,
                  card.audio.playbackRate ?? 1,
                  card.audio.base64,
                  card.audio.extension,
                  card.audio.error
              );

    return await anki.export({
        text: card.text ?? extractText(card.subtitle, card.surroundingSubtitles),
        track1: extractText(card.subtitle, card.surroundingSubtitles, 0),
        track2: extractText(card.subtitle, card.surroundingSubtitles, 1),
        track3: extractText(card.subtitle, card.surroundingSubtitles, 2),
        definition: card.definition,
        audioClip,
        image:
            card.image === undefined
                ? undefined
                : MediaFragment.fromBase64(
                      source,
                      card.subtitle.start,
                      card.image.base64,
                      card.image.extension,
                      card.image.error
                  ),
        word: card.word,
        source: source,
        url: card.url,
        customFieldValues: card.customFieldValues ?? {},
        tags: ankiSettings.tags,
        mode: exportMode,
    });
}
