package http

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/sicecep/carelog/internal/auth"
	"github.com/sicecep/carelog/internal/config"
	"github.com/sicecep/carelog/internal/healthcrypto"
	"github.com/sicecep/carelog/internal/http/middleware"
	"github.com/sicecep/carelog/internal/mail"
	"github.com/sicecep/carelog/internal/media"
	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Pinger is anything whose liveness can be checked. Both *pgxpool.Pool and
// *cache.Client satisfy it, so readiness has no dependency on either package.
type Pinger interface {
	Ping(ctx context.Context) error
}

// Deps carries the collaborators the router hands to its handlers. Zero-valued
// Pingers are treated as "not configured" and skipped by the readiness probe,
// which keeps tests free of live Postgres and Redis.
type Deps struct {
	Logger             *slog.Logger
	AllowedCorsOrigins []string

	DB    Pinger
	Cache Pinger
	Pool  *pgxpool.Pool
	Queries *store.Queries

	// Auth dependencies
	MagicLinkSvc *auth.MagicLinkService
	RefreshSvc   *auth.RefreshTokenService
	Signer       *auth.Signer
	Mailer mail.Mailer
	// Uploader stores entry photos (CGR-008). nil-safe: without it uploads
	// 500 and photo attachments fail validation — same optional-dep pattern
	// as the mailer.
	Uploader media.PhotoUploader
	// Limiter backs the rate-limit middleware. Separate from Cache (typed
	// Pinger for readiness) because limiting needs atomic INCR. nil is
	// valid: the middleware then fails open.
	Limiter middleware.Limiter
	WebBaseURL   string
	APIBaseURL   string
	CookieDomain string

	// HealthCipher encrypts health details. nil (development without
	// HEALTH_DATA_KEYS) makes the card and overview endpoints answer 503.
	HealthCipher *healthcrypto.Cipher
	// HealthFiles stores health photos privately (RFC §21.6). nil makes
	// photo uploads answer 503; lists then carry no photos.
	HealthFiles media.PrivateStore

	// Version is the build-time version string reported by /api/v1/version.
	Version string

	// Config carries deployment configuration the handlers need at request
	// time — currently the super-admin allow-list consulted during verify.
	Config *config.Config
}

// readyTimeout bounds each dependency check so a hung backend can't wedge the
// readiness probe past an orchestrator's own timeout.
const readyTimeout = 2 * time.Second

// timelineExportPerHour is each user's Linimasa PDF budget.
const timelineExportPerHour = 20

