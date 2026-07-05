# Unified account auth for the daemon (retire the LAN token)

**Status:** approved 2026-07-05 (both builders); implementation in progress on
`restructure` (daemon side) + asbplayer `restructure` (extension side).

## Goal

Every daemon client authenticates with the **user's Savi account** (Supabase
JWT) instead of the copy-pasted LAN bearer token. One login everywhere: web,
desktop, and the browser extension. The token UX ("paste this from daemon.json")
disappears.

Honest framing: this is an **identity + UX upgrade**, not a fundamentally
stronger trust mechanism — a JWT is still a bearer secret over loopback. What
it adds: nothing to paste, automatic expiry/rotation, and requests that *name
an account* (enabling owner pinning).

## Design

1. **Daemon verifies Supabase JWTs** exactly like the cloud: ES256 signature
   against the project's public **JWKS** keys, `aud=authenticated`, alg pinned
   per key (never from the token header). Verification is pure public-key math.
2. **The daemon stays offline.** It never fetches JWKS itself. The **desktop
   webview** (which already has network + the Supabase URL) fetches
   `<supabase>/auth/v1/.well-known/jwks.json` and provisions the daemon over
   localhost: `POST /v2/auth/trust { jwks, ownerSub }` — authenticated by the
   LAN token during the transition. Re-provisioned on every app boot + login
   (and that refreshes rotated keys; no daemon-side rotation logic).
3. **Owner pinning.** `/v2/auth/trust` records the signed-in user's `sub`; a
   JWT is accepted ONLY if its `sub` equals the pinned owner. In-memory only —
   the daemon shares the app's process lifetime, and the webview re-pins after
   every session restore. No persistence, no first-come-TOFU race.
4. **Middleware order:** bearer == LAN token → ok (transition path, and how
   `/v2/auth/trust` itself is called). Else try JWT verify + owner check.
   `?token=` query fallback stays for `<audio>` (LAN token only).
5. **Extension:** signs in with Supabase (email/password form in the options
   page, `@supabase/supabase-js`, session in extension storage, auto-refresh in
   the background worker). Sends `Authorization: Bearer <access_token>`; the
   offscreen recorder reads the CURRENT token per chunk (JWTs expire ~1h — a
   long capture must not die mid-episode). The daemon-URL/token settings fields
   collapse to just "sign in".
6. **End state (post-transition):** the LAN token remains only as the
   shell↔daemon provisioning secret (never shown in any UI); all user-facing
   clients use the account. Optionally later: drop it entirely by having the
   shell construct the daemon's trust state in-process.

## Order of work

- [ ] Daemon: `auth_jwt` module (JWKS parse → per-key DecodingKey; verify →
      sub), `POST /v2/auth/trust`, middleware accepts LAN-token OR owner JWT.
      Tests: generated ES256 keypair → JWKS → signed JWT accepted; wrong sub /
      no owner / bad sig rejected. Doc page `docs/daemon-api/post-auth-trust.md`.
- [ ] Desktop webview: after `<AuthGate>` yields a session, fetch JWKS (Tauri
      fetch) and `POST /v2/auth/trust` with `{ jwks, ownerSub: session.user.id }`;
      re-run on auth-state change. Then switch `daemonApi` to the Supabase JWT.
- [ ] Extension: Supabase login in options; replace `saviDaemonToken` usage
      with the session's access token; keep port discovery probing
      `/v2/health` (which must accept the JWT too).
- [ ] Docs: daemon-api README auth section; CLAUDE.md daemon bullet.

## Rejected alternatives

- **Extension-ID / Origin allowlist:** headers are forgeable by any local
  process; an HTTP server cannot verify the sending process. Not auth.
- **Native messaging:** real browser-verified identity, but a different
  architecture (stdio, no HTTP streaming, per-browser manifests).
- **Non-standard loopback IP (e.g. 127.107.116.115):** macOS only configures
  127.0.0.1 on lo0; other 127/8 addresses need a root ifconfig alias. Dead end
  (see the port-candidate walk instead).
