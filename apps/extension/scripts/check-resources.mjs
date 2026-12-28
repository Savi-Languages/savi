import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function keys(value, path = []) {
    if (value === null || typeof value !== 'object') return [JSON.stringify(path)];
    return Object.entries(value).flatMap(([name, item]) => keys(item, [...path, name]));
}

export function checkResources(root) {
    const json = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));
    const languages = json('src/supported-languages.json');
    const codes = new Set(languages);
    const locales = readdirSync(join(root, 'public/asbplayer-locales')).filter((f) => f.endsWith('.json'));
    if (codes.size !== languages.length) throw new Error('Duplicate language code');
    for (const code of codes) {
        if (!locales.includes(`${code}.json`)) throw new Error(`Missing bundled locale: ${code}`);
    }
    const expected = keys(json('public/asbplayer-locales/en.json')).sort();
    for (const name of locales) {
        const code = name.slice(0, -5);
        if (!codes.has(code)) throw new Error(`${code} missing from extension config`);
        const actual = keys(json(`public/asbplayer-locales/${name}`)).sort();
        if (actual.length !== expected.length || actual.some((key, i) => key !== expected[i])) {
            throw new Error(`${name} has mismatching translation keys`);
        }
    }

    const { pages } = json('src/pages.json');
    const scripts = new Set();
    for (const { pageScript } of pages) {
        if (pageScript == null) continue;
        if (!/^[\w.-]+\.js$/.test(pageScript)) throw new Error(`Invalid page script: ${pageScript}`);
        const source = pageScript.replace(/\.js$/, '.ts');
        if (!existsSync(join(root, 'src/entrypoints', source))) {
            throw new Error(`Missing page script: ${source}`);
        }
        scripts.add(pageScript);
    }
    if (!scripts.size) throw new Error('No pageScript entries in pages.json');
    return { locales: locales.length, keys: expected.length, scripts: [...scripts] };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const result = checkResources(fileURLToPath(new URL('../', import.meta.url)));
    console.log(`Verified ${result.locales} locales, ${result.keys} keys and ${result.scripts.length} page scripts`);
}
