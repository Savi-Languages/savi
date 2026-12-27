//! Savi core engine. Plain library: event types, the per-language analyzer, and
//! the **Level-2** projection seam (`vocab`) shared by the cloud (words report)
//! and the daemon (re-listen). Must never depend on Tauri or any UI layer, and
//! deliberately holds NO Level-1 / serving code — capture, condense, recap, the
//! dictionary, Anki, the SQLite store, etc. live in `savi-daemon`.

pub mod analyzer;
pub mod encounter;
pub mod engagement;
pub mod event;
pub mod frequency;
pub mod language_packs;
pub mod review;
pub mod simulate;
pub mod subtitle;
pub mod sync;
pub mod targets;
pub mod vocab;
pub mod wordvalue;
