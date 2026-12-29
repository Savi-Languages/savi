use super::*;

pub(in crate::store) async fn reading_list(
    store: &PgStore,
    user: &str,
) -> anyhow::Result<Vec<crate::reading::Summary>> {
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT summary FROM \
         reading_documents WHERE user_id=$1 ORDER BY updated_at_ms \
         DESC,id",
    )
    .bind(user)
    .persistent(false)
    .fetch_all(&store.pool)
    .await?;
    Ok(rows
        .iter()
        .map(|s| serde_json::from_str(s))
        .collect::<Result<_, _>>()?)
}
pub(in crate::store) async fn reading_get(
    store: &PgStore,
    user: &str,
    id: &str,
) -> anyhow::Result<Option<crate::reading::Record>> {
    let row = sqlx::query(
        "SELECT \
         document,progress,version,updated_at_ms FROM \
         reading_documents WHERE user_id=$1 AND id=$2",
    )
    .bind(user)
    .bind(id)
    .persistent(false)
    .fetch_optional(&store.pool)
    .await?;
    row.map(|r| {
        Ok(crate::reading::Record {
            document: serde_json::from_str(r.get("document"))?,
            progress: serde_json::from_str(r.get("progress"))?,
            version: r.get("version"),
            updated_at_ms: r.get("updated_at_ms"),
        })
    })
    .transpose()
}
pub(in crate::store) async fn reading_create(
    store: &PgStore,
    user: &str,
    record: crate::reading::Record,
) -> anyhow::Result<(crate::reading::Record, bool)> {
    let n = sqlx::query(
        "INSERT INTO reading_documents(user_id,id,document,summary,\
        progress,\
         version,updated_at_ms) VALUES($1,$2,$3,$4,$5,1,$6) ON \
         CONFLICT(user_id,id) DO NOTHING",
    )
    .bind(user)
    .bind(&record.document.id)
    .bind(serde_json::to_string(&record.document)?)
    .bind(serde_json::to_string(&record.summary())?)
    .bind(serde_json::to_string(&record.progress)?)
    .bind(record.updated_at_ms)
    .persistent(false)
    .execute(&store.pool)
    .await?
    .rows_affected();
    let saved = store
        .reading_get(user, &record.document.id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("Reading unavailable"))?;
    Ok((saved, n == 1))
}
pub(in crate::store) async fn reading_update(
    store: &PgStore,
    user: &str,
    id: &str,
    version: i64,
    progress: crate::reading::Progress,
) -> anyhow::Result<Option<crate::reading::Record>> {
    let Some(mut row) = store.reading_get(user, id).await? else {
        return Ok(None);
    };
    if row.version != version {
        return Ok(None);
    }
    row.progress = progress;
    row.version += 1;
    row.updated_at_ms = savi_core::event::now_ms();
    let n = sqlx::query(
        "UPDATE reading_documents SET \
         progress=$1,summary=$2,version=version+1,updated_at_ms=$3 \
         WHERE user_id=$4 AND id=$5 AND version=$6",
    )
    .bind(serde_json::to_string(&row.progress)?)
    .bind(serde_json::to_string(&row.summary())?)
    .bind(row.updated_at_ms)
    .bind(user)
    .bind(id)
    .bind(version)
    .persistent(false)
    .execute(&store.pool)
    .await?
    .rows_affected();
    Ok(if n == 1 { Some(row) } else { None })
}

pub(in crate::store) async fn reading_summary(
    store: &PgStore,
    user: &str,
    id: &str,
) -> anyhow::Result<Option<crate::reading::Summary>> {
    let data: Option<String> = sqlx::query_scalar(
        "SELECT summary FROM reading_documents \
         WHERE user_id=$1 AND id=$2",
    )
    .bind(user)
    .bind(id)
    .persistent(false)
    .fetch_optional(&store.pool)
    .await?;
    Ok(data.map(|s| serde_json::from_str(&s)).transpose()?)
}

pub(in crate::store) async fn reading_checkpoint(
    store: &PgStore,
    user: &str,
    mut prior: crate::reading::Summary,
    progress: crate::reading::Progress,
) -> anyhow::Result<Option<crate::reading::Summary>> {
    let expected = prior.version;
    // Only refresh the preview on a sentence change. Use the
    // same decoder as a full read. PostgreSQL's JSON text
    // extraction rejects valid escaped NULs in imported books.
    if prior.progress.sentence != progress.sentence {
        let Some(mut book) = store.reading_get(user, &prior.id).await? else {
            return Ok(None);
        };
        if book.version != expected {
            return Ok(None);
        }
        book.progress.sentence = progress.sentence;
        prior.preview = book.summary().preview;
    }
    prior.version += 1;
    prior.updated_at_ms = savi_core::event::now_ms();
    prior.progress = progress;
    let n = sqlx::query(
        "UPDATE reading_documents SET progress=$1,summary=$2,\
         version=version+1,updated_at_ms=$3 \
         WHERE user_id=$4 AND id=$5 AND version=$6",
    )
    .bind(serde_json::to_string(&prior.progress)?)
    .bind(serde_json::to_string(&prior)?)
    .bind(prior.updated_at_ms)
    .bind(user)
    .bind(&prior.id)
    .bind(expected)
    .persistent(false)
    .execute(&store.pool)
    .await?
    .rows_affected();
    Ok((n == 1).then_some(prior))
}
