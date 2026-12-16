package http

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// TestLogout_ClearingCookiesMatchLoginCookies compares cookie attributes rather
// than using net/http/cookiejar: browsers keep host-only and domain cookies
// apart, but Go's jar does not, so it would hide a missing Domain.
func TestLogout_ClearingCookiesMatchLoginCookies(t *testing.T) {
	const origin = "https://carelog.app"

	tests := []struct {
		name         string
		cookieDomain string
	}{
		{name: "host-only cookies", cookieDomain: ""},
		{name: "parent domain cookies", cookieDomain: ".carelog.app"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := &AuthHandlers{CookieDomain: tt.cookieDomain}

			login := httptest.NewRecorder()
			loginReq := httptest.NewRequest(http.MethodPost, origin+"/api/v1/auth/login", nil)
			setAuthCookies(login, loginReq, "access", "refresh", h.CookieDomain, time.Minute, time.Hour)

			logout := httptest.NewRecorder()
			logoutReq := httptest.NewRequest(http.MethodPost, origin+"/api/v1/auth/logout", nil)
			require.NoError(t, h.handleLogout(logout, logoutReq))

			set, cleared := login.Result().Cookies(), logout.Result().Cookies()
			require.Len(t, set, 2)
			require.Len(t, cleared, len(set))
			for i := range set {
				require.Equal(t, set[i].Name, cleared[i].Name)
				require.Equal(t, set[i].Domain, cleared[i].Domain)
				require.Equal(t, set[i].Path, cleared[i].Path)
				require.Equal(t, set[i].Secure, cleared[i].Secure)
				require.Empty(t, cleared[i].Value)
				require.Negative(t, cleared[i].MaxAge)
			}
		})
	}
}
