# `POST /v2/ingest/youtube`

> YouTube ingest: fetch **timeline-true** audio + the real caption track via `yt-dlp`, then condense into a library episode (`<id>.m4a` + sidecar).

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/ingest.rs::post_ingest_youtube`
- **Module:** `crates/savi-daemon/src/youtube.rs`
- **Requires:** `yt-dlp` and `ffmpeg`/`ffprobe` on `PATH`

## Why this exists alongside `/v2/ingest`

[`POST /v2/ingest`](./post-ingest.md) takes audio the user captured "any old way", which is **timeline-suspect by definition** — a late start is a global offset, any pause is drift — so it needs an alignment knob and a documented capture procedure.

YouTube has no such problem. `yt-dlp` extracts the full audio stream from t=0, and YouTube's caption timestamps are relative to the same origin, so subtitle timings drive the condense directly: **no alignment, no ASR, no calibration.** Verified on a real video — audio 213.043 s vs the reported 213 s, last cue ending at 211.32 s.

## Request

Path params: None. Query params: None.

JSON body (`YoutubeIngestBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `url` | string | Yes | A watch / share / shorts / embed / `youtu.be` URL, or a bare 11-character video id. Only the video id is extracted; everything sent to `yt-dlp` is rebuilt from it (see Security). |
| `episodeId` | string \| null | No | Library file stem. Defaults to `yt-<videoId>`. Validated by the same traversal guard as every other episode id. |
| `lang` | string \| null | No | Caption language to fetch. Defaults to the daemon's `default_lang`. Normalized to the base subtag (`ja-JP` → `ja`). |
| `title` | string \| null | No | Overrides the video's own title in the sidecar. |
| `allowAutoCaptions` | boolean | No | Default `false`. Accept YouTube ASR when no human captions exist — see Caption trust. |

## Caption trust

YouTube serves three very different things through one API shape. Conflating them corrupts the bucket model **irreversibly**, because word events are append-only — a polluted import can only be out-voted, never withdrawn. So provenance is chosen explicitly and recorded in the sidecar as `captionTrust`:

| Tier | What it is | Accepted? |
| --- | --- | --- |
| `human` | Author-uploaded captions. Exact text, line-level timings — as good as Netflix's. | Always. Preferred over `auto` even when only a variant tag matches (`ja-JP` human beats `ja` auto). |
| `auto` | YouTube ASR **in the video's own spoken language**. No punctuation, unreliable segmentation, and for Japanese often word-level rather than line-level timings. | Only with `allowAutoCaptions: true`. |
| `autoTranslated` | Machine translation *of* that ASR into a language nobody in the video speaks. YouTube offers ~160 of these per video and exposes them identically to real ASR. | **Never.** Refused unconditionally — the text has no relationship to the audio. |

The spoken language (`language` from `yt-dlp`) is what separates `auto` from `autoTranslated`. When YouTube reports no language at all, the track is treated as `auto` and `allowAutoCaptions` carries the risk.

### Rolling-window collapse (auto tracks only)

YouTube ASR captions are a teleprompter, not a cue list: each utterance is re-emitted several times as the window scrolls, separated by ~10 ms bridge cues. Measured on a real track: **86 raw cues for 43 real ones.** Ingested unchanged that is doubly wrong — duplicate text inflates the per-lemma exposure counts the whole bucket model rests on, and every bridge cue becomes its own keep-span.

`youtube::collapse_rolling_captions` folds them back to one cue per utterance (identical text → drop; previous text is a prefix → keep only the new suffix; window shrank → drop; then drop sub-50 ms cues). The normalized track is written beside the download as `<stem>.collapsed.srt`; the raw file is left alongside it. Human tracks are **never** collapsed — real repeated dialogue ("Hello. Hello?") must survive as two exposures.

## Security

