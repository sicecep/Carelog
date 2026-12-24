-- +goose Up
-- Plan gating (2026-12-24): health records beyond allergies and emergency
-- contacts are a Starter and Pro feature, shifts are Pro only, and Pro is
-- capped at 10 profiles.
-- Existing data is never touched; workspaces over the cap keep their profiles.
ALTER TABLE plan_configs ADD COLUMN health_records BOOLEAN NOT NULL DEFAULT false;
UPDATE plan_configs SET health_records = true WHERE plan IN ('starter', 'pro');
UPDATE plan_configs SET max_recipients = 10 WHERE plan = 'pro';
ALTER TABLE plan_configs ADD COLUMN shifts BOOLEAN NOT NULL DEFAULT false;
UPDATE plan_configs SET shifts = true WHERE plan = 'pro';

-- +goose Down
ALTER TABLE plan_configs DROP COLUMN IF EXISTS shifts;
UPDATE plan_configs SET max_recipients = NULL WHERE plan = 'pro';
ALTER TABLE plan_configs DROP COLUMN IF EXISTS health_records;
