-- Optional GitHub sign-in. Only the public id and user name are kept, never a GitHub token.
CREATE TABLE contributors (
    github_user_id bigint PRIMARY KEY,
    login text NOT NULL,
    person_id uuid NOT NULL,
    signed_in_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE installations ADD COLUMN github_user_id bigint REFERENCES contributors;
-- A random number that says only which installations belong together. It survives signing out, so
-- that somebody's own second Mac never counts as independent proof. Never published.
ALTER TABLE installations ADD COLUMN person_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE INDEX installations_by_person ON installations (person_id);
CREATE INDEX strategy_revisions_by_contributor ON strategy_revisions (contributor_installation_id);
CREATE INDEX installations_by_contributor ON installations (github_user_id) WHERE github_user_id IS NOT NULL;

-- One sign-in at a time per installation. The device code is a secret between this server and GitHub.
CREATE TABLE sign_in_requests (
    installation_id uuid PRIMARY KEY REFERENCES installations,
    device_code text NOT NULL,
    interval_seconds integer NOT NULL,
    expires_at timestamptz NOT NULL
);
