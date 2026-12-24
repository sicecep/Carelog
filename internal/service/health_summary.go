package service

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/sicecep/carelog/internal/domain"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Summary sections, in the order the page prints them (PRD §6.12 HRC-006).
const (
	SummarySectionCard       = "card"
	SummarySectionMedication = "medication"
	SummarySectionVisits     = "visits"
	SummarySectionVaccines   = "vaccines"
	SummarySectionCharts     = "charts"
)

var summarySections = []string{
	SummarySectionCard, SummarySectionMedication, SummarySectionVisits, SummarySectionVaccines, SummarySectionCharts,
}

// maxSummaryDays caps a period on plans without a history limit (Pro).
// Plans with a limit cap it at their history window.
const maxSummaryDays = 366

// SummaryRequest is what the owner picks on the summary form.
type SummaryRequest struct {
	From, To  string // "YYYY-MM-DD", workspace days, inclusive
	Sections  []string
	Insurance bool
}

// SummaryRecipient is the page header.
type SummaryRecipient struct {
	Name     string `json:"name"`
	AgeYears *int   `json:"age_years"`
}

// SummaryCard is the part of the health card a doctor needs. Insurance is
// set only when the owner asks for it.
type SummaryCard struct {
	AllergyStatus domain.AllergyStatus `json:"allergy_status"`
	Allergies     []Allergy            `json:"allergies"`
	Conditions    []string             `json:"conditions"`
	BloodType     string               `json:"blood_type"`
	Rhesus        string               `json:"rhesus"`
	Insurance     *Insurance           `json:"insurance"`
}

// SummaryMedication is one medicine and dose across its plan versions.
type SummaryMedication struct {
	Name             string   `json:"name"`
	DoseText         string   `json:"dose_text"`
	Times            []string `json:"times"` // "07.00"
	Given            int      `json:"given"`
	RefusedOrSkipped int      `json:"refused_or_skipped"`
	Unrecorded       int      `json:"unrecorded"`
}

// SummaryChart is one metric with points in the period.
type SummaryChart struct {
	Metric domain.ChartMetric `json:"metric"`
	Points []ChartPoint       `json:"points"`
}

// Summary is the doctor summary. Sections not requested are null; requested
// sections without data are empty. Nothing is stored.
type Summary struct {
	Recipient  SummaryRecipient    `json:"recipient"`
	From       string              `json:"from"`
	To         string              `json:"to"`
	CreatedOn  string              `json:"created_on"`
	Sections   []string            `json:"sections"`
	Card       *SummaryCard        `json:"card"`
	Medication []SummaryMedication `json:"medication"`
	Visits     []Visit             `json:"visits"`
	Vaccines   []Vaccination       `json:"vaccines"`
	Charts     []SummaryChart      `json:"charts"`
}

// validateSummaryRequest checks the period against today and the plan, and
// returns the sections deduplicated in canonical order. Dates are midnight
// UTC, like today. A plan with a history limit keeps the period inside that
// window; without one the period is at most maxSummaryDays long.
func validateSummaryRequest(req SummaryRequest, today time.Time, historyDays *int) (from, to time.Time, sections []string, errs []RecipientError) {
	from, fromErr := time.Parse(dayLayout, req.From)
	to, toErr := time.Parse(dayLayout, req.To)
	switch {
	case toErr != nil:
		errs = append(errs, RecipientError{Field: "to", Message: "must be a date (YYYY-MM-DD)"})
	case to.After(today):
		errs = append(errs, RecipientError{Field: "to", Message: "cannot be in the future"})
	}
	switch {
	case fromErr != nil:
		errs = append(errs, RecipientError{Field: "from", Message: "must be a date (YYYY-MM-DD)"})
	case toErr != nil:
	case from.After(to):
		errs = append(errs, RecipientError{Field: "from", Message: "must not be after to"})
	case historyDays != nil && from.Before(today.AddDate(0, 0, -(*historyDays-1))):
		errs = append(errs, RecipientError{Field: "from", Message: fmt.Sprintf("at most %d days back on this plan", *historyDays)})
	case historyDays == nil && to.Sub(from) >= maxSummaryDays*24*time.Hour:
		errs = append(errs, RecipientError{Field: "from", Message: fmt.Sprintf("the period is at most %d days", maxSummaryDays)})
	}

	want := make(map[string]bool, len(req.Sections))
	for _, s := range req.Sections {
		want[s] = true
	}
	for _, s := range summarySections {
		if want[s] {
			sections = append(sections, s)
			delete(want, s)
		}
	}
	if len(want) > 0 || len(sections) == 0 {
		errs = append(errs, RecipientError{Field: "sections", Message: "pick at least one of card, medication, visits, vaccines, charts"})
	}
	if len(errs) > 0 {
		return time.Time{}, time.Time{}, nil, errs
	}
	return from, to, sections, nil
}

