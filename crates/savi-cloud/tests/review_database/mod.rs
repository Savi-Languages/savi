pub fn fixture_url(raw: &str) -> url::Url {
    let parsed = url::Url::parse(raw).expect("invalid Review fixture URL");
    assert_eq!(
        parsed.host_str(),
        Some("127.0.0.1"),
        "Never run contract fixtures against a remote database"
    );
    // SQLx can override the host and database from the query string.
    assert!(parsed.query().is_none(), "Use a plain fixture URL");
    parsed
}

pub async fn isolated_database_url() -> Result<String, std::env::VarError> {
    let base = std::env::var_os("SAVI_REVIEW_TEST_DATABASE_URL")
        .ok_or(std::env::VarError::NotPresent)?
        .into_string()
        .unwrap_or_else(|_| panic!("Review fixture URL must be Unicode"));
    let mut parsed = fixture_url(&base);
    assert!(matches!(parsed.port(), Some(55439 | 55441)));
    let pool = sqlx::PgPool::connect(&base)
        .await
        .expect("configured PostgreSQL fixture database must be reachable");
    let name = format!("savi79_contract_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!(
        "CREATE DATABASE {name} TEMPLATE template0 ENCODING \
        'UTF8'"
    ))
    .execute(&pool)
    .await
    .expect(
        "configured PostgreSQL fixture \
            database must allow isolated database creation",
    );
    pool.close().await;
    parsed.set_path(&format!("/{name}"));
    Ok(parsed.to_string())
}
