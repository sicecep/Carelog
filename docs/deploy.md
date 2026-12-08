# Deploying CareLog

Production runs on a single VPS (Ubuntu 24.04 LTS, ap-southeast-1 / Singapore), with managed
Postgres next to it. This follows RFC §19.2, with one correction: Redis is
**not** ephemeral. It holds the asynq job queue (daily digests, caregiver
reminders, overdue sweep), so run it with persistence turned on.

```
Cloudflare (DNS, WAF, SSL "Full (strict)")
   │
VPS
   ├── Caddy        :443  deploy/Caddyfile — TLS, /api/* /healthz /readyz → :8080, rest → :3000
   ├── carelog-api  :8080 Go binary + in-process asynq workers (systemd)
   ├── carelog-web  :3000 Next.js standalone server (systemd)
   └── Redis 7      :6379 localhost only, AOF on, password set
Managed Postgres 15+ (PITR on)
ImageKit · Resend · Google OAuth (hosted)
```

## What lives where

| File | Installed to | Purpose |
|---|---|---|
| `deploy/Caddyfile` | `/etc/caddy/Caddyfile` | Reverse proxy and TLS |
| `deploy/systemd/carelog-api.service` | `/etc/systemd/system/` | Go API unit |
| `deploy/systemd/carelog-web.service` | `/etc/systemd/system/` | Next.js unit |
| `deploy/env/api.env.example` | `/etc/carelog/api.env` | API secrets and config |
| `deploy/env/web.env.example` | `/etc/carelog/web.env` | Web server config |
| `deploy/release.sh` | uploaded per deploy | Migrate, switch, restart, health-check, roll back |
| `.github/workflows/ci.yml` | — | Go tests (Postgres and Redis services) plus web lint and build |
| `.github/workflows/deploy.yml` | — | CI → build artifact → SSH deploy, on push to `main` |

A release tarball contains `bin/server`, `bin/goose`, `migrations/`, and
`web/`, which is the standalone server plus `public/` and `.next/static`. Each
release is unpacked to `/opt/carelog/releases/<timestamp>-<sha>`, and
`/opt/carelog/current` is a symlink to the live one.

## One-time VPS setup

Run as root, or with sudo.

```bash
# Base packages: Node 22 (NodeSource), Caddy (official apt repo), Redis.
# Follow each project's install page for the apt repo lines.
apt install -y curl redis-server
node --version   # must be v22.x

# Service user (runs the apps) and deploy user (CI logs in as this one).
useradd --system --home /opt/carelog --shell /usr/sbin/nologin carelog
useradd --create-home --shell /bin/bash deploy
usermod -aG carelog deploy

install -d -o deploy -g carelog -m 755 /opt/carelog /opt/carelog/releases
install -d -o carelog -g carelog -m 750 /var/cache/carelog-web
install -d -o root -g carelog -m 750 /etc/carelog
```

Allow the deploy user to restart only the two services:

```bash
cat >/etc/sudoers.d/carelog-deploy <<'EOF'
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart carelog-api, /usr/bin/systemctl restart carelog-web
EOF
chmod 440 /etc/sudoers.d/carelog-deploy
```

Set up Redis in `/etc/redis/redis.conf`:

```
bind 127.0.0.1 ::1
requirepass <long random password>
appendonly yes
```

Then run `systemctl restart redis-server`.

Create the environment files from the examples and fill in the real values.
The deploy user must be able to read `api.env`, because `release.sh` reads
`DATABASE_URL` from it to run migrations.

```bash
cp deploy/env/api.env.example /etc/carelog/api.env
cp deploy/env/web.env.example /etc/carelog/web.env
chown root:carelog /etc/carelog/*.env && chmod 640 /etc/carelog/*.env
```

Install the services and Caddy:

```bash
cp deploy/systemd/*.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable carelog-api carelog-web   # they start on the first deploy

cp deploy/Caddyfile /etc/caddy/Caddyfile
systemctl edit caddy   # add: [Service]\nEnvironment=CARELOG_DOMAIN=carelog.app
systemctl reload caddy
```

Lock down the firewall: `ufw allow OpenSSH && ufw allow 80,443/tcp && ufw enable`.
Turn off SSH password login.

## Database

- Create the database and a **non-superuser** application role, then use that
  role in `DATABASE_URL` with `sslmode=require`.
- ⚠️ RFC §5.1 describes separate `carelog_app` and `carelog_job` roles and a
  `DATABASE_URL_JOBS`. Neither the migrations nor `internal/config` implement
  them yet, so today a single role runs both the API and the migrations. Do
  not use the provider's superuser or `postgres` role.
- Turn on PITR and automated backups at the provider.
- Every migration must work with the binary that is already running.
  `release.sh` migrates **before** it switches code and never rolls a
  migration back.

## GitHub setup

1. Create a `production` environment under Settings → Environments. Add
   required reviewers if you want a manual gate before each deploy.
2. Add these environment secrets:

   | Secret | Value |
   |---|---|
   | `DEPLOY_HOST` | VPS IP or hostname |
   | `DEPLOY_USER` | `deploy` |
   | `DEPLOY_SSH_KEY` | Private key of a dedicated ed25519 keypair. Put the public key in `~deploy/.ssh/authorized_keys`. |
   | `DEPLOY_KNOWN_HOSTS` | Output of `ssh-keyscan -t ed25519 <host>` |

3. Deploy by merging `development` into `main`, or by running **Deploy** from
   the Actions tab.

## External services

- **Cloudflare:** add proxied A/AAAA records for the apex domain and `www`. Set
  SSL to "Full (strict)".
- **Resend:** verify the sending domain, then set `RESEND_FROM` to an address on it.
- **ImageKit:** use a production account, separate from the dev sandbox.
- **Google OAuth:** add `https://<domain>` as an authorized origin and the
  API callback URL as a redirect URI.
- **Super-admins:** `SUPER_ADMIN_EMAILS`. The admin UI is at `/id/admin`.

## Operating it

```bash
journalctl -u carelog-api -f           # API and job logs
journalctl -u carelog-web -f
curl -fsS https://<domain>/readyz      # Postgres and Redis reachable
ls -1 /opt/carelog/releases            # last 5 releases are kept
```

**Rollback.** `release.sh` already rolls back on its own when the health
checks fail. To roll back by hand, run these as the deploy user:

```bash
ln -sfn /opt/carelog/releases/<previous> /opt/carelog/current
sudo systemctl restart carelog-api
sudo systemctl restart carelog-web
```

**Rotating `JWT_ED25519_SEED`** signs every user out.

## Staging

Use the same topology on a smaller VPS, with its own database, Redis, domain,
and `staging` GitHub environment. Run the e2e suite (`scripts/run-e2e.cjs`)
against staging before you promote to `main`.
