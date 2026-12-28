#!/usr/bin/env python3
"""Read-only regional query benchmark, never an application or migration runner.

Requires psycopg[binary]==3.2.10 and DATABASE_URL. BENCH_QUERIES is the JSON
array of seven SELECTs extracted from Store::lemma_state_load (Postgres branch),
with $n placeholders converted to %s. Run in a disposable regional job.
Only aggregate timings/counts are printed, never connection strings or rows.
This measures database restore IO, not Rust assembly or container cold boot.
"""
import concurrent.futures
import hashlib
import json
import os
import statistics
import time
from pathlib import Path
from urllib.parse import urlparse


def require(condition, reason="Benchmark guard failed"):
    if not condition:
        raise AssertionError(reason)


def unpack(fields):
    return [
        list(zip(*(values or [] for key, values in fields.items()
                   if key.startswith(prefix + "_")), strict=True))
        for prefix in ("s", "n", "f", "e", "r", "l")
    ]


def snapshot_hash(cursor, data):
    rows = [cursor, *[sorted(group, key=repr) for group in data]]
    return hashlib.sha256(repr(rows).encode()).hexdigest()


def main():
    import psycopg
    endpoint = urlparse(os.environ["DATABASE_URL"])
    require(endpoint.port == 5432 and "pgbouncer" not in endpoint.query, "Session pooler required")
    queries = json.loads(os.environ.get("BENCH_QUERIES") or Path(__file__).with_name("snapshot-baseline-queries.json").read_text())
    require(len(queries) == 7)
    require(all(q.lstrip().startswith("SELECT ") and ";" not in q for q in queries))
    require(hashlib.sha256(json.dumps(queries).encode()).hexdigest() == "45d430b6ede85281371ee01be0f1c023dde4f7a61a68052fab37194f387c1c40", "Baseline query drift")
    candidate = os.environ.get("BENCH_CANDIDATE")
    comparison = "columnar" if candidate else "serial"

    def connect():
        c = psycopg.connect(os.environ["DATABASE_URL"], autocommit=True,
                             prepare_threshold=None, connect_timeout=15,
                             application_name="savi-readonly-latency")
        c.execute("SET default_transaction_read_only = on")
        c.execute("SET statement_timeout = '15s'")
        c.execute("SET lock_timeout = '1s'")
        c.execute("SET idle_in_transaction_session_timeout = '20s'")
        require(c.execute("SHOW transaction_read_only").fetchone()[0] == "on", "Read-only session not enforced")
        return c

    with connect() as discovery:
        # Explicit account from the connected normal app; never another learner.
        identity = discovery.execute("""SELECT user_id, lang, projection_version
            FROM lemma_state_cursor WHERE lang = 'ja' AND user_id=%s
            AND projection_version=7""", (os.environ["BENCH_USER"],)).fetchone()
        require(identity, "No snapshot to benchmark")
        sizes = [discovery.execute(f"SELECT count(*) FROM {table} WHERE user_id=%s AND lang=%s",
                                  identity[:2]).fetchone()[0]
                 for table in ["lemma_state", "lemma_sense_state", "lemma_form",
                               "lemma_exposure_day", "lemma_review_day", "lemma_scene_lapse"]]
        print(json.dumps({"kind": "preflight", "rows": sizes}), flush=True)
        require(1 <= sizes[0] <= 25000 and sum(sizes) <= 200000, "Deck outside bounded benchmark")
        text_bytes = sum(discovery.execute(f"SELECT coalesce(sum(octet_length(t::text)),0) FROM ({query}) t", identity[:2]).fetchone()[0]
                         for query in queries[1:])
        print(json.dumps({"kind": "preflight_bytes", "row_text_bytes": int(text_bytes)}), flush=True)
        pairs = min(5, 100_000_000 // (4 * int(text_bytes)))
        require(pairs >= 2, "Fixture exceeds 100 MB aggregate row-text benchmark budget")
    print(json.dumps({"kind": "fixture", "rows": sizes,
                      "row_text_bytes": int(text_bytes),
                      "queries_sha256": hashlib.sha256(json.dumps(queries).encode()).hexdigest()}), flush=True)

    def fetch(c, query):
        # execute receives libpq's full result. Python conversion stays untimed.
        return c.execute(query, identity if query == queries[0] else identity[:2], binary=True)

    def sample(mode, cold, pool):
        started = time.perf_counter()
        if cold:
            with concurrent.futures.ThreadPoolExecutor(max_workers=6) as workers:
                pool = list(workers.map(lambda _: connect(), range(6 if mode == "parallel" else 1)))
        connected = time.perf_counter()
        try:
            if mode == "parallel":
                pool[0].execute("DEALLOCATE ALL")
                cursor = fetch(pool[0], queries[0])
                with concurrent.futures.ThreadPoolExecutor(max_workers=6) as workers:
                    data = list(workers.map(lambda pair: fetch(*pair), zip(pool, queries[1:])))
            elif mode == "serial":
                c = pool[0]
                c.execute("BEGIN")
                c.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                cursor = fetch(c, queries[0])
                data = [fetch(c, q) for q in queries[1:]]
                c.execute("COMMIT")
            else:
                cursor = pool[0].execute(candidate, dict(user=identity[0], lang=identity[1], version=identity[2]), binary=True)
            ended = time.perf_counter()
            results = [cursor, *data] if mode != "columnar" else [cursor]
            data_row_bytes = sum(7 + 4 * c.pgresult.nfields + sum(len(c.pgresult.get_value(i,j) or b"") for j in range(c.pgresult.nfields)) for c in results for i in range(c.pgresult.ntuples))
            if mode == "columnar":
                record = cursor.fetchone()
                fields = {column.name: value for column, value in zip(cursor.description, record)}
                cursor = [record[:3]]
                data = unpack(fields)
            else:
                cursor = cursor.fetchall()
                data = [c.fetchall() for c in data]
            require(cursor and [len(rows) for rows in data] == sizes, "Snapshot size changed; rerun quiescent")
            # Data fingerprint detects fixture changes without revealing vocabulary.
            fingerprint = snapshot_hash(cursor, data)
            result = {"kind": "sample", "mode": mode, "fresh_connections": cold,
                      "connect_ms": round((connected-started)*1000, 2),
                      "read_ms": round((ended-connected)*1000, 2),
                      "total_ms": round((ended-started)*1000, 2), "data_row_bytes": data_row_bytes}
            print(json.dumps(result), flush=True)
            result["fingerprint"] = fingerprint
            return result
        finally:
            if cold:
                for c in pool:
                    c.close()

    results = []
    with connect() as ping:
        timings = []
        for _ in range(20):
            start = time.perf_counter()
            ping.execute("SELECT 1").fetchone()
            timings.append(round((time.perf_counter()-start)*1000, 2))
        print(json.dumps({"kind": "ping", "n": len(timings), "median_ms": statistics.median(timings), "min_ms": min(timings), "max_ms": max(timings)}), flush=True)
    # Alternating order limits warm-cache/order bias. At most five pairs per
    # condition, bounded to 100 MB of returned row text across the entire job.
    for cold in [True, False]:
        pool = [] if cold else [connect() for _ in range(6)]
        try:
            for i in range(pairs):
                for mode in (["parallel", comparison] if i % 2 == 0 else [comparison, "parallel"]):
                    results.append(sample(mode, cold, pool))
        finally:
            for c in pool:
                c.close()
    require(len({r["fingerprint"] for r in results}) == 1, "Fixture changed across samples")
    print(json.dumps({"kind": "fixture_stable", "value": True}), flush=True)
    for cold in [True, False]:
        for mode in ["parallel", comparison]:
            rows = [r for r in results if r["mode"] == mode and r["fresh_connections"] == cold]
            print(json.dumps({"kind": "summary", "mode": mode, "fresh_connections": cold,
                "n": len(rows), **{metric: {"median": statistics.median(r[metric] for r in rows),
                "min": min(r[metric] for r in rows), "max": max(r[metric] for r in rows)}
                for metric in ["read_ms", "total_ms"]}}), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Connection exception strings may contain a secret endpoint or user.
        print(json.dumps({"kind": "failed", "error_type": type(error).__name__,
                          "reason": str(error) if isinstance(error, AssertionError) else "redacted"}), flush=True)
        raise SystemExit(1)
