# 🦎 chameleon

**No chat window. The agent builds the interface it needs, one real component at a time, and your edits flow back into its state.**

A trip-planning app where the page assembles itself: a `Calendar` appears when dates land, a `Timeline` when there are days, `BudgetBars` when there's money, a `Table` of stays, a `Checklist` of what's still unbooked. Drag the budget cap down and the agent reads the new number from shared state on its next turn — state, not a transcript.

<img width="1354" height="1028" alt="Screenshot at Dec 30 11-37-49" src="https://github.com/user-attachments/assets/c110a9c0-99fb-49a7-816a-f8657118d59d" />


## Path shipped: AG-UI fallback (CopilotKit 2.0 read first)

Per the brief, I read https://docs.copilotkit.ai/v2/whats-new-2.0 before coding. 2.0 moved to a `BuiltInAgent` on TanStack AI served as a chat runtime (`2.0.0-rc.60`, `@copilotkit/react-core@next`, no `@copilotkit/react-ui`). That surface assumes a chat transcript — the opposite of this app's "no chat window" constraint — and fighting an RC would have eaten the day. So I shipped the brief's sanctioned fallback, keeping the exact same registry, shared state, and wire format:

- **Hono runtime on :8791** emitting **AG-UI 1.0-shaped SSE events** (`RUN_STARTED`, `STEP_STARTED`, `TOOL_CALL_START/RESULT/END`, `TEXT_MESSAGE_CONTENT`, `STATE_SNAPSHOT`, `RUN_FINISHED`).
- **Vercel AI SDK `streamText`** (`ai` v7 + `@ai-sdk/openai-compatible`) when an API key is configured in the app settings; the model's only UI tool is `render({component, props, slot})`, props zod-validated server-side, invalid props returned as real tool errors for retry.
- **Deterministic scripted agent** when no key is configured — it runs through the *identical* validate → upsert-slot → state pipeline (clearly labelled in the UI and debug rail), so the full demo works offline. This is what `npm run verify` exercises.

## Run

```bash
npm install
npm run server   # AG-UI runtime :8791
npm run dev      # Vite UI :5173 (proxies /api → :8791)
```

Optional: open **⚙ settings**, paste an OpenAI-compatible base URL + key (presets: Particle, LM Studio, Ollama, Gemini), hit **Test connection** (one real call, real error shown). Keys persist only in your browser's localStorage.

## How it works

- `shared/registry.ts` — the seven components (`Timeline`, `BudgetBars`, `Checklist`, `Table`, `Cards`, `Calendar`, `Note`), each a zod schema + one-line purpose for the model; the `TripState` zod schema; and `applyAction`, the single reducer used by *both* the agent's tools and human edits (budget slider, checklist toggles, calendar clicks). `upsertBlock` re-renders into existing slots (max 9 blocks), so "add a day" updates the timeline in place.
- `server/planner.ts` — the scripted agent: parses destination/dates/travellers/budget, and if `budgetCap !== acknowledgedCap` (i.e. *you* dragged it), opens its next turn by citing the new number and rescaling the budget + re-filtering stay recommendations.
- `src/App.tsx` — pure renderers over `TripState` slices; blocks show the turn that created them; the raw `TripState` JSON drawer and the AG-UI debug rail make the state legible. Everything persists to `localStorage` and rehydrates on load.

## Verification (real output)

`npm run verify` runs the five-turn script against the live runtime and writes `evidence/verification.log` + `evidence/final-state.json`. Latest run:

```
--- TURN 1: Planning 4 days in Hampi in February, two of us, budget 25000
blocks: Note@note(turn 1), Calendar@calendar(turn 1), Timeline@timeline(turn 1), BudgetBars@budget(turn 1)
--- TURN 2: Compare three stays under 4000 a night
blocks: …, Table@stays(turn 2)
--- HUMAN EDIT: budget cap dragged to 18000 (acknowledgedCap still 25000)
--- TURN 3: capAckNote: Cap changed by you to ₹18,000 (was ₹25,000). I read that from shared state …
PASS human-in-loop: YES — agent cited 18,000 from state
--- TURN 4: 4 thing(s) still to book — Checklist rendered
--- TURN 5: Added a day → 5 days, blocks=6, itineraryDays=5, endDate=2027-02-14 (no duplicate blocks)
--- INVALID PROPS: BudgetBars amount="4000" → rows.0.amount: Invalid input: expected number, received string
    corrected retry (4000) → ok=true
--- RELOAD: blocks=6 destination=Hampi cap=18000 → survives=true
6 distinct component types rendered · 5 turns · scripted mode: 0 model calls (no key configured; with a key, streamText reports real usage in the debug rail / RUN_FINISHED)
```

Final `TripState` (truncated): destination `Hampi`, travellers `2`, `budgetCap 18000`, `startDate 2027-02-10`, `endDate 2027-02-14`, 5-day itinerary, 3 stays with `Heritage haveli stay` recommended at ₹3,600/night, 5 booking items — full JSON in `evidence/final-state.json`.

## Non-goals kept

No chat transcript, no booking/payment, no maps, no accounts/DB, no generated HTML — the agent can only render the seven registry components. Drafts for blog/X/Peerlist live in `drafts/` and are **gitignored (not committed)**.

## License

MITNC-1.1: MIT-style terms plus a No Capture clause.

Use, copy, modify, merge, publish, distribute and sell this freely, commercial use included.

It is not OSI open source. A lab that trains on public knowledge and then restricts public
research, or VIP-gates frontier models to a hand-picked few, is excluded from the license
until that conduct has been cured publicly for 30 consecutive days.

See [LICENSE](LICENSE) for the full text.
