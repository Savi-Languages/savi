import {
    Command,
    ExtensionToAsbPlayerCommandTabsCommand,
    ExtensionToVideoCommand,
    Message,
    MessageWithId,
} from '@/lib';
import { v4 as uuidv4 } from 'uuid';
import { TabState } from './tabs/TabState';
import type { Asbplayer, VideoElement, SlimTab } from './tabs/models';
export { type Asbplayer, type VideoElement } from './tabs/models';

export default class TabRegistry extends TabState {
    async publishTabsToAsbplayers() {
        const tabsCommand: ExtensionToAsbPlayerCommandTabsCommand = {
            sender: 'asbplayer-extension-to-player',
            message: {
                command: 'tabs',
                tabs: await this.activeVideoElements(),
                asbplayers: await this.asbplayerInstances(),
                ackRequested: true,
            },
        };

        await this.publishCommandToAsbplayers({
            commandFactory: (asbplayer) => (asbplayer.videoPlayer ? undefined : tabsCommand),
        });
    }

    async publishCommandToAsbplayers<T extends Message>({
        asbplayerId,
        commandFactory,
    }: {
        commandFactory: (asbplayer: Asbplayer) => Command<T> | undefined;
        asbplayerId?: string;
    }) {
        const asbplayers = await this._asbplayers();

        if (asbplayerId !== undefined) {
            if (asbplayerId in asbplayers) {
                const asbplayer = asbplayers[asbplayerId];
                const command = commandFactory(asbplayer);

                if (command !== undefined) {
                    await this._sendCommand(asbplayers[asbplayerId], command);
                }
            }
        } else {
            for (const id in asbplayers) {
                const asbplayer = asbplayers[id];
                const command = commandFactory(asbplayer);

                if (command !== undefined) {
                    await this._sendCommand(asbplayer, command);
                }
            }
        }
    }

    // Publishes a command carrying a messageId to asbplayer instance(s) and awaits a response
    async publishCommandToAsbplayersAndAwaitResponse<T extends MessageWithId, R extends MessageWithId>({
        asbplayerId,
        commandFactory,
        responseCommand,
        timeoutMs = 5000,
    }: {
        commandFactory: (asbplayer: Asbplayer, messageId: string) => Command<T> | undefined;
        responseCommand: string;
        asbplayerId?: string;
        timeoutMs?: number;
    }): Promise<R | undefined> {
        const messageId = uuidv4();

        return new Promise<R | undefined>((resolve) => {
            let timeout: ReturnType<typeof setTimeout>;

            const listener = (request: any) => {
                if (
                    request?.sender === 'asbplayerv2' &&
                    request.message?.command === responseCommand &&
                    request.message.messageId === messageId
                ) {
                    clearTimeout(timeout);
                    browser.runtime.onMessage.removeListener(listener);
                    resolve(request.message as R);
                }
            };

            timeout = setTimeout(() => {
                browser.runtime.onMessage.removeListener(listener);
                resolve(undefined);
            }, timeoutMs);

            browser.runtime.onMessage.addListener(listener);
            this.publishCommandToAsbplayers({
                asbplayerId,
                commandFactory: (asbplayer) => commandFactory(asbplayer, messageId),
            });
        });
    }

    private async _sendCommand<T extends Message>(asbplayer: Asbplayer, command: Command<T>) {
        try {
            if (asbplayer.tab?.id !== undefined) {
                await browser.tabs.sendMessage(asbplayer.tab.id, command);
            } else if (asbplayer.sidePanel) {
                await browser.runtime.sendMessage(command);
            }
        } catch (e) {
            // Swallow as this usually only indicates that the tab is not an asbplayer tab
        }
    }

    async publishCommandToVideoElements<T extends Message>(
        commandFactory: (videoElement: VideoElement) => ExtensionToVideoCommand<T> | undefined
    ) {
        const videoElements = await this._videoElements();

        for (const id in videoElements) {
            const videoElement = videoElements[id];
            const tabId = videoElement.tab.id;

            if (typeof tabId !== 'undefined') {
                const command = commandFactory(videoElement);

                if (command !== undefined) {
                    browser.tabs.sendMessage(tabId, command);
                }
            }
        }
    }

