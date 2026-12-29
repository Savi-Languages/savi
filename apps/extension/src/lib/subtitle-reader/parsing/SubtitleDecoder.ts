import { XMLParser } from 'fast-xml-parser';
import { SubtitleHtml, Token } from '@/lib';
import DOMPurify from 'dompurify';
import {
    type TextFilter,
    type SubtitleNode,
    netflixRubyBaseMarker,
    netflixRubyBaseRegex,
    netflixRubyReadingRegex,
    helperElement,
    netflixRubyRegex,
} from './text';

export abstract class SubtitleDecoder {
    private readonly _textFilter?: TextFilter;
    private readonly _removeXml: boolean;
    protected readonly _convertNetflixRuby: boolean;
    private readonly _pgsWorkerFactory: () => Promise<Worker>;
    private xmlParser?: XMLParser;

    constructor({
        regexFilter,
        regexFilterTextReplacement,
        subtitleHtml,
        convertNetflixRuby,
        pgsParserWorkerFactory: pgsWorkerFactory,
    }: {
        regexFilter: string;
        regexFilterTextReplacement: string;
        subtitleHtml: SubtitleHtml;
        convertNetflixRuby: boolean;
        pgsParserWorkerFactory: () => Promise<Worker>;
    }) {
        let regex: RegExp | undefined;

        try {
            regex = regexFilter.trim() === '' ? undefined : new RegExp(regexFilter, 'gv');
        } catch (e) {
            regex = undefined;
        }

        if (regex === undefined) {
            this._textFilter = undefined;
        } else {
            this._textFilter = { regex, replacement: regexFilterTextReplacement };
        }

        this._removeXml = subtitleHtml === SubtitleHtml.remove;
        this._convertNetflixRuby = convertNetflixRuby;

        this._pgsWorkerFactory = pgsWorkerFactory;
    }

    protected _parsePgs(file: File, track: number): Promise<SubtitleNode[]> {
        const subtitles: SubtitleNode[] = [];
        return new Promise(async (resolve, reject) => {
            const worker = await this._pgsWorkerFactory();
            worker.onmessage = async (e) => {
                switch (e.data.command) {
                    case 'subtitle':
                        const subtitle = { ...e.data.subtitle, track };
                        const imageBlob = e.data.imageBlob;
                        subtitle.textImage.dataUrl = await this._blobToDataUrl(imageBlob);
                        subtitles.push(subtitle);
                        break;
                    case 'finished':
                        worker.terminate();
                        resolve(subtitles);
                        break;
                    case 'error':
                        worker.terminate();
                        reject(e.data.error);
                        break;
                }
            };
            worker.onerror = (e) => {
                const error = e?.error ?? new Error('PGS decoding failed: ' + e?.message);
                reject(error);
                worker.terminate();
            };
            const canvas = document.createElement('canvas');

            // transferControlToOffscreen is not in lib.dom.d.ts
            // @ts-ignore
            const offscreenCanvas = canvas.transferControlToOffscreen();

            // Node ReadableStream clashes with web ReadableStream
            const fileStream = (await file.stream()) as unknown as ReadableStream;
            worker.postMessage({ fileStream, canvas: offscreenCanvas }, [fileStream, offscreenCanvas]);
        });
    }

    private _blobToDataUrl(blob: Blob) {
        return new Promise((resolve, reject) => {
            var reader = new FileReader();
            reader.readAsDataURL(blob);
            reader.onloadend = () => {
                resolve(reader.result);
            };
        });
    }
    protected _parseTtmlTimestamp(timestamp: string, tickRate?: number) {
        // Tick-based time (e.g. IMSC 1.1): "<ticks>t" resolved against ttp:tickRate.
        const tickMatch = /^([0-9]+(?:\.[0-9]+)?)t$/.exec(timestamp);

        if (tickMatch) {
            const ticks = parseFloat(tickMatch[1]);
            // Without a tick rate the value is unparseable, so let the caller drop it.
            return tickRate && tickRate > 0 ? Math.floor((ticks / tickRate) * 1000) : NaN;
        }

        // Offset time with a metric unit, e.g. "1234ms", "12.5s", "90m", "1h".
        const offsetMatch = /^([0-9]+(?:\.[0-9]+)?)(h|m|s|ms)$/.exec(timestamp);

        if (offsetMatch) {
            const value = parseFloat(offsetMatch[1]);

            switch (offsetMatch[2]) {
                case 'h':
                    return Math.floor(value * 3600000);
                case 'm':
                    return Math.floor(value * 60000);
                case 's':
                    return Math.floor(value * 1000);
                case 'ms':
                    return Math.floor(value);
            }
        }

        // Clock time: [[HH:]MM:]SS[.mmm]
        const parts = timestamp.split(':');
        const milliseconds = Math.floor(parseFloat(parts[parts.length - 1]) * 1000);
        const minutes = parts.length < 2 ? 0 : Number(parts[parts.length - 2]);
        const hours = parts.length < 3 ? 0 : Number(parts[parts.length - 3]);

        return milliseconds + minutes * 60000 + hours * 3600000;
    }