// Summary builds the doctor summary for a period. Owner only, Starter and
// up. Any unreadable card or visit fails the whole summary: a page that
// silently left out allergies would be worse than no page.
func (s *HealthService) Summary(ctx context.Context, a HealthActor, req SummaryRequest) (Summary, error) {
	if !CanAccessHealth(a.Role, HealthSectionSummary, false) {
		return Summary{}, ErrHealthForbidden
	}
	if s.Cipher == nil {
		return Summary{}, ErrHealthUnavailable
	}
	rec, err := requireRecipient(ctx, s.Queries, a, false)
	if err != nil {
		return Summary{}, err
	}
	ws, err := s.Queries.GetWorkspace(ctx, a.WorkspaceID)
	if err != nil {
		return Summary{}, fmt.Errorf("get workspace: %w", err)
	}
	// Unknown plans fail open, like EnforceHistoryAccess.
	limit, known := domain.LimitsFor(domain.Plan(ws.Plan))
	if known && !limit.HealthSummary {
		return Summary{}, ErrUpgradeRequired{Limit: "health_summary"}
	}
	loc := workspaceLocation(ws.Timezone)
	today := workspaceToday(s.now(), loc)
	from, to, sections, errs := validateSummaryRequest(req, today, limit.HistoryDays)
	if len(errs) > 0 {
		return Summary{}, ErrValidation{Errors: errs}
	}

	out := Summary{
		Recipient: SummaryRecipient{Name: rec.FullName, AgeYears: ageYears(rec.DateOfBirth, today)},
		From:      from.Format(dayLayout),
		To:        to.Format(dayLayout),
		CreatedOn: today.Format(dayLayout),
		Sections:  sections,
	}
	for _, sec := range sections {
		switch sec {
		case SummarySectionCard:
			out.Card, err = s.summaryCard(ctx, a, req.Insurance)
		case SummarySectionMedication:
			out.Medication, err = s.summaryMedication(ctx, a, from, to, loc)
		case SummarySectionVisits:
			out.Visits, err = s.summaryVisits(ctx, a, from, to)
		case SummarySectionVaccines:
			out.Vaccines, err = s.summaryVaccines(ctx, a)
		case SummarySectionCharts:
			out.Charts, err = s.summaryCharts(ctx, a, from, to, loc)
		}
		if err != nil {
			return Summary{}, err
		}
	}
	return out, nil
}

// ageYears is the age in whole years on today, nil without a birth date.
func ageYears(dob pgtype.Date, today time.Time) *int {
	if !dob.Valid {
		return nil
	}
	b := dob.Time
	age := today.Year() - b.Year()
	if today.Month() < b.Month() || (today.Month() == b.Month() && today.Day() < b.Day()) {
		age--
	}
	return &age
}

