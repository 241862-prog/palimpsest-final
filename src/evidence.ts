import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

export type Strip = {
  id: string;
  words: string;
  slots: number[];
  marks: string;
  ink: number;
  fibres: number;
  level: number;
  turn: boolean;
};

export type Fact = { kind: string; a: string; b: string };

export type Card = Fact & { box: string; yes: boolean };

export type Probe = Fact & { id: string; cost: number; patches: string[] };

export type Collection = {
  name: string;
  length: number;
  budget: number;
  allowance: number;
  fragments: Strip[];
  cards: Card[];
  tests: Probe[];
};

export type SeamModel = {
  version: string;
  method?: "constant" | "logit" | "logit-poly";
  w: number[];
  constant?: number;
  brier?: number;
  trainingRows?: number;
  features?: string[];
  transformations?: string[];
  trainBatches?: string;
  devBatches?: string;
  testBatches?: string;
  dataHash?: string;
  seed?: number;
  trainCommand?: string;
  means?: number[];
  stds?: number[];
};

export type Reading = {
  test: string;
  answer: string;
  revision: number;
  reason?: string;
  history?: {
    answer: string;
    revision: number;
    reason?: string;
    by?: string;
    at?: string;
  }[];
};

export type Position = { budget: number; readings: Reading[] };

export type Tile = Strip & { reverse: boolean; left: string; right: string };
export type Rows = Tile[][];

export type RejectedCard = Card & { actual: boolean };

export type SeamInfo = {
  from: string;
  to: string;
  row: number;
  col: number;
  ink: number;
  fibres: number;
  gap: number;
  p: number;
  logP: number;
};

export type World = {
  key: string;
  names: string[][];
  denied: boolean;
  rejected: string[];
  rejectedCards: RejectedCard[];
  rejectedByBox: Record<string, RejectedCard[]>;
  score: number;
  seams: SeamInfo[];
  lines: string[];
  transcriptionKey: string;
  answers: Record<string, "yes" | "no">;
};

export const PROB_EPS = 1e-9;
export const TIE_EPS = 1e-9;

export function clampProb(p: number): number {
  return Math.min(1 - PROB_EPS, Math.max(PROB_EPS, p));
}

export function hashJson(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex")
    .slice(0, 16);
}

const loadJson = (name: string) =>
  JSON.parse(readFileSync("data/" + name + ".json", "utf8"));

export const collection: Collection = loadJson(
  process.env.COLLECTION === "ash" ? "ash" : "flood",
);
export const collectionHash: string = hashJson(collection);

export const model: SeamModel = loadJson("model");

