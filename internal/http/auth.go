// Package http provides the HTTP layer: routing, middleware, and response helpers.
package http

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/sicecep/carelog/internal/auth"
	"github.com/sicecep/carelog/internal/config"
	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/mail"
	"github.com/sicecep/carelog/internal/http/middleware"
	"github.com/sicecep/carelog/internal/response"
	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// AuthHandlers holds the dependencies for auth endpoints.
type AuthHandlers struct {
	Queries      *store.Queries
	Pool         *pgxpool.Pool
	MagicLinkSvc *auth.MagicLinkService
	RefreshSvc   *auth.RefreshTokenService
	Signer       *auth.Signer
	PINSvc       *service.PINAuthDeps // AUTH-005: device binding + argon2id PIN auth
	PasswordSvc  *service.PasswordAuthDeps // owner email/phone + password (login revamp)
	Mailer       mail.Mailer
	WebBaseURL   string
	APIBaseURL   string
	CookieDomain string
	// Config carries the super-admin allow-list consulted on every verify,
	// plus AUTH_DEV_EXPOSE_LINK for the E2E fast path. Never nil in
	// production; guarded at the call site so tests may omit it.
	Config *config.Config
}

// RegisterAuthRoutes registers auth endpoints on the given router.
//
// limiter may be nil (deployments without Redis): the rate-limit middleware
// then passes every request through, matching its fail-open policy.
func RegisterAuthRoutes(r chi.Router, h *AuthHandlers, limiter middleware.Limiter, logger *slog.Logger) {
	r.Route("/auth", func(r chi.Router) {
		// Public endpoints (no auth required).
		//
		// Magic-link is the expensive one: each call sends a real email, so
		// an unlimited endpoint is both an account-enumeration probe and a
		// way to bill us for someone else's spam. Keyed by IP because there
		// is no authenticated identity yet.
		//
		// The limit guards the EMAIL SEND, not the endpoint: when
		// AUTH_DEV_EXPOSE_LINK is on, no mail goes out and the whole E2E
		// suite signs in dozens of users from one IP. Limiting that path
		// would only throttle our own test runs, so it opts out via an
		// empty key. The flag already cannot be set outside development.
		magicLinkLimit := middleware.RateLimit{
			Name:   "auth_magic_link",
			Max:    5,
			Window: 15 * time.Minute,
			KeyFunc: func(r *http.Request) string {
				if h.Config != nil && h.Config.AuthDevExposeLink {
					return ""
				}
				return middleware.KeyByIP(r)
			},
		}
		r.With(middleware.RateLimitMiddleware(limiter, logger, magicLinkLimit)).
			Post("/magic-link", HandlerFunc(h.handleMagicLink).Wrap())

		r.Get("/verify", HandlerFunc(h.handleVerify).Wrap())

		// Owner email/phone + password (login revamp D1). Register creates
		// accounts, so it is limited per IP like the invite claim. Login is
		// a guessing surface: the per-IP limit sits ABOVE the per-account
		// lockout (service.PasswordMaxAttempts = 5) so the account lockout
		// stays reachable — the same reasoning as pinLoginIPMax.
		r.With(middleware.RateLimitMiddleware(limiter, logger, middleware.RateLimit{
			Name:    "auth_register",
			Max:     5,
			Window:  time.Hour,
			KeyFunc: middleware.KeyByIP,
		})).Post("/register", HandlerFunc(h.handleRegister).Wrap())
		r.With(middleware.RateLimitMiddleware(limiter, logger, middleware.RateLimit{
			Name:    "auth_password_login",
			Max:     passwordLoginIPMax,
			Window:  15 * time.Minute,
			KeyFunc: middleware.KeyByIP,
		})).Post("/password/login", HandlerFunc(h.handlePasswordLogin).Wrap())
		// Change is on a live session; the old-password check inside it also
		// counts toward the account lockout.
		r.With(middleware.AuthMiddleware(h.Signer.Verifier())).
			Post("/password/change", HandlerFunc(h.handlePasswordChange).Wrap())

		// Refresh is a token-guessing surface; generous enough for real
		// clients (which refresh on a 15m access TTL) and tight enough to
		// make brute force pointless.
		r.With(middleware.RateLimitMiddleware(limiter, logger, middleware.RateLimit{
			Name:    "auth_refresh",
			Max:     60,
			Window:  time.Hour,
			KeyFunc: middleware.KeyByIP,
		})).Post("/refresh", HandlerFunc(h.handleRefresh).Wrap())

		// POST /auth/pin/login — phone or username + PIN from any device
		// (AUTH-005, login revamp D3/D4).
		//
		// pinLoginIPMax MUST stay above the per-account lockout threshold
		// (service.PINMaxAttempts). The two controls have different jobs:
		// the account lockout bounds guessing against ONE account, the IP
		// limit blunts scripted guessing across MANY accounts. When they
		// were both 5 the IP limit always fired first and the account
		// lockout was unreachable — caught by e2e-caregiver-pin, which saw
		// 429 rate_limited where it expected pin_locked. Guarded by
		// TestPINLoginLimits_IPBudgetExceedsAccountLockout.
		//
		// The daily cap (spec §6) is the second line: with the PIN valid on
		// any device, slow guessing that stays under the 15-minute window
		// must still run out.
		r.With(
			middleware.RateLimitMiddleware(limiter, logger, middleware.RateLimit{
				Name:    "auth_pin_login",
				Max:     pinLoginIPMax,
				Window:  15 * time.Minute,
				KeyFunc: middleware.KeyByIP,
			}),
			middleware.RateLimitMiddleware(limiter, logger, middleware.RateLimit{
				Name:    "auth_pin_login_daily",
				Max:     pinLoginIPDailyMax,
				Window:  24 * time.Hour,
				KeyFunc: middleware.KeyByIP,
			}),
		).Post("/pin/login", HandlerFunc(h.handlePINLogin).Wrap())

		// POST /auth/pin/enrol — during invite claim or approved reset;
		// auth via one-time token, not a session (the user has none yet).
		r.Post("/pin/enrol", HandlerFunc(h.handlePINEnrol).Wrap())

		// POST /auth/pin/forgot — records a reset request for the owner.
		// Same envelope for existing and unknown phones.
		r.With(middleware.RateLimitMiddleware(limiter, logger, middleware.RateLimit{
			Name:    "auth_pin_forgot",
			Max:     3,
			Window:  time.Hour,
			KeyFunc: middleware.KeyByIP,
		})).Post("/pin/forgot", HandlerFunc(h.handlePINForgot).Wrap())

		// POST /auth/pin/reset/complete — redeem an approved reset token.
		r.Post("/pin/reset/complete", HandlerFunc(h.handlePINResetComplete).Wrap())

		// POST /auth/pin/set — change PIN on a live session.
		r.With(middleware.AuthMiddleware(h.Signer.Verifier())).Post("/pin/set", HandlerFunc(h.handleSetPIN).Wrap())

		// PIN reset approvals live under the owner's workspace routes, not
		// here: approving is a workspace-scoped decision.

		r.Post("/logout", HandlerFunc(h.handleLogout).Wrap())

		// Protected endpoints (require auth)
		r.With(middleware.AuthMiddleware(h.Signer.Verifier())).Group(func(r chi.Router) {
			r.Get("/me", HandlerFunc(h.handleMe).Wrap())
		})
	})
}

