// @vitest-environment jsdom
import { useEffect, type ComponentProps } from "react";
import {
  act,
  render,
  cleanup,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  clearNowPlaying,
  getNowPlaying,
  setNowPlaying,
} from "./lib/nowPlaying";
import type { LibraryEpisode } from "./lib/driveLibrary";
const state = vi.hoisted(() => ({
  route: {} as any,
  library: { episodes: [] as LibraryEpisode[], loading: false },
  mounts: 0,
  unmounts: 0,
  pages: 0,
  realPlayer: false,
  ep: {
    id: "ep",
    source: "drive",
    lang: "ja",
    title: "Episode",
    show: "Show",
  } as LibraryEpisode,
}));
vi.mock("./lib/navigation", async (original) => ({
  ...(await original<any>()),
  useRoute: () => state.route,
  navigate: vi.fn(),
  resetRoute: vi.fn(),
}));
vi.mock("./lib/showLibrary", async (original) => ({
  ...(await original<typeof import("./lib/showLibrary")>()),
  ShowLibraryProvider: ({ children }: any) => children,
  useShowLibrary: () => state.library,
}));
vi.mock("./lib/instances", async () => {
  const { PlaybackPositions } = await import("./lib/playbackPosition");
  return {
    api: {
      token: "dev:player-test",
      baseUrl: "https://player.test.invalid",
      getSettings: async () => ({ settings: {} }),
      showPoster: async () => ({ posterUrl: null, backdropUrl: null }),
    },
    daemonApi: { hasBaseUrl: false },
    positions: new PlaybackPositions(null),
    queue: {
      currentOwner: () => null,
      currentScope: () => null,
      enqueue: vi.fn().mockResolvedValue(undefined),
    },
    drainSoon: vi.fn(),
    drive: { clearToken: vi.fn() },
  };
});
vi.mock("./lib/audioSource", async (original) => ({
  ...(await original<typeof import("./lib/audioSource")>()),
  resolveAudioUrl: async () => ({ url: "/synthetic-episode.m4a" }),
  resolveSidecar: async () => ({
    title: "Episode",
    lang: "es",
    lines: [{ index: 0, text: "Hola", startMs: 1000, endMs: 4000 }],
  }),
}));
vi.mock("./lib/reviewPreparation", () => ({
  prepareEpisodeVocabulary: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./lib/useEpisodeStudy", () => ({
  useEpisodeStudy: () => ({
    annotated: new Map(),
    flagLemmas: new Map(),
    studyError: null,
  }),
}));
vi.mock("./lib/ankiKnowledge", () => ({
  startAnkiKnowledgeSync: () => () => {},
  resetAnkiKnowledgeStatus: vi.fn(),
}));
vi.mock("./lib/audioSyncSettings", () => ({ resetAudioSync: vi.fn() }));
vi.mock("./lib/transcriptSyncSettings", () => ({
  resetTranscriptSync: vi.fn(),
}));
vi.mock("./lib/appLang", async (original) => ({
  ...(await original<typeof import("./lib/appLang")>()),
  useAppLang: () => "ja",
}));
vi.mock("./views/PlayerView", async (original) => {
  const { default: PlayerView } =
    await original<typeof import("./views/PlayerView")>();
  function Stub({
    episode,
    minimized,
    preview,
    onPlayRequest,
    onEnded,
  }: ComponentProps<typeof PlayerView>) {
    useEffect(() => {
      state.mounts++;
      return () => {
        state.unmounts++;
      };
    }, []);
    return (
      <>
        <audio
          data-testid={preview ? "preview-audio" : "persistent-audio"}
          data-minimized={String(minimized)}
          data-capture={episode.captureId}
        />
        {onPlayRequest && <button onClick={onPlayRequest}>Play preview</button>}
        {onEnded && <button onClick={onEnded}>End episode</button>}
      </>
    );
  }
  return {
    default: (props: ComponentProps<typeof PlayerView>) =>
      state.realPlayer ? <PlayerView {...props} /> : <Stub {...props} />,
  };
});
vi.mock("./views/EpisodeList", () => ({
  default: () => {
    state.pages++;
    return null;
  },
}));
vi.mock("./views/MediaPage", () => ({ default: () => null }));
vi.mock("./views/RelistenPage", () => ({
  default: () => {
    state.pages++;
    return null;
  },
}));
vi.mock("./views/ReviewPage", () => ({ default: () => null }));
vi.mock("./views/ReadingShowsPage", () => ({ default: () => null }));
vi.mock("./views/ReadingPage", async (original) => ({
  ...(await original<typeof import("./views/ReadingPage")>()),
  default: () => null,
}));
vi.mock("./views/ReaderView", () => ({ default: () => null }));
vi.mock("./views/SettingsPage", () => ({ default: () => null }));
vi.mock("./views/StatsPage", () => ({ default: () => null }));
vi.mock("./views/SynthesisView", () => ({ default: () => null }));
vi.mock("./views/TakesView", () => ({ default: () => null }));
import App from "./App";
afterEach(() => {
  cleanup();
  clearNowPlaying("a");
  state.library = { episodes: [], loading: false };
  state.realPlayer = false;
  vi.restoreAllMocks();
});
it(
  "preserves the player and its audio node across full, compact, Reading " +
    "and settings navigation",
  () => {
    state.mounts = 0;
    state.unmounts = 0;
    state.route = { page: "relisten", episode: state.ep, view: "player" };
    const view = render(<App accountId="a" />);
    const audio = view.getByTestId("persistent-audio");
    for (const route of [
      { page: "relisten" },
      { page: "settings" },
      { page: "reading", bookId: "book" },
      { page: "relisten", episode: state.ep, view: "player" },
    ]) {
      state.route = route;
      view.rerender(<App accountId="a" />);
      expect(view.getByTestId("persistent-audio")).toBe(audio);
    }
    expect(state.mounts).toBe(1);
    expect(state.unmounts).toBe(0);
  },
);

