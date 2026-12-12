# Deployment Overview

This section covers production hosting, the Electron overlay release pipeline, packaging, and local development environment setup.

---

## Production Infrastructure

| Concern | Detail |
|---------|--------|
| Hosting | Read-only verification on 2026-11-03 found healthy Prod on **Mothership**, with Hostinger stopped as standby; see the [current release assessment](hud-bridge-release-readiness-20261103.md). The [production-return plan](return-production-to-mothership.md) retains the earlier migration procedure. |
| Public URL | `https://falloutchatmod.com` |
| Edge | **Cloudflare Tunnel** (`cloudflared` → backend container, port 7676) |
| Reverse proxy | **Not Traefik** — the Cloudflare Tunnel is the only ingress; `traefik.enable=false` is set on the backend service label |
| Auto-deploy | Verify the authoritative host and its current deployment fences before any promotion. Hostinger's workflow requires repository/local gates; never enable competing hosts' deployment triggers. See the return plan. |
| Monitoring | Uptime Kuma |
| Backups | Inventory and verify the authoritative host's backup jobs and complete restore coverage; earlier Hostinger snapshots or a configured Dokploy S3 job alone do not prove recovery of the current Mothership stack |

### Services (docker-compose.yml)

| Container | Image | Role |
|-----------|-------|------|
| `postgres` | `timescale/timescaledb:latest-pg15` | Primary database |
| `redis` | `redis:7-alpine` | Session store + rate-limit counters |
| `minio` | `minio/minio:latest` | Object storage (internal only, port 9700) |
| `backend` | Custom (`backend/Dockerfile`) | API + WebSocket + Discord bot + static SPA |

The backend serves the compiled admin dashboard SPA same-origin (baked into the Docker image via a `dashboard-builder` stage). No separate dashboard container is deployed.

The live Mothership return stack publishes its origin on loopback
`127.0.0.1:27677`; public ingress remains the Cloudflare Tunnel. Older manifests
may use only `dokploy-network`; inspect the active stack before using a runbook.

### Standby / Failover

The current [production-return plan](return-production-to-mothership.md) covers
code integration, validation on Hostinger, fresh-state restoration onto Mothership
and a 48-hour hold before Hostinger power-off. It identifies unresolved freeze/drain,
native acceptance, edge-control and restore/timing gates. Do not execute a Prod
push while dormant Mothership auto-deploy can start a second writer.

For temporary laptop cutovers, use the isolated, fail-closed manifest in
[`deploy/laptop-cutover/`](../../deploy/laptop-cutover/README.md). Dev and
Production use separate Compose project names, localhost origin ports, secrets,
backups, checkpoints, and Docker volumes. The laptop manifest does not use the
local-development override or the VPS-only `dokploy-network`; its tunnel
connector is isolated behind an opt-in Compose `edge` profile so edge movement
remains an explicitly approved step.

While laptop Dev is authoritative, `.github/workflows/deploy-laptop-dev.yml`
provides Dokploy-equivalent auto-deployment for pushes to `dev`. It requires both
the repository variable `LAPTOP_DEV_AUTODEPLOY=true` and the laptop-local
`CUTOVER_ACTIVE` marker, uses a dedicated Windows runner label, updates only the
backend, health-checks it, and rolls back the image on failure. Disable the
repository variable and remove the marker before Dev failback.
Hosted and laptop auto-deploy must never be enabled together: turn off Dokploy
Compose auto-deploy before enabling the laptop variable, and restore the reverse
state only after hosted Dev has passed failback validation. Dokploy's displayed
`composeStatus` is deployment history, not proof of live container state; use SSH
Manager to verify the authoritative writer and connector set.

`dokploy-standby.yml` defines a `backend-standby` service that polls the primary backend at `$PRIMARY_URL/api/health`. When the primary is down it starts its own `node dist/server.js` process; when the primary recovers it kills it. The standby connects to the same Postgres and Redis over the shared Docker network. An Nginx config (`backend/infra/failover.conf`) shows the intended upstream pool:

```
upstream backend_pool {
    server backend:7676 max_fails=2 fail_timeout=10s;
    server backend-standby:7677 backup;
}
```

The standby stack is deployed once manually as a separate Dokploy compose service; it is not rebuilt on every push.

> **Warning — schema-dropping migrations:** because the standby is not rebuilt on push, any migration that drops or renames database objects (e.g. removing the `client_metrics` telemetry table) requires a **manual rebuild and redeploy of the standby** before it is put into service. Failing to do so means the standby would start on failover running stale code that references dropped tables. The standby is not currently active, but this step is required whenever it is brought online after such a migration.

### Cloudflare Tunnel Rollback

If the tunnel goes down:
1. Point the `falloutchatmod.com` DNS A record to the origin VPS IP.
2. Re-enable the Traefik router in Dokploy (`traefik.enable=true` + an explicit `Host` router).
3. CF credentials live at `~/.config/fcm/cf.env`; restart `cloudflared` with that token to restore.

---

## Backend-only vs. Overlay Releases

