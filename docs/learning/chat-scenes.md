# Scene practice (SV-10)

> A roleplay conversation in the target language, built from the words you owe review on.

Roadmap stage 3 is "close the production gap". Savi measures what you hear and read, and drills recognition with flashcards; a scene is the surface where you **produce** language. The issue's own caveat is the design constraint that matters — *"despite what this looks like, it might not be a simple LLM wrapper"* — and everything below is what that means in practice.

## The shape of it

```
due words ──► planner ──► scene brief ──► orchestrator ──► debrief
  (SRS)       (1 call)   goal, cast,      (per turn)      (counted +
                         beats, words      ▲      │         1 call)
                                           └──◄───┘
                                        coverage steers
```

### Three words that mean three different things

- **Planner** — one call, once per scene. It invents the situation: setting, goal, cast, who is in the room at the curtain, the beats, the vocabulary. It is its own entity, not a phase of anything else: it runs at a different cadence, on a different profile (`quality`, 6000 tokens), with different knowledge (it is the only component that sees the 300-word pool), and its failure is fatal where the orchestrator's degrades.
- **Orchestrator** — one call per turn. The scene's referee: who speaks, who is present, who arrives, which word this moment calls for, whether the goal has resolved. Five of the seven fields it returns are routing.
- **Narrator** — a *voice*, not a component. The orchestrator writes in it, and a line written in it is attributed to the `NARRATOR` speaker in the transcript: *"You push through the stairwell door and climb to the third floor."* That string is in every stored scene, which is the other reason it keeps the name.

So: the orchestrator doubles as the narrator, speaking in the narrator's voice. `narration`, `repairNarration` and `narrationLangName` all refer to the prose, and keep their names.

A chat box wired to `/v2/ai/chat` would take a week and teach nothing reliably: the words you need would appear by luck, the character would talk like a novel, and nothing would flow back into your word data. The value is in four mechanisms.

## 1. The scene is planned before it is played

One planner call commits to a setting, a goal, a cast and a **per-beat word plan** — *then* the turn loop runs against that commitment. That is what lets coverage be steered rather than hoped for.

The candidate pool is deliberately far larger than one scene can use (300 due words, both directions, ~3–4k prompt tokens) and there is **no quota**: a scene that uses eleven words well beats one that jams in thirty and reads like a drill. Words ranked by the *production* direction are marked "aim to elicit" — those are the ones you should be pushed to say, rather than merely understand.

- `lib/chat/prompt/planner.ts`, `lib/chat/scene.ts`

### The plan is the orchestrator's, not the cast's

A brief's `beats[].intent` is read as `beats[turn].intent` — a script indexed by turn NUMBER. When the learner moves faster than the plan (they explain the problem in their opening line), the plan is behind, and a character handed "where this moment is going" performs a beat the conversation has already passed. That is an official who asks *"¿Necesita ayuda?"*, is told the passport is missing, and answers *"¿Todo bien? ¿Necesita asistencia para reportar la pérdida?"* — beat two, on schedule, to someone who had already answered it.

So the intent goes to the **orchestrator only**. It can weigh a stale beat against what actually happened; a character just plays it. A character gets the transcript, what just happened, and the scene's vocabulary — and `MOVE_FORWARD_RULE`, because `KNOWLEDGE_RULE` says what you know and says nothing about acting as though you know it.

**The plan is indexed by the current brief's beats, not by the turn counter** (`planFrom`). A re-plan adopts a brand-new list of beats while `turn` keeps climbing (it is the save sequence), so `beats[turn]` looked up the extension's `beats[0]` at index 12. Undefined, every turn, for the whole extension: no intent for the orchestrator and no word plan for anybody, which is what a scene reads like when it drifts.

**The vocabulary is chosen from what the scene still OWES** (`steerFor`), not read off `beats[i].pull`. Reading the pull directly nudged characters toward words already said and — far worse — handed them *nothing at all* once the scene outlived its planned beats, which is most of a five-minute scene. The plan writes a handful of beats; a real scene plays many more. This is the mechanism behind a counter that sat at 0/6 while the conversation went on around it.

### There is no commitment — a lexicon, a count, and nothing owed 

It was a list: six specific lemmas, chosen before a line of dialogue existed, every one of which had to land. Three of them went to each character as *"work these in if they fit"* — picked blind against a line the model was about to write anyway, with a strong permission to skip them. So they were skipped, every turn (count stays at 0/6), or forced (a line bent around a word). The founder's diagnosis: the orchestrator never knows what a character is about to say, so a small blind pick either misses or twists the dialogue.

The fix is not a bigger checklist — that gets *more* contrived with every word. It is a different instruction. **Insertion versus selection.** "Work these in" is an obligation per word; "when you reach for a word, prefer these" is a register, and a register gets *better* with more words, because the chance that one fits the line the model was already writing goes up. The failure modes are asymmetric too: a bad word in a checklist gets forced in, a bad word in a register gets ignored.

So the **planner** writes a `lexicon` — every due word from the pool that could plausibly come up in the situation it just invented, typically 15–30. The planner is the one component that saw both the pool and the situation, so the list is scene-coherent by construction; the raw pool is where "aubergine" lives. Characters get the outstanding part of it as `<vocabulary>`, framed as *this person's register* — thirty bare lemmas is ~70 tokens — and **any** of them landing counts. The orchestrator gets the head of the same list, since it shapes the situation rather than saying the words.

**And no denominator.** For one iteration the count had a *quota* — "land any N" where N was the number of words the planner wrote beats around — on the argument that the old commitment's *size* was honest even if its membership was a guess. The founder's question was the right one: why commit to a number at all? A register is not a debt, and a scene owes nobody N words. The header now reads `7 words`: how many due words have come up, full stop. Every word in every NPC line was already an encounter (`npcReadPayload` sends the whole line), so the register pays into the word data whether or not anyone is counting.

