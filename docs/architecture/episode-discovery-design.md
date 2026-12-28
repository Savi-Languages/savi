# Extra discoveries from watched episodes

## Decision

Keep up to 20 hover-led automatic admissions plus up to 10 AI discoveries per UTC
calendar day. Existing scheduled reviews do not consume a new-item slot. Explicit
extra targets are manual study choices. Discovery is opt-in, account-scoped and
uses the existing authenticated cloud API/strong learning model. No migration or
change to knowledge assertions is needed.

Scan complete saved subtitles, supply current Anki/Savi evidence and hover choices,
and accept only targets from recorded subtitle positions. A full downloaded track
alone does not establish that its ending was watched. Preserve full context while
excluding unseen cue positions as targets. Without a full track and source timing,
show unavailable; do not call a condensed sidecar a complete transcript.

The AI compares candidates together and returns an ordered list of zero to ten.
The server checks quote/index/lemma membership, known and already-saved exclusions,
proper-name/noise filtering, duplicate focuses, and source-specific quota. Stable
IDs and existing serialized admission transactions keep retries/device races from
spending twice. Cache a completed scan by episode transcript/coverage and day;
record model, ranking explanations and verified frequency evidence.

## Frequency research

Use measured episode lemma counts, prior exposure days, and the bundled JMdict's
matched-form commonness/nf priority data. No invented spoken frequency rank.
JMdict's nf bands group 500 newspaper-ranked words; priority labels are crude
commonness indicators, not sense-specific or spoken-language prevalence.
https://www.edrdg.org/wiki/JMdict-EDICT_Dictionary_Project.html

NINJAL distinguishes written BCCWJ and everyday-conversation CEJC. A future
corpus integration must check licensing and lemma/reading alignment, and identify
its corpus explicitly. Do not silently relabel newspaper bands as conversation.
https://clrd.ninjal.ac.jp/bccwj/en/freq-list.html
https://www2.ninjal.ac.jp/conversation/cejc/cejc-wc.html

## Current hover ranking

Hover assessment is one line at a time: save/skip/defer, contextual usefulness,
novelty and knowledge evidence, with confidence validation. Admissions occur in
arrival order, not a global best-20 batch. Episode review order is subtitle order.
The new discovery pass ranks its proposals together; it does not retroactively
reorder already-studied hover cards.

## Critique and safeguards

Claude read-only challenge highlighted concurrent quota consumption, inflection
mismatches, model-invented spans, repeated UI-triggered costs, and transcript upload
consent. Retain full transcript analysis as explicitly requested, with an opt-in
upload setting; use backend candidate validation and cached scans. No public web
search receives the user's transcript or learning history. Quota checks stay in
the existing account-serialized store path, and unadmitted discovery candidates
cannot bypass the limit through an episode session.

## Acceptance

Test separate quota exhaustion, duplicate retries, invalid/known/hovered/unwatched
picks, missing AI/transcript, zero-result scans and stale knowledge. Verify pending,
error and complete states on phone/desktop. Only enable for the requesting account
after the implementation and local rollout are verified.

## Verification and local rollout (2026-09-13)

- Cloud watch-review suite: 20 passed, including separate 20+10 quotas,
  source/known-word validation, cached retry, account isolation, zero results,
  and full-transcript context with recorded-only candidate positions.
- UI suite: 686 passed, plus three new full-track transport tests; focused
  transport/panel tests: 6 passed after the switch-feedback fix.
- Browser QA: 42 passed across six phone/tablet/desktop configurations;
  inspected rendered 320px and desktop results, including frequency evidence.
- Daemon: two subtitle-route tests passed, including the read-only secondary
  library used by Savi Feature Test.
- Built and installed the local Feature Test app and persistent test backend.
  The new authenticated endpoint responds with 401 without credentials.
- Mac locked during native walkthrough. The running desktop app still needs
  reopening, and the account's discovery opt-in/real AI scan were not completed.
  No learner grades or fabricated knowledge events were written by QA.
