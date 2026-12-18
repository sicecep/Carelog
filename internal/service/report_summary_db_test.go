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

// Day-end summary entries carry is_summary (count and note entries alike);
// a regular log does not — also when the summary reuses the caregiver's
// existing report for the day, which is why the flag lives on the entry.
//
// Skipped automatically when TEST_DATABASE_URL/DATABASE_URL is unset.
func TestSubmitDaySummary_MarksEntries(t *testing.T) {
	_, pool, done := pinTestDeps(t)
	defer done()
	q := store.New(pool)
	ctx := context.Background()

	cgID, cleanCG := makePhoneUser(t, pool, uniquePhone())
	defer cleanCG()
	ws, ownerID, cleanTeam := makeTeam(t, pool, cgID)
	defer cleanTeam()

	var recipientID uuid.UUID
	require.NoError(t, pool.QueryRow(ctx,
		`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by)
		 VALUES ($1, 'Aisyah', 'child', '["meal","diaper","note"]'::jsonb, $2) RETURNING id`,
		ws, ownerID).Scan(&recipientID))

	regular, err := service.AddEntry(ctx, q, pool, ws, recipientID, cgID,
		service.AddEntryInput{Category: domain.LogCategoryNote, ValueText: ptrTo("Tidur nyenyak")}, "")
	require.NoError(t, err)
	require.False(t, regular.IsSummary, "a regular log is not a summary entry")

	note := "Rewel sore"
	summary, err := service.SubmitDaySummary(ctx, q, pool, ws, recipientID, cgID, service.SubmitDaySummaryInput{
		Items: []service.DaySummaryItem{
			{Category: domain.LogCategoryMeal, Subcategory: ptrTo(domain.LogSubcategory("snack")), Count: 2},
			{Category: domain.LogCategoryDiaper, Subcategory: ptrTo(domain.LogSubcategory("wet")), Count: 1},
		},
		Note: &note,
	})
	require.NoError(t, err)
	require.Len(t, summary, 4, "one entry per repeat, plus the note")
	// Regular logs and summaries both file under the workspace day, so the
	// summary reuses the caregiver's report.
	for _, e := range summary {
		require.True(t, e.IsSummary, "summary entry %s", e.Category)
		require.Equal(t, regular.ReportID, e.ReportID, "the summary reused the caregiver's report")
	}
}

// A regular entry files under the workspace's day, not the UTC day. Kiritimati
// (UTC+14) and Pago Pago (UTC-11) cover every hour between them: at any moment
// at least one of them is on a different calendar day from UTC.
func TestAddEntry_UsesWorkspaceDay(t *testing.T) {
	_, pool, done := pinTestDeps(t)
	defer done()
	q := store.New(pool)
	ctx := context.Background()

	cgID, cleanCG := makePhoneUser(t, pool, uniquePhone())
	defer cleanCG()
	ws, ownerID, cleanTeam := makeTeam(t, pool, cgID)
	defer cleanTeam()

	var recipientID uuid.UUID
	require.NoError(t, pool.QueryRow(ctx,
		`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by)
		 VALUES ($1, 'Aisyah', 'child', '["note"]'::jsonb, $2) RETURNING id`,
		ws, ownerID).Scan(&recipientID))

	for _, tz := range []string{"Pacific/Kiritimati", "Pacific/Pago_Pago"} {
		t.Run(tz, func(t *testing.T) {
			_, err := pool.Exec(ctx, `UPDATE workspaces SET timezone = $2 WHERE id = $1`, ws, tz)
			require.NoError(t, err)
			loc, err := time.LoadLocation(tz)
			require.NoError(t, err)

			before := time.Now()
			entry, err := service.AddEntry(ctx, q, pool, ws, recipientID, cgID,
				service.AddEntryInput{Category: domain.LogCategoryNote, ValueText: ptrTo("Tidur nyenyak")}, "")
			require.NoError(t, err)
			after := time.Now()

			var reportDate time.Time
			require.NoError(t, pool.QueryRow(ctx, `SELECT report_date FROM daily_reports WHERE id = $1`, entry.ReportID).Scan(&reportDate))
			require.Contains(t, []string{service.LocalDay(before, loc), service.LocalDay(after, loc)}, reportDate.Format("2006-01-02"))

			// The timeline's default date is the same day.
			today, err := service.TodayInWorkspace(ctx, q, ws)
			require.NoError(t, err)
			require.Contains(t, []string{service.LocalDay(before, loc), service.LocalDay(time.Now(), loc)}, today)
		})
	}
}

func ptrTo[T any](v T) *T { return &v }
