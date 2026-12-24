package http

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/http/middleware"
	"github.com/sicecep/carelog/internal/media"
	"github.com/sicecep/carelog/internal/response"
	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// RecipientHandlers serves care recipient endpoints. Reports is the report
// handler for per-recipient routes (timeline, entries, WhatsApp summary) —
// they register inside RegisterRecipientRoutes's single
// /recipients/{recipientID} group; see the comment there for why a second
// same-prefix mount is forbidden.
type RecipientHandlers struct {
	Queries *store.Queries
	// Pool is required by service.CreateRecipient, which runs the insert and
	// the onboarding-completed flag in one transaction.
	Pool    *pgxpool.Pool
	Reports *ReportHandlers
	// Uploader's base URL is the only host a recipient photo may point at
	// (same rule as entry photos). nil: photos are refused.
	Uploader media.PhotoUploader
	// Health serves the health records routes (RFC §21.5).
	Health *HealthHandlers
}

// RegisterRecipientRoutes mounts routes behind Auth+Workspace middleware.
func RegisterRecipientRoutes(r chi.Router, h *RecipientHandlers) {
	r.Route("/recipients", func(r chi.Router) {
		r.Post("/", HandlerFunc(h.handleCreateRecipient).Wrap())
		r.Get("/", HandlerFunc(h.handleListRecipients).Wrap())
		r.Route("/{recipientID}", func(r chi.Router) {
			// OWN-008C: a revoked caregiver may neither see nor submit for
			// this recipient. Owner/viewer pass through inside the check.
			r.Use(middleware.RequireAssignmentAccess(h.Queries))
			r.Get("/", HandlerFunc(h.handleGetRecipient).Wrap())
			r.Patch("/", HandlerFunc(h.handleUpdateRecipient).Wrap())
			r.Delete("/", HandlerFunc(h.handleDeleteRecipient).Wrap())
			// Restore an archived recipient. Owner-only, same as archiving.
			r.Post("/reactivate", HandlerFunc(h.handleReactivateRecipient).Wrap())
			// Caregiver assignments (OWN-008A/B/C/D). List is any-role;
			// assign/revoke are owner-only inside the service.
			RegisterAssignmentRoutes(r, &AssignmentHandlers{Queries: h.Queries})
			// Report routes for this recipient (timeline, entries, WhatsApp
			// summary). These MUST live in this same group: a second
			// Route("/recipients/{recipientID}") mount elsewhere REPLACES
			// this subrouter in chi's tree instead of merging with it, which
			// once silently killed PATCH/DELETE/reactivate (edit and
			// archive-restore 404/405'd in production while gates stayed
			// green). All same-prefix routes register here, exactly once.
			if h.Reports != nil {
				r.Post("/entries", HandlerFunc(h.Reports.handleCreateEntry).Wrap())
				r.Patch("/entries/{entryID}", HandlerFunc(h.Reports.handleUpdateEntry).Wrap())
				r.Delete("/entries/{entryID}", HandlerFunc(h.Reports.handleDeleteEntry).Wrap())
				r.Get("/timeline", HandlerFunc(h.Reports.handleGetTimeline).Wrap())
				// Linimasa PDF export: heavier than a JSON read, so it has
				// its own per-user budget.
				exportLimit := h.Reports.ExportLimit
				if exportLimit == nil {
					exportLimit = func(next http.Handler) http.Handler { return next }
				}
				r.With(exportLimit).Get("/timeline/export", HandlerFunc(h.Reports.handleExportTimeline).Wrap())
				r.Get("/summary", HandlerFunc(h.Reports.handleGetWhatsAppSummary).Wrap())
				// CGR-007: day-end count-based summary (same path as the
				// read-side GET, different method).
				r.Post("/summary", HandlerFunc(h.Reports.handleSubmitDaySummary).Wrap())
			}
			// Health records (PRD §6.12). Always mounted, like uploads: a
			// missing key answers 503 at request time instead of hiding the
			// routes.
			registerHealthRoutes(r, h.Health)
		})
	})
}

