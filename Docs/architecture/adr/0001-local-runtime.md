# 0001 · One local stack and two Rust processes

Accepted for independent standard chess training.

The online request must never wait for analytical scans. Archive decompression and evaluation use a separate executable with its own process pool. Both executables share a workspace, release image and domain definitions. CLI model preparation is the only service using Python. One Compose project supplies an internal network for stores and loopback entry points. Database migration and model export exit on success.

The local access model has one principal per role. Training games and reports belong to a role. Persistent storage is shared by people who intentionally share a role key. This design assumes a trusted local machine. Multi-tenant hosting requires per-person identities, TLS, per-owner records and a separate review.

The initial training board plays White. Board rotation changes the display. The absence of third-party board access is a product boundary. There is no overlay, live position crawler or browser extension in this scope.

[ADR 0002](0002-bot-practice-extension.md) revises this last boundary for read-only computer practice.
