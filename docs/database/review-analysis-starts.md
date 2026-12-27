# review_analysis_starts

Migration 0031. `(user_id,lease)` primary key and UTC integer day. Atomically records a conservative possible billed analysis start, not tokens or invoice cost. One lease reserves once; crashed or failed starts are not refunded. Receipts expire after30 days. Background preparation has three quarters of account/global capacity (minimum one when positive); remaining capacity serves hovers. A start may involve fallback routes plus one independent verification pass, each bounded by the shared pass deadline.
