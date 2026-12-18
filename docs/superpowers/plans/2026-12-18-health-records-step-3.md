# Health Records Step 3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store health photos privately, behind links that expire after 15 minutes. Then ship doctor visits (HRC-004) for the owner, with up to 10 photos and a reminder the day before a check-up, and add up to 5 photos to each vaccine record (HRC-003 (6)).

**Architecture:**
- **Private storage.**
  - `internal/media` gains a `PrivateStore`. It uploads with `isPrivateFile=true` into `/workspaces/{ws}/health/{recipient}/`, signs URLs, and deletes files and folders.
  - The database stores the file path and the ImageKit file ID, never a URL.
  - Files are deleted at ImageKit through an outbox table (`health_file_deletions`), written in the same transaction that removes the record. A 15-minute sweep drains it, with backoff.
- **Visits.** `health_visits` keeps the date columns in plain text and everything else in `details_enc` (AES-256-GCM, as for the health card). The visits API is owner-only.
- **Check-up reminder.** A second 15-minute sweep creates `health_visit_upcoming` at 09.00 workspace time on the day before `next_visit_on`.
- **Web.** A "Kunjungan dokter" page under the Kesehatan tab (owner only), a shared `HealthPhotos` component used by visits and vaccines, and the reminder in the bell.

**Tech Stack:** Go 1.25 (chi, sqlc 1.31.1, pgx, goose 3.30.1, asynq, testify), PostgreSQL, ImageKit REST API (no SDK), Next.js 16 App Router, next-intl, Tailwind v4, Radix `BottomSheet`.

**Spec:**
- `docs/PRD - CareLog MVP to Production.md`:
  - §6.12: HRC-000 (2), (3) and (5); HRC-003 (6); HRC-004; and the access table
  - §19.7 step 3
  - the `health_visit_upcoming` notification row
- `docs/RFC - CareLog Technical Architecture.md` §21.3 (step 3 schema), §21.4, §21.5 (routes) and §21.6 (private photos).
- Mockups 7 and 8 in `docs/design/health-mockups/index.html` (approved 2026-12-17), plus the step 3 mockups from Task 7.

**Decided by the user on 2026-12-18:**
- Doctor visits are owner-only. Caregivers and viewers get 403 on every visit route and on visit files.
- Entry and incident photos stay as they are; OQ-015 is planned separately.

## Global Constraints

- **Dependencies and code rules**
  - No new dependency, Go or npm. ImageKit is called over HTTP with `net/http`, as `ImageKitUploader` does today.
  - Never hand-edit `internal/store/generated/`. Update `internal/store/schema.sql` with every migration. Migrations are append-only and only add.
  - Wrap Go errors with `fmt.Errorf("context: %w", err)`. Use table-driven tests with `testify/require`.
- **Logs, errors and notification text** carry IDs only. They never include:
  - visit reasons, doctors, results or advice
  - file paths or signed URLs
  - the ImageKit private key
- **Access**
  - Visits and visit files: owner only, read and write.
  - Vaccine photos: the owner reads and writes; an assigned caregiver reads; viewers get 403.
  - Every file read and delete is scoped by workspace and recipient; a file from another recipient answers 404.
- **Storage**
  - A signed URL lives **15 minutes** and is created only after the access check.
  - The client never sends a path or URL.
  - Without ImageKit config, a development server uses the dev store. Any other environment refuses health uploads with 503 `health_storage_unavailable`, never fake URLs.
- **Limits**
  - visit reason 1–200 characters
  - doctor or clinic ≤ 100
  - "Kata dokter" ≤ 1,000
  - advice ≤ 1,000
  - `visited_on`: not in the future, and not before the birth date when known
  - `next_visit_on` > `visited_on`
  - **10 photos per visit**, **5 per vaccine record**
  - photo upload: 5 MB, JPEG/PNG/WebP/HEIC sniffed from the bytes (`media.MaxPhotoBytes`, `media.AllowedMIMETypes`)
- **Writes** need consent (409 `health_consent_required`) and an active recipient (archived answers as in step 1).
- **Reminder:** one in-app notification per owner, at or after **09.00 workspace time on the day before** `next_visit_on`. The sweep runs every **15 minutes**. Text: "Besok ada jadwal kontrol untuk {nama}." / "{name} has a check-up tomorrow." It never shows the reason or the doctor.
- **Copy**
  - Every string exists in `id.json` and `en.json`, under the existing `health` and `notifications` namespaces.
  - The UI says "Riwayat kesehatan", never "Rekam medis".
- **UI:** 360px first, 16px minimum text, 56px touch targets, Lucide icons, DESIGN.md tokens only. Screens without an approved mockup are mocked up and approved before their UI code (Task 7).

## Decisions This Plan Makes

