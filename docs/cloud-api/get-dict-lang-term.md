# GET /v2/dict/{lang}/{term}

Returns dictionary entries and kanji details for a selected Japanese word. The read requires a bearer token. URL-encode the term, up to 500 UTF-8 bytes. Language tags such as `ja-JP` resolve to their base language.

The response includes `entries` with readings and senses and `kanji` with readings, components, meanings, and available community mnemonics. Missing entries and languages without dictionary coverage return empty arrays.
