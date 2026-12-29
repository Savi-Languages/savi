use super::*;

pub(in crate::store) async fn lemma_state_load(
    store: &PgStore,
    user_id: &str,
    lang: &str,
    projection_version: i32,
) -> anyhow::Result<Option<PersistedProjection>> {
    let started = std::time::Instant::now();
    // A single SELECT supplies one statement-level MVCC snapshot. No
    // serialized transaction round trips or unbounded JSON payload.
    let cursor = sqlx::query(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/snapshot_load.sql"
    )))
    .bind(user_id)
    .bind(lang)
    .bind(projection_version)
    .persistent(false)
    .fetch_optional(&store.pool)
    .await?;
    let Some(cursor) = cursor else {
        return Ok(None);
    };
    macro_rules! columns {
        ($($name:ident: $ty:ty),+ $(,)?) => { $(
            let $name = cursor.try_get::<Option<Vec<$ty>>,
             _>(stringify!($name))?.unwrap_or_default();
        )+ };
    }
    columns!(
        s_lemma: String,
         s_surface_upper: i64,
         s_surface_total: i64,
         s_exposures: i64,
         s_first_seen_ms: Option<i64>,
         s_last_seen_ms: i64,
         s_latest_known_at: Option<i64>,
         s_latest_box_at: Option<i64>,
         s_bucket_since_ms: Option<i64>,
         s_mature_since_ms: Option<i64>,
         s_de_matured_at_ms: Option<i64>
    );
    anyhow::ensure!(
        s_surface_upper.len() == s_lemma.len()
            && s_surface_total.len() == s_lemma.len()
            && s_exposures.len() == s_lemma.len()
            && s_first_seen_ms.len() == s_lemma.len()
            && s_last_seen_ms.len() == s_lemma.len()
            && s_latest_known_at.len() == s_lemma.len()
            && s_latest_box_at.len() == s_lemma.len()
            && s_bucket_since_ms.len() == s_lemma.len()
            && s_mature_since_ms.len() == s_lemma.len()
            && s_de_matured_at_ms.len() == s_lemma.len(),
        "Snapshot columns misaligned"
    );
    columns!(
        n_lemma: String,
         n_direction: String,
         n_sense_key: String,
         n_stability: f64,
         n_difficulty: f64,
         n_anchor_ms: i64,
         n_reviews: i32,
         n_exposure: i64,
         n_label: Option<String>
    );
    anyhow::ensure!(
        n_direction.len() == n_lemma.len()
            && n_sense_key.len() == n_lemma.len()
            && n_stability.len() == n_lemma.len()
            && n_difficulty.len() == n_lemma.len()
            && n_anchor_ms.len() == n_lemma.len()
            && n_reviews.len() == n_lemma.len()
            && n_exposure.len() == n_lemma.len()
            && n_label.len() == n_lemma.len(),
        "Snapshot columns misaligned"
    );
    columns!(
        f_lemma: String,
         f_surface: String,
         f_source: Option<String>,
         f_at_ms: i64
    );
    anyhow::ensure!(
        f_surface.len() == f_lemma.len()
            && f_source.len() == f_lemma.len()
            && f_at_ms.len() == f_lemma.len(),
        "Snapshot columns misaligned"
    );
    columns!(e_lemma: String, e_day: i64);
    anyhow::ensure!(
        e_day.len() == e_lemma.len(),
        "Snapshot columns misaligned"
    );
    columns!(r_lemma: String, r_day: i64);
    anyhow::ensure!(
        r_day.len() == r_lemma.len(),
        "Snapshot columns misaligned"
    );
    columns!(l_lemma: String, l_scene_id: String);
    anyhow::ensure!(
        l_scene_id.len() == l_lemma.len(),
        "Snapshot columns misaligned"
    );
    crate::savi_info!(
        "db_read family=projection_snapshot rows={} \
         data_row_bytes_estimate={} elapsed_ms={}",
        s_lemma.len()
            + n_lemma.len()
            + f_lemma.len()
            + e_lemma.len()
            + r_lemma.len()
            + l_lemma.len(),
        data_row_bytes(std::slice::from_ref(&cursor)),
        started.elapsed().as_millis()
    );

    let mut rows: std::collections::BTreeMap<
        String,
        crate::lemma_state::LemmaRow,
    > = Default::default();
    for (i, lemma) in s_lemma.iter().enumerate() {
        let maturity = match (s_mature_since_ms[i], s_de_matured_at_ms[i]) {
            (Some(at), _) => Some((true, at)),
            (None, Some(at)) => Some((false, at)),
            (None, None) => None,
        };
        rows.insert(
            lemma.clone(),
            crate::lemma_state::LemmaRow {
                lemma: lemma.clone(),
                cards: Default::default(),
                surface_upper: s_surface_upper[i] as u64,
                surface_total: s_surface_total[i] as u64,
                encountered_as: Vec::new(),
                review_days: Vec::new(),
                agg: savi_core::vocab::LemmaAgg {
                    knowledge_bucket: None,
                    exposures: s_exposures[i] as u64,
                    exposure_days: Default::default(),
                    first_seen_ms: s_first_seen_ms[i],
                    last_seen_ms: s_last_seen_ms[i],
                    latest_known_at: s_latest_known_at[i],
                    latest_box_at: s_latest_box_at[i],
                    bucket_since_ms: s_bucket_since_ms[i],
                },
                maturity,
                scene_lapses: Vec::new(),
            },
        );
    }
    for (i, lemma) in n_lemma.iter().enumerate() {
        let Some(row) = rows.get_mut(lemma) else {
            continue;
        };
        let Some(direction) =
            savi_core::review::Direction::parse(&n_direction[i])
        else {
            continue;
        };
        let cards = row.cards.entry(direction).or_default();
        let key = &n_sense_key[i];
        cards.senses.insert(
            key.clone(),
            savi_core::review::PairState {
                stability: n_stability[i],
                difficulty: n_difficulty[i],
                anchor_ms: n_anchor_ms[i],
                reviews: n_reviews[i] as u32,
            },
        );
        cards.exposure.insert(key.clone(), n_exposure[i] as u64);
        if let Some(label) = &n_label[i] {
            cards.labels.insert(key.clone(), label.clone());
        }
    }
    for (i, lemma) in f_lemma.iter().enumerate() {
        if let Some(row) = rows.get_mut(lemma) {
            row.encountered_as.push(savi_core::review::EncounterRef {
                surface: f_surface[i].clone(),
                source: f_source[i].clone(),
                at_ms: f_at_ms[i],
            });
        }
    }
    for (i, lemma) in e_lemma.iter().enumerate() {
        if let Some(row) = rows.get_mut(lemma) {
            row.agg.exposure_days.insert(e_day[i]);
        }
    }
    for (i, lemma) in r_lemma.iter().enumerate() {
        if let Some(row) = rows.get_mut(lemma) {
            row.review_days.push(r_day[i]);
        }
    }

    for (i, lemma) in l_lemma.iter().enumerate() {
        if let Some(row) = rows.get_mut(lemma) {
            row.scene_lapses.push(l_scene_id[i].clone());
        }
    }

    // A cursor claiming folded events while NO lemma rows exist is
    // torn state, not an empty deck — and serving it would be silently
    // catastrophic: the delta path would fold only events above that
    // watermark onto an EMPTY deck, and the completeness guard would
    // pass (folded_rows + 0 == total), so a near-empty projection would
    // look authoritative.
    //
    // Observed in the wild: migration 0015 originally dropped
    // `lemma_state` on every startup but never the cursor, leaving
    // exactly this shape. Re-folding is always correct, so prefer it.
    let folded_rows: i64 = cursor.get("folded_rows");
    let rows: Vec<_> = rows.into_values().collect();
    if rows.is_empty() && folded_rows > 0 {
        savi_warn!(
            "lemma_state cursor claims {folded_rows} folded events but \
             no rows — \
             re-folding from the log"
        );
        return Ok(None);
    }

    Ok(Some(PersistedProjection {
        rows,
        folded_through_seq: cursor.get("folded_through_seq"),
        folded_rows,
        max_occurred_at_ms: cursor.get("max_occurred_at_ms"),
    }))
}
