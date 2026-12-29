use super::fixtures::{
    get, get_split, post_json_split, provision_owner, send, test_env,
};
use super::*;

#[tokio::test]
async fn reading_tools_require_verified_owner_and_isolate_jobs() {
    let env = test_env();
    provision_owner(&env, "reader-one").await;
    let jwt = auth_jwt::test_keys::token("reader-one");
    assert_eq!(
        send(&env, get("/v2/reading/tools")).await.0,
        StatusCode::FORBIDDEN
    );
    let (status, body) = send(&env, get_split("/v2/reading/tools", &jwt)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["alignment"], false);
    let id = uuid::Uuid::new_v4().to_string();
    let owner = uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_OID, b"reader-one");
    let dir = env
        .state
        .config
        .library_dir
        .join(".reading-tools/jobs")
        .join(owner.to_string())
        .join(&id);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("status.json"), r#"{"state":"done"}"#).unwrap();
    std::fs::write(
        dir.join("result.json"),
        r#"{"sentences":[{"text":"private text"}],"aligned":0,"total":1}"#,
    )
    .unwrap();
    let path = format!("/v2/reading/align/{id}");
    assert_eq!(
        send(&env, get_split(&path, &jwt)).await.1["result"]["sentences"][0]
            ["text"],
        "private text"
    );
    provision_owner(&env, "reader-two").await;
    let second = auth_jwt::test_keys::token("reader-two");
    assert_eq!(
        send(&env, get_split(&path, &second)).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(&env, get_split(&path, &jwt)).await.0,
        StatusCode::FORBIDDEN
    );
    let bad = serde_json::json!({
        "episodeId":"reading:bad",
        "lineText":"猫。",
        "term":"猫",
        "deck":"savi",
        "cardType":"word",
        "audioBase64":"eA=="
    });
    assert_eq!(
        send(&env, post_json_split("/v2/reading/anki", &second, bad))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn reading_anki_reconciles_saved_note_after_uncertain_response() {
    use serde_json::{json, Value};
    const ANKI_PATH: &str = "/";
    #[derive(Default)]
    struct Fake {
        requests: Vec<Value>,
        saved: bool,
    }
    let observed = Arc::new(Mutex::new(Fake::default()));
    let stub = axum::Router::new()
        .route(
            ANKI_PATH,
            axum::routing::post(
                |axum::extract::State(state): axum::extract::State<
                    Arc<Mutex<Fake>>,
                >,
                 axum::Json(body): axum::Json<Value>| async move {
                    let mut state = state.lock().unwrap();
                    state.requests.push(body.clone());
                    let result = match body["action"].as_str().unwrap() {
                        "findNotes" => {
                            if state.saved {
                                json!([77])
                            } else {
                                json!([])
                            }
                        }
                        "modelNames" => json!([]),
                        "createModel" => json!({}),
                        "createDeck" => json!(1),
                        "storeMediaFile" => body["params"]["filename"].clone(),
                        "addNote" => {
                            state.saved = true;
                            return axum::Json(json!({
                            "result":null,
                            "error":"Response lost after note was saved"
                            }));
                        }
                        other => panic!("unexpected Anki operation {other}"),
                    };
                    axum::Json(json!({"result":result,"error":null}))
                },
            ),
        )
        .with_state(observed.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}{ANKI_PATH}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        axum::serve(listener, stub).await.unwrap();
    });
    let mut env = test_env();
    Arc::get_mut(&mut env.state).unwrap().config.anki_url = url;
    provision_owner(&env, "reading-export").await;
    let jwt = auth_jwt::test_keys::token("reading-export");
    let mut wav = vec![0u8; 44];
    wav[0..4].copy_from_slice(b"RIFF");
    wav[8..12].copy_from_slice(b"WAVE");
    use base64::Engine;
    let body = json!({
        "episodeId":"reading:11111111-1111-4111-8111-111111111111:0",
        "lineText":"猫。",
        "term":"猫",
        "deck":"Reading",
        "cardType":"word",
        "audioBase64":base64::engine::general_purpose::STANDARD.encode(wav)
    });
    let (status, result) = send(
        &env,
        post_json_split("/v2/reading/anki", &jwt, body.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    assert_eq!(result["noteId"], 77);
    let (_, again) =
        send(&env, post_json_split("/v2/reading/anki", &jwt, body)).await;
    assert_eq!(again["alreadyExported"], true);
    let state = observed.lock().unwrap();
    let adds = state
        .requests
        .iter()
        .filter(|r| r["action"] == "addNote")
        .collect::<Vec<_>>();
    assert_eq!(adds.len(), 1);
    let fields = &adds[0]["params"]["note"]["fields"];
    assert!(!fields["Front"].as_str().unwrap().contains("[sound:"));
    assert!(fields["Back"]
        .as_str()
        .unwrap()
        .contains("[sound:savi_reading_"));
    server.abort();
}
