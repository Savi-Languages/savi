> **Historical evidence.** These results apply to the revision and environment tested.

# Regional database latency — October 11, 2026

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](../../README.md#which-docs-to-use)

## Environment and scope

Disposable Cloud Run **job**, `asia-northeast2`, contacting the same Supabase **session pooler (5432)** as savi-cloud. It exposed no HTTP service, received no application traffic, ran no app startup/migrations, and executed no data writes. The account was selected from the connected normal Savi app, not by guessing another learner. Production stayed on `savi-cloud-mobile-d5a601c0`, 100% traffic.

The real saved projection had **13,750 lemma rows**, 29,680 senses, 33,905 forms, 63,991 exposure-day rows and 19 review-day rows. All comparison samples produced identical reconstructed cursor/components. No vocabulary, IDs, connection string or content fingerprint was logged. Tests were bounded rather than replaying event history; failed preflight attempts fetched only aggregate counts/sizes.

## Measurements

Three alternating before/after pairs per condition. These are database-query timings using psycopg 3.2.10/libpq, with Python row conversion excluded. The final comparison requests binary results, matching SQLx's result format. They are **not Rust end-to-end handler latency** or container startup measurements. SQLx's prepare/acquire protocol adds round trips; do not present these numbers as live API timings. Fresh-connection totals additionally include the diagnostic session's read-only/time-limit setup, so query times below are the useful comparison.

| Query shape | Fresh connections, median (range) | Reused connections, median (range) |
| --- | --- | --- |
| Original cursor + five parallel component queries | 820 ms (814–1,088) | 810 ms (660–815) |
| New single-statement column arrays | 944 ms (928–951) | 630 ms (384–932) |

Final ping median: **81.39 ms** over 20 SELECT 1 probes (81.21–81.65 ms). An earlier exploratory text-protocol comparison showed the proposed serial transaction at **1,496 ms** versus **904 ms** for the old parallel shape on fresh connections. That exposed the avoidable regression; it was not used as a controlled binary-format comparison with the final query.

The final query costs roughly **125 ms more on a fresh connection** in this small sample, with a faster reused-connection median. This is an acceptable small cold-transfer trade for a consistent snapshot and one connection instead of five; it is not proof of p95 performance. Keeping the serial transaction would spend many more round trips. A single SELECT preserves MVCC consistency without introducing JSON aggregation or changing the tables.

Measured PostgreSQL DataRow payload/framing per restore fell from **9,224,778 to 8,236,035 bytes**, a **10.7% reduction**. These exclude TLS, protocol metadata and pooler overhead, and are not billed egress. Typed column arrays avoid repeated DataRow framing and JSON field names.

## Correctness and limits

Five real PostgreSQL tests pass: concurrent ingest/count consistency, concurrent publication/read consistency, stale-save fencing/late commits, an eight-client bounded workload, and complete snapshot round-trip including both card directions, null fields, repeated surface forms, maturity, exposure/review days, and form ordering. A separate collision test preloads 4,096 named statements; the revised reads neither create nor clear them.

Claude Code **Opus 5.5** independently reviewed the query and Rust decoder: no blocking defect. Conditional checks: migration 0017 enforces `(user_id,lang,lemma,position)` uniqueness; other array sort keys are the component primary keys. All queried types are PostgreSQL built-ins. The production entrypoint already rejects transaction-pooler port 6543. Reordering review days ascending is consistent with their set semantics.

The benchmark harness is `scripts/benchmarks/benchmark-snapshot-reads.py`, with frozen baseline queries in `scripts/benchmarks/snapshot-baseline-queries.json`. The temporary regional job has been deleted; no diagnostic remains scheduled or running. Raw aggregate-only results and review evidence are kept in the ignored `.test-runtime/egress/oct11-latency/` directory. Re-run only deliberately: a real-sized comparison itself consumes database egress. The script's row-text budget is not a billed-byte cap; binary framing can be larger.

After merge through the repository workflow, verify `db_read` duration and byte estimates and cold handler timings under normal use. The benchmark cannot establish billing reductions, p95 latency, container start time, or full-history rebuild latency.

## Query plan and event-delta tradeoff

The live database reports **PostgreSQL 17.6**. `EXPLAIN (ANALYZE, BUFFERS,
TIMING OFF)` for the final snapshot query took **179.392 ms** of server execution
(4.137 ms planning), used primary-key index/index-only scans, read cached blocks
and spilled no temporary blocks. An earlier per-node timing-on EXPLAIN reported
1,403 ms; per-row instrumentation materially distorts this workload, so it is
not used as the plain-query latency number.

Five alternating regional comparisons on a bounded 39-encounter tail measured:

| Delta query shape | Median | Range |
| --- | --- | --- |
| Prior parallel queries | 209 ms | 208–1,829 ms |
| Separate BEGIN + SET, consistent serial queries | 623 ms | 622–626 ms |
| Combined BEGIN, consistent serial queries (final) | 539 ms | 539–540 ms |

Combining transaction setup saves one round trip. The remaining ~330 ms is an
explicit consistency cost, accepted here to keep events/counts from one MVCC
snapshot. The max parallel outlier includes first-use connections. These are
libpq measurements; SQLx's protocol/acquire checks differ. No claim is made
that all reads are faster or that a 39-row tail represents every cold start.

The actual saved cursor had **25,581 encounters** after it. The diagnostic
refused to repeatedly download that whole tail and instead measured the
explicit bounded last-40-sequence sample. A real cold request must additionally
fetch/fold that actual tail. The snapshot-publication fixes are not yet live;
these measurements do not establish why this particular saved cursor lagged.
