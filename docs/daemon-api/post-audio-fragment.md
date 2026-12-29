# `POST /v2/audio/fragment`

> Bring audio bytes to the current format: a **fragmented** MP4 (CMAF, 2 s
> fragments) with an up-front **`sidx` index** (0.76.6). Bytes in, bytes out —
> no re-encode, no quality loss.

- **Handler:** `crates/savi-daemon/src/http/capture_playback.rs::post_audio_fragment`
- **Route:** `crates/savi-daemon/src/http/router.rs::fragment_router`

## Request

| | |
|---|---|
| Auth | LAN token or the pinned owner's Supabase JWT (as every route) |
| `Content-Type` | `audio/mp4` |
| Body | the raw audio file |
| Body limit | 96 MB |
| CORS | the desktop webview's origins only (0.77.56) — see below |

## Response

`200` with `Content-Type: audio/mp4` and the converted bytes:

| Input | What happens |
|---|---|
| fragmented **and** indexed (current) | **returned untouched**, so callers can retry freely |
| fragmented, no index (0.29.0 – 0.76.5) | the `sidx` is inserted directly — every original byte kept, the trailing `mfra`'s offsets shifted to match; no ffmpeg |
| plain MP4, or a fragmented layout the inserter refuses | stream-copy remux through ffmpeg, then indexed |

`400` on an empty body; `500` if ffmpeg is missing or the conversion fails.

**Changed in 0.76.6:** "already done" used to mean *fragmented*; it now means
*fragmented and indexed*, so 0.29.0 – 0.76.5 files are no longer returned
untouched. Request and response shapes are unchanged.

## Why the index

CMAF writes its `moov` before the length is known, so it says duration 0, and
its only index (`mfra`) sits at the end, where a streaming reader never looks.
Without an index up front, Chrome on Android grows the duration as fragments
arrive (0:30 → 1:30 → …) and clamps every seek to what it has read; desktop
Chrome waits for the whole file before reporting any metadata. With it, both
know the full duration from the first few KB and seek by fetching from the
right fragment.

The index is **grouped** — at most 200 references, each spanning consecutive
fragments (`crates/savi-daemon/src/fmp4_index.rs`) — rather than ffmpeg's
per-fragment `+global_sidx`: clients up to 0.76.5 read only the first 4 KB to
find the first fragment for review clips, and a per-fragment index for a long
episode would push it past that, sending those clients to text-to-speech.

The re-listen player streams through Media Source Extensions
(`packages/ui/src/lib/streamingAudio.ts`) and reads the episode's exact length
from this `sidx`; plain `<audio src>` readers (the fallback path) benefit from
it directly.

## Why this endpoint exists

New captures are indexed at the source (`condense::index_in_place`), and the
local library is migrated by the daemon itself in the background
(`index_migration.rs`, once per start). Neither reaches audio that lives in the
user's **Google Drive**: the Drive credential is held by the webview and by
nothing the daemon may touch — the same separation that keeps the daemon
credential-free.

So the Drive migration is split, and this is the middle of it:

| | |
|---|---|
| the client | downloads from Drive and uploads back (holds the token) |
| the daemon | converts the bytes (holds no token, makes no outbound request) |
| Drive | keeps the same file id and `appProperties` (`resumableUpdate`) |

This is why the endpoint is **stateless and episode-agnostic** rather than
`POST /v2/episodes/{id}/fragment`: the audio being migrated frequently has no
local presence at all. It also means the daemon never learns to talk to Drive,
which CLAUDE.md forbids.

## CORS: the one daemon route that answers it (0.77.56)

Every other daemon route is called through the Tauri HTTP plugin, which is
exempt from CORS. This one is not, because of its body: the plugin sends a
request body to Rust as a **JSON array with one number per byte**
(`Array.from(new Uint8Array(buffer))` in `@tauri-apps/plugin-http` 2.5.9).
A 50 MB episode became a ~200 MB string, built in the webview and parsed back
byte by byte in Rust, and the webview froze at up to 1.8 GB while the Drive
migration ran. The client now calls this route with the webview's own
`fetch`, which sends bytes as bytes and needs CORS.

| | |
|---|---|
| Origins | `tauri://localhost` (macOS, Linux), `http://tauri.localhost` and `https://tauri.localhost` (WebView2), `http://localhost:1420` (dev, `devUrl`) — `WEBVIEW_ORIGINS` in `savi-daemon` |
| Methods | `POST` |
| Headers | `authorization`, `content-type` |
| Credentials mode | off (the bearer is a header, not a cookie) |

The CORS layer sits **outside** auth on this route, because a preflight
carries no token and would otherwise be refused before CORS could answer it.
The request itself is authenticated exactly as before. CORS only decides which
pages may *read* a response; any other origin (a web page in a browser on the
same machine) gets no `Access-Control-Allow-Origin`, and still has no token.

If the webview's fetch fails before a response (a `TypeError`: CORS refused,
or a daemon on TLS with a certificate the webview does not trust), the client
resends through the plugin, which is slow but correct. The daemon has not seen
that request, and the route is stateless, so resending is safe.

## Notes

- **Index insertion is bit-preserving**: the media bytes are identical, only
  moved by the size of the inserted box. The ffmpeg remux path is **not
  bit-identical, by nature**: re-muxing a file carrying an AAC edit list makes
  the decoder emit the primed samples it had been trimming — one run of
  digital silence (1024 samples / 23 ms) — so line timings can be up to 23 ms
  early against audio that took that path.
- Callers should verify the result really is indexed before writing it back —
  an older daemon (≤ 0.76.5) returns fragmented-but-unindexed audio, and
  accepting it would let a migration "succeed", achieve nothing, and mark
  itself done.

## Related

- [`docs/README.md`](../README.md) — the audio format section
- `apps/desktop/src/fragmentMigration.ts` — the client half of the Drive
  migration (done-stamp: the `audioIndexMigration` settings row)
