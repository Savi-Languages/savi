use super::*;

pub(in crate::store) async fn lemma_state_save(
    store: &PgStore,
    user_id: &str,
    lang: &str,
    projection: &PersistedProjection,
    projection_version: i32,
) -> anyhow::Result<SnapshotSave> {
    let mut tx = store.pool.begin().await?;
    sqlx::query("SET LOCAL lock_timeout = '5s'")
        .persistent(false)
        .execute(&mut *tx)
        .await?;
    // A process-local build lock cannot serialize writers in other
    // replicas, or a detached persist from a previous build.
    let key = serde_json::to_string(&(user_id, lang))?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 736284))")
        .bind(key)
        .persistent(false)
        .execute(&mut *tx)
        .await?;
    let previous = sqlx::query(
        "SELECT folded_through_seq, \
         folded_rows, max_occurred_at_ms, projection_version FROM \
         lemma_state_cursor WHERE user_id=$1 AND lang=$2",
    )
    .bind(user_id)
    .bind(lang)
    .persistent(false)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(previous) = previous {
        // seq is NOT commit order. A late lower-seq commit can increase
        // count while max(seq) stays fixed. Incomparable cursors cannot
        // safely replace one another; leave the cache and rebuild
        // later.
        if !snapshot_can_replace(
            projection,
            projection_version,
            previous.try_get("projection_version")?,
            previous.try_get("folded_rows")?,
            previous.try_get("folded_through_seq")?,
            previous.try_get("max_occurred_at_ms")?,
        ) {
            if projection_version
                == previous.try_get::<i32, _>("projection_version")?
            {
                // A rejected same-version cursor can be a late
                // publisher or an intentional event repair. Keep the
                // fence, but surface every regressing dimension with an
                // actionable server-log key. Server logs permit account
                // IDs (docs/operations/observability.md); this is never
                // sent to
                // product analytics.
                savi_warn!(
                    "snapshot_publication_rejected \
                     reason=cursor_regressed user_id={:?} lang={:?} \
                     incoming_rows={} stored_rows={} incoming_seq={} \
                     stored_seq={} incoming_max_at={} stored_max_at={} \
                     repair_required_if_repeated=true",
                    user_id,
                    lang,
                    projection.folded_rows,
                    previous.try_get::<i64, _>("folded_rows")?,
                    projection.folded_through_seq,
                    previous.try_get::<i64, _>("folded_through_seq")?,
                    projection.max_occurred_at_ms,
                    previous.try_get::<i64, _>("max_occurred_at_ms")?
                );
            }
            tx.rollback().await?;
            return Ok(SnapshotSave::Superseded);
        }
    }

    // Replace wholesale, in ONE transaction: the rows are a snapshot of
    // a single fold, and a partial write would leave one fold's lemma
    // state beside another fold's cursor — which reads as complete and
    // is not. The cursor is written last, so a crash mid-write leaves
    // no cursor and the next read simply re-folds.
    for table in [
        "lemma_state",
        "lemma_sense_state",
        "lemma_form",
        "lemma_exposure_day",
        "lemma_review_day",
        "lemma_scene_lapse",
    ] {
        sqlx::query(&format!(
            "DELETE FROM {table} WHERE user_id = $1 AND lang = $2"
        ))
        .bind(user_id)
        .bind(lang)
        .persistent(false)
        .execute(&mut *tx)
        .await?;
    }

    // Column-per-vector + UNNEST: one statement per table however many
    // lemmas there are. Row-at-a-time INSERTs would be thousands of
    // round trips on a real deck.
    let mut lemmas = Vec::new();
    let (mut s_upper, mut s_total, mut exposures) =
        (Vec::new(), Vec::new(), Vec::new());
    let (mut first_seen, mut last_seen) = (Vec::new(), Vec::new());
    let (mut known_at, mut box_at) = (Vec::new(), Vec::new());
    let (mut bucket_since, mut mature_since, mut de_matured) =
        (Vec::new(), Vec::new(), Vec::new());
    for row in &projection.rows {
        lemmas.push(row.lemma.clone());
        s_upper.push(row.surface_upper as i64);
        s_total.push(row.surface_total as i64);
        exposures.push(row.agg.exposures as i64);
        first_seen.push(row.agg.first_seen_ms);
        last_seen.push(row.agg.last_seen_ms);
        known_at.push(row.agg.latest_known_at);
        box_at.push(row.agg.latest_box_at);
        bucket_since.push(row.agg.bucket_since_ms);
        // Exclusive by construction — the row records which side of
        // the maturity line the lemma last crossed to.
        mature_since.push(row.maturity.and_then(|(m, at)| m.then_some(at)));
        de_matured.push(row.maturity.and_then(|(m, at)| (!m).then_some(at)));
    }
    if !lemmas.is_empty() {
        sqlx::query(
            "INSERT INTO lemma_state
               (user_id, lang, lemma, surface_upper, surface_total, \
                exposures,
                first_seen_ms, last_seen_ms, latest_known_at, \
                 latest_box_at,
                bucket_since_ms, mature_since_ms, de_matured_at_ms)
             SELECT $1, $2, * FROM UNNEST($3::text[], $4::bigint[], \
              $5::bigint[],
                $6::bigint[], $7::bigint[], $8::bigint[], \
                 $9::bigint[], $10::bigint[],
                $11::bigint[], $12::bigint[], $13::bigint[])",
        )
        .bind(user_id)
        .bind(lang)
        .bind(&lemmas)
        .bind(&s_upper)
        .bind(&s_total)
        .bind(&exposures)
        .bind(&first_seen)
        .bind(&last_seen)
        .bind(&known_at)
        .bind(&box_at)
        .bind(&bucket_since)
        .bind(&mature_since)
        .bind(&de_matured)
        .persistent(false)
        .execute(&mut *tx)
        .await?;
    }

    let (mut sl, mut sd, mut sk) = (Vec::new(), Vec::new(), Vec::new());
    let (mut stab, mut diff, mut anchor) = (Vec::new(), Vec::new(), Vec::new());
    let (mut revs, mut expo, mut labels) = (Vec::new(), Vec::new(), Vec::new());
    for row in &projection.rows {
        for (direction, cards) in &row.cards {
            for (key, state) in &cards.senses {
                sl.push(row.lemma.clone());
                sd.push(direction.as_str().to_string());
                sk.push(key.clone());
                stab.push(state.stability);
                diff.push(state.difficulty);
                anchor.push(state.anchor_ms);
                revs.push(state.reviews as i32);
                expo.push(cards.exposure.get(key).copied().unwrap_or(0) as i64);
                labels.push(cards.labels.get(key).cloned());
            }
        }
    }
    if !sl.is_empty() {
        sqlx::query(
            "INSERT INTO lemma_sense_state
               (user_id, lang, lemma, direction, sense_key, stability, \
                difficulty,
                anchor_ms, reviews, exposure, label)
             SELECT $1, $2, * FROM UNNEST($3::text[], $4::text[], \
              $5::text[],
                $6::float8[], $7::float8[], $8::bigint[], $9::int[], \
                 $10::bigint[],
                $11::text[])",
        )
        .bind(user_id)
        .bind(lang)
        .bind(&sl)
        .bind(&sd)
        .bind(&sk)
        .bind(&stab)
        .bind(&diff)
        .bind(&anchor)
        .bind(&revs)
        .bind(&expo)
        .bind(&labels)
        .persistent(false)
        .execute(&mut *tx)
        .await?;
    }

    let (mut fl, mut fs, mut fp) = (Vec::new(), Vec::new(), Vec::new());
    let (mut fsrc, mut fat) = (Vec::new(), Vec::new());
    for row in &projection.rows {
        for (i, form) in row.encountered_as.iter().enumerate() {
            fl.push(row.lemma.clone());
            fs.push(form.surface.clone());
            fp.push(i as i16);
            fsrc.push(form.source.clone());
            fat.push(form.at_ms);
        }
    }
    if !fl.is_empty() {
        sqlx::query(
            "INSERT INTO lemma_form (user_id, lang, lemma, surface, \
             position, source, at_ms)
             SELECT $1, $2, * FROM UNNEST($3::text[], $4::text[], \
              $5::smallint[],
                $6::text[], $7::bigint[])",
        )
        .bind(user_id)
        .bind(lang)
        .bind(&fl)
        .bind(&fs)
        .bind(&fp)
        .bind(&fsrc)
        .bind(&fat)
        .persistent(false)
        .execute(&mut *tx)
        .await?;
    }

    for (table, pick) in
        [("lemma_exposure_day", true), ("lemma_review_day", false)]
    {
        let (mut dl, mut dd) = (Vec::new(), Vec::new());
        for row in &projection.rows {
            let days: Vec<i64> = if pick {
                row.agg.exposure_days.iter().copied().collect()
            } else {
                row.review_days.clone()
            };
            for day in days {
                dl.push(row.lemma.clone());
                dd.push(day);
            }
        }
        if !dl.is_empty() {
            sqlx::query(&format!(
                "INSERT INTO {table} (user_id, lang, lemma, day)
                 SELECT $1, $2, * FROM UNNEST($3::text[], $4::bigint[])"
            ))
            .bind(user_id)
            .bind(lang)
            .bind(&dl)
            .bind(&dd)
            .persistent(false)
            .execute(&mut *tx)
            .await?;
        }
    }

    let (mut ll, mut ls) = (Vec::new(), Vec::new());
    for row in &projection.rows {
        for scene in &row.scene_lapses {
            ll.push(row.lemma.clone());
            ls.push(scene.clone());
        }
    }
    if !ll.is_empty() {
        sqlx::query(
            "INSERT INTO lemma_scene_lapse (user_id, lang, lemma, \
             scene_id)
             SELECT $1, $2, * FROM UNNEST($3::text[], $4::text[])",
        )
        .bind(user_id)
        .bind(lang)
        .bind(&ll)
        .bind(&ls)
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query(
        "INSERT INTO lemma_state_cursor
           (user_id, lang, folded_through_seq, folded_rows,
            max_occurred_at_ms, projection_version, updated_at_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (user_id, lang) DO UPDATE SET
           folded_through_seq = EXCLUDED.folded_through_seq,
           folded_rows        = EXCLUDED.folded_rows,
           max_occurred_at_ms = EXCLUDED.max_occurred_at_ms,
           projection_version = EXCLUDED.projection_version,
           updated_at_ms      = EXCLUDED.updated_at_ms",
    )
    .bind(user_id)
    .bind(lang)
    .bind(projection.folded_through_seq)
    .bind(projection.folded_rows)
    .bind(projection.max_occurred_at_ms)
    .bind(projection_version)
    .bind(savi_core::event::now_ms())
    .persistent(false)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(SnapshotSave::Saved)
}
