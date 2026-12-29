use super::{worker_ready, worker_status};

#[test]
fn enrollment_needs_a_recent_execution_even_while_idle() {
    assert!(!worker_ready(None, 0));
    assert!(worker_ready(Some(1), 500_000));
    assert!(!worker_ready(Some(1), 1_000_000));
}

#[test]
fn a_recent_completed_batch_is_healthy() {
    assert_eq!(worker_status(Some(1), 10), "healthy");
}

#[test]
fn a_cold_or_sleeping_service_is_idle() {
    assert_eq!(worker_status(None, 500_000), "idle");
    assert_eq!(worker_status(Some(1), 500_000), "idle");
}
