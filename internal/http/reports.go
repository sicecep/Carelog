package http

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/http/middleware"
	"github.com/sicecep/carelog/internal/media"
	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// ReportHandlers holds the dependencies for report endpoints.
type ReportHandlers struct {
	Queries *store.Queries
	Pool    *pgxpool.Pool
	// Uploader supplies the URL base that entry photo_urls must fall under
	// (CGR-008). Nil-safe: without it photo attachments are rejected.
	Uploader media.PhotoUploader
	// Logger records timeline exports; nil uses slog.Default.
	Logger *slog.Logger
	// ExportLimit rate-limits the timeline PDF export; nil means no limit.
	ExportLimit func(http.Handler) http.Handler
}

// CreateEntryRequest is the JSON request body for adding a report entry.
type CreateEntryRequest struct {
	Category    string          `json:"category"`
	Subcategory *string         `json:"subcategory,omitempty"`
	ValueText   *string         `json:"value_text,omitempty"`
	ValueNumber *float64        `json:"value_number,omitempty"`
	ValueJson   json.RawMessage `json:"value_json,omitempty"`
	// PhotoUrls must have been issued by POST /uploads (CGR-008); the service
	// rejects URLs outside the configured uploader's base.
	PhotoUrls   []string        `json:"photo_urls,omitempty"`
	OccurredAt  *string         `json:"occurred_at,omitempty"` // ISO 8601 timestamp
}

// SummaryItemRequest is one ticked chip: what happened and how many times.
// JSON numbers must be integers — 2.5 snacks fails the decode with a 400.
type SummaryItemRequest struct {
	Category    string  `json:"category"`
	Subcategory *string `json:"subcategory,omitempty"`
	Count       int     `json:"count"`
}

// SubmitDaySummaryRequest is the JSON body for the day-end summary
// (docs/design/summary-sheet.md §6): the ticked items, an optional note, and
// the workspace day summarised (today, or yesterday after midnight).
type SubmitDaySummaryRequest struct {
	Items []SummaryItemRequest `json:"items"`
	Note  *string              `json:"note,omitempty"`
	Day   *string              `json:"day,omitempty"` // YYYY-MM-DD
}

// EntryResponse is the JSON response for a single report entry.
type EntryResponse struct {
	ID          uuid.UUID  `json:"id"`
	ReportID    uuid.UUID  `json:"report_id"`
	Category    string     `json:"category"`
	Subcategory *string    `json:"subcategory,omitempty"`
	ValueText   *string    `json:"value_text,omitempty"`
	ValueNumber *float64   `json:"value_number,omitempty"`
	ValueJson   json.RawMessage `json:"value_json,omitempty"`
	// PhotoUrls is [] (never null) so clients can index it unconditionally.
	PhotoUrls   []string    `json:"photo_urls"`
	OccurredAt  string      `json:"occurred_at"`
	CreatedAt   string      `json:"created_at"`
	// IsSummary marks entries written by the day-end summary (CGR-007), so
	// Hari Ini can show "Sudah diisi" and the timeline its "Ringkasan" badge.
	IsSummary bool `json:"is_summary"`
	// Contributor attribution (RPT-001). Always populated: on create it comes
	// from the caller, on the timeline from the joined report. Emitting a zero
	// UUID here would be indistinguishable from real data to a client.
	ContributorID   uuid.UUID `json:"contributor_id"`
	ContributorName string    `json:"contributor_name"`
	ContributorRole string    `json:"contributor_role"`
}

// photoUrlsOrEmpty guards the API contract: photo_urls is [] (never null).
func photoUrlsOrEmpty(urls []string) []string {
	if urls == nil {
		return []string{}
	}
	return urls
}

