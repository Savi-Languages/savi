//! Scene simulation prompts (SV-10), server-side.
//!
//! Every prompt the situation-practice feature sends to a model is built
//! here. They used to be built in the web bundle — seven of them, from the
//! planner down to the one-off "how would I say this?" correction — which
//! meant a prompt fix shipped as a tagged desktop release and a user
//! download, for the most-churned text in the product. The cloud redeploys
//! on merge, so that is where they belong.
//!
//! What did NOT move: the scene itself. These endpoints are stateless. The
//! client holds the cast, the transcript, the coverage ledger and the
//! settings, and sends the facts each prompt needs; the cloud owns the
//! prompt text, the provider chain, the parse, and the repair/retry loops
//! that re-prompt. Nothing new crosses the network that did not already
//! cross it inside `messages`.
pub mod brevity;
pub mod person;
pub mod planner;
pub mod rules;
pub mod types;
