# AI Usage Record (`docs/AI_USAGE.md`)

## Assistance Used
- Used AI coding assistant (Antigravity) inside the local workspace to audit the starter repository against the actual exam paper PDF (`PALIMPSEST: The Word That Condemned a Queen`), refactor `src/evidence.ts`, `src/folio.ts`, `src/store.ts`, `src/main.ts`, `scripts/*`, `ops/*`, `web/*`, and write automated tests and documentation.

## Key Claims Checked & Verified Independently
1. **Defect discovery in starter:** Verified every bug directly by inspecting the source code (`gap / 20` vs `/ 25` in `src/evidence.ts` vs `scripts/train.cjs`; cross-row `before` in `holds()`; `rejected` counting cards instead of distinct boxes; `remaining()` ignoring blank readings; `recommend()` memo key using `next.length` and capping depth at 3; `ops/prometheus.yml` having `folio_name` instead of `job_name`).
2. **Exact minimax planner:** Verified against a completely separate implementation in `scripts/verify.cjs` (which does not import `dist/evidence` or `dist/folio`) on Flood, Ash, and seeded random synthetic folios.
3. **Independent proof verification:** Verified that `scripts/verify.cjs` accepts valid certificates (`evidence/verify-flood.json`) and rejects tampered ones (`evidence/verify-tampered.json`).
4. **Seam model evaluation:** Verified split isolation (`1–75` fit, `76–90` dev, `91–120` test) by running `node scripts/train.cjs` and `node scripts/evaluate.cjs`; confirmed `offlineVsServiceMaxDiff === 0`.
5. **API & concurrency guarantees:** Verified via live NestJS HTTP integration test (#32 in `tests/archive.test.cjs`), live rehearsals (`scripts/field.cjs` + `scripts/replay.cjs`), and load benchmark (`scripts/load.cjs`).
6. **Honesty check:** Unrun Docker Compose multi-replica steps, `EXPLAIN ANALYZE`, and Playwright E2E tests are explicitly marked **NOT RUN** with exact reproducible commands. No passwords, tokens, or private keys were recorded.
