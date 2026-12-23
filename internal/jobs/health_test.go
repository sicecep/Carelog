package jobs

import (
	"context"
	"io"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/hibiken/asynq"
	"github.com/stretchr/testify/require"
)

func taskIDOf(t *testing.T, opts []asynq.Option) string {
	t.Helper()
	for _, o := range opts {
		if s := o.String(); strings.HasPrefix(s, "TaskID(") {
			return s
		}
	}
	t.Fatal("no TaskID option found")
	return ""
}

// Both health sweeps bucket their TaskIDs to the interval and never share an
// ID with each other or the medication sweep.
func TestCheckupSweepHandler(t *testing.T) {
	base := time.Date(2027, 1, 7, 2, 0, 0, 0, time.UTC)
	_, a := NewCheckupSweepTask(base.Add(time.Minute))
	_, b := NewCheckupSweepTask(base.Add(14 * time.Minute))
	_, c := NewCheckupSweepTask(base.Add(16 * time.Minute))
	require.Equal(t, taskIDOf(t, a), taskIDOf(t, b))
	require.NotEqual(t, taskIDOf(t, a), taskIDOf(t, c))
	_, med := NewMedicationSweepTask(base)
	_, own := NewCheckupSweepTask(base)
	require.NotEqual(t, taskIDOf(t, med), taskIDOf(t, own))

	task, _ := NewCheckupSweepTask(base)
	require.Equal(t, "health:checkup_sweep", task.Type())

	h := &HealthSweepHandler{Logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	require.Error(t, h.ProcessTask(context.Background(), asynq.NewTask(TaskCheckupSweep, []byte("{"))))
}

func TestFileDeletionSweepHandler(t *testing.T) {
	base := time.Date(2027, 1, 7, 2, 0, 0, 0, time.UTC)
	_, a := NewFileDeletionSweepTask(base)
	_, b := NewCheckupSweepTask(base)
	require.NotEqual(t, taskIDOf(t, a), taskIDOf(t, b))

	task, _ := NewFileDeletionSweepTask(base)
	require.Equal(t, "health:file_deletion_sweep", task.Type())

	h := &HealthSweepHandler{Logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	require.Error(t, h.ProcessTask(context.Background(), asynq.NewTask(TaskFileDeletionSweep, []byte("{"))))
	require.Error(t, h.ProcessTask(context.Background(), asynq.NewTask("health:unknown", []byte("{}"))))
}
