# `PUT /v2/settings/{key}/if-version`

Save an offline listening mix and its cursor together. The request
requires the same bearer token as [reading settings](./get-settings.md).
The handler is `put_setting_if_version` in
`crates/savi-cloud/src/routes/preferences.rs`.

## Request

Use `offlineMix1_` followed by the first 24 hexadecimal characters of the
language tag's SHA-256 digest as the setting key. The authenticated account
owns the setting. Saving is an explicit action.

The JSON body requires three fields.

- `value` is a nonempty string of at most 16 KiB when serialized as JSON.
  It contains an ordered list of salted clip references and ranges, the
  playback cursor, the requested mix proportions and a digest for checking
  downloaded copies. Audio, transcript text, paths and titles stay local.
- `expectedVersion` is the integer version the learner confirmed. Pass zero
  to create a mix only if the key is absent.
- `updatedAtMs` is the client's integer timestamp in milliseconds. It must
  be at least the last accepted timestamp.

## Response

The server compares the version and timestamp while holding the write lock
for this account and setting. An accepted write advances the version once.

| HTTP status | Result |
| --- | --- |
| 200 | The accepted setting with its new version and timestamp. |
| 400 | Invalid key, negative version, empty value or oversized value. |
| 401 | Authentication is missing or invalid. |
| 409 | The version or timestamp was stale. The stored mix is unchanged. |
| 422 | The JSON body has missing fields or invalid field types. |

After a conflict, fetch fresh settings and ask the learner again before
replacing a mix. An offline snapshot cannot authorize a replacement. If
the server lacks this route, keep the local copy and do not fall back to
the [ordinary settings write](./put-settings-key.md).