    // Parses the Netflix IMSC 1.1 (TTML) shape seen in subtitle downloads: tick-based
    // timestamps resolved against ttp:tickRate, and furigana as tts:ruby styles
    // (a container span wrapping a base span and a text span).
    protected _parseNetflixImsc(text: string, track: number): SubtitleNode[] {
        const parameterNamespace = 'http://www.w3.org/ns/ttml#parameter';
        const stylingNamespace = 'http://www.w3.org/ns/ttml#styling';
        const doc = new DOMParser().parseFromString(text, 'application/xml');
        const root = doc.documentElement;

        // Resolve namespaced attributes by URI, falling back to the conventional prefix.
        const tickRateAttribute =
            root.getAttributeNS(parameterNamespace, 'tickRate') ?? root.getAttribute('ttp:tickRate');
        const tickRate = Number(tickRateAttribute ?? '') || undefined;

        // Map each style id to its ruby role (container/base/text), where defined.
        const rubyRoleByStyleId: { [id: string]: string } = {};

        for (const style of Array.from(doc.getElementsByTagNameNS('*', 'style'))) {
            const id = style.getAttribute('xml:id');
            const role = style.getAttributeNS(stylingNamespace, 'ruby') ?? style.getAttribute('tts:ruby');

            if (id !== null && role !== null) {
                rubyRoleByStyleId[id] = role;
            }
        }

        // A style attribute may list several style ids, so use the first ruby one.
        const rubyRoleOf = (element: Element) => {
            const styleRef = element.getAttribute('style');

            if (styleRef === null) {
                return undefined;
            }

            for (const id of styleRef.trim().split(/\s+/)) {
                const role = rubyRoleByStyleId[id];

                if (role !== undefined) {
                    return role;
                }
            }

            return undefined;
        };

        const subtitles: SubtitleNode[] = [];

        // Collect every <p> regardless of how many <div>s the body splits them across.
        for (const paragraph of Array.from(doc.getElementsByTagNameNS('*', 'p'))) {
            const begin = paragraph.getAttribute('begin');
            const end = paragraph.getAttribute('end');
            const dur = paragraph.getAttribute('dur');

            if (begin === null || (end === null && dur === null)) {
                continue;
            }

            const start = this._parseTtmlTimestamp(begin, tickRate);
            const stop =
                end !== null
                    ? this._parseTtmlTimestamp(end, tickRate)
                    : start + this._parseTtmlTimestamp(dur!, tickRate);

            // Skip cues whose timestamps did not parse to a finite number.
            if (!Number.isFinite(start) || !Number.isFinite(stop)) {
                continue;
            }

            subtitles.push({
                start,
                end: stop,
                text: this._filterText(this._imscParagraphText(paragraph, rubyRoleOf)),
                track,
            });
        }

        return subtitles;
    }

    // Flattens an IMSC <p> to text. Furigana renders inline as base(reading)
    // so the existing _convertNetflixRubyToHtml pass tokenizes it.
    private _imscParagraphText(node: Node, rubyRoleOf: (element: Element) => string | undefined): string {
        let text = '';

        for (const child of Array.from(node.childNodes)) {
            if (child.nodeType === Node.TEXT_NODE) {
                text += child.nodeValue ?? '';
            } else if (child.nodeType === Node.ELEMENT_NODE) {
                const element = child as Element;
                const tag = this._dropTagNamespace(element.tagName).toLowerCase();

                if (tag === 'br') {
                    text += '\n';
                } else if (rubyRoleOf(element) === 'container') {
                    text += this._imscRubyText(element, rubyRoleOf);
                } else {
                    text += this._imscParagraphText(element, rubyRoleOf);
                }
            }
        }

        return text;
    }