    async publishCommandToVideoElementTabs<T extends Message>(
        commandFactory: (tab: SlimTab) => ExtensionToVideoCommand<T> | undefined
    ) {
        const videoElements = await this._videoElements();
        const tabs: SlimTab[] = [];

        for (const v of Object.values(videoElements)) {
            if (tabs.find((t) => t.id === v.tab.id) === undefined) {
                tabs.push(v.tab);
            }
        }

        if (tabs.length > 0) {
            for (const tab of tabs) {
                const command = commandFactory(tab);

                if (command !== undefined) {
                    browser.tabs.sendMessage(tab.id, command);
                }
            }
        }
    }

    async findAsbplayer({
        filter,
        allowTabCreation,
    }: {
        filter?: (asbplayer: Asbplayer) => boolean;
        allowTabCreation: boolean;
    }): Promise<string | undefined> {
        let chosenAsbplayerId = null;
        const now = Date.now();
        let min = null;

        const asbplayers = await this._asbplayers();
        let asbplayerTabCount = 0;

        for (const id in asbplayers) {
            const asbplayer = asbplayers[id];

            if (!asbplayer.sidePanel) {
                ++asbplayerTabCount;
            }

            if (filter === undefined || filter(asbplayer)) {
                const elapsed = now - asbplayer.timestamp;

                if (min === null || elapsed < min) {
                    min = elapsed;
                    chosenAsbplayerId = asbplayer.id;
                }
            }
        }

        if (chosenAsbplayerId) {
            return chosenAsbplayerId;
        }

        if (allowTabCreation) {
            return new Promise(async (resolve, reject) => {
                if (asbplayerTabCount === 0) {
                    await this._createNewTab();
                }

                this._anyAsbplayerTab(resolve, reject, 0, 10, filter);
            });
        }

        return undefined;
    }

    async findAsbplayerTab({ filter }: { filter?: (asbplayer: Asbplayer) => boolean }): Promise<SlimTab | undefined> {
        let chosenTab: SlimTab | undefined;
        let min: number | null = null;
        const now = Date.now();
        const asbplayers = await this._asbplayers();

        for (const asbplayer of Object.values(asbplayers)) {
            if (!asbplayer.tab) continue;
            if (filter !== undefined && !filter(asbplayer)) continue;
            const elapsed = now - asbplayer.timestamp;
            if (min === null || elapsed < min) {
                min = elapsed;
                chosenTab = asbplayer.tab;
            }
        }

        return chosenTab;
    }

    async _createNewTab() {
        return new Promise<Browser.tabs.Tab>(async (resolve, reject) => {
            const activeTabs = await browser.tabs.query({ active: true });
            const activeTabIndex = !activeTabs || activeTabs.length === 0 ? undefined : activeTabs[0].index + 1;
            browser.tabs.create(
                {
                    active: false,
                    url: await this._settings.getSingle('streamingAppUrl'),
                    index: activeTabIndex,
                },
                resolve
            );
        });
    }

    async _anyAsbplayerTab(
        resolve: (value: string | PromiseLike<string>) => void,
        reject: (reason?: any) => void,
        attempt: number,
        maxAttempts: number,
        filter?: (asbplayer: Asbplayer) => boolean
    ) {
        if (attempt >= maxAttempts) {
            reject(new Error('Could not find or create an asbplayer tab'));
            return;
        }

        const asbplayers = await this._asbplayers();

        for (const id in asbplayers) {
            if (filter === undefined || filter(asbplayers[id])) {
                resolve(id);
                return;
            }
        }

        setTimeout(() => this._anyAsbplayerTab(resolve, reject, attempt + 1, maxAttempts, filter), 1000);
    }

    async focusTabForMediaId(mediaId: string) {
        if (!mediaId) {
            return;
        }
        try {
            const videoElements = await this.activeVideoElements();
            let tabId = videoElements.find((videoElement) => videoElement.src === mediaId)?.id;
            if (tabId === undefined) {
                tabId = (await this.findAsbplayerTab({ filter: (asbplayer) => asbplayer.id === mediaId }))?.id;
            }
            if (tabId === undefined) return;

            const targetTab = await browser.tabs.get(tabId);
            if (targetTab.windowId !== undefined) {
                const targetWindow = await browser.windows.get(targetTab.windowId);
                if (!targetWindow.focused) {
                    await browser.windows.update(targetTab.windowId, { focused: true });
                }
            }
            if (!targetTab.active) {
                await browser.tabs.update(tabId, { active: true });
            }
        } catch {
            // Best effort only
        }
    }
}
