/**
 * INDEPENDENT certificate verifier.
 * IMPORTANT: Does NOT import anything from dist/evidence or dist/folio.
 * Re-implements all archival physical rules, card evaluation, verdict,
 * minimal explanation optimality, and exact minimax policy checking.
 */
const fs = require("node:fs");

function evalRule(rows, rule) {
  const findPos = (id) => {
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c < rows[r].length; c++) {
        if (rows[r][c].id === id) return { r, c, rev: rows[r][c].rev };
      }
    }
    return null;
  };
  const a = findPos(rule.a);
  const b = findPos(rule.b);
  if (!a) return false;
  if (rule.kind === "upper") return a.r === 0;
  if (rule.kind === "turned") return a.rev;
  if (rule.kind === "same") return b !== null && a.r === b.r;
  if (rule.kind === "before") return b !== null && a.r === b.r && a.c < b.c;
  return false;
}

function edgeMatches(left, right) {
  if (left === "^" || left === "$" || right === "^" || right === "$")
    return false;
  return left === "?" || right === "?" || left === right;
}

function enumerateIndependent(col) {
  const n = col.length;
  const used = new Set();
  const rows = [[], []];
  const worlds = [];
  function dfs(pos) {
    if (pos === 2 * n) {
      const disputed = new Set();
      for (const card of col.cards) {
        if (evalRule(rows, card) !== card.yes) disputed.add(card.box);
      }
      if (disputed.size > col.allowance) return;
      const key = rows
        .map((row) => row.map((t) => t.id + (t.rev ? "-" : "+")).join("."))
        .join("/");
      const denied = evalRule(rows, { kind: "same", a: "Q", b: "N" });
      const ans = {};
      for (const t of col.tests) ans[t.id] = evalRule(rows, t) ? "yes" : "no";
      const lines = rows
        .map((row) => row.map((t) => t.words).join(" "))
        .join(" / ");
      worlds.push({ key, denied, ans, lines });
      return;
    }
    const r = Math.floor(pos / n);
    const c = pos % n;
    for (const f of col.fragments) {
      if (used.has(f.id)) continue;
      if (!f.slots.includes(c)) continue;
      if (c === 0 && f.id !== (r === 0 ? "A" : "B")) continue;
      const opts = f.turn ? [false, true] : [false];
      for (const rev of opts) {
        const left = f.marks[rev ? 1 : 0];
        const right = f.marks[rev ? 0 : 1];
        if (c === 0 && left !== "^") continue;
        if (c === n - 1 && right !== "$") continue;
        if (c > 0 && !edgeMatches(rows[r][c - 1].right, left)) continue;
        rows[r].push({ id: f.id, words: f.words, rev, left, right });
        used.add(f.id);
        dfs(pos + 1);
        used.delete(f.id);
        rows[r].pop();
      }
    }
  }
  dfs(0);
  return worlds;
}

function filterWorlds(worlds, readings) {
  return worlds.filter((w) =>
    readings.every((r) => r.answer === "blank" || w.ans[r.test] === r.answer),
  );
}

function verdictOf(pool) {
  if (!pool.length) return "Conflict";
  const neg = pool.filter((w) => w.denied).length;
  const pos = pool.length - neg;
  if (!neg) return "Affirmed";
  if (!pos) return "Denied";
  return "Disputed";
}

function checkDecEq(a, b) {
  return (
    a.decision === b.decision &&
    a.worst === b.worst &&
    Math.abs(a.expected - b.expected) <= 1e-7 &&
    Math.abs(a.expectedCost - b.expectedCost) <= 1e-7
  );
}