type CreateRecipientRequest struct {
	FullName        string   `json:"full_name"`
	DisplayName     string   `json:"display_name,omitempty"`
	CareType        string   `json:"care_type"`
	DateOfBirth     string   `json:"date_of_birth,omitempty"`
	Gender          string   `json:"gender,omitempty"`
	PhotoURL        string   `json:"photo_url,omitempty"`
	Notes           string   `json:"notes,omitempty"`
	EnabledModules  []string `json:"enabled_modules,omitempty"`
	// Optional body measurements; absent or null means not provided.
	WeightKg        *float64 `json:"weight_kg,omitempty"`
	HeightCm        *float64 `json:"height_cm,omitempty"`
}

type UpdateRecipientRequest struct {
	FullName        string   `json:"full_name,omitempty"`
	// DisplayName is a pointer so an owner can clear a nickname: absent
	// keeps the current one, "" removes it.
	DisplayName     *string  `json:"display_name,omitempty"`
	CareType        string   `json:"care_type,omitempty"`
	// DateOfBirth and Gender follow DisplayName: absent keeps the current
	// value, "" clears it.
	DateOfBirth     *string  `json:"date_of_birth,omitempty"`
	Gender          *string  `json:"gender,omitempty"`
	// PhotoURL follows DisplayName: absent keeps the photo, "" removes it,
	// anything else must be a URL from POST /uploads.
	PhotoURL        *string  `json:"photo_url,omitempty"`
	Notes           string   `json:"notes,omitempty"`
	EnabledModules  []string `json:"enabled_modules,omitempty"`
	// WeightKg and HeightCm are numbers, so null (not "") clears them;
	// absent keeps the current value.
	WeightKg        OptionalFloat `json:"weight_kg"`
	HeightCm        OptionalFloat `json:"height_cm"`
}

// OptionalFloat is a JSON number field that tells "absent" from "null":
// Set is false when the key is missing, and Value is nil when it is null.
type OptionalFloat struct {
	Set   bool
	Value *float64
}

// UnmarshalJSON is only called when the key is present, null included.
func (o *OptionalFloat) UnmarshalJSON(b []byte) error {
	o.Set = true
	o.Value = nil
	if string(b) == "null" {
		return nil
	}
	var f float64
	if err := json.Unmarshal(b, &f); err != nil {
		return fmt.Errorf("decode number: %w", err)
	}
	o.Value = &f
	return nil
}

type RecipientResponse struct {
	ID              uuid.UUID `json:"id"`
	WorkspaceID     uuid.UUID `json:"workspace_id"`
	FullName        string    `json:"full_name"`
	DisplayName     string    `json:"display_name,omitempty"`
	CareType        string    `json:"care_type"`
	DateOfBirth     string    `json:"date_of_birth,omitempty"`
	Gender          string    `json:"gender,omitempty"`
	PhotoURL        string    `json:"photo_url,omitempty"`
	Notes           string    `json:"notes,omitempty"`
	EnabledModules  []string  `json:"enabled_modules"`
	WeightKg        *float64  `json:"weight_kg,omitempty"`
	HeightCm        *float64  `json:"height_cm,omitempty"`
	IsActive        bool      `json:"is_active"`
	CreatedAt       string    `json:"created_at"`
	// UpdatedAt doubles as "Diarsipkan {date}" on the Terawat list: archiving
	// is the last write to an inactive profile.
	UpdatedAt string `json:"updated_at"`
	CreatedBy       uuid.UUID `json:"created_by"`
}

func pgText(s string) pgtype.Text {
	if s == "" {
		return pgtype.Text{String: "", Valid: false}
	}
	return pgtype.Text{String: s, Valid: true}
}

