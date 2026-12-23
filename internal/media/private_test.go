package media

import (
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

const testKey = "private_test_key"

func expectedSig(s string) string {
	m := hmac.New(sha1.New, []byte(testKey))
	m.Write([]byte(s))
	return hex.EncodeToString(m.Sum(nil))
}

func TestSignedURL(t *testing.T) {
	expires := time.Unix(1700000900, 0)
	want := "https://ik.imagekit.io/demo/workspaces/a/health/b/x.jpg?ik-t=1700000900&ik-s=" +
		expectedSig("workspaces/a/health/b/x.jpg1700000900")
	for _, endpoint := range []string{"https://ik.imagekit.io/demo", "https://ik.imagekit.io/demo/"} {
		u := &ImageKitUploader{PrivateKey: testKey, Endpoint: endpoint}
		require.Equal(t, want, u.SignedURL("/workspaces/a/health/b/x.jpg", expires), endpoint)
	}
}

func TestHealthFolder(t *testing.T) {
	ws := uuid.MustParse("11111111-1111-1111-1111-111111111111")
	rid := uuid.MustParse("22222222-2222-2222-2222-222222222222")
	require.Equal(t, "/workspaces/"+ws.String()+"/health/"+rid.String()+"/", HealthFolder(ws, rid))
	require.Equal(t, "/workspaces/"+ws.String()+"/health/", WorkspaceHealthFolder(ws))
}

// imageKitStub answers like ImageKit and records the last request.
type imageKitStub struct {
	status int
	body   string
	last   *http.Request
	form   map[string]string
	json   map[string]string
}

func (s *imageKitStub) server(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.last = r
		s.form = map[string]string{}
		s.json = map[string]string{}
		if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/") {
			require.NoError(t, r.ParseMultipartForm(1<<20))
			for k, v := range r.MultipartForm.Value {
				s.form[k] = v[0]
			}
		} else if r.Body != nil {
			b, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(b, &s.json)
		}
		w.WriteHeader(s.status)
		_, _ = w.Write([]byte(s.body))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestUploadPrivate(t *testing.T) {
	stub := &imageKitStub{status: 200, body: `{"fileId":"f1","filePath":"/workspaces/a/health/b/x_1.jpg","url":"https://ik.imagekit.io/demo/workspaces/a/health/b/x_1.jpg"}`}
	srv := stub.server(t)
	u := &ImageKitUploader{PrivateKey: testKey, Endpoint: "https://ik.imagekit.io/demo", UploadURL: srv.URL}

	got, err := u.UploadPrivate(context.Background(), "/workspaces/a/health/b/", []byte("jpeg"), "jpg")
	require.NoError(t, err)
	require.Equal(t, StoredFile{Path: "/workspaces/a/health/b/x_1.jpg", FileID: "f1"}, got)
	require.Equal(t, "true", stub.form["isPrivateFile"])
	require.Equal(t, "/workspaces/a/health/b/", stub.form["folder"])
	require.Equal(t, "true", stub.form["useUniqueFileName"])
	user, _, ok := stub.last.BasicAuth()
	require.True(t, ok)
	require.Equal(t, testKey, user)

	stub.status, stub.body = 500, strings.Repeat("x", 500)
	_, err = u.UploadPrivate(context.Background(), "/f/", []byte("jpeg"), "jpg")
	require.Error(t, err)
	require.NotContains(t, err.Error(), testKey)
	require.LessOrEqual(t, strings.Count(err.Error(), "x"), 200)
}

func TestDeleteFile(t *testing.T) {
	stub := &imageKitStub{status: 204}
	srv := stub.server(t)
	u := &ImageKitUploader{PrivateKey: testKey, Endpoint: "https://ik.imagekit.io/demo", APIURL: srv.URL}

	require.NoError(t, u.DeleteFile(context.Background(), "f1"))
	require.Equal(t, http.MethodDelete, stub.last.Method)
	require.Equal(t, "/v1/files/f1", stub.last.URL.Path)
	stub.status = 404
	require.NoError(t, u.DeleteFile(context.Background(), "gone"))
	stub.status = 500
	require.Error(t, u.DeleteFile(context.Background(), "f1"))
}

func TestDeleteFolder(t *testing.T) {
	stub := &imageKitStub{status: 204}
	srv := stub.server(t)
	u := &ImageKitUploader{PrivateKey: testKey, Endpoint: "https://ik.imagekit.io/demo", APIURL: srv.URL}

	require.NoError(t, u.DeleteFolder(context.Background(), "/workspaces/a/health/"))
	require.Equal(t, http.MethodDelete, stub.last.Method)
	require.Equal(t, "/v1/folder/", stub.last.URL.Path)
	require.Equal(t, "/workspaces/a/health/", stub.json["folderPath"])
	stub.status = 404
	require.NoError(t, u.DeleteFolder(context.Background(), "/gone/"))
	stub.status = 500
	require.Error(t, u.DeleteFolder(context.Background(), "/workspaces/a/health/"))
}

func TestDevPrivateStore(t *testing.T) {
	s := NewDevPrivateStore()
	got, err := s.UploadPrivate(context.Background(), "/workspaces/a/health/b/", []byte("x"), "jpg")
	require.NoError(t, err)
	require.True(t, strings.HasPrefix(got.Path, "/workspaces/a/health/b/"))
	require.NotEmpty(t, got.FileID)
	url := s.SignedURL(got.Path, time.Unix(1700000900, 0))
	require.True(t, strings.HasPrefix(url, "https://images.dev.carelog.test"+got.Path+"?ik-t=1700000900&ik-s="))
	require.NoError(t, s.DeleteFile(context.Background(), got.FileID))
	require.NoError(t, s.DeleteFolder(context.Background(), "/workspaces/a/health/"))
}