// NewRouter builds and returns the chi router with all middleware and routes
// mounted. Callers use it as the http.Handler passed to http.Server.
//
// Routes:
//   - GET /healthz         — liveness check (no deps)
//   - GET /readyz          — readiness check (Postgres + Redis)
//   - GET /api/v1/version  — API version
func NewRouter(deps Deps) http.Handler {
	logger := deps.Logger
	if logger == nil {
		logger = slog.Default()
	}

	r := chi.NewRouter()

	// Middleware stack, applied to all routes.
	r.Use(middleware.RequestIDMiddleware)
	r.Use(middleware.RecoverMiddleware(logger))
	r.Use(middleware.LoggingMiddleware(logger))
	r.Use(middleware.CorsMiddleware(deps.AllowedCorsOrigins))

	// Health & readiness endpoints: no auth, and healthz touches no dependency
	// so a dead Postgres never gets the process restart-looped.
	r.Get("/healthz", HandlerFunc(handleHealthz).Wrap())
	r.Get("/readyz", HandlerFunc(deps.handleReadyz).Wrap())

	// Unmatched routes and methods answer with the same JSON envelope as every
	// other endpoint, so clients never have to parse two error shapes.
	r.NotFound(func(w http.ResponseWriter, r *http.Request) {
		Err(w, "not_found", "the requested resource does not exist", http.StatusNotFound)
	})
	r.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) {
		Err(w, "method_not_allowed", "method not allowed for this resource", http.StatusMethodNotAllowed)
	})

	r.Route("/api/v1", func(api chi.Router) {
		api.Get("/version", HandlerFunc(deps.handleVersion).Wrap())

		// Owner email/phone + password (login revamp). Shared by the auth
		// routes and the super-admin reset; Tx makes signup atomic.
		passwordSvc := &service.PasswordAuthDeps{
			Queries: deps.Queries,
			Tx: func(ctx context.Context, fn func(q store.Querier) error) error {
				return pgx.BeginFunc(ctx, deps.Pool, func(tx pgx.Tx) error {
					return fn(store.New(tx))
				})
			},
		}

		// Auth routes (public + protected)
		authHandlers := &AuthHandlers{
			Queries:       deps.Queries,
			Pool:          deps.Pool,
			MagicLinkSvc:  deps.MagicLinkSvc,
			RefreshSvc:    deps.RefreshSvc,
			Signer:        deps.Signer,
			PINSvc:        &service.PINAuthDeps{Queries: deps.Queries},
			PasswordSvc:   passwordSvc,
			Mailer:        deps.Mailer,
			WebBaseURL:    deps.WebBaseURL,
			APIBaseURL:    deps.APIBaseURL,
			CookieDomain:  deps.CookieDomain,
			Config:        deps.Config,
		}
		RegisterAuthRoutes(api, authHandlers, deps.Limiter, logger)

		// Public invitation routes (must NOT sit behind WorkspaceMiddleware as invitees aren't members yet)
		invitationHandlers := &InvitationHandlers{
			Queries:    deps.Queries,
			Pool:       deps.Pool,
			WebBaseURL: deps.WebBaseURL,
		}
		RegisterPublicInvitationRoutes(api, invitationHandlers, middleware.AuthMiddleware(deps.Signer.Verifier()))

		// AUTH-005: phone-primary claim. Public by necessity — a caregiver
		// without email cannot obtain a session to authenticate with, which
		// is the dependency this epic removes. The single-use invite token
		// is the credential. Rate-limited per IP: it creates accounts.
		api.With(middleware.RateLimitMiddleware(deps.Limiter, logger, middleware.RateLimit{
			Name:    "invite_claim_pin",
			Max:     10,
			Window:  time.Hour,
			KeyFunc: middleware.KeyByIP,
		})).Post("/invites/{token}/claim-pin", HandlerFunc(authHandlers.handleClaimInvitationWithPIN).Wrap())

		// Super-admin routes. Auth only — deliberately NOT behind
		// WorkspaceMiddleware: platform administration is not scoped to a
		// workspace, and requiring an X-Workspace-ID header would force an
		// admin to belong to one just to review signups.
		api.With(
			middleware.AuthMiddleware(deps.Signer.Verifier()),
			middleware.RequireSuperAdmin(deps.Queries),
			middleware.RequirePasswordCurrent(deps.Queries),
		).Group(func(r chi.Router) {
			adminHandlers := &AdminHandlers{
				Queries:     deps.Queries,
				PasswordSvc: passwordSvc,
			}
			RegisterAdminRoutes(r, adminHandlers)
		})

		// Protected routes with Auth + Workspace + Writer middleware.
		// RequireWriter is a layer-level guard that blocks viewer role on unsafe
		// HTTP methods (POST/PUT/PATCH/DELETE) regardless of route — so a viewer
		// account cannot mutate workspace data even if a future handler forgets
		// its own check. Function-level guards (owner-only in members and
		// invitations) still apply on top.
		api.With(
			middleware.AuthMiddleware(deps.Signer.Verifier()),
			middleware.RequireApproved(deps.Queries),
			// An owner on an admin-issued temporary password must set their
			// own before using the app (login revamp D2).
			middleware.RequirePasswordCurrent(deps.Queries),
			middleware.WorkspaceMiddleware(deps.Queries),
			middleware.RequireWriter,
		).Group(func(r chi.Router) {
			// ReportHandlers is attached to RecipientHandlers because the
			// per-recipient report routes (timeline/entries/summary) register
			// inside RegisterRecipientRoutes's single /recipients/{recipientID}
			// group — a second same-prefix mount would REPLACE that subrouter
			// in chi's tree (see reports.go's warning comment).
			reportHandlers := &ReportHandlers{
				Queries:  deps.Queries,
				Pool:     deps.Pool,
				Uploader: deps.Uploader,
				Logger:   logger,
				ExportLimit: middleware.RateLimitMiddleware(deps.Limiter, logger, middleware.RateLimit{
					Name:    "timeline_export",
					Max:     timelineExportPerHour,
					Window:  time.Hour,
					KeyFunc: middleware.KeyByUser,
				}),
			}
			recipientHandlers := &RecipientHandlers{
				Queries:  deps.Queries,
				Pool:     deps.Pool,
				Reports:  reportHandlers,
				Uploader: deps.Uploader,
				Health: &HealthHandlers{Service: &service.HealthService{
					Queries: deps.Queries,
					Pool:    deps.Pool,
					Cipher:  deps.HealthCipher,
					Files:   deps.HealthFiles,
					Now:     time.Now,
				}},
			}
			RegisterRecipientRoutes(r, recipientHandlers)

			// CGR-008: photo upload for care log entries (writer role via
			// the group's RequireWriter). Reused by incidents (CGR-015).
			// Always mounted — a nil Uploader 500s at request time, but the
			// route table stays stable across deployments (the #46 lesson:
			// conditional mounts make route drift invisible to gates).
			//
			// PRD §14.4 caps photo uploads at 20/hour/caregiver. Keyed by
			// user (not IP) so caregivers sharing a household connection
			// get their own budgets.
			uploadHandlers := &UploadHandlers{Uploader: deps.Uploader}
			r.With(middleware.RateLimitMiddleware(deps.Limiter, logger, middleware.RateLimit{
				Name:    "photo_upload",
				Max:     20,
				Window:  time.Hour,
				KeyFunc: middleware.KeyByUser,
			})).Post("/uploads", HandlerFunc(uploadHandlers.handleUploadPhoto).Wrap())

			incidentHandlers := &IncidentHandlers{
				Queries: deps.Queries,
				// CGR-015: same uploader as entry photos, so both paths
				// enforce the identical host-prefix rule.
				Uploader: deps.Uploader,
				// OWN-012: owner alert on incident create. Nil-safe — a
				// deployment without a mailer just skips notification.
				Notifier: &service.IncidentNotifier{
					Queries:    deps.Queries,
					Mailer:     deps.Mailer,
					WebBaseURL: deps.WebBaseURL,
					Logger:     deps.Logger,
				},
			}
			RegisterIncidentRoutes(r, incidentHandlers)

			shiftHandlers := &ShiftHandlers{
				Queries: deps.Queries,
				Pool:    deps.Pool,
			}
			RegisterShiftRoutes(r, shiftHandlers)

			reminderHandlers := &ReminderHandlers{Queries: deps.Queries}
			RegisterReminderRoutes(r, reminderHandlers)

			noteHandlers := &NoteHandlers{
				Queries: deps.Queries,
				Pool:    deps.Pool,
			}
			RegisterNoteRoutes(r, noteHandlers)

			invitationHandlers := &InvitationHandlers{
				Queries:    deps.Queries,
				Pool:       deps.Pool,
				WebBaseURL: deps.WebBaseURL,
			}
			RegisterInvitationRoutes(r, invitationHandlers)

			memberHandlers := &MemberHandlers{
				Queries: deps.Queries,
				PINSvc:  &service.PINAuthDeps{Queries: deps.Queries},
			}
			RegisterMemberRoutes(r, memberHandlers)
			// Login revamp §5.2: the invite form's live username check.
			// Keyed by user so one owner typing cannot exhaust another's.
			r.With(middleware.RateLimitMiddleware(deps.Limiter, logger, middleware.RateLimit{
				Name:    "username_available",
				Max:     120,
				Window:  time.Hour,
				KeyFunc: middleware.KeyByUser,
			})).Get("/usernames/{name}/available", HandlerFunc(memberHandlers.handleUsernameAvailable).Wrap())

			// AUTH-005: caregiver PIN reset approvals (owner only,
			// function-level role check inside the handlers).
			pinResetHandlers := &PINResetHandlers{
				Queries: deps.Queries,
				PINSvc:  &service.PINAuthDeps{Queries: deps.Queries},
			}
			RegisterPINResetRoutes(r, pinResetHandlers)

			taskHandlers := &TaskHandlers{
				Queries: deps.Queries,
			}
			RegisterTaskRoutes(r, taskHandlers)

			notificationHandlers := &NotificationHandlers{
				Queries: deps.Queries,
			}
			RegisterNotificationRoutes(r, notificationHandlers)

			workspaceHandlers := &WorkspaceHandlers{
				Queries: deps.Queries,
				Pool:    deps.Pool,
			}
			RegisterWorkspaceRoutes(r, workspaceHandlers)
		})
	})

	return r
}

