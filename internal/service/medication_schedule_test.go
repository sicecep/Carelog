package service

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

func utc(t *testing.T, s string) time.Time {
	t.Helper()
	v, err := time.Parse(time.RFC3339, s)
	require.NoError(t, err)
	return v
}

func everyDay() []int { return []int{1, 2, 3, 4, 5, 6, 7} }

func TestDueDoses(t *testing.T) {
	jakarta := mustLoc(t, "Asia/Jakarta")
	jayapura := mustLoc(t, "Asia/Jayapura")
	a, b := uuid.New(), uuid.New()
	longAgo := utc(t, "2026-01-01T00:00:00Z")
	noon := utc(t, "2026-12-18T05:00:00Z")  // 12.00 Jakarta
	tenAM := utc(t, "2026-12-18T03:00:00Z") // 10.00 Jakarta
	dayStart, dayEnd, err := LocalDayBounds("2026-12-18", jakarta)
	require.NoError(t, err)

	type due struct {
		plan uuid.UUID
		at   string
	}
	tests := []struct {
		name     string
		plans    []PlanWindow
		from, to time.Time
		loc      *time.Location
		want     []due
	}{
		{
			name:  "every day at 07.00 and 19.00",
			plans: []PlanWindow{{PlanID: a, Times: []string{"07:00", "19:00"}, Weekdays: everyDay(), EffectiveFrom: longAgo}},
			from:  dayStart, to: dayEnd, loc: jakarta,
			want: []due{{a, "2026-12-18T00:00:00Z"}, {a, "2026-12-18T12:00:00Z"}},
		},
		{
			name:  "Monday, Wednesday and Friday over a week",
			plans: []PlanWindow{{PlanID: a, Times: []string{"08:00"}, Weekdays: []int{1, 3, 5}, EffectiveFrom: longAgo}},
			from:  utc(t, "2026-12-13T17:00:00Z"), to: utc(t, "2026-12-20T17:00:00Z"), loc: jakarta, // Mon 14 to Sun 20
			want: []due{{a, "2026-12-14T01:00:00Z"}, {a, "2026-12-16T01:00:00Z"}, {a, "2026-12-18T01:00:00Z"}},
		},
		{
			name:  "a plan starting at 10.00 skips the morning dose",
			plans: []PlanWindow{{PlanID: a, Times: []string{"07:00", "19:00"}, Weekdays: everyDay(), EffectiveFrom: tenAM}},
			from:  dayStart, to: dayEnd, loc: jakarta,
			want: []due{{a, "2026-12-18T12:00:00Z"}},
		},
		{
			name: "a plan replaced at noon",
			plans: []PlanWindow{
				{PlanID: a, Times: []string{"07:00", "19:00"}, Weekdays: everyDay(), EffectiveFrom: longAgo, EffectiveUntil: &noon},
				{PlanID: b, Times: []string{"13:00", "19:00"}, Weekdays: everyDay(), EffectiveFrom: noon},
			},
			from: dayStart, to: dayEnd, loc: jakarta,
			want: []due{{a, "2026-12-18T00:00:00Z"}, {b, "2026-12-18T06:00:00Z"}, {b, "2026-12-18T12:00:00Z"}},
		},
		{
			name: "ends today",
			plans: []PlanWindow{{PlanID: a, Times: []string{"07:00"}, Weekdays: everyDay(), EffectiveFrom: longAgo,
				EndsOn: &civilDate{2026, time.December, 18}}},
			from: dayStart, to: dayEnd.Add(24 * time.Hour), loc: jakarta,
			want: []due{{a, "2026-12-18T00:00:00Z"}},
		},
		{
			name:  "Jayapura 07.00 is 22.00 UTC the day before",
			plans: []PlanWindow{{PlanID: a, Times: []string{"07:00"}, Weekdays: everyDay(), EffectiveFrom: longAgo}},
			from:  utc(t, "2026-12-17T15:00:00Z"), to: utc(t, "2026-12-18T15:00:00Z"), loc: jayapura,
			want: []due{{a, "2026-12-17T22:00:00Z"}},
		},
		{
			name:  "from is inclusive, to is exclusive",
			plans: []PlanWindow{{PlanID: a, Times: []string{"07:00", "19:00"}, Weekdays: everyDay(), EffectiveFrom: longAgo}},
			from:  utc(t, "2026-12-18T00:00:00Z"), to: utc(t, "2026-12-18T12:00:00Z"), loc: jakarta,
			want: []due{{a, "2026-12-18T00:00:00Z"}},
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := DueDoses(tc.plans, tc.from, tc.to, tc.loc)
			var gotDue []due
			for _, d := range got {
				gotDue = append(gotDue, due{d.PlanID, d.DueAt.UTC().Format(time.RFC3339)})
			}
			require.Equal(t, tc.want, gotDue)
		})
	}
}

func TestIsDueDose(t *testing.T) {
	jakarta := mustLoc(t, "Asia/Jakarta")
	noon := utc(t, "2026-12-18T05:00:00Z")
	plan := PlanWindow{PlanID: uuid.New(), Times: []string{"07:00", "19:00"}, Weekdays: []int{1, 3, 5},
		EffectiveFrom: utc(t, "2026-12-01T00:00:00Z"), EffectiveUntil: &noon}

	require.True(t, IsDueDose(plan, utc(t, "2026-12-18T00:00:00Z"), jakarta), "Friday 07.00")
	require.False(t, IsDueDose(plan, utc(t, "2026-12-18T00:01:00Z"), jakarta), "one minute off")
	require.False(t, IsDueDose(plan, utc(t, "2026-12-17T00:00:00Z"), jakarta), "Thursday")
	require.False(t, IsDueDose(plan, utc(t, "2026-12-18T12:00:00Z"), jakarta), "after the plan closed")
	require.False(t, IsDueDose(plan, utc(t, "2026-11-30T00:00:00Z"), jakarta), "before the plan started")
}

func TestLocalDayBounds(t *testing.T) {
	start, end, err := LocalDayBounds("2026-12-18", mustLoc(t, "Asia/Jakarta"))
	require.NoError(t, err)
	require.Equal(t, "2026-12-17T17:00:00Z", start.UTC().Format(time.RFC3339))
	require.Equal(t, "2026-12-18T17:00:00Z", end.UTC().Format(time.RFC3339))
	_, _, err = LocalDayBounds("2026-13-01", time.UTC)
	require.Error(t, err)
}