**Backend / dashboard changes** — the authoritative host's enabled deployment
trigger handles `prod` pushes. During the production return, fence both hosts'
triggers and deploy only the accepted revision through the recorded procedure.
No client release is needed for backend/dashboard-only changes.

> **Promote `dev` → `prod` with a merge commit — never squash or rebase that PR.** Feature PRs are
> squash-merged into `dev` (fine), but the `dev` → `prod` promotion PR **must** be merged as a *merge
> commit* (`gh pr merge <n> --merge`). Squashing/rebasing the promotion replays every change as a *new*
> commit SHA on `prod`, so `prod` and `dev` end up with byte-identical content but divergent histories —
> both branches then perpetually report as ahead/behind each other (git compares SHAs, not file content).
> `prod` is a protected branch (no force-push); the sole code owner is also the author, so use
> `gh pr merge <n> --merge --admin` to bypass the self-approval requirement.

> **Before promoting: the backend fails closed on unset MinIO config in production.** The startup
> guard (`collectMinioProductionErrors` in `backend/src/config/environment.ts`) calls `process.exit(1)`
> if `MINIO_ENDPOINT`, `MINIO_BUCKET`, or `MINIO_PUBLIC_URL` is unset (or `MINIO_ENDPOINT` is left at the
> Docker default `http://minio:9700`, or the root user/password are at their dev defaults). `MINIO_ENDPOINT`
> is the server-side, Docker-internal S3 endpoint; `MINIO_PUBLIC_URL` is the browser-reachable URL. Confirm
> the prod `.env` defines all three before the next `dev` → `prod` promotion, or the backend will refuse to
> boot. (`MINIO_BUCKET` may be any non-empty name, including `avatars`.)

> **Persistent supporter-tier configuration:** Prod's backend environment comes from the rendered
> runtime file `/etc/dokploy/compose/fcm-return-prod-20261030/files/autodeploy-runtime.json`
> (`services.backend.environment`, an array of `KEY=value` strings; root-only, mode 0600). The
> Dokploy Compose command runs `compose --env-file /dev/null ... -f <that file> up ... backend`, so
> the Dokploy saved Environment and the checkout's `.env` are not read for these keys. The file must
> contain `SUPPORTER_TIER_ENABLED` (explicitly `true` or `false`), `SUPPORTER_ROLE_ID`, and
> `OVERSEER_CIRCLE_ROLE_ID`. Edit it in place (back it up first, keep ownership and mode); the
> running container keeps its old values until the next deploy recreates it. The backend refuses to
> boot when the switch is missing or malformed, preventing a deploy from silently hiding existing
> supporter cosmetics and entitlements.

**Electron overlay changes** — require a full packaging and publish pipeline. See [releasing-the-overlay.md](releasing-the-overlay.md).

---

## Documents in This Section

| File | Contents |
|------|----------|
| [dependency-integration-20261104.md](dependency-integration-20261104.md) | Remaining PR integration, backend maintenance fixes, security audit scope and MSI native acceptance |
| [dependency-integration-20261103.md](dependency-integration-20261103.md) | Combined pre-release dependency updates, compatibility checks and Dev integration status |
| [hud-bridge-release-readiness-20261103.md](hud-bridge-release-readiness-20261103.md) | Current HUD/bridge release delta, desktop compatibility, validation and remaining publication gates |
| [local-dev.md](local-dev.md) | Local stack setup, dev port map, per-platform instructions |
| [hosted-dev-environment.md](hosted-dev-environment.md) | Isolated hosted dev stack for contributors: sanitizing seed pipeline, secure remote DB/object-store access, dev Discord |
| [qa-builds.md](qa-builds.md) | QA-tester builds: the dev-guild QA role gate + golden-build lock, and the build / bless / distribute / retire runbook (Linux `dist:qa` + the Build Windows QA runner workflow) |
| [releasing-the-overlay.md](releasing-the-overlay.md) | Full Electron release pipeline, step by step |
| [packaging.md](packaging.md) | What each `Packaging/` script does |
| [qc2-package-contract.md](qc2-package-contract.md) | FCM ZIP compatibility contract and release checks for the Quick Configuration 2 fork |
| [code-signing.md](code-signing.md) | AV / SmartScreen situation; Azure Trusted Signing path |
| [secret-rotation-runbook.md](secret-rotation-runbook.md) | Procedure for rotating a DB credential (consistent backup + minimal downtime) and scrubbing secrets from git history |
| [return-production-to-mothership.md](return-production-to-mothership.md) | Code promotion and Hostinger → Mothership return: readiness gates, write freeze/drain, complete state transfer, rollback and 48-hour retirement hold |
| [discord-scheduled-events.md](discord-scheduled-events.md) | Production configuration, permissions, validation, and smoke test for Discord Scheduled Event mirroring |

### Related docs

- Overlay internals: `../overlay/README.md`
- Update notification runbook: `../overlay/auto-update.md`
- Code signing detail: `../CODE-SIGNING.md` and `../AZURE-CODE-SIGNING-SETUP.md`
- [supporter-tier-dev-setup.md](supporter-tier-dev-setup.md) — enabling the supporter cosmetics tier on the hosted dev environment (roles, privileged intent, env, test matrix)
