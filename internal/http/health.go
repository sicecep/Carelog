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
		r.Get("/vaccinations", HandlerFunc(h.handleListVaccinations).Wrap())
		r.Post("/vaccinations", HandlerFunc(h.handleAddVaccination).Wrap())
		r.Patch("/vaccinations/{vaccinationID}", HandlerFunc(h.handleUpdateVaccination).Wrap())
		r.Delete("/vaccinations/{vaccinationID}", HandlerFunc(h.handleDeleteVaccination).Wrap())
		registerMedicationRoutes(r, h)
		registerVisitRoutes(r, h)
		registerChartRoutes(r, h)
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
	OK(w, newHealthCardResponse(card))
	return nil
}

// healthCardResponse adds an opaque version to the card. The client sends it
// back unchanged as expected_version. It is a string, not updated_at, so a
// client that parses dates cannot round it to milliseconds and turn every
// later save into a 409.
type healthCardResponse struct {
	*service.StoredHealthCard
	Version string `json:"version"`
}

func newHealthCardResponse(c *service.StoredHealthCard) *healthCardResponse {
	return &healthCardResponse{StoredHealthCard: c, Version: c.UpdatedAt.UTC().Format(time.RFC3339Nano)}
}

// putHealthCardRequest is the card plus the version it was loaded with
// (null for the first save).
type putHealthCardRequest struct {
	service.HealthCard
	ExpectedVersion *string `json:"expected_version"`
	// Partial is set by a client that edited a locked (Free) card: only the
	// allergies and contacts are saved, whatever the plan is now.
	Partial bool `json:"partial"`
}

func (h *HealthHandlers) handlePutCard(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	var req putHealthCardRequest
	if err := decodeHealthBody(w, r, &req); err != nil {
		return err
	}
	var expected *time.Time
	if req.ExpectedVersion != nil {
		t, err := time.Parse(time.RFC3339Nano, *req.ExpectedVersion)
		if err != nil {
			return service.ErrValidation{Errors: []service.RecipientError{{Field: "expected_version", Message: "must be the version from the last load"}}}
		}
		expected = &t
	}
	save := h.Service.SaveCard
	if req.Partial {
		save = h.Service.SaveCardPartial
	}
	card, err := save(r.Context(), a, req.HealthCard, expected)
	if err != nil {
		return err
	}
	OK(w, newHealthCardResponse(card))
	return nil
}

// decodeHealthBody reads a bounded JSON body. The decode error is never
// returned: it can quote the submitted health values.
func decodeHealthBody(w http.ResponseWriter, r *http.Request, dst any) error {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxHealthBodyBytes)).Decode(dst); err != nil {
		var tooBig *http.MaxBytesError
		msg := "invalid JSON"
		if errors.As(err, &tooBig) {
			msg = "request body too large"
		}
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "body", Message: msg}}}
	}
	return nil
}

func vaccinationID(r *http.Request) (uuid.UUID, error) {
	id, err := uuid.Parse(chi.URLParam(r, "vaccinationID"))
	if err != nil {
		return uuid.Nil, service.ErrValidation{Errors: []service.RecipientError{{Field: "vaccination_id", Message: "invalid UUID"}}}
	}
	return id, nil
}

func (h *HealthHandlers) handleListVaccinations(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	list, err := h.Service.Vaccinations(r.Context(), a)
	if err != nil {
		return err
	}
	OK(w, &list)
	return nil
}

func (h *HealthHandlers) handleAddVaccination(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	var in service.VaccinationInput
	if err := decodeHealthBody(w, r, &in); err != nil {
		return err
	}
	v, err := h.Service.AddVaccination(r.Context(), a, in)
	if err != nil {
		return err
	}
	Created(w, &v)
	return nil
}

// handleUpdateVaccination takes the full record, not a partial patch.
func (h *HealthHandlers) handleUpdateVaccination(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	id, err := vaccinationID(r)
	if err != nil {
		return err
	}
	var in service.VaccinationInput
	if err := decodeHealthBody(w, r, &in); err != nil {
		return err
	}
	v, err := h.Service.UpdateVaccination(r.Context(), a, id, in)
	if err != nil {
		return err
	}
	OK(w, &v)
	return nil
}

func (h *HealthHandlers) handleDeleteVaccination(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	id, err := vaccinationID(r)
	if err != nil {
		return err
	}
	if err := h.Service.DeleteVaccination(r.Context(), a, id); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}
