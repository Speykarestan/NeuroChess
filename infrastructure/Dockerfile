FROM rust:1.93.1-slim-bookworm AS builder
WORKDIR /build
ENV CARGO_BUILD_JOBS=3 CARGO_NET_RETRY=5 CARGO_HTTP_TIMEOUT=180
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY migrations migrations
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/build/target \
    cargo build --workspace --locked --release && cp target/release/api target/release/dataset-processor /tmp/

FROM python:3.11-slim-bookworm AS assets
ARG TARGETARCH
RUN --mount=type=cache,target=/root/.cache/pip pip install --no-deps onnxruntime==1.23.2 && \
    cp /usr/local/lib/python3.11/site-packages/onnxruntime/capi/libonnxruntime.so.1.23.2 /tmp/libonnxruntime.so
RUN python -c "import urllib.request; urllib.request.urlretrieve('https://mirror.math.princeton.edu/pub/debian/pool/main/s/stockfish/stockfish_15.1-4_${TARGETARCH}.deb','/tmp/sf.deb')" && \
    case "$TARGETARCH" in amd64) sha=ee9da8f9784d87432e6071b7707f22f89955ce44616b701ca4b11334757aa2ae ;; arm64) sha=cad193eecf0366709344dc7d32d5b5f686158d99ba76f6dafcc9fae8e7fb1f18 ;; *) exit 1 ;; esac && \
    echo "$sha  /tmp/sf.deb" | sha256sum -c - && dpkg-deb -x /tmp/sf.deb /tmp/engine

FROM assets AS native
# Retrieve security updates from signed Debian repositories before extracting the libraries.
RUN printf '%s\n' 'deb https://mirror.math.princeton.edu/pub/debian bookworm main' \
        'deb https://deb.debian.org/debian-security bookworm-security main' > /tmp/updates.list && \
    apt-get -o Dir::Etc::sourcelist=/tmp/updates.list -o Dir::Etc::sourceparts=- -o APT::Update::Error-Mode=any update && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Dir::Etc::sourcelist=/tmp/updates.list -o Dir::Etc::sourceparts=- \
        install -y --only-upgrade --no-install-recommends libc6 libgcc-s1 libstdc++6 dash coreutils
COPY infrastructure/runtime-files.sh /runtime-files.sh
RUN sh /runtime-files.sh

FROM scratch
ENV PATH=/usr/local/bin:/usr/bin:/bin
COPY --from=native /runtime/ /
COPY --from=assets /tmp/engine/usr /usr
COPY --from=assets /tmp/libonnxruntime.so /usr/local/lib/
COPY --from=assets /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=builder /tmp/api /tmp/dataset-processor /usr/local/bin/
COPY --chmod=755 infrastructure/entry.sh /entry.sh
COPY migrations /migrations
ENV ORT_DYLIB_PATH=/usr/local/lib/libonnxruntime.so MIGRATIONS_DIR=/migrations
USER 10001:10001
ENTRYPOINT ["/entry.sh"]
CMD ["api"]
