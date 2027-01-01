const { login } = require("./rehearsal.cjs");
const base = process.env.BASE_URL || "http://127.0.0.1:3000";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function reqWithMeta(path, token, body) {
  const r = await fetch(base + "/" + path, {
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
  });
  const node = r.headers.get("x-node") || "unknown";
  let data = null;
  try {
    data = await r.json();
  } catch {
    data = null;
  }
  return { ok: r.ok, status: r.status, node, data };
}

function pctl(sorted, p) {
  if (!sorted.length) return null;
  return Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(2));
}

async function run() {
  const seed = Number(process.env.LOAD_SEED || 20270101);
  const totalOps = Number(process.env.LOAD_OPS || 1000);
  const warmupOps = Number(process.env.LOAD_WARMUP || 100);
  const clients = Number(process.env.LOAD_CLIENTS || 20);
  const minDecisions = Number(process.env.LOAD_DECISIONS || 120);
  const rng = mulberry32(seed);

  const tokens = {
    curator: await login("curator"),
    examiner: await login("examiner"),
    historian: await login("historian"),
  };

  // Warm-up reads
  for (let i = 0; i < warmupOps; i++) {
    await reqWithMeta("api/folio/load-warm", tokens.historian);
  }

  // Build workload queue: >= minDecisions on independent folios + reads
  const tag = Date.now().toString(36);
  const tasks = [];
  for (let i = 0; i < minDecisions; i++) {
    tasks.push({
      kind: "decision",
      folio: `ld-${tag}-${i}`,
      key: `open-${tag}-${i}`,
      action: "open",
      version: 0,
      role: "curator",
    });
  }
  while (tasks.length < totalOps) {
    const r = rng();
    if (r < 0.7) {
      tasks.push({ kind: "read", folio: `load-warm`, role: "historian" });
    } else if (r < 0.9) {
      const idx = Math.floor(rng() * Math.min(20, minDecisions));
      tasks.push({
        kind: "read",
        folio: `ld-${tag}-${idx}`,
        role: "historian",
      });
    } else {
      tasks.push({
        kind: "conflict",
        folio: "load-warm",
        key: `cf-${tag}-${tasks.length}`,
        action: "publish",
        version: 999,
        role: "historian",
      });
    }
  }
  // Deterministic Fisher-Yates shuffle
  for (let i = tasks.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [tasks[i], tasks[j]] = [tasks[j], tasks[i]];
  }

  let cursor = 0;
  const readTimes = [];
  const writeTimes = [];
  const byNode = {};
  const acceptedKeys = [];
  let errors = 0;
  let conflicts = 0;
  let unexpectedFailures = 0;

  const startAll = performance.now();
  await Promise.all(
    Array.from({ length: clients }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= tasks.length) break;
        const t = tasks[idx];
        const t0 = performance.now();
        try {
          let res;
          if (t.kind === "read") {
            res = await reqWithMeta("api/folio/" + t.folio, tokens[t.role]);
          } else {
            res = await reqWithMeta("api/folio/" + t.folio, tokens[t.role], {
              key: t.key,
              version: t.version,
              action: t.action,
            });
          }
          const ms = performance.now() - t0;
          byNode[res.node] = (byNode[res.node] || 0) + 1;
          if (t.kind === "conflict") {
            if (res.status === 409) conflicts++;
            else unexpectedFailures++;
          } else if (res.ok) {
            if (t.kind === "read") readTimes.push(ms);
            else {
              writeTimes.push(ms);
              acceptedKeys.push({ folio: t.folio, key: t.key });
            }
          } else {
            errors++;
            unexpectedFailures++;
          }
        } catch {
          errors++;
          unexpectedFailures++;
        }
      }
    }),
  );
  const elapsedSec = (performance.now() - startAll) / 1000;
  readTimes.sort((a, b) => a - b);
  writeTimes.sort((a, b) => a - b);
  const allTimes = [...readTimes, ...writeTimes].sort((a, b) => a - b);

  // Reconcile a sample of accepted keys against journal
  let reconciled = 0;
  let missing = 0;
  for (const item of acceptedKeys.slice(0, 20)) {
    const ev = await reqWithMeta(
      `api/folio/${item.folio}/events`,
      tokens.historian,
    );
    if (
      ev.ok &&
      Array.isArray(ev.data) &&
      ev.data.some((e) => e.key === item.key)
    ) {
      reconciled++;
    } else {
      missing++;
    }
  }

  const report = {
    base,
    seed,
    warmupOps,
    totalOps,
    clients,
    elapsedSeconds: Number(elapsedSec.toFixed(3)),
    throughputOpsPerSec: Number((totalOps / elapsedSec).toFixed(2)),
    readsOk: readTimes.length,
    decisionsOk: writeTimes.length,
    deliberateConflicts409: conflicts,
    unexpectedFailures,
    errors,
    readP50ms: pctl(readTimes, 0.5),
    readP95ms: pctl(readTimes, 0.95),
    writeP50ms: pctl(writeTimes, 0.5),
    writeP95ms: pctl(writeTimes, 0.95),
    overallP50ms: pctl(allTimes, 0.5),
    overallP95ms: pctl(allTimes, 0.95),
    requestsByReplica: byNode,
    journalReconciliationSample: {
      checked: Math.min(20, acceptedKeys.length),
      reconciled,
      missing,
    },
    acceptedKeyCount: acceptedKeys.length,
  };
  console.log(JSON.stringify(report, null, 2));
  if (unexpectedFailures > 0 || missing > 0) process.exitCode = 1;
}
run();
