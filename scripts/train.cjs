const fs = require("node:fs");
const crypto = require("node:crypto");

const raw = fs.readFileSync("data/archive.json", "utf8");
const rows = JSON.parse(raw);
const dataHash = crypto
  .createHash("sha256")
  .update(raw)
  .digest("hex")
  .slice(0, 16);

const fitSet = rows.filter((r) => r.batch >= 1 && r.batch <= 75);
const devSet = rows.filter((r) => r.batch >= 76 && r.batch <= 90);
const trainFull = rows.filter((r) => r.batch >= 1 && r.batch <= 90);
const testSet = rows.filter((r) => r.batch >= 91 && r.batch <= 120);

const clamp = (p) => Math.min(1 - 1e-9, Math.max(1e-9, p));
const sigmoid = (z) => 1 / (1 + Math.exp(-Math.max(-50, Math.min(50, z))));
const mean = (a) => (a.length ? a.reduce((n, v) => n + v, 0) / a.length : null);
const brier = (data, fn) =>
  mean(data.map((r) => (clamp(fn(r)) - r.joined) ** 2));

const featLogit = (s) => [1, s.ink / 100, s.fibres / 100, s.gap / 25];
const featPoly = (s) => {
  const ink = s.ink / 100;
  const fibres = s.fibres / 100;
  const gap = s.gap / 25;
  return [1, ink, fibres, gap, ink * fibres, gap * gap];
};

function fitLogistic(data, featFn, epochs = 200, lr = 0.05, l2 = 0.0005) {
  const dim = featFn(data[0]).length;
  const w = new Array(dim).fill(0);
  // Deterministic epoch updates over batch-ordered data
  for (let epoch = 0; epoch < epochs; epoch++) {
    const step = lr / (1 + epoch * 0.01);
    for (const s of data) {
      const x = featFn(s);
      const p = sigmoid(x.reduce((a, b, i) => a + b * w[i], 0));
      const delta = s.joined - p;
      for (let i = 0; i < dim; i++) {
        const reg = i === 0 ? 0 : l2 * w[i];
        w[i] += step * (x[i] * delta - reg);
      }
    }
  }
  return w;
}

const makePredictor = (w, featFn) => (s) =>
  clamp(sigmoid(featFn(s).reduce((a, b, i) => a + b * w[i], 0)));

// 1. Constant baseline on fit set (1..75)
const cFit = mean(fitSet.map((r) => r.joined));
const cDevBrier = brier(devSet, () => cFit);

// 2. Logistic regression on fit set (1..75)
const wLogitFit = fitLogistic(fitSet, featLogit, 200, 0.05, 0.0);
const logitDevBrier = brier(devSet, makePredictor(wLogitFit, featLogit));

// 3. Logistic regression with interaction & quadratic gap term + L2 on fit set (1..75)
const wPolyFit = fitLogistic(fitSet, featPoly, 200, 0.05, 0.0005);
const polyDevBrier = brier(devSet, makePredictor(wPolyFit, featPoly));

const candidates = [
  { method: "constant", devBrier: cDevBrier },
  { method: "logit", devBrier: logitDevBrier },
  { method: "logit-poly", devBrier: polyDevBrier },
].sort((a, b) => a.devBrier - b.devBrier);

const chosen = candidates[0].method;

// Refit selected method on batches 1..90 (final test 91..120 never touched during selection)
let finalModel;
if (chosen === "constant") {
  const c = mean(trainFull.map((r) => r.joined));
  finalModel = {
    version: "constant-2",
    method: "constant",
    w: [c],
    constant: c,
    features: ["intercept"],
    transformations: ["fitting-set positive fraction"],
  };
} else if (chosen === "logit") {
  const w = fitLogistic(trainFull, featLogit, 200, 0.05, 0.0);
  finalModel = {
    version: "logit-2",
    method: "logit",
    w,
    features: ["1", "ink/100", "fibres/100", "gap/25"],
    transformations: [
      "ink clamped [0,100] scaled by 1/100",
      "fibres clamped [0,100] scaled by 1/100",
      "gap clamped [0,25] scaled by 1/25",
    ],
  };
} else {
  const w = fitLogistic(trainFull, featPoly, 200, 0.05, 0.0005);
  finalModel = {
    version: "logit-poly-2",
    method: "logit-poly",
    w,
    features: [
      "1",
      "ink/100",
      "fibres/100",
      "gap/25",
      "(ink/100)*(fibres/100)",
      "(gap/25)^2",
    ],
    transformations: [
      "ink clamped [0,100] scaled by 1/100",
      "fibres clamped [0,100] scaled by 1/100",
      "gap clamped [0,25] scaled by 1/25",
      "interaction term ink*fibres",
      "quadratic term gap^2",
      "L2 regularization 0.0005 on non-intercept weights",
    ],
  };
}

const predFinal =
  chosen === "constant"
    ? () => finalModel.constant
    : makePredictor(finalModel.w, chosen === "logit" ? featLogit : featPoly);

const testBrier = brier(testSet, predFinal);

const record = {
  ...finalModel,
  brier: testBrier,
  trainingRows: trainFull.length,
  fitRows: fitSet.length,
  devRows: devSet.length,
  testRows: testSet.length,
  trainBatches: "1-75 (fit), 1-90 (refit)",
  devBatches: "76-90",
  testBatches: "91-120",
  selectionComparison: candidates,
  dataHash,
  seed: 9377,
  trainCommand: "npm run train",
};

fs.writeFileSync("data/model.json", JSON.stringify(record, null, 2) + "\n");
console.log(JSON.stringify(record, null, 2));