**The register alone was not enough, and the diagnostics said so.** Measured on a real scene: nine character calls, thirty words offered every time, the gate fired once — and one line carried a word. *"When you would naturally reach for a word and one of these says it"* only ever swaps a synonym in, and most register words are not synonyms for anything the model was going to say. They are **angles** — `riesgo`, `medida`, `cubrir` — that the line has to be *about*. Two changes, both prompt-level and both measured by the diagnostics: the character is asked to **aim for one per line** ("choose the angle that lets you"), and the **orchestrator names the one word** this moment gives each speaker a reason to say (`focus`). The old three-word nudge was picked blind, before the line existed; this one is picked by the component that has read the moment, it is one word, and it is optional. `TurnDiagnostic.focus` records it, so the next scene says whether it landed.

**The difficulty gate is the real brake**, not any list size: it rewrites any line over 40% unrecallable content words, and due words are by definition unrecallable, so roughly two per line is the ceiling — on the gain, and on the incoherence.

The debrief lost its *"Didn't come up"* row: the lexicon is thirty candidates the scene never promised one by one, and listing the twenty-five it did not reach as "still waiting for a scene" is a wall the learner was not owed.

**A target that is not a pool lemma is dropped at parse time.** Coverage matches by lemma, against what `/v2/gloss` resolves a surface to, so a planner that writes `"la maleta"` or `"facturar el equipaje"` has named something nothing can ever match. Each pull and lexicon entry is resolved back to the pool (exact, then article-stripped, then by token) and anything left over is discarded — a word that cannot count is not a word to offer.

The just-spoken line is also no longer printed twice. It was the last line of the transcript *and* the whole of `<just_now>`, and "is everything all right?" is a sensible reply to hearing the same sentence twice.

### The prompts are moving to the cloud (in progress)

