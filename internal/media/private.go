package media

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Private health photos (PRD §6.12 HRC-000 (2), RFC §21.6): uploaded with
// isPrivateFile=true, stored as a path, and read only through a signed URL
// that expires.

// SignedURLTTL is how long a signed health photo URL stays valid.
const SignedURLTTL = 15 * time.Minute

const (
	defaultUploadURL = "https://upload.imagekit.io/api/v1/files/upload"
	defaultAPIURL    = "https://api.imagekit.io"
)

// StoredFile is where a private upload landed: its path (never a URL) and
// the provider's file ID, needed to delete it.
type StoredFile struct {
	Path   string
	FileID string
}

// PrivateStore keeps health photos private.
type PrivateStore interface {
	// UploadPrivate stores data under folder with isPrivateFile=true.
	UploadPrivate(ctx context.Context, folder string, data []byte, ext string) (StoredFile, error)
	// SignedURL returns a URL for path that expires at expiresAt.
	SignedURL(path string, expiresAt time.Time) string
	// DeleteFile removes one file; a file already gone counts as done.
	DeleteFile(ctx context.Context, fileID string) error
	// DeleteFolder removes a folder and everything in it; a folder already
	// gone counts as done.
	DeleteFolder(ctx context.Context, folder string) error
}

// HealthFolder is the folder for one recipient's health photos.
func HealthFolder(workspaceID, recipientID uuid.UUID) string {
	return fmt.Sprintf("/workspaces/%s/health/%s/", workspaceID, recipientID)
}

// WorkspaceHealthFolder is the folder holding every recipient's health
// photos in a workspace.
func WorkspaceHealthFolder(workspaceID uuid.UUID) string {
	return fmt.Sprintf("/workspaces/%s/health/", workspaceID)
}

// signURL appends ImageKit's ik-t and ik-s: the signature is HMAC-SHA1 over
// the URL after the endpoint, followed by the expiry, in lowercase hex.
func signURL(endpoint, key, path string, expiresAt time.Time) string {
	base := strings.TrimSuffix(endpoint, "/") + "/"
	rel := strings.TrimPrefix(path, "/")
	expiry := strconv.FormatInt(expiresAt.Unix(), 10)
	m := hmac.New(sha1.New, []byte(key))
	m.Write([]byte(rel + expiry))
	return base + rel + "?ik-t=" + expiry + "&ik-s=" + hex.EncodeToString(m.Sum(nil))
}

// SignedURL implements PrivateStore.
func (u *ImageKitUploader) SignedURL(path string, expiresAt time.Time) string {
	return signURL(u.Endpoint, u.PrivateKey, path, expiresAt)
}

type privateUploadResponse struct {
	FileID   string `json:"fileId"`
	FilePath string `json:"filePath"`
}

// UploadPrivate implements PrivateStore.
func (u *ImageKitUploader) UploadPrivate(ctx context.Context, folder string, data []byte, ext string) (StoredFile, error) {
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	fw, err := w.CreateFormFile("file", "photo."+ext)
	if err != nil {
		return StoredFile{}, fmt.Errorf("media: build private multipart: %w", err)
	}
	if _, err := fw.Write(data); err != nil {
		return StoredFile{}, fmt.Errorf("media: write private multipart: %w", err)
	}
	for k, v := range map[string]string{
		"fileName":          fmt.Sprintf("health-%s.%s", uuid.NewString(), ext),
		"folder":            folder,
		"isPrivateFile":     "true",
		"useUniqueFileName": "true",
	} {
		if err := w.WriteField(k, v); err != nil {
			return StoredFile{}, fmt.Errorf("media: write private field: %w", err)
		}
	}
	if err := w.Close(); err != nil {
		return StoredFile{}, fmt.Errorf("media: close private multipart: %w", err)
	}

	body, err := u.do(ctx, http.MethodPost, u.uploadURL(), w.FormDataContentType(), &buf, http.StatusOK, http.StatusCreated)
	if err != nil {
		return StoredFile{}, fmt.Errorf("media: private upload: %w", err)
	}
	var ik privateUploadResponse
	if err := json.Unmarshal(body, &ik); err != nil || ik.FileID == "" || ik.FilePath == "" {
		return StoredFile{}, fmt.Errorf("media: unexpected private upload response")
	}
	return StoredFile{Path: ik.FilePath, FileID: ik.FileID}, nil
}

