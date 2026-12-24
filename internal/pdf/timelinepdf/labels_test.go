package timelinepdf

import (
	"encoding/json"
	"fmt"
	"os"
	"testing"

	"github.com/stretchr/testify/require"
)

// logSubcategories mirrors web/src/lib/log-subcategories.ts.
var logSubcategories = map[string][]string{
	"meal":       {"breakfast", "lunch", "dinner", "snack", "milk", "formula"},
	"sleep":      {"morning_nap", "afternoon_nap", "night_sleep"},
	"diaper":     {"wet", "dirty", "both", "dry"},
	"medication": {"vitamin_d", "iron", "multivitamin", "custom"},
	"activity":   {"outdoor_play", "indoor_play", "reading", "tv", "bath", "walk", "educational_toy", "drawing", "singing"},
	"mood":       {"happy", "calm", "fussy", "crying", "sleepy", "irritable"},
	"health":     {"sneezing", "coughing", "vomiting", "rash", "normal", "temperature", "blood_pressure", "spo2", "weight"},
}

func flatten(prefix string, v any, out map[string]string) {
	switch t := v.(type) {
	case map[string]any:
		for k, child := range t {
			p := k
			if prefix != "" {
				p = prefix + "." + k
			}
			flatten(p, child, out)
		}
	case string:
		out[prefix] = t
	}
}

func TestLabelsMatchWebMessages(t *testing.T) {
	for _, locale := range []string{"id", "en"} {
		raw, err := os.ReadFile(fmt.Sprintf("../../../web/src/messages/%s.json", locale))
		require.NoError(t, err)
		var doc map[string]any
		require.NoError(t, json.Unmarshal(raw, &doc))
		web := map[string]string{}
		flatten("", doc, web)

		got := webLabels[locale]
		require.NotEmpty(t, got, locale)
		for key, value := range got {
			require.Equal(t, web[key], value, "%s %s drifted from the web messages", locale, key)
		}
		for cat, subs := range logSubcategories {
			require.NotEmpty(t, got["reports.categories."+cat], "%s category %s", locale, cat)
			for _, sub := range subs {
				require.NotEmpty(t, got["logging.subcategories."+cat+"."+sub], "%s %s.%s", locale, cat, sub)
			}
		}
		for _, key := range []string{"timeline.summaryGroup", "timeline.someone", "timeline.incidentTitle", "timeline.shiftStart"} {
			require.NotEmpty(t, got[key], "%s %s", locale, key)
		}
		require.NotEmpty(t, exportCopy[locale].Title, locale)
	}
}
