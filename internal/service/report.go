package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/media"
	store "github.com/sicecep/carelog/internal/store/generated"
)

var (
	// ErrReportNotFound is returned when a report cannot be located.
	ErrReportNotFound = errors.New("report not found")
)

// validateAddEntryInput validates the AddEntryInput without database calls.
// now and loc decide "today": the workspace's day, not the UTC day.
func validateAddEntryInput(input AddEntryInput, now time.Time, loc *time.Location) error {
	var valErrs []RecipientError
	if !domain.IsValidLogCategory(input.Category.String()) {
		valErrs = append(valErrs, RecipientError{Field: "category", Message: "invalid category"})
	}
	if input.Subcategory != nil && !domain.IsValidLogSubcategoryFor(input.Category, input.Subcategory.String()) {
		valErrs = append(valErrs, RecipientError{Field: "subcategory", Message: "invalid subcategory for category"})
	}

	// Note length (LOG-005)
	if input.ValueText != nil && len(*input.ValueText) > domain.MaxNoteLength {
		valErrs = append(valErrs, RecipientError{Field: "value_text", Message: fmt.Sprintf("note too long (max %d chars)", domain.MaxNoteLength)})
	}

	// Vitals (CGR-009 / HLT-001): a vital entry without a valid structured
	// measurement must never be stored — a medical record that says
	// "temperature" with no number is worse than no record, because it looks
	// like one.
	if input.Category == domain.LogCategoryHealth && input.Subcategory != nil &&
		domain.IsVitalSubcategory(*input.Subcategory) {
		valErrs = append(valErrs, validateVitalPayload(*input.Subcategory, input.ValueJson)...)
	}

	// Time validation (LOG-003.4)
	occurredAt := now
	if input.OccurredAt != nil {
		occurredAt = *input.OccurredAt
	}

	// Must be within the workspace's current day
	if LocalDay(occurredAt, loc) != LocalDay(now, loc) {
		valErrs = append(valErrs, RecipientError{Field: "occurred_at", Message: "must be within current day"})
	}
	if occurredAt.After(now) {
		valErrs = append(valErrs, RecipientError{Field: "occurred_at", Message: "cannot be in the future"})
	}

	if len(valErrs) > 0 {
		return ErrValidation{Errors: valErrs}
	}
	return nil
}

// validateVitalPayload ensures the JSON payload for a vital sign conforms to
// its specification (HLT-001).
func validateVitalPayload(sub domain.LogSubcategory, payload []byte) []RecipientError {
	var valErrs []RecipientError

	spec, ok := domain.VitalSpecs[sub]
	if !ok {
		// Not a vital subcategory, skip validation
		return nil
	}

	if len(payload) == 0 {
		valErrs = append(valErrs, RecipientError{Field: "value_json", Message: "measurement is required"})
		return valErrs
	}

	var data map[string]float64
	if err := json.Unmarshal(payload, &data); err != nil {
		valErrs = append(valErrs, RecipientError{Field: "value_json", Message: "invalid JSON format"})
		return valErrs
	}

	for _, field := range spec.Fields {
		val, exists := data[string(field)]
		if !exists {
			valErrs = append(valErrs, RecipientError{Field: "value_json", Message: fmt.Sprintf("missing required field: %s", field)})
			continue
		}

		min := spec.Min[field]
		max := spec.Max[field]
		if val < min || val > max {
			valErrs = append(valErrs, RecipientError{
				Field:   "value_json",
				Message: fmt.Sprintf("%s must be between %v and %v %s", field, min, max, spec.Unit),
			})
		}
	}

	// Cross-field rule: systolic must exceed diastolic
	if sub == domain.SubcategoryHealthBloodPressure {
		sys := data[string(domain.VitalFieldSystolic)]
		dia := data[string(domain.VitalFieldDiastolic)]
		if sys > 0 && dia > 0 && sys <= dia {
			valErrs = append(valErrs, RecipientError{
				Field:   "value_json",
				Message: "systolic pressure must be greater than diastolic pressure",
			})
		}
	}

	return valErrs
}

// AddEntryInput is the payload for adding an entry to a daily report.
type AddEntryInput struct {
	Category    domain.LogCategory
	Subcategory *domain.LogSubcategory
	ValueText   *string
	ValueNumber *float64
	ValueJson   []byte
	OccurredAt  *time.Time
	// PhotoUrls are URLs previously issued by the upload endpoint (CGR-008).
	PhotoUrls []string
}

