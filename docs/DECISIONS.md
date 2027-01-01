# Engineering Decisions (`docs/DECISIONS.md`)

## 1. Exact Minimax Policy State Key Representation
- **Constraint:** Budget ≤ 6, up to 10 inspections, exact optimality required with no heuristic pruning.
- **Options:**
  1. Keep starter key (`next.length` + budget + remaining test ids) — fast, but **wrong** because different subsets of the same cardinality collide.
  2. Sort surviving world keys into a joined string — exact, but allocates large strings on every recursive call.
  3. Pack surviving world indices into a `BigInt` bitmask encoded as hex (`subsetMask`) alongside `credits`, `blankAvailable`, and remaining test ids — **chosen**.
- **Choice:** `BigInt` hex bitmask. On Flood (32 worlds), the entire state fits in 8 hex chars and exact DP solves in `12.96 ms` across `1,173` states.
- **What would change this:** If a folio ever had tens of thousands of surviving arrangements, we would switch to a `Uint32Array` key or canonical constraint-set key (the active nonblank readings rather than the surviving world set).

## 2. Archival Assumption: Blank Branch Probability & Patch Consumption
- **Constraint:** The exam paper specifies that a blank yields no constraint, still consumes cost and patches, occurs at most once per folio, and carries planning probability `0.20` with `0.80` divided proportionally among non-empty `yes`/`no` branches.
- **Options:**
  1. Skip blank readings when computing consumed patches (starter bug) — violates the paper's conservation rule.
  2. Treat blank as zero probability — ignores uncertainty about unreadable backing.
  3. Consume cost and patches on **all** readings including blank, and include the `0.20` blank branch whenever blank allowance remains — **chosen**.
- **Choice:** Strict adherence to the paper; verified independently in `scripts/verify.cjs` and regression test #12.
- **What would change this:** A revised examination specification changing the blank probability convention or patch conservation rule.

## 3. Seam Model Selection vs Test Generalisation
- **Constraint:** Split batches `1–75` (fit), `76–90` (dev selection), `91–120` (untouched final test). Refit chosen method on `1–90`.
- **Options:**
  1. Constant baseline (dev Brier `0.24509`).
  2. Logistic regression (`logit`, dev Brier `0.18483`, test Brier `0.15947`).
  3. Logistic with `ink*fibres` interaction and `gap^2` plus L2 (`logit-poly-2`, dev Brier `0.18476`, test Brier `0.16061`).
- **Choice:** Automated selection strictly on dev set `76–90` picked `logit-poly-2` (`0.18476` < `0.18483`). We preserved the shipped model as `data/model.logit-1.json` and recorded the exact test results honestly.
- **What would change this:** Multi-fold batch cross-validation across `1–90` would show `logit` is more parsimonious and matches the linear log-odds data-generating process (`0.15947` vs `0.16061` on test).

## 4. Cache Versioning & Idempotent Replay Storage
- **Constraint:** Two API replicas share Redis and PostgreSQL; a slow reader must not overwrite a newer committed view, and repeated command keys must return the *original* stored response without double-counting decisions.
- **Options:**
  1. Single cache key `folio:<id>` for both live and `?at=` reads (starter bug) — causes historical reads to corrupt live cache.
  2. Separate keys (`folio:<id>:live` wrapping `{version, data}`, and `folio:<id>:v:<cut>`) + storing `response` in the `decision` row inside the same DB transaction — **chosen**.
- **Choice:** Separate keys, validate `cut` before touching Redis, guard live cache writes against older versions, and return `prev.response` on exact command replay without incrementing `palimpsest_decisions_total`.
- **What would change this:** Extreme write concurrency on the same folio could justify a Redis Lua compare-and-set script for atomic versioned cache writes.
