// Package http provides the HTTP layer: routing, middleware, and response helpers.
package http

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/http/middleware"
	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// ShiftHandlers holds the dependencies for shift endpoints (SFT-001/002).
type ShiftHandlers struct {
	Queries *store.Queries
	Pool    *pgxpool.Pool
}

// RegisterShiftRoutes mounts the shift endpoints.
func RegisterShiftRoutes(r chi.Router, h *ShiftHandlers) {
	r.Route("/shifts", func(r chi.Router) {
		r.Post("/check-in", HandlerFunc(h.handleCheckIn).Wrap())
		r.Post("/check-out", HandlerFunc(h.handleCheckOut).Wrap())
		r.Get("/active", HandlerFunc(h.handleGetActiveShift).Wrap())
		r.Get("/", HandlerFunc(h.handleListShifts).Wrap())
	})
}


type CheckInRequest struct {
	CaregiverID string `json:"caregiver_id"`
}

type CheckOutRequest struct {
	CaregiverID string  `json:"caregiver_id"`
	HandoffNote *string `json:"handoff_note,omitempty"`
}

func (h *ShiftHandlers) handleCheckIn(w http.ResponseWriter, r *http.Request) error {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	callerID, ok := middleware.UserIDFromContext(r.Context())
	if workspaceID == uuid.Nil || !ok {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace context"}}}
	}

	var req CheckInRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "body", Message: "invalid JSON"}}}
	}

	caregiverID, err := h.shiftCaregiver(r, workspaceID, callerID, req.CaregiverID)
	if err != nil {
		return err
	}
	// Shifts are Pro only; check-out stays open so a downgrade never
	// leaves a shift hanging.
	if err := service.RequireShifts(r.Context(), h.Queries, workspaceID); err != nil {
		return err
	}

	shift, err := service.CheckInShift(r.Context(), h.Queries, workspaceID, caregiverID)
	if err != nil {
		return err
	}

	Created(w, ptr(toShiftResponse(shift)))
	return nil
}

func (h *ShiftHandlers) handleCheckOut(w http.ResponseWriter, r *http.Request) error {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	callerID, ok := middleware.UserIDFromContext(r.Context())
	if workspaceID == uuid.Nil || !ok {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace context"}}}
	}

	var req CheckOutRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "body", Message: "invalid JSON"}}}
	}

	caregiverID, err := h.shiftCaregiver(r, workspaceID, callerID, req.CaregiverID)
	if err != nil {
		return err
	}

	shift, err := service.CheckOutShift(r.Context(), h.Queries, workspaceID, caregiverID, req.HandoffNote)
	if err != nil {
		return err
	}

	OK(w, ptr(toShiftResponse(shift)))
	return nil
}

// shiftCaregiver decides whose shift a check-in or check-out acts on. The
// body names the caregiver, so without this any caregiver could open or
// close a colleague's shift (or one for any user id at all):
//   - a caregiver acts only on their own shift ("" means themself);
//   - an owner may act for a caregiver who is a member of this workspace
//     (SFT-001: "Owner can also start a shift for any caregiver they
//     manage"), never for an owner or a stranger;
//   - any other role is refused (viewers never reach here; RequireWriter).
func (h *ShiftHandlers) shiftCaregiver(r *http.Request, workspaceID, callerID uuid.UUID, raw string) (uuid.UUID, error) {
	target := callerID
	if raw != "" {
		parsed, err := uuid.Parse(raw)
		if err != nil {
			return uuid.Nil, service.ErrValidation{Errors: []service.RecipientError{{Field: "caregiver_id", Message: "invalid caregiver UUID"}}}
		}
		target = parsed
	}

	switch domain.Role(middleware.GetWorkspaceRole(r.Context())) {
	case domain.RoleCaregiver:
		if target != callerID {
			return uuid.Nil, service.ErrNotOwner{}
		}
		return target, nil
	case domain.RoleOwner:
		member, err := h.Queries.GetWorkspaceMember(r.Context(), store.GetWorkspaceMemberParams{
			WorkspaceID: workspaceID,
			UserID:      target,
		})
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return uuid.Nil, service.ErrNotFoundTyped{Resource: "caregiver"}
			}
			return uuid.Nil, fmt.Errorf("get shift caregiver: %w", err)
		}
		if domain.Role(member.Role) != domain.RoleCaregiver {
			return uuid.Nil, service.ErrValidation{Errors: []service.RecipientError{{Field: "caregiver_id", Message: "only caregivers have shifts"}}}
		}
		return target, nil
	default:
		return uuid.Nil, service.ErrNotOwner{}
	}
}

func (h *ShiftHandlers) handleGetActiveShift(w http.ResponseWriter, r *http.Request) error {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	userID, ok := middleware.UserIDFromContext(r.Context())
	if workspaceID == uuid.Nil || !ok {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace or user context"}}}
	}

	// No open shift is a normal state for a caregiver, answered 404
	// no_active_shift; it used to come back as a 500.
	shift, err := service.GetActiveShift(r.Context(), h.Queries, workspaceID, userID)
	if err != nil {
		return err
	}

	OK(w, ptr(toShiftResponse(shift)))
	return nil
}

