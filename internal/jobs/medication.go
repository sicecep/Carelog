package jobs

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/hibiken/asynq"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/sicecep/carelog/internal/service"
)

// TaskMedicationSweep marks unrecorded medication doses and notifies owners
// (PRD §6.12 HRC-002). It runs on the overdue sweep's interval: a dose is
// flagged within 15 minutes of becoming 60 minutes late.
const TaskMedicationSweep = "health:medication-sweep"

// MedicationSweepPayload carries the fire time, for the TaskID.
type MedicationSweepPayload struct {
	FiredAt string `json:"fired_at"` // RFC3339
}

// NewMedicationSweepTask builds the sweep task, its TaskID bucketed to the
// interval so racing ticks collapse into one sweep.
func NewMedicationSweepTask(firedAt time.Time) (*asynq.Task, []asynq.Option) {
	bucket := firedAt.UTC().Truncate(OverdueSweepInterval).Format("20060102T150405Z")
	return asynq.NewTask(TaskMedicationSweep, mustJSON(MedicationSweepPayload{
			FiredAt: firedAt.UTC().Format(time.RFC3339),
		})),
		[]asynq.Option{
			asynq.Queue(QueueDigest),
			asynq.MaxRetry(3),
			asynq.Timeout(5 * time.Minute),
			asynq.TaskID("medication-sweep:" + bucket),
		}
}

// MedicationSweepHandler runs the sweep.
type MedicationSweepHandler struct {
	Pool   *pgxpool.Pool
	Logger *slog.Logger
}

var _ asynq.Handler = (*MedicationSweepHandler)(nil)

// ProcessTask marks the doses. Logs carry counts only, never names.
func (h *MedicationSweepHandler) ProcessTask(ctx context.Context, t *asynq.Task) error {
	var p MedicationSweepPayload
	if err := json.Unmarshal(t.Payload(), &p); err != nil {
		return fmt.Errorf("jobs: decode medication sweep payload: %w", err)
	}
	marked, err := service.SweepUnrecordedDoses(ctx, h.Pool, time.Now())
	if err != nil {
		h.Logger.Error("medication sweep failed", "fired_at", p.FiredAt, "error", err)
		return fmt.Errorf("jobs: sweep unrecorded doses: %w", err)
	}
	if marked > 0 {
		h.Logger.Info("unrecorded doses marked", "count", marked, "fired_at", p.FiredAt)
	}
	return nil
}
