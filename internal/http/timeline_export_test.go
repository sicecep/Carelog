package http

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// The Linimasa PDF export through the real recipient routes. Skipped without
// a database.

func (f healthHTTPFixture) setExportPlan(t *testing.T, plan string) {
	t.Helper()
	_, err := f.pool.Exec(context.Background(),
		`UPDATE workspaces SET plan = $1, timezone = 'Asia/Jakarta'
		 WHERE id = (SELECT workspace_id FROM care_recipients WHERE id = $2)`, plan, f.recipient)
	require.NoError(t, err)
}

func exportPath(from, to string) string {
	return "/timeline/export?from=" + from + "&to=" + to
}

func lastWeek() (string, string) {
	today := time.Now().In(time.FixedZone("WIB", 7*3600))
	return today.AddDate(0, 0, -6).Format("2006-01-02"), today.Format("2006-01-02")
}

func errorCode(t *testing.T, body []byte) string {
	t.Helper()
	var env struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	require.NoError(t, json.Unmarshal(body, &env), string(body))
	return env.Error.Code
}

func TestTimelineExportHTTP(t *testing.T) {
	from, to := lastWeek()

	t.Run("owner on Starter downloads a PDF", func(t *testing.T) {
		f := newHealthHTTPFixture(t, "owner")
		f.setExportPlan(t, "starter")
		w := f.do(t, http.MethodGet, exportPath(from, to), "")
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		require.Equal(t, "application/pdf", w.Header().Get("Content-Type"))
		require.Equal(t, `attachment; filename="linimasa-oma-`+from+`_`+to+`.pdf"`, w.Header().Get("Content-Disposition"))
		require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		require.True(t, bytes.HasPrefix(w.Body.Bytes(), []byte("%PDF-")))
	})
	t.Run("caregivers are refused", func(t *testing.T) {
		f := newHealthHTTPFixture(t, "caregiver")
		f.setExportPlan(t, "starter")
		_, err := f.pool.Exec(context.Background(),
			`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id)
			 SELECT r.workspace_id, r.id, m.user_id FROM care_recipients r
			 JOIN workspace_members m ON m.workspace_id = r.workspace_id WHERE r.id = $1`, f.recipient)
		require.NoError(t, err)
		w := f.do(t, http.MethodGet, exportPath(from, to), "")
		require.Equal(t, http.StatusForbidden, w.Code, w.Body.String())
	})
	t.Run("Free needs an upgrade", func(t *testing.T) {
		f := newHealthHTTPFixture(t, "owner")
		f.setExportPlan(t, "free")
		w := f.do(t, http.MethodGet, exportPath(from, to), "")
		require.Equal(t, "upgrade_required", errorCode(t, w.Body.Bytes()))
	})
	t.Run("more than 31 days is refused", func(t *testing.T) {
		f := newHealthHTTPFixture(t, "owner")
		f.setExportPlan(t, "pro")
		w := f.do(t, http.MethodGet, exportPath("2026-01-01", "2026-02-01"), "")
		require.Equal(t, http.StatusBadRequest, w.Code, w.Body.String())
		require.Contains(t, w.Body.String(), "at most 31 days per file")
	})
	t.Run("another workspace's recipient is not found and gets no PDF", func(t *testing.T) {
		f, other := newHealthHTTPFixture(t, "owner"), newHealthHTTPFixture(t, "owner")
		f.setExportPlan(t, "starter")
		f.recipient = other.recipient
		w := f.do(t, http.MethodGet, exportPath(from, to), "")
		require.Equal(t, http.StatusNotFound, w.Code, w.Body.String())
		require.NotEqual(t, "application/pdf", w.Header().Get("Content-Type"))
	})
}