// DeleteFile implements PrivateStore.
func (u *ImageKitUploader) DeleteFile(ctx context.Context, fileID string) error {
	target := u.apiURL() + "/v1/files/" + url.PathEscape(fileID)
	if _, err := u.do(ctx, http.MethodDelete, target, "", nil, http.StatusNoContent, http.StatusOK, http.StatusNotFound); err != nil {
		return fmt.Errorf("media: delete file %s: %w", fileID, err)
	}
	return nil
}

// DeleteFolder implements PrivateStore.
func (u *ImageKitUploader) DeleteFolder(ctx context.Context, folder string) error {
	payload, err := json.Marshal(map[string]string{"folderPath": folder})
	if err != nil {
		return fmt.Errorf("media: encode folder delete: %w", err)
	}
	if _, err := u.do(ctx, http.MethodDelete, u.apiURL()+"/v1/folder/", "application/json", bytes.NewReader(payload),
		http.StatusNoContent, http.StatusOK, http.StatusNotFound); err != nil {
		return fmt.Errorf("media: delete folder: %w", err)
	}
	return nil
}

// do sends one authenticated request and returns the body when the status
// is one of ok. Errors carry the status and at most 200 bytes of the body,
// never the key.
func (u *ImageKitUploader) do(ctx context.Context, method, target, contentType string, body io.Reader, ok ...int) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, target, body)
	if err != nil {
		return nil, fmt.Errorf("build request: %w", err)
	}
	req.SetBasicAuth(u.PrivateKey, "")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := u.client().Do(req)
	if err != nil {
		return nil, fmt.Errorf("imagekit request: %w", err)
	}
	defer func() {
		_ = resp.Body.Close()
	}()
	out, readErr := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	for _, s := range ok {
		if resp.StatusCode == s {
			if readErr != nil {
				return nil, fmt.Errorf("read imagekit response: %w", readErr)
			}
			return out, nil
		}
	}
	return nil, fmt.Errorf("imagekit answered %d: %s", resp.StatusCode, truncate(out, 200))
}

func (u *ImageKitUploader) uploadURL() string {
	if u.UploadURL != "" {
		return u.UploadURL
	}
	return defaultUploadURL
}

func (u *ImageKitUploader) apiURL() string {
	if u.APIURL != "" {
		return strings.TrimSuffix(u.APIURL, "/")
	}
	return defaultAPIURL
}

// DevPrivateStore is the development stand-in (no ImageKit config): it keeps
// nothing and signs URLs under a host that resolves nowhere, with a fixed
// dev key. Wired only when APP_ENV=development.
type DevPrivateStore struct{ base string }

const devSigningKey = "carelog-dev-signing-key"

// NewDevPrivateStore returns the development private store.
func NewDevPrivateStore() *DevPrivateStore {
	return &DevPrivateStore{base: "https://images.dev.carelog.test"}
}

// UploadPrivate implements PrivateStore.
func (s *DevPrivateStore) UploadPrivate(_ context.Context, folder string, _ []byte, ext string) (StoredFile, error) {
	id := uuid.NewString()
	return StoredFile{Path: strings.TrimSuffix(folder, "/") + "/" + id + "." + ext, FileID: "dev-" + id}, nil
}

// SignedURL implements PrivateStore.
func (s *DevPrivateStore) SignedURL(path string, expiresAt time.Time) string {
	return signURL(s.base, devSigningKey, path, expiresAt)
}

// DeleteFile implements PrivateStore.
func (s *DevPrivateStore) DeleteFile(context.Context, string) error { return nil }

// DeleteFolder implements PrivateStore.
func (s *DevPrivateStore) DeleteFolder(context.Context, string) error { return nil }
