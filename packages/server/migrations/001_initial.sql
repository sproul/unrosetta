CREATE TABLE installations (
    installation_id uuid PRIMARY KEY,
    token_sha256 text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE products (
    product_id text PRIMARY KEY,
    name text NOT NULL
);

CREATE TABLE product_aliases (
    alias text NOT NULL,
    product_id text NOT NULL REFERENCES products,
    PRIMARY KEY (alias, product_id)
);

CREATE TABLE strategy_revisions (
    revision_id text PRIMARY KEY CHECK (revision_id ~ '^[0-9a-f]{64}$'),
    strategy_id uuid NOT NULL,
    product_id text NOT NULL REFERENCES products,
    content jsonb NOT NULL,
    fingerprint text NOT NULL,
    contributor_installation_id uuid NOT NULL REFERENCES installations,
    evidence_attempt_id uuid NOT NULL,
    security_state text NOT NULL DEFAULT 'pending' CHECK (security_state IN ('approved', 'pending', 'quarantined', 'rejected', 'revoked')),
    state_reason text,
    maturity text NOT NULL DEFAULT 'beta' CHECK (maturity IN ('beta', 'ga')),
    review_passed boolean NOT NULL DEFAULT false,
    failed_review_runs integer NOT NULL DEFAULT 0,
    next_review_at timestamptz NOT NULL DEFAULT now(),
    signed_envelope jsonb,
    submitted_at timestamptz NOT NULL DEFAULT now(),
    CHECK (security_state <> 'approved' OR (review_passed AND signed_envelope IS NOT NULL))
);
CREATE INDEX strategy_revisions_by_strategy ON strategy_revisions (strategy_id);
CREATE INDEX strategy_revisions_by_state ON strategy_revisions (security_state, next_review_at);
CREATE INDEX strategy_revisions_by_fingerprint ON strategy_revisions (fingerprint);

CREATE TABLE review_records (
    review_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    revision_id text NOT NULL REFERENCES strategy_revisions,
    stage text NOT NULL,
    passed boolean NOT NULL,
    findings jsonb NOT NULL,
    reviewer text NOT NULL,
    reviewed_at timestamptz NOT NULL DEFAULT now()
);

-- Every report ever accepted. Statistics are derived from this table and can always be rebuilt from it.
CREATE TABLE attempt_events (
    event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    attempt_id uuid NOT NULL,
    installation_id uuid NOT NULL REFERENCES installations,
    event_kind text NOT NULL CHECK (event_kind IN ('completion', 'start')),
    payload jsonb NOT NULL,
    payload_sha256 text NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (attempt_id, event_kind, payload_sha256)
);
CREATE UNIQUE INDEX one_start_per_attempt ON attempt_events (attempt_id) WHERE event_kind = 'start';

CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'FAIL % is append-only', TG_TABLE_NAME;
END $$;
CREATE TRIGGER attempt_events_are_append_only BEFORE UPDATE OR DELETE ON attempt_events
    FOR EACH ROW EXECUTE FUNCTION refuse_change();

-- Derived: the latest known state of each attempt.
CREATE TABLE attempt_states (
    attempt_id uuid PRIMARY KEY,
    installation_id uuid NOT NULL,
    revision_id text,
    strategy_id uuid,
    start jsonb NOT NULL,
    completion jsonb,
    outcome text,
    failure_classification text
);
CREATE INDEX attempt_states_by_revision ON attempt_states (revision_id, installation_id);
CREATE INDEX attempt_states_by_strategy ON attempt_states (strategy_id, installation_id);

-- Derived: completed attempts per dimension.
CREATE TABLE attempt_counters (
    dimension text NOT NULL,
    key text NOT NULL,
    total integer NOT NULL DEFAULT 0,
    successes integer NOT NULL DEFAULT 0,
    failures integer NOT NULL DEFAULT 0,
    interrupted integer NOT NULL DEFAULT 0,
    rolled_back integer NOT NULL DEFAULT 0,
    independent_successes integer NOT NULL DEFAULT 0,
    PRIMARY KEY (dimension, key)
);

CREATE TABLE aggregation_checkpoint (
    only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
    last_event_id bigint NOT NULL DEFAULT 0,
    updated_at timestamptz
);
INSERT INTO aggregation_checkpoint DEFAULT VALUES;

CREATE TABLE discovery_reservations (
    product_id text NOT NULL,
    version text NOT NULL,
    installation_id uuid NOT NULL REFERENCES installations,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (product_id, version)
);

CREATE TABLE catalog_manifests (
    sequence integer PRIMARY KEY,
    content_sha256 text NOT NULL,
    envelope jsonb NOT NULL,
    issued_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE client_releases (
    version text PRIMARY KEY,
    file_name text NOT NULL UNIQUE,
    envelope jsonb NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
    audit_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor text NOT NULL,
    action text NOT NULL,
    subject text NOT NULL,
    detail text,
    logged_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER audit_log_is_append_only BEFORE UPDATE OR DELETE ON audit_log
    FOR EACH ROW EXECUTE FUNCTION refuse_change();