| Question | Decision | Why |
|---|---|---|
| Deleting files at ImageKit | Outbox table `health_file_deletions` (no foreign keys), filled in the same transaction that deletes the record, drained by a sweep with backoff | The HTTP layer has no asynq client, and RFC §21.2 says sweeps read state from Postgres. A failed ImageKit call never blocks the delete, and a rolled-back delete never removes a file. Task 1 updates RFC §21.6 |
| Upload racing the limit | Check the count, upload, then lock the parent row, re-count and insert in one transaction. If the limit was reached meanwhile, queue the uploaded file for deletion and answer 409 `health_file_limit` | No orphans, and never 11 photos |
| Visit details AAD | `health_visits:{visit_id}:{recipient_id}`. The ID is made in Go before the insert | Binds the ciphertext to its row and recipient (RFC §21.4) |
| Concurrent visit edits | Last write wins, as for vaccines | Visits are owner-only and rarely edited by two owners at once. The health card's version check stays card-only |
| Reminder identity | Subject `uuid.NewSHA1(visitNamespace, visit_id ‖ next_visit_on)` | `idx_notifications_once_per_subject` sends it once per date, and moving the check-up to a new date sends a new one |
| Check-up set late | Set before 09.00 the day before: sent at 09.00. Set after 09.00 that day: sent at the next sweep. Set for today or earlier: no reminder | "The day before" is the only rule in the spec |
| Workspace deletion | Queue folder `/workspaces/{ws}/health/` in the same transaction as `DeleteWorkspace` | RFC §21.6. Recipients cannot be hard-deleted today, so there is no recipient folder delete |
| Expired links in an open page | An image that fails to load triggers `router.refresh()` once per page, so the server signs again. It never loops | A page left open longer than 15 minutes must not show broken photos |
| Photos in the add flow | Photos picked in a new visit or vaccine sheet upload one by one after the record is saved. A failed photo shows "Coba lagi" on its tile, and the record stays saved | Uploads attach to a saved record (RFC §21.6) |

## Pull Requests

Each PR branches from the latest `development` after the previous one merges. PRs are never stacked.

