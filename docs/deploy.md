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
| `deploy/Caddyfile.staging` | `/etc/caddy/Caddyfile` (staging) | Same, without `www` and not indexed |
| `deploy/systemd/carelog-api.service` | `/etc/systemd/system/` | Go API unit |
| `deploy/systemd/carelog-web.service` | `/etc/systemd/system/` | Next.js unit |
| `deploy/env/api.env.example` | `/etc/carelog/api.env` | API secrets and config |
| `deploy/env/web.env.example` | `/etc/carelog/web.env` | Web server config |
| `deploy/release.sh` | uploaded per deploy | Migrate, switch, restart, health-check, roll back |
| `.github/workflows/ci.yml` | — | Go tests (Postgres and Redis services) plus web lint and build |
| `.github/workflows/release.yml` | — | Build artifact → SSH deploy; shared by the two below |
| `.github/workflows/deploy.yml` | — | CI → release to production, on push to `main` |
| `.github/workflows/deploy-staging.yml` | — | CI → release to staging, on push to `development` |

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

**`HEALTH_DATA_KEYS`** encrypts health details (allergies, conditions,
emergency contacts). The API refuses to start without it outside development,
so set it before deploying a release that includes health records.

- Generate one: `printf 'k1:%s\n' "$(head -c 32 /dev/urandom | base64)"`.
- Store a copy somewhere other than the database backups (a password
  manager). A stolen backup alone must not reveal health data.
- ⚠️ Losing every copy of the key means losing the health data. There is no
  recovery.
- To rotate, put the new key first and keep the old one:
  `k2:<new>,k1:<old>`. New saves use `k2`; old rows still open with `k1`.
  Remove `k1` only when no row still uses it. A row is re-sealed with the
  first key whenever its card is saved; to count rows still on `k1`:

  ```sql
  SELECT count(*) FROM health_cards
  WHERE convert_from(substring(details_enc FROM 2 FOR get_byte(details_enc, 0)), 'UTF8') = 'k1';
  ```

## Staging

Staging runs everything on **one VPS**: the same Caddy, API, web and Redis
setup as production, plus Postgres on the same machine instead of a managed
one. Use a separate server from production. The ports, paths and service names
are identical, so the two can't share a box.

**Size:** 2 vCPU, 2 GB RAM, 40 GB SSD, **x86_64** (CI builds `linux/amd64`, so
ARM servers won't work), Ubuntu 24.04. Nothing is built on the server.

Pushes to `development` deploy to staging through
`.github/workflows/deploy-staging.yml`. It calls the same `release.yml` as
production, so a staging deploy also tests the production deploy steps.

### 1. Prepare the server

Follow [One-time VPS setup](#one-time-vps-setup) with the changes below.

Add swap first, so a memory spike doesn't get a process killed:

```bash
fallocate -l 2G /swapfile && chmod 600 /swapfile
mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

Install the staging Caddyfile instead of the production one. It has no `www`
redirect and tells search engines not to index the site:

```bash
cp deploy/Caddyfile.staging /etc/caddy/Caddyfile
systemctl edit caddy   # add: [Service]\nEnvironment=CARELOG_DOMAIN=staging.carelog.app
systemctl restart caddy
```

### 2. Create the database

```bash
apt install -y postgresql          # Ubuntu 24.04 ships Postgres 16
openssl rand -hex 24               # password; hex needs no URL escaping
sudo -u postgres createuser --pwprompt carelog_app
sudo -u postgres createdb --owner=carelog_app carelog
```

Postgres listens on localhost only by default. Keep it that way, and don't
open port 5432 in the firewall.

### 3. Fill in the environment files

Start from the same examples as production. These values differ in
`/etc/carelog/api.env`:

| Variable | Staging value |
|---|---|
| `APP_ENV` | `staging` |
| `APP_BASE_URL`, `WEB_BASE_URL` | `https://staging.carelog.app` |
| `COOKIE_DOMAIN` | empty, so cookies stay on the staging host |
| `DATABASE_URL` | `postgres://carelog_app:<password>@127.0.0.1:5432/carelog?sslmode=disable` (traffic never leaves the server) |
| `JWT_ED25519_SEED` | a new seed, never production's |
| `HEALTH_DATA_KEYS` | a new key, never production's |
| `IMAGEKIT_*` | the dev account, or empty for placeholder photo URLs |
| `RESEND_API_KEY` | empty to send no email, or a separate key to test real delivery |
| `GOOGLE_OAUTH_*` | a separate client with the staging URLs, or empty |

⚠️ Never copy production data or secrets to staging. The production database
holds health records.

⚠️ If staging is a subdomain of the production domain, leave production's
`COOKIE_DOMAIN` empty too. With `.carelog.app`, browsers also send production
session cookies to `staging.carelog.app`.

### 4. Connect GitHub and DNS

1. Add a proxied `staging` A record in Cloudflare.
2. Create a `staging` environment under Settings → Environments, with the same
   four `DEPLOY_*` secrets as production. Use the staging server's values and
   a separate SSH key.
3. Add a **repository** variable (not an environment one) named
   `STAGING_ENABLED` with the value `true`, under Settings → Secrets and
   variables → Actions → Variables. Until it is set, the workflow runs CI and
   skips the deploy.
4. Push to `development`, or run **Deploy staging** from the Actions tab.
   GitHub shows that button only once the workflow file is on the default
   branch.

Check the result with `curl -fsS https://staging.carelog.app/readyz`.

### Using staging

- **Testing a branch:** run **Deploy staging** by hand and pick the branch.
  The next push to `development` replaces it, but the branch's migrations stay
  applied. If they clash with later ones, reset the database.
- **E2E suite:** run `scripts/run-e2e.cjs` locally, not against staging. The
  sign-in helper needs `AUTH_DEV_EXPOSE_LINK`, which the API refuses outside
  development, and the scripts write straight to Postgres and Redis. Check
  staging by hand before you merge `development` into `main`.
- **Resetting the data:** this permanently deletes everything on staging. Run
  it as root on the staging server, then deploy again to rebuild the schema:

  ```bash
  systemctl stop carelog-api carelog-web
  sudo -u postgres dropdb carelog
  sudo -u postgres createdb --owner=carelog_app carelog
  redis-cli --askpass FLUSHALL
  ```
