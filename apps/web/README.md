# @savi/web

The browser client — the **shared UI** (`@savi/ui`) pointed at the **cloud**
(`savi-cloud`). Because the cloud serves the words/SRS contract (not episode
audio, which is local-first on the daemon), the web app is a **review-focused
shell**: it mounts `@savi/ui`'s `App` (the SV-22 sidebar shell); new views
follow the same compose pattern as the cloud read contract grows.

Same `@savi/ui` code as the desktop — only the backend (cloud vs local daemon)
and the composed view set differ.

## Which tests to run

| Change | Location | Command from the repository root |
| --- | --- | --- |
| Browser behavior | [Playwright scenarios](qa/) | `pnpm test:mobile` |
| Playback waits and the QA entry page | [Node tests](e2e/) | `pnpm --filter @savi/web test` |
| Offline shell and cached pages | [Offline test](qa/offline-shell.test.mjs) | `pnpm --filter @savi/web test:offline` |

Browser scenarios are grouped by [reading](qa/reading/), [study](qa/study/),
[playback](qa/playback/), [Coast](qa/coast/) and [app behavior](qa/app/).
For a focused run, use `pnpm test:mobile qa/study/ --project=desktop`.
The shared HTML pages and fixture modules stay at the top of `qa/` so their
development URLs stay stable. The visual smoke test there also runs in CI.

The remaining scripts in `e2e/` exercise native playback, listening history,
sentence translation and word study. They require their own setup. The Node
test command above runs only the two `.test.mjs` files.

## Local QA

From the repository root, install the pinned dependencies and start the web
client. Open `http://127.0.0.1:5194/qa/` for the episode review fixture. It
includes example episodes, vocabulary and dictionary lookups.

```sh
pnpm install --frozen-lockfile
pnpm --filter @savi/web dev --host 127.0.0.1 --port 5194 --strictPort
```

The regular app opens at `/`. Supply the project's public
`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in the build or development
environment, then sign in through the form. To run the local cloud and web
client together, use `pnpm dev:local:web` from the repository root.

The browser checks exercise the review flow at phone, tablet and desktop
sizes. The offline check builds the production shell, then reloads it with
the network disabled after its first online visit.

```sh
pnpm --filter @savi/web exec playwright install chromium webkit
pnpm --filter @savi/web test:mobile
pnpm --filter @savi/web test:offline
```

## Build

```bash
pnpm --filter @savi/web build   # vite build → dist/
```

## Deploy (Firebase Hosting)

Hosted on Firebase Hosting in the **same GCP project as savi-cloud**
(`savi-languages-prod`), which also **proxies the API**: the repo-root
[`firebase.json`](../../firebase.json) rewrites `/v2/**` to the `savi-cloud`
Cloud Run service (`asia-northeast2`). The app and API therefore share one
origin — **no CORS**, and **no `VITE_SAVI_API_URL`** in the deployed build (the
ApiClient defaults to `window.location.origin`, which the proxy forwards).

```bash
pnpm --filter @savi/web build
firebase deploy --only hosting --project savi-languages-prod
```

Live: <https://savi-languages-prod.web.app>. Custom domain: Firebase Console →
Hosting → Add custom domain (free TLS; one domain covers both the app and the
proxied `/v2` API).
