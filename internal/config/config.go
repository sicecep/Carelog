// Package config parses and validates the application's environment at boot.
//
// It uses no external config library — just os.Getenv and standard parsing — so
// the dependency surface stays minimal. All fields are required unless marked
// with a default; validation returns an error that fails fast in main().
package config

import (
	"errors"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/sicecep/carelog/internal/healthcrypto"
)

// Config is the fully-validated application configuration.
type Config struct {
	// HTTP
	HTTPPort string

	// Database
	DatabaseURL string

	// Redis
	RedisURL string

	// App
	AppEnv string // "development" | "staging" | "production"

	// AuthDevExposeLink (AUTH_DEV_EXPOSE_LINK) makes POST /auth/magic-link
	// return the raw verification link in the response and skip the email
	// send, so browser automation can sign in without Resend or DB access.
	// E2E-only: validate() refuses to boot with it in production.
	AuthDevExposeLink bool

	// AuthMagicLinkEnabled (AUTH_MAGIC_LINK_ENABLED) keeps the email
	// magic-link sign-in available. Off by default since the login revamp:
	// owners sign in with email or phone + password, and there is no email
	// budget for one email per login. The dev/E2E fast path
	// (AUTH_DEV_EXPOSE_LINK) keeps magic links working without this flag,
	// because it sends no email at all.
	AuthMagicLinkEnabled bool

	// JWT (Ed25519 seed, base64-encoded, 32 bytes)
	JWTEd25519Seed string

	// Health details encryption keys, "id:base64[,id:base64]"; the first is
	// active (RFC §21.4). Optional in development only.
	HealthDataKeys string

	// Access token TTL (default 15m)
	AccessTokenTTL time.Duration

	// Refresh token TTL (default 30d)
	RefreshTokenTTL time.Duration

	// Cookie domain. Empty (recommended) keeps cookies on the exact host;
	// ".carelog.app" would share them with every subdomain.
	CookieDomain string

	// Google OAuth
	GoogleOAuthClientID     string
	GoogleOAuthClientSecret string

	// ImageKit (hosted media service)
	ImageKitPublicKey   string
	ImageKitPrivateKey  string
	ImageKitURLEndpoint string

	// Resend (email)
	ResendAPIKey string
	ResendFrom   string

	// App base URL (for email links, absolute redirects)
	AppBaseURL string

	// Web base URL (frontend, for magic links in emails)
	WebBaseURL string

	// Default timezone for cron schedules (e.g. "Asia/Jakarta")
	DefaultTimezone string

	// Payment gateway (P1). Empty PaymentProvider means payments are disabled
	// for this deployment — pilots run fine without it (ErrUpgradeRequired
	// paths are just unreachable). Switching provider is a config change only:
	// no code path branches on which one is active outside internal/payment.
	PaymentProvider string // "doku" | "mayar" | "" (disabled)
	PaymentAPIKey   string
	PaymentSecret   string

	// SuperAdminEmails is the platform-admin allow-list, parsed from a
	// comma-separated SUPER_ADMIN_EMAILS. Reconciled against the database on
	// each login: emails present here are promoted and force-approved, and
	// super-admins absent from it are demoted. Config is the source of truth,
	// so revoking access is a deploy rather than a database edit.
	//
	// Stored lowercased because the email uniqueness index is on LOWER(email).
	SuperAdminEmails []string

	// Internal: parsed location for cron
	location *time.Location
}

