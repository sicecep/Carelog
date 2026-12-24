package service_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/healthcrypto"
	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Health card guarantees that live in SQL and in the cipher: tenant scoping,
// optimistic versions, encryption at rest. Skipped without TEST_DATABASE_URL.

func testCipher(t *testing.T) *healthcrypto.Cipher {
	t.Helper()
	b := make([]byte, 32)
	_, err := rand.Read(b)
	require.NoError(t, err)
	keys, err := healthcrypto.ParseKeys("t1:" + base64.StdEncoding.EncodeToString(b))
	require.NoError(t, err)
	c, err := healthcrypto.New(keys)
	require.NoError(t, err)
	return c
}

type healthFixture struct {
	svc         *service.HealthService
	pool        *pgxpool.Pool
	workspace   uuid.UUID
	ownerID     uuid.UUID
	caregiverID uuid.UUID
	recipient   uuid.UUID
}

func (f healthFixture) owner() service.HealthActor {
	return service.HealthActor{WorkspaceID: f.workspace, RecipientID: f.recipient, UserID: f.ownerID, Role: domain.RoleOwner}
}

func (f healthFixture) caregiver() service.HealthActor {
	return service.HealthActor{WorkspaceID: f.workspace, RecipientID: f.recipient, UserID: f.caregiverID, Role: domain.RoleCaregiver}
}

// newHealthFixture builds a workspace with an owner, a caregiver and one
// recipient, plus a HealthService with a fresh key.
func newHealthFixture(t *testing.T) healthFixture {
	t.Helper()
	_, pool, done := pinTestDeps(t)
	t.Cleanup(done)
	caregiverID, cleanCaregiver := makePhoneUser(t, pool, uniquePhone())
	ws, ownerID, cleanTeam := makeTeam(t, pool, caregiverID)
	t.Cleanup(func() { cleanTeam(); cleanCaregiver() })
	var rid uuid.UUID
	require.NoError(t, pool.QueryRow(context.Background(),
		`INSERT INTO care_recipients (workspace_id, full_name, care_type) VALUES ($1,'Oma','elderly') RETURNING id`,
		ws).Scan(&rid))
	// Health records are Starter and up; Free tests set the plan themselves.
	_, err := pool.Exec(context.Background(), `UPDATE workspaces SET plan = 'starter' WHERE id = $1`, ws)
	require.NoError(t, err)
	return healthFixture{
		svc:         &service.HealthService{Queries: store.New(pool), Pool: pool, Cipher: testCipher(t), Now: time.Now},
		pool:        pool,
		workspace:   ws,
		ownerID:     ownerID,
		caregiverID: caregiverID,
		recipient:   rid,
	}
}

func penicillinCard() service.HealthCard {
	return service.HealthCard{
		AllergyStatus: domain.AllergyStatusListed,
		Allergies:     []service.Allergy{{Name: "Penisilin", Reaction: "ruam"}},
	}
}

func TestHealthCard_RequiresConsent(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()

	_, err := f.svc.SaveCard(ctx, f.owner(), penicillinCard(), nil)
	require.ErrorIs(t, err, service.ErrHealthConsentRequired)

	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()), "accepting twice is fine")

	saved, err := f.svc.SaveCard(ctx, f.owner(), penicillinCard(), nil)
	require.NoError(t, err)
	require.Equal(t, "Penisilin", saved.Allergies[0].Name)
}

