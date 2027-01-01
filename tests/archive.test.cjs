const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const {
  opening,
  decide,
  view,
  sameCommand,
  validateActionFields,
} = require("../dist/folio");
const {
  collection,
  model,
  join,
  holds,
  probability,
  clampProb,
  validateCollection,
  enumerateWorlds,
  analyse,
  remaining,
  usedPatchesOf,
  inspect,
  explain,
  explainPlacement,
  recommend,
  buildCertificate,
  museumLabel,
} = require("../dist/evidence");
const {
  verifyCertificate,
  enumerateIndependent,
  solvePolicyIndep,
} = require("../scripts/verify.cjs");

const flood = JSON.parse(fs.readFileSync("data/flood.json", "utf8"));
const ash = JSON.parse(fs.readFileSync("data/ash.json", "utf8"));
const hearing = JSON.parse(fs.readFileSync("data/hearing.json", "utf8"));
const appeal = JSON.parse(fs.readFileSync("data/appeal.json", "utf8"));
const archive = JSON.parse(fs.readFileSync("data/archive.json", "utf8"));
const shippedModel = JSON.parse(
  fs.readFileSync("data/model.logit-1.json", "utf8"),
);

// ---------- Domain & defect regression tests ----------
test("1. join matches identical internal marks", () =>
  assert.ok(join("x", "x")));
test("2. join rejects mismatched marks", () =>
  assert.equal(join("z", "x"), false));
test("3. join accepts unknown mark internally", () =>
  assert.ok(join("?", "a")));
test("4. join forbids exterior markers ^ and $ at internal seams", () => {
  assert.equal(join("^", "a"), false);
  assert.equal(join("a", "$"), false);
  assert.equal(join("^", "?"), false);
  assert.equal(join("?", "$"), false);
});

test("5. holds 'before' requires same row (starter regression)", () => {
  const rows = [
    [
      { id: "A", reverse: false },
      { id: "Q", reverse: false },
    ],
    [
      { id: "B", reverse: false },
      { id: "W", reverse: false },
    ],
  ];
  assert.equal(holds(rows, { kind: "before", a: "A", b: "Q" }), true);
  assert.equal(holds(rows, { kind: "before", a: "Q", b: "A" }), false);
  // Cross-row must be FALSE (starter wrongly returned true!)
  assert.equal(holds(rows, { kind: "before", a: "Q", b: "W" }), false);
  assert.equal(holds(rows, { kind: "before", a: "A", b: "B" }), false);
});

test("6. holds 'upper', 'same', and 'turned'", () => {
  const rows = [
    [
      { id: "A", reverse: false },
      { id: "D", reverse: true },
    ],
    [
      { id: "B", reverse: false },
      { id: "E", reverse: false },
    ],
  ];
  assert.equal(holds(rows, { kind: "upper", a: "D", b: "" }), true);
  assert.equal(holds(rows, { kind: "upper", a: "E", b: "" }), false);
  assert.equal(holds(rows, { kind: "same", a: "A", b: "D" }), true);
  assert.equal(holds(rows, { kind: "same", a: "D", b: "E" }), false);
  assert.equal(holds(rows, { kind: "turned", a: "D", b: "" }), true);
  assert.equal(holds(rows, { kind: "turned", a: "E", b: "" }), false);
});

test("7. disputed boxes count DISTINCT boxes, not cards (starter regression)", () => {
  const worlds = enumerateWorlds(flood, model);
  for (const w of worlds) {
    const uniqueBoxes = new Set(w.rejectedCards.map((c) => c.box));
    assert.equal(w.rejected.length, uniqueBoxes.size);
    assert.ok(w.rejected.length <= flood.allowance);
  }
  assert.ok(worlds.some((w) => w.rejectedCards.length > w.rejected.length));
});

test("8. physical arrangements and distinct transcriptions counted separately", () => {
  const f = analyse([], flood, model);
  assert.equal(f.total, 32);
  assert.equal(f.transcriptions, 4);
  assert.equal(f.negative, 16);
  assert.equal(f.positive, 16);
  assert.equal(f.pairs, 256);
  assert.equal(f.verdict, "Disputed");
});

test("9. probability uses gap/25 matching training and clamps to [1e-9, 1-1e-9]", () => {
  const sample = { ink: 45, fibres: 70, gap: 25 };
  const p = probability(sample, shippedModel);
  const w = shippedModel.w;
  const expected =
    1 / (1 + Math.exp(-(w[0] + w[1] * 0.45 + w[2] * 0.7 + w[3] * 1.0)));
  assert.ok(Math.abs(p - expected) < 1e-12);
  assert.equal(clampProb(0), 1e-9);
  assert.equal(clampProb(1), 1 - 1e-9);
});