// MagicLinkRequest is the JSON request body for POST /auth/magic-link.
type MagicLinkRequest struct {
	Email  string `json:"email"`
	Locale string `json:"locale,omitempty"` // "id" or "en", defaults to "id"
}

// MagicLinkResponse is the JSON response for POST /auth/magic-link.
type MagicLinkResponse struct {
	Message string `json:"message"`
	// DevVerifyURL carries the raw verification link when
	// AUTH_DEV_EXPOSE_LINK is on (dev only, guarded by config validation).
	// Empty — omitted — in every real deployment.
	DevVerifyURL string `json:"dev_verify_url,omitempty"`
}

// handleMagicLink handles POST /auth/magic-link.
// RFC §8.1, §8.2: Creates or finds user, generates magic link, sends email.
func (h *AuthHandlers) handleMagicLink(w http.ResponseWriter, r *http.Request) error {
	if !h.magicLinkAvailable() {
		return service.ErrNotFoundTyped{Resource: "sign-in method"}
	}

	var req MagicLinkRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "body", Message: "invalid JSON"}}}
	}

	if req.Email == "" {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "email", Message: "email is required"}}}
	}

	locale := req.Locale
	if locale == "" {
		locale = "id"
	}
	if locale != "id" && locale != "en" {
		locale = "id"
	}

	// Upsert user by email (magic-link sign-up and sign-in are the same request)
	user, err := h.Queries.UpsertUserByEmail(r.Context(), store.UpsertUserByEmailParams{
		Email:  req.Email,
		Locale: locale,
	})
	if err != nil {
		return err
	}

	// Generate magic link
	rawToken, _, err := h.MagicLinkSvc.GenerateMagicLink(r.Context(), user.ID)
	if err != nil {
		return err
	}

	// Build verification link
	// The link must hit the API, not the web app: /auth/verify sets the session
	// cookies and then redirects the browser into the app. Pointing it at the
	// web origin would 404 — there is no client-side verify page.
	verifyLink := h.APIBaseURL + "/api/v1/auth/verify?token=" + rawToken

	// E2E fast path (AUTH_DEV_EXPOSE_LINK, dev only): return the link in the
	// response and skip the email entirely — browser automation signs in
	// without burning Resend quota or minting tokens via psql.
	if h.Config != nil && h.Config.AuthDevExposeLink {
		slog.Info("magic link dev-expose: returning link, skipping email")
		response.Created(w, ptr(MagicLinkResponse{
			Message:     "If the email exists, a magic link has been sent",
			DevVerifyURL: verifyLink,
		}))
		return nil
	}

	// Send the email out of band so a slow provider doesn't stall the response.
	// The error must be logged: swallowing it made a Resend rejection (e.g. an
	// unverified sender domain) look identical to a successful send, since the
	// endpoint always returns the same body to avoid user enumeration.
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := h.Mailer.SendMagicLink(ctx, req.Email, verifyLink, locale); err != nil {
			slog.Error("magic link send failed", "error", err)
		}
	}()

	// Always return success (don't reveal if email exists)
	response.Created(w, ptr(MagicLinkResponse{Message: "If the email exists, a magic link has been sent"}))
	return nil
}

