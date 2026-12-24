-- Schema for sqlc code generation (final state after all migrations)

-- workspaces
CREATE TABLE workspaces (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name         TEXT NOT NULL,
    plan         TEXT NOT NULL DEFAULT 'free',
    locale       TEXT NOT NULL DEFAULT 'id',
    timezone     TEXT NOT NULL DEFAULT 'Asia/Jakarta',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- workspace_members
CREATE TABLE workspace_members (
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id      UUID NOT NULL,
    role         TEXT NOT NULL,
    joined_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX idx_workspace_members_user_id ON workspace_members(user_id);

-- users
CREATE TABLE users (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Optional: caregivers may authenticate by phone instead (auth track).
    -- users_identity_present guarantees at least one of email/phone exists.
    email                TEXT,
    email_verified_at    TIMESTAMPTZ,
    -- E.164 (+628…), canonical so one person cannot become two accounts.
    phone                TEXT,
    phone_verified_at    TIMESTAMPTZ,
    full_name            TEXT,
    avatar_url           TEXT,
    google_id            TEXT UNIQUE,
    locale               TEXT NOT NULL DEFAULT 'id' CHECK (locale IN ('id', 'en')),
    is_active            BOOLEAN NOT NULL DEFAULT true,
    onboarding_completed BOOLEAN NOT NULL DEFAULT false,
    -- Signup approval gate. Defaults to 'approved' so invited caregivers and
    -- every pre-existing account stay unblocked; only self-registering owners
    -- are explicitly set to 'pending' at creation time.
    approval_status      TEXT NOT NULL DEFAULT 'approved'
        CHECK (approval_status IN ('pending', 'approved', 'rejected')),
    approved_at          TIMESTAMPTZ,
    approved_by          UUID REFERENCES users(id) ON DELETE SET NULL,
    rejection_reason     TEXT CHECK (char_length(rejection_reason) <= 500),
    is_super_admin       BOOLEAN NOT NULL DEFAULT false,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Caregiver login identifier alongside phone (login revamp D3). Lowercase,
    -- unique case-insensitively app-wide, must contain a letter.
    username             TEXT,
    -- An account with no identity could never be authenticated as, yet
    -- would still hold workspace memberships.
    CONSTRAINT users_identity_present
        CHECK (email IS NOT NULL OR phone IS NOT NULL OR username IS NOT NULL),
    CONSTRAINT users_phone_e164 CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{6,14}$'),
    CONSTRAINT users_username_format CHECK (
        username IS NULL OR (
            username ~ '^[a-z0-9][a-z0-9._]{1,28}[a-z0-9]$'
            AND username ~ '[a-z]'
        )
    )
);

CREATE UNIQUE INDEX idx_users_email_lower ON users (LOWER(email));
CREATE UNIQUE INDEX idx_users_phone ON users (phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX idx_users_username_lower ON users (LOWER(username))
    WHERE username IS NOT NULL;
CREATE INDEX idx_users_pending_approval ON users (created_at)
    WHERE approval_status = 'pending';
CREATE INDEX idx_users_super_admin ON users (id) WHERE is_super_admin;

-- care_recipients
CREATE TABLE care_recipients (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    full_name       TEXT NOT NULL,
    display_name    TEXT,
    date_of_birth   DATE,
    care_type       TEXT NOT NULL CHECK (care_type IN ('child', 'infant', 'elderly', 'patient')),
    gender          TEXT CHECK (gender IN ('male', 'female', 'other')),
    photo_url       TEXT,
    notes           TEXT,
    medical_notes   TEXT,
    is_active       BOOLEAN NOT NULL DEFAULT true,
    created_by      UUID REFERENCES users(id),
    enabled_modules JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    weight_kg       NUMERIC(5, 2) CHECK (weight_kg BETWEEN 0.5 AND 300),
    height_cm       NUMERIC(4, 1) CHECK (height_cm BETWEEN 20 AND 250)
);

CREATE INDEX idx_care_recipients_workspace_id ON care_recipients(workspace_id);
CREATE INDEX idx_care_recipients_workspace_active ON care_recipients(workspace_id) WHERE is_active;

-- daily_reports
CREATE TABLE daily_reports (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_id    UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    report_date     DATE NOT NULL,
    contributor_id  UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    contributor_role TEXT NOT NULL CHECK (contributor_role IN ('caregiver', 'owner')),
    report_type     TEXT NOT NULL DEFAULT 'detailed' CHECK (report_type IN ('quick', 'detailed', 'summary')),
    status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'acknowledged')),
    submitted_at    TIMESTAMPTZ,
    acknowledged_at TIMESTAMPTZ,
    acknowledged_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (recipient_id, report_date, contributor_id)
);

CREATE INDEX idx_daily_reports_workspace_date ON daily_reports(workspace_id, report_date);
CREATE INDEX idx_daily_reports_recipient_date ON daily_reports(recipient_id, report_date DESC);

-- report_entries
CREATE TABLE report_entries (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id     UUID NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
    category      TEXT NOT NULL,
    subcategory   TEXT,
    value_text    TEXT,
    value_number  NUMERIC,
    value_json    JSONB,
    -- CGR-008: photos attached to an entry (meal quality, visible symptom).
    -- URLs produced by the upload endpoint only — never arbitrary user input.
    photo_urls    TEXT[] NOT NULL DEFAULT '{}',
    occurred_at   TIMESTAMPTZ NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- CGR-007: written by the day-end summary (Hari Ini "Sudah diisi").
    is_summary    BOOLEAN NOT NULL DEFAULT false
);

CREATE INDEX idx_report_entries_report_occurred ON report_entries(report_id, occurred_at);
CREATE INDEX idx_report_entries_occurred_at ON report_entries(occurred_at);

-- incidents
CREATE TABLE incidents (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_id    UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    reporter_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type            TEXT NOT NULL CHECK (type IN ('fall', 'injury', 'medical', 'behavioral', 'environmental', 'other')),
    severity        TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'emergency')),
    -- 20..1000 characters; high/emergency may go down to 5 (20261203100000).
    description     TEXT NOT NULL CHECK (
        char_length(description) <= 1000
        AND (char_length(description) >= 20 OR (severity IN ('high', 'emergency') AND char_length(description) >= 5))
    ),
    action_taken    TEXT CHECK (char_length(action_taken) <= 500),
    occurred_at     TIMESTAMPTZ NOT NULL,
    acknowledged_by UUID REFERENCES users(id) ON DELETE SET NULL,
    acknowledged_at TIMESTAMPTZ,
    ack_comment     TEXT CHECK (char_length(ack_comment) <= 500),
    -- CGR-015: photos attached to the incident. Same shape/rules as
    -- report_entries.photo_urls (CGR-008); validated at the service layer.
    photo_urls      TEXT[] NOT NULL DEFAULT '{}',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_incidents_workspace_occurred ON incidents(workspace_id, occurred_at);
