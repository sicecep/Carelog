package service_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/media"
	"github.com/sicecep/carelog/internal/service"
)

// Private photos on visits and vaccine records (PRD §6.12 HRC-000 (2),
// RFC §21.6). Skipped without TEST_DATABASE_URL.

// fakeStore stands in for ImageKit. barrier, when set, holds every upload
// until that many uploads have started.
type fakeStore struct {
	mu       sync.Mutex
	n        int
	deleted  []string
	barrier  *sync.WaitGroup
	uploaded []string
	// failDelete, when set, makes DeleteFile and DeleteFolder fail.
	failDelete error
	// afterUpload, when set, runs once the file is stored.
	afterUpload func()
}

func (s *fakeStore) UploadPrivate(_ context.Context, folder string, _ []byte, ext string) (media.StoredFile, error) {
	if s.barrier != nil {
		s.barrier.Done()
		s.barrier.Wait()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.n++
	id := fmt.Sprintf("file-%d", s.n)
	s.uploaded = append(s.uploaded, id)
	if s.afterUpload != nil {
		defer s.afterUpload()
	}
	return media.StoredFile{Path: fmt.Sprintf("%sphoto-%d.%s", folder, s.n, ext), FileID: id}, nil
}

func (s *fakeStore) SignedURL(path string, expiresAt time.Time) string {
	return fmt.Sprintf("https://signed.test%s?ik-t=%d", path, expiresAt.Unix())
}

func (s *fakeStore) DeleteFile(_ context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.failDelete != nil {
		return s.failDelete
	}
	s.deleted = append(s.deleted, id)
	return nil
}

func (s *fakeStore) DeleteFolder(_ context.Context, folder string) error {
	return s.DeleteFile(context.Background(), folder)
}

func filesFixture(t *testing.T) (healthFixture, *fakeStore) {
	t.Helper()
	f := newHealthFixture(t)
	store := &fakeStore{}
	f.svc.Files = store
	require.NoError(t, f.svc.AcceptConsent(context.Background(), f.owner()))
	t.Cleanup(func() {
		_, _ = f.pool.Exec(context.Background(), `DELETE FROM health_file_deletions WHERE workspace_id = $1`, f.workspace)
	})
	return f, store
}

func queuedFileIDs(t *testing.T, f healthFixture) []string {
	t.Helper()
	rows, err := f.pool.Query(context.Background(),
		`SELECT coalesce(provider_file_id, folder_path) FROM health_file_deletions WHERE workspace_id = $1 ORDER BY created_at, id`, f.workspace)
	require.NoError(t, err)
	defer rows.Close()
	var out []string
	for rows.Next() {
		var s string
		require.NoError(t, rows.Scan(&s))
		out = append(out, s)
	}
	return out
}

func addVaccine(t *testing.T, f healthFixture) uuid.UUID {
	t.Helper()
	v, err := f.svc.AddVaccination(context.Background(), f.owner(), service.VaccinationInput{VaccineName: "MR", GivenOn: "2026-03"})
	require.NoError(t, err)
	return v.ID
}

var jpeg = []byte("\xff\xd8\xff\xe0 fake jpeg")

func TestAddHealthFile_Limit(t *testing.T) {
	f, store := filesFixture(t)
	ctx := context.Background()
	visit, err := f.svc.AddVisit(ctx, f.owner(), strokeVisit())
	require.NoError(t, err)
	for i := 0; i < service.MaxVisitPhotos; i++ {
		_, err := f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VisitID: visit.ID}, jpeg, "jpg")
		require.NoError(t, err)
	}
	_, err = f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VisitID: visit.ID}, jpeg, "jpg")
	require.ErrorIs(t, err, service.ErrHealthFileLimit)
	require.Equal(t, service.MaxVisitPhotos, store.n, "the 11th is refused before uploading")

	vac := addVaccine(t, f)
	for i := 0; i < service.MaxVaccinationPhotos; i++ {
		_, err := f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VaccinationID: vac}, jpeg, "jpg")
		require.NoError(t, err)
	}
	_, err = f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VaccinationID: vac}, jpeg, "jpg")
	require.ErrorIs(t, err, service.ErrHealthFileLimit)
}

