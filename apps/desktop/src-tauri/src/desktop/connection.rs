use super::*;

/// The daemon binds only to IPv4 loopback. Do not advertise `localhost`: a
/// client may resolve that to `::1` first, where there is intentionally no
/// listener, and report a healthy daemon as unreachable.
pub(super) fn daemon_url(scheme: &str, port: u16) -> String {
    format!("{scheme}://127.0.0.1:{port}")
}

/// Candidate ports, most-preferred first: 4030 ("Savi" ASCII-sum ×10, the
/// default), 4350 ("savi"), 3070 ("SAVI"), 6880 ("Khalifa"), 8290 ("Tianxiao").
/// None are registered or common local-dev ports. The browser extension probes
/// the SAME list to discover the daemon — keep them in sync.
const PORT_CANDIDATES: [u16; 5] = [4030, 4350, 3070, 6880, 8290];

/// Port fallback: prefer the configured port, then walk the candidate family —
/// another program may already own one. Everything downstream (ServerInfo →
/// the webview; the extension's health probe) uses the CHOSEN port. Bind-tests
/// with a throwaway listener on the same loopback address the daemon binds;
/// the instant between drop and the daemon's own bind is a tolerable race on
/// a local machine.
pub(super) fn pick_port(preferred: u16) -> u16 {
    // Configured port → the named family → preferred+1..+5 as a last resort.
    let walk = std::iter::once(preferred)
        .chain(PORT_CANDIDATES.into_iter().filter(move |p| *p != preferred))
        .chain((1..=5u16).map(move |off| preferred.saturating_add(off)));
    for candidate in walk {
        if std::net::TcpListener::bind(("127.0.0.1", candidate)).is_ok() {
            if candidate != preferred {
                eprintln!(
                    "[savi] port {preferred} is taken — daemon moving to \
                     {candidate}"
                );
            }
            return candidate;
        }
    }
    eprintln!("[savi] all candidate ports taken — trying {preferred} anyway");
    preferred
}

/// Loopback destinations appended to any user-set `NO_PROXY` list.
const NO_PROXY_LOOPBACK: &str = "localhost,127.0.0.1,::1";

pub(super) fn merged_no_proxy(existing: &str) -> String {
    if existing.trim().is_empty() {
        NO_PROXY_LOOPBACK.to_string()
    } else {
        format!("{existing},{NO_PROXY_LOOPBACK}")
    }
}

/// Exempt loopback from any proxy for this process's outbound HTTP.
///
/// The webview's fetches run through the Tauri HTTP plugin (reqwest), whose
/// macOS system-proxy detection (hyper-util) reads the VPN client's HTTP(S)
/// proxy from SystemConfiguration but NOT its ExceptionsList — so with a VPN
/// up, requests to the EMBEDDED DAEMON at localhost get sent to the proxy,
/// which refuses loopback ("couldn't reach the server (localhost:4030)").
/// `NO_PROXY` IS honored, and only env-config carries a bypass list, so set
/// it before any client exists. Loopback never legitimately needs a proxy;
/// non-local traffic (cloud, Drive) still uses the system proxy as intended.
pub(super) fn exempt_loopback_from_proxy() {
    let existing = std::env::var("NO_PROXY")
        .or_else(|_| std::env::var("no_proxy"))
        .unwrap_or_default();
    std::env::set_var("NO_PROXY", merged_no_proxy(&existing));
}
