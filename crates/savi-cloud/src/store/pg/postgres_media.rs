use super::*;

pub(in crate::store) async fn subtitle_upload_put(
    store: &PgStore,
    user_id: &str,
    row: SubtitleUploadRow,
) -> anyhow::Result<()> {
    store.deallocate_all().await?;
    sqlx::query(
        "INSERT INTO subtitle_uploads
           (user_id, lang, tmdb_id, season_number, episode_number,
            file_name, content, created_at_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (user_id, lang, tmdb_id, season_number, \
          episode_number)
         DO UPDATE SET file_name = EXCLUDED.file_name,
                       content = EXCLUDED.content,
                       created_at_ms = EXCLUDED.created_at_ms",
    )
    .bind(user_id)
    .bind(&row.lang)
    .bind(row.tmdb_id)
    .bind(row.season_number)
    .bind(row.episode_number)
    .bind(&row.file_name)
    .bind(&row.content)
    .bind(row.created_at_ms)
    .execute(&store.pool)
    .await?;
    Ok(())
}

pub(in crate::store) async fn subtitle_upload_get(
    store: &PgStore,
    user_id: &str,
    lang: &str,
    tmdb_id: i64,
    season_number: i32,
    episode_number: i32,
) -> anyhow::Result<Option<SubtitleUploadRow>> {
    store.deallocate_all().await?;
    let row = sqlx::query(
        "SELECT lang, tmdb_id, season_number, episode_number,
                file_name, content, created_at_ms
         FROM subtitle_uploads
         WHERE user_id = $1 AND lang = $2 AND tmdb_id = $3
           AND season_number = $4 AND episode_number = $5",
    )
    .bind(user_id)
    .bind(lang)
    .bind(tmdb_id)
    .bind(season_number)
    .bind(episode_number)
    .fetch_optional(&store.pool)
    .await?;
    Ok(row.map(|r| SubtitleUploadRow {
        lang: r.get("lang"),
        tmdb_id: r.get("tmdb_id"),
        season_number: r.get("season_number"),
        episode_number: r.get("episode_number"),
        file_name: r.get("file_name"),
        content: r.get("content"),
        created_at_ms: r.get("created_at_ms"),
    }))
}

pub(in crate::store) async fn simulation_put(
    store: &PgStore,
    user_id: &str,
    row: ShowSimulationRow,
    genres: &[String],
    gains: &[SimGainRow],
) -> anyhow::Result<()> {
    store.deallocate_all().await?;
    let mut tx = store.pool.begin().await?;
    // REPLACE on the unique tuple: children go with the old row via
    // ON DELETE CASCADE, then everything new lands atomically.
    // watch_glossed is part of the identity (migration 0010), and
    // media_type joins it in 0020 so a film and a series sharing a
    // tmdb_id never collide. season_number is compared through
    // COALESCE(-1) — same as the backing index — so two films (both
    // NULL) still replace one another the way two runs of a season do.
    sqlx::query(
        "DELETE FROM show_simulations
         WHERE user_id = $1 AND lang = $2 AND tmdb_id = $3 AND \
          media_type = $4
           AND COALESCE(season_number, -1) = COALESCE($5::int, -1)
           AND watch_glossed = $6",
    )
    .bind(user_id)
    .bind(&row.lang)
    .bind(row.tmdb_id)
    .bind(&row.media_type)
    .bind(row.season_number)
    .bind(row.watch_glossed)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO show_simulations
           (id, user_id, lang, tmdb_id, media_type, season_number,
            title, poster_url, rating, episode_count,
            total_runtime_minutes, known_ratio, gain_per_hour,
            gained_count, seeded_count, words_per_minute,
            speaking_ms, token_count, reviews_per_day,
            view_minutes_per_day, watch_glossed, sim_days,
            created_at_ms)
         VALUES ($1,
             $2,
             $3,
             $4,
             $5,
             $6,
             $7,
             $8,
             $9,
             $10,
             $11,
             $12,
             $13,
             $14,
             $15,
             $16,
             $17,
             $18,
             $19,
             $20,
             $21,
             $22,
             $23)",
    )
    .bind(&row.id)
    .bind(user_id)
    .bind(&row.lang)
    .bind(row.tmdb_id)
    .bind(&row.media_type)
    .bind(row.season_number)
    .bind(&row.title)
    .bind(&row.poster_url)
    .bind(row.rating)
    .bind(row.episode_count)
    .bind(row.total_runtime_minutes)
    .bind(row.known_ratio)
    .bind(row.gain_per_hour)
    .bind(row.gained_count)
    .bind(row.seeded_count)
    .bind(row.words_per_minute)
    .bind(row.speaking_ms)
    .bind(row.token_count)
    .bind(row.reviews_per_day)
    .bind(row.view_minutes_per_day)
    .bind(row.watch_glossed)
    .bind(row.sim_days)
    .bind(row.created_at_ms)
    .execute(&mut *tx)
    .await?;
    // Children land as ONE statement each via UNNEST, not row-by-row.
    // A season can gain a thousand-plus lemmas, and with the pooler
    // workaround disabling the statement cache every statement costs a
    // full network round trip — per-row inserts turned one simulate
    // call into minutes of transaction (field-reported as a hang, then
    // a 500 when the transaction died).
    if !genres.is_empty() {
        sqlx::query(
            "INSERT INTO show_simulation_genres (simulation_id, genre)
             SELECT $1, g FROM UNNEST($2::text[]) AS t(g)
             ON CONFLICT DO NOTHING",
        )
        .bind(&row.id)
        .bind(genres)
        .execute(&mut *tx)
        .await?;
    }
    if !gains.is_empty() {
        let lemmas: Vec<&str> =
            gains.iter().map(|g| g.lemma.as_str()).collect();
        let stabilities: Vec<f64> =
            gains.iter().map(|g| g.end_stability_days).collect();
        let bands: Vec<Option<i32>> = gains.iter().map(|g| g.band).collect();
        let supersenses: Vec<Option<&str>> =
            gains.iter().map(|g| g.supersense.as_deref()).collect();
        sqlx::query(
            "INSERT INTO show_simulation_gains
               (simulation_id, lemma, end_stability_days, band, \
                supersense)
             SELECT $1, t.lemma, t.stability, t.band, t.supersense
             FROM UNNEST($2::text[], $3::double precision[], \
              $4::int[], $5::text[])
               AS t(lemma, stability, band, supersense)
             ON CONFLICT DO NOTHING",
        )
        .bind(&row.id)
        .bind(&lemmas)
        .bind(&stabilities)
        .bind(&bands)
        .bind(&supersenses)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(in crate::store) async fn simulations(
    store: &PgStore,
    user_id: &str,
    lang: &str,
) -> anyhow::Result<Vec<(ShowSimulationRow, Vec<String>)>> {
    store.deallocate_all().await?;
    let rows = sqlx::query(&format!(
        "SELECT {SIM_COLUMNS} FROM show_simulations
         WHERE user_id = $1 AND lang = $2
         ORDER BY created_at_ms DESC, id ASC"
    ))
    .bind(user_id)
    .bind(lang)
    .fetch_all(&store.pool)
    .await?;
    let sims: Vec<ShowSimulationRow> =
        rows.iter().map(row_to_simulation).collect();
    let ids: Vec<String> = sims.iter().map(|s| s.id.clone()).collect();
    let genre_rows = sqlx::query(
        "SELECT simulation_id, genre FROM show_simulation_genres
         WHERE simulation_id = ANY($1) ORDER BY genre ASC",
    )
    .bind(&ids)
    .fetch_all(&store.pool)
    .await?;
    let mut by_id: HashMap<String, Vec<String>> = HashMap::new();
    for r in &genre_rows {
        by_id
            .entry(r.get::<String, _>("simulation_id"))
            .or_default()
            .push(r.get("genre"));
    }
    Ok(sims
        .into_iter()
        .map(|s| {
            let genres = by_id.remove(&s.id).unwrap_or_default();
            (s, genres)
        })
        .collect())
}

pub(in crate::store) async fn simulation_get(
    store: &PgStore,
    user_id: &str,
    id: &str,
) -> anyhow::Result<Option<(ShowSimulationRow, Vec<String>, Vec<SimGainRow>)>> {
    store.deallocate_all().await?;
    let row = sqlx::query(&format!(
        "SELECT {SIM_COLUMNS} FROM show_simulations WHERE user_id = $1 \
             AND id = $2"
    ))
    .bind(user_id)
    .bind(id)
    .fetch_optional(&store.pool)
    .await?;
    let Some(row) = row else { return Ok(None) };
    let sim = row_to_simulation(&row);
    let genres: Vec<String> = sqlx::query(
        "SELECT genre FROM show_simulation_genres WHERE simulation_id \
         = \
             $1 ORDER BY genre ASC",
    )
    .bind(id)
    .fetch_all(&store.pool)
    .await?
    .iter()
    .map(|r| r.get("genre"))
    .collect();
    let gains: Vec<SimGainRow> = sqlx::query(
        "SELECT lemma, end_stability_days, band, supersense
         FROM show_simulation_gains WHERE simulation_id = $1 ORDER BY \
          lemma ASC",
    )
    .bind(id)
    .fetch_all(&store.pool)
    .await?
    .iter()
    .map(|r| SimGainRow {
        lemma: r.get("lemma"),
        end_stability_days: r.get("end_stability_days"),
        band: r.get("band"),
        supersense: r.get("supersense"),
    })
    .collect();
    Ok(Some((sim, genres, gains)))
}

pub(in crate::store) async fn simulation_delete(
    store: &PgStore,
    user_id: &str,
    id: &str,
) -> anyhow::Result<bool> {
    store.deallocate_all().await?;
    let res = sqlx::query(
        "DELETE FROM show_simulations WHERE user_id = $1 AND id = $2",
    )
    .bind(user_id)
    .bind(id)
    .execute(&store.pool)
    .await?;
    Ok(res.rows_affected() > 0)
}