test("10. offline model evaluation matches service probability exactly", () => {
  let maxDiff = 0;
  for (const row of archive.slice(0, 100)) {
    maxDiff = Math.max(
      maxDiff,
      Math.abs(probability(row, model) - probability(row)),
    );
  }
  assert.equal(maxDiff, 0);
});

test("11. validateCollection accepts Flood and Ash and rejects malformed inputs", () => {
  assert.equal(validateCollection(flood).valid, true);
  assert.equal(validateCollection(ash).valid, true);
  assert.equal(validateCollection({ ...flood, length: 3 }).valid, false);
  assert.equal(validateCollection({ ...flood, budget: 7 }).valid, false);
  assert.equal(
    validateCollection({ ...flood, cards: new Array(13).fill(flood.cards[0]) })
      .valid,
    false,
  );
  assert.equal(
    validateCollection({ ...flood, tests: new Array(11).fill(flood.tests[0]) })
      .valid,
    false,
  );
});

test("12. blank reading still consumes cost and patches (starter regression)", () => {
  const s = {
    budget: 3,
    readings: [{ test: "T4", answer: "blank", revision: 1 }],
  };
  const used = usedPatchesOf(s, flood);
  assert.deepEqual(used, ["N1", "O1"]);
  const avail = remaining(s, flood).map((t) => t.id);
  // T2 shares N1 with T4 so must be unavailable!
  assert.equal(avail.includes("T2"), false);
  assert.equal(avail.includes("T4"), false);
});

test("13. recommend matches independent exact minimax solver on Flood", () => {
  const s = opening(flood);
  const plan = recommend(s, flood, model, 2);
  const all = enumerateIndependent(flood);
  const expected = solvePolicyIndep(
    all,
    flood.tests,
    flood.budget,
    true,
    new Map(),
  );
  assert.equal(plan.preferred.decision, expected.decision);
  assert.equal(plan.preferred.worst, expected.worst);
  assert.ok(Math.abs(plan.preferred.expected - expected.expected) < 1e-9);
  assert.ok(
    Math.abs(plan.preferred.expectedCost - expected.expectedCost) < 1e-9,
  );
});

test("14. recommend matches independent solver on Ash", () => {
  const s = opening(ash);
  const plan = recommend(s, ash, model, 2);
  const all = enumerateIndependent(ash);
  const expected = solvePolicyIndep(
    all,
    ash.tests,
    ash.budget,
    true,
    new Map(),
  );
  assert.equal(plan.preferred.decision, expected.decision);
  assert.equal(plan.preferred.worst, expected.worst);
  assert.ok(Math.abs(plan.preferred.expected - expected.expected) < 1e-9);
  assert.ok(
    Math.abs(plan.preferred.expectedCost - expected.expectedCost) < 1e-9,
  );
});