// handleHealthz is a liveness probe. Returns 200 OK immediately; used by
// orchestrators to detect if the process is dead.
func handleHealthz(w http.ResponseWriter, r *http.Request) error {
	Respond(w, http.StatusOK, ptr(map[string]string{"status": "alive"}), nil, nil)
	return nil
}

// handleReadyz is a readiness probe. Returns 200 only if every configured
// dependency answers a ping; otherwise 503 with the failing dependency named,
// so orchestrators stop routing traffic here.
func (d Deps) handleReadyz(w http.ResponseWriter, r *http.Request) error {
	checks := []struct {
		name string
		p    Pinger
	}{
		{"postgres", d.DB},
		{"redis", d.Cache},
	}

	status := map[string]string{"status": "ready"}
	for _, c := range checks {
		if c.p == nil {
			status[c.name] = "skipped"
			continue
		}
		ctx, cancel := context.WithTimeout(r.Context(), readyTimeout)
		err := c.p.Ping(ctx)
		cancel()
		if err != nil {
			Err(w, "NOT_READY", c.name+" unreachable", http.StatusServiceUnavailable)
			return nil
		}
		status[c.name] = "ok"
	}

	Respond(w, http.StatusOK, &status, nil, nil)
	return nil
}

// handleVersion returns the API version injected at build time.
func (d Deps) handleVersion(w http.ResponseWriter, r *http.Request) error {
	version := d.Version
	if version == "" {
		version = "dev"
	}
	Respond(w, http.StatusOK, ptr(map[string]string{
		"version":   version,
		"timestamp": time.Now().UTC().Format(time.RFC3339),
	}), nil, nil)
	return nil
}

// ptr returns a pointer to its argument.
func ptr[T any](v T) *T { return &v }
