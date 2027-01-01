import { useStudyAccountRevision } from "../lib/studyAccountRevision";
import { useAppLang } from "../lib/appLang";
import {
  ImmersionPreferences,
  PracticeEpisodeRow,
  PracticeRecording,
  RetryNotice,
} from "./immersion/PracticeControls";
import { useImmersionStudio } from "./immersion/useImmersionStudio";
import SavedPracticeLines from "./immersion/SavedPracticeLines";
import TwoTurnPractice from "./immersion/TwoTurnPractice";
import {
  PracticeGuidance,
  SearchPracticePrompt,
  SpeakPracticePrompt,
} from "./immersion/PracticeGuidance";
import { TitleAndDescription } from "./TitleAndDescription";
import LoadingLabel from "./LoadingLabel";
import PracticeHome from "./PracticeHome";
import "../coast/practice.css";
import Icon from "./Icon";
import { toSaviError } from "../lib/saviError";

export default function ImmersionStudio({ onBack }: { onBack: () => void }) {
  const owner = useStudyAccountRevision();
  const lang = useAppLang();
  return <Practice key={JSON.stringify([owner, lang])} onBack={onBack} />;
}
function Practice({ onBack }: { onBack: () => void }) {
  const {
    lang,
    busy,
    error,
    notice,
    navigation,
    library,
    playback,
    captions,
    moments,
    coach,
  } = useImmersionStudio();
  const { tab, preferences, configure, switchTab, mode, changeMode } =
    navigation;
  const {
    episodes,
    episode,
    episodeId,
    setEpisodeId,
    related,
    loading,
    libraryFault,
    libraryWarning,
    retryLibrary,
  } = library;
  const {
    playing,
    setPlaying,
    canPlay,
    play,
    player,
    audio,
    audioFault,
    setAudioFault,
    retryAudio,
    rangeEnd,
    seekTo,
    continueQueue,
    setContinueQueue,
    autoplayId,
    setAutoplayId,
    setNotice,
  } = playback;
  const {
    sidecar,
    lines,
    line,
    index,
    scene,
    captionFault,
    retryCaptions,
    selectLine,
    revealed,
    setRevealed,
  } = captions;
  const { history, saving, moment, savedMoment, saveMoment } = moments;
  const {
    ask,
    replaceDraft,
    confirmReplacement,
    practicePrompt,
    response,
    setResponse,
    intention,
    setIntention,
    scopeCount,
    answer,
    searched,
    model,
  } = coach;
  const conversation = tab === "conversation" || tab === "rehearse";
  const titles: Record<string, string> = {
    home: "Practice",
    listen: "Listen to a moment",
    discover: "Connected viewing",
    search: "How did they say it?",
    speak: "Try a reply",
    conversation: "Two-turn practice",
    rehearse: "Two-turn practice",
  };
  const autoplay = (
    <label className="subtitle-pref practice-autoplay">
      {preferences ? (
        <TitleAndDescription
          title="Play the next episode"
          description="Continue with the next available recording in this show."
        />
      ) : (
        <span>Autoplay next episode</span>
      )}
      <input
        type="checkbox"
        role="switch"
        checked={continueQueue}
        onChange={(e) => setContinueQueue(e.target.checked)}
      />
    </label>
  );
  const choose = (id: string) => {
    setAutoplayId("");
    setEpisodeId(id);
    switchTab("listen");
  };
  const recording = (
    <PracticeRecording
      episodeId={episodeId}
      busy={busy}
      choose={(id) => {
        setAutoplayId("");
        setEpisodeId(id);
      }}
      episodes={episodes}
    />
  );
  return (
    <div className="coast-practice" key={tab}>
      <button
        className="practice-back"
        aria-label={tab === "home" ? "Back" : "Back to Practice"}
        onClick={() => (tab === "home" ? onBack() : switchTab("home"))}
      >
        <Icon name="back" size={18} />
      </button>
      <header>
        <h1>{titles[tab]}</h1>
        {(tab === "home" || tab === "listen") && (
          <button
            aria-label="Immersion preferences"
            onClick={() => configure(true)}
          >
            <Icon name="sliders" size={20} />
          </button>
        )}
      </header>
      {preferences && (
        <ImmersionPreferences
          close={() => configure(false)}
          mode={mode}
          busy={busy}
          changeMode={changeMode}
          autoplay={autoplay}
          error={error}
        />
      )}
      {error && !preferences && <p role="alert">{error}</p>}
      {libraryWarning && <p role="status">{libraryWarning}</p>}
      {notice && <p role="status">{notice}</p>}
      {tab === "home" && <PracticeHome episode={episode} change={switchTab} />}
      {conversation && (
        <TwoTurnPractice
          lang={lang}
          line={tab === "rehearse" ? line?.text : undefined}
        />
      )}
      {tab !== "home" && !conversation && (
        <>
          {" "}
          {loading ? (
            <p>
              <LoadingLabel>Loading your recordings…</LoadingLabel>
            </p>
          ) : libraryFault ? (
            <RetryNotice
              fault={libraryFault}
              label="Retry recordings"
              retry={() => retryLibrary((n) => n + 1)}
            />
          ) : episodes.length === 0 ? (
            <p>
              No recordings in this language yet. Record a subtitled scene, or
              enable Drive audio sync in Settings for recordings from another
              device.
            </p>
          ) : (
            <>
              {audio && !audioFault && (
                <audio
                  ref={player}
                  hidden
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  src={audio.url}
                  className="w-full"
                  onError={(e) => {
                    const cause = e.currentTarget.error;
                    setAudioFault(
                      toSaviError(cause?.message || "Media error", {
                        component: "ui.immersion",
                        code: "audio_unloadable",
                        facts: { mediaCode: cause?.code ?? 0 },
                      }),
                    );
                  }}
                  onEnded={() => {
                    if (tab !== "speak" && continueQueue && episode) {
                      const next = related.find(
                        (e) => episodes.indexOf(e) > episodes.indexOf(episode),
                      );
                      if (next) {
                        setAutoplayId(next.id);
                        setEpisodeId(next.id);
                      } else setNotice("End of this familiar-show queue.");
                    }
                  }}
                  onLoadedMetadata={() => {
                    if (autoplayId === episodeId && player.current) {
                      setAutoplayId("");
                      rangeEnd.current = null;
                      void player.current
                        .play()
                        .catch(() =>
                          setNotice(
                            "Next recording is ready. Press play to continue.",
                          ),
                        );
                    }
                    if (player.current && seekTo.current !== null) {
                      player.current.currentTime = seekTo.current;
                      seekTo.current = null;
                    }
                  }}
                  onTimeUpdate={() => {
                    if (
                      player.current &&
                      rangeEnd.current !== null &&
                      player.current.currentTime >= rangeEnd.current
                    ) {
                      player.current.pause();
                      rangeEnd.current = null;
                    }
                  }}
                />
              )}
              {audioFault && (
                <RetryNotice
                  fault={audioFault}
                  label="Retry audio"
                  retry={() => retryAudio((n) => n + 1)}
                />
              )}
              {captionFault && (
                <RetryNotice
                  fault={captionFault}
                  label="Retry subtitles"
                  retry={() => retryCaptions((n) => n + 1)}
                />
              )}
              {!sidecar &&
                !captionFault &&
                (tab === "listen" || tab === "speak") && (
                  <p role="status">
                    <LoadingLabel>Loading dialogue…</LoadingLabel>
                  </p>
                )}
              {sidecar && !lines.length && (
                <p>This recording has no subtitle lines.</p>
              )}

              {tab === "discover" && episode && (
                <>
                  <h2>{episode.show || "Your recordings"}</h2>
                  <button
                    className="practice-selection"
                    disabled={!canPlay}
                    onClick={() => {
                      navigation.setTab("listen");
                      setAutoplayId(episode.id);
                    }}
                  >
                    <i className="practice-art" />
                    <span>
                      {episode.title}
                      <small>Replay this episode</small>
                    </span>
                    <Icon name="refresh" size={18} />
                  </button>
                  {related.map((item) => (
                    <PracticeEpisodeRow
                      key={item.id}
                      episode={item}
                      onChoose={choose}
                    />
                  ))}
                  {!related.length && (
                    <p>No other recordings from this show were found.</p>
                  )}
                  {autoplay}
                  <h2>Try another show</h2>
                  {episodes
                    .filter((e) => e.id !== episode.id && !related.includes(e))
                    .map((item) => (
                      <PracticeEpisodeRow
                        key={item.id}
                        episode={item}
                        onChoose={choose}
                      />
                    ))}
                </>
              )}
              {tab === "listen" && (
                <>
                  <div className="practice-art" />
                  <div className="practice-episode">
                    <h2>{episode?.title}</h2>
                    {line && (
                      <small>
                        {index + 1} / {lines.length}
                      </small>
                    )}
                  </div>
                  {line && (
                    <>
                      <div className="practice-wave" aria-hidden="true">
                        {Array.from({ length: 72 }, (_, i) => (
                          <i
                            key={i}
                            data-active={i * lines.length < 72 * (index + 1)}
                            style={{
                              height: Math.round(
                                4 +
                                  36 *
                                    Math.abs(
                                      Math.sin(i / 7) * Math.cos(i / 17),
                                    ),
                              ),
                            }}
                          />
                        ))}
                      </div>
                      <div className="practice-transport">
                        <button
                          aria-label="Previous moment"
                          disabled={index === 0 || busy}
                          onClick={() => selectLine(index - 1)}
                        >
                          <Icon name="skip-back" size={22} />
                        </button>
                        <button
                          aria-label={playing ? "Pause" : "Hear the scene"}
                          disabled={!canPlay}
                          onClick={() =>
                            playing ? player.current?.pause() : void play()
                          }
                        >
                          <Icon name={playing ? "pause" : "play"} size={26} />
                        </button>
                        <button
                          aria-label="Next moment"
                          disabled={index >= lines.length - 1 || busy}
                          onClick={() => selectLine(index + 1)}
                        >
                          <Icon name="skip-forward" size={22} />
                        </button>
                      </div>
                    </>
                  )}
                  {recording}
                  {line && (
                    <>
                      <SavedPracticeLines
                        history={history}
                        lang={episode?.lang ?? lang}
                        episodeId={episodeId}
                        lines={lines}
                        index={index}
                        revealed={revealed}
                        select={selectLine}
                        busy={busy}
                      />
                      <button
                        className="practice-soft"
                        aria-expanded={revealed}
                        onClick={() => setRevealed(!revealed)}
                      >
                        <Icon name="captions" size={18} />
                        {revealed ? "Hide dialogue" : "Reveal dialogue"}
                      </button>
                      {revealed && (
                        <div lang={lang} className="practice-dialogue">
                          {scene.map((l) => (
                            <p
                              key={l.index}
                              aria-current={l.index === line.index}
                            >
                              {l.text}
                            </p>
                          ))}
                        </div>
                      )}
                      <button
                        className="practice-item"
                        disabled={busy}
                        onClick={() => switchTab("speak")}
                      >
                        <Icon name="speech" />
                        <span>Practice this line</span>
                      </button>
                      <button
                        className="practice-item"
                        disabled={history.checking || busy || moment?.saved}
                        onClick={() => void saveMoment()}
                      >
                        <Icon name="flag" />
                        <span>
                          {busy && saving === "moment" ? (
                            <LoadingLabel>Saving…</LoadingLabel>
                          ) : moment?.saved ? (
                            "Moment saved"
                          ) : (
                            "Save this moment"
                          )}
                        </span>
                      </button>
                      <button
                        className="practice-item"
                        disabled={history.checking || busy || moment?.listening}
                        onClick={() => void saveMoment(undefined, true)}
                      >
                        <Icon name="headphones" />
                        <span>
                          {busy && saving === "listening" ? (
                            <LoadingLabel>Saving…</LoadingLabel>
                          ) : moment?.listening ? (
                            "Saved for listening practice"
                          ) : (
                            "Save for listening practice"
                          )}
                          <small>
                            I understood it, but the sound was difficult.
                          </small>
                        </span>
                      </button>
                    </>
                  )}
                  <button
                    className="practice-item"
                    disabled={!canPlay}
                    onClick={() => void play(true)}
                  >
                    <Icon name="play" />
                    <span>Play episode from the beginning</span>
                  </button>
                </>
              )}
              {tab === "speak" && line && (
                <SpeakPracticePrompt
                  title={episode?.title}
                  episodeId={episodeId}
                  index={index}
                  line={line}
                  lang={lang}
                  busy={busy}
                  replaceDraft={replaceDraft}
                  confirmReplacement={confirmReplacement}
                  pause={() => player.current?.pause()}
                  original={canPlay ? { player, ...line } : null}
                  practicePrompt={practicePrompt}
                  response={response}
                  setResponse={setResponse}
                  ask={ask}
                  recording={recording}
                />
              )}
              {tab === "search" && (
                <SearchPracticePrompt
                  intention={intention}
                  setIntention={setIntention}
                  busy={busy}
                  ask={ask}
                  scopeCount={scopeCount}
                  answer={answer}
                />
              )}
              {tab === "speak" && line && (
                <button
                  className="practice-item"
                  disabled={busy || !!response.trim()}
                  onClick={() => switchTab("rehearse")}
                >
                  <Icon name="speech" />
                  <span>
                    Try two turns
                    <small>
                      {response.trim()
                        ? "Clear your written draft first."
                        : "Leave this take and use a word in conversation."}
                    </small>
                  </span>
                </button>
              )}
              {answer && (
                <PracticeGuidance
                  answer={answer}
                  tab={tab}
                  searched={searched}
                  lang={lang}
                  busy={busy}
                  checking={history.checking}
                  savedMoment={savedMoment}
                  saveMoment={saveMoment}
                  saving={saving}
                  model={model}
                />
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
