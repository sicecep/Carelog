package service_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/media"
	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Plan gating (2026-12-24): Free keeps allergies and emergency contacts;
// the rest of the health records are Starter and Pro. Skipped without
// TEST_DATABASE_URL.

var errHealthRecords = service.ErrUpgradeRequired{Limit: "health_records"}

// fullCard is a card filled in on Starter, before a downgrade.
func fullCard() service.HealthCard {
	return service.HealthCard{
		AllergyStatus: domain.AllergyStatusListed,
		Allergies:     []service.Allergy{{Name: "Penisilin", Reaction: "ruam"}},
		Conditions:    []string{"Hipertensi"},
		BloodType:     "A",
		Rhesus:        "positive",
		Doctor:        service.DoctorContact{Name: "dr. Rina", Place: "Klinik Sehat", Phone: "0812345678"},
		Contacts:      []service.EmergencyContact{{Name: "Budi", Relation: "Anak", Phone: "0813345678"}},
		Insurance:     service.Insurance{BPJSNumber: "0001234567890"},
		OtherNotes:    "Pakai tongkat",
	}
}

func (f healthFixture) saveFullCard(t *testing.T) *service.StoredHealthCard {
	t.Helper()
	ctx := context.Background()
	f.setPlan(t, "starter")
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	saved, err := f.svc.SaveCard(ctx, f.owner(), fullCard(), nil)
	require.NoError(t, err)
	return saved
}

func requireLockedFieldsEmpty(t *testing.T, c *service.StoredHealthCard) {
	t.Helper()
	require.Empty(t, c.Conditions)
	require.Empty(t, c.BloodType)
	require.Empty(t, c.Rhesus)
	require.Equal(t, service.DoctorContact{}, c.Doctor)
	require.Equal(t, service.Insurance{}, c.Insurance)
	require.Empty(t, c.OtherNotes)
}

func TestHealthGate_RefusesOnFree(t *testing.T) {
	ctx := context.Background()
	for _, plan := range []string{"free", "starter"} {
		t.Run(plan, func(t *testing.T) {
			f := newHealthFixture(t)
			require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
			// Records made on Starter, so the Free run has something to hide.
			f.setPlan(t, "starter")
			med, err := f.svc.AddMedicationPlan(ctx, f.owner(), tensi())
			require.NoError(t, err)
			vac, err := f.svc.AddVaccination(ctx, f.owner(), vaccine("BCG", "2024"))
			require.NoError(t, err)
			visit, err := f.svc.AddVisit(ctx, f.owner(), strokeVisit())
			require.NoError(t, err)
			f.setPlan(t, plan)

			check := func(name string, err error) {
				t.Helper()
				if plan == "free" {
					require.ErrorIs(t, err, errHealthRecords, name)
				} else {
					require.NotErrorIs(t, err, errHealthRecords, name)
				}
			}
			_, err = f.svc.MedicationPlans(ctx, f.owner())
			check("MedicationPlans", err)
			_, err = f.svc.MedicationPlans(ctx, f.caregiver())
			check("MedicationPlans caregiver", err)
			_, err = f.svc.AddMedicationPlan(ctx, f.owner(), tensi())
			check("AddMedicationPlan", err)
			_, err = f.svc.UpdateMedicationPlan(ctx, f.owner(), med.ID, tensi())
			check("UpdateMedicationPlan", err)
			_, err = f.svc.Vaccinations(ctx, f.owner())
			check("Vaccinations", err)
			_, err = f.svc.AddVaccination(ctx, f.owner(), vaccine("Polio", "2024"))
			check("AddVaccination", err)
			_, err = f.svc.UpdateVaccination(ctx, f.owner(), vac.ID, vaccine("BCG", "2023"))
			check("UpdateVaccination", err)
			_, err = f.svc.Visits(ctx, f.owner())
			check("Visits", err)
			_, err = f.svc.AddVisit(ctx, f.owner(), strokeVisit())
			check("AddVisit", err)
			_, err = f.svc.UpdateVisit(ctx, f.owner(), visit.ID, strokeVisit())
			check("UpdateVisit", err)
			f.svc.Files = media.NewDevPrivateStore()
			_, err = f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VaccinationID: vac.ID}, []byte("x"), "jpg")
			check("AddHealthFile", err)
			_, err = f.svc.RecordDose(ctx, f.caregiver(), service.RecordDoseInput{PlanID: med.ID, DueAt: time.Now(), Status: "given"})
			check("RecordDose", err)
			check("StopMedicationPlan", f.svc.StopMedicationPlan(ctx, f.owner(), med.ID))
			check("DeleteVaccination", f.svc.DeleteVaccination(ctx, f.owner(), vac.ID))
			check("DeleteVisit", f.svc.DeleteVisit(ctx, f.owner(), visit.ID))
		})
	}
}

