//! Savi core engine. Plain library: capture seam, learning events, local
//! event store, derived stats. Must never depend on Tauri or any UI layer.

pub mod capture;
pub mod event;
pub mod stats;
pub mod store;
pub mod vocab;
