# `POST /v2/audio/fragment`

> Remux audio bytes into a **fragmented** MP4 (CMAF, 2 s fragments). Bytes in,
> bytes out — a stream copy, no re-encode, no quality loss.

## Request

| | |
|---|---|
| Auth | LAN token or the pinned owner's Supabase JWT (as every route) |
| `Content-Type` | `audio/mp4` |
| Body | the raw audio file |
| Body limit | 96 MB |

## Response

`200` with `Content-Type: audio/mp4` and the fragmented bytes. Input that is
**already fragmented is returned untouched**, so callers can retry freely.

`400` on an empty body; `500` if ffmpeg is missing or the remux fails.

## Why this endpoint exists

New captures are fragmented at the source (`condense::FRAGMENT_ARGS`, 0.29.0),
and a local library is converted by
[`scripts/fragment-library-audio.sh`](../../scripts/fragment-library-audio.sh).
Neither reaches audio that lives in the user's **Google Drive**: the Drive
credential is held by the webview and by nothing a shell script can touch —
the same separation that keeps the daemon credential-free.

So the migration is split, and this is the middle of it:

| | |
|---|---|
| the client | downloads from Drive and uploads back (holds the token) |
| the daemon | remuxes the bytes (holds no token, makes no outbound request) |
| Drive | keeps the same file id and `appProperties` (`resumableUpdate`) |

This is why the endpoint is **stateless and episode-agnostic** rather than
`POST /v2/episodes/{id}/fragment`: the audio being migrated frequently has no
local presence at all. It also means the daemon never learns to talk to Drive,
which CLAUDE.md forbids.

## Notes

- **Not bit-identical, by nature.** Re-muxing a file carrying an AAC edit list
  makes the decoder emit the primed samples it had been trimming: the output
  gains one run of digital silence (measured: 1024 samples / 23 ms, amplitude
  zero) and everything after shifts by that much. Inaudible, but it means line
  timings are up to 23 ms early against migrated audio.
- Callers should verify the result really is fragmented before writing it back
  — an ffmpeg that silently ignored the flags would otherwise produce a clean
  "successful" migration that achieved nothing and then marked itself done.

## Related

- [`docs/README.md`](../README.md) — the audio format section
- `apps/desktop/src/fragmentMigration.ts` — the client half of the migration
