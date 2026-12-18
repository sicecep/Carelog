package service_test

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/service"
)

func fields(errs []service.RecipientError) []string {
	out := make([]string, 0, len(errs))
	for _, e := range errs {
		out = append(out, e.Field)
	}
	return out
}

func TestValidateHealthCard_TrimsAndDropsEmptyRows(t *testing.T) {
	card := service.HealthCard{
		AllergyStatus: domain.AllergyStatusListed,
		Allergies: []service.Allergy{
			{Name: "  Penisilin ", Reaction: " ruam "},
			{Name: "  ", Reaction: ""},
		},
		Conditions: []string{" Diabetes ", "", "  "},
		Contacts: []service.EmergencyContact{
			{Name: " Budi ", Relation: " anak ", Phone: " 0812 0000 0001 "},
			{},
		},
		OtherNotes: "  catatan  ",
	}
	require.Empty(t, service.ValidateHealthCard(&card))
	require.Equal(t, []service.Allergy{{Name: "Penisilin", Reaction: "ruam"}}, card.Allergies)
	require.Equal(t, []string{"Diabetes"}, card.Conditions)
	require.Len(t, card.Contacts, 1)
	require.Equal(t, "Budi", card.Contacts[0].Name)
	require.Equal(t, "0812 0000 0001", card.Contacts[0].Phone)
	require.Equal(t, "catatan", card.OtherNotes)
}

func TestValidateHealthCard_EmptyCardIsValid(t *testing.T) {
	card := service.HealthCard{AllergyStatus: domain.AllergyStatusUnknown}
	require.Empty(t, service.ValidateHealthCard(&card))
	require.NotNil(t, card.Allergies, "lists encode as [] not null")
	require.NotNil(t, card.Conditions)
	require.NotNil(t, card.Contacts)
}

func TestValidateHealthCard_Rejects(t *testing.T) {
	long := func(n int) string { return strings.Repeat("é", n) } // 2 bytes each
	allergies := func(n int) []service.Allergy {
		out := make([]service.Allergy, n)
		for i := range out {
			out[i] = service.Allergy{Name: "a"}
		}
		return out
	}
	tests := []struct {
		name  string
		card  service.HealthCard
		field string
	}{
		{"bad allergy status", service.HealthCard{AllergyStatus: "maybe"}, "allergy_status"},
		{"listed without allergies", service.HealthCard{AllergyStatus: domain.AllergyStatusListed}, "allergies"},
		{"none with allergies", service.HealthCard{AllergyStatus: domain.AllergyStatusNone, Allergies: allergies(1)}, "allergies"},
		{"unknown with allergies", service.HealthCard{AllergyStatus: domain.AllergyStatusUnknown, Allergies: allergies(1)}, "allergies"},
		{"allergy reaction without name", service.HealthCard{AllergyStatus: domain.AllergyStatusListed, Allergies: []service.Allergy{{Reaction: "gatal"}}}, "allergies[0].name"},
		{"too many allergies", service.HealthCard{AllergyStatus: domain.AllergyStatusListed, Allergies: allergies(domain.MaxAllergies + 1)}, "allergies"},
		{"allergy name too long", service.HealthCard{AllergyStatus: domain.AllergyStatusListed, Allergies: []service.Allergy{{Name: long(domain.HealthNameMax + 1)}}}, "allergies[0].name"},
		{"reaction too long", service.HealthCard{AllergyStatus: domain.AllergyStatusListed, Allergies: []service.Allergy{{Name: "a", Reaction: long(domain.HealthReactionMax + 1)}}}, "allergies[0].reaction"},
		{"too many conditions", service.HealthCard{Conditions: make21("x")}, "conditions"},
		{"condition too long", service.HealthCard{Conditions: []string{long(domain.HealthNameMax + 1)}}, "conditions[0]"},
		{"bad blood type", service.HealthCard{BloodType: "C"}, "blood_type"},
		{"bad rhesus", service.HealthCard{BloodType: "A", Rhesus: "plus"}, "rhesus"},
		{"rhesus without blood type", service.HealthCard{Rhesus: "positive"}, "rhesus"},
		{"contact without phone", service.HealthCard{Contacts: []service.EmergencyContact{{Name: "Budi"}}}, "contacts[0].phone"},
		{"contact without name", service.HealthCard{Contacts: []service.EmergencyContact{{Phone: "112"}}}, "contacts[0].name"},
		{"contact phone letters", service.HealthCard{Contacts: []service.EmergencyContact{{Name: "B", Phone: "abc"}}}, "contacts[0].phone"},
		{"contact phone parens", service.HealthCard{Contacts: []service.EmergencyContact{{Name: "B", Phone: "(("}}}, "contacts[0].phone"},
		{"too many contacts", service.HealthCard{Contacts: []service.EmergencyContact{{Name: "a", Phone: "112"}, {Name: "b", Phone: "112"}, {Name: "c", Phone: "112"}, {Name: "d", Phone: "112"}}}, "contacts"},
		{"doctor phone bad", service.HealthCard{Doctor: service.DoctorContact{Phone: "abc"}}, "doctor.phone"},
		{"doctor name too long", service.HealthCard{Doctor: service.DoctorContact{Name: long(domain.HealthNameMax + 1)}}, "doctor.name"},
		{"insurance too long", service.HealthCard{Insurance: service.Insurance{BPJSNumber: long(domain.HealthNameMax + 1)}}, "insurance.bpjs_number"},
		{"other notes too long", service.HealthCard{OtherNotes: long(domain.HealthOtherNotesMax + 1)}, "other_notes"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			card := tc.card
			require.Contains(t, fields(service.ValidateHealthCard(&card)), tc.field)
		})
	}
}

func make21(s string) []string {
	out := make([]string, domain.MaxConditions+1)
	for i := range out {
		out[i] = s
	}
	return out
}

// Limits count characters, not bytes: Indonesian names with accents or
// non-Latin scripts must get the full allowance.
func TestValidateHealthCard_LimitsCountCharacters(t *testing.T) {
	card := service.HealthCard{
		AllergyStatus: domain.AllergyStatusListed,
		Allergies:     []service.Allergy{{Name: strings.Repeat("é", domain.HealthNameMax)}},
		OtherNotes:    strings.Repeat("é", domain.HealthOtherNotesMax),
	}
	require.Empty(t, service.ValidateHealthCard(&card))
}

func TestValidateHealthCard_Phones(t *testing.T) {
	for _, phone := range []string{"112", "(031) 123-4567", "0812 0000 0001", "+62 812-0000-0001"} {
		card := service.HealthCard{Contacts: []service.EmergencyContact{{Name: "B", Phone: phone}}}
		require.Empty(t, service.ValidateHealthCard(&card), phone)
	}
	for _, phone := range []string{"abc", "((", "12", "1-2", "+", strings.Repeat("1", 21)} {
		card := service.HealthCard{Doctor: service.DoctorContact{Phone: phone}}
		require.Contains(t, fields(service.ValidateHealthCard(&card)), "doctor.phone", phone)
	}
}
