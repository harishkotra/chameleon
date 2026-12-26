import { useEffect, useRef, useState } from "react";
import { emptyTrip, applyAction, fmtMoney, addDays, type Trip, type Block } from "../shared/registry";

const LS_STATE = "chameleon-trip-v1", LS_SETTINGS = "chameleon-settings-v1";
const OPENERS = [
  "Planning 4 days in Hampi in February, two of us, budget 25000",
  "Compare three stays under 4000 a night",
  "What do I still need to book?",
  "Add a day",
];
type Settings = { baseURL: string; apiKey: string; model: string; debug: boolean };
const defaultSettings: Settings = { baseURL: "https://api.particle.ai/v1", apiKey: "", model: "deepseek-v4.1-flash", debug: true };
const PRESETS: Record<string, Partial<Settings>> = {
  Particle: { baseURL: "https://api.particle.ai/v1", model: "deepseek-v4.1-flash" },
  "LM Studio": { baseURL: "http://127.0.0.1:1234/v1", model: "" },
  Ollama: { baseURL: "http://127.0.0.1:11434/v1", model: "llama3.1" },
  Gemini: { baseURL: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.0-flash" },
};

function load<T>(k: string, fb: T): T { try { const v = localStorage.getItem(k); return v ? { ...fb, ...JSON.parse(v) } : fb; } catch { return fb; } }

export default function App() {
  const [trip, setTrip] = useState<Trip>(() => { try { return JSON.parse(localStorage.getItem(LS_STATE) || "{}").trip ?? emptyTrip(); } catch { return emptyTrip(); } });
  const [blocks, setBlocks] = useState<Block[]>(() => { try { return JSON.parse(localStorage.getItem(LS_STATE) || "{}").blocks ?? []; } catch { return []; } });
  const [turnState, setTurnState] = useState<number>(() => { try { return JSON.parse(localStorage.getItem(LS_STATE) || "{}").turn ?? 0; } catch { return 0; } });
  const [prompt, setPrompt] = useState(""); const [status, setStatus] = useState("idle");
  const [reply, setReply] = useState(""); const [events, setEvents] = useState<any[]>([]);
  const [settings, setSettings] = useState<Settings>(() => load(LS_SETTINGS, defaultSettings));
  const [showSettings, setShowSettings] = useState(false); const [showState, setShowState] = useState(true);
  const [testMsg, setTestMsg] = useState(""); const [error, setError] = useState("");
  const [flashSlot, setFlashSlot] = useState(""); const prevProps = useRef<Record<string, string>>({});
  const tripRef = useRef(trip); tripRef.current = trip; const blocksRef = useRef(blocks); blocksRef.current = blocks;

  useEffect(() => { localStorage.setItem(LS_STATE, JSON.stringify({ trip, blocks, turn: turnState })); }, [trip, blocks, turnState]);
  useEffect(() => { localStorage.setItem(LS_SETTINGS, JSON.stringify(settings)); }, [settings]);

  const dispatch = (a: any, blockPatch?: (b: Block[]) => Block[]) => {
    setTrip((t) => applyAction(t, a));
    if (blockPatch) setBlocks((b) => blockPatch(b));
  };

  async function runTurn(text: string) {
    if (!text.trim() || status === "thinking") return;
    const turn = turnState + 1; setTurnState(turn); setStatus("thinking"); setError(""); setReply(""); setEvents([]);
    try {
      const res = await fetch("/api/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt: text, state: tripRef.current, blocks: blocksRef.current, turn, settings }) });
      if (!res.body) throw new Error("no stream");
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ""; let doneData: any = null;
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n"); buf = parts.pop() ?? "";
        for (const p of parts) {
          const lines = p.split("\n"); const ev = lines.find((l) => l.startsWith("event:"))?.slice(6).trim();
          const dataLine = lines.find((l) => l.startsWith("data:"))?.slice(5).trim(); if (!dataLine) continue;
          let data: any; try { data = JSON.parse(dataLine); } catch { continue; }
          if (ev === "done") doneData = data; else setEvents((e) => [...e.slice(-120), { ev, ...data }]);
          if (ev === "REJECTED_PROPS") setError(data.error);
        }
      }
      if (!doneData) throw new Error("stream ended without result");
      if (doneData.error) { setError(doneData.error); setStatus("error"); return; }
      // flash blocks whose props changed
      for (const b of doneData.blocks) { const h = JSON.stringify(b.props); if (prevProps.current[b.slot] && prevProps.current[b.slot] !== h) setFlashSlot(b.slot); }
      doneData.blocks.forEach((b: Block) => { prevProps.current[b.slot] = JSON.stringify(b.props); });
      setTimeout(() => setFlashSlot(""), 400);
      setTrip(doneData.state); setBlocks(doneData.blocks); setReply(doneData.reply ?? "");
      setStatus("awaiting human input");
    } catch (e: any) { setError(String(e?.message ?? e)); setStatus("error"); }
  }

  async function testConnection() {
    setTestMsg("calling…");
    try {
      const r = await (await fetch("/api/test-connection", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings) })).json();
      setTestMsg(r.ok ? `✓ ${r.status} ${r.model ?? ""} usage=${JSON.stringify(r.usage)} reply=${JSON.stringify(r.reply)}` : `✗ ${r.status ?? ""} ${r.error}`);
    } catch (e: any) { setTestMsg("✗ " + String(e?.message ?? e)); }
  }

  const reset = () => { setTrip(emptyTrip()); setBlocks([]); setTurnState(0); setReply(""); setError(""); setStatus("idle"); prevProps.current = {}; };

  return (
    <div style={{ minHeight: "100vh", display: "flex" }}>
      <main style={{ flex: 1, maxWidth: 880, margin: "0 auto", padding: "28px 20px 150px", width: "100%" }}>
        <header style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 18 }}>
          <div>
            <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: "-.02em" }}>🦎 chameleon</div>
            <div style={{ color: "#93A0AC", fontSize: 13, marginTop: 4 }}>No chat window. The agent builds the interface it needs, one real component at a time — and your edits flow back into its state.</div>
          </div>
          <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
            <button className="ghost" onClick={() => setShowState((v) => !v)}>state {} </button>
            <button className="ghost" onClick={() => setShowSettings((v) => !v)}>⚙ settings</button>
            <button className="ghost" onClick={reset}>reset</button>
          </div>
        </header>

        <div className="mono" style={{ fontSize: 11, color: "#93A0AC", marginBottom: 14 }}>
          status: <span style={{ color: status === "error" ? "#F2B544" : "#7CE7C0" }}>{status}</span>
          {trip.destination && <> · {trip.destination} · {trip.daysCount} days · {trip.travellers} traveller(s){trip.budgetCap ? ` · cap ${fmtMoney(trip.budgetCap, trip.currency)}` : ""}</>}
          {settings.apiKey ? " · real model" : " · scripted agent (add API key in settings for a live model)"}
        </div>

        {blocks.length === 0 && (
          <div style={{ border: "1px dashed #1F272F", borderRadius: 14, padding: 28, color: "#93A0AC", marginBottom: 16 }}>
            The page is empty on purpose. Say what you're planning below — the agent will render a calendar, timeline, budget and more as the facts land.
          </div>
        )}

        <div style={{ display: "grid", gap: 14 }}>
          {blocks.map((b) => <BlockView key={b.slot} b={b} trip={trip} flash={flashSlot === b.slot} dispatch={dispatch} />)}
        </div>

        {reply && <div style={{ marginTop: 16, padding: "12px 16px", borderLeft: "3px solid #7CE7C0", background: "#141A20", borderRadius: "0 14px 14px 0", fontSize: 14 }}>{reply}</div>}
        {error && <div style={{ marginTop: 16, padding: "12px 16px", borderLeft: "3px solid #F2B544", background: "#141A20", borderRadius: "0 14px 14px 0", fontSize: 13, color: "#F2B544" }} className="mono">error / rejected props: {error}</div>}

        {showState && (
          <details open style={{ marginTop: 22, background: "#141A20", border: "1px solid #1F272F", borderRadius: 14, padding: 14 }}>
            <summary style={{ cursor: "pointer", fontSize: 13, color: "#93A0AC" }}>TripState — the only source of truth (raw JSON)</summary>
            <pre>{JSON.stringify(trip, null, 2)}</pre>
          </details>
        )}

        {settings.debug && events.length > 0 && (
          <div style={{ marginTop: 16, background: "#141A20", border: "1px solid #1F272F", borderRadius: 14, padding: 14 }}>
            <div className="sec">debug rail — AG-UI event stream ({events.length})</div>
            <pre style={{ maxHeight: 180 }}>{events.map((e, i) => `${i + 1}. ${e.ev} ${e.component ? e.component + " → " + (e.slot ?? "") : ""} ${e.ok === false ? "✗ " + (e.error ?? "") : ""} ${e.delta ?? ""}`).join("\n")}</pre>
          </div>
        )}
      </main>

      {showSettings && (
        <aside className="drawer" style={{ width: 330, padding: 18, position: "fixed", right: 0, top: 0, bottom: 0, overflowY: "auto", zIndex: 50 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}><h2 style={{ margin: 0 }}>Model settings</h2><button className="ghost" onClick={() => setShowSettings(false)}>✕</button></div>
          <p style={{ color: "#93A0AC", fontSize: 12 }}>OpenAI-compatible. Keys live only in your browser (localStorage), never in the repo. Leave the key empty and the deterministic scripted agent drives the same registry + AG-UI pipeline.</p>
          <div style={{ display: "grid", gap: 10, fontSize: 13 }}>
            <label>Preset<select style={{ width: "100%", marginTop: 4 }} onChange={(e) => { const p = PRESETS[e.target.value]; if (p) setSettings((s) => ({ ...s, ...p })); }}><option value="">custom…</option>{Object.keys(PRESETS).map((p) => <option key={p}>{p}</option>)}</select></label>
            <label>Base URL<input style={{ width: "100%", marginTop: 4 }} value={settings.baseURL} onChange={(e) => setSettings({ ...settings, baseURL: e.target.value })} /></label>
            <label>API key<input type="password" style={{ width: "100%", marginTop: 4 }} value={settings.apiKey} onChange={(e) => setSettings({ ...settings, apiKey: e.target.value })} placeholder="sk-…" /></label>
            <label>Model<input style={{ width: "100%", marginTop: 4 }} value={settings.model} onChange={(e) => setSettings({ ...settings, model: e.target.value })} /></label>
            <label className="tog"><input type="checkbox" checked={settings.debug} onChange={(e) => setSettings({ ...settings, debug: e.target.checked })} /> streaming events visible in debug rail</label>
            <button className="btn" onClick={testConnection}>Test connection</button>
            {testMsg && <pre style={{ whiteSpace: "pre-wrap" }}>{testMsg}</pre>}
          </div>
        </aside>
      )}

      {/* bottom input bar — the only permanent chrome */}
      <div style={{ position: "fixed", left: 0, right: 0, bottom: 0, padding: "12px 16px 18px", background: "linear-gradient(transparent,#0C0E11 30%)" }}>
        <div style={{ maxWidth: 640, margin: "0 auto" }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10, justifyContent: "center" }}>
            {OPENERS.map((o) => <button key={o} className="chip" onClick={() => runTurn(o)}>{o}</button>)}
          </div>
          <form style={{ display: "flex", gap: 8 }} onSubmit={(e) => { e.preventDefault(); runTurn(prompt); setPrompt(""); }}>
            <input style={{ flex: 1, borderRadius: 12, padding: "12px 14px" }} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={status === "thinking" ? "the agent is thinking — watch the debug rail…" : "e.g. Planning 4 days in Hampi in February, two of us, budget 25000"} />
            <button className="btn" type="submit" disabled={status === "thinking"}>{status === "thinking" ? "…" : "Build →"}</button>
          </form>
        </div>
      </div>
    </div>
  );
}

