import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { PlaybackMediaInfo } from "@ui/lib/playbackElement";

export type State = {
  id: string;
  episodeId?: string;
  position: number;
  duration: number;
  playing: boolean;
  ended: boolean;
  ready: boolean;
  resumePositionMs?: number;
  error?: string;
  heardTracking?: boolean;
  /** Increments when system controls seek within this mix clip. */
  mixSeek?: number;
};
interface Player {
  load(options: {
    id: string;
    url: string;
    startMs: number;
    endMs?: number;
    mixStartMs?: number;
    owner?: string;
    episodeId?: string;
  }): Promise<void>;
  checkpoint(options: {
    owner: string;
    episodeId: string;
  }): Promise<{ found: boolean; positionMs: number }>;
  info(options: PlaybackMediaInfo & { id: string }): Promise<void>;
  queue(
    options: PlaybackMediaInfo & { id: string; url: string },
  ): Promise<State | void>;
  play(options: { id: string }): Promise<void>;
  pause(options: { id: string }): Promise<void>;
  seek(options: { id: string; position: number }): Promise<void>;
  rate(options: { id: string; value: number }): Promise<void>;
  stop(options: { id: string; keepService?: boolean }): Promise<void>;
  stopCurrent(): Promise<void>;
  boundary(options: { id: string; endMs: number }): Promise<void>;
  sleep(options: { id: string; deadline: number }): Promise<void>;
  status(options: { id: string }): Promise<State>;
  addListener(
    event: "state",
    cb: (state: State) => void,
  ): Promise<PluginListenerHandle>;
}
export const player = registerPlugin<Player>("SaviPlayback");