| PR | Branch | Tasks |
|---|---|---|
| 1 | `agent/health-files-visits-api` | 1–6 |
| 2 | `agent/health-visits-web` | 7–10 (Task 7's mockups can be approved while PR 1 is in review) |

**Before PR 1 deploys (the owner's check on staging):**
- ImageKit must allow private files on the account.
- After deploy, upload one vaccine photo and open its signed URL: it must load.
- The same URL without `ik-s`, or after `ik-t`, must answer 401.

## Local Test Setup

This is the same as step 2. Integration tests **skip silently** without `TEST_DATABASE_URL`, so check the output for `SKIP`.

```bash
export TEST_DATABASE_URL="postgres://$USER@localhost:5432/carelog_health_test?sslmode=disable"
go run github.com/pressly/goose/v3/cmd/goose@v3.30.1 -dir ./migrations postgres "$TEST_DATABASE_URL" up
```

## File Structure

| File | Responsibility |
|---|---|
| `migrations/20261220100000_health_records_step3.sql` | `health_visits`, `health_files`, `health_file_deletions` |
| `internal/store/queries/health_files.sql`, `internal/store/queries/health_visits.sql` | Step 3 queries |
| `internal/media/private.go` | `PrivateStore` interface, ImageKit and dev implementations, URL signing |
| `internal/service/health_files.go` | Upload, list with signed URLs, delete, outbox |
| `internal/service/health_visit.go` | Visit validation, encryption, CRUD |
| `internal/service/health_sweeps.go` | Check-up reminders, file deletion sweep |
| `internal/jobs/health.go` | Two asynq tasks, like `medication.go` |
| `internal/http/health_visits.go` | Visit and file routes, JSON shapes |
| `web/src/lib/visits.ts`, `web/src/lib/health-files.ts` | Types, API calls, formatting |
| `web/src/app/[locale]/recipients/[id]/health/visits/page.tsx` | Kunjungan dokter page |
| `web/src/components/ui/{VisitList,VisitSheet,HealthPhotos}.tsx` | Visit list, visit form, photo grid and viewer |
| `scripts/e2e-health-visits.cjs` | End-to-end check |

## Review Focus

1. **A page left open longer than 15 minutes.** Photos must re-sign, not stay broken, and never loop: one `router.refresh()` per page. After that, a tile reads "Foto belum bisa dibuka" with "Coba lagi". Test in Task 10.
2. **Deleting with photos.**
   - Deleting a visit, a vaccine record, a single photo or a workspace queues every ImageKit file or folder, even while ImageKit is down.
   - A rolled-back delete queues nothing.
   - Tests are in Tasks 4 and 5.
3. **Two uploads at once at the limit.** Exactly the limit is stored, and the extra uploaded file is queued for deletion. Test in Task 4.
4. **The reminder.**
   - `Asia/Jayapura` and near midnight.
   - Moving the date sends a new reminder; the same date never sends twice.
   - Archived recipients and deleted visits get none.
   - The text has no reason and no doctor.
   - Tests are in Task 5.
5. **Role and scope leaks.**
   - Caregivers and viewers get 403 on visits and visit files, including `DELETE /files/{id}` for a visit photo.
   - A caregiver may read vaccine photos but not upload or delete them.
   - A file ID from another recipient or workspace answers 404.
   - Tests are in Task 6.

---

### Task 1: Schema (PR 1)

**Files:**
- Create: `migrations/20261220100000_health_records_step3.sql`, `internal/store/queries/health_visits.sql`, `internal/store/queries/health_files.sql`, `internal/service/health_step3_schema_db_test.go`
- Modify: `internal/store/schema.sql`; `docs/RFC - CareLog Technical Architecture.md` §21.3 (outbox table) and §21.6 (outbox replaces "a retrying job")

**Interfaces:**
- Produces:
  - Tables:
    - `health_visits` and `health_files`, exactly as RFC §21.3.
    - `health_file_deletions`:
      - `id UUID PK`
      - `workspace_id UUID NOT NULL`, no FK
      - `provider_file_id TEXT`
      - `folder_path TEXT`
      - `attempts INT NOT NULL DEFAULT 0`
      - `next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now()`
      - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
      - `CHECK (num_nonnulls(provider_file_id, folder_path) = 1)`
      - index on `next_attempt_at`
  - Queries (sqlc names):
    - Visits:
      - `CreateHealthVisit` (ID passed in)
      - `UpdateHealthVisit`
      - `GetHealthVisit(id, recipient_id, workspace_id)`
      - `ListHealthVisits(recipient_id, workspace_id)`, ordered `visited_on DESC, created_at DESC`
      - `DeleteHealthVisit`
      - `LockHealthVisit` (`SELECT … FOR UPDATE`)
      - `CountHealthVisits`
      - `NextHealthVisitOn(recipient_id, today)`: the earliest `next_visit_on >= today`
    - Files:
      - `CreateHealthFile`
      - `ListHealthFilesForVisits(visit_ids)` and `ListHealthFilesForVaccinations(vaccination_ids)`
      - `GetHealthFile(id, recipient_id, workspace_id)`
      - `DeleteHealthFile`
      - `CountHealthFilesForVisit` and `CountHealthFilesForVaccination`
      - `ListProviderFileIDsForVisit` and `ListProviderFileIDsForVaccination`
      - `LockVaccination` (`SELECT … FOR UPDATE`)
    - Outbox:
      - `QueueFileDeletion(workspace_id, provider_file_id)` and `QueueFolderDeletion(workspace_id, folder_path)`
      - `ClaimFileDeletions(now, limit)`: `FOR UPDATE SKIP LOCKED` where `next_attempt_at <= now`
      - `FinishFileDeletion(id)`
      - `RetryFileDeletion(id, next_attempt_at)`, which also does `attempts + 1`
    - Reminders: `ListUpcomingCheckups(now)` returns visits where:
      - `next_visit_on` is the workspace's local tomorrow, computed with `($1 AT TIME ZONE w.timezone)`
      - the local time is ≥ 09.00
      - the recipient is not archived

      Each row has the visit ID, `next_visit_on`, workspace ID, recipient ID and recipient name.

- [ ] **Step 1:** Write the migration (Up and Down), update `schema.sql`, write the queries, run `go run github.com/sqlc-dev/sqlc/cmd/sqlc@v1.31.1 generate`.
- [ ] **Step 2: Write failing database tests** `TestHealthStep3Schema`:
  - `next_visit_on = visited_on` is refused.
  - A file with both `visit_id` and `vaccination_id`, or with neither, is refused.
  - Deleting a visit deletes its files, but leaves the outbox rows queued before the delete.
  - An outbox row with both or neither target is refused.
  - `DeleteWorkspace` leaves `health_file_deletions` rows in place.
- [ ] **Step 3: Run** `goose up`, `goose down` one step, `goose up`, then `go test ./internal/service -run HealthStep3Schema -v`. Expected: PASS, no SKIP. Then `go build ./... && go test ./...`.
- [ ] **Step 4: Commit** `feat: add visit and health file schema`.

---

### Task 2: Private photo storage

**Files:** Create `internal/media/private.go`, `internal/media/private_test.go`. Modify `cmd/server/main.go` (wiring).

**Interfaces:**
- Produces:

```go
const SignedURLTTL = 15 * time.Minute

type StoredFile struct{ Path, FileID string }

type PrivateStore interface {
	// UploadPrivate stores data under folder with isPrivateFile=true.
	UploadPrivate(ctx context.Context, folder string, data []byte, ext string) (StoredFile, error)
	// SignedURL returns a URL for path that expires at expiresAt.
	SignedURL(path string, expiresAt time.Time) string
	DeleteFile(ctx context.Context, fileID string) error // 404 counts as done
	DeleteFolder(ctx context.Context, folder string) error // 404 counts as done
}

func HealthFolder(workspaceID, recipientID uuid.UUID) string    // "/workspaces/{ws}/health/{rid}/"
func WorkspaceHealthFolder(workspaceID uuid.UUID) string        // "/workspaces/{ws}/health/"
func (u *ImageKitUploader) UploadPrivate(...) / SignedURL(...) / DeleteFile(...) / DeleteFolder(...)
func NewDevPrivateStore() *DevPrivateStore // URLs under https://images.dev.carelog.test, signed with a fixed dev key
```

**Signing:** follow the ImageKit docs (media-delivery-basic-security), with the endpoint ending in `/`:
- `url = endpoint + strings.TrimPrefix(path, "/")`
- `expiry = expiresAt.Unix()`
- `ik-s = lowercase hex(HMAC-SHA1(privateKey, strings.TrimPrefix(url, endpoint) + strconv.FormatInt(expiry, 10)))`
- result: `url + "?ik-t=" + expiry + "&ik-s=" + sig`

The ImageKit calls:
- Upload: the existing upload endpoint with `isPrivateFile=true`, `folder`, and `useUniqueFileName=true`. Read `filePath` and `fileId` from the response.
- Delete a file: `DELETE https://api.imagekit.io/v1/files/{fileId}`.
- Delete a folder: `DELETE https://api.imagekit.io/v1/folder/` with JSON `{"folderPath": …}`.
- All three use Basic auth with the private key.

**Wiring:** main.go passes a `PrivateStore` to `HealthService` as follows:
- With ImageKit config: the ImageKit uploader.
- `APP_ENV=development` without it: the dev store.
- Otherwise: `nil`, and uploads answer 503 `health_storage_unavailable`.

- [ ] **Step 1: Write failing tests** with an `httptest.Server` standing in for ImageKit:
  - `TestSignedURL`:
    - with endpoint `https://ik.imagekit.io/demo`, path `/workspaces/a/health/b/x.jpg` and expiry `1700000900`, the URL starts `https://ik.imagekit.io/demo/workspaces/a/health/b/x.jpg?ik-t=1700000900&ik-s=`
    - `ik-s` equals the HMAC-SHA1 of `workspaces/a/health/b/x.jpg1700000900`, in lowercase hex
    - an endpoint given without a trailing slash gives the same URL
  - `TestUploadPrivate`:
    - the request carries `isPrivateFile=true`, the folder, and Basic auth
    - it returns `StoredFile{Path: "/workspaces/a/health/b/x_1.jpg", FileID: "f1"}`
    - a non-2xx answer is an error that contains neither the key nor the response body beyond 200 bytes
  - `TestDeleteFile` and `TestDeleteFolder`: the method, URL and body are correct, 204 and 404 are success, and 500 is an error.
- [ ] **Step 2: Run** `go test ./internal/media -v`. Expected: FAIL (undefined).
- [ ] **Step 3: Implement**, run again: PASS. **Commit** `feat: store health photos privately with signed links`.

---

### Task 3: Doctor visits API

**Files:**
- Create: `internal/service/health_visit.go`, `internal/service/health_visit_test.go`, `internal/service/health_visit_db_test.go`
- Modify:
  - `internal/service/health_access.go`: add `HealthSectionVisits`. The owner reads and writes; everyone else gets nothing.
  - `internal/service/health_card.go`: `HealthOverview` gains `Visits *VisitSummary` (`json:"visits"`), set for owners only.

**Interfaces:**
- Consumes: Task 1 queries, `HealthService` (`Cipher`, `Now`), `requireRecipient`, `requireConsent`, `LoadWorkspaceLocation`, `LocalDay`.
- Produces:

```go
type VisitInput struct {
	VisitedOn   string `json:"visited_on"`    // "YYYY-MM-DD"
	NextVisitOn string `json:"next_visit_on"` // "" = none
	Reason      string `json:"reason"`
	Doctor      string `json:"doctor"`
	Result      string `json:"result"` // "Kata dokter"
	Advice      string `json:"advice"`
}
type Visit struct {
	ID uuid.UUID `json:"id"`
	VisitInput
	Files     []HealthFile `json:"files"` // filled by Task 4
	UpdatedAt time.Time    `json:"updated_at"`
}
type VisitSummary struct {
	Count         int64  `json:"count"`
	NextCheckupOn string `json:"next_checkup_on"` // "" = none ahead
}
func (s *HealthService) Visits(ctx context.Context, a HealthActor) ([]Visit, error)
func (s *HealthService) AddVisit(ctx context.Context, a HealthActor, in VisitInput) (Visit, error)
func (s *HealthService) UpdateVisit(ctx context.Context, a HealthActor, id uuid.UUID, in VisitInput) (Visit, error)
func (s *HealthService) DeleteVisit(ctx context.Context, a HealthActor, id uuid.UUID) error // Task 4 adds the outbox
func validateVisitInput(in *VisitInput, dob *time.Time, today string) []RecipientError
```

Trim every field. The encrypted JSON holds `reason`, `doctor`, `result` and `advice`, with the AAD from the decisions table. A visit that fails to decrypt fails the whole list with `ErrHealthUnavailable`; it is never skipped.

- [ ] **Step 1: Write failing table tests**:
  - `TestValidateVisitInput` gives a field error for each of these:
    - an empty reason
    - a 201-character reason
    - a 101-character doctor
    - 1,001 characters of result or advice
    - a `visited_on` tomorrow
    - a `visited_on` before the birth date
    - `next_visit_on` equal to `visited_on`
    - a malformed date
  - A visit 40 years ago with no birth date passes.
  - `TestCanAccessHealth_Visits`: the owner reads and writes; caregivers and viewers can do neither.
- [ ] **Step 2: Write failing database tests**:
  - `TestVisits_RoundTrip`:
    - add, list, update, delete
    - `details_enc` does not contain the reason's bytes
    - the list is newest first
  - `TestVisits_SwappedCiphertext`: copying one visit's `details_enc` onto another makes `Visits` fail with `ErrHealthUnavailable`.
  - `TestVisits_Access`:
    - a caregiver and a viewer get `ErrHealthForbidden` on every method
    - an archived recipient refuses writes
    - writes before consent answer `health_consent_required`
  - `TestOverview_Visits`:
    - an owner gets the count, and `next_checkup_on` is the earliest date on or after today
    - a caregiver's overview has `visits == nil`
- [ ] **Step 3: Run** `go test ./internal/service -run 'Visit|CanAccessHealth' -v`. Expected: FAIL.
- [ ] **Step 4: Implement**, run again: PASS. **Commit** `feat: add doctor visits API`.

---

### Task 4: Health files

**Files:**
- Create: `internal/service/health_files.go`, `internal/service/health_files_db_test.go`
- Modify:
  - `internal/service/vaccination.go`: `Vaccination` gains `Files []HealthFile`, and `DeleteVaccination` queues its files.
  - `internal/service/health_visit.go`: `Visits` fills `Files`, and `DeleteVisit` queues its files.
  - `internal/service/workspace.go`: `DeleteWorkspace(ctx, pool *pgxpool.Pool, workspaceID uuid.UUID, callerRole, confirmName string) error`. After the role and name checks, one transaction runs `QueueFolderDeletion(WorkspaceHealthFolder)` and then `DeleteWorkspace`.
  - `internal/http/workspace.go`: `WorkspaceHandlers` gains `Pool *pgxpool.Pool` (set in `router.go`) and passes it in.
  - `internal/service/health_card.go`: `HealthService` gains `Files media.PrivateStore`.
  - `web/` is untouched until PR 2; `web/src/lib/health.ts` holds the `Vaccination` type that Task 9 extends.

**Interfaces:**
- Consumes: Task 1 queries, Task 2 `PrivateStore`, Task 3 visits.
- Produces:

```go
const (
	MaxVisitPhotos       = 10
	MaxVaccinationPhotos = 5
)
type HealthFile struct {
	ID        uuid.UUID `json:"id"`
	URL       string    `json:"url"`        // signed, SignedURLTTL
	ExpiresAt time.Time `json:"expires_at"`
}
type FileParent struct {
	VisitID       uuid.UUID // exactly one is set
	VaccinationID uuid.UUID
}
var ErrHealthFileLimit        // 409 "health_file_limit"
var ErrHealthStorageUnavailable // 503 "health_storage_unavailable"
func (s *HealthService) AddHealthFile(ctx context.Context, a HealthActor, p FileParent, data []byte, ext string) (HealthFile, error)
func (s *HealthService) DeleteHealthFile(ctx context.Context, a HealthActor, id uuid.UUID) error
```

Access:
- Uploading or deleting a visit file needs `HealthSectionVisits` write.
- A vaccine file needs `HealthSectionVaccines` write.
- `DeleteHealthFile` loads the file scoped to the recipient and workspace (404 otherwise) and checks the parent's section.

The upload algorithm (from the decisions table):
1. Count the files; at the limit, refuse.
2. `UploadPrivate` into `HealthFolder`.
3. In one transaction: lock the parent, re-count, then insert. If the limit has been reached or the transaction fails, `QueueFileDeletion` the uploaded file ID outside that transaction and return the error.

- [ ] **Step 1: Write failing database tests** with a fake `PrivateStore` that records calls and can be told to fail:
  - `TestAddHealthFile_Limit`:
    - the 11th visit photo answers `ErrHealthFileLimit` without calling `UploadPrivate`
    - the 6th vaccine photo is refused the same way
  - `TestAddHealthFile_Race`:
    - 9 visit photos exist, and two uploads run at once
    - exactly 10 rows remain, and one outbox row holds the loser's file ID
  - `TestHealthFiles_SignedOnRead`:
    - `Visits` and `Vaccinations` return URLs from `SignedURL`
    - `ExpiresAt` is now + 15 minutes
    - the stored path never appears in the JSON
  - `TestDeleteVisit_QueuesFiles`:
    - deleting a visit with 3 photos queues 3 file IDs, while the store's `DeleteFile` is never called inline
    - the same holds for `DeleteVaccination`
  - `TestDeleteHealthFile_Scope`:
    - a file ID from another recipient answers 404
    - a caregiver deleting a vaccine photo gets `ErrHealthForbidden`
  - `TestDeleteWorkspace_QueuesFolder`:
    - the outbox holds `/workspaces/{ws}/health/` after the delete
    - a failed name confirmation queues nothing
  - `TestAddHealthFile_NoStore`: with `Files == nil`, the upload answers `ErrHealthStorageUnavailable`.
- [ ] **Step 2: Run** `go test ./internal/service -run 'HealthFile|DeleteVisit|DeleteWorkspace' -v`. Expected: FAIL.
- [ ] **Step 3: Implement**, run again: PASS. Then run `go test ./...` (the `DeleteWorkspace` signature may change). **Commit** `feat: attach private photos to visits and vaccines`.

---

### Task 5: Sweeps: check-up reminders and file deletion

**Files:**
- Create: `internal/service/health_sweeps.go`, `internal/service/health_sweeps_db_test.go`, `internal/jobs/health.go`, `internal/jobs/health_test.go`
- Modify:
  - `internal/domain/constants.go`: `NotificationHealthVisitUpcoming = "health_visit_upcoming"`, then regenerate the TS constants with `go run ./cmd/gen-constants`
  - `internal/jobs/runner.go`: `Health *HealthSweepHandler`, which enqueues both tasks from `intervalLoop`
  - `cmd/server/main.go`

**Interfaces:**
- Produces:

```go
type VisitNotificationPayload struct {
	RecipientID   string `json:"recipient_id"`
	RecipientName string `json:"recipient_name"`
	NextVisitOn   string `json:"next_visit_on"`
}
func CheckupSubjectID(visitID uuid.UUID, nextVisitOn string) uuid.UUID
func SweepCheckupReminders(ctx context.Context, q *store.Queries, now time.Time) (int, error) // notifications created
func SweepFileDeletions(ctx context.Context, pool *pgxpool.Pool, files media.PrivateStore, now time.Time) (int, error) // rows finished
const (
	TaskCheckupSweep       = "health:checkup_sweep"
	TaskFileDeletionSweep  = "health:file_deletion_sweep"
	FileDeletionBatch      = 50
	FileDeletionMaxBackoff = 24 * time.Hour
)
```

- **Backoff:** after a failure, `next_attempt_at = now + min(15 min × 2^attempts, 24 h)`. Rows are never dropped.
- **Logging:** a failure is logged at Warn with the outbox row ID and the attempt count. After 10 attempts it is logged at Error.
- **Reminders:** owners come from `ListWorkspaceOwnerIDs`, one row each.

- [ ] **Step 1: Write failing database tests** `TestSweepCheckupReminders`:
  - In Jakarta, for a visit with `next_visit_on` 2027-01-08:
    - at 2027-01-07 08.59 local: nothing
    - at 09.00: one notification per owner, with the payload fields above
    - a second run: still one each
  - Moving `next_visit_on` to 2027-01-09 and sweeping on 2027-01-08 at 09.00 gives a second notification with a different subject.
  - In `Asia/Jayapura`, at 2027-01-07 00.30Z (09.30 local), a visit on 2027-01-08 is reminded.
  - An archived recipient gets nothing.
  - The payload JSON contains neither the reason nor the doctor.
- [ ] **Step 2: Write failing database tests** `TestSweepFileDeletions` with the fake store:
  - Success deletes the row and calls `DeleteFile` or `DeleteFolder` with the stored value.
  - A failure keeps the row, sets `attempts` to 1, and pushes `next_attempt_at` 15 minutes ahead; a row not yet due is skipped.
  - Two sweeps running at once never call the store twice for one row (`SKIP LOCKED`).
- [ ] **Step 3:** `TestCheckupSweepHandler` and `TestFileDeletionSweepHandler` in `internal/jobs/health_test.go`, like `medication_test.go`.
- [ ] **Step 4: Run** `go test ./internal/service ./internal/jobs -run 'Sweep' -v`. Expected: FAIL. **Implement**, run again: PASS. **Commit** `feat: remind owners of check-ups and clean up deleted photos`.

---

### Task 6: HTTP routes

**Files:**
- Create: `internal/http/health_visits.go`, `internal/http/health_visits_test.go`
- Modify:
  - `internal/http/health.go`: register the routes inside the existing health group
  - `internal/http/routes_registered_test.go`
  - `docs/RFC - CareLog Technical Architecture.md` §21.5: `files` in the visit and vaccination responses, `health_file_limit`, `health_storage_unavailable`, and the status line
  - PRD §6.12: the status line

**Interfaces:**
- Routes (RFC §21.5):
  - `GET /visits`, `POST /visits`, `PATCH /visits/{visitID}`, `DELETE /visits/{visitID}`
  - `POST /visits/{visitID}/files` and `POST /vaccinations/{vaccinationID}/files`: multipart field `"photo"`, answering 201 with a `HealthFile`
  - `DELETE /files/{fileID}`
- Multipart parsing, the size cap and MIME sniffing move out of `handleUploadPhoto` into one shared helper, `readPhoto(r) ([]byte, string, error)`, which both handlers use.
- Responses send `Cache-Control: no-store`, like the other health routes.

- [ ] **Step 1: Write failing handler tests** `TestHealthVisitRoutes`:
  - the owner can POST, GET, PATCH and DELETE
  - a caregiver and a viewer get 403 on each visit route and on `POST /visits/{id}/files`
  - a viewer gets 403 on `POST /vaccinations/{id}/files`, and a caregiver gets 403 on it too
  - a 6 MB photo answers 400 on `photo`
  - a GIF answers 400
  - an unknown file ID answers 404
  - `health_file_limit` answers 409
  - with no store, the upload answers 503
  - every response carries `Cache-Control: no-store`
  - the route list test includes the seven new routes
- [ ] **Step 2: Run** `go test ./internal/http -run 'HealthVisit|Routes|Upload' -v`. Expected: FAIL. **Implement**, run again: PASS.
- [ ] **Step 3: Gate:** `go test ./...` with `TEST_DATABASE_URL` (no SKIP in the step 3 tests) and `go vet ./...`. **Commit** `feat: expose visits and health photos over HTTP`. Open PR 1, with the staging checks from "Before PR 1 deploys" in its description.

---

### Task 7: Mockups (before any UI code)

**Files:** Create `docs/design/health-mockups/step3.html` and `docs/design/health-mockups/step3-screens.png`, numbered from 16, in the same style as `step2.html`.

Screens, all 360px, light and dark:
- **16 · Kunjungan dokter, filled** (refines mockup 8):
  - the next check-up card
  - rows with a thumbnail strip, where tapping a thumbnail opens the viewer and tapping the row opens the sheet
  - "Hanya pengelola yang bisa melihat ini."
- **17 · Tambah kunjungan sheet:**
  - fields: Tanggal, Alasan, Dokter atau klinik, Kata dokter, Saran, Kontrol berikutnya (boleh kosong)
  - "Tambah foto resep atau hasil lab" with a counter "3 dari 10"
  - the footer "Simpan kunjungan"
- **18 · Ubah kunjungan:** the same sheet with saved photos (each with a remove button), plus "Hapus kunjungan" and its confirm step ("Batal" focused).
- **19 · Photo viewer:** a full-screen image with "Tutup", plus "Hapus foto" for the owner and its confirm step.
- **20 · Upload states:**
  - a tile uploading (spinner)
  - a tile that failed, with "Coba lagi"
  - the limit reached ("Maksimal 10 foto")
  - "Foto belum bisa dibuka" with "Coba lagi"
- **21 · Vaccine sheet with photos:** mockup 7 with its "Tambah foto buku KIA" filled (max 5), and a vaccine row with a thumbnail.
- **22 · Bell:** "Besok ada jadwal kontrol untuk Eyang Putri.", linking to the visits page.

- [ ] **Step 1:** Build the page from the approved tokens, render the PNG (`scripts/lib/playwright.cjs`), and show both to the user.
- [ ] **Step 2:** **Stop until the user approves.** Record approval and any changes in `docs/design/health-records.md` (a new "Step 3" section) and in `docs/design/README.md` row 12.

---

### Task 8: Visits page (PR 2)

**Files:**
- Create: `web/src/lib/visits.ts`, `web/src/lib/health-files.ts`, `web/src/app/[locale]/recipients/[id]/health/visits/page.tsx`, `web/src/components/ui/VisitList.tsx`, `web/src/components/ui/VisitSheet.tsx`
- Modify:
  - `web/src/lib/health.ts`: `HealthOverview.visits`
  - `web/src/app/[locale]/recipients/[id]/health-section.tsx`: a "Kunjungan dokter" row, owner only, with the Stethoscope icon. Its detail is one of "Kontrol berikutnya {tanggal}", "{n} kunjungan" or "Belum ada catatan".
  - `web/src/app/[locale]/recipients/[id]/health/load.ts`: an option to allow the owner only, which sends caregivers back to the recipient page
  - `web/src/messages/{id,en}.json`

**Interfaces:**
- Produces (`web/src/lib/visits.ts`):
  - `VisitInput`, `Visit` (with `files: HealthFile[]`), `VISIT_LIMITS {reason:200, doctor:100, result:1000, advice:1000, photos:10}`
  - `visitsApi.{list, add, update, remove}`
- Produces (`web/src/lib/health-files.ts`):
  - `HealthFile`, `PHOTO_LIMITS {visit:10, vaccination:5}`
  - `healthFilesApi.{upload(ws, rid, parent: {visitId?: string; vaccinationId?: string}, blob), remove(ws, rid, fileId)}`

The page follows the vaccines page: a server component, `loadHealthPage`, and a load error instead of an empty list. The sheet follows `VaccineSheet` (consent step, discard step, error mapping). Photos are handled by Task 9's component.

- [ ] **Step 1:** Build to mockups 16–18. Then run `cd web && pnpm lint && pnpm build`, and the parity and coverage checks. Expected: clean.
- [ ] **Step 2:** Check at 360px, light and dark, on the local stack against the mockups. **Commit** `feat: add doctor visits screens`.

---

### Task 9: Health photos component and vaccine photos

**Files:**
- Create: `web/src/components/ui/HealthPhotos.tsx`
- Modify: `VisitSheet.tsx`, `VisitList.tsx`, `VaccineSheet.tsx`, `VaccineList.tsx`, `web/src/lib/health.ts` (`Vaccination` gains `files: HealthFile[]`), `NotificationBell.tsx` (`health_visit_upcoming`: a CalendarCheck icon, a link to the visits page, and title and body), messages

**Interfaces:**
- Produces:

```ts
interface HealthPhotosProps {
  files: HealthFile[];          // saved photos, signed URLs
  limit: number;                // PHOTO_LIMITS.visit or .vaccination
  editable: boolean;            // owner
  pending?: PendingPhoto[];     // picked before the record exists (add flow)
  onPick?: (files: FileList) => void;
  onRemoveSaved?: (id: string) => Promise<void>;
}
```

- **Compression:** use `compressPhoto` from `web/src/lib/photo.ts` before upload.
- **Add flow:** pending photos upload one by one after the record is saved. A failed tile shows "Coba lagi"; the record stays saved and the sheet stays open until the user closes it.
- **Thumbnails** open a viewer: a `BottomSheet` full height with the image and "Tutup", plus "Hapus foto" and its confirm for the owner.
- **A failed image load** calls `router.refresh()` once per mounted page (a module-level guard keyed by pathname). After that it shows "Foto belum bisa dibuka" with "Coba lagi".
- **Caregivers** see vaccine photos read-only.

- [ ] **Step 1:** Build to mockups 17–22. `pnpm lint && pnpm build`, parity, coverage. Expected: clean.
- [ ] **Step 2:** Check at 360px on the local stack, then run `node scripts/e2e-health-records.cjs` (the vaccine sheet changed). Expected: PASS. **Commit** `feat: add photos to visits and vaccines`.

---

### Task 10: End-to-end check

**Files:** Create `scripts/e2e-health-visits.cjs`, like `scripts/e2e-medication.cjs`.

Images under `https://images.dev.carelog.test/**` are served by `page.route` with a small PNG fixture. Section 6 makes the first request answer 401.

- [ ] **Step 1: Write the script.** Sections:
  1. The owner adds a visit: "Kontrol pascastroke", dr. Ratna, next check-up 4 days ahead, 2 photos. The list shows it newest first with 2 thumbnails, and the tab row reads "Kontrol berikutnya …".
  2. Database: `details_enc` does not contain "pascastroke", and `health_files.file_path` holds a path, not a URL.
  3. Limit: a visit with 10 photos has no add button, and an 11th upload through the API answers 409.
  4. The viewer opens a photo and deletes it. The outbox has one row, and the list shows 1 thumbnail.
  5. Vaccine photos:
     - the owner adds 1 photo to a vaccine record
     - the caregiver sees it but has no add or delete control
     - the caregiver's `POST` through the API answers 403
  6. Expired link: the first image request answers 401. The page refreshes once and shows the photo; no second refresh happens.
  7. Reminder in the bell:
     - insert, through SQL, the `health_visit_upcoming` row the sweep would create (payload as in Task 5); the sweep's timing is covered by Task 5's tests, not here
     - the bell shows "Besok ada jadwal kontrol untuk …" and links to the visits page
  8. Deleting the visit queues its remaining photos in the outbox.
  9. Access:
     - a caregiver opening `/health/visits` is sent back, and the tab has no visits row
     - the viewer gets 403 on `GET /visits`
     - the caregiver gets 403 on `GET /visits` and `DELETE /files/{visit photo}`
  10. 56px targets, no horizontal scroll at 360px, no page errors, and light and dark screenshots when `E2E_SHOTS` is set.
- [ ] **Step 2: Run** it, plus `e2e-health-records`, `e2e-medication`, `e2e-touch-targets` and `e2e-role-nav`, against a local stack. Expected: all PASS.
- [ ] **Step 3: Final gate:**
  - `go test ./...` with `TEST_DATABASE_URL` (no SKIP in the step 3 tests), `go vet ./...`
  - `cd web && pnpm lint && pnpm build`
  - the i18n parity and coverage checks
  - **Commit** `test: cover doctor visits and health photos end to end`
  - Update PRD §6.12's status line and `docs/design/README.md`. Open PR 2.
