package service

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"sort"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/sicecep/carelog/internal/domain"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// ChartRange is how far back a chart reaches, in local days (RFC §21.8).
type ChartRange string

const (
	ChartRange7  ChartRange = "7"
	ChartRange30 ChartRange = "30"
	ChartRange90 ChartRange = "90"
	// ChartRangeAll is every point the plan allows; weight and height only.
	ChartRangeAll ChartRange = "all"
)

// chartRanges are the day ranges in chip order.
var chartRanges = []ChartRange{ChartRange7, ChartRange30, ChartRange90}

var chartRangeDays = map[ChartRange]int{ChartRange7: 7, ChartRange30: 30, ChartRange90: 90}

// Valid reports whether r is a known range.
func (r ChartRange) Valid() bool {
	_, ok := chartRangeDays[r]
	return ok || r == ChartRangeAll
}

// Point sources.
const (
	ChartSourceEntry       = "entry"
	ChartSourceMeasurement = "measurement"
)

// ChartPoint is one reading on a chart. Values holds "value", or "systolic"
// and "diastolic" for blood pressure. Measurements are date-only and sit at
// local midnight of their day.
type ChartPoint struct {
	At           time.Time          `json:"at"`
	DateOnly     bool               `json:"date_only"`
	Values       map[string]float64 `json:"values"`
	Source       string             `json:"source"`
	ID           uuid.UUID          `json:"id"`
	LoggedBy     *uuid.UUID         `json:"logged_by"`
	LoggedByName string             `json:"logged_by_name"`
}

// ChartMetricInfo summarises one metric that has data.
type ChartMetricInfo struct {
	Metric domain.ChartMetric `json:"metric"`
	Count  int                `json:"count"`
	Latest ChartPoint         `json:"latest"`
}

// ChartIndex lists the metrics with data and which ranges the plan opens.
type ChartIndex struct {
	Metrics      []ChartMetricInfo `json:"metrics"`
	Ranges       []ChartRange      `json:"ranges"`
	LockedRanges []ChartRange      `json:"locked_ranges"`
}

// chartWindow is the first instant a range reaches: local midnight of today
// minus (days-1). ok is false when the plan's history is shorter than the
// range. ChartRangeAll reaches back as far as the plan allows; the zero time
// means no limit. A nil historyDays (Pro, or an unknown plan) is no cap.
func chartWindow(r ChartRange, historyDays *int, now time.Time, loc *time.Location) (time.Time, bool) {
	y, m, d := now.In(loc).Date()
	back := func(days int) time.Time { return time.Date(y, m, d-(days-1), 0, 0, 0, 0, loc) }
	if r == ChartRangeAll {
		if historyDays == nil {
			return time.Time{}, true
		}
		return back(*historyDays), true
	}
	days := chartRangeDays[r]
	if historyDays != nil && days > *historyDays {
		return time.Time{}, false
	}
	return back(days), true
}

// chartPlan is the workspace's plan history limit and timezone.
func (s *HealthService) chartPlan(ctx context.Context, workspaceID uuid.UUID) (*int, *time.Location, error) {
	ws, err := s.Queries.GetWorkspace(ctx, workspaceID)
	if err != nil {
		return nil, nil, fmt.Errorf("get workspace: %w", err)
	}
	limit, ok := domain.LimitsFor(domain.Plan(ws.Plan))
	if !ok {
		return nil, workspaceLocation(ws.Timezone), nil
	}
	return limit.HistoryDays, workspaceLocation(ws.Timezone), nil
}

func (s *HealthService) checkChartAccess(ctx context.Context, a HealthActor) error {
	if !CanAccessHealth(a.Role, HealthSectionCharts, false) {
		return ErrHealthForbidden
	}
	_, err := requireRecipient(ctx, s.Queries, a, false)
	return err
}