func TestHealthCard_StoredEncrypted(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	_, err := f.svc.SaveCard(ctx, f.owner(), penicillinCard(), nil)
	require.NoError(t, err)

	var raw []byte
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT details_enc FROM health_cards WHERE recipient_id=$1`, f.recipient).Scan(&raw))
	require.False(t, bytes.Contains(raw, []byte("Penisilin")))

	for _, actor := range []service.HealthActor{f.owner(), f.caregiver()} {
		card, err := f.svc.Card(ctx, actor)
		require.NoError(t, err)
		require.NotNil(t, card)
		require.Equal(t, "Penisilin", card.Allergies[0].Name)
	}
}

func TestHealthCard_NoneYet(t *testing.T) {
	f := newHealthFixture(t)
	card, err := f.svc.Card(context.Background(), f.owner())
	require.NoError(t, err)
	require.Nil(t, card)
}

func TestHealthCard_WrongKeyIsAnError(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	_, err := f.svc.SaveCard(ctx, f.owner(), penicillinCard(), nil)
	require.NoError(t, err)

	other := &service.HealthService{Queries: f.svc.Queries, Cipher: testCipher(t), Now: time.Now}
	_, err = other.Card(ctx, f.owner())
	require.ErrorIs(t, err, service.ErrHealthCardUnreadable)
	_, err = other.Overview(ctx, f.owner())
	require.ErrorIs(t, err, service.ErrHealthCardUnreadable, "never shows an empty card instead")
}

func TestHealthCard_SwappedRowIsAnError(t *testing.T) {
	a := newHealthFixture(t)
	b := newHealthFixture(t)
	b.svc.Cipher = a.svc.Cipher
	ctx := context.Background()
	for _, f := range []healthFixture{a, b} {
		require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
		_, err := f.svc.SaveCard(ctx, f.owner(), penicillinCard(), nil)
		require.NoError(t, err)
	}
	_, err := a.pool.Exec(ctx,
		`UPDATE health_cards SET details_enc=(SELECT details_enc FROM health_cards WHERE recipient_id=$1) WHERE recipient_id=$2`,
		a.recipient, b.recipient)
	require.NoError(t, err)

	_, err = b.svc.Card(ctx, b.owner())
	require.ErrorIs(t, err, service.ErrHealthCardUnreadable)
}

func TestHealthCard_ConflictingSave(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))

	first, err := f.svc.SaveCard(ctx, f.owner(), penicillinCard(), nil)
	require.NoError(t, err)
	_, err = f.svc.SaveCard(ctx, f.owner(), service.HealthCard{AllergyStatus: domain.AllergyStatusNone}, nil)
	require.ErrorIs(t, err, service.ErrHealthCardChanged, "two first saves")

	expected := first.UpdatedAt
	_, err = f.svc.SaveCard(ctx, f.owner(), service.HealthCard{AllergyStatus: domain.AllergyStatusUnknown}, &expected)
	require.NoError(t, err)
	_, err = f.svc.SaveCard(ctx, f.owner(), service.HealthCard{AllergyStatus: domain.AllergyStatusNone}, &expected)
	require.ErrorIs(t, err, service.ErrHealthCardChanged)

	card, err := f.svc.Card(ctx, f.owner())
	require.NoError(t, err)
	require.Equal(t, domain.AllergyStatusUnknown, card.AllergyStatus, "the first save stays")
}

func TestHealthCard_SaveReturnsItsOwnVersion(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))

	saved, err := f.svc.SaveCard(ctx, f.owner(), penicillinCard(), nil)
	require.NoError(t, err)
	var stored time.Time
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT updated_at FROM health_cards WHERE recipient_id=$1`, f.recipient).Scan(&stored))
	require.True(t, stored.Equal(saved.UpdatedAt))

	// The version survives a JSON round trip to the client and back.
	text, err := saved.UpdatedAt.MarshalText()
	require.NoError(t, err)
	var echoed time.Time
	require.NoError(t, echoed.UnmarshalText(text))

	next, err := f.svc.SaveCard(ctx, f.owner(), penicillinCard(), &echoed)
	require.NoError(t, err)
	_, err = f.svc.SaveCard(ctx, f.owner(), penicillinCard(), &next.UpdatedAt)
	require.NoError(t, err)
	_, err = f.svc.SaveCard(ctx, f.owner(), penicillinCard(), &next.UpdatedAt)
	require.ErrorIs(t, err, service.ErrHealthCardChanged)
}

