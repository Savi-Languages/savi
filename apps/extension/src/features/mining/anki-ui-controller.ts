import { storedAccount } from '@/savi/account';
import { clipStorageKeys, watchClipOwner } from '@/savi/capture/clip-profile';
import { capturedSources, type Captures } from '@/savi/capture/clip-media';
import { deriveEpisodeId } from '@/savi/watch-review/episode';
import { clipSession, type Command as ClipCommand, type Stored } from '@/savi/capture/clip-notes';
import { v4 as uuidv4 } from 'uuid';
import {
    ActiveProfileMessage,
    AnkiDialogSettings,
    AnkiDialogSettingsMessage,
    AnkiUiBridgeExportedMessage,
    AnkiUiBridgeRerecordMessage,
    AnkiUiBridgeResumeMessage,
    AnkiUiBridgeRewindMessage,
    AnkiUiInitialState,
    AnkiUiResumeState,
    AnkiUiSavedState,
    CardExportedDialogMessage,
    CardUpdatedDialogMessage,
    CopyToClipboardMessage,
    EncodeMp3InServiceWorkerMessage,
    EncodeMp3Message,
    OpenAsbplayerSettingsMessage,
    PostMinePlayback,
    SettingsUpdatedMessage,
    ShowAnkiUiMessage,
    ShowCardSelectUiMessage,
    VideoToExtensionCommand,
} from '@/lib';
import { SettingsProvider } from '@/lib/settings';
import { sourceString } from '@/lib/util';
import Binding from '../../services/binding';
import UiFrame, { uiFrameForPage } from '../../services/ui-frame';
import { ExtensionGlobalStateProvider } from '../../services/extension-global-state-provider';
import { isOnTutorialPage } from '@/services/tutorial';

const globalStateProvider = new ExtensionGlobalStateProvider();

type EditorScope = { id: string; owner?: string; source?: string; media: string; notes: boolean };
type EditorDraft = AnkiUiSavedState & { editorScopeId?: string };
const activeOwner = async () => (await storedAccount().catch(() => undefined))?.userId;
const currentEpisode = () => deriveEpisodeId(window.location.href, document.title);

export default class AnkiUiController {
    private _notes?: ReturnType<typeof clipSession>;
    private _noteSession?: string;
    private _stopWatching?: () => void;
    private _editor?: EditorScope;
    private _opening = 0;
    private _lifetime = 0;
    private readonly frame: UiFrame;

    private fullscreenElement?: Element;
    private activeElement?: Element;
    private focusInListener?: (event: FocusEvent) => void;
    private _settings?: AnkiDialogSettings;
    private _inTutorial: boolean;

    constructor() {
        this.frame = uiFrameForPage('anki');
        this._inTutorial = isOnTutorialPage();
    }

    get settings() {
        return this._settings;
    }

    updateSettings(settings: AnkiDialogSettings, settingsProvider: SettingsProvider) {
        this._settings = settings;

        if (this.frame?.bound) {
            this.frame.client().then(async (client) => {
                const profilesPromise = settingsProvider.profiles();
                const activeProfilePromise = settingsProvider.activeProfile();
                const message: AnkiDialogSettingsMessage = {
                    command: 'settings',
                    settings,
                    profiles: await profilesPromise,
                    activeProfile: (await activeProfilePromise)?.name,
                };
                client.sendMessage(message);
            });
        }
    }

    get showing() {
        return !this.frame.hidden;
    }

    async show(
        context: Binding,
        { subtitle, surroundingSubtitles, image, audio, text, definition, word, customFieldValues }: ShowAnkiUiMessage
    ) {
        if (!this._settings) {
            throw new Error('Unable to show Anki UI because settings are missing.');
        }

        const editor = await this._open(context, undefined, false, { audio, image });
        if (!editor) return;
        const url = context.url(subtitle.start, subtitle.end);

        const state: AnkiUiInitialState = {
            type: 'initial',
            open: true,
            canRerecord: true,
            settings: this._settings,
            source: sourceString(context.subtitleFileName(), subtitle.start),
            url: url,
            subtitle: subtitle,
            surroundingSubtitles: surroundingSubtitles,
            image: image,
            audio: audio,
            dialogRequestedTimestamp: context.video.currentTime * 1000,
            text,
            word,
            definition,
            customFieldValues,
            inTutorial: this._inTutorial,
            ...editor.state,
        };
        editor.client.updateState(state);
    }