func (s *HealthService) summaryCard(ctx context.Context, a HealthActor, insurance bool) (*SummaryCard, error) {
	stored, err := s.loadCard(ctx, a)
	if err != nil {
		return nil, err
	}
	if stored == nil {
		stored = &StoredHealthCard{HealthCard: HealthCard{AllergyStatus: domain.AllergyStatusUnknown, Allergies: []Allergy{}, Conditions: []string{}}}
	}
	c := &SummaryCard{
		AllergyStatus: stored.AllergyStatus,
		Allergies:     stored.Allergies,
		Conditions:    stored.Conditions,
		BloodType:     stored.BloodType,
		Rhesus:        stored.Rhesus,
	}
	if insurance {
		ins := stored.Insurance
		c.Insurance = &ins
	}
	return c, nil
}

// localSpan is [from, to] as instants: local midnight of from up to local
// midnight after to.
func localSpan(from, to time.Time, loc *time.Location) (time.Time, time.Time) {
	return time.Date(from.Year(), from.Month(), from.Day(), 0, 0, 0, 0, loc),
		time.Date(to.Year(), to.Month(), to.Day()+1, 0, 0, 0, 0, loc)
}

func (s *HealthService) summaryMedication(ctx context.Context, a HealthActor, from, to time.Time, loc *time.Location) ([]SummaryMedication, error) {
	fromAt, toAt := localSpan(from, to, loc)
	rows, err := s.Queries.SummaryDoseCounts(ctx, store.SummaryDoseCountsParams{
		FromAt:      pgtype.Timestamptz{Time: fromAt, Valid: true},
		ToAt:        pgtype.Timestamptz{Time: toAt, Valid: true},
		RecipientID: a.RecipientID,
		WorkspaceID: a.WorkspaceID,
	})
	if err != nil {
		return nil, fmt.Errorf("summary dose counts: %w", err)
	}
	out := make([]SummaryMedication, 0, len(rows))
	for _, r := range rows {
		times := make([]string, 0, len(r.Times))
		for _, t := range r.Times {
			mins := t.Microseconds / int64(time.Minute/time.Microsecond)
			times = append(times, fmt.Sprintf("%02d.%02d", mins/60, mins%60))
		}
		out = append(out, SummaryMedication{
			Name: r.Name, DoseText: r.DoseText, Times: times,
			Given: int(r.Given), RefusedOrSkipped: int(r.RefusedOrSkipped), Unrecorded: int(r.Unrecorded),
		})
	}
	return out, nil
}

// summaryVisits lists visits in the period, oldest first, without photos.
func (s *HealthService) summaryVisits(ctx context.Context, a HealthActor, from, to time.Time) ([]Visit, error) {
	rows, err := s.Queries.ListHealthVisitsBetween(ctx, store.ListHealthVisitsBetweenParams{
		RecipientID: a.RecipientID,
		WorkspaceID: a.WorkspaceID,
		FromDate:    pgtype.Date{Time: from, Valid: true},
		ToDate:      pgtype.Date{Time: to, Valid: true},
	})
	if err != nil {
		return nil, fmt.Errorf("list visits between: %w", err)
	}
	out := make([]Visit, 0, len(rows))
	for _, r := range rows {
		v, err := s.openVisit(r)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, nil
}

// summaryVaccines is the full vaccine history, newest first, without photos.
func (s *HealthService) summaryVaccines(ctx context.Context, a HealthActor) ([]Vaccination, error) {
	rows, err := s.Queries.ListVaccinations(ctx, store.ListVaccinationsParams{WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID})
	if err != nil {
		return nil, fmt.Errorf("list vaccinations: %w", err)
	}
	out := make([]Vaccination, 0, len(rows))
	for _, r := range rows {
		out = append(out, toVaccination(r))
	}
	return out, nil
}

func (s *HealthService) summaryCharts(ctx context.Context, a HealthActor, from, to time.Time, loc *time.Location) ([]SummaryChart, error) {
	out := []SummaryChart{}
	for _, m := range domain.ChartMetrics {
		pts, err := s.chartPointsBetween(ctx, a, m, from, to, loc)
		if err != nil {
			return nil, err
		}
		if len(pts) > 0 {
			out = append(out, SummaryChart{Metric: m, Points: pts})
		}
	}
	return out, nil
}
