import { noteProblem } from '../../player-problems';
import { SegmentMeta, Segmenter, SegmenterOutput } from '../../lookup/segmenter';
import { SerializableSubtitle } from '../../subtitles/subtitle-serializer';
import { allowsAutomaticCapture } from '../capture-context';
import { SaviRecordButton } from '../record-button';
import {
    SaviCommand,
    SaviPlaybackStateMessage,
    SaviPlaybackStateResponse,
    SaviSegmentOp,
    SaviStopCaptureMessage,
    SaviStopCaptureResponse,
} from '../../messages';
import { finishNotice } from '../capture-notice';
import { CapturePage } from './CapturePage';
import { sendWithRetry, segmentReassertIntervalMs, segmentCapMs, droppedOpsWarning } from './policy';

export abstract class CaptureTransport extends CapturePage {
    abstract start(manuallyRequested: boolean): Promise<void>;
    protected readonly _recordButton = new SaviRecordButton(
        () => this._toggleCapture(),
        () => this._host.video
    );
    protected _segmenter?: Segmenter;
    protected _active = false;
    protected _captureEpisodeId?: string;
    protected _captureGeneration?: string;
    protected _nextPlaybackBatch = 0;
    private _sequenceRecovery?: { batchId: number; result: Promise<SaviPlaybackStateResponse | undefined> };
    protected _starting = false;
    protected _notifiedUnsupportedRate?: number;
    /** Whether this session has already said its ops are being discarded. */
    protected _warnedDroppedOps = false;
    // episodeIds the user DELIBERATELY stopped this page session — auto-start
    // must not re-arm them. (Replaces the old per-tab recording-intent marker,
    // whose reason to exist — the tabCapture gesture lost on reload — is gone.)
    protected readonly _deliberatelyStopped = new Set<string>();

    private _videoListeners: [string, EventListener][] = [];
    private _lastReassertMs = 0;

    private _toggleCapture() {
        if (this._active) {
            this.stop(true); // a manual toggle-off is deliberate → clears intent
        } else {
            this.start(true);
        }
    }

    // `deliberate` = a manual toggle-off / popup stop (the user is done with
    // this episode) — auto-start won't re-arm it this page session. Reset /
    // unbind / video-end stops pass false.
    async stop(deliberate = false) {
        if (!this._active) {
            return;
        }

        if (deliberate) {
            const { episodeId } = this._pageMetadata();
            if (episodeId !== undefined) {
                this._deliberatelyStopped.add(episodeId);
            }
        }

        const episodeId = this._captureEpisodeId;
        const generation = this._captureGeneration;
        const segmenter = this._segmenter;

        if (segmenter !== undefined) {
            this._sendSegmentOps(this._opsFromOutputs(segmenter.finish()));
        }

        this._deactivate();

        try {
            const command: SaviCommand<SaviStopCaptureMessage> = {
                sender: 'savi-video',
                message: { command: 'savi-stop-capture', episodeId, generation },
            };
            let response: SaviStopCaptureResponse | undefined;
            let attempts = 0;
            await sendWithRetry(async () => {
                attempts += 1;
                response = (await browser.runtime.sendMessage(command)) as SaviStopCaptureResponse;
            });

            if (response?.stopped) {
                // The episode summary toast follows via 'savi-capture-ended'
                // once the daemon finishes stitching.
                this._host.notify('Savi: finishing episode…');
            } else if (attempts > 1 && response?.alreadyStopped) {
                // The first reply may have been lost. Only the asynchronous
                // finish summary can confirm that the recording was saved.
                this._host.notify('Savi: recording already stopped.');
            } else {
                noteProblem('capture');
                this._host.notify('Soak capture failed. Check recording status before retrying.');
            }
        } catch (e) {
            console.error('savi: failed to stop capture', e);
            noteProblem('capture');
            this._host.notify('Soak capture failed. Check recording status before retrying.');
        }
    }