The daemon binds loopback, but loopback is not a trust boundary: any local process — and via CSRF any website the user visits — can POST here. So `url` is never passed through. `youtube::extract_video_id` validates it down to an 11-char `[A-Za-z0-9_-]` id and `canonical_url` rebuilds `https://www.youtube.com/watch?v=<id>`. Caller text therefore cannot reach the child process to smuggle a `yt-dlp` flag, a `file://`/local path, or a playlist expansion. Lookalike hosts (`youtube.com.evil.test`) and userinfo tricks (`youtube.com@evil.test`) are rejected.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body below. |
| `400 Bad Request` | Not a YouTube URL, invalid `episodeId`, no caption track in that language, auto-captions without the opt-in, a machine-translated track, or condense failure. |
| `401 Unauthorized` | Missing/wrong credential. |
| `500 Internal Server Error` | `yt-dlp` missing or unlaunchable, or a local I/O failure. |
| `502 Bad Gateway` | `yt-dlp` exited non-zero (video unavailable, network), returned unparseable metadata, or produced no output file. |

| Field | Type | Notes |
| --- | --- | --- |
| `episodeId` | string | The library id written. |
| `videoId` | string | Canonical YouTube video id. |
| `title` | string \| null | Sidecar title (request override, else the video's own). |
| `lang` | string | Normalized base language subtag. |
| `captionTrust` | string | `"human"` or `"auto"`. |
| `captionLangTag` | string | The exact tag downloaded (e.g. `ja`, `es-419`). |
| `collapsedCues` | integer | Cues removed by the rolling-window collapse. Always `0` for human tracks. |
| `audioPath` | string | Path of the written condensed `<id>.m4a`. |
| `sidecarPath` | string | Path of the written `<id>.sidecar.json`. |
| `totalLines` | integer | Lines kept in the sidecar. |
| `keptDurationMs` | integer | Duration of the condensed (dialogue-only) audio. |
| `sourceDurationMs` | integer \| null | Duration of the downloaded audio, via ffprobe. |
| `videoDurationMs` | integer \| null | Duration `yt-dlp` reported. Compare against `sourceDurationMs` as a timeline-true sanity check. |

```json
{
  "episodeId": "yt-dQw4w9WgXcQ",
  "videoId": "dQw4w9WgXcQ",
  "title": "Rick Astley - Never Gonna Give You Up",
  "lang": "ja",
  "captionTrust": "human",
  "captionLangTag": "ja",
  "collapsedCues": 0,
  "audioPath": "…/yt-dQw4w9WgXcQ.m4a",
  "sidecarPath": "…/yt-dQw4w9WgXcQ.sidecar.json",
  "totalLines": 36,
  "keptDurationMs": 152000,
  "sourceDurationMs": 213043,
  "videoDurationMs": 213000
}
```

## Behaviour

`yt-dlp` runs twice off the request thread (`spawn_blocking`): once for metadata (`-J --skip-download`), once to download the chosen track plus `-x --audio-format m4a` audio. Downloads land under `<library>/.youtube/<videoId>/` — dot-prefixed, so the traversal guard can never mistake a scratch dir for an episode.

After condensing, the handler patches what `condense` couldn't know (it only ever saw two files): `title`, `lang`, `source` (the canonical URL, as provenance) and `captionTrust`.

**The raw full-length download is then deleted, on both the success and error paths.** It is scratch: the condensed `.m4a` + sidecar are the deliverable, so ingest never leaves a stored copy of the source media on disk. Re-ingesting the same video overwrites the episode, matching `/v2/ingest`.

## Product-mode note

Per the design doc's Productization Considerations, YouTube acquisition is **`yt-dlp`-where-permitted** and lives on the personal-mode side of the mode split, alongside own-playback capture — downloading is against YouTube's ToS regardless of personal-use defensibility. The clean product path for YouTube is the extension capture adapter (watch in the tab, capture subtitles + tab audio), not this route.

## Related

- [`POST /v2/ingest`](./post-ingest.md) — the manual, timeline-suspect equivalent
- [`POST /v2/capture/finish`](./post-capture-finish.md) — the extension capture path
- [`GET /v2/episodes/{id}/synthesis`](./get-episodes-id-synthesis.md) — the unknown-words report over an ingested episode
- `../immersion-loop-design.md` — Premise 5 (acquisition) and the caption-trust rationale