// validatePhotoURLs checks attachment URLs (CGR-008): at most
// MaxPhotosPerEntry, each under the uploader's base URL. The prefix rule is
// what keeps clients from pointing an entry at arbitrary images.
func validatePhotoURLs(urls []string, base string) []RecipientError {
	if len(urls) == 0 {
		return nil
	}
	if len(urls) > media.MaxPhotosPerEntry {
		return []RecipientError{{
			Field:   "photo_urls",
			Message: fmt.Sprintf("at most %d photos per entry", media.MaxPhotosPerEntry),
		}}
	}
	var valErrs []RecipientError
	for _, u := range urls {
		if !ValidPhotoURL(u, base) {
			valErrs = append(valErrs, RecipientError{Field: "photo_urls", Message: "invalid photo URL"})
			break
		}
	}
	return valErrs
}

// ValidPhotoURL reports whether u was issued by the uploader at base. Prefix
// alone is spoofable (base + ".evil.com"); the character after the prefix
// must end the host: '/' or end of string.
func ValidPhotoURL(u, base string) bool {
	return base != "" && strings.HasPrefix(u, base) && (len(u) == len(base) || u[len(base)] == '/')
}

// DaySummaryItem is one ticked chip on the day-end summary sheet: something that
// happened Count times and was never logged in real time.
type DaySummaryItem struct {
	Category    domain.LogCategory
	Subcategory *domain.LogSubcategory
	Count       int
}

// SubmitDaySummaryInput is the payload for the day-end summary (CGR-007,
// docs/design/summary-sheet.md variant B "tick what happened"): the ticked
// items, an optional note, and the day being summarised.
type SubmitDaySummaryInput struct {
	Items []DaySummaryItem
	Note  *string
	// Day is the workspace day summarised (YYYY-MM-DD): today, or yesterday
	// when the sheet is filled in after midnight. Nil means today.
	Day *string
}

const (
	// summaryCountMax caps one item: "Camilan ×100" is a mistype.
	summaryCountMax = 99
	// summaryEntriesMax caps one submit, so a summary can't flood a timeline.
	summaryEntriesMax = 200
	dayLayout         = "2006-01-02"
)

// validateSummaryItems validates a day-end summary without database calls.
//
// Rules:
//   - At least one item; each count 1..99, at most 200 entries in all.
//   - A known category other than note (the note has its own field) or other.
//   - The subcategory belongs to the category; a category with subcategories
//     needs one; vitals are refused (a measurement can't be ticked).
//   - The day is today or yesterday (workspace days).
//   - Note length obeys LOG-005.
func validateSummaryItems(input SubmitDaySummaryInput, today, yesterday string) error {
	var valErrs []RecipientError
	if len(input.Items) == 0 {
		valErrs = append(valErrs, RecipientError{Field: "items", Message: "at least one item is required"})
	}
	total := 0
	for _, it := range input.Items {
		cat := it.Category
		switch {
		case !domain.IsValidLogCategory(cat.String()):
			valErrs = append(valErrs, RecipientError{Field: "items", Message: fmt.Sprintf("unknown category %q", cat)})
			continue
		case cat == domain.LogCategoryNote || cat == domain.LogCategoryOther:
			valErrs = append(valErrs, RecipientError{Field: "items", Message: fmt.Sprintf("category %q can't be summarised", cat)})
			continue
		}
		sub := ""
		if it.Subcategory != nil {
			sub = it.Subcategory.String()
		}
		if sub == "" && len(domain.LogSubcategoriesFor(cat)) > 0 {
			valErrs = append(valErrs, RecipientError{Field: "items", Message: fmt.Sprintf("category %q needs a subcategory", cat)})
			continue
		}
		if !domain.IsValidLogSubcategoryFor(cat, sub) {
			valErrs = append(valErrs, RecipientError{Field: "items", Message: fmt.Sprintf("invalid subcategory %q for %q", sub, cat)})
			continue
		}
		if it.Subcategory != nil && domain.IsVitalSubcategory(*it.Subcategory) {
			valErrs = append(valErrs, RecipientError{Field: "items", Message: fmt.Sprintf("vital %q needs a measurement", sub)})
			continue
		}
		if it.Count < 1 || it.Count > summaryCountMax {
			valErrs = append(valErrs, RecipientError{Field: "items", Message: fmt.Sprintf("count must be between 1 and %d", summaryCountMax)})
			continue
		}
		total += it.Count
	}
	if total > summaryEntriesMax {
		valErrs = append(valErrs, RecipientError{Field: "items", Message: fmt.Sprintf("at most %d entries per summary", summaryEntriesMax)})
	}
	if input.Day != nil && *input.Day != today && *input.Day != yesterday {
		valErrs = append(valErrs, RecipientError{Field: "day", Message: "day must be today or yesterday"})
	}
	if input.Note != nil && len(*input.Note) > domain.MaxNoteLength {
		valErrs = append(valErrs, RecipientError{Field: "note", Message: fmt.Sprintf("note too long (max %d chars)", domain.MaxNoteLength)})
	}
	if len(valErrs) > 0 {
		return ErrValidation{Errors: valErrs}
	}
	return nil
}

