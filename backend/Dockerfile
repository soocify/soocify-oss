# Multi-stage minimal Rust production image for Soocify OSS backend workspace
FROM rust:1.101-bookworm AS builder

WORKDIR /app

# Copy workspace manifests first for dependency caching
COPY Cargo.toml Cargo.lock ./
COPY .cargo ./.cargo
COPY crates/core/Cargo.toml ./crates/core/Cargo.toml
COPY crates/server/Cargo.toml ./crates/server/Cargo.toml
COPY crates/cli/Cargo.toml ./crates/cli/Cargo.toml
RUN mkdir -p crates/core/src crates/server/src crates/cli/src \
  && echo "" > crates/core/src/lib.rs \
  && echo "fn main() {}" > crates/server/src/main.rs \
  && echo "fn main() {}" > crates/cli/src/main.rs \
  && cargo build --release --workspace || true

# Copy full workspace sources and build server + CLI binaries
COPY migrations ./migrations
COPY crates ./crates
RUN touch crates/core/src/lib.rs crates/server/src/main.rs crates/cli/src/main.rs \
  && cargo build --release --bin soocify-server --bin soocify-cli

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates libssl3 curl ffmpeg \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --system --uid 10001 --create-home soocify \
  && mkdir -p /app/uploads \
  && chown -R soocify:soocify /app

WORKDIR /app
COPY --from=builder /app/target/release/soocify-server /usr/local/bin/soocify-server
COPY --from=builder /app/target/release/soocify-cli /usr/local/bin/soocify-cli

USER soocify

EXPOSE 3001
ENV PORT=3001
ENV NODE_ENV=production

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3001/api/v1/system/health || exit 1

CMD ["soocify-server"]
