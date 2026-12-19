package service_test

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/service"
)

// Check-up reminders and the photo deletion outbox (HRC-004, RFC §21.6–21.7).
// Skipped without TEST_DATABASE_URL.

var quietLog = slog.New(slog.NewTextHandler(io.Discard, nil))

// insertCheckup stores a visit with a check-up date directly; the sweep never
// reads the encrypted details.
func insertCheckup(t *testing.T, f healthFixture, nextVisitOn string) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	require.NoError(t, f.pool.QueryRow(context.Background(),
		`INSERT INTO health_visits (id, workspace_id, recipient_id, visited_on, next_visit_on, details_enc, created_by)
		 VALUES (gen_random_uuid(), $1, $2, DATE '2027-01-01', $3::date, '\x00'::bytea, $4) RETURNING id`,
		f.workspace, f.recipient, nextVisitOn, f.ownerID).Scan(&id))
	return id
}

func at(t *testing.T, tz, local string) time.Time {
	t.Helper()
	loc, err := time.LoadLocation(tz)
	require.NoError(t, err)
	v, err := time.ParseInLocation("2006-01-02 15:04", local, loc)
	require.NoError(t, err)
	return v
}

func TestCheckupSubjectID(t *testing.T) {
	v := uuid.New()
	require.Equal(t, service.CheckupSubjectID(v, "2027-01-08"), service.CheckupSubjectID(v, "2027-01-08"))
	require.NotEqual(t, service.CheckupSubjectID(v, "2027-01-08"), service.CheckupSubjectID(v, "2027-01-09"))
	require.NotEqual(t, service.CheckupSubjectID(v, "2027-01-08"), service.CheckupSubjectID(uuid.New(), "2027-01-08"))
}

func TestSweepCheckupReminders(t *testing.T) {
	f := newHealthFixture(t)
	addOwner(t, f)
	ctx := context.Background()
	visit := insertCheckup(t, f, "2027-01-08")
	typ := domain.NotificationHealthVisitUpcoming

	n, err := service.SweepCheckupReminders(ctx, f.svc.Queries, at(t, "Asia/Jakarta", "2027-01-07 08:59"))
	require.NoError(t, err)
	require.Zero(t, n, "before 09.00 the day before")
	require.Zero(t, countNotifications(t, f, typ))

	n, err = service.SweepCheckupReminders(ctx, f.svc.Queries, at(t, "Asia/Jakarta", "2027-01-07 09:00"))
	require.NoError(t, err)
	require.Equal(t, 2, n)
	require.Equal(t, 2, countNotifications(t, f, typ), "one per owner")

	var payload string
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT payload::text FROM notifications WHERE workspace_id = $1 AND type = $2 LIMIT 1`,
		f.workspace, typ.String()).Scan(&payload))
	require.JSONEq(t, `{"recipient_id":"`+f.recipient.String()+`","recipient_name":"Oma","next_visit_on":"2027-01-08"}`, payload)
	require.NotContains(t, payload, "Kontrol")
	require.NotContains(t, payload, "dr.")

	n, err = service.SweepCheckupReminders(ctx, f.svc.Queries, at(t, "Asia/Jakarta", "2027-01-07 12:00"))
	require.NoError(t, err)
	require.Zero(t, n, "a second run adds nothing")
	require.Equal(t, 2, countNotifications(t, f, typ))

	_, err = f.pool.Exec(ctx, `UPDATE health_visits SET next_visit_on = DATE '2027-01-09' WHERE id = $1`, visit)
	require.NoError(t, err)
	n, err = service.SweepCheckupReminders(ctx, f.svc.Queries, at(t, "Asia/Jakarta", "2027-01-08 09:00"))
	require.NoError(t, err)
	require.Equal(t, 2, n, "a moved check-up is reminded again")
	var subjects int
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT count(DISTINCT subject_id) FROM notifications WHERE workspace_id = $1 AND type = $2`,
		f.workspace, typ.String()).Scan(&subjects))
	require.Equal(t, 2, subjects)
}

