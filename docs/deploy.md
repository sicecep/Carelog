# Deploying CareLog

CareLog runs in two environments, each on its own Tencent Cloud VPS. The
`carelog.id` domain is registered at Hostinger, and its DNS is served by
Cloudflare. The app lives on `app.carelog.id`; the marketing website on
`carelog.id` and `www.carelog.id` is a separate project hosted on Vercel or
Netlify and is not covered here.

This page covers what the two servers share: architecture, DNS, server
setup, GitHub, and day-to-day operation. Each environment has its own page
for everything else:

- [Development server](deploy-development.md): `dev.carelog.id`
- [Production server](deploy-production.md): `app.carelog.id`

## Environments

| | Development | Production |
|---|---|---|
| URL | `https://dev.carelog.id` | `https://app.carelog.id` |
| Deploys from | every push to `development` | every push to `main` |
| Workflow | `.github/workflows/deploy-staging.yml` | `.github/workflows/deploy.yml` |
| GitHub environment | `staging` | `production` |
| `APP_ENV` | `staging` | `production` |
| Caddyfile | `deploy/Caddyfile.staging` | `deploy/Caddyfile` |
| VPS | 2 vCPU, 2 GB RAM, 40 GB SSD | 2 vCPU, 4 GB RAM, 80 GB SSD (minimum) |
| Postgres | on the VPS | on the VPS, nightly encrypted backup to Tencent COS |
| Data | test data, can be wiped | real users and health records |

**About the names.** The development server runs with `APP_ENV=staging`, and
its GitHub environment is called `staging`. `APP_ENV=development` is for
local machines only: it lets the API start without secrets and allows
`AUTH_DEV_EXPOSE_LINK`. ⚠️ Never set `APP_ENV=development` on a server that is
reachable from the internet.

## Architecture

```
Browser
   │  HTTPS
Cloudflare  (DNS for carelog.id, proxy + WAF, SSL "Full (strict)")
   │  HTTPS, Cloudflare Origin CA certificate, port 443 open to Cloudflare only
Tencent Cloud VPS  (Ubuntu 24.04, x86_64) — one per environment
   ├── Caddy        :443  TLS, /api/* /healthz /readyz → :8080, rest → :3000
   ├── carelog-api  :8080 Go binary + in-process asynq workers (systemd)
   ├── carelog-web  :3000 Next.js standalone server (systemd)
   ├── Redis 7      :6379 localhost only, AOF on, password set
   └── Postgres 16  :5432 localhost only
Production only: carelog-pg-backup.timer → age-encrypted dump → Tencent COS
External: ImageKit · Resend · Google OAuth
```

Redis is **not** a throwaway cache. It holds the asynq job queue (daily
digests, caregiver reminders, overdue sweep), so AOF persistence stays on.

## How a change reaches production

```
feature branch ──PR──▶ development ──push──▶ CI ──▶ dev.carelog.id
                                                        │ check by hand
                       development ──merge──▶ main ──▶ CI ──▶ (approval) ──▶ app.carelog.id
```

Both deploys run the same `release.yml`, so every development deploy also
exercises the production deploy steps. Nothing is built on the servers.

## What lives where

| File | Installed to | Purpose |
|---|---|---|
| `deploy/Caddyfile` | `/etc/caddy/Caddyfile` (production) | Reverse proxy, TLS, Cloudflare client IP |
| `deploy/Caddyfile.staging` | `/etc/caddy/Caddyfile` (development) | Same, but not indexed |
| `deploy/systemd/carelog-api.service` | `/etc/systemd/system/` | Go API unit |
| `deploy/systemd/carelog-web.service` | `/etc/systemd/system/` | Next.js unit |
| `deploy/systemd/carelog-pg-backup.{service,timer}` | `/etc/systemd/system/` (production) | Nightly backup |
| `deploy/backup/carelog-pg-backup.sh` | `/usr/local/bin/carelog-pg-backup` (production) | Dump, encrypt, upload |
| `deploy/env/api.env.example` | `/etc/carelog/api.env` | API secrets and config |
| `deploy/env/web.env.example` | `/etc/carelog/web.env` | Web server config |
| `deploy/env/backup.env.example` | `/etc/carelog/backup.env` (production) | Backup config |
| `deploy/release.sh` | uploaded per deploy | Migrate, switch, restart, health-check, roll back |
| `.github/workflows/ci.yml` | — | Go tests (Postgres and Redis services) plus web lint and build |
| `.github/workflows/release.yml` | — | Build artifact → SSH deploy; shared by the two below |
| `.github/workflows/deploy.yml` | — | CI → release to production, on push to `main` |
| `.github/workflows/deploy-staging.yml` | — | CI → release to development, on push to `development` |