Every prompt below is built in `packages/ui/src/lib/chat/prompt/` today, which
means a prompt edit ships as a tagged desktop release and a user download — for
the most-churned text in the product, while the cloud redeploys on merge. So
all seven of them (planner, character, the inline simplify re-ask, orchestrator,
debrief, correction, and `shape.ts`'s repair ask) are being ported to
`crates/savi-cloud/src/sim/`, behind four stateless endpoints: `POST
/v2/chat/{plan,turn,debrief,correction}`. The client keeps the cast, the
transcript, the coverage ledger and the settings and sends the facts each prompt
needs; the cloud owns the prompt text, the provider chain, the parse, and the
repair/retry loops that re-prompt.

**The prompts never cross back.** Responses carry the parsed result plus
`provider`/`model`/`usage`, never the assembled `messages`; `ApiError` has no
`detail` field, so a fragment has nowhere to ride out; and a saved scene stores
the brief and the transcript, which is model output and the learner's own words.
The move reduces exposure rather than adding any: the prompts are in the web
bundle today, readable in devtools.

Until the endpoints land, the file paths cited in the sections below are still
where the prompts run. `sim/mod.rs` carries the invariants; the per-endpoint
pages under `docs/cloud-api/` arrive with the handlers.

### Stable first, volatile last — the prompts are shaped for caching 

Everything that is the same on every turn of a character's scene — who they are, the rules, the reply shape, the worked examples — is the **system** message; everything that changes turn to turn is the **user** message. That is the ordering the prompting guidance recommends anyway, and it is what prompt caching needs: a provider caches a *prefix*, and the reply shape and examples were uncacheable for as long as they sat below the transcript. Measured: the character's system message alone was 549 tokens, under Anthropic's 1024 minimum; with the format and examples in it, ~1300 — read from cache from the second beat on. The system message carries `cache: true` on [`POST /v2/ai/chat`](../cloud-api/post-ai-chat.md); the planner's does not, since it runs once per scene.

The orchestrator's acted/spoke rule moved out of the system message for the same reason: it flipped the prefix between two texts turn to turn. Its prefix is ~940 tokens with the scene header in it — borderline against the floor, accepted rather than fought, since the orchestrator is one call a turn and a character is one to three.

Three caveats worth knowing. Anthropic is **last** in savi's own chain and `profile: "fast"` sorts Groq/Cerebras ahead, so this pays off for a user whose *own* key tier is Anthropic — and the reordering itself pays off everywhere, because OpenAI caches the same prefix automatically. **The minimum cacheable prefix is per model**: 512 on Opus 5, 1024 on Sonnet 5, **4096 on Haiku 4.5** — the catalogue default — so on Haiku the ~1300-token prefix never caches, silently. The first real measurement of this feature was a console showing no cache activity at all, for exactly that reason. And so it is never invisible again, every character call's diagnostic now records `provider`, `model` and the provider's `cacheRead`/`cacheWrite` counts, read off `usage` on the chat response.

**Scenes have their own model** (`chat.model.<provider>`, under Scene practice in settings). Scenes are the one place the cache pays, and the floor is per model — so the scene's model is a separate choice from the everyday `ai.model.<provider>`, and a learner can run scenes on Sonnet 5 and leave everything else on Haiku. Every scene call — planner, orchestrator, character, correction, debrief — sends it as `model` on `POST /v2/ai/chat`; the cloud applies it to whichever provider serves and knows nothing about scenes.

### The log is turned around for whoever is reading it 

Every narrator line and every other character's gesture is written to the **learner**: "you" is the player, and a character is a name. That is right for the learner and wrong for the character reading the same text. Observed live in *The Fever in the Night*: Martín's own log read *"Martín sits up slightly, gripping **your** wrist"*, *"Rosa moves toward Martín, but **he** sits up"* — and then `<just_now>` said the player was asking *you* to help get someone to the car. A model told "you are Martín" while reading a log where Martín is "he" and "you" is somebody else resolved the contradiction the obvious way: it answered as the helper, and its gesture said so — *"reaches toward Martín's shoulder"*.

`toCharacterPerspective` rewrites each direction before the ledger row is built: the player's "you"/"your" becomes "the player"/"the player's" first, then the reader's own name becomes "you"/"your" with the same one-word agreement fix `toSecondPerson` uses. In that order, or the second would eat the first. A dangling "he" after a rewritten name stays; the anchor is what matters. English only, like the rest of `person.ts`.

Two structural checks back it up. **A gesture that names its own actor anywhere** is now a fault, not only as the first word — as the subject it is narration with the gesture hiding inside (strip the name); as a *mention* it is somebody else's gesture (drop it, and the retry says *you ARE Martín*). And **an arrival is matched by name as well as id**: the same scene had the orchestrator enter Rosa a second time as `rosa` when `vecina — Rosa` was already listed. The duplicate is dropped and anything the orchestrator said about `rosa` that turn is routed to the Rosa who was already there.

**Each character call leaves a record** (`TurnDiagnostic`, saved on the turn part): register size offered, shape faults, whether the retry won, whether the difficulty gate fired and whether its rewrite was kept, and which lexicon lemmas the line finally carried. Counts and flags, never text. It exists because a stored transcript cannot say *why* a line carried no words — the model declined them, or the gate rewrote a line that had them — and those need opposite fixes.

**Lines play in turn.** `speech.speak` cancels whatever is sounding — right for a replay tap, wrong for a turn where two characters answer: the second line cancelled the first mid-word and the learner heard only the later one. A scene's lines now go through `voiceQueue`: each waits for the one before it, `settled` is when the last falls silent, and a stop drops what is still queued rather than letting the next line start. A replay tap still interrupts.

## 2. Characters know only what they heard — and only if they were there

**Presence.** Observed in *The Flooded Apartment*: the learner climbed to the third floor and the superintendent went on answering from the lobby — *"¡Espera! Cierra el agua…"*, gesture *"glances back up at the cascading water"*. Nothing tracked where anyone was. Every line went to every character on the `scene` channel, and any character could be named as a speaker on any turn.

`SceneState.present` is who is with the learner right now. The **orchestrator** is the only component that knows where people are, so it says: its reply carries `present` — everyone with the learner *after* this turn — and the prompt tells it who is here and who is elsewhere at the start of each turn. The **planner** says who is there at the opening (`brief.present`), so a cast member written to arrive later is in the cast and not in the room. Then the code holds the orchestrator to it:

- every line is delivered on `withThePlayer(present)` — the learner and whoever is with them — never scene-wide; the recipients are written onto the line (`heardBy`) so a restored scene rebuilds the same channels
- a speaker who is not present is dropped after parsing, whatever the orchestrator said
- the default responder is chosen among the present; a learner alone in a stairwell is answered by nobody
- an arrival is present by definition; a re-plan leaves people where they are
- the one-hop fast path counts who is *here*, not the cast — a three-person scene with one person in the room is a one-person exchange

A character who stayed behind has a gap in their log where the third floor happened. That is `KNOWLEDGE_RULE` doing its job with a channel that finally means something: the private-channel machinery in `cast.ts` was built for exactly this and had never been used.

**Time passes for whoever is away.** Presence alone would freeze a character who stepped out: their channel gets nothing, and when they come back their spawn plays them as if no time had passed. So on the turn someone is back with the learner, the orchestrator — omniscient, and already the one deciding who returns — writes one line of `meanwhile` for them: what they did while away, in the narration language, about them by name. It goes on the transcript with `heardBy: [them]` and **nobody else** — delivered before they speak, so it is what they know when they do; turned into "you" by the ledger like any other direction. The learner never sees it: `heardByPlayer` is the one predicate the transcript view, TTS, the write-back, the debrief and the correction prompt all ask, and a line the learner was not there for is not an encounter they had. The orchestrator's own view of the transcript keeps it, since it wrote it.

**The empty pool.** The same scene's lexicon was `["burst", "pipe", "water", …]` — English. It had been planned before the review session loaded, from a pool of `[]`, and `parseSceneBrief` treated an empty pool as *no* pool and passed the words through. Twenty-one lemmas no Spanish gloss could match; a counter at 0 for the life of the scene. Now an empty pool resolves every word to nothing, the planner is told not to invent any, and **Begin is disabled until the words have loaded**.

The diagnostics from that scene also settled the Fever question: nine character calls, the difficulty gate fired once. The low word rate there was scene design, not the gate.

### Characters know only what they heard

Straight from the aviation-sim pattern, and the thing most likely to fail. Each speaking character is a **separate LLM call** briefed with its persona sheet and its own verbatim transcript — nothing else. A model holding every character's lines in one context has no way to *unknow* them, so prose discipline ("remember, Maria wasn't there") is exactly what leaks.

`cast.appendToChannel` is the **only** function in the codebase that writes a transcript, and it computes recipients from the channel rather than trusting a caller to remember who was present. A restored scene rebuilds its channels by replaying through the same writer, so there is no second path that could disagree.

**The orchestrator can bring someone on** (`enter`), and until it could, a scene that produced a new person produced a **mute** one. Only the cast has a persona and a channel, so a character the orchestrator merely *described* arriving could be seen acting for the rest of the scene and never say a word — reported from a real session. Forbidding the orchestrator to invent people would have been the wrong fix: scenes legitimately send you to somebody else, and the planner prompt asks for exactly that. So the orchestrator returns a full persona sheet, `beat.ts` adds them to both the brief's cast (who is here) and the `Cast` (who has a voice), and they can speak on the turn they arrive — arrivals are parsed *before* `speakers` is filtered, or the newcomer is stripped from the very reply that introduced them.

Their channel **starts empty**: someone who walks in halfway through did not hear the first half, and what they *do* know is whatever the orchestrator wrote into their `knows`. The cast is capped at `CAST_CEILING`, since every character is a separate call per turn. A bare id in `speakers` with no sheet is still dropped — `enter` is the way in precisely because it comes with a persona.

Arrivals ride on the **turn part**, not on a head rewrite: the head holds the transcript as of the last re-plan and the parts hold the turns after it, so rewriting the head mid-scene would restore those lines twice. (It already could — a re-planned scene rewrote the head while its parts were deliberately kept, so a reopened extension replayed its earlier turns after the new opening. `fromSaveBody` now dedupes by line id.)

- `lib/chat/cast.ts`, `lib/chat/prompt/character.ts`

## 3. The beat's shape and length are enforced in code

A beat is a **contract**, and the prompt rule is the *last* line of defence for both halves of it. The same three layers apply to each:

1. **measure** — `shape.problems()` for the beat's shape, `brevity.measure()` for its length;
2. **retry once**, naming every violation found (`shape.repairAsk`) rather than restating the rules — the rules were already in the prompt the model just broke. Shape and length share the one retry, because two round trips to fix one bad reply is a round trip wasted;
3. **repair regardless** — `shape.repair()` and `truncateAtSentence()` run on whatever came back, retried or not. This is the layer a learner is actually protected by: a second model call is a chance, not a guarantee.

### What "shape" means

`say` is spoken words in the target language; `do` is what the character physically does, in the narration language. Models mostly comply and, when they do not, they do it in recognisable ways — each one a defect the learner sees, because speech filed under `do` is never spoken, never glossed, never counted as an encounter, and renders in the wrong language.

### A character sees one chronology, one fact per row

A character receives everything that happened, so in principle it has seen every gesture. In practice a gesture used to be one parenthetical inside a line of dialogue, and a model reads that block as *conversation* — it tracks who said what and loses who is **holding** what. That is how one character came to say *"pásame la mopa"* while holding out a mop, to a player who had never had one.

`sceneLog` gives every fact its own row, stamped, oldest first:

```
02:02 PM — María: "¿Necesita ayuda?"
02:02 PM — María holds out a mop
02:03 PM — the player: "Sí, gracias"
```

This was briefly **two** blocks — a prose transcript plus a separate state ledger — and that was one step too far. They are all facts about the world, and splitting them printed every gesture twice: once as a parenthetical, once as a row. This codebase has already been bitten by exactly that, when the learner's line appeared in both `<transcript>` and `<just_now>` and a character read it as two utterances. What actually does the work is **the row, not the separation**: a gesture that is its own line stops reading as an aside, and the block is framed as what is *true* rather than as what was *said*.

Nothing in it is inferred and nothing is asked of a model — every row already happened. It costs no call and cannot hallucinate, because it has nothing to invent from. Narrator lines are included with no actor, because *"the water spreads across the floor"* is true of the world, belongs to no character, and exists nowhere else in usable form.

**Public by construction**: built from the spawned character's own channel, which is what they personally witnessed — so private channels keep working for free if they are ever used.

### Two more, on everything the learner reads

- **The learner is "you", never "the player".** A scene is something you are *in*; "The player must complete the paperwork" describes someone else playing a game. Stated in the planner and orchestrator prompts and **fixed anyway** in what comes back — no retry, because it is cosmetic and a substitution costs nothing where a round trip would be paid every turn. The substitution is the easy half: `toSecondPerson` also fixes the agreement the old subject left behind ("The player needs" → "You need", not "You needs"), and only ever touches the word directly attached to the subject it replaced. English only, deliberately — a French narration would say "le joueur", and catching that is a phrase list per language, the same trap this file refuses for speech verbs.
- **Title, goal and opening are in the narration language.** They are chrome: they sit in the page header and the scene list, outside the fiction. That means the learner's own language unless they have turned on target-language narration, in which case they asked for this too. Prompt-only — asserting a language is exactly the check `shape.ts` explains it cannot make.

### The field's name and shape did more than its prohibitions

The body field was called `do` and specified by four things it must not contain — no dialogue, no quotation marks, no summarising what is said. Models kept writing *"María asks you to hand over any form of identification and the required documents for the procedure"* anyway.

The name was doing the damage. `do` means *what happens*, which is narration's own question, so a free-text field called that gets a **sentence** — and a sentence about a character reaches for what they said. The prohibitions were patching a hole the field's own name kept opening.

It is now `gesture`, specified by shape: **one verb phrase, no subject, at most `GESTURE_MAX_WORDS` words**, with three worked examples in exactly that form. You cannot gesture *that somebody asked you for documents*. The prohibitions fall out of the shape instead of being listed, and the two checks that back it (`named_actor`, `gesture_too_long`) test the shape rather than the content — no verb list, no noun bank, nothing language-specific. Both catch the sentence above, independently.

The wire still accepts `do` and `did`, for scenes saved before the rename and for models that ignore it.

### Where the prompt is the mechanism

Two constraints have no structural signature, so they are carried by the prompt's *shape* rather than by a checker — built on [Anthropic's prompting guidance](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices): separate kinds of content with XML tags, and pin format with worked examples.