func TestHealthOverview_OwnerContact(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()

	ov, err := f.svc.Overview(ctx, f.caregiver())
	require.NoError(t, err)
	require.NotNil(t, ov.Owner)
	require.NotEmpty(t, ov.Owner.Phone)
	require.True(t, ov.ConsentRequired)
	require.Nil(t, ov.CardUpdatedAt)
	require.Equal(t, domain.AllergyStatusUnknown, ov.AllergyStatus)
	require.NotNil(t, ov.Allergies)

	ov, err = f.svc.Overview(ctx, f.owner())
	require.NoError(t, err)
	require.Nil(t, ov.Owner, "an owner does not need their own phone")

	_, err = f.pool.Exec(ctx,
		`UPDATE users SET email='owner-'||id||'@test.invalid', phone=NULL WHERE id=$1`, f.ownerID)
	require.NoError(t, err)
	ov, err = f.svc.Overview(ctx, f.caregiver())
	require.NoError(t, err)
	require.Nil(t, ov.Owner, "no phone, nothing to call")
}

func TestHealthOverview_Summary(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	saved, err := f.svc.SaveCard(ctx, f.owner(), penicillinCard(), nil)
	require.NoError(t, err)

	ov, err := f.svc.Overview(ctx, f.caregiver())
	require.NoError(t, err)
	require.False(t, ov.ConsentRequired)
	require.NotNil(t, ov.CardUpdatedAt)
	require.True(t, ov.CardUpdatedAt.Equal(saved.UpdatedAt))
	require.Equal(t, domain.AllergyStatusListed, ov.AllergyStatus)
	require.Equal(t, "Penisilin", ov.Allergies[0].Name)
	require.Zero(t, ov.VaccinationCount)
}

func TestHealthCard_OtherWorkspace(t *testing.T) {
	a := newHealthFixture(t)
	b := newHealthFixture(t)
	ctx := context.Background()
	intruder := a.owner()
	intruder.RecipientID = b.recipient

	_, err := a.svc.Card(ctx, intruder)
	require.ErrorIs(t, err, service.ErrRecipientNotFound)
	_, err = a.svc.Overview(ctx, intruder)
	require.ErrorIs(t, err, service.ErrRecipientNotFound)
	require.ErrorIs(t, a.svc.AcceptConsent(ctx, intruder), service.ErrRecipientNotFound)
	_, err = a.svc.SaveCard(ctx, intruder, penicillinCard(), nil)
	require.ErrorIs(t, err, service.ErrRecipientNotFound)
}

func TestHealthCard_Archived(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	_, err := f.svc.SaveCard(ctx, f.owner(), penicillinCard(), nil)
	require.NoError(t, err)
	_, err = f.pool.Exec(ctx, `UPDATE care_recipients SET is_active=false WHERE id=$1`, f.recipient)
	require.NoError(t, err)

	card, err := f.svc.Card(ctx, f.owner())
	require.NoError(t, err)
	require.NotNil(t, card)
	_, err = f.svc.Overview(ctx, f.owner())
	require.NoError(t, err)

	_, err = f.svc.SaveCard(ctx, f.owner(), penicillinCard(), &card.UpdatedAt)
	require.ErrorIs(t, err, service.ErrRecipientNotFound)
	require.ErrorIs(t, f.svc.AcceptConsent(ctx, f.owner()), service.ErrRecipientNotFound)
}

func TestHealthService_RoleAndCipherChecksComeFirst(t *testing.T) {
	ctx := context.Background()
	actor := service.HealthActor{WorkspaceID: uuid.New(), RecipientID: uuid.New(), UserID: uuid.New(), Role: domain.RoleViewer}
	svc := &service.HealthService{} // nil Queries: any database call panics

	_, err := svc.Card(ctx, actor)
	require.ErrorIs(t, err, service.ErrHealthForbidden)
	_, err = svc.Overview(ctx, actor)
	require.ErrorIs(t, err, service.ErrHealthForbidden)

	actor.Role = domain.RoleCaregiver
	require.ErrorIs(t, svc.AcceptConsent(ctx, actor), service.ErrHealthForbidden)
	_, err = svc.SaveCard(ctx, actor, penicillinCard(), nil)
	require.ErrorIs(t, err, service.ErrHealthForbidden)

	actor.Role = domain.RoleOwner
	_, err = svc.Card(ctx, actor)
	require.ErrorIs(t, err, service.ErrHealthUnavailable)
	_, err = svc.SaveCard(ctx, actor, penicillinCard(), nil)
	require.ErrorIs(t, err, service.ErrHealthUnavailable)
}
