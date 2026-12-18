package config_test

import (
	"net/url"
	"os"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/config"
)

// TestLoad_valid parses a minimally complete environment and checks defaults.
func TestLoad_valid(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://user:***@localhost:5432/carelog?sslmode=disable")
	t.Setenv("JWT_ED25519_SEED", "dev-only-not-for-prod")

	c, err := config.Load()
	require.NoError(t, err)
	require.Equal(t, "8080", c.HTTPPort)
	require.Equal(t, "redis://localhost:6379", c.RedisURL)
	require.Equal(t, "development", c.AppEnv)
	// AppBaseURL is derived from the runtime environment in dev (typically a
	// TAILSCALE_IP:port when the phone is testing against a laptop, or
	// localhost:port when running in a container). The exact value depends on
	// the test host, so we assert only that it parses as a valid absolute URL
	// on the expected port.
	require.NotEmpty(t, c.AppBaseURL)
	u, err := url.Parse(c.AppBaseURL)
	require.NoError(t, err)
	require.Equal(t, "http", u.Scheme)
	require.NotEmpty(t, u.Host)
	require.Contains(t, u.Host, ":8080")
	require.Equal(t, "Asia/Jakarta", c.DefaultTimezone)
	require.Equal(t, "postgres://user:***@localhost:5432/carelog?sslmode=disable", c.DatabaseURL)
	require.Equal(t, "dev-only-not-for-prod", c.JWTEd25519Seed)
	require.NotNil(t, c.Location())
	require.Equal(t, "Asia/Jakarta", c.Location().String())
}

// TestLoad_missingDatabaseURL fails fast when DATABASE_URL is absent.
func TestLoad_missingDatabaseURL(t *testing.T) {
	// Unset DATABASE_URL explicitly
	_ = os.Unsetenv("DATABASE_URL")
	t.Setenv("JWT_ED25519_SEED", "dev")

	_, err := config.Load()
	require.Error(t, err)
	require.Contains(t, err.Error(), "DATABASE_URL is required")
}

// TestLoad_invalidDatabaseURL rejects malformed connection strings.
func TestLoad_invalidDatabaseURL(t *testing.T) {
	t.Setenv("DATABASE_URL", "not-a-url")
	t.Setenv("JWT_ED25519_SEED", "dev")

	_, err := config.Load()
	require.Error(t, err)
	require.Contains(t, err.Error(), "DATABASE_URL must be an absolute URL")
}

// TestLoad_invalidTimezone rejects unknown IANA names.
func TestLoad_invalidTimezone(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://user:***@localhost/db")
	t.Setenv("JWT_ED25519_SEED", "dev")
	t.Setenv("DEFAULT_TIMEZONE", "Not/A/Timezone")

	_, err := config.Load()
	require.Error(t, err)
	require.Contains(t, err.Error(), "DEFAULT_TIMEZONE is not a valid IANA timezone")
}

// TestLoad_jwtRequiredInProd enforces JWT_ED25519_SEED outside development.
func TestLoad_jwtRequiredInProd(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://user:***@localhost/db")
	t.Setenv("APP_ENV", "production")
	_ = os.Unsetenv("JWT_ED25519_SEED")

	_, err := config.Load()
	require.Error(t, err)
	require.Contains(t, err.Error(), "JWT_ED25519_SEED is required")
}

// TestLoad_devExposeLinkForbiddenOutsideDev guards the E2E fast path: the
// raw-link response is an account-takeover primitive in any real deployment.
func TestLoad_devExposeLinkForbiddenOutsideDev(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://user:***@localhost/db")
	t.Setenv("APP_ENV", "production")
	t.Setenv("JWT_ED25519_SEED", "seed")
	t.Setenv("AUTH_DEV_EXPOSE_LINK", "true")

	_, err := config.Load()
	require.Error(t, err)
	require.Contains(t, err.Error(), "AUTH_DEV_EXPOSE_LINK must not be set outside development")
}

func TestLoad_devExposeLinkAllowedInDev(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://user:***@localhost/db")
	t.Setenv("APP_ENV", "development")
	t.Setenv("AUTH_DEV_EXPOSE_LINK", "1")

	c, err := config.Load()
	require.NoError(t, err)
	require.True(t, c.AuthDevExposeLink)
}