// VerifyRequest is the query params for GET /auth/verify.
type VerifyRequest struct {
	Token string `query:"token"`
}

// VerifyResponse is the JSON response for GET /auth/verify.
type VerifyResponse struct {
	User struct {
		ID    string `json:"id"`
		Email string `json:"email"`
	} `json:"user"`
}

// handleVerify handles GET /auth/verify.
// RFC §8.3: Consumes magic link, issues access + refresh tokens as HttpOnly cookies.
func (h *AuthHandlers) handleVerify(w http.ResponseWriter, r *http.Request) error {
	if !h.magicLinkAvailable() {
		return service.ErrNotFoundTyped{Resource: "sign-in method"}
	}

	token := r.URL.Query().Get("token")
	if token == "" {
		return service.ErrValidation{Errors: []service.RecipientError{{Field: "token", Message: "token is required"}}}
	}

	// Consume magic link
	userID, err := h.MagicLinkSvc.ConsumeMagicLink(r.Context(), token)
	if err != nil {
		if err == auth.ErrTokenAlreadyUsed || err == auth.ErrInvalidToken {
			response.Err(w, "invalid_token", "magic link invalid or already used", http.StatusBadRequest)
			return nil
		}
		return err
	}

	// Fetch user first — everything downstream (allow-list reconciliation, the
	// approval gate, provisioning) needs to inspect the account before we
	// decide whether to issue a session.
	user, err := h.Queries.GetUser(r.Context(), userID)
	if err != nil {
		return err
	}

	user = h.reconcileSuperAdmin(r.Context(), user)

	// Approval gate. A user with no workspace memberships is either
	//   (a) an invited caregiver who just clicked their magic link but has not
	//       yet been added to a workspace (rare race — the invite claim adds
	//       them), or
	//   (b) a self-registering owner: this is the case the gate exists for.
	// We conservatively treat any zero-membership account as a self-registrant
	// and mark them pending on their very first verify — the SetUserPendingApproval
	// query is a no-op for anyone whose status is already anything but 'approved',
	// so a subsequent invite claim still works normally (invites go through a
	// different endpoint and were never blocked here).
	//
	// A super-admin is never gated, even on their first login — the promote
	// step above already force-approved them.
	memberships, err := h.Queries.CountWorkspaceMembershipsForUser(r.Context(), userID)
	if err != nil {
		return err
	}
	if memberships == 0 && !user.IsSuperAdmin {
		// Invitee-exemption: if there's an outstanding invitation for this
		// email, treat the click as an invitee flow — otherwise an invitee
		// who lands on their magic link first would be marked pending and
		// unable to reach the claim endpoint (claim requires a session,
		// pending users don't get one). The invitation itself IS the approval.
		// A phone-only user has no email to match an invitation against, so
		// the exemption simply cannot apply — fall through to the normal
		// approval gate rather than querying with an empty string (which
		// would match any invitation stored with a blank email hint).
		var hasInvite bool
		var invErr error
		if user.Email.Valid && user.Email.String != "" {
			hasInvite, invErr = h.Queries.HasPendingInvitationForEmail(r.Context(), user.Email.String)
		}
		if invErr != nil {
			// A lookup failure here must not silently open the gate: log and
			// fall through to marking pending. That's the safe direction.
			slog.Error("pending invitation lookup failed", "user_id", userID, "error", invErr)
			hasInvite = false
		}
		if !hasInvite {
			if pending, perr := h.Queries.SetUserPendingApproval(r.Context(), userID); perr == nil {
				user = pending
			} else if !errors.Is(perr, pgx.ErrNoRows) {
				return perr
			}
		}
	}

	// Refuse to issue a session for pending or rejected accounts. The user
	// still consumed their magic link (fine — they authenticated their email),
	// but we send them to a landing page explaining the gate rather than into
	// the app. NO cookies are set on this path.
	if user.ApprovalStatus == "pending" || user.ApprovalStatus == "rejected" {
		http.Redirect(w, r, h.WebBaseURL+"/"+localeOrDefault(user.Locale)+"/pending?status="+user.ApprovalStatus, http.StatusSeeOther)
		return nil
	}

	// Create a new refresh token family
	familyID := uuid.New()

	// Issue refresh token (stored in DB, hash only)
	userAgent := r.UserAgent()
	ipAddress := getClientIP(r)
	rawRefresh, _, err := h.RefreshSvc.IssueRefreshToken(r.Context(), userID, familyID, userAgent, ipAddress)
	if err != nil {
		return err
	}

	// Sign access token
	accessToken, err := h.Signer.Sign(r.Context(), userID, familyID)
	if err != nil {
		return err
	}

	// Set HttpOnly cookies
	setAuthCookies(w, r, accessToken, rawRefresh, h.CookieDomain, h.Signer.AccessTokenTTL(), h.Signer.RefreshTokenTTL())

	// Mark email as verified (idempotent)
	_, _ = h.Queries.MarkEmailVerified(r.Context(), userID)

	// First-login provisioning (RFC §8.2): if the user belongs to no workspace,
	// create one and make them its owner in a single transaction. A partial
	// failure here must not leave a workspace with no owner, so both writes
	// commit together or not at all.
	//
	// Only reached for approved users — pending/rejected accounts were sent to
	// /pending above without any workspace being created. The membership
	// re-check is not redundant: the earlier count preceded the approval gate.
	memberships, err = h.Queries.CountWorkspaceMembershipsForUser(r.Context(), userID)
	if err != nil {
		return err
	}
	if memberships == 0 {
		if err := h.provisionFirstWorkspace(r.Context(), user); err != nil {
			return err
		}
	}

	// The user reaches this endpoint by clicking a link in their email, so the
	// response has to be a redirect into the app — not JSON. Cookies are already
	// set above, so the destination loads authenticated. Users who have not
	// finished onboarding go there first; everyone else lands on the dashboard.
	dest := "/dashboard"
	if !user.OnboardingCompleted {
		dest = "/onboarding"
	}
	http.Redirect(w, r, h.WebBaseURL+"/"+localeOrDefault(user.Locale)+dest, http.StatusSeeOther)
	return nil
}

