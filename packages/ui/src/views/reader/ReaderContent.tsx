import { useMemo } from "react";
import { Glyph } from "../../coast/studio/Glyph";
import type { ReadingDocument, ReadingRecord } from "../../lib/reading";
import type { ReadingPreferences } from "../../lib/readingPreferences";
import type { ReadingToken } from "../../lib/readingStudy";
import type { SubtitleTranslationLoader } from "../../lib/subtitleTranslation";
import type { ReadingRepository } from "../../lib/readingRepository";
import { languageLabel } from "../languageLabel";
import {
  Listening,
  ReaderHeading,
  ReaderPaper,
  type PlaybackAction,
} from "../ReadListenPage";
import ReadingEpisodeNext from "../ReadingEpisodeNext";
import { ReadingPassage } from "./ReadingPassage";
import type { ChangeProgress } from "./readerActions";
import type { ReaderViewport } from "./useReaderViewport";

export function ReaderContent({
  doc,
  record,
  repository,
  listen,
  hasAudio,
  resolvingAudio,
  playAction,
  currentPassage,
  playing,
  speaking,
  waiting,
  timeMs,
  viewport,
  evidenceByIndex,
  prefs,
  translationLoader,
  openDictionary,
  changeProgress,
  flush,
  episodeEnded,
  playNext,
}: {
  doc: ReadingDocument;
  record: ReadingRecord;
  repository: ReadingRepository;
  listen: boolean;
  hasAudio: boolean;
  resolvingAudio: boolean;
  playAction: PlaybackAction;
  currentPassage: number;
  playing: boolean;
  speaking: boolean;
  waiting: boolean;
  timeMs: number;
  viewport: ReaderViewport;
  evidenceByIndex: Map<number, ReadingToken[]>;
  prefs: ReadingPreferences;
  translationLoader?: SubtitleTranslationLoader;
  openDictionary: (index: number, token?: ReadingToken) => void;
  changeProgress: ChangeProgress;
  flush: () => Promise<unknown>;
  episodeEnded: boolean;
  playNext: boolean;
}) {
  const {
    location,
    range,
    scroll,
    setFollow,
    jump,
    loadEarlier,
    loadMore,
    loadLater,
    seekWord,
  } = viewport;
  const hasTimedText = useMemo(
    () => doc.sentences.some((sentence) => sentence.startMs !== undefined),
    [doc],
  );
  const chaptersByIndex = useMemo(
    () => new Map(doc.chapters?.map((c) => [c.sentence, c.title])),
    [doc.chapters],
  );
  const rendered = doc.sentences.slice(range.start, range.end);
  const passageProps = {
    lang: doc.lang,
    furigana: prefs.furigana,
    wordColor: prefs.wordColor,
    translationLoader,
    onOpen: openDictionary,
    onSeek: hasAudio ? seekWord : undefined,
  };
  return (
    <>
      {listen && (
        <Listening
          cover={{ source: doc.source, title: doc.title }}
          title={doc.title}
          lang={doc.lang}
          subtitle={doc.author}
          action={hasAudio ? playAction : undefined}
        >
          {currentPassage >= 0 && (
            <ReadingPassage
              listenSize={prefs.listenSize}
              index={currentPassage}
              sentence={doc.sentences[currentPassage]}
              evidence={evidenceByIndex.get(currentPassage)}
              active
              playing={playing}
              timeMs={speaking || waiting ? timeMs : -1}
              {...passageProps}
              bookmarked={record.progress.bookmarks.includes(currentPassage)}
            />
          )}
        </Listening>
      )}
      <ReaderPaper
        listen={listen}
        timed={hasTimedText && (hasAudio || resolvingAudio)}
        label="Book text"
        scrollRef={scroll}
        onKeyDown={(event) => {
          if (
            event.target !== event.currentTarget ||
            (event.key !== "Home" && event.key !== "End") ||
            event.altKey ||
            event.metaKey ||
            event.shiftKey
          )
            return;
          event.preventDefault();
          setFollow(false);
          const index = event.key === "Home" ? 0 : doc.sentences.length - 1;
          jump(index);
        }}
      >
        {range.start === 0 && (
          <ReaderHeading
            cover={{ source: doc.source, title: doc.title }}
            title={doc.title}
            lang={doc.lang}
            subtitle={[doc.author, languageLabel(doc.lang)]
              .filter(Boolean)
              .join(" · ")}
          >
            <button
              aria-label={
                record.progress.bookmarks.includes(location)
                  ? "Remove saved passage"
                  : "Save current passage"
              }
              aria-pressed={record.progress.bookmarks.includes(location)}
              onClick={() =>
                changeProgress(
                  {
                    bookmarks: record.progress.bookmarks.includes(location)
                      ? record.progress.bookmarks.filter((i) => i !== location)
                      : [...record.progress.bookmarks, location],
                  },
                  true,
                )
              }
            >
              <Glyph name="Bookmark" />
            </button>
          </ReaderHeading>
        )}
        {range.start > 0 && (
          <button className="reading-load-more" onClick={loadEarlier}>
            Read earlier passages
          </button>
        )}
        {rendered.map((sentence, localIndex) => {
          const index = range.start + localIndex;
          return (
            <ReadingPassage
              key={index}
              index={index}
              sentence={sentence}
              chapter={chaptersByIndex.get(index)}
              evidence={evidenceByIndex.get(index)}
              active={currentPassage === index}
              playing={currentPassage === index && speaking}
              timeMs={
                currentPassage === index && (speaking || waiting) ? timeMs : -1
              }
              {...passageProps}
              bookmarked={record.progress.bookmarks.includes(index)}
            />
          );
        })}
        {range.end < doc.sentences.length && (
          <button
            ref={loadMore}
            className="reading-load-more"
            onClick={loadLater}
          >
            Read more passages
          </button>
        )}
        {range.end >= doc.sentences.length && (
          <button
            className="reading-finish"
            onClick={() =>
              changeProgress(
                {
                  finished: !record.progress.finished,
                  sentence: doc.sentences.length - 1,
                },
                true,
              )
            }
          >
            {record.progress.finished
              ? "Finished · Mark as reading"
              : doc.source
                ? "Finish episode"
                : "Mark book as finished"}
          </button>
        )}
        {doc.source && (record.progress.finished || episodeEnded) && (
          <ReadingEpisodeNext
            document={doc}
            repository={repository}
            beforeOpen={flush}
            autoplay={episodeEnded && playNext}
          />
        )}
      </ReaderPaper>
    </>
  );
}