test("15. recommend matches independent solver across seeded random synthetic folios", () => {
  let seed = 4242;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let trial = 0; trial < 3; trial++) {
    const synth = {
      name: `Synth-${trial}`,
      length: 4,
      budget: 2 + (trial % 2),
      allowance: 0,
      fragments: [
        {
          id: "A",
          words: "at dawn",
          slots: [0],
          marks: "^a",
          ink: 10,
          fibres: 10,
          level: 2,
          turn: false,
        },
        {
          id: "B",
          words: "at dusk",
          slots: [0],
          marks: "^b",
          ink: 20,
          fibres: 20,
          level: 3,
          turn: false,
        },
        {
          id: "Q",
          words: "queen",
          slots: [1, 2],
          marks: "??",
          ink: 30,
          fibres: 30,
          level: 4,
          turn: trial % 2 === 0,
        },
        {
          id: "W",
          words: "warden",
          slots: [1, 2],
          marks: "??",
          ink: 40,
          fibres: 40,
          level: 5,
          turn: false,
        },
        {
          id: "N",
          words: "not",
          slots: [1, 2],
          marks: "??",
          ink: 50,
          fibres: 50,
          level: 6,
          turn: false,
        },
        {
          id: "I",
          words: "indeed",
          slots: [1, 2],
          marks: "??",
          ink: 60,
          fibres: 60,
          level: 7,
          turn: false,
        },
        {
          id: "G",
          words: "opened.",
          slots: [3],
          marks: "r$",
          ink: 70,
          fibres: 70,
          level: 8,
          turn: false,
        },
        {
          id: "H",
          words: "opened.",
          slots: [3],
          marks: "s$",
          ink: 80,
          fibres: 80,
          level: 9,
          turn: false,
        },
      ],
      cards: [],
      tests: [
        { id: "X1", cost: 1, patches: ["p1"], kind: "same", a: "Q", b: "G" },
        {
          id: "X2",
          cost: 1,
          patches: ["p1", "p2"],
          kind: "upper",
          a: "N",
          b: "",
        },
        { id: "X3", cost: 2, patches: ["p2"], kind: "before", a: "Q", b: "N" },
      ],
    };
    const r = rnd();
    const initReadings =
      r < 0.3 ? [{ test: "X1", answer: "blank", revision: 1 }] : [];
    const s = {
      budget: synth.budget - initReadings.length,
      readings: initReadings,
    };
    const plan = recommend(s, synth, model, 3);
    const all = enumerateIndependent(synth);
    const pool = all.filter((w) =>
      initReadings.every(
        (rd) => rd.answer === "blank" || w.ans[rd.test] === rd.answer,
      ),
    );
    const avail = synth.tests.filter(
      (t) =>
        !initReadings.some((rd) => rd.test === t.id) &&
        !t.patches.some((p) =>
          initReadings.some((rd) =>
            synth.tests.find((u) => u.id === rd.test).patches.includes(p),
          ),
        ),
    );
    const exp = solvePolicyIndep(
      pool,
      avail,
      s.budget,
      initReadings.length === 0,
      new Map(),
    );
    if (pool.length === 0) {
      assert.equal(plan.suspended, true);
    } else {
      assert.equal(plan.preferred.decision, exp.decision);
      assert.equal(plan.preferred.worst, exp.worst);
      assert.ok(Math.abs(plan.preferred.expected - exp.expected) < 1e-9);
    }
  }
});

test("16. recommend suspends planning when folio is in Conflict", () => {
  const s = {
    budget: 2,
    readings: [
      { test: "L1", answer: "yes", revision: 1 },
      { test: "L2", answer: "yes", revision: 1 },
      { test: "L3", answer: "no", revision: 1 },
    ],
  };
  const plan = recommend(s, ash, model, 2);
  assert.equal(plan.suspended, true);
  assert.equal(plan.preferred, null);
});

test("17. recommend returns STOP with 0 cost when verdict is settled", () => {
  const s = {
    budget: 1,
    readings: [
      { test: "T4", answer: "yes", revision: 1 },
      { test: "T5", answer: "no", revision: 1 },
    ],
  };
  const plan = recommend(s, flood, model, 2);
  assert.equal(plan.preferred.decision, "STOP");
  assert.equal(plan.preferred.worst, 0);
  assert.equal(plan.preferred.expectedCost, 0);
});

test("18. explainPlacement rejects bad keys with readable reasons", () => {
  const bad = explainPlacement(
    "B+.Q+.D+.I+.O+.H+/A+.W+.E+.N+.P+.G+",
    [],
    flood,
    model,
  );
  assert.equal(bad.admitted, false);
  assert.ok(bad.reasons.length > 0);
  const ok = explainPlacement(
    "A+.Q+.D+.I+.O+.H+/B+.W+.E+.N+.P+.G+",
    [],
    flood,
    model,
  );
  assert.equal(ok.admitted, true);
});

test("19. flood analysis is invariant in counts across ranking models", () => {
  const cVal = 0.45;
  const constModel = {
    version: "const-test",
    method: "constant",
    w: [cVal],
    constant: cVal,
  };
  const a1 = analyse([], flood, model);
  const a2 = analyse([], flood, shippedModel);
  const a3 = analyse([], flood, constModel);
  assert.equal(a1.total, a3.total);
  assert.equal(a1.negative, a3.negative);
  assert.equal(a1.positive, a3.positive);
  assert.equal(a1.verdict, a3.verdict);
  assert.equal(a1.verdict, a2.verdict);
});

test("20. museum label is at most 90 words", () => {
  const txt = museumLabel(
    "Denied",
    8,
    8,
    0,
    [{ test: "T4", answer: "yes", revision: 1 }],
    "hearing-1",
  );
  assert.ok(txt.split(/\s+/).length <= 90);
});