    protected _recoverExpiredCapture() {
        this._deactivate();
        // Resume the existing recording intent, including a manually started
        // take. A deliberate Stop has already deactivated the controller.
        const { episodeId } = this._pageMetadata();
        if (
            allowsAutomaticCapture() &&
            episodeId !== undefined &&
            !this._starting &&
            !this._deliberatelyStopped.has(episodeId)
        ) {
            this._host.notify('Savi: capture restarted after idle timeout');
            void this.start(false);
        } else {
            this._host.notify('Savi: recording expired. Press Record to continue.');
        }
    }

    protected _deactivate() {
        this._active = false;
        this._captureEpisodeId = undefined;
        this._captureGeneration = undefined;
        this._sequenceRecovery = undefined;
        this._segmenter = undefined;
        this._detachVideoListeners();
        this._recordButton.setState('idle');
    }

    protected _notifyFinished(result: { ok: boolean; info?: any; errorMessage?: string; failedSegments?: number }) {
        if (result.ok && result.info !== undefined) {
            // One place decides what a finish is allowed to claim — including
            // the case this used to call "saved": a session that asked for
            // audio, recorded none, and put no episode in the library.
            const notice = finishNotice(result.info);
            this._host.notify(notice.text);
            if (notice.consoleError !== undefined) {
                console.error(notice.consoleError);
            }

            if (result.failedSegments !== undefined && result.failedSegments > 0) {
                console.warn(`savi: ${result.failedSegments} segment(s) failed to upload and were dropped`);
            }
        } else {
            noteProblem('capture');
            this._host.notify('Soak capture failed. Check recording status before retrying.');
        }
    }

    protected _subtitlesForCapture(): SerializableSubtitle[] {
        return this._host.currentSubtitles().filter((s) => s.track === 0 && s.text.trim().length > 0);
    }

    private _reassertSegment() {
        const segment = this._segmenter?.currentSegment;
        if (segment === undefined) {
            return;
        }
        const now = Date.now();
        if (now - this._lastReassertMs < segmentReassertIntervalMs) {
            return;
        }
        this._lastReassertMs = now;

        // Capped: re-anchor instead of re-asserting. See `segmentCapMs`.
        const mediaTimeMs = this._host.video.currentTime * 1000;
        if (mediaTimeMs - segment.mediaTimeMs >= segmentCapMs) {
            this._recut(mediaTimeMs);
            return;
        }

        void this._keepalive(segment);
    }

    /** Re-assert the open segment, then act on what the daemon says is ACTUALLY
     *  open.
     *
     *  A mismatch means the recorder closed our segment underneath us — its
     *  liveness timeout decided we were gone, or it refused to re-open a segment
     *  it had already closed. Re-asserting the same id cannot recover from
     *  either; only a new segment at the live playhead does. Until the daemon
     *  reported this, the capture simply stopped until the next pause or seek. */
    private async _keepalive(segment: SegmentMeta) {
        const response = await this._deliverOps([{ op: 'segment-start', segment }]);

        // `undefined` = a daemon that does not report the open segment (< 0.44.4)
        // or an undelivered batch. Infer nothing: reading either as "your segment
        // is closed" would recut every keepalive and shred the capture.
        if (response?.audio !== 'recording' || response.openSegment === undefined) {
            return;
        }
        if (response.openSegment === segment.segmentId) {
            return;
        }
        // Moved on while the batch was in flight — the answer is about a segment
        // we have already replaced.
        if (this._segmenter?.currentSegment?.segmentId !== segment.segmentId) {
            return;
        }

        console.warn(
            `savi: daemon has ${response.openSegment ?? 'nothing'} open, not ${segment.segmentId} — re-anchoring`
        );
        this._recut(this._host.video.currentTime * 1000);
    }

