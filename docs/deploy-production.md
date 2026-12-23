# Production server (`carelog.id`)

Production serves real families and stores health records. Shared setup is
in [deploy.md](deploy.md); this page covers sizing, the database, backups,
and the go-live checklist.

| | |
|---|---|
| URL | `https://carelog.id` (`www.carelog.id` redirects here) |
| Deploys | every push to `main`, after approval in the `production` environment |
| `APP_ENV` | `production` |
| GitHub environment | `production` |
| VPS | 2 vCPU, 4 GB RAM, 80 GB SSD minimum, x86_64, Ubuntu 24.04 |
| Backups | nightly `pg_dump`, age-encrypted, to Tencent COS; plus VPS snapshots |

Postgres runs on the same VPS. That keeps costs down, but the server's disk
is now the only live copy of the data, so the [backups](#4-backups) and the
[restore drill](#5-restore-drill) are not optional.

## 1. Create and prepare the VPS

Follow [deploy.md](deploy.md) steps 1–4 with these choices:

- Origin certificate for `carelog.id` and `www.carelog.id`.
- Cloudflare DNS: `A @ → <production VPS IP>` and `CNAME www → carelog.id`,
  both Proxied.
- Caddy:

  ```bash
  cp /tmp/carelog-deploy/Caddyfile /etc/caddy/Caddyfile
  systemctl edit caddy   # add: [Service]  Environment=CARELOG_DOMAIN=carelog.id
  systemctl restart caddy
  ```

- Automatic Tencent snapshots: daily, keep 7.

Add 2 GB of swap as on the development server, as a cushion against memory
spikes.

## 2. Tune Postgres

The defaults are sized for a tiny machine. For 4 GB RAM shared with Redis,
the API and Next.js, create `/etc/postgresql/16/main/conf.d/carelog.conf`:

```
shared_buffers = 512MB
effective_cache_size = 2GB
work_mem = 8MB
maintenance_work_mem = 128MB
max_connections = 50
```

Run `systemctl restart postgresql`. Keep `listen_addresses` at its default
(`localhost`), and never open 5432 in the firewall.

## 3. Fill in the environment files

Start from `deploy/env/api.env.example`. It already holds production's
domain values; fill in the rest:

| Variable | Production value |
|---|---|
| `APP_ENV` | `production` |
| `APP_BASE_URL`, `WEB_BASE_URL` | `https://carelog.id` |
| `COOKIE_DOMAIN` | empty |
| `DATABASE_URL` | `postgres://carelog_app:<password>@127.0.0.1:5432/carelog?sslmode=disable` |
| `REDIS_URL` | `redis://:<redis password>@127.0.0.1:6379/0` |
| `JWT_ED25519_SEED` | `head -c 32 /dev/urandom \| base64` |
| `HEALTH_DATA_KEYS` | `printf 'k1:%s\n' "$(head -c 32 /dev/urandom \| base64)"` |
| `SUPER_ADMIN_EMAILS` | the operators' emails only |
| `IMAGEKIT_*` | the production ImageKit account, separate from the dev one |
| `RESEND_API_KEY`, `RESEND_FROM` | production key; `CareLog <noreply@carelog.id>` |
| `GOOGLE_OAUTH_*` | production OAuth client |

Put copies of `JWT_ED25519_SEED`, `HEALTH_DATA_KEYS`, the Postgres and Redis
passwords, and the origin certificate key into the team password manager.
⚠️ A backup without `HEALTH_DATA_KEYS` restores everything except health
details, which stay unreadable for good.

`SUPPORT_WHATSAPP` in `/etc/carelog/web.env` sets the number shown on
"Lupa kata sandi?".

## 4. Backups

Every night at 02:00 WIB, `carelog-pg-backup` dumps the database, encrypts
the dump with [age](https://age-encryption.org) and uploads it to a private
Tencent COS bucket. The server holds only the age **public** key: it can
write backups but can't read them. The private key stays offline.

Recovery point: up to 24 hours of data can be lost. VPS snapshots narrow
that gap for disk failures, but not for a deleted or corrupted database.

### 4.1 Create the age key (on your laptop)

```bash
brew install age
age-keygen -o carelog-backup.key   # prints "Public key: age1..."
```

Store `carelog-backup.key` in the password manager, then delete the file.
Keep the public key for `backup.env`.

### 4.2 Create the bucket and an upload-only key

1. COS → **Create bucket**: name `carelog-backup`, same region as the VPS,
   access **Private**.
2. Bucket → Basic Configuration → **Lifecycle**: delete objects with prefix
   `postgres/` 35 days after upload.
3. CAM → Users → **Create user** (programmatic access only), named
   `carelog-backup-writer`. Attach a custom policy that can upload to the
   prefix but can't read, list or delete:

   ```json
   {
     "version": "2.0",
     "statement": [{
       "effect": "allow",
       "action": [
         "name/cos:PutObject",
         "name/cos:HeadObject",
         "name/cos:InitiateMultipartUpload",
         "name/cos:UploadPart",
         "name/cos:CompleteMultipartUpload",
         "name/cos:AbortMultipartUpload",
         "name/cos:ListParts"
       ],
       "resource": ["qcs::cos:<region>:uid/<APPID>:<bucket>-<APPID>/postgres/*"]
     }]
   }
   ```

   A stolen server key then can't delete old backups.
4. Save the user's SecretId and SecretKey.

### 4.3 Install on the server

```bash
apt install -y age rclone

cat >/etc/carelog/rclone.conf <<'EOF'
[cos]
type = s3
provider = TencentCOS
access_key_id = <SecretId>
secret_access_key = <SecretKey>
endpoint = cos.<region>.myqcloud.com
acl = default
EOF

cd /tmp/carelog-deploy
cp env/backup.env.example /etc/carelog/backup.env   # set AGE_RECIPIENT and RCLONE_REMOTE
chmod 600 /etc/carelog/rclone.conf /etc/carelog/backup.env
install -m 755 backup/carelog-pg-backup.sh /usr/local/bin/carelog-pg-backup
cp systemd/carelog-pg-backup.service systemd/carelog-pg-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now carelog-pg-backup.timer
```

Run it once by hand and check that the file shows up in the COS console:

```bash
systemctl start carelog-pg-backup
journalctl -u carelog-pg-backup -n 20
systemctl list-timers carelog-pg-backup.timer
```

To get an alert when a night is missed, create a daily check on
healthchecks.io (or a similar service) and set its ping URL as
`HEARTBEAT_URL` in `backup.env`.

## 5. Restore drill

Run this once before launch and then monthly. The private key never touches
the server, and the decrypted dump never touches a disk:

```bash
# On your laptop: download one backup from the COS console, then
age -d -i carelog-backup.key carelog-<stamp>.dump.age \
  | ssh ubuntu@<prod-ip> 'sudo -u postgres createdb carelog_restore_test && sudo -u postgres pg_restore --no-owner --dbname=carelog_restore_test'

# On the server: compare row counts, then drop the copy
sudo -u postgres psql carelog_restore_test -c 'SELECT count(*) FROM users;'
sudo -u postgres dropdb carelog_restore_test
```

Don't restore into a database on your laptop or the development server: the
dump holds personal data.

**Full disaster recovery** (the VPS is gone):

1. Create a new VPS and follow sections 1–3 with the secrets from the password
   manager. Use the **same** `HEALTH_DATA_KEYS` and `JWT_ED25519_SEED`.
2. Restore the latest backup into the empty `carelog` database, piping it as
   above:
   `pg_restore --no-owner --role=carelog_app --dbname=carelog`.
3. Point the Cloudflare `A` record and the `DEPLOY_HOST` and
   `DEPLOY_KNOWN_HOSTS` secrets at the new IP, then run **Deploy**. Migrations
   that are already applied are skipped.

## 6. Connect GitHub

Create the `production` environment with the four `DEPLOY_*` secrets
([deploy.md step 6](deploy.md#6-connect-github)). Under the environment's
**Deployment protection rules**:

- **Required reviewers:** yourself, so every deploy waits for an approval.
- **Deployment branches:** selected branches → `main` only.

## 7. External services

- **Resend:** add `carelog.id` as a sending domain, and add the records it
  gives you in Cloudflare as **DNS only**. Wait for "Verified" before launch.
- **ImageKit:** use a production account, separate from the dev one.
- **Google OAuth:** in the production client, add `https://carelog.id` as an
  authorized JavaScript origin. Publish the OAuth consent screen.
- **Uptime monitoring:** an HTTP check on `https://carelog.id/readyz` every
  minute (UptimeRobot, Better Stack, or similar) that alerts the team.

## Go-live checklist

- [ ] `https://carelog.id/readyz` returns 200; `https://www.carelog.id`
      redirects to the apex.
- [ ] `curl -kI https://<prod-ip>` from your laptop times out (443 is open to
      Cloudflare only).
- [ ] `/var/log/caddy/carelog.log` shows real visitor IPs in
      `request.client_ip`, not Cloudflare ones.
- [ ] Sign-in by email works; the magic link points at `https://carelog.id`.
- [ ] A photo upload lands in the production ImageKit account.
- [ ] A backup ran, appears in COS, and the [restore drill](#5-restore-drill)
      passed.
- [ ] Secrets are in the password manager, including `HEALTH_DATA_KEYS` and
      the age private key.
- [ ] The uptime check and the backup heartbeat alert someone.
- [ ] The `production` environment requires an approval.