test("21. certificate passes independent verifier on Flood opening", () => {
  const cert = buildCertificate("flood-open", 0, opening(flood), flood, model);
  const v = verifyCertificate(cert);
  assert.equal(v.valid, true, JSON.stringify(v));
  assert.equal(v.legal, true);
  assert.equal(v.optimal, true);
});

test("22. certificate passes independent verifier on Ash conflict and after appeal", () => {
  const conflictState = {
    budget: 0,
    readings: [
      { test: "L1", answer: "yes", revision: 1 },
      { test: "L2", answer: "yes", revision: 1 },
      { test: "L3", answer: "no", revision: 1 },
    ],
  };
  const certConflict = buildCertificate(
    "ash-conflict",
    7,
    conflictState,
    ash,
    model,
  );
  assert.equal(verifyCertificate(certConflict).valid, true);

  const appealedState = {
    budget: 0,
    readings: [
      { test: "L1", answer: "yes", revision: 1 },
      { test: "L2", answer: "yes", revision: 1 },
      { test: "L3", answer: "yes", revision: 2 },
    ],
  };
  const certAppealed = buildCertificate(
    "ash-appeal",
    8,
    appealedState,
    ash,
    model,
  );
  assert.equal(verifyCertificate(certAppealed).valid, true);
});

test("23. independent verifier rejects tampered verdict, counts, and policy", () => {
  const cert = buildCertificate("flood-open", 0, opening(flood), flood, model);
  const badVerdict = structuredClone(cert);
  badVerdict.verdict = "Affirmed";
  assert.equal(verifyCertificate(badVerdict).valid, false);
  assert.equal(verifyCertificate(badVerdict).legal, false);

  const badCount = structuredClone(cert);
  badCount.counts.total = 999;
  assert.equal(verifyCertificate(badCount).valid, false);

  const badPolicy = structuredClone(cert);
  badPolicy.policy.preferred.decision = "STOP";
  assert.equal(verifyCertificate(badPolicy).valid, false);
  assert.equal(verifyCertificate(badPolicy).optimal, false);
});

test("24. explain finds minimal conflict (MUS) and withdrawal (MCS) on Ash", () => {
  const e = explain(
    [
      { test: "L1", answer: "yes", revision: 1 },
      { test: "L2", answer: "yes", revision: 1 },
      { test: "L3", answer: "no", revision: 1 },
    ],
    ash,
    model,
  );
  assert.equal(e.kind, "conflict");
  assert.equal(e.openingInconsistent, false);
  assert.ok(e.minimalConflict.length >= 1);
  assert.ok(e.minimalWithdrawal.length >= 1);
});

test("25. explain finds empty or minimal support subset on Flood hearing", () => {
  let s = opening(flood);
  for (const cmd of hearing) {
    const role =
      cmd.action === "record" || cmd.action === "revise"
        ? "examiner"
        : cmd.action === "publish"
          ? "historian"
          : "curator";
    s = decide(
      s,
      { ...cmd, key: "k-" + s.version, version: s.version },
      role,
      flood,
      model,
    );
  }
  assert.equal(s.phase, "Published");
  const e = explain(s.readings, flood, model);
  assert.equal(e.kind, "support");
  assert.ok(e.minimal.length <= s.readings.length);
});

// ---------- State machine & validation tests ----------
test("26. decide enforces role restrictions (403)", () => {
  assert.throws(() =>
    decide(opening(), { key: "k1", version: 0, action: "open" }, "examiner"),
  );
  assert.throws(() =>
    decide(opening(), { key: "k2", version: 0, action: "publish" }, "curator"),
  );
});

test("27. decide enforces action-specific payload fields (400)", () => {
  assert.throws(() =>
    validateActionFields({ key: "k", version: 0, action: "open", test: "T1" }),
  );
  assert.throws(() =>
    validateActionFields({
      key: "k",
      version: 0,
      action: "authorise",
      test: "T1",
      answer: "yes",
    }),
  );
  assert.throws(() =>
    validateActionFields({
      key: "k",
      version: 0,
      action: "record",
      test: "T1",
      answer: "yes",
      reason: "no",
    }),
  );
  assert.throws(() =>
    validateActionFields({
      key: "k",
      version: 0,
      action: "revise",
      test: "T1",
      answer: "blank",
      reason: "x",
    }),
  );
  assert.throws(() =>
    validateActionFields({
      key: "k",
      version: 0,
      action: "revise",
      test: "T1",
      answer: "yes",
      reason: "   ",
    }),
  );
});

