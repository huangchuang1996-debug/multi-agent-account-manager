# Diehao Sync Server (`diehao-sync-server`)

Self-hosted, zero-knowledge multi-device sync backend for **Diehao (Multi-Agent Account Manager)**.
Supports user/device authentication, optimistic-locked encrypted snapshots, incremental encrypted event logs (group chats, direct chats, notes), WebSocket realtime push, and encrypted blob storage.

## Quick Start (Docker)

Hardened build: build the image locally from this source (`docker compose up -d --build`); do not pull a prebuilt author image. (The fork's prebuilt image, if published, is `ghcr.io/huangchuang1996-debug/diehao-sync-server` — verify provenance and hash before using it instead of the local build.)

```bash
cd sync-server
# First deploy only: allow the first (admin) registration, protected by an
# invite code. Register the admin immediately, then restart with
# ALLOW_REGISTER=false (the default) to close registration.
ALLOW_REGISTER=first_only INVITE_CODE='<strong-random-code>' docker compose up -d --build
```

> **Plaintext warning:** the server speaks plain HTTP. Compose binds
> `127.0.0.1:8787` by default — do not expose that port directly to the
> internet. For LAN/public access put Nginx / Caddy / Cloudflare Tunnel with
> HTTPS in front, and only then widen the bind address deliberately.
>
> **Registration race:** `ALLOW_REGISTER=first_only` means the *first* person
> to register becomes admin and registration then locks. On an exposed server
> a stranger can win that race before you. Registration therefore defaults
> to **off** (`false`): enable `first_only` (with `INVITE_CODE`) only for the
> first admin registration, then turn it back off.

## One-Click Deploy (Cloudflare Workers)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/huangchuang1996-debug/multi-agent-account-manager/tree/main/sync-server-cf)

After deploying, set `ALLOW_REGISTER` / `INVITE_CODE` in the Cloudflare Dashboard (`sync-server-cf/`): keep registration off except for the first admin registration (see the race warning above), and bind a custom domain as needed.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `BIND_ADDR` | `0.0.0.0:8787` | Listen address |
| `DATA_DIR` | `./data` | Directory for `sync.db` and `blobs/` |
| `ALLOW_REGISTER` | `false` (compose default) | `false` (closed, recommended), `first_only` (first registrant becomes admin, then auto-locks — enable only briefly for first setup), or `true` (open, not recommended) |
| `INVITE_CODE` | *(empty)* | Optional invite code required by `/v1/auth/register` |
| `MAX_SNAPSHOT_BYTES` | `16777216` | Maximum snapshot JSON size (16 MiB) |
| `MAX_BLOB_BYTES` | `20971520` | Maximum encrypted blob size (20 MiB) |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-For` for auth rate limiting from any peer. Only enable when the port is reachable **exclusively** through your reverse proxy, and configure the proxy to overwrite (not append) `X-Forwarded-For` |
| `TRUSTED_PROXIES` | *(empty)* | Comma-separated proxy IPs/CIDRs allowed to supply `X-Forwarded-For` (e.g. `127.0.0.1,172.16.0.0/12`). Preferred over `TRUST_PROXY`; takes precedence when set |

> **Behind an HTTPS reverse proxy**, set `TRUSTED_PROXIES` (or
> `TRUST_PROXY=true` for proxy-only deployments). Otherwise every
> member shares the proxy's IP in the login/register rate-limit
> buckets and one person's failed logins can lock out the team.
>
> **Quota cleanup:** per-team event/blob quotas evict the oldest
> entries automatically at the cap (rolling retention), and an admin
> can trim proactively with `POST /v1/team/cleanup`
> (`{"retainEvents": 50000, "retainBlobs": 5000}`, admin token).

## Team Mode （团队模式）

The same server doubles as the team account server for Diehao's team
mode. Data (snapshots, events, blobs, realtime push) is scoped by
team: every member of a team reads/writes the same shared data, while
`readonly` members can pull but never push.

### Deploy (self-hosted / LAN)

```bash
cd sync-server
docker compose up -d --build
```

- Compose binds `127.0.0.1:8787` by default (plaintext HTTP — never expose
  it directly to the internet). On a LAN, deliberately widen the bind in
  `docker-compose.yml` and members point the app's team server URL at
  `http://<host-lan-ip>:8787`; for public access put HTTPS (Nginx / Caddy /
  Cloudflare Tunnel) in front and use the `https://` URL. Plain `http://`
  is only accepted by the app for LAN / localhost addresses.
- Registration defaults to **off**. For first setup only, start once with
  `ALLOW_REGISTER=first_only` plus a strong `INVITE_CODE`: the **first
  person to register becomes the team admin** and public registration then
  closes automatically — on an exposed server that is a race a stranger can
  win, so register immediately and restart with `ALLOW_REGISTER=false`.

### Onboard members

1. The admin registers first (app: self-hosted sync / team settings),
   becoming admin of a new team.
2. The admin creates member accounts — in the app's team settings
   (which calls `POST /v1/team/members` with the admin's device
   token), or directly against the API. Each member gets a role
   (`admin` / `member` / `readonly`) and optional position ids
   （岗位， e.g. `director`, `reviewer`, `copy`, `xhs`).
3. Members enable team mode in the app, enter the **same server URL**,
   and log in with the username/password the admin created. They then
   share the team's synced data; project/position restrictions apply
   per member in the app.

### Team API (admin device token required)

| Endpoint | Description |
| --- | --- |
| `POST /v1/team/members` | Create member `{username, password, role, positions}` |
| `GET /v1/team/members` | List team members (role / disabled / positions) |
| `POST /v1/team/members/:id/disable` | Disable a member and revoke their devices |
| `POST /v1/team/members/:id/reset-password` | Reset password `{password}`, forces re-login |

`POST /v1/auth/login` and `/register` return `role`, `teamId` and
`positions` alongside the device token. Disabled accounts are
rejected at login and on every authenticated request. Existing
single-user databases migrate in place: the original user becomes
admin of a team whose id is their own user id, so previously synced
data becomes the team's shared data unchanged.
