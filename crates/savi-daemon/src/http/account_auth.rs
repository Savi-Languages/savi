use super::*;

#[derive(Deserialize)]
pub(super) struct TokenQuery {
    pub(super) token: Option<String>,
}

/// Auth middleware — the credential split: **capability** and **identity**
/// travel separately, so failing one never costs the other.
///
/// Capability ("may this caller talk to this daemon") — one of:
///
/// 1. **LAN token**: `Authorization: Bearer <token>` or `?token=<token>` (the
///    `<audio>` element can't set headers). The shell↔daemon provisioning
///    secret, and how `/v2/auth/trust` itself is called. ONLY the LAN token
///    may ride the query — a JWT in a URL would leak into logs/history.
/// 2. **Owner JWT as bearer**: the pinned owner's Supabase access token,
///    verified against the provisioned JWKS (see [`auth_jwt`]). The desktop
///    webview's path (it switches its bearer over after provisioning trust).
///    Fails closed until `/v2/auth/trust` has provisioned keys + owner.
///
/// Identity ("which cloud account owns this request") — the **`X-Savi-Account`
/// header**, carrying the caller's Supabase access token. It NEVER grants
/// access by itself; it only decides what [`OwnerJwt`] gets relayed to the
/// cloud AI proxy. A header that fails verification degrades to
/// [`AccountStatus::Mismatch`]/[`AccountStatus::Unverified`] — AI off with a
/// typed reason, every local endpoint unaffected — instead of the total 401
/// the old single-bearer scheme produced when identity and capability were the
/// same string.
/// The caller's relayable Supabase JWT, stashed by [`auth`] into request
/// extensions. Empty for a caller with no verified identity — AI features
/// then fall back, and [`AccountStatus`] says why. AI handlers read it via
/// `Extension<OwnerJwt>` and forward it to the cloud AI proxy (SV-16); the
/// daemon holds no cloud key.
#[derive(Clone)]
pub struct OwnerJwt(pub String);

/// What the request's account identity amounted to, stashed by [`auth`]
/// alongside [`OwnerJwt`]. AI handlers turn the non-`Verified` states into the
/// typed `unavailable` reason in their responses — the honest version of what
/// used to be a silent `None` (the 17-hour "provider busy" outage was exactly
/// this state with no way to see it).
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum AccountStatus {
    /// No account credential accompanied the request (a LAN-only caller).
    Absent,
    /// A credential verified as the pinned owner; [`OwnerJwt`] is non-empty.
    Verified,
    /// `X-Savi-Account` carried a valid session for a DIFFERENT account —
    /// the caller should sign into the same account as this machine's app.
    Mismatch,
    /// `X-Savi-Account` was present but unverifiable: expired token, trust
    /// not provisioned yet (desktop app not signed in since daemon start), or
    /// malformed. "Sign into the same account" would be wrong advice here.
    Unverified,
}

impl AccountStatus {
    /// The typed `unavailable` reason AI endpoints report for this status,
    /// `None` when AI is actually available. Values are part of the extension
    /// contract (see asbplayer `SaviAiUnavailable`).
    pub(super) fn unavailable_reason(self) -> Option<&'static str> {
        match self {
            AccountStatus::Verified => None,
            AccountStatus::Absent => Some("noAccount"),
            AccountStatus::Mismatch => Some("accountMismatch"),
            AccountStatus::Unverified => Some("accountUnverified"),
        }
    }
}

