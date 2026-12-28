import { build } from 'esbuild';
await build({
    entryPoints: ['qa/spotify/fixture.ts'],
    bundle: true,
    outfile: 'qa/spotify/fixture.js',
    platform: 'browser',
});
