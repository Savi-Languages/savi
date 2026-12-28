# Browser extension

[apps/extension](../../apps/extension) contains the browser package
(`extension/`), shared components (`common/`) and standalone player
(`client/`). A normal Savi checkout contains all three.
Start work here for changes spanning the daemon, cloud, app and extension.
Use one branch and one pull request for a coordinated change.

See the [user guide](../browser-extension/guide.md) for capture, playback and
optional integrations. The [design reference](../browser-extension/design/savi-extension-redesign.md)
includes the extension screenshots.

## Develop

Use Node 22 and the pnpm version in the root package. Install the Savi
workspace as usual, then run these commands at the repository root.

```sh
pnpm extension install --immutable
pnpm extension dev:extension
```

The second command starts WXT in a dedicated developer browser profile.
For a local Chrome build, run `pnpm extension build:extension` and load
`apps/extension/extension/.output/chrome-mv3` as an unpacked extension.

The `extension` command runs the pinned Yarn 3.2.0 in `apps/extension`.
Keep this directory excluded from the root pnpm workspace. Yarn owns
its packages, patches, WXT and lockfile.
Keep both dependency trees local to the working directory. Only install the
extension dependencies when working on the browser workspace.

## Verify and package

```sh
pnpm extension test:extension --runInBand
pnpm extension workspace @project/extension run compile
pnpm extension build:extension
node scripts/extension-manifest.mjs
```

For full checks on Windows, macOS or Linux, run the same commands as
[extension CI](../../.github/workflows/extension.yml).

```sh
pnpm extension workspace @project/extension run zip
pnpm extension workspace @project/client run build
```

The zip task checks the locales, page scripts, extension, shared components,
standalone client, TypeScript, ESLint and Prettier before packaging Chrome.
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

The browser reads `common/supported-languages.json` and packages the matching
files under `common/locales/`. Run `node apps/extension/scripts/check-resources.mjs`
from the repository root after adding a language. The standalone client's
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
