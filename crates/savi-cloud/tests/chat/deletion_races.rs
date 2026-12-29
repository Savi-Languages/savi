use super::fixtures::{app, app_and_store, app_on, req, scene, send, turn};
use super::*;

/// Which object operation a [`GatedObjects`] stops at.
#[derive(Clone, Copy, PartialEq)]
enum Op {
    Put,
    Delete,
}

/// An object store that can stop ONE operation on one key until released —
/// the deterministic way to put a second request in the middle of a first.
/// It can also fail the next delete of a key, once.
#[derive(Default)]
struct GatedObjects {
    inner: InMemoryObjectStore,
    gate: std::sync::Mutex<Option<Gate>>,
    fail_delete: std::sync::Mutex<Option<String>>,
}

struct Gate {
    op: Op,
    key: String,
    reached: std::sync::mpsc::Sender<()>,
    release: std::sync::mpsc::Receiver<()>,
}

/// The two ends a test holds: wait for the stop, then let it go.
struct Paused {
    reached: std::sync::mpsc::Receiver<()>,
    release: std::sync::mpsc::Sender<()>,
}

impl Paused {
    async fn reached(&self) {
        // The handler blocks on a pool thread; waiting for it here must not
        // block the runtime the other request needs.
        tokio::task::block_in_place(|| {
            self.reached
                .recv_timeout(std::time::Duration::from_secs(10))
                .expect("the gated operation was never reached")
        });
    }
    fn release(&self) {
        self.release.send(()).unwrap();
    }
}

