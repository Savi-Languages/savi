//! Shared, pure study presentation. No filesystem, capture, credentials or network.
pub mod card;
pub mod kanji;
#[cfg(feature = "dict")]
pub mod dict;
pub mod annotate;
pub mod prompt;

pub mod synthesis;
