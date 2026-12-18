package http

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/http/middleware"
	"github.com/sicecep/carelog/internal/service"
)

// maxHealthBodyBytes bounds a health card body. A full card at every limit
// is well under 32 KiB.
const maxHealthBodyBytes = 64 << 10

// HealthHandlers serves /recipients/{recipientID}/health (RFC §21.5). The
// routes register inside RegisterRecipientRoutes's single group, behind
// RequireAssignmentAccess. Access rules live in the service.
type HealthHandlers struct {
	Service *service.HealthService
}

func registerHealthRoutes(r chi.Router, h *HealthHandlers) {
	r.Route("/health", func(r chi.Router) {
		r.Use(noStore)
		r.Get("/", HandlerFunc(h.handleOverview).Wrap())
		r.Post("/consent", HandlerFunc(h.handleConsent).Wrap())
		r.Get("/card", HandlerFunc(h.handleGetCard).Wrap())
		r.Put("/card", HandlerFunc(h.handlePutCard).Wrap())
	})
}

// noStore keeps health responses out of browser and proxy caches.
func noStore(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func healthActor(r *http.Request) (service.HealthActor, error) {
	workspaceID := middleware.GetWorkspaceID(r.Context())
	userID, ok := middleware.UserIDFromContext(r.Context())
	if workspaceID == uuid.Nil || !ok {
		return service.HealthActor{}, service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace context"}}}
	}
	recipientID, err := uuid.Parse(chi.URLParam(r, "recipientID"))
	if err != nil {
		return service.HealthActor{}, service.ErrValidation{Errors: []service.RecipientError{{Field: "recipient_id", Message: "invalid UUID"}}}
	}
	return service.HealthActor{
		WorkspaceID: workspaceID,
		RecipientID: recipientID,
		UserID:      userID,
		Role:        domain.Role(middleware.GetWorkspaceRole(r.Context())),
	}, nil
}

func (h *HealthHandlers) handleOverview(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	ov, err := h.Service.Overview(r.Context(), a)
	if err != nil {
		return err
	}
	OK(w, &ov)
	return nil
}

func (h *HealthHandlers) handleConsent(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	if err := h.Service.AcceptConsent(r.Context(), a); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (h *HealthHandlers) handleGetCard(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	card, err := h.Service.Card(r.Context(), a)
	if err != nil {
		return err
	}
	if card == nil {
		// Envelope omits a nil data field; the client expects an explicit
		// null for "no card yet".
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":null}` + "\n"))
		return nil
	}
	OK(w, card)
	return nil
}

// putHealthCardRequest is the card plus the version it was loaded with
// (null for the first save).
type putHealthCardRequest struct {
	service.HealthCard
	ExpectedUpdatedAt *time.Time `json:"expected_updated_at"`
}

func (h *HealthHandlers) handlePutCard(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	var req putHealthCardRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxHealthBodyBytes)).Decode(&req); err != nil {
		var tooBig *http.MaxBytesError
		msg := "invalid JSON"
		if errors.As(err, &tooBig) {
			msg = "request body too large"
		}
		// The decode error is not returned: it can quote the submitted values.
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "body", Message: msg}}}
	}
	card, err := h.Service.SaveCard(r.Context(), a, req.HealthCard, req.ExpectedUpdatedAt)
	if err != nil {
		return err
	}
	OK(w, card)
	return nil
}
