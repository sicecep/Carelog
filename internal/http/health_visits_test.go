package http

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

const visitBody = `{"visited_on":"2026-11-23","reason":"Kontrol pascastroke"}`

// jpegBytes is the smallest prefix http.DetectContentType reads as JPEG.
var jpegBytes = []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00}

// photoForm builds a multipart body with one "photo" field.
func photoForm(t *testing.T, data []byte) (*bytes.Buffer, string) {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, err := mw.CreateFormFile("photo", "photo.jpg")
	require.NoError(t, err)
	_, err = fw.Write(data)
	require.NoError(t, err)
	require.NoError(t, mw.Close())
	return &buf, mw.FormDataContentType()
}

func servePhoto(t *testing.T, role, path string, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	body, ct := photoForm(t, data)
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/recipients/"+uuid.NewString()+path, body)
	req.Header.Set("Content-Type", ct)
	healthRouter(role).ServeHTTP(w, req)
	return w
}

// HRC-004: visits are owner-only; vaccine photos are written by the owner.
// Every refusal happens before the database is touched.
func TestHealthVisitRoutes_RoleGuards(t *testing.T) {
	visitPath := "/health/visits/" + uuid.NewString()
	for _, role := range []string{"caregiver", "viewer"} {
		tests := []struct{ method, path, body string }{
			{http.MethodGet, "/health/visits", ""},
			{http.MethodPost, "/health/visits", visitBody},
			{http.MethodPatch, visitPath, visitBody},
			{http.MethodDelete, visitPath, ""},
			{http.MethodDelete, "/health/files/" + uuid.NewString(), ""},
		}
		for _, tc := range tests {
			t.Run(role+" "+tc.method+" "+tc.path, func(t *testing.T) {
				w := serveHealth(t, role, tc.method, tc.path, tc.body)
				require.Equal(t, http.StatusForbidden, w.Code, w.Body.String())
				require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
			})
		}
		for _, path := range []string{visitPath + "/files", "/health/vaccinations/" + uuid.NewString() + "/files"} {
			t.Run(role+" POST "+path, func(t *testing.T) {
				w := servePhoto(t, role, path, jpegBytes)
				require.Equal(t, http.StatusForbidden, w.Code, w.Body.String())
				require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
			})
		}
	}
}

func TestHealthVisitRoutes_PhotoValidation(t *testing.T) {
	path := "/health/visits/" + uuid.NewString() + "/files"
	big := append(append([]byte{}, jpegBytes...), make([]byte, 6<<20)...)
	gif := []byte("GIF89a\x01\x00\x01\x00\x00\x00\x00")
	for name, data := range map[string][]byte{"6MB": big, "GIF": gif, "empty": {}} {
		t.Run(name, func(t *testing.T) {
			w := servePhoto(t, "owner", path, data)
			require.Equal(t, http.StatusBadRequest, w.Code, w.Body.String())
			require.Contains(t, w.Body.String(), `"message":"photo: `)
			require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		})
	}
}

// Without a private store the upload fails closed before the database.
func TestHealthVisitRoutes_NoStore(t *testing.T) {
	for _, path := range []string{"/health/visits/" + uuid.NewString() + "/files", "/health/vaccinations/" + uuid.NewString() + "/files"} {
		w := servePhoto(t, "owner", path, jpegBytes)
		require.Equal(t, http.StatusServiceUnavailable, w.Code, w.Body.String())
		require.Contains(t, w.Body.String(), "health_storage_unavailable")
	}
}

func TestHealthVisitRoutes_BadIDs(t *testing.T) {
	require.Equal(t, http.StatusBadRequest, serveHealth(t, "owner", http.MethodPatch, "/health/visits/nope", visitBody).Code)
	require.Equal(t, http.StatusBadRequest, serveHealth(t, "owner", http.MethodDelete, "/health/files/nope", "").Code)
}
