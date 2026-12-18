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

// Medication plans against a real database (HRC-002, RFC §21.7). Skipped
// without TEST_DATABASE_URL. The workspace is in Asia/Jakarta (UTC+7).

// medClock pins the service clock; tests move it with set.
type medClock struct{ now time.Time }

func (c *medClock) set(rfc3339 string) {
	t, err := time.Parse(time.RFC3339, rfc3339)
	if err != nil {
		panic(err)
	}
	c.now = t
}

func newMedicationFixture(t *testing.T) (healthFixture, *medClock) {
	t.Helper()
	f := newHealthFixture(t)
	clock := &medClock{}
	clock.set("2027-01-04T01:00:00Z") // Monday 08.00 in Jakarta
	f.svc.Now = func() time.Time { return clock.now }
	require.NoError(t, f.svc.AcceptConsent(context.Background(), f.owner()))
	return f, clock
}

func tensi() service.MedicationPlanInput {
	return service.MedicationPlanInput{
		Name: "Obat tensi", DoseText: "1 tablet", MealInstruction: "after_meal",
		Times: []string{"07:00", "20:00"}, StartOn: "2027-01-04",
	}
}

func (f healthFixture) viewer() service.HealthActor {
	a := f.owner()
	a.Role = domain.RoleViewer
	return a
}

func TestMedicationPlans_Access(t *testing.T) {
	f, _ := newMedicationFixture(t)
	ctx := context.Background()
	plan, err := f.svc.AddMedicationPlan(ctx, f.owner(), tensi())
	require.NoError(t, err)
	require.Equal(t, "active", plan.Status)
	require.Equal(t, []string{"07:00", "20:00"}, plan.Times)

	list, err := f.svc.MedicationPlans(ctx, f.caregiver())
	require.NoError(t, err)
	require.Len(t, list, 1)

	_, err = f.svc.AddMedicationPlan(ctx, f.caregiver(), tensi())
	require.ErrorIs(t, err, service.ErrHealthForbidden)
	_, err = f.svc.UpdateMedicationPlan(ctx, f.caregiver(), plan.ID, tensi())
	require.ErrorIs(t, err, service.ErrHealthForbidden)
	require.ErrorIs(t, f.svc.StopMedicationPlan(ctx, f.caregiver(), plan.ID), service.ErrHealthForbidden)
	_, err = f.svc.MedicationPlans(ctx, f.viewer())
	require.ErrorIs(t, err, service.ErrHealthForbidden)
}

func TestMedicationPlans_NeedConsent(t *testing.T) {
	f := newHealthFixture(t)
	_, err := f.svc.AddMedicationPlan(context.Background(), f.owner(), tensi())
	require.ErrorIs(t, err, service.ErrHealthConsentRequired)
}

func TestMedicationPlans_Limit(t *testing.T) {
	f, _ := newMedicationFixture(t)
	ctx := context.Background()
	for range domain.MaxActiveMedicationPlans {
		_, err := f.svc.AddMedicationPlan(ctx, f.owner(), tensi())
		require.NoError(t, err)
	}
	_, err := f.svc.AddMedicationPlan(ctx, f.owner(), tensi())
	var ve service.ErrValidation
	require.ErrorAs(t, err, &ve)
	require.Equal(t, "medications", ve.Errors[0].Field)
}

func TestMedicationPlans_OtherWorkspace(t *testing.T) {
	f, _ := newMedicationFixture(t)
	other, _ := newMedicationFixture(t)
	ctx := context.Background()
	theirs, err := other.svc.AddMedicationPlan(ctx, other.owner(), tensi())
	require.NoError(t, err)

	_, err = f.svc.UpdateMedicationPlan(ctx, f.owner(), theirs.ID, tensi())
	require.ErrorIs(t, err, service.ErrMedicationPlanNotFound)
	require.ErrorIs(t, f.svc.StopMedicationPlan(ctx, f.owner(), theirs.ID), service.ErrMedicationPlanNotFound)

	list, err := other.svc.MedicationPlans(ctx, other.owner())
	require.NoError(t, err)
	require.Equal(t, "active", list[0].Status, "unchanged")
}

