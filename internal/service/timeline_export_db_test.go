package service_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

const exportTZ = "Asia/Jakarta"

// exportDay is a pgtype.Date for "YYYY-MM-DD".
func exportDay(t *testing.T, s string) pgtype.Date {
	t.Helper()
	var d pgtype.Date
	require.NoError(t, d.Scan(s))
	return d
}

// wib is a wall-clock time in Jakarta.
func wib(t *testing.T, s string) time.Time {
	t.Helper()
	loc, err := time.LoadLocation(exportTZ)
	require.NoError(t, err)
	at, err := time.ParseInLocation("2006-01-02 15:04", s, loc)
	require.NoError(t, err)
	return at
}

// seedExportEntry files one note entry by the fixture's phone-only caregiver
// on reportDate at the given time.
func (f healthFixture) seedExportEntry(t *testing.T, reportDate string, at time.Time, text string) {
	t.Helper()
	ctx := context.Background()
	var report uuid.UUID
	require.NoError(t, f.pool.QueryRow(ctx,
		`INSERT INTO daily_reports (workspace_id, recipient_id, report_date, contributor_id, contributor_role)
		 VALUES ($1, $2, $3::date, $4, 'caregiver')
		 ON CONFLICT (recipient_id, report_date, contributor_id) DO UPDATE SET updated_at = now()
		 RETURNING id`,
		f.workspace, f.recipient, reportDate, f.caregiverID).Scan(&report))
	_, err := f.pool.Exec(ctx,
		`INSERT INTO report_entries (report_id, category, value_text, photo_urls, occurred_at)
		 VALUES ($1, 'note', $2, '{}', $3)`, report, text, at)
	require.NoError(t, err)
}

func (f healthFixture) seedExportIncident(t *testing.T, at time.Time, text string) {
	t.Helper()
	_, err := f.pool.Exec(context.Background(),
		`INSERT INTO incidents (workspace_id, recipient_id, reporter_id, type, severity, description, occurred_at)
		 VALUES ($1, $2, $3, 'fall', 'high', $4, $5)`,
		f.workspace, f.recipient, f.caregiverID, text, at)
	require.NoError(t, err)
}

func (f healthFixture) seedExportShift(t *testing.T, in time.Time) {
	t.Helper()
	_, err := f.pool.Exec(context.Background(),
		`INSERT INTO shifts (workspace_id, caregiver_id, checked_in_at, checked_out_at) VALUES ($1, $2, $3, $4)`,
		f.workspace, f.caregiverID, in, in.Add(time.Hour))
	require.NoError(t, err)
}

// The range queries behind the Linimasa PDF: workspace-local day bounds, and
// names that never fall back to a phone number. Skipped without
// TEST_DATABASE_URL.
func TestTimelineExportRangeQueries(t *testing.T) {
	f := newHealthFixture(t)
	q := store.New(f.pool)
	ctx := context.Background()
	from, to := exportDay(t, "2026-12-01"), exportDay(t, "2026-12-07")

	f.seedExportEntry(t, "2026-11-30", wib(t, "2026-11-30 23:50"), "before")
	f.seedExportEntry(t, "2026-12-07", wib(t, "2026-12-07 23:30"), "last")
	f.seedExportEntry(t, "2026-12-08", wib(t, "2026-12-08 00:10"), "after")
	f.seedExportIncident(t, wib(t, "2026-12-07 23:30"), "Jatuh di kamar, masih di rentang")
	f.seedExportIncident(t, wib(t, "2026-12-08 00:10"), "Jatuh di luar rentang tanggal")
	f.seedExportShift(t, wib(t, "2026-12-01 00:30"))
	f.seedExportShift(t, wib(t, "2026-12-08 00:10"))

	entries, err := q.ListReportEntriesForRecipientRange(ctx, store.ListReportEntriesForRecipientRangeParams{
		WorkspaceID: f.workspace, RecipientID: f.recipient, FromDay: from, ToDay: to,
	})
	require.NoError(t, err)
	require.Len(t, entries, 1)
	require.Equal(t, "last", entries[0].ValueText.String)
	require.False(t, entries[0].ContributorName.Valid, "a phone-only caregiver has no name, never the phone")

	incidents, err := q.ListIncidentsForRecipientRange(ctx, store.ListIncidentsForRecipientRangeParams{
		WorkspaceID: f.workspace, RecipientID: f.recipient, Timezone: exportTZ, FromDay: from, ToDay: to,
	})
	require.NoError(t, err)
	require.Len(t, incidents, 1)
	require.Equal(t, "Jatuh di kamar, masih di rentang", incidents[0].Description)
	require.False(t, incidents[0].ReporterName.Valid)

	shifts, err := q.ListShiftsForWorkspaceRange(ctx, store.ListShiftsForWorkspaceRangeParams{
		WorkspaceID: f.workspace, Timezone: exportTZ, FromDay: from, ToDay: to,
	})
	require.NoError(t, err)
	require.Len(t, shifts, 1)
	require.False(t, shifts[0].CaregiverName.Valid)
}

