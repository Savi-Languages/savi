# savi-cloud — all-Rust source-of-truth API for Google Cloud Run.
# Build context is the repo root (the Cargo workspace).

FROM rust:1-bookworm AS build
WORKDIR /app
# aws-lc-rs (pulled transitively via rustls) builds its C library with cmake,
# which the slim rust image doesn't ship. Without this the release build fails.
RUN apt-get update \
    && apt-get install -y --no-install-recommends cmake \
    && rm -rf /var/lib/apt/lists/*
COPY . .
# Build stamp: the build context has no .git (gcloud strips it), so the SHA
# arrives as a build arg (cloudbuild.yaml passes _GIT_SHA) → /v2/info.
ARG GIT_SHA=""
ENV SAVI_GIT_SHA=$GIT_SHA
# Only savi-cloud (+ savi-core); the Tauri desktop crate is never built here.
# `--bin savi-cloud` explicitly: the crate also ships the offline `train-weights`
# tool (SV-23), which has no business being compiled into the deploy image.
# `default-run` would pick the right one anyway, but naming it keeps the image
# build from paying for a binary it will never copy.
RUN cargo build --release -p savi-cloud --features postgres --bin savi-cloud

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/target/release/savi-cloud /usr/local/bin/savi-cloud
ENV PORT=8080
EXPOSE 8080
# Reads DATABASE_URL, SUPABASE_JWT_SECRET, SUPABASE_JWT_AUD from the env.
CMD ["savi-cloud"]
