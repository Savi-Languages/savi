//! Shared, pure study presentation. No filesystem, capture, credentials or
//! network.
pub mod annotate;
pub mod card;
#[cfg(feature = "dict")]
pub mod dict;
pub mod enrichment;
pub mod kanji;
pub mod prompt;
pub mod synthesis;
