-- +goose Up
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

-- +goose Down
DROP TABLE IF EXISTS medication_doses;
DROP TABLE IF EXISTS medication_plans;