function BlockView({ b, trip, flash, dispatch }: { b: Block; trip: Trip; flash: boolean; dispatch: (a: any, p?: (b: Block[]) => Block[]) => void }) {
  const p: any = b.props;
  const patch = (props: any) => (bs: Block[]) => bs.map((x) => x.slot === b.slot ? { ...x, props } : x);
  let body: React.ReactNode = null;
  if (b.component === "Note") body = <div style={{ fontSize: 15, color: p.tone === "recommend" ? "#F2B544" : "#E9EEF2" }}>{p.text}</div>;
  if (b.component === "Timeline") body = <div style={{ display: "grid", gap: 12 }}>{p.days.map((d: any, i: number) => (
    <div key={i}><div className="sec">{d.label}{d.date ? ` · ${d.date}` : ""}</div>{d.items.map((it: any, j: number) => (
      <div key={j} style={{ display: "flex", gap: 12, padding: "6px 0", borderBottom: "1px solid #1F272F" }}>
        <span className="mono" style={{ color: "#7CE7C0", fontSize: 12, width: 44, flexShrink: 0 }}>{it.time}</span>
        <span style={{ fontSize: 14 }}><b style={{ fontWeight: 600 }}>{it.title}</b>{it.note && <span style={{ color: "#93A0AC" }}> — {it.note}</span>}</span>
      </div>))}</div>))}</div>;
  if (b.component === "BudgetBars") {
    const total = p.rows.reduce((s: number, r: any) => s + r.amount, 0); const max = Math.max(p.cap ?? 0, ...p.rows.map((r: any) => r.amount), 1);
    body = <div>
      {p.rows.map((r: any, i: number) => (
        <div key={i} style={{ marginBottom: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 4 }}><span>{r.label}</span>
            <input type="number" style={{ width: 110, padding: "3px 8px", fontSize: 13 }} value={r.amount} onChange={(e) => { const amt = Number(e.target.value); dispatch({ type: "set_budget_row", index: i, amount: amt }, patch({ ...p, rows: p.rows.map((x: any, j: number) => j === i ? { ...x, amount: amt } : x) })); }} />
          </div><div className="bar"><i style={{ width: `${Math.min(100, (r.amount / max) * 100)}%` }} /></div>
        </div>))}
      <div style={{ fontSize: 13, marginTop: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}><span style={{ color: "#93A0AC" }}>drag the cap — the agent reads this next turn</span><span className="mono">{fmtMoney(p.cap ?? total, p.currency)}</span></div>
        <input type="range" min={5000} max={80000} step={500} value={p.cap ?? total} onChange={(e) => { const cap = Number(e.target.value); dispatch({ type: "set_budget_cap", cap }, patch({ ...p, cap })); }} />
        <div style={{ color: total > (p.cap ?? Infinity) ? "#F2B544" : "#93A0AC", marginTop: 6 }}>planned {fmtMoney(total, p.currency)}{p.cap ? ` of ${fmtMoney(p.cap, p.currency)} cap (${Math.round((total / p.cap) * 100)}%)` : ""}</div>
      </div></div>;
  }
  if (b.component === "Checklist") body = <div><h2 style={{ marginTop: 0 }}>{p.title}</h2>{p.items.map((it: any, i: number) => (
    <label key={i} style={{ display: "flex", gap: 10, padding: "7px 0", borderBottom: "1px solid #1F272F", fontSize: 14, cursor: "pointer", alignItems: "flex-start" }}>
      <input type="checkbox" checked={it.done} style={{ marginTop: 2, accentColor: "#7CE7C0" }} onChange={() => dispatch({ type: "toggle_booked", index: i }, patch({ ...p, items: p.items.map((x: any, j: number) => j === i ? { ...x, done: !x.done } : x) }))} />
      <span style={{ textDecoration: it.done ? "line-through" : "none", color: it.done ? "#93A0AC" : "#E9EEF2" }}>{it.text}</span></label>))}</div>;
  if (b.component === "Table") body = <div style={{ overflowX: "auto" }}><table><thead><tr>{p.columns.map((c: string) => <th key={c}>{c}</th>)}</tr></thead>
    <tbody>{p.rows.map((row: string[], i: number) => { const rec = row.some((c) => c.includes("★")); return <tr key={i} className={rec ? "rec" : ""}>{row.map((c, j) => <td key={j} className={j === row.length - 1 && rec ? "rec" : ""}>{c}</td>)}</tr>; })}</tbody></table></div>;
  if (b.component === "Cards") body = <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(200px,1fr))", gap: 10 }}>{p.cards.map((c: any, i: number) => (
    <div key={i} style={{ border: "1px solid #1F272F", borderRadius: 12, padding: 12, background: "#0C0E11" }}>
      <div style={{ fontWeight: 650, fontSize: 14 }}>{c.title}</div><div className="mono" style={{ fontSize: 11, color: "#7CE7C0", margin: "4px 0" }}>{c.subtitle}{c.tag ? ` · ${c.tag}` : ""}</div>
      <div style={{ fontSize: 13, color: "#93A0AC" }}>{c.body}</div>
      <button className="ghost" style={{ marginTop: 10, fontSize: 12 }} onClick={() => dispatch({ type: "add_item", field: "shortlist", item: c.title })}>＋ shortlist</button>
    </div>))}</div>;
  if (b.component === "Calendar") {
    const [y, m] = p.month.split("-").map(Number); const first = new Date(Date.UTC(y, m - 1, 1)); const startDow = first.getUTCDay();
    const ndays = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const markedMap: Record<string, string> = Object.fromEntries((p.marked ?? []).map((x: any) => [x.date, x.label]));
    const cells = [...Array(startDow).fill(null), ...Array.from({ length: ndays }, (_, i) => i + 1)];
    body = <div><h2 style={{ marginTop: 0 }}>{first.toLocaleString("en", { month: "long", year: "numeric", timeZone: "UTC" })}</h2>
      <div className="cal">{cells.map((d, i) => { if (!d) return <span key={i} />; const iso = `${p.month}-${String(d).padStart(2, "0")}`; const lbl = markedMap[iso];
        return <button key={i} className={lbl ? "marked" : ""} title={lbl ?? ""} onClick={() => { if (!trip.startDate) dispatch({ type: "set_field", field: "startDate", value: iso }); }}>{d}{lbl ? <div style={{ fontSize: 9 }}>{lbl}</div> : null}</button>; })}</div></div>;
  }
  return <section className={`block ${flash ? "flash" : ""}`}><div className={`edge ${b.component === "Note" ? "amber" : ""}`} />
    <div className="turnlabel">turn {b.turn} · {b.slot} · {b.component}</div>{body}</section>;
}
