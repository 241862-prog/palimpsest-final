const fs = require("node:fs");
const path = require("node:path");
const { buildCertificate } = require("../dist/evidence");
const { opening, decide } = require("../dist/folio");

// Usage: node scripts/certify.cjs [collectionPath] [eventsOrReadingsJson] [outPath]
const colPath = process.argv[2] || "data/flood.json";
const inputArg = process.argv[3];
const inputPath = !inputArg || inputArg === "-" ? null : inputArg;
const outPath = process.argv[4] || "evidence/certificate-flood.json";

const col = JSON.parse(fs.readFileSync(colPath, "utf8"));
let state = opening(col);
if (inputPath) {
  const data = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  if (Array.isArray(data) && data.length > 0 && data[0].command) {
    // Exported journal events
    for (const e of data) {
      state = decide(state, e.command, e.actor, col);
    }
  } else if (Array.isArray(data)) {
    // Direct readings list
    state.readings = data;
    state.phase = "Study";
  }
}

const folioId = inputPath
  ? path.basename(inputPath, ".json")
  : path.basename(colPath, ".json");
const cert = buildCertificate(folioId, state.version, state, col);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(cert, null, 2) + "\n");
console.log(
  JSON.stringify({
    outPath,
    verdict: cert.verdict,
    counts: cert.counts,
    preferred: cert.policy?.preferred?.decision ?? null,
  }),
);
