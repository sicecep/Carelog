package service_test

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/service"
)

func vaccine(name, givenOn string) service.VaccinationInput {
	return service.VaccinationInput{VaccineName: name, GivenOn: givenOn}
}

func TestVaccinations_AccessRules(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()

	_, err := f.svc.AddVaccination(ctx, f.owner(), vaccine("BCG", "2024"))
	require.ErrorIs(t, err, service.ErrHealthConsentRequired)
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	v, err := f.svc.AddVaccination(ctx, f.owner(), vaccine("BCG", "2024"))
	require.NoError(t, err)

	list, err := f.svc.Vaccinations(ctx, f.caregiver())
	require.NoError(t, err)
	require.Len(t, list, 1)

	_, err = f.svc.AddVaccination(ctx, f.caregiver(), vaccine("Polio", "2024"))
	require.ErrorIs(t, err, service.ErrHealthForbidden)
	_, err = f.svc.UpdateVaccination(ctx, f.caregiver(), v.ID, vaccine("Polio", "2024"))
	require.ErrorIs(t, err, service.ErrHealthForbidden)
	require.ErrorIs(t, f.svc.DeleteVaccination(ctx, f.caregiver(), v.ID), service.ErrHealthForbidden)

	viewer := f.owner()
	viewer.Role = domain.RoleViewer
	_, err = f.svc.Vaccinations(ctx, viewer)
	require.ErrorIs(t, err, service.ErrHealthForbidden)
}

// Vaccines need no encryption key (RFC §21.4), so they work without one.
func TestVaccinations_WorkWithoutCipher(t *testing.T) {
	f := newHealthFixture(t)
	f.svc.Cipher = nil
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	_, err := f.svc.AddVaccination(ctx, f.owner(), vaccine("BCG", "2024"))
	require.NoError(t, err)
}

func TestVaccinations_NewestFirstKeepsPrecision(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	for _, d := range []string{"2024", "2026-03", "2025-02-02", "2026-09-14"} {
		_, err := f.svc.AddVaccination(ctx, f.owner(), vaccine("V "+d, d))
		require.NoError(t, err)
	}
	list, err := f.svc.Vaccinations(ctx, f.owner())
	require.NoError(t, err)
	var got []string
	for _, v := range list {
		got = append(got, v.GivenOn)
	}
	require.Equal(t, []string{"2026-09-14", "2026-03", "2025-02-02", "2024"}, got)
}

func TestVaccinations_Validation(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))

	for name, tc := range map[string]struct {
		in    service.VaccinationInput
		field string
	}{
		"empty name":      {vaccine("   ", "2024"), "vaccine_name"},
		"long name":       {vaccine(strings.Repeat("a", domain.HealthNameMax+1), "2024"), "vaccine_name"},
		"nul in name":     {vaccine("BC\x00G", "2024"), "vaccine_name"},
		"bad date":        {vaccine("BCG", "2024-13"), "given_on"},
		"future":          {vaccine("BCG", "2999"), "given_on"},
		"long dose label": {service.VaccinationInput{VaccineName: "BCG", GivenOn: "2024", DoseLabel: strings.Repeat("a", domain.VaccineDoseLabelMax+1)}, "dose_label"},
		"long place":      {service.VaccinationInput{VaccineName: "BCG", GivenOn: "2024", Place: strings.Repeat("a", domain.HealthNameMax+1)}, "place"},
		"long note":       {service.VaccinationInput{VaccineName: "BCG", GivenOn: "2024", Note: strings.Repeat("a", domain.VaccineNoteMax+1)}, "note"},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := f.svc.AddVaccination(ctx, f.owner(), tc.in)
			var verr service.ErrValidation
			require.ErrorAs(t, err, &verr)
			require.Len(t, verr.Errors, 1)
			require.Equal(t, tc.field, verr.Errors[0].Field)
		})
	}

	v, err := f.svc.AddVaccination(ctx, f.owner(), service.VaccinationInput{
		VaccineName: "  Vaksin buatan sendiri ", GivenOn: "2024", DoseLabel: " ke-2 ", Place: " Puskesmas ", Note: " ok ",
	})
	require.NoError(t, err, "names outside the suggestions are fine")
	require.Equal(t, service.VaccinationInput{
		VaccineName: "Vaksin buatan sendiri", GivenOn: "2024", DoseLabel: "ke-2", Place: "Puskesmas", Note: "ok",
	}, v.VaccinationInput)
}

func TestVaccinations_BeforeBirthRefused(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	_, err := f.pool.Exec(ctx, `UPDATE care_recipients SET date_of_birth='2020-06-15' WHERE id=$1`, f.recipient)
	require.NoError(t, err)

	_, err = f.svc.AddVaccination(ctx, f.owner(), vaccine("BCG", "2019"))
	var verr service.ErrValidation
	require.ErrorAs(t, err, &verr)
	require.Equal(t, "given_on", verr.Errors[0].Field)
	_, err = f.svc.AddVaccination(ctx, f.owner(), vaccine("BCG", "2020"))
	require.NoError(t, err)
}

