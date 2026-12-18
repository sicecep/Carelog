package service

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/sicecep/carelog/internal/domain"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Author-only edit and delete of a care log entry (recipient page entry
// sheet, docs/design/recipient-page.md §2). Only the person who logged an
// entry may change it, and only on the day it was logged: the timeline is
// a shared record, and a past day is what the family has already read.

// ErrNotEntryAuthor is returned when someone other than the entry's author
// tries to change it.
type ErrNotEntryAuthor struct{}

func (ErrNotEntryAuthor) Error() string   { return "not the entry's author" }
func (ErrNotEntryAuthor) Code() string    { return "forbidden" }
func (ErrNotEntryAuthor) Message() string { return "Only the person who logged this entry can change it." }
func (ErrNotEntryAuthor) Status() int     { return 403 }

// ErrEntryLocked is returned for an entry from an earlier day, or a day-end
// summary entry being edited (its counts are one form; it is removed, not edited).
type ErrEntryLocked struct{ Reason string }

func (e ErrEntryLocked) Error() string   { return "entry locked: " + e.Reason }
func (ErrEntryLocked) Code() string      { return "entry_locked" }
func (e ErrEntryLocked) Message() string { return e.Reason }
func (ErrEntryLocked) Status() int       { return 409 }

const reportDateLayout = "2006-01-02"

// checkEntryChange decides whether caller may change the entry now.
// Report dates are workspace days, as GetOrCreateTodayReport writes them.
func checkEntryChange(row store.GetReportEntryForEditRow, callerID uuid.UUID, now time.Time, loc *time.Location, editing bool) error {
	if row.ContributorID != callerID {
		return ErrNotEntryAuthor{}
	}
	if !row.ReportDate.Valid || row.ReportDate.Time.Format(reportDateLayout) != LocalDay(now, loc) {
		return ErrEntryLocked{Reason: "Entries can only be changed on the day they were logged."}
	}
	if editing && row.IsSummary {
		return ErrEntryLocked{Reason: "A day-end summary entry can be deleted, not edited."}
	}
	return nil
}

func loadEntryForChange(
	ctx context.Context,
	queries store.Querier,
	workspaceID, recipientID, entryID uuid.UUID,
) (store.GetReportEntryForEditRow, error) {
	row, err := queries.GetReportEntryForEdit(ctx, store.GetReportEntryForEditParams{
		ID:          entryID,
		WorkspaceID: workspaceID,
		RecipientID: recipientID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return row, ErrNotFoundTyped{Resource: "entry"}
	}
	if err != nil {
		return row, fmt.Errorf("get entry: %w", err)
	}
	return row, nil
}

// UpdateEntryInput replaces an entry's option, note, measurement and time.
// The category and photos stay as logged.
type UpdateEntryInput struct {
	Subcategory *domain.LogSubcategory
	ValueText   *string
	ValueJson   []byte
	OccurredAt  time.Time
}

// UpdateEntry rewrites the caller's own entry from today.
func UpdateEntry(
	ctx context.Context,
	queries store.Querier,
	workspaceID, recipientID, entryID, callerID uuid.UUID,
	input UpdateEntryInput,
) (store.ReportEntry, error) {
	row, err := loadEntryForChange(ctx, queries, workspaceID, recipientID, entryID)
	if err != nil {
		return store.ReportEntry{}, err
	}
	loc, err := entryWorkspaceLocation(ctx, queries, workspaceID)
	if err != nil {
		return store.ReportEntry{}, err
	}
	now := time.Now()
	if err := checkEntryChange(row, callerID, now, loc, true); err != nil {
		return store.ReportEntry{}, err
	}

	category := domain.LogCategory(row.Category)
	occurredAt := input.OccurredAt
	if err := validateAddEntryInput(AddEntryInput{
		Category:    category,
		Subcategory: input.Subcategory,
		ValueText:   input.ValueText,
		ValueJson:   input.ValueJson,
		OccurredAt:  &occurredAt,
	}, now, loc); err != nil {
		return store.ReportEntry{}, err
	}

	var subcategory pgtype.Text
	if input.Subcategory != nil {
		subcategory = pgtype.Text{String: input.Subcategory.String(), Valid: true}
	}
	var valueText pgtype.Text
	if input.ValueText != nil {
		valueText = pgtype.Text{String: *input.ValueText, Valid: true}
	}
	entry, err := queries.UpdateReportEntry(ctx, store.UpdateReportEntryParams{
		ID:          entryID,
		Category:    row.Category,
		Subcategory: subcategory,
		ValueText:   valueText,
		ValueNumber: row.ValueNumber,
		ValueJson:   input.ValueJson,
		OccurredAt:  pgtype.Timestamptz{Time: occurredAt, Valid: true},
		WorkspaceID: workspaceID,
	})
	if err != nil {
		return store.ReportEntry{}, fmt.Errorf("update entry: %w", err)
	}
	return entry, nil
}

// DeleteEntry removes the caller's own entry from today.
func DeleteEntry(
	ctx context.Context,
	queries store.Querier,
	workspaceID, recipientID, entryID, callerID uuid.UUID,
) error {
	row, err := loadEntryForChange(ctx, queries, workspaceID, recipientID, entryID)
	if err != nil {
		return err
	}
	loc, err := entryWorkspaceLocation(ctx, queries, workspaceID)
	if err != nil {
		return err
	}
	if err := checkEntryChange(row, callerID, time.Now(), loc, false); err != nil {
		return err
	}
	if err := queries.DeleteReportEntry(ctx, store.DeleteReportEntryParams{ID: entryID, WorkspaceID: workspaceID}); err != nil {
		return fmt.Errorf("delete entry: %w", err)
	}
	return nil
}

// TodayInWorkspace is the workspace's current day, "YYYY-MM-DD": the default
// date for the timeline.
func TodayInWorkspace(ctx context.Context, queries store.Querier, workspaceID uuid.UUID) (string, error) {
	loc, err := entryWorkspaceLocation(ctx, queries, workspaceID)
	if err != nil {
		return "", err
	}
	return LocalDay(time.Now(), loc), nil
}

// entryWorkspaceLocation is the timezone that decides "today" for an entry.
func entryWorkspaceLocation(ctx context.Context, queries store.Querier, workspaceID uuid.UUID) (*time.Location, error) {
	ws, err := queries.GetWorkspace(ctx, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("get workspace: %w", err)
	}
	return workspaceLocation(ws.Timezone), nil
}
