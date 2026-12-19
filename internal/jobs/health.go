package jobs

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/hibiken/asynq"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/sicecep/carelog/internal/media"
	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// The health record sweeps (RFC §21.6–21.7): check-up reminders (HRC-004)
// and the private photo deletion outbox. Both run on the overdue sweep's
// interval.
const (
	TaskCheckupSweep      = "health:checkup_sweep"
	TaskFileDeletionSweep = "health:file_deletion_sweep"
)

// HealthSweepPayload carries the fire time, for the TaskID.
type HealthSweepPayload struct {
	FiredAt string `json:"fired_at"` // RFC3339
}

// NewCheckupSweepTask builds the check-up reminder sweep.
func NewCheckupSweepTask(firedAt time.Time) (*asynq.Task, []asynq.Option) {
	return newHealthSweepTask(TaskCheckupSweep, "checkup-sweep:", firedAt)
}

// NewFileDeletionSweepTask builds the photo deletion sweep.
func NewFileDeletionSweepTask(firedAt time.Time) (*asynq.Task, []asynq.Option) {
	return newHealthSweepTask(TaskFileDeletionSweep, "file-deletion-sweep:", firedAt)
}

// newHealthSweepTask buckets the TaskID to the interval so racing ticks
// collapse into one sweep.
func newHealthSweepTask(typ, idPrefix string, firedAt time.Time) (*asynq.Task, []asynq.Option) {
	bucket := firedAt.UTC().Truncate(OverdueSweepInterval).Format("20060102T150405Z")
	return asynq.NewTask(typ, mustJSON(HealthSweepPayload{FiredAt: firedAt.UTC().Format(time.RFC3339)})),
		[]asynq.Option{
			asynq.Queue(QueueDigest),
			asynq.MaxRetry(3),
			asynq.Timeout(5 * time.Minute),
			asynq.TaskID(idPrefix + bucket),
		}
}

// HealthSweepHandler runs both health sweeps. Files may be nil: the
// deletion sweep then leaves the outbox for a process that has storage.
type HealthSweepHandler struct {
	Pool   *pgxpool.Pool
	Files  media.PrivateStore
	Logger *slog.Logger
}

var _ asynq.Handler = (*HealthSweepHandler)(nil)

// ProcessTask runs the sweep the task names. Logs carry counts only.
func (h *HealthSweepHandler) ProcessTask(ctx context.Context, t *asynq.Task) error {
	var p HealthSweepPayload
	if err := json.Unmarshal(t.Payload(), &p); err != nil {
		return fmt.Errorf("jobs: decode %s payload: %w", t.Type(), err)
	}
	switch t.Type() {
	case TaskCheckupSweep:
		n, err := service.SweepCheckupReminders(ctx, store.New(h.Pool), time.Now())
		if err != nil {
			h.Logger.Error("check-up sweep failed", "fired_at", p.FiredAt, "error", err)
			return fmt.Errorf("jobs: sweep check-up reminders: %w", err)
		}
		if n > 0 {
			h.Logger.Info("check-up reminders sent", "count", n, "fired_at", p.FiredAt)
		}
	case TaskFileDeletionSweep:
		n, err := service.SweepFileDeletions(ctx, h.Pool, h.Files, time.Now(), h.Logger)
		if err != nil {
			h.Logger.Error("health file deletion sweep failed", "fired_at", p.FiredAt, "error", err)
			return fmt.Errorf("jobs: sweep health file deletions: %w", err)
		}
		if n > 0 {
			h.Logger.Info("health files deleted", "count", n, "fired_at", p.FiredAt)
		}
	default:
		return fmt.Errorf("jobs: unknown health task %q", t.Type())
	}
	return nil
}