// reconcileSuperAdmin applies the SUPER_ADMIN_EMAILS allow-list to user and
// returns the (possibly promoted) row. It runs on every login — magic link
// and password alike — so the DB tracks whatever the config currently says.
// Config is optional for tests that construct a bare AuthHandlers;
// production always sets it.
//
// Guarded on a present email: a phone-only account must never be matched
// against the allow-list, and an empty string must never compare equal to a
// misconfigured empty entry. Best-effort: a failure is logged, never blocks
// a legitimate login.
func (h *AuthHandlers) reconcileSuperAdmin(ctx context.Context, user store.User) store.User {
	if h.Config == nil {
		return user
	}
	if user.Email.Valid && user.Email.String != "" && h.Config.IsSuperAdminEmail(user.Email.String) {
		if promoted, perr := h.Queries.PromoteSuperAdminByEmail(ctx, user.Email.String); perr == nil {
			user = promoted
		} else if !errors.Is(perr, pgx.ErrNoRows) {
			slog.Error("promote super-admin failed", "user_id", user.ID, "error", perr)
		}
	}
	// Demote anyone whose privilege has been revoked in config, so a stale
	// super-admin loses access on their next request.
	if err := h.Queries.DemoteSuperAdminsNotIn(ctx, h.Config.SuperAdminEmails); err != nil {
		slog.Error("demote super-admins failed", "error", err)
	}
	return user
}

