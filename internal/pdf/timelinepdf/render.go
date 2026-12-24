// Package timelinepdf renders a recipient's Linimasa for a date range as an
// A4 PDF (docs/superpowers/specs/2026-12-24-timeline-pdf-export-design.md).
package timelinepdf

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"strings"
	"unicode"

	"github.com/go-pdf/fpdf"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/service"
)

//go:embed fonts/Inter-Regular.ttf
var interRegular []byte

//go:embed fonts/Inter-SemiBold.ttf
var interSemiBold []byte

const (
	fontFamily = "Inter"

	pageMarginMM   = 16.0
	footerSpaceMM  = 14.0
	timeColMM      = 14.0
	dotColMM       = 5.0
	dotRadiusMM    = 1.3
	lineMM         = 5.0
	smallLineMM    = 4.4
	keepWithNextMM = 24.0 // a day heading never ends a page alone

	titleSize   = 16.0
	headingSize = 12.5
	bodySize    = 10.0
	smallSize   = 9.0
)

type rgb struct{ r, g, b int }

var (
	inkText   = rgb{0x1F, 0x23, 0x20}
	inkMuted  = rgb{0x5E, 0x61, 0x59}
	inkAccent = rgb{0x34, 0x48, 0x3B}
	inkDanger = rgb{0x8C, 0x2F, 0x3B}
	ruleColor = rgb{0xEC, 0xE9, 0xE0}
)

// categoryInk is the category ink colour (docs/design/brand-v2.md).
var categoryInk = map[string]rgb{
	"meal":       {0x34, 0x48, 0x3B},
	"sleep":      {0x4A, 0x3F, 0x73},
	"activity":   {0x9A, 0x55, 0x36},
	"mood":       {0x2F, 0x5A, 0x26},
	"medication": {0x5B, 0x3A, 0x7A},
	"diaper":     {0x2E, 0x4E, 0x66},
	"health":     {0x8C, 0x2F, 0x3B},
	"learning":   {0x5C, 0x55, 0x20},
	"therapy":    {0x7A, 0x2E, 0x5C},
	"note":       {0x4A, 0x4C, 0x45},
}

type renderer struct {
	pdf *fpdf.Fpdf
	l   localizer
	e   service.TimelineExport
}

// Render writes the PDF to w and returns its page count.
func Render(w io.Writer, e service.TimelineExport) (int, error) {
	pdf := fpdf.New("P", "mm", "A4", "")
	pdf.AddUTF8FontFromBytes(fontFamily, "", interRegular)
	pdf.AddUTF8FontFromBytes(fontFamily, "B", interSemiBold)
	pdf.SetMargins(pageMarginMM, pageMarginMM, pageMarginMM)
	pdf.SetAutoPageBreak(true, footerSpaceMM+4)
	pdf.SetTitle(fmt.Sprintf(newLocalizer(e.Locale).copy.Title, e.RecipientName), true)
	pdf.AliasNbPages("")

	r := &renderer{pdf: pdf, l: newLocalizer(e.Locale), e: e}
	pdf.SetFooterFunc(r.footer)
	pdf.AddPage()
	r.header()
	for _, d := range e.Days {
		r.day(d)
	}
	if err := pdf.Error(); err != nil {
		return 0, fmt.Errorf("render timeline pdf: %w", err)
	}
	pages := pdf.PageNo()
	if err := pdf.Output(w); err != nil {
		return 0, fmt.Errorf("write timeline pdf: %w", err)
	}
	return pages, nil
}

// Filename is "linimasa-<recipient slug>-<from>_<to>.pdf".
func Filename(e service.TimelineExport) string {
	return fmt.Sprintf("linimasa-%s-%s_%s.pdf", slug(e.RecipientName), e.From.Format("2006-01-02"), e.To.Format("2006-01-02"))
}

func slug(name string) string {
	var b strings.Builder
	dash := false
	for _, c := range strings.ToLower(name) {
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') {
			b.WriteRune(c)
			dash = false
			continue
		}
		if !dash && b.Len() > 0 {
			b.WriteByte('-')
			dash = true
		}
	}
	s := strings.TrimSuffix(b.String(), "-")
	if s == "" {
		return "penerima"
	}
	return s
}

// clean drops what Inter cannot draw (emoji, symbols outside the Basic
// Multilingual Plane, joiners) and control characters other than newlines.
func clean(s string) string {
	return strings.Map(func(c rune) rune {
		switch {
		case c == '\n':
			return c
		case c > 0xFFFF, c >= 0x2600 && c <= 0x27BF, c == 0xFE0F, c == 0x200D, unicode.IsControl(c):
			return -1
		}
		return c
	}, s)
}

func (r *renderer) color(c rgb) { r.pdf.SetTextColor(c.r, c.g, c.b) }

func (r *renderer) font(bold bool, size float64) {
	style := ""
	if bold {
		style = "B"
	}
	r.pdf.SetFont(fontFamily, style, size)
}

