import TabRegistry from '@/services/tab-registry';
import { Asbplayer } from '@/services/tab-registry';
import {
    CopySubtitleMessage,
    ExtensionToAsbPlayerCommand,
    ExtensionToVideoCommand,
    Message,
    PostMineAction,
    TakeScreenshotMessage,
    ToggleRecordingMessage,
    ToggleVideoSelectMessage,
} from '@/lib';
import { SaviCommand } from '@/savi/messages';
import { requestStartWithFeedback } from '@/savi/capture/request-start';

/** Ask a tab to start capturing, and say so on the page when no frame could take
 *  it. `savi-request-start` is broadcast to every frame and only the frame with
 *  a loaded subtitle track answers, so "no response" means nothing could act —
 *  which used to be a completely silent no-op. See savi/request-start.ts. */
const saviRequestStart = (tabId: number) =>
    requestStartWithFeedback(tabId, {
        sendToTab: (id) =>
            browser.tabs.sendMessage(id, {
                sender: 'savi-extension-to-video',
                message: { command: 'savi-request-start' },
            } as SaviCommand<{ command: 'savi-request-start' }>),
        // frameId 0 = top frame only. The request is broadcast tab-wide; the
        // notice must not be, or a page with N frames stacks N toasts.
        notifyTopFrame: (id, text) =>
            browser.tabs.sendMessage(
                id,
                {
                    sender: 'savi-extension-to-video',
                    message: { command: 'savi-notify', text },
                } as SaviCommand<{ command: 'savi-notify'; text: string }>,
                { frameId: 0 }
            ),
    });