// magicLinkAvailable reports whether the magic-link endpoints serve requests
// (AUTH_MAGIC_LINK_ENABLED, or the dev-only E2E fast path). A bare
// AuthHandlers in tests has no Config and keeps the old behaviour.
func (h *AuthHandlers) magicLinkAvailable() bool {
	return h.Config == nil || h.Config.MagicLinkAvailable()
}

// localeOrDefault guards the locale segment of a redirect URL: the app only has
// id and en routes, so anything else would 404 after a successful login.
func localeOrDefault(locale string) string {
	if locale == "en" {
		return "en"
	}
	return "id"
}

// provisionFirstWorkspace creates a starter workspace and an owner membership
// for a brand-new user, atomically. The workspace name derives from the user's
// name when present, otherwise a neutral default the user renames in onboarding.
func (h *AuthHandlers) provisionFirstWorkspace(ctx context.Context, user store.User) error {
	name := "Ruang Perawatan"
	if user.FullName.Valid && strings.TrimSpace(user.FullName.String) != "" {
		name = "Perawatan " + strings.TrimSpace(user.FullName.String)
	}

	tx, err := h.Pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	qtx := store.New(tx)

	ws, err := qtx.CreateWorkspace(ctx, store.CreateWorkspaceParams{
		Name:     name,
		Plan:     string(domain.PlanFree),
		Locale:   user.Locale,
		Timezone: "Asia/Jakarta",
	})
	if err != nil {
		return fmt.Errorf("create workspace: %w", err)
	}

	if err := qtx.AddWorkspaceMember(ctx, store.AddWorkspaceMemberParams{
		WorkspaceID: ws.ID,
		UserID:      user.ID,
		Role:        string(domain.RoleOwner),
	}); err != nil {
		return fmt.Errorf("add owner membership: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit first-workspace tx: %w", err)
	}
	return nil
}

// RefreshRequest is the JSON request body for POST /auth/refresh (empty, uses cookie).
type RefreshRequest struct{}

// RefreshResponse is the JSON response for POST /auth/refresh.
type RefreshResponse struct {
	Message string `json:"message"`
}

// handleRefresh handles POST /auth/refresh.
// RFC §8.5: Rotates refresh token, issues new access + refresh cookies.
func (h *AuthHandlers) handleRefresh(w http.ResponseWriter, r *http.Request) error {
	// Get refresh token from cookie
	cookie, err := r.Cookie("cl_refresh")
	if err != nil {
		response.Err(w, "unauthorized", "missing refresh token", http.StatusUnauthorized)
		return nil
	}

	userAgent := r.UserAgent()
	ipAddress := getClientIP(r)

	// Rotate refresh token (reuse detection handled in service)
	newRawRefresh, _, err := h.RefreshSvc.RotateRefreshToken(r.Context(), cookie.Value, userAgent, ipAddress)
	if err != nil {
		if err == auth.ErrTokenExpired || err == auth.ErrInvalidToken || err == auth.ErrTokenReused {
			// Clear cookies on auth failure
			clearAuthCookies(w, r, h.CookieDomain)
			response.Err(w, "unauthorized", "refresh token invalid or expired", http.StatusUnauthorized)
			return nil
		}
		return err
	}

	// Get family ID from the old token (decode to get claims)
	// Actually, we need to get the family ID from the refresh token in DB
	// Let's get it from the access token in cookie
	accessCookie, err := r.Cookie("cl_access")
	if err != nil {
		response.Err(w, "unauthorized", "missing access token", http.StatusUnauthorized)
		return nil
	}

	claims, err := h.Signer.Verifier().Verify(accessCookie.Value)
	if err != nil {
		response.Err(w, "unauthorized", "invalid access token", http.StatusUnauthorized)
		return nil
	}

	// Sign new access token with same family ID
	newAccessToken, err := h.Signer.Sign(r.Context(), claims.UserID, claims.FamilyID)
	if err != nil {
		return err
	}

	// Set new cookies
	setAuthCookies(w, r, newAccessToken, newRawRefresh, h.CookieDomain, h.Signer.AccessTokenTTL(), h.Signer.RefreshTokenTTL())

	response.Created(w, ptr(RefreshResponse{Message: "tokens refreshed"}))
	return nil
}

