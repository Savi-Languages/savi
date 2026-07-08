// Build stamp for /v2/info (daemon): git SHA + build time, baked in at compile time.
//
// The SHA prefers the SAVI_GIT_SHA env var — Docker/Cloud Build contexts have
// no .git directory (gcloud builds submit strips it), so CI and cloudbuild pass
// the SHA in as a build arg. Local `cargo` builds fall back to asking git.
// A dev binary can carry a slightly stale SHA (cargo only re-runs this when the
// env var changes, not on every commit) — fine for its diagnostic purpose.

use std::process::Command;

fn main() {
    println!("cargo:rerun-if-env-changed=SAVI_GIT_SHA");

    let sha = std::env::var("SAVI_GIT_SHA").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| {
        Command::new("git")
            .args(["rev-parse", "--short=12", "HEAD"])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_else(|| "unknown".into())
    });
    println!("cargo:rustc-env=SAVI_GIT_SHA={sha}");

    let built_at = Command::new("date")
        .args(["-u", "+%Y-%m-%dT%H:%M:%SZ"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_else(|| "unknown".into());
    println!("cargo:rustc-env=SAVI_BUILT_AT={built_at}");
}