function solvePolicyIndep(worlds, tests, budget, blankAvail, memo) {
  const neg = worlds.filter((w) => w.denied).length;
  const pos = worlds.length - neg;
  const pairs = neg * pos;
  const mkey =
    worlds
      .map((w) => w.key)
      .sort()
      .join("|") +
    "#" +
    budget +
    "#" +
    (blankAvail ? 1 : 0) +
    "#" +
    tests
      .map((t) => t.id)
      .sort()
      .join(",");
  if (memo.has(mkey)) return memo.get(mkey);

  let best = {
    decision: "STOP",
    worst: pairs,
    expected: pairs,
    expectedCost: 0,
  };
  if (pairs > 0) {
    for (const t of tests) {
      if (t.cost > budget) continue;
      const rest = tests.filter(
        (u) => u.id !== t.id && !u.patches.some((p) => t.patches.includes(p)),
      );
      const yes = worlds.filter((w) => w.ans[t.id] === "yes");
      const no = worlds.filter((w) => w.ans[t.id] === "no");
      const mass = blankAvail ? 0.8 : 1.0;
      const children = [];
      if (yes.length) {
        children.push({
          prob: (mass * yes.length) / worlds.length,
          res: solvePolicyIndep(yes, rest, budget - t.cost, blankAvail, memo),
        });
      }
      if (no.length) {
        children.push({
          prob: (mass * no.length) / worlds.length,
          res: solvePolicyIndep(no, rest, budget - t.cost, blankAvail, memo),
        });
      }
      if (blankAvail) {
        children.push({
          prob: 0.2,
          res: solvePolicyIndep(worlds, rest, budget - t.cost, false, memo),
        });
      }
      const cand = {
        decision: t.id,
        worst: Math.max(...children.map((c) => c.res.worst)),
        expected: children.reduce((a, c) => a + c.prob * c.res.expected, 0),
        expectedCost:
          t.cost +
          children.reduce((a, c) => a + c.prob * c.res.expectedCost, 0),
      };
      const cmp = (() => {
        if (cand.worst !== best.worst) return cand.worst - best.worst;
        if (Math.abs(cand.expected - best.expected) > 1e-9)
          return cand.expected - best.expected;
        if (Math.abs(cand.expectedCost - best.expectedCost) > 1e-9)
          return cand.expectedCost - best.expectedCost;
        if (cand.decision === "STOP") return -1;
        if (best.decision === "STOP") return 1;
        return cand.decision < best.decision ? -1 : 1;
      })();
      if (cmp < 0) best = cand;
    }
  }
  memo.set(mkey, best);
  return best;
}

function subsetsBySize(items, maxSize) {
  const out = [];
  function go(start, target, cur) {
    if (cur.length === target) {
      out.push([...cur]);
      return;
    }
    for (let i = start; i <= items.length - (target - cur.length); i++) {
      cur.push(items[i]);
      go(i + 1, target, cur);
      cur.pop();
    }
  }
  for (let k = 0; k <= maxSize; k++) go(0, k, []);
  return out;
}

