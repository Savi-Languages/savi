# `POST /v2/config/ambient-langs`

> Scope ambient capture to the language(s) the user is actually studying. The desktop webview pushes this; the daemon cannot look it up itself.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon LAN token **or** the pinned owner's Supabase JWT (the standard middleware — no special case)
- **Handler:** `crates/savi-daemon/src/http/ambient_config.rs::post_config_ambient_langs`
- **Since:** 0.47.0 (SV-33)

## Request

JSON body (camelCase):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `langs` | string[] | yes | BCP-47 codes. Normalized daemon-side to base subtags — trimmed, lowercased, region stripped, deduped — so `["fr-CA", "FR", "fr"]` stores `["fr"]`. Must contain at least one code that survives normalization. |

```json
{ "langs": ["fr"] }
```

## Response

| Status | When |
| --- | --- |
| `200 OK` | Applied. Body echoes the **stored, normalized** list. |
| `400 Bad Request` | The list is empty, or every entry normalizes away. The **previous** scope is kept. |
| `401 Unauthorized` | Missing/wrong credential (auth middleware). |

```json
{ "ok": true, "langs": ["fr"] }
```

## Behaviour

Ambient capture transcribes system audio on device, and Whisper **auto-detects** the language of each speech window. Two gates then decide whether that window becomes exposure data: the detected language must be in this list, **and** savi-core must have an analyzer for it (`crates/savi-daemon/src/ambient.rs`).

This endpoint owns the first gate at runtime. It exists because the target language lives in the **cloud** (`targetLanguage` in the settings KV) and the daemon **holds no cloud credential** — the same constraint that makes [`POST /v2/auth/trust`](post-auth-trust.md) a push rather than a fetch. The desktop webview reads the setting and pushes it here on boot and on every change (`apps/desktop/src/ambientScope.ts`).

State is **in-memory only**, like trust: the daemon shares the app's process lifetime and the webview re-pushes on every boot.

### Why the config default stays permissive

`ServerConfig.ambient_langs` seeds the list at startup and defaults to **every language savi can analyze except English** (`es`, `ja`, `fr`, `de`). English is excluded because an analyzer exists for it, so without a list every meeting and podcast near the machine became stored word rows that the language selector then hides.

That default is deliberately *wider* than any single user needs, because the failure directions are not symmetric. If this endpoint is never called — the daemon is running before sign-in, no webview is open, the push failed — the permissive default stands and capture records a few languages the user is not studying. Those rows are hidden and cheap. The opposite failure, narrowing to a stale or empty list, silently drops the language the user **is** studying, and ambient exposure that was never recorded cannot be recovered.

For the same reason an empty `langs` array is a `400` rather than an accepted "record nothing": that is ambient capture turned off, not a language scope, and applying it from a client bug would be indistinguishable from the audio tap having broken.

## Related

- [`POST /v2/auth/trust`](post-auth-trust.md) — the other webview→daemon push, and the model this follows.
- [`README.md`](README.md) — daemon endpoint index; the ambient-pipeline overview explains the capture path this scopes.
