-- Health records step 3: doctor visits (PRD §6.12 HRC-004, RFC §21.3).

-- name: CreateHealthVisit :one
-- The ID comes from Go: it is part of the encryption AAD.
INSERT INTO health_visits (id, workspace_id, recipient_id, visited_on, next_visit_on, details_enc, created_by)
VALUES ($1, $2, $3, $4, $5, $6, $7)
RETURNING *;

-- name: UpdateHealthVisit :one
UPDATE health_visits
SET visited_on    = sqlc.arg(visited_on),
    next_visit_on = sqlc.arg(next_visit_on),
    details_enc   = sqlc.arg(details_enc),
    updated_at    = now()
WHERE id = sqlc.arg(id)
  AND workspace_id = sqlc.arg(workspace_id)
  AND recipient_id = sqlc.arg(recipient_id)
RETURNING *;

-- name: GetHealthVisit :one
SELECT * FROM health_visits
WHERE id = $1 AND recipient_id = $2 AND workspace_id = $3;

-- name: LockHealthVisit :one
SELECT id FROM health_visits
WHERE id = $1 AND recipient_id = $2 AND workspace_id = $3
FOR UPDATE;

-- name: ListHealthVisits :many
SELECT * FROM health_visits
WHERE recipient_id = $1 AND workspace_id = $2
ORDER BY visited_on DESC, created_at DESC;

-- name: DeleteHealthVisit :execrows
DELETE FROM health_visits
WHERE id = $1 AND recipient_id = $2 AND workspace_id = $3;

-- name: CountHealthVisits :one
SELECT COUNT(*) FROM health_visits
WHERE recipient_id = $1 AND workspace_id = $2;

-- name: NextHealthVisitOn :one
-- The earliest check-up on or after today; NULL when none is ahead.
SELECT MIN(next_visit_on)::date AS next_visit_on FROM health_visits
WHERE recipient_id = $1 AND workspace_id = $2 AND next_visit_on >= sqlc.arg(today)::date;

-- name: ListUpcomingCheckups :many
-- Visits whose check-up is tomorrow in the workspace's timezone, once it is
-- 09.00 or later there, for active recipients on a plan with health
-- records (the reminder sweep).
SELECT
    v.id,
    v.next_visit_on::date AS next_visit_on,
    v.workspace_id,
    v.recipient_id,
    r.full_name AS recipient_name
FROM health_visits v
JOIN care_recipients r ON r.id = v.recipient_id AND r.is_active
JOIN workspaces w ON w.id = v.workspace_id
JOIN plan_configs pc ON pc.plan = w.plan AND pc.health_records
WHERE v.next_visit_on = ((sqlc.arg(now_at)::timestamptz AT TIME ZONE w.timezone)::date + 1)
  AND (sqlc.arg(now_at)::timestamptz AT TIME ZONE w.timezone)::time >= TIME '09:00';
