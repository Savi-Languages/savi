//! Loopback HTTP stand-ins for tests.
//!
//! These exist because some behaviour under test is *the HTTP exchange itself*
//! — relaying an Authorization header, parsing a `truncated` field off the
//! wire. A hand-rolled fake of the client would assume those rather than
//! exercise them, so the tests talk to a real socket.
//!
//! Serving one of these correctly has a sharp edge, which is why it lives here
//! once instead of being written per test: **you must read the whole request
//! before you answer it.** `Connection: close` means the reply is followed by a
//! close, and closing a socket that still has unread inbound bytes sends an RST
//! rather than a FIN. That discards the response the client had already
//! buffered, so the call fails with something unhelpful and unrelated —
//! `Invalid argument (os error 22)` out of the header parser — and only when
//! the request happens to land in more than one segment. Small requests almost
//! always arrive whole, so a single `read` looks correct until a JWT or a long
//! prompt pushes the request over one segment and it starts failing a few
//! percent of the time.

use std::io::{Read, Write};

/// Serve exactly one JSON response on loopback; returns the base URL.
///
/// `respond` receives the full request text (headers and body) and returns the
/// JSON body to answer with — enough to both assert on what the client sent and
/// vary the reply. The listener is dropped once the single request is served.
pub(crate) fn one_shot_json_cloud<F>(respond: F) -> String
where
    F: FnOnce(&str) -> String + Send + 'static,
{
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());

    std::thread::spawn(move || {
        let Ok((mut stream, _)) = listener.accept() else {
            return;
        };
        let request = read_full_request(&mut stream);
        let payload = respond(&String::from_utf8_lossy(&request));
        let _ = stream.write_all(
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\
                 Content-Length: {}\r\nConnection: close\r\n\r\n{payload}",
                payload.len()
            )
            .as_bytes(),
        );
    });

    base
}

/// Read headers, then exactly `Content-Length` more bytes.
///
/// Returns whatever arrived if the peer hangs up early — a truncated request is
/// the test's problem to assert on, not this helper's to panic over.
fn read_full_request(stream: &mut std::net::TcpStream) -> Vec<u8> {
    let mut request = Vec::new();
    let mut buf = [0u8; 1024];

    let body_start = loop {
        match stream.read(&mut buf) {
            Ok(0) => break None,
            Ok(n) => {
                request.extend_from_slice(&buf[..n]);
                if let Some(i) =
                    request.windows(4).position(|w| w == b"\r\n\r\n")
                {
                    break Some(i + 4);
                }
            }
            Err(_) => break None,
        }
    };

    let Some(start) = body_start else {
        return request;
    };

    let headers =
        String::from_utf8_lossy(&request[..start]).to_ascii_lowercase();
    let len = headers
        .split("content-length:")
        .nth(1)
        .and_then(|rest| rest.split(['\r', '\n']).next())
        .and_then(|v| v.trim().parse::<usize>().ok())
        .unwrap_or(0);

    while request.len() - start < len {
        match stream.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => request.extend_from_slice(&buf[..n]),
        }
    }

    request
}

/// Serve a bounded series of JSON exchanges, including a deliberately lost
/// reply.
pub(crate) fn json_exchanges<F>(
    count: usize,
    mut respond: F,
) -> (String, std::thread::JoinHandle<()>)
where
    F: FnMut(&str) -> Option<String> + Send + 'static,
{
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let thread = std::thread::spawn(move || {
        for _ in 0..count {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let request = read_full_request(&mut stream);
            if let Some(payload) = respond(&String::from_utf8_lossy(&request)) {
                let _ = stream.write_all(
                    format!(
                        "HTTP/1.1 200 \
                     OK\r\nContent-Type: application/json\r\nContent-Length: \
                     {}\r\nConnection: close\r\n\r\n{payload}",
                        payload.len()
                    )
                    .as_bytes(),
                );
            }
        }
    });
    (base, thread)
}