// Two uploads at once past the count check: one stays, the other's file is
// queued for deletion, never an 11th photo.
func TestAddHealthFile_Race(t *testing.T) {
	f, store := filesFixture(t)
	ctx := context.Background()
	visit, err := f.svc.AddVisit(ctx, f.owner(), strokeVisit())
	require.NoError(t, err)
	for i := 0; i < service.MaxVisitPhotos-1; i++ {
		_, err := f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VisitID: visit.ID}, jpeg, "jpg")
		require.NoError(t, err)
	}

	var barrier sync.WaitGroup
	barrier.Add(2)
	store.barrier = &barrier
	errs := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() {
			_, err := f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VisitID: visit.ID}, jpeg, "jpg")
			errs <- err
		}()
	}
	var limited int
	for i := 0; i < 2; i++ {
		if err := <-errs; err != nil {
			require.ErrorIs(t, err, service.ErrHealthFileLimit)
			limited++
		}
	}
	require.Equal(t, 1, limited)

	var n int
	require.NoError(t, f.pool.QueryRow(ctx, `SELECT count(*) FROM health_files WHERE visit_id = $1`, visit.ID).Scan(&n))
	require.Equal(t, service.MaxVisitPhotos, n)
	queued := queuedFileIDs(t, f)
	require.Len(t, queued, 1)
	require.Contains(t, store.uploaded[len(store.uploaded)-2:], queued[0], "the loser's upload is queued")
}

func TestHealthFiles_SignedOnRead(t *testing.T) {
	f, _ := filesFixture(t)
	ctx := context.Background()
	visit, err := f.svc.AddVisit(ctx, f.owner(), strokeVisit())
	require.NoError(t, err)
	added, err := f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VisitID: visit.ID}, jpeg, "jpg")
	require.NoError(t, err)
	require.True(t, strings.HasPrefix(added.URL, "https://signed.test/workspaces/"))

	visits, err := f.svc.Visits(ctx, f.owner())
	require.NoError(t, err)
	require.Len(t, visits[0].Files, 1)
	got := visits[0].Files[0]
	require.Equal(t, added.ID, got.ID)
	require.WithinDuration(t, time.Now().Add(media.SignedURLTTL), got.ExpiresAt, 5*time.Second)
	require.Contains(t, got.URL, fmt.Sprintf("ik-t=%d", got.ExpiresAt.Unix()))

	raw, err := json.Marshal(visits)
	require.NoError(t, err)
	require.NotContains(t, string(raw), `"path"`)
	require.NotContains(t, string(raw), `"file_path"`)
	require.NotContains(t, string(raw), "file-1", "the provider file ID stays server-side")

	vac := addVaccine(t, f)
	_, err = f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VaccinationID: vac}, jpeg, "jpg")
	require.NoError(t, err)
	vaccines, err := f.svc.Vaccinations(ctx, f.caregiver())
	require.NoError(t, err)
	require.Len(t, vaccines[0].Files, 1, "caregivers see vaccine photos")
}

func TestDeleteVisit_QueuesFiles(t *testing.T) {
	f, store := filesFixture(t)
	ctx := context.Background()
	visit, err := f.svc.AddVisit(ctx, f.owner(), strokeVisit())
	require.NoError(t, err)
	for i := 0; i < 3; i++ {
		_, err := f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VisitID: visit.ID}, jpeg, "jpg")
		require.NoError(t, err)
	}
	require.NoError(t, f.svc.DeleteVisit(ctx, f.owner(), visit.ID))
	require.ElementsMatch(t, []string{"file-1", "file-2", "file-3"}, queuedFileIDs(t, f))
	require.Empty(t, store.deleted, "ImageKit is never called inline")

	vac := addVaccine(t, f)
	_, err = f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VaccinationID: vac}, jpeg, "jpg")
	require.NoError(t, err)
	require.NoError(t, f.svc.DeleteVaccination(ctx, f.owner(), vac))
	require.Contains(t, queuedFileIDs(t, f), "file-4")

	require.ErrorIs(t, f.svc.DeleteVisit(ctx, f.owner(), uuid.New()), service.ErrVisitNotFound)
	require.Len(t, queuedFileIDs(t, f), 4, "a failed delete queues nothing")
}

