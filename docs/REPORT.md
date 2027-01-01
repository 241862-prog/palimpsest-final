# PALIMPSEST: Engineering Report & Marks Mapping

**Exam:** CS-301L Full Stack Web Development Lab — Final Exam Fall 2026 (Slot 2)  
**Problem:** *PALIMPSEST: The Word That Condemned a Queen* (150 Marks)  
**Baseline commit:** `baseline` tag (untouched starter repository)

## 1. Summary of Defects Found & Fixed

Every change was verified against the exam paper PDF and tested with automated checks (`32/32` passing in `tests/archive.test.cjs`).

1. **Seam model divisor mismatch (`src/evidence.ts`)**: `probability()` divided `gap` by `20` while `scripts/train.cjs` divided by `25`. Fixed to `gap / 25` and clamped probabilities to `[1e-9, 1 - 1e-9]` before taking logarithms.
2. **Cross-row `before` card rule (`src/evidence.ts`)**: `holds()` used `rows.flat().findIndex(...)`, wrongly returning `true` when `a` was in Dawn and `b` in Dusk. Fixed to require the same row and `aCol < bCol`.
3. **Exterior markers at internal seams (`src/evidence.ts`)**: `join()` now rejects `^` and `$` at internal seams.
4. **Disputed box counting (`src/evidence.ts`)**: Starter counted disagreeing *cards* instead of *distinct disputed boxes*. Fixed to count distinct box names and return disagreeing cards grouped by box.
5. **Missing transcription count & empty-pool crash (`src/evidence.ts`)**: Added `transcriptions` (distinct sentence pairs) and guarded `pool[0]` when `pool.length === 0`.
6. **Blank readings failed to consume patches (`src/evidence.ts`)**: `remaining()` skipped `blank` readings when computing consumed patches. Fixed so *all* recorded readings (including blank) consume their patches and cost.
7. **Inspection planner (`src/evidence.ts`)**: Replaced the starter's buggy heuristic (`next.length` memo collision, arbitrary `depth < 3` cap, unweighted mean, no `STOP` action) with an **exact minimax solver** using:
   - Exact surviving-world bitset (`BigInt` hex mask) + remaining budget + blank availability + remaining tests in memo key.
   - Probability model: `P(blank) = 0.20`, remaining `0.80` split proportionally by arrangement count (or `1.0` after blank).
   - Full comparison order: smallest `worst`, then `expected`, then `expectedCost`, with `1e-9` tolerance, `STOP` preceding identifiers on exact tie, then ascending test id.
   - Conflict suspends planning; settled states return `STOP` with zero cost.
   - Includes cheapest-legal baseline comparison (`greedy`).
8. **Proof, minimal explanations & independent verifier (`src/evidence.ts`, `scripts/certify.cjs`, `scripts/verify.cjs`)**:
   - Minimal support subset (for `Affirmed` / `Denied`), including empty-subset case, checked in ascending size & lexicographical order.
   - Minimal conflict core (`MUS`) and minimal withdrawal (`MCS`) for `Conflict`, distinguishing diagnosis from repair.
   - Museum label generator (≤ 90 words) separating textual wording from historical verdicts on the queen's conduct.
   - Completely independent `scripts/verify.cjs` (imports nothing from `dist/evidence` or `dist/folio`).
9. **State machine & validation (`src/folio.ts`)**:
   - Action-specific field validation (rejects fields that do not belong to the action with `400`).
   - Rejects revising a `blank` reading, unchanged answer, or blank reason (`400`).
   - Suspends new `authorise` commands during `Conflict` (`409`).
   - Records revision history (`answer`, `revision`, `reason`, `by`, `at`).
   - Enforces canonical full-command equality on idempotent keys (`sameCommand`).
