# Egress fix verification — October 10, 2026

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](README.md#which-docs-to-use)

**Superseded where noted by [October 11 physical testing and review follow-up](egress-verification-2026-10-11.md).** The final phone check below was pending on October 10 and is now completed; new review gates remain.

## Result and scope

The repeated full episode-analysis download is fixed in source. Settings/database controls are in Savi #85 after #86. Player/Reading changes are in #72, which remains draft for existing unrelated blockers and final Pixel verification. No merge or production deployment was performed.

The Firebase incident and Supabase incident are distinct: October 3 Cloud Run logs contain 5,903 `/v2/study/episode` calls and 6,423,499,236 response bytes, 99.7% of observed HTTP response bytes. Historical Supabase billed bytes cannot be equated with those HTTP response sizes. Database diagnostics are estimates, not billing attribution.

## Changes

- Cache one current transcript annotation per player/account/content identity; library metadata polls do not reload unchanged audio or analysis.
- Refresh deduplicated knowledge labels through bounded, authenticated `/v2/study/coverage`; unchanged replies are under 100 bytes. Negotiate gzip for larger cloud responses.
- Pause background/minimized work. Retain in-flight results across visibility changes; fence account/content/knowledge changes. Initial and explicit failures require Retry; automatic overlay failures back off five minutes.
- Keep the player in one AppShell slot across navigation. Hidden library/Reading pages remain unmounted. Closing a word dialog alone no longer repeats study analysis.
- Fence settings reads behind pending writes and distinguish JWT renewal from account changes.
- Read consistent database snapshots, serialize snapshot publication, bound connection use, and log transfer estimates/rebuild causes.
- Cache Reading's parsed auxiliary evidence with bounded capacity, fixed single-flight shards, local write invalidation and a five-minute TTL. Recheck evidence age on every use and reuse the already-loaded vocabulary projection. Log watch-context payload sizes without content or identity.

## Checks

| Scope | Verified result |
|---|---|
| Backend PR #85 | 728 shared-UI tests; seven study/coverage/gzip tests; four isolated PostgreSQL consistency/workload tests; PostgreSQL all-target check |
| Client PR #72 | 1,013 shared-UI tests, then two final navigation tests after the hidden-page correction; 120 mobile tests; eight study/coverage and five Reading API tests; two evidence-cache concurrency/invalidation/expiry tests; PostgreSQL all-target check |
| Integration source | 1,035 shared-UI tests, then two final navigation tests; eight study/coverage and six Reading API tests; PostgreSQL all-target check |
| Build checks | UI/mobile TypeScript, repository version checks and diff checks pass; desktop app/DMG and normal Android APK built |
| ASB companions | #51 and #53 test/build CI jobs pass; version-only amendments reviewed |

Regression tests first reproduced repeat full downloads, settings-save races, same-account JWT false failures, minimize-during-load duplication, cancelled-work re-enable failure, and navigation remounts. Reported counts are separate suites/branches and must not be summed into a unique total. A missing cache field in one integration-only test fixture was found by all-target compilation, fixed in c420a7e2, and rechecked successfully.

## Installed desktop and phone

Regular desktop `/Applications/Savi.app`: **0.79.1**, runtime source **3f723e01c6a2**, build timestamp **2026-10-10T09:13:07Z**. Binary SHA256: `2b51ec9808248fff5c10363218eb61c92e7b15195749ac139caf141ce5d10645`.

Verified normal library/Settings/Reading layout and synced playback. The final navigation sequence full → compact → Settings → Reading → full continued from 2:27 to 3:01 without pausing/resetting; the episode was left paused. Earlier sustained desktop playback ran over four minutes. Existing app data was preserved; earlier bundles are backed up under the ignored egress test-runtime directory.

The connected Pixel 8 initially passed playback, including native background playback, on the earlier 0.79.1 integration build. It disconnected before the final navigation/cache fixes could be installed. **Final physical-phone verification is pending.** The final normal APK is built, SHA256 `f88e8af66c008a3f956ce8965611324dc12b364a49de98a170a554cdf145d797`.

The initial phone observation window had one 290,043-byte study response and one 152-byte legacy coverage 404, without automatic full-download fallback. The final desktop log sample likewise shows one 290,145-byte initial analysis and one 152-byte coverage 404. These windows include navigation/backgrounding and are not controlled continuous-foreground or billing benchmarks. The disconnected Pixel's older build continued smaller 23–29 KB study responses; they have not been declared eliminated. Reconnect, install the final APK without wiping data, and repeat playback/navigation plus network observation.

## Independent review

Authenticated Claude Code CLI explicitly used **claude-opus-5-5** (verified from modelUsage). It reviewed the complete #85/#72 diffs and subsequent material fixes. Final reviewed runtime heads: **4cf5e9b7** (#85) and **e3f4b37b** (#72). Verdict: no concrete blockers in the egress changes. It did not approve unrelated #72 issues or claim a phone pass.

Confirmed findings fixed: settings write barriers/JWT scope, in-flight analysis retention, failure backoff, Reading status refresh, repeated auxiliary evidence reads, redundant dialog-close refreshes, and hidden page lifecycles after preserving the player. Snapshot monotonicity and honoring server Retry-After remain deliberate choices. Final version amendments fc3b54be and 318664fd also received Opus 5.5 review with no blockers. The app/extension feature thresholds inspected remain above both new extension versions.

## Release order and open gates

1. Savi #86 → #85; ASB #51 aligns the extension to **0.76.3**. Recheck main's version and retarget stacked bases before merging.
2. Resolve #72's pre-existing native accounting/translation/dependency blockers, perform the final Pixel check, then release the approved #72 stack with ASB #53 (**0.77.12**).
3. Preserve the Reading-aware `status` coverage implementation when reconciling #85/#72; register the module/route once. The integration build exercises both implementations together, but the actual merged PR tree must pass CI.
4. After the repository production workflow, compare Firebase and Supabase usage independently and inspect restore latency, pool waits and out-of-order fold reasons.

Live Cloud Run check: `savi-cloud-mobile-d5a601c0` still receives **100%** traffic; the reading tag has no live percentage. No new production revision/traffic promotion was performed. GitHub deploy/preview success alone is not proof that the backend changed; relevant Savi native/Rust PR jobs are skipped while stack/draft conditions apply. Local checks above are explicit.
