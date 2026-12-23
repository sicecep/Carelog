-- +goose Up
-- Health records step 3: doctor visits and private photos (PRD §6.12 HRC-003 (6), HRC-004; RFC §21.3, §21.6).

-- A doctor visit. Dates stay plain for sorting and the check-up reminder;
-- reason, doctor or clinic, result and advice are encrypted (RFC §21.4).
CREATE TABLE health_visits (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_id  UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    visited_on    DATE NOT NULL,
    next_visit_on DATE,
    details_enc   BYTEA NOT NULL,  -- reason, doctor or clinic, result, advice
    created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (next_visit_on IS NULL OR next_visit_on > visited_on)
);
CREATE INDEX idx_health_visits_recipient ON health_visits(recipient_id, visited_on DESC);
CREATE INDEX idx_health_visits_next ON health_visits(next_visit_on) WHERE next_visit_on IS NOT NULL;

-- A private photo on a visit or a vaccine record. Stores the ImageKit path,
-- never a URL; reads sign a URL that expires (RFC §21.6).
CREATE TABLE health_files (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id     UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_id     UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    visit_id         UUID REFERENCES health_visits(id) ON DELETE CASCADE,
    vaccination_id   UUID REFERENCES vaccinations(id) ON DELETE CASCADE,
    file_path        TEXT NOT NULL,   -- a path, never a URL
    provider_file_id TEXT NOT NULL,   -- needed to delete the file at ImageKit
    uploaded_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (num_nonnulls(visit_id, vaccination_id) = 1)
);
CREATE INDEX idx_health_files_visit ON health_files(visit_id);
CREATE INDEX idx_health_files_vaccination ON health_files(vaccination_id);

-- ImageKit files and folders still to delete. Written in the transaction that
-- removes the record, drained by a sweep with backoff. No foreign keys, so a
-- row outlives the workspace it came from.
CREATE TABLE health_file_deletions (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id     UUID NOT NULL,
    provider_file_id TEXT,
    folder_path      TEXT,
    attempts         INT NOT NULL DEFAULT 0,
    next_attempt_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (num_nonnulls(provider_file_id, folder_path) = 1)
);
CREATE INDEX idx_health_file_deletions_due ON health_file_deletions(next_attempt_at);

-- +goose Down
DROP TABLE IF EXISTS health_file_deletions;
DROP TABLE IF EXISTS health_files;
DROP TABLE IF EXISTS health_visits;
