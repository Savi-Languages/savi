-- SV-10: the scenes in which a tap has already lapsed a lemma
-- (`Deck::scene_lapses`), persisted beside the rest of the folded projection.
--
-- A tap in a scene is a full-strength lapse, and a scene repeats its words
-- across lines by design, so the fold caps it at one lapse per lemma per
-- scene. That cap lived only on the in-memory deck: a Cloud Run cold start
-- restored the projection without it, and the next tap on the same word in
-- the same scene lapsed it a second time, so a warm and a cold instance
-- reported different stability and difficulty for one history.
--
-- A CACHE like every other projection table: derived from token_encounters,
-- replaced wholesale on each save, and invalidated by PROJECTION_VERSION 7.
-- Idempotent, like every file here.
CREATE TABLE IF NOT EXISTS lemma_scene_lapse (
    user_id  TEXT NOT NULL,
    lang     TEXT NOT NULL,
    lemma    TEXT NOT NULL,
    scene_id TEXT NOT NULL,
    PRIMARY KEY (user_id, lang, lemma, scene_id)
);