// mergeDisplayName applies an update's display_name: nil keeps the current
// value, anything else replaces it (trimmed; "" clears it).
func mergeDisplayName(requested *string, current pgtype.Text) string {
	if requested == nil {
		return pgTextFrom(current)
	}
	return strings.TrimSpace(*requested)
}

// dateLayout is the wire format of date_of_birth.
const dateLayout = "2006-01-02"

// parseDate parses a YYYY-MM-DD date_of_birth.
func parseDate(s string) (pgtype.Date, error) {
	t, err := time.Parse(dateLayout, s)
	if err != nil {
		return pgtype.Date{}, service.ErrValidation{Errors: []service.RecipientError{{Field: "date_of_birth", Message: "invalid date format, use YYYY-MM-DD"}}}
	}
	return pgtype.Date{Time: t, Valid: true}, nil
}

func formatDate(d pgtype.Date) string {
	if !d.Valid {
		return ""
	}
	return d.Time.Format(dateLayout)
}

func floatFromNumeric(n pgtype.Numeric) *float64 {
	if !n.Valid {
		return nil
	}
	f, err := n.Float64Value()
	if err != nil || !f.Valid {
		return nil
	}
	return &f.Float64
}

// profileUpdate is the optional profile after an update is merged: each field
// is the requested value, the current one when absent, or NULL when cleared.
type profileUpdate struct {
	Gender      pgtype.Text
	DateOfBirth pgtype.Date
	WeightKg    pgtype.Numeric
	HeightCm    pgtype.Numeric
}

// mergeProfileDetails applies and validates an update's optional profile
// fields against the recipient's current values.
func mergeProfileDetails(req UpdateRecipientRequest, current store.CareRecipient, now time.Time) (profileUpdate, error) {
	out := profileUpdate{
		Gender:      current.Gender,
		DateOfBirth: current.DateOfBirth,
		WeightKg:    current.WeightKg,
		HeightCm:    current.HeightCm,
	}
	var check service.ProfileDetails
	if req.Gender != nil {
		g := strings.TrimSpace(*req.Gender)
		out.Gender = pgText(g)
		if g != "" {
			check.Gender = &g
		}
	}
	if req.DateOfBirth != nil {
		out.DateOfBirth = pgtype.Date{}
		if s := strings.TrimSpace(*req.DateOfBirth); s != "" {
			d, err := parseDate(s)
			if err != nil {
				return out, err
			}
			out.DateOfBirth = d
			check.DateOfBirth = &d
		}
	}
	if req.WeightKg.Set {
		check.WeightKg = req.WeightKg.Value
	}
	if req.HeightCm.Set {
		check.HeightCm = req.HeightCm.Value
	}
	if errs := service.ValidateProfileDetails(check, now); len(errs) > 0 {
		return out, service.ErrValidation{Errors: errs}
	}
	if req.WeightKg.Set {
		n, err := service.NumericFromFloat(req.WeightKg.Value)
		if err != nil {
			return out, fmt.Errorf("weight_kg: %w", err)
		}
		out.WeightKg = n
	}
	if req.HeightCm.Set {
		n, err := service.NumericFromFloat(req.HeightCm.Value)
		if err != nil {
			return out, fmt.Errorf("height_cm: %w", err)
		}
		out.HeightCm = n
	}
	return out, nil
}

func pgTextFrom(t pgtype.Text) string {
	if t.Valid {
		return t.String
	}
	return ""
}

func pgUUID(u pgtype.UUID) uuid.UUID {
	if u.Valid {
		return u.Bytes
	}
	return uuid.Nil
}