// summaryDays returns today and yesterday in the workspace timezone.
func summaryDays(now time.Time, loc *time.Location) (today, yesterday string) {
	local := now.In(loc)
	return local.Format(dayLayout), local.AddDate(0, 0, -1).Format(dayLayout)
}

// summaryTime is when the summary's entries happened: now for today, the
// last minute of the day for yesterday (spec §3 "After midnight").
func summaryTime(now time.Time, day, today string, loc *time.Location) (time.Time, error) {
	if day == today {
		return now, nil
	}
	d, err := time.ParseInLocation(dayLayout, day, loc)
	if err != nil {
		return time.Time{}, fmt.Errorf("parse day: %w", err)
	}
	return d.Add(24*time.Hour - time.Minute), nil
}

// SubmitDaySummary records a day-end count-based summary (CGR-007): one
// report entry per nonzero count with the count in value_number, plus an
// optional note entry. Everything commits atomically — a failed summary must
// not leave phantom entries behind.
func SubmitDaySummary(
	ctx context.Context,
	queries store.Querier,
	pool *pgxpool.Pool,
	workspaceID uuid.UUID,
	recipientID uuid.UUID,
	contributorID uuid.UUID,
	input SubmitDaySummaryInput,
) ([]store.ReportEntry, error) {
	// Validation — workspace-scoped lookup prevents cross-tenant writes.
	_, err := queries.GetCareRecipient(ctx, store.GetCareRecipientParams{
		ID:          recipientID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrRecipientNotFound
		}
		return nil, fmt.Errorf("get recipient: %w", err)
	}

	ws, err := queries.GetWorkspace(ctx, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("get workspace: %w", err)
	}
	loc := workspaceLocation(ws.Timezone)
	now := time.Now()
	today, yesterday := summaryDays(now, loc)
	if err := validateSummaryItems(input, today, yesterday); err != nil {
		return nil, err
	}
	day := today
	if input.Day != nil {
		day = *input.Day
	}
	at, err := summaryTime(now, day, today, loc)
	if err != nil {
		return nil, err
	}
	var reportDate pgtype.Date
	if err := reportDate.Scan(day); err != nil {
		return nil, fmt.Errorf("parse report date: %w", err)
	}

	role, err := queries.GetWorkspaceRoleForUser(ctx, store.GetWorkspaceRoleForUserParams{
		WorkspaceID: workspaceID,
		UserID:      contributorID,
	})
	if err != nil {
		return nil, fmt.Errorf("get workspace role: %w", err)
	}

	var contributorRole domain.ContributorRole
	switch domain.Role(role) {
	case domain.RoleOwner:
		contributorRole = domain.ContributorRoleOwner
	case domain.RoleCaregiver:
		contributorRole = domain.ContributorRoleCaregiver
	default:
		return nil, fmt.Errorf("unsupported role for logging: %s", role)
	}

	var entries []store.ReportEntry
	err = func() error {
		tx, err := pool.Begin(ctx)
		if err != nil {
			return fmt.Errorf("begin tx: %w", err)
		}
		defer func() {
			_ = tx.Rollback(ctx)
		}()

		qtx := store.New(tx)

		// A summary filed by someone who logged nothing that day gets its own
		// summary-typed report; someone who did log reuses their report.
		report, err := GetOrCreateReportForDate(ctx, qtx, workspaceID, recipientID, contributorID, contributorRole, domain.ReportTypeSummary, reportDate)
		if err != nil {
			return err
		}

		// One entry per tick and per repeat (Camilan ×2 → two entries), in
		// the order the sheet sent them.
		for _, it := range input.Items {
			var subcategory pgtype.Text
			if it.Subcategory != nil {
				subcategory = pgtype.Text{String: it.Subcategory.String(), Valid: true}
			}
			for i := 0; i < it.Count; i++ {
				entry, err := qtx.CreateReportEntry(ctx, store.CreateReportEntryParams{
					ReportID:    report.ID,
					Category:    it.Category.String(),
					Subcategory: subcategory,
					// Empty (NOT nil) slice: a nil []string encodes as NULL and
					// violates photo_urls NOT NULL.
					PhotoUrls:  []string{},
					OccurredAt: pgtype.Timestamptz{Time: at, Valid: true},
					IsSummary:  true,
				})
				if err != nil {
					return fmt.Errorf("create summary entry: %w", err)
				}
				entries = append(entries, entry)
			}
		}

		if input.Note != nil && strings.TrimSpace(*input.Note) != "" {
			note, err := qtx.CreateReportEntry(ctx, store.CreateReportEntryParams{
				ReportID: report.ID,
				Category: domain.LogCategoryNote.String(),
				ValueText: pgtype.Text{String: strings.TrimSpace(*input.Note), Valid: true},
				PhotoUrls: []string{},
				OccurredAt: pgtype.Timestamptz{
					Time:  at,
					Valid: true,
				},
				IsSummary: true,
			})
			if err != nil {
				return fmt.Errorf("create summary note: %w", err)
			}
			entries = append(entries, note)
		}

		return tx.Commit(ctx)
	}()
	if err != nil {
		return nil, err
	}

	return entries, nil
}