func (r *renderer) header() {
	p, l, e := r.pdf, r.l, r.e
	r.font(true, titleSize)
	r.color(inkText)
	p.MultiCell(0, 8, clean(fmt.Sprintf(l.copy.Title, e.RecipientName)), "", "L", false)
	r.font(false, bodySize)
	r.color(inkMuted)
	meta := l.shortDate(e.From) + " – " + l.shortDate(e.To) + " · " + fmt.Sprintf(l.copy.Created, l.shortDate(e.CreatedOn))
	p.MultiCell(0, lineMM, meta, "", "L", false)
	if e.WorkspaceName != "" {
		p.MultiCell(0, lineMM, clean(e.WorkspaceName), "", "L", false)
	}
	p.Ln(3)
}

func (r *renderer) footer() {
	p := r.pdf
	p.SetY(-footerSpaceMM)
	r.font(false, smallSize)
	r.color(inkMuted)
	p.CellFormat(0, 6, fmt.Sprintf(r.l.copy.Footer, p.PageNo(), "{nb}"), "", 0, "C", false, 0, "")
}

func (r *renderer) countLine(d service.ExportDay) string {
	c := r.l.copy
	parts := []string{fmt.Sprintf(c.Entries, d.EntryCount)}
	if d.FromSummary > 0 {
		parts = append(parts, fmt.Sprintf(c.FromSummary, d.FromSummary))
	}
	if d.IncidentCount > 0 {
		parts = append(parts, fmt.Sprintf(c.Incidents, d.IncidentCount))
	}
	return strings.Join(parts, " · ")
}

func (r *renderer) day(d service.ExportDay) {
	p := r.pdf
	_, pageH := p.GetPageSize()
	if p.GetY()+keepWithNextMM > pageH-footerSpaceMM-4 {
		p.AddPage()
	}
	left, _, right, _ := p.GetMargins()
	pageW, _ := p.GetPageSize()
	y := p.GetY() + 2
	p.SetDrawColor(ruleColor.r, ruleColor.g, ruleColor.b)
	p.Line(left, y, pageW-right, y)
	p.SetY(y + 2)

	r.font(true, headingSize)
	r.color(inkText)
	p.MultiCell(0, 6.5, r.l.longDate(d.Date), "", "L", false)
	r.font(false, smallSize)
	r.color(inkMuted)
	if len(d.Groups) == 0 {
		p.MultiCell(0, lineMM, r.l.copy.Empty, "", "L", false)
		p.Ln(2)
		return
	}
	p.MultiCell(0, lineMM, r.countLine(d), "", "L", false)
	for _, g := range d.Groups {
		r.group(g)
	}
	p.Ln(2)
}

func (r *renderer) group(g service.ExportGroup) {
	p := r.pdf
	p.Ln(1.5)
	r.font(true, smallSize)
	r.color(inkAccent)
	label := strings.ToUpper(r.l.web("timeline.period." + string(g.Period)))
	if g.Period == service.ExportPeriodSummary && len(g.Items) > 0 {
		label = strings.ToUpper(r.l.web("timeline.summaryGroup", "time", r.l.clock(g.Items[0].At, r.e.Location)))
	}
	p.MultiCell(0, lineMM, label, "", "L", false)
	for _, it := range g.Items {
		r.item(it)
	}
}

func (r *renderer) item(it service.ExportItem) {
	switch it.Kind {
	case service.ExportItemEntry:
		e := it.Entry
		r.row(it, e.Category, r.entryTitle(*e), r.l.who(e.ByName, string(e.ByRole)), r.entryDetails(*e), inkText)
	case service.ExportItemSummary:
		for _, row := range it.Summary {
			title := r.entryTitle(row.Entry)
			if row.Entry.Category == "note" && row.Entry.ValueText != nil {
				title = *row.Entry.ValueText
			} else if row.Count > 1 {
				title = r.l.web("timeline.times", "label", title, "count", strconv.Itoa(row.Count))
			}
			r.line(row.Entry.Category, title, nil, inkText)
		}
		if len(it.Summary) > 0 {
			first := it.Summary[0].Entry
			r.detail(r.l.who(first.ByName, string(first.ByRole)), inkMuted)
		}
	case service.ExportItemIncident:
		inc := it.Incident
		title := r.l.web("timeline.incidentTitle",
			"level", r.l.web("incidentsheet.severity."+inc.Severity+".label"),
			"type", r.l.web("incidents.types."+inc.Type))
		details := []string{inc.Description}
		if inc.ActionTaken != nil && *inc.ActionTaken != "" {
			details = append(details, fmt.Sprintf(r.l.copy.Action, *inc.ActionTaken))
		}
		if inc.PhotoCount > 0 {
			details = append(details, fmt.Sprintf(r.l.copy.Photos, inc.PhotoCount))
		}
		r.row(it, "health", title, r.firstName(inc.ByName), details, inkDanger)
	case service.ExportItemShiftStart, service.ExportItemShiftEnd:
		sh := it.Shift
		key := "timeline.shiftStart"
		var details []string
		if it.Kind == service.ExportItemShiftEnd {
			key = "timeline.shiftEnd"
			if sh.HandoffNote != nil && *sh.HandoffNote != "" {
				details = append(details, fmt.Sprintf(r.l.copy.Handoff, *sh.HandoffNote))
			}
		}
		r.row(it, "note", r.l.web(key), r.l.who(sh.ByName, "caregiver"), details, inkMuted)
	}
}

