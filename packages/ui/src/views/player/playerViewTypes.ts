import type { LibraryEpisode } from "../../lib/driveLibrary";
import type { PlaybackHandoff } from "../../lib/playbackHandoff";
import type { EpisodeNavigationState } from "./EpisodeNavigation";

export interface PlayerViewProps {
  episode: LibraryEpisode;
  episodeMode?: [listen: boolean, setListen: (listen: boolean) => void];
  showKey?: string;
  /** Stable account namespace for resume checkpoints across auth startup. */
  accountId?: string;
  /** Start immediately when this screen was reached by episode completion. */
  autoPlay?: boolean;
  preview?: boolean;
  covered?: boolean;
  footerInset?: boolean;
  handoff?: PlaybackHandoff;
  onPlayRequest?(): void;
  /**
   * Keep the real player mounted but render its compact control above the app
   * shell.
   */
  minimized?: boolean;
  competingAudio?: boolean;
  takeRevision?: number;
  /**
   * Keep retained audio mounted, but let another full-screen player own the
   * bottom chrome.
   */
  hideCompactControls?: boolean;
  /** Render the compact control in the app shell's reserved dock. */
  withSidebar?: boolean;
  dockHost?: HTMLElement | null;
  onBack(): void;
  onExpand?(): void;
  onDismiss?(): void;
  onSynthesis(): void;
  onTakes?(): void;
  /** Loop this recording when it is the only item in continuous playback. */
  repeatOnEnded?: boolean;
  /** Successor staged in Android's native service for lock-screen playback. */
  nextEpisode?: LibraryEpisode;
  queueLoading?: boolean;
  onEnded?(): void;
  episodeNavigation?: EpisodeNavigationState;
}