// TestLoad_googleOAuthPaired requires both ID and secret together.
func TestLoad_googleOAuthPaired(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://user:pass@localhost/db")
	t.Setenv("JWT_SIGNING_KEY", "dev")
	t.Setenv("GOOGLE_OAUTH_CLIENT_ID", "only-id")

	_, err := config.Load()
	require.Error(t, err)
	require.Contains(t, err.Error(), "GOOGLE_OAUTH_CLIENT_SECRET is required")

	t.Setenv("GOOGLE_OAUTH_CLIENT_SECRET", "only-secret")
	t.Setenv("GOOGLE_OAUTH_CLIENT_ID", "")
	_, err = config.Load()
	require.Error(t, err)
	require.Contains(t, err.Error(), "GOOGLE_OAUTH_CLIENT_ID is required")
}

// TestLoad_imageKitValidatedAsGroup validates ImageKit trio if any is present.
func TestLoad_imageKitValidatedAsGroup(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://user:pass@localhost/db")
	t.Setenv("JWT_SIGNING_KEY", "dev")
	t.Setenv("IMAGEKIT_PUBLIC_KEY", "only-public")

	_, err := config.Load()
	require.Error(t, err)
	require.Contains(t, err.Error(), "IMAGEKIT_PRIVATE_KEY is required")
	require.Contains(t, err.Error(), "IMAGEKIT_URL_ENDPOINT is required")

	// With all three present it passes
	t.Setenv("IMAGEKIT_PRIVATE_KEY", "priv")
	t.Setenv("IMAGEKIT_URL_ENDPOINT", "https://ik.imagekit.io/prefix/")
	c, err := config.Load()
	require.NoError(t, err)
	require.Equal(t, "https://ik.imagekit.io/prefix/", c.ImageKitURLEndpoint)
}

// TestLoad_invalidImageKitEndpoint rejects bad URL.
func TestLoad_invalidImageKitEndpoint(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://user:pass@localhost/db")
	t.Setenv("JWT_SIGNING_KEY", "dev")
	t.Setenv("IMAGEKIT_PUBLIC_KEY", "pub")
	t.Setenv("IMAGEKIT_PRIVATE_KEY", "priv")
	t.Setenv("IMAGEKIT_URL_ENDPOINT", "not-a-url")

	_, err := config.Load()
	require.Error(t, err)
	require.Contains(t, err.Error(), "IMAGEKIT_URL_ENDPOINT must be an absolute URL")
}

// TestLoad_invalidAppBaseURL rejects bad URL.
func TestLoad_invalidAppBaseURL(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://user:pass@localhost/db")
	t.Setenv("JWT_SIGNING_KEY", "dev")
	t.Setenv("APP_BASE_URL", "not-a-url")

	_, err := config.Load()
	require.Error(t, err)
	require.Contains(t, err.Error(), "APP_BASE_URL must be an absolute URL")
}

// TestLoad_invalidPort rejects non-numeric HTTP_PORT.
func TestLoad_invalidPort(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://user:pass@localhost/db")
	t.Setenv("JWT_SIGNING_KEY", "dev")
	t.Setenv("HTTP_PORT", "not-a-port")

	_, err := config.Load()
	require.Error(t, err)
	require.Contains(t, err.Error(), "HTTP_PORT must be a valid port number")
}

// HEALTH_DATA_KEYS encrypts health details (RFC §21.4). Without it, health
// endpoints answer 503 in development; anywhere else the API must not start.
func TestLoad_healthDataKeys(t *testing.T) {
	const key = "k1:MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="
	cases := []struct {
		name, env, keys string
		wantErr         bool
	}{
		{"missing in development", "development", "", false},
		{"missing in staging", "staging", "", true},
		{"missing in production", "production", "", true},
		{"valid in production", "production", key, false},
		{"malformed in development", "development", "k1:short", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("DATABASE_URL", "postgres://u:p@localhost:5432/carelog")
			t.Setenv("JWT_ED25519_SEED", "seed")
			t.Setenv("APP_ENV", tc.env)
			t.Setenv("HEALTH_DATA_KEYS", tc.keys)
			c, err := config.Load()
			if tc.wantErr {
				require.Error(t, err)
				require.Contains(t, err.Error(), "HEALTH_DATA_KEYS")
				require.NotContains(t, err.Error(), "short")
				return
			}
			require.NoError(t, err)
			require.Equal(t, tc.keys, c.HealthDataKeys)
		})
	}
}