function verifyCertificate(cert) {
  const errors = [];
  let legal = true;
  let optimal = true;

  if (!cert || cert.schema !== "palimpsest-certificate-1") {
    return {
      valid: false,
      legal: false,
      optimal: false,
      firstError: "Invalid or missing certificate schema",
      errors: ["Invalid schema"],
    };
  }
  const all = enumerateIndependent(cert.collection);
  const pool = filterWorlds(all, cert.readings || []);
  const neg = pool.filter((w) => w.denied).length;
  const pos = pool.length - neg;
  const transcriptions = new Set(pool.map((w) => w.lines)).size;
  const actualVerdict = verdictOf(pool);

  if (cert.verdict !== actualVerdict) {
    legal = false;
    errors.push(
      `Verdict mismatch: claimed '${cert.verdict}', independently computed '${actualVerdict}'`,
    );
  }
  if (
    cert.counts.total !== pool.length ||
    cert.counts.negative !== neg ||
    cert.counts.positive !== pos ||
    cert.counts.pairs !== neg * pos ||
    cert.counts.transcriptions !== transcriptions
  ) {
    legal = false;
    errors.push(
      `Count mismatch: claimed ${JSON.stringify(cert.counts)}, expected total=${pool.length} neg=${neg} pos=${pos} pairs=${neg * pos} transcriptions=${transcriptions}`,
    );
  }

  // Verify witnesses
  if (actualVerdict === "Disputed") {
    const pKey = cert.witnesses?.primary;
    const oKey = cert.witnesses?.opposing;
    const pw = pool.find((w) => w.key === pKey);
    const ow = pool.find((w) => w.key === oKey);
    if (!pw || !ow || pw.denied === ow.denied) {
      legal = false;
      errors.push("Disputed witness pair invalid or does not oppose");
    }
  } else if (actualVerdict === "Affirmed" || actualVerdict === "Denied") {
    const sKey = cert.witnesses?.supporting;
    const sw = pool.find((w) => w.key === sKey);
    if (!sw) {
      legal = false;
      errors.push(`Supporting witness '${sKey}' is not in surviving pool`);
    }
  }

  // Verify minimal explanation
  const nonblank = (cert.readings || [])
    .filter((r) => r.answer !== "blank")
    .sort((a, b) => (a.test < b.test ? -1 : 1));
  if (cert.explanation?.kind === "support") {
    const claimed = cert.explanation.minimal || [];
    const subPool = filterWorlds(all, claimed);
    if (verdictOf(subPool) !== actualVerdict) {
      legal = false;
      errors.push(
        `Claimed minimal support set does not force '${actualVerdict}'`,
      );
    }
    const smaller = subsetsBySize(nonblank, Math.max(0, claimed.length - 1));
    for (const s of smaller) {
      if (verdictOf(filterWorlds(all, s)) === actualVerdict) {
        optimal = false;
        errors.push(
          `Claimed minimal support size ${claimed.length} is NOT optimal: subset [${s.map((x) => x.test).join(",")}] of size ${s.length} already forces '${actualVerdict}'`,
        );
        break;
      }
    }
  } else if (
    cert.explanation?.kind === "conflict" &&
    !cert.explanation.openingInconsistent
  ) {
    const mus = cert.explanation.minimalConflict || [];
    if (filterWorlds(all, mus).length !== 0) {
      legal = false;
      errors.push("Claimed MUS is not inconsistent");
    }
    for (const s of subsetsBySize(nonblank, Math.max(0, mus.length - 1))) {
      if (s.length > 0 && filterWorlds(all, s).length === 0) {
        optimal = false;
        errors.push(`Claimed MUS size ${mus.length} is NOT optimal`);
        break;
      }
    }
    const mcs = cert.explanation.minimalWithdrawal || [];
    const drop = new Set(mcs.map((r) => r.test));
    if (
      filterWorlds(
        all,
        nonblank.filter((r) => !drop.has(r.test)),
      ).length === 0
    ) {
      legal = false;
      errors.push("Claimed MCS does not restore consistency");
    }
  }

  // Verify policy optimality independently
  if (actualVerdict !== "Conflict" && cert.policy && !cert.policy.suspended) {
    const usedTests = new Set((cert.readings || []).map((r) => r.test));
    const usedPatches = new Set();
    for (const r of cert.readings || []) {
      const t = cert.collection.tests.find((x) => x.id === r.test);
      if (t) t.patches.forEach((p) => usedPatches.add(p));
    }
    const avail = cert.collection.tests.filter(
      (t) => !usedTests.has(t.id) && !t.patches.some((p) => usedPatches.has(p)),
    );
    const blankAvail = !(cert.readings || []).some((r) => r.answer === "blank");
    const memo = new Map();
    const expected = solvePolicyIndep(
      pool,
      avail,
      cert.budget,
      blankAvail,
      memo,
    );
    if (
      !cert.policy.preferred ||
      !checkDecEq(cert.policy.preferred, expected)
    ) {
      optimal = false;
      errors.push(
        `Policy mismatch: claimed ${JSON.stringify({ decision: cert.policy.preferred?.decision, worst: cert.policy.preferred?.worst, expected: cert.policy.preferred?.expected, expectedCost: cert.policy.preferred?.expectedCost })}, expected ${JSON.stringify(expected)}`,
      );
    }
  }

  return {
    valid: legal && optimal,
    legal,
    optimal,
    firstError: errors[0] ?? null,
    errors,
  };
}

module.exports = { verifyCertificate, enumerateIndependent, solvePolicyIndep };

if (require.main === module) {
  const path = process.argv[2];
  if (!path) {
    console.error("Usage: node scripts/verify.cjs <certificate.json>");
    process.exit(1);
  }
  const cert = JSON.parse(fs.readFileSync(path, "utf8"));
  const result = verifyCertificate(cert);
  console.log(JSON.stringify(result, null, 2));
  if (!result.valid) process.exitCode = 1;
}