The character prompt is therefore sectioned (`<transcript>`, `<just_now>`, `<output_format>`, `<examples>`) and **each field names its own language, on the field**. Language drift in structured output is a documented systematic failure: a model told "narration is in English" at the top of a prompt will still write a Spanish stage direction, because by the time it is filling in `do` that constraint is a paragraph away and the field is not labelled with it.

The examples are **schematic on purpose**. The language pair varies per learner, so a Spanish example in front of a Japanese scene would plant the very drift it was meant to prevent — and what an example has to teach here is not vocabulary (the transcript above it is full of real target-language text) but which field takes which kind of content, which is language-independent. Three correct, two wrong; both wrong ones are failures seen in real scenes, each with its reason attached, because a rejected example with no explanation teaches the shape without the rule.

**Reported speech** has no punctuation to catch it the way a quotation mark does, so it needs the one thing this file otherwise refuses: a word list. It takes **two independent signals**, and the reason is instructive — the first version took one, a speech verb, on a comment claiming those were "only verbs whose object *is* an utterance". They are not; they are verbs that *can* take one, and it deleted five real directions out of five:

> repeats his hand-pointing · answers with a nod · adds a stamp to the form · states the form on the counter · repeats the gesture

`reportsSpeech` now needs a speech verb **and** either the grammar of reporting (a `that` / `if` / `whether` / infinitive clause) or an object that is itself made of words. *"Repeats the instruction"* reports speech; *"repeats the gesture"* does not, and the noun is the entire difference.