// toEntryResponse converts a store ReportEntry to the API response shape.
// Attribution is passed in explicitly because a bare report_entries row does not
// carry it — it lives on the parent daily_report.
func toEntryResponse(e store.ReportEntry, contributorID uuid.UUID, contributorName, contributorRole string) EntryResponse {
	resp := EntryResponse{
		ID:         e.ID,
		ReportID:   e.ReportID,
		Category:   e.Category,
		OccurredAt: e.OccurredAt.Time.Format("2006-01-02T15:04:05Z07:00"),
		CreatedAt:  e.CreatedAt.Time.Format("2006-01-02T15:04:05Z07:00"),
		IsSummary:  e.IsSummary,

		ContributorID:   contributorID,
		ContributorName: contributorName,
		ContributorRole: contributorRole,
	}

	if e.Subcategory.Valid {
		resp.Subcategory = &e.Subcategory.String
	}
	if e.ValueText.Valid {
		resp.ValueText = &e.ValueText.String
	}
	if e.ValueNumber.Valid {
		// Numeric.Value() returns a STRING (pgx keeps precision), so a
		// val.(float64) assertion always fails and zeroes the count —
		// caught by e2e-day-summary once value_number finally carried data.
		if f, ferr := e.ValueNumber.Float64Value(); ferr == nil {
			resp.ValueNumber = &f.Float64
		}
	}
	if len(e.ValueJson) > 0 {
		resp.ValueJson = e.ValueJson
	}
	resp.PhotoUrls = photoUrlsOrEmpty(e.PhotoUrls)

	// Contributor fields are populated from the caller's identity below.
	return resp
}

// toTimelineEntryResponse handles the extended row from ListReportEntriesByRecipientAndDate
func toTimelineEntryResponse(
	id uuid.UUID,
	reportID uuid.UUID,
	category string,
	subcategory pgtype.Text,
	valueText pgtype.Text,
	valueNumber pgtype.Numeric,
	valueJson []byte,
	photoUrls []string,
	occurredAt pgtype.Timestamptz,
	createdAt pgtype.Timestamptz,
	isSummary bool,
	contributorID uuid.UUID,
	contributorName string,
	contributorRole string,
) EntryResponse {
	resp := EntryResponse{
		ID:              id,
		ReportID:        reportID,
		Category:        category,
		OccurredAt:      occurredAt.Time.Format("2006-01-02T15:04:05Z07:00"),
		CreatedAt:       createdAt.Time.Format("2006-01-02T15:04:05Z07:00"),
		IsSummary:       isSummary,
		ContributorID:   contributorID,
		ContributorName: contributorName,
		ContributorRole: contributorRole,
	}

	if subcategory.Valid {
		resp.Subcategory = &subcategory.String
	}
	if valueText.Valid {
		resp.ValueText = &valueText.String
	}
	if valueNumber.Valid {
		// Same string-vs-float64 trap as toEntryResponse — use Float64Value.
		if f, ferr := valueNumber.Float64Value(); ferr == nil {
			resp.ValueNumber = &f.Float64
		}
	}
	if len(valueJson) > 0 {
		resp.ValueJson = valueJson
	}
	resp.PhotoUrls = photoUrlsOrEmpty(photoUrls)

	return resp
}

