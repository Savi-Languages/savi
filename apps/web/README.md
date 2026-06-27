# @savi/web

The browser client — the **shared UI** (`@savi/ui`) pointed at the **cloud**
(`savi-cloud`). Because the cloud serves the words/SRS contract (not episode
audio, which is local-first on the daemon), the web app is a **review-focused
shell**: it mounts `@savi/ui`'s `WordsView` today; stats / chat / SRS views
follow the same compose pattern as the cloud read contract grows.

Same `@savi/ui` code as the desktop — only the backend (cloud vs local daemon)
and the composed view set differ.

## Local QA against the dev cloud

```bash
# 1. Run the cloud with the in-memory store + dev auth:
SAVI_ALLOW_DEV_AUTH=1 cargo run -p savi-cloud        # http://localhost:8080

# 2. Seed a couple of events for user "leon" (so the report isn't empty):
curl -X POST localhost:8080/v1/events \
  -H 'authorization: Bearer dev:leon' -H 'content-type: application/json' \
  -d '{"encounters":[
        {"id":"e1","lang":"ja","surface":"黙秘","occurredAtMs":1,"createdAtMs":1},
        {"id":"e2","lang":"ja","surface":"黙秘","occurredAtMs":2,"createdAtMs":2}],
       "actions":[]}'

# 3. Run the web app pointed at the cloud:
VITE_SAVI_API_URL=http://localhost:8080 pnpm --filter @savi/web dev
```

Then in the browser console (one-time, to authenticate as the dev user):

```js
localStorage["savi.token"] = "dev:leon";
location.reload();
```

You should see 黙秘 in the word box. (In production the token is the user's
Supabase JWT, set after sign-in — not a manual step.)

## Build

```bash
pnpm --filter @savi/web build   # vite build → dist/
```