func toRecipientResponse(r store.CareRecipient) RecipientResponse {
	var modules []string
	if len(r.EnabledModules) > 0 {
		_ = json.Unmarshal(r.EnabledModules, &modules)
	}
	if modules == nil {
		modules = []string{}
	}

	return RecipientResponse{
		ID:              r.ID,
		WorkspaceID:     r.WorkspaceID,
		FullName:        r.FullName,
		DisplayName:     pgTextFrom(r.DisplayName),
		CareType:        r.CareType,
		DateOfBirth:     formatDate(r.DateOfBirth),
		Gender:          pgTextFrom(r.Gender),
		PhotoURL:        pgTextFrom(r.PhotoUrl),
		Notes:           pgTextFrom(r.Notes),
		EnabledModules:  modules,
		WeightKg:        floatFromNumeric(r.WeightKg),
		HeightCm:        floatFromNumeric(r.HeightCm),
		IsActive:        r.IsActive,
		CreatedAt:       r.CreatedAt.Time.Format("2006-01-02T15:04:05Z07:00"),
		UpdatedAt:       r.UpdatedAt.Time.Format("2006-01-02T15:04:05Z07:00"),
		CreatedBy:       pgUUID(r.CreatedBy),
	}
}

func (h *RecipientHandlers) handleCreateRecipient(w http.ResponseWriter, r *http.Request) error {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	userID, ok := middleware.UserIDFromContext(r.Context())
	if workspaceID == uuid.Nil || !ok {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace or user context"}}}
	}
	// Care profiles are owner-managed (AUTH-004), and each one counts
	// against the workspace's plan limit.
	if err := requireOwner(r); err != nil {
		return err
	}

	var req CreateRecipientRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "body", Message: "invalid JSON"}}}
	}

	if req.FullName == "" {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "full_name", Message: "required"}}}
	}
	if req.CareType == "" {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "care_type", Message: "required"}}}
	}

	var dob pgtype.Date
	if s := strings.TrimSpace(req.DateOfBirth); s != "" {
		var err error
		if dob, err = parseDate(s); err != nil {
			return err
		}
	}

	modules := req.EnabledModules
	if modules == nil {
		modules = []string{}
	}

	// Route through the service layer rather than hitting the store directly.
	// The service owns plan-quota enforcement, care-type/module validation, and
	// the onboarding-completed flag, all inside one transaction. The handler
	// previously called CreateCareRecipient itself, which meant the quota was
	// enforced ONLY by the database trigger and its raw SQLSTATE reached the
	// client as a 500 instead of a 403 upgrade prompt (OWN-007).
	careType := domain.CareType(req.CareType)
	mods := make([]domain.Module, 0, len(modules))
	for _, m := range modules {
		mods = append(mods, domain.Module(m))
	}

	input := service.CreateRecipientInput{
		FullName:       req.FullName,
		CareType:       careType,
		EnabledModules: mods,
		WeightKg:       req.WeightKg,
		HeightCm:       req.HeightCm,
	}
	if req.DisplayName != "" {
		input.DisplayName = &req.DisplayName
	}
	if g := strings.TrimSpace(req.Gender); g != "" {
		input.Gender = &g
	}
	if req.PhotoURL != "" {
		if !service.ValidPhotoURL(req.PhotoURL, photoBase(h.Uploader)) {
			return service.ErrValidation{Errors: []service.RecipientError{{Field: "photo_url", Message: "invalid photo URL"}}}
		}
		input.PhotoURL = &req.PhotoURL
	}
	if req.Notes != "" {
		input.Notes = &req.Notes
	}
	if dob.Valid {
		input.DateOfBirth = &dob
	}

	recipientID, err := service.CreateRecipient(r.Context(), h.Queries, h.Pool, workspaceID, userID, input)
	if err != nil {
		return err
	}

	recipient, err := h.Queries.GetCareRecipient(r.Context(), store.GetCareRecipientParams{
		ID:          recipientID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		return fmt.Errorf("load created recipient: %w", err)
	}

	// OWN-008C scoping: caregiver reads are limited to active assignments,
	// so a caregiver who creates a recipient must be auto-assigned to it —
	// otherwise their own creation would be invisible to them. Owners and
	// viewers are role-wide and need no assignment row. Failure is logged
	// upstream by the caller's error, not swallowed silently here.
	if middleware.GetWorkspaceRole(r.Context()) == "caregiver" {
		if _, err := h.Queries.UpsertCaregiverAssignment(r.Context(), store.UpsertCaregiverAssignmentParams{
			WorkspaceID: workspaceID,
			RecipientID: recipient.ID,
			CaregiverID: userID,
		}); err != nil {
			return fmt.Errorf("auto-assign creator: %w", err)
		}
	}

	Created(w, ptr(toRecipientResponse(recipient)))
	return nil
}

