# Japanese study and review

## Establish a starting vocabulary

Open Review and expand **Already know some Japanese?**. The same controls are
under **Settings → Study and practice → Known words**. Quick check asks about
up to ten familiar words. Repeated exposure across days, recall probability
and stability help choose questions. Only the learner's selections are saved.

A UTF-8 text file should have one Japanese target per line. On Android you
can also choose a full Anki collection export without media. The importer
reads the collection locally. It selects active reviewed cards, extracts
highlighted text or explicit word fields, and removes duplicates. It ignores
suspended cards, kanji-only drill fields, unmarked sentences and non-Japanese
notes. A highlighted phrase may differ from the lemma in a subtitle, so
review the proposed words before confirming.

Anki [defines maturity](https://docs.ankiweb.net/manual/stats) at 21 days.
The 180-day view offers a smaller selection. Both thresholds use the review
interval in days. A review date six months in the future is a different
measurement. Export after syncing Anki if you want the latest schedule.

To prepare the same two lists on a computer with a modern Anki profile,
Python 3.10+ and Node 24, use the following from the repository root.

```powershell
$profile = "$env:APPDATA/Anki2/User 1"
python scripts/anki-targets.py "$profile/collection.anki2" $env:TEMP\savi-words
```

Keep the resulting files private. The script reads SQLite in read-only
mode. Its sync timestamp checks the local snapshot and cannot independently
establish whether another device has newer reviews on AnkiWeb.

The preview excludes words known explicitly or through review stability.
Confirming saves learning actions to the signed-in account. Importing does
not replace the full Anki evidence snapshot, change the Anki collection,
or reschedule Anki cards. The account has no single bulk rollback action.

## Choose what to practice

Mixed practice uses the existing server scheduler. Comprehension starts with
the word. Production hides the target until the answer. Select a session
size, then start. The first two recordings resolve as their cards approach.
A saved recording is preferred. The device voice can read the sentence when
the clip is unavailable, or the word when there is no example.

Review by episode groups saved moments by show. **Find words in a recording**
also works for a recording with no saved cards. Opening the panel requests
recent recording metadata. Choosing a recording and asking for suggestions
reads its saved captions and compares them with the account word buckets.
The client prioritizes SAVI’s 15,000 ranked Japanese lemmas and checks
rarer written forms against an optional JMdict index. It drops speaker
labels and favors repeated vocabulary from separate lines. The
first group of 1,000 lemmas with less than 65% marked known gets priority.
The rank and repetition weights are heuristics. A general writing corpus
can miss inflections and rare vocabulary or still include proper names.
See the [frequency data attribution][credits].
Each preview offers at most ten words. A suggestion is never treated as
proof of knowledge. Choose
**Save for review** or **I know this** for each candidate. The optional AI
discovery feature retains its separate opt-in and daily allowance.

The capture extension serializes the primary subtitle track to SRT. The
recording index supplies source text and timing. It currently has no aligned
English track. Sentence translations use surrounding cues when available.
Reusing a separately aligned subtitle track would require persisting its
language and timing alongside the primary one.

## Library

The Android build combines listening and reading in Library. Under Shows,
open a show and select Listen or Read for the same recording. Under Books,
open a saved book or add one. Media is hidden.

The Shows shelf fetches up to 24 recording summaries per source at a time.
It displays titles as they arrive, aiming for 12 distinct shows at first
and eight more as you scroll near the end. It limits read-ahead to four
pages per batch unless the shelf is too short to scroll. Search filters the
retrieved pages. Manual book import is temporarily hidden. Opening a show
resolves its Drive metadata, sidecars and local copies. Older desktop
services without a paginated route can fall back to a full metadata list.
The shelf cache is scoped to the account, language, server, sync choice and
library revision. Cloud writes and explicit generation requests stay live.

[credits]: ../crates/savi-core/data/FREQUENCY-JA-ATTRIBUTION.md
