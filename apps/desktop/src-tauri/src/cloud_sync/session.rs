use super::*;

/// A token this close to expiry is refreshed rather than spent: the drain can
/// take a while on a big backlog, and a mid-drain expiry would burn a cycle on
/// a guaranteed 401.
pub(super) const STALE_MARGIN_S: i64 = 60;

/// The signed-in account's cloud credential, as last handed over by the
/// webview. Memory only, by design.
#[derive(Clone)]
pub struct CloudSession {
    pub(super) handle: String,
    pub access_token: String,
    /// Supabase `expires_at` (epoch seconds). `None` = trust it until a 401.
    pub expires_at_epoch_s: Option<i64>,
    /// The cloud base URL the webview would have pushed to (`api.baseUrl`) —
    /// passed over so the two sides can never drift to different hosts.
    pub cloud_base: String,
}

impl CloudSession {
    pub(crate) fn is_stale(&self, now_epoch_s: i64) -> bool {
        match self.expires_at_epoch_s {
            Some(at) => at - now_epoch_s < STALE_MARGIN_S,
            None => false,
        }
    }
}

/// Shared between the IPC commands (webview → here) and the loop.
#[derive(Default)]
pub struct SyncState {
    pub(super) outbox: savi_daemon::outbox::OutboxSession,
    pub(super) session: Mutex<Option<CloudSession>>,
    /// Rings on every session change so a fresh sign-in drains immediately
    /// instead of waiting out the poll interval.
    pub(super) nudge: tokio::sync::Notify,
}

impl SyncState {
    pub fn new(outbox: savi_daemon::outbox::OutboxSession) -> Self {
        Self {
            outbox,
            ..Default::default()
        }
    }

    pub fn set(
        &self,
        access_token: String,
        expires_at_epoch_s: Option<i64>,
        cloud_base: String,
        user_id: &str,
    ) {
        let mut current = self.session.lock().unwrap();
        let handle = self.outbox.bind(&cloud_base, user_id);
        *current = Some(CloudSession {
            access_token,
            expires_at_epoch_s,
            cloud_base,
            handle,
        });
        self.nudge.notify_one();
    }

    pub fn clear(&self) {
        let mut current = self.session.lock().unwrap();
        self.outbox.clear();
        *current = None;
        self.nudge.notify_one();
    }

    pub(super) fn ensure_current(
        &self,
        session: &CloudSession,
    ) -> Result<(), DrainError> {
        let current = self.session.lock().unwrap();
        if current.as_ref().is_some_and(|s| s.handle == session.handle) {
            Ok(())
        } else {
            Err(DrainError::Changed)
        }
    }

    pub(crate) fn matches(&self, session: &CloudSession) -> bool {
        self.session.lock().unwrap().as_ref().is_some_and(|s| {
            s.handle == session.handle && s.access_token == session.access_token
        })
    }

    pub(crate) fn snapshot(&self) -> Option<CloudSession> {
        self.session.lock().unwrap().clone()
    }
}

// ── The drain itself ────────────────────────────────────────────────────────
