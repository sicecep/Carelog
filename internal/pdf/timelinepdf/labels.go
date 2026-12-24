package timelinepdf

import (
	"fmt"
	"strings"
	"time"
)

// copyText is the PDF-only wording, per locale. Shared Linimasa labels live
// in webLabels.
type copyText struct {
	Title       string // "Linimasa: {name}"
	Created     string // "dibuat {date}"
	Empty       string
	Photos      string // "{n} foto"
	Action      string // "Tindakan: {text}"
	Handoff     string // "Catatan serah terima: {text}"
	Footer      string // "Hal. {n} dari {total}"
	Entries     string // "{n} catatan"
	FromSummary string // "{n} dari ringkasan"
	Incidents   string // "{n} insiden"
	Weekdays    [7]string
	Months      [12]string
}

var exportCopy = map[string]copyText{
	"id": {
		Title:       "Linimasa: %s",
		Created:     "dibuat %s",
		Empty:       "Tidak ada catatan",
		Photos:      "%d foto",
		Action:      "Tindakan: %s",
		Handoff:     "Catatan serah terima: %s",
		Footer:      "Hal. %d dari %s",
		Entries:     "%d catatan",
		FromSummary: "%d dari ringkasan",
		Incidents:   "%d insiden",
		Weekdays:    [7]string{"Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"},
		Months:      [12]string{"Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"},
	},
	"en": {
		Title:       "Timeline: %s",
		Created:     "created %s",
		Empty:       "No records",
		Photos:      "%d photo(s)",
		Action:      "Action taken: %s",
		Handoff:     "Handoff note: %s",
		Footer:      "Page %d of %s",
		Entries:     "%d entries",
		FromSummary: "%d from summary",
		Incidents:   "%d incident(s)",
		Weekdays:    [7]string{"Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"},
		Months:      [12]string{"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"},
	},
}

// localizer resolves labels for one locale, falling back to Indonesian.
type localizer struct {
	locale string
	copy   copyText
}

func newLocalizer(locale string) localizer {
	if _, ok := exportCopy[locale]; !ok {
		locale = "id"
	}
	return localizer{locale: locale, copy: exportCopy[locale]}
}

// web returns a web label with {placeholders} filled from pairs.
func (l localizer) web(key string, pairs ...string) string {
	s, ok := webLabels[l.locale][key]
	if !ok {
		s = webLabels["id"][key]
	}
	if len(pairs) > 0 {
		args := make([]string, 0, len(pairs))
		for i := 0; i+1 < len(pairs); i += 2 {
			args = append(args, "{"+pairs[i]+"}", pairs[i+1])
		}
		s = strings.NewReplacer(args...).Replace(s)
	}
	return s
}

// shortDate is "1 Des 2026".
func (l localizer) shortDate(d time.Time) string {
	return fmt.Sprintf("%d %s %d", d.Day(), l.copy.Months[d.Month()-1], d.Year())
}

// longDate is "Senin, 1 Des 2026".
func (l localizer) longDate(d time.Time) string {
	return l.copy.Weekdays[d.Weekday()] + ", " + l.shortDate(d)
}

// clock is "15.04" in Indonesian, "15:04" in English.
func (l localizer) clock(t time.Time, loc *time.Location) string {
	if l.locale == "en" {
		return t.In(loc).Format("15:04")
	}
	return t.In(loc).Format("15.04")
}

// who is "Sari · Pengasuh", or "Seseorang · Pengasuh" without a name.
func (l localizer) who(name, role string) string {
	first := strings.Fields(name)
	n := l.web("timeline.someone")
	if len(first) > 0 {
		n = first[0]
	}
	if role == "owner" {
		return n + " · " + l.web("timeline.roleOwner")
	}
	return n + " · " + l.web("timeline.roleCaregiver")
}