// handleListShifts handles GET /api/v1/shifts (SFT-004).
//
// Owner-only: a shift history across ALL caregivers is a management view.
// A caregiver seeing every colleague's hours is a privacy leak, not a
// feature — so this is gated at the handler rather than relying on the
// UI hiding the page.
//
// Filters (all optional, combinable):
//
//	?caregiver_id=<uuid>   one caregiver only
//	?from=YYYY-MM-DD       shifts checked in on/after this day
//	?to=YYYY-MM-DD         shifts checked in on/before this day (inclusive)
//	?date=YYYY-MM-DD       shorthand for from=to=<day>
func (h *ShiftHandlers) handleListShifts(w http.ResponseWriter, r *http.Request) error {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	if workspaceID == uuid.Nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace context"}}}
	}

	if domain.Role(middleware.GetWorkspaceRole(r.Context())) != domain.RoleOwner {
		return service.ErrNotOwner{}
	}
	if err := service.RequireShifts(r.Context(), h.Queries, workspaceID); err != nil {
		return err
	}

	params := store.ListShiftsForWorkspaceParams{WorkspaceID: workspaceID}

	if raw := r.URL.Query().Get("caregiver_id"); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil {
			return service.ErrValidation{Errors: []service.RecipientError{{Field: "caregiver_id", Message: "invalid UUID"}}}
		}
		params.CaregiverID = pgtype.UUID{Bytes: id, Valid: true}
	}

	// The workspace timezone decides which instants belong to a calendar
	// day. Filtering on UTC boundaries would drop a Jakarta evening shift
	// from its own day (same class as the RPT-003 history-window bug).
	loc := time.UTC
	if ws, err := h.Queries.GetWorkspace(r.Context(), workspaceID); err == nil {
		if l, lerr := time.LoadLocation(ws.Timezone); lerr == nil {
			loc = l
		}
	}

	from := r.URL.Query().Get("from")
	to := r.URL.Query().Get("to")
	if day := r.URL.Query().Get("date"); day != "" {
		from, to = day, day
	}

	if from != "" {
		t, err := time.ParseInLocation("2006-01-02", from, loc)
		if err != nil {
			return service.ErrValidation{Errors: []service.RecipientError{{Field: "from", Message: "invalid date format, use YYYY-MM-DD"}}}
		}
		params.From = pgtype.Timestamptz{Time: t, Valid: true}
	}
	if to != "" {
		t, err := time.ParseInLocation("2006-01-02", to, loc)
		if err != nil {
			return service.ErrValidation{Errors: []service.RecipientError{{Field: "to", Message: "invalid date format, use YYYY-MM-DD"}}}
		}
		// Inclusive end: without this, ?to=2026-09-17 would exclude every
		// shift that day except one starting exactly at midnight.
		params.To = pgtype.Timestamptz{Time: t.AddDate(0, 0, 1).Add(-time.Nanosecond), Valid: true}
	}

	rows, err := h.Queries.ListShiftsForWorkspace(r.Context(), params)
	if err != nil {
		return err
	}

	resp := make([]ShiftResponseRow, len(rows))
	for i, row := range rows {
		resp[i] = toShiftResponseRow(row)
	}

	OK(w, ptr(resp))
	return nil
}

// ShiftResponse is the API shape for a single shift.
type ShiftResponse struct {
	ID            uuid.UUID `json:"id"`
	CaregiverID   uuid.UUID `json:"caregiver_id"`
	CheckedInAt   string    `json:"checked_in_at"`
	CheckedOutAt  *string   `json:"checked_out_at,omitempty"`
	HandoffNote   *string   `json:"handoff_note,omitempty"`
}

func toShiftResponse(s store.Shift) ShiftResponse {
	resp := ShiftResponse{
		ID:          s.ID,
		CaregiverID: s.CaregiverID,
		CheckedInAt: s.CheckedInAt.Time.Format(time.RFC3339),
	}
	if s.CheckedOutAt.Valid {
		t := s.CheckedOutAt.Time.Format(time.RFC3339)
		resp.CheckedOutAt = &t
	}
	if s.HandoffNote.Valid {
		resp.HandoffNote = &s.HandoffNote.String
	}
	return resp
}

type ShiftResponseRow struct {
	ID            uuid.UUID `json:"id"`
	CaregiverID   uuid.UUID `json:"caregiver_id"`
	CaregiverName string    `json:"caregiver_name"`
	CheckedInAt   string    `json:"checked_in_at"`
	CheckedOutAt  *string   `json:"checked_out_at,omitempty"`
	HandoffNote   *string   `json:"handoff_note,omitempty"`
}

func toShiftResponseRow(r store.ListShiftsForWorkspaceRow) ShiftResponseRow {
	resp := ShiftResponseRow{
		ID:            r.ID,
		CaregiverID:   r.CaregiverID,
		CaregiverName: r.CaregiverName.String,
		CheckedInAt:   r.CheckedInAt.Time.Format(time.RFC3339),
	}
	if r.CheckedOutAt.Valid {
		t := r.CheckedOutAt.Time.Format(time.RFC3339)
		resp.CheckedOutAt = &t
	}
	if r.HandoffNote.Valid {
		resp.HandoffNote = &r.HandoffNote.String
	}
	return resp
}

