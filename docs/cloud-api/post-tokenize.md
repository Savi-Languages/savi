# POST /v2/tokenize

Supabase bearer required. Body `{lang,text}`; maximum 16000 UTF-8 bytes. Returns `{lang,tokens,rawTokens}`. Each token is `{text,reading:string|null,lemma:string|null}`; concatenating token text reconstructs the exact original input including spaces, newlines and punctuation. Uses the same pure annotation and compound merging as desktop. Unsupported language or oversized input: 400.
