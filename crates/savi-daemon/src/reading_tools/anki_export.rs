use super::*;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnkiBody {
    pub episode_id: String,
    pub line_text: String,
    pub term: String,
    pub reading: Option<String>,
    pub deck: String,
    pub card_type: String,
    pub audio_base64: Option<String>,
}

impl AnkiBody {
    pub(super) fn validate(&self) -> Result<(), ApiError> {
        if !self.episode_id.starts_with("reading:")
            || self.episode_id.len() > 150
            || self.line_text.trim().is_empty()
            || self.line_text.len() > 12000
            || self.term.trim().is_empty()
            || self.term.len() > 500
            || self.reading.as_ref().is_some_and(|s| s.len() > 1024)
            || self.deck.trim().is_empty()
            || self.deck.len() > 200
            || self.deck.chars().any(char::is_control)
            || !matches!(self.card_type.as_str(), "word" | "sentence")
            || self
                .audio_base64
                .as_ref()
                .is_some_and(|s| s.len() > 12_000_000)
        {
            return Err(ApiError::bad_request("Invalid reading card"));
        }
        Ok(())
    }
}

pub(super) fn html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

pub(super) fn card_id(account: &str, b: &AnkiBody) -> String {
    uuid::Uuid::new_v5(
        &uuid::Uuid::NAMESPACE_OID,
        &serde_json::to_vec(&(
            account,
            &b.episode_id,
            &b.line_text,
            &b.term,
            &b.card_type,
            b.deck.trim(),
        ))
        .unwrap(),
    )
    .to_string()
    .replace('-', "")
}

pub async fn anki(
    State(s): State<Arc<AppState>>,
    identity: Option<Extension<OwnerJwt>>,
    Json(body): Json<AnkiBody>,
) -> Result<Json<Value>, ApiError> {
    let account = owner(identity)?;
    body.validate()?;
    let audio = body
        .audio_base64
        .as_ref()
        .map(|b| base64::engine::general_purpose::STANDARD.decode(b))
        .transpose()
        .map_err(|_| ApiError::bad_request("Invalid audio encoding"))?;
    if audio.as_ref().is_some_and(|b| {
        b.len() < 44
            || !b.starts_with(b"RIFF")
            || &b[8..12] != b"WAVE"
            || b.len() > 8_000_000
    }) {
        return Err(ApiError::bad_request(
            "Audio clip must be WAV and smaller than 8 MB",
        ));
    }
    tokio::task::spawn_blocking(move || {
        export(&s, &account, &body, audio.as_deref())
    })
    .await
    .map_err(io)?
    .map(Json)
}

fn export(
    s: &AppState,
    account: &str,
    b: &AnkiBody,
    audio: Option<&[u8]>,
) -> Result<Value, ApiError> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    let _guard = LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let id = card_id(account, b);
    let tag = format!("savi_reading_{id}");
    let url = &s.config.anki_url;
    if let Some(note) =
        crate::anki_client::find_target_note(url, &tag).map_err(io)?
    {
        return Ok(json!({
            "noteId": note,
            "alreadyExported": true,
            "hadAudio": audio.is_some(),
        }));
    }
    let filename = format!("savi_reading_{id}.wav");
    if let Some(bytes) = audio {
        crate::anki_client::store_media_file_data(
            url,
            &filename,
            &base64::engine::general_purpose::STANDARD.encode(bytes),
        )
        .map_err(io)?;
    }
    let entries: Vec<savi_study::card::CardEntry> =
        savi_study::dict::lookup(&b.term)
            .into_iter()
            .map(|e| savi_study::card::CardEntry {
                kanji: e.kanji,
                readings: e.readings,
                senses: e
                    .senses
                    .into_iter()
                    .map(|s| savi_study::card::CardSense {
                        pos: s.pos,
                        glosses: s.glosses,
                    })
                    .collect(),
            })
            .collect();
    let kanji: Vec<savi_study::card::CardKanji> =
        savi_study::kanji::breakdown(&b.term)
            .into_iter()
            .map(|k| savi_study::card::CardKanji {
                ch: k.kanji.chars().next().unwrap_or(' '),
                keyword: k.keyword,
                on: k.on,
                kun: k.kun,
                meanings: k.meanings,
                components: k.components,
                story: None,
                community_story: k.community_story,
                examples: savi_study::dict::words_with_kanji(
                    k.kanji.chars().next().unwrap_or(' '),
                    4,
                )
                .into_iter()
                .map(|e| savi_study::card::CardKanjiExample {
                    word: e.word,
                    reading: e.reading,
                })
                .collect(),
            })
            .collect();
    let furigana = s
        .analyzer("ja")
        .ok()
        .map(|a| {
            savi_study::annotate::annotate_line(a.as_ref(), &b.line_text)
                .into_iter()
                .map(|t| savi_study::card::CardFuriganaToken {
                    is_target: t.lemma.as_deref() == Some(&b.term),
                    text: t.text,
                    reading: t.reading,
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let card = savi_study::card::build_card(&savi_study::card::CardInput {
        term: &b.term,
        surface: Some(&b.term),
        reading: b.reading.as_deref(),
        sentence: &b.line_text,
        entries: &entries,
        kanji: &kanji,
        furigana: &furigana,
        enrichment: None,
        image_filename: None,
        audio_filename: audio.map(|_| filename.as_str()),
    });
    let front = format!(
        "{}<span style=\"display:none\">{tag}</span>",
        if b.card_type == "word" {
            format!("<div class=word>{}</div>", html(&b.term))
        } else {
            card.front
        }
    );
    crate::anki_client::create_deck(url, &b.deck).map_err(io)?;
    crate::anki_client::ensure_savi_model(url).map_err(io)?;
    let note = match crate::anki_client::add_note(
        url,
        &b.deck,
        &front,
        &card.back,
        &["savi".into(), tag.clone()],
        false,
    ) {
        Ok(note) => note,
        Err(e) => crate::anki_client::find_target_note(url, &tag)
            .map_err(io)?
            .ok_or_else(|| io(e))?,
    };
    Ok(json!({
        "noteId": note,
        "hadAudio": audio.is_some(),
        "alreadyExported": false,
    }))
}