    async showCardSelect(
        context: Binding,
        {
            subtitle,
            surroundingSubtitles,
            image,
            audio,
            text,
            definition,
            word,
            customFieldValues,
        }: ShowCardSelectUiMessage
    ) {
        if (!this._settings) {
            throw new Error('Unable to show card select UI because settings are missing.');
        }

        const editor = await this._open(context, undefined, false, { audio, image });
        if (!editor) return;
        const state: AnkiUiInitialState = {
            type: 'initial',
            open: true,
            cardSelectOpen: true,
            canRerecord: true,
            settings: this._settings,
            source: sourceString(context.subtitleFileName(), subtitle.start),
            url: context.url(subtitle.start, subtitle.end),
            subtitle,
            surroundingSubtitles,
            image,
            audio,
            dialogRequestedTimestamp: context.video.currentTime * 1000,
            text,
            word,
            definition,
            customFieldValues,
            inTutorial: this._inTutorial,
            ...editor.state,
        };
        editor.client.updateState(state);
    }

    async showAfterRerecord(context: Binding, uiState: AnkiUiSavedState, interrupted = false) {
        if (!this._settings) {
            throw new Error('Unable to show Anki UI after rerecording because anki settings are undefined');
        }

        const editor = await this._open(context, uiState, interrupted);
        if (!editor) return;
        const state: AnkiUiResumeState = {
            ...uiState,
            type: 'resume',
            open: true,
            canRerecord: true,
            settings: this._settings,
            dialogRequestedTimestamp: context.video.currentTime * 1000,
            inTutorial: this._inTutorial,
            ...editor.state,
        };
        editor.client.updateState(state);
    }

    async showAfterRetakingScreenshot(context: Binding, uiState: AnkiUiSavedState) {
        if (!this._settings) {
            throw new Error('Unable to show Anki UI after retaking screenshot because anki settings are undefined');
        }

        const editor = await this._open(context, uiState);
        if (!editor) return;
        const state: AnkiUiResumeState = {
            ...uiState,
            type: 'resume',
            open: true,
            canRerecord: true,
            settings: this._settings,
            inTutorial: this._inTutorial,
            ...editor.state,
        };
        editor.client.updateState(state);
    }

    async requestRewind(context: Binding) {
        const client = await this._client(context);
        client?.sendMessage({ command: 'rewind' });
    }

    private _prepareShow(context: Binding) {
        if (document.activeElement) {
            this.activeElement = document.activeElement;
        }

        if (document.fullscreenElement) {
            this.fullscreenElement = document.fullscreenElement;
            document.exitFullscreen();
        }

        context.keyBindings.unbind();
        context.subtitleController.forceHideSubtitles = true;
        context.mobileVideoOverlayController.forceHide = true;
    }

