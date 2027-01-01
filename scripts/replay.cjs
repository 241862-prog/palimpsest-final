const fs = require("node:fs");
const { opening, view, decide } = require("../dist/folio");

const file = process.argv[2];
if (!file) {
  console.error(
    "Usage: node scripts/replay.cjs <journal.json> [version] [collection.json]",
  );
  process.exit(1);
}
const events = JSON.parse(fs.readFileSync(file, "utf8"));
const col = process.argv[4]
  ? JSON.parse(fs.readFileSync(process.argv[4], "utf8"))
  : undefined;
const at = Number(process.argv[3] ?? events.length);
if (!Number.isInteger(at) || at < 0 || at > events.length) {
  throw new Error(
    `Unknown decision version ${at} (journal has ${events.length} events)`,
  );
}

let state = opening(col);
let earliestDivergence = null;
for (let i = 0; i < at; i++) {
  const e = events[i];
  if (e.version !== state.version + 1) {
    earliestDivergence = {
      index: i,
      expectedVersion: state.version + 1,
      actualVersion: e.version,
      reason: "Version sequence gap or reorder",
    };
    break;
  }
  state = decide(state, e.command, e.actor, col, undefined, e.at);
  if (e.snapshot) {
    const exp = JSON.stringify({
      phase: state.phase,
      version: state.version,
      pending: state.pending,
      budget: state.budget,
      readings: state.readings.map((r) => ({
        test: r.test,
        answer: r.answer,
        revision: r.revision,
      })),
    });
    const act = JSON.stringify({
      phase: e.snapshot.phase,
      version: e.snapshot.version,
      pending: e.snapshot.pending,
      budget: e.snapshot.budget,
      readings: (e.snapshot.readings || []).map((r) => ({
        test: r.test,
        answer: r.answer,
        revision: r.revision,
      })),
    });
    if (exp !== act) {
      earliestDivergence = {
        version: e.version,
        reason: "Recomputed state differs from stored journal snapshot",
        expected: JSON.parse(exp),
        actual: JSON.parse(act),
      };
      break;
    }
  }
}

const result = view(state, col);
if (earliestDivergence) {
  console.error(JSON.stringify({ ok: false, earliestDivergence }, null, 2));
  process.exitCode = 1;
} else {
  console.log(
    JSON.stringify(
      { ok: true, replayedVersion: state.version, ...result },
      null,
      2,
    ),
  );
}
