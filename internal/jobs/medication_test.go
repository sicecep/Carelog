package jobs

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Two ticks inside one interval share a TaskID, so a restart on a boundary
// does not run the medication sweep twice.
func TestNewMedicationSweepTask_BucketsTaskID(t *testing.T) {
	base := time.Date(2027, 1, 4, 10, 0, 0, 0, time.UTC)
	idFor := func(at time.Time) string {
		_, opts := NewMedicationSweepTask(at)
		for _, o := range opts {
			if s := o.String(); strings.HasPrefix(s, "TaskID(") {
				return s
			}
		}
		t.Fatal("no TaskID option found")
		return ""
	}
	require.Equal(t, idFor(base.Add(time.Minute)), idFor(base.Add(14*time.Minute)))
	require.NotEqual(t, idFor(base.Add(time.Minute)), idFor(base.Add(16*time.Minute)))
	require.NotEqual(t, idFor(base), func() string { _, o := NewOverdueSweepTask(base); return o[3].String() }(),
		"the medication sweep must not share the task sweep's ID")

	task, _ := NewMedicationSweepTask(base)
	require.Equal(t, TaskMedicationSweep, task.Type())
	require.Equal(t, "health:medication-sweep", TaskMedicationSweep)
}
