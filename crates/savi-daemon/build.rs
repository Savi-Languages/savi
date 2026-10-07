// Build stamp for /v2/info (daemon): git SHA + build time, baked in at compile
// time.
//
// The SHA prefers the SAVI_GIT_SHA env var — Docker/Cloud Build contexts have
// no .git directory (gcloud builds submit strips it), so CI and cloudbuild pass
// the SHA in as a build arg. Local `cargo` builds fall back to asking git.
//
// The stamp has to be TRUSTWORTHY: CLAUDE.md sends you to /v2/info to answer
// "is the thing I'm running current?", and a stale answer there costs real
// diagnosis time (it did, twice, during SV-30 field reports). Emitting ANY
// `rerun-if-*` directive turns OFF cargo's default "re-run when a package file
// changed" — so the previous version, which emitted only
// `rerun-if-env-changed`, re-ran essentially never in local dev and happily
// reported a SHA from days earlier. Hence `watch_git` + `watch_sources` below:
// together they cover every way local code can move (new commit, branch
// switch, uncommitted edit).
//
// Keep in lockstep with crates/savi-cloud/build.rs — both serve the same
// `GET /v2/info` contract on their own surface.

use std::path::Path;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-env-changed=SAVI_GIT_SHA");
    watch_git();
    watch_sources();

    let sha = std::env::var("SAVI_GIT_SHA")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(local_sha);
    println!("cargo:rustc-env=SAVI_GIT_SHA={sha}");

    println!("cargo:rustc-env=SAVI_BUILT_AT={}", built_at());
}

/// The build time as RFC 3339 UTC.
///
/// Computed rather than shelled out to `date`: Windows has no such program
/// (its `date` is a cmd builtin that SETS the clock), so the shell-out
/// silently produced `builtAt: "unknown"` on every Windows build — on the one
/// endpoint whose entire job is answering "is the thing I'm running current?".
/// The arithmetic is the civil-from-days algorithm; no crate needed for it,
/// and a build script's dependencies are compile time paid by everyone.
fn built_at() -> String {
    let Ok(now) =
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
    else {
        return "unknown".into(); // a clock set before 1970
    };
    let secs = now.as_secs() as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    let (hour, min, sec) = (rem / 3_600, (rem % 3_600) / 60, rem % 60);

    // Howard Hinnant's civil_from_days: shift the epoch to 0000-03-01 so leap
    // days land at the end of the cycle and the month arithmetic stays exact.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{min:02}:{sec:02}Z")
}

/// HEAD's short SHA, suffixed `-dirty` when the working tree carries
/// uncommitted changes — the difference between "the commit you pushed" and
/// "the code actually in this binary".
fn local_sha() -> String {
    let Some(sha) = git(&["rev-parse", "--short=12", "HEAD"]) else {
        return "unknown".into();
    };
    // `--porcelain` prints one line per change; empty output = clean tree.
    // Untracked files are ignored: a scratch file next to the sources doesn't
    // change what got compiled.
    match git(&["status", "--porcelain", "--untracked-files=no"]) {
        Some(changes) if !changes.is_empty() => format!("{sha}-dirty"),
        _ => sha,
    }
}

/// Re-run when the commit moves: HEAD itself (branch switches, detached
/// checkouts) and the ref HEAD names (new commits on this branch).
///
/// Paths come from `git rev-parse --git-path`, never hand-built from `.git/`:
/// in a WORKTREE — how all feature work in this repo happens — `.git` is a
/// file, HEAD lives in the worktree's own gitdir, and the branch ref lives in
/// the shared common dir. Hardcoding `.git/HEAD` would watch a nonexistent
/// path and silently reinstate the staleness this fixes.
fn watch_git() {
    let Some(head_path) = git(&["rev-parse", "--git-path", "HEAD"]) else {
        return; // no git (Docker build context) — SAVI_GIT_SHA covers it
    };
    watch(&head_path);

    // Detached HEAD has no symbolic ref; there the HEAD file alone suffices.
    let Some(ref_name) = git(&["symbolic-ref", "--quiet", "HEAD"]) else {
        return;
    };
    let Some(ref_path) = git(&["rev-parse", "--git-path", &ref_name]) else {
        return;
    };
    if Path::new(&ref_path).exists() {
        watch(&ref_path);
    } else if let Some(packed) =
        git(&["rev-parse", "--git-path", "packed-refs"])
    {
        // A freshly-gc'd repo keeps the ref in packed-refs instead of a file.
        watch(&packed);
    }
}

/// Re-run when the code moves without a commit, so `builtAt` and the `-dirty`
/// marker mean what they say. Cargo scans a watched directory recursively.
/// savi-core is watched too: most edits that change this binary's behaviour
/// land there, and a build script's rerun set doesn't otherwise extend across
/// crates.
fn watch_sources() {
    watch("src");
    watch("../savi-core/src");
}

fn watch(path: &str) {
    println!("cargo:rerun-if-changed={path}");
}

/// Run a git command, returning trimmed stdout on success. `None` on any
/// failure — missing git, not a repo, non-zero exit — so a build never breaks
/// over the stamp.
fn git(args: &[&str]) -> Option<String> {
    let out = Command::new("git").args(args).output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}