// GetOrCreateTodayReport ensures a report exists for the given recipient, today
// (the workspace's day in loc), and contributor.
func GetOrCreateTodayReport(
	ctx context.Context,
	queries store.Querier, // Use Querier interface to support both pool and tx
	workspaceID uuid.UUID,
	recipientID uuid.UUID,
	contributorID uuid.UUID,
	contributorRole domain.ContributorRole,
	reportType domain.ReportType,
	loc *time.Location,
) (store.DailyReport, error) {
	var date pgtype.Date
	if err := date.Scan(LocalDay(time.Now(), loc)); err != nil {
		return store.DailyReport{}, fmt.Errorf("parse date: %w", err)
	}
	return GetOrCreateReportForDate(ctx, queries, workspaceID, recipientID, contributorID, contributorRole, reportType, date)
}

// GetOrCreateReportForDate ensures a report exists for the recipient, day and
// contributor (the day-end summary files a report for a chosen day).
func GetOrCreateReportForDate(
	ctx context.Context,
	queries store.Querier,
	workspaceID uuid.UUID,
	recipientID uuid.UUID,
	contributorID uuid.UUID,
	contributorRole domain.ContributorRole,
	reportType domain.ReportType,
	date pgtype.Date,
) (store.DailyReport, error) {
	// 1. Verify recipient belongs to workspace
	exists, err := queries.CareRecipientExistsInWorkspace(ctx, store.CareRecipientExistsInWorkspaceParams{
		ID:          recipientID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		return store.DailyReport{}, fmt.Errorf("verify recipient: %w", err)
	}
	if !exists {
		return store.DailyReport{}, ErrRecipientNotFound
	}

	// 2. Try to get existing
	report, err := queries.GetDailyReportByDateAndWorkspace(ctx, store.GetDailyReportByDateAndWorkspaceParams{
		WorkspaceID:   workspaceID,
		RecipientID:   recipientID,
		Column3:       date,
		ContributorID: contributorID,
	})
	if err == nil {
		return report, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return store.DailyReport{}, fmt.Errorf("get report: %w", err)
	}

	// 3. Create
	report, err = queries.CreateDailyReport(ctx, store.CreateDailyReportParams{
		WorkspaceID:     workspaceID,
		RecipientID:     recipientID,
		ReportDate:      date,
		ContributorID:   contributorID,
		ContributorRole: contributorRole.String(),
		ReportType:      reportType.String(),
		Status:          domain.ReportStatusDraft.String(),
	})
	if err != nil {
		// Race condition: another request created it just now
		report, err = queries.GetDailyReportByDateAndWorkspace(ctx, store.GetDailyReportByDateAndWorkspaceParams{
			WorkspaceID:   workspaceID,
			RecipientID:   recipientID,
			Column3:       date,
			ContributorID: contributorID,
		})
		if err != nil {
			return store.DailyReport{}, fmt.Errorf("get report after race: %w", err)
		}
	}
	return report, nil
}

// AddEntry adds a single log entry to the contributor's report for today.
// pool is required because creating the report and appending the entry must
// commit atomically — a failed entry must not leave a phantom empty report.
func AddEntry(
	ctx context.Context,
	queries store.Querier,
	pool *pgxpool.Pool,
	workspaceID uuid.UUID,
	recipientID uuid.UUID,
	contributorID uuid.UUID,
	input AddEntryInput,
	// photoBaseURL is the configured uploader's URL prefix (CGR-008);
	// attachment URLs must fall under it.
	photoBaseURL string,
) (store.ReportEntry, error) {
	// 1. Validation — workspace-scoped lookup prevents cross-tenant writes.
	_, err := queries.GetCareRecipient(ctx, store.GetCareRecipientParams{
		ID:          recipientID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return store.ReportEntry{}, ErrRecipientNotFound
		}
		return store.ReportEntry{}, fmt.Errorf("get recipient: %w", err)
	}

	ws, err := queries.GetWorkspace(ctx, workspaceID)
	if err != nil {
		return store.ReportEntry{}, fmt.Errorf("get workspace: %w", err)
	}
	loc := workspaceLocation(ws.Timezone)
	if err := validateAddEntryInput(input, time.Now(), loc); err != nil {
		return store.ReportEntry{}, err
	}
	if photoErrs := validatePhotoURLs(input.PhotoUrls, photoBaseURL); len(photoErrs) > 0 {
		return store.ReportEntry{}, ErrValidation{Errors: photoErrs}
	}
	// Normalize: nil would encode as NULL and violate photo_urls NOT NULL.
	photoUrls := input.PhotoUrls
	if photoUrls == nil {
		photoUrls = []string{}
	}

	// 2. Transactional Upsert Report + Add Entry
	role, err := queries.GetWorkspaceRoleForUser(ctx, store.GetWorkspaceRoleForUserParams{
		WorkspaceID: workspaceID,
		UserID:      contributorID,
	})
	if err != nil {
		return store.ReportEntry{}, fmt.Errorf("get workspace role: %w", err)
	}

	// Map workspace role to contributor role
	var contributorRole domain.ContributorRole
	switch domain.Role(role) {
	case domain.RoleOwner:
		contributorRole = domain.ContributorRoleOwner
	case domain.RoleCaregiver:
		contributorRole = domain.ContributorRoleCaregiver
	default:
		return store.ReportEntry{}, fmt.Errorf("unsupported role for logging: %s", role)
	}

	occurredAt := time.Now()
	if input.OccurredAt != nil {
		occurredAt = *input.OccurredAt
	}

	var entry store.ReportEntry
	err = func() error {
		tx, err := pool.Begin(ctx)
		if err != nil {
			return fmt.Errorf("begin tx: %w", err)
		}
		defer func() {
			_ = tx.Rollback(ctx)
		}()

		qtx := store.New(tx)

		// Ensure report exists (idempotent)
		report, err := GetOrCreateTodayReport(ctx, qtx, workspaceID, recipientID, contributorID, contributorRole, domain.ReportTypeDetailed, loc)
		if err != nil {
			return err
		}

		// Add entry
		var subcategory pgtype.Text
		if input.Subcategory != nil {
			subcategory = pgtype.Text{String: input.Subcategory.String(), Valid: true}
		}
		var valueText pgtype.Text
		if input.ValueText != nil {
			valueText = pgtype.Text{String: *input.ValueText, Valid: true}
		}
		var valueNumber pgtype.Numeric
		if input.ValueNumber != nil {
			if err := valueNumber.Scan(fmt.Sprintf("%v", *input.ValueNumber)); err != nil {
				return fmt.Errorf("parse value_number: %w", err)
			}
			valueNumber.Valid = true
		}

		entry, err = qtx.CreateReportEntry(ctx, store.CreateReportEntryParams{
			ReportID:    report.ID,
			Category:    input.Category.String(),
			Subcategory: subcategory,
			ValueText:   valueText,
			ValueNumber: valueNumber,
			ValueJson:   input.ValueJson,
			PhotoUrls:   photoUrls,
			OccurredAt:  pgtype.Timestamptz{Time: occurredAt, Valid: true},
		})
		if err != nil {
			return fmt.Errorf("create entry: %w", err)
		}

		return tx.Commit(ctx)
	}()

	if err != nil {
		return store.ReportEntry{}, err
	}

	return entry, nil
}