The two arms are not equally strong, and it is worth knowing which is which. The **grammar** arm is closed-class — English has a handful of complementizers, and a body cannot point *that* something or nod *whether*; it needs no maintenance. The **noun** arm is an open-class word bank, and it repeated the verb list's mistake one level down: its first version held `name`, `address`, `price`, `number`, `details`, which are uttered as readily as they are written on a form, so *"adds her name to the list"* was deleted as speech. Every entry now names a thing that exists **only** as speech. It is deliberately incomplete — *"repeats the announcement"* is caught, *"repeats the rules"* is not — because a miss falls back to the prompt rule, which is where this started, while a false positive costs the learner a line they never see. The bar is higher for this check than for the punctuation-based ones because its repair **deletes a clause the learner never sees** — a false positive here costs content, where a missed one costs only a sentence the prompt rule was already aiming at.

Still **English only**: the direction is written in the NARRATION language — the learner's own — and a per-language list is six lists that drift. Other narration languages fall back to `NO_REPORTED_SPEECH_RULE` and the matching orchestrator rule.

| Detected | Repaired by |
| --- | --- |
| `dialogue_in_action` — the whole beat narrated into `do`, dialogue quoted inside it | lifting the quotation into `say` (or dropping it as a duplicate) and closing the seam |
| `attribution_in_speech` — `say` opens `"María: …"`, a script rather than a spoken line | stripping the prefix |
| `narration_in_speech` — `*se encoge de hombros*` or `(she smiles)` inside speech | **moving** it to `do`, not deleting it — it is real information in the wrong field |
| `multiple_turns` — an exchange played out in one reply | the retry; there is no safe way to split it after the fact |
| `reported_speech` — the gesture describing what is said ("repeats the instruction", "explains the price") | deleting the clause; the utterance is already in `say`, and this is a second-hand copy that arrives first, in the wrong language |
| `named_actor` — the gesture names the character performing it | stripping the name, which leaves the verb phrase that was hiding inside the sentence |
| `gesture_too_long` — a sentence where a phrase belongs | the retry |
| `too_long` | `truncateAtSentence` |

Every rule is deliberately conservative — each matches a pattern that is *never* legitimate in the field it was found in. A false positive costs a wasted round trip **and** teaches the model to mangle a line that was fine, so `"Te digo una cosa: no puedo"` must not read as an attribution (which is why that check is bounded to two words, not to a character count). `repair` is idempotent, and a test asserts that what it returns no longer violates the contract.

There used to be a defence above these — a tight `maxTokens` that made a monologue "physically impossible" — and it is gone, because that was never true of a **reasoning** model. `max_tokens` bounds thinking *and* answer, so a tight ceiling does not shorten a reply; it deletes it outright whenever the model happens to think for longer than usual. Measured on Groq's `gpt-oss-120b`: reasoning for one identical orchestrator prompt ranged 372–1318 characters, and at a 300-token ceiling it returned nothing about **one turn in five**. The budgets are now cost bounds with headroom, `reasoning_effort: "low"` is sent where the provider supports it (which also made the call ~4× cheaper), and brevity is enforced only by the layers that MEASURE the reply — the model-independent ones.

The planner was the one budget that never got that treatment, and it is the one that could least afford not to: the brief is the largest answer in the feature (~900 tokens of JSON — a title, a setting, a goal, an opening, up to five persona sheets, the beats and a 15–30 word lexicon) and the hardest think. At 2500 tokens a real session came back cut off mid-beat after 1622 characters, which is ~480 tokens of answer: the reasoning had taken ~2000 and the ceiling deleted the rest of the scene. It is **6000** now, and the cloud's `MAX_TOKENS_CAP` was raised to 8192 to allow it: 6000 gives the reasoning ~5× the answer's size before it can starve it, which is the margin the beat and orchestrator budgets already carried for far smaller answers. Headroom is not the whole fix, though, because a ceiling that cut the first reply cuts the second one in the same place — so a truncated brief now retries with `withSmallerBrief`, which sends the cut-off text back as the assistant turn (the model can see exactly where it stopped) and asks for the same brief in less space: fewer people, fewer beats, the lexicon kept. The two failures are also no longer one code: `brief_truncated` ran out of room and `brief_unparsable` wrote prose where JSON belonged, and only the first is about a token ceiling.

