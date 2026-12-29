use super::*;

pub(in crate::store) async fn drive_token_get(
    store: &PgStore,
    user_id: &str,
) -> anyhow::Result<Option<DriveTokenRow>> {
    store.deallocate_all().await?;
    let row = sqlx::query(
        "SELECT refresh_token_enc, google_email, confirmed, scope, \
         created_at_ms, updated_at_ms
         FROM drive_tokens WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_optional(&store.pool)
    .await?;
    Ok(row.as_ref().map(drive_token_row))
}

pub(in crate::store) async fn drive_token_put(
    store: &PgStore,
    user_id: &str,
    refresh_token_enc: Vec<u8>,
    google_email: Option<String>,
    scope: &str,
    now_ms: i64,
) -> anyhow::Result<()> {
    store.deallocate_all().await?;
    sqlx::query(
        "INSERT INTO drive_tokens
           (user_id, refresh_token_enc, google_email, confirmed, \
            scope, created_at_ms, updated_at_ms)
         VALUES ($1, $2, $3, FALSE, $4, $5, $5)
         ON CONFLICT (user_id) DO UPDATE
           SET refresh_token_enc = EXCLUDED.refresh_token_enc,
               google_email = EXCLUDED.google_email,
               confirmed = FALSE,
               scope = EXCLUDED.scope,
               updated_at_ms = EXCLUDED.updated_at_ms",
    )
    .bind(user_id)
    .bind(&refresh_token_enc)
    .bind(&google_email)
    .bind(scope)
    .bind(now_ms)
    .execute(&store.pool)
    .await?;
    Ok(())
}

pub(in crate::store) async fn drive_token_confirm(
    store: &PgStore,
    user_id: &str,
) -> anyhow::Result<Option<DriveTokenRow>> {
    store.deallocate_all().await?;
    let row = sqlx::query(
        "UPDATE drive_tokens SET confirmed = TRUE WHERE user_id = $1
         RETURNING refresh_token_enc, google_email, confirmed, scope, \
          created_at_ms, updated_at_ms",
    )
    .bind(user_id)
    .fetch_optional(&store.pool)
    .await?;
    Ok(row.as_ref().map(drive_token_row))
}

pub(in crate::store) async fn drive_token_delete(
    store: &PgStore,
    user_id: &str,
) -> anyhow::Result<()> {
    store.deallocate_all().await?;
    sqlx::query("DELETE FROM drive_tokens WHERE user_id = $1")
        .bind(user_id)
        .execute(&store.pool)
        .await?;
    Ok(())
}

pub(in crate::store) async fn oauth_state_put(
    store: &PgStore,
    state: &str,
    user_id: &str,
    pkce_verifier: &str,
    now_ms: i64,
) -> anyhow::Result<()> {
    store.deallocate_all().await?;
    sqlx::query("DELETE FROM drive_oauth_states WHERE created_at_ms < $1")
        .bind(now_ms - OAUTH_STATE_TTL_MS)
        .execute(&store.pool)
        .await?;
    sqlx::query(
        "INSERT INTO drive_oauth_states (state, user_id, \
         pkce_verifier, created_at_ms)
         VALUES ($1, $2, $3, $4)",
    )
    .bind(state)
    .bind(user_id)
    .bind(pkce_verifier)
    .bind(now_ms)
    .execute(&store.pool)
    .await?;
    Ok(())
}

pub(in crate::store) async fn oauth_state_take(
    store: &PgStore,
    state: &str,
) -> anyhow::Result<Option<OauthStateRow>> {
    store.deallocate_all().await?;
    let row = sqlx::query(
        "DELETE FROM drive_oauth_states WHERE state = $1
         RETURNING user_id, pkce_verifier, created_at_ms",
    )
    .bind(state)
    .fetch_optional(&store.pool)
    .await?;
    Ok(row.map(|row| OauthStateRow {
        user_id: row.get("user_id"),
        pkce_verifier: row.get("pkce_verifier"),
        created_at_ms: row.get("created_at_ms"),
    }))
}

pub(in crate::store) async fn poster_get(
    store: &PgStore,
    show_key: &str,
) -> anyhow::Result<Option<PosterRow>> {
    store.deallocate_all().await?;
    let row = sqlx::query(
        "SELECT show_key, title, year, poster_path, backdrop_path, \
         tmdb_id, tmdb_kind,
                miss, fetched_at_ms
         FROM show_posters WHERE show_key = $1",
    )
    .bind(show_key)
    .fetch_optional(&store.pool)
    .await?;
    Ok(row.map(|r| PosterRow {
        show_key: r.get("show_key"),
        title: r.get("title"),
        year: r.get("year"),
        poster_path: r.get("poster_path"),
        backdrop_path: r.get("backdrop_path"),
        tmdb_id: r.get("tmdb_id"),
        tmdb_kind: r.get("tmdb_kind"),
        miss: r.get("miss"),
        fetched_at_ms: r.get("fetched_at_ms"),
    }))
}

pub(in crate::store) async fn poster_put(
    store: &PgStore,
    row: PosterRow,
) -> anyhow::Result<()> {
    store.deallocate_all().await?;
    // Upsert: a refresh after the TTL replaces the row in place rather
    // than accumulating one per lookup.
    sqlx::query(
        "INSERT INTO show_posters
           (show_key, title, year, poster_path, backdrop_path, \
            tmdb_id, tmdb_kind, miss, fetched_at_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (show_key) DO UPDATE SET
           title = EXCLUDED.title, year = EXCLUDED.year,
           poster_path = EXCLUDED.poster_path, backdrop_path = \
            EXCLUDED.backdrop_path,
           tmdb_id = EXCLUDED.tmdb_id, tmdb_kind = EXCLUDED.tmdb_kind,
           miss = EXCLUDED.miss,
           fetched_at_ms = EXCLUDED.fetched_at_ms",
    )
    .bind(&row.show_key)
    .bind(&row.title)
    .bind(row.year)
    .bind(&row.poster_path)
    .bind(&row.backdrop_path)
    .bind(row.tmdb_id)
    .bind(&row.tmdb_kind)
    .bind(row.miss)
    .bind(row.fetched_at_ms)
    .execute(&store.pool)
    .await?;
    Ok(())
}

pub(in crate::store) async fn api_keys(
    store: &PgStore,
    user_id: &str,
    provider: Option<&str>,
) -> anyhow::Result<Vec<ApiKeyRow>> {
    store.deallocate_all().await?;
    let rows = sqlx::query(
        "SELECT id, provider, key_value, label, exhausted_until_ms, \
         created_at_ms, sealed, model
         FROM api_keys
         WHERE user_id = $1 AND ($2::text IS NULL OR provider = $2)
         ORDER BY created_at_ms ASC, id ASC",
    )
    .bind(user_id)
    .bind(provider)
    .fetch_all(&store.pool)
    .await?;
    Ok(rows.iter().map(row_to_api_key).collect())
}

pub(in crate::store) async fn api_key_put(
    store: &PgStore,
    user_id: &str,
    row: ApiKeyRow,
    caps: KeyCaps,
) -> anyhow::Result<bool> {
    store.deallocate_all().await?;
    // A per-user transaction lock, held to COMMIT, around the count
    // and the insert. Under READ COMMITTED a bare `INSERT … WHERE
    // (SELECT count(*)) < n` lets concurrent inserts each count the
    // others' rows as absent, and an in-process mutex would not cover
    // a second Cloud Run instance. The lock is keyed by user, so two
    // users never wait on each other.
    let mut tx = store.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("api_keys:{user_id}"))
        .execute(&mut *tx)
        .await?;
    let (total, same): (i64, i64) = sqlx::query_as(
        "SELECT count(*), count(*) FILTER (WHERE provider = $2)
         FROM api_keys WHERE user_id = $1",
    )
    .bind(user_id)
    .bind(&row.provider)
    .fetch_one(&mut *tx)
    .await?;
    let over =
        |n: i64, cap: usize| usize::try_from(n).map_or(true, |n| n >= cap);
    if over(same, caps.per_provider) || over(total, caps.total) {
        tx.rollback().await?;
        return Ok(false);
    }
    sqlx::query(
        "INSERT INTO api_keys
           (id, user_id, provider, key_value, label, \
            exhausted_until_ms, created_at_ms, sealed, model)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    )
    .bind(&row.id)
    .bind(user_id)
    .bind(&row.provider)
    .bind(&row.key_value)
    .bind(&row.label)
    .bind(row.exhausted_until_ms)
    .bind(row.created_at_ms)
    .bind(row.sealed)
    .bind(&row.model)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}
pub(in crate::store) async fn api_key_delete(
    store: &PgStore,
    user_id: &str,
    id: &str,
) -> anyhow::Result<bool> {
    store.deallocate_all().await?;
    let res =
        sqlx::query("DELETE FROM api_keys WHERE user_id = $1 AND id = $2")
            .bind(user_id)
            .bind(id)
            .execute(&store.pool)
            .await?;
    Ok(res.rows_affected() > 0)
}

pub(in crate::store) async fn api_key_mark_exhausted(
    store: &PgStore,
    user_id: &str,
    id: &str,
    until_ms: i64,
) -> anyhow::Result<()> {
    store.deallocate_all().await?;
    sqlx::query(
        "UPDATE api_keys SET exhausted_until_ms = $3 WHERE user_id = \
         $1 \
             AND id = $2",
    )
    .bind(user_id)
    .bind(id)
    .bind(until_ms)
    .execute(&store.pool)
    .await?;
    Ok(())
}
