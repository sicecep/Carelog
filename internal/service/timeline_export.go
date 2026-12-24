package service

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/sicecep/carelog/internal/domain"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// MaxTimelineExportDays caps one Linimasa PDF: full detail for longer ranges
// grows past what a family member reads or WhatsApp carries comfortably.
const MaxTimelineExportDays = 31

// Day-period boundaries (hours), the same as web/src/lib/today.ts.
const (
	morningFromHour   = 4
	afternoonFromHour = 11
	eveningFromHour   = 15
	nightFromHour     = 18
)

// TimelineExportRequest is the range the owner picks: workspace days,
// "YYYY-MM-DD", inclusive.
type TimelineExportRequest struct{ From, To string }

// TimelineExportActor is who asks, for which recipient, in which workspace.
type TimelineExportActor struct {
	WorkspaceID, RecipientID, UserID uuid.UUID
	Role                             domain.Role
}

// ExportPeriod is a day period or "summary" for a day-end summary group.
type ExportPeriod string

const (
	ExportPeriodMorning   ExportPeriod = "morning"
	ExportPeriodAfternoon ExportPeriod = "afternoon"
	ExportPeriodEvening   ExportPeriod = "evening"
	ExportPeriodNight     ExportPeriod = "night"
	ExportPeriodSummary   ExportPeriod = "summary"
)

// ExportItemKind is what a timeline row shows.
type ExportItemKind string

const (
	ExportItemEntry      ExportItemKind = "entry"
	ExportItemSummary    ExportItemKind = "summary"
	ExportItemIncident   ExportItemKind = "incident"
	ExportItemShiftStart ExportItemKind = "shiftStart"
	ExportItemShiftEnd   ExportItemKind = "shiftEnd"
)

// ExportEntry is one logged entry. ByName is "" when the person has no name
// or username (never an email or phone).
type ExportEntry struct {
	At                    time.Time
	Category, Subcategory string
	ValueText             *string
	ValueNumber           *float64
	ValueJSON             []byte
	PhotoCount            int
	IsSummary             bool
	ByID                  uuid.UUID
	ByName                string
	ByRole                domain.Role
}

// ExportSummaryRow is identical summary ticks folded into one row.
type ExportSummaryRow struct {
	Entry ExportEntry
	Count int
}

// ExportIncident is one incident report.
type ExportIncident struct {
	At                          time.Time
	Type, Severity, Description string
	ActionTaken                 *string
	PhotoCount                  int
	ByName                      string
}

// ExportShift is one caregiver shift.
type ExportShift struct {
	CheckedInAt  time.Time
	CheckedOutAt *time.Time
	HandoffNote  *string
	ByName       string
}

// ExportItem is one row on the rail; exactly one payload is set for its kind.
type ExportItem struct {
	Kind     ExportItemKind
	At       time.Time
	Entry    *ExportEntry
	Summary  []ExportSummaryRow
	Incident *ExportIncident
	Shift    *ExportShift
}

// ExportGroup is a run of items in one period.
type ExportGroup struct {
	Period ExportPeriod
	Items  []ExportItem
}

// ExportDay is one calendar day. Date is midnight UTC on that workspace day.
// Groups is empty on a day without records.
type ExportDay struct {
	Date                                   time.Time
	EntryCount, FromSummary, IncidentCount int
	Groups                                 []ExportGroup
}

// TimelineExport is everything the PDF prints. Nothing is stored.
type TimelineExport struct {
	RecipientName, WorkspaceName, Locale string
	From, To, CreatedOn                  time.Time // midnight UTC on workspace days
	Location                             *time.Location
	Days                                 []ExportDay
}

// validateTimelineExportRequest checks the range against today (midnight UTC
// on the workspace day) and the plan's history window.
func validateTimelineExportRequest(req TimelineExportRequest, today time.Time, historyDays *int) (from, to time.Time, errs []RecipientError) {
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
	case from.AddDate(0, 0, MaxTimelineExportDays-1).Before(to):
		errs = append(errs, RecipientError{Field: "to", Message: fmt.Sprintf("at most %d days per file", MaxTimelineExportDays)})
	}
	if len(errs) > 0 {
		return time.Time{}, time.Time{}, errs
	}
	return from, to, nil
}

func periodAt(at time.Time, loc *time.Location) ExportPeriod {
	switch h := at.In(loc).Hour(); {
	case h >= morningFromHour && h < afternoonFromHour:
		return ExportPeriodMorning
	case h >= afternoonFromHour && h < eveningFromHour:
		return ExportPeriodAfternoon
	case h >= eveningFromHour && h < nightFromHour:
		return ExportPeriodEvening
	default:
		return ExportPeriodNight
	}
}

