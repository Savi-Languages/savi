# GET /v2/watch-review/episodes

Browse the signed-in account's shows, then request one show's episode summaries. Opening an episode returns a page of due practice items. An authenticated `HEAD` request returns 204 without reading the shelf.

| Parameter | Meaning |
| --- | --- |
| `lang` | Required learning-language code. |
| `shows=true` | Return a page of distinct show names in `shows`. The `episodes` and `items` arrays are empty. Omit `show` and `episode` for this request. |
| `limit` | Page size, defaults to 12 and is clamped to 1–32. |
| `after` | Opaque cursor from the previous response. Pass it with the same filters to read the next page. |
| `q`, `show` | Match episode titles and show names, or restrict the results to one show. |
| `all=true` | Include episodes with saved items that are not due. |
| `episode` | With `show`, select the episode by its returned `key` to request practice items. |
| `ids` | Optional JSON array of up to 32 item IDs to select within that episode. |

A bookmark with `bookmarked: false`, no feedback and state `bookmark`
does not count toward an episode or appear in practice, even with
`all=true`. A selection awaiting its follow-up action can be retried.
A scheduled item remains eligible after removal from Saved. Episode
items include the latest saved flag when present.

The response contains `episodes`, `items`, `next`, and `preparing`. Episode summaries contain the display name, stable key, saved and ready counts, and next due time. Subtitle text is returned only when opening practice items. A null `next` ends pagination. The server includes older captures in the first response while it updates its index. The compatibility field `preparing` is false.
