package service

import "time"

// LocalDay is the calendar day of t in loc, "YYYY-MM-DD". Entries, reports and
// "today" all use the workspace's day (RFC §21.2), never the UTC day.
func LocalDay(t time.Time, loc *time.Location) string {
	return t.In(loc).Format(dayLayout)
}
