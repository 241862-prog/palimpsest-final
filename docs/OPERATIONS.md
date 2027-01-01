# Operations Guide (`docs/OPERATIONS.md`)

## 1. Local Single-Process Launch (Verified)
```powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
npm.cmd start
```
Open `http://127.0.0.1:3000/`. Local passwords: `curator-local`, `examiner-local`, `historian-local`.

For **The Ash Copy**:
```powershell
$env:COLLECTION="ash"; $env:DB_FILE="ash.sqlite"; npm.cmd start
```

## 2. Multi-Replica Docker Compose Launch (Verified Live)
```powershell
node scripts/setup.cjs
docker build -t palimpsest:local .
$env:EDGE_PORT="8088"   # Optional on Windows if 8080 is reserved; defaults to 8080
docker compose up --no-build -d --wait
docker compose ps
```
- NGINX load balancer: `http://127.0.0.1:8088/` (or `:8080` by default)
- Grafana: `http://127.0.0.1:3100/` (`admin` / `GRAFANA_PASSWORD` from `.env`)
- Prometheus: `http://127.0.0.1:9090/` (rules in `ops/alerts.yml`)

## 3. Full Stack Verification Script (Verified Live)
```powershell
$env:BASE_URL="http://127.0.0.1:8088"
node --env-file=.env ops/verify-stack.cjs
```
Produces `evidence/compose-verification.json` testing:
- 50/50 replica distribution (`ab0aaeb6a5c0`: `20`, `2834adbc43e9`: `20`)
- Redis cold/warm/invalidated/historical reads (`folio:<id>:live` + `folio:<id>:v:0`)
- PostgreSQL append-only trigger (`UPDATE` and `DELETE` blocked)
- Two-connection `pg_advisory_xact_lock` + `lock_timeout='500ms'` error
- `EXPLAIN ANALYZE` on 4,000 synthetic decision rows (`Bitmap Index Scan on idx_decision_folio_version`, `0.862 ms`)
- `pg_dump` backup (`491,010` bytes) → restore into `evidence_restore` → `replay.cjs` agreement
- Redis-down fallback (`docker compose stop cache`, reads `200`, writes `201`)

## 4. Healthy & Lost-Replica Load Tests (Verified Live)
```powershell
$env:BASE_URL="http://127.0.0.1:8088"
node --env-file=.env scripts/load.cjs
docker compose stop west
node --env-file=.env scripts/load.cjs
docker compose start west
```
Results recorded in `evidence/load-compose-healthy.json`, `evidence/load-compose-lost-replica.json`, and `docs/INCIDENT.md`.

## 5. Rollback
`ops/release.sh` tracks the previously active immutable image digest in `$RELEASE_DIR/active`. If health check or rehearsal fails on a new release, it automatically re-deploys `$previous` with `docker compose -p palimpsest up -d --no-build --wait`. Source rollback: `git checkout baseline`.
