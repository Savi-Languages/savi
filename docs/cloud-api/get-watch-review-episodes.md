# GET /v2/watch-review/episodes

Returns one page of the signed-in account's episode summaries. Opening a single episode returns a page of its due practice items.

| Parameter | Meaning |
| --- | --- |
| `lang` | Required learning-language code. |
| `limit` | Page size, defaults to 12 and is clamped to 1–32. |
| `after` | Opaque cursor from the previous response. Pass it with the same filters to read the next page. |
| `q`, `show` | Match episode titles and show names, or restrict the results to one show. |
| `all=true` | Include episodes with saved items that are not due. |
| `episode` | With `show`, select the episode by its returned `key` to request practice items. |
| `ids` | Optional JSON array of up to 32 item IDs to select within that episode. |

The response contains `episodes`, `items`, `next`, and `preparing`. Episode summaries contain the display name, stable key, saved and ready counts, and next due time. Subtitle text is returned only when opening practice items. A null `next` ends pagination. The server includes older captures in the first response while it updates its index. The compatibility field `preparing` is false.
