-- +goose Up
-- Health records step 4: growth and vitals charts, health summary (PRD §6.12 HRC-005, HRC-006; RFC §21.3).

-- An owner-added weight or height with its date. Never cut by the plan's
-- history limit (PRD §6.12 plans table).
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

-- The health summary for the doctor is a Starter and Pro feature.
ALTER TABLE plan_configs ADD COLUMN health_summary BOOLEAN NOT NULL DEFAULT false;
UPDATE plan_configs SET health_summary = true WHERE plan IN ('starter', 'pro');

-- +goose Down
ALTER TABLE plan_configs DROP COLUMN IF EXISTS health_summary;
DROP TABLE IF EXISTS body_measurements;
