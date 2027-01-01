const fs = require("node:fs");
const { probability, analyse, enumerateWorlds } = require("../dist/evidence");

const rows = JSON.parse(fs.readFileSync("data/archive.json", "utf8"));
const activeModel = JSON.parse(fs.readFileSync("data/model.json", "utf8"));
const shippedModel = fs.existsSync("data/model.logit-1.json")
  ? JSON.parse(fs.readFileSync("data/model.logit-1.json", "utf8"))
  : null;
const flood = JSON.parse(fs.readFileSync("data/flood.json", "utf8"));

const fitSet = rows.filter((r) => r.batch <= 75);
const devSet = rows.filter((r) => r.batch >= 76 && r.batch <= 90);
const train90 = rows.filter((r) => r.batch <= 90);
const testSet = rows.filter((r) => r.batch > 90);

const clamp = (p) => Math.min(1 - 1e-9, Math.max(1e-9, p));
const sigmoid = (z) => 1 / (1 + Math.exp(-Math.max(-50, Math.min(50, z))));
const mean = (a) => (a.length ? a.reduce((n, v) => n + v, 0) / a.length : null);

function summarize(predict, dataset) {
  const bins = Array.from({ length: 5 }, () => []);
  const errs = dataset.map((row) => {
    const p = clamp(predict(row));
    const idx = p === 1 ? 4 : Math.min(4, Math.floor(p * 5));
    bins[idx].push({ p, y: row.joined });
    return (p - row.joined) ** 2;
  });
  return {
    n: errs.length,
    brier: mean(errs),
    bands: bins.map((b, i) => ({
      band:
        i === 4
          ? `[${(i / 5).toFixed(1)}, 1.0]`
          : `[${(i / 5).toFixed(1)}, ${((i + 1) / 5).toFixed(1)})`,
      n: b.length,
      predicted: b.length ? mean(b.map((s) => s.p)) : null,
      observed: b.length ? mean(b.map((s) => s.y)) : null,
      empty: b.length === 0,
    })),
  };
}

function fitLogistic(data, featFn, epochs = 200, lr = 0.05, l2 = 0.0) {
  const dim = featFn(data[0]).length;
  const w = new Array(dim).fill(0);
  for (let epoch = 0; epoch < epochs; epoch++) {
    const step = lr / (1 + epoch * 0.01);
    for (const s of data) {
      const x = featFn(s);
      const p = sigmoid(x.reduce((a, b, i) => a + b * w[i], 0));
      const d = s.joined - p;
      for (let i = 0; i < dim; i++)
        w[i] += step * (x[i] * d - (i === 0 ? 0 : l2 * w[i]));
    }
  }
  return w;
}

const featLogit = (s) => [1, s.ink / 100, s.fibres / 100, s.gap / 25];
const featPoly = (s) => {
  const ink = s.ink / 100,
    fibres = s.fibres / 100,
    gap = s.gap / 25;
  return [1, ink, fibres, gap, ink * fibres, gap * gap];
};
const predW = (w, f) => (s) =>
  clamp(sigmoid(f(s).reduce((a, b, i) => a + b * w[i], 0)));

const constVal = mean(train90.map((r) => r.joined));
const constModel = {
  version: "constant-90",
  method: "constant",
  w: [constVal],
  constant: constVal,
};

const wLogitFit = fitLogistic(fitSet, featLogit, 200, 0.05, 0.0);
const wPolyFit = fitLogistic(fitSet, featPoly, 200, 0.05, 0.0005);
const wLogit90 = fitLogistic(train90, featLogit, 200, 0.05, 0.0);
const wPoly90 = fitLogistic(train90, featPoly, 200, 0.05, 0.0005);

// Verify offline prediction matches dist/evidence.probability exactly
let maxDiff = 0;
for (const row of testSet) {
  const offline = probability(row, activeModel);
  const service = probability(row);
  maxDiff = Math.max(maxDiff, Math.abs(offline - service));
}

// Find worst predicted row on test set under active model
const worst = testSet
  .map((row) => {
    const p = probability(row, activeModel);
    return { ...row, p, sqErr: (p - row.joined) ** 2 };
  })
  .sort((a, b) => b.sqErr - a.sqErr)
  .slice(0, 3);

// Compare flood rankings under active, shipped, and constant models
const floodActive = analyse([], flood, activeModel);
const floodShipped = shippedModel ? analyse([], flood, shippedModel) : null;
const floodConstant = analyse([], flood, constModel);

const report = {
  activeModelVersion: activeModel.version,
  offlineVsServiceMaxDiff: maxDiff,
  devSelection_76_90: {
    constant: summarize(() => mean(fitSet.map((r) => r.joined)), devSet).brier,
    logit: summarize(predW(wLogitFit, featLogit), devSet).brier,
    logitPoly: summarize(predW(wPolyFit, featPoly), devSet).brier,
  },
  testEvaluation_91_120: {
    constant: summarize(() => constVal, testSet),
    logit: summarize(predW(wLogit90, featLogit), testSet),
    logitPoly: summarize(predW(wPoly90, featPoly), testSet),
    activeModel: summarize((r) => probability(r, activeModel), testSet),
    shippedLogit1: shippedModel
      ? summarize((r) => probability(r, shippedModel), testSet)
      : null,
  },
  worstPredictedRows: worst,
  floodModelComparison: {
    active: {
      model: activeModel.version,
      verdict: floodActive.verdict,
      total: floodActive.total,
      transcriptions: floodActive.transcriptions,
      negative: floodActive.negative,
      positive: floodActive.positive,
      denialWeight: floodActive.confidence,
      topKey: floodActive.candidates[0]?.key,
      seamDiffs: floodActive.comparison.seamDiffs.slice(0, 3),
    },
    shippedLogit1: floodShipped
      ? {
          model: shippedModel.version,
          verdict: floodShipped.verdict,
          total: floodShipped.total,
          negative: floodShipped.negative,
          positive: floodShipped.positive,
          denialWeight: floodShipped.confidence,
          topKey: floodShipped.candidates[0]?.key,
        }
      : null,
    constant: {
      model: constModel.version,
      verdict: floodConstant.verdict,
      total: floodConstant.total,
      transcriptions: floodConstant.transcriptions,
      negative: floodConstant.negative,
      positive: floodConstant.positive,
      denialWeight: floodConstant.confidence,
      topKey: floodConstant.candidates[0]?.key,
    },
    invariantAcrossModels:
      floodActive.total === floodConstant.total &&
      floodActive.negative === floodConstant.negative &&
      floodActive.positive === floodConstant.positive &&
      floodActive.verdict === floodConstant.verdict,
  },
};

console.log(JSON.stringify(report, null, 2));
