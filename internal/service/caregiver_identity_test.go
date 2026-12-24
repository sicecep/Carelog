package service_test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Login revamp §5.2: usernames on invites, claim without a phone, and the
// owner renaming a caregiver. Real Postgres, skipped without a database.

func uniqueUsername(prefix string) string {
	return fmt.Sprintf("%s.%d", prefix, time.Now().UnixNano()%1_000_000_000)
}

// makeOwnerWorkspace creates an owner and their workspace.
func makeOwnerWorkspace(t *testing.T, pool *pgxpool.Pool) (uuid.UUID, uuid.UUID, func()) {
	t.Helper()
	ctx := context.Background()
	ownerID, cleanOwner := makePhoneUser(t, pool, uniquePhone())
	var ws uuid.UUID
	require.NoError(t, pool.QueryRow(ctx,
		`INSERT INTO workspaces (name) VALUES ('Identity team') RETURNING id`).Scan(&ws))
	_, err := pool.Exec(ctx,
		`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1,$2,'owner')`, ws, ownerID)
	require.NoError(t, err)
	return ws, ownerID, func() {
		_, _ = pool.Exec(ctx, `DELETE FROM workspaces WHERE id=$1`, ws)
		cleanOwner()
	}
}

func deleteUserByUsername(pool *pgxpool.Pool, username string) {
	_, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE username=$1`, username)
}

func TestCreateInvitation_IdentifierRules(t *testing.T) {
	_, pool, done := pinTestDeps(t)
	defer done()
	q := store.New(pool)
	ws, ownerID, cleanup := makeOwnerWorkspace(t, pool)
	defer cleanup()
	ctx := context.Background()

	create := func(username, phone string) error {
		_, err := service.CreateInvitation(ctx, q, ws, ownerID, "owner",
			"Bu Sari", "", "caregiver", nil, username, phone)
		return err
	}

	var verr service.ErrValidation
	require.ErrorAs(t, create("", ""), &verr, "needs a phone or a username")
	require.NoError(t, create("", "081234567890"))
	require.ErrorAs(t, create("", "not a phone"), &verr, "a phone must be a phone")
	require.ErrorIs(t, create("admin", ""), service.ErrUsernameInvalid{})
	require.ErrorIs(t, create("x", ""), service.ErrUsernameInvalid{})

	taken := uniqueUsername("taken")
	takenID, cleanTaken := makePhoneUser(t, pool, uniquePhone())
	defer cleanTaken()
	_, err := pool.Exec(ctx, `UPDATE users SET username=$1 WHERE id=$2`, taken, takenID)
	require.NoError(t, err)
	require.ErrorIs(t, create(taken, ""), service.ErrUsernameTaken{})

	require.NoError(t, create(uniqueUsername("sari"), ""))
}

// A caregiver with no phone claims an invite that carries a username, then
// signs in with that username from another device.
func TestClaimInvitationWithPIN_UsernameOnly(t *testing.T) {
	deps, pool, done := pinTestDeps(t)
	defer done()
	q := store.New(pool)
	ws, ownerID, cleanup := makeOwnerWorkspace(t, pool)
	defer cleanup()
	ctx := context.Background()

	username := uniqueUsername("sari")
	defer deleteUserByUsername(pool, username)
	inv, err := service.CreateInvitation(ctx, q, ws, ownerID, "owner",
		"Bu Sari", "", "caregiver", nil, username, "")
	require.NoError(t, err)

	preview, err := service.PeekInvitation(ctx, q, inv.RawToken)
	require.NoError(t, err)
	require.Equal(t, username, preview.Username)

	res, err := service.ClaimInvitationWithPIN(ctx, q, pool, inv.RawToken, "", "284917", "Phone", "id")
	require.NoError(t, err)
	require.Equal(t, ws, res.WorkspaceID)

	user, err := q.GetUser(ctx, res.UserID)
	require.NoError(t, err)
	require.Equal(t, username, user.Username.String)
	require.False(t, user.Phone.Valid)
	require.Equal(t, "Bu Sari", user.FullName.String)

	login, err := deps.VerifyPINLogin(ctx, username, "284917", "", "Other phone")
	require.NoError(t, err)
	require.Equal(t, res.UserID, login.User.ID)
}

// An invite with neither a saved phone nor a username (made before the
// phone was saved) still needs the phone typed at claim.
func TestClaimInvitationWithPIN_PhoneRequiredWithoutUsername(t *testing.T) {
	_, pool, done := pinTestDeps(t)
	defer done()
	q := store.New(pool)
	ws, ownerID, cleanup := makeOwnerWorkspace(t, pool)
	defer cleanup()
	ctx := context.Background()

	inv, err := service.CreateInvitation(ctx, q, ws, ownerID, "owner",
		"Bu Sari", "", "caregiver", nil, "", "081234567890")
	require.NoError(t, err)
	_, err = pool.Exec(ctx, `UPDATE invitations SET invitee_phone = NULL WHERE id=$1`, inv.Invitation.ID)
	require.NoError(t, err)

	_, err = service.ClaimInvitationWithPIN(ctx, q, pool, inv.RawToken, "", "284917", "Phone", "id")
	var verr service.ErrValidation
	require.ErrorAs(t, err, &verr)

	// The refused claim did not consume the invite.
	_, err = service.PeekInvitation(ctx, q, inv.RawToken)
	require.NoError(t, err)
}

// A phone AND a username: the account gets both, so either signs in.
func TestClaimInvitationWithPIN_PhoneAndUsername(t *testing.T) {
	deps, pool, done := pinTestDeps(t)
	defer done()
	q := store.New(pool)
	ws, ownerID, cleanup := makeOwnerWorkspace(t, pool)
	defer cleanup()
	ctx := context.Background()

	username := uniqueUsername("sari")
	phone := uniquePhone()
	defer func() { _, _ = pool.Exec(ctx, `DELETE FROM users WHERE phone=$1`, phone) }()
	inv, err := service.CreateInvitation(ctx, q, ws, ownerID, "owner",
		"Bu Sari", "", "caregiver", nil, username, "081200000000")
	require.NoError(t, err)

	res, err := service.ClaimInvitationWithPIN(ctx, q, pool, inv.RawToken, phone, "284917", "Phone", "id")
	require.NoError(t, err)

	for _, ident := range []string{phone, username} {
		login, err := deps.VerifyPINLogin(ctx, ident, "284917", "", "Phone")
		require.NoError(t, err, "identifier %q", ident)
		require.Equal(t, res.UserID, login.User.ID)
	}
}

func TestSetMemberUsername(t *testing.T) {
	deps, pool, done := pinTestDeps(t)
	defer done()
	q := store.New(pool)
	ctx := context.Background()

	cgID, cleanCG := makePhoneUser(t, pool, uniquePhone())
	defer cleanCG()
	ws, ownerID, cleanTeam := makeTeam(t, pool, cgID)
	defer cleanTeam()
	_, err := deps.SetPIN(ctx, cgID, "284917", "Phone")
	require.NoError(t, err)

	newName := uniqueUsername("sari.pengasuh")
	set := func(caller uuid.UUID, role string, target uuid.UUID, name string) (string, error) {
		return service.SetMemberUsername(ctx, q, ws, target, name, caller, role)
	}

	_, err = set(cgID, "caregiver", cgID, newName)
	require.ErrorIs(t, err, service.ErrMemberNotOwner{})
	_, err = set(ownerID, "owner", cgID, "no")
	require.ErrorIs(t, err, service.ErrUsernameInvalid{})
	_, err = set(ownerID, "owner", uuid.New(), newName)
	var nf service.ErrNotFoundTyped
	require.ErrorAs(t, err, &nf)

	got, err := set(ownerID, "owner", cgID, "  "+newName+" ")
	require.NoError(t, err)
	require.Equal(t, newName, got)

	// The caregiver signs in with the new name and is told about it (D6).
	login, err := deps.VerifyPINLogin(ctx, newName, "284917", "", "Phone")
	require.NoError(t, err)
	require.Equal(t, cgID, login.User.ID)
	require.Contains(t, notificationTypes(t, pool, cgID), "username_changed")

	// Another member cannot take it.
	otherID, cleanOther := makePhoneUser(t, pool, uniquePhone())
	defer cleanOther()
	_, err = pool.Exec(ctx,
		`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1,$2,'caregiver')`, ws, otherID)
	require.NoError(t, err)
	_, err = set(ownerID, "owner", otherID, newName)
	require.ErrorIs(t, err, service.ErrUsernameTaken{})
}

// Invite flow v2: the recipients picked on the invite are assigned on claim;
// ids from another workspace or archived profiles are refused.
func TestInvitationRecipients_AssignedOnClaim(t *testing.T) {
	_, pool, done := pinTestDeps(t)
	defer done()
	q := store.New(pool)
	ws, ownerID, cleanup := makeOwnerWorkspace(t, pool)
	defer cleanup()
	otherWS, _, cleanupOther := makeOwnerWorkspace(t, pool)
	defer cleanupOther()
	ctx := context.Background()
	// Three recipients in one workspace: past the free plan's profile limit.
	_, err := pool.Exec(ctx, `UPDATE workspaces SET plan='pro' WHERE id=$1`, ws)
	require.NoError(t, err)

	recipient := func(workspace uuid.UUID, active bool) uuid.UUID {
		var id uuid.UUID
		require.NoError(t, pool.QueryRow(ctx,
			`INSERT INTO care_recipients (workspace_id, full_name, care_type, created_by, is_active)
			 VALUES ($1, 'Budi', 'child', $2, $3) RETURNING id`, workspace, ownerID, active).Scan(&id))
		return id
	}
	budi, siti := recipient(ws, true), recipient(ws, true)
	archived, foreign := recipient(ws, false), recipient(otherWS, true)

	create := func(ids ...uuid.UUID) (service.CreateInvitationResult, error) {
		return service.CreateInvitation(ctx, q, ws, ownerID, "owner",
			"Bu Sari", "", "caregiver", ids, uniqueUsername("sari"), "")
	}
	var verr service.ErrValidation
	_, err = create(budi, archived)
	require.ErrorAs(t, err, &verr, "archived recipient refused")
	_, err = create(foreign)
	require.ErrorAs(t, err, &verr, "other workspace refused")

	inv, err := create(budi, siti, budi)
	require.NoError(t, err)
	pending, err := q.ListPendingInvitations(ctx, ws)
	require.NoError(t, err)
	require.Len(t, pending, 1)
	require.ElementsMatch(t, []uuid.UUID{budi, siti}, pending[0].RecipientIds)

	// The claim page names the inviter (first name) and the recipients.
	_, err = pool.Exec(ctx, `UPDATE users SET full_name='Rina Pemilik' WHERE id=$1`, ownerID)
	require.NoError(t, err)
	preview, err := service.PeekInvitation(ctx, q, inv.RawToken)
	require.NoError(t, err)
	require.Equal(t, "Rina", preview.InviterFirstName)
	require.Len(t, preview.Recipients, 2)
	require.Equal(t, "Budi", preview.Recipients[0].Name)

	res, err := service.ClaimInvitationWithPIN(ctx, q, pool, inv.RawToken, "", "284917", "Phone", "id")
	require.NoError(t, err)
	defer func() { _, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, res.UserID) }()
	assigned, err := q.ListActiveRecipientIDsForCaregiver(ctx, store.ListActiveRecipientIDsForCaregiverParams{
		WorkspaceID: ws, CaregiverID: res.UserID,
	})
	require.NoError(t, err)
	require.ElementsMatch(t, []uuid.UUID{budi, siti}, assigned)
}

// A caregiver who claims with their phone is shown by the name the owner
// typed on the invite, not by the phone number (timeline, team, shifts).
// An account that already has a name keeps it.
func TestClaimInvitationWithPIN_PhoneSetsInviteeName(t *testing.T) {
	_, pool, done := pinTestDeps(t)
	defer done()
	q := store.New(pool)
	ws, ownerID, cleanup := makeOwnerWorkspace(t, pool)
	defer cleanup()
	ctx := context.Background()

	fullName := func(id uuid.UUID) *string {
		var name *string
		require.NoError(t, pool.QueryRow(ctx, `SELECT full_name FROM users WHERE id=$1`, id).Scan(&name))
		return name
	}

	t.Run("new account takes the invite name", func(t *testing.T) {
		phone := uniquePhone()
		defer func() { _, _ = pool.Exec(ctx, `DELETE FROM users WHERE phone=$1`, phone) }()
		inv, err := service.CreateInvitation(ctx, q, ws, ownerID, "owner", "Bu Sari", "", "caregiver", nil, "", phone)
		require.NoError(t, err)

		res, err := service.ClaimInvitationWithPIN(ctx, q, pool, inv.RawToken, phone, "284917", "Phone", "id")
		require.NoError(t, err)
		got := fullName(res.UserID)
		require.NotNil(t, got)
		require.Equal(t, "Bu Sari", *got)
	})

	t.Run("existing name is kept", func(t *testing.T) {
		phone := uniquePhone()
		existing, clean := makePhoneUser(t, pool, phone)
		defer clean()
		_, err := pool.Exec(ctx, `UPDATE users SET full_name='Sari Wulandari' WHERE id=$1`, existing)
		require.NoError(t, err)
		inv, err := service.CreateInvitation(ctx, q, ws, ownerID, "owner", "Bu Sari", "", "caregiver", nil, "", phone)
		require.NoError(t, err)

		res, err := service.ClaimInvitationWithPIN(ctx, q, pool, inv.RawToken, phone, "284917", "Phone", "id")
		require.NoError(t, err)
		require.Equal(t, existing, res.UserID)
		require.Equal(t, "Sari Wulandari", *fullName(res.UserID))
	})
}

// The phone the owner typed is saved on the invite: the claim page shows it
// masked, and a claim with no phone typed uses it. A typed phone wins. The
// saved number is wiped once the invite is claimed.
func TestClaimInvitationWithPIN_InvitePhone(t *testing.T) {
	deps, pool, done := pinTestDeps(t)
	defer done()
	q := store.New(pool)
	ws, ownerID, cleanup := makeOwnerWorkspace(t, pool)
	defer cleanup()
	ctx := context.Background()

	savedPhone := func(id uuid.UUID) *string {
		var p *string
		require.NoError(t, pool.QueryRow(ctx, `SELECT invitee_phone FROM invitations WHERE id=$1`, id).Scan(&p))
		return p
	}

	t.Run("preview masks it and the claim uses it", func(t *testing.T) {
		local := fmt.Sprintf("0812%08d", time.Now().UnixNano()%100_000_000)
		e164 := "+62" + local[1:]
		defer func() { _, _ = pool.Exec(ctx, `DELETE FROM users WHERE phone=$1`, e164) }()
		inv, err := service.CreateInvitation(ctx, q, ws, ownerID, "owner", "Bu Sari", "", "caregiver", nil, "", local)
		require.NoError(t, err)
		require.Equal(t, e164, *savedPhone(inv.Invitation.ID))

		preview, err := service.PeekInvitation(ctx, q, inv.RawToken)
		require.NoError(t, err)
		require.Equal(t, local[:4]+"-••••-"+local[len(local)-4:], preview.PhoneHint)

		res, err := service.ClaimInvitationWithPIN(ctx, q, pool, inv.RawToken, "", "284917", "Phone", "id")
		require.NoError(t, err)
		login, err := deps.VerifyPINLogin(ctx, local, "284917", "", "Phone")
		require.NoError(t, err)
		require.Equal(t, res.UserID, login.User.ID)
		require.Nil(t, savedPhone(inv.Invitation.ID), "wiped after the claim")
	})

	t.Run("a typed phone wins", func(t *testing.T) {
		typed := uniquePhone()
		defer func() { _, _ = pool.Exec(ctx, `DELETE FROM users WHERE phone=$1`, typed) }()
		inv, err := service.CreateInvitation(ctx, q, ws, ownerID, "owner", "Bu Sari", "", "caregiver", nil, "", "081299990000")
		require.NoError(t, err)

		res, err := service.ClaimInvitationWithPIN(ctx, q, pool, inv.RawToken, typed, "284917", "Phone", "id")
		require.NoError(t, err)
		var got string
		require.NoError(t, pool.QueryRow(ctx, `SELECT phone FROM users WHERE id=$1`, res.UserID).Scan(&got))
		require.Equal(t, typed, got)
	})

	t.Run("revoking wipes it", func(t *testing.T) {
		inv, err := service.CreateInvitation(ctx, q, ws, ownerID, "owner", "Bu Sari", "", "caregiver", nil, "", "081299990001")
		require.NoError(t, err)
		require.NoError(t, service.RevokeInvitation(ctx, q, ws, inv.Invitation.ID, "owner"))
		require.Nil(t, savedPhone(inv.Invitation.ID))
	})
}