// The 20.00 dose was recorded early, at 18.30. Editing at 19.00 must not offer
// the 20.00 dose again: the old plan keeps it and the new one starts after it.
func TestUpdatePlan_AfterEarlyDose(t *testing.T) {
	f, clock := newMedicationFixture(t)
	ctx := context.Background()
	plan, err := f.svc.AddMedicationPlan(ctx, f.owner(), tensi())
	require.NoError(t, err)

	entryID := insertEntry(t, f)
	_, err = f.pool.Exec(ctx,
		`INSERT INTO medication_doses (workspace_id, recipient_id, plan_id, due_at, status, entry_id, recorded_by, recorded_at)
		 VALUES ($1, $2, $3, '2027-01-04T13:00:00Z', 'given', $4, $5, '2027-01-04T11:30:00Z')`,
		f.workspace, f.recipient, plan.ID, entryID, f.caregiverID)
	require.NoError(t, err)

	clock.set("2027-01-04T12:00:00Z") // 19.00
	in := tensi()
	in.DoseText = "2 tablet"
	next, err := f.svc.UpdateMedicationPlan(ctx, f.owner(), plan.ID, in)
	require.NoError(t, err)
	require.NotEqual(t, plan.ID, next.ID)
	require.Equal(t, "2 tablet", next.DoseText)

	var oldUntil, newFrom time.Time
	require.NoError(t, f.pool.QueryRow(ctx, `SELECT effective_until FROM medication_plans WHERE id = $1`, plan.ID).Scan(&oldUntil))
	require.NoError(t, f.pool.QueryRow(ctx, `SELECT effective_from FROM medication_plans WHERE id = $1`, next.ID).Scan(&newFrom))
	due := time.Date(2027, 1, 4, 13, 0, 0, 0, time.UTC)
	require.True(t, oldUntil.After(due), "the old plan keeps the recorded 20.00 dose")
	require.True(t, newFrom.After(due), "the new plan does not offer 20.00 again")
	require.True(t, oldUntil.Equal(newFrom))

	jakarta, err := time.LoadLocation("Asia/Jakarta")
	require.NoError(t, err)
	from, to, err := service.LocalDayBounds("2027-01-04", jakarta)
	require.NoError(t, err)
	windows := []service.PlanWindow{
		{PlanID: plan.ID, Times: plan.Times, Weekdays: plan.Weekdays, EffectiveFrom: time.Date(2027, 1, 4, 1, 0, 0, 0, time.UTC), EffectiveUntil: &oldUntil},
		{PlanID: next.ID, Times: next.Times, Weekdays: next.Weekdays, EffectiveFrom: newFrom},
	}
	var at20 []service.DueDose
	for _, d := range service.DueDoses(windows, from, to, jakarta) {
		if d.DueAt.Equal(due) {
			at20 = append(at20, d)
		}
	}
	require.Len(t, at20, 1)
	require.Equal(t, plan.ID, at20[0].PlanID, "the 20.00 dose is the recorded one")

	list, err := f.svc.MedicationPlans(ctx, f.owner())
	require.NoError(t, err)
	require.Len(t, list, 1, "a replaced plan is not listed")

	_, err = f.svc.UpdateMedicationPlan(ctx, f.owner(), plan.ID, in)
	require.ErrorIs(t, err, service.ErrMedicationPlanClosed, "the old plan is closed")
}

func TestStopPlan(t *testing.T) {
	f, _ := newMedicationFixture(t)
	ctx := context.Background()
	plan, err := f.svc.AddMedicationPlan(ctx, f.owner(), tensi())
	require.NoError(t, err)
	require.NoError(t, f.svc.StopMedicationPlan(ctx, f.owner(), plan.ID))
	require.ErrorIs(t, f.svc.StopMedicationPlan(ctx, f.owner(), plan.ID), service.ErrMedicationPlanClosed)
	_, err = f.svc.UpdateMedicationPlan(ctx, f.owner(), plan.ID, tensi())
	require.ErrorIs(t, err, service.ErrMedicationPlanClosed)

	list, err := f.svc.MedicationPlans(ctx, f.owner())
	require.NoError(t, err)
	require.Equal(t, "stopped", list[0].Status, "history stays")
	require.Equal(t, "2027-01-04", list[0].StoppedOn)
	require.Empty(t, plan.StoppedOn, "an open plan has no stop day")
}

