# Browser extension

[apps/extension](../../apps/extension) is the `@savi/extension`
workspace. It includes the side-panel player.
Start work here for changes spanning the daemon, cloud, app and extension.
Use one branch and one pull request for a coordinated change.

See the [user guide](../browser-extension/guide.md) for capture, playback and
optional integrations. The [design reference](../browser-extension/design/savi-extension-redesign.md)
includes the extension screenshots.

## Develop

Use Node 22 and the pnpm version in the root package. Install the Savi
workspace and run WXT from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm extension dev
```

WXT starts a dedicated developer browser profile. For a local Chrome build,
run `pnpm extension build` and load `apps/extension/.output/chrome-mv3`
as an unpacked extension. The patch for lamejs lives in
`apps/extension/patches` and is registered in the root pnpm workspace.

## Verify and package

```sh
pnpm extension test
pnpm extension typecheck
pnpm extension build
node scripts/extension-manifest.mjs
```

For the browser smoke test, install Chromium with
`pnpm --filter @savi/web exec playwright install chromium`. After building
the Chrome extension, run `node scripts/extension-browser.mjs` from the
repository root. It uses a temporary profile to check the streaming site
icons, settings export and import, popup preferences, study panel and
tutorial playback. A separate browser runs the Spotify fixture with
synthetic audio and dictionary responses. Neither check needs a login.

Run `pnpm check:clients extension` from the repository root to check the
workspace version, run `pnpm extension check` and build Chrome once. It
verifies the packaged manifest, runs `pnpm extension qa:video-study`
and the browser smoke test, then checks offline settings and switching
between native and fallback transcripts. The unpacked Chrome build is in
`apps/extension/.output/chrome-mv3`.

Run `pnpm extension zip` to check locales, page scripts, Jest, TypeScript,
ESLint and Prettier and package Chrome. The [CI workflow](../../.github/workflows/extension.yml)
also verifies the package and exercises it in Chromium. Use `pnpm extension zip:firefox` or
`pnpm extension zip:firefox-android` for the corresponding Firefox build.
Keep the extension's existing Prettier style
within its directory. Savi's 80-column check applies to the integration
scripts and workflows. Browser assets stay out of the cloud build context.

## Version and distribution

`pnpm version:set X.Y.Z` updates the browser package alongside the apps and
Rust crates. `pnpm version:check` detects drift. WXT uses the numeric part
of this version for the browser manifest. Inspect the generated manifest
before shipping and test the extension with the matching installed daemon.

Building or merging does not publish to a store. The Firefox workflow uses
a matching Savi release tag and requires the store credentials in the Savi
repository. Translation sync is manual on main and requires the Crowdin
integration. Credentials stay in the hosting service. Configure and verify
the relevant integrations before the first manual run.

## Languages

The browser reads `src/supported-languages.json` and packages the matching
files under `public/asbplayer-locales/`. Run `node apps/extension/scripts/check-resources.mjs`
from the repository root after adding a language. The optional companion player's
release feed is separate. Enabling the companion player lets it offer extra
languages. Bundled translations always take priority over cached strings.

## Optional tools

The [Anki plugin](../../apps/extension/plugins/anki/asbplayer-plugin/config.md)
serves one-click mining over WebSocket. The browser client can still connect
to a separately managed server. For the original Go example and CLI, see
[the imported sources](https://github.com/Savi-Languages/savi/tree/4548fcd205d3b4cd7072726f0c335b8061644b8b/apps/extension/scripts/web-socket-server).

For Firefox Android development with an attached device, run
`./scripts/push-firefox-android` from `apps/extension` after building the
Firefox Android target.

## History

The source at import was
[asbplayer 91978d45](https://github.com/Savi-Languages/asbplayer/commit/91978d4595f35ec595f58447717f6409e1c29c49).
The import preserves the original [MIT license](../../apps/extension/LICENSE.md).
The first import commit records the unmodified upstream tree and original
revision. To inspect earlier commits in a checkout of Savi, use the history
branch and the original paths.

```sh
git fetch origin history/asbplayer
git log FETCH_HEAD -- extension/src/savi
```

For a later upstream update, compare the last imported revision and the
chosen upstream commit in the independent asbplayer repository. Review
changes to permissions, packaged assets, licenses and dependencies before
porting the selected changes under `apps/extension/`. Preserve the Savi
bridge, root version sync, pnpm lockfile and upstream notices in About.
Record the new upstream revision and any excluded paths with the change.
Run the checks above and compare the packaged manifest and credits with
the previous build before testing capture with a matching desktop app.
