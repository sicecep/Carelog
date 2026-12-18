package service_test

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Recording medication doses (HRC-002, RFC §21.7) against a real database.
// Skipped without TEST_DATABASE_URL. The workspace is in Asia/Jakarta.

// doseFixture has the plan "Obat tensi" at times, added Monday 2027-01-04
// 08.00, and names on both users.
func doseFixture(t *testing.T, times ...string) (healthFixture, *medClock, service.MedicationPlan) {
	t.Helper()
	f, clock := newMedicationFixture(t)
	ctx := context.Background()
	_, err := f.pool.Exec(ctx, `UPDATE users SET full_name = 'Bu Owner' WHERE id = $1`, f.ownerID)
	require.NoError(t, err)
	_, err = f.pool.Exec(ctx, `UPDATE users SET full_name = 'Sari' WHERE id = $1`, f.caregiverID)
	require.NoError(t, err)
	in := tensi()
	in.Times = times
	plan, err := f.svc.AddMedicationPlan(ctx, f.owner(), in)
	require.NoError(t, err)
	return f, clock, plan
}

func mustTime(t *testing.T, s string) time.Time {
	t.Helper()
	v, err := time.Parse(time.RFC3339, s)
	require.NoError(t, err)
	return v
}

func requireFieldError(t *testing.T, err error, field string) {
	t.Helper()
	var ve service.ErrValidation
	require.ErrorAs(t, err, &ve)
	require.Equal(t, field, ve.Errors[0].Field)
}

const due20 = "2027-01-04T13:00:00Z" // 20.00 Jakarta

func TestRecordDose_Given(t *testing.T) {
	f, clock, plan := doseFixture(t, "20:00")
	ctx := context.Background()
	clock.set("2027-01-04T12:30:00Z") // 19.30

	v, err := f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{
		PlanID: plan.ID, DueAt: mustTime(t, due20), Status: "given", Note: " diminum dengan air hangat ",
	})
	require.NoError(t, err)
	require.Equal(t, "given", v.Status)
	require.NotNil(t, v.EntryID)
	require.Equal(t, "Sari", v.RecordedBy.Name)
	require.Equal(t, "diminum dengan air hangat", v.Note)

	rows, err := store.New(f.pool).ListReportEntriesByRecipientAndDate(ctx, store.ListReportEntriesByRecipientAndDateParams{
		WorkspaceID: f.workspace, RecipientID: f.recipient,
		Column3: pgtype.Date{Time: time.Date(2027, 1, 4, 0, 0, 0, 0, time.UTC), Valid: true},
	})
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.Equal(t, "medication", rows[0].Category)
	var payload struct {
		PlanID uuid.UUID `json:"plan_id"`
		Name   string    `json:"name"`
		Dose   string    `json:"dose"`
		Status string    `json:"status"`
		DueAt  time.Time `json:"due_at"`
	}
	require.NoError(t, json.Unmarshal(rows[0].ValueJson, &payload))
	require.Equal(t, plan.ID, payload.PlanID)
	require.Equal(t, "Obat tensi", payload.Name)
	require.Equal(t, "1 tablet", payload.Dose)
	require.Equal(t, "given", payload.Status)
	require.True(t, payload.DueAt.Equal(mustTime(t, due20)))

	doses, err := f.svc.Doses(ctx, f.owner(), "")
	require.NoError(t, err)
	require.Len(t, doses, 1, "the 07.00 dose was before the plan started")
	require.Equal(t, "given", doses[0].Status)
	require.Equal(t, "Sari", doses[0].RecordedBy.Name)
	require.False(t, doses[0].Recordable)
}

