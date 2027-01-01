# Operations Guide (`docs/OPERATIONS.md`)

## 1. Local Single-Process Launch (Verified)
```bash
npm ci
npm run build
npm test
npm start
```
Open `http://127.0.0.1:3000/`. Local passwords: `curator-local`, `examiner-local`, `historian-local`.

For **The Ash Copy**:
```powershell
$env:COLLECTION="ash"; $env:DB_FILE="ash.sqlite"; npm start
```

## 2. Clean Multi-Replica Docker Compose Launch (NOT RUN in exam time box)
```bash
node scripts/setup.cjs
docker build -t palimpsest:local .
docker compose up --no-build -d --wait
docker compose ps
```
- NGINX load balancer: `http://127.0.0.1:8080/`
- Grafana: `http://127.0.0.1:3100/` (admin / `GRAFANA_PASSWORD` from `.env`)
- Prometheus: `http://127.0.0.1:9090/` (alerts configured in `ops/alerts.yml`)

## 3. Rehearsals, Certificates, Verification & Replay
```bash
node scripts/field.cjs data/hearing.json hearing-demo
node scripts/replay.cjs exports/hearing-demo.json "" data/flood.json
node scripts/certify.cjs data/flood.json exports/hearing-demo.json evidence/cert-hearing.json
node scripts/verify.cjs evidence/cert-hearing.json
```

## 4. Backup, Restore & Replay (PostgreSQL — NOT RUN)
```bash
docker compose exec -T db pg_dump -U evidence evidence > backup.sql
docker compose exec -T db psql -U evidence -d evidence < backup.sql
```
After restoring into a fresh database, export events from `GET /api/folio/<id>/events` and run `node scripts/replay.cjs <events.json> "" data/flood.json` to confirm agreement.

## 5. Lost-Replica Exercise & Alert Verification (NOT RUN)
```bash
BASE_URL=http://127.0.0.1:8080 node --env-file=.env scripts/load.cjs
docker compose stop west
BASE_URL=http://127.0.0.1:8080 node --env-file=.env scripts/load.cjs
docker compose start west
```
Check Prometheus alerts at `http://127.0.0.1:9090/alerts` for `PalimpsestReplicaDown`.

## 6. PostgreSQL `EXPLAIN ANALYZE` Command (NOT RUN)
```sql
EXPLAIN ANALYZE
SELECT * FROM "decision" WHERE "folio" = 'hearing-final' ORDER BY "version" ASC;
```

## 7. Rollback
`ops/release.sh` tracks the previously active immutable image digest in `$RELEASE_DIR/active`. If health check or rehearsal fails on a new release, it automatically re-deploys `$previous` with `docker compose -p palimpsest up -d --no-build --wait`.