    private async _client(context: Binding) {
        const lifetime = this._lifetime;
        this.frame.fetchOptions = {
            videoSrc: context.registeredVideoSrc,
            allowedFetchUrl: this._settings!.ankiConnectUrl,
        };
        this.frame.language = await context.settings.getSingle('language');
        if (lifetime !== this._lifetime) return;
        const isNewClient = await this.frame.bind();
        if (lifetime !== this._lifetime) return;
        const client = await this.frame.client();
        if (lifetime !== this._lifetime) return;

        if (isNewClient) {
            this.focusInListener = (event: FocusEvent) => {
                if (this.frame === undefined || this.frame.hidden) {
                    return;
                }

                // Refocus Anki UI to workaround sites like Netflix that automatically
                // take focus away when hiding video controls
                client.sendMessage({ command: 'focus' });
            };
            window.addEventListener('focusin', this.focusInListener);

            client.onMessage(async (message) => {
                if (lifetime !== this._lifetime) return;
                switch (message.command) {
                    case 'soak-clip': {
                        const { operation, noteSession, messageId } = message as unknown as {
                            operation: ClipCommand;
                            noteSession: string;
                            messageId: string;
                        };
                        const answer =
                            noteSession &&
                            noteSession === this._noteSession &&
                            (await this._notes?.(operation).catch(() => false));
                        client.sendMessage({ messageId, answer });
                        return;
                    }
                    case 'openSettings':
                        const openSettingsCommand: VideoToExtensionCommand<OpenAsbplayerSettingsMessage> = {
                            sender: 'asbplayer-video',
                            message: {
                                command: 'open-asbplayer-settings',
                                tutorial: this._inTutorial,
                            },
                            src: context.registeredVideoSrc,
                        };
                        browser.runtime.sendMessage(openSettingsCommand);
                        return;
                    case 'copy-to-clipboard':
                        const copyToClipboardMessage = message as CopyToClipboardMessage;
                        const copyToClipboardCommand: VideoToExtensionCommand<CopyToClipboardMessage> = {
                            sender: 'asbplayer-video',
                            message: {
                                command: 'copy-to-clipboard',
                                dataUrl: copyToClipboardMessage.dataUrl,
                            },
                            src: context.registeredVideoSrc,
                        };
                        browser.runtime.sendMessage(copyToClipboardCommand);
                        return;
                    case 'encode-mp3':
                        const { base64, messageId, extension } = message as EncodeMp3Message;
                        const encodeMp3Command: VideoToExtensionCommand<EncodeMp3InServiceWorkerMessage> = {
                            sender: 'asbplayer-video',
                            message: {
                                command: 'encode-mp3',
                                base64,
                                extension,
                            },
                            src: context.registeredVideoSrc,
                        };
                        const encodedBase64 = await browser.runtime.sendMessage(encodeMp3Command);
                        client.sendMessage({
                            messageId,
                            base64: encodedBase64,
                        });
                        return;
                    case 'activeProfile':
                        const activeProfileMessage = message as ActiveProfileMessage;
                        context.settings.setActiveProfile(activeProfileMessage.profile).then(() => {
                            const settingsUpdatedCommand: VideoToExtensionCommand<SettingsUpdatedMessage> = {
                                sender: 'asbplayer-video',
                                message: {
                                    command: 'settings-updated',
                                },
                                src: context.registeredVideoSrc,
                            };
                            browser.runtime.sendMessage(settingsUpdatedCommand);
                        });
                        return;
                    case 'dismissedQuickSelectFtue':
                        globalStateProvider.set({ ftueHasSeenAnkiDialogQuickSelectV2: true }).catch(console.error);
                        return;
                    case 'exported':
                        const exportedMessage = message as AnkiUiBridgeExportedMessage;
                        context.settings.set({ lastSelectedAnkiExportMode: exportedMessage.mode }).then(() => {
                            const settingsUpdatedCommand: VideoToExtensionCommand<SettingsUpdatedMessage> = {
                                sender: 'asbplayer-video',
                                message: {
                                    command: 'settings-updated',
                                },
                                src: context.registeredVideoSrc,
                            };
                            browser.runtime.sendMessage(settingsUpdatedCommand);
                        });
                        return;
                    case 'card-updated-dialog':
                        const cardUpdatedDialogCommand: VideoToExtensionCommand<CardUpdatedDialogMessage> = {
                            sender: 'asbplayer-video',
                            message: message as CardUpdatedDialogMessage,
                            src: context.registeredVideoSrc,
                        };
                        browser.runtime.sendMessage(cardUpdatedDialogCommand);
                        return;
                    case 'card-exported-dialog':
                        const cardExportedDialogCommand: VideoToExtensionCommand<CardExportedDialogMessage> = {
                            sender: 'asbplayer-video',
                            message: message as CardExportedDialogMessage,
                            src: context.registeredVideoSrc,
                        };
                        browser.runtime.sendMessage(cardExportedDialogCommand);
                        return;
                }

                context.keyBindings.bind(context);
                context.subtitleController.forceHideSubtitles = false;
                context.mobileVideoOverlayController.forceHide = false;
                this.frame?.hide();

                if (this.fullscreenElement) {
                    this.fullscreenElement.requestFullscreen();
                    this.fullscreenElement = undefined;
                }

                if (this.activeElement) {
                    const activeHtmlElement = this.activeElement as HTMLElement;

                    if (typeof activeHtmlElement.focus === 'function') {
                        activeHtmlElement.focus();
                    }

                    this.activeElement = undefined;
                } else {
                    window.focus();
                }

                switch (message.command) {
                    case 'resume':
                        const resumeMessage = message as AnkiUiBridgeResumeMessage;
                        context.ankiUiSavedState = this._remember(resumeMessage.uiState);

                        if (resumeMessage.cardExported && resumeMessage.uiState.dialogRequestedTimestamp !== 0) {
                            const seekTo = resumeMessage.uiState.dialogRequestedTimestamp / 1000;

                            if (context.video.currentTime !== seekTo) {
                                context.seek(seekTo);
                            }
                        }

                        switch (context.postMinePlayback) {
                            case PostMinePlayback.remember:
                                if (context.wasPlayingBeforeRecordingMedia) {
                                    context.play(true);
                                }
                                break;
                            case PostMinePlayback.play:
                                context.play(true);
                                break;
                            case PostMinePlayback.pause:
                                // already paused, don't need to do anything
                                break;
                        }
                        break;
                    case 'rewind':
                        const rewindMessage = message as AnkiUiBridgeRewindMessage;
                        context.ankiUiSavedState = this._remember(rewindMessage.uiState);
                        context.pause();
                        context.seek(rewindMessage.uiState.subtitle.start / 1000);
                        break;
                    case 'rerecord':
                        const rerecordMessage = message as AnkiUiBridgeRerecordMessage;
                        const draft = this._remember(rerecordMessage.uiState);
                        const opening = this._opening;
                        const sent = await context.rerecord(
                            rerecordMessage.recordStart,
                            rerecordMessage.recordEnd,
                            draft
                        );
                        if (sent === false && draft.editorScopeId && opening === this._opening) {
                            await this.showAfterRerecord(context, draft, true);
                        }
                        break;
                    default:
                        console.error('Unknown message received from bridge: ' + message.command);
                }
            });
        }

        return client;
    }

