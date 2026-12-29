// Exercise the actual word panel without an installed extension or a live service.
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const { build } = require('esbuild');
const web = createRequire(path.resolve(__dirname, '../../web/package.json'));
const { chromium } = process.env.PLAYWRIGHT_MODULE
    ? require(process.env.PLAYWRIGHT_MODULE)
    : web('@playwright/test');

async function run() {
    const src = path.resolve(__dirname, '../src');
    const bundle = await build({
        entryPoints: [path.join(src, 'savi/lookup/word-panel.ts')],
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
