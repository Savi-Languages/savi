import type { VideoStudy } from '../video-study';
import { captureWatchScreenshot } from '../../capture/watch-screenshot';
import { lineElement } from '../../lookup/hover-dict';
import { VideoAnchor } from '../../playback/anchor';
import { type Sources, CONTROL_IDLE_MS, interestCue } from './cue';

export abstract class WatchMoments {
    protected lang = '';
    protected mode = 'watch';
    protected revealed = false;
    protected toolbarEnabled = false;
    protected configRevision = 0;
    protected toolbar?: HTMLElement;
    protected toolbarHost?: HTMLElement;
    protected revealButton?: HTMLButtonElement;
    protected detailsButton?: HTMLButtonElement;
    protected status?: HTMLElement;
    protected availability?: HTMLElement;
    protected replayButton?: HTMLButtonElement;
    protected bookmarkButton?: HTMLButtonElement;
    protected controlRefresh?: ReturnType<typeof setInterval>;
    protected modeRevision = 0;
    protected savingMode = false;
    protected savingBookmark = false;
    protected account = '';
    protected enabled = false;
    protected bound = false;
    protected generation = 0;
    private element: HTMLElement | null = null;
    private timer?: ReturnType<typeof setTimeout>;
    protected refresh?: ReturnType<typeof setInterval>;
    protected controlTimer?: ReturnType<typeof setTimeout>;
    protected controlsCollapsed = true;
    protected anchor?: VideoAnchor;
    protected saved = new Set<string>();
    private readonly studyRequests = new Map<string, () => boolean>();
    protected selection?: HTMLElement;
    constructor(protected readonly deps: Sources) {}
    protected setControlsCollapsed(collapsed: boolean) {
        this.controlsCollapsed = collapsed;
        if (!this.toolbar || !this.detailsButton) return;
        this.toolbar.dataset.collapsed = String(collapsed);
        for (const child of Array.from(this.toolbar.children)) {
            if (child !== this.detailsButton) (child as HTMLElement).style.display = collapsed ? 'none' : '';
        }
        this.detailsButton.textContent = collapsed ? 'Savi modes' : '−';
        this.detailsButton.setAttribute('aria-expanded', String(!collapsed));
        this.detailsButton.setAttribute('aria-label', collapsed ? 'Expand study controls' : 'Collapse study controls');
        if (collapsed) this.scheduleControlsHide();
        else clearTimeout(this.controlTimer);
        this.anchor?.schedule();
    }
    protected showControls() {
        if (!this.toolbarHost) return;
        this.toolbarHost.style.display = 'block';
        this.anchor?.schedule();
        if (this.controlsCollapsed) this.scheduleControlsHide();
    }
    private hideControls() {
        clearTimeout(this.controlTimer);
        this.controlTimer = undefined;
        if (this.toolbarHost) this.toolbarHost.style.display = 'none';
    }
    private scheduleControlsHide() {
        clearTimeout(this.controlTimer);
        if (!this.controlsCollapsed) return;
        this.controlTimer = setTimeout(() => this.hideControls(), CONTROL_IDLE_MS);
    }
    protected outsidePointer = (event: Event) => {
        if (this.controlsCollapsed || !this.toolbarHost || event.composedPath().includes(this.toolbarHost)) return;
        this.setControlsCollapsed(true);
    };
    private async saveMoment(account: string, item: any) {
        const generation = this.generation;
        const time = this.deps.video.currentTime;
        const current = () =>
            this.bound &&
            generation === this.generation &&
            this.account === account &&
            this.deps.metadata().episodeId === item.episodeId &&
            Math.abs(this.deps.video.currentTime - time) < 0.05;
        let screenshotDataUrl: string | undefined;
        if (this.deps.video.getBoundingClientRect().width > 0) {
            let expired = false;
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
                screenshotDataUrl = await Promise.race([
                    captureWatchScreenshot(this.deps.video, this.deps.send, () => !expired && current()),
                    new Promise<undefined>((resolve) => {
                        timer = setTimeout(() => {
                            expired = true;
                            resolve(undefined);
                        }, 2000);
                    }),
                ]);
            } finally {
                expired = true;
                clearTimeout(timer);
            }
        }
        // The chosen subtitle remains valid even if the player subsequently moves,
        // but account changes must never enqueue into another account.
        if (!this.bound || generation !== this.generation || this.account !== account) return { ok: false };
        return this.deps.send({
            command: 'savi-save-watch-interest',
            account,
            item: { ...item, ...(screenshotDataUrl ? { screenshotDataUrl } : {}) },
        });
    }
    confirmStudy(actionId: string) {
        return this.studyRequests.get(actionId)?.();
    }
    studySelection(text?: string): VideoStudy | undefined {
        const at = this.deps.video.currentTime * 1000;
        const rows = this.deps.subtitles();
        const selected =
            text === undefined
                ? rows.find((c) => (c.track ?? 0) === 0 && c.start <= at && at < c.end)
                : interestCue(rows, text, at);
        const meta = this.deps.metadata();
        if (!this.bound || !selected || !meta.episodeId || !this.lang) return;
        // A dictionary tap can itself pause playback. Cancel any armed
        // hover before that pause can be mistaken for a study decision.
        this.clear();
        const generation = this.generation;
        const account = this.account;
        // Subtitle offset edits can mutate the existing row in place.
        const { start, end } = selected;
        const cue = {
            episodeId: meta.episodeId,
            episodeTitle: meta.title,
            show: meta.show ?? '',
            lang: this.lang,
            lineStartMs: Math.round(start),
            lineEndMs: Math.round(end),
            lineText: selected.text.trim(),
        };
        const current = () =>
            this.bound &&
            generation === this.generation &&
            account === this.account &&
            cue.lang === this.lang &&
            this.deps.metadata().episodeId === cue.episodeId &&
            this.deps
                .subtitles()
                .some(
                    (row) =>
                        (row.track ?? 0) === 0 &&
                        row.start === start &&
                        row.end === end &&
                        row.text.trim() === cue.lineText
                );
        return {
            cue,
            apply: async (focus, meaning, phrase, action, actionId) => {
                if (!account) return 'signed-out';
                if (!current()) return 'changed';
                this.studyRequests.set(actionId, current);
                try {
                    const result = await this.deps.send({
                        command: 'savi-study-subtitle',
                        account,
                        item: cue,
                        focus,
                        meaning,
                        phrase,
                        action,
                        actionId,
                    });
                    return current() ? (result ?? 'offline') : 'changed';
                } finally {
                    this.studyRequests.delete(actionId);
                }
            },
        };
    }
    protected async bookmark() {
        const cue = this.deps
            .subtitles()
            .find(
                (c) =>
                    (c.track ?? 0) === 0 &&
                    c.start <= this.deps.video.currentTime * 1000 &&
                    this.deps.video.currentTime * 1000 < c.end
            );
        const meta = this.deps.metadata();
        if (!cue || !meta.episodeId || !this.account) {
            if (this.status) this.status.textContent = 'Sign in and pause on a subtitle first.';
            return;
        }
        try {
            const r = await this.saveMoment(this.account, {
                lang: this.lang,
                episodeId: meta.episodeId,
                show: meta.show ?? '',
                episodeTitle: meta.title,
                lineStartMs: Math.round(cue.start),
                lineEndMs: Math.round(cue.end),
                lineText: cue.text,
                kind: 'bookmark',
                context: this.deps
                    .subtitles()
                    .filter((c) => (c.track ?? 0) === 0 && c !== cue && Math.abs(c.start - cue.start) < 20000)
                    .slice(0, 4)
                    .map((c) => c.text),
            });
            if (this.status)
                this.status.textContent = r?.ok
                    ? 'Bookmarked locally; sync will follow.'
                    : 'Could not save this moment.';
        } catch {
            if (this.status) this.status.textContent = 'Could not save this moment.';
        }
    }
    protected clear = () => {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.element = null;
    };
    protected leave = (event: MouseEvent) => {
        if (!this.element?.contains(event.relatedTarget as Node | null)) this.clear();
    };
    protected move = (event: MouseEvent) => {
        this.showControls();
        const element = lineElement(event.target);
        if (element === this.element) return;
        this.clear();
        this.element = element;
        this.arm();
    };
    private studying() {
        return this.deps.studyOpen?.() || (!this.controlsCollapsed && !!this.selection?.childElementCount);
    }
    protected arm = () => {
        clearTimeout(this.timer);
        const element = this.element;
        if (
            !this.bound ||
            this.studying() ||
            this.mode !== 'explore' ||
            !this.enabled ||
            !this.account ||
            !element ||
            !this.deps.video.paused
        )
            return;
        const clone = element.cloneNode(true) as HTMLElement;
        clone.querySelectorAll('rt, rp').forEach((e) => e.remove());
        const cue = interestCue(this.deps.subtitles(), clone.textContent ?? '', this.deps.video.currentTime * 1000);
        const meta = this.deps.metadata();
        if (!cue || !meta.episodeId) return;
        const account = this.account;
        const key = JSON.stringify([account, this.lang, meta.episodeId, cue.start]);
        if (this.saved.has(key)) return;
        this.timer = setTimeout(() => {
            if (
                !this.bound ||
                this.studying() ||
                !this.enabled ||
                this.account !== account ||
                this.element !== element ||
                !element.isConnected ||
                !this.deps.video.paused ||
                this.deps.video.seeking ||
                this.deps.metadata().episodeId !== meta.episodeId
            )
                return;
            const current = element.cloneNode(true) as HTMLElement;
            current.querySelectorAll('rt, rp').forEach((e) => e.remove());
            if (
                interestCue(this.deps.subtitles(), current.textContent ?? '', this.deps.video.currentTime * 1000) !==
                cue
            )
                return;
            void this.saveMoment(account, {
                lang: this.lang,
                episodeId: meta.episodeId,
                show: meta.show ?? '',
                episodeTitle: meta.title,
                lineStartMs: Math.round(cue.start),
                lineEndMs: Math.round(cue.end),
                lineText: cue.text,
                kind: 'hover',
                dwellMs: 1500,
                context: this.deps
                    .subtitles()
                    .filter(
                        (c) =>
                            (c.track ?? 0) === 0 &&
                            c !== cue &&
                            c.start >= cue.start - 20000 &&
                            c.start <= cue.end + 20000
                    )
                    .sort((a, b) => Math.abs(a.start - cue.start) - Math.abs(b.start - cue.start))
                    .slice(0, 4)
                    .sort((a, b) => a.start - b.start)
                    .map((c) => c.text.slice(0, 1000)),
            })
                .then((result) => {
                    if (result?.ok && this.account === account) this.saved.add(key);
                })
                .catch(() => {});
        }, 1500);
    };
}
