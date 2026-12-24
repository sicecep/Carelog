package http

import (
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/service"
)

// Growth and vitals charts, body measurements and the doctor summary
// (PRD §6.12 HRC-005/006, RFC §21.8). Access rules live in the service.

func registerChartRoutes(r chi.Router, h *HealthHandlers) {
	r.Get("/charts", HandlerFunc(h.handleCharts).Wrap())
	r.Post("/measurements", HandlerFunc(h.handleAddMeasurement).Wrap())
	r.Delete("/measurements/{measurementID}", HandlerFunc(h.handleDeleteMeasurement).Wrap())
	r.Get("/summary", HandlerFunc(h.handleSummary).Wrap())
}

// chartResponse is one metric's points.
type chartResponse struct {
	Metric domain.ChartMetric   `json:"metric"`
	Range  service.ChartRange   `json:"range"`
	Unit   string               `json:"unit"`
	Points []service.ChartPoint `json:"points"`
}

// chartUnit is the display unit; height has no vital spec.
func chartUnit(m domain.ChartMetric) string {
	if m == domain.ChartMetricHeight {
		return "cm"
	}
	return domain.VitalSpecs[domain.LogSubcategory(m)].Unit
}

// handleCharts answers the index without a metric, and one metric's
// points with metric and range.
func (h *HealthHandlers) handleCharts(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	q := r.URL.Query()
	if !q.Has("metric") && !q.Has("range") {
		idx, err := h.Service.ChartIndex(r.Context(), a)
		if err != nil {
			return err
		}
		OK(w, &idx)
		return nil
	}
	metric := domain.ChartMetric(q.Get("metric"))
	rng := service.ChartRange(q.Get("range"))
	pts, err := h.Service.ChartPoints(r.Context(), a, metric, rng)
	if err != nil {
		return err
	}
	OK(w, &chartResponse{Metric: metric, Range: rng, Unit: chartUnit(metric), Points: pts})
	return nil
}

func (h *HealthHandlers) handleAddMeasurement(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	var in service.MeasurementInput
	if err := decodeHealthBody(w, r, &in); err != nil {
		return err
	}
	m, err := h.Service.AddMeasurement(r.Context(), a, in)
	if err != nil {
		return err
	}
	Created(w, &m)
	return nil
}

func (h *HealthHandlers) handleDeleteMeasurement(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	id, err := pathUUID(r, "measurementID", "measurement_id")
	if err != nil {
		return err
	}
	if err := h.Service.DeleteMeasurement(r.Context(), a, id); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

// summaryRequest reads ?from=&to=&sections=a,b&insurance=1. The service
// checks the period and the sections against the plan; this only refuses
// what cannot be parsed.
func summaryRequest(r *http.Request) (service.SummaryRequest, error) {
	q := r.URL.Query()
	req := service.SummaryRequest{From: q.Get("from"), To: q.Get("to")}
	var errs []service.RecipientError
	for _, f := range []struct{ name, value string }{{"from", req.From}, {"to", req.To}} {
		if _, err := time.Parse(time.DateOnly, f.value); err != nil {
			errs = append(errs, service.RecipientError{Field: f.name, Message: "must be a date (YYYY-MM-DD)"})
		}
	}
	for _, s := range strings.Split(q.Get("sections"), ",") {
		if s = strings.TrimSpace(s); s != "" {
			req.Sections = append(req.Sections, s)
		}
	}
	if len(req.Sections) == 0 {
		errs = append(errs, service.RecipientError{Field: "sections", Message: "pick at least one section"})
	}
	switch q.Get("insurance") {
	case "", "0":
	case "1":
		req.Insurance = true
	default:
		errs = append(errs, service.RecipientError{Field: "insurance", Message: "must be 0 or 1"})
	}
	if len(errs) > 0 {
		return service.SummaryRequest{}, service.ErrValidation{Errors: errs}
	}
	return req, nil
}

func (h *HealthHandlers) handleSummary(w http.ResponseWriter, r *http.Request) error {
	a, err := healthActor(r)
	if err != nil {
		return err
	}
	req, err := summaryRequest(r)
	if err != nil {
		return err
	}
	sum, err := h.Service.Summary(r.Context(), a, req)
	if err != nil {
		return err
	}
	OK(w, &sum)
	return nil
}
