-- +goose Up
-- Health records step 1 (PRD §6.12 HRC-000/001/003, RFC §21.3).

-- Consent per recipient and consent text version, given before the first
-- health data is saved.
CREATE TABLE health_consents (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_id UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    user_id      UUID REFERENCES users(id) ON DELETE SET NULL,
    version      TEXT NOT NULL,
    accepted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (recipient_id, version)
);

-- One card per recipient. details_enc is AES-256-GCM encrypted JSON
-- (internal/healthcrypto); it is never filtered on in SQL.
CREATE TABLE health_cards (
    recipient_id UUID PRIMARY KEY REFERENCES care_recipients(id) ON DELETE CASCADE,
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    details_enc  BYTEA NOT NULL,
    updated_by   UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Doubles as the version for "someone else saved first" (409).
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Vaccine history: notes only, no schedule. For 'month' and 'year' the date
-- is the first day of that period and the UI shows only the known part.
CREATE TABLE vaccinations (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_id    UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    vaccine_name    TEXT NOT NULL CHECK (char_length(vaccine_name) BETWEEN 1 AND 100),
    given_on        DATE NOT NULL,
    given_precision TEXT NOT NULL DEFAULT 'day'
        CHECK (given_precision IN ('day', 'month', 'year')),
    dose_label      TEXT CHECK (char_length(dose_label) <= 50),
    place           TEXT CHECK (char_length(place) <= 100),
    note            TEXT CHECK (char_length(note) <= 500),
    created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_vaccinations_recipient ON vaccinations(recipient_id, given_on DESC);

-- +goose Down
DROP TABLE IF EXISTS vaccinations;
DROP TABLE IF EXISTS health_cards;
DROP TABLE IF EXISTS health_consents;
