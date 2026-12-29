# `GET /v2/settings`

> New here? See the [concepts primer](../README.md).

> Every mutable setting for the authenticated user, keyed by setting name. Settings are the deliberate last-write-wins exception to the append-only event model; clients read this once at startup and roam UI preferences (e.g. `audioSync`) across devices.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes/preferences.rs::get_settings`

## Request

Path params: None. Query params: None. No body.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body is `{ "settings": { "<key>": <SettingRow> } }` (empty object when the user has none). |
| `401 Unauthorized` | Missing/invalid `Authorization: Bearer <jwt>`. Body: `{ "error": "<message>" }`. |
| `500 Internal Server Error` | Store failure. Body: `{ "error": "<message>" }`. |

`SettingRow` (`crates/savi-cloud/src/store/rows.rs`):

| Field | Type | Notes |
| --- | --- | --- |
| `value` | any JSON | The setting value exactly as last written. |
| `version` | integer (i64) | Server-side counter, +1 per **accepted** write. Informational. |
| `updatedAtMs` | integer (i64) | Client clock of the accepted write; the LWW tiebreaker. |

```json
{
  "settings": {
    "audioSync": {
      "value": { "enabled": true, "vaultPath": "Learning/Savi", "vaultFolderId": "1AbC…" },
      "version": 3,
      "updatedAtMs": 1751800000000
    }
  }
}
```

## Behaviour

Reads all rows of the [`settings`](../database/settings.md) table for the authenticated user (`AuthUser.0` = the JWT `sub`). Keys are app-defined names, not user text. Well-known keys:

| Key | Value shape | Used by |
| --- | --- | --- |
| `saviImmersionMode` | `"watch"`, `"explore"`, or `"listen"` (default `"watch"`) | Shared desktop and extension immersion preference. Explore enables consented paused-hover selection; Listen hides dialogue until revealed. |
| `saviDailyAdmissions` | integer 0–20 (default 3) | Maximum new sentence admissions per UTC day. A backlog of 20 due moments also pauses admission. |
| `saviRecordedHistoryComplete` | boolean (default false) | For hover recommendations, treat recorded Anki/Savi history as the complete knowledge baseline. Unmatched reportable words become `new_to_baseline`; never writes vocabulary grades. Changes invalidate cached pending/skip assessments. |
| `saviAutoAdmit` | boolean (default false) | Optionally admit AI-selected candidates within the same limits. Failure leaves a saved candidate. |
| `audioSync` | `{ "enabled": bool, "vaultPath": string, "vaultFolderId": string \| null }` | Google Drive audio sync (settings drawer + the desktop upload loop). |
| `targetLanguage` | string (BCP-47 code, e.g. `"es"`, `"ja"`) | The learner's target-language mode. One system-wide value shared by the desktop/web UI (`appLang`) and the browser extension's subtitle auto-load. |
| `nativeLanguage` | string (BCP-47 code) | The language the learner already reads — the extension's second subtitle line. |
| `mutedSites` | string — **newline-separated** hostnames, e.g. `"youtube.com\nfile://"` | The site blacklist behind the extension's in-page "Don't use Savi on this site" button, roamed so the decision follows the account rather than the browser profile. Removable in the extension's Settings → Savi. `file://` is the shared key for all local files. **Not** an array and **not** an object keyed by hostname: this store [decomposes values into scalar leaves](../database/settings.md), rejects arrays outright, and would flatten a hostname's dots into nested keys (`youtube.com` → `{youtube: {com: …}}`). A hostname can contain no whitespace, so joining on a newline is lossless. An empty string is a real value — the last site was removed — and clears the reading device's list; an absent key means the account has never had one, and the local list stands. |

## Related

- [`PUT /v2/settings/{key}`](./put-settings-key.md) — the write side (LWW)
- [`../database/settings.md`](../database/settings.md) — table doc

## Client request sharing

The shared SDK coalesces concurrent reads, caches successful results for five
seconds, and applies one failure cooldown across consumers. Settings writes and
account/backend changes invalidate this state and fence older responses. Errors
remain errors, including capture-consent failures. The HTTP response contract is
unchanged; see [egress controls](../operations/egress-controls.md).