The same incident exposed a second bug behind the first. The planner's one retry sent the **identical** request, so a ceiling that cut the first reply cut the second one in the same place: two expensive calls, one answer, and `attempts=2 truncated=true` to show for it. A retry that changes nothing is not a retry. `withSmallerBrief` now goes out when — and only when — the previous attempt was *truncated*, handing the cut-off text back as the assistant turn (the model can see exactly where it stopped, which beats any number of words about length) and asking for fewer people and fewer beats. A reply that would not **parse** still gets the same request again, which is what a transient garbling deserves. The two outcomes are now different faults with different fixes: `brief_truncated` carries `outputTokens` next to the ceiling, because a small answer under a large ceiling is the only readable signature of reasoning eating the budget.

Budget is ≤2 sentences and ≤50 words — or ≤100 characters for Japanese/Chinese/Korean, which have no inter-word spaces and would otherwise wave any length through.

**Difficulty** is measured, not assumed. Every character line goes through [`POST /v2/gloss`](../cloud-api/post-gloss.md), which returns per-word `lemma`, `proficiency` and a `skip` reason off the cached projection. One call does three jobs: the labels a tap reveals, the unknown-word ratio that triggers a simpler line, and which planned lemmas actually surfaced. Function words and untokenized tokens are excluded from the ratio's denominator — otherwise "¿Señor García?" reads as 100% unknown and loops forever.

- `lib/chat/prompt/shape.ts`, `lib/chat/brevity.ts`, `lib/chat/difficulty.ts`, `lib/chat/coverage.ts`

## 4. It feeds the same word data as everything else

All write-back goes through the existing [`POST /v2/events/heard`](../cloud-api/post-events-heard.md). No new endpoint and **no new Level-1 encounter context** — the modality rides on the source string, which savi-core's `bare_for_source` routes to a depth weight:

| Moment | Source | Weight |
| --- | --- | --- |
| A line shown as text | `chat:read:<sceneId>` | `chat_read` |
| The same line spoken aloud | `chat:heard:<sceneId>` | `chat_heard` |
| You produced a word, unaided | `chat:spoken:<sceneId>` | `chat_spoken` |
| You produced a word that was on screen | `chat:echo:<sceneId>` | `chat_echo` |
| You tapped a word | `chat:read:` + `focusContext: hover_glossed` | `hover_glossed` |

Shown and spoken are **two separate encounters**: reading a sentence and hearing it are different retrievals, and for a listening-first product the difference is the product.

The **echo split** exists because a scene deliberately feeds you its target words. Reaching for one and copying one off the screen are very different evidence, and the client is the only place that knows which happened — it knows exactly what it rendered and when (a one-minute window). Nothing is ever dropped: production counts whether or not it was correct and whether or not it was cued. Only the weight changes.

- `lib/chat/events.ts`, `lib/chat/echo.ts`, `crates/savi-core/src/review.rs`

## Latency, given that nothing streams

`/v2/ai/chat` is not a streaming endpoint and nothing in this codebase streams, so a turn cannot be made to feel fast by dribbling tokens. It is made fast by spending as few *sequential* calls as the situation needs, and rendering each beat as it lands:

| Turn | Sequential model calls |
| --- | --- |
| Speech, one character present (the common case) | **1** — orchestrator and character do not depend on each other, so they fire together |
| A non-verbal action | **2** — the action must be adjudicated before anyone reacts to the result |
| Speech *with* an action ("wave and greet") | **2** — same reason: there is something to resolve again |
| Three characters reacting | still **2** — they run concurrently, never in sequence |
| A brevity or difficulty retry | **+1**, only when it fires |

`lib/chat/latency.ts` states that plan separately from the code that executes it, so "a normal exchange is one round trip" is a test rather than a hope.

**An improvised responder is told less, not more.** A beat's `intent` reads "what happens in this beat", which is often the *player's* half of it — "the traveller explains their suitcase is missing". Handed to a character with no orchestrator framing it, they perform it, and a lost-luggage clerk says "my luggage isn't here". So the planned intent goes to a character the orchestrator actually named, and is withheld from one this loop improvised: the scene is off the plan already, and what that character owes is a reaction to what the player just did. The prompt also frames the note as the designer's, explicitly warns that part of it may be the player's to speak, and pins "never the player's line" to the `say` field itself.

**A character's line is routed to the character, not narrated at them.** *"María knocks on your door, asking what's happening"* is the orchestrator doing a character's job: the line arrives as English prose, so it is never spoken in the target language, never glossed, never counted — and María, who should have said it, was never asked to. A prompt rule forbade it and had done through three sightings, so `repairNarration` now removes the reported clause, keeps the half that really is narration (*"María knocks on your door"*), and **adds the character named in the sentence to `speakers`** — turning the fault into the beat it was trying to be. The name is looked for across the whole narration, because English puts the subject at the head and hangs the reported speech off the end, so the name survives in the half that stays.

**Narration is required when the player ACTED, and optional when they only spoke.** The rule used to be flat — *"narration is at most one short sentence, and often none at all"* — but its justification was only ever about speech: a reply is its own beat. Applied to an action it is exactly backwards. *"I check the current situation and decide where to pull over"* came back with no narration at all and the other driver talking instead, because the one voice that could answer had been told it was usually unnecessary. A player cannot see the world except through the narrator, so an act gets a sentence; a line does not need one.

**Some acts are addressed to nobody**, and the loop now says so. Checking your own passport, reading a sign, counting your change: a real moment with no audience, where the right answer is narration and silence from everyone else. When the orchestrator returns nothing at all, it is asked AGAIN — with an explicit note that a solo act needs no speakers — before anyone is conscripted to cover for it. Conscripting a character there invents someone looking over the learner's shoulder.

**A reply goes to whoever the player is answering.** *María: "¿La llave de qué?" — player: "No, la del sótano" —* and the orchestrator sent it to Don Carlos. The orchestrator is now told, each turn, who last spoke to the player and whether that line asked something, with the rule that the person addressed answers first. A hint, not a constraint: the orchestrator can still route elsewhere when the words are plainly for someone else.

