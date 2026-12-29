use super::fixtures::connect;
use super::*;

fn chat_row(id: &str, lang: &str, key: &str, parts: i32) -> ChatSessionRow {
    ChatSessionRow {
        id: id.into(),
        lang: lang.into(),
        title: "Check-in".into(),
        goal: "Check the bag.".into(),
        target_lemmas: "maleta".into(),
        covered_lemmas: String::new(),
        turn_count: 0,
        outcome: None,
        object_key: key.into(),
        part_count: parts,
        started_at_ms: 1,
        ended_at_ms: None,
        updated_at_ms: 1,
        deleted_at_ms: None,
    }
}

fn turn(parts: i32) -> ChatTurnUpdate {
    ChatTurnUpdate {
        covered_lemmas: "maleta".into(),
        turn_count: parts,
        outcome: None,
        part_count: parts,
        ended_at_ms: None,
        updated_at_ms: 2,
    }
}

#[tokio::test]
async fn chat_sessions_upsert_append_and_delete_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres integration test");
        return;
    };
    let user = format!("itest-{}", uuid::Uuid::new_v4());

    store
        .chat_session_put(&user, chat_row("s1", "es", "chat/old.json", 0))
        .await
        .unwrap();
    let after = store
        .chat_session_append(&user, "s1", turn(3))
        .await
        .unwrap();
    let ChatWrite::Done(after) = after else {
        panic!("an existing scene takes the turn: {after:?}");
    };
    assert_eq!(after.part_count, 3);
    assert_eq!(after.covered_lemmas, "maleta");

    // Re-saving the head (a re-plan) keeps the parts, the language and the
    // start, and moves the head pointer — the in-memory store's behaviour.
    store
        .chat_session_put(&user, chat_row("s1", "fr", "chat/new.json", 0))
        .await
        .unwrap();
    let row = store.chat_session(&user, "s1").await.unwrap().unwrap();
    assert_eq!(row.part_count, 3, "part_count never goes down");
    assert_eq!(row.lang, "es");
    assert_eq!(row.object_key, "chat/new.json");

    // Deleting leaves a tombstone with its text wiped, and it drops out of
    // the list.
    let tomb = store
        .chat_session_tombstone(&user, "s1", 50)
        .await
        .unwrap()
        .expect("the scene exists");
    assert_eq!(tomb.deleted_at_ms, Some(50));
    assert_eq!((tomb.title.as_str(), tomb.goal.as_str()), ("", ""));
    assert_eq!(tomb.target_lemmas, "");
    assert!(store.chat_sessions(&user, None).await.unwrap().is_empty());
    // A repeated delete keeps the first stamp.
    let again = store
        .chat_session_tombstone(&user, "s1", 99)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(again.deleted_at_ms, Some(50));

    // An append never resurrects it, but its part is COUNTED, so a retried
    // delete still knows to remove the object.
    assert_eq!(
        store
            .chat_session_append(&user, "s1", turn(4))
            .await
            .unwrap(),
        ChatWrite::Deleted
    );
    let row = store.chat_session(&user, "s1").await.unwrap().unwrap();
    assert_eq!(row.part_count, 4);
    assert_eq!(row.title, "", "the refused append wrote no text");
    // Nor does a head write.
    assert_eq!(
        store
            .chat_session_put(&user, chat_row("s1", "es", "k", 0))
            .await
            .unwrap(),
        ChatWrite::Deleted
    );
    let row = store.chat_session(&user, "s1").await.unwrap().unwrap();
    assert_eq!(row.deleted_at_ms, Some(50));
    assert_eq!(row.title, "");

    // And it is scoped: another user's id never matches.
    store
        .chat_session_put(&user, chat_row("s2", "es", "k", 0))
        .await
        .unwrap();
    assert_eq!(
        store
            .chat_session_append("someone-else", "s2", turn(1))
            .await
            .unwrap(),
        ChatWrite::Missing
    );
    assert!(store
        .chat_session_tombstone("someone-else", "s2", 1)
        .await
        .unwrap()
        .is_none());
}
