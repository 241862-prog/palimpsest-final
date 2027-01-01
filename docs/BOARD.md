# Agile Board & Definition of Done (`docs/BOARD.md`)

Ready-to-import board items (matching the exam's user-outcome format) for **GitHub Projects / Issues**.

## Definition of Done
A story moves to **Done** only when:
1. Implementation preserves existing public contracts and passes Prettier + TypeScript (`npm run check`).
2. Client and API build cleanly (`npm run build`).
3. Automated tests pass (`npm test`), including independent verification where applicable.
4. Changes are committed cleanly on top of the `baseline` tag with reproducible evidence in `evidence/`.
5. For deployment stories, the Docker Compose stack starts healthy and application-level checks pass.

## Board Items

| ID | User Outcome (Story) | Acceptance Criteria | Owner | Dependencies | Status | Commit / PR |
|---|---|---|---|---|---|---|
| PAL-1 | **Accurate joint reconstruction** — As a historian, I need both depositions reconstructed together with exact seam and legacy-box rules so no invalid reading survives. | `before` checks same row; `^`/`$` rejected internally; distinct disputed boxes counted; physical & transcription counts reported separately; input validated. | Student | baseline | **Done** | `59e15fe` |
| PAL-2 | **Exact inspection planning under uncertainty** — As a curator, I need the optimal next inspection accounting for blanks, shared patches, and budget so credits are never wasted. | Blank consumes patches & cost (`P=0.20`); `STOP` option; exact bitset memo key; `(worst, expected, expectedCost)` tie-break; matches independent solver; greedy comparison shown. | Student | PAL-1 | **Done** | `59e15fe` |
| PAL-3 | **Defensible proofs & appeals** — As a historian/examiner, I need verifiable proofs, minimal explanations, and immutable appeals so any finding can be challenged and reproduced. | `Affirmed`/`Denied`/`Disputed`/`Conflict` verdicts; minimal support & MUS/MCS; `verify.cjs` rejects tampered certs; no revising blank or same answer; `authorise` blocked in Conflict; ≤90-word museum label. | Student | PAL-1, PAL-2 | **Done** | `59e15fe` |
| PAL-4 | **Reproducible seam ranking model** — As a conservator, I need a properly split, versioned seam model matching the running API so rankings are trustworthy and explainable. | `gap/25` fixed; 1–75 fit / 76–90 dev / 91–120 test; 3 methods compared; 5 bands; `model.logit-1.json` kept; offline == service (`maxDiff=0`); constant invariance shown. | Student | PAL-1 | **Done** | `59e15fe` |
| PAL-5 | **Safe persistence, caching & idempotency** — As an operator, I need transactions, locks, versioned cache keys, and exact replay so concurrent desks never corrupt history. | Separate Redis keys (`live` + `:v:<cut>`); original response replayed without double-counting; `409` on key reuse with different payload; PG migration + `CHECK` + append-only trigger; `lock_timeout` + advisory lock. | Student | PAL-1 | **Done** | `59e15fe` |
| PAL-6 | **Responsive accessible console** — As any desk user, I need direct URL navigation to a folio/version, interactive evidence inspection, and clear error/expired states. | `?folio=&at=` preserved; pinned history frozen; non-colour badges; fragment tray & constraint inspector; draft-preserving check; allowance/omit preview; 390px/1366px responsive. | Student | PAL-2, PAL-3, PAL-5 | **Done** | `59e15fe` |
| PAL-7 | **Multi-replica Docker Compose deployment & alerts** — As an operator, I need 2 API replicas behind NGINX with PostgreSQL, Redis, Prometheus, and Grafana so redundancy and recovery are measured. | `prometheus.yml` `job_name` fix; `board.json` `job=` fix + replica/error/cache panels; `alerts.yml` firing check; Redis fallback; PG `EXPLAIN ANALYZE`, lock test, backup/restore; lost-replica load test. | Student | PAL-5 | **Done** | release commit |
| PAL-8 | **GitHub Actions CI/CD & clean submission ZIP** — As a reviewer, I need automated formatting, types, build, tests, audit, container scan, and a clean ZIP with PDF report. | `npm run check` passes; `release.yml` includes JUnit upload, `npm audit`, Trivy scan; `docs/REPORT.pdf` included; clean `ROLLNUMBER.zip` excludes creds/`node_modules`/`dist`/`public`/`.git`. | Student | PAL-7 | **Done (push pending)** | release commit |