**A spoken turn is never left unanswered.** On the two-stage path the orchestrator picks who reacts, and it can name nobody — or only characters that do not exist, which the parser then drops. The turn then produced no beat at all and the transcript simply stopped, with no error: reliably reproducible on the FIRST turn of a say-and-do beat, where the orchestrator judges from an empty transcript and there is no fast path to fall back on. When the learner spoke and nobody was named, the character last spoken to answers. A purely physical act that nobody reacts to stays a legitimate beat.

## Two ways to act

**Say** something (target language — the exercise, and the only thing worth transcribing) or **do** something (native language, text only). A non-verbal action run through speech-to-text would turn "hand over the passport" into garbled dialogue, so the microphone is offered for speech alone. Switching is one tap: a scene stalls the moment acting in it feels like paperwork.

They are modes, not walls. A beat often does both at once — waving *while* greeting someone — so Say mode carries an optional second line (`+ and do`) and the pair arrives as **one** turn. Sent separately, the character answered the greeting before the wave existed, which is not how either one happened. Only the spoken half is target-language production: `did` is never glossed, never counted as an encounter, and never sent through speech-to-text.

**Order matters on the character's side too.** A character reply carries `when: "before" | "after"`, and the transcript renders the stage direction on that side of the line. A clerk who checks the schedule and *then* quotes a time is doing something different from one who quotes a time and then checks; rendering every action underneath made only the second reading available. Absent or unrecognised reads as *after* — what every reply rendered as before the field existed.

## Difficulty controls

**Global** (Settings → Scene practice) — the standing pitch: narration language, whether character speech comes with its text, type or speak, read aloud or not. Plus an **Advanced** group: the recall threshold below which a word counts as unknown, the unknown-word ratio that asks for a simpler line, and whether to label unknown words unprompted.

**On-demand** (in a scene) — tap a word for a gloss, reveal a hidden line, ask "how do I say…?". Deliberately **not** persisted: needing one now says nothing about wanting it always.

**Every word is tappable**, including the ones the gloss pass skipped as already known. That skip is a *belief about the learner*, and the tap is the learner saying otherwise — so a word with no stored label is translated on demand, with its own line as context. And the tap **counts as a lapse**: a held hover needs a dwell threshold to tell it from a cursor crossing a word by accident, but a tap has no accidental variant, so `is_deliberate_reveal` routes on the `chat:` source instead of asking the client to invent a measurement it never took. Tapping a word you actually knew therefore costs you a little scheduling — which is the honest reading of the gesture.

## Feedback

In-fiction during the scene: say the wrong thing and the clerk misunderstands, the officer repeats himself. No character ever corrects you — that is stated in the prompt rules and enforced structurally, since correction is a *separate* call the character does not know exists.

Afterwards, a debrief in your own language — but **not until the scene has stopped speaking**. The closing line is usually the one that says whether it worked, and replacing the transcript the instant the turn resolves cut it off mid-sentence. The wait is bounded (`chat/pacing.ts`): Web Speech does not reliably report the end of an utterance across webviews, and a debrief that never arrives would be a worse bug than one that arrives early.

It is given the **whole conversation**, not just the learner's lines. Extracting their half and sending it alone is how a coach came to explain that *"fui a recoger mi pasaporte"* was a natural way to say you went to *drop off* your passport — with the clerk's turns removed, nothing said what the sentence was answering. A line out of its conversation is not evidence about the line. The learner's turns are marked, because they are the only ones that may be corrected.

Its length is **not capped by sentence count**. A two-sentence ceiling stopped it mid-thought on scenes that had plenty to say; the prompt forbids padding instead, which is the instruction that belongs there. Notes are bounded by relevance ("only what genuinely mattered") with an arithmetic backstop of `MAX_NOTES`.

The word lists there are **counted**, not generated: a model asked "which words did they use" will confidently list words nobody said, and `/v2/gloss` already knows, lemmatized. The model writes only the prose a count cannot — at most three notes, and only where something genuinely mattered.

## What a scene counts as review

"Words reviewed today" counts what you **produced** in a scene alongside what you graded in flashcards, unioned so a word met both ways counts once. Reading a word an NPC said is exposure, not retrieval, so it does not count — a scene where the learner said nothing is not a day's work. Echoes do count: the rule is that production counts whenever the word is uttered, and the [echo split](#4-it-feeds-the-same-word-data-as-everything-else) prices it lower rather than erasing it.

The two halves are different kinds of thing on the wire — reviews carry lemmas, encounters carry surfaces — so the scene half is lemmatized server-side with the same analyzer the fold uses. Without that, `facturé` would count separately from `facturar`.

## Ending, and refusing to end

**The debrief is offered, not dropped in.** It replaces the transcript, and the last exchange is often still being read when the scene resolves — so the ending shows a line and three buttons (*see how it went*, *keep going*, *new scene*), and the transcript stays until one is pressed. Reading the feedback is not a toll you pay to start another scene.

**A scene never ends on its own.** Only the learner ends it. `replanReason` names the two moments the scene needs a new plan, and they are handled differently:

| Reason | What happened | What happens |
| --- | --- | --- |
| `goal` | the goal resolved, won or lost | **a pause.** The closing line finishes being spoken, then the banner: *see how it went*, *keep going*, *new scene*. Keep going is the re-plan — a **new goal** that follows from what just happened — and the learner takes that decision, not the loop |
| `words` | the register is used up, goal still open | **silent.** Fresh beats and fresh words toward the **same goal**, re-planned in place behind the closing line; the goal is copied forward in code whatever the planner wrote, because a header that changes under a learner mid-errand is not something to leave to a prompt |

