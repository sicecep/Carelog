package service_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// The unrecorded-dose sweep and owner notifications (HRC-002, RFC §21.7).
// Skipped without TEST_DATABASE_URL. Workspace in Asia/Jakarta.

func TestDoseSubjectID(t *testing.T) {
	plan := uuid.New()
	due := time.Date(2027, 1, 4, 13, 0, 0, 0, time.UTC)
	require.Equal(t, service.DoseSubjectID(plan, due), service.DoseSubjectID(plan, due.In(time.FixedZone("WIB", 7*3600))))
	require.NotEqual(t, service.DoseSubjectID(plan, due), service.DoseSubjectID(plan, due.Add(time.Minute)))
	require.NotEqual(t, service.DoseSubjectID(plan, due), service.DoseSubjectID(uuid.New(), due))
}

func countNotifications(t *testing.T, f healthFixture, typ domain.NotificationType) int {
	t.Helper()
	var n int
	require.NoError(t, f.pool.QueryRow(context.Background(),
		`SELECT count(*) FROM notifications WHERE workspace_id = $1 AND type = $2`, f.workspace, typ.String()).Scan(&n))
	return n
}

func doseStatus(t *testing.T, f healthFixture, planID uuid.UUID, due time.Time) string {
	t.Helper()
	var s string
	err := f.pool.QueryRow(context.Background(),
		`SELECT status FROM medication_doses WHERE plan_id = $1 AND due_at = $2`, planID, due).Scan(&s)
	if err != nil {
		return ""
	}
	return s
}

// addOwner adds a second owner, so "every owner" is more than one.
func addOwner(t *testing.T, f healthFixture) {
	t.Helper()
	id, clean := makePhoneUser(t, f.pool, uniquePhone())
	t.Cleanup(clean)
	_, err := f.pool.Exec(context.Background(),
		`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, f.workspace, id)
	require.NoError(t, err)
	t.Cleanup(func() {
		_, _ = f.pool.Exec(context.Background(), `DELETE FROM workspace_members WHERE user_id = $1`, id)
	})
}

func TestSweepUnrecordedDoses(t *testing.T) {
	f, _, plan := doseFixture(t, "20:00")
	addOwner(t, f)
	ctx := context.Background()
	due := mustTime(t, due20)

	n, err := service.SweepUnrecordedDoses(ctx, f.pool, due.Add(59*time.Minute))
	require.NoError(t, err)
	require.Zero(t, n, "59 minutes late is not yet unrecorded")
	require.Empty(t, doseStatus(t, f, plan.ID, due))

	n, err = service.SweepUnrecordedDoses(ctx, f.pool, due.Add(61*time.Minute))
	require.NoError(t, err)
	require.Equal(t, 1, n)
	require.Equal(t, "unrecorded", doseStatus(t, f, plan.ID, due))
	require.Equal(t, 2, countNotifications(t, f, domain.NotificationMedicationUnrecorded), "one per owner")

	var payload string
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT payload::text FROM notifications WHERE workspace_id = $1 AND type = 'medication_unrecorded' LIMIT 1`,
		f.workspace).Scan(&payload))
	require.JSONEq(t, `{"recipient_id":"`+f.recipient.String()+`","recipient_name":"Oma","medicine_name":"Obat tensi","due_time":"20:00"}`, payload)

	n, err = service.SweepUnrecordedDoses(ctx, f.pool, due.Add(90*time.Minute))
	require.NoError(t, err)
	require.Zero(t, n, "a second run adds nothing")
	require.Equal(t, 2, countNotifications(t, f, domain.NotificationMedicationUnrecorded))
}

func TestSweepUnrecordedDoses_TooOld(t *testing.T) {
	f, _, plan := doseFixture(t, "20:00")
	due := mustTime(t, due20)
	// At 21.00 the next day: Monday's 20.00 is 25 h old, Tuesday's is 60 min.
	n, err := service.SweepUnrecordedDoses(context.Background(), f.pool, due.Add(25*time.Hour))
	require.NoError(t, err)
	require.Zero(t, n)
	require.Empty(t, doseStatus(t, f, plan.ID, due))
}