func TestSweepCheckupReminders_WorkspaceTimezone(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	_, err := f.pool.Exec(ctx, `UPDATE workspaces SET timezone = 'Asia/Jayapura' WHERE id = $1`, f.workspace)
	require.NoError(t, err)
	insertCheckup(t, f, "2027-01-08")

	n, err := service.SweepCheckupReminders(ctx, f.svc.Queries, time.Date(2027, 1, 7, 0, 30, 0, 0, time.UTC))
	require.NoError(t, err)
	require.Equal(t, 1, n, "09.30 in Jayapura is still 07.30 in Jakarta")
}

func TestSweepCheckupReminders_ArchivedRecipient(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	insertCheckup(t, f, "2027-01-08")
	_, err := f.pool.Exec(ctx, `UPDATE care_recipients SET is_active = false WHERE id = $1`, f.recipient)
	require.NoError(t, err)

	n, err := service.SweepCheckupReminders(ctx, f.svc.Queries, at(t, "Asia/Jakarta", "2027-01-07 09:00"))
	require.NoError(t, err)
	require.Zero(t, n)
	require.Zero(t, countNotifications(t, f, domain.NotificationHealthVisitUpcoming))
}

func queueDeletion(t *testing.T, f healthFixture, fileID, folder string, nextAttempt time.Time) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	require.NoError(t, f.pool.QueryRow(context.Background(),
		`INSERT INTO health_file_deletions (workspace_id, provider_file_id, folder_path, next_attempt_at)
		 VALUES ($1, NULLIF($2, ''), NULLIF($3, ''), $4) RETURNING id`,
		f.workspace, fileID, folder, nextAttempt).Scan(&id))
	return id
}

func TestSweepFileDeletions(t *testing.T) {
	f, files := filesFixture(t)
	ctx := context.Background()
	now := time.Now()
	queueDeletion(t, f, "file-a", "", now.Add(-time.Minute))
	queueDeletion(t, f, "", "/workspaces/x/health/", now.Add(-time.Minute))
	notDue := queueDeletion(t, f, "file-later", "", now.Add(time.Hour))

	n, err := service.SweepFileDeletions(ctx, f.pool, files, now, quietLog)
	require.NoError(t, err)
	require.Equal(t, 2, n)
	require.ElementsMatch(t, []string{"file-a", "/workspaces/x/health/"}, files.deleted)
	require.Equal(t, []string{"file-later"}, queuedFileIDs(t, f), "a row not yet due is skipped")

	_, err = f.pool.Exec(ctx, `UPDATE health_file_deletions SET next_attempt_at = $2 WHERE id = $1`, notDue, now.Add(-time.Minute))
	require.NoError(t, err)
	files.failDelete = errors.New("provider down")
	n, err = service.SweepFileDeletions(ctx, f.pool, files, now, quietLog)
	require.NoError(t, err, "a provider failure is retried, not returned")
	require.Zero(t, n)

	var attempts int
	var next time.Time
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT attempts, next_attempt_at FROM health_file_deletions WHERE id = $1`, notDue).Scan(&attempts, &next))
	require.Equal(t, 1, attempts)
	require.WithinDuration(t, now.Add(15*time.Minute), next, time.Second)
}

func TestFileDeletionBackoff(t *testing.T) {
	require.Equal(t, 15*time.Minute, service.FileDeletionBackoff(0))
	require.Equal(t, 30*time.Minute, service.FileDeletionBackoff(1))
	require.Equal(t, 8*time.Hour, service.FileDeletionBackoff(5))
	require.Equal(t, service.FileDeletionMaxBackoff, service.FileDeletionBackoff(7))
	require.Equal(t, service.FileDeletionMaxBackoff, service.FileDeletionBackoff(60), "never overflows")
}

func TestSweepFileDeletions_Concurrent(t *testing.T) {
	f, files := filesFixture(t)
	ctx := context.Background()
	now := time.Now()
	var want []string
	for i := 0; i < 20; i++ {
		id := uuid.NewString()
		want = append(want, id)
		queueDeletion(t, f, id, "", now.Add(-time.Minute))
	}

	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := service.SweepFileDeletions(ctx, f.pool, files, now, quietLog)
			require.NoError(t, err)
		}()
	}
	wg.Wait()

	got := append([]string(nil), files.deleted...)
	sort.Strings(got)
	sort.Strings(want)
	require.Equal(t, want, got, "each row reaches the store exactly once")
	require.Empty(t, queuedFileIDs(t, f))
}
