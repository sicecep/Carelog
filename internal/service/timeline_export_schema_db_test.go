package service_test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// The plan_configs column behind the Linimasa PDF export matches the domain
// constants. Skipped without TEST_DATABASE_URL.
func TestTimelineExportSchema(t *testing.T) {
	f := newHealthFixture(t)
	rows, err := f.pool.Query(context.Background(), `SELECT plan, timeline_export FROM plan_configs`)
	require.NoError(t, err)
	got := map[string]bool{}
	for rows.Next() {
		var plan string
		var on bool
		require.NoError(t, rows.Scan(&plan, &on))
		got[plan] = on
	}
	require.NoError(t, rows.Err())
	want := map[string]bool{}
	for _, p := range domain.Plans {
		want[p.String()] = domain.PlanLimits[p].TimelineExport
	}
	require.Equal(t, want, got)
}

// sqlc's schema mirrors the migration: the generated PlanConfig carries the
// flag (compile-time check).
var _ = store.PlanConfig{TimelineExport: true}