it("preserves the audio node and position across routes", async () => {
  state.realPlayer = true;
  const episode: LibraryEpisode = {
    id: "real-playback",
    source: "daemon",
    lang: "es",
    title: "Episode",
    show: null,
    durationMs: 90000,
    lineCount: 1,
    takeCount: 1,
  };
  const fullPlayer = { page: "relisten", episode, view: "player" };
  state.route = fullPlayer;
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<App accountId="a" />);
  });
  const visit = async (route: typeof state.route) => {
    state.route = route;
    await act(async () => {
      view.rerender(<App accountId="a" />);
    });
  };
  const audio = view.container.querySelector("audio")!;
  expect(audio).toBeInstanceOf(HTMLAudioElement);
  await waitFor(() =>
    expect(audio.getAttribute("src")).toBe("/synthetic-episode.m4a"),
  );
  let playing = false;
  Object.defineProperties(audio, {
    duration: { value: 90 },
    readyState: { value: 4 },
    paused: { get: () => !playing },
  });
  const play = vi.spyOn(audio, "play").mockImplementation(async () => {
    playing = true;
    fireEvent.play(audio);
  });
  vi.spyOn(audio, "pause").mockImplementation(() => {
    playing = false;
    fireEvent.pause(audio);
  });
  fireEvent.loadedMetadata(audio);
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: "Play" }));
  });
  expect(play).toHaveBeenCalledOnce();
  audio.currentTime = 17.5;
  fireEvent.timeUpdate(audio);

  for (const route of [{ page: "relisten" }, { page: "settings" }]) {
    await visit(route);
    expect(view.container.querySelector("audio")).toBe(audio);
    expect(audio.currentTime).toBe(17.5);
    expect(audio.paused).toBe(false);
  }

  await visit({ page: "reading", bookId: "book" });
  expect(view.container.querySelector("audio")).toBe(audio);
  expect(audio.currentTime).toBe(17.5);
  expect(audio.paused).toBe(true);

  await visit(fullPlayer);
  expect(view.container.querySelector("audio")).toBe(audio);
  expect(audio.currentTime).toBe(17.5);
  expect(audio.paused).toBe(true);
  expect(play).toHaveBeenCalledOnce();
});

it(
  "does not mount an episode page behind a full player with an undefined " +
    "showKey",
  () => {
    state.pages = 0;
    state.route = {
      page: "relisten",
      episode: state.ep,
      view: "player",
      showKey: undefined,
    };
    render(<App accountId="a" />);
    expect(state.pages).toBe(0);
  },
);

