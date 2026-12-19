package http

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/sicecep/carelog/internal/service"
)

// Doctor visits (HRC-004, owner-only) and health photos on visits and
// vaccine records (HRC-003 (6)), RFC §21.5. Access rules live in the
// service; the photo routes also check them before reading the upload.

func registerVisitRoutes(r chi.Router, h *HealthHandlers) {
	r.Get("/visits", HandlerFunc(h.handleListVisits).Wrap())
	r.Post("/visits", HandlerFunc(h.handleAddVisit).Wrap())
	r.Patch("/visits/{visitID}", HandlerFunc(h.handleUpdateVisit).Wrap())
	r.Delete("/visits/{visitID}", HandlerFunc(h.handleDeleteVisit).Wrap())
	r.Post("/visits/{visitID}/files", HandlerFunc(h.handleAddVisitFile).Wrap())
	r.Post("/vaccinations/{vaccinationID}/files", HandlerFunc(h.handleAddVaccinationFile).Wrap())
	r.Delete("/files/{fileID}", HandlerFunc(h.handleDeleteHealthFile).Wrap())
}

func pathUUID(r *http.Request, param, field string) (uuid.UUID, error) {
	id, err := uuid.Parse(chi.URLParam(r, param))
	if err != nil {
		return uuid.Nil, service.ErrValidation{Errors: []service.RecipientError{{Field: field, Message: "invalid UUID"}}}
	}
	return id, nil
}

func (h *HealthHandlers) handleListVisits(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	list, err := h.Service.Visits(r.Context(), a)
	if err != nil {
		return err
	}
	OK(w, &list)
	return nil
}

func (h *HealthHandlers) handleAddVisit(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	var in service.VisitInput
	if err := decodeHealthBody(w, r, &in); err != nil {
		return err
	}
	v, err := h.Service.AddVisit(r.Context(), a, in)
	if err != nil {
		return err
	}
	Created(w, &v)
	return nil
}

// handleUpdateVisit takes the full record, not a partial patch.
func (h *HealthHandlers) handleUpdateVisit(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	id, err := pathUUID(r, "visitID", "visit_id")
	if err != nil {
		return err
	}
	var in service.VisitInput
	if err := decodeHealthBody(w, r, &in); err != nil {
		return err
	}
	v, err := h.Service.UpdateVisit(r.Context(), a, id, in)
	if err != nil {
		return err
	}
	OK(w, &v)
	return nil
}

func (h *HealthHandlers) handleDeleteVisit(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	id, err := pathUUID(r, "visitID", "visit_id")
	if err != nil {
		return err
	}
	if err := h.Service.DeleteVisit(r.Context(), a, id); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (h *HealthHandlers) handleAddVisitFile(w http.ResponseWriter, r *http.Request) error {
	id, err := pathUUID(r, "visitID", "visit_id")
	if err != nil {
		return err
	}
	return h.addHealthFile(w, r, service.FileParent{VisitID: id}, service.HealthSectionVisits)
}

func (h *HealthHandlers) handleAddVaccinationFile(w http.ResponseWriter, r *http.Request) error {
	id, err := pathUUID(r, "vaccinationID", "vaccination_id")
	if err != nil {
		return err
	}
	return h.addHealthFile(w, r, service.FileParent{VaccinationID: id}, service.HealthSectionVaccines)
}

// addHealthFile refuses a forbidden role before reading the upload, then
// hands the checked bytes to the service.
func (h *HealthHandlers) addHealthFile(w http.ResponseWriter, r *http.Request, p service.FileParent, section service.HealthSection) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	if !service.CanAccessHealth(a.Role, section, true) {
		return service.ErrHealthForbidden
	}
	data, ext, err := readPhoto(r)
	if err != nil {
		return err
	}
	f, err := h.Service.AddHealthFile(r.Context(), a, p, data, ext)
	if err != nil {
		return err
	}
	Created(w, &f)
	return nil
}

func (h *HealthHandlers) handleDeleteHealthFile(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	id, err := pathUUID(r, "fileID", "file_id")
	if err != nil {
		return err
	}
	if err := h.Service.DeleteHealthFile(r.Context(), a, id); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}