// summaryRowsOf folds summary ticks: same category and option → one row with
// the total; notes stay separate (web/src/lib/timeline.ts summaryRows).
func summaryRowsOf(entries []ExportEntry) []ExportSummaryRow {
	var rows []ExportSummaryRow
	index := map[string]int{}
	for _, e := range entries {
		n := 1
		if e.ValueNumber != nil && *e.ValueNumber > 0 {
			n = int(*e.ValueNumber)
		}
		if e.Category == "note" {
			rows = append(rows, ExportSummaryRow{Entry: e, Count: 1})
			continue
		}
		key := e.Category + ":" + e.Subcategory
		if i, ok := index[key]; ok {
			rows[i].Count += n
			continue
		}
		index[key] = len(rows)
		rows = append(rows, ExportSummaryRow{Entry: e, Count: n})
	}
	return rows
}

// GroupExportDay orders one day's records and groups them the way the
// on-screen Linimasa does (web/src/lib/timeline.ts buildTimeline): a group
// starts whenever the period changes, and the day-end summary entries one
// person saved in the same minute form their own group.
func GroupExportDay(entries []ExportEntry, incidents []ExportIncident, shifts []ExportShift, loc *time.Location) []ExportGroup {
	var items []ExportItem
	summaries := map[string][]ExportEntry{}
	var summaryKeys []string
	for i := range entries {
		e := entries[i]
		if !e.IsSummary {
			items = append(items, ExportItem{Kind: ExportItemEntry, At: e.At, Entry: &e})
			continue
		}
		key := e.ByID.String() + "|" + e.At.UTC().Format("2006-01-02T15:04")
		if _, ok := summaries[key]; !ok {
			summaryKeys = append(summaryKeys, key)
		}
		summaries[key] = append(summaries[key], e)
	}
	for _, key := range summaryKeys {
		group := summaries[key]
		items = append(items, ExportItem{Kind: ExportItemSummary, At: group[0].At, Summary: summaryRowsOf(group)})
	}
	for i := range incidents {
		inc := incidents[i]
		items = append(items, ExportItem{Kind: ExportItemIncident, At: inc.At, Incident: &inc})
	}
	for i := range shifts {
		sh := shifts[i]
		items = append(items, ExportItem{Kind: ExportItemShiftStart, At: sh.CheckedInAt, Shift: &sh})
		if sh.CheckedOutAt != nil {
			items = append(items, ExportItem{Kind: ExportItemShiftEnd, At: *sh.CheckedOutAt, Shift: &sh})
		}
	}
	sort.SliceStable(items, func(a, b int) bool { return items[a].At.Before(items[b].At) })

	var groups []ExportGroup
	for _, it := range items {
		if it.Kind == ExportItemSummary {
			groups = append(groups, ExportGroup{Period: ExportPeriodSummary, Items: []ExportItem{it}})
			continue
		}
		p := periodAt(it.At, loc)
		if n := len(groups); n > 0 && groups[n-1].Period == p {
			groups[n-1].Items = append(groups[n-1].Items, it)
			continue
		}
		groups = append(groups, ExportGroup{Period: p, Items: []ExportItem{it}})
	}
	return groups
}

