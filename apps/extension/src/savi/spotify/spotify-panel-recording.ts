import {
    readSpotifyPlayback,
    playbackDelta,
    spotifyIdentity,
    type SpotifyLine,
    type SpotifyPlayback,
    type PlaybackPoint,
    type SpotifyMedia,
} from './spotify';
import { Segmenter, type SegmenterOutput } from '../lookup/segmenter';
import { serializeToSrt } from '../subtitles/subtitle-serializer';
import { finishNotice } from '../capture/capture-notice';
import type { SaviPlaybackStateMessage, SaviPlaybackStateResponse, SaviSegmentOp } from '../messages';
import type { SpotifyPanelDeps } from './spotify-panel';

export abstract class SpotifyPanelRecording {
    protected abstract state: SpotifyPlayback;
    protected abstract lines: SpotifyLine[];
    protected abstract lang: string;
    protected abstract disposed: boolean;
    protected abstract verifiedMedia: SpotifyMedia | undefined;
    protected abstract verifiedId: string;
    protected abstract previous: PlaybackPoint | undefined;
    protected abstract captureButton: HTMLButtonElement;
    protected abstract notice(text: string): void;

    private reassertedAt = 0;
    protected captureId = '';
    private captureGeneration?: string;
    protected segmenter?: Segmenter;
    protected captureBusy = false;
    protected captureFinishing = false;
    protected autoCapture = false;
    private captureEpoch = 0;
    protected autoRetryAt = 0;
    protected deliberatelyStopped = new Set<string>();
    private captureChain = Promise.resolve();
    private nextPlaybackBatch = 0;
    private invalidatedThroughBatch = 0;
    constructor(protected deps: SpotifyPanelDeps) {}
    protected interruptCapture() {
        // Also retire a start that has not returned its capture ID yet.
        this.captureEpoch++;
        void this.finishCapture();
    }
    protected async toggleCapture() {
        if (this.captureBusy || this.captureFinishing) return;
        if (this.captureId) {
            this.deliberatelyStopped.add(this.captureId);
            if (this.deliberatelyStopped.size > 100)
                this.deliberatelyStopped.delete(this.deliberatelyStopped.values().next().value!);
            await this.finishCapture();
            return;
        }
        if (this.state.identity) this.deliberatelyStopped.delete(this.state.identity.id);
        await this.startCapture(true);
    }
    protected async startCapture(manuallyRequested: boolean) {
        if (this.disposed || this.captureId || this.captureBusy || this.captureFinishing) return;
        const state = this.state;
        if (
            !state.identity ||
            !state.local ||
            !state.media ||
            this.verifiedMedia !== state.media ||
            this.verifiedId !== state.identity.id
        )
            return;
        const lines = this.lines
            .filter((l) => l.timing === 'timed')
            .map((l) => ({ text: l.text, start: l.start!, end: l.end!, track: 0 }));
        if (!lines.length) {
            this.notice('Audio capture needs timed lyrics or a transcript. Import SRT/VTT/LRC first.');
            return;
        }
        this.captureBusy = true;
        const epoch = this.captureEpoch;
        this.autoRetryAt = performance.now() + 30000;
        try {
            const r = await this.deps.send({
                command: 'savi-start-capture',
                episodeId: state.identity.id,
                title: state.title,
                show: state.show,
                lang: this.lang,
                subtitles: serializeToSrt(lines),
                subtitleFormat: 'srt',
                src: state.identity.url,
                manuallyRequested,
            });
            if (!r?.started) {
                this.notice(r?.errorMessage ?? 'Audio could not start. Try again.');
                return;
            }
            this.autoRetryAt = 0;
            this.captureId = state.identity.id;
            this.captureGeneration = r.generation;
            if (r.audio?.state !== 'recording') {
                this.notice(
                    `Audio unavailable: ${r.audio?.reason ?? r.audio?.state ?? 'unknown status'}. Stop and retry after checking Savi.`
                );
            } else
                this.notice(
                    `Recording audio from ${r.audio.sourceApp ?? 'this browser'}. Other audible tabs may be included.`
                );
            if (
                this.disposed ||
                this.captureEpoch !== epoch ||
                this.state.identity?.id !== state.identity.id ||
                (!manuallyRequested && !this.autoCapture)
            ) {
                await this.finishCapture();
                return;
            }
            this.segmenter = new Segmenter();
            this.enqueueOps(
                this.segmenter.begin(
                    this.state.positionMs ?? 0,
                    this.state.rate,
                    !(
                        this.state.playing &&
                        this.state.local &&
                        this.verifiedMedia === this.state.media &&
                        this.verifiedId === this.captureId
                    )
                )
            );
            this.captureButton.textContent = 'Stop and save audio';
        } catch {
            this.notice('Audio capture could not start. Check Savi and retry.');
        } finally {
            this.captureBusy = false;
        }
    }
    protected updateCapture(point?: PlaybackPoint) {
        if (!this.segmenter || !this.captureId) return;
        if (
            !point ||
            !point.local ||
            point.id !== this.captureId ||
            !point.playing ||
            this.verifiedId !== point.id ||
            this.verifiedMedia !== this.state.media
        ) {
            this.enqueueOps(this.segmenter.pause());
            return;
        }
        const prev = this.previous;
        if (prev && Math.abs(point.positionMs - prev.positionMs - (point.at - prev.at) * point.rate) > 650) {
            this.enqueueOps(this.segmenter.pause());
            this.enqueueOps(this.segmenter.rateChange(point.positionMs, point.rate));
        }
        if (prev && prev.rate !== point.rate) this.enqueueOps(this.segmenter.rateChange(point.positionMs, point.rate));
        if (this.previous && playbackDelta(this.previous, point) === 0) {
            this.enqueueOps(this.segmenter.pause());
            return;
        }
        this.enqueueOps(this.segmenter.play(point.positionMs));
        if (point.at - this.reassertedAt >= 5000 && this.segmenter.currentSegment) {
            this.reassertedAt = point.at;
            this.enqueueOps([{ type: 'segment-start', segment: this.segmenter.currentSegment }]);
        }
    }
    protected enqueueOps(outputs: SegmenterOutput[]) {
        if (outputs.some((o) => o.type === 'rate-unsupported'))
            this.notice('Audio capture supports 0.5×–2×. Choose a supported rate to resume.');
        const ops: SaviSegmentOp[] = [];
        for (const output of outputs) {
            if (output.type === 'segment-start') ops.push({ op: 'segment-start', segment: output.segment });
            else if (output.type === 'segment-end') ops.push({ op: 'segment-end' });
        }
        if (!ops.length) return;
        const episodeId = this.captureId;
        const generation = this.captureGeneration;
        const batchId = ++this.nextPlaybackBatch;
        this.captureChain = this.captureChain.then(() =>
            this.sendPlaybackBatch({ command: 'savi-playback-state', episodeId, generation, batchId, ops })
        );
    }
    private async sendPlaybackBatch(message: SaviPlaybackStateMessage & { batchId: number }): Promise<void> {
        const currentBatch = () =>
            message.batchId > this.invalidatedThroughBatch &&
            this.captureId === message.episodeId &&
            this.captureGeneration === message.generation;
        if (!currentBatch()) return;
        let result: SaviPlaybackStateResponse | undefined;
        try {
            result = await this.deps.send(message);
        } catch {
            if (currentBatch()) this.notice('Audio connection interrupted. Stop and retry.');
            return;
        }
        if (!currentBatch()) return;
        if (result?.staleSeq) {
            if (result.sequenceResynced && !message.sequenceRecovery) {
                // Discard older queued boundaries. The daemon may already have
                // applied them, so reopen only from the verified live position.
                this.invalidatedThroughBatch = this.nextPlaybackBatch;
                const ops = this.playbackRecoveryOps();
                await this.sendPlaybackBatch({
                    ...message,
                    batchId: ++this.nextPlaybackBatch,
                    sequenceRecovery: true,
                    ops,
                });
                return;
            }
            this.releaseLocalCapture(true);
            this.notice('Recording updates were rejected. Update Savi and restart recording.');
            return;
        }
        if (result?.ownerAbsent || result?.notOwner) {
            this.releaseLocalCapture(true);
            this.notice('Recording stopped.');
            return;
        }
        if (result?.sessionGone) {
            this.releaseLocalCapture(false);
            this.notice(
                this.autoCapture
                    ? 'Recording expired. Auto-capture can resume.'
                    : 'Recording expired. Press Record to continue.'
            );
            return;
        }
        if (!result?.ok || result.audio === 'off') this.notice('Audio capture interrupted. Stop and retry in Savi.');
    }
    private playbackRecoveryOps(): SaviSegmentOp[] {
        const ops: SaviSegmentOp[] = [{ op: 'segment-end' }];
        const segmenter = this.segmenter;
        if (!segmenter) return ops;
        segmenter.pause();
        const playback = readSpotifyPlayback(document, this.deps.media?.());
        if (
            playback.local &&
            playback.playing &&
            playback.identity?.id === this.captureId &&
            playback.media === this.verifiedMedia &&
            this.verifiedId === this.captureId &&
            playback.positionMs !== undefined
        ) {
            segmenter.rateChange(playback.positionMs, playback.rate);
            for (const output of segmenter.play(playback.positionMs)) {
                if (output.type === 'segment-start') ops.push({ op: 'segment-start', segment: output.segment });
            }
            this.reassertedAt = performance.now();
        }
        return ops;
    }
    protected async finishCapture() {
        if (!this.captureId || this.captureFinishing) return;
        this.captureFinishing = true;
        const episodeId = this.captureId;
        const generation = this.captureGeneration;
        this.enqueueOps(this.segmenter?.pause() ?? []);
        this.segmenter = undefined;
        this.captureButton.textContent = 'Record audio';
        await this.captureChain;
        try {
            if (this.captureId !== episodeId || this.captureGeneration !== generation) return;
            this.releaseLocalCapture(false);
            const r = await this.deps.send({ command: 'savi-stop-capture', episodeId, generation });
            this.notice(
                r?.stopped
                    ? 'Saving recorded audio in Savi…'
                    : (r?.errorMessage ?? 'Could not finish audio. Retry in Savi.')
            );
        } catch {
            this.notice('Audio finish was not confirmed. Check Savi before restarting.');
        } finally {
            this.captureFinishing = false;
        }
    }
    /** Whether this panel is capturing or draining its final playback batch. */
    isCapturing(): boolean {
        return this.captureFinishing || (!this.disposed && this.captureId !== '');
    }
    private releaseLocalCapture(blockAutomaticRestart: boolean) {
        if (blockAutomaticRestart) {
            this.deliberatelyStopped.add(this.captureId);
            if (this.deliberatelyStopped.size > 100)
                this.deliberatelyStopped.delete(this.deliberatelyStopped.values().next().value!);
        }
        this.invalidatedThroughBatch = this.nextPlaybackBatch;
        this.captureId = '';
        this.captureGeneration = undefined;
        this.segmenter = undefined;
        this.captureButton.textContent = 'Record audio';
    }
    captureEnded(message: any) {
        const identity = spotifyIdentity(message.src);
        if (message.command !== 'savi-capture-ended' || !identity) return;
        if (message.expired || message.reason === 'ownership-transferred') {
            if (
                this.captureId !== identity.id ||
                (message.generation !== undefined && message.generation !== this.captureGeneration)
            )
                return;
            this.releaseLocalCapture(!message.expired);
            this.notice(
                message.expired
                    ? this.autoCapture
                        ? 'Recording expired while idle. Automatic capture can resume with playback.'
                        : 'Recording expired. Press Record to continue.'
                    : (message.errorMessage ?? 'Recording moved to another tab.')
            );
            return;
        }
        this.notice(
            message.ok
                ? finishNotice(message.info ?? {}).text
                : (message.errorMessage ?? 'Audio save failed; retry in Savi.')
        );
    }
}
