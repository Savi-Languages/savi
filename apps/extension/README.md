# Browser extension

Start with the [build and verification guide](../../docs/development/browser-extension.md)
or the [capture and playback guide](../../docs/browser-extension/guide.md).

Run `pnpm extension dev` or `pnpm extension check` from the repository root.
The extension is the `@savi/extension` workspace. It uses the root pnpm
lockfile and the MP3 encoder patch in [patches](patches).

- [src/entrypoints](src/entrypoints) defines WXT browser entry points.
- [src/features](src/features) groups browser controllers and services for
  mining, notifications, statistics, subtitles and video controls.
- [src/savi](src/savi) owns Savi integrations and workflows for capture,
  lookup, playback, Spotify, subtitles and watch review.
- [src/services](src/services) and [src/handlers](src/handlers) link browser
  APIs and message routing to those features.
- [src/ui](src/ui) contains extension surfaces and reusable React controls.
- [src/player](src/player) owns side-panel playback, its hooks and services.
- [src/lib](src/lib) contains the extension's settings, message types,
  subtitle readers, media tools, dictionaries and integration clients.
- [public](public) contains browser resources. Keep the runtime paths for
  bundled locales and media stable across upgrades.

To reproduce the Firefox release from the submitted sources, run
`pnpm install --frozen-lockfile` at the archive root, followed by
`pnpm extension build:firefox` or `pnpm extension build:firefox-android`.
Use Node 22 and the pnpm version in the root package.

The optional remote companion has its own release cycle. The extension
can connect to it without shipping a standalone website.

This workspace derives from asbplayer. Keep the [MIT notice](LICENSE.md)
and the [documentation notices](../../docs/browser-extension/upstream-license.md).