test("28. decide rejects revising a blank reading or keeping the same answer", () => {
  let s = opening(flood);
  s = decide(
    s,
    { key: "1", version: 0, action: "open" },
    "curator",
    flood,
    model,
  );
  s = decide(
    s,
    { key: "2", version: 1, action: "authorise", test: "T4" },
    "curator",
    flood,
    model,
  );
  s = decide(
    s,
    { key: "3", version: 2, action: "record", test: "T4", answer: "blank" },
    "examiner",
    flood,
    model,
  );
  assert.throws(() =>
    decide(
      s,
      {
        key: "4",
        version: 3,
        action: "revise",
        test: "T4",
        answer: "yes",
        reason: "try",
      },
      "examiner",
      flood,
      model,
    ),
  );
  // Same-answer revision rejected
  s = decide(
    s,
    { key: "5", version: 3, action: "authorise", test: "T6" },
    "curator",
    flood,
    model,
  );
  s = decide(
    s,
    { key: "6", version: 4, action: "record", test: "T6", answer: "yes" },
    "examiner",
    flood,
    model,
  );
  assert.throws(() =>
    decide(
      s,
      {
        key: "7",
        version: 5,
        action: "revise",
        test: "T6",
        answer: "yes",
        reason: "unchanged",
      },
      "examiner",
      flood,
      model,
    ),
  );
});

test("29. decide rejects authorising while in Conflict (Ash appeal rehearsal)", () => {
  let s = opening(ash);
  for (const cmd of appeal.slice(0, 7)) {
    const role =
      cmd.action === "record" || cmd.action === "revise"
        ? "examiner"
        : "curator";
    s = decide(
      s,
      { ...cmd, key: "a-" + s.version, version: s.version },
      role,
      ash,
      model,
    );
  }
  assert.equal(analyse(s.readings, ash, model).verdict, "Conflict");
  // Cannot authorise a new test in Conflict even if L4 is unused!
  assert.throws(() =>
    decide(
      s,
      { key: "bad", version: s.version, action: "authorise", test: "L4" },
      "curator",
      ash,
      model,
    ),
  );
  // Can revise L3 to opposite answer with reason
  s = decide(
    s,
    { ...appeal[7], key: "fix", version: s.version },
    "examiner",
    ash,
    model,
  );
  assert.equal(s.readings.find((r) => r.test === "L3").revision, 2);
  assert.ok(s.readings.find((r) => r.test === "L3").history.length === 2);
  // Submit & publish
  s = decide(
    s,
    { key: "sub", version: s.version, action: "submit" },
    "curator",
    ash,
    model,
  );
  s = decide(
    s,
    { key: "pub", version: s.version, action: "publish" },
    "historian",
    ash,
    model,
  );
  assert.equal(s.phase, "Published");
  assert.throws(() =>
    decide(
      s,
      { key: "x", version: s.version, action: "submit" },
      "curator",
      ash,
      model,
    ),
  );
});

test("30. sameCommand checks full canonical command payload", () => {
  assert.equal(
    sameCommand(
      {
        key: "k",
        version: 1,
        action: "revise",
        test: "L3",
        answer: "yes",
        reason: " A ",
      },
      {
        key: "k",
        version: 1,
        action: "revise",
        test: "L3",
        answer: "yes",
        reason: "A",
      },
    ),
    true,
  );
  assert.equal(
    sameCommand(
      { key: "k", version: 1, action: "record", test: "T4", answer: "yes" },
      { key: "k", version: 1, action: "record", test: "T4", answer: "no" },
    ),
    false,
  );
});

test("31. view reports opening budget, patches, blankUsed, and modelVersion", () => {
  const v = view(opening(flood), flood, model, "demo");
  assert.equal(v.budget, flood.budget);
  assert.equal(v.blankUsed, false);
  assert.equal(v.modelVersion, model.version);
  assert.ok(v.available.length > 0);
  assert.ok(inspect(v.finding.candidates[0].key, [], flood, model));
});

