# Development server (`dev.carelog.id`)

The development server is where `development` is tested before it goes to
production. It runs the same stack and the same deploy steps as production,
on a smaller VPS with throwaway data. Shared setup is in
[deploy.md](deploy.md); this page covers only what differs.

| | |
|---|---|
| URL | `https://dev.carelog.id` |
| Deploys | every push to `development`, or by hand for any branch |
| `APP_ENV` | `staging` (never `development`, see [deploy.md](deploy.md#environments)) |
| GitHub environment | `staging` |
| VPS | 2 vCPU, 2 GB RAM, 40 GB SSD, x86_64, Ubuntu 24.04 |

⚠️ Never copy production data or secrets here. The production database holds
health records.

## 1. Create and prepare the VPS

Follow [deploy.md](deploy.md) steps 1–4 with these choices:

- Origin certificate for `dev.carelog.id`.
- Cloudflare DNS: `A dev → <development VPS IP>`, Proxied.
- Caddy:

  ```bash
  cp /tmp/carelog-deploy/Caddyfile.staging /etc/caddy/Caddyfile
  systemctl edit caddy   # add: [Service]  Environment=CARELOG_DOMAIN=dev.carelog.id
  systemctl restart caddy
  ```

  It has no `www` redirect and sends `X-Robots-Tag: noindex`.

Add swap, so a memory spike doesn't get a process killed on 2 GB:

```bash
fallocate -l 2G /swapfile && chmod 600 /swapfile
mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

No backups are set up here. Treat the data as disposable.

## 2. Fill in the environment files

Start from `deploy/env/api.env.example`. These values differ from production
in `/etc/carelog/api.env`:

| Variable | Development value |
|---|---|
| `APP_ENV` | `staging` |
| `APP_BASE_URL`, `WEB_BASE_URL` | `https://dev.carelog.id` |
| `COOKIE_DOMAIN` | empty, so cookies stay on `dev.carelog.id` |
| `DATABASE_URL` | `postgres://carelog_app:<password>@127.0.0.1:5432/carelog?sslmode=disable` |
| `REDIS_URL` | `redis://:<redis password>@127.0.0.1:6379/0` |
| `JWT_ED25519_SEED` | a new seed, never production's |
| `HEALTH_DATA_KEYS` | a new key, never production's |
| `SUPER_ADMIN_EMAILS` | team members' emails |
| `IMAGEKIT_*` | the dev ImageKit account, or empty for placeholder photo URLs |
| `RESEND_API_KEY` | empty to send no email, or a separate key to test real delivery |
| `GOOGLE_OAUTH_*` | a separate OAuth client with `https://dev.carelog.id` as origin, or empty |

`/etc/carelog/web.env` keeps the example values.

⚠️ `COOKIE_DOMAIN` must stay empty on **both** servers. With `.carelog.id`,
browsers would send production session cookies to `dev.carelog.id`.

## 3. Connect GitHub

1. Create the `staging` environment with the four `DEPLOY_*` secrets
   ([deploy.md step 6](deploy.md#6-connect-github)), using this server's IP
   and its own deploy key.
2. Add a **repository** variable (not an environment one) named
   `STAGING_ENABLED` with the value `true`: Settings → Secrets and variables →
   Actions → Variables. Until it is set, pushes to `development` run CI and
   skip the deploy.
3. Push to `development`, or run **Deploy staging** from the Actions tab.
   GitHub shows that button only once the workflow file is on the default
   branch.

Check: `curl -fsS https://dev.carelog.id/readyz`.

## Optional: keep it private

`dev.carelog.id` is public by default. To limit it to the team, put it behind
Cloudflare Zero Trust → Access (free for up to 50 users): add a
self-hosted application for `dev.carelog.id` with a policy that allows your
team's emails. Uptime checks then need an Access service token, or a bypass
rule for `/readyz`.

## Using the development server

- **Testing a branch:** run **Deploy staging** by hand and pick the branch.
  The next push to `development` replaces it, but the branch's migrations stay
  applied. If they clash with later ones, reset the database.
- **E2E suite:** run `scripts/run-e2e.cjs` locally, not against this server.
  The sign-in helper needs `AUTH_DEV_EXPOSE_LINK`, which the API refuses
  outside development, and the scripts write straight to Postgres and Redis.
  Check this server by hand before you merge `development` into `main`.
- **Resetting the data:** this permanently deletes everything on the
  development server. Run it as root there, then deploy again to rebuild the
  schema:

  ```bash
  systemctl stop carelog-api carelog-web
  sudo -u postgres dropdb carelog
  sudo -u postgres createdb --owner=carelog_app carelog
  redis-cli --askpass FLUSHALL
  ```
