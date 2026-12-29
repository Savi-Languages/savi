#[cfg(feature = "postgres")]
mod review_database;

#[cfg(feature = "postgres")]
use review_database::isolated_database_url;

use savi_cloud::{
    review_pipeline::*,
    store::{InMemoryStore, Store},
};

#[path = "review_pipeline/admission_budget.rs"]
mod admission_budget;
#[path = "review_pipeline/analysis_budget.rs"]
mod analysis_budget;
#[path = "review_pipeline/content_revisions.rs"]
mod content_revisions;
#[path = "review_pipeline/context_revisions.rs"]
mod context_revisions;
#[path = "review_pipeline/fixtures.rs"]
mod fixtures;
#[path = "review_pipeline/historical_identity.rs"]
mod historical_identity;
#[path = "review_pipeline/knowledge.rs"]
mod knowledge;
#[path = "review_pipeline/learning_identity.rs"]
mod learning_identity;
#[path = "review_pipeline/leases.rs"]
mod leases;
#[path = "review_pipeline/ownership.rs"]
mod ownership;
#[path = "review_pipeline/provider_receipts.rs"]
mod provider_receipts;
#[path = "review_pipeline/publication.rs"]
mod publication;
#[path = "review_pipeline/queue.rs"]
mod queue;
#[path = "review_pipeline/reading_arrival.rs"]
mod reading_arrival;
#[path = "review_pipeline/registration.rs"]
mod registration;
#[path = "review_pipeline/unmatched_hover.rs"]
mod unmatched_hover;
