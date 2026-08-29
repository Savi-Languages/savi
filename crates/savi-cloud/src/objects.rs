//! Object storage for things too big to want in Postgres (SV-10).
//!
//! Scene transcripts are the first tenant: a few kilobytes of JSON per scene,
//! growing every turn, read back only when the learner opens that scene again.
//! That is a bad shape for a row — it is neither queried nor aggregated, and
//! putting it in a column makes every listing carry it — and a fine shape for
//! an object with a small metadata row pointing at it.
//!
//! ## Why a trait
//!
//! CLAUDE.md: "wrap any queue/cron/workflow product behind our own interface"
//! and "don't couple to platform-proprietary cloud APIs". The trait is that
//! wrapper. `SupabaseObjectStore` speaks Supabase Storage's REST API because
//! that is where our Postgres already lives and it needs no new dependency
//! (`ureq` is already here); an S3 implementation for R2/MinIO/AWS is a second
//! impl of the same three methods, and nothing above this file would change.
//!
//! `InMemoryObjectStore` is the test and local-dev impl, mirroring
//! `InMemoryStore`.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use crate::savi_notice;

const TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, thiserror::Error)]
pub enum ObjectError {
    #[error("object store not configured")]
    Unconfigured,
    #[error("http {0}: {1}")]
    Status(u16, String),
    #[error("{0}")]
    Other(String),
}

/// Three methods, deliberately. Anything richer (listing, ranges, signed URLs)
/// would be a second thing to reimplement for every backend, and a transcript
/// needs none of it — the metadata row is what gets listed.
pub trait ObjectStore: Send + Sync {
    fn put(&self, key: &str, bytes: Vec<u8>, content_type: &str) -> Result<(), ObjectError>;
    fn get(&self, key: &str) -> Result<Option<Vec<u8>>, ObjectError>;
    fn delete(&self, key: &str) -> Result<(), ObjectError>;
}

/// In-memory, for tests and `dev:local`.
#[derive(Default)]
pub struct InMemoryObjectStore {
    objects: Mutex<HashMap<String, Vec<u8>>>,
}

impl InMemoryObjectStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Every key currently held — lets a test assert an object was actually
    /// deleted alongside its row, not merely orphaned.
    pub fn keys(&self) -> Vec<String> {
        let mut keys: Vec<String> = self.objects.lock().unwrap().keys().cloned().collect();
        keys.sort();
        keys
    }
}

impl ObjectStore for InMemoryObjectStore {
    fn put(&self, key: &str, bytes: Vec<u8>, _content_type: &str) -> Result<(), ObjectError> {
        self.objects.lock().unwrap().insert(key.to_string(), bytes);
        Ok(())
    }

    fn get(&self, key: &str) -> Result<Option<Vec<u8>>, ObjectError> {
        Ok(self.objects.lock().unwrap().get(key).cloned())
    }

    fn delete(&self, key: &str) -> Result<(), ObjectError> {
        self.objects.lock().unwrap().remove(key);
        Ok(())
    }
}

/// Supabase Storage over its REST API.
///
/// The service key never leaves the server, exactly like every other provider
/// credential here. Blocking `ureq`, so callers run it inside
/// `spawn_blocking` — the same shape as `ai.rs`.
pub struct SupabaseObjectStore {
    base: String,
    bucket: String,
    service_key: String,
}

impl SupabaseObjectStore {
    /// From env: `SAVI_OBJECTS_URL` (the Supabase project URL),
    /// `SAVI_OBJECTS_BUCKET`, `SAVI_OBJECTS_KEY`. `None` unless all three are
    /// set — a half-configured store would fail per request instead of at
    /// boot, which is the worse of the two.
    pub fn from_env() -> Option<Self> {
        let get = |k: &str| std::env::var(k).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
        let (base, bucket, service_key) =
            (get("SAVI_OBJECTS_URL")?, get("SAVI_OBJECTS_BUCKET")?, get("SAVI_OBJECTS_KEY")?);
        savi_notice!("objects: configured — bucket {bucket}");
        Some(Self { base: base.trim_end_matches('/').to_string(), bucket, service_key })
    }