    private _imscRubyText(container: Element, rubyRoleOf: (element: Element) => string | undefined): string {
        let base = '';
        let reading = '';

        for (const child of Array.from(container.childNodes)) {
            if (child.nodeType === Node.TEXT_NODE) {
                base += child.nodeValue ?? '';
            } else if (child.nodeType === Node.ELEMENT_NODE) {
                const element = child as Element;

                if (rubyRoleOf(element) === 'text') {
                    reading += element.textContent ?? '';
                } else {
                    base += this._imscParagraphText(element, rubyRoleOf);
                }
            }
        }

        reading = reading.trim();

        if (reading.length === 0) {
            return base;
        }

        // Fence the base from any preceding CJK so tokenization binds the reading to this
        // base alone. Only when the shared regex is sure to match, so the marker is consumed.
        if (this._convertNetflixRuby && this._rubyBaseIsFenceable(base, reading)) {
            return `${netflixRubyBaseMarker}${base}(${reading})`;
        }

        return `${base}(${reading})`;
    }

    private _rubyBaseIsFenceable(base: string, reading: string): boolean {
        return netflixRubyBaseRegex.test(base) && netflixRubyReadingRegex.test(reading);
    }

    protected _xmlNodePath(parent: Element, path: string[]): Element[] {
        if (path.length === 0) {
            const children: Element[] = [];

            for (let i = 0; i < parent.children.length; ++i) {
                const node = parent.children[i];
                children.push(node);
            }

            return children;
        }

        for (let i = 0; i < parent.children.length; ++i) {
            const node = parent.children[i];
            const tag = this._dropTagNamespace(node.tagName);

            if (tag === path[0]) {
                return this._xmlNodePath(node, path.slice(1));
            }
        }

        throw new Error('Failied to parse XML path');
    }

    private _dropTagNamespace(tag: string) {
        const colonIndex = tag.lastIndexOf(':');

        if (colonIndex !== -1) {
            return tag.substring(colonIndex + 1);
        }

        return tag;
    }

    protected _fixRTL(line: string): string {
        const index1 = line.indexOf('&lrm;');
        const index2 = line.indexOf('&rlm;');
        let newLine = '';

        if (index1 > -1) {
            newLine = line.substring(0, index1) + '\u202a' + line.substring(index1 + 5) + '\u202c';
            return this._fixRTL(newLine);
        } else if (index2 > -1) {
            newLine = line.substring(0, index2) + '\u202b' + line.substring(index2 + 5) + '\u202c';
            return this._fixRTL(newLine);
        }

        return line;
    }

    protected _decodeHTML(text: string): string {
        helperElement.innerHTML = text;

        const rubyTextElements = [...helperElement.getElementsByTagName('rt')];
        for (const rubyTextElement of rubyTextElements) {
            rubyTextElement.remove();
        }

        return helperElement.textContent ?? helperElement.innerText;
    }

    protected _convertNetflixRubyToHtml(node: SubtitleNode) {
        if (!node.text) {
            return;
        }

        const tokens: Token[] = [];
        let currentLengthChangeDueToStringReplacement = 0;
        node.text = node.text.replace(netflixRubyRegex, (_match, base, reading, offset) => {
            const adjustedOffset = offset + currentLengthChangeDueToStringReplacement;
            tokens.push({
                pos: [adjustedOffset, adjustedOffset + base.length],
                readings: [{ pos: [0, base.length], reading }],
                states: [],
            });
            currentLengthChangeDueToStringReplacement += base.length - _match.length;
            return base;
        });
        if (tokens.length > 0) {
            node.tokenization = { tokens };
        }
    }

    protected _xmlParser() {
        if (this.xmlParser === undefined) {
            this.xmlParser = new XMLParser({
                ignoreAttributes: false,
                trimValues: false,
                parseTagValue: false,
                parseAttributeValue: false,
            });
        }

        return this.xmlParser;
    }

    protected _filterText(text: string): string {
        text = DOMPurify.sanitize(text);
        text =
            this._textFilter === undefined
                ? text
                : text.replace(this._textFilter.regex, this._textFilter.replacement).trim();

        if (this._removeXml) {
            text = this._decodeHTML(text);
        }

        return text;
    }
}