func TestCard_FreeReturnsAllergiesAndContacts(t *testing.T) {
	ctx := context.Background()
	f := newHealthFixture(t)
	f.saveFullCard(t)
	f.setPlan(t, "free")
	for _, a := range []service.HealthActor{f.owner(), f.caregiver()} {
		c, err := f.svc.Card(ctx, a)
		require.NoError(t, err)
		require.True(t, c.Locked)
		require.Equal(t, fullCard().Allergies, c.Allergies)
		require.Equal(t, domain.AllergyStatusListed, c.AllergyStatus)
		require.Equal(t, fullCard().Contacts, c.Contacts)
		requireLockedFieldsEmpty(t, c)
	}
	f.setPlan(t, "starter")
	c, err := f.svc.Card(ctx, f.owner())
	require.NoError(t, err)
	require.False(t, c.Locked)
	require.Equal(t, "A", c.BloodType)
}

func TestSaveCard_FreeKeepsLockedFields(t *testing.T) {
	ctx := context.Background()
	f := newHealthFixture(t)
	saved := f.saveFullCard(t)
	f.setPlan(t, "free")

	in := service.HealthCard{
		AllergyStatus: domain.AllergyStatusListed,
		Allergies:     []service.Allergy{{Name: "Udang", Reaction: "gatal"}},
		Contacts:      []service.EmergencyContact{{Name: "Citra", Relation: "Cucu", Phone: "0814345678"}},
		BloodType:     "B", // a Free client cannot change it
	}
	out, err := f.svc.SaveCard(ctx, f.owner(), in, &saved.UpdatedAt)
	require.NoError(t, err)
	require.True(t, out.Locked)
	require.Equal(t, in.Allergies, out.Allergies)
	requireLockedFieldsEmpty(t, out)

	f.setPlan(t, "starter")
	c, err := f.svc.Card(ctx, f.owner())
	require.NoError(t, err)
	want := fullCard()
	want.Allergies = in.Allergies
	want.Contacts = in.Contacts
	require.Equal(t, want, c.HealthCard)
}

func TestSaveCard_FreeFirstCard(t *testing.T) {
	ctx := context.Background()
	f := newHealthFixture(t)
	f.setPlan(t, "free")
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	in := fullCard()
	out, err := f.svc.SaveCard(ctx, f.owner(), in, nil)
	require.NoError(t, err)
	require.Equal(t, in.Allergies, out.Allergies)
	require.Equal(t, in.Contacts, out.Contacts)
	requireLockedFieldsEmpty(t, out)

	f.setPlan(t, "starter")
	c, err := f.svc.Card(ctx, f.owner())
	require.NoError(t, err)
	require.Empty(t, c.BloodType, "fields sent on Free are not stored")
}

func TestOverview_FreeLocked(t *testing.T) {
	ctx := context.Background()
	f := newHealthFixture(t)
	f.saveFullCard(t)
	_, err := f.svc.AddVaccination(ctx, f.owner(), vaccine("BCG", "2024"))
	require.NoError(t, err)
	_, err = f.svc.AddVisit(ctx, f.owner(), strokeVisit())
	require.NoError(t, err)
	_, err = f.svc.AddMedicationPlan(ctx, f.owner(), tensi())
	require.NoError(t, err)
	f.setPlan(t, "free")

	ov, err := f.svc.Overview(ctx, f.owner())
	require.NoError(t, err)
	require.True(t, ov.HealthRecordsLocked)
	require.Zero(t, ov.VaccinationCount)
	require.Nil(t, ov.Visits)
	require.Equal(t, service.MedicationSummary{}, ov.Medication)
	require.Equal(t, fullCard().Allergies, ov.Allergies)

	f.setPlan(t, "starter")
	ov, err = f.svc.Overview(ctx, f.owner())
	require.NoError(t, err)
	require.False(t, ov.HealthRecordsLocked)
	require.EqualValues(t, 1, ov.VaccinationCount)
	require.NotNil(t, ov.Visits)
}

