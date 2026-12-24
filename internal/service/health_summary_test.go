package service

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestValidateSummaryRequest(t *testing.T) {
	today := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	starter := 90
	all := []string{"card", "medication", "visits", "vaccines", "charts"}
	for _, tc := range []struct {
		name     string
		req      SummaryRequest
		history  *int
		field    string // "" = valid
		sections []string
	}{
		{"30 days", SummaryRequest{From: "2026-11-25", To: "2026-12-24", Sections: all}, &starter, "", all},
		{"to after today", SummaryRequest{From: "2026-12-20", To: "2026-12-25", Sections: all}, &starter, "to", nil},
		{"from after to", SummaryRequest{From: "2026-12-21", To: "2026-12-20", Sections: all}, &starter, "from", nil},
		{"malformed from", SummaryRequest{From: "24-12-2026", To: "2026-12-24", Sections: all}, &starter, "from", nil},
		{"malformed to", SummaryRequest{From: "2026-12-01", To: "2026-13-01", Sections: all}, &starter, "to", nil},
		{"90 days on Starter", SummaryRequest{From: "2026-09-26", To: "2026-12-24", Sections: all}, &starter, "", all},
		{"91 days on Starter", SummaryRequest{From: "2026-09-25", To: "2026-12-24", Sections: all}, &starter, "from", nil},
		{"Starter cannot reach behind its history", SummaryRequest{From: "2025-11-01", To: "2025-11-30", Sections: all}, &starter, "from", nil},
		{"366 days on Pro", SummaryRequest{From: "2025-12-24", To: "2026-12-24", Sections: all}, nil, "", all},
		{"367 days on Pro", SummaryRequest{From: "2025-12-23", To: "2026-12-24", Sections: all}, nil, "from", nil},
		{"Pro reaches any year", SummaryRequest{From: "2020-01-01", To: "2020-03-01", Sections: all}, nil, "", all},
		{"unknown section", SummaryRequest{From: "2026-12-01", To: "2026-12-24", Sections: []string{"card", "notes"}}, nil, "sections", nil},
		{"no sections", SummaryRequest{From: "2026-12-01", To: "2026-12-24"}, nil, "sections", nil},
		{"duplicates collapse, order is canonical",
			SummaryRequest{From: "2026-12-01", To: "2026-12-24", Sections: []string{"charts", "card", "charts", "visits"}},
			nil, "", []string{"card", "visits", "charts"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			from, to, sections, errs := validateSummaryRequest(tc.req, today, tc.history)
			if tc.field != "" {
				require.NotEmpty(t, errs)
				require.Equal(t, tc.field, errs[0].Field)
				return
			}
			require.Empty(t, errs)
			require.Equal(t, tc.sections, sections)
			require.Equal(t, tc.req.From, from.Format(time.DateOnly))
			require.Equal(t, tc.req.To, to.Format(time.DateOnly))
		})
	}
}