export function validateCollection(col: Collection): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (!col || typeof col !== "object") {
    return { valid: false, errors: ["Collection must be an object"] };
  }
  if (!Number.isInteger(col.length) || col.length < 4 || col.length > 7) {
    errors.push("Row length must be an integer between 4 and 7");
  }
  if (!Number.isInteger(col.budget) || col.budget < 0 || col.budget > 6) {
    errors.push("Opening budget must be an integer between 0 and 6");
  }
  if (!Number.isInteger(col.allowance) || col.allowance < 0) {
    errors.push("Legacy box allowance must be a non-negative integer");
  }
  if (!Array.isArray(col.fragments)) {
    errors.push("fragments must be an array");
    return { valid: false, errors };
  }
  if (col.fragments.length < 2 || col.fragments.length > 14) {
    errors.push("fragments count must be between 2 and 14");
  }
  if (col.fragments.length !== 2 * col.length) {
    errors.push("fragments count must equal 2 * length");
  }
  const fragIds = new Set<string>();
  for (const f of col.fragments) {
    if (!f.id || fragIds.has(f.id))
      errors.push(`Duplicate or empty fragment id: ${f.id}`);
    fragIds.add(f.id);
    if (typeof f.marks !== "string" || f.marks.length !== 2) {
      errors.push(`Fragment ${f.id} marks must be 2 characters`);
    }
    if (
      !Array.isArray(f.slots) ||
      !f.slots.length ||
      f.slots.some((sl) => !Number.isInteger(sl) || sl < 0 || sl >= col.length)
    ) {
      errors.push(`Fragment ${f.id} has invalid slots`);
    }
    if (typeof f.ink !== "number" || f.ink < 0 || f.ink > 100)
      errors.push(`Fragment ${f.id} ink out of range`);
    if (typeof f.fibres !== "number" || f.fibres < 0 || f.fibres > 100)
      errors.push(`Fragment ${f.id} fibres out of range`);
    if (typeof f.level !== "number" || f.level < 0 || f.level > 25)
      errors.push(`Fragment ${f.id} level out of range`);
    if (typeof f.turn !== "boolean")
      errors.push(`Fragment ${f.id} turn must be boolean`);
  }
  for (const req of ["A", "B", "Q", "N"]) {
    if (!fragIds.has(req)) errors.push(`Missing required fragment ${req}`);
  }
  if (!Array.isArray(col.cards) || col.cards.length > 12) {
    errors.push("cards must be an array of at most 12 items");
  } else {
    for (const c of col.cards) {
      if (!c.box || typeof c.box !== "string") errors.push("Card missing box");
      if (!["upper", "same", "turned", "before"].includes(c.kind))
        errors.push(`Invalid card kind: ${c.kind}`);
      if (!fragIds.has(c.a))
        errors.push(`Card references unknown fragment ${c.a}`);
      if ((c.kind === "same" || c.kind === "before") && !fragIds.has(c.b)) {
        errors.push(`Card references unknown fragment ${c.b}`);
      }
      if (typeof c.yes !== "boolean") errors.push("Card yes must be boolean");
    }
  }
  if (!Array.isArray(col.tests) || col.tests.length > 10) {
    errors.push("tests must be an array of at most 10 items");
  } else {
    const testIds = new Set<string>();
    for (const t of col.tests) {
      if (!t.id || testIds.has(t.id))
        errors.push(`Duplicate or empty test id: ${t.id}`);
      testIds.add(t.id);
      if (!Number.isInteger(t.cost) || t.cost <= 0)
        errors.push(`Test ${t.id} cost must be a positive integer`);
      if (!Array.isArray(t.patches) || !t.patches.length)
        errors.push(`Test ${t.id} must require at least one patch`);
      if (!["upper", "same", "turned", "before"].includes(t.kind))
        errors.push(`Test ${t.id} invalid kind`);
      if (!fragIds.has(t.a))
        errors.push(`Test ${t.id} references unknown fragment ${t.a}`);
      if ((t.kind === "same" || t.kind === "before") && !fragIds.has(t.b)) {
        errors.push(`Test ${t.id} references unknown fragment ${t.b}`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

export function featurize(
  s: { ink: number; fibres: number; gap: number },
  m: SeamModel = model,
): number[] {
  const ink = Math.min(100, Math.max(0, s.ink)) / 100;
  const fibres = Math.min(100, Math.max(0, s.fibres)) / 100;
  const gap = Math.min(25, Math.max(0, s.gap)) / 25;
  if (m.method === "logit-poly") {
    return [1, ink, fibres, gap, ink * fibres, gap * gap];
  }
  return [1, ink, fibres, gap];
}

export function probability(
  s: { ink: number; fibres: number; gap: number },
  m: SeamModel = model,
): number {
  if (
    m.method === "constant" ||
    (m.w.length === 1 && m.constant !== undefined)
  ) {
    return clampProb(m.constant ?? m.w[0]);
  }
  const x = featurize(s, m);
  const z = x.reduce((n, v, i) => n + v * (m.w[i] ?? 0), 0);
  const raw = 1 / (1 + Math.exp(-Math.max(-50, Math.min(50, z))));
  return clampProb(raw);
}

export function holds(rows: Rows, rule: Fact): boolean {
  const aRow = rows.findIndex((row) => row.some((t) => t.id === rule.a));
  const bRow = rows.findIndex((row) => row.some((t) => t.id === rule.b));
  if (aRow === -1) return false;
  switch (rule.kind) {
    case "upper":
      return aRow === 0;
    case "same":
      return bRow !== -1 && aRow === bRow;
    case "turned":
      return rows[aRow].some((t) => t.id === rule.a && t.reverse);
    case "before": {
      if (bRow === -1 || aRow !== bRow) return false;
      const aCol = rows[aRow].findIndex((t) => t.id === rule.a);
      const bCol = rows[aRow].findIndex((t) => t.id === rule.b);
      return aCol < bCol;
    }
    default:
      return false;
  }
}

export const join = (left: string, right: string): boolean => {
  if (left === "^" || left === "$" || right === "^" || right === "$") {
    return false;
  }
  return left === "?" || right === "?" || left === right;
};

function edge(
  a: Tile,
  b: Tile,
  row: number,
  col: number,
  m: SeamModel,
): SeamInfo {
  const x = {
    ink: 100 - Math.abs(a.ink - b.ink),
    fibres: 100 - Math.abs(a.fibres - b.fibres),
    gap: Math.abs(a.level - b.level),
  };
  const p = probability(x, m);
  return { from: a.id, to: b.id, row, col, ...x, p, logP: Math.log(p) };
}

function describe(rows: Rows, col: Collection, m: SeamModel): World {
  const rejectedCards: RejectedCard[] = [];
  const rejectedByBox: Record<string, RejectedCard[]> = {};
  for (const c of col.cards) {
    const actual = holds(rows, c);
    if (actual !== c.yes) {
      const rc: RejectedCard = { ...c, actual };
      rejectedCards.push(rc);
      (rejectedByBox[c.box] ||= []).push(rc);
    }
  }
  const rejected = Object.keys(rejectedByBox).sort();
  const seams = rows.flatMap((row, r) =>
    row.slice(1).map((b, i) => edge(row[i], b, r, i + 1, m)),
  );
  const names = rows.map((row) =>
    row.map((t) => t.id + (t.reverse ? "-" : "+")),
  );
  const key = names.map((row) => row.join(".")).join("/");
  const score = seams.reduce((n, e) => n + e.logP, 0);
  const denied = holds(rows, { kind: "same", a: "Q", b: "N" });
  const lines = rows.map((r) => r.map((t) => t.words).join(" "));
  const transcriptionKey = lines.join(" / ");
  const answers = Object.fromEntries(
    col.tests.map((t) => [t.id, holds(rows, t) ? "yes" : "no"]),
  ) as Record<string, "yes" | "no">;
  return {
    key,
    names,
    denied,
    rejected,
    rejectedCards,
    rejectedByBox,
    score,
    seams,
    lines,
    transcriptionKey,
    answers,
  };
}

export function enumerateWorlds(
  col: Collection = collection,
  m: SeamModel = model,
  allowanceOverride?: number,
): World[] {
  const limit = allowanceOverride ?? col.allowance;
  const out: World[] = [];
  const size = col.length;
  const used = new Set<string>();
  const rows: Rows = [[], []];
  function visit(n: number) {
    if (n === 2 * size) {
      const w = describe(rows, col, m);
      if (w.rejected.length <= limit) out.push(w);
      return;
    }
    const colIdx = n % size;
    const r = Math.floor(n / size);
    const line = rows[r];
    for (const s of col.fragments) {
      if (
        used.has(s.id) ||
        !s.slots.includes(colIdx) ||
        (colIdx === 0 && s.id !== (r === 0 ? "A" : "B"))
      ) {
        continue;
      }
      for (const reverse of s.turn ? [false, true] : [false]) {
        const left = s.marks[reverse ? 1 : 0];
        const right = s.marks[reverse ? 0 : 1];
        if (colIdx === 0 && left !== "^") continue;
        if (colIdx === size - 1 && right !== "$") continue;
        if (colIdx > 0 && !join(line[colIdx - 1].right, left)) continue;
        line.push({ ...s, reverse, left, right });
        used.add(s.id);
        visit(n + 1);
        used.delete(s.id);
        line.pop();
      }
    }
  }
  visit(0);
  return out.sort(
    (a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}

const defaultWorlds = enumerateWorlds(collection, model);

const worldsCache = new WeakMap<Collection, Map<string, World[]>>();
export function getWorlds(
  col: Collection = collection,
  m: SeamModel = model,
  allowanceOverride?: number,
): World[] {
  if (col === collection && m === model && allowanceOverride === undefined) {
    return defaultWorlds;
  }
  let byKey = worldsCache.get(col);
  if (!byKey) {
    byKey = new Map();
    worldsCache.set(col, byKey);
  }
  const cacheKey = `${m.version}|${hashJson(m.w)}|${allowanceOverride ?? col.allowance}`;
  let w = byKey.get(cacheKey);
  if (!w) {
    w = enumerateWorlds(col, m, allowanceOverride);
    byKey.set(cacheKey, w);
  }
  return w;
}

export function survivorsFrom(
  allWorlds: World[],
  readings: Reading[],
): World[] {
  return allWorlds.filter((w) =>
    readings.every(
      (r) => r.answer === "blank" || w.answers[r.test] === r.answer,
    ),
  );
}

export function counts(pool: World[]) {
  const negative = pool.filter((w) => w.denied).length;
  const positive = pool.length - negative;
  return {
    negative,
    positive,
    pairs: negative * positive,
  };
}

export function explainPlacement(
  key: string,
  readings: Reading[],
  col: Collection = collection,
  m: SeamModel = model,
  allowanceOverride?: number,
): {
  admitted: boolean;
  key: string;
  reasons: string[];
  world: World | null;
  violations: {
    physical: string[];
    boxes: string[];
    readings: string[];
  };
} {
  const physical: string[] = [];
  const boxes: string[] = [];
  const readingIssues: string[] = [];
  const limit = allowanceOverride ?? col.allowance;

  if (typeof key !== "string" || !key.includes("/")) {
    return {
      admitted: false,
      key: String(key ?? ""),
      reasons: ["Key must have Dawn and Dusk separated by '/'"],
      world: null,
      violations: {
        physical: ["Missing '/' row separator"],
        boxes,
        readings: readingIssues,
      },
    };
  }
  const parts = key.split("/");
  if (parts.length !== 2) {
    return {
      admitted: false,
      key,
      reasons: ["Expected exactly two rows (Dawn / Dusk)"],
      world: null,
      violations: {
        physical: ["Expected exactly two rows"],
        boxes,
        readings: readingIssues,
      },
    };
  }
  const byId = new Map(col.fragments.map((f) => [f.id, f]));
  const used = new Set<string>();
  const rows: Rows = [[], []];

  for (let r = 0; r < 2; r++) {
    const tokens = parts[r].split(".").filter(Boolean);
    if (tokens.length !== col.length) {
      physical.push(
        `${r === 0 ? "Dawn" : "Dusk"} has ${tokens.length} fragments; expected ${col.length}`,
      );
      continue;
    }
    for (let c = 0; c < tokens.length; c++) {
      const tok = tokens[c];
      const match = /^([A-Za-z0-9]+)([+-])$/.exec(tok);
      if (!match) {
        physical.push(
          `Invalid token '${tok}' at ${r === 0 ? "Dawn" : "Dusk"} col ${c}`,
        );
        continue;
      }
      const [, id, sign] = match;
      const frag = byId.get(id);
      if (!frag) {
        physical.push(`Unknown fragment '${id}'`);
        continue;
      }
      if (used.has(id))
        physical.push(`Fragment '${id}' appears more than once`);
      used.add(id);
      const reverse = sign === "-";
      if (reverse && !frag.turn)
        physical.push(`Fragment '${id}' cannot be reversed`);
      if (c === 0 && id !== (r === 0 ? "A" : "B")) {
        physical.push(
          `${r === 0 ? "Dawn" : "Dusk"} col 0 must be ${r === 0 ? "A" : "B"}, got ${id}`,
        );
      }
      if (!frag.slots.includes(c)) {
        physical.push(
          `Fragment '${id}' cannot occupy column ${c} (allowed: ${frag.slots.join(", ")})`,
        );
      }
      const left = frag.marks[reverse ? 1 : 0];
      const right = frag.marks[reverse ? 0 : 1];
      if (c === 0 && left !== "^")
        physical.push(`Exterior left edge of ${id} must be '^', got '${left}'`);
      if (c === col.length - 1 && right !== "$")
        physical.push(
          `Exterior right edge of ${id} must be '$', got '${right}'`,
        );
      if (c > 0 && rows[r].length === c) {
        const prev = rows[r][c - 1];
        if (!join(prev.right, left)) {
          physical.push(
            `Seam mismatch between ${prev.id} (${prev.right}) and ${id} (${left}) at ${r === 0 ? "Dawn" : "Dusk"} col ${c}`,
          );
        }
      }
      rows[r].push({ ...frag, reverse, left, right });
    }
  }
  for (const f of col.fragments) {
    if (!used.has(f.id)) physical.push(`Missing fragment '${f.id}'`);
  }
  if (physical.length > 0) {
    return {
      admitted: false,
      key,
      reasons: physical,
      world: null,
      violations: { physical, boxes, readings: readingIssues },
    };
  }
  const w = describe(rows, col, m);
  if (w.rejected.length > limit) {
    boxes.push(
      `Disputed boxes (${w.rejected.length}: ${w.rejected.join(", ")}) exceed allowance (${limit})`,
    );
  }
  for (const r of readings) {
    if (r.answer !== "blank" && w.answers[r.test] !== r.answer) {
      readingIssues.push(
        `Inspection ${r.test} recorded '${r.answer}', but this arrangement gives '${w.answers[r.test]}'`,
      );
    }
  }
  const reasons = [...physical, ...boxes, ...readingIssues];
  return {
    admitted: reasons.length === 0,
    key: w.key,
    reasons,
    world: w,
    violations: { physical, boxes, readings: readingIssues },
  };
}

export function inspect(
  key: string,
  readings: Reading[],
  col: Collection = collection,
  m: SeamModel = model,
  allowanceOverride?: number,
): World | null {
  return (
    survivorsFrom(getWorlds(col, m, allowanceOverride), readings).find(
      (w) => w.key === key,
    ) ?? null
  );
}

export function diffWorlds(a: World | undefined, b: World | undefined) {
  if (!a || !b) return { changedPositions: [], seamDiffs: [] };
  const changedPositions: {
    row: number;
    col: number;
    from: string;
    to: string;
  }[] = [];
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < a.names[r].length; c++) {
      if (a.names[r][c] !== b.names[r][c]) {
        changedPositions.push({
          row: r,
          col: c,
          from: a.names[r][c],
          to: b.names[r][c],
        });
      }
    }
  }
  const seamDiffs = a.seams
    .map((sa, idx) => {
      const sb = b.seams[idx];
      return {
        row: sa.row,
        col: sa.col,
        aSeam: `${sa.from}->${sa.to}`,
        bSeam: `${sb.from}->${sb.to}`,
        aLogP: sa.logP,
        bLogP: sb.logP,
        diff: sa.logP - sb.logP,
      };
    })
    .sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff));
  return { changedPositions, seamDiffs };
}

export function museumLabel(
  verdict: string,
  total: number,
  negative: number,
  positive: number,
  readings: Reading[],
  folioId?: string,
): string {
  const nonblank = readings.filter((r) => r.answer !== "blank");
  const cited = nonblank.length
    ? nonblank.map((r) => `${r.test}=${r.answer}`).join(", ")
    : "opening legacy evidence alone";
  const prefix = folioId ? `Folio ${folioId}: ` : "";
  if (verdict === "Denied") {
    return `${prefix}Every surviving reconstruction (${total}) pairs the queen with "not", based on ${cited}. The texts therefore deny that she ordered the gates opened. This label describes only the wording of the surviving strips, not a historical verdict on the queen's conduct.`;
  }
  if (verdict === "Affirmed") {
    return `${prefix}Every surviving reconstruction (${total}) separates the queen from "not", based on ${cited}. The texts therefore affirm that she ordered the gates opened. This label describes only the wording of the surviving strips, not a historical verdict on the queen's conduct.`;
  }
  if (verdict === "Conflict") {
    return `${prefix}No physical reconstruction agrees with ${cited} together with the opening evidence. The archive suspends any categorical inscription until the disputed readings are reviewed. This conflict concerns document consistency, not a historical verdict on the queen's conduct.`;
  }
  return `${prefix}The evidence remains disputed: ${negative} surviving reconstruction(s) deny and ${positive} affirm the queen's order (${total} total) under ${cited}. Both readings survive; no categorical inscription is warranted. This finding concerns the text alone, not a historical verdict on the queen's conduct.`;
}

export function analyse(
  readings: Reading[],
  col: Collection = collection,
  m: SeamModel = model,
  allowanceOverride?: number,
) {
  const all = getWorlds(col, m, allowanceOverride);
  const pool = survivorsFrom(all, readings);
  const { negative, positive, pairs } = counts(pool);
  const verdict = !pool.length
    ? "Conflict"
    : !negative
      ? "Affirmed"
      : !positive
        ? "Denied"
        : "Disputed";
  const transcriptions = new Set(pool.map((w) => w.transcriptionKey)).size;
  const maxScore = pool[0]?.score ?? 0;
  const weights = pool.map((w) => Math.exp(w.score - maxScore));
  const mass = weights.reduce((a, b) => a + b, 0);
  const weightByKey = new Map<string, number>();
  if (mass) {
    pool.forEach((w, i) => weightByKey.set(w.key, weights[i] / mass));
  }
  const sample = pool.slice(0, 12);
  const strongestDenial = pool.find((w) => w.denied) ?? null;
  const strongestAffirmation = pool.find((w) => !w.denied) ?? null;
  const contrastWorld = pool.find(
    (w) => pool[0] && w.denied !== pool[0].denied,
  );
  const comparison =
    strongestDenial && strongestAffirmation
      ? diffWorlds(strongestDenial, strongestAffirmation)
      : { changedPositions: [], seamDiffs: [] };
  const witnessDiff =
    pool[0] && contrastWorld
      ? diffWorlds(pool[0], contrastWorld)
      : { changedPositions: [], seamDiffs: [] };

  return {
    verdict,
    negative,
    positive,
    pairs,
    total: pool.length,
    transcriptions,
    allowance: allowanceOverride ?? col.allowance,
    collectionName: col.name,
    modelVersion: m.version,
    confidence: mass
      ? weights.filter((_, i) => pool[i].denied).reduce((a, b) => a + b, 0) /
        mass
      : null,
    candidates: sample.map((w) => ({
      key: w.key,
      score: w.score,
      weight: weightByKey.get(w.key) ?? 0,
      denied: w.denied,
      lines: w.lines,
      names: w.names,
      rejected: w.rejected,
      rejectedByBox: w.rejectedByBox,
      seams: w.seams,
    })),
    contrast: contrastWorld?.key ?? null,
    strongestDenial: strongestDenial
      ? {
          key: strongestDenial.key,
          score: strongestDenial.score,
          weight: weightByKey.get(strongestDenial.key) ?? 0,
          lines: strongestDenial.lines,
        }
      : null,
    strongestAffirmation: strongestAffirmation
      ? {
          key: strongestAffirmation.key,
          score: strongestAffirmation.score,
          weight: weightByKey.get(strongestAffirmation.key) ?? 0,
          lines: strongestAffirmation.lines,
        }
      : null,
    comparison,
    witnessDiff,
    museumLabel: museumLabel(
      verdict,
      pool.length,
      negative,
      positive,
      readings,
    ),
  };
}

export function usedPatchesOf(
  s: Position,
  col: Collection = collection,
): string[] {
  const patches = new Set<string>();
  for (const r of s.readings) {
    const t = col.tests.find((x) => x.id === r.test);
    if (t) t.patches.forEach((p) => patches.add(p));
  }
  return Array.from(patches).sort();
}

export function remaining(s: Position, col: Collection = collection): Probe[] {
  const usedPatches = new Set(usedPatchesOf(s, col));
  const usedTests = new Set(s.readings.map((r) => r.test));
  return col.tests.filter(
    (t) =>
      t.cost <= s.budget &&
      !usedTests.has(t.id) &&
      !t.patches.some((p) => usedPatches.has(p)),
  );
}

export type PolicyNode = {
  decision: string; // "STOP" or test id
  worst: number;
  expected: number;
  expectedCost: number;
  branches: PolicyBranch[];
};

export type PolicyBranch = {
  answer: "yes" | "no" | "blank";
  probability: number;
  size: number;
  negative: number;
  positive: number;
  pairs: number;
  budgetAfter: number;
  blankAvailableAfter: boolean;
  child?: PolicyNode;
};

function equalExp(a: number, b: number): boolean {
  return Math.abs(a - b) <= TIE_EPS;
}

export function compareDecisions(
  a: {
    decision: string;
    worst: number;
    expected: number;
    expectedCost: number;
  },
  b: {
    decision: string;
    worst: number;
    expected: number;
    expectedCost: number;
  },
): number {
  if (a.worst !== b.worst) return a.worst - b.worst;
  if (!equalExp(a.expected, b.expected)) return a.expected - b.expected;
  if (!equalExp(a.expectedCost, b.expectedCost))
    return a.expectedCost - b.expectedCost;
  if (a.decision === b.decision) return 0;
  if (a.decision === "STOP") return -1;
  if (b.decision === "STOP") return 1;
  return a.decision < b.decision ? -1 : 1;
}

function subsetMask(indices: number[]): string {
  // Compact exact bitmask in hex for memoization
  if (!indices.length) return "0";
  let mask = 0n;
  for (const idx of indices) mask |= 1n << BigInt(idx);
  return mask.toString(16);
}

export function recommend(
  s: Position,
  col: Collection = collection,
  m: SeamModel = model,
  maxExpandDepth = 2,
) {
  const start = performance.now();
  const allWorlds = getWorlds(col, m);
  const startIndices: number[] = [];
  allWorlds.forEach((w, i) => {
    if (
      s.readings.every(
        (r) => r.answer === "blank" || w.answers[r.test] === r.answer,
      )
    ) {
      startIndices.push(i);
    }
  });
  const startPool = startIndices.map((i) => allWorlds[i]);
  const startCounts = counts(startPool);
  const startBlank = !s.readings.some((r) => r.answer === "blank");

  if (!startPool.length) {
    return {
      suspended: true,
      reason: "Conflict suspends planning until the evidence is reviewed.",
      preferred: null,
      choices: [] as PolicyNode[],
      greedy: null,
      states: 0,
      elapsedMs: Number((performance.now() - start).toFixed(3)),
    };
  }

  const usedPatches = new Set(usedPatchesOf(s, col));
  const usedTests = new Set(s.readings.map((r) => r.test));
  const initialTests = col.tests
    .filter(
      (t) => !usedTests.has(t.id) && !t.patches.some((p) => usedPatches.has(p)),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const memo = new Map<string, { best: PolicyNode; choices: PolicyNode[] }>();

  function solve(
    indices: number[],
    tests: Probe[],
    credits: number,
    blankAvailable: boolean,
  ): { best: PolicyNode; choices: PolicyNode[] } {
    const pool = indices.map((i) => allWorlds[i]);
    const c = counts(pool);
    const key = `${subsetMask(indices)}|${credits}|${blankAvailable ? 1 : 0}|${tests.map((t) => t.id).join(",")}`;
    const hit = memo.get(key);
    if (hit) return hit;

    const stopNode: PolicyNode = {
      decision: "STOP",
      worst: c.pairs,
      expected: c.pairs,
      expectedCost: 0,
      branches: [],
    };

    const affordable =
      c.pairs > 0 ? tests.filter((t) => t.cost <= credits) : [];
    const choices: PolicyNode[] = [stopNode];

    for (const t of affordable) {
      const rest = tests.filter(
        (u) => u.id !== t.id && !u.patches.some((p) => t.patches.includes(p)),
      );
      const yesIdx: number[] = [];
      const noIdx: number[] = [];
      for (const idx of indices) {
        if (allWorlds[idx].answers[t.id] === "yes") yesIdx.push(idx);
        else noIdx.push(idx);
      }
      const total = indices.length;
      const nonBlankMass = blankAvailable ? 0.8 : 1.0;
      const branches: PolicyBranch[] = [];
      if (yesIdx.length > 0) {
        const sub = solve(yesIdx, rest, credits - t.cost, blankAvailable);
        const sc = counts(yesIdx.map((i) => allWorlds[i]));
        branches.push({
          answer: "yes",
          probability: (nonBlankMass * yesIdx.length) / total,
          size: yesIdx.length,
          negative: sc.negative,
          positive: sc.positive,
          pairs: sc.pairs,
          budgetAfter: credits - t.cost,
          blankAvailableAfter: blankAvailable,
          child: sub.best,
        });
      }
      if (noIdx.length > 0) {
        const sub = solve(noIdx, rest, credits - t.cost, blankAvailable);
        const sc = counts(noIdx.map((i) => allWorlds[i]));
        branches.push({
          answer: "no",
          probability: (nonBlankMass * noIdx.length) / total,
          size: noIdx.length,
          negative: sc.negative,
          positive: sc.positive,
          pairs: sc.pairs,
          budgetAfter: credits - t.cost,
          blankAvailableAfter: blankAvailable,
          child: sub.best,
        });
      }
      if (blankAvailable) {
        const sub = solve(indices, rest, credits - t.cost, false);
        branches.push({
          answer: "blank",
          probability: 0.2,
          size: total,
          negative: c.negative,
          positive: c.positive,
          pairs: c.pairs,
          budgetAfter: credits - t.cost,
          blankAvailableAfter: false,
          child: sub.best,
        });
      }
      const worst = Math.max(...branches.map((b) => b.child!.worst));
      const expected = branches.reduce(
        (acc, b) => acc + b.probability * b.child!.expected,
        0,
      );
      const expectedCost =
        t.cost +
        branches.reduce(
          (acc, b) => acc + b.probability * b.child!.expectedCost,
          0,
        );
      choices.push({ decision: t.id, worst, expected, expectedCost, branches });
    }

    choices.sort(compareDecisions);
    const res = { best: choices[0], choices };
    memo.set(key, res);
    return res;
  }

  function prune(node: PolicyNode, depth: number): PolicyNode {
    return {
      decision: node.decision,
      worst: node.worst,
      expected: node.expected,
      expectedCost: node.expectedCost,
      branches: node.branches.map((b) => ({
        answer: b.answer,
        probability: b.probability,
        size: b.size,
        negative: b.negative,
        positive: b.positive,
        pairs: b.pairs,
        budgetAfter: b.budgetAfter,
        blankAvailableAfter: b.blankAvailableAfter,
        ...(depth > 0 && b.child ? { child: prune(b.child, depth - 1) } : {}),
      })),
    };
  }

  const root = solve(startIndices, initialTests, s.budget, startBlank);

  // Cheapest legal inspection baseline (tie-break by ascending id)
  const legalNow = initialTests.filter((t) => t.cost <= s.budget);
  const greedyTest =
    startCounts.pairs > 0 && legalNow.length
      ? [...legalNow].sort(
          (a, b) => a.cost - b.cost || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )[0]
      : null;
  const greedyChoice = greedyTest
    ? (root.choices.find((ch) => ch.decision === greedyTest.id) ?? null)
    : (root.choices.find((ch) => ch.decision === "STOP") ?? null);

  return {
    suspended: false,
    verdict: !startCounts.negative
      ? "Affirmed"
      : !startCounts.positive
        ? "Denied"
        : "Disputed",
    pairs: startCounts.pairs,
    blankAvailable: startBlank,
    preferred: prune(root.best, maxExpandDepth),
    choices: root.choices.map((ch) => prune(ch, maxExpandDepth)),
    greedy: greedyChoice ? prune(greedyChoice, maxExpandDepth) : null,
    states: memo.size,
    elapsedMs: Number((performance.now() - start).toFixed(3)),
    modelVersion: m.version,
    collectionName: col.name,
  };
}

function subsetsBySize<T>(items: T[], maxSize = items.length): T[][] {
  const out: T[][] = [];
  function build(start: number, target: number, cur: T[]) {
    if (cur.length === target) {
      out.push([...cur]);
      return;
    }
    for (let i = start; i <= items.length - (target - cur.length); i++) {
      cur.push(items[i]);
      build(i + 1, target, cur);
      cur.pop();
    }
  }
  for (let k = 0; k <= maxSize; k++) build(0, k, []);
  return out;
}

export function explain(
  readings: Reading[],
  col: Collection = collection,
  m: SeamModel = model,
  allowanceOverride?: number,
) {
  const all = getWorlds(col, m, allowanceOverride);
  const nonblank = [...readings]
    .filter((r) => r.answer !== "blank")
    .sort((a, b) => (a.test < b.test ? -1 : a.test > b.test ? 1 : 0));
  const pool = survivorsFrom(all, nonblank);
  const c = counts(pool);
  const verdict = !pool.length
    ? "Conflict"
    : !c.negative
      ? "Affirmed"
      : !c.positive
        ? "Denied"
        : "Disputed";

  const openingPool = survivorsFrom(all, []);
  const openingVerdict = !openingPool.length
    ? "Conflict"
    : !counts(openingPool).negative
      ? "Affirmed"
      : !counts(openingPool).positive
        ? "Denied"
        : "Disputed";

  if (verdict === "Affirmed" || verdict === "Denied") {
    let testedSmaller = 0;
    let minimal: Reading[] = nonblank;
    for (const sub of subsetsBySize(nonblank)) {
      const sp = survivorsFrom(all, sub);
      const sc = counts(sp);
      const sv = !sp.length
        ? "Conflict"
        : !sc.negative
          ? "Affirmed"
          : !sc.positive
            ? "Denied"
            : "Disputed";
      if (sv === verdict) {
        minimal = sub;
        break;
      }
      testedSmaller++;
    }
    return {
      kind: "support" as const,
      verdict,
      total: pool.length,
      witness: pool[0].key,
      minimal: minimal.map((r) => ({
        test: r.test,
        answer: r.answer,
        revision: r.revision,
      })),
      minimalSize: minimal.length,
      testedSmallerCount: testedSmaller,
      openingVerdict,
      note:
        minimal.length === 0
          ? `Opening legacy evidence alone establishes ${verdict}.`
          : `Smallest nonblank subset forcing ${verdict} (checked all ${testedSmaller} smaller subsets in lexicographical order).`,
    };
  }

  if (verdict === "Conflict") {
    if (!openingPool.length) {
      return {
        kind: "conflict" as const,
        verdict,
        openingInconsistent: true,
        minimalConflict: [] as { test: string; answer: string }[],
        minimalWithdrawal: null,
        testedSmallerConflicts: 0,
        testedSmallerWithdrawals: 0,
        note: "Opening evidence alone is inconsistent; no withdrawal of modern readings can repair it.",
      };
    }
    let testedConflicts = 0;
    let minimalConflict: Reading[] = nonblank;
    for (const sub of subsetsBySize(nonblank)) {
      if (survivorsFrom(all, sub).length === 0) {
        minimalConflict = sub;
        break;
      }
      testedConflicts++;
    }
    let testedWithdrawals = 0;
    let minimalWithdrawal: Reading[] = nonblank;
    for (const withdraw of subsetsBySize(nonblank)) {
      const drop = new Set(withdraw.map((r) => r.test));
      const kept = nonblank.filter((r) => !drop.has(r.test));
      if (survivorsFrom(all, kept).length > 0) {
        minimalWithdrawal = withdraw;
        break;
      }
      testedWithdrawals++;
    }
    return {
      kind: "conflict" as const,
      verdict,
      openingInconsistent: false,
      minimalConflict: minimalConflict.map((r) => ({
        test: r.test,
        answer: r.answer,
      })),
      minimalWithdrawal: minimalWithdrawal.map((r) => ({
        test: r.test,
        answer: r.answer,
      })),
      testedSmallerConflicts: testedConflicts,
      testedSmallerWithdrawals: testedWithdrawals,
      note: "The minimal conflict (MUS) is the smallest core of readings that cannot jointly hold. The minimal withdrawal (MCS) is the smallest set of readings whose temporary removal restores at least one admissible arrangement. They answer different questions: diagnosis vs minimal repair.",
    };
  }

  // Disputed
  const a = pool[0];
  const b = pool.find((w) => w.denied !== a.denied)!;
  const diff = diffWorlds(a, b);
  return {
    kind: "disputed" as const,
    verdict,
    total: pool.length,
    negative: c.negative,
    positive: c.positive,
    pairs: c.pairs,
    witnesses: {
      primary: {
        key: a.key,
        denied: a.denied,
        lines: a.lines,
        names: a.names,
        rejectedByBox: a.rejectedByBox,
      },
      opposing: {
        key: b.key,
        denied: b.denied,
        lines: b.lines,
        names: b.names,
        rejectedByBox: b.rejectedByBox,
      },
    },
    changedPositions: diff.changedPositions,
    constrainingReadings: nonblank.map((r) => ({
      test: r.test,
      answer: r.answer,
    })),
    constrainingCards: col.cards,
    note: "Both readings survive. Use the opposing witnesses to compare changed strip positions and constraining evidence.",
  };
}

export function buildCertificate(
  folioId: string,
  version: number,
  s: Position,
  col: Collection = collection,
  m: SeamModel = model,
) {
  const analysis = analyse(s.readings, col, m);
  const explanation = explain(s.readings, col, m);
  const pool = survivorsFrom(getWorlds(col, m), s.readings);
  const certificate = {
    schema: "palimpsest-certificate-1",
    generatedAt: new Date().toISOString(),
    folioId,
    version,
    collectionName: col.name,
    collectionHash: hashJson(col),
    modelVersion: m.version,
    budget: s.budget,
    readings: s.readings.map((r) => ({
      test: r.test,
      answer: r.answer,
      revision: r.revision,
    })),
    verdict: analysis.verdict,
    counts: {
      total: analysis.total,
      transcriptions: analysis.transcriptions,
      negative: analysis.negative,
      positive: analysis.positive,
      pairs: analysis.pairs,
    },
    witnesses:
      analysis.verdict === "Disputed"
        ? {
            primary: pool[0].key,
            opposing:
              pool.find((w) => w.denied !== pool[0].denied)?.key ?? null,
          }
        : pool.length > 0
          ? { supporting: pool[0].key }
          : null,
    explanation,
    collection: col,
    policy: recommend(s, col, m, 6),
  };
  return certificate;
}