10. **Persistence, cache safety & concurrency (`src/store.ts`, `src/main.ts`)**:
    - Separate Redis cache keys: `folio:<id>:live` (version-guarded `{version, data}`) and `folio:<id>:v:<cut>`. Validates `cut` *before* checking cache; invalid/future `?at=` returns `400`.
    - Stores original `response`, `modelVersion`, `collectionName`, and `collectionHash` on every journal row in the same transaction.
    - Exact idempotent replay returns the **original stored response** and does NOT increment `palimpsest_decisions_total`. Reused key with different actor or payload returns `409`.
    - PostgreSQL: `SET LOCAL lock_timeout = '3000ms'`, advisory lock then row lock (`pessimistic_write`), versioned TypeORM migration (`UpgradeDecisionAudit1700000000001`), `CHECK` constraints, and append-only trigger blocking `UPDATE`/`DELETE` on `decision`.
    - Consistent JSON error body `{statusCode, error, message, requestId}` and `503` when authoritative DB is down.
    - Added endpoints: `GET /api/folio/:id/explanation`, `GET /api/folio/:id/certificate`, `?allowance=` & multi-omit `?omit=` on `/analysis`, `?at=` & `?depth=` on `/plan`, validated `CheckDto` on `/check`.
11. **Observability bugs fixed (`ops/prometheus.yml`, `ops/board.json`, `ops/alerts.yml`)**:
    - Fixed `folio_name: palimpsest` → `job_name: palimpsest` in `ops/prometheus.yml`.
    - Fixed `up{folio="palimpsest"}` and `process_resident_memory_bytes{folio="palimpsest"}` → `job="palimpsest"` in `ops/board.json`.
    - Added Grafana panels for traffic by replica, HTTP failure rate, and cache hit ratio.
    - Added Prometheus alert rules in `ops/alerts.yml` (mounted in `compose.yaml`).
12. **React console (`web/main.jsx`, `web/style.css`)**:
    - URL-based folio & `?at=` history navigation preserved across tabs and 401 re-login.
    - Pinned historical views stay frozen (polling stops while pinned).
    - Interactive strip tiles, fragment tray inspector showing marks/slots/constraining cards & tests, manual arrangement checker preserving draft on refusal, read-only temporary allowance & withdrawal previews, museum label, expandable policy tree with greedy comparison, minimal explanation / MUS / MCS display, certificate export, print styles, non-colour-only badges (`[CHANGED]`, `[DENIES]`, `[AFFIRMS]`, `[PREVIEW]`).
    - Responsive CSS for 390px and 1366px.

## 2. Real Measured Results

### Seam Model (`scripts/train.cjs`, `scripts/evaluate.cjs`)
Shipped model preserved at `data/model.logit-1.json`. New split: batches **1–75** fit (1,350 rows), **76–90** dev selection (270 rows), **91–120** untouched final test (540 rows). Data hash: `0e30fd835e059124`.

| Method | Dev Brier (76–90) | Test Brier (91–120, n=540) |
|---|---|---|
| Constant (positive fraction) | `0.24509` | `0.24364` |
| Logistic (`logit`) | `0.18483` | `0.15947` |
| Logistic + interaction + `gap²` (`logit-poly-2`, selected) | **`0.18476`** | `0.16061` |
| Shipped `model.logit-1.json` | — | `0.15954` |

- **Offline vs service max probability difference:** `0` (exact match).
- **Test-set note:** `logit-poly-2` edged out `logit` on dev (by `0.00007`), then scored slightly worse on test (`0.16061` vs `0.15947`) due to minor overfitting of the extra interaction/quadratic terms.
- **5-band calibration (`logit-poly-2`, test 91–120):**
  - `[0.0, 0.2)`: n=143, pred `0.1098`, obs `0.0629`
  - `[0.2, 0.4)`: n=133, pred `0.2990`, obs `0.2782`
  - `[0.4, 0.6)`: n=106, pred `0.5004`, obs `0.5094`
  - `[0.6, 0.8)`: n=82, pred `0.7023`, obs `0.7317`
  - `[0.8, 1.0]`: n=76, pred `0.8897`, obs `0.8684`
- **Constant model invariance (Flood opening):** Under `logit-poly-2`, `logit-1`, and `constant-90`, verdict (`Disputed`), physical count (`32`), distinct transcriptions (`4`), denials (`16`), and affirmations (`16`) are all **invariant**. Only the denial weight changes (`0.4974`, `0.4983`, `0.5000`).
- **Strongest denial vs affirmation seam difference:** `D->N` vs `D->I` at Dawn col 3 (`Δ log(p) = -0.1459`).
- **Worst predicted test row:** batch 97 (`ink=17, fibres=47, gap=25, joined=1, p=0.0545, sqErr=0.8939`).

