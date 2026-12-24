package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/sicecep/carelog/internal/media"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Private health photos on visits and vaccine records (PRD §6.12 HRC-000 (2),
// RFC §21.6). Files are deleted at ImageKit only through the
// health_file_deletions outbox, written in the transaction that removes them.

// Photo limits per record (HRC-003 (6), HRC-004 (3)).
const (
	MaxVisitPhotos       = 10
	MaxVaccinationPhotos = 5
)

var (
	ErrHealthFileLimit          error = healthError{"health_file_limit", "This record already has the most photos it can hold.", 409}
	ErrHealthFileNotFound       error = healthError{"not_found", "Photo not found.", 404}
	ErrHealthStorageUnavailable error = healthError{"health_storage_unavailable", "Health photos cannot be stored on this server.", 503}
)

// HealthFile is a stored photo as the client sees it: a signed URL that
// expires, never the stored path.
type HealthFile struct {
	ID        uuid.UUID `json:"id"`
	URL       string    `json:"url"`
	ExpiresAt time.Time `json:"expires_at"`
}

// FileParent is the record a photo belongs to; exactly one ID is set.
type FileParent struct {
	VisitID       uuid.UUID
	VaccinationID uuid.UUID
}

func (p FileParent) section() HealthSection {
	if p.VisitID != uuid.Nil {
		return HealthSectionVisits
	}
	return HealthSectionVaccines
}

func (p FileParent) limit() int {
	if p.VisitID != uuid.Nil {
		return MaxVisitPhotos
	}
	return MaxVaccinationPhotos
}

// AddHealthFile stores one photo on a visit or vaccine record. data is
// already size- and type-checked by the caller.
func (s *HealthService) AddHealthFile(ctx context.Context, a HealthActor, p FileParent, data []byte, ext string) (HealthFile, error) {
	if (p.VisitID == uuid.Nil) == (p.VaccinationID == uuid.Nil) {
		return HealthFile{}, errors.New("health file: exactly one parent")
	}
	if !CanAccessHealth(a.Role, p.section(), true) {
		return HealthFile{}, ErrHealthForbidden
	}
	if s.Files == nil {
		return HealthFile{}, ErrHealthStorageUnavailable
	}
	if err := s.requireHealthRecords(ctx, a); err != nil {
		return HealthFile{}, err
	}
	if _, err := requireRecipient(ctx, s.Queries, a, true); err != nil {
		return HealthFile{}, err
	}
	if err := requireConsent(ctx, s.Queries, a); err != nil {
		return HealthFile{}, err
	}
	// Cheap check first, so a full record never costs an upload.
	if err := lockParentAndCheckRoom(ctx, s.Queries, a, p); err != nil {
		return HealthFile{}, err
	}

	stored, err := s.Files.UploadPrivate(ctx, media.HealthFolder(a.WorkspaceID, a.RecipientID), data, ext)
	if err != nil {
		return HealthFile{}, fmt.Errorf("upload health file: %w", err)
	}

	var row store.HealthFile
	err = s.inTx(ctx, func(q *store.Queries) error {
		if err := lockParentAndCheckRoom(ctx, q, a, p); err != nil {
			return err
		}
		row, err = q.CreateHealthFile(ctx, store.CreateHealthFileParams{
			WorkspaceID:    a.WorkspaceID,
			RecipientID:    a.RecipientID,
			VisitID:        optionalUUID(p.VisitID),
			VaccinationID:  optionalUUID(p.VaccinationID),
			FilePath:       stored.Path,
			ProviderFileID: stored.FileID,
			UploadedBy:     pgtype.UUID{Bytes: a.UserID, Valid: true},
		})
		if err != nil {
			return fmt.Errorf("create health file: %w", err)
		}
		return nil
	})
	if err != nil {
		// The upload landed but the row did not: queue it, never orphan it —
		// even when the client has gone and cancelled ctx.
		if qerr := s.Queries.QueueFileDeletion(context.WithoutCancel(ctx), store.QueueFileDeletionParams{
			WorkspaceID: a.WorkspaceID, ProviderFileID: pgtype.Text{String: stored.FileID, Valid: true},
		}); qerr != nil {
			slog.Error("health file upload orphaned", "workspace_id", a.WorkspaceID, "recipient_id", a.RecipientID, "error", qerr)
		}
		return HealthFile{}, err
	}
	return s.signFile(row), nil
}

// lockParentAndCheckRoom confirms the parent record exists for this
// recipient (locking it when q runs in a transaction) and has room.
func lockParentAndCheckRoom(ctx context.Context, q *store.Queries, a HealthActor, p FileParent) error {
	if err := lockParent(ctx, q, a, p); err != nil {
		return err
	}
	var n int64
	var err error
	if p.VisitID != uuid.Nil {
		n, err = q.CountHealthFilesForVisit(ctx, optionalUUID(p.VisitID))
	} else {
		n, err = q.CountHealthFilesForVaccination(ctx, optionalUUID(p.VaccinationID))
	}
	if err != nil {
		return fmt.Errorf("count health files: %w", err)
	}
	if n >= int64(p.limit()) {
		return ErrHealthFileLimit
	}
	return nil
}