// ChartPoints returns one metric's points in a range, oldest first. Vitals
// logged as entries are cut by the plan's history; owner measurements are not.
func (s *HealthService) ChartPoints(ctx context.Context, a HealthActor, metric domain.ChartMetric, r ChartRange) ([]ChartPoint, error) {
	var errs []RecipientError
	if !metric.Valid() {
		errs = append(errs, RecipientError{Field: "metric", Message: "is not a chart"})
	}
	switch {
	case !r.Valid():
		errs = append(errs, RecipientError{Field: "range", Message: "must be 7, 30, 90 or all"})
	case r == ChartRangeAll && metric != domain.ChartMetricWeight && metric != domain.ChartMetricHeight:
		errs = append(errs, RecipientError{Field: "range", Message: "all is for weight and height only"})
	}
	if len(errs) > 0 {
		return nil, ErrValidation{Errors: errs}
	}
	if err := s.checkChartAccess(ctx, a); err != nil {
		return nil, err
	}
	history, loc, err := s.chartPlan(ctx, a.WorkspaceID)
	if err != nil {
		return nil, err
	}
	since, ok := chartWindow(r, history, s.now(), loc)
	if !ok {
		return nil, ErrUpgradeRequired{Limit: "history"}
	}
	w := pointWindow{since: since, loc: loc}
	if r != ChartRangeAll {
		from := localDate(since, loc)
		w.measFrom = &from
	}
	return s.loadPoints(ctx, a, metric, w)
}

// ChartIndex lists metrics with data in the plan window (plus every
// measurement) and the ranges the plan opens or locks.
func (s *HealthService) ChartIndex(ctx context.Context, a HealthActor) (ChartIndex, error) {
	if err := s.checkChartAccess(ctx, a); err != nil {
		return ChartIndex{}, err
	}
	history, loc, err := s.chartPlan(ctx, a.WorkspaceID)
	if err != nil {
		return ChartIndex{}, err
	}
	now := s.now()
	idx := ChartIndex{Metrics: []ChartMetricInfo{}, Ranges: []ChartRange{}, LockedRanges: []ChartRange{}}
	for _, r := range chartRanges {
		if _, ok := chartWindow(r, history, now, loc); ok {
			idx.Ranges = append(idx.Ranges, r)
		} else {
			idx.LockedRanges = append(idx.LockedRanges, r)
		}
	}
	since, _ := chartWindow(ChartRangeAll, history, now, loc)
	for _, m := range domain.ChartMetrics {
		pts, err := s.loadPoints(ctx, a, m, pointWindow{since: since, loc: loc})
		if err != nil {
			return ChartIndex{}, err
		}
		if len(pts) == 0 {
			continue
		}
		idx.Metrics = append(idx.Metrics, ChartMetricInfo{Metric: m, Count: len(pts), Latest: pts[len(pts)-1]})
	}
	return idx, nil
}

// chartPointsBetween returns a metric's points on the local days from..to
// (inclusive, both midnight UTC dates), with no plan cap. The summary checks
// the period against the plan itself.
func (s *HealthService) chartPointsBetween(ctx context.Context, a HealthActor, metric domain.ChartMetric, from, to time.Time, loc *time.Location) ([]ChartPoint, error) {
	since := time.Date(from.Year(), from.Month(), from.Day(), 0, 0, 0, 0, loc)
	until := time.Date(to.Year(), to.Month(), to.Day()+1, 0, 0, 0, 0, loc)
	return s.loadPoints(ctx, a, metric, pointWindow{since: since, until: &until, measFrom: &from, measTo: &to, loc: loc})
}

// pointWindow bounds entries by instant and measurements by date. Nil
// bounds are open.
type pointWindow struct {
	since            time.Time
	until            *time.Time
	measFrom, measTo *time.Time
	loc              *time.Location
}

func (s *HealthService) loadPoints(ctx context.Context, a HealthActor, metric domain.ChartMetric, w pointWindow) ([]ChartPoint, error) {
	pts := []ChartPoint{}
	if metric == domain.ChartMetricWeight || metric == domain.ChartMetricHeight {
		ms, err := s.measurementPoints(ctx, a, metric, w)
		if err != nil {
			return nil, err
		}
		pts = append(pts, ms...)
	}
	if metric != domain.ChartMetricHeight {
		es, err := s.entryPoints(ctx, a, metric, w)
		if err != nil {
			return nil, err
		}
		pts = append(pts, es...)
	}
	sort.SliceStable(pts, func(i, j int) bool { return pts[i].At.Before(pts[j].At) })
	return pts, nil
}

