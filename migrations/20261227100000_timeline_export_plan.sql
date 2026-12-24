-- +goose Up
-- Linimasa PDF export (docs/superpowers/specs/2026-12-24-timeline-pdf-export-design.md):
-- a Starter and Pro feature.
ALTER TABLE plan_configs ADD COLUMN timeline_export BOOLEAN NOT NULL DEFAULT false;
UPDATE plan_configs SET timeline_export = true WHERE plan IN ('starter', 'pro');

-- +goose Down
ALTER TABLE plan_configs DROP COLUMN IF EXISTS timeline_export;
