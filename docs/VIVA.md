# Viva Defence Guide (`docs/VIVA.md`)

Short, simple English answers for explaining every part of **Palimpsest**:

## 1. Path of a Click from Browser to Journal Row
1. The curator clicks **Use T4** in `web/main.jsx`.
2. `send()` calls `POST /api/folio/<id>` with `{ key, version, action: "authorise", test: "T4" }` and the Bearer JWT.
3. In `src/main.ts`, the `Session` guard verifies the JWT and sets `req.actor = "curator"`. `ValidationPipe` validates the `Command` DTO and rejects unknown fields.
4. `Ledger.apply()` (`src/store.ts`) opens a single database transaction:
   - Sets `lock_timeout = '3000ms'`.
   - Acquires `pg_advisory_xact_lock(hashtext(id))` (serializes even when no folio row exists yet!).
   - Locks the folio row (`pessimistic_write`).
   - Checks idempotency by `(folio, key)`.
   - Calls `decide()` (`src/folio.ts`), which checks role, action fields, version, Conflict suspension, and patch/budget availability.
   - Saves the new `folio` state AND inserts the append-only `decision` row (including original `response`, `modelVersion`, and `collectionHash`) in the **same transaction**.
5. After commit, increments `palimpsest_decisions_total` (only if not a replay!) and deletes `folio:<id>:live` in Redis.

## 2. Why `before` Was Broken and How Disputed Boxes Work
- Starter used `rows.flat().findIndex(...)`, so any fragment in Dawn appeared "before" every fragment in Dusk. Fixed by requiring `aRow === bRow && aCol < bCol`.
- Starter counted *cards* that disagreed. The paper says count **distinct boxes**: if two cards in box `Ochre` disagree, that counts as **1** disputed box.

## 3. Exact Minimax Policy on The Flood Depositions
- Every surviving physical arrangement is either a denial (`Q` and `N` on the same row) or an affirmation. Opposing pairs = `D × A`.
- At opening: `32` physical arrangements (`4` distinct transcriptions), `16` denials, `16` affirmations, `256` pairs.
- For each affordable legal test, we branch on `yes`, `no` (omitting empty branches), and `blank` (if unused, probability `0.20`; remaining `0.80` split proportionally between `yes`/`no`).
- We also evaluate `STOP` (`worst = D×A`, `expected = D×A`, `expectedCost = 0`).
- We minimize `(worst, expected, expectedCost)`, breaking ties by `STOP` first, then ascending test id.
- Result on Flood opening: **`T6`** (worst `6`, expected `0.384`, expected cost `3.470`, `1,173` states in `12.96 ms`). Cheapest-legal baseline picks **`T3`**.

## 4. Why a Blank Reading Still Consumes Patches
- Physical conservation: attempting an inspection damages/consumes its backing patch even if no ink could be read. A blank imposes no constraint on surviving arrangements, sets `blankAvailable = false`, deducts cost, and marks its patches consumed.

## 5. How The Ash Copy Appeal Works
- Opening `ash.json`, recording `L1=yes`, `L2=yes`, `L3=no` produces **`Conflict`** (0 surviving arrangements).
- While in `Conflict`, new `authorise` commands are rejected (`409`), even though `L4` is unused.
- The examiner can still `revise` an existing non-blank reading (`L3` from `no` to `yes`) with a non-empty reason. No credits or patches are consumed. Revision increments to `2`, history preserves both readings, and prior versions (`?at=7`) still reproduce the exact conflict state!

## 6. Cache Keys, Idempotency & Lock Order
- **Cache keys:** `folio:<id>:live` (wraps `{version, data}`, refuses to overwrite a newer version with an older one) and `folio:<id>:v:<cut>` (historical, validated *before* checking Redis).
- **Idempotency:** Compare `actor` + canonical `(action, version, test, answer, reason)`. Exact match returns the **original stored response** from `decision.response` without incrementing `palimpsest_decisions_total`. Different payload returns `409 Conflict`.
- **Lock order:** `lock_timeout` → `pg_advisory_xact_lock(hashtext(folio))` → `SELECT ... FOR UPDATE` on `folio`. Unrelated folios hash to different advisory locks and run concurrently!

## 7. Independent Proof Verification & Tampering
- `scripts/verify.cjs` imports nothing from `dist/evidence` or `dist/folio`. It re-enumerates legal arrangements, checks verdict/counts/witnesses, checks minimal support/MUS/MCS optimality, and re-solves minimax policy independently.
- Changing any claimed verdict or optimal action causes `verify.cjs` to exit non-zero and print the exact first rejected claim.

## 8. Seam Model Split & Invariance
- Batches `1–75` fit, `76–90` dev selection, `91–120` untouched final test.
- Fixed the starter's `gap / 20` vs `/ 25` mismatch.
- Changing the ranking model changes **weights** (`49.74%` vs `49.83%` vs `50.00%`), NOT the surviving physical counts (`32`), transcriptions (`4`), or verdict (`Disputed`).
