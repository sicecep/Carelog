package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/sicecep/carelog/internal/domain"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// The unrecorded-dose sweep and the owner notifications (PRD §6.12 HRC-002,
// RFC §21.7). Notifications name the medicine (owner decision, 2026-12-18)
// but never carry the dose note.

// doseNamespace seeds DoseSubjectID. Changing it re-sends every notification.
var doseNamespace = uuid.MustParse("bfd1bfbf-31cf-488a-918f-146db792be8b")

// DoseSubjectID identifies one dose for the notifications' once-per-subject
// index, so each owner hears about a dose at most once per type.
func DoseSubjectID(planID uuid.UUID, dueAt time.Time) uuid.UUID {
	return uuid.NewSHA1(doseNamespace, []byte(planID.String()+"|"+dueAt.UTC().Format(time.RFC3339Nano)))
}

// MedicationNotificationPayload is the payload of both medication
// notifications.
type MedicationNotificationPayload struct {
	RecipientID   string `json:"recipient_id"`
	RecipientName string `json:"recipient_name"`
	MedicineName  string `json:"medicine_name"`
	DueTime       string `json:"due_time"` // "HH:MM", workspace time
}

// SweepUnrecordedDoses marks doses due between DoseSweepLookback and
// DoseUnrecordedAfter ago that nobody recorded, and tells every owner. It
// returns how many doses it marked. Safe to run any number of times.
func SweepUnrecordedDoses(ctx context.Context, pool *pgxpool.Pool, now time.Time) (int, error) {
	from, to := now.Add(-domain.DoseSweepLookback), now.Add(-domain.DoseUnrecordedAfter)
	plans, err := store.New(pool).ListSweepMedicationPlans(ctx, store.ListSweepMedicationPlansParams{
		FromAt: pgtype.Timestamptz{Time: from, Valid: true}, ToAt: pgtype.Timestamptz{Time: to, Valid: true},
	})
	if err != nil {
		return 0, fmt.Errorf("list medication plans to sweep: %w", err)
	}
	marked := 0
	for _, row := range plans {
		plan := sweepPlan(row)
		loc := workspaceLocation(row.WorkspaceTimezone)
		for _, d := range DueDoses([]PlanWindow{planWindow(plan)}, from, to, loc) {
			ok, err := markUnrecorded(ctx, pool, plan, row.RecipientName, d.DueAt, loc)
			if err != nil {
				return marked, err
			}
			if ok {
				marked++
			}
		}
	}
	return marked, nil
}

// markUnrecorded inserts the unrecorded row and the owners' notifications in
// one transaction. false means the dose already had a row.
func markUnrecorded(ctx context.Context, pool *pgxpool.Pool, plan store.MedicationPlan, recipientName string, dueAt time.Time, loc *time.Location) (bool, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	q := store.New(tx)
	_, err = q.InsertUnrecordedDose(ctx, store.InsertUnrecordedDoseParams{
		WorkspaceID: plan.WorkspaceID, RecipientID: plan.RecipientID, PlanID: plan.ID,
		DueAt: pgtype.Timestamptz{Time: dueAt, Valid: true},
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("insert unrecorded dose of plan %s: %w", plan.ID, err)
	}
	if err := notifyOwners(ctx, q, plan, recipientName, dueAt, loc, domain.NotificationMedicationUnrecorded, uuid.Nil); err != nil {
		return false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return false, fmt.Errorf("commit tx: %w", err)
	}
	return true, nil
}

// notifyOwners tells every owner except skip about one dose. An owner who
// already heard about this dose is skipped by the once-per-subject index.
func notifyOwners(ctx context.Context, q *store.Queries, plan store.MedicationPlan, recipientName string, dueAt time.Time, loc *time.Location, typ domain.NotificationType, skip uuid.UUID) error {
	owners, err := q.ListWorkspaceOwnerIDs(ctx, plan.WorkspaceID)
	if err != nil {
		return fmt.Errorf("list owners: %w", err)
	}
	payload, err := json.Marshal(MedicationNotificationPayload{
		RecipientID:   plan.RecipientID.String(),
		RecipientName: recipientName,
		MedicineName:  plan.Name,
		DueTime:       dueAt.In(loc).Format("15:04"),
	})
	if err != nil {
		return fmt.Errorf("encode medication notification: %w", err)
	}
	subject := pgtype.UUID{Bytes: DoseSubjectID(plan.ID, dueAt), Valid: true}
	for _, owner := range owners {
		if owner == skip {
			continue
		}
		_, err := q.CreateNotification(ctx, store.CreateNotificationParams{
			WorkspaceID: plan.WorkspaceID, UserID: owner, Type: typ.String(), SubjectID: subject, Payload: payload,
		})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("create %s notification for plan %s: %w", typ, plan.ID, err)
		}
	}
	return nil
}

func sweepPlan(r store.ListSweepMedicationPlansRow) store.MedicationPlan {
	return store.MedicationPlan{
		ID: r.ID, WorkspaceID: r.WorkspaceID, RecipientID: r.RecipientID, Name: r.Name, DoseText: r.DoseText,
		MealInstruction: r.MealInstruction, Note: r.Note, Times: r.Times, Weekdays: r.Weekdays,
		EffectiveFrom: r.EffectiveFrom, EffectiveUntil: r.EffectiveUntil, EndsOn: r.EndsOn,
		ReplacesID: r.ReplacesID, PausedByArchive: r.PausedByArchive, CreatedBy: r.CreatedBy, CreatedAt: r.CreatedAt,
	}
}
