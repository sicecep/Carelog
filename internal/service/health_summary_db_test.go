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

// The doctor summary (PRD §6.12 HRC-006, RFC §21.8). Skipped without
// TEST_DATABASE_URL.

var allSummarySections = []string{"card", "medication", "visits", "vaccines", "charts"}

// last30 is a 30-day period ending today in Jakarta.
func (f healthFixture) last30(t *testing.T, sections ...string) service.SummaryRequest {
	if len(sections) == 0 {
		sections = allSummarySections
	}
	return service.SummaryRequest{From: f.workspaceDay(t, -29), To: f.workspaceDay(t, 0), Sections: sections}
}

// insertPlan adds a medication plan version effective over [from, until).
func (f healthFixture) insertPlan(t *testing.T, times string, from time.Time, until *time.Time, replaces *uuid.UUID) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	require.NoError(t, f.pool.QueryRow(context.Background(),
		`INSERT INTO medication_plans (workspace_id, recipient_id, name, dose_text, times, effective_from, effective_until, replaces_id)
		 VALUES ($1, $2, 'Amlodipin', '5 mg', $3::time[], $4, $5, $6) RETURNING id`,
		f.workspace, f.recipient, times, from, until, replaces).Scan(&id))
	return id
}

func (f healthFixture) insertDose(t *testing.T, plan uuid.UUID, due time.Time, status string) {
	t.Helper()
	var entry *uuid.UUID
	if status != "unrecorded" {
		id := f.insertVital(t, "medication_given", due, `{}`)
		_, err := f.pool.Exec(context.Background(), `UPDATE report_entries SET category = 'medication' WHERE id = $1`, id)
		require.NoError(t, err)
		entry = &id
	}
	_, err := f.pool.Exec(context.Background(),
		`INSERT INTO medication_doses (workspace_id, recipient_id, plan_id, due_at, status, entry_id) VALUES ($1, $2, $3, $4, $5, $6)`,
		f.workspace, f.recipient, plan, due, status, entry)
	require.NoError(t, err)
}

func visitOn(day string) service.VisitInput {
	v := strokeVisit()
	v.VisitedOn = day
	return v
}

// otherKey is the same service under another encryption key.
func (f healthFixture) otherKey(t *testing.T) *service.HealthService {
	return &service.HealthService{Queries: store.New(f.pool), Pool: f.pool, Cipher: testCipher(t), Now: time.Now}
}