impl GatedObjects {
    fn pause(&self, op: Op, key: &str) -> Paused {
        let (reached_tx, reached_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        *self.gate.lock().unwrap() = Some(Gate {
            op,
            key: key.into(),
            reached: reached_tx,
            release: release_rx,
        });
        Paused {
            reached: reached_rx,
            release: release_tx,
        }
    }

    /// Stop here if this is the gated operation — once.
    fn checkpoint(&self, op: Op, key: &str) {
        let gate = {
            let mut slot = self.gate.lock().unwrap();
            match slot.as_ref() {
                Some(g) if g.op == op && g.key == key => slot.take(),
                _ => None,
            }
        };
        if let Some(g) = gate {
            g.reached.send(()).unwrap();
            g.release.recv().unwrap();
        }
    }
}

impl ObjectStore for GatedObjects {
    fn put(
        &self,
        key: &str,
        bytes: Vec<u8>,
        content_type: &str,
    ) -> Result<(), savi_cloud::objects::ObjectError> {
        self.checkpoint(Op::Put, key);
        self.inner.put(key, bytes, content_type)
    }
    fn get(
        &self,
        key: &str,
    ) -> Result<Option<Vec<u8>>, savi_cloud::objects::ObjectError> {
        self.inner.get(key)
    }
    fn delete(
        &self,
        key: &str,
    ) -> Result<(), savi_cloud::objects::ObjectError> {
        self.checkpoint(Op::Delete, key);
        let mut fail = self.fail_delete.lock().unwrap();
        if fail.as_deref() == Some(key) {
            *fail = None;
            return Err(savi_cloud::objects::ObjectError::Other(
                "injected".into(),
            ));
        }
        drop(fail);
        self.inner.delete(key)
    }
}

fn gated_app() -> (axum::Router, Arc<GatedObjects>) {
    let objects = Arc::new(GatedObjects::default());
    let app = app_on(
        Some(objects.clone() as Arc<dyn ObjectStore>),
        Arc::new(InMemoryStore::default()),
    );
    (app, objects)
}

/// Run one request on its own task, so a test can stop it part-way.
fn spawn(
    app: &axum::Router,
    req: Request<Body>,
) -> tokio::task::JoinHandle<(StatusCode, serde_json::Value)> {
    let app = app.clone();
    tokio::spawn(async move { send(&app, req).await })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_append_during_a_delete_does_not_orphan_its_turn() {
    // The reviewer's interleaving. DELETE read `part_count = 0`, deleted the
    // parts it knew of, and was paused at the head; an append for turn 0 then
    // succeeded; the delete finished. Both answered 200, GET answered 404 —
    // and `t0.json` sat in the bucket with nothing pointing at it.
    let (app, objects) = gated_app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("race"))),
    )
    .await;

    let paused = objects.pause(Op::Delete, "chat/leon/race/head.json");
    let delete =
        spawn(&app, req("DELETE", "/v2/chat/sessions/race", "leon", None));
    paused.reached().await;

    let (status, body) = send(
        &app,
        req(
            "POST",
            "/v2/chat/sessions/race/turns",
            "leon",
            Some(turn(0, "Hola.")),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::GONE, "{body}");
    assert_eq!(body["code"], "scene_deleted");

    paused.release();
    let (status, _) = delete.await.unwrap();
    assert_eq!(status, StatusCode::OK);
    assert!(
        objects.inner.keys().is_empty(),
        "{:?}",
        objects.inner.keys()
    );
    let (status, _) =
        send(&app, req("GET", "/v2/chat/sessions/race", "leon", None)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_whose_object_lands_after_the_delete_removes_itself() {
    // The other half of the race: the append passed its check, then its
    // object write was slow, and the whole delete ran in between. Its object
    // lands after the cleanup — so only the append can remove it.
    let (app, objects) = gated_app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("race"))),
    )
    .await;

    let paused = objects.pause(Op::Put, "chat/leon/race/t0.json");
    let append = spawn(
        &app,
        req(
            "POST",
            "/v2/chat/sessions/race/turns",
            "leon",
            Some(turn(0, "Hola.")),
        ),
    );
    paused.reached().await;
    let (status, _) =
        send(&app, req("DELETE", "/v2/chat/sessions/race", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);

    paused.release();
    let (status, body) = append.await.unwrap();
    assert_eq!(status, StatusCode::GONE, "{body}");
    assert!(
        objects.inner.keys().is_empty(),
        "{:?}",
        objects.inner.keys()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_head_write_during_a_delete_does_not_resurrect_the_scene() {
    // A re-plan's head write (or a stale tab's) used to upsert the row back
    // into existence after another device had deleted it.
    let (app, objects) = gated_app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("race"))),
    )
    .await;

    let paused = objects.pause(Op::Put, "chat/leon/race/head.json");
    let resave = spawn(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("race"))),
    );
    paused.reached().await;
    let (status, _) =
        send(&app, req("DELETE", "/v2/chat/sessions/race", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);

    paused.release();
    let (status, body) = resave.await.unwrap();
    assert_eq!(status, StatusCode::GONE, "{body}");
    assert!(
        objects.inner.keys().is_empty(),
        "{:?}",
        objects.inner.keys()
    );
    let (_, listed) =
        send(&app, req("GET", "/v2/chat/sessions", "leon", None)).await;
    assert_eq!(listed["sessions"], json!([]));

    // And afterwards, simply: a deleted scene's id cannot be saved again.
    let (status, body) = send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("race"))),
    )
    .await;
    assert_eq!(status, StatusCode::GONE, "{body}");
    assert!(objects.inner.keys().is_empty());
}

#[tokio::test]
async fn a_delete_that_failed_part_way_is_finished_by_repeating_it() {
    let (app, objects) = gated_app();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    send(
        &app,
        req(
            "POST",
            "/v2/chat/sessions/s1/turns",
            "leon",
            Some(turn(0, "Hola.")),
        ),
    )
    .await;
    *objects.fail_delete.lock().unwrap() = Some("chat/leon/s1/t0.json".into());

    let (status, body) =
        send(&app, req("DELETE", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{body}");
    assert_eq!(body["code"], "scene_delete_incomplete");
    // Already gone from the learner's point of view...
    let (status, _) =
        send(&app, req("GET", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(!objects.inner.keys().is_empty());

    // ...and the retry finishes the job.
    let (status, _) =
        send(&app, req("DELETE", "/v2/chat/sessions/s1", "leon", None)).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        objects.inner.keys().is_empty(),
        "{:?}",
        objects.inner.keys()
    );
}

#[tokio::test]
async fn a_tombstone_keeps_no_text_of_the_scene() {
    use savi_cloud::store::Store;
    let (app, _objects, store) = app_and_store();
    send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    send(&app, req("DELETE", "/v2/chat/sessions/s1", "leon", None)).await;
    let row = store.chat_session("leon", "s1").await.unwrap().unwrap();
    assert_eq!(row.title, "");
    assert_eq!(row.goal, "");
    assert_eq!(row.target_lemmas, "");
    assert_eq!(row.covered_lemmas, "");
}