// LogoutRequest is the JSON request body for POST /auth/logout (empty).
type LogoutRequest struct{}

// LogoutResponse is the JSON response for POST /auth/logout.
type LogoutResponse struct {
	Message string `json:"message"`
}

// handleLogout handles POST /auth/logout.
// RFC §8.6: Revokes refresh token family, clears cookies.
func (h *AuthHandlers) handleLogout(w http.ResponseWriter, r *http.Request) error {
	// Get refresh token from cookie to find family
	cookie, err := r.Cookie("cl_refresh")
	if err == nil {
		// Decode and hash to find the token in DB
		raw, err := base64.RawURLEncoding.DecodeString(cookie.Value)
		if err == nil && len(raw) == auth.RefreshTokenBytes {
			hash := sha256.Sum256(raw)
			// Get the token row to find family ID
			if row, err := h.Queries.GetRefreshTokenByHash(r.Context(), hash[:]); err == nil {
				_ = h.RefreshSvc.RevokeRefreshTokenFamily(r.Context(), row.FamilyID)
			}
		}
	}

	// Clear cookies
	clearAuthCookies(w, r, h.CookieDomain)

	response.OK(w, ptr(LogoutResponse{Message: "logged out"}))
	return nil
}

// MeResponse is the JSON response for GET /auth/me.
type MeResponse struct {
	User struct {
		ID             string `json:"id"`
		Email          string `json:"email"`
		Phone          string `json:"phone,omitempty"`
		FullName       string `json:"full_name,omitempty"`
		AvatarURL      string `json:"avatar_url,omitempty"`
		Locale         string `json:"locale"`
		EmailVerified  bool   `json:"email_verified"`
		PhoneVerified  bool   `json:"phone_verified"`
		OnboardingDone bool   `json:"onboarding_completed"`
		// Present (true) only for platform admins, so the web can show the
		// Administrasi link in the Akun tab. omitempty keeps it out of every
		// other user's response: /admin answers 404 to non-admins so its
		// existence isn't disclosed, and this must not undo that.
		IsSuperAdmin bool `json:"is_super_admin,omitempty"`
	} `json:"user"`
	Workspaces []struct {
		ID     string `json:"id"`
		Name   string `json:"name"`
		Role   string `json:"role"`
		Active bool   `json:"active"`
	} `json:"workspaces"`
	Auth MeAuthState `json:"auth"`
}

// MeAuthState describes how the user signs in, so the web app can route an
// owner on a temporary password to the change screen and label the settings
// action "set" vs "change" (login revamp §4.3, §4.5).
type MeAuthState struct {
	HasPassword            bool `json:"has_password"`
	PasswordChangeRequired bool `json:"password_change_required"`
}