A resolved goal briefly re-planned by itself (an earlier cut of this branch), on the reasoning that the loop should keep going. But a resolved goal is a *moment* — the last line is usually the one that says whether it worked — and taking the next step for the learner threw that away. Nothing is owed after a goal resolves, so there is nothing for the loop to be in a hurry about. `carryCoverage` keeps everything already produced and only ever widens the lexicon; there is no longer a `grow` flag because there is no longer a target to grow.

Three things that used to end or steer a scene are gone, and the reasons are worth keeping:

- **The word-based ending** ("every planned word landed", then "the quota is met"). A register is not a debt; there is nothing to finish.
- **`SOFT_TURN_CEILING`**, a hint at turn 20 telling the orchestrator to look for an ending. With a loop that re-plans to keep going, that was a orchestrator winding down while the loop spun up a fresh goal — a scene fighting itself.
- **Ending on a resolved goal.** Won or lost, it used to stop the scene, which meant a scene could finish owing eleven of its fifteen words; then it meant "extend if words are still owed"; now nothing is owed, and it simply means the scene needs a goal.

"End the scene" mid-goal is the other ending, and it writes `endedAtMs` — before this it never did, because the loop's own endings were the ones that saved it.

**The goal has its own budget**, and it is not the spoken line's. The founder asked for two sentences and fifty words; measuring the goals that prompted the request showed that would have changed nothing — both were ONE sentence of thirty-odd words and passed untouched. `GOAL_BUDGET` is one sentence and twenty words, which separates *"Coordinate with the insurance company and the plumber to fix the damage"* (16w, fine) from *"Get the building manager to understand that you smell gas and need an evacuation or emergency technician NOW — not tomorrow, not after a form…"* (33w). Measure, retry once, drop the extra sentence. A single over-long sentence survives all three: there is no boundary to cut at, and hacking it off mid-clause reads worse than the length does.

## Privacy

Two things here differ from the rest of Savi, and both are disclosed before the first scene (`chatConsent`):

- **When the store is misconfigured the scene says so.** A failed save used to be swallowed, so a deployment whose object store answered 403 was indistinguishable from one that was working: scenes played, nothing was written, and the resume list said "no earlier scenes yet" as though that were a fact about the learner. It now reads *"This scene isn't being saved — <reason>"*, and a list that could not be READ is reported as a failure rather than as an empty history.
- **Transcripts are stored in the cloud** — metadata in Postgres, the conversation in object storage — so a scene can be reopened. Deleting a scene deletes both. The transcript is **appended a turn at a time** (a head object plus one object per turn), so a save is constant-size however long the scene runs and a failed one loses a turn rather than the scene. Nothing is read back until you reopen it: a live scene already holds its own transcript in memory.
- **Speaking sends audio to a transcription provider.** This is a scoped exception to hard constraint #1, which is about audio Savi *overhears*; this is audio you *perform*, on purpose, for the one feature that requires it. Savi never writes the audio anywhere, and `stt.rs` is structurally incapable of writing it (it never sees `AppState`). The provider is another matter, and the disclosure says so: it names Groq and OpenAI and states retention per endpoint, from each provider's own data-controls page: Groq's audio endpoints may keep inputs up to 30 days for reliability and abuse monitoring unless the account has zero data retention, and OpenAI lists no abuse-monitoring retention for `/v1/audio/transcriptions`. It says "may" and that terms depend on the account, because which settings a given account has (a learner's own key included) is not something Savi verifies. It used to promise the audio was "discarded as soon as the words come back", which held for Savi and not for every provider (`CHAT_CONSENT_VERSION` 2); version 2's wording then cited OpenAI's general-API 30-day example, which does not apply to its transcription endpoint, and correcting that is version 3. See [`POST /v2/ai/transcribe`](../cloud-api/post-ai-transcribe.md).
- **Consent is enforced by the cloud.** Transcribing and storing a scene answer 403 `consent_required` until the current disclosure version is accepted. It was enforced only by the UI.

Ambient capture is unchanged: still transcribed on-device, still never uploaded.

## Where the code is

| Concern | Module |
| --- | --- |
| Domain types | `packages/ui/src/lib/chat/types.ts` |
| I/O ports (the only way out) | `chat/llm.ts`, `chat/gloss.ts` |
| Character isolation | `chat/cast.ts` |
| One turn | `chat/beat.ts`, `chat/latency.ts` |
| Scene arc | `chat/scene.ts` |
| Prompts | `chat/prompt/{rules,planner,orchestrator,character,correction,debrief}.ts` |
| The beat contract | `chat/prompt/shape.ts` |
| Second person, scaffolding language | `chat/prompt/person.ts` |
| Write-back | `chat/events.ts`, `chat/echo.ts` |
| Settings / consent | `chat/settings.ts`, `chat/chatConsent.ts` |
| Persistence | `chat/persistence.ts` |
| Scene list / resume | `views/chat/SceneSetup.tsx` |
| Scroll-following, debrief pacing | `chat/autoscroll.ts`, `chat/pacing.ts` |
| Push-to-talk, and the race it closes | `chat/pushToTalk.ts`, `chat/mic.ts` |
| Views | `packages/ui/src/views/chat/` |
| Cloud | `crates/savi-cloud/src/{stt,chat,objects}.rs` |
| Model | `crates/savi-core/src/review.rs` (`chat_*` weights), `engagement.rs` (`ActivityKind::Chat`) |

Everything under `lib/chat/` except `useChatScene.ts` is pure and node-testable: nothing calls `fetch`, every I/O crosses an injected port, and a whole scene can be played in a unit test against a scripted model (`chat/testing/fakeLlm.ts`).
