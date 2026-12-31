import { studyControls } from './video-study';
import { VideoAnchor } from '../playback/anchor';
import { WatchMoments } from './interest/WatchMoments';
import { activePrimaryCues, type Cue } from './interest/cue';
export { interestCue } from './interest/cue';

export class SaviWatchInterest extends WatchMoments {
    start(lang: string) {
        if (this.bound && this.lang === lang) return;
        this.stop();
        this.bound = true;
        this.lang = lang;
        document.addEventListener('fullscreenchange', this.fullscreen);
        document.addEventListener('mousemove', this.move);
        document.addEventListener('mouseout', this.leave);
        window.addEventListener('blur', this.clear);
        for (const event of ['play', 'seeking']) this.deps.video.addEventListener(event, this.clear);
        this.deps.video.addEventListener('pause', this.arm);
        if (this.toolbarEnabled) this.mountControls();
        this.deps.video.addEventListener('timeupdate', this.updateControls);
        this.deps.video.addEventListener('seeked', this.updateControls);
        this.controlRefresh = setInterval(this.updateControls, 500);
        void this.config();
        this.refresh = setInterval(() => void this.config(), 60000);
    }
    stop() {
        this.bound = false;
        clearInterval(this.controlRefresh);
        this.deps.video.removeEventListener('timeupdate', this.updateControls);
        this.deps.video.removeEventListener('seeked', this.updateControls);
        this.savingMode = false;
        this.savingBookmark = false;
        this.unmountControls();
        this.mode = 'watch';
        this.revealed = false;
        document.removeEventListener('fullscreenchange', this.fullscreen);
        this.deps.onModeChange?.('watch', false);
        this.generation++;
        this.configRevision++;
        this.modeRevision++;
        this.enabled = false;
        this.account = '';
        this.saved.clear();
        this.clear();
        clearTimeout(this.controlTimer);
        this.controlTimer = undefined;
        clearInterval(this.refresh);
        document.removeEventListener('mousemove', this.move);
        document.removeEventListener('mouseout', this.leave);
        document.removeEventListener('pointerdown', this.outsidePointer, true);
        window.removeEventListener('blur', this.clear);
        for (const event of ['play', 'seeking']) this.deps.video.removeEventListener(event, this.clear);
        this.deps.video.removeEventListener('pause', this.arm);
    }
    /** Hiding the only Reveal control restores text without changing the saved mode. */
    setToolbarEnabled(enabled: boolean) {
        if (this.toolbarEnabled === enabled) return;
        this.toolbarEnabled = enabled;
        if (!this.bound) return;
        if (enabled) this.mountControls();
        else this.unmountControls();
        this.updateMode();
    }
    private unmountControls() {
        this.selection = undefined;
        clearTimeout(this.controlTimer);
        this.controlTimer = undefined;
        document.removeEventListener('pointerdown', this.outsidePointer, true);
        this.toolbarHost?.remove();
        this.anchor?.destroy();
        this.anchor = undefined;
        this.toolbarHost = undefined;
        this.toolbar = undefined;
        this.revealButton = undefined;
        this.detailsButton = undefined;
        this.status = undefined;
        this.availability = undefined;
        this.replayButton = undefined;
        this.bookmarkButton = undefined;
    }
    private async config() {
        const generation = this.generation;
        // A refresh begun during a save can read the previous preference, even
        // if its response arrives after the save succeeds.
        const revision = this.savingMode ? undefined : this.modeRevision;
        const configRevision = ++this.configRevision;
        try {
            const result = await this.deps.send({ command: 'savi-watch-interest-config' });
            if (!this.bound || generation !== this.generation || configRevision !== this.configRevision) return;
            if (this.account !== result?.account) {
                this.clear();
                this.saved.clear();
            }
            this.account = result?.account ?? '';
            this.enabled = result?.enabled === true;
            const nextMode = revision === this.modeRevision ? (result?.mode ?? 'watch') : this.mode;
            if (nextMode !== this.mode) this.revealed = false;
            this.mode = nextMode;
            this.updateMode();
            this.showControls();
            if (!this.enabled) this.clear();
        } catch {
            if (
                !this.bound ||
                generation !== this.generation ||
                configRevision !== this.configRevision ||
                revision !== this.modeRevision
            )
                return;
            this.enabled = false;
            this.showControls();
            this.clear();
        }
    }
    private fullscreen = () => {
        if (this.toolbarHost) {
            (document.fullscreenElement ?? document.body).append(this.toolbarHost);
            this.anchor?.schedule();
        }
    };
    private updateMode() {
        this.deps.onModeChange?.(this.mode, this.toolbarEnabled && this.mode === 'listen' && !this.revealed);
        this.toolbar?.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => {
            b.setAttribute('aria-pressed', String(b.dataset.mode === this.mode));
            b.style.background = b.dataset.mode === this.mode ? '#225d75' : '#20252d';
        });
        if (this.revealButton) {
            this.revealButton.disabled = this.mode !== 'listen';
            this.revealButton.textContent = this.revealed ? 'Hide text' : 'Reveal text';
        }
        if (this.mode !== 'explore') this.clear();
        this.updateControls();
    }
    private replayCue() {
        const now = this.deps.video.currentTime * 1000;
        const cues = this.deps
            .subtitles()
            .filter(
                (c) =>
                    (c.track ?? 0) === 0 &&
                    c.text.trim() &&
                    Number.isFinite(c.start) &&
                    Number.isFinite(c.end) &&
                    c.start >= 0 &&
                    c.end > c.start
            );
        const current = cues.find((c) => c.start <= now && now < c.end);
        const previous = cues
            .filter((c) => c.start <= now)
            .reduce<Cue | undefined>((latest, c) => (!latest || c.start > latest.start ? c : latest), undefined);
        return (
            current ??
            previous ??
            cues.reduce<Cue | undefined>((first, c) => (!first || c.start < first.start ? c : first), undefined)
        );
    }
    private updateControls = () => {
        if (!this.bound) return;
        const cue = this.replayCue();
        const now = this.deps.video.currentTime * 1000;
        const reasons: string[] = [];
        if (this.replayButton) {
            this.replayButton.disabled = !cue;
            this.replayButton.textContent = !cue
                ? 'Replay line'
                : now < cue.start
                  ? 'Play first line'
                  : now >= cue.end
                    ? 'Replay previous line'
                    : 'Replay line';
            this.replayButton.title = cue
                ? 'Play from the beginning of this subtitle.'
                : 'Load subtitles to replay a line.';
        }
        if (!cue) reasons.push('Load subtitles to use Replay.');
        if (this.revealButton) {
            this.revealButton.disabled = this.mode !== 'listen' || !cue;
            this.revealButton.title = !cue
                ? 'Load subtitles to use Reveal text.'
                : this.mode === 'listen'
                  ? 'Show or hide subtitles.'
                  : 'Reveal text is available in Listen mode.';
        }
        if (this.mode !== 'listen') reasons.push('Reveal text is available in Listen mode.');
        const current = activePrimaryCues(this.deps.subtitles(), now).length;
        const bookmarkReason = !this.account
            ? 'Sign in to bookmark moments.'
            : !this.deps.metadata().episodeId
              ? 'This video is not identified yet.'
              : !current
                ? 'Play or seek to a subtitle to bookmark it.'
                : current > 1
                  ? 'Subtitles overlap. Pause on one line to bookmark it.'
                  : '';
        if (this.bookmarkButton) {
            this.bookmarkButton.disabled = !!bookmarkReason || this.savingBookmark;
            this.bookmarkButton.textContent = this.savingBookmark ? 'Saving…' : 'Bookmark';
            this.bookmarkButton.title = bookmarkReason || 'Save this subtitle to your Savi library.';
        }
        if (bookmarkReason) reasons.push(bookmarkReason);
        if (this.availability) this.availability.textContent = reasons.join(' ');
        this.toolbar?.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => {
            b.disabled = this.savingMode;
        });
    };
    private async changeMode(mode: string) {
        if (this.savingMode) return;
        const generation = this.generation;
        const previous = this.mode;
        const previousReveal = this.revealed;
        this.modeRevision++;
        this.mode = mode;
        this.revealed = false;
        this.savingMode = true;
        this.updateMode();
        if (this.status) this.status.textContent = 'Saving preference…';
        try {
            const result = await this.deps.send({ command: 'savi-set-immersion-mode', mode });
            if (!this.bound || generation !== this.generation) return;
            if (!result?.ok) throw new Error('Mode not saved');
            if (this.status)
                this.status.textContent = `${mode[0].toUpperCase() + mode.slice(1)} mode · saved on this browser`;
        } catch {
            if (!this.bound || generation !== this.generation) return;
            this.mode = previous;
            this.revealed = previousReveal;
            if (this.status) this.status.textContent = 'Could not save mode on this browser. Try again.';
        } finally {
            if (this.bound && generation === this.generation) {
                this.savingMode = false;
                this.updateMode();
            }
        }
    }
    private async replayLine() {
        const cue = this.replayCue();
        const generation = this.generation;
        if (!cue) {
            this.updateControls();
            return;
        }
        try {
            if (this.deps.replay) await this.deps.replay(cue.start);
            else if (this.deps.seek && this.deps.play) {
                this.deps.seek(cue.start / 1000);
                this.deps.play();
            } else {
                this.deps.video.currentTime = cue.start / 1000;
                await this.deps.video.play();
            }
            if (!this.bound || generation !== this.generation) return;
            if (this.status) this.status.textContent = 'Playing from the start of the subtitle.';
        } catch {
            if (!this.bound || generation !== this.generation) return;
            if (this.status)
                this.status.textContent = 'Could not replay this line. Press Play on the video and try again.';
        }
        this.updateControls();
    }
    private mountControls() {
        const host = document.createElement('div');
        host.dataset.saviImmersion = 'true';
        Object.assign(host.style, {
            position: 'fixed',
            display: 'none',
            zIndex: '2147483600',
            fontSize: '12px',
        });
        const shadow = host.attachShadow({ mode: 'open' });
        const style = document.createElement('style');
        style.textContent =
            'button:disabled { opacity:.4; cursor:not-allowed !important; } button:focus-visible { outline:2px solid #4cc2ff; outline-offset:2px; }';
        shadow.append(style);
        const box = document.createElement('div');
        Object.assign(box.style, {
            background: '#111820ed',
            color: '#fff',
            padding: '8px',
            borderRadius: '10px',
            display: 'flex',
            gap: '6px',
            flexWrap: 'wrap',
            maxWidth: '420px',
            fontFamily: 'system-ui',
        });
        const button = (text: string, run: () => void) => {
            const b = document.createElement('button');
            b.textContent = text;
            Object.assign(b.style, {
                padding: '6px 9px',
                border: '1px solid #69727e',
                borderRadius: '6px',
                color: 'white',
                background: '#20252d',
                cursor: 'pointer',
            });
            b.onclick = run;
            box.append(b);
            return b;
        };
        for (const mode of ['watch', 'explore', 'listen']) {
            const b = button(mode[0].toUpperCase() + mode.slice(1), () => {
                void this.changeMode(mode);
            });
            b.dataset.mode = mode;
        }
        this.revealButton = button('Reveal text', () => {
            this.revealed = !this.revealed;
            this.updateMode();
        });
        this.replayButton = button('Replay line', () => {
            void this.replayLine();
        });
        this.bookmarkButton = button('Bookmark', () => {
            const generation = this.generation;
            this.savingBookmark = true;
            this.updateControls();
            void this.bookmark().finally(() => {
                if (generation === this.generation) {
                    this.savingBookmark = false;
                    this.updateControls();
                }
            });
        });
        const selection = document.createElement('div');
        this.selection = selection;
        selection.style.width = '100%';
        const study = button('Study selection', () => {
            if (selection.childElementCount) {
                selection.replaceChildren();
                study.setAttribute('aria-expanded', 'false');
                return;
            }
            const source = this.studySelection();
            if (!source) {
                if (this.status)
                    this.status.textContent = !this.account
                        ? 'Sign in to study a subtitle.'
                        : activePrimaryCues(this.deps.subtitles(), this.deps.video.currentTime * 1000).length > 1
                          ? 'Subtitles overlap. Pause on one line to select text.'
                          : 'Open a subtitle before selecting text.';
                return;
            }
            selection.replaceChildren(studyControls(source));
            study.setAttribute('aria-expanded', 'true');
            this.anchor?.schedule();
        });
        study.setAttribute('aria-expanded', 'false');
        box.append(selection);
        const availability = document.createElement('span');
        availability.id = 'availability';
        Object.assign(availability.style, { width: '100%', fontSize: '12px', lineHeight: '1.5', color: '#a6b3c1' });
        this.availability = availability;
        for (const control of [this.revealButton, this.replayButton, this.bookmarkButton])
            control.setAttribute('aria-describedby', 'availability');
        const details = button('−', () => {
            this.setControlsCollapsed(!this.controlsCollapsed);
        });
        this.detailsButton = details;
        const status = document.createElement('span');
        status.setAttribute('role', 'status');
        box.append(status);
        this.status = status;
        box.append(availability);
        shadow.append(box);
        (document.fullscreenElement ?? document.body).append(host);
        this.toolbarHost = host;
        this.toolbar = box;
        this.anchor = new VideoAnchor(host, () => this.deps.video, 'top-left', 18);
        document.addEventListener('pointerdown', this.outsidePointer, true);
        this.setControlsCollapsed(true);
        this.updateMode();
    }
}
