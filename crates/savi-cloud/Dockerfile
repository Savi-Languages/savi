# savi-cloud — all-Rust source-of-truth API for Google Cloud Run.
# Build context is the repo root (the Cargo workspace).

FROM rust:1-bookworm AS build
WORKDIR /app
COPY . .
# Only savi-cloud (+ savi-core); the Tauri desktop crate is never built here.
RUN cargo build --release -p savi-cloud --features postgres

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/target/release/savi-cloud /usr/local/bin/savi-cloud
ENV PORT=8080
EXPOSE 8080
# Reads DATABASE_URL, SUPABASE_JWT_SECRET, SUPABASE_JWT_AUD from the env.
CMD ["savi-cloud"]