CREATE INDEX idx_incidents_recipient_occurred ON incidents(recipient_id, occurred_at);

-- plan_configs
CREATE TABLE plan_configs (
    plan            TEXT PRIMARY KEY,
    max_recipients  INT,
    max_caregivers  INT,
    history_days    INT,
    storage_mb      INT,
    max_backfill_days INT NOT NULL,
    health_summary  BOOLEAN NOT NULL DEFAULT false, -- DEFAULT false; Starter and Pro: true
    timeline_export BOOLEAN NOT NULL DEFAULT false  -- DEFAULT false; Starter and Pro: true
);

-- refresh_tokens
CREATE TABLE refresh_tokens (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    family_id    UUID NOT NULL,
    token_hash   BYTEA NOT NULL UNIQUE,
    expires_at   TIMESTAMPTZ NOT NULL,
    rotated_at   TIMESTAMPTZ,
    revoked_at   TIMESTAMPTZ,
    user_agent   TEXT,
    ip_address   INET,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_refresh_tokens_user_id ON refresh_tokens(user_id);
CREATE INDEX idx_refresh_tokens_expires_at ON refresh_tokens(expires_at);
CREATE INDEX idx_refresh_tokens_family ON refresh_tokens(family_id);

-- auth_magic_links
CREATE TABLE auth_magic_links (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash  BYTEA NOT NULL UNIQUE,
    expires_at  TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_auth_magic_links_user ON auth_magic_links(user_id);
CREATE INDEX idx_auth_magic_links_expires ON auth_magic_links(expires_at);

-- caregiver_assignments
CREATE TABLE caregiver_assignments (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_id UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    caregiver_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_active    BOOLEAN NOT NULL DEFAULT true,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (recipient_id, caregiver_id)
);

CREATE INDEX idx_caregiver_assignments_caregiver ON caregiver_assignments(caregiver_id) WHERE is_active;

-- shifts
CREATE TABLE shifts (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id   UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    caregiver_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    checked_in_at  TIMESTAMPTZ NOT NULL,
    checked_out_at TIMESTAMPTZ,
    handoff_note   TEXT CHECK (char_length(handoff_note) <= 500),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_shifts_caregiver_active ON shifts(caregiver_id) WHERE checked_out_at IS NULL;

-- parent_notes
CREATE TABLE parent_notes (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id   UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_id   UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    note_type      TEXT NOT NULL CHECK (note_type IN ('standing', 'daily')),
    content        TEXT NOT NULL,
    note_date      DATE,
    created_by     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_parent_notes_standing_unique ON parent_notes(recipient_id) WHERE note_type = 'standing';
CREATE UNIQUE INDEX idx_parent_notes_daily_unique ON parent_notes(recipient_id, note_date) WHERE note_type = 'daily';
CREATE INDEX idx_parent_notes_recipient ON parent_notes(recipient_id);

-- invitations
CREATE TABLE invitations (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_id  UUID REFERENCES care_recipients(id) ON DELETE CASCADE,
    token_hash    BYTEA NOT NULL UNIQUE,
    invitee_name  TEXT NOT NULL,
    -- Optional email hint. When present, the verify handler exempts a matching
    -- magic-link click from the approval gate so an invitee who lands on their
    -- magic link before their invite link can still complete the claim.
    invitee_email TEXT,
    role          TEXT NOT NULL DEFAULT 'caregiver' CHECK (role IN ('caregiver', 'viewer')),
    invited_by    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at    TIMESTAMPTZ NOT NULL,
    consumed_at   TIMESTAMPTZ,
    consumed_by   UUID REFERENCES users(id) ON DELETE SET NULL,
    revoked_at    TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Username the owner picked at invite time (login revamp §5.2).
    invitee_username TEXT CHECK (
        invitee_username IS NULL OR (
            invitee_username ~ '^[a-z0-9][a-z0-9._]{1,28}[a-z0-9]$'
            AND invitee_username ~ '[a-z]'
        )
    ),
    -- Phone the owner typed (E.164); wiped when claimed or revoked.
    invitee_phone TEXT
);

CREATE INDEX idx_invitations_workspace ON invitations(workspace_id);
CREATE INDEX idx_invitations_pending ON invitations(workspace_id)
    WHERE consumed_at IS NULL AND revoked_at IS NULL;
CREATE INDEX idx_invitations_invitee_email_pending ON invitations (LOWER(invitee_email))
    WHERE invitee_email IS NOT NULL
      AND consumed_at IS NULL
      AND revoked_at IS NULL;

-- invitation_recipients (20261206100000): recipients an invite assigns on claim
CREATE TABLE invitation_recipients (
    invitation_id UUID NOT NULL REFERENCES invitations(id) ON DELETE CASCADE,
    recipient_id  UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    PRIMARY KEY (invitation_id, recipient_id)
);

-- tasks (OWN-006 / TSK-001 / TSK-002)
CREATE TABLE tasks (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_id UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    assigned_to  UUID REFERENCES users(id) ON DELETE SET NULL,
    created_by   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title        TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
    description  TEXT CHECK (char_length(description) <= 500),
    due_date     DATE NOT NULL,
    due_time     TIME,
    status       TEXT NOT NULL DEFAULT 'todo'
        CHECK (status IN ('todo', 'in_progress', 'done')),
    completed_at TIMESTAMPTZ,
    completed_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_tasks_recipient_due ON tasks(recipient_id, due_date);
CREATE INDEX idx_tasks_assignee_open ON tasks(assigned_to, due_date)
    WHERE status <> 'done';

-- notifications (NOT-002; first producer is TSK-003 overdue task alerts)
CREATE TABLE notifications (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type         TEXT NOT NULL CHECK (char_length(type) BETWEEN 1 AND 50),
    subject_id   UUID,
    payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
    read_at      TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_notifications_user_created
    ON notifications(user_id, created_at DESC);
CREATE INDEX idx_notifications_unread
    ON notifications(user_id) WHERE read_at IS NULL;
CREATE UNIQUE INDEX idx_notifications_once_per_subject
    ON notifications(user_id, type, subject_id)
    WHERE subject_id IS NOT NULL;

-- ─── AUTH-005: caregiver phone + device-bound PIN ────────────────────────────

CREATE TABLE user_pins (
    user_id      UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    -- argon2id PHC string; parameters travel with the hash.
    pin_hash     TEXT NOT NULL,
    failed_count INT NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Consecutive locks; lock lasts 15 min * 2^lock_level, capped at 24 h.
    lock_level   INT NOT NULL DEFAULT 0 CHECK (lock_level >= 0)
);

-- The raw device secret lives only in the client cookie; we store SHA-256.
CREATE TABLE trusted_devices (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash   BYTEA NOT NULL UNIQUE,
    label        TEXT,
    last_seen_at TIMESTAMPTZ,
    revoked_at   TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_trusted_devices_user ON trusted_devices(user_id) WHERE revoked_at IS NULL;

-- Owner-approved PIN reset. Approval yields a single-use re-enrolment token
-- bound to the requesting device, never a session.
CREATE TABLE pin_reset_requests (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    device_hash   BYTEA NOT NULL,
    device_label  TEXT,
    requested_ip  INET,
    status        TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'denied', 'used', 'expired')),
    reset_hash    BYTEA,
    approved_by   UUID REFERENCES users(id) ON DELETE SET NULL,
    approved_at   TIMESTAMPTZ,
    expires_at    TIMESTAMPTZ NOT NULL,
    consumed_at   TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_pin_reset_pending ON pin_reset_requests(workspace_id, created_at)
    WHERE status = 'pending';

CREATE UNIQUE INDEX idx_pin_reset_one_pending ON pin_reset_requests(user_id)
    WHERE status = 'pending';

-- caregiver_reminder_prefs (NOT-001)
-- Absent row = defaults (enabled, not snoozed), so reminders are opt-OUT.
CREATE TABLE caregiver_reminder_prefs (
    workspace_id    UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    disabled        BOOLEAN NOT NULL DEFAULT FALSE,
    snoozed_until   DATE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id)
);

-- ─── Login revamp: owner email/phone + password ─────────────────────────────

CREATE TABLE user_passwords (
    user_id       UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    -- argon2id PHC string, same format as user_pins.pin_hash.
    password_hash TEXT NOT NULL,
    -- Set by an admin-assisted reset; owner must pick a new password first.
    must_change   BOOLEAN NOT NULL DEFAULT false,
    failed_count  INT NOT NULL DEFAULT 0,
    lock_level    INT NOT NULL DEFAULT 0 CHECK (lock_level >= 0),
    locked_until  TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ─── Health records step 1 (PRD §6.12, RFC §21.3) ─────────────────────────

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

-- Health records step 2: medication schedule (PRD §6.12 HRC-002, RFC §21.3).

-- A plan is one medicine's schedule. Changing it closes the plan and starts a
-- replacement (replaces_id), so past doses keep what was scheduled then.
-- A dose belongs to the plan when effective_from <= due_at < effective_until
-- and its local day is on or before ends_on.
CREATE TABLE medication_plans (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id      UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_id      UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    name              TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
    dose_text         TEXT NOT NULL CHECK (char_length(dose_text) BETWEEN 1 AND 60),
    meal_instruction  TEXT CHECK (meal_instruction IN ('before_meal', 'with_meal', 'after_meal')),
    note              TEXT CHECK (char_length(note) <= 300),
    times             TIME[] NOT NULL CHECK (cardinality(times) BETWEEN 1 AND 6),
    weekdays          SMALLINT[] NOT NULL DEFAULT '{1,2,3,4,5,6,7}' -- ISO, Monday = 1
        CHECK (cardinality(weekdays) BETWEEN 1 AND 7 AND weekdays <@ '{1,2,3,4,5,6,7}'),
    effective_from    TIMESTAMPTZ NOT NULL,
    -- Set when the plan is stopped, replaced or paused by archiving.
    effective_until   TIMESTAMPTZ,
    -- The owner's last day (inclusive, workspace-local). Kept apart from
    -- effective_until so archiving and restoring keep it.
    ends_on           DATE,
    replaces_id       UUID REFERENCES medication_plans(id) ON DELETE SET NULL,
    -- Set when archiving the recipient closed the plan, so restoring can
    -- continue it from that moment.
    paused_by_archive BOOLEAN NOT NULL DEFAULT false,
    created_by        UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (effective_until IS NULL OR effective_until >= effective_from)
);
CREATE INDEX idx_medication_plans_recipient ON medication_plans(recipient_id, effective_from);
CREATE INDEX idx_medication_plans_replaces ON medication_plans(replaces_id) WHERE replaces_id IS NOT NULL;

-- One row per dose that was recorded or found unrecorded by the sweep. Doses
-- still to come are computed from the plans, never stored ahead of time.
CREATE TABLE medication_doses (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_id UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    plan_id      UUID NOT NULL REFERENCES medication_plans(id) ON DELETE CASCADE,
    due_at       TIMESTAMPTZ NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('given', 'refused', 'skipped', 'unrecorded')),
    -- The timeline entry written with the record. Undo deletes the entry, and
    -- the dose goes with it.
    entry_id     UUID UNIQUE REFERENCES report_entries(id) ON DELETE CASCADE,
    recorded_by  UUID REFERENCES users(id) ON DELETE SET NULL,
    recorded_at  TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (plan_id, due_at),   -- one record per dose, whoever taps first
    CHECK ((status = 'unrecorded') = (entry_id IS NULL))
);
CREATE INDEX idx_medication_doses_recipient ON medication_doses(recipient_id, due_at);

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

-- Health records step 4 (RFC §21.3)
CREATE TABLE body_measurements (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    recipient_id UUID NOT NULL REFERENCES care_recipients(id) ON DELETE CASCADE,
    measured_on  DATE NOT NULL,
    weight_kg    NUMERIC(5, 2) CHECK (weight_kg BETWEEN 0.5 AND 300),
    height_cm    NUMERIC(4, 1) CHECK (height_cm BETWEEN 20 AND 250),
    created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (num_nonnulls(weight_kg, height_cm) >= 1)
);
CREATE INDEX idx_body_measurements_recipient ON body_measurements(recipient_id, measured_on);