func TestArchiveRestore_Medication(t *testing.T) {
	f, clock := newMedicationFixture(t)
	ctx := context.Background()
	long := tensi()
	long.EndsOn = "2027-01-10"
	keep, err := f.svc.AddMedicationPlan(ctx, f.owner(), long)
	require.NoError(t, err)
	short := tensi()
	short.EndsOn = "2027-01-05"
	ended, err := f.svc.AddMedicationPlan(ctx, f.owner(), short)
	require.NoError(t, err)

	q := store.New(f.pool)
	require.NoError(t, service.PauseMedicationPlansForArchive(ctx, q, f.workspace, f.recipient, clock.now))
	var paused bool
	var until time.Time
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT paused_by_archive, effective_until FROM medication_plans WHERE id = $1`, keep.ID).Scan(&paused, &until))
	require.True(t, paused)
	require.True(t, until.Equal(clock.now))

	clock.set("2027-01-07T02:00:00Z") // Thursday 09.00
	jakarta, err := time.LoadLocation("Asia/Jakarta")
	require.NoError(t, err)
	require.NoError(t, service.ResumeMedicationPlansAfterRestore(ctx, q, f.workspace, f.recipient, clock.now, jakarta))

	var replacedBy uuid.UUID
	var from time.Time
	var endsOn time.Time
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT id, effective_from, ends_on FROM medication_plans WHERE replaces_id = $1`, keep.ID).Scan(&replacedBy, &from, &endsOn))
	require.True(t, from.Equal(clock.now), "no doses from the archived period")
	require.Equal(t, "2027-01-10", endsOn.Format("2006-01-02"), "the owner's end date is kept")

	var n int
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT count(*) FROM medication_plans WHERE replaces_id = $1`, ended.ID).Scan(&n))
	require.Zero(t, n, "a plan that ended during the archive is not resumed")

	// After the restore, the plan whose last day passed reads as ended, not
	// as paused by an archive that is over.
	plans, err := f.svc.MedicationPlans(ctx, f.owner())
	require.NoError(t, err)
	statuses := map[uuid.UUID]string{}
	for _, p := range plans {
		statuses[p.ID] = p.Status
	}
	require.Equal(t, service.PlanStatusEnded, statuses[ended.ID])
	require.Equal(t, service.PlanStatusActive, statuses[replacedBy])
}

// Added at 08.00, so the 07.00 dose of the first day is not due.
func TestHealthOverview_Medication(t *testing.T) {
	f, _ := newMedicationFixture(t)
	ctx := context.Background()
	_, err := f.svc.AddMedicationPlan(ctx, f.owner(), tensi())
	require.NoError(t, err)
	ov, err := f.svc.Overview(ctx, f.caregiver())
	require.NoError(t, err)
	require.Equal(t, service.MedicationSummary{ActivePlans: 1, DosesToday: 1, RecordedToday: 0}, ov.Medication)
}

// The 20.00 dose was recorded at 18.30, the recipient archived at 19.00 and
// restored at 19.10: the restored plan must not offer 20.00 again.
func TestArchiveRestore_AfterEarlyDose(t *testing.T) {
	f, clock, plan := doseFixture(t, "20:00")
	ctx := context.Background()
	clock.set("2027-01-04T11:30:00Z") // 18.30
	_, err := f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: plan.ID, DueAt: mustTime(t, due20), Status: "given"})
	require.NoError(t, err)

	q := store.New(f.pool)
	clock.set("2027-01-04T12:00:00Z")
	require.NoError(t, service.PauseMedicationPlansForArchive(ctx, q, f.workspace, f.recipient, clock.now))
	clock.set("2027-01-04T12:10:00Z")
	jakarta, err := time.LoadLocation("Asia/Jakarta")
	require.NoError(t, err)
	require.NoError(t, service.ResumeMedicationPlansAfterRestore(ctx, q, f.workspace, f.recipient, clock.now, jakarta))

	doses, err := f.svc.Doses(ctx, f.owner(), "")
	require.NoError(t, err)
	require.Len(t, doses, 1, "20.00 once, the recorded one")
	require.Equal(t, "given", doses[0].Status)
}

// A plan that has not started yet can be moved to an earlier start day.
func TestUpdatePlan_EarlierStartBeforeItBegins(t *testing.T) {
	f, _ := newMedicationFixture(t) // Monday 2027-01-04
	ctx := context.Background()
	in := tensi()
	in.StartOn = "2027-01-11"
	plan, err := f.svc.AddMedicationPlan(ctx, f.owner(), in)
	require.NoError(t, err)
	require.Equal(t, "scheduled", plan.Status)

	in.StartOn = "2027-01-05"
	next, err := f.svc.UpdateMedicationPlan(ctx, f.owner(), plan.ID, in)
	require.NoError(t, err)
	require.Equal(t, "2027-01-05", next.StartOn)
}