func (f healthFixture) setExportPlan(t *testing.T, plan string) {
	t.Helper()
	_, err := f.pool.Exec(context.Background(),
		`UPDATE workspaces SET plan = $2, timezone = $3 WHERE id = $1`, f.workspace, plan, exportTZ)
	require.NoError(t, err)
}

func TestBuildTimelineExport(t *testing.T) {
	ctx := context.Background()
	now := wib(t, "2026-12-24 10:00")
	req := service.TimelineExportRequest{From: "2026-12-01", To: "2026-12-03"}

	t.Run("caregivers cannot export", func(t *testing.T) {
		f := newHealthFixture(t)
		f.setExportPlan(t, "starter")
		_, err := service.BuildTimelineExport(ctx, store.New(f.pool), service.TimelineExportActor{
			WorkspaceID: f.workspace, RecipientID: f.recipient, UserID: f.caregiverID, Role: domain.RoleCaregiver,
		}, req, now)
		require.ErrorIs(t, err, service.ErrNotOwner{})
	})
	t.Run("Free needs an upgrade", func(t *testing.T) {
		f := newHealthFixture(t)
		f.setExportPlan(t, "free")
		_, err := service.BuildTimelineExport(ctx, store.New(f.pool), service.TimelineExportActor{
			WorkspaceID: f.workspace, RecipientID: f.recipient, UserID: f.ownerID, Role: domain.RoleOwner,
		}, service.TimelineExportRequest{From: "2026-12-20", To: "2026-12-22"}, now)
		require.ErrorIs(t, err, service.ErrUpgradeRequired{Limit: "timeline_export"})
	})
	t.Run("another workspace's recipient is not found", func(t *testing.T) {
		f, other := newHealthFixture(t), newHealthFixture(t)
		f.setExportPlan(t, "starter")
		_, err := service.BuildTimelineExport(ctx, store.New(f.pool), service.TimelineExportActor{
			WorkspaceID: f.workspace, RecipientID: other.recipient, UserID: f.ownerID, Role: domain.RoleOwner,
		}, req, now)
		require.ErrorIs(t, err, service.ErrRecipientNotFound)
	})
	t.Run("every day is listed, empty ones too", func(t *testing.T) {
		f := newHealthFixture(t)
		f.setExportPlan(t, "starter")
		f.seedExportEntry(t, "2026-12-02", wib(t, "2026-12-02 07:10"), "Habis setengah")
		got, err := service.BuildTimelineExport(ctx, store.New(f.pool), service.TimelineExportActor{
			WorkspaceID: f.workspace, RecipientID: f.recipient, UserID: f.ownerID, Role: domain.RoleOwner,
		}, req, now)
		require.NoError(t, err)
		require.Len(t, got.Days, 3)
		require.Empty(t, got.Days[0].Groups)
		require.Equal(t, 1, got.Days[1].EntryCount)
		require.Len(t, got.Days[1].Groups, 1)
		require.Empty(t, got.Days[2].Groups)
		require.Equal(t, "2026-12-24", got.CreatedOn.Format("2006-01-02"))
		require.Equal(t, "id", got.Locale)
	})
}
