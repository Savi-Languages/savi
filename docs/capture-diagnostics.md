# Investigating recording saves and recovery

The daemon keeps a local journal at `<library>/.diagnostics/capture.jsonl`.
It is separate from `.capture` and `.episodes`, so successful finalization,
cloud offload, or an episode deletion does not remove its diagnostic history.
The existing `finish-failed.txt` marker remains in failed capture directories.

Each JSON line contains a timestamp, unique attempt ID, episode/capture identity,
operation and stage, outcome, process ID, version, commit, build timestamp,
and resolved FFmpeg path. Failed operations include the error (including the
existing bounded FFmpeg stderr tail and exit status). Successful rebuilds include
audio size, duration, and subtitle count. No audio or subtitle text is copied.
These records are local diagnostics, not analytics, and are never uploaded.
Episode identifiers, paths and tool errors can contain private information;
inspect before sharing. On Unix the directory is private (0700), files 0600.

Origins distinguish `capture_finish_request`, `orphan_sweeper`,
`sync_import_request`, `take_selection_request`, `take_delete_request`,
`sync_reclaim_request` and `explicit_delete_request`. A sync-reclaim entry records
what the caller requested; it is not independent verification of cloud bytes.
Direct internal callers use `direct_finish` or `direct_rebuild`.

Read rows in timestamp order for the relevant episode. Pair started and terminal
rows by attempt ID. The last stage before a failure distinguishes validation,
segment measurement, take stitching, take persistence, silence measurement,
master stitching, and deliverable encoding. A later successful rebuild with
`sync_import_request` explains a recovery by cloud import. A subsequent cleanup
entry explains why the local audio and take store disappeared.

An operation abandoned during unwinding has an `abandoned` entry; a process
crash can leave only a start/stage entry. Neither proves completion. The journal
is flushed after each write. It rotates at 5 MiB, retaining one previous file
(`capture.previous.jsonl`), so old evidence eventually expires. A full disk or
unwritable library can prevent diagnostics too: failures are best-effort, reported
to stderr, and never change the recording result. This does not retroactively
recover missing logs or establish the cause of the October 1 Gate failure.