func TestDeleteHealthFile_Scope(t *testing.T) {
	f, _ := filesFixture(t)
	ctx := context.Background()
	vac := addVaccine(t, f)
	file, err := f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VaccinationID: vac}, jpeg, "jpg")
	require.NoError(t, err)

	var other uuid.UUID
	require.NoError(t, f.pool.QueryRow(ctx,
		`INSERT INTO care_recipients (workspace_id, full_name, care_type) VALUES ($1,'Opa','elderly') RETURNING id`,
		f.workspace).Scan(&other))
	otherOwner := f.owner()
	otherOwner.RecipientID = other
	require.ErrorIs(t, f.svc.DeleteHealthFile(ctx, otherOwner, file.ID), service.ErrHealthFileNotFound)

	require.ErrorIs(t, f.svc.DeleteHealthFile(ctx, f.caregiver(), file.ID), service.ErrHealthForbidden)
	_, err = f.svc.AddHealthFile(ctx, f.caregiver(), service.FileParent{VaccinationID: vac}, jpeg, "jpg")
	require.ErrorIs(t, err, service.ErrHealthForbidden)

	visit, err := f.svc.AddVisit(ctx, f.owner(), strokeVisit())
	require.NoError(t, err)
	_, err = f.svc.AddHealthFile(ctx, f.caregiver(), service.FileParent{VisitID: visit.ID}, jpeg, "jpg")
	require.ErrorIs(t, err, service.ErrHealthForbidden)

	require.NoError(t, f.svc.DeleteHealthFile(ctx, f.owner(), file.ID))
	require.Equal(t, []string{"file-1"}, queuedFileIDs(t, f))
	require.ErrorIs(t, f.svc.DeleteHealthFile(ctx, f.owner(), file.ID), service.ErrHealthFileNotFound)
}

func TestDeleteWorkspace_QueuesFolder(t *testing.T) {
	f, _ := filesFixture(t)
	ctx := context.Background()
	var name string
	require.NoError(t, f.pool.QueryRow(ctx, `SELECT name FROM workspaces WHERE id = $1`, f.workspace).Scan(&name))

	err := service.DeleteWorkspace(ctx, f.pool, f.workspace, string(domain.RoleOwner), name+" typo")
	require.Error(t, err)
	require.Empty(t, queuedFileIDs(t, f), "a refused confirmation queues nothing")

	require.NoError(t, service.DeleteWorkspace(ctx, f.pool, f.workspace, string(domain.RoleOwner), name))
	require.Equal(t, []string{media.WorkspaceHealthFolder(f.workspace)}, queuedFileIDs(t, f))
}

func TestAddHealthFile_NoStore(t *testing.T) {
	f, _ := filesFixture(t)
	f.svc.Files = nil
	ctx := context.Background()
	visit, err := f.svc.AddVisit(ctx, f.owner(), strokeVisit())
	require.NoError(t, err)
	_, err = f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VisitID: visit.ID}, jpeg, "jpg")
	require.True(t, errors.Is(err, service.ErrHealthStorageUnavailable), "%v", err)
}

