# `POST /v2/ai/chat`

> New here? See the [concepts primer](../README.md).

> Proxy an LLM chat completion through the cloud's multi-provider fallback chain. The cloud is the **sole holder of AI API keys** (SV-16): callers send messages and get back a completion; no LLM key lives in any client (extension, daemon, web/desktop).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/ai/handlers.rs::chat`

## Request

Path params: None. Query params: None. JSON body:

| Field | Type | Notes |
| --- | --- | --- |
| `messages` | `{ role, content, cache? }[]` | Required, non-empty. `role` is `system` / `user` / `assistant`. `cache` (optional, default `false`) ends a prompt-cache prefix after this message — see below. |
| `maxTokens` | number? | Completion budget (default 2048, hard cap 8192). |
| `profile` | `"quality"` \| `"fast"`? | Provider ordering. `fast` pulls Groq/Cerebras first (sub-second, for interactive segment/explain); `quality` (default) keeps the configured order — OpenRouter's Qwen first — for card enrichment + the episode gist. |
| `model` | `{ "<provider>": "<model id>" }`? | Per-provider model for **this call**, applied to the **user's own keys only**: when the user's key for the named provider serves it, it uses this model instead of the everyday one (`ai.model.<provider>`). Savi's own keys always run the model savi configured, whatever this says, so no request can choose what savi's account is billed for. A provider not named keeps its usual model; blanks are ignored. The client's choice for a purpose the cloud knows nothing about — scene practice keeps its own model (`chat.model.<provider>`), so scenes can run on Sonnet 5, where the prompt cache works, while everything else stays on Haiku. |

