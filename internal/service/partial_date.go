package service

import (
	"errors"
	"time"

	"github.com/sicecep/carelog/internal/domain"
)

// minPartialYear rejects typos like "0202" that would otherwise parse.
const minPartialYear = 1900

const (
	layoutYear  = "2006"
	layoutMonth = "2006-01"
)

var errBadPartialDate = errors.New("must be YYYY, YYYY-MM or YYYY-MM-DD")

// PartialDate is a date known to the day, the month or only the year, for
// vaccines given long ago (PRD §6.12). Start is the first day of the period,
// at midnight UTC.
type PartialDate struct {
	Start     time.Time
	Precision domain.DatePrecision
}

// ParsePartialDate accepts exactly "2026", "2026-03" or "2026-03-14".
func ParsePartialDate(s string) (PartialDate, error) {
	var layout string
	var precision domain.DatePrecision
	switch len(s) {
	case len(layoutYear):
		layout, precision = layoutYear, domain.DatePrecisionYear
	case len(layoutMonth):
		layout, precision = layoutMonth, domain.DatePrecisionMonth
	case len(time.DateOnly):
		layout, precision = time.DateOnly, domain.DatePrecisionDay
	default:
		return PartialDate{}, errBadPartialDate
	}
	t, err := time.Parse(layout, s)
	if err != nil || t.Year() < minPartialYear {
		return PartialDate{}, errBadPartialDate
	}
	return PartialDate{Start: t, Precision: precision}, nil
}

// String formats the date at its own precision.
func (d PartialDate) String() string {
	switch d.Precision {
	case domain.DatePrecisionYear:
		return d.Start.Format(layoutYear)
	case domain.DatePrecisionMonth:
		return d.Start.Format(layoutMonth)
	default:
		return d.Start.Format(time.DateOnly)
	}
}

// End is the last day of the period.
func (d PartialDate) End() time.Time {
	switch d.Precision {
	case domain.DatePrecisionYear:
		return d.Start.AddDate(1, 0, -1)
	case domain.DatePrecisionMonth:
		return d.Start.AddDate(0, 1, -1)
	default:
		return d.Start
	}
}

// workspaceToday is the calendar day in the workspace's timezone, as
// midnight UTC so it compares directly with PartialDate.Start.
func workspaceToday(now time.Time, loc *time.Location) time.Time {
	y, m, d := now.In(loc).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

// validateGivenOn refuses a date that starts after today or ends before the
// recipient was born. A period containing either day is accepted.
func validateGivenOn(d PartialDate, dob *time.Time, today time.Time) *RecipientError {
	if d.Start.After(today) {
		return &RecipientError{Field: "given_on", Message: "cannot be in the future"}
	}
	if dob != nil && d.End().Before(*dob) {
		return &RecipientError{Field: "given_on", Message: "cannot be before the date of birth"}
	}
	return nil
}
