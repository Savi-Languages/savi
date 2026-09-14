# GET /v2/dict/{lang}/{term}

Supabase bearer required. Japanese only; term at most 500 UTF-8 bytes. Returns `{entries,kanji}` using the same embedded JMdict and kanji/RTK datasets and ranking as desktop.

Entry: `{kanji:string[], readings:string[], senses:[{pos:string[],glosses:string[]}]}`.
Kanji: `{kanji,keyword,on,kun,meanings,components,story,communityStory}`. Missing entries are empty arrays. No AI, external dictionary requests, learner grades or knowledge writes.