func (s *HealthService) measurementPoints(ctx context.Context, a HealthActor, metric domain.ChartMetric, w pointWindow) ([]ChartPoint, error) {
	rows, err := s.Queries.ListMeasurementPoints(ctx, store.ListMeasurementPointsParams{
		RecipientID: a.RecipientID,
		WorkspaceID: a.WorkspaceID,
		FromDate:    pgDate(w.measFrom),
		ToDate:      pgDate(w.measTo),
	})
	if err != nil {
		return nil, fmt.Errorf("list measurement points: %w", err)
	}
	pts := []ChartPoint{}
	for _, row := range rows {
		v := numericFloat(row.WeightKg)
		if metric == domain.ChartMetricHeight {
			v = numericFloat(row.HeightCm)
		}
		if v == nil {
			continue
		}
		d := row.MeasuredOn.Time
		p := ChartPoint{
			At:           time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, w.loc),
			DateOnly:     true,
			Values:       map[string]float64{string(domain.VitalFieldValue): *v},
			Source:       ChartSourceMeasurement,
			ID:           row.ID,
			LoggedByName: row.CreatedByName,
		}
		if row.CreatedBy.Valid {
			id := uuid.UUID(row.CreatedBy.Bytes)
			p.LoggedBy = &id
		}
		pts = append(pts, p)
	}
	return pts, nil
}

func (s *HealthService) entryPoints(ctx context.Context, a HealthActor, metric domain.ChartMetric, w pointWindow) ([]ChartPoint, error) {
	spec, ok := domain.VitalSpecs[domain.LogSubcategory(metric)]
	if !ok {
		return nil, fmt.Errorf("chart metric %q has no vital spec", metric)
	}
	until := pgtype.Timestamptz{}
	if w.until != nil {
		until = pgtype.Timestamptz{Time: *w.until, Valid: true}
	}
	rows, err := s.Queries.ListVitalEntryPoints(ctx, store.ListVitalEntryPointsParams{
		RecipientID: a.RecipientID,
		WorkspaceID: a.WorkspaceID,
		Subcategory: pgtype.Text{String: string(metric), Valid: true},
		Since:       pgtype.Timestamptz{Time: w.since, Valid: true},
		Until:       until,
	})
	if err != nil {
		return nil, fmt.Errorf("list vital entry points: %w", err)
	}
	pts := []ChartPoint{}
	for _, row := range rows {
		values, ok := vitalValues(row.ValueJson, spec)
		if !ok {
			// The entry ID only: never the value.
			slog.WarnContext(ctx, "chart: skipped malformed vital entry", "entry_id", row.ID)
			continue
		}
		by := row.ContributorID
		pts = append(pts, ChartPoint{
			At:           row.OccurredAt.Time,
			Values:       values,
			Source:       ChartSourceEntry,
			ID:           row.ID,
			LoggedBy:     &by,
			LoggedByName: row.ContributorName,
		})
	}
	return pts, nil
}

// vitalValues reads every field the spec needs as a number.
func vitalValues(raw []byte, spec domain.VitalSpec) (map[string]float64, bool) {
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, false
	}
	out := make(map[string]float64, len(spec.Fields))
	for _, f := range spec.Fields {
		v, ok := m[string(f)].(float64)
		if !ok {
			return nil, false
		}
		out[string(f)] = v
	}
	return out, true
}

// localDate is t's calendar day in loc, as midnight UTC.
func localDate(t time.Time, loc *time.Location) time.Time {
	y, m, d := t.In(loc).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

func pgDate(t *time.Time) pgtype.Date {
	if t == nil {
		return pgtype.Date{}
	}
	return pgtype.Date{Time: *t, Valid: true}
}