// fileInOpenTx stands in for an upload whose transaction has locked the
// parent and inserted its row but not committed yet. commit finishes it.
func fileInOpenTx(t *testing.T, f healthFixture, lockSQL, parentCol string, parent uuid.UUID, providerID string) (commit func()) {
	t.Helper()
	ctx := context.Background()
	tx, err := f.pool.Begin(ctx)
	require.NoError(t, err)
	_, err = tx.Exec(ctx, lockSQL, parent)
	require.NoError(t, err)
	_, err = tx.Exec(ctx,
		`INSERT INTO health_files (workspace_id, recipient_id, `+parentCol+`, file_path, provider_file_id)
		 VALUES ($1, $2, $3, '/p.jpg', $4)`, f.workspace, f.recipient, parent, providerID)
	require.NoError(t, err)
	return func() { require.NoError(t, tx.Commit(ctx)) }
}

// A photo whose upload commits while its record is being deleted is still
// queued: the delete locks the record before it lists the files.
func TestDeleteParent_RacingUpload(t *testing.T) {
	cases := map[string]struct {
		lockSQL, col string
		parent       func(f healthFixture) uuid.UUID
		del          func(f healthFixture, id uuid.UUID) error
	}{
		"visit": {
			`SELECT 1 FROM health_visits WHERE id = $1 FOR UPDATE`, "visit_id",
			func(f healthFixture) uuid.UUID {
				v, err := f.svc.AddVisit(context.Background(), f.owner(), strokeVisit())
				require.NoError(t, err)
				return v.ID
			},
			func(f healthFixture, id uuid.UUID) error {
				return f.svc.DeleteVisit(context.Background(), f.owner(), id)
			},
		},
		"vaccination": {
			`SELECT 1 FROM vaccinations WHERE id = $1 FOR UPDATE`, "vaccination_id",
			func(f healthFixture) uuid.UUID { return addVaccine(t, f) },
			func(f healthFixture, id uuid.UUID) error {
				return f.svc.DeleteVaccination(context.Background(), f.owner(), id)
			},
		},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			f, _ := filesFixture(t)
			parent := tc.parent(f)
			commit := fileInOpenTx(t, f, tc.lockSQL, tc.col, parent, "racing-file")

			done := make(chan error, 1)
			go func() { done <- tc.del(f, parent) }()
			time.Sleep(300 * time.Millisecond) // let the delete reach the lock
			commit()
			require.NoError(t, <-done)
			require.Equal(t, []string{"racing-file"}, queuedFileIDs(t, f))
		})
	}
}

// A client that disconnects after the file is stored must not orphan it.
func TestAddHealthFile_CancelledAfterUpload(t *testing.T) {
	f, store := filesFixture(t)
	visit, err := f.svc.AddVisit(context.Background(), f.owner(), strokeVisit())
	require.NoError(t, err)
	ctx, cancel := context.WithCancel(context.Background())
	store.afterUpload = cancel

	_, err = f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VisitID: visit.ID}, jpeg, "jpg")
	require.Error(t, err)
	require.Equal(t, store.uploaded, queuedFileIDs(t, f))
}

// An edit answers with the record's photos, not an empty list.
func TestUpdate_KeepsFiles(t *testing.T) {
	f, _ := filesFixture(t)
	ctx := context.Background()
	visit, err := f.svc.AddVisit(ctx, f.owner(), strokeVisit())
	require.NoError(t, err)
	_, err = f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VisitID: visit.ID}, jpeg, "jpg")
	require.NoError(t, err)
	updated, err := f.svc.UpdateVisit(ctx, f.owner(), visit.ID, strokeVisit())
	require.NoError(t, err)
	require.Len(t, updated.Files, 1)

	vac := addVaccine(t, f)
	_, err = f.svc.AddHealthFile(ctx, f.owner(), service.FileParent{VaccinationID: vac}, jpeg, "jpg")
	require.NoError(t, err)
	v, err := f.svc.UpdateVaccination(ctx, f.owner(), vac, service.VaccinationInput{VaccineName: "MR", GivenOn: "2026-04"})
	require.NoError(t, err)
	require.Len(t, v.Files, 1)
}
