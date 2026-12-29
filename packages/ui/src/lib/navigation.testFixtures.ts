import { beforeEach } from "vitest";
import { episodeToken, resetRoute, showToken } from "./navigation";
import type { LibraryEpisode } from "./driveLibrary";

const episode = {
  id: "Go Live Your Way/S01E15",
  title: "S01E15",
  lang: "es",
  lineCount: 300,
  durationMs: 1_400_000,
  takeCount: 1,
  source: "daemon",
} as unknown as LibraryEpisode;

beforeEach(() => resetRoute());

const SHOW_KEY = "Go Live Your Way";
const S = showToken(SHOW_KEY);
const E = episodeToken(episode);

export { episode, SHOW_KEY, S, E };
