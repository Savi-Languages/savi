import {
    deriveEpisodeId,
    deriveShowAndTitle,
    deriveShowAndTitleFromBasename,
    youtubeShowAndTitle,
    youtubeShowId,
} from '../../watch-review/episode';
import type { SaviCaptureHost } from './policy';

export abstract class CapturePage {
    protected readonly _host: SaviCaptureHost;

    constructor(host: SaviCaptureHost) {
        this._host = host;
    }

    // Computes the stable episode id + best-effort show/title at capture
    // start. All DOM reading lives here (content-script context); the
    // parsing/derivation is delegated to the pure helpers in episode.ts so
    // it stays unit-tested. Fully defensive — never throws.
    targetMetadata() {
        return this._pageMetadata();
    }

    protected _pageMetadata(): { episodeId: string | undefined; show?: string; title: string } {
        const url = this._safeLocationHref();
        const documentTitle = this._safeDocumentTitle();

        // Prefer asbplayer's own detected subtitle name — it comes from the
        // streaming site's video metadata API ("<Show> S<NN>E<NN> <Episode
        // Title>"), not a flaky DOM/document.title scrape (document.title is
        // frequently just "Netflix" at capture time). Fall back to the DOM /
        // document.title path only when the basename yields nothing usable.
        const { show, title } = this._resolveShowAndTitle(url, documentTitle);

        return {
            episodeId: deriveEpisodeId(url, documentTitle),
            show,
            // title is guaranteed non-empty by the resolvers below, but guard
            // the daemon's non-empty requirement one more time.
            title: title.trim() || 'episode',
        };
    }

    // Picks the best {show, title}: the asbplayer subtitle basename first, the
    // existing DOM/document.title derivation second. Never throws.
    private _resolveShowAndTitle(url: string, documentTitle: string): { show?: string; title: string } {
        const fromBasename = deriveShowAndTitleFromBasename(this._safeSubtitleFileName());

        // YouTube first, and BEFORE the basename early-return. YouTube has no
        // series/episode structure, so the basename yields a usable TITLE but
        // never a `show` — returning it early is exactly how every capture
        // ended up in "Unknown Show". The channel is the natural grouping, so
        // take the channel as the show and keep the best title available.
        const owner = this._readYoutubeOwner();

        if (owner !== undefined) {
            const fromOwner = youtubeShowAndTitle(owner.channelName, owner.videoTitle || documentTitle);

            if (fromOwner.show !== undefined) {
                const title = fromOwner.title.trim() || fromBasename.title.trim();

                if (title.length > 0) {
                    return { show: fromOwner.show, title };
                }
            }
        }

        if (fromBasename.title.trim().length > 0) {
            return fromBasename;
        }

        return deriveShowAndTitle(url, documentTitle, this._readNetflixOverlay());
    }

    /** Channel name + video title + channel href from a YouTube watch page, or
     *  undefined off YouTube / before the owner link renders. Never throws —
     *  a DOM change must degrade to the old behaviour, not break capture. */
    private _readYoutubeOwner(): { channelName: string; videoTitle: string; href: string } | undefined {
        try {
            if (!/(^|\.)youtube\.com$/i.test(window.location.host)) {
                return undefined;
            }

            const anchor =
                document.querySelector('ytd-video-owner-renderer ytd-channel-name a') ??
                document.querySelector('#owner #channel-name a') ??
                document.querySelector('ytd-channel-name a');

            if (anchor === null) {
                return undefined;
            }

            const videoTitle = document.querySelector<HTMLMetaElement>('meta[property="og:title"]')?.content ?? '';

            return {
                channelName: anchor.textContent ?? '',
                videoTitle,
                href: anchor.getAttribute('href') ?? '',
            };
        } catch (e) {
            return undefined;
        }
    }

    /** `youtube:<UC… | @handle>` from the owner link, for library grouping. */
    protected _youtubeShowId(): string | undefined {
        const owner = this._readYoutubeOwner();
        return owner === undefined ? undefined : youtubeShowId(owner.href);
    }

    private _safeSubtitleFileName(): string {
        try {
            return this._host.subtitleFileName();
        } catch (e) {
            return '';
        }
    }

    protected _safeLocationHref(): string {
        try {
            return window.location.href;
        } catch (e) {
            return '';
        }
    }

    private _safeDocumentTitle(): string {
        try {
            return document.title.trim();
        } catch (e) {
            return '';
        }
    }

    // Best-effort read of Netflix's player title overlay (series name +
    // episode label). Netflix's markup is unstable and class-hashed, so this
    // tries a couple of known structures and silently yields undefined when
    // none match — the caller then falls back to document.title.
    private _readNetflixOverlay(): { seriesName?: string; episodeLabel?: string } | undefined {
        try {
            if (!/(^|\.)netflix\.com$/i.test(window.location.host)) {
                return undefined;
            }

            const text = (selector: string): string | undefined => {
                const el = document.querySelector(selector);
                const value = el?.textContent?.trim();
                return value && value.length > 0 ? value : undefined;
            };

            // The watch-screen title overlay: series name on top, episode
            // label below. These data-uia hooks have been the most stable
            // surface across Netflix's frequent class-name churn.
            const seriesName =
                text('[data-uia="video-title"] h4') ?? text('.video-title h4') ?? text('[data-uia="video-title"]');
            const episodeLabel = text('[data-uia="video-title"] span') ?? text('.video-title span');

            if (seriesName === undefined && episodeLabel === undefined) {
                return undefined;
            }

            return { seriesName, episodeLabel };
        } catch (e) {
            return undefined;
        }
    }
}
