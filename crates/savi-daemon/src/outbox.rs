//! The signed-in shell and embedded daemon share only the identity and a
//! per-session drain capability. Never persist a bearer or reassign old rows.

use axum::http::{HeaderMap, StatusCode};
use std::sync::{Arc, RwLock};
use std::time::Duration;
use tokio::sync::watch;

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
pub struct OutboxSession(Arc<RwLock<Mode>>, watch::Sender<Option<String>>);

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
        let owner = Self::owner(base, subject);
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

    fn owner(base: &str, subject: &str) -> String {
        serde_json::json!([base.trim_end_matches('/'), subject]).to_string()
    }

    pub fn configure_cloud_base(&self, base: &str) -> bool {
        let base = base.trim_end_matches('/');
        if base.is_empty() {
            return false;
        }
        self.1.send_if_modified(|configured| {
            if configured.is_some() {
                return false;
            }
            *configured = Some(base.to_owned());
            true
        });
        self.matches_cloud_base(base)
    }

    pub fn matches_cloud_base(&self, base: &str) -> bool {
        self.1.borrow().as_deref() == Some(base.trim_end_matches('/'))
    }

    pub(crate) async fn wait_for_cloud_base(&self, limit: Duration) {
        let mut base = self.1.subscribe();
        let _ =
            tokio::time::timeout(limit, base.wait_for(Option::is_some)).await;
    }

    // Verified extension writes can queue once the shell supplies its
    // destination, even before account settings load.
    pub(crate) fn extension_producer(
        &self,
        subject: &str,
    ) -> Result<EventOwner, ApiError> {
        let mode = self.0.read().unwrap();
        let from_configured_base = || {
            self.1
                .borrow()
                .as_deref()
                .map(|base| EventOwner(Some(Self::owner(base, subject))))
                .ok_or_else(|| {
                    ApiError::of(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "Waiting for desktop sync destination",
                    )
                })
        };
        match &*mode {
            Mode::Active(b) if b.subject == subject => {
                Ok(EventOwner(Some(b.owner.clone())))
            }
            Mode::SignedOut => from_configured_base(),
            Mode::Provisioning(expected) if expected == subject => {
                from_configured_base()
            }
            _ => Ok(EventOwner(None)),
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
