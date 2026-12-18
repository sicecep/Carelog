package service

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// LocalDay is the calendar day of t in loc, "YYYY-MM-DD". Entries, reports and
// "today" all use the workspace's day (RFC §21.2), never the UTC day.
func LocalDay(t time.Time, loc *time.Location) string {
	return t.In(loc).Format(dayLayout)
}

// TodayInWorkspace is the workspace's current day, "YYYY-MM-DD": the default
// date for the timeline.
func TodayInWorkspace(ctx context.Context, queries store.Querier, workspaceID uuid.UUID) (string, error) {
	loc, err := LoadWorkspaceLocation(ctx, queries, workspaceID)
	if err != nil {
		return "", err
	}
	return LocalDay(time.Now(), loc), nil
}

// LoadWorkspaceLocation is the workspace's timezone, which decides "today"
// for entries, incidents and daily instructions.
func LoadWorkspaceLocation(ctx context.Context, queries store.Querier, workspaceID uuid.UUID) (*time.Location, error) {
	ws, err := queries.GetWorkspace(ctx, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("get workspace: %w", err)
	}
	return workspaceLocation(ws.Timezone), nil
}
