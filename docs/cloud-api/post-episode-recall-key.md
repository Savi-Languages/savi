# POST /v2/episode-recall/{key}

Record one first view or one answer for the signed-in account. The client
derives `key` from the episode identity, language and transcript revision
using [`recallKey`](../../packages/ui/src/lib/episodeRecall.ts). Send the
64 lowercase hexadecimal digits of that digest. Keep titles, transcript
text, file paths and audio on the device.

## First view

Post slot 0 before sending answers. The first view sets `anchor` to the
time of that view in Unix milliseconds. Set `at` to the same value.

```json
{
  "slot": 0,
  "anchor": 1700000000000,
  "at": 1700000000000,
  "samples": [{ "cue": 4, "reading": 5500, "listening": null }],
  "result": null
}
```

Supply one to five samples in strictly increasing order of zero-based
`cue` index. Each estimate is an integer from 0 to 10000, with 10000
representing 100%. Omit the estimate or send `null` when it is unknown.

## Answers and retries

Each sample has two slots in order, listening first and reading second.
For the first sample use slots 1 and 2, then slots 3 and 4 for the next.
Send the stored `anchor`, the actual answer time in `at` and a boolean
`result`. A `null` result records a skip and consumes the slot. Omit
`samples` on answers or send an empty array.

```json
{ "slot": 1, "anchor": 1700000000000, "at": 1700000006000, "result": true }
```

HTTP 200 returns the full array of [stored marks](../database/episode_recall.md)
for this account and key, ordered by slot. The first valid write to each
slot wins. On reconnect, post the baseline first and use the returned
baseline and slot numbers to reconcile pending answers before continuing.

The server rejects unknown fields. HTTP 400 covers an invalid key, sample
range, timestamp, anchor mismatch or missing preceding slot. `anchor` must
be positive and `at` must fall between `anchor` and five minutes after the
server's current time. Clocks can differ across devices, so `at` may be
earlier than the previous answer's time.
