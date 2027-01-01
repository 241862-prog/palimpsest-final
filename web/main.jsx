import React, {
  useState,
  useEffect,
  useMemo,
  createContext,
  useContext,
} from "react";
import { createRoot } from "react-dom/client";
import {
  HashRouter,
  Routes,
  Route,
  NavLink,
  useSearchParams,
} from "react-router-dom";
import { Provider, useSelector, useDispatch } from "react-redux";
import {
  configureStore,
  createSlice,
  createAsyncThunk,
} from "@reduxjs/toolkit";
import "bootstrap/dist/css/bootstrap.min.css";
import "./style.css";

class HttpError extends Error {
  constructor(status, message, requestId) {
    super(message);
    this.status = status;
    this.requestId = requestId;
  }
}

async function api(path, body) {
  let r;
  try {
    r = await fetch("/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(sessionStorage.token
          ? { Authorization: "Bearer " + sessionStorage.token }
          : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new HttpError(0, "Offline: cannot reach the archive server");
  }
  let data = null;
  try {
    data = await r.json();
  } catch {
    data = {};
  }
  if (!r.ok) {
    const msg = Array.isArray(data.message)
      ? data.message.join("; ")
      : data.message || r.statusText;
    throw new HttpError(r.status, msg, data.requestId);
  }
  return data;
}

const fetchCollectionThunk = createAsyncThunk("ui/collection", () =>
  api("api/collection"),
);

const uiSlice = createSlice({
  name: "ui",
  initialState: {
    pinned: [],
    selectedFrag: "",
    collection: null,
    status: "idle",
  },
  reducers: {
    setPinned: (st, { payload }) => {
      st.pinned = payload;
    },
    selectFrag: (st, { payload }) => {
      st.selectedFrag = payload;
    },
    clearAll: (st) => {
      st.pinned = [];
      st.selectedFrag = "";
    },
  },
  extraReducers: (b) => {
    b.addCase(fetchCollectionThunk.fulfilled, (st, { payload }) => {
      st.collection = payload;
      st.status = "ok";
    });
  },
});

const store = configureStore({ reducer: uiSlice.reducer });
const FolioCtx = createContext(null);
const pct = (n) => (100 * n).toFixed(1) + "%";
const fact = (r) =>
  r.kind === "upper"
    ? `${r.a} in Dawn`
    : r.kind === "turned"
      ? `${r.a} turned`
      : `${r.a} ${r.kind === "same" ? "with" : "precedes"} ${r.b}`;

function useFolio(id, atParam, onAuthExpired) {
  const [folio, setFolio] = useState(null);
  const [error, setError] = useState("");
  const [conn, setConn] = useState("connecting");
  const isPinned = atParam !== null && atParam !== "";
  const query = isPinned ? `?at=${encodeURIComponent(atParam)}` : "";

  const refresh = () =>
    api(`api/folio/${id}${query}`)
      .then((s) => {
        setFolio(s);
        setError("");
        setConn("online");
      })
      .catch((e) => {
        if (e.status === 401) {
          onAuthExpired();
          return;
        }
        setConn(e.status === 0 ? "offline" : "error");
        setError(
          e.message + (e.requestId ? ` (ref: ${e.requestId.slice(0, 8)})` : ""),
        );
      });

  useEffect(() => {
    setFolio(null);
    refresh();
    // Pinned historical versions stay frozen until user leaves them
    if (isPinned) return undefined;
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [id, atParam]);

  return { folio, error, conn, refresh, setFolio, isPinned };
}

function Login({ enter }) {
  const [name, setName] = useState("curator");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const info = await api("login", { name, password });
      sessionStorage.token = info.token;
      sessionStorage.role = info.role;
      enter(info.role);
    } catch (x) {
      setError(x.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="container auth">
      <small>Royal Archive / The Two Depositions</small>
      <h1>Palimpsest</h1>
      <p>One word survives. Which account did it belong to?</p>
      {sessionStorage.expiredNotice && (
        <p role="alert">{sessionStorage.expiredNotice}</p>
      )}
      <form onSubmit={submit}>
        <label>
          Console
          <select value={name} onChange={(e) => setName(e.target.value)}>
            {["curator", "examiner", "historian"].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label>
          Password
          <input
            required
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <button disabled={busy}>{busy ? "Signing in..." : "Sign in"}</button>
        {error && <p role="alert">{error}</p>}
      </form>
    </main>
  );
}

function Finding({ f, isPreview }) {
  return (
    <section
      className="metrics"
      aria-label={
        isPreview ? "Preview finding summary" : "Archive finding summary"
      }
    >
      <div>
        <small>
          {isPreview && (
            <span className="badge-tag badge-preview">Preview</span>
          )}
          Finding
        </small>
        <strong>{f.verdict}</strong>
      </div>
      <div>
        <small>Physical / Transcriptions</small>
        <strong>
          {f.total} / {f.transcriptions ?? "—"}
        </strong>
      </div>
      <div>
        <small>Denied / Affirmed (Pairs)</small>
        <strong>
          {f.negative} / {f.positive} ({f.pairs ?? f.negative * f.positive})
        </strong>
      </div>
      <div>
        <small>Weight for denial</small>
        <strong>{f.confidence == null ? "—" : pct(f.confidence)}</strong>
      </div>
    </section>
  );
}

function StripWitness({ code, compareKey, atParam, label }) {
  const { path, c, run, dispatch } = useContext(FolioCtx);
  const [item, setItem] = useState(null);
  const [compareItem, setCompareItem] = useState(null);
  const query =
    atParam !== null && atParam !== ""
      ? `?at=${encodeURIComponent(atParam)}`
      : "";

  useEffect(() => {
    if (!code) {
      setItem(null);
      return;
    }
    run(async () => setItem(await api(`${path}/check${query}`, { key: code })));
  }, [code, atParam, path]);

  useEffect(() => {
    if (!compareKey || compareKey === code) {
      setCompareItem(null);
      return;
    }
    api(`${path}/check${query}`, { key: compareKey })
      .then(setCompareItem)
      .catch(() => setCompareItem(null));
  }, [compareKey, code, atParam, path]);

  if (!item || !item.lines) return null;

  const changed = new Set();
  if (compareItem?.names) {
    for (let r = 0; r < 2; r++) {
      for (let i = 0; i < (item.names[r] || []).length; i++) {
        if (item.names[r][i] !== compareItem.names[r]?.[i]) {
          changed.add(`${r}:${i}`);
        }
      }
    }
  }

  return (
    <div className={`paper ${item.admitted === false ? "preview-box" : ""}`}>
      <div className="mb-2">
        {label && <span className="badge-tag">{label}</span>}
        <span className="badge-tag">
          {item.denied ? "[DENIES]" : "[AFFIRMS]"}
        </span>
        {item.admitted === false && (
          <span className="badge-tag badge-preview">Rejected placement</span>
        )}
        {item.weight !== undefined && <small>weight {pct(item.weight)}</small>}
      </div>

      {item.reasons?.length > 0 && (
        <ul role="alert">
          {item.reasons.map((r, idx) => (
            <li key={idx}>{r}</li>
          ))}
        </ul>
      )}

      {item.lines.map((text, r) => (
        <div key={r}>
          <small>{r ? "Dusk (lower row)" : "Dawn (upper row)"}</small>
          <p className="mb-1">
            <strong>{text}</strong>
          </p>
          <div
            className="strip-row"
            aria-label={r ? "Dusk strips" : "Dawn strips"}
          >
            {(item.names?.[r] || []).map((tok, col) => {
              const id = tok.slice(0, -1);
              const frag = c.fragments.find((f) => f.id === id);
              const isChanged = changed.has(`${r}:${col}`);
              return (
                <button
                  type="button"
                  key={col}
                  className={`strip-cell ${isChanged ? "changed" : ""}`}
                  onClick={() => dispatch(uiSlice.actions.selectFrag(id))}
                  title={`Inspect fragment ${id}`}
                >
                  <small>
                    c{col} · {tok} {isChanged ? "[CHANGED]" : ""}
                  </small>
                  <span>{frag?.words}</span>
                </button>
              );
            })}
          </div>
        </div>
      ))}

      {item.seams?.length > 0 && (
        <details>
          <summary>
            Seam log-score: {item.score?.toFixed(4)} · Disputed boxes:{" "}
            {item.rejected?.length ? item.rejected.join(", ") : "none"}
          </summary>
          {item.rejectedByBox && Object.keys(item.rejectedByBox).length > 0 && (
            <div className="my-2">
              {Object.entries(item.rejectedByBox).map(([box, cards]) => (
                <div key={box}>
                  <b>Box {box}:</b>{" "}
                  {cards.map((cr, i) => (
                    <span key={i}>
                      {fact(cr)} (card: {cr.yes ? "yes" : "no"}, actual:{" "}
                      {cr.actual ? "yes" : "no"})
                      {i < cards.length - 1 ? "; " : ""}
                    </span>
                  ))}
                </div>
              ))}
            </div>
          )}
          <table>
            <thead>
              <tr>
                <th>Row / Seam</th>
                <th>Ink</th>
                <th>Fibres</th>
                <th>Gap</th>
                <th>p(join)</th>
              </tr>
            </thead>
            <tbody>
              {item.seams.map((e, idx) => (
                <tr key={idx}>
                  <td>
                    {e.row ? "Dusk" : "Dawn"} {e.from}→{e.to}
                  </td>
                  <td>{e.ink}</td>
                  <td>{e.fibres}</td>
                  <td>{e.gap}</td>
                  <td>{pct(e.p)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}

function Table() {
  const { c, s, run, path, atParam, dispatch } = useContext(FolioCtx);
  const f = s.finding;
  const pinned = useSelector((st) => st.pinned);
  const selectedFrag = useSelector((st) => st.selectedFrag);
  const [draftKey, setDraftKey] = useState("");
  const [manualInput, setManualInput] = useState("");
  const [checkResult, setCheckResult] = useState(null);
  const [allowPreview, setAllowPreview] = useState("");
  const [previewFinding, setPreviewFinding] = useState(null);

  const choices = useMemo(
    () =>
      Array.from(
        new Set(
          [...f.candidates.map((t) => t.key), f.contrast].filter(Boolean),
        ),
      ),
    [f],
  );
  const activeKey = draftKey || choices[0] || "";
  const fragObj = c.fragments.find((x) => x.id === selectedFrag);

  const constrainingCards = fragObj
    ? c.cards.filter((cr) => cr.a === fragObj.id || cr.b === fragObj.id)
    : [];
  const constrainingTests = fragObj
    ? c.tests.filter((t) => t.a === fragObj.id || t.b === fragObj.id)
    : [];

  return (
    <>
      <Finding f={f} />
      {f.museumLabel && (
        <div className="paper label-box">
          <small>Museum label draft</small>
          <p className="mb-0">{f.museumLabel}</p>
        </div>
      )}

      <div className="row g-4">
        <section className="col-lg-7">
          <h2>Reading table</h2>
          {choices.length > 0 && (
            <>
              <label>
                Candidate arrangement
                <select
                  value={draftKey}
                  onChange={(e) => setDraftKey(e.target.value)}
                >
                  <option value="">Top-ranked ({choices[0]})</option>
                  {choices.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>

              <StripWitness
                code={activeKey}
                compareKey={pinned[0] || f.contrast}
                atParam={atParam}
                label="Active"
              />

              <div className="no-print">
                <button
                  type="button"
                  onClick={() =>
                    dispatch(uiSlice.actions.setPinned([activeKey]))
                  }
                >
                  Pin for comparison
                </button>
                {f.contrast && (
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => setDraftKey(f.contrast)}
                  >
                    Show opposing reading
                  </button>
                )}
              </div>

              {pinned[0] && (
                <>
                  <h3>Pinned comparison</h3>
                  <StripWitness
                    code={pinned[0]}
                    compareKey={activeKey}
                    atParam={atParam}
                    label="Pinned"
                  />
                </>
              )}
            </>
          )}

          {f.comparison?.seamDiffs?.length > 0 && (
            <details className="my-3">
              <summary>
                Strongest denial vs affirmation (top seam differences)
              </summary>
              <table>
                <thead>
                  <tr>
                    <th>Pos</th>
                    <th>Denial seam</th>
                    <th>Affirmation seam</th>
                    <th>Δ log(p)</th>
                  </tr>
                </thead>
                <tbody>
                  {f.comparison.seamDiffs.slice(0, 4).map((d, i) => (
                    <tr key={i}>
                      <td>
                        {d.row ? "Dusk" : "Dawn"} c{d.col}
                      </td>
                      <td>{d.aSeam}</td>
                      <td>{d.bSeam}</td>
                      <td>{d.diff.toFixed(4)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}

          <form
            className="mt-3 no-print"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const q =
                  atParam !== null && atParam !== ""
                    ? `?at=${encodeURIComponent(atParam)}`
                    : "";
                const data = await api(`${path}/check${q}`, {
                  key: manualInput.trim(),
                });
                setCheckResult(data);
                if (data.admitted) setDraftKey(data.key);
              });
            }}
          >
            <label>
              Check manual arrangement (e.g.
              A+.Q+.D+.I+.O+.H+/B+.W+.E+.N+.P+.G+)
              <input
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="A+.Q+.../B+.W+..."
                required
              />
            </label>
            <button type="submit">Check order</button>
          </form>
          {checkResult && !checkResult.admitted && (
            <div className="paper preview-box mt-2">
              <span className="badge-tag badge-preview">
                Rejected (draft kept)
              </span>
              <ul>
                {(checkResult.reasons || []).map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </div>
          )}

          <form
            className="mt-3 no-print"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const q = new URLSearchParams();
                if (atParam !== null && atParam !== "") q.set("at", atParam);
                if (allowPreview !== "") q.set("allowance", allowPreview);
                setPreviewFinding(
                  await api(`${path}/analysis?${q.toString()}`),
                );
              });
            }}
          >
            <label>
              Temporary allowance research question (read-only)
              <input
                type="number"
                min="0"
                max="12"
                value={allowPreview}
                onChange={(e) => setAllowPreview(e.target.value)}
                placeholder={`Current: ${c.allowance}`}
              />
            </label>
            <button type="submit" className="secondary-btn">
              Preview allowance
            </button>
            {previewFinding && (
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setPreviewFinding(null)}
              >
                Clear preview
              </button>
            )}
          </form>
          {previewFinding && <Finding f={previewFinding} isPreview />}
        </section>

        <aside className="col-lg-5">
          <h2>Fragment tray</h2>
          <p className="small">
            Select any fragment to inspect marks and constraints.
          </p>
          <div className="tray">
            {c.fragments.map((t) => (
              <button
                type="button"
                key={t.id}
                className={`tray-btn ${selectedFrag === t.id ? "selected" : ""}`}
                onClick={() => dispatch(uiSlice.actions.selectFrag(t.id))}
              >
                <small>
                  {t.id} / {t.marks} {t.turn ? "↻" : ""} · col{" "}
                  {t.slots.join(",")}
                </small>
                <span>{t.words}</span>
              </button>
            ))}
          </div>

          {fragObj && (
            <div className="paper">
              <small>Selected fragment {fragObj.id}</small>
              <h3>{fragObj.words}</h3>
              <p>
                Marks: <b>{fragObj.marks}</b> · Turnable:{" "}
                <b>{fragObj.turn ? "yes" : "no"}</b> · Slots:{" "}
                <b>{fragObj.slots.join(", ")}</b> · Ink {fragObj.ink}, Fibres{" "}
                {fragObj.fibres}, Level {fragObj.level}
              </p>
              <p>
                <b>Cards:</b>{" "}
                {constrainingCards.length
                  ? constrainingCards
                      .map(
                        (cr) =>
                          `${cr.box}: ${fact(cr)} (${cr.yes ? "yes" : "no"})`,
                      )
                      .join("; ")
                  : "none"}
              </p>
              <p className="mb-0">
                <b>Inspections:</b>{" "}
                {constrainingTests.length
                  ? constrainingTests
                      .map((t) => `${t.id}: ${fact(t)}`)
                      .join("; ")
                  : "none"}
              </p>
            </div>
          )}

          <h3>Archive cards (allowance: {c.allowance} disputed box)</h3>
          {c.cards.map((r, i) => (
            <p key={i} className="mb-1">
              <b>{r.box}</b> · {fact(r)} / {r.yes ? "yes" : "no"}
            </p>
          ))}
        </aside>
      </div>
    </>
  );
}

function PolicyTree({ node, depth = 0 }) {
  if (!node) return null;
  return (
    <div className={depth > 0 ? "tree-branch" : ""}>
      <p className="mb-1">
        <span className="badge-tag">{node.decision}</span> worst{" "}
        <b>{node.worst}</b> · exp <b>{node.expected.toFixed(3)}</b> · exp cost{" "}
        <b>{node.expectedCost.toFixed(3)}</b>
      </p>
      {node.branches?.map((b) => (
        <div key={b.answer} className="mb-1">
          <small>
            {b.answer} (p={pct(b.probability)}, n={b.size}, budget→
            {b.budgetAfter}, blank:{b.blankAvailableAfter ? "avail" : "used"})
          </small>
          {b.child && <PolicyTree node={b.child} depth={depth + 1} />}
        </div>
      ))}
    </div>
  );
}

function Lab() {
  const { s, c, path, role, send, run, isPinned, atParam } =
    useContext(FolioCtx);
  const [guide, setGuide] = useState(null);
  const [depth, setDepth] = useState(2);

  useEffect(() => {
    const q = new URLSearchParams({ depth: String(depth) });
    if (atParam !== null && atParam !== "") q.set("at", atParam);
    if (s.phase === "Study" || isPinned) {
      run(async () => setGuide(await api(`${path}/plan?${q.toString()}`)));
    } else {
      setGuide(null);
    }
  }, [s.version, depth, atParam]);

  return (
    <>
      <Finding f={s.finding} />
      <div className="row g-4">
        <section className="col-lg-7">
          <h2>Conservation desk</h2>
          {!isPinned && (
            <div className="mb-2 no-print">
              {role === "curator" && s.phase === "Sealed" && (
                <button type="button" onClick={() => send({ action: "open" })}>
                  Open collection
                </button>
              )}
              {role === "curator" && s.phase === "Study" && (
                <button
                  type="button"
                  onClick={() => send({ action: "submit" })}
                >
                  Submit for review
                </button>
              )}
              {role === "historian" && s.phase === "Review" && (
                <button
                  type="button"
                  onClick={() => send({ action: "publish" })}
                >
                  Publish finding
                </button>
              )}
            </div>
          )}

          {s.pending && (
            <div className="paper">
              <span className="badge-tag badge-pinned">Pending</span>
              <h3>Awaiting examiner reading: {s.pending}</h3>
              {!isPinned &&
                role === "examiner" &&
                ["yes", "no", "blank"].map((answer) => (
                  <button
                    type="button"
                    key={answer}
                    onClick={() =>
                      send({ action: "record", test: s.pending, answer })
                    }
                  >
                    Record {answer}
                  </button>
                ))}
            </div>
          )}

          <p>
            Consumed patches:{" "}
            <b>
              {s.consumedPatches?.length
                ? s.consumedPatches.join(", ")
                : "none"}
            </b>{" "}
            · Blank allowance: <b>{s.blankUsed ? "used" : "available"}</b>
          </p>

          <table>
            <thead>
              <tr>
                <th>Test</th>
                <th>Question</th>
                <th>Patches</th>
                <th>Cost</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {c.tests.map((t) => {
                const reading = s.readings.find((r) => r.test === t.id);
                const avail = s.available.includes(t.id);
                return (
                  <tr key={t.id}>
                    <td>{t.id}</td>
                    <td>{fact(t)}</td>
                    <td>{t.patches.join(", ")}</td>
                    <td>{t.cost}</td>
                    <td>
                      {reading
                        ? `${reading.answer} (rev ${reading.revision})`
                        : avail
                          ? "available"
                          : "unavailable"}
                      {!isPinned &&
                        s.phase === "Study" &&
                        role === "curator" &&
                        s.finding.verdict !== "Conflict" &&
                        avail && (
                          <button
                            type="button"
                            onClick={() =>
                              send({ action: "authorise", test: t.id })
                            }
                          >
                            Use {t.id}
                          </button>
                        )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {!isPinned &&
            role === "examiner" &&
            s.phase === "Study" &&
            s.readings.some((r) => r.answer !== "blank") && (
              <form
                className="paper mt-3 no-print"
                onSubmit={(e) => {
                  e.preventDefault();
                  const d = new FormData(e.target);
                  send({
                    action: "revise",
                    ...Object.fromEntries(d.entries()),
                  });
                }}
              >
                <h3>Transcript appeal / revision</h3>
                <label>
                  Reading
                  <select name="test">
                    {s.readings
                      .filter((r) => r.answer !== "blank")
                      .map((r) => (
                        <option key={r.test} value={r.test}>
                          {r.test} (current: {r.answer})
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  Corrected answer
                  <select name="answer">
                    <option value="yes">yes</option>
                    <option value="no">no</option>
                  </select>
                </label>
                <label>
                  Reason (required)
                  <input
                    name="reason"
                    required
                    placeholder="Reason for correction"
                  />
                </label>
                <button type="submit">Revise transcript</button>
              </form>
            )}
        </section>

        <aside className="col-lg-5">
          <h2>Exact inspection policy</h2>
          {guide?.suspended ? (
            <p role="alert">{guide.reason}</p>
          ) : guide ? (
            <>
              <p>
                Preferred:{" "}
                <span className="badge-tag">{guide.preferred?.decision}</span> ·{" "}
                {guide.states} states · {guide.elapsedMs} ms
              </p>
              {guide.greedy && (
                <p className="small">
                  Cheapest-legal baseline chooses <b>{guide.greedy.decision}</b>{" "}
                  (worst {guide.greedy.worst}, exp{" "}
                  {guide.greedy.expected.toFixed(3)}, exp cost{" "}
                  {guide.greedy.expectedCost.toFixed(3)}).
                </p>
              )}
              <label className="no-print">
                Expand tree depth
                <select
                  value={depth}
                  onChange={(e) => setDepth(Number(e.target.value))}
                >
                  {[0, 1, 2, 3].map((d) => (
                    <option key={d} value={d}>
                      {d} levels
                    </option>
                  ))}
                </select>
              </label>
              {guide.choices.map((ch) => (
                <details
                  key={ch.decision}
                  open={ch.decision === guide.preferred?.decision}
                >
                  <summary>
                    <b>{ch.decision}</b> · worst {ch.worst} · exp{" "}
                    {ch.expected.toFixed(3)} · cost {ch.expectedCost.toFixed(3)}
                  </summary>
                  <PolicyTree node={ch} />
                </details>
              ))}
            </>
          ) : (
            <p>Policy planning is active during Study.</p>
          )}
        </aside>
      </div>
    </>
  );
}

function Archive() {
  const { s, id, path, run, setAtParam, atParam } = useContext(FolioCtx);
  const [events, setEvents] = useState([]);
  const [explanation, setExplanation] = useState(null);
  const [preview, setPreview] = useState(null);
  const [certUrl, setCertUrl] = useState("");

  useEffect(() => {
    run(async () => setEvents(await api(`${path}/events`)));
  }, [s.version, path]);

  useEffect(() => {
    const q =
      atParam !== null && atParam !== ""
        ? `?at=${encodeURIComponent(atParam)}`
        : "";
    api(`${path}/explanation${q}`)
      .then(setExplanation)
      .catch(() => setExplanation(null));
  }, [s.version, atParam, path]);

  const exportCertificate = () =>
    run(async () => {
      const q =
        atParam !== null && atParam !== ""
          ? `?at=${encodeURIComponent(atParam)}`
          : "";
      const cert = await api(`${path}/certificate${q}`);
      const blob = new Blob([JSON.stringify(cert, null, 2)], {
        type: "application/json",
      });
      setCertUrl(URL.createObjectURL(blob));
    });

  return (
    <>
      <h2>Journal & proof · version {s.version}</h2>
      <div className="no-print mb-2">
        <button type="button" onClick={() => setAtParam("")}>
          Return to live
        </button>
        <button
          type="button"
          className="secondary-btn"
          onClick={exportCertificate}
        >
          Build certificate
        </button>
        {certUrl && (
          <a
            className="ms-2"
            download={`${id}-v${s.version}-cert.json`}
            href={certUrl}
          >
            Download certificate
          </a>
        )}
        <a
          className="ms-3"
          download={`${id}-journal.json`}
          href={
            "data:application/json;charset=utf-8," +
            encodeURIComponent(JSON.stringify(events, null, 2))
          }
        >
          Export journal
        </a>
        <button
          type="button"
          className="secondary-btn ms-2"
          onClick={() => window.print()}
        >
          Print finding
        </button>
      </div>

      <Finding f={s.finding} />
      {s.finding.museumLabel && (
        <div className="paper label-box">
          <small>Museum label</small>
          <p className="mb-0">{s.finding.museumLabel}</p>
        </div>
      )}

      {explanation && (
        <div className="paper">
          <small>Smallest defensible explanation ({explanation.kind})</small>
          <p>{explanation.note}</p>
          {explanation.minimal && (
            <p className="mb-0">
              Minimal support:{" "}
              <b>
                {explanation.minimal.length
                  ? explanation.minimal
                      .map((r) => `${r.test}=${r.answer}`)
                      .join(", ")
                  : "∅ (opening evidence alone)"}
              </b>{" "}
              (checked {explanation.testedSmallerCount} smaller subsets)
            </p>
          )}
          {explanation.minimalConflict && (
            <p className="mb-0">
              MUS:{" "}
              <b>
                {explanation.minimalConflict.length
                  ? explanation.minimalConflict
                      .map((r) => `${r.test}=${r.answer}`)
                      .join(", ")
                  : "opening evidence"}
              </b>{" "}
              · MCS withdrawal:{" "}
              <b>
                {explanation.minimalWithdrawal === null
                  ? "cannot repair"
                  : explanation.minimalWithdrawal
                      .map((r) => `${r.test}=${r.answer}`)
                      .join(", ")}
              </b>
            </p>
          )}
        </div>
      )}

      <div className="row g-4">
        <section className="col-md-6">
          <h3>Decision history</h3>
          <button
            type="button"
            className="secondary-btn"
            onClick={() => setAtParam("0")}
          >
            v0 (opening)
          </button>
          {events.map((e) => (
            <div key={e.seq} className="my-1">
              <button
                type="button"
                onClick={() => {
                  setAtParam(String(e.version));
                  setPreview(null);
                }}
              >
                v{e.version}
              </button>{" "}
              <b>{e.actor}</b> / {e.command.action} {e.command.test}{" "}
              {e.command.answer}{" "}
              {e.command.reason ? `— "${e.command.reason}"` : ""}
            </div>
          ))}
        </section>

        <section className="col-md-6">
          <h3>Readings & superseded transcripts</h3>
          {s.readings.map((r) => (
            <div key={r.test} className="mb-2">
              <p className="mb-1">
                <b>{r.test}</b> · {r.answer} · rev {r.revision}
                {r.reason && <span> · "{r.reason}"</span>}
                <button
                  type="button"
                  className="secondary-btn no-print ms-2"
                  onClick={() =>
                    run(async () =>
                      setPreview(
                        await api(
                          `${path}/analysis?at=${s.version}&omit=${encodeURIComponent(r.test)}`,
                        ),
                      ),
                    )
                  }
                >
                  Preview without {r.test}
                </button>
              </p>
              {r.history?.length > 1 && (
                <small>
                  History:{" "}
                  {r.history
                    .map(
                      (h) =>
                        `rev${h.revision}=${h.answer}${h.reason ? ` ("${h.reason}")` : ""}`,
                    )
                    .join(" → ")}
                </small>
              )}
            </div>
          ))}
          {preview && (
            <div className="paper preview-box mt-2">
              <span className="badge-tag badge-preview">
                Temporary withdrawal preview (live record unchanged)
              </span>
              <Finding f={preview} isPreview />
            </div>
          )}
        </section>
      </div>
    </>
  );
}

function Desk({ role, logout, onAuthExpired }) {
  const [params, setParams] = useSearchParams();
  const id = params.get("folio") || localStorage.folio || "citadel";
  const atParam = params.get("at");
  const dispatch = useDispatch();
  const c = useSelector((st) => st.collection);
  const [msg, setMsg] = useState("");
  const {
    folio: s,
    setFolio,
    error,
    conn,
    refresh,
    isPinned,
  } = useFolio(id, atParam, onAuthExpired);
  const path = "api/folio/" + id;

  useEffect(() => {
    localStorage.folio = id;
  }, [id]);

  useEffect(() => {
    dispatch(fetchCollectionThunk());
  }, [dispatch]);

  const setAtParam = (val) => {
    const next = new URLSearchParams(params);
    next.set("folio", id);
    if (val === "" || val === null) next.delete("at");
    else next.set("at", val);
    setParams(next);
  };

  const run = async (fn) => {
    try {
      setMsg("");
      await fn();
    } catch (e) {
      if (e.status === 401) {
        onAuthExpired();
        return;
      }
      setMsg(e.message);
    }
  };

  const send = (body) =>
    run(async () => {
      const updated = await api(path, {
        ...body,
        version: s.version,
        key: crypto.randomUUID(),
      });
      setFolio(updated);
    });

  const keepQuery = (to) => {
    const q = new URLSearchParams();
    q.set("folio", id);
    if (isPinned) q.set("at", atParam);
    return `${to}?${q.toString()}`;
  };

  return (
    <main className="container py-3">
      <header>
        <b>Palimpsest / {role}</b>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const nextId = e.target.folio.value.trim();
            dispatch(uiSlice.actions.clearAll());
            const next = new URLSearchParams();
            next.set("folio", nextId);
            setParams(next);
          }}
        >
          <input
            name="folio"
            aria-label="Folio identifier"
            defaultValue={id}
            key={id}
            pattern="[a-z0-9\-]{1,40}"
            required
          />
          <button type="submit">Load</button>
        </form>
        <button type="button" className="secondary-btn" onClick={logout}>
          Sign out
        </button>
      </header>
      <nav aria-label="Archive views">
        <NavLink to={keepQuery("/")}>Reading table</NavLink>
        <NavLink to={keepQuery("/lab")}>Inspections</NavLink>
        <NavLink to={keepQuery("/ledger")}>Journal & proof</NavLink>
      </nav>

      <div className="status-bar" aria-live="polite">
        <span
          className={`badge-tag ${isPinned ? "badge-pinned" : "badge-live"}`}
        >
          {isPinned ? `Pinned v${atParam}` : "Live"}
        </span>
        <span className="badge-tag">{conn}</span>
        {s && c && (
          <span>
            {c.name} / <b>{id}</b> / {s.phase} / v{s.version} · {s.budget}{" "}
            credits left · model {s.modelVersion}
          </span>
        )}
      </div>

      {(msg || error) && (
        <p role="alert">
          {msg || error}{" "}
          <button type="button" className="secondary-btn" onClick={refresh}>
            Retry
          </button>
        </p>
      )}

      {s && c ? (
        <FolioCtx.Provider
          value={{
            s,
            c,
            path,
            id,
            run,
            send,
            role,
            atParam,
            setAtParam,
            isPinned,
            dispatch,
          }}
        >
          <Routes key={id}>
            <Route path="/" element={<Table />} />
            <Route path="/lab" element={<Lab />} />
            <Route path="/ledger" element={<Archive />} />
          </Routes>
        </FolioCtx.Provider>
      ) : (
        <p>Reading the archive…</p>
      )}
    </main>
  );
}

function App() {
  const [role, setRole] = useState(sessionStorage.role || "");
  const logout = () => {
    sessionStorage.clear();
    store.dispatch(uiSlice.actions.clearAll());
    setRole("");
  };
  const onAuthExpired = () => {
    sessionStorage.removeItem("token");
    sessionStorage.removeItem("role");
    sessionStorage.expiredNotice =
      "Your session expired. Sign in again to return to your folio.";
    setRole("");
  };
  return role ? (
    <Desk role={role} logout={logout} onAuthExpired={onAuthExpired} />
  ) : (
    <Login
      enter={(r) => {
        sessionStorage.removeItem("expiredNotice");
        setRole(r);
      }}
    />
  );
}

createRoot(document.getElementById("root")).render(
  <Provider store={store}>
    <HashRouter>
      <App />
    </HashRouter>
  </Provider>,
);
