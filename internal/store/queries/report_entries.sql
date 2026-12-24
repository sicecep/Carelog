-- name: CreateReportEntry :one
INSERT INTO report_entries (report_id, category, subcategory, value_text, value_number, value_json, photo_urls, occurred_at, is_summary)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
RETURNING *;

-- name: GetReportEntry :one
SELECT
    e.id,
    e.report_id,
    e.category,
    e.subcategory,
    e.value_text,
    e.value_number,
    e.value_json,
    e.photo_urls,
    e.occurred_at,
    e.created_at,
    e.is_summary
FROM report_entries e
JOIN daily_reports r ON r.id = e.report_id
WHERE e.id = $1 AND r.workspace_id = $2;

-- name: ListReportEntries :many
SELECT * FROM report_entries
WHERE report_id = $1
ORDER BY occurred_at;

-- name: UpdateReportEntry :one
UPDATE report_entries
SET category = $2, subcategory = $3, value_text = $4, value_number = $5, value_json = $6, occurred_at = $7
WHERE report_entries.id = $1 AND EXISTS (
    SELECT 1 FROM daily_reports r WHERE r.id = report_entries.report_id AND r.workspace_id = $8
)
RETURNING *;

-- name: DeleteReportEntry :exec
DELETE FROM report_entries
WHERE report_entries.id = $1 AND EXISTS (
    SELECT 1 FROM daily_reports r WHERE r.id = report_entries.report_id AND r.workspace_id = $2
);

-- name: ListReportEntriesByRecipientAndDate :many
-- RPT-001: Gets ALL entries from ALL contributors' reports for a recipient on a specific date.
-- Joins through daily_reports to get contributor attribution (contributor_id, contributor_role, contributor name).
SELECT
    e.id,
    e.report_id,
    e.category,
    e.subcategory,
    e.value_text,
    e.value_number,
    e.value_json,
    e.photo_urls,
    e.occurred_at,
    e.created_at,
    e.is_summary,
    r.id AS report_id,
    r.contributor_id,
    r.contributor_role,
    -- COALESCE so an AUTH-005 phone-only caregiver (NULL full_name) still
    -- renders in RPT-002's contributor chips instead of appearing as an
    -- empty "" contributor. Mirrors the CGR-049 fix.
    COALESCE(u.full_name, u.username, u.email, u.phone) AS contributor_name
FROM report_entries e
JOIN daily_reports r ON r.id = e.report_id
JOIN users u ON u.id = r.contributor_id
WHERE r.workspace_id = $1 AND r.recipient_id = $2 AND r.report_date = $3::date
ORDER BY e.occurred_at;
-- name: GetReportEntryForEdit :one
-- Who logged an entry and on which day, for the author-only edit/delete
-- (recipient page entry sheet). Scoped to workspace and recipient so a probe
-- across tenants or recipients reads as not found.
SELECT
    e.id,
    e.category,
    e.value_number,
    e.is_summary,
    r.contributor_id,
    r.report_date,
    -- A dose record's entry can be undone (deleted), never edited.
    EXISTS (SELECT 1 FROM medication_doses d WHERE d.entry_id = e.id) AS is_dose
FROM report_entries e
JOIN daily_reports r ON r.id = e.report_id
WHERE e.id = $1 AND r.workspace_id = $2 AND r.recipient_id = $3;

-- name: ListReportEntriesForRecipientRange :many
-- Linimasa PDF export: every entry for a recipient over report days
-- from_day..to_day. contributor_name is the name or username only, never
-- email or phone: the file leaves the app.
SELECT
    e.id,
    e.category,
    e.subcategory,
    e.value_text,
    e.value_number,
    e.value_json,
    e.photo_urls,
    e.occurred_at,
    e.is_summary,
    r.report_date,
    r.contributor_id,
    r.contributor_role,
    COALESCE(u.full_name, u.username) AS contributor_name
FROM report_entries e
JOIN daily_reports r ON r.id = e.report_id
JOIN users u ON u.id = r.contributor_id
WHERE r.workspace_id = sqlc.arg(workspace_id) AND r.recipient_id = sqlc.arg(recipient_id)
  AND r.report_date BETWEEN sqlc.arg(from_day)::date AND sqlc.arg(to_day)::date
ORDER BY r.report_date, e.occurred_at;