pub(super) async fn auth(
    State(state): State<Arc<AppState>>,
    Query(q): Query<TokenQuery>,
    mut req: Request,
    next: Next,
) -> Response {
    let expected = state.config.token.as_str();
    // Own the headers up front so the immutable borrows end before we insert
    // the extensions below.
    let bearer = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::to_string);
    let account_header = req
        .headers()
        .get("x-savi-account")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let lan_ok = bearer.as_deref() == Some(expected)
        || q.token.as_deref() == Some(expected);
    // A bearer that verifies as the pinned owner's Supabase JWT both grants
    // access and IS the identity (the desktop webview path).
    let bearer_owner = bearer
        .as_deref()
        .and_then(|b| state.trust.verified_subject(b).ok())
        .zip(bearer);

    if !lan_ok && bearer_owner.is_none() {
        return ApiError {
            status: StatusCode::UNAUTHORIZED,
            message: "missing or wrong token".into(),
            component: None,
            code: None,
        }
        .into_response();
    }

    let mut owner = EventOwner::default();
    let (owner_jwt, account) = if let Some((sub, jwt)) = bearer_owner {
        owner = state.outbox.producer(&sub);
        (jwt, AccountStatus::Verified)
    } else if let Some(header_jwt) = account_header {
        match state.trust.verified_subject(&header_jwt) {
            Ok(sub) => {
                match state.outbox.extension_producer(&sub) {
                    Ok(scoped) => owner = scoped,
                    Err(error)
                        if matches!(
                            req.uri().path(),
                            "/v2/events/watched" | "/v2/events/session"
                        ) =>
                    {
                        state
                            .outbox
                            .wait_for_cloud_base(
                                std::time::Duration::from_secs(20),
                            )
                            .await;
                        if state
                            .trust
                            .verified_subject(&header_jwt)
                            .ok()
                            .as_deref()
                            != Some(sub.as_str())
                        {
                            return ApiError::conflict("Sign-in changed")
                                .into_response();
                        }
                        match state.outbox.extension_producer(&sub) {
                            Ok(scoped) if scoped.0.is_some() => owner = scoped,
                            Ok(_) => {
                                return ApiError::conflict("Sign-in changed")
                                    .into_response()
                            }
                            Err(_) => return error.into_response(),
                        }
                    }
                    Err(_) => {}
                }
                state.trust.log_recovered();
                (header_jwt, AccountStatus::Verified)
            }
            Err(why) => {
                state.trust.log_rejection(&why);
                let status = match why {
                    auth_jwt::VerifyError::WrongAccount => {
                        AccountStatus::Mismatch
                    }
                    auth_jwt::VerifyError::Other(_) => {
                        AccountStatus::Unverified
                    }
                };
                (String::new(), status)
            }
        }
    } else {
        (String::new(), AccountStatus::Absent)
    };

    // Keep the webview queue intact until a signed-in playback write
    // can be assigned. LAN-only clients retain local playback support.
    if !lan_ok
        && owner.0.is_none()
        && state.outbox.embedded()
        && matches!(req.uri().path(), "/v2/events/heard" | "/v2/events/flag")
    {
        return ApiError::conflict("Waiting for daemon sign-in")
            .into_response();
    }
    req.extensions_mut().insert(OwnerJwt(owner_jwt));
    req.extensions_mut().insert(account);
    req.extensions_mut().insert(owner);
    next.run(req).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TrustBody {
    /// The project JWKS document, exactly as served at
    /// `<supabase>/auth/v1/.well-known/jwks.json`.
    jwks: serde_json::Value,
    /// The signed-in user's `sub` (Supabase user id) to pin as the owner.
    pub(super) owner_sub: String,
}

/// Provision account-JWT trust. The daemon performs no outbound I/O, so the
/// desktop webview fetches the Supabase JWKS and posts it here (with the
/// signed-in user's sub) on every app boot + auth change — which is also how
/// rotated signing keys arrive. Persisted to `<library>/.trust.json` and
/// restored on boot (savi#30), so a restarted daemon the app never
/// re-provisions keeps verifying the owner; until the first call ever, the
/// LAN token is the only accepted credential.
pub(super) async fn post_auth_trust(
    State(state): State<Arc<AppState>>,
    Json(body): Json<TrustBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let keys = state.outbox.provision(&body.owner_sub, || {
        state
            .trust
            .install(&body.jwks, &body.owner_sub)
            .map_err(ApiError::bad_request)
    })?;
    Ok(Json(serde_json::json!({ "ok": true, "keys": keys })))
}
