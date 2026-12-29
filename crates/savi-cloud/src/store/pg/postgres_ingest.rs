use super::*;

pub(in crate::store) async fn ingest(
    store: &PgStore,
    user_id: &str,
    batch: EventBatch,
) -> anyhow::Result<PushResponse> {
    store.deallocate_all().await?;
    let mut tx = store.pool.begin().await?;
    let mut stored = 0usize;
    let changes_knowledge = batch.actions.iter().any(is_word_correction);
    if changes_knowledge {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,42))")
            .bind(user_id)
            .execute(&mut *tx)
            .await?;
    }

    if !batch.encounters.is_empty() {
        let n = batch.encounters.len();
        let (
            mut id,
            mut lang,
            mut surface,
            mut reading,
            mut pos,
            mut source,
            mut ctx,
            mut gloss,
            mut dwell,
            mut occurred,
            mut created,
        ) = (
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
        );
        for e in &batch.encounters {
            id.push(e.id.clone());
            lang.push(e.lang.clone());
            surface.push(e.surface.clone());
            reading.push(e.reading.clone());
            pos.push(e.pos.clone());
            source.push(e.source.clone());
            ctx.push(e.encounter_context.as_str().to_string());
            gloss.push(e.gloss.clone());
            dwell.push(e.hover_dwell_ms);
            occurred.push(e.occurred_at_ms);
            created.push(e.created_at_ms);
        }
        let res = sqlx::query(
            // The SELECT list is explicit and mirrors the INSERT column
            // list one-for-one — INSERT maps positionally, so a `u.*`
            // with `$2` appended would shift every column by one.
            "INSERT INTO token_encounters
               (id, user_id, lang, surface, reading, pos, source, \
                encounter_context, gloss, hover_dwell_ms, \
                occurred_at_ms, created_at_ms)
             SELECT u.id, $2, u.lang, u.surface, u.reading, u.pos, \
              u.source, u.encounter_context, u.gloss, \
              u.hover_dwell_ms, u.occurred_at_ms, u.created_at_ms
             FROM UNNEST
               ($1::text[], $3::text[], $4::text[], $5::text[], \
                $6::text[], $7::text[], $8::text[], $9::text[], \
                $10::bigint[], $11::bigint[], $12::bigint[])
               AS u(id, lang, surface, reading, pos, source, \
                encounter_context, gloss, hover_dwell_ms, \
                occurred_at_ms, created_at_ms)
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(&id)
        .bind(user_id)
        .bind(&lang)
        .bind(&surface)
        .bind(&reading)
        .bind(&pos)
        .bind(&source)
        .bind(&ctx)
        .bind(&gloss)
        .bind(&dwell)
        .bind(&occurred)
        .bind(&created)
        .execute(&mut *tx)
        .await?;
        stored += res.rows_affected() as usize;
    }

    if !batch.actions.is_empty() {
        let n = batch.actions.len();
        let (
            mut id,
            mut kind,
            mut lang,
            mut lemma,
            mut pos,
            mut source,
            mut interval,
            mut occurred,
            mut created,
        ) = (
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
        );
        for a in &batch.actions {
            id.push(a.id.clone());
            kind.push(a.kind.as_str().to_string());
            lang.push(a.lang.clone());
            lemma.push(a.lemma.clone());
            pos.push(a.pos.clone());
            source.push(a.source.clone());
            interval.push(a.interval_days);
            occurred.push(a.occurred_at_ms);
            created.push(a.created_at_ms);
        }
        let res = sqlx::query(
            "INSERT INTO learning_actions
               (id, user_id, kind, lang, lemma, pos, source, \
                interval_days, occurred_at_ms, created_at_ms)
             SELECT u.id, $2, u.kind, u.lang, u.lemma, u.pos, \
              u.source, u.interval_days, u.occurred_at_ms, \
              u.created_at_ms
             FROM UNNEST
               ($1::text[], $3::text[], $4::text[], $5::text[], \
                $6::text[], $7::text[], $8::bigint[], $9::bigint[], \
                $10::bigint[])
               AS u(id, kind, lang, lemma, pos, source, interval_days, \
                occurred_at_ms, created_at_ms)
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(&id)
        .bind(user_id)
        .bind(&kind)
        .bind(&lang)
        .bind(&lemma)
        .bind(&pos)
        .bind(&source)
        .bind(&interval)
        .bind(&occurred)
        .bind(&created)
        .execute(&mut *tx)
        .await?;
        stored += res.rows_affected() as usize;
        if changes_knowledge && res.rows_affected() > 0 {
            sqlx::query(
                "INSERT INTO \
                 review_knowledge_revision(user_id,revision) \
                 VALUES($1,1) ON CONFLICT(user_id) DO UPDATE SET \
                 revision=review_knowledge_revision.revision+1",
            )
            .bind(user_id)
            .execute(&mut *tx)
            .await?;
        }
    }

    // Clamped, never rejected: the daemon outbox retries until it is
    // acked, so refusing a row would wedge that client's queue forever.
    // A row left with no credit is skipped but still counted as stored,
    // so the client acks it and moves on.
    let mut sessions = Vec::with_capacity(batch.sessions.len());
    for s in &batch.sessions {
        let mut s = s.clone();
        if s.sanitize(now_ms()) {
            sessions.push(s);
        } else {
            stored += 1;
        }
    }
    if !sessions.is_empty() {
        let n = sessions.len();
        let (
            mut id,
            mut kind,
            mut lang,
            mut source,
            mut engaged,
            mut started,
            mut ended,
            mut tz,
            mut speaking,
            mut spoken,
            mut gloss_mode,
            mut created,
        ) = (
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
        );
        for s in &sessions {
            id.push(s.id.clone());
            kind.push(s.kind.as_str().to_string());
            lang.push(s.lang.clone());
            source.push(s.source.clone());
            engaged.push(s.engaged_ms);
            started.push(s.started_at_ms);
            ended.push(s.ended_at_ms);
            tz.push(s.tz_offset_min);
            speaking.push(s.speaking_ms);
            spoken.push(s.spoken_token_count);
            gloss_mode.push(s.gloss_mode.map(|m| m.as_str().to_string()));
            created.push(s.created_at_ms);
        }
        let res = sqlx::query(
            "INSERT INTO engagement_sessions
               (id, user_id, kind, lang, source, engaged_ms, \
                started_at_ms, ended_at_ms, tz_offset_min,
                speaking_ms, spoken_token_count, gloss_mode, \
                 created_at_ms)
             SELECT u.id, $2, u.kind, u.lang, u.source, u.engaged_ms, \
              u.started_at_ms, u.ended_at_ms, u.tz_offset_min,
                    u.speaking_ms, u.spoken_token_count, u.gloss_mode, \
                     u.created_at_ms
             FROM UNNEST
               ($1::text[], $3::text[], $4::text[], $5::text[], \
                $6::bigint[], $7::bigint[], $8::bigint[], $9::int[], \
                $10::bigint[], $11::bigint[], $12::text[], \
                $13::bigint[])
               AS u(id, kind, lang, source, engaged_ms, started_at_ms, \
                ended_at_ms, tz_offset_min, speaking_ms, \
                spoken_token_count, gloss_mode, created_at_ms)
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(&id)
        .bind(user_id)
        .bind(&kind)
        .bind(&lang)
        .bind(&source)
        .bind(&engaged)
        .bind(&started)
        .bind(&ended)
        .bind(&tz)
        .bind(&speaking)
        .bind(&spoken)
        .bind(&gloss_mode)
        .bind(&created)
        .execute(&mut *tx)
        .await?;
        stored += res.rows_affected() as usize;
    }

    if !batch.reviews.is_empty() {
        let n = batch.reviews.len();
        let (
            mut id,
            mut lang,
            mut lemma,
            mut sense_key,
            mut gloss,
            mut direction,
            mut rating,
            mut selection,
            mut occurred,
            mut created,
        ) = (
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
            Vec::with_capacity(n),
        );
        for r in &batch.reviews {
            id.push(r.id.clone());
            lang.push(r.lang.clone());
            lemma.push(r.lemma.clone());
            sense_key.push(r.sense_key.clone());
            gloss.push(r.gloss.clone());
            direction.push(r.direction.as_str().to_string());
            rating.push(r.rating as i16);
            selection.push(r.selection.map(|s| s.as_str().to_string()));
            occurred.push(r.occurred_at_ms);
            created.push(r.created_at_ms);
        }
        let res = sqlx::query(
            "INSERT INTO review_events
               (id, user_id, lang, lemma, sense_key, gloss, direction, \
                rating, selection, occurred_at_ms, created_at_ms)
             SELECT u.id, $2, u.lang, u.lemma, u.sense_key, u.gloss, \
              u.direction, u.rating, u.selection, u.occurred_at_ms, \
              u.created_at_ms
             FROM UNNEST
               ($1::text[], $3::text[], $4::text[], $5::text[], \
                $6::text[], $7::text[], $8::smallint[], $9::text[], \
                $10::bigint[], $11::bigint[])
               AS u(id, lang, lemma, sense_key, gloss, direction, \
                rating, selection, occurred_at_ms, created_at_ms)
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(&id)
        .bind(user_id)
        .bind(&lang)
        .bind(&lemma)
        .bind(&sense_key)
        .bind(&gloss)
        .bind(&direction)
        .bind(&rating)
        .bind(&selection)
        .bind(&occurred)
        .bind(&created)
        .execute(&mut *tx)
        .await?;
        stored += res.rows_affected() as usize;
    }
    let max_seq: i64 =
        sqlx::query_scalar("SELECT COALESCE(last_value, 0) FROM events_seq")
            .fetch_one(&mut *tx)
            .await
            .unwrap_or(0);
    tx.commit().await?;
    Ok(PushResponse { stored, max_seq })
}