// lockParent locks the visit or vaccine row in the caller's transaction.
// Uploads and deletes both take it first, so a delete always sees every
// committed photo and an upload never lands on a deleted record.
func lockParent(ctx context.Context, q *store.Queries, a HealthActor, p FileParent) error {
	if p.VisitID != uuid.Nil {
		_, err := q.LockHealthVisit(ctx, store.LockHealthVisitParams{ID: p.VisitID, RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrVisitNotFound
		}
		if err != nil {
			return fmt.Errorf("lock visit %s: %w", p.VisitID, err)
		}
		return nil
	}
	_, err := q.LockVaccination(ctx, store.LockVaccinationParams{ID: p.VaccinationID, RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID})
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrVaccinationNotFound
	}
	if err != nil {
		return fmt.Errorf("lock vaccination %s: %w", p.VaccinationID, err)
	}
	return nil
}

// DeleteHealthFile removes one photo and queues it for deletion at ImageKit.
func (s *HealthService) DeleteHealthFile(ctx context.Context, a HealthActor, id uuid.UUID) error {
	// Only the owner writes either section; the parent's section is checked
	// again below once the file is known.
	if !CanAccessHealth(a.Role, HealthSectionVaccines, true) {
		return ErrHealthForbidden
	}
	if err := s.requireHealthRecords(ctx, a); err != nil {
		return err
	}
	if _, err := requireRecipient(ctx, s.Queries, a, true); err != nil {
		return err
	}
	return s.inTx(ctx, func(q *store.Queries) error {
		f, err := q.GetHealthFile(ctx, store.GetHealthFileParams{ID: id, RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrHealthFileNotFound
		}
		if err != nil {
			return fmt.Errorf("get health file %s: %w", id, err)
		}
		parent := FileParent{VisitID: uuid.UUID(f.VisitID.Bytes), VaccinationID: uuid.UUID(f.VaccinationID.Bytes)}
		if !CanAccessHealth(a.Role, parent.section(), true) {
			return ErrHealthForbidden
		}
		if err := queueFiles(ctx, q, a.WorkspaceID, []string{f.ProviderFileID}); err != nil {
			return err
		}
		if _, err := q.DeleteHealthFile(ctx, store.DeleteHealthFileParams{ID: id, RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID}); err != nil {
			return fmt.Errorf("delete health file %s: %w", id, err)
		}
		return nil
	})
}

// queueFiles adds provider file IDs to the deletion outbox.
func queueFiles(ctx context.Context, q *store.Queries, workspaceID uuid.UUID, ids []string) error {
	for _, id := range ids {
		if err := q.QueueFileDeletion(ctx, store.QueueFileDeletionParams{
			WorkspaceID: workspaceID, ProviderFileID: pgtype.Text{String: id, Valid: true},
		}); err != nil {
			return fmt.Errorf("queue file deletion: %w", err)
		}
	}
	return nil
}

// visitFiles returns each visit's photos, signed, keyed by visit ID.
func (s *HealthService) visitFiles(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID][]HealthFile, error) {
	if s.Files == nil || len(ids) == 0 {
		return map[uuid.UUID][]HealthFile{}, nil
	}
	rows, err := s.Queries.ListHealthFilesForVisits(ctx, ids)
	if err != nil {
		return nil, fmt.Errorf("list visit files: %w", err)
	}
	out := map[uuid.UUID][]HealthFile{}
	for _, r := range rows {
		id := uuid.UUID(r.VisitID.Bytes)
		out[id] = append(out[id], s.signFile(r))
	}
	return out, nil
}

// vaccinationFiles returns each vaccine record's photos, signed.
func (s *HealthService) vaccinationFiles(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID][]HealthFile, error) {
	if s.Files == nil || len(ids) == 0 {
		return map[uuid.UUID][]HealthFile{}, nil
	}
	rows, err := s.Queries.ListHealthFilesForVaccinations(ctx, ids)
	if err != nil {
		return nil, fmt.Errorf("list vaccination files: %w", err)
	}
	out := map[uuid.UUID][]HealthFile{}
	for _, r := range rows {
		id := uuid.UUID(r.VaccinationID.Bytes)
		out[id] = append(out[id], s.signFile(r))
	}
	return out, nil
}

// signFile is called only after the caller's access check.
func (s *HealthService) signFile(r store.HealthFile) HealthFile {
	// ik-t has whole seconds; keep ExpiresAt equal to it.
	expires := s.now().Add(media.SignedURLTTL).Truncate(time.Second)
	return HealthFile{ID: r.ID, URL: s.Files.SignedURL(r.FilePath, expires), ExpiresAt: expires}
}

func optionalUUID(id uuid.UUID) pgtype.UUID {
	return pgtype.UUID{Bytes: id, Valid: id != uuid.Nil}
}
