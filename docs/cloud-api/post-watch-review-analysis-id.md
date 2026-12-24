# POST /v2/watch-review/analysis/{id}

Account JWT and enabled background review. Explicitly retries an eligible failed/deferred job, returning `{queued:boolean}`. A known Brainbase receipt is preserved to avoid repeating a possibly billed submission; optional Brainbase terminal-run recovery remains an operator concern.