func TestHealthGate_UpgradeRestores(t *testing.T) {
	ctx := context.Background()
	f := newHealthFixture(t)
	f.setPlan(t, "free")
	_, err := f.svc.Vaccinations(ctx, f.owner())
	require.ErrorIs(t, err, errHealthRecords)
	f.setPlan(t, "starter")
	_, err = f.svc.Vaccinations(ctx, f.owner())
	require.NoError(t, err)
}

func TestHealthGate_UnknownPlanFailsOpen(t *testing.T) {
	ctx := context.Background()
	f := newHealthFixture(t)
	_, err := f.pool.Exec(ctx, `INSERT INTO plan_configs (plan, max_backfill_days) VALUES ('legacy', 1) ON CONFLICT DO NOTHING`)
	require.NoError(t, err)
	t.Cleanup(func() { _, _ = f.pool.Exec(context.Background(), `DELETE FROM plan_configs WHERE plan = 'legacy'`) })
	f.setPlan(t, "legacy")
	_, err = f.svc.Vaccinations(ctx, f.owner())
	require.NoError(t, err)
}

func TestRecipientQuota_ProOverCap(t *testing.T) {
	ctx := context.Background()
	f := newHealthFixture(t)
	f.setPlan(t, "pro")
	q := store.New(f.pool)
	require.NoError(t, service.CheckRecipientQuota(ctx, q, f.workspace), "1 of 10")

	// Eleven more, as a workspace that grew before the cap (trigger off).
	_, err := f.pool.Exec(ctx, `ALTER TABLE care_recipients DISABLE TRIGGER enforce_profile_limit`)
	require.NoError(t, err)
	for range 11 {
		_, err = f.pool.Exec(ctx, `INSERT INTO care_recipients (workspace_id, full_name, care_type) VALUES ($1,'Opa','elderly')`, f.workspace)
		require.NoError(t, err)
	}
	_, err = f.pool.Exec(ctx, `ALTER TABLE care_recipients ENABLE TRIGGER enforce_profile_limit`)
	require.NoError(t, err)

	require.ErrorIs(t, service.CheckRecipientQuota(ctx, q, f.workspace), service.ErrUpgradeRequired{Limit: "profile"})
	_, err = service.CreateRecipient(ctx, q, f.pool, f.workspace, f.ownerID, service.CreateRecipientInput{
		FullName: "Tante", CareType: domain.CareTypeElderly, EnabledModules: []domain.Module{domain.ModuleNote},
	})
	require.ErrorIs(t, err, service.ErrUpgradeRequired{Limit: "profile"})

	var active int
	require.NoError(t, f.pool.QueryRow(ctx, `SELECT count(*) FROM care_recipients WHERE workspace_id = $1 AND is_active`, f.workspace).Scan(&active))
	require.Equal(t, 12, active, "existing profiles are kept")
}

func TestUpgradeRequired_ProfileMessage(t *testing.T) {
	msg := service.ErrUpgradeRequired{Limit: "profile"}.Message()
	require.NotContains(t, msg, "Free plan")
	require.Contains(t, service.ErrUpgradeRequired{Limit: "health_records"}.Message(), "Starter plan")
}

// The seeded rows match domain.PlanLimits (the DB is the runtime authority).
func TestPlanConfigs_HealthRecordsAndProCap(t *testing.T) {
	f := newHealthFixture(t)
	rows, err := f.pool.Query(context.Background(),
		`SELECT plan, health_records, shifts, max_recipients FROM plan_configs WHERE plan IN ('free','starter','pro')`)
	require.NoError(t, err)
	records, shifts := map[string]bool{}, map[string]bool{}
	caps := map[string]*int{}
	for rows.Next() {
		var plan string
		var on, sh bool
		var max *int
		require.NoError(t, rows.Scan(&plan, &on, &sh, &max))
		records[plan], shifts[plan], caps[plan] = on, sh, max
	}
	require.NoError(t, rows.Err())
	require.Equal(t, map[string]bool{"free": false, "starter": true, "pro": true}, records)
	require.Equal(t, map[string]bool{"free": false, "starter": false, "pro": true}, shifts)
	require.NotNil(t, caps["pro"])
	require.Equal(t, 10, *caps["pro"])
}