// BuildTimelineExport gathers a recipient's Linimasa for a range. Owner
// only, on plans with TimelineExport.
func BuildTimelineExport(ctx context.Context, q *store.Queries, a TimelineExportActor, req TimelineExportRequest, now time.Time) (TimelineExport, error) {
	if a.Role != domain.RoleOwner {
		return TimelineExport{}, ErrNotOwner{}
	}
	ws, err := q.GetWorkspace(ctx, a.WorkspaceID)
	if err != nil {
		return TimelineExport{}, fmt.Errorf("get workspace: %w", err)
	}
	// Unknown plans fail open, like EnforceHistoryAccess.
	limit, known := domain.LimitsFor(domain.Plan(ws.Plan))
	if known && !limit.TimelineExport {
		return TimelineExport{}, ErrUpgradeRequired{Limit: "timeline_export"}
	}
	loc := workspaceLocation(ws.Timezone)
	today := workspaceToday(now, loc)
	from, to, errs := validateTimelineExportRequest(req, today, limit.HistoryDays)
	if len(errs) > 0 {
		return TimelineExport{}, ErrValidation{Errors: errs}
	}
	rec, err := q.GetCareRecipient(ctx, store.GetCareRecipientParams{ID: a.RecipientID, WorkspaceID: a.WorkspaceID})
	if errors.Is(err, pgx.ErrNoRows) {
		return TimelineExport{}, ErrRecipientNotFound
	}
	if err != nil {
		return TimelineExport{}, fmt.Errorf("get recipient: %w", err)
	}
	locale := "id"
	if u, err := q.GetUser(ctx, a.UserID); err == nil && u.Locale == "en" {
		locale = "en"
	} else if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return TimelineExport{}, fmt.Errorf("get user: %w", err)
	}

	fromDay := pgtype.Date{Time: from, Valid: true}
	toDay := pgtype.Date{Time: to, Valid: true}
	entryRows, err := q.ListReportEntriesForRecipientRange(ctx, store.ListReportEntriesForRecipientRangeParams{
		WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID, FromDay: fromDay, ToDay: toDay,
	})
	if err != nil {
		return TimelineExport{}, fmt.Errorf("list entries: %w", err)
	}
	incidentRows, err := q.ListIncidentsForRecipientRange(ctx, store.ListIncidentsForRecipientRangeParams{
		WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID, Timezone: loc.String(), FromDay: fromDay, ToDay: toDay,
	})
	if err != nil {
		return TimelineExport{}, fmt.Errorf("list incidents: %w", err)
	}
	shiftRows, err := q.ListShiftsForWorkspaceRange(ctx, store.ListShiftsForWorkspaceRangeParams{
		WorkspaceID: a.WorkspaceID, Timezone: loc.String(), FromDay: fromDay, ToDay: toDay,
	})
	if err != nil {
		return TimelineExport{}, fmt.Errorf("list shifts: %w", err)
	}

	entries := map[string][]ExportEntry{}
	for _, r := range entryRows {
		entries[r.ReportDate.Time.Format(dayLayout)] = append(entries[r.ReportDate.Time.Format(dayLayout)], exportEntryOf(r))
	}
	incidents := map[string][]ExportIncident{}
	for _, r := range incidentRows {
		day := r.OccurredAt.Time.In(loc).Format(dayLayout)
		incidents[day] = append(incidents[day], ExportIncident{
			At: r.OccurredAt.Time, Type: r.Type, Severity: r.Severity, Description: r.Description,
			ActionTaken: textPtr(r.ActionTaken), PhotoCount: len(r.PhotoUrls), ByName: r.ReporterName.String,
		})
	}
	shifts := map[string][]ExportShift{}
	for _, r := range shiftRows {
		day := r.CheckedInAt.Time.In(loc).Format(dayLayout)
		sh := ExportShift{CheckedInAt: r.CheckedInAt.Time, HandoffNote: textPtr(r.HandoffNote), ByName: r.CaregiverName.String}
		if r.CheckedOutAt.Valid {
			out := r.CheckedOutAt.Time
			sh.CheckedOutAt = &out
		}
		shifts[day] = append(shifts[day], sh)
	}

	out := TimelineExport{
		RecipientName: rec.FullName, WorkspaceName: ws.Name, Locale: locale,
		From: from, To: to, CreatedOn: today, Location: loc,
	}
	for d := from; !d.After(to); d = d.AddDate(0, 0, 1) {
		key := d.Format(dayLayout)
		day := ExportDay{Date: d, EntryCount: len(entries[key]), IncidentCount: len(incidents[key])}
		for _, e := range entries[key] {
			if e.IsSummary {
				day.FromSummary++
			}
		}
		day.Groups = GroupExportDay(entries[key], incidents[key], shifts[key], loc)
		out.Days = append(out.Days, day)
	}
	return out, nil
}

func exportEntryOf(r store.ListReportEntriesForRecipientRangeRow) ExportEntry {
	e := ExportEntry{
		At: r.OccurredAt.Time, Category: r.Category, Subcategory: r.Subcategory.String,
		ValueText: textPtr(r.ValueText), ValueJSON: r.ValueJson, PhotoCount: len(r.PhotoUrls),
		IsSummary: r.IsSummary, ByID: r.ContributorID, ByName: r.ContributorName.String,
		ByRole: domain.Role(r.ContributorRole),
	}
	if f, err := r.ValueNumber.Float64Value(); err == nil && f.Valid {
		v := f.Float64
		e.ValueNumber = &v
	}
	return e
}

func textPtr(t pgtype.Text) *string {
	if !t.Valid {
		return nil
	}
	s := t.String
	return &s
}
