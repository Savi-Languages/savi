//! Savi core engine. Plain library: capture seam, learning events, local
//! event store, derived stats. Must never depend on Tauri or any UI layer.

// Re-exported so dependents can name the error types that leak through
// EventStore's API without pinning their own rusqlite version.
pub use rusqlite;

pub mod analyzer;
pub mod annotate;
pub mod anki;
#[cfg(feature = "dict")]
pub mod dict;
pub mod capture;
pub mod card;
pub mod condense;
pub mod encounter;
pub mod event;
pub mod kanji;
pub mod recap;
pub mod stats;
pub mod store;
pub mod sync;
pub mod synthesis;
pub mod vocab;
