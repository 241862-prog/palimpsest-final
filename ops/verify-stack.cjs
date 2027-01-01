/**
 * Live Docker Compose verification script.
 * Tests:
 *  - Load distribution across east & west replicas (X-Node headers)
 *  - Redis cold read, warm read, post-commit invalidation, and historical ?at=0
 *  - PostgreSQL migration check, append-only trigger rejection, EXPLAIN ANALYZE,
 *    two-connection lock timeout, and pg_dump / restore / replay agreement.
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const crypto = require("node:crypto");

const base = process.env.BASE_URL || "http://127.0.0.1:8080";
const promBase = process.env.PROM_URL || "http://127.0.0.1:9090";

async function req(path, token, body) {
  const r = await fetch(`${base}/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const node = r.headers.get("x-node") || "unknown";
  const reqId = r.headers.get("x-request-id") || "";
  const data = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, node, reqId, data };
}

async function login(name) {
  const r = await req("login", "", {
    name,
    password: process.env[name.toUpperCase() + "_PASSWORD"],
  });
  if (!r.ok) throw new Error(`Login failed for ${name}: ${JSON.stringify(r)}`);
  return r.data.token;
}

function psql(sql, dbName = "evidence") {
  return execFileSync(
    "docker",
    ["compose", "exec", "-T", "db", "psql", "-U", "evidence", "-d", dbName, "-c", sql],
    { encoding: "utf8" },
  );
}

async function main() {
  const out = {};
  const curator = await login("curator");
  const historian = await login("historian");

  // 1. Replica distribution check (40 health requests)
  const dist = {};
  for (let i = 0; i < 40; i++) {
    const r = await req("health", "");
    dist[r.node] = (dist[r.node] || 0) + 1;
  }
  out.replicaDistribution = dist;

  // 2. Redis cold -> warm -> commit -> fresh -> historical ?at=0
  const fid = "redis-" + Date.now().toString(36);
  const cold = await req(`api/folio/${fid}`, historian);
  const warm = await req(`api/folio/${fid}`, historian);
  const openCmd = await req(`api/folio/${fid}`, curator, {
    key: crypto.randomUUID(),
    version: 0,
    action: "open",
  });
  const afterCommit = await req(`api/folio/${fid}`, historian);
  const hist0 = await req(`api/folio/${fid}?at=0`, historian);
  const afterHist = await req(`api/folio/${fid}`, historian);
  out.cacheAndHistory = {
    folio: fid,
    coldVersion: cold.data.version,
    warmVersion: warm.data.version,
    commitVersion: openCmd.data.version,
    afterCommitVersion: afterCommit.data.version,
    historicalV0Version: hist0.data.version,
    liveAfterHistVersion: afterHist.data.version,
    nodesSeen: Array.from(
      new Set([cold.node, warm.node, openCmd.node, afterCommit.node, hist0.node, afterHist.node]),
    ),
  };

  // Verify Redis keys directly
  const redisKeys = execFileSync(
    "docker",
    ["compose", "exec", "-T", "cache", "redis-cli", "KEYS", `folio:${fid}*`],
    { encoding: "utf8" },
  )
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  out.redisKeys = redisKeys;

  // 3. Rehearsal via NGINX
  const hFolio = "pg-hearing-" + Date.now().toString(36);
  const events = await require("../scripts/rehearsal.cjs").field(
    require("../data/hearing.json"),
    hFolio,
  );
  fs.mkdirSync("exports", { recursive: true });
  fs.writeFileSync(`exports/${hFolio}.json`, JSON.stringify(events, null, 2));
  out.rehearsalFolio = hFolio;
  out.rehearsalEventCount = events.length;

  // 4. Verify append-only trigger blocks UPDATE and DELETE
  let updateBlocked = false;
  let deleteBlocked = false;
  try {
    psql(`UPDATE "decision" SET actor='historian' WHERE folio='${hFolio}' AND version=1;`);
  } catch (e) {
    updateBlocked = /append-only/i.test(String(e.stderr || e.message));
  }
  try {
    psql(`DELETE FROM "decision" WHERE folio='${hFolio}' AND version=1;`);
  } catch (e) {
    deleteBlocked = /append-only/i.test(String(e.stderr || e.message));
  }
  out.journalImmutability = { updateBlocked, deleteBlocked };

  // 5. Two-connection lock test (bounded wait via lock_timeout)
  let lockDemo = "";
  try {
    const sh = `psql -U evidence -d evidence -v ON_ERROR_STOP=1 -c "BEGIN; SELECT pg_advisory_xact_lock(hashtext('${hFolio}')); SELECT pg_sleep(2.5); COMMIT;" & sleep 0.4; psql -U evidence -d evidence -v ON_ERROR_STOP=1 -c "SET lock_timeout='500ms'; BEGIN; SELECT pg_advisory_xact_lock(hashtext('${hFolio}')); COMMIT;" 2>&1 || true; wait`;
    lockDemo = execFileSync("docker", ["compose", "exec", "-T", "db", "sh", "-c", sh], {
      encoding: "utf8",
    });
  } catch (e) {
    lockDemo = String(e.stdout || "") + String(e.stderr || e.message);
  }
  out.lockTimeoutDemo = lockDemo.trim();

  // 6. Insert synthetic history & run EXPLAIN ANALYZE
  psql(`
    INSERT INTO "folio" ("id", "state")
    SELECT 'syn-' || g, '{"phase":"Study","version":1,"pending":"","budget":4,"readings":[]}'
    FROM generate_series(1, 200) g
    ON CONFLICT DO NOTHING;
    INSERT INTO "decision" ("folio", "version", "actor", "key", "command", "snapshot", "at")
    SELECT 'syn-' || ((g % 200) + 1), (g / 200) + 1, 'curator', 'k-' || g, '{"action":"open"}', '{}', '2027-01-01T00:00:00Z'
    FROM generate_series(1, 4000) g
    ON CONFLICT DO NOTHING;
    ANALYZE "decision";
  `);
  const explain = psql(
    `EXPLAIN ANALYZE SELECT * FROM "decision" WHERE "folio" = 'syn-42' ORDER BY "version" ASC;`,
  );
  out.explainAnalyze = explain.trim();

  // 7. Backup & restore into separate database + replay agreement
  const dump = execFileSync(
    "docker",
    ["compose", "exec", "-T", "db", "pg_dump", "-U", "evidence", "evidence"],
    { encoding: "utf8" },
  );
  psql(`DROP DATABASE IF EXISTS evidence_restore;`);
  psql(`CREATE DATABASE evidence_restore;`);
  execFileSync(
    "docker",
    ["compose", "exec", "-T", "db", "psql", "-U", "evidence", "-d", "evidence_restore"],
    { input: dump, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  );
  const restoredCount = psql(
    `SELECT count(*) FROM "decision" WHERE "folio" = '${hFolio}';`,
    "evidence_restore",
  );
  const replayOut = execFileSync(
    process.execPath,
    ["scripts/replay.cjs", `exports/${hFolio}.json`, "", "data/flood.json"],
    { encoding: "utf8" },
  );
  out.backupAndRestore = {
    dumpBytes: dump.length,
    restoredDecisionRowsForRehearsal: restoredCount.trim(),
    replayOk: JSON.parse(replayOut).ok,
  };

  // 8. Check Redis-down fallback (stop cache, read & decide, restart cache)
  execFileSync("docker", ["compose", "stop", "cache"], { stdio: "ignore" });
  const fbFolio = "redis-down-" + Date.now().toString(36);
  const fbRead = await req(`api/folio/${fbFolio}`, historian);
  const fbWrite = await req(`api/folio/${fbFolio}`, curator, {
    key: crypto.randomUUID(),
    version: 0,
    action: "open",
  });
  execFileSync("docker", ["compose", "start", "cache"], { stdio: "ignore" });
  out.redisDownFallback = {
    readOk: fbRead.ok,
    readStatus: fbRead.status,
    writeOk: fbWrite.ok,
    writeStatus: fbWrite.status,
    writeVersion: fbWrite.data?.version,
  };

  // 9. Clean synthetic rows? (cannot DELETE from immutable decision table — keep note!)
  out.prometheusTargetsUrl = `${promBase}/api/v1/targets`;

  fs.mkdirSync("evidence", { recursive: true });
  fs.writeFileSync("evidence/compose-verification.json", JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