// handleCreateEntry handles POST /api/v1/recipients/{recipientID}/entries.
// Quick-tap endpoint: gets/creates today's report for the caller, appends entry.
func (h *ReportHandlers) handleCreateEntry(w http.ResponseWriter, r *http.Request) error {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	userID, ok := middleware.UserIDFromContext(r.Context())
	if workspaceID == uuid.Nil || !ok {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace or user context"}}}
	}

	recipientIDStr := chi.URLParam(r, "recipientID")
	recipientID, err := uuid.Parse(recipientIDStr)
	if err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "recipient_id", Message: "invalid UUID"}}}
	}

	var req CreateEntryRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "body", Message: "invalid JSON"}}}
	}

	// Parse category
	category := domain.LogCategory(req.Category)

	// Parse subcategory
	var subcategory *domain.LogSubcategory
	if req.Subcategory != nil && *req.Subcategory != "" {
		s := domain.LogSubcategory(*req.Subcategory)
		subcategory = &s
	}

	// Parse occurred_at
	var occurredAt *time.Time
	if req.OccurredAt != nil && *req.OccurredAt != "" {
		parsed, err := time.Parse(time.RFC3339, *req.OccurredAt)
		if err != nil {
			return service.ErrValidation{Errors: []service.RecipientError{{Field: "occurred_at", Message: "invalid timestamp format, use RFC3339"}}}
		}
		occurredAt = &parsed
	}

	input := service.AddEntryInput{
		Category:    category,
		Subcategory: subcategory,
		ValueText:   req.ValueText,
		ValueNumber: req.ValueNumber,
		ValueJson:   req.ValueJson,
		PhotoUrls:   req.PhotoUrls,
		OccurredAt:  occurredAt,
	}

	// Photo attachments must fall under the configured uploader's base.
	photoBase := ""
	if h.Uploader != nil {
		photoBase = h.Uploader.BaseURL()
	}
	entry, err := service.AddEntry(r.Context(), h.Queries, h.Pool, workspaceID, recipientID, userID, input, photoBase)
	if err != nil {
		return err
	}

	// Attribution comes from the authenticated caller and their real membership
	// role — never from the request body (LOG-001.3).
	contributorRole := middleware.GetWorkspaceRole(r.Context())
	contributorName := ""
	if u, uerr := h.Queries.GetUser(r.Context(), userID); uerr == nil && u.FullName.Valid {
		contributorName = u.FullName.String
	}

	Created(w, ptr(toEntryResponse(entry, userID, contributorName, contributorRole)))
	return nil
}

// UpdateEntryRequest is the JSON body for PATCH .../entries/{entryID}: the
// entry's full new state. Category and photos stay as logged.
type UpdateEntryRequest struct {
	Subcategory *string         `json:"subcategory,omitempty"`
	ValueText   *string         `json:"value_text,omitempty"`
	ValueJson   json.RawMessage `json:"value_json,omitempty"`
	OccurredAt  string          `json:"occurred_at"` // RFC 3339
}

// entryRouteIDs parses the caller, workspace, recipient and entry IDs of an
// entry route.
func entryRouteIDs(r *http.Request) (workspaceID, userID, recipientID, entryID uuid.UUID, err error) {
	workspaceID = middleware.GetWorkspaceID(r.Context())
	userID, ok := middleware.UserIDFromContext(r.Context())
	if workspaceID == uuid.Nil || !ok {
		return workspaceID, userID, recipientID, entryID,
			service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace or user context"}}}
	}
	if recipientID, err = uuid.Parse(chi.URLParam(r, "recipientID")); err != nil {
		return workspaceID, userID, recipientID, entryID,
			service.ErrValidation{Errors: []service.RecipientError{{Field: "recipient_id", Message: "invalid UUID"}}}
	}
	if entryID, err = uuid.Parse(chi.URLParam(r, "entryID")); err != nil {
		return workspaceID, userID, recipientID, entryID,
			service.ErrValidation{Errors: []service.RecipientError{{Field: "entry_id", Message: "invalid UUID"}}}
	}
	return workspaceID, userID, recipientID, entryID, nil
}

// handleUpdateEntry handles PATCH /api/v1/recipients/{recipientID}/entries/{entryID}:
// the author edits their own entry on the day it was logged.
func (h *ReportHandlers) handleUpdateEntry(w http.ResponseWriter, r *http.Request) error {
	workspaceID, userID, recipientID, entryID, err := entryRouteIDs(r)
	if err != nil {
		return err
	}
	var req UpdateEntryRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "body", Message: "invalid JSON"}}}
	}
	occurredAt, err := time.Parse(time.RFC3339, req.OccurredAt)
	if err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "occurred_at", Message: "invalid timestamp format, use RFC3339"}}}
	}
	var subcategory *domain.LogSubcategory
	if req.Subcategory != nil && *req.Subcategory != "" {
		s := domain.LogSubcategory(*req.Subcategory)
		subcategory = &s
	}

	entry, err := service.UpdateEntry(r.Context(), h.Queries, workspaceID, recipientID, entryID, userID, service.UpdateEntryInput{
		Subcategory: subcategory,
		ValueText:   req.ValueText,
		ValueJson:   req.ValueJson,
		OccurredAt:  occurredAt,
	})
	if err != nil {
		return err
	}

	contributorName := ""
	if u, uerr := h.Queries.GetUser(r.Context(), userID); uerr == nil && u.FullName.Valid {
		contributorName = u.FullName.String
	}
	OK(w, ptr(toEntryResponse(entry, userID, contributorName, middleware.GetWorkspaceRole(r.Context()))))
	return nil
}

