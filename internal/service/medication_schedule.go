package service

import (
	"fmt"
	"slices"
	"sort"
	"time"

	"github.com/google/uuid"
)

// Which medication doses are due (RFC §21.7). Doses are computed from the
// plans on demand and never stored ahead of time, so a plan change never
// leaves stale future rows behind.

// civilDate is a calendar day with no time or zone.
type civilDate struct {
	Y int
	M time.Month
	D int
}

func civilOf(t time.Time) civilDate {
	y, m, d := t.Date()
	return civilDate{y, m, d}
}

func (c civilDate) after(o civilDate) bool {
	if c.Y != o.Y {
		return c.Y > o.Y
	}
	if c.M != o.M {
		return c.M > o.M
	}
	return c.D > o.D
}

// PlanWindow is the part of a plan that decides when its doses fall.
type PlanWindow struct {
	PlanID         uuid.UUID
	Times          []string   // "HH:MM", local
	Weekdays       []int      // ISO, Monday = 1
	EffectiveFrom  time.Time  // inclusive
	EffectiveUntil *time.Time // exclusive; nil while open
	EndsOn         *civilDate // inclusive, local; nil for no end
}

// DueDose is one scheduled dose of a plan.
type DueDose struct {
	PlanID uuid.UUID
	DueAt  time.Time
}

// isoWeekday maps Go's Sunday = 0 to ISO's Sunday = 7.
func isoWeekday(t time.Time) int {
	if wd := int(t.Weekday()); wd != 0 {
		return wd
	}
	return 7
}

// inWindow reports whether a dose at at, on local day day, belongs to p.
func (p PlanWindow) inWindow(at time.Time, day civilDate) bool {
	if at.Before(p.EffectiveFrom) {
		return false
	}
	if p.EffectiveUntil != nil && !at.Before(*p.EffectiveUntil) {
		return false
	}
	return p.EndsOn == nil || !day.after(*p.EndsOn)
}

// doseTimesOn lists p's doses on one local day, ignoring the window.
func (p PlanWindow) doseTimesOn(day civilDate, loc *time.Location) []time.Time {
	midnight := time.Date(day.Y, day.M, day.D, 0, 0, 0, 0, loc)
	if !slices.Contains(p.Weekdays, isoWeekday(midnight)) {
		return nil
	}
	out := make([]time.Time, 0, len(p.Times))
	for _, hhmm := range p.Times {
		h, m, err := parseHHMM(hhmm)
		if err != nil {
			continue // validated on save; a bad stored value yields no dose
		}
		out = append(out, time.Date(day.Y, day.M, day.D, h, m, 0, 0, loc))
	}
	return out
}

// DueDoses lists doses with from <= DueAt < to, sorted by DueAt then PlanID.
func DueDoses(plans []PlanWindow, from, to time.Time, loc *time.Location) []DueDose {
	var out []DueDose
	// Start a day early: a local day can begin before from in UTC.
	first := civilOf(from.In(loc).AddDate(0, 0, -1))
	last := civilOf(to.In(loc))
	for _, p := range plans {
		for d := first; !d.after(last); d = civilOf(time.Date(d.Y, d.M, d.D+1, 12, 0, 0, 0, loc)) {
			for _, at := range p.doseTimesOn(d, loc) {
				if at.Before(from) || !at.Before(to) || !p.inWindow(at, d) {
					continue
				}
				out = append(out, DueDose{PlanID: p.PlanID, DueAt: at})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].DueAt.Equal(out[j].DueAt) {
			return out[i].DueAt.Before(out[j].DueAt)
		}
		return out[i].PlanID.String() < out[j].PlanID.String()
	})
	return out
}

// IsDueDose reports whether dueAt is exactly one of p's doses.
func IsDueDose(p PlanWindow, dueAt time.Time, loc *time.Location) bool {
	day := civilOf(dueAt.In(loc))
	for _, at := range p.doseTimesOn(day, loc) {
		if at.Equal(dueAt) {
			return p.inWindow(at, day)
		}
	}
	return false
}

// LocalDayBounds is [start, end) of a "YYYY-MM-DD" day in loc.
func LocalDayBounds(day string, loc *time.Location) (start, end time.Time, err error) {
	d, err := time.ParseInLocation(dayLayout, day, loc)
	if err != nil {
		return time.Time{}, time.Time{}, fmt.Errorf("parse day %q: %w", day, err)
	}
	return d, d.AddDate(0, 0, 1), nil
}

// parseHHMM reads a 24-hour "HH:MM" time.
func parseHHMM(s string) (hour, minute int, err error) {
	t, err := time.Parse("15:04", s)
	if err != nil || len(s) != len("15:04") {
		return 0, 0, fmt.Errorf("invalid time %q", s)
	}
	return t.Hour(), t.Minute(), nil
}
