# Incident Report (`docs/INCIDENT.md`)

## Live Lost-Replica Exercise (Docker Compose Multi-Replica)
All data comes from real runs captured in `evidence/`:
- `evidence/load-compose-healthy.json`
- `evidence/load-compose-lost-replica.json`
- `evidence/prometheus-alert-firing.json`
- `evidence/prometheus-targets-degraded.json`
- `evidence/prometheus-targets-recovered.json`

### Comparison Table (`100` warm-up, `1,000` ops, `20` clients, seed `20270101`)
| Metric | Healthy (2 Replicas) | Lost Replica (`west` Stopped) |
|---|---|---|
| Elapsed time | `1.759 s` | `3.121 s` |
| Throughput | **`568.39 ops/sec`** | **`320.45 ops/sec`** |
| Reads OK / Decisions OK | `793` / `120` | `793` / `120` |
| Deliberate conflicts (`409`) | `87` | `87` |
| Unexpected failures / errors | **`0` / `0`** | **`0` / `0`** |
| Read p50 / p95 | `21.31 ms` / **`52.69 ms`** | `8.27 ms` / **`18.01 ms`** |
| Write p50 / p95 | `74.81 ms` / `166.79 ms` | `27.05 ms` / `125.31 ms` |
| Requests by replica (`X-Node`) | `ab0aaeb6a5c0`: `499`, `2834adbc43e9`: `501` | `2834adbc43e9`: `1000` |
| Journal reconciliation sample | `20 / 20` (`0` missing) | `20 / 20` (`0` missing) |

### Observed Alert & Recovery
- **Symptom:** Stopping `west` removed redundancy; 100% of traffic shifted automatically to `east` (`2834adbc43e9`) via NGINX upstream failover with zero unexpected errors.
- **Alert detected (`evidence/prometheus-alert-firing.json`):** `PalimpsestReplicaDown` triggered on `west:3000` (`state: "pending"`, summary: *"Palimpsest API replica west:3000 is down"*).
- **Corrective action:** Restarted `west` with `docker compose start west`.
- **Recovery check (`evidence/prometheus-targets-recovered.json`):** Both `http://east:3000/metrics` and `http://west:3000/metrics` returned `health: "up"`.

## Real Bugs Found & Fixed During Deployment
1. **Concurrent replica startup migration race (`src/store.ts`):** When `east` and `west` booted simultaneously against a fresh PostgreSQL DB, TypeORM's `runMigrations()` failed on `west` with `23505: Key (typname, typnamespace)=(migrations, 2200) already exists.` Fixed by guarding `db.runMigrations()` with `pg_advisory_lock(73012026)` / `pg_advisory_unlock`.
2. **Prometheus config (`ops/prometheus.yml`):** Starter used `folio_name: palimpsest` instead of `job_name: palimpsest`. Fixed and mounted `ops/alerts.yml`.
3. **Grafana query labels (`ops/board.json`):** Starter used `folio="palimpsest"` instead of `job="palimpsest"`. Fixed and added traffic-by-replica, failure-rate, and cache-hit-ratio panels.
4. **Windows host port reservation (`compose.yaml`):** Host port `8080` was blocked by Windows permissions; made it configurable via `${EDGE_PORT:-8080}` (default `8080` preserved for Linux/CI; ran locally on `EDGE_PORT=8088`).
