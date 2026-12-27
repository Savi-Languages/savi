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
//!
//! ## What crosses BACK: never the prompt
//!
//! The prompts are the asset here, and the move makes them less exposed,
//! not more: today they ship in the web bundle, where anyone can read them
//! in devtools; after this they exist only in the cloud binary. Three
//! paths could undo that, and all three are closed:
//!
//! - **Responses.** Each endpoint returns the PARSED result — a brief, a
//!   beat, a debrief, a correction — plus `provider`/`model`/`usage`. It
//!   never echoes the assembled `messages`. When the handlers land, a test
//!   asserts that no response body contains any rule constant, in the
//!   style of the PostHog leak test: enforced by a test, not by review.
//! - **Errors.** `ApiError` carries `message`, `component` and `code` and
//!   has no `detail` field, so there is nowhere for a prompt fragment to
//!   ride out. A parse failure's raw text is the MODEL's reply, not ours,
//!   and it belongs in the cloud's stderr rather than the response.
//! - **Stored scenes.** `POST /v2/chat/sessions` stores the brief, the
//!   transcript lines, and what was surfaced and glossed — model output
//!   and the learner's own words. A prompt is not part of a saved scene
//!   and must not become one: the point of saving is reopening a scene,
//!   which needs the brief, never the instructions that produced it.
pub mod brevity;
pub mod person;
pub mod planner;
pub mod rules;
pub mod types;
