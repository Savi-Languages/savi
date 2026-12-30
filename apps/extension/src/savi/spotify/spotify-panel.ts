import { readSpotifyLines, parseSpotifyText, spotifyIdentity, type SpotifyLine, type SpotifyMedia } from './spotify';
import { SpotifyReadingSurface } from './spotify-reading';
import { PauseOnHoverMode } from '@/lib/settings';
import { SpotifyPanelPlayback } from './spotify-panel-playback';

export interface SpotifyPanelDeps {
    media?(): readonly SpotifyMedia[];
    send(message: any): Promise<any>;
    settings(): Promise<{
        lang: string;
        enabled: boolean;
        muted: boolean;
        autoCapture?: boolean;
        pauseOnHoverMode?: PauseOnHoverMode;
        translate?: boolean;
        nativeLanguage?: string;
    }>;
}

export class SpotifyPanel extends SpotifyPanelPlayback {
    private host = document.createElement('aside');
    private root = this.host.attachShadow({ mode: 'open' });
    private body = document.createElement('div');
    protected heading = document.createElement('h2');
    private status = document.createElement('p');
    protected playbackLabel = document.createElement('p');
    private textStatus = document.createElement('p');
    protected list = document.createElement('div');
    protected captureButton = document.createElement('button');
    protected replayButton = document.createElement('button');
    private bookmarkButton = document.createElement('button');
    private modeSelect = document.createElement('select');
    protected input = document.createElement('textarea');
    private hoverEnabled = false;
    private mode = 'watch';
    private configGeneration = 0;
    private interval?: ReturnType<typeof setInterval>;
    private refresh?: ReturnType<typeof setInterval>;
    private dwell?: ReturnType<typeof setTimeout>;
    protected buttons: HTMLButtonElement[] = [];
    protected menuButton = document.createElement('button');
    protected reading?: SpotifyReadingSurface;
    private pauseOnHoverMode = PauseOnHoverMode.disabled;
    private translate = false;
    start() {
        this.host.dataset.saviSpotify = 'true';
        this.host.setAttribute('aria-label', 'Savi Spotify learning');
        const style = document.createElement('style');
        style.textContent = `:host{position:fixed;right:12px;bottom:100px;z-index:2147483500;width:min(370px,calc(100vw - 24px));font:14px/1.5 system-ui;color:#eef3f8}*{box-sizing:border-box}h2,p{margin:0 0 10px}h2{font-size:17px}button,select,textarea{font:inherit;color:inherit;background:#253443;border:1px solid #61748a;border-radius:8px;padding:8px;min-height:40px}button{cursor:pointer}button:hover,button:focus-visible{background:#35526b}button:disabled{opacity:.45;cursor:default}button[aria-pressed=true]{border-color:#84e6c1;background:#1c5348}section{background:#111d29;border:1px solid #536677;border-radius:12px;padding:12px;box-shadow:0 8px 35px #0008;max-height:70vh;overflow:auto}.row{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}.lines{max-height:190px;overflow:auto;display:grid;gap:6px;margin:8px 0}.lines button{font-size:16px;text-align:left;width:100%;white-space:pre-wrap}textarea{width:100%;height:100px;margin-top:8px}small,p{color:#bacbd8}summary{cursor:pointer;padding:8px 0}a{color:#91d4ff}@media(max-width:500px){:host{right:8px;width:calc(100vw - 16px);bottom:88px}section{max-height:65vh}.row{display:grid;grid-template-columns:1fr 1fr}.row>*{width:100%}}`;
        const section = document.createElement('section');
        const toggle = (this.menuButton = this.button('Savi', () => {
            this.body.hidden = !this.body.hidden;
            toggle.setAttribute('aria-expanded', String(!this.body.hidden));
            minimize.hidden = this.body.hidden;
        }));
        const minimize = this.button('×', () => {
            this.body.hidden = true;
            minimize.hidden = true;
            toggle.setAttribute('aria-expanded', 'false');
            toggle.focus();
        });
        minimize.setAttribute('aria-label', 'Minimize Savi');
        minimize.title = 'Minimize';
        minimize.className = 'minimize';
        minimize.hidden = true;
        this.body.hidden = true;
        toggle.setAttribute('aria-expanded', 'false');
        toggle.setAttribute('aria-label', 'Savi learning menu');
        this.heading.textContent = 'Start a song or podcast';
        this.status.setAttribute('role', 'status');
        const actions = document.createElement('div');
        actions.className = 'row';
        for (const mode of ['watch', 'explore', 'listen']) {
            const option = document.createElement('option');
            option.value = mode;
            option.textContent = mode[0].toUpperCase() + mode.slice(1);
            this.modeSelect.append(option);
        }
        this.modeSelect.setAttribute('aria-label', 'Savi immersion mode');
        this.modeSelect.onchange = () => void this.changeMode();
        this.bookmarkButton = this.button('Save selected line', () => void this.save('bookmark'));
        this.replayButton = this.button('Replay line', () => this.replay());
        this.captureButton = this.button('Record audio', () => void this.toggleCapture());
        actions.append(this.modeSelect, this.bookmarkButton, this.replayButton, this.captureButton);
        const reveal = this.button('Reveal / hide text', () => {
            this.list.hidden = !this.list.hidden;
        });
        this.list.className = 'lines';
        const importer = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = 'Add lyrics or a transcript';
        const help = document.createElement('p');
        help.textContent =
            'Open Lyrics or Read along in Spotify first. If unavailable, paste text or import a publisher’s SRT, VTT or LRC file. Plain text has no exact replay timing.';
        this.input.placeholder = 'Paste lyrics, transcript, SRT, VTT or LRC';
        this.input.setAttribute('aria-label', 'Lyrics or transcript');
        const upload = document.createElement('input');
        upload.type = 'file';
        upload.accept = '.srt,.vtt,.lrc,.txt';
        upload.setAttribute('aria-label', 'Import transcript file');
        upload.onchange = () => {
            const file = upload.files?.[0];
            if (file) {
                if (file.size > 500000) {
                    this.notice('Text file is too large (500 KB maximum).');
                    return;
                }
                const id = this.state.identity?.id;
                void file.text().then((text) => {
                    if (this.state.identity?.id === id) {
                        this.input.value = text;
                        this.importText();
                    }
                });
            }
        };
        importer.append(
            summary,
            help,
            this.button('Use visible Spotify text', () => {
                const lines = readSpotifyLines(document),
                    id = this.state.identity?.id;
                if (!id || !lines.length) {
                    this.notice('No visible lyrics or transcript found. Open the Spotify text panel or import a file.');
                    return;
                }
                this.imported.set(id, lines);
                this.confirmedLanguages.set(id, this.lang);
                this.refreshLines();
            }),
            this.input,
            this.button('Use this text', () => this.importText()),
            upload
        );
        const link = document.createElement('a');
        link.href = 'https://savi.tianxiaocao.com';
        link.target = '_blank';
        link.rel = 'noreferrer';
        link.textContent = 'Open your Savi library and review';
        const transcript = document.createElement('details');
        const transcriptTitle = document.createElement('summary');
        transcriptTitle.textContent = 'Browse supplied text';
        transcript.append(transcriptTitle, this.list);
        this.body.append(
            this.heading,
            this.playbackLabel,
            this.textStatus,
            actions,
            reveal,
            transcript,
            importer,
            this.status,
            link
        );
        section.append(toggle, minimize, this.body);
        style.textContent +=
            ':host{width:auto;max-width:calc(100vw - 24px)}section{padding:6px;background:#161f1c;border-color:#ffffff30;border-radius:22px}section>div{width:min(346px,calc(100vw - 50px));padding:12px;max-height:60vh;overflow:auto}section>button{border:0;border-radius:18px;background:transparent;padding:6px 14px;min-height:32px}section>div[hidden],section>button[hidden]{display:none}section>.minimize{float:right;font-size:24px;line-height:1;min-width:36px;min-height:36px;padding:2px 8px}';
        this.root.append(style, section);
        document.body.append(this.host);
        this.reading = new SpotifyReadingSurface(
            () => ({
                playback: this.state,
                lines: this.lines,
                lang: this.lang,
                visible: !this.host.hidden && !this.list.hidden,
                pauseOnHoverMode: this.pauseOnHoverMode,
                account: this.account,
                sourceLang:
                    this.confirmedLanguages.get(this.state.identity?.id ?? '') ||
                    this.providerLanguages.get(this.state.identity?.id ?? '') ||
                    this.lang,
                translationEnabled: this.translate,
                nativeLanguage: this.nativeLanguage,
            }),
            (line) => {
                if (this.selected !== line) this.select(line);
            },
            async (text, sourceLang, targetLang, context) => {
                const response = await this.deps.send({
                    command: 'savi-subtitle-translate',
                    text,
                    sourceLang,
                    targetLang,
                    context,
                });
                return response?.text;
            }
        );
        this.reading.start();
        window.addEventListener('message', this.onText);
        window.postMessage({ type: 'savi-spotify-text-request' }, 'https://open.spotify.com');
        window.addEventListener('pagehide', this.onPageHide);
        window.addEventListener('blur', this.cancelDwell);
        void this.configure();
        this.tick();
        this.interval = setInterval(() => this.tick(), 250);
        this.refresh = setInterval(() => void this.configure(), 60000);
    }
    stop() {
        this.disposed = true;
        this.generation++;
        this.configGeneration++;
        this.cancelDwell();
        clearInterval(this.interval);
        clearInterval(this.refresh);
        this.flush();
        void this.finishCapture();
        for (const event of this.mediaEvents) this.previousMedia?.removeEventListener(event, this.mediaChanged);
        this.reading?.stop();
        this.host.remove();
        window.removeEventListener('message', this.onText);
        window.removeEventListener('pagehide', this.onPageHide);
        window.removeEventListener('blur', this.cancelDwell);
    }
    private button(label: string, action: () => void) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.onclick = action;
        return b;
    }
    protected notice(text: string) {
        this.status.textContent = text;
    }
    private onPageHide = () => {
        this.flush();
        void this.finishCapture();
    };
    protected cancelDwell = () => {
        clearTimeout(this.dwell);
        this.dwell = undefined;
    };
    private mutedByEvent = false;
    readonly onSettingsChanged = (changes: Record<string, { newValue?: unknown }>, area: string) => {
        if (this.disposed || area !== 'local') return;
        const relevant = Object.keys(changes).some(
            (key) =>
                [
                    'saviAccount',
                    'saviRoamingSettings',
                    'saviMutedSites',
                    'activeSettingsProfile',
                    'settingsProfiles',
                ].includes(key) ||
                /^(?:_prof_.*_)?savi(?:SpotifyTranslations|AudioRecording|CaptureEnabled|EncounterRecording)$/.test(key)
        );
        if (!relevant) return;
        if ('saviMutedSites' in changes) {
            const list = changes.saviMutedSites.newValue;
            this.mutedByEvent = Array.isArray(list) && list.includes(location.hostname);
        }
        if (this.mutedByEvent) {
            // A slow or failed settings read must not undo an explicit mute.
            this.configGeneration++;
            this.muteSite();
            return;
        }
        // Invalidate delayed work before the replacement settings arrive.
        this.suspendAutomaticActions();
        void this.configure();
    };
    private muteSite() {
        this.host.hidden = true;
        this.suspendAutomaticActions();
        this.interruptCapture();
    }
    private suspendAutomaticActions() {
        this.enabled = false;
        this.autoCapture = false;
        this.hoverEnabled = false;
        this.cancelDwell();
        this.translate = false;
        this.reading?.update();
    }
    private async configure() {
        if (this.mutedByEvent) return;
        const gen = ++this.configGeneration;
        try {
            const pendingConfig = this.deps.send({ command: 'savi-watch-interest-config' }).catch(() => undefined);
            const settings = await this.deps.settings();
            if (this.disposed || gen !== this.configGeneration) return;
            if (settings.muted) return this.muteSite();
            this.host.hidden = false;
            const config = await pendingConfig;
            if (this.disposed || gen !== this.configGeneration) return;
            if (!config) throw Error('Watch settings unavailable');
            if (this.account !== config.account || this.lang !== settings.lang) {
                this.engaged = 0;
                this.previous = undefined;
                this.seen.clear();
                this.cancelDwell();
                this.generation++;
            }
            this.account = config.account ?? '';
            this.lang = settings.lang;
            this.enabled = settings.enabled && Boolean(this.account) && Boolean(this.lang);
            this.autoCapture = settings.autoCapture === true && Boolean(this.account) && Boolean(this.lang);
            this.pauseOnHoverMode = settings.pauseOnHoverMode ?? PauseOnHoverMode.disabled;
            this.translate = settings.translate === true;
            this.nativeLanguage = settings.nativeLanguage?.trim() ?? '';
            this.hoverEnabled = config.enabled === true;
            this.mode = config.mode ?? 'watch';
            this.modeSelect.value = this.mode;
            this.list.hidden = this.mode === 'listen';
            if (!this.account) this.notice('Sign in to the same Savi account in extension settings.');
            else if (!this.lang) this.notice('Choose your learning language in Savi settings.');
        } catch {
            if (this.disposed || gen !== this.configGeneration) return;
            this.suspendAutomaticActions();
            this.notice('Savi connection unavailable. Text remains readable; retry shortly.');
        }
    }
    private async changeMode() {
        const mode = this.modeSelect.value;
        try {
            const r = await this.deps.send({ command: 'savi-set-immersion-mode', mode });
            if (!r?.ok) throw Error();
            this.mode = mode;
            this.cancelDwell();
            this.list.hidden = mode === 'listen';
        } catch {
            this.modeSelect.value = this.mode;
            this.notice('Could not save mode. Try again.');
        }
    }
    private onText = (event: MessageEvent) => {
        if (
            event.source !== window ||
            event.origin !== 'https://open.spotify.com' ||
            event.data?.type !== 'savi-spotify-text'
        )
            return;
        const { id, lines } = event.data;
        if (!spotifyIdentity(id) || !Array.isArray(lines) || lines.length > 5000) return;
        const valid = lines.filter(
            (l: any) =>
                typeof l.text === 'string' &&
                l.text.length <= 4000 &&
                ((l.timing === 'untimed' && l.start === undefined && l.end === undefined) ||
                    (l.timing === 'timed' &&
                        Number.isSafeInteger(l.start) &&
                        Number.isSafeInteger(l.end) &&
                        l.start >= 0 &&
                        l.end > l.start &&
                        l.end - l.start <= 120000))
        );
        this.provider.set(id, valid);
        if (typeof event.data.language === 'string') this.providerLanguages.set(id, event.data.language);
        if (this.provider.size > 10) this.provider.delete(this.provider.keys().next().value!);
        this.refreshLines();
    };
    private importText() {
        const id = this.state.identity?.id;
        if (!id) {
            this.notice('Start a song or episode before attaching text.');
            return;
        }
        const lines = parseSpotifyText(this.input.value);
        if (!lines.length) {
            this.notice('No valid text found. Check the file and its timestamps.');
            return;
        }
        this.imported.set(id, lines);
        this.confirmedLanguages.set(id, this.lang);
        this.cancelDwell();
        this.refreshLines();
        this.notice('Text attached to this song or episode in this tab. Save selected lines to keep them in Savi.');
    }
    protected refreshLines() {
        const id = this.state.identity?.id;
        const next = id ? (this.imported.get(id) ?? this.provider.get(id) ?? this.nativeLines) : [];
        if (JSON.stringify(next) === JSON.stringify(this.lines)) return;
        this.cancelDwell();
        this.lines = next;
        this.selected = undefined;
        this.followedPosition = undefined;
        this.renderLines();
    }
    protected renderLines() {
        this.list.replaceChildren();
        this.buttons = [];
        for (const line of this.lines) {
            const b = this.button(line.text, () => void this.select(line));
            b.setAttribute('aria-label', `Select line: ${line.text}`);
            b.onmouseenter = () => {
                if (!this.state.playing) this.select(line);
            };
            b.onmouseleave = this.cancelDwell;
            this.buttons.push(b);
            this.list.append(b);
        }
        this.textStatus.textContent = this.lines.length
            ? `${this.lines.length} lines · ${this.lines.filter((l) => l.timing === 'timed').length} timed · ${this.imported.has(this.state.identity?.id ?? '') ? 'imported text' : 'Spotify text'}`
            : 'No lyrics or transcript available yet. Open Spotify Lyrics / Read along, or add text below.';
    }
    private select(line: SpotifyLine) {
        this.followedPosition = this.state.positionMs;
        if (this.selected === line) {
            this.arm(line);
            return;
        }
        this.cancelDwell();
        this.selected = line;
        this.buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(this.lines[i] === line)));
        this.updateBookmarkButton();
        this.arm(line);
    }
    protected updateBookmarkButton() {
        this.bookmarkButton.disabled = !this.selected || !this.account;
        this.bookmarkButton.title = this.selected?.timing === 'untimed' ? 'Save this line for text review.' : '';
    }
    private arm(line: SpotifyLine) {
        this.cancelDwell();
        if (
            this.mode !== 'explore' ||
            !this.hoverEnabled ||
            !this.account ||
            this.state.playing ||
            !document.hasFocus()
        )
            return;
        if (
            line.timing === 'timed' &&
            (this.state.positionMs === undefined ||
                this.state.positionMs < line.start! ||
                this.state.positionMs >= line.end!)
        )
            return;
        const textLang =
            this.confirmedLanguages.get(this.state.identity?.id ?? '') ??
            this.providerLanguages.get(this.state.identity?.id ?? '');
        if (textLang && textLang.split('-')[0] !== this.lang.split('-')[0]) return;
        const gen = this.generation,
            id = this.state.identity?.id,
            position = this.state.positionMs;
        this.dwell = setTimeout(() => {
            if (
                gen !== this.generation ||
                id !== this.state.identity?.id ||
                this.state.playing ||
                this.mode !== 'explore' ||
                !this.hoverEnabled ||
                !document.hasFocus() ||
                this.selected !== line ||
                this.state.positionMs !== position
            )
                return;
            void this.save('hover');
        }, 1500);
    }
    private async save(kind: 'hover' | 'bookmark') {
        const line = this.selected,
            identity = this.state.identity;
        if (!line || !identity || !this.account) return;
        const account = this.account,
            key = `${account}:${identity.id}:${line.timing}:${line.start ?? line.text}`;
        if (kind === 'hover' && this.seen.has(key)) return;
        const item = {
            lang: this.lang,
            episodeId: identity.id,
            show: this.state.show,
            episodeTitle: this.state.title,
            lineStartMs: line.start ?? 0,
            lineEndMs: line.end ?? 0,
            lineText: line.text,
            textTiming: line.timing,
            kind,
            dwellMs: kind === 'hover' ? 1500 : 0,
            context: this.lines
                .slice(Math.max(0, this.lines.indexOf(line) - 2), this.lines.indexOf(line) + 3)
                .filter((l) => l !== line)
                .slice(0, 4)
                .map((l) => l.text.slice(0, 1000)),
        };
        try {
            const result = await this.deps.send({ command: 'savi-save-watch-interest', account, item });
            if (result?.ok) {
                this.seen.add(key);
                this.notice(
                    kind === 'hover'
                        ? 'Interest saved locally; knowledge-aware selection will sync to Savi.'
                        : 'Line saved locally; open Savi to review it after sync.'
                );
            } else this.notice('Could not save. Check the Savi account and try again.');
        } catch {
            this.notice('Could not save. Try again.');
        }
    }
    private replay() {
        if (this.selected?.timing !== 'timed' || !this.state.media) return;
        try {
            this.replayUntil = { id: this.state.identity!.id, end: this.selected.end! };
            const media = this.state.media;
            const start = this.selected.start! / 1000;
            if (!media.replay) media.currentTime = start;
            void (media.replay ? media.replay(start) : media.play()).catch(() =>
                this.notice('Spotify could not replay. Use its playback controls.')
            );
        } catch {
            this.notice('Seeking is unavailable for this item.');
        }
    }
}