// ---------- End-to-end HTTP API integration test (real NestJS + sqlite) ----------
test("32. HTTP API enforces auth, DTOs, historical ?at=, idempotent replay, key reuse 409, and concurrency", async () => {
  const tmpDb = path.join(os.tmpdir(), `palimpsest-test-${Date.now()}.sqlite`);
  const port = 3456;
  const proc = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      PORT: String(port),
      DB_FILE: tmpDb,
      COLLECTION: "flood",
    },
    stdio: "ignore",
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    // Wait for /health
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try {
        const r = await fetch(`${base}/health`);
        if (r.ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((res) => setTimeout(res, 150));
    }
    assert.ok(ready, "Test server did not become ready");

    // 401 without token
    const unauth = await fetch(`${base}/api/folio/test-api`);
    assert.equal(unauth.status, 401);

    const login = async (name) => {
      const r = await fetch(`${base}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, password: `${name}-local` }),
      });
      assert.equal(r.status, 201);
      return (await r.json()).token;
    };
    const curator = await login("curator");
    const examiner = await login("examiner");

    // 400 invalid ?at=
    const badAt = await fetch(`${base}/api/folio/test-api?at=abc`, {
      headers: { Authorization: `Bearer ${curator}` },
    });
    assert.equal(badAt.status, 400);
    const bodyBad = await badAt.json();
    assert.equal(bodyBad.statusCode, 400);
    assert.ok(bodyBad.requestId);

    // 400 future ?at=
    const futureAt = await fetch(`${base}/api/folio/test-api?at=5`, {
      headers: { Authorization: `Bearer ${curator}` },
    });
    assert.equal(futureAt.status, 400);

    // 403 forbidden role
    const forbid = await fetch(`${base}/api/folio/test-api`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${examiner}`,
      },
      body: JSON.stringify({ key: "bad-role", version: 0, action: "open" }),
    });
    assert.equal(forbid.status, 403);

    // Accept open (v0 -> v1)
    const openRes = await fetch(`${base}/api/folio/test-api`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${curator}`,
      },
      body: JSON.stringify({ key: "k-open", version: 0, action: "open" }),
    });
    assert.equal(openRes.status, 201);
    const openData = await openRes.json();
    assert.equal(openData.version, 1);
    assert.equal(openData.phase, "Study");

    // Advance to v2 so we can test replay returning ORIGINAL v1 response!
    const authRes = await fetch(`${base}/api/folio/test-api`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${curator}`,
      },
      body: JSON.stringify({
        key: "k-auth",
        version: 1,
        action: "authorise",
        test: "T4",
      }),
    });
    assert.equal(authRes.status, 201);
    assert.equal((await authRes.json()).version, 2);

    // Idempotent replay of k-open MUST return ORIGINAL v1 response (NOT v2!)
    const replayRes = await fetch(`${base}/api/folio/test-api`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${curator}`,
      },
      body: JSON.stringify({ key: "k-open", version: 0, action: "open" }),
    });
    assert.equal(replayRes.status, 201);
    const replayData = await replayRes.json();
    assert.equal(replayData.version, 1);
    assert.equal(replayData.phase, "Study");

    // Reused key with different payload -> 409
    const reuseRes = await fetch(`${base}/api/folio/test-api`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${curator}`,
      },
      body: JSON.stringify({
        key: "k-auth",
        version: 1,
        action: "authorise",
        test: "T5",
      }),
    });
    assert.equal(reuseRes.status, 409);

    // Historical ?at=0 returns v0, live still returns v2
    const v0 = await (
      await fetch(`${base}/api/folio/test-api?at=0`, {
        headers: { Authorization: `Bearer ${curator}` },
      })
    ).json();
    const live = await (
      await fetch(`${base}/api/folio/test-api`, {
        headers: { Authorization: `Bearer ${curator}` },
      })
    ).json();
    assert.equal(v0.version, 0);
    assert.equal(live.version, 2);

    // Two concurrent commands at v0 on a fresh folio -> exactly one wins (201), one conflicts (409)
    const [c1, c2] = await Promise.all([
      fetch(`${base}/api/folio/race-1`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${curator}`,
        },
        body: JSON.stringify({ key: "r-a", version: 0, action: "open" }),
      }),
      fetch(`${base}/api/folio/race-1`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${curator}`,
        },
        body: JSON.stringify({ key: "r-b", version: 0, action: "open" }),
      }),
    ]);
    const statuses = [c1.status, c2.status].sort();
    assert.deepEqual(statuses, [201, 409]);

    // Certificate endpoint verified independently
    const cert = await (
      await fetch(`${base}/api/folio/test-api/certificate?at=0`, {
        headers: { Authorization: `Bearer ${curator}` },
      })
    ).json();
    assert.equal(verifyCertificate(cert).valid, true);
  } finally {
    proc.kill();
    await new Promise((res) => setTimeout(res, 200));
    try {
      fs.unlinkSync(tmpDb);
    } catch {}
  }
});