    /** End the current segment and open a fresh one at `mediaTimeMs`.
     *
     *  Re-stamps the throttle, so a persistent mismatch costs one recut per
     *  interval rather than one per `timeupdate` — an unthrottled recut loop
     *  would chop the capture into fragments, which is how the 0.33.0 keepalive
     *  nearly made things worse instead of better. */
    private _recut(mediaTimeMs: number) {
        this._sendSegmentOps(this._opsFromOutputs(this._segmenter?.recut(mediaTimeMs) ?? []));
        this._lastReassertMs = Date.now();
    }

    protected _attachVideoListeners() {
        const video = this._host.video;
        const nowMs = () => video.currentTime * 1000;
        const handle = (outputs: SegmenterOutput[]) => this._sendSegmentOps(this._opsFromOutputs(outputs));

        this._videoListeners = [
            ['play', () => handle(this._segmenter?.play(nowMs()) ?? [])],
            ['playing', () => handle(this._segmenter?.play(nowMs()) ?? [])],
            ['pause', () => handle(this._segmenter?.pause() ?? [])],
            ['waiting', () => handle(this._segmenter?.pause() ?? [])],
            ['seeked', () => handle(this._segmenter?.seeked(nowMs()) ?? [])],
            ['ratechange', () => handle(this._segmenter?.rateChange(nowMs(), video.playbackRate) ?? [])],
            ['ended', () => this.stop()],
            // KEEPALIVE. `timeupdate` fires ~4x/s while playing; throttled to
            // one re-assertion every few seconds.
            //
            // Boundary ops are the daemon's ONLY picture of what is being
            // recorded, and after a dropped 'segment-start' the segmenter has
            // no reason to emit anything again until the next pause or seek.
            // So continuous watching goes unrecorded indefinitely: one real
            // episode lost a contiguous 20 minutes, identically in two
            // separate takes, and the tap then hit its 10-minute idle watchdog
            // and stopped altogether. Retrying the send (0.32.2) narrows the
            // window; only re-asserting closes it, because it recovers from a
            // loss that already happened.
            //
            // Safe to repeat: the daemon ignores a Begin for the segment it
            // already has open, and registers segments idempotently by id.
            ['timeupdate', () => this._reassertSegment()],
        ];

        for (const [event, listener] of this._videoListeners) {
            video.addEventListener(event, listener);
        }
    }

    private _detachVideoListeners() {
        for (const [event, listener] of this._videoListeners) {
            this._host.video.removeEventListener(event, listener);
        }

        this._videoListeners = [];
    }

    protected _opsFromOutputs(outputs: SegmenterOutput[]): SaviSegmentOp[] {
        const ops: SaviSegmentOp[] = [];

        for (const output of outputs) {
            if (output.type === 'segment-start') {
                ops.push({ op: 'segment-start', segment: output.segment });
            } else if (output.type === 'segment-end') {
                ops.push({ op: 'segment-end' });
            } else if (output.type === 'rate-unsupported') {
                this._notifyUnsupportedRate(output.rate);
            }
        }

        return ops;
    }

    private _notifyUnsupportedRate(rate: number) {
        if (this._notifiedUnsupportedRate !== rate) {
            this._notifiedUnsupportedRate = rate;
            this._host.notify(`Savi: playback rate ${rate.toFixed(2)} cannot be captured (supported: 0.5–2)`);
        }
    }

    protected _sendSegmentOps(ops: SaviSegmentOp[]) {
        if (ops.length === 0) {
            return;
        }

        // Relayed via the background, which attaches captureId + seq and talks
        // to the daemon (content scripts can't — CORS).
        //
        // RETRIED, because these are not advisory. A dropped 'segment-end' is
        // not a lost hint that the stitcher can paper over: the daemon has no
        // other way to learn playback stopped — the playback-state route
        // carries no playing flag, and the recorder's watchdog only fires when
        // NO segment is open. So the tap keeps recording into the abandoned
        // segment, and because a take's coverage is
        // `media_start + audio_ms * rate`, that silence is claimed as covered
        // audio. One real episode ended up 48% digital silence with 229 of its
        // 469 lines promising audio that did not exist.
        //
        // MV3 suspends this service worker routinely and `sendMessage` rejects
        // while it is tearing down, which is exactly when a pause op is likely
        // to be sent. Re-applying is safe: the daemon registers segments
        // idempotently by id, and a duplicate end with nothing open is a
        // no-op.
        void this._deliverOps(ops).then((response) => {
            const warning = droppedOpsWarning(response, this._warnedDroppedOps);
            if (warning !== undefined) {
                this._warnedDroppedOps = true;
                console.error(warning);
                this._host.notify(warning);
                this._recordButton.flashHint('No audio — check the savi desktop app');
            }
        });
    }

