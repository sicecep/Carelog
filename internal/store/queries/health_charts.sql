-- Health records step 4: body measurements, chart points and the summary
-- (PRD §6.12 HRC-005, HRC-006; RFC §21.8).

-- name: CreateBodyMeasurement :one
INSERT INTO body_measurements (workspace_id, recipient_id, measured_on, weight_kg, height_cm, created_by)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING *;

-- name: GetBodyMeasurement :one
SELECT * FROM body_measurements
WHERE id = $1 AND recipient_id = $2 AND workspace_id = $3;

-- name: DeleteBodyMeasurement :exec
DELETE FROM body_measurements
WHERE id = $1 AND recipient_id = $2 AND workspace_id = $3;

-- name: CountBodyMeasurements :one
SELECT count(*)::int FROM body_measurements
WHERE recipient_id = $1 AND workspace_id = $2;

-- name: LatestWeightMeasurement :one
SELECT id, measured_on, weight_kg FROM body_measurements
WHERE recipient_id = $1 AND workspace_id = $2 AND weight_kg IS NOT NULL
ORDER BY measured_on DESC, created_at DESC
LIMIT 1;

-- name: LatestHeightMeasurement :one
SELECT id, measured_on, height_cm FROM body_measurements
WHERE recipient_id = $1 AND workspace_id = $2 AND height_cm IS NOT NULL
ORDER BY measured_on DESC, created_at DESC
LIMIT 1;

-- name: ListMeasurementPoints :many
-- Owner-added weight and height. Never cut by the plan's history limit; the
-- dates bound a summary period only.
SELECT m.id, m.measured_on, m.weight_kg, m.height_cm, m.created_by,
       COALESCE(u.full_name, '')::text AS created_by_name
FROM body_measurements m
LEFT JOIN users u ON u.id = m.created_by
WHERE m.recipient_id = sqlc.arg(recipient_id)
  AND m.workspace_id = sqlc.arg(workspace_id)
  AND (sqlc.narg(from_date)::date IS NULL OR m.measured_on >= sqlc.narg(from_date)::date)
  AND (sqlc.narg(to_date)::date IS NULL OR m.measured_on <= sqlc.narg(to_date)::date)
ORDER BY m.measured_on, m.created_at;

-- name: ListVitalEntryPoints :many
-- Vitals logged as entries, with who logged them (the report's contributor).
SELECT e.id, e.occurred_at, e.value_json, r.contributor_id,
       COALESCE(u.full_name, '')::text AS contributor_name
FROM report_entries e
JOIN daily_reports r ON r.id = e.report_id
LEFT JOIN users u ON u.id = r.contributor_id
WHERE r.recipient_id = sqlc.arg(recipient_id)
  AND r.workspace_id = sqlc.arg(workspace_id)
  AND e.category = 'health'
  AND e.subcategory = sqlc.arg(subcategory)
  AND e.value_json IS NOT NULL
  AND e.occurred_at >= sqlc.arg(since)
  AND (sqlc.narg(until)::timestamptz IS NULL OR e.occurred_at < sqlc.narg(until)::timestamptz)
ORDER BY e.occurred_at, e.id;

-- name: ListVitalSubcategoriesWithData :many
SELECT DISTINCT e.subcategory
FROM report_entries e
JOIN daily_reports r ON r.id = e.report_id
WHERE r.recipient_id = sqlc.arg(recipient_id)
  AND r.workspace_id = sqlc.arg(workspace_id)
  AND e.category = 'health'
  AND e.subcategory IN ('weight', 'blood_pressure', 'temperature', 'spo2')
  AND e.value_json IS NOT NULL
  AND e.occurred_at >= sqlc.arg(since);

-- name: SetRecipientWeight :exec
UPDATE care_recipients SET weight_kg = $2, updated_at = now() WHERE id = $1;

-- name: SetRecipientHeight :exec
UPDATE care_recipients SET height_cm = $2, updated_at = now() WHERE id = $1;

-- name: SummaryDoseCounts :many
-- One row per medicine name and dose text across the plan versions active in
-- the period; counts by due time inside [from_at, to_at).
WITH plans AS (
    SELECT mp.id, mp.name, mp.dose_text, mp.times FROM medication_plans mp
    WHERE mp.recipient_id = sqlc.arg(recipient_id)
      AND mp.workspace_id = sqlc.arg(workspace_id)
      AND mp.effective_from < sqlc.arg(to_at)::timestamptz
      AND (mp.effective_until IS NULL OR mp.effective_until > sqlc.arg(from_at)::timestamptz)
)
SELECT p.name, p.dose_text,
       (SELECT array_agg(DISTINCT t ORDER BY t)
        FROM plans p2, unnest(p2.times) AS t
        WHERE p2.name = p.name AND p2.dose_text = p.dose_text)::time[] AS times,
       count(d.id) FILTER (WHERE d.status = 'given')::int AS given,
       count(d.id) FILTER (WHERE d.status IN ('refused', 'skipped'))::int AS refused_or_skipped,
       count(d.id) FILTER (WHERE d.status = 'unrecorded')::int AS unrecorded
FROM plans p
LEFT JOIN medication_doses d
       ON d.plan_id = p.id AND d.due_at >= sqlc.arg(from_at)::timestamptz AND d.due_at < sqlc.arg(to_at)::timestamptz
GROUP BY p.name, p.dose_text
ORDER BY p.name, p.dose_text;

-- name: ListHealthVisitsBetween :many
SELECT * FROM health_visits
WHERE recipient_id = sqlc.arg(recipient_id)
  AND workspace_id = sqlc.arg(workspace_id)
  AND visited_on BETWEEN sqlc.arg(from_date)::date AND sqlc.arg(to_date)::date
ORDER BY visited_on, created_at;

-- name: LockCareRecipient :one
-- Serialises measurement writes per recipient.
SELECT id, weight_kg, height_cm FROM care_recipients
WHERE id = $1 AND workspace_id = $2
FOR UPDATE;