func (h *RecipientHandlers) handleListRecipients(w http.ResponseWriter, r *http.Request) error {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	if workspaceID == uuid.Nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace context"}}}
	}

	// ?archived=true returns the archived (soft-deleted) recipients instead of
	// the active ones. A separate query per state keeps the default path a
	// plain scan and makes it impossible to accidentally mix the two.
	var recipients []store.CareRecipient
	var err error
	if r.URL.Query().Get("archived") == "true" {
		recipients, err = h.Queries.ListArchivedCareRecipientsByWorkspace(r.Context(), workspaceID)
	} else {
		recipients, err = h.Queries.ListCareRecipientsByWorkspace(r.Context(), workspaceID)
	}
	if err != nil {
		return fmt.Errorf("list recipients: %w", err)
	}

	// OWN-008C scoping: caregivers see only recipients they are actively
	// assigned to (an empty assignment set means an empty list — a fully
	// revoked caregiver sees nothing). Owners and viewers see everything.
	// Applied after the fetch so the two state queries stay untouched.
	if middleware.GetWorkspaceRole(r.Context()) == "caregiver" {
		userID, ok := middleware.UserIDFromContext(r.Context())
		if !ok {
			return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing user context"}}}
		}
		assigned, err := h.Queries.ListActiveRecipientIDsForCaregiver(r.Context(), store.ListActiveRecipientIDsForCaregiverParams{
			WorkspaceID: workspaceID,
			CaregiverID: userID,
		})
		if err != nil {
			return fmt.Errorf("list caregiver assignments: %w", err)
		}
		allowed := make(map[uuid.UUID]bool, len(assigned))
		for _, id := range assigned {
			allowed[id] = true
		}
		scoped := make([]store.CareRecipient, 0, len(recipients))
		for _, rc := range recipients {
			if allowed[rc.ID] {
				scoped = append(scoped, rc)
			}
		}
		recipients = scoped
	}

	resp := make([]RecipientResponse, len(recipients))
	for i, rc := range recipients {
		resp[i] = toRecipientResponse(rc)
	}
	OK(w, ptr(resp))
	return nil
}

func (h *RecipientHandlers) handleGetRecipient(w http.ResponseWriter, r *http.Request) error {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	if workspaceID == uuid.Nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace context"}}}
	}

	recipientIDStr := chi.URLParam(r, "recipientID")
	recipientID, err := uuid.Parse(recipientIDStr)
	if err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "recipient_id", Message: "invalid UUID"}}}
	}

	recipient, err := h.Queries.GetCareRecipient(r.Context(), store.GetCareRecipientParams{
		ID:          recipientID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return service.ErrRecipientNotFound
		}
		return fmt.Errorf("get recipient: %w", err)
	}

	OK(w, ptr(toRecipientResponse(recipient)))
	return nil
}