// handleDeleteEntry handles DELETE /api/v1/recipients/{recipientID}/entries/{entryID}:
// the author removes their own entry on the day it was logged.
func (h *ReportHandlers) handleDeleteEntry(w http.ResponseWriter, r *http.Request) error {
	workspaceID, userID, recipientID, entryID, err := entryRouteIDs(r)
	if err != nil {
		return err
	}
	if err := service.DeleteEntry(r.Context(), h.Queries, workspaceID, recipientID, entryID, userID); err != nil {
		return err
	}
	OK(w, ptr(map[string]string{"status": "deleted"}))
	return nil
}

// handleGetTimeline handles GET /api/v1/recipients/{recipientID}/timeline?date=YYYY-MM-DD
// Returns unified timeline merging all contributors' entries for the day.
func (h *ReportHandlers) handleGetTimeline(w http.ResponseWriter, r *http.Request) error {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	if workspaceID == uuid.Nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace context"}}}
	}

	recipientIDStr := chi.URLParam(r, "recipientID")
	recipientID, err := uuid.Parse(recipientIDStr)
	if err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "recipient_id", Message: "invalid UUID"}}}
	}

	// Parse date parameter, default to today
	dateStr := r.URL.Query().Get("date")
	var reportDate pgtype.Date
	if dateStr != "" {
		if err := reportDate.Scan(dateStr); err != nil {
			return service.ErrValidation{Errors: []service.RecipientError{{Field: "date", Message: "invalid date format, use YYYY-MM-DD"}}}
		}
	} else {
		today, err := service.TodayInWorkspace(r.Context(), h.Queries, workspaceID)
		if err != nil {
			return fmt.Errorf("timeline default date: %w", err)
		}
		if err := reportDate.Scan(today); err != nil {
			return service.ErrValidation{Errors: []service.RecipientError{{Field: "date", Message: "invalid date"}}}
		}
	}

	// RPT-003 / OWN-009: gate access to dates older than the plan's
	// history window. Runs BEFORE the recipient existence check so that a
	// caller doesn't get 404 on a foreign profile and 403 on their own for
	// the same URL — the gate is workspace-scoped and the recipient check
	// is already tenant-safe on the query itself.
	if err := service.EnforceHistoryAccess(r.Context(), h.Queries, workspaceID, reportDate.Time); err != nil {
		return err
	}

	// Verify recipient belongs to workspace
	exists, err := h.Queries.CareRecipientExistsInWorkspace(r.Context(), store.CareRecipientExistsInWorkspaceParams{
		ID:          recipientID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		return err
	}
	if !exists {
		return service.ErrRecipientNotFound
	}

	// Get all entries for this recipient/date across all contributors
	rows, err := h.Queries.ListReportEntriesByRecipientAndDate(r.Context(), store.ListReportEntriesByRecipientAndDateParams{
		WorkspaceID: workspaceID,
		RecipientID: recipientID,
		Column3:     reportDate,
	})
	if err != nil {
		return err
	}

	resp := make([]EntryResponse, len(rows))
	for i, row := range rows {
		var contributorName string
		if row.ContributorName.Valid {
			contributorName = row.ContributorName.String
		}
		resp[i] = toTimelineEntryResponse(
			row.ID,
			row.ReportID,
			row.Category,
			row.Subcategory,
			row.ValueText,
			row.ValueNumber,
			row.ValueJson,
			row.PhotoUrls,
			row.OccurredAt,
			row.CreatedAt,
			row.IsSummary,
			row.ContributorID,
			contributorName,
			row.ContributorRole,
		)
	}

	OK(w, ptr(resp))
	return nil
}