### Exact Policy & Independent Verification (`evidence/`)
- **Flood opening (`evidence/certificate-flood.json`):** `Disputed` (32 physical, 4 transcriptions, 16 denied, 16 affirmed, 256 pairs). Exact minimax prefers **`T6`** (worst `6`, expected `0.384`, expected cost `3.470`, `1,173` states in `12.96 ms`). Cheapest-legal baseline chooses **`T3`**.
- **Independent verifier (`evidence/verify-flood.json`):** `valid: true, legal: true, optimal: true`.
- **Tampered certificate (`evidence/verify-tampered.json`):** `valid: false, legal: false, optimal: false`. First rejected claim: `Verdict mismatch: claimed 'Affirmed', independently computed 'Disputed'`.
- **Flood hearing (`hearing-final`):** `Published` in 7 commands → `Affirmed` (4 physical, 1 transcription, 0 denied, 4 affirmed, 0 pairs, preferred `STOP`), independently verified `true`.
- **Ash appeal (`appeal-final`):** `Published` in 10 commands (including `L3` conflict → revision `no` → `yes`) → `Affirmed` (1 physical, 1 transcription, 0 denied, 1 affirmed, 0 pairs, preferred `STOP`), independently verified `true`.

### Workload Benchmark (`evidence/load-single.json`)
Single-process SQLite profile (`100` warm-up reads, `1,000` operations, `20` clients, seed `20270101`):
- Throughput: **`341.57 ops/sec`** (`2.928 s`)
- Reads OK: **`793`**, Decisions OK: **`120`**, Deliberate conflicts (`409`): **`87`**, Unexpected failures: **`0`**
- Read p50: **`9.79 ms`**, Read p95: **`34.30 ms`** (target `< 500 ms`)
- Write p50: **`212.87 ms`**, Write p95: **`304.26 ms`**
- Journal reconciliation sample: **`20/20`** reconciled, `0` missing.

## 3. Marks Mapping (150 Marks)

| Criterion | Marks | Status & Evidence |
|---|---|---|
| Responsive console & navigation | 14 | Done (`web/main.jsx`, `web/style.css`, 390px/1366px responsive, badges, tray inspector) |
| Interactive state & evidence views | 16 | Done (Redux thunks, Context, pinned history, draft-preserving check, allowance/omit preview) |
| Inspection planning | 20 | Done (`src/evidence.ts` exact minimax, `scripts/verify.cjs`, greedy comparison, `1,173` states) |
| Seam modelling | 12 | Done (`scripts/train.cjs`, `scripts/evaluate.cjs`, `data/model.json`, `data/model.logit-1.json`) |
| Reconstruction & proof | 14 | Done (distinct boxes, transcriptions, `before` fix, MUS/MCS, certificate & verifier, museum label) |
| API, security & data integrity | 20 | Done (DTOs, action validation, 400/401/403/409/503, idempotent original replay, cache keys, PG migration & trigger) |
| Distributed service operation | 14 | Config fixed (`ops/prometheus.yml`, `ops/board.json`, `ops/alerts.yml`); full Compose multi-replica run **NOT RUN** (see `docs/OPERATIONS.md`) |
| Testing & release engineering | 14 | `32/32` tests pass (`tests/archive.test.cjs`), build passes, Postman updated; Playwright E2E **NOT RUN** |
| Individual engineering practice | 6 | Done (`baseline` git tag, `DECISIONS.md`, `AI_USAGE.md`, `VIVA.md`) |
| Individual practical defence | 20 | Prepared (`docs/VIVA.md`) |

## 4. What Is NOT Run / Not Included
- **Multi-replica Docker Compose run (PostgreSQL + Redis + NGINX + Prometheus + Grafana):** Docker daemon is available, configs are fixed and ready, but the full stack pull/startup, alert trigger, `EXPLAIN ANALYZE`, and lost-replica run were **NOT RUN** in this time box. Commands are listed in `docs/OPERATIONS.md`.
- **Playwright browser E2E tests:** **NOT RUN** (not installed in `package.json`).
- **PDF export of this report:** Please print/export `docs/REPORT.md` to PDF if required by submission.