func (h *RecipientHandlers) handleUpdateRecipient(w http.ResponseWriter, r *http.Request) error {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	if workspaceID == uuid.Nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace context"}}}
	}
	// Owner-only (PRD AUTH-004), like archive and restore. The writer
	// middleware lets caregivers through, so without this check a caregiver
	// could rewrite the profile.
	if middleware.GetWorkspaceRole(r.Context()) != "owner" {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "only owners can edit recipients"}}}
	}

	recipientIDStr := chi.URLParam(r, "recipientID")
	recipientID, err := uuid.Parse(recipientIDStr)
	if err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "recipient_id", Message: "invalid UUID"}}}
	}

	var req UpdateRecipientRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "body", Message: "invalid JSON"}}}
	}

	// merge builds the update from the row as it is inside the transaction.
	merge := func(existing store.CareRecipient) (store.UpdateCareRecipientParams, error) {
		// Merge fields
		fullName := req.FullName
		if fullName == "" {
			fullName = existing.FullName
		}
		displayName := mergeDisplayName(req.DisplayName, existing.DisplayName)
		careType := req.CareType
		if careType == "" {
			careType = existing.CareType
		} else if !domain.IsValidCareType(careType) {
			return store.UpdateCareRecipientParams{}, service.ErrValidation{Errors: []service.RecipientError{{Field: "care_type", Message: "invalid care type"}}}
		}
		profile, err := mergeProfileDetails(req, existing, time.Now())
		if err != nil {
			return store.UpdateCareRecipientParams{}, err
		}
		photoURL := pgTextFrom(existing.PhotoUrl)
		if req.PhotoURL != nil {
			photoURL = strings.TrimSpace(*req.PhotoURL)
			if photoURL != "" && !service.ValidPhotoURL(photoURL, photoBase(h.Uploader)) {
				return store.UpdateCareRecipientParams{}, service.ErrValidation{Errors: []service.RecipientError{{Field: "photo_url", Message: "invalid photo URL"}}}
			}
		}
		notes := req.Notes
		if notes == "" {
			notes = pgTextFrom(existing.Notes)
		}
		enabledModules := req.EnabledModules
		if enabledModules == nil {
			var m []string
			_ = json.Unmarshal(existing.EnabledModules, &m)
			enabledModules = m
		} else {
			mods := make([]domain.Module, len(enabledModules))
			for i, m := range enabledModules {
				mods[i] = domain.Module(m)
			}
			if errs := service.ValidateModules(mods); len(errs) > 0 {
				return store.UpdateCareRecipientParams{}, service.ErrValidation{Errors: errs}
			}
		}

		modsJSON, _ := json.Marshal(enabledModules)

		params := store.UpdateCareRecipientParams{
			ID:              recipientID,
			FullName:        fullName,
			DisplayName:     pgText(displayName),
			CareType:        careType,
			DateOfBirth:     profile.DateOfBirth,
			Gender:          profile.Gender,
			PhotoUrl:        pgText(photoURL),
			Notes:           pgText(notes),
			// Not editable here (HRC-000); carried over so an edit never erases it.
			MedicalNotes:    existing.MedicalNotes,
			EnabledModules:  modsJSON,
			WorkspaceID:     workspaceID,
			WeightKg:        profile.WeightKg,
			HeightCm:        profile.HeightCm,
		}
		return params, nil
	}

	userID, _ := middleware.UserIDFromContext(r.Context())
	var updated store.CareRecipient
	// The row is locked and read inside the transaction, so a measurement
	// written meanwhile (which takes the same lock) is merged, not undone.
	// A changed weight or height is also a measurement dated today, so the
	// chart has it (RFC §21.3).
	err = h.inTx(r.Context(), func(q *store.Queries) error {
		if _, err := q.LockCareRecipient(r.Context(), store.LockCareRecipientParams{ID: recipientID, WorkspaceID: workspaceID}); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return service.ErrRecipientNotFound
			}
			return fmt.Errorf("lock recipient: %w", err)
		}
		existing, err := q.GetCareRecipient(r.Context(), store.GetCareRecipientParams{ID: recipientID, WorkspaceID: workspaceID})
		if err != nil {
			return fmt.Errorf("get recipient: %w", err)
		}
		params, err := merge(existing)
		if err != nil {
			return err
		}
		updated, err = q.UpdateCareRecipient(r.Context(), params)
		if err != nil {
			return fmt.Errorf("update recipient: %w", err)
		}
		return service.AddProfileMeasurement(r.Context(), q, time.Now(), service.ProfileMeasurement{
			WorkspaceID: workspaceID,
			RecipientID: recipientID,
			UserID:      userID,
			OldWeight:   floatFromNumeric(existing.WeightKg),
			NewWeight:   floatFromNumeric(params.WeightKg),
			OldHeight:   floatFromNumeric(existing.HeightCm),
			NewHeight:   floatFromNumeric(params.HeightCm),
		})
	})
	if err != nil {
		return err
	}

	OK(w, ptr(toRecipientResponse(updated)))
	return nil
}

