package service_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/mail"
	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// An incident belongs to the workspace's day, the day the timeline shows its
// entries. 12.00 UTC on Dec 17 is 02.00 on Dec 18 in Kiritimati (UTC+14), and
// still Dec 17 in UTC and in Jakarta, so the test does not depend on the
// database session's timezone.
//
// Skipped automatically when TEST_DATABASE_URL/DATABASE_URL is unset.
func TestListIncidentsByRecipient_WorkspaceDay(t *testing.T) {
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
		 VALUES ($1, 'Eyang', 'elderly', '["note"]'::jsonb, $2) RETURNING id`,
		ws, ownerID).Scan(&recipientID))
	_, err := pool.Exec(ctx,
		`INSERT INTO incidents (workspace_id, recipient_id, reporter_id, type, severity, description, occurred_at)
		 VALUES ($1, $2, $3, 'fall', 'high', 'Jatuh di kamar mandi', '2026-12-17T12:00:00Z')`,
		ws, recipientID, cgID)
	require.NoError(t, err)

	day := func(s string) pgtype.Date {
		var d pgtype.Date
		require.NoError(t, d.Scan(s))
		return d
	}
	list := func(d string) int {
		rows, err := q.ListIncidentsByRecipient(ctx, store.ListIncidentsByRecipientParams{
			WorkspaceID: ws, RecipientID: recipientID, Day: day(d), Timezone: "Pacific/Kiritimati",
		})
		require.NoError(t, err)
		return len(rows)
	}
	require.Equal(t, 1, list("2026-12-18"))
	require.Equal(t, 0, list("2026-12-17"))
}

// A daily instruction saved without a date belongs to the workspace's day.
// Kiritimati (UTC+14) and Pago Pago (UTC-11) cover every hour between them.
func TestUpsertDailyNote_DefaultsToWorkspaceDay(t *testing.T) {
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
			note, err := service.UpsertParentNote(ctx, q, ws, recipientID, ownerID, service.ParentNoteInput{
				NoteType: "daily", Content: "Minum obat jam 8",
			})
			require.NoError(t, err)
			require.Contains(t, []string{service.LocalDay(before, loc), service.LocalDay(time.Now(), loc)},
				note.NoteDate.Time.Format("2006-01-02"))
		})
	}
}

// digestCapture records digest emails; the other Mailer methods are unused.
type digestCapture struct {
	mail.Mailer
	sent []mail.DigestEmailData
}

func (d *digestCapture) SendDailyDigest(_ context.Context, _ string, data mail.DigestEmailData) error {
	d.sent = append(d.sent, data)
	return nil
}

// The digest for Dec 18 lists a fall from 06.05 Jakarta time (23.05 UTC on
// Dec 17), at its local time.
func TestSendDailyDigests_IncidentsOnWorkspaceDay(t *testing.T) {
	_, pool, done := pinTestDeps(t)
	defer done()
	q := store.New(pool)
	ctx := context.Background()

	cgID, cleanCG := makePhoneUser(t, pool, uniquePhone())
	defer cleanCG()
	ws, ownerID, cleanTeam := makeTeam(t, pool, cgID)
	defer cleanTeam()
	_, err := pool.Exec(ctx, `UPDATE users SET email = $2, email_verified_at = now() WHERE id = $1`, ownerID, "digest-"+uuid.NewString()+"@carelog.test")
	require.NoError(t, err)

	var recipientID uuid.UUID
	require.NoError(t, pool.QueryRow(ctx,
		`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by)
		 VALUES ($1, 'Eyang', 'elderly', '["note"]'::jsonb, $2) RETURNING id`,
		ws, ownerID).Scan(&recipientID))
	_, err = pool.Exec(ctx,
		`INSERT INTO incidents (workspace_id, recipient_id, reporter_id, type, severity, description, occurred_at)
		 VALUES ($1, $2, $3, 'fall', 'high', 'Jatuh di kamar mandi', '2026-12-17T23:05:00Z')`,
		ws, recipientID, cgID)
	require.NoError(t, err)

	mailer := &digestCapture{}
	require.NoError(t, service.SendDailyDigests(ctx, q, mailer, "http://localhost", time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)))

	var found []mail.IncidentSummary
	for _, email := range mailer.sent {
		for _, r := range email.Recipients {
			if r.RecipientID == recipientID.String() {
				found = append(found, r.Incidents...)
			}
		}
	}
	require.Len(t, found, 1)
	require.Equal(t, "06:05", found[0].OccurredAt)
}