func TestSweepUnrecordedDoses_ArchivedRecipient(t *testing.T) {
	f, _, plan := doseFixture(t, "20:00")
	ctx := context.Background()
	_, err := f.pool.Exec(ctx, `UPDATE care_recipients SET is_active = false WHERE id = $1`, f.recipient)
	require.NoError(t, err)
	n, err := service.SweepUnrecordedDoses(ctx, f.pool, mustTime(t, due20).Add(61*time.Minute))
	require.NoError(t, err)
	require.Zero(t, n)
	require.Empty(t, doseStatus(t, f, plan.ID, mustTime(t, due20)))
	require.Zero(t, countNotifications(t, f, domain.NotificationMedicationUnrecorded))
}

// Undo runs on the real clock, so this plan is due 61 minutes before now.
func TestSweepUnrecordedDoses_AfterUndo(t *testing.T) {
	f := newHealthFixture(t)
	f.svc.Now = time.Now
	ctx := context.Background()
	jakarta, err := time.LoadLocation("Asia/Jakarta")
	require.NoError(t, err)
	due := time.Now().Add(-61 * time.Minute).In(jakarta).Truncate(time.Minute)
	var planID uuid.UUID
	require.NoError(t, f.pool.QueryRow(ctx,
		`INSERT INTO medication_plans (workspace_id, recipient_id, name, dose_text, times, effective_from)
		 VALUES ($1, $2, 'Obat tensi', '1 tablet', ARRAY[$3::time], now() - interval '2 days') RETURNING id`,
		f.workspace, f.recipient, due.Format("15:04")).Scan(&planID))

	_, err = service.SweepUnrecordedDoses(ctx, f.pool, time.Now())
	require.NoError(t, err)
	require.Equal(t, 1, countNotifications(t, f, domain.NotificationMedicationUnrecorded))

	v, err := f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: planID, DueAt: due, Status: "given"})
	require.NoError(t, err)
	require.NoError(t, service.DeleteEntry(ctx, store.New(f.pool), f.workspace, f.recipient, *v.EntryID, f.caregiverID))
	require.Empty(t, doseStatus(t, f, planID, due), "undo removed the dose")

	n, err := service.SweepUnrecordedDoses(ctx, f.pool, time.Now())
	require.NoError(t, err)
	require.Equal(t, 1, n)
	require.Equal(t, "unrecorded", doseStatus(t, f, planID, due))
	require.Equal(t, 1, countNotifications(t, f, domain.NotificationMedicationUnrecorded), "no second notification")
}

func TestRecordDose_NotGivenNotifiesOwners(t *testing.T) {
	f := newHealthFixture(t)
	f.svc.Now = time.Now
	addOwner(t, f)
	ctx := context.Background()
	jakarta, err := time.LoadLocation("Asia/Jakarta")
	require.NoError(t, err)
	due := time.Now().In(jakarta).Truncate(time.Minute)
	var planID uuid.UUID
	require.NoError(t, f.pool.QueryRow(ctx,
		`INSERT INTO medication_plans (workspace_id, recipient_id, name, dose_text, times, effective_from)
		 VALUES ($1, $2, 'Obat tensi', '1 tablet', ARRAY[$3::time], now() - interval '1 day') RETURNING id`,
		f.workspace, f.recipient, due.Format("15:04")).Scan(&planID))

	v, err := f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: planID, DueAt: due, Status: "refused", Note: "Muntah setelah makan"})
	require.NoError(t, err)
	require.Equal(t, 2, countNotifications(t, f, domain.NotificationMedicationNotGiven), "one per owner")
	var leaked int
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT count(*) FROM notifications WHERE workspace_id = $1 AND payload::text LIKE '%Muntah%'`, f.workspace).Scan(&leaked))
	require.Zero(t, leaked, "the note never goes into a notification")

	require.NoError(t, service.DeleteEntry(ctx, store.New(f.pool), f.workspace, f.recipient, *v.EntryID, f.caregiverID))
	_, err = f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: planID, DueAt: due, Status: "skipped"})
	require.NoError(t, err)
	require.Equal(t, 2, countNotifications(t, f, domain.NotificationMedicationNotGiven), "no second notification")
}