func (r *renderer) firstName(name string) string {
	if f := strings.Fields(name); len(f) > 0 {
		return f[0]
	}
	return r.l.web("timeline.someone")
}

func (r *renderer) entryTitle(e service.ExportEntry) string {
	if name := doseName(e); name != "" {
		return name
	}
	if e.Subcategory != "" {
		if s := r.l.web("logging.subcategories." + e.Category + "." + e.Subcategory); s != "" {
			return s
		}
	}
	if s := r.l.web("reports.categories." + e.Category); s != "" {
		return s
	}
	return e.Category
}

// entryDetails mirrors EntryDetail in timeline-rail.tsx: dose, measurement,
// count, note, then photos.
func (r *renderer) entryDetails(e service.ExportEntry) []string {
	var out []string
	if d, ok := dose(e); ok {
		parts := []string{}
		if d.Dose != "" {
			parts = append(parts, d.Dose)
		}
		parts = append(parts, r.l.web("health.doseStatus."+d.Status))
		out = append(out, strings.Join(parts, " · "))
	}
	if m := measurement(e); m != "" {
		out = append(out, m)
	}
	if e.ValueNumber != nil {
		out = append(out, "×"+strconv.FormatFloat(*e.ValueNumber, 'f', -1, 64))
	}
	if e.ValueText != nil && *e.ValueText != "" {
		out = append(out, *e.ValueText)
	}
	if e.PhotoCount > 0 {
		out = append(out, fmt.Sprintf(r.l.copy.Photos, e.PhotoCount))
	}
	return out
}

type doseInfo struct {
	PlanID string `json:"plan_id"`
	Status string `json:"status"`
	Name   string `json:"name"`
	Dose   string `json:"dose"`
}

// dose reads a recorded medication dose (web/src/lib/medication.ts doseEntryInfo).
func dose(e service.ExportEntry) (doseInfo, bool) {
	if e.Category != "medication" || len(e.ValueJSON) == 0 {
		return doseInfo{}, false
	}
	var d doseInfo
	if json.Unmarshal(e.ValueJSON, &d) != nil || d.PlanID == "" {
		return doseInfo{}, false
	}
	switch d.Status {
	case "given", "refused", "skipped":
		return d, true
	}
	return doseInfo{}, false
}

func doseName(e service.ExportEntry) string {
	d, ok := dose(e)
	if !ok {
		return ""
	}
	return d.Name
}

// measurement is "120/80 mmHg" or "37.5 °C" (web/src/lib/vitals.ts).
func measurement(e service.ExportEntry) string {
	spec, ok := domain.VitalSpecs[domain.LogSubcategory(e.Subcategory)]
	if !ok || len(e.ValueJSON) == 0 {
		return ""
	}
	var v map[string]float64
	if json.Unmarshal(e.ValueJSON, &v) != nil {
		return ""
	}
	num := func(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }
	if s, ok := v["systolic"]; ok {
		if d, ok := v["diastolic"]; ok {
			return num(s) + "/" + num(d) + " " + spec.Unit
		}
	}
	if x, ok := v["value"]; ok {
		return num(x) + " " + spec.Unit
	}
	return ""
}

// row is one timed item: time, category dot, title and who, then details.
func (r *renderer) row(it service.ExportItem, category, title, who string, details []string, titleInk rgb) {
	p := r.pdf
	left, _, _, _ := p.GetMargins()
	p.SetX(left)
	r.font(false, bodySize)
	r.color(inkMuted)
	p.CellFormat(timeColMM, lineMM, r.l.clock(it.At, r.e.Location), "", 0, "L", false, 0, "")
	r.line(category, title, &who, titleInk)
	for _, d := range details {
		r.detail(d, inkMuted)
	}
}

// line draws the dot and the title (plus "· who" when set) from the
// current x; without a time it starts in the time column's place.
func (r *renderer) line(category, title string, who *string, titleInk rgb) {
	p := r.pdf
	left, _, _, _ := p.GetMargins()
	x := left + timeColMM
	y := p.GetY()
	ink, ok := categoryInk[category]
	if !ok {
		ink = categoryInk["note"]
	}
	p.SetFillColor(ink.r, ink.g, ink.b)
	p.Circle(x+dotRadiusMM, y+lineMM/2, dotRadiusMM, "F")
	p.SetXY(x+dotColMM, y)
	r.font(true, bodySize)
	r.color(titleInk)
	text := clean(title)
	if who != nil {
		text += "  ·  " + clean(*who)
	}
	p.MultiCell(0, lineMM, text, "", "L", false)
}

func (r *renderer) detail(text string, ink rgb) {
	p := r.pdf
	left, _, _, _ := p.GetMargins()
	p.SetX(left + timeColMM + dotColMM)
	r.font(false, bodySize)
	r.color(ink)
	p.MultiCell(0, smallLineMM+0.4, clean(text), "", "L", false)
}
