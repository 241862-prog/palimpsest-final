# Release Record (`docs/RELEASE_RECORD.md`)

## Revision & Provenance
- **Baseline tag:** `baseline` (`1dfe6be`) — untouched starter repository
- **Core feature commit:** `59e15fe`
- **CI workflow:** [.github/workflows/release.yml](file:///C:/Users/241865/Downloads/Final%20Exam%20FSWD%20Lab%20Section%20C%20Fall%202026%20Slot%202/Palimpsest/.github/workflows/release.yml)
  - Steps: `npm ci` → `npm run check` (Prettier + `tsc --noEmit`) → `npm run build` → `node --test` (JUnit artifact `test-results.xml`) → `npm audit --audit-level=high` → `docker build` → Trivy scan → Docker Compose live checks (`rehearsal.cjs` + `load.cjs`) → GHCR push with immutable digest (on `main`) → `ops/release.sh` with automatic rollback.
- **Formatting & type check:** `npm run check` passed (`All matched files use Prettier code style!` + `tsc --noEmit` 0 errors).
- **Dependency audit (`evidence/npm-audit.json`):** `0 critical`, `0 high`, `3 moderate`, `0 low`.
- **Automated tests (`evidence/test-results.txt`):** `32 / 32` passing (both locally on Node 26 and inside the Linux Docker build on Node 22).
- **Docker image built:** `palimpsest:local`
  - Manifest digest: `sha256:bb66af86840dd060a923b1382e258ad56105a5829decd39ff98b4496cb11b115`
  - Multi-replica startup fix verified: `pg_advisory_lock(73012026)` serializes TypeORM migrations across `east` and `west`.
- **Live Docker Compose verification (`evidence/compose-verification.json`):**
  - Replica distribution (40 reqs): `ab0aaeb6a5c0`: `20`, `2834adbc43e9`: `20`.
  - Redis keys verified: `folio:<id>:live` and `folio:<id>:v:0`.
  - Redis-down fallback: read `200`, write `201`.
  - PostgreSQL append-only trigger blocked both `UPDATE` and `DELETE`.
  - Lock timeout demo: `canceling statement due to lock timeout`.
  - `EXPLAIN ANALYZE` (4,000 rows): `Bitmap Index Scan on idx_decision_folio_version` (`0.862 ms`).
  - `pg_dump` (`491,010` bytes) → restored to `evidence_restore` → `replay.cjs` `ok: true`.
- **Load tests & alert:**
  - Healthy 2-replica (`evidence/load-compose-healthy.json`): `568.39 ops/sec`, `499 / 501` split, `readP95 = 52.69 ms`, `writeP95 = 166.79 ms`, `0` unexpected failures.
  - Lost replica (`evidence/load-compose-lost-replica.json`): `320.45 ops/sec`, `1000` on `east`, `readP95 = 18.01 ms`, `0` unexpected failures, `PalimpsestReplicaDown` triggered (`state: "pending"`), recovered to both `up`.

## Pushing to Your Private GitHub Repository
Local commits cannot be pushed without your GitHub credentials. Once you create an **empty private repository** on GitHub, run:

```powershell
cd "C:\Users\241865\Downloads\Final Exam FSWD Lab Section C Fall 2026 Slot 2\Palimpsest"
git branch -M main
git remote add origin https://github.com/<YOUR_USER>/<YOUR_PRIVATE_REPO>.git
git push -u origin main --tags
```

Then:
1. Open **Actions** on GitHub to confirm the `Archive` workflow passes on `main`.
2. Open **Projects / Issues** and paste the stories from `docs/BOARD.md` (with `PAL-1` through `PAL-8`).
3. Post the private repository URL and release commit/tag in the course channel.
4. For the GHCR `deploy` job, keep `ENABLE_RELEASE` unset unless you configure an isolated self-hosted Linux runner labelled `palimpsest` with `RELEASE_DIR` pointing to a private `.env`.

## Rollback Procedure
- Local image rollback is handled by `ops/release.sh`: it saves the previously active immutable image reference in `$RELEASE_DIR/active`. If `docker compose up --wait`, `nginx -s reload`, `/health`, or `rehearsal.cjs` fails, it automatically restores `$previous` and exits non-zero.
- Source rollback: `git checkout baseline` restores the untouched starter commit (`1dfe6be`).
