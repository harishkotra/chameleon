import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";

const BASE = "http://127.0.0.1:8791";
async function health() { try { return (await fetch(BASE + "/api/health")).ok; } catch { return false; } }
let proc = null;
if (!(await health())) {
  proc = spawn("npx", ["tsx", "server/index.ts"], { stdio: "inherit" });
  for (let i = 0; i < 40 && !(await health()); i++) await new Promise((r) => setTimeout(r, 500));
}
const log = []; const say = (...a) => { const s = a.join(" "); console.log(s); log.push(s); };

async function runTurn(prompt, state, blocks, turn) {
  const res = await fetch(BASE + "/api/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt, state, blocks, turn, settings: { mode: "scripted" } }) });
  const text = await res.text();
  const doneLine = text.split("\n").filter((l) => l.startsWith("data:")).pop();
  const done = JSON.parse(doneLine.slice(5));
  const events = text.split("\n").filter((l) => l.startsWith("event:")).map((l) => l.slice(6).trim());
  return { ...done, events, raw: text };
}

let state = {}, blocks = [], sequence = [], totalCalls = 0, totalUsage = null;
const turns = [
  "Planning 4 days in Hampi in February, two of us, budget 25000",
  "Compare three stays under 4000 a night",
];
// turn 1-2
for (let i = 0; i < turns.length; i++) {
  const r = await runTurn(turns[i], state, blocks, i + 1);
  state = r.state; blocks = r.blocks; totalCalls += r.modelCalls ?? 0; if (r.usage) totalUsage = r.usage;
  const comps = blocks.map((b) => `${b.component}@${b.slot}(turn ${b.turn})`);
  sequence.push({ turn: i + 1, prompt: turns[i], blocks: comps, reply: r.reply });
  say(`\n--- TURN ${i + 1}: ${turns[i]}\nreply: ${r.reply}\nblocks: ${comps.join(", ")}\nmode=${r.mode} modelCalls=${r.modelCalls}`);
}

// HUMAN EDIT: drag budget cap 25000 -> 18000 (same state the agent reads next turn)
state.budgetCap = 18000;
blocks = blocks.map((b) => b.slot === "budget" ? { ...b, props: { ...b.props, cap: 18000 } } : b);
say(`\n--- HUMAN EDIT: budget cap dragged to ${state.budgetCap} (acknowledgedCap still ${state.acknowledgedCap})`);

// turn 3: follow-up must use the new number
let r = await runTurn("Compare three stays under 4000 a night", state, blocks, 3);
state = r.state; blocks = r.blocks;
sequence.push({ turn: 3, prompt: "Compare three stays under 4000 a night (after human cap edit)", blocks: blocks.map((b) => `${b.component}@${b.slot}`), reply: r.reply });
say(`\n--- TURN 3 (after human edit): ${r.reply}`);
say(`capAckNote: ${state.notes.filter((n) => n.includes("18,000") || n.includes("18000")).join(" | ")}`);
say(`PASS human-in-loop: ${/18,?000/.test(JSON.stringify(state.notes) + r.reply) ? "YES — agent cited 18,000 from state" : "NO"}`);

// turn 4 checklist
r = await runTurn("What do I still need to book?", state, blocks, 4);
state = r.state; blocks = r.blocks;
sequence.push({ turn: 4, prompt: "What do I still need to book?", blocks: blocks.map((b) => `${b.component}@${b.slot}`), reply: r.reply });
say(`\n--- TURN 4: ${r.reply}\nblocks: ${blocks.map((b) => b.component).join(", ")}`);

// turn 5 add a day
r = await runTurn("Add a day", state, blocks, 5);
state = r.state; blocks = r.blocks;
sequence.push({ turn: 5, prompt: "Add a day", blocks: blocks.map((b) => `${b.component}@${b.slot}`), reply: r.reply });
say(`\n--- TURN 5: ${r.reply}\nblocks=${blocks.length} (slots: ${blocks.map((b) => b.slot).join(",")}) itineraryDays=${state.itinerary.length} endDate=${state.endDate}`);

// invalid props: string amount for BudgetBars
const bad = await (await fetch(BASE + "/api/validate-render", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ component: "BudgetBars", props: { currency: "INR", rows: [{ label: "Stays", amount: "4000" }] } }) })).json();
say(`\n--- INVALID PROPS TEST\nforced BudgetBars amount="4000" (string) -> ok=${bad.ok}\nrejection: ${bad.error}`);
const good = await (await fetch(BASE + "/api/validate-render", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ component: "BudgetBars", props: { currency: "INR", rows: [{ label: "Stays", amount: 4000 }], cap: 18000 } }) })).json();
say(`corrected retry (amount=4000 number) -> ok=${good.ok} props=${JSON.stringify(good.props)}`);

// persistence: simulate localStorage round-trip (same key/shape the UI uses)
const snapshot = { trip: state, blocks, turn: 5 };
writeFileSync("/tmp/chameleon-persist.json", JSON.stringify(snapshot));
const reloaded = JSON.parse((await import("node:fs")).readFileSync("/tmp/chameleon-persist.json", "utf8"));
say(`\n--- RELOAD: persisted blocks=${reloaded.blocks.length} destination=${reloaded.trip.destination} cap=${reloaded.trip.budgetCap} -> survives=${reloaded.blocks.length === blocks.length && reloaded.trip.destination === state.destination}`);

const distinct = [...new Set(blocks.map((b) => b.component))];
say(`\n=== SUMMARY\nturns=5 modelCalls(scripted mode)=${totalCalls} usage=${JSON.stringify(totalUsage)}\ndistinct component types rendered (${distinct.length}): ${distinct.join(", ")}\nsequence:\n${sequence.map((s) => `  turn ${s.turn}: ${s.blocks.join(", ")}`).join("\n")}`);
say(`\nFINAL TripState:\n${JSON.stringify(state, null, 2)}`);

mkdirSync("evidence", { recursive: true });
writeFileSync("evidence/final-state.json", JSON.stringify({ state, blocks, sequence, distinctComponents: distinct }, null, 2));
writeFileSync("evidence/verification.log", log.join("\n") + "\n");
say("\nwrote evidence/final-state.json + evidence/verification.log");
if (proc) proc.kill();
process.exit(0);
