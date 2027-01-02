import type { ComponentProps, HTMLAttributes, ReactNode, Ref } from "react";
import Icon from "./Icon";
import BookCover from "./BookCover";
import ChoiceGroup from "../coast/ChoiceGroup";
import { Glyph } from "../coast/studio/Glyph";
import "../coast/book.css";
import "../reading.css";

const modes = [
  { value: "read", label: "Read" },
  { value: "listen", label: "Listen" },
] as const;

/** Both routes own their media session. This is their one full-screen view. */
export function ReadListenPage({
  listen,
  setListen,
  backLabel,
  onBack,
  settingsLabel,
  onSettings,
  settingsOpen,
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  listen: boolean;
  setListen(value: boolean): void;
  backLabel: string;
  onBack(): void;
  settingsLabel: string;
  onSettings(): void;
  settingsOpen?: boolean;
}) {
  return (
    <div
      {...props}
      className={["reading-reader", className].filter(Boolean).join(" ")}
      data-mode={listen ? "listen" : "read"}
    >
      <header className="reading-reader-head book-head">
        <button type="button" aria-label={backLabel} onClick={onBack}>
          <Glyph name="Down" />
        </button>
        <ChoiceGroup
          kind="filter"
          label="Reading and listening"
          options={modes}
          value={listen ? "listen" : "read"}
          onChange={(value) => setListen(value === "listen")}
        />
        <button
          type="button"
          aria-label={settingsLabel}
          aria-expanded={settingsOpen}
          onClick={onSettings}
        >
          <Glyph name="Options" />
        </button>
      </header>
      {children}
    </div>
  );
}

type TitleProps = {
  title: string;
  lang?: string;
  subtitle?: ReactNode;
};

function Title({ title, lang, subtitle }: TitleProps) {
  return (
    <>
      <h1 lang={lang}>{title}</h1>
      {subtitle && <p>{subtitle}</p>}
    </>
  );
}

export function ReaderHeading({
  cover,
  children,
  ...title
}: TitleProps & {
  cover: ComponentProps<typeof BookCover>;
  children?: ReactNode;
}) {
  return (
    <div className="book-title">
      <span className="reader-cover" aria-hidden="true">
        <BookCover {...cover} jacket />
      </span>
      <div>
        <Title {...title} />
      </div>
      {children}
    </div>
  );
}

export function ReaderPaper({
  listen,
  timed,
  children,
  label,
  className,
  scrollRef,
  ...events
}: HTMLAttributes<HTMLDivElement> & {
  listen: boolean;
  timed: boolean;
  label: string;
  scrollRef: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={scrollRef}
      className={["reading-scroll", className].filter(Boolean).join(" ")}
      inert={listen || undefined}
      tabIndex={0}
      role="region"
      aria-label="Passages"
      {...events}
    >
      <article
        className="reading-paper"
        data-timed={timed || undefined}
        aria-label={label}
      >
        {children}
      </article>
    </div>
  );
}

export function Passage({
  active,
  playing,
  playLabel,
  onPlayCue,
  rowRef,
  children,
  className,
  ...props
}: HTMLAttributes<HTMLElement> & {
  active: boolean;
  playing: boolean;
  playLabel: string;
  onPlayCue?: () => void;
  rowRef?: Ref<HTMLElement>;
}) {
  return (
    <section
      ref={rowRef}
      aria-current={active || undefined}
      data-playing={(active && playing) || undefined}
      className={["reading-passage", active && "is-active", className]
        .filter(Boolean)
        .join(" ")}
      {...props}
    >
      {onPlayCue && (
        <button
          type="button"
          className="reading-cue"
          aria-label={playLabel}
          title={playLabel}
          onClick={onPlayCue}
        >
          <Icon name={active && playing ? "waveform" : "play"} size={17} />
        </button>
      )}
      {children}
    </section>
  );
}

export type PlaybackAction = {
  playing: boolean;
  onToggle(): void;
  buttonRef?: Ref<HTMLButtonElement>;
  label?: string;
  disabled?: boolean;
};

function Play({
  playing,
  onToggle,
  buttonRef,
  label,
  disabled,
  large,
}: PlaybackAction & { large?: boolean }) {
  return (
    <button
      type="button"
      ref={buttonRef}
      className={large ? "record-play" : "reading-play play-btn"}
      aria-label={label ?? (playing ? "Pause" : "Play")}
      title={label}
      disabled={disabled}
      onClick={onToggle}
    >
      {large && !playing ? (
        <Glyph name="Play" />
      ) : (
        <Icon name={playing ? "pause" : "play"} size={large ? 32 : 20} />
      )}
    </button>
  );
}

export function ListeningLine({
  children,
  onStudy,
}: {
  children: ReactNode;
  onStudy(): void;
}) {
  return (
    <div className="coast-listen-copy">
      {children}
      <button type="button" className="listen-study" onClick={onStudy}>
        <Icon name="book" size={17} />
        Study sentence
      </button>
    </div>
  );
}

export function Listening({
  cover,
  action,
  children,
  ...title
}: TitleProps & {
  cover: ComponentProps<typeof BookCover>;
  action?: PlaybackAction;
  children?: ReactNode;
}) {
  return (
    <div className="book-listen">
      <div className="book-record" data-coast-studio="">
        <div data-active={!!action?.playing}>
          <BookCover {...cover} jacket />
        </div>
        {action && <Play {...action} large />}
      </div>
      <div className="record-caption">
        <Title {...title} />
      </div>
      {children}
    </div>
  );
}

type Range = Pick<
  ComponentProps<"input">,
  | "aria-label"
  | "aria-valuetext"
  | "onPointerDown"
  | "onChange"
  | "step"
  | "disabled"
>;

/** Preview and commit remain with the appropriate seek controller. */
export function ReaderTransport({
  action,
  position,
  duration,
  currentLabel,
  durationLabel,
  range,
  children,
}: {
  action?: PlaybackAction;
  position: number;
  duration: number;
  currentLabel: string;
  durationLabel: ReactNode;
  range: Range;
  children: ReactNode;
}) {
  const max = Math.max(1, Math.round(duration));
  const value = Math.max(0, Math.min(max, Math.round(position)));
  return (
    <div className="reader-transport buttons-row">
      {action && <Play {...action} />}
      <div
        className="reader-timeline"
        style={{ "--played": (100 * value) / max + "%" }}
      >
        <span>{currentLabel}</span>
        <input type="range" min={0} max={max} value={value} {...range} />
        <span>{durationLabel}</span>
      </div>
      {children}
    </div>
  );
}

export function PassageSteps({
  unit,
  previous,
  next,
}: {
  unit: "line" | "passage";
  previous?: () => void;
  next?: () => void;
}) {
  return (
    <>
      <button
        type="button"
        aria-label={`Previous ${unit}`}
        disabled={!previous}
        onClick={previous}
      >
        <Glyph name="SkipPrevious" />
      </button>
      <button
        type="button"
        aria-label={`Next ${unit}`}
        disabled={!next}
        onClick={next}
      >
        <Glyph name="SkipNext" />
      </button>
    </>
  );
}
