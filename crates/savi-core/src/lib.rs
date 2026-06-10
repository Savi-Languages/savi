//! Savi core engine. Plain library: capture seam, learning events, local
//! event store, derived stats. Must never depend on Tauri or any UI layer.

pub mod analyzer;
pub mod anki;
pub mod capture;
pub mod condense;
pub mod event;
pub mod stats;
pub mod store;
pub mod synthesis;
pub mod vocab;
