-- Medication schedule (PRD §6.12 HRC-002, RFC §21.7). Every query that takes a
-- plan or dose ID is scoped by workspace and recipient, so a guessed ID from
-- another tenant matches nothing.

-- name: CreateMedicationPlan :one
INSERT INTO medication_plans (
    workspace_id, recipient_id, name, dose_text, meal_instruction, note,
    times, weekdays, effective_from, ends_on, replaces_id, created_by
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12
)
RETURNING *;

-- name: GetMedicationPlanForUpdate :one
-- Locks the plan: editing, stopping and recording a dose all take this lock,
-- so an edit cannot race a recording.
SELECT * FROM medication_plans
WHERE id = $1 AND workspace_id = $2 AND recipient_id = $3
FOR UPDATE;

-- name: CloseMedicationPlan :one
-- No row back means the plan was already stopped, replaced or paused.
UPDATE medication_plans
SET effective_until = sqlc.arg(effective_until)
WHERE id = sqlc.arg(id) AND effective_until IS NULL
RETURNING *;

-- name: ListMedicationPlans :many
-- Every plan of the recipient that has not been replaced: the current version
-- of each medicine, running, scheduled, ended or stopped. Newest first.
SELECT * FROM medication_plans p
WHERE p.workspace_id = $1 AND p.recipient_id = $2
  AND NOT EXISTS (SELECT 1 FROM medication_plans n WHERE n.replaces_id = p.id)
ORDER BY p.created_at DESC;

-- name: ListMedicationPlansOverlapping :many
-- Plans whose effective window overlaps [from, to), replaced ones included:
-- past doses belong to the plan that was in force then.
SELECT * FROM medication_plans
WHERE workspace_id = sqlc.arg(workspace_id) AND recipient_id = sqlc.arg(recipient_id)
  AND effective_from < sqlc.arg(to_at)
  AND (effective_until IS NULL OR effective_until > sqlc.arg(from_at));

-- name: CountActiveMedicationPlans :one
SELECT count(*) FROM medication_plans
WHERE workspace_id = $1 AND recipient_id = $2 AND effective_until IS NULL;

-- name: LastRecordedDueAt :one
-- The latest dose of the plan that someone recorded. A plan change starts
-- just after it, so an early-recorded dose is never offered again.
SELECT due_at FROM medication_doses
WHERE plan_id = $1 AND status <> 'unrecorded'
ORDER BY due_at DESC
LIMIT 1;

-- name: PauseMedicationPlansForArchive :exec
-- Archiving closes every open plan at the same moment an edit would: now, or
-- just after the last recorded dose.
UPDATE medication_plans p
SET effective_until = GREATEST(
        sqlc.arg(now_at)::timestamptz,
        p.effective_from,
        COALESCE((SELECT max(d.due_at) + interval '1 microsecond' FROM medication_doses d
                  WHERE d.plan_id = p.id AND d.status <> 'unrecorded'), sqlc.arg(now_at)::timestamptz)
    ),
    paused_by_archive = true
WHERE p.workspace_id = sqlc.arg(workspace_id) AND p.recipient_id = sqlc.arg(recipient_id)
  AND p.effective_until IS NULL;

-- name: ListPausedMedicationPlans :many
-- Plans closed by archiving that nothing has replaced yet.
SELECT * FROM medication_plans p
WHERE p.workspace_id = $1 AND p.recipient_id = $2 AND p.paused_by_archive
  AND NOT EXISTS (SELECT 1 FROM medication_plans n WHERE n.replaces_id = p.id);

-- name: ListMedicationDoses :many
-- Recorded and unrecorded doses in [from, to), with who recorded them and the
-- note (the entry's text).
SELECT
    d.*,
    COALESCE(u.full_name, u.username, '')::text AS recorder_name,
    COALESCE(e.value_text, '')::text AS note
FROM medication_doses d
LEFT JOIN users u ON u.id = d.recorded_by
LEFT JOIN report_entries e ON e.id = d.entry_id
WHERE d.workspace_id = sqlc.arg(workspace_id) AND d.recipient_id = sqlc.arg(recipient_id)
  AND d.due_at >= sqlc.arg(from_at) AND d.due_at < sqlc.arg(to_at)
ORDER BY d.due_at;

-- name: GetMedicationDose :one
SELECT
    d.*,
    COALESCE(u.full_name, u.username, '')::text AS recorder_name,
    COALESCE(e.value_text, '')::text AS note
FROM medication_doses d
LEFT JOIN users u ON u.id = d.recorded_by
LEFT JOIN report_entries e ON e.id = d.entry_id
WHERE d.plan_id = $1 AND d.due_at = $2;

-- name: RecordMedicationDose :one
-- One record per dose, whoever taps first. An 'unrecorded' row from the sweep
-- is overwritten; anything else returns no row, and the caller rolls back.
INSERT INTO medication_doses (workspace_id, recipient_id, plan_id, due_at, status, entry_id, recorded_by, recorded_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, now())
ON CONFLICT (plan_id, due_at) DO UPDATE
SET status = EXCLUDED.status, entry_id = EXCLUDED.entry_id,
    recorded_by = EXCLUDED.recorded_by, recorded_at = EXCLUDED.recorded_at
WHERE medication_doses.status = 'unrecorded'
RETURNING *;

-- name: InsertUnrecordedDose :one
-- No row back means the dose already has a row.
INSERT INTO medication_doses (workspace_id, recipient_id, plan_id, due_at, status)
VALUES ($1, $2, $3, $4, 'unrecorded')
ON CONFLICT (plan_id, due_at) DO NOTHING
RETURNING id;

-- name: ListSweepMedicationPlans :many
-- Plans of active recipients whose window overlaps [from, to), with what the
-- sweep needs to compute due times and word the notification.
SELECT
    p.*,
    w.timezone AS workspace_timezone,
    r.full_name AS recipient_name
FROM medication_plans p
JOIN care_recipients r ON r.id = p.recipient_id AND r.is_active
JOIN workspaces w ON w.id = p.workspace_id
WHERE p.effective_from < sqlc.arg(to_at)
  AND (p.effective_until IS NULL OR p.effective_until > sqlc.arg(from_at));

-- name: ListWorkspaceOwnerIDs :many
-- Owners who receive the medication notifications, one row each.
SELECT m.user_id FROM workspace_members m
JOIN users u ON u.id = m.user_id
WHERE m.workspace_id = $1 AND m.role = 'owner' AND u.is_active;