func TestSummary(t *testing.T) {
	ctx := context.Background()

	t.Run("plan and role", func(t *testing.T) {
		f := chartFixture(t, "free")
		_, err := f.svc.Summary(ctx, f.owner(), f.last30(t))
		require.ErrorIs(t, err, service.ErrUpgradeRequired{Limit: "health_summary"})
		f.setPlan(t, "starter")
		for _, a := range []service.HealthActor{f.caregiver(), f.viewer()} {
			_, err := f.svc.Summary(ctx, a, f.last30(t))
			require.ErrorIs(t, err, service.ErrHealthForbidden)
		}
		_, err = f.svc.Summary(ctx, f.owner(), service.SummaryRequest{From: f.workspaceDay(t, -119), To: f.workspaceDay(t, 0), Sections: allSummarySections})
		var verr service.ErrValidation
		require.ErrorAs(t, err, &verr)
		require.Equal(t, "from", verr.Errors[0].Field)
	})

	t.Run("every section filled", func(t *testing.T) {
		f := chartFixture(t, "starter")
		owner := f.owner()
		require.NoError(t, f.svc.AcceptConsent(ctx, owner))
		card := penicillinCard()
		card.Conditions = []string{"Hipertensi"}
		card.BloodType, card.Rhesus = "O", "positive"
		card.Insurance.BPJSNumber = "0001234567890"
		_, err := f.svc.SaveCard(ctx, owner, card, nil)
		require.NoError(t, err)

		now := time.Now()
		old := now.AddDate(0, 0, -20)
		switched := now.AddDate(0, 0, -10)
		a := f.insertPlan(t, "{07:00}", old, &switched, nil)
		b := f.insertPlan(t, "{07:00,19:00}", switched, nil, &a)
		f.insertDose(t, a, now.AddDate(0, 0, -40), "given") // before the period
		f.insertDose(t, a, now.AddDate(0, 0, -15), "given")
		f.insertDose(t, a, now.AddDate(0, 0, -12), "refused")
		f.insertDose(t, b, now.AddDate(0, 0, -5), "skipped")
		f.insertDose(t, b, now.AddDate(0, 0, -3), "unrecorded")

		inside, err := f.svc.AddVisit(ctx, owner, visitOn(f.workspaceDay(t, -5)))
		require.NoError(t, err)
		_, err = f.svc.AddVisit(ctx, owner, visitOn(f.workspaceDay(t, -60)))
		require.NoError(t, err)
		_, err = f.svc.AddVaccination(ctx, owner, service.VaccinationInput{VaccineName: "Influenza", GivenOn: "2025-03"})
		require.NoError(t, err)
		bp := f.insertVital(t, "blood_pressure", jakartaDaysAgo(3, 8, 0), `{"systolic":134,"diastolic":82}`)
		f.insertVital(t, "blood_pressure", jakartaDaysAgo(40, 8, 0), `{"systolic":150,"diastolic":95}`)

		sum, err := f.svc.Summary(ctx, owner, f.last30(t))
		require.NoError(t, err)
		require.Equal(t, "Oma", sum.Recipient.Name)
		require.Nil(t, sum.Recipient.AgeYears)
		require.Equal(t, f.workspaceDay(t, 0), sum.CreatedOn)
		require.Equal(t, allSummarySections, sum.Sections)

		require.NotNil(t, sum.Card)
		require.Equal(t, domain.AllergyStatusListed, sum.Card.AllergyStatus)
		require.Equal(t, "Penisilin", sum.Card.Allergies[0].Name)
		require.Equal(t, []string{"Hipertensi"}, sum.Card.Conditions)
		require.Equal(t, "O", sum.Card.BloodType)
		require.Nil(t, sum.Card.Insurance, "insurance only when asked")

		require.Equal(t, []service.SummaryMedication{{
			Name: "Amlodipin", DoseText: "5 mg", Times: []string{"07.00", "19.00"},
			Given: 1, RefusedOrSkipped: 2, Unrecorded: 1,
		}}, sum.Medication)

		require.Len(t, sum.Visits, 1)
		require.Equal(t, inside.ID, sum.Visits[0].ID)
		require.Equal(t, "Kontrol pascastroke", sum.Visits[0].Reason)

		require.Len(t, sum.Vaccines, 1)
		require.Equal(t, "2025-03", sum.Vaccines[0].GivenOn)

		require.Len(t, sum.Charts, 1)
		require.Equal(t, domain.ChartMetricBloodPressure, sum.Charts[0].Metric)
		require.Len(t, sum.Charts[0].Points, 1)
		require.Equal(t, bp, sum.Charts[0].Points[0].ID)

		req := f.last30(t, "card")
		req.Insurance = true
		sum, err = f.svc.Summary(ctx, owner, req)
		require.NoError(t, err)
		require.Equal(t, []string{"card"}, sum.Sections)
		require.NotNil(t, sum.Card.Insurance)
		require.Equal(t, "0001234567890", sum.Card.Insurance.BPJSNumber)
		require.Nil(t, sum.Medication)
		require.Nil(t, sum.Visits)
		require.Nil(t, sum.Vaccines)
		require.Nil(t, sum.Charts)
	})

	t.Run("an empty recipient has every section, empty", func(t *testing.T) {
		f := chartFixture(t, "pro")
		req := f.last30(t)
		req.Insurance = true
		sum, err := f.svc.Summary(ctx, f.owner(), req)
		require.NoError(t, err)
		require.Equal(t, domain.AllergyStatusUnknown, sum.Card.AllergyStatus)
		require.Equal(t, &service.Insurance{}, sum.Card.Insurance, "asked for, so present and empty")
		require.NotNil(t, sum.Card.Allergies)
		require.NotNil(t, sum.Medication)
		require.Empty(t, sum.Medication)
		require.NotNil(t, sum.Visits)
		require.Empty(t, sum.Visits)
		require.NotNil(t, sum.Vaccines)
		require.Empty(t, sum.Vaccines)
		require.NotNil(t, sum.Charts)
		require.Empty(t, sum.Charts)
	})

	t.Run("an unreadable card fails the summary", func(t *testing.T) {
		f := chartFixture(t, "pro")
		require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
		_, err := f.otherKey(t).SaveCard(ctx, f.owner(), penicillinCard(), nil)
		require.NoError(t, err)
		_, err = f.svc.Summary(ctx, f.owner(), f.last30(t))
		require.ErrorIs(t, err, service.ErrHealthCardUnreadable)
	})

	t.Run("an unreadable visit fails the summary", func(t *testing.T) {
		f := chartFixture(t, "pro")
		require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
		_, err := f.otherKey(t).AddVisit(ctx, f.owner(), visitOn(f.workspaceDay(t, -2)))
		require.NoError(t, err)
		_, err = f.svc.Summary(ctx, f.owner(), f.last30(t))
		require.ErrorIs(t, err, service.ErrHealthVisitsUnreadable)
	})

	t.Run("age in workspace time", func(t *testing.T) {
		f := chartFixture(t, "pro")
		setDOB := func(sql string) {
			_, err := f.pool.Exec(ctx, `UPDATE care_recipients SET date_of_birth = `+sql+` WHERE id = $1`, f.recipient)
			require.NoError(t, err)
		}
		setDOB(`((now() AT TIME ZONE 'Asia/Jakarta')::date - interval '80 years')::date`)
		sum, err := f.svc.Summary(ctx, f.owner(), f.last30(t, "charts"))
		require.NoError(t, err)
		require.Equal(t, 80, *sum.Recipient.AgeYears, "birthday today")
		setDOB(`((now() AT TIME ZONE 'Asia/Jakarta')::date - interval '80 years')::date + 1`)
		sum, err = f.svc.Summary(ctx, f.owner(), f.last30(t, "charts"))
		require.NoError(t, err)
		require.Equal(t, 79, *sum.Recipient.AgeYears, "birthday tomorrow")
	})
}