func (h *RecipientHandlers) handleDeleteRecipient(w http.ResponseWriter, r *http.Request) error {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	if workspaceID == uuid.Nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace context"}}}
	}
	role := middleware.GetWorkspaceRole(r.Context())
	if role != "owner" {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "only owners can delete recipients"}}}
	}

	recipientIDStr := chi.URLParam(r, "recipientID")
	recipientID, err := uuid.Parse(recipientIDStr)
	if err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "recipient_id", Message: "invalid UUID"}}}
	}

	// Medication plans pause with the recipient, so no dose falls due while
	// archived (RFC §21.7).
	err = h.inTx(r.Context(), func(q *store.Queries) error {
		if err := q.DeactivateCareRecipient(r.Context(), store.DeactivateCareRecipientParams{
			ID:          recipientID,
			WorkspaceID: workspaceID,
		}); err != nil {
			return fmt.Errorf("deactivate recipient: %w", err)
		}
		return service.PauseMedicationPlansForArchive(r.Context(), q, workspaceID, recipientID, time.Now())
	})
	if err != nil {
		return err
	}

	response.OK(w, ptr(map[string]string{"status": "archived"}))
	return nil
}

// handleReactivateRecipient restores an archived recipient. Owner-only, mirroring
// the archive guard — a caregiver who cannot archive must not be able to undo one
// either.
func (h *RecipientHandlers) handleReactivateRecipient(w http.ResponseWriter, r *http.Request) error {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	if workspaceID == uuid.Nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace context"}}}
	}
	role := middleware.GetWorkspaceRole(r.Context())
	if role != "owner" {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "only owners can restore recipients"}}}
	}

	recipientID, err := uuid.Parse(chi.URLParam(r, "recipientID"))
	if err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "recipient_id", Message: "invalid UUID"}}}
	}

	err = h.inTx(r.Context(), func(q *store.Queries) error {
		// A restored recipient is one more active profile: the plan's
		// limit applies as it does to creating one. A retried restore of
		// one that is already active adds nothing.
		active, err := q.CareRecipientExistsInWorkspace(r.Context(), store.CareRecipientExistsInWorkspaceParams{
			ID: recipientID, WorkspaceID: workspaceID,
		})
		if err != nil {
			return fmt.Errorf("check recipient active: %w", err)
		}
		if !active {
			if err := service.CheckRecipientQuota(r.Context(), q, workspaceID); err != nil {
				return err
			}
		}
		if err := q.ReactivateCareRecipient(r.Context(), store.ReactivateCareRecipientParams{
			ID:          recipientID,
			WorkspaceID: workspaceID,
		}); err != nil {
			return fmt.Errorf("reactivate recipient: %w", err)
		}
		loc, err := service.LoadWorkspaceLocation(r.Context(), q, workspaceID)
		if err != nil {
			return err
		}
		return service.ResumeMedicationPlansAfterRestore(r.Context(), q, workspaceID, recipientID, time.Now(), loc)
	})
	if err != nil {
		return err
	}

	response.OK(w, ptr(map[string]string{"status": "active"}))
	return nil
}
// inTx runs fn in one transaction.
func (h *RecipientHandlers) inTx(ctx context.Context, fn func(q *store.Queries) error) error {
	tx, err := h.Pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := fn(h.Queries.WithTx(tx)); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit tx: %w", err)
	}
	return nil
}
