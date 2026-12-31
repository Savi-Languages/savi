// Exercise the actual word panel without an installed extension or a live service.
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const { build } = require('esbuild');
const web = createRequire(path.resolve(__dirname, '../../web/package.json'));
const { chromium } = process.env.PLAYWRIGHT_MODULE ? require(process.env.PLAYWRIGHT_MODULE) : web('@playwright/test');

// Use Chromium's own ruby layout and the real controller dispatch. The
// synthetic runtime only supplies dictionary results and records writes.
async function checkAnnotatedCue(page, width, theme) {
    const source = '<ruby>猫<rp>(</rp><rt>ねこ</rt><rp>)</rp></ruby>が<span id="verb">行く</span>';
    const plain = '猫が行く';
    await page.evaluate(async (source) => {
        const video = document.querySelector('video');
        video.currentTime = 4.5;
        const line = document.createElement('span');
        line.className = 'asbplayer-subtitle-text';
        line.dataset.track = '0';
        line.style.cssText = 'position:fixed;top:45%;left:12%;font-size:30px;color:white';
        line.innerHTML = source;
        document.body.appendChild(line);
        const rows = [500, 4000].map((start) => ({ text: source, start, end: start + 1600, track: 0 }));
        window.writes = [];
        window.queries = [];
        window.browser = {
            runtime: {
                sendMessage: async ({ message }) => {
                    window.queries.push(message);
                    switch (message.command) {
                        case 'savi-tokenize':
                            return { tokens: ['猫', 'が', '行く'].map((text) => ({ text, lemma: text })) };
                        case 'savi-dict':
                            return {
                                entries: [
                                    { kanji: ['行く'], readings: ['いく'], senses: [{ pos: [], glosses: ['to go'] }] },
                                ],
                                kanji: [],
                            };
                        case 'savi-kanji':
                            return { kanji: [] };
                        case 'savi-segment-line':
                            return { ai: false, tokens: [] };
                        default:
                            return { explanation: null };
                    }
                },
            },
        };
        const watch = new window.panelModule.SaviWatchInterest({
            video,
            subtitles: () => rows,
            metadata: () => ({
                episodeId: 'synthetic',
                title: 'A walk through the streets by the old harbour '.repeat(3),
            }),
            send: async (message) => {
                if (message.command === 'savi-watch-interest-config') return { account: 'demo' };
                window.writes.push(message);
                return 'saved';
            },
        });
        watch.start('ja');
        await new Promise((resolve) => setTimeout(resolve, 0));
        const dictionary = new window.panelModule.SaviHoverDictionary(
            () => video,
            () => rows,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            (text) => watch.studySelection(text)
        );
        dictionary.start();
    }, source);
    const verb = page.locator('#verb');
    if (width === 390) await verb.tap();
    else {
        await verb.hover();
        await verb.click();
    }
    const controls = page.getByRole('region', { name: 'Study in Soak' });
    const field = controls.getByRole('textbox');
    assert.equal(await field.inputValue({ timeout: 5000 }), plain);
    assert.match(await controls.innerText(), /ja.*0:04/);
    assert.ok(await controls.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    assert.deepEqual(await page.evaluate(() => window.writes), []);
    const save = controls.getByRole('button', { name: 'Save', exact: true });
    await save.press('Enter');
    await controls.getByText('Saved to Soak.').waitFor({ timeout: 5000 });
    if (process.env.SAVI_QA_OUTPUT)
        await page.screenshot({
            path: path.join(process.env.SAVI_QA_OUTPUT, 'sv90-ruby-' + width + '-' + theme + '.png'),
        });
    await field.selectText();
    await field.dispatchEvent('select');
    await save.click({ timeout: 5000 });
    const { writes, queries, paused, time } = await page.evaluate(() => {
        const video = document.querySelector('video');
        return { writes: window.writes, queries: window.queries, paused: video.paused, time: video.currentTime };
    });
    assert.deepEqual(
        writes.map((m) => [m.action, m.focus, m.phrase]),
        [
            ['save_bookmark', '行く', false],
            ['save_bookmark', plain, true],
        ]
    );
    for (const { item, account } of writes) {
        assert.equal(account, 'demo');
        assert.equal(item.lineStartMs, 4000);
        assert.equal(item.lineEndMs, 5600);
        assert.equal(item.lineText, source);
    }
    assert.deepEqual(
        queries.filter((m) => m.command === 'savi-tokenize').map((m) => m.text),
        [plain]
    );
    assert.ok(
        queries.some(
            (m) => m.command === 'savi-explain-word' && m.offsetUtf16 === 2 && m.term === '行く' && m.text === plain
        )
    );
    assert.equal(time, 4.5);
    assert.equal(paused, true);
}

async function run() {
    const src = path.resolve(__dirname, '../src');
    const bundle = await build({
        stdin: {
            contents: [
                "export { SaviWordPanel } from './savi/lookup/word-panel';",
                "export { SaviHoverDictionary } from './savi/lookup/hover-dict';",
                "export { SaviWatchInterest } from './savi/watch-review/watch-interest';",
            ].join('\n'),
            resolveDir: src,
        },
        alias: { '@': src },
        format: 'iife',
        globalName: 'panelModule',
        bundle: true,
        write: false,
    });
    const browser = await chromium.launch({ headless: true });
    try {
        for (const width of [390, 1280]) {
            const page = await browser.newPage({
                viewport: { width, height: 844 },
                hasTouch: width === 390,
                reducedMotion: 'reduce',
                colorScheme: width === 390 ? 'light' : 'dark',
            });
            const errors = [];
            page.on('pageerror', (e) => errors.push(e.message));
            await page.route('**/*', (route) =>
                route.fulfill({
                    contentType: 'text/html',
                    body: '<html lang="ja"><body style="background:#45516a"><video></video></body></html>',
                })
            );
            await page.goto('http://127.0.0.1/');
            await page.addScriptTag({ content: bundle.outputFiles[0].text });
            await page.evaluate(() => {
                const panel = new window.panelModule.SaviWordPanel();
                window.writes = [];
                const cue = {
                    lang: 'ja',
                    episodeId: 'fixture',
                    episodeTitle: 'The harbour at dusk',
                    show: 'Letters',
                    lineText: '同じ言葉をもう一度。',
                    lineStartMs: 18000,
                    lineEndMs: 21000,
                };
                panel.show({
                    term: '言葉',
                    token: { text: '言葉', lemma: '言葉' },
                    entries: [],
                    kanji: [],
                    study: {
                        cue,
                        apply: async (...args) => {
                            window.writes.push(args);
                            return window.writes.length === 1
                                ? 'offline'
                                : { save_bookmark: 'saved', admit: 'learning', already_known: 'known' }[args[3]];
                        },
                    },
                    onMine: () => {
                        throw Error('Unexpected export');
                    },
                });
                panel.setContext(null, null);
                panel.setExplanation(null);
            });
            const study = page.getByRole('region', { name: 'Study in Soak' });
            const button = (name) => study.getByRole('button', { name, exact: true });
            const status = study.getByRole('status');
            assert.match(await study.innerText(), /The harbour at dusk.*ja.*0:18/);
            assert.deepEqual(await page.evaluate(() => window.writes), []);
            await button('Save').press('Enter');
            await status.getByText(/Reconnect/).waitFor();
            await button('Save').click();
            await status.getByText(/Saved to Soak/).waitFor();
            await button('Start review').click();
            await status.getByText(/In Soak review/).waitFor();
            await button('Mark known').click();
            await status.getByText(/Marked known/).waitFor();
            assert.ok(await button('Start review').isDisabled());
            assert.ok(await button('Save').isDisabled());
            assert.ok(await study.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
            const panelBounds = await page.locator('.savi-word-panel').boundingBox();
            assert.ok(panelBounds.x >= 0 && panelBounds.x + panelBounds.width <= width);
            if (process.env.SAVI_QA_OUTPUT)
                await page.screenshot({
                    path: path.join(process.env.SAVI_QA_OUTPUT, 'sv90-panel-' + width + '.png'),
                });
            const field = study.getByRole('textbox');
            await field.evaluate((el) => {
                el.setSelectionRange(0, 4);
                el.dispatchEvent(new Event('select'));
            });
            await button('Save').dblclick();
            const writes = await page.evaluate(() => window.writes);
            assert.deepEqual(writes[0], writes[1]);
            assert.deepEqual(
                writes.map((w) => w[3]),
                ['save_bookmark', 'save_bookmark', 'admit', 'already_known', 'save_bookmark']
            );
            assert.equal(new Set(writes.map((w) => w[4])).size, 4);
            assert.deepEqual(writes.at(-1).slice(0, 3), ['同じ言葉', '', true]);
            for (const theme of ['light', 'dark']) {
                await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
                await page.reload();
                await page.addScriptTag({ content: bundle.outputFiles[0].text });
                await checkAnnotatedCue(page, width, theme);
                console.log('PASS annotated cue at ' + width + 'px in ' + theme);
            }
            assert.deepEqual(errors, []);
            await page.close();
            console.log('PASS video study panel at ' + width + 'px');
        }
    } finally {
        await browser.close();
    }
}
run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