    /** Deliver a batch and hand back the daemon's answer (`undefined` when it
     *  could not be delivered at all). */
    private async _deliverOps(
        ops: SaviSegmentOp[],
        sequenceRecovery?: true
    ): Promise<SaviPlaybackStateResponse | undefined> {
        const generation = this._captureGeneration;
        const episodeId = this._captureEpisodeId;
        const batchId = ++this._nextPlaybackBatch;
        if (!sequenceRecovery && this._sequenceRecovery) {
            await this._sequenceRecovery.result;
            if (!this._active || generation !== this._captureGeneration) return undefined;
        }
        const command: SaviCommand<SaviPlaybackStateMessage> = {
            sender: 'savi-video',
            message: {
                command: 'savi-playback-state',
                batchId,
                ...(sequenceRecovery ? { sequenceRecovery } : {}),
                episodeId,
                generation,
                ops,
            },
        };
        let response: SaviPlaybackStateResponse | undefined;
        const delivered = await sendWithRetry(async () => {
            response = (await browser.runtime.sendMessage(command)) as SaviPlaybackStateResponse;
        });
        if (!delivered) {
            // Out of attempts. Say so: the daemon still believes a segment is
            // open and keeps recording into it, so coverage will overstate.
            // A silent failure here is what made this take days to find.
            console.warn('savi: could not deliver segment ops after retries; coverage may overstate', ops);
            return undefined;
        }
        if (response?.staleSeq && this._active && generation === this._captureGeneration) {
            if (response.sequenceResynced && !sequenceRecovery) {
                // Multiple queued batches can receive the same recovery
                // request. The fresh sample covers every older batch.
                if (this._sequenceRecovery && batchId < this._sequenceRecovery.batchId)
                    return this._sequenceRecovery.result;
                const video = this._host.video;
                // A lost reply may describe already-applied boundaries. Close
                // whatever is live, then use a NEW id at the current playhead.
                const outputs =
                    video.paused || video.ended
                        ? (this._segmenter?.pause() ?? [])
                        : (this._segmenter?.recut(video.currentTime * 1000) ?? []);
                const starts = this._opsFromOutputs(outputs).filter((op) => op.op === 'segment-start');
                this._lastReassertMs = Date.now();
                const recovery = this._deliverOps([{ op: 'segment-end' }, ...starts], true);
                this._sequenceRecovery = { batchId: this._nextPlaybackBatch, result: recovery };
                const recovered = await recovery;
                if (recovered?.ok && this._active && generation === this._captureGeneration)
                    this._host.notify('Savi: recording connection recovered. There may be a short gap.');
                return recovered;
            }
            if (this._captureEpisodeId) this._deliberatelyStopped.add(this._captureEpisodeId);
            this._deactivate();
            this._host.notify(
                'Savi: recording updates were rejected. Close other recording tabs and update Savi before restarting. Existing audio was left intact.'
            );
            return response;
        }
        if (response?.sessionGone && this._active && generation === this._captureGeneration) {
            this._recoverExpiredCapture();
        } else if (response?.ownerAbsent && this._active && generation === this._captureGeneration) {
            this._deactivate();
            this._host.notify('Savi: recording stopped.');
        } else if (response?.notOwner && this._active && generation === this._captureGeneration) {
            this._deactivate();
            this._host.notify('Savi: this tab no longer owns the recording.');
        }
        return response;
    }
}