it("promotes a different capture without replacing its audio node", () => {
  const first = { ...state.ep, captureId: "original" };
  const second = { ...first, captureId: "replacement" };
  state.route = { page: "relisten", episode: first, view: "player" };
  const view = render(<App accountId="a" />);
  const oldAudio = view.getByTestId("persistent-audio");
  state.route = { ...state.route, episode: second };
  view.rerender(<App accountId="a" />);
  expect(view.getByTestId("persistent-audio")).toBe(oldAudio);
  expect(getNowPlaying("a")?.episode.captureId).toBe("original");
  const preview = view.getByTestId("preview-audio");

  fireEvent.click(view.getByRole("button", { name: "Play preview" }));
  expect(getNowPlaying("a")?.episode.captureId).toBe("replacement");
  expect(view.getByTestId("persistent-audio")).toBe(preview);
  expect(oldAudio.isConnected).toBe(false);
});

it("shares the chosen mode across episode previews and returns", async () => {
  state.realPlayer = true;
  const first = { ...state.ep, durationMs: 90000, lineCount: 1, takeCount: 1 };
  const second = { ...first, id: "second" };
  const route = { page: "relisten", episode: first, view: "player" };
  state.route = route;
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const view = render(<App accountId="a" />);
  const button = (name: string) => view.getByRole("button", { name });
  const visit = async (episode: LibraryEpisode) => {
    state.route = { ...route, episode };
    await act(async () => view.rerender(<App accountId="a" />));
  };
  await waitFor(() => expect(button("Read")).toBeTruthy());
  fireEvent.click(button("Listen"));
  await visit(second);
  expect(button("Listen").getAttribute("aria-pressed")).toBe("true");
  expect(getNowPlaying("a")?.episode.id).toBe(first.id);
  fireEvent.click(button("Read"));
  await visit(first);
  expect(button("Read").getAttribute("aria-pressed")).toBe("true");
  expect(play).not.toHaveBeenCalled();
});

it("keeps the successor when the library arrives after the end", async () => {
  state.realPlayer = true;
  const episode: LibraryEpisode = {
    ...state.ep,
    source: "daemon",
    title: "S01E01 First",
    durationMs: 90000,
    lineCount: 1,
    takeCount: 1,
  };
  const next = { ...episode, id: "next", title: "S01E02 Next" };
  setNowPlaying("a", episode);
  state.library = { episodes: [], loading: true };
  state.route = { page: "relisten", episode, view: "player" };
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const view = render(<App accountId="a" />);
  const audio = view.container.querySelector("audio")!;
  await waitFor(() => expect(audio.getAttribute("src")).toBeTruthy());
  fireEvent.click(view.getByRole("button", { name: "Listen" }));
  Object.defineProperties(audio, {
    duration: { value: 90 },
    readyState: { value: 4 },
    ended: { value: true },
  });
  audio.currentTime = 90;
  fireEvent.ended(audio);
  expect(getNowPlaying("a")?.episode.id).toBe(episode.id);

  state.library = { episodes: [episode, next], loading: false };
  await act(async () => view.rerender(<App accountId="a" />));
  expect(getNowPlaying("a")).toMatchObject({
    episode: next,
    autoPlay: true,
  });
  state.route = { ...state.route, episode: next };
  await act(async () => view.rerender(<App accountId="a" />));
  const listen = view.getByRole("button", { name: "Listen" });
  expect(listen.getAttribute("aria-pressed")).toBe("true");
});

it("keeps the known successor while the library is still loading", () => {
  const next = { ...state.ep, id: "next", captureId: "next" };
  const queue = [state.ep, next];
  setNowPlaying("a", state.ep, { episodeQueue: queue });
  state.route = { page: "relisten" };
  state.library = { episodes: [state.ep], loading: true };
  const view = render(<App accountId="a" />);
  expect(getNowPlaying("a")?.episodeQueue).toEqual(queue);
  fireEvent.click(view.getByRole("button", { name: "End episode" }));
  expect(getNowPlaying("a")).toMatchObject({ episode: next, autoPlay: true });
});

it("autoplays a queued successor that was open as a preview", () => {
  const first = { ...state.ep, captureId: "original" };
  const second = { ...state.ep, id: "next", captureId: "next" };
  const queue = [first, second];
  setNowPlaying("a", first, { episodeQueue: queue });
  state.route = { page: "relisten", episode: second, view: "player" };
  const view = render(<App accountId="a" />);
  const preview = view.getByTestId("preview-audio");

  fireEvent.click(view.getByRole("button", { name: "End episode" }));
  expect(getNowPlaying("a")).toMatchObject({
    episode: second,
    episodeQueue: queue,
    autoPlay: true,
  });
  expect(view.getByTestId("persistent-audio")).not.toBe(preview);
});
