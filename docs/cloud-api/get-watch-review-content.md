# GET /v2/watch-review/content

Account JWT. Query `sourceId` (1–512 bytes). Returns the current account manifest `{sourceId,episodeId,revision,analysisIds,deleted,fingerprint}` or null. Used only for source reconciliation or deletion, not periodic library polling.
