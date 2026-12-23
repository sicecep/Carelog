package service_test

import (
	"bytes"
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/service"
)

// Doctor visits (PRD §6.12 HRC-004). Skipped without TEST_DATABASE_URL.

func strokeVisit() service.VisitInput {
	return service.VisitInput{
		VisitedOn: time.Now().AddDate(0, 0, -26).Format("2006-01-02"),
		Reason:    "Kontrol pascastroke",
		Doctor:    "dr. Ratna, Sp.N",
		Result:    "Tekanan darah membaik.",
		Advice:    "Lanjut fisioterapi.",
	}
}

func TestVisits_RoundTrip(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))

	older := strokeVisit()
	older.VisitedOn = time.Now().AddDate(0, -2, 0).Format("2006-01-02")
	older.Reason = "Batuk dua minggu"
	_, err := f.svc.AddVisit(ctx, f.owner(), older)
	require.NoError(t, err)
	in := strokeVisit()
	in.NextVisitOn = time.Now().AddDate(0, 0, 4).Format("2006-01-02")
	added, err := f.svc.AddVisit(ctx, f.owner(), in)
	require.NoError(t, err)
	require.Equal(t, "Kontrol pascastroke", added.Reason)
	require.Empty(t, added.Files)

	var enc []byte
	require.NoError(t, f.pool.QueryRow(ctx, `SELECT details_enc FROM health_visits WHERE id = $1`, added.ID).Scan(&enc))
	require.False(t, bytes.Contains(enc, []byte("pascastroke")), "details are encrypted")

	list, err := f.svc.Visits(ctx, f.owner())
	require.NoError(t, err)
	require.Len(t, list, 2)
	require.Equal(t, added.ID, list[0].ID, "newest first")
	require.Equal(t, "dr. Ratna, Sp.N", list[0].Doctor)
	require.Equal(t, in.NextVisitOn, list[0].NextVisitOn)
	require.Equal(t, "Batuk dua minggu", list[1].Reason)

	in.Advice = "Kurangi garam."
	in.NextVisitOn = ""
	updated, err := f.svc.UpdateVisit(ctx, f.owner(), added.ID, in)
	require.NoError(t, err)
	require.Equal(t, "Kurangi garam.", updated.Advice)
	require.Empty(t, updated.NextVisitOn)

	require.NoError(t, f.svc.DeleteVisit(ctx, f.owner(), added.ID))
	require.ErrorIs(t, f.svc.DeleteVisit(ctx, f.owner(), added.ID), service.ErrVisitNotFound)
	list, err = f.svc.Visits(ctx, f.owner())
	require.NoError(t, err)
	require.Len(t, list, 1)
}

// A ciphertext moved to another visit must not open (RFC §21.4).
func TestVisits_SwappedCiphertext(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	a, err := f.svc.AddVisit(ctx, f.owner(), strokeVisit())
	require.NoError(t, err)
	b, err := f.svc.AddVisit(ctx, f.owner(), strokeVisit())
	require.NoError(t, err)
	_, err = f.pool.Exec(ctx,
		`UPDATE health_visits SET details_enc = (SELECT details_enc FROM health_visits WHERE id = $1) WHERE id = $2`, a.ID, b.ID)
	require.NoError(t, err)

	_, err = f.svc.Visits(ctx, f.owner())
	require.ErrorIs(t, err, service.ErrHealthVisitsUnreadable)
}

func TestVisits_Access(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()

	_, err := f.svc.AddVisit(ctx, f.owner(), strokeVisit())
	require.ErrorIs(t, err, service.ErrHealthConsentRequired, "consent first")
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	v, err := f.svc.AddVisit(ctx, f.owner(), strokeVisit())
	require.NoError(t, err)

	for _, actor := range []service.HealthActor{f.caregiver(), f.viewer()} {
		_, err := f.svc.Visits(ctx, actor)
		require.ErrorIs(t, err, service.ErrHealthForbidden)
		_, err = f.svc.AddVisit(ctx, actor, strokeVisit())
		require.ErrorIs(t, err, service.ErrHealthForbidden)
		_, err = f.svc.UpdateVisit(ctx, actor, v.ID, strokeVisit())
		require.ErrorIs(t, err, service.ErrHealthForbidden)
		require.ErrorIs(t, f.svc.DeleteVisit(ctx, actor, v.ID), service.ErrHealthForbidden)
	}

	_, err = f.pool.Exec(ctx, `UPDATE care_recipients SET is_active = false WHERE id = $1`, f.recipient)
	require.NoError(t, err)
	_, err = f.svc.AddVisit(ctx, f.owner(), strokeVisit())
	require.ErrorIs(t, err, service.ErrRecipientNotFound, "archived recipients take no writes")
}

func TestOverview_Visits(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))

	ov, err := f.svc.Overview(ctx, f.owner())
	require.NoError(t, err)
	require.Equal(t, &service.VisitSummary{Count: 0}, ov.Visits)

	past := strokeVisit()
	past.VisitedOn = time.Now().AddDate(0, -3, 0).Format("2006-01-02")
	past.NextVisitOn = time.Now().AddDate(0, 0, -5).Format("2006-01-02") // already behind
	_, err = f.svc.AddVisit(ctx, f.owner(), past)
	require.NoError(t, err)
	soon := strokeVisit()
	soon.NextVisitOn = time.Now().AddDate(0, 0, 4).Format("2006-01-02")
	_, err = f.svc.AddVisit(ctx, f.owner(), soon)
	require.NoError(t, err)
	later := strokeVisit()
	later.NextVisitOn = time.Now().AddDate(0, 1, 0).Format("2006-01-02")
	_, err = f.svc.AddVisit(ctx, f.owner(), later)
	require.NoError(t, err)

	ov, err = f.svc.Overview(ctx, f.owner())
	require.NoError(t, err)
	require.Equal(t, &service.VisitSummary{Count: 3, NextCheckupOn: soon.NextVisitOn}, ov.Visits)

	ov, err = f.svc.Overview(ctx, f.caregiver())
	require.NoError(t, err)
	require.Nil(t, ov.Visits, "caregivers do not learn about visits")
}
