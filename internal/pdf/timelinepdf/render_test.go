package timelinepdf

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/service"
)

func jakarta(t *testing.T) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation("Asia/Jakarta")
	require.NoError(t, err)
	return loc
}

func day(d int) time.Time { return time.Date(2026, 12, d, 0, 0, 0, 0, time.UTC) }

func sampleExport(t *testing.T, days, entriesPerDay int, note string) service.TimelineExport {
	t.Helper()
	loc := jakarta(t)
	sari := uuid.New()
	e := service.TimelineExport{
		RecipientName: "Eyang Putri", WorkspaceName: "Keluarga Santoso", Locale: "id",
		From: day(1), To: day(days), CreatedOn: day(24), Location: loc,
	}
	for d := 1; d <= days; d++ {
		at := func(h int) time.Time { return time.Date(2026, 12, d, h, 10, 0, 0, loc) }
		var entries []service.ExportEntry
		for i := 0; i < entriesPerDay; i++ {
			text := note
			entries = append(entries, service.ExportEntry{
				At: at(5 + i%18), Category: "meal", Subcategory: "breakfast", ValueText: &text,
				PhotoCount: i % 2, ByID: sari, ByName: "Sari Wulandari", ByRole: domain.RoleCaregiver,
			})
		}
		dose := []byte(`{"plan_id":"p","status":"given","name":"Amlodipin","dose":"1 tablet"}`)
		bp := []byte(`{"systolic":120,"diastolic":80}`)
		n := 2.0
		entries = append(entries,
			service.ExportEntry{At: at(8), Category: "medication", ValueJSON: dose, ByID: sari, ByName: "Sari"},
			service.ExportEntry{At: at(9), Category: "health", Subcategory: "blood_pressure", ValueJSON: bp, ByID: sari},
			service.ExportEntry{At: at(19), Category: "meal", Subcategory: "snack", ValueNumber: &n, IsSummary: true, ByID: sari, ByName: "Sari"},
		)
		action := "Dikompres es"
		out := at(15)
		groups := service.GroupExportDay(entries,
			[]service.ExportIncident{{At: at(10), Type: "fall", Severity: "high", Description: "Terpeleset di kamar mandi", ActionTaken: &action, PhotoCount: 1}},
			[]service.ExportShift{{CheckedInAt: at(7), CheckedOutAt: &out, ByName: "Sari"}}, loc)
		if d == 2 {
			groups = nil
		}
		e.Days = append(e.Days, service.ExportDay{Date: day(d), EntryCount: len(entries), FromSummary: 1, IncidentCount: 1, Groups: groups})
	}
	return e
}

func TestRender(t *testing.T) {
	long := strings.Repeat("Habis setengah, ñ é ü 你好 😀 ", 300)
	var buf bytes.Buffer
	pages, err := Render(&buf, sampleExport(t, 3, 3, long))
	require.NoError(t, err)
	require.True(t, bytes.HasPrefix(buf.Bytes(), []byte("%PDF-")))
	require.GreaterOrEqual(t, pages, 2)
}

func TestRender_English(t *testing.T) {
	e := sampleExport(t, 1, 1, "Ate half")
	e.Locale = "en"
	var buf bytes.Buffer
	_, err := Render(&buf, e)
	require.NoError(t, err)
	require.True(t, bytes.HasPrefix(buf.Bytes(), []byte("%PDF-")))
}

func TestRender_LargeRangeIsFast(t *testing.T) {
	if testing.Short() {
		t.Skip("slow")
	}
	start := time.Now()
	var buf bytes.Buffer
	pages, err := Render(&buf, sampleExport(t, 31, 40, "Habis setengah porsi"))
	require.NoError(t, err)
	require.Less(t, time.Since(start), 3*time.Second)
	t.Logf("31 days x 40 entries: %d pages, %d KB, %s", pages, buf.Len()/1024, time.Since(start))
}

func TestFilename(t *testing.T) {
	e := service.TimelineExport{RecipientName: "Eyang Putri", From: day(1), To: day(7)}
	require.Equal(t, "linimasa-eyang-putri-2026-12-01_2026-12-07.pdf", Filename(e))
	e.RecipientName = "李"
	require.Equal(t, "linimasa-penerima-2026-12-01_2026-12-07.pdf", Filename(e))
	e.RecipientName = "  Oma   Ã--Ida! "
	require.Equal(t, "linimasa-oma-ida-2026-12-01_2026-12-07.pdf", Filename(e))
}
