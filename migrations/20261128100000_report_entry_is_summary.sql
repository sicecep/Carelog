-- Marks report entries written by the day-end summary (CGR-007).
--
-- A summary reuses the contributor's existing report for the day when they
-- already logged something, so daily_reports.report_type alone can't tell
-- summary entries apart. The caregiver Hari Ini needs that to show
-- "Ringkasan akhir hari · Sudah diisi {time}", and the timeline its
-- "Ringkasan" badge (DESIGN.md §8.4).
--
-- Backfill: entries in summary-typed reports are summary entries. Summaries
-- filed into an existing detailed report before this migration can't be
-- recovered and stay false.

-- +goose Up
ALTER TABLE report_entries
    ADD COLUMN is_summary BOOLEAN NOT NULL DEFAULT false;

UPDATE report_entries e
SET is_summary = true
FROM daily_reports r
WHERE r.id = e.report_id AND r.report_type = 'summary';

-- +goose Down
ALTER TABLE report_entries
    DROP COLUMN is_summary;
