-- One row per paid AI call, written before the call, so that failed calls count toward the daily limit.
CREATE TABLE ai_review_calls (
    call_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    revision_id text NOT NULL REFERENCES strategy_revisions,
    unusable_reply boolean NOT NULL DEFAULT false,
    called_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_review_calls_by_time ON ai_review_calls (called_at);
