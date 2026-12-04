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
	// Regular logs file under the UTC day; a summary under the workspace day
	// (the day the Linimasa shows). They share a report when the two agree.
	jakarta, err := time.LoadLocation("Asia/Jakarta")
	require.NoError(t, err)
	now := time.Now()
	sameDay := now.UTC().Format("2006-01-02") == now.In(jakarta).Format("2006-01-02")
	for _, e := range summary {
		require.True(t, e.IsSummary, "summary entry %s", e.Category)
		if sameDay {
			require.Equal(t, regular.ReportID, e.ReportID, "the summary reused the caregiver's report")
		}
	}
}

func ptrTo[T any](v T) *T { return &v }