func TestRecordDose_Concurrent(t *testing.T) {
	f, clock, plan := doseFixture(t, "20:00")
	ctx := context.Background()
	clock.set("2027-01-04T12:30:00Z")

	in := service.RecordDoseInput{PlanID: plan.ID, DueAt: mustTime(t, due20), Status: "given"}
	actors := []service.HealthActor{f.owner(), f.caregiver()}
	errs := make([]error, len(actors))
	var wg sync.WaitGroup
	for i, a := range actors {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, errs[i] = f.svc.RecordDose(ctx, a, in)
		}()
	}
	wg.Wait()

	winner, loser := 0, 1
	if errs[0] != nil {
		winner, loser = 1, 0
	}
	require.NoError(t, errs[winner])
	require.ErrorIs(t, errs[loser], service.ErrDoseAlreadyRecorded)
	var already service.DoseAlreadyRecordedError
	require.ErrorAs(t, errs[loser], &already)
	require.Equal(t, []string{"Bu Owner", "Sari"}[winner], already.RecordedByName)

	var entries, doses int
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT count(*) FROM report_entries e JOIN daily_reports r ON r.id = e.report_id WHERE r.recipient_id = $1`,
		f.recipient).Scan(&entries))
	require.NoError(t, f.pool.QueryRow(ctx, `SELECT count(*) FROM medication_doses WHERE plan_id = $1`, plan.ID).Scan(&doses))
	require.Equal(t, 1, entries, "the loser's entry was rolled back")
	require.Equal(t, 1, doses)
}

func TestRecordDose_OverUnrecorded(t *testing.T) {
	f, clock, plan := doseFixture(t, "20:00")
	ctx := context.Background()
	_, err := f.pool.Exec(ctx,
		`INSERT INTO medication_doses (workspace_id, recipient_id, plan_id, due_at, status) VALUES ($1, $2, $3, $4, 'unrecorded')`,
		f.workspace, f.recipient, plan.ID, mustTime(t, due20))
	require.NoError(t, err)
	clock.set("2027-01-04T15:00:00Z") // 22.00

	v, err := f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: plan.ID, DueAt: mustTime(t, due20), Status: "refused"})
	require.NoError(t, err)
	require.Equal(t, "refused", v.Status)
}

func TestRecordDose_Refusals(t *testing.T) {
	f, clock, plan := doseFixture(t, "20:00")
	ctx := context.Background()
	clock.set("2027-01-04T12:30:00Z")

	_, err := f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: plan.ID, DueAt: mustTime(t, "2027-01-04T13:01:00Z"), Status: "given"})
	requireFieldError(t, err, "due_at")

	_, err = f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: plan.ID, DueAt: mustTime(t, due20), Status: "unrecorded"})
	requireFieldError(t, err, "status")

	_, err = f.svc.RecordDose(ctx, f.viewer(), service.RecordDoseInput{PlanID: plan.ID, DueAt: mustTime(t, due20), Status: "given"})
	require.ErrorIs(t, err, service.ErrHealthForbidden)
	_, err = f.svc.Doses(ctx, f.viewer(), "")
	require.ErrorIs(t, err, service.ErrHealthForbidden)

	_, err = f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: uuid.New(), DueAt: mustTime(t, due20), Status: "given"})
	require.ErrorIs(t, err, service.ErrMedicationPlanNotFound)

	clock.set("2027-01-05T01:01:00Z") // 12 h 1 min late
	_, err = f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: plan.ID, DueAt: mustTime(t, due20), Status: "given"})
	requireFieldError(t, err, "due_at")
}

// 23.30 recorded at 00.10: the entry files under the new day, and the dose
// still shows on the day it was due.
func TestRecordDose_AfterMidnight(t *testing.T) {
	f, clock, plan := doseFixture(t, "23:30")
	ctx := context.Background()
	clock.set("2027-01-04T17:10:00Z") // Tuesday 00.10

	_, err := f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: plan.ID, DueAt: mustTime(t, "2027-01-04T16:30:00Z"), Status: "given"})
	require.NoError(t, err)

	var reportDate time.Time
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT r.report_date FROM report_entries e JOIN daily_reports r ON r.id = e.report_id WHERE r.recipient_id = $1`,
		f.recipient).Scan(&reportDate))
	require.Equal(t, "2027-01-05", reportDate.Format("2006-01-02"))

	doses, err := f.svc.Doses(ctx, f.owner(), "2027-01-04")
	require.NoError(t, err)
	require.Len(t, doses, 1)
	require.Equal(t, "given", doses[0].Status)

	_, err = f.svc.Doses(ctx, f.caregiver(), "2027-01-04")
	requireFieldError(t, err, "date")
	_, err = f.svc.Doses(ctx, f.owner(), "2026-12-28")
	requireFieldError(t, err, "date")
}

// Undo is deleting the entry. Entry edits run on the real clock, so this
// plan is due at the current minute.
func TestRecordDose_Undo(t *testing.T) {
	f := newHealthFixture(t)
	f.svc.Now = time.Now
	ctx := context.Background()
	var planID uuid.UUID
	require.NoError(t, f.pool.QueryRow(ctx,
		`INSERT INTO medication_plans (workspace_id, recipient_id, name, dose_text, times, effective_from)
		 VALUES ($1, $2, 'Obat tensi', '1 tablet',
		         ARRAY[date_trunc('minute', now() AT TIME ZONE 'Asia/Jakarta')::time], now() - interval '1 day')
		 RETURNING id`, f.workspace, f.recipient).Scan(&planID))
	jakarta, err := time.LoadLocation("Asia/Jakarta")
	require.NoError(t, err)
	due := time.Now().In(jakarta).Truncate(time.Minute)

	v, err := f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: planID, DueAt: due, Status: "given"})
	require.NoError(t, err)
	q := store.New(f.pool)

	_, err = service.UpdateEntry(ctx, q, f.workspace, f.recipient, *v.EntryID, f.caregiverID, service.UpdateEntryInput{OccurredAt: time.Now()})
	var locked service.ErrEntryLocked
	require.ErrorAs(t, err, &locked)
	require.Equal(t, "A medication dose can be undone, not edited.", locked.Reason)

	require.NoError(t, service.DeleteEntry(ctx, q, f.workspace, f.recipient, *v.EntryID, f.caregiverID))
	doses, err := f.svc.Doses(ctx, f.caregiver(), "")
	require.NoError(t, err)
	require.Len(t, doses, 1)
	require.Equal(t, "open", doses[0].Status)
	require.True(t, doses[0].Recordable)
}

