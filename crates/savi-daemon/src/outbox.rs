//! The signed-in shell and embedded daemon share only the identity and a
//! per-session drain capability. Never persist a bearer or reassign old rows.

use axum::http::{HeaderMap, StatusCode};
use std::sync::{Arc, RwLock};

use crate::ApiError;

#[derive(Clone)]
struct Binding {
    subject: String,
    owner: String,
    handle: String,
    since_ms: i64,
}

#[derive(Default)]
enum Mode {
    #[default]
    Standalone,
    SignedOut,
    Provisioning(String),
    Active(Binding),
}

#[derive(Default, Clone)]
pub struct OutboxSession(Arc<RwLock<Mode>>);

#[derive(Clone, Default, PartialEq, Eq)]
pub(crate) struct EventOwner(pub Option<String>);

impl OutboxSession {
    pub fn bind(&self, base: &str, subject: &str) -> String {
        self.bind_since(base, subject, savi_core::event::now_ms())
    }

    pub(crate) fn bind_since(
        &self,
        base: &str,
        subject: &str,
        now: i64,
    ) -> String {
        let handle = crate::generate_token();
        let base = base.trim_end_matches('/');
        let owner = serde_json::json!([base, subject]).to_string();
        let mut mode = self.0.write().unwrap();
        let since_ms = match &*mode {
            Mode::Active(b) if b.owner == owner => b.since_ms,
            _ => now,
        };
        *mode = Mode::Active(Binding {
            subject: subject.to_owned(),
            owner,
            since_ms,
            handle: handle.clone(),
        });
        handle
    }

    pub fn clear(&self) {
        *self.0.write().unwrap() = Mode::SignedOut;
    }

    pub fn provisioning(&self, subject: String) {
        *self.0.write().unwrap() = Mode::Provisioning(subject);
    }

    // Serialize the owner check with installation. Aborting a POST in the
    // webview cannot cancel an install already running inside the daemon.
    pub(crate) fn provision<T>(
        &self,
        subject: &str,
        install: impl FnOnce() -> Result<T, ApiError>,
    ) -> Result<T, ApiError> {
        let mode = self.0.read().unwrap();
        let allowed = match &*mode {
            Mode::Standalone => true,
            Mode::SignedOut => false,
            Mode::Provisioning(expected) => expected == subject,
            Mode::Active(b) => b.subject == subject,
        };
        if !allowed {
            return Err(ApiError::conflict("Sign-in changed"));
        }
        install()
    }

    pub(crate) fn producer(&self, subject: &str) -> EventOwner {
        match &*self.0.read().unwrap() {
            Mode::Active(b) if b.subject == subject => {
                EventOwner(Some(b.owner.clone()))
            }
            _ => EventOwner(None),
        }
    }

    pub(crate) fn embedded(&self) -> bool {
        !matches!(&*self.0.read().unwrap(), Mode::Standalone)
    }

    // The tap's channel may hold chunks from before the current login.
    // Ambiguous samples remain local, even when delivered under a new user.
    pub(crate) fn ambient(&self, start_ms: i64) -> EventOwner {
        match &*self.0.read().unwrap() {
            Mode::Active(b) if start_ms > b.since_ms => {
                EventOwner(Some(b.owner.clone()))
            }
            _ => EventOwner(None),
        }
    }

    pub(crate) fn drain(
        &self,
        headers: &HeaderMap,
    ) -> Result<EventOwner, ApiError> {
        let mode = self.0.read().unwrap();
        match (&*mode, headers.get("x-savi-outbox")) {
            (Mode::Standalone, None) => Ok(EventOwner(None)),
            (Mode::Active(b), Some(h))
                if h.as_bytes() == b.handle.as_bytes() =>
            {
                Ok(EventOwner(Some(b.owner.clone())))
            }
            _ => Err(ApiError::of(
                StatusCode::FORBIDDEN,
                "Outbox session changed",
            )),
        }
    }
}