// handleGetWhatsAppSummary handles GET /api/v1/recipients/{recipientID}/summary?date=YYYY-MM-DD
func (h *ReportHandlers) handleGetWhatsAppSummary(w http.ResponseWriter, r *http.Request) error {
	recipientIDStr := chi.URLParam(r, "recipientID")
	recipientID, err := uuid.Parse(recipientIDStr)
	if err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "recipient_id", Message: "invalid UUID"}}}
	}

	date := r.URL.Query().Get("date")
	if date == "" {
		date = time.Now().Format("2006-01-02")
	}

	// RPT-003 / OWN-009: gate the WhatsApp summary too — sharing yesterday's
	// summary is the whole point of this feature, but a Free-plan caller
	// must still hit the paywall for older days rather than smuggling data
	// out through the share text.
	workspaceID := middleware.GetWorkspaceID(r.Context())
	if workspaceID != uuid.Nil {
		var day pgtype.Date
		if err := day.Scan(date); err != nil {
			return service.ErrValidation{Errors: []service.RecipientError{{Field: "date", Message: "invalid date format, use YYYY-MM-DD"}}}
		}
		if err := service.EnforceHistoryAccess(r.Context(), h.Queries, workspaceID, day.Time); err != nil {
			return err
		}
	}

	summary, err := service.GetWhatsAppSummary(r.Context(), h.Queries, recipientID, date)
	if err != nil {
		return err
	}

	OK(w, ptr(summary))
	return nil
}

// handleSubmitDaySummary handles POST /api/v1/recipients/{recipientID}/summary
// (CGR-007): day-end count-based summary for care that was never logged in
// real time. One entry per count (value_number) plus an optional note entry.
func (h *ReportHandlers) handleSubmitDaySummary(w http.ResponseWriter, r *http.Request) error {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	userID, ok := middleware.UserIDFromContext(r.Context())
	if workspaceID == uuid.Nil || !ok {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace or user context"}}}
	}

	recipientIDStr := chi.URLParam(r, "recipientID")
	recipientID, err := uuid.Parse(recipientIDStr)
	if err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "recipient_id", Message: "invalid UUID"}}}
	}

	var req SubmitDaySummaryRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "body", Message: "invalid JSON"}}}
	}

	input := service.SubmitDaySummaryInput{
		Items: make([]service.DaySummaryItem, 0, len(req.Items)),
		Note:  req.Note,
		Day:   req.Day,
	}
	for _, it := range req.Items {
		item := service.DaySummaryItem{Category: domain.LogCategory(it.Category), Count: it.Count}
		if it.Subcategory != nil && *it.Subcategory != "" {
			sub := domain.LogSubcategory(*it.Subcategory)
			item.Subcategory = &sub
		}
		input.Items = append(input.Items, item)
	}

	entries, err := service.SubmitDaySummary(r.Context(), h.Queries, h.Pool, workspaceID, recipientID, userID, input)
	if err != nil {
		return err
	}

	// Attribution from the authenticated caller (same rule as entries).
	contributorRole := middleware.GetWorkspaceRole(r.Context())
	contributorName := ""
	if u, uerr := h.Queries.GetUser(r.Context(), userID); uerr == nil && u.FullName.Valid {
		contributorName = u.FullName.String
	}

	resp := make([]EntryResponse, len(entries))
	for i, e := range entries {
		resp[i] = toEntryResponse(e, userID, contributorName, contributorRole)
	}
	Created(w, &resp)
	return nil
}

// Per-recipient report routes (timeline, entries, summary) are registered by
// RegisterRecipientRoutes inside its single /recipients/{recipientID} group
// via RecipientHandlers.Reports. Do NOT add a second same-prefix mount here:
// a second Route("/recipients/{recipientID}") REPLACES the sibling subrouter
// in chi's tree instead of merging — that once silently 404/405'd PATCH,
// DELETE, and /reactivate (edit and archive-restore broken in production
// while every gate stayed green).