// Load reads the environment, applies defaults, validates, and returns a Config.
// Returns a validation error if anything required is missing or malformed.
func Load() (*Config, error) {
	c := &Config{
		HTTPPort:             getenv("HTTP_PORT", "8080"),
		DatabaseURL:          os.Getenv("DATABASE_URL"),
		RedisURL:             getenv("REDIS_URL", "redis://localhost:6379"),
		AppEnv:               getenv("APP_ENV", "development"),
		AuthDevExposeLink:    parseBool(getenv("AUTH_DEV_EXPOSE_LINK", "false")),
		AuthMagicLinkEnabled: parseBool(getenv("AUTH_MAGIC_LINK_ENABLED", "false")),
		JWTEd25519Seed:       os.Getenv("JWT_ED25519_SEED"),
		HealthDataKeys:       strings.TrimSpace(os.Getenv("HEALTH_DATA_KEYS")),
		AccessTokenTTL:       parseDuration(getenv("ACCESS_TOKEN_TTL", "15m")),
		RefreshTokenTTL:      parseDuration(getenv("REFRESH_TOKEN_TTL", "720h")), // 30 days
		CookieDomain:         os.Getenv("COOKIE_DOMAIN"),
		GoogleOAuthClientID:  os.Getenv("GOOGLE_OAUTH_CLIENT_ID"),
		GoogleOAuthClientSecret: os.Getenv("GOOGLE_OAUTH_CLIENT_SECRET"),
		ImageKitPublicKey:    os.Getenv("IMAGEKIT_PUBLIC_KEY"),
		ImageKitPrivateKey:   os.Getenv("IMAGEKIT_PRIVATE_KEY"),
		ImageKitURLEndpoint:  os.Getenv("IMAGEKIT_URL_ENDPOINT"),
		ResendAPIKey:         os.Getenv("RESEND_API_KEY"),
		ResendFrom:           getenv("RESEND_FROM", "Carelog <noreply@carelog.app>"),
		AppBaseURL:           getenv("APP_BASE_URL", "http://localhost:8080"),
		WebBaseURL:           getenv("WEB_BASE_URL", "http://localhost:3000"),
		DefaultTimezone:      getenv("DEFAULT_TIMEZONE", "Asia/Jakarta"),
		PaymentProvider:      strings.ToLower(strings.TrimSpace(os.Getenv("PAYMENT_PROVIDER"))),
		PaymentAPIKey:        os.Getenv("PAYMENT_API_KEY"),
		PaymentSecret:        os.Getenv("PAYMENT_SECRET"),
		SuperAdminEmails:     parseEmailList(os.Getenv("SUPER_ADMIN_EMAILS")),
	}

	if err := c.validate(); err != nil {
		return nil, err
	}
	return c, nil
}

// Location returns the parsed time.Location for the default timezone.
// Caches the result after first call.
func (c *Config) Location() *time.Location {
	if c.location != nil {
		return c.location
	}
	loc, err := time.LoadLocation(c.DefaultTimezone)
	if err != nil {
		// Fallback to UTC so the app never panics on a bad TZ string.
		loc = time.UTC
	}
	c.location = loc
	return loc
}

