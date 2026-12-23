package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/media"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// The check-up reminder (HRC-004) and the photo deletion outbox sweep
// (RFC §21.6). Notifications name the recipient and the date only — never
// the visit's reason, doctor, result or advice.

const (
	// FileDeletionBatch caps the rows one sweep claims.
	FileDeletionBatch = 50
	// FileDeletionBaseBackoff is the wait after the first failure; it doubles.
	FileDeletionBaseBackoff = 15 * time.Minute
	// FileDeletionMaxBackoff caps the wait between attempts.
	FileDeletionMaxBackoff = 24 * time.Hour
	// fileDeletionAlarmAttempts is when a stuck row is logged as an error.
	fileDeletionAlarmAttempts = 10
)

// checkupNamespace seeds CheckupSubjectID. Changing it re-sends reminders.
var checkupNamespace = uuid.MustParse("6f1d7c52-0b7e-4f1a-9d43-2c5a8e1b7f30")

// CheckupSubjectID identifies one check-up date of one visit, so a moved
// check-up is reminded again but a repeated sweep is not.
func CheckupSubjectID(visitID uuid.UUID, nextVisitOn string) uuid.UUID {
	return uuid.NewSHA1(checkupNamespace, []byte(visitID.String()+"|"+nextVisitOn))
}

// VisitNotificationPayload is the payload of health_visit_upcoming.
type VisitNotificationPayload struct {
	RecipientID   string `json:"recipient_id"`
	RecipientName string `json:"recipient_name"`
	NextVisitOn   string `json:"next_visit_on"` // YYYY-MM-DD
}

// SweepCheckupReminders tells every owner about check-ups due tomorrow in
// the workspace's timezone, from 09.00 there. It returns how many
// notifications it created. Safe to run any number of times.
func SweepCheckupReminders(ctx context.Context, q *store.Queries, now time.Time) (int, error) {
	rows, err := q.ListUpcomingCheckups(ctx, pgtype.Timestamptz{Time: now, Valid: true})
	if err != nil {
		return 0, fmt.Errorf("list upcoming check-ups: %w", err)
	}
	created := 0
	for _, row := range rows {
		n, err := remindOwners(ctx, q, row)
		if err != nil {
			return created, err
		}
		created += n
	}
	return created, nil
}

func remindOwners(ctx context.Context, q *store.Queries, row store.ListUpcomingCheckupsRow) (int, error) {
	owners, err := q.ListWorkspaceOwnerIDs(ctx, row.WorkspaceID)
	if err != nil {
		return 0, fmt.Errorf("list owners: %w", err)
	}
	day := row.NextVisitOn.Time.Format(time.DateOnly)
	payload, err := json.Marshal(VisitNotificationPayload{
		RecipientID: row.RecipientID.String(), RecipientName: row.RecipientName, NextVisitOn: day,
	})
	if err != nil {
		return 0, fmt.Errorf("encode visit notification: %w", err)
	}
	subject := pgtype.UUID{Bytes: CheckupSubjectID(row.ID, day), Valid: true}
	created := 0
	for _, owner := range owners {
		_, err := q.CreateNotification(ctx, store.CreateNotificationParams{
			WorkspaceID: row.WorkspaceID, UserID: owner, Type: domain.NotificationHealthVisitUpcoming.String(),
			SubjectID: subject, Payload: payload,
		})
		if errors.Is(err, pgx.ErrNoRows) {
			continue // already reminded
		}
		if err != nil {
			return created, fmt.Errorf("create check-up notification for visit %s: %w", row.ID, err)
		}
		created++
	}
	return created, nil
}

// FileDeletionBackoff is the wait after a row's attempts-th failure (0-based):
// 15 minutes doubling, capped at FileDeletionMaxBackoff.
func FileDeletionBackoff(attempts int32) time.Duration {
	wait := FileDeletionBaseBackoff
	for i := int32(0); i < attempts && wait < FileDeletionMaxBackoff; i++ {
		wait *= 2
	}
	return min(wait, FileDeletionMaxBackoff)
}

// SweepFileDeletions deletes due outbox rows from private storage. Rows are
// claimed with SKIP LOCKED inside one transaction, so two sweeps never
// delete the same file. A failed row is retried later, never dropped. It
// returns how many rows it finished. Logs carry the row ID and attempt
// count only — never the file ID, the folder path or the provider error.
func SweepFileDeletions(ctx context.Context, pool *pgxpool.Pool, files media.PrivateStore, now time.Time, logger *slog.Logger) (int, error) {
	if files == nil {
		return 0, nil
	}
	finished := 0
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := store.New(tx)
		rows, err := q.ClaimFileDeletions(ctx, store.ClaimFileDeletionsParams{
			NowAt: pgtype.Timestamptz{Time: now, Valid: true}, Batch: FileDeletionBatch,
		})
		if err != nil {
			return fmt.Errorf("claim file deletions: %w", err)
		}
		for _, row := range rows {
			if err := deleteStored(ctx, files, row); err != nil {
				if err := retryDeletion(ctx, q, row, now, logger); err != nil {
					return err
				}
				continue
			}
			if err := q.FinishFileDeletion(ctx, row.ID); err != nil {
				return fmt.Errorf("finish file deletion %s: %w", row.ID, err)
			}
			finished++
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return finished, nil
}

func deleteStored(ctx context.Context, files media.PrivateStore, row store.HealthFileDeletion) error {
	if row.ProviderFileID.Valid {
		return files.DeleteFile(ctx, row.ProviderFileID.String)
	}
	return files.DeleteFolder(ctx, row.FolderPath.String)
}

func retryDeletion(ctx context.Context, q *store.Queries, row store.HealthFileDeletion, now time.Time, logger *slog.Logger) error {
	attempts := row.Attempts + 1
	if attempts >= fileDeletionAlarmAttempts {
		logger.Error("health file deletion keeps failing", "deletion_id", row.ID, "attempts", attempts)
	} else {
		logger.Warn("health file deletion failed", "deletion_id", row.ID, "attempts", attempts)
	}
	err := q.RetryFileDeletion(ctx, store.RetryFileDeletionParams{
		ID: row.ID, NextAttemptAt: pgtype.Timestamptz{Time: now.Add(FileDeletionBackoff(row.Attempts)), Valid: true},
	})
	if err != nil {
		return fmt.Errorf("reschedule file deletion %s: %w", row.ID, err)
	}
	return nil
}
