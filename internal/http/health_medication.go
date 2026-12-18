package http

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/sicecep/carelog/internal/service"
)

// Medication plan routes under /recipients/{recipientID}/health (RFC §21.5).

func registerMedicationRoutes(r chi.Router, h *HealthHandlers) {
	r.Get("/medications", HandlerFunc(h.handleListMedicationPlans).Wrap())
	r.Post("/medications", HandlerFunc(h.handleAddMedicationPlan).Wrap())
	r.Put("/medications/{planID}", HandlerFunc(h.handleUpdateMedicationPlan).Wrap())
	r.Post("/medications/{planID}/stop", HandlerFunc(h.handleStopMedicationPlan).Wrap())
	r.Get("/doses", HandlerFunc(h.handleListDoses).Wrap())
	r.Post("/doses", HandlerFunc(h.handleRecordDose).Wrap())
}

func planID(r *http.Request) (uuid.UUID, error) {
	id, err := uuid.Parse(chi.URLParam(r, "planID"))
	if err != nil {
		return uuid.Nil, service.ErrValidation{Errors: []service.RecipientError{{Field: "plan_id", Message: "invalid UUID"}}}
	}
	return id, nil
}

func (h *HealthHandlers) handleListMedicationPlans(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	list, err := h.Service.MedicationPlans(r.Context(), a)
	if err != nil {
		return err
	}
	OK(w, &list)
	return nil
}

func (h *HealthHandlers) handleAddMedicationPlan(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	var in service.MedicationPlanInput
	if err := decodeHealthBody(w, r, &in); err != nil {
		return err
	}
	p, err := h.Service.AddMedicationPlan(r.Context(), a, in)
	if err != nil {
		return err
	}
	Created(w, &p)
	return nil
}

// handleUpdateMedicationPlan answers with the replacement plan and its new ID.
func (h *HealthHandlers) handleUpdateMedicationPlan(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	id, err := planID(r)
	if err != nil {
		return err
	}
	var in service.MedicationPlanInput
	if err := decodeHealthBody(w, r, &in); err != nil {
		return err
	}
	p, err := h.Service.UpdateMedicationPlan(r.Context(), a, id, in)
	if err != nil {
		return err
	}
	OK(w, &p)
	return nil
}

func (h *HealthHandlers) handleStopMedicationPlan(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	id, err := planID(r)
	if err != nil {
		return err
	}
	if err := h.Service.StopMedicationPlan(r.Context(), a, id); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

// handleListDoses lists the doses of ?date=YYYY-MM-DD (default today).
func (h *HealthHandlers) handleListDoses(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	list, err := h.Service.Doses(r.Context(), a, r.URL.Query().Get("date"))
	if err != nil {
		return err
	}
	OK(w, &list)
	return nil
}

func (h *HealthHandlers) handleRecordDose(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	var in service.RecordDoseInput
	if err := decodeHealthBody(w, r, &in); err != nil {
		return err
	}
	v, err := h.Service.RecordDose(r.Context(), a, in)
	if err != nil {
		return err
	}
	Created(w, &v)
	return nil
}
