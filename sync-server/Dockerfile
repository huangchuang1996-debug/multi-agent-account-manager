# Base images pinned to exact versions (M2). TODO: pin by digest after
# verifying the digest against the official image registry.
FROM rust:1.89.0-slim-bookworm AS builder
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock* ./
RUN mkdir src && touch src/lib.rs && echo "fn main() {}" > src/main.rs && cargo build --release --locked && rm -rf src
COPY src ./src
RUN touch src/lib.rs src/main.rs && cargo build --release --locked

FROM debian:12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
    && useradd -r -u 10001 -m diehao \
    && mkdir -p /data && chown -R diehao:diehao /data
COPY --from=builder /app/target/release/diehao-sync-server /usr/local/bin/diehao-sync-server
USER diehao
WORKDIR /data
ENV BIND_ADDR=0.0.0.0:8787
ENV DATA_DIR=/data
# Default closed (R2-F11): direct `docker run` must not revive first-come registration;
# compose / explicit -e ALLOW_REGISTER=... opts in deliberately.
ENV ALLOW_REGISTER=false
EXPOSE 8787
VOLUME ["/data"]
CMD ["/usr/local/bin/diehao-sync-server"]