// handleMe handles GET /auth/me.
// Returns current user and their workspace memberships.
func (h *AuthHandlers) handleMe(w http.ResponseWriter, r *http.Request) error {
	userID, ok := middleware.UserIDFromContext(r.Context())
	if !ok {
		response.Err(w, "unauthorized", "authentication required", http.StatusUnauthorized)
		return nil
	}

	user, err := h.Queries.GetUser(r.Context(), userID)
	if err != nil {
		return err
	}

	var authState MeAuthState
	if rec, perr := h.Queries.GetUserPassword(r.Context(), userID); perr == nil {
		authState = MeAuthState{HasPassword: true, PasswordChangeRequired: rec.MustChange}
	} else if !errors.Is(perr, pgx.ErrNoRows) {
		return perr
	}

	// Get user's workspace memberships
	memberships, err := h.Queries.ListWorkspacesForUser(r.Context(), userID)
	if err != nil {
		return err
	}

	workspaces := make([]struct {
		ID     string `json:"id"`
		Name   string `json:"name"`
		Role   string `json:"role"`
		Active bool   `json:"active"`
	}, len(memberships))
	for i, m := range memberships {
		workspaces[i] = struct {
			ID     string `json:"id"`
			Name   string `json:"name"`
			Role   string `json:"role"`
			Active bool   `json:"active"`
		}{
			ID:     m.Workspace.ID.String(),
			Name:   m.Workspace.Name,
			Role:   m.Role,
			Active: true, // Workspace is active if membership exists and user is active
		}
	}

	response.OK(w, ptr(MeResponse{
		User: struct {
			ID             string `json:"id"`
			Email          string `json:"email"`
			Phone          string `json:"phone,omitempty"`
			FullName       string `json:"full_name,omitempty"`
			AvatarURL      string `json:"avatar_url,omitempty"`
			Locale         string `json:"locale"`
			EmailVerified  bool   `json:"email_verified"`
			PhoneVerified  bool   `json:"phone_verified"`
			OnboardingDone bool   `json:"onboarding_completed"`
			IsSuperAdmin   bool   `json:"is_super_admin,omitempty"`
		}{
			ID:             user.ID.String(),
			Email:          user.Email.String,
			Phone:          user.Phone.String,
			FullName:       user.FullName.String,
			AvatarURL:      user.AvatarUrl.String,
			Locale:         user.Locale,
			EmailVerified:  user.EmailVerifiedAt.Valid,
			PhoneVerified:  user.PhoneVerifiedAt.Valid,
			OnboardingDone: user.OnboardingCompleted,
			IsSuperAdmin:   user.IsSuperAdmin,
		},
		Workspaces: workspaces,
		Auth:       authState,
	}))

	return nil
}

// getClientIP extracts the client IP from the request.
func getClientIP(r *http.Request) string {
	// Check X-Forwarded-For first (for proxied requests)
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		// Take the first IP in the list
		if idx := strings.Index(xff, ","); idx != -1 {
			return strings.TrimSpace(xff[:idx])
		}
		return strings.TrimSpace(xff)
	}
	// Check X-Real-IP
	if xri := r.Header.Get("X-Real-IP"); xri != "" {
		return xri
	}
	// Fall back to RemoteAddr
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// setAuthCookies sets the HttpOnly auth cookies.
//
// Secure is derived from the request scheme rather than hardcoded: browsers
// silently DISCARD Secure cookies delivered over plain http, which would make
// local development impossible to log into. curl ignores the flag, so this only
// shows up in a real browser.
func setAuthCookies(w http.ResponseWriter, r *http.Request, accessToken, refreshToken, cookieDomain string, accessTTL, refreshTTL time.Duration) {
	secure := isRequestSecure(r)
	http.SetCookie(w, &http.Cookie{
		Name:     "cl_access",
		Value:    accessToken,
		Path:     "/",
		Domain:   cookieDomain,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(accessTTL.Seconds()),
	})
	http.SetCookie(w, &http.Cookie{
		Name:     "cl_refresh",
		Value:    refreshToken,
		Path:     "/",
		Domain:   cookieDomain,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(refreshTTL.Seconds()),
	})
}

// isRequestSecure reports whether the original client request arrived over
// HTTPS, accounting for a TLS-terminating proxy such as Caddy in front of the
// API (r.TLS is nil in that case).
func isRequestSecure(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	return strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

// clearAuthCookies clears the auth cookies. Domain and Secure must match
// the values used when setting them, or the browser treats these as different
// cookies and the originals survive logout.
func clearAuthCookies(w http.ResponseWriter, r *http.Request, cookieDomain string) {
	secure := isRequestSecure(r)
	http.SetCookie(w, &http.Cookie{
		Name:     "cl_access",
		Value:    "",
		Path:     "/",
		Domain:   cookieDomain,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
	http.SetCookie(w, &http.Cookie{
		Name:     "cl_refresh",
		Value:    "",
		Path:     "/",
		Domain:   cookieDomain,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
}