    private _remember(state: AnkiUiSavedState): EditorDraft {
        // Only an opaque ID travels through screenshot and audio capture.
        return { ...state, editorScopeId: this._editor?.id };
    }

    private _matches(context: Binding, id: string, owner?: string) {
        const editor = this._editor;
        return (
            editor?.id === id &&
            editor.owner === owner &&
            editor.media === context.registeredVideoSrc &&
            editor.source === currentEpisode()
        );
    }

    async canRetake(context: Binding, state: EditorDraft) {
        return !state.editorScopeId || this._matches(context, state.editorScopeId, await activeOwner());
    }

    private async _open(context: Binding, saved?: EditorDraft, interrupted = false, captures: Captures = saved ?? {}) {
        const attempt = ++this._opening;
        const media = context.registeredVideoSrc;
        const source = currentEpisode();
        const owner = await activeOwner();
        if (attempt !== this._opening || source !== currentEpisode() || media !== context.registeredVideoSrc) return;
        if (saved?.editorScopeId && !this._matches(context, saved.editorScopeId, owner)) {
            context.subtitleController.notification('info.error', {
                message: 'Account or video changed. Open the clip again.',
            });
            return;
        }
        // An older Anki snapshot can still reopen, but has no verified Soak owner.
        const notes = !saved || !!(saved.editorScopeId && this._editor?.notes);
        // A failed retake can recover the draft while still paused. If playback
        // has moved on, keep it in the same scoped state as an ordinary rewind.
        const deferRecovery = () => {
            if (!interrupted || !saved) return false;
            if (context.video.paused && !context.video.seeking && !context.recordingMedia) return false;
            context.ankiUiSavedState = saved;
            return true;
        };
        if (deferRecovery()) return;
        if (!interrupted) context.pause();
        const [client, profiles, activeProfile, globalState] = await Promise.all([
            this._client(context),
            context.settings.profiles(),
            context.settings.activeProfile(),
            globalStateProvider.getAll(),
        ]);
        if (!client || attempt !== this._opening) return;
        const latestOwner = await activeOwner();
        if (attempt !== this._opening) return;
        if (owner !== latestOwner || media !== context.registeredVideoSrc || source !== currentEpisode()) {
            this.frame.hide();
            context.subtitleController.notification('info.error', {
                message: 'Account or video changed. Open the clip again.',
            });
            return;
        }

        if (deferRecovery()) return;
        this._editor = { id: uuidv4(), source, media, owner, notes };
        const noteSession = notes && source && owner ? uuidv4() : undefined;
        this._noteSession = noteSession;
        this._notes = undefined;
        this._stopWatching?.();
        this._stopWatching = undefined;
        if (noteSession && owner && source) {
            this._stopWatching = watchClipOwner(owner, () => {
                if (this._noteSession !== noteSession) return;
                if (!this.frame.hidden) {
                    context.keyBindings.bind(context);
                    context.subtitleController.forceHideSubtitles = false;
                    context.mobileVideoOverlayController.forceHide = false;
                }
                context.ankiUiSavedState = undefined;
                this.unbind();
            });
            this._notes = clipSession(
                owner,
                source,
                async () =>
                    (await storedAccount())?.userId === owner &&
                    noteSession === this._noteSession &&
                    !this.frame.hidden &&
                    media === context.registeredVideoSrc &&
                    source === currentEpisode(),
                {
                    get: async (key) => (await browser.storage.local.get(key))[key] as Stored | undefined,
                    keys: clipStorageKeys,
                    write: async (change) => {
                        const result = await browser.runtime.sendMessage({
                            sender: 'savi-video',
                            message: { command: 'savi-write-clip', change },
                        });
                        if (result?.ok !== true) throw Error('Preview again.');
                    },
                },
                capturedSources(captures)
            );
        }
        this._prepareShow(context);
        this.frame.show();
        return {
            client,
            state: {
                noteSession,
                profiles,
                activeProfile: activeProfile?.name,
                ftueHasSeenAnkiDialogQuickSelect: globalState.ftueHasSeenAnkiDialogQuickSelectV2,
            },
        };
    }

    unbind() {
        this._stopWatching?.();
        this._stopWatching = undefined;
        this._opening++;
        this._lifetime++;
        this._editor = undefined;
        this.frame.hide();
        this._noteSession = undefined;
        this._notes = undefined;
        this.frame.unbind();

        if (this.focusInListener) {
            window.removeEventListener('focusin', this.focusInListener);
            this.focusInListener = undefined;
        }
    }
}
