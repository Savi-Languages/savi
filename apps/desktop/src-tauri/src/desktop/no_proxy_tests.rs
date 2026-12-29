use super::{daemon_url, merged_no_proxy};

#[test]
fn daemon_url_matches_the_ipv4_only_listener() {
    assert_eq!(daemon_url("http", 4030), "http://127.0.0.1:4030");
    assert_eq!(daemon_url("https", 4350), "https://127.0.0.1:4350");
}

#[test]
fn empty_becomes_loopback_list() {
    assert_eq!(merged_no_proxy(""), "localhost,127.0.0.1,::1");
    assert_eq!(merged_no_proxy("   "), "localhost,127.0.0.1,::1");
}

#[test]
fn user_list_is_kept_and_loopback_appended() {
    assert_eq!(
        merged_no_proxy("internal.corp,10.0.0.0/8"),
        "internal.corp,10.0.0.0/8,localhost,127.0.0.1,::1"
    );
}