func TestWhatsAppSummary_ExcludesNotGiven(t *testing.T) {
	f, clock, plan := doseFixture(t, "18:00", "19:00", "20:00")
	ctx := context.Background()
	clock.set("2027-01-04T12:30:00Z") // 19.30
	for due, status := range map[string]string{
		"2027-01-04T11:00:00Z": "given", "2027-01-04T12:00:00Z": "refused", due20: "skipped",
	} {
		_, err := f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: plan.ID, DueAt: mustTime(t, due), Status: status})
		require.NoError(t, err, status)
	}
	rows, err := store.New(f.pool).GetSummaryForRecipientAndDate(ctx, store.GetSummaryForRecipientAndDateParams{
		RecipientID: f.recipient, Column2: pgtype.Date{Time: time.Date(2027, 1, 4, 0, 0, 0, 0, time.UTC), Valid: true},
	})
	require.NoError(t, err)
	var medication int64
	for _, r := range rows {
		if r.Category == "medication" {
			medication += r.EntryCount
		}
	}
	require.Equal(t, int64(1), medication)
}

// An edit and a recording at the same moment: either the dose belongs to the
// old plan and the replacement starts after it, or the recording is refused
// because the plan closed first. Never a dose that both plans offer.
func TestUpdatePlan_RacesRecording(t *testing.T) {
	for range 5 {
		f, clock, plan := doseFixture(t, "20:00")
		ctx := context.Background()
		clock.set("2027-01-04T12:00:00Z") // 19.00

		var wg sync.WaitGroup
		var next service.MedicationPlan
		var editErr, recordErr error
		wg.Add(2)
		go func() {
			defer wg.Done()
			in := tensi()
			in.Times = []string{"20:00"}
			in.DoseText = "2 tablet"
			next, editErr = f.svc.UpdateMedicationPlan(ctx, f.owner(), plan.ID, in)
		}()
		go func() {
			defer wg.Done()
			_, recordErr = f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: plan.ID, DueAt: mustTime(t, due20), Status: "given"})
		}()
		wg.Wait()
		require.NoError(t, editErr)

		var newFrom time.Time
		require.NoError(t, f.pool.QueryRow(ctx, `SELECT effective_from FROM medication_plans WHERE id = $1`, next.ID).Scan(&newFrom))
		doses, err := f.svc.Doses(ctx, f.owner(), "")
		require.NoError(t, err)
		require.Len(t, doses, 1, "one 20.00 dose, never two")
		if recordErr == nil {
			require.True(t, newFrom.After(mustTime(t, due20)), "the replacement starts after the recorded dose")
			require.Equal(t, plan.ID, doses[0].PlanID)
			require.Equal(t, "given", doses[0].Status)
		} else {
			requireFieldError(t, recordErr, "due_at")
			require.Equal(t, next.ID, doses[0].PlanID)
			require.Equal(t, "open", doses[0].Status)
		}
	}
}

// At 00.10 a caregiver still sees last night's 23.30 dose, which can be
// recorded for 12 hours, in the default list.
func TestDoses_TodayIncludesLateDosesFromYesterday(t *testing.T) {
	f, clock, plan := doseFixture(t, "23:30")
	ctx := context.Background()
	clock.set("2027-01-04T17:10:00Z") // Tuesday 00.10

	monday, tuesday := mustTime(t, "2027-01-04T16:30:00Z"), mustTime(t, "2027-01-05T16:30:00Z")
	doses, err := f.svc.Doses(ctx, f.caregiver(), "")
	require.NoError(t, err)
	require.Len(t, doses, 2, "last night's dose and tonight's")
	require.Equal(t, plan.ID, doses[0].PlanID)
	require.True(t, doses[0].DueAt.Equal(monday))
	require.True(t, doses[0].Recordable)
	require.True(t, doses[1].DueAt.Equal(tuesday))

	clock.set("2027-01-05T04:31:00Z") // Tuesday 11.31, 12 h 1 min after
	doses, err = f.svc.Doses(ctx, f.caregiver(), "")
	require.NoError(t, err)
	require.Len(t, doses, 1, "last night's dose is no longer recordable")
	require.True(t, doses[0].DueAt.Equal(tuesday))
}