A release tarball contains `bin/server`, `bin/goose`, `migrations/`, and
`web/` (the standalone server plus `public/` and `.next/static`). Each release
is unpacked to `/opt/carelog/releases/<timestamp>-<sha>`, and
`/opt/carelog/current` is a symlink to the live one.

## Setup order

Do these once, in order. Steps 1–2 are shared; the rest repeat per server.

1. [Move DNS to Cloudflare](#1-move-dns-from-hostinger-to-cloudflare)
2. [Configure Cloudflare](#2-configure-cloudflare)
3. [Create the VPS](#3-create-the-tencent-cloud-vps)
4. [Prepare the server](#4-prepare-the-server)
5. Environment-specific setup: [development](deploy-development.md) or
   [production](deploy-production.md)
6. [Connect GitHub](#6-connect-github) and deploy

---

## 1. Move DNS from Hostinger to Cloudflare

The domain stays registered (and renewed) at Hostinger. Only the nameservers
change.

1. Create a free Cloudflare account and **Add a domain** → `carelog.id`, Free
   plan. Cloudflare scans the existing records.
2. Compare the imported records with Hostinger's DNS zone (hPanel → Domains →
   `carelog.id` → DNS / Nameservers). Copy anything missing, especially
   **MX** and **TXT** records if you use Hostinger email. Mail records are
   always **DNS only** (grey cloud).
3. If DNSSEC is on at Hostinger, turn it off first. A DNSSEC record that
   points at Hostinger's keys breaks resolution after the switch.
4. In hPanel → Domains → `carelog.id` → **Nameservers** → **Change
   nameservers**, enter the two nameservers Cloudflare shows you.
5. Wait until Cloudflare marks the domain **Active** (minutes to 24 hours for
   `.id` domains). Check with `dig NS carelog.id +short`.
6. Optional: turn DNSSEC back on from Cloudflare (DNS → Settings), then add
   the DS record it gives you in hPanel.

## 2. Configure Cloudflare

**SSL/TLS**

- Overview → encryption mode **Full (strict)**.
- Edge Certificates → **Always Use HTTPS** on, **Minimum TLS Version** 1.2.

**Origin certificates.** Caddy serves a Cloudflare Origin CA certificate
rather than requesting one from Let's Encrypt, because ACME challenges don't
pass reliably through the Cloudflare proxy. Browsers never see this
certificate; only Cloudflare does.

Create one certificate per server, so a leaked development key can't
impersonate production: SSL/TLS → Origin Server → **Create Certificate** →
RSA, validity 15 years, hostnames:

| Server | Hostnames |
|---|---|
| Production | `app.carelog.id` |
| Development | `dev.carelog.id` |

Save the certificate and the private key right away. Cloudflare doesn't show
the key again. Step 4 installs them.

**DNS records** (add each after its VPS exists):

| Type | Name | Content | Proxy |
|---|---|---|---|
| A | `app` | production VPS public IP | Proxied |
| A | `dev` | development VPS public IP | Proxied |
| A / CNAME | `@`, `www` | as given by Vercel or Netlify for the website | DNS only |
| TXT / MX | as given by Resend | | DNS only |

The `app` and `dev` records must stay **Proxied** (orange cloud): the servers
only accept HTTPS from Cloudflare, so a grey-clouded record stops working.
The website records stay **DNS only**, as Vercel and Netlify ask, so they can
issue their own certificates.

## 3. Create the Tencent Cloud VPS

Create one instance per environment, sized as in [Environments](#environments).

- **Product:** Lighthouse is enough and bundles bandwidth. CVM works too.
- **Region:** Jakarta (`ap-jakarta`), close to users in Indonesia. Use
  Singapore if Jakarta isn't offered for your plan. Put the production VPS and
  its backup bucket in the same region.
- **Image:** Ubuntu Server 24.04 LTS, **x86_64**. CI builds `linux/amd64`
  binaries, so ARM instances won't run them.
- **Login:** an SSH key pair, not a password. Tencent's Ubuntu images log in
  as `ubuntu`.
- **Firewall** (Lighthouse → Firewall, or a CVM security group):

  | Port | Source | Why |
  |---|---|---|
  | 22/tcp | `0.0.0.0/0` (see below) | SSH, for you and GitHub Actions |
  | 443/tcp | `0.0.0.0/0` here; `ufw` narrows it to Cloudflare in step 4 | HTTPS from Cloudflare |

  Leave 80, 5432, 6379, 3000 and 8080 closed. GitHub-hosted runners deploy
  over SSH from changing IPs, so SSH can't be locked to one address. Keep key
  login only and fail2ban on instead.
- **Snapshots:** turn on automatic snapshots (Lighthouse → Snapshots, or a
  CVM snapshot policy). They are a second line of defence, not the backup.

## 4. Prepare the server

Run as root (`sudo -i`) on each new VPS.

**Base system**

```bash
apt update && apt full-upgrade -y
apt install -y curl ufw fail2ban unattended-upgrades redis-server postgresql
dpkg-reconfigure -plow unattended-upgrades   # answer "Yes"
```

**Node 22** (NodeSource):

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt install -y nodejs
node --version   # must be v22.x; carelog-web.service runs /usr/bin/node
```

**Caddy** (official stable repository):

```bash
apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
apt update && apt install -y caddy
```

**Users and directories.** `carelog` runs the apps; `deploy` is the account
GitHub Actions logs in as.

```bash
useradd --system --home /opt/carelog --shell /usr/sbin/nologin carelog
useradd --create-home --shell /bin/bash deploy
usermod -aG carelog deploy

install -d -o deploy -g carelog -m 755 /opt/carelog /opt/carelog/releases
install -d -o carelog -g carelog -m 750 /var/cache/carelog-web
install -d -o root -g carelog -m 750 /etc/carelog

cat >/etc/sudoers.d/carelog-deploy <<'EOF'
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart carelog-api, /usr/bin/systemctl restart carelog-web
EOF
chmod 440 /etc/sudoers.d/carelog-deploy
```

**Redis.** In `/etc/redis/redis.conf` set the following, then run
`systemctl restart redis-server`:

```
bind 127.0.0.1 ::1
requirepass <openssl rand -hex 32>
appendonly yes
```

**Postgres.** Ubuntu 24.04 ships Postgres 16, listening on localhost only.
Keep it that way.

```bash
openssl rand -hex 24               # the role's password; hex needs no URL escaping
sudo -u postgres createuser --pwprompt carelog_app
sudo -u postgres createdb --owner=carelog_app carelog
```

The app role is not a superuser. ⚠️ RFC §5.1 describes separate
`carelog_app` and `carelog_job` roles and a `DATABASE_URL_JOBS`. Neither the
migrations nor `internal/config` implement them yet, so one role runs both the
API and the migrations.

**Origin certificate** from step 2 (Caddy runs as the `caddy` user):

```bash
install -d -o root -g caddy -m 750 /etc/caddy/certs
nano /etc/caddy/certs/origin.pem   # paste the certificate
nano /etc/caddy/certs/origin.key   # paste the private key
chown root:caddy /etc/caddy/certs/* && chmod 640 /etc/caddy/certs/*
```

**Environment files.** Copy the repo's `deploy/` directory to the server
(`scp -r deploy ubuntu@<ip>:/tmp/carelog-deploy`), then:

```bash
cd /tmp/carelog-deploy
cp env/api.env.example /etc/carelog/api.env
cp env/web.env.example /etc/carelog/web.env
chown root:carelog /etc/carelog/*.env && chmod 640 /etc/carelog/*.env
```

Fill in the values from the environment's page. The `deploy` user must be
able to read `api.env`: `release.sh` reads `DATABASE_URL` from it to run
migrations.

**Services and Caddy:**

```bash
cp systemd/carelog-api.service systemd/carelog-web.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable carelog-api carelog-web   # they start on the first deploy

cp <Caddyfile for this environment> /etc/caddy/Caddyfile
systemctl edit caddy   # add: [Service]  Environment=CARELOG_DOMAIN=<domain>
CARELOG_DOMAIN=<domain> caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
chown -R caddy:caddy /var/log/caddy
systemctl restart caddy
```

`caddy validate` doesn't read the `systemctl edit` environment, so pass
`CARELOG_DOMAIN` yourself. Run as root, it also opens the access log, which
leaves `/var/log/caddy/carelog.log` owned by root. Caddy runs as the `caddy`
user and then fails to start with `open /var/log/caddy/carelog.log:
permission denied`, which the `chown` prevents.

**Firewall: HTTPS from Cloudflare only.** Combined with the
`trusted_proxies` list in the Caddyfile, this stops anyone from bypassing the
WAF or faking their client IP by calling the server directly.

```bash
ufw default deny incoming
ufw allow OpenSSH
for range in $(curl -fsS https://www.cloudflare.com/ips-v4) $(curl -fsS https://www.cloudflare.com/ips-v6); do
  ufw allow proto tcp from "$range" to any port 443
done
ufw enable
```

Cloudflare rarely changes these ranges. If it does, update both this rule set
and the `trusted_proxies` line in both Caddyfiles.

**SSH hardening.** In `/etc/ssh/sshd_config.d/01-carelog.conf`. sshd keeps
the first value it reads, and Tencent's image ships `50-cloud-init.conf` with
`PasswordAuthentication yes`, so this file must sort before it:

```
PasswordAuthentication no
PermitRootLogin no
```

Run `systemctl restart ssh`, and check that a new session still logs in
before closing the current one.

**Deploy key for GitHub.** On your laptop, create a separate key per server:

```bash
ssh-keygen -t ed25519 -N '' -C 'github-deploy-<env>' -f carelog-deploy-<env>
```

Put the `.pub` file into `/home/deploy/.ssh/authorized_keys` on the server
(directory mode 700, file mode 600, owned by `deploy`). The private key goes
into GitHub in step 6.

## 6. Connect GitHub

Under Settings → Environments, create the environment (`staging` for
development, `production` for production) with these secrets:

| Secret | Value |
|---|---|
| `DEPLOY_HOST` | VPS public IP. Not the domain: it resolves to Cloudflare. |
| `DEPLOY_USER` | `deploy` |
| `DEPLOY_SSH_KEY` | private key `carelog-deploy-<env>` |
| `DEPLOY_KNOWN_HOSTS` | output of `ssh-keyscan -t ed25519 <VPS IP>` |

The environment pages list the extra settings each one needs. Then push to
the branch, or run the workflow from the Actions tab, and check
`curl -fsS https://<domain>/readyz`.

---

## Operating it

```bash
journalctl -u carelog-api -f           # API and job logs
journalctl -u carelog-web -f
tail -f /var/log/caddy/carelog.log     # access log, real client IPs
curl -fsS https://<domain>/readyz      # Postgres and Redis reachable
ls -1 /opt/carelog/releases            # last 5 releases are kept
```

**Migrations.** Every migration must work with the binary that is already
running. `release.sh` migrates **before** it switches code and never rolls a
migration back.

**Rollback.** `release.sh` rolls back on its own when the health checks fail.
To roll back by hand, run as the deploy user:

```bash
ln -sfn /opt/carelog/releases/<previous> /opt/carelog/current
sudo systemctl restart carelog-api
sudo systemctl restart carelog-web
```

**Rotating `JWT_ED25519_SEED`** signs every user out.

**`HEALTH_DATA_KEYS`** encrypts health details (allergies, conditions,
emergency contacts). The API refuses to start without it outside development.

- Generate one: `printf 'k1:%s\n' "$(head -c 32 /dev/urandom | base64)"`.
- Store a copy in the password manager, apart from database backups. A stolen
  backup alone must not reveal health data.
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

**OS updates.** `unattended-upgrades` installs security patches. Reboot when
`/var/run/reboot-required` exists, in a quiet hour. All services start on
boot.