    fn url(&self, key: &str) -> String {
        format!("{}/storage/v1/object/{}/{}", self.base, self.bucket, key)
    }
}

impl ObjectStore for SupabaseObjectStore {
    fn put(&self, key: &str, bytes: Vec<u8>, content_type: &str) -> Result<(), ObjectError> {
        // `x-upsert` because a scene is saved repeatedly as it grows; without
        // it every save after the first is a 409.
        let res = ureq::post(&self.url(key))
            .timeout(TIMEOUT)
            .set("authorization", &format!("Bearer {}", self.service_key))
            .set("content-type", content_type)
            .set("x-upsert", "true")
            .send_bytes(&bytes);
        match res {
            Ok(_) => Ok(()),
            Err(ureq::Error::Status(code, r)) => {
                Err(ObjectError::Status(code, snippet(r)))
            }
            Err(ureq::Error::Transport(t)) => Err(ObjectError::Other(t.to_string())),
        }
    }

    fn get(&self, key: &str) -> Result<Option<Vec<u8>>, ObjectError> {
        let res = ureq::get(&self.url(key))
            .timeout(TIMEOUT)
            .set("authorization", &format!("Bearer {}", self.service_key))
            .call();
        match res {
            Ok(r) => {
                let mut buf = Vec::new();
                r.into_reader()
                    .read_to_end(&mut buf)
                    .map_err(|e| ObjectError::Other(e.to_string()))?;
                Ok(Some(buf))
            }
            // A missing object is not an error: a metadata row can outlive its
            // object (a failed write, a manual cleanup), and the caller wants
            // to say "this scene has no transcript" rather than 500.
            Err(ureq::Error::Status(404, _)) => Ok(None),
            Err(ureq::Error::Status(code, r)) => Err(ObjectError::Status(code, snippet(r))),
            Err(ureq::Error::Transport(t)) => Err(ObjectError::Other(t.to_string())),
        }
    }

    fn delete(&self, key: &str) -> Result<(), ObjectError> {
        let res = ureq::delete(&self.url(key))
            .timeout(TIMEOUT)
            .set("authorization", &format!("Bearer {}", self.service_key))
            .call();
        match res {
            // Already gone is success: delete is what the caller wanted.
            Ok(_) | Err(ureq::Error::Status(404, _)) => Ok(()),
            Err(ureq::Error::Status(code, r)) => Err(ObjectError::Status(code, snippet(r))),
            Err(ureq::Error::Transport(t)) => Err(ObjectError::Other(t.to_string())),
        }
    }
}

use std::io::Read;

fn snippet(r: ureq::Response) -> String {
    r.into_string().unwrap_or_default().chars().take(200).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn in_memory_round_trips_and_deletes() {
        let store = InMemoryObjectStore::new();
        assert_eq!(store.get("a").unwrap(), None);
        store.put("a", b"hello".to_vec(), "application/json").unwrap();
        assert_eq!(store.get("a").unwrap(), Some(b"hello".to_vec()));
        assert_eq!(store.keys(), vec!["a"]);

        store.put("a", b"again".to_vec(), "application/json").unwrap();
        assert_eq!(store.get("a").unwrap(), Some(b"again".to_vec()), "put overwrites");

        store.delete("a").unwrap();
        assert_eq!(store.get("a").unwrap(), None);
        assert!(store.keys().is_empty());
    }

    #[test]
    fn deleting_something_absent_is_success() {
        // Delete is what the caller wanted, and it is now true.
        assert!(InMemoryObjectStore::new().delete("nope").is_ok());
    }

    #[test]
    fn supabase_builds_a_rest_object_url() {
        let store = SupabaseObjectStore {
            base: "https://proj.supabase.co/".trim_end_matches('/').to_string(),
            bucket: "savi".into(),
            service_key: "k".into(),
        };
        assert_eq!(
            store.url("chat/user-1/scene-9.json"),
            "https://proj.supabase.co/storage/v1/object/savi/chat/user-1/scene-9.json"
        );
    }
}
