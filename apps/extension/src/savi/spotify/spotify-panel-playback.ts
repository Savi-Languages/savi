import {
    readSpotifyPlayback,
    readSpotifyTranscriptGroups,
    playbackDelta,
    spotifyIdentity,
    type SpotifyLine,
    type SpotifyPlayback,
    type PlaybackPoint,
    type SpotifyMedia,
} from './spotify';
import type { SpotifyReadingSurface } from './spotify-reading';
import { SpotifyPanelRecording } from './spotify-panel-recording';

export abstract class SpotifyPanelPlayback extends SpotifyPanelRecording {
    protected abstract input: HTMLTextAreaElement;
    protected abstract heading: HTMLElement;
    protected abstract playbackLabel: HTMLElement;
    protected abstract menuButton: HTMLButtonElement;
    protected abstract replayButton: HTMLButtonElement;
    protected abstract list: HTMLElement;
    protected abstract buttons: HTMLButtonElement[];
    protected abstract reading?: SpotifyReadingSurface;
    protected abstract cancelDwell: () => void;
    protected abstract refreshLines(): void;
    protected abstract renderLines(): void;
    protected abstract updateBookmarkButton(): void;

    protected state: SpotifyPlayback = { title: '', show: '', playing: false, local: false, rate: 1 };
    protected lines: SpotifyLine[] = [];
    protected nativeLines: SpotifyLine[] = [];
    private nativeReadAt = -Infinity;
    protected provider = new Map<string, SpotifyLine[]>();
    protected providerLanguages = new Map<string, string>();
    protected confirmedLanguages = new Map<string, string>();
    protected imported = new Map<string, SpotifyLine[]>();
    protected selected?: SpotifyLine;
    protected followedPosition?: number;
    protected lang = '';
    protected nativeLanguage = '';
    protected account = '';
    protected enabled = false;
    protected generation = 0;
    protected disposed = false;
    protected mediaEvents = [
        'pause',
        'waiting',
        'seeking',
        'ratechange',
        'emptied',
        'loadstart',
        'volumechange',
        'ended',
    ];
    protected mediaChanged = () => {
        this.enqueueOps(this.segmenter?.pause() ?? []);
        if (this.state.media)
            this.enqueueOps(
                this.segmenter?.rateChange(this.state.media.currentTime * 1000, this.state.media.playbackRate) ?? []
            );
        this.previous = undefined;
        this.verifiedMedia = undefined;
        this.verifiedId = '';
        this.stableSince = performance.now();
        this.exposureCoverage.clear();
        this.cancelDwell();
    };
    protected replayUntil?: { id: string; end: number };
    protected previousMedia?: SpotifyMedia;
    protected verifiedMedia: SpotifyMedia | undefined;
    protected verifiedId = '';
    private stableSince = 0;
    protected previous: PlaybackPoint | undefined;
    protected engaged = 0;
    private startedAt = 0;
    private creditedId = '';
    protected seen = new Set<string>();
    private exposureCoverage = new Map<string, number>();
    protected tick() {
        if (this.disposed) return;
        const next = readSpotifyPlayback(document, this.deps.media?.());
        const changed = next.identity?.id !== this.state.identity?.id;
        if (changed) {
            this.flush();
            this.cancelDwell();
            void this.finishCapture();
            this.autoRetryAt = 0;
            this.generation++;
            this.previous = undefined;
            this.replayUntil = undefined;
            this.exposureCoverage.clear();
            this.state = next;
            this.lines = [];
            this.nativeLines = [];
            this.nativeReadAt = -Infinity;
            this.selected = undefined;
            this.input.value = '';
            this.refreshLines();
            this.renderLines();
        } else this.state = next;
        if (changed || next.media !== this.previousMedia) {
            this.previous = undefined;
            this.verifiedMedia = undefined;
            this.verifiedId = '';
            this.stableSince = performance.now();
            this.enqueueOps(this.segmenter?.pause() ?? []);
        }
        if (this.previousMedia !== next.media) {
            for (const event of this.mediaEvents) {
                this.previousMedia?.removeEventListener(event, this.mediaChanged);
                next.media?.addEventListener(event, this.mediaChanged);
            }
        }
        this.previousMedia = next.media;
        const heading = next.identity
            ? `${next.title || next.identity.kind}${next.show ? ` · ${next.show}` : ''}`
            : 'Start a song or podcast in Spotify';
        if (this.heading.textContent !== heading) this.heading.textContent = heading;
        const playbackLabel = next.identity
            ? `${next.playing ? 'Playing' : 'Paused'}${next.positionMs !== undefined ? ` · ${Math.floor(next.positionMs / 1000)}s` : ''} · ${next.rate}×${next.local ? '' : ' · local playback clock unavailable'}`
            : 'Sign in to Spotify and play on this browser.';
        if (this.playbackLabel.textContent !== playbackLabel) this.playbackLabel.textContent = playbackLabel;
        if (
            next.identity?.kind === 'episode' &&
            !this.imported.has(next.identity.id) &&
            !this.provider.has(next.identity.id) &&
            spotifyIdentity(location.href)?.id === next.identity.id &&
            performance.now() - this.nativeReadAt >= 1000
        ) {
            this.nativeReadAt = performance.now();
            const groups = readSpotifyTranscriptGroups(document);
            if (groups.length) {
                this.nativeLines = groups;
                this.refreshLines();
            }
        }
        this.followPlayback();
        this.reading?.update();
        this.buttons.forEach((button, index) => {
            const text = this.reading?.translationFor(this.lines[index]);
            let english = button.querySelector<HTMLElement>('[data-savi-spotify-translation]');
            if (!text) {
                english?.remove();
                return;
            }
            if (!english) {
                english = document.createElement('span');
                english.dataset.saviSpotifyTranslation = '';
                english.style.cssText = 'display:block;font-size:14px;color:#bacbd8;margin-top:4px';
                button.append(english);
            }
            if (english.lang !== this.nativeLanguage) english.lang = this.nativeLanguage;
            if (english.textContent !== text) english.textContent = text;
        });
        this.menuButton.textContent = this.captureId ? '● Savi · Recording' : 'Savi';
        this.menuButton.title = this.captureId ? 'Audio is recording. Open to stop and save.' : 'Learning controls';
        if (
            this.replayUntil &&
            next.identity?.id === this.replayUntil.id &&
            next.positionMs !== undefined &&
            next.positionMs >= this.replayUntil.end
        ) {
            this.replayUntil = undefined;
            next.media?.pause();
        }
        const point =
            next.identity && next.positionMs !== undefined
                ? {
                      id: next.identity.id,
                      positionMs: next.positionMs,
                      at: performance.now(),
                      playing: next.playing,
                      local: next.local,
                      rate: next.rate,
                  }
                : undefined;
        const delta = point ? playbackDelta(this.previous, point) : 0;
        if (!delta) this.stableSince = performance.now();
        if (delta && performance.now() - this.stableSince >= 1000 && point && next.media) {
            this.verifiedMedia = next.media;
            this.verifiedId = point.id;
        }
        if (delta && this.enabled && point && this.verifiedId === point.id) {
            if (!this.engaged) {
                this.startedAt = Date.now() - delta;
                this.creditedId = point.id;
            }
            this.engaged += delta;
            if (this.engaged >= 30000) this.flush();
            this.heard(point, delta);
        }
        if (!delta) this.exposureCoverage.clear();
        this.updateCapture(point);
        if (next.media?.ended && this.captureId) void this.finishCapture();
        if (
            this.autoCapture &&
            delta > 0 &&
            next.playing &&
            next.local &&
            next.rate >= 0.5 &&
            next.rate <= 2 &&
            this.verifiedMedia === next.media &&
            this.verifiedId === next.identity?.id &&
            !this.captureId &&
            !this.captureBusy &&
            !this.captureFinishing &&
            !this.deliberatelyStopped.has(next.identity!.id) &&
            performance.now() >= this.autoRetryAt &&
            this.lines.some((l) => l.timing === 'timed')
        )
            void this.startCapture(false);
        this.previous = point;
        if (!next.playing && this.captureId) this.enqueueOps(this.segmenter?.pause() ?? []);
        if (next.playing || changed) this.cancelDwell();
        this.updateBookmarkButton();
        this.replayButton.disabled = !this.selected || this.selected.timing !== 'timed' || !next.local;
        this.captureButton.disabled =
            this.captureBusy ||
            this.captureFinishing ||
            (!this.captureId &&
                (!next.local ||
                    this.verifiedMedia !== next.media ||
                    this.verifiedId !== next.identity?.id ||
                    !this.lines.some((l) => l.timing === 'timed')));
        if (!this.lines.length) this.refreshLines();
    }
    private heard(point: PlaybackPoint, wallMs: number) {
        const evidenceLang = this.confirmedLanguages.get(point.id) ?? this.providerLanguages.get(point.id);
        if (!evidenceLang || evidenceLang.split('-')[0] !== this.lang.split('-')[0]) return;
        const cue = this.lines.find(
            (l) => l.timing === 'timed' && l.start! <= point.positionMs && point.positionMs < l.end!
        );
        if (!cue) return;
        const key = `${point.id}:${cue.start}:${cue.text}`;
        if (this.seen.has(`heard:${key}`)) return;
        // Require one continuous interval covering 90%; seeks and pauses don't fill gaps.
        if (this.previous && this.previous.positionMs >= cue.start!) {
            const coverage = (this.exposureCoverage.get(key) ?? 0) + wallMs * point.rate;
            this.exposureCoverage.set(key, coverage);
            if (coverage >= (cue.end! - cue.start!) * 0.9) {
                this.seen.add(`heard:${key}`);
                void this.deps
                    .send({
                        command: 'savi-watched-line',
                        lang: this.lang,
                        text: cue.text,
                        episodeId: point.id,
                        lineStartMs: cue.start,
                        occurredAtMs: Date.now(),
                        glossedWords: [],
                        hoverGlossedWords: [],
                    })
                    .catch(() => {
                        this.seen.delete(`heard:${key}`);
                    });
            }
        }
    }
    protected flush() {
        if (!this.engaged || !this.creditedId) return;
        const message = {
            command: 'savi-engagement-session',
            id: crypto.randomUUID(),
            kind: 'listen',
            lang: this.lang,
            source: `watch:${this.creditedId}`,
            engagedMs: Math.round(this.engaged),
            startedAtMs: Math.round(this.startedAt),
            endedAtMs: Date.now(),
            tzOffsetMin: -new Date().getTimezoneOffset(),
        };
        this.engaged = 0;
        void this.deps
            .send(message)
            .then((r) => {
                if (!r?.ok) return this.deps.send(message);
            })
            .catch(() => this.deps.send(message))
            .catch(() => this.notice('Listening time could not sync. Check Savi desktop.'));
    }
    private followPlayback() {
        const position = this.state.positionMs;
        if (!this.state.playing && position === this.followedPosition) return;
        this.followedPosition = position;
        if (!this.lines.some((line) => line.timing === 'timed')) return;
        const line =
            position === undefined
                ? undefined
                : this.lines.find((line) => line.timing === 'timed' && line.start! <= position && position < line.end!);
        if (this.selected === line) return;
        // Following playback is navigation, not deliberate interest in a line.
        this.cancelDwell();
        this.selected = line;
        this.buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(this.lines[i] === line)));
        const button = line && this.buttons[this.lines.indexOf(line)];
        if (!button || this.list.hidden || this.list.clientHeight === 0) return;
        const row = button.getBoundingClientRect();
        const viewport = this.list.getBoundingClientRect();
        // Scroll only our transcript box, never Spotify's page or the panel.
        this.list.scrollTop = Math.max(
            0,
            Math.min(
                this.list.scrollHeight - this.list.clientHeight,
                this.list.scrollTop + row.top - viewport.top - (this.list.clientHeight - row.height) / 2
            )
        );
    }
}
