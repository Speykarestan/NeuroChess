CREATE TABLE snapshots (
 kind text NOT NULL CHECK (kind IN ('engine','behavior','rating')),
 name text NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
 version integer NOT NULL CHECK(version > 0),
 body jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(kind,name,version)
);
INSERT INTO snapshots VALUES ('engine','default',1,
 '{"workers":2,"threads":1,"hash_mb":32,"budget_ms":450,"adaptive":true,"model":"rapid","cache_entries":2048,"ttl_seconds":300}');
CREATE TABLE games (
 id uuid PRIMARY KEY, owner text NOT NULL, version integer NOT NULL DEFAULT 1,
 body jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recent_games ON games(owner,updated_at DESC);
CREATE TABLE jobs (
 id uuid PRIMARY KEY, month text NOT NULL CHECK(month ~ '^[0-9]{4}-[0-9]{2}$'),
 config jsonb NOT NULL, sha256 text CHECK(length(sha256)=64),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','downloading','processing','paused','cancelled','failed','complete')),
 bytes bigint NOT NULL DEFAULT 0, total bigint, checkpoint bigint NOT NULL DEFAULT 0,
 games bigint NOT NULL DEFAULT 0, moves bigint NOT NULL DEFAULT 0,
 error text, summary jsonb, updated_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_queue ON jobs(state,created_at);
CREATE TABLE ingested (
 job uuid NOT NULL REFERENCES jobs(id), digest text NOT NULL,
 PRIMARY KEY(job,digest)
);
CREATE TABLE reports (
 id uuid PRIMARY KEY, kind text NOT NULL CHECK(kind IN ('analysis','calibration','benchmark','model')),
 owner text NOT NULL, body jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_recent ON reports(kind,owner,created_at DESC);
CREATE TABLE audit (
 request_id uuid PRIMARY KEY, actor text NOT NULL, action text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now()
);
