# Native episode-analysis rollout — September 14, 2026

The user explicitly approved deploying the episode-analysis endpoint after
reviewing its scope: no new database migration or learning-history writes.

- Source: `d5a601c0f46baed3395b47f9169c1c0ed931542b`, immutable git archive.
- Build: `af49dbb1-2ed1-4b10-bbcb-616f80d2d288`, SUCCESS.
- Image: `asia-southeast1-docker.pkg.dev/savi-languages-prod/savi/savi-cloud@sha256:3afa3d1da468dbe34f41fe36b2073d76fc2509cd994abda8284e951c4a43f769`.
- Service: `savi-cloud`, project `savi-languages-prod`, region `asia-northeast2`.
- Revision: `savi-cloud-mobile-d5a601c0`, 100% production traffic.
- Preserved 1 GiB memory, one CPU, concurrency 8, existing environment/secrets.
- Previous Reading implementation and migrations are unchanged against e6dba3bf.

The revision initially received zero traffic. `/v2/info` matched the expected
SHA/version 0.62.0. An unauthenticated analysis request returned 401. Using the
normal Android app's authenticated session, Reading, dictionary and episode
analysis returned 200. Analysis of the real four-sentence Episode 193 excerpt
returned exactly the source surfaces and a synthesis report. These checks
repeated successfully on `https://savi.tianxiaocao.com` after moving traffic.
No Anki operation, AI generation or learning action was part of these probes.

Rollback, if needed, is traffic restoration to `savi-cloud-reading-e6dba3bf`.
Do not remove Reading data or undo migrations. The rollback revision retains
Reading support but does not expose the new episode-analysis endpoint.
No main merge, desktop restart or web frontend deployment occurred.
