// What the lock screen says while savi plays (SV-51).
//
// Pure assembly of the MediaSession metadata fields, kept out of PlayerView so
// the precedence rules are testable without a `navigator.mediaSession` (jsdom
// has none). The player feeds the result to `new MediaMetadata(...)` verbatim.

/** Structurally MediaMetadataInit + MediaImage, which jsdom doesn't declare. */
export interface NowPlayingMeta {
  title: string;
  artist: string;
  album: string;
  artwork: Array<{ src: string; sizes?: string; type?: string }>;
}

export interface NowPlayingMetaInput {
  episodeTitle: string;
  /** The sidecar's title, once loaded — same precedence the on-screen header
   *  uses, so the lock screen and the app never disagree about the name. */
  sidecarTitle?: string | null;
  /** The canonical show name (`showOf(episode)`), including path fallback. */
  show?: string | null;
  /** Keyless YouTube thumbnail (`youtubeThumbnail`) — exact art for the very
   *  episode, so it beats a TMDB lookup for the show. */
  thumbUrl?: string | null;
  /** TMDB artwork from the poster cache. Portrait poster first: lock-screen
   *  artwork sits in a square-ish frame, where a 16:9 backdrop crops badly. */
  posterUrl?: string | null;
  backdropUrl?: string | null;
}

export function nowPlayingMeta(input: NowPlayingMetaInput): NowPlayingMeta {
  const show = input.show?.trim() || null;
  const artwork: NowPlayingMeta["artwork"] = [];
  if (input.thumbUrl) {
    // hqdefault.jpg is a fixed 480×360 JPEG — declare it so the OS can pick
    // without probing.
    artwork.push({ src: input.thumbUrl, sizes: "480x360", type: "image/jpeg" });
  } else if (input.posterUrl) {
    artwork.push({ src: input.posterUrl });
  } else if (input.backdropUrl) {
    artwork.push({ src: input.backdropUrl });
  }
  return {
    title: input.sidecarTitle ?? input.episodeTitle,
    // Title/artist are the two lines iOS renders; the show is the natural
    // second line, with the app name stepping in only when no show is known.
    artist: show ?? "savi",
    album: "savi",
    artwork,
  };
}