export function installMediaCommands(tabRegistry: TabRegistry) {
    browser.runtime.onInstalled.addListener(() => {
        browser.contextMenus?.create({
            id: 'load-subtitles',
            title: browser.i18n.getMessage('contextMenuLoadSubtitles'),
            contexts: ['page', 'video'],
        });

        browser.contextMenus?.create({
            id: 'mine-subtitle',
            title: browser.i18n.getMessage('contextMenuMineSubtitle'),
            contexts: ['page', 'video'],
        });

        // savi: a context-menu click is one of the gestures that grants the
        // tab-audio permission, so this can start recording from the page.
        browser.contextMenus?.create({
            id: 'savi-record',
            title: 'Start savi recording',
            contexts: ['page', 'video'],
        });
    });

    browser.contextMenus?.onClicked.addListener((info, tab) => {
        if (info.menuItemId === 'savi-record') {
            // The click just granted activeTab for this tab; ask the savi
            // capture controller to start (tabCapture will succeed now).
            if (tab?.id !== undefined) {
                saviRequestStart(tab.id);
            }
            return;
        }
        if (info.menuItemId === 'load-subtitles') {
            const toggleVideoSelectCommand: ExtensionToVideoCommand<ToggleVideoSelectMessage> = {
                sender: 'asbplayer-extension-to-video',
                message: {
                    command: 'toggle-video-select',
                },
            };
            tabRegistry.publishCommandToVideoElementTabs((tab): ExtensionToVideoCommand<Message> | undefined => {
                if (info.pageUrl !== tab.url) {
                    return undefined;
                }

                return toggleVideoSelectCommand;
            });
        } else if (info.menuItemId === 'mine-subtitle') {
            tabRegistry.publishCommandToVideoElements((videoElement): ExtensionToVideoCommand<Message> | undefined => {
                if (info.srcUrl !== undefined && videoElement.src !== info.srcUrl) {
                    return undefined;
                }

                if (info.srcUrl === undefined && info.pageUrl !== videoElement.tab.url) {
                    return undefined;
                }

                const copySubtitleCommand: ExtensionToVideoCommand<CopySubtitleMessage> = {
                    sender: 'asbplayer-extension-to-video',
                    message: {
                        command: 'copy-subtitle',
                        postMineAction: PostMineAction.showAnkiDialog,
                    },
                    src: videoElement.src,
                };
                return copySubtitleCommand;
            });
        }
    });

    browser.commands?.onCommand.addListener((command) => {
        browser.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const validAsbplayer = (asbplayer: Asbplayer) => {
                if (asbplayer.sidePanel) {
                    return false;
                }

                const tab = asbplayer.tab;

                if (tab && tabs.find((t) => t.id === tab.id) === undefined) {
                    return false;
                }

                return true;
            };

            switch (command) {
                case 'copy-subtitle':
                case 'update-last-card':
                case 'update-selected-card':
                case 'export-card':
                case 'copy-subtitle-with-dialog':
                    const postMineAction = postMineActionFromCommand(command);
                    tabRegistry.publishCommandToVideoElements((videoElement) => {
                        if (tabs.find((t) => t.id === videoElement.tab.id) === undefined) {
                            return undefined;
                        }

                        const extensionToVideoCommand: ExtensionToVideoCommand<CopySubtitleMessage> = {
                            sender: 'asbplayer-extension-to-video',
                            message: {
                                command: 'copy-subtitle',
                                postMineAction: postMineAction,
                            },
                            src: videoElement.src,
                        };
                        return extensionToVideoCommand;
                    });

                    tabRegistry.publishCommandToAsbplayers({
                        commandFactory: (asbplayer) => {
                            if (!validAsbplayer(asbplayer)) {
                                return undefined;
                            }

                            const extensionToPlayerCommand: ExtensionToAsbPlayerCommand<CopySubtitleMessage> = {
                                sender: 'asbplayer-extension-to-player',
                                message: {
                                    command: 'copy-subtitle',
                                    postMineAction: postMineAction,
                                },
                                asbplayerId: asbplayer.id,
                            };
                            return extensionToPlayerCommand;
                        },
                    });
                    break;
                case 'toggle-video-select':
                    for (const tab of tabs) {
                        if (typeof tab.id !== 'undefined') {
                            const extensionToVideoCommand: ExtensionToVideoCommand<ToggleVideoSelectMessage> = {
                                sender: 'asbplayer-extension-to-video',
                                message: {
                                    command: 'toggle-video-select',
                                },
                            };
                            browser.tabs.sendMessage(tab.id, extensionToVideoCommand);
                        }
                    }
                    break;
                case 'take-screenshot':
                    tabRegistry.publishCommandToVideoElements((videoElement) => {
                        if (tabs.find((t) => t.id === videoElement.tab.id) === undefined) {
                            return undefined;
                        }

                        const extensionToVideoCommand: ExtensionToVideoCommand<TakeScreenshotMessage> = {
                            sender: 'asbplayer-extension-to-video',
                            message: {
                                command: 'take-screenshot',
                            },
                            src: videoElement.src,
                        };
                        return extensionToVideoCommand;
                    });

                    tabRegistry.publishCommandToAsbplayers({
                        commandFactory: (asbplayer) => {
                            if (!validAsbplayer(asbplayer)) {
                                return undefined;
                            }

                            const extensionToPlayerCommand: ExtensionToAsbPlayerCommand<TakeScreenshotMessage> = {
                                sender: 'asbplayer-extension-to-player',
                                message: {
                                    command: 'take-screenshot',
                                },
                                asbplayerId: asbplayer.id,
                            };
                            return extensionToPlayerCommand;
                        },
                    });
                    break;
                case 'toggle-recording':
                    tabRegistry.publishCommandToVideoElements((videoElement) => {
                        if (tabs.find((t) => t.id === videoElement.tab.id) === undefined) {
                            return undefined;
                        }

                        const extensionToVideoCommand: ExtensionToVideoCommand<ToggleRecordingMessage> = {
                            sender: 'asbplayer-extension-to-video',
                            message: {
                                command: 'toggle-recording',
                            },
                            src: videoElement.src,
                        };
                        return extensionToVideoCommand;
                    });
                    tabRegistry.publishCommandToAsbplayers({
                        commandFactory: (asbplayer) => {
                            if (!validAsbplayer(asbplayer)) {
                                return undefined;
                            }

                            const extensionToPlayerCommand: ExtensionToAsbPlayerCommand<ToggleRecordingMessage> = {
                                sender: 'asbplayer-extension-to-player',
                                message: {
                                    command: 'toggle-recording',
                                },
                                asbplayerId: asbplayer.id,
                            };
                            return extensionToPlayerCommand;
                        },
                    });
                    break;
                case 'savi-record':
                case 'savi-record-quick': {
                    // The keypress just granted activeTab for this tab; ask the
                    // savi capture controller to start (manually requested), so
                    // tabCapture succeeds without the user clicking the icon.
                    // Both shortcuts (Ctrl+Shift+S and the simpler ⌃R/Alt+R) run
                    // this same path — either gesture grants the audio permission.
                    const tabId = tabs[0]?.id;
                    if (tabId !== undefined) {
                        saviRequestStart(tabId);
                    }
                    break;
                }
                default:
                    throw new Error('Unknown command ' + command);
            }
        });
    });

    function postMineActionFromCommand(command: string) {
        switch (command) {
            case 'copy-subtitle':
                return PostMineAction.none;
            case 'copy-subtitle-with-dialog':
                return PostMineAction.showAnkiDialog;
            case 'update-last-card':
                return PostMineAction.updateLastCard;
            case 'update-selected-card':
                return PostMineAction.showUpdateCardDialog;
            case 'export-card':
                return PostMineAction.exportCard;
            default:
                throw new Error('Cannot determine post mine action for unknown command ' + command);
        }
    }
}
