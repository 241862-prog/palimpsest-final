# Incident Report (`docs/INCIDENT.md`)

## Status
- **Docker Compose multi-replica lost-replica drill:** **NOT RUN** during the 90-minute exam window. Commands to execute and capture evidence are documented in `docs/OPERATIONS.md`.
- **Single-process benchmark (`evidence/load-single.json`):** Ran cleanly with `0` unexpected failures, `0` errors, `readP95ms = 34.30 ms`, `writeP95ms = 304.26 ms`, `throughput = 341.57 ops/sec`, and `20/20` journal reconciliation.

## Pre-Existing Incidents Diagnosed in Starter Config
1. **Prometheus scrape job misconfiguration (`ops/prometheus.yml`)**
   - **Symptom:** Starter used `folio_name: palimpsest` instead of `job_name: palimpsest`, which causes Prometheus startup failure.
   - **Fix:** Renamed to `job_name: palimpsest` and added `rule_files: [/etc/prometheus/alerts.yml]`.
2. **Grafana query label mismatch (`ops/board.json`)**
   - **Symptom:** Panels 5 and 6 queried `up{folio="palimpsest"}` and `process_resident_memory_bytes{folio="palimpsest"}`, returning empty series.
   - **Fix:** Changed both to `job="palimpsest"` and added traffic-by-replica, HTTP failure rate, and cache hit ratio panels.
3. **Cache cross-contamination (`src/store.ts`)**
   - **Symptom:** Live and `?at=` historical reads shared Redis key `folio:<id>`, returning wrong versions.
   - **Fix:** Split into `folio:<id>:live` (version-guarded) and `folio:<id>:v:<cut>`, validating `cut` before reading Redis.
