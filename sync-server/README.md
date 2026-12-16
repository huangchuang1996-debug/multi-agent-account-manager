# Diehao Sync Server (`diehao-sync-server`)

Self-hosted, zero-knowledge multi-device sync backend for **Diehao (Multi-Agent Account Manager)**.
Supports user/device authentication, optimistic-locked encrypted snapshots, incremental encrypted event logs (group chats, direct chats, notes), WebSocket realtime push, and encrypted blob storage.

## Quick Start (Docker)

Hardened build: build the image locally from this source (`docker compose up -d --build`); do not pull a prebuilt author image:

```bash
cd sync-server
docker compose up -d
```

Server listens on `http://0.0.0.0:8787` by default. Put Nginx / Caddy / Cloudflare Tunnel with HTTPS in front for public access.

## One-Click Deploy (Cloudflare Workers)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/huangchuang1996-debug/multi-agent-account-manager/tree/main/sync-server-cf)

After deploying, adjust `ALLOW_REGISTER` / `INVITE_CODE` or bind a custom domain in the Cloudflare Dashboard (`sync-server-cf/`).

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `BIND_ADDR` | `0.0.0.0:8787` | Listen address |
| `DATA_DIR` | `./data` | Directory for `sync.db` and `blobs/` |
| `ALLOW_REGISTER` | `first_only` | `first_only` (auto-lock after first user), `true`, or `false` |
| `INVITE_CODE` | *(empty)* | Optional invite code required by `/v1/auth/register` |
| `MAX_SNAPSHOT_BYTES` | `16777216` | Maximum snapshot JSON size (16 MiB) |
| `MAX_BLOB_BYTES` | `20971520` | Maximum encrypted blob size (20 MiB) |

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

- Default listen address is `0.0.0.0:8787`. On a LAN, members point
  the app's team server URL at `http://<host-lan-ip>:8787`; for public
  access put HTTPS (Nginx / Caddy / Cloudflare Tunnel) in front and
  use the `https://` URL. Plain `http://` is only accepted by the app
  for LAN / localhost addresses.
- Keep `ALLOW_REGISTER=first_only` (the default): the **first person
  to register becomes the team admin** and public registration then
  closes automatically. Set `INVITE_CODE` as well if the server is
  reachable before the admin registers.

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