func TestVaccinations_Limit(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	_, err := f.pool.Exec(ctx,
		`INSERT INTO vaccinations (workspace_id, recipient_id, vaccine_name, given_on)
		 SELECT $1, $2, 'V' || g, DATE '2020-01-01' FROM generate_series(1, $3::int) g`,
		f.workspace, f.recipient, domain.MaxVaccinations)
	require.NoError(t, err)

	_, err = f.svc.AddVaccination(ctx, f.owner(), vaccine("One more", "2024"))
	var verr service.ErrValidation
	require.ErrorAs(t, err, &verr)
	require.Equal(t, "vaccinations", verr.Errors[0].Field)
}

func TestVaccinations_EditAndDelete(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	v, err := f.svc.AddVaccination(ctx, f.owner(), vaccine("BCG", "2024"))
	require.NoError(t, err)

	edited, err := f.svc.UpdateVaccination(ctx, f.owner(), v.ID, vaccine("BCG", "2024-05-01"))
	require.NoError(t, err)
	require.Equal(t, "2024-05-01", edited.GivenOn)

	_, err = f.svc.UpdateVaccination(ctx, f.owner(), uuid.New(), vaccine("BCG", "2024"))
	require.ErrorIs(t, err, service.ErrVaccinationNotFound)
	require.ErrorIs(t, f.svc.DeleteVaccination(ctx, f.owner(), uuid.New()), service.ErrVaccinationNotFound)

	require.NoError(t, f.svc.DeleteVaccination(ctx, f.owner(), v.ID))
	list, err := f.svc.Vaccinations(ctx, f.owner())
	require.NoError(t, err)
	require.Empty(t, list)
}

// A vaccination ID only works with its own recipient and workspace.
func TestVaccinations_ScopedToRecipient(t *testing.T) {
	a := newHealthFixture(t)
	b := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, a.svc.AcceptConsent(ctx, a.owner()))
	v, err := a.svc.AddVaccination(ctx, a.owner(), vaccine("BCG", "2024"))
	require.NoError(t, err)

	// Another recipient in the same workspace, with consent.
	sibling := a.owner()
	require.NoError(t, a.pool.QueryRow(ctx,
		`INSERT INTO care_recipients (workspace_id, full_name, care_type) VALUES ($1,'Opa','elderly') RETURNING id`,
		a.workspace).Scan(&sibling.RecipientID))
	require.NoError(t, a.svc.AcceptConsent(ctx, sibling))
	_, err = a.svc.UpdateVaccination(ctx, sibling, v.ID, vaccine("Hacked", "2024"))
	require.ErrorIs(t, err, service.ErrVaccinationNotFound)
	require.ErrorIs(t, a.svc.DeleteVaccination(ctx, sibling, v.ID), service.ErrVaccinationNotFound)

	// An owner of another workspace naming a's recipient.
	intruder := b.owner()
	intruder.RecipientID = a.recipient
	_, err = b.svc.UpdateVaccination(ctx, intruder, v.ID, vaccine("Hacked", "2024"))
	require.ErrorIs(t, err, service.ErrRecipientNotFound)
	require.ErrorIs(t, b.svc.DeleteVaccination(ctx, intruder, v.ID), service.ErrRecipientNotFound)
	_, err = b.svc.Vaccinations(ctx, intruder)
	require.ErrorIs(t, err, service.ErrRecipientNotFound)

	list, err := a.svc.Vaccinations(ctx, a.owner())
	require.NoError(t, err)
	require.Len(t, list, 1)
	require.Equal(t, "BCG", list[0].VaccineName, "nothing changed")
}

func TestVaccinations_Archived(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))
	v, err := f.svc.AddVaccination(ctx, f.owner(), vaccine("BCG", "2024"))
	require.NoError(t, err)
	_, err = f.pool.Exec(ctx, `UPDATE care_recipients SET is_active=false WHERE id=$1`, f.recipient)
	require.NoError(t, err)

	list, err := f.svc.Vaccinations(ctx, f.owner())
	require.NoError(t, err)
	require.Len(t, list, 1, "history stays readable")

	_, err = f.svc.AddVaccination(ctx, f.owner(), vaccine("Polio", "2024"))
	require.ErrorIs(t, err, service.ErrRecipientNotFound)
	_, err = f.svc.UpdateVaccination(ctx, f.owner(), v.ID, vaccine("Polio", "2024"))
	require.ErrorIs(t, err, service.ErrRecipientNotFound)
	require.ErrorIs(t, f.svc.DeleteVaccination(ctx, f.owner(), v.ID), service.ErrRecipientNotFound)
}