func (c *Config) validate() error {
	var errs []string

	// Required: database
	if strings.TrimSpace(c.DatabaseURL) == "" {
		errs = append(errs, "DATABASE_URL is required")
	} else if u, err := url.Parse(c.DatabaseURL); err != nil || u.Scheme == "" || u.Host == "" {
		errs = append(errs, "DATABASE_URL must be an absolute URL with scheme and host")
	}

	// Required: JWT Ed25519 seed (non-empty in non-dev)
	if strings.TrimSpace(c.JWTEd25519Seed) == "" && c.AppEnv != "development" {
		errs = append(errs, "JWT_ED25519_SEED is required in non-development environments")
	}

	// Health details are encrypted at rest; never start without keys outside
	// development. ParseKeys errors never include key material.
	if c.HealthDataKeys == "" {
		if c.AppEnv != "development" {
			errs = append(errs, "HEALTH_DATA_KEYS is required in non-development environments")
		}
	} else if _, err := healthcrypto.ParseKeys(c.HealthDataKeys); err != nil {
		errs = append(errs, "HEALTH_DATA_KEYS is invalid: "+err.Error())
	}

	// AUTH_DEV_EXPOSE_LINK hands out raw sign-in links — an account-takeover
	// primitive anywhere but a throwaway dev box. Refuse to boot with it
	// outside development rather than trusting deploy hygiene.
	if c.AuthDevExposeLink && c.AppEnv != "development" {
		errs = append(errs, "AUTH_DEV_EXPOSE_LINK must not be set outside development")
	}

	// Optional but validated if set
	if c.GoogleOAuthClientID != "" || c.GoogleOAuthClientSecret != "" {
		if c.GoogleOAuthClientID == "" {
			errs = append(errs, "GOOGLE_OAUTH_CLIENT_ID is required when GOOGLE_OAUTH_CLIENT_SECRET is set")
		}
		if c.GoogleOAuthClientSecret == "" {
			errs = append(errs, "GOOGLE_OAUTH_CLIENT_SECRET is required when GOOGLE_OAUTH_CLIENT_ID is set")
		}
	}

	// Optional ImageKit — validated as a group if any is present
	ikSet := c.ImageKitPublicKey != "" || c.ImageKitPrivateKey != "" || c.ImageKitURLEndpoint != ""
	if ikSet {
		if c.ImageKitPublicKey == "" {
			errs = append(errs, "IMAGEKIT_PUBLIC_KEY is required when any ImageKit var is set")
		}
		if c.ImageKitPrivateKey == "" {
			errs = append(errs, "IMAGEKIT_PRIVATE_KEY is required when any ImageKit var is set")
		}
		if c.ImageKitURLEndpoint == "" {
			errs = append(errs, "IMAGEKIT_URL_ENDPOINT is required when any ImageKit var is set")
		}
		if u, err := url.Parse(c.ImageKitURLEndpoint); err != nil || u.Scheme == "" || u.Host == "" {
			errs = append(errs, "IMAGEKIT_URL_ENDPOINT must be an absolute URL with scheme and host")
		}
	}

	// Optional Resend: a missing key is never fatal — emails simply won't send.
	// (Left unvalidated on purpose so dev environments don't need a real key.)

	// AppBaseURL must be absolute if set
	if u, err := url.Parse(c.AppBaseURL); err != nil || u.Scheme == "" || u.Host == "" {
		errs = append(errs, "APP_BASE_URL must be an absolute URL with scheme and host")
	}

	// WebBaseURL must be absolute if set
	if u, err := url.Parse(c.WebBaseURL); err != nil || u.Scheme == "" || u.Host == "" {
		errs = append(errs, "WEB_BASE_URL must be an absolute URL with scheme and host")
	}

	// DefaultTimezone must be a valid IANA name
	if _, err := time.LoadLocation(c.DefaultTimezone); err != nil {
		errs = append(errs, "DEFAULT_TIMEZONE is not a valid IANA timezone: "+err.Error())
	}

	// HTTP_PORT numeric
	if _, err := strconv.Atoi(c.HTTPPort); err != nil {
		errs = append(errs, "HTTP_PORT must be a valid port number")
	}

	if len(errs) > 0 {
		errVals := make([]error, len(errs))
		for i, s := range errs {
			errVals[i] = errors.New(s)
		}
		return errors.Join(errVals...)
	}
	return nil
}

// getenv returns os.Getenv(key) if non-empty, otherwise fallback.
func getenv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// parseBool accepts the usual truthy spellings env files tend to use.
func parseBool(s string) bool {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

// parseEmailList splits a comma-separated env value into a normalised email
// slice. Entries are trimmed, lowercased (the email index is on LOWER(email)),
// and blanks dropped so a trailing comma or a value of "," yields an empty
// list rather than a phantom entry that could never match a real account.
//
// Returns nil for empty input: no allow-list means no super-admins, which is
// the correct default for a deployment that has not opted in.
func parseEmailList(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		e := strings.ToLower(strings.TrimSpace(p))
		if e != "" {
			out = append(out, e)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// IsSuperAdminEmail reports whether the email is on the platform-admin
// allow-list. Comparison is case-insensitive: the caller may pass an address
// exactly as the user typed it.
func (c *Config) IsSuperAdminEmail(email string) bool {
	target := strings.ToLower(strings.TrimSpace(email))
	if target == "" {
		return false
	}
	for _, e := range c.SuperAdminEmails {
		if e == target {
			return true
		}
	}
	return false
}

// parseDuration parses a duration string with a fallback.
func parseDuration(s string) time.Duration {
	d, err := time.ParseDuration(s)
	if err != nil {
		return 0
	}
	return d
}

// MagicLinkAvailable reports whether the email magic-link endpoints serve
// requests: explicitly enabled, or the dev-only E2E fast path is on.
func (c *Config) MagicLinkAvailable() bool {
	return c.AuthMagicLinkEnabled || c.AuthDevExposeLink
}
