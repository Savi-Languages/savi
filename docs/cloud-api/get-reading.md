# GET /v2/reading

Lists the signed-in account's library. Send `Authorization: Bearer <jwt>`. A missing or invalid token returns `401`.

A successful response contains `books` (most recently updated first) and `capabilities`. An empty library returns:

```json
{"books":[],"capabilities":["episode-reading-v1","device-capture-reading-v1","compact-progress-v1"]}
```

Each book includes `id`, `title`, `author`, `lang`, `preview`, `sentenceCount`, nullable `durationMs`, `progress`, `version` and `updatedAtMs`. Episode imports can also include `origin` and `source`. To load the sentences, [get the document](./get-reading-id.md).