// Free workspaces get no "Belum dicatat" rows or notifications; the same
// plan on Starter is swept as before.
func TestSweep_SkipsFreeWorkspaces(t *testing.T) {
	f, _, plan := doseFixture(t, "20:00")
	ctx := context.Background()
	due := mustTime(t, due20)
	f.setPlan(t, "free")
	_, err := service.SweepUnrecordedDoses(ctx, f.pool, due.Add(61*time.Minute))
	require.NoError(t, err)
	require.Empty(t, doseStatus(t, f, plan.ID, due))
	require.Zero(t, countNotifications(t, f, domain.NotificationMedicationUnrecorded))

	f.setPlan(t, "starter")
	_, err = service.SweepUnrecordedDoses(ctx, f.pool, due.Add(61*time.Minute))
	require.NoError(t, err)
	require.Equal(t, "unrecorded", doseStatus(t, f, plan.ID, due))
}

func TestCheckupSweep_SkipsFree(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	insertCheckup(t, f, "2027-01-08")
	f.setPlan(t, "free")
	_, err := service.SweepCheckupReminders(ctx, f.svc.Queries, at(t, "Asia/Jakarta", "2027-01-07 09:30"))
	require.NoError(t, err)
	require.Zero(t, countNotifications(t, f, domain.NotificationHealthVisitUpcoming))

	f.setPlan(t, "starter")
	_, err = service.SweepCheckupReminders(ctx, f.svc.Queries, at(t, "Asia/Jakarta", "2027-01-07 09:30"))
	require.NoError(t, err)
	require.NotZero(t, countNotifications(t, f, domain.NotificationHealthVisitUpcoming))
}

// Hari Ini shows nothing on Free, never an error.
func TestDoses_FreeReturnsEmpty(t *testing.T) {
	f, _, _ := doseFixture(t, "08:00", "20:00")
	ctx := context.Background()
	f.setPlan(t, "free")
	for _, a := range []service.HealthActor{f.owner(), f.caregiver()} {
		doses, err := f.svc.Doses(ctx, a, "")
		require.NoError(t, err)
		require.NotNil(t, doses)
		require.Empty(t, doses)
	}
	f.setPlan(t, "starter")
	doses, err := f.svc.Doses(ctx, f.owner(), "")
	require.NoError(t, err)
	require.NotEmpty(t, doses)
}

// A locked card keeps the JSON shape: lists are [], never null, so clients
// that read conditions.join keep working.
func TestCard_FreeKeepsArrayShape(t *testing.T) {
	ctx := context.Background()
	f := newHealthFixture(t)
	f.saveFullCard(t)
	f.setPlan(t, "free")
	c, err := f.svc.Card(ctx, f.owner())
	require.NoError(t, err)
	raw, err := json.Marshal(c)
	require.NoError(t, err)
	require.Contains(t, string(raw), `"conditions":[]`)
	require.Contains(t, string(raw), `"locked":true`)
}

// A sheet opened on Free and saved after an upgrade sends only allergies
// and contacts; the stored locked fields must survive (final review #1).
func TestSaveCardPartial_AfterUpgradeKeepsFields(t *testing.T) {
	ctx := context.Background()
	f := newHealthFixture(t)
	f.saveFullCard(t)
	f.setPlan(t, "free")
	trimmed, err := f.svc.Card(ctx, f.owner())
	require.NoError(t, err)

	f.setPlan(t, "starter")
	in := trimmed.HealthCard
	in.Allergies = []service.Allergy{{Name: "Udang", Reaction: "gatal"}}
	out, err := f.svc.SaveCardPartial(ctx, f.owner(), in, &trimmed.UpdatedAt)
	require.NoError(t, err)
	require.False(t, out.Locked, "Starter returns the full card")

	want := fullCard()
	want.Allergies = in.Allergies
	require.Equal(t, want, out.HealthCard)
}
