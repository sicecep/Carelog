package http

import (
	"bytes"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/http/middleware"
	"github.com/sicecep/carelog/internal/pdf/timelinepdf"
	"github.com/sicecep/carelog/internal/service"
)

// handleExportTimeline handles
// GET /api/v1/recipients/{recipientID}/timeline/export?from=YYYY-MM-DD&to=YYYY-MM-DD
// and answers the Linimasa for the range as a PDF download. Owner only,
// Starter and Pro. Nothing is stored.
func (h *ReportHandlers) handleExportTimeline(w http.ResponseWriter, r *http.Request) error {
	started := time.Now()
	workspaceID := middleware.GetWorkspaceID(r.Context())
	userID, ok := middleware.UserIDFromContext(r.Context())
	if workspaceID == uuid.Nil || !ok {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "auth", Message: "missing workspace context"}}}
	}
	recipientID, err := uuid.Parse(chi.URLParam(r, "recipientID"))
	if err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "recipient_id", Message: "invalid UUID"}}}
	}
	actor := service.TimelineExportActor{
		WorkspaceID: workspaceID, RecipientID: recipientID, UserID: userID,
		Role: domain.Role(middleware.GetWorkspaceRole(r.Context())),
	}
	req := service.TimelineExportRequest{From: r.URL.Query().Get("from"), To: r.URL.Query().Get("to")}
	export, err := service.BuildTimelineExport(r.Context(), h.Queries, actor, req, time.Now())
	if err != nil {
		return err
	}

	// Render fully before writing, so a failure still answers JSON instead
	// of half a PDF.
	var buf bytes.Buffer
	pages, err := timelinepdf.Render(&buf, export)
	if err != nil {
		return fmt.Errorf("export timeline: %w", err)
	}
	h.logger().InfoContext(r.Context(), "timeline export",
		"recipient_id", recipientID, "days", len(export.Days), "pages", pages,
		"ms", time.Since(started).Milliseconds())

	w.Header().Set("Content-Type", "application/pdf")
	w.Header().Set("Content-Disposition", `attachment; filename="`+timelinepdf.Filename(export)+`"`)
	w.Header().Set("Content-Length", strconv.Itoa(buf.Len()))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	if _, err := w.Write(buf.Bytes()); err != nil {
		h.logger().WarnContext(r.Context(), "timeline export: write response", "error", err)
	}
	return nil
}

func (h *ReportHandlers) logger() *slog.Logger {
	if h.Logger != nil {
		return h.Logger
	}
	return slog.Default()
}