```json
{ "messages": [{ "role": "user", "content": "Explain は in 猫は寝る" }], "profile": "fast" }
```

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "text": "…", "provider": "groq", "model": "llama-3.3-70b-versatile", "truncated": false, "usage": { "inputTokens": 1700, "outputTokens": 90, "cacheReadTokens": 1300, "cacheWriteTokens": 0 } }`. `provider`/`model` identify which key served it; `truncated` is the stop reason (below); `usage` is the provider's own token accounting, present when it reported any (Anthropic and OpenAI-compatible providers do). `cacheReadTokens` is the only way to know a cache marker did anything. |
| `400 Bad Request` | `messages` is empty. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `502 Bad Gateway` | Every configured provider failed (or none is configured). |
| `501 Not Implemented` | No AI provider configured on this deployment. |

## Behaviour

- Fallback chain **OpenRouter → Gemini → Groq → Cerebras → OpenAI → Anthropic**, each enabled only when its key (env var / Secret Manager) is present. A transient error (429/5xx) is retried once before falling through to the next provider.
- Keys never leave the cloud. The daemon reaches this endpoint by **relaying the caller's Supabase JWT** (it verified that same token on the inbound `/v2/segment` · `/v2/explain` · `/v2/anki/mine` request); the daemon holds no key of its own.

### The user's own keys come first (SV-10)

A user may store their own provider keys via [`POST /v2/api-keys`](./post-api-keys.md). When they have, those providers are prepended to the chain — **their credentials are spent before savi's, on every AI path**, including the LLM fallback inside [`POST /v2/ai/translate`](./post-ai-translate.md) and the per-word glossing chain.

- **Order within a tier, never across it.** `profile: "fast"` still pulls Groq/Cerebras forward, but only among the user's own providers and then among savi's. A fast request spends the user's Anthropic key before savi's Groq one: "my keys first" is the promise, latency is only a preference.
- **The strong chain too.** `profile: "learning"`, watch review, scene coaching and episode discovery all run a fixed strong-model chain (Anthropic → OpenRouter → Gemini, each on a strong model). The user's key for each of those providers leads and savi's is the fallback. The *model* is the chain's strong default unless the user has set `ai.learningModel.<provider>` (the "Learning model" field in settings) — a separate choice from `ai.model.<provider>`, because a learner may well want Haiku for every scene beat and Opus for the cards the scene produces. It applies to the user's **own** key only; on savi's key the chain runs its strong default, so a learner cannot pick a model savi's account pays for (it could, by setting an expensive model and then deleting the key it was for). A user's key for a provider outside the chain (Groq, say) is not promoted into it.
- **Most recently added first.** Adding a key is how the user says "use this one" — with no reorder control in settings, oldest-first would mean deleting and re-pasting every other key to promote one. Note the *store* still returns `api_keys` rows oldest-first (the OpenSubtitles quota loop wants that); the chain reverses them. Each key carries its own `model`, so choosing a model is per key, not per account.
- **A user's keys make a deployment configured.** A cloud with no provider keys of its own answers `502` normally, but serves a user who brought their own. `501` still means the deployment has no `AiState` at all.
- **Assembled per user and cached for 60 s**, because `/v2/gloss` calls this chain roughly 900 times an episode. Adding or deleting a key invalidates that user's entry immediately, so an edit takes effect on the next request rather than within a minute.
- **A key that will not decrypt is skipped, not fatal.** The chain falls through to savi's, and the warning names the provider and row id — never the value.

### When the whole chain fails, the 502 says why

A failure names every provider, the model it was asked for, and what it said — because a bare "all AI providers failed" is unactionable, and the model id is usually the thing that has to change. When **every** provider rejected the model rather than failing to serve it, the message says so explicitly: that is a configuration fault, not an outage, and the two send an operator to completely different places.

### Prompt caching (`cache`)

A message with `cache: true` ends a **cacheable prefix**: everything up to and including it — system blocks first, then messages, in order — is served from the provider's prompt cache on the next request that starts with the same bytes. The **client** marks it, because only the client knows which prompts repeat: a scene's character and orchestrator prompts share a large stable head across every turn, while the planner runs once per scene, and caching a one-shot prompt is a write nobody reads back (1.25× the input price for nothing).

- **Anthropic**: honoured explicitly. Content is sent as text blocks and the marked block carries `cache_control: {"type": "ephemeral"}`. Below the model's minimum prefix the marker is ignored at no cost — and **silently**: no error, `cacheReadTokens: 0`, nothing in the console. The minimum is per model and not monotonic: **512 on Opus 5, 1024 on Sonnet 5 / Opus 4.8, 4096 on Haiku 4.5.** A scene's character prompt has a ~1300-token stable prefix, so it caches on Sonnet 5 and Opus 5 and never on Haiku 4.5 — the catalogue default — which is why the first measurement of this feature showed nothing. At most 4 markers per request; extras are dropped, not rejected.
- **Is it working?** Read `usage.cacheReadTokens` on the response. Zero on every call with an identical prefix means either the model's floor is above the prefix or the provider serving the call is not one that caches — `provider` says which.
- **OpenAI-compatible providers**: ignored — OpenAI caches any stable ≥1024-token prefix automatically, so the same prompt structure benefits with no flag. Others have no caching.
- Additive: clients that omit the field behave exactly as before.

The numbers, for a scene turn (measured on SV-10): the character prompt's system message — persona, rules, reply shape, worked examples — is ~1300 tokens and byte-identical across turns; ~400 tokens of transcript and vocabulary change. Write costs 1.25×, read 0.1×, so a 20-turn scene's ~25 character calls spend ~4,800 tokens on that prefix instead of ~32,800.

### Reasoning models and `maxTokens`

`max_tokens` bounds **thinking plus answer**, so on a reasoning model a tight ceiling does not shorten the reply — it deletes it, at random, whenever the model thinks for longer than usual. Two consequences:

- `reasoning_effort: "low"` is sent to providers where it has been measured (Groq today). It is opt-in per provider, because it is a real parameter on some APIs and an unknown field on others, and an unknown field is a `400` on the strict ones.
- **The cap is a guard rail, not a budget for the answer.** It was 4096, which is where the scene planner — the largest answer in the product at ~900 tokens of JSON, and the hardest think — ended up sitting exactly, and it came back cut off mid-brief with ~2000 tokens gone to reasoning. A cap the biggest legitimate caller has to sit at is not a guard rail, so it is 8192 and that caller asks for 6000. Raising it costs nothing on its own: a call is billed on what it emits, and the callers' own constants decide that.
- An **empty and truncated** reply now falls through to the next provider. It used to abort the chain, on the argument that "the ceiling is ours, so every provider would hit it" — but whether the ceiling is hit depends on how much the *model* thinks, and the next provider may not be a reasoning model at all.

### `truncated` — the completion hit `maxTokens`

`true` when the serving provider stopped because it ran out of budget rather than because it finished: OpenAI-compatible `finish_reason: "length"`, Anthropic `stop_reason: "max_tokens"`. An absent or unrecognized stop reason reads as **finished** — a false positive (never caching anything) costs far more than a false negative (one uncached answer).

A truncated reply that produced text is still returned, and the chain does **not** fall through to the next provider: the ceiling is the caller's `maxTokens`, so every provider would hit it — retrying would just burn quota to produce another fragment.

The **empty** truncated case is different, and used to be handled the same way by mistake — see "Reasoning models and `maxTokens`" above. There is nothing to return, so the chain continues to the next provider instead of stopping.

**Callers that persist a completion must not cache a truncated one.** These caches have no TTL and no invalidation, so writing a fragment makes a transient budget overrun permanent. The daemon's `explain_word` shows a truncated explanation but skips the cache write, so the next tap retries. Clients written against a cloud build predating this field see it absent, which correctly reads as finished.

## Related

- [`POST /v2/ai/translate`](./post-ai-translate.md) — DeepL-first translation over the same chain
- [`POST /v2/api-keys`](./post-api-keys.md) — where a user stores their own provider key
- Daemon consumers of the chat proxy: `/v2/segment`, `/v2/explain`, `/v2/anki/mine` (see `../daemon-api/`)
