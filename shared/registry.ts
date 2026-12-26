import { z } from "zod";

/* ---------- component prop schemas (shared agent <-> client) ---------- */
export const TimelineProps = z.object({
  days: z.array(z.object({
    label: z.string().min(1),
    date: z.string().optional(),
    items: z.array(z.object({ time: z.string().min(1), title: z.string().min(1), note: z.string().optional() })).min(1),
  })).min(1),
});
export const BudgetBarsProps = z.object({
  currency: z.string().min(1),
  rows: z.array(z.object({ label: z.string().min(1), amount: z.number().nonnegative() })).min(1),
  cap: z.number().positive().optional(),
});
export const ChecklistProps = z.object({
  title: z.string().min(1),
  items: z.array(z.object({ text: z.string().min(1), done: z.boolean() })).min(1),
});
export const TableProps = z.object({
  columns: z.array(z.string()).min(2),
  rows: z.array(z.array(z.string())).min(1),
});
export const CardsProps = z.object({
  cards: z.array(z.object({ title: z.string().min(1), subtitle: z.string().min(1), body: z.string().min(1), tag: z.string().optional() })).min(1),
});
export const CalendarProps = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, "month must be YYYY-MM"),
  marked: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), label: z.string() })).default([]),
});
export const NoteProps = z.object({
  text: z.string().min(1),
  tone: z.enum(["info", "recommend", "warn"]).optional(),
});

export type ComponentName = "Timeline" | "BudgetBars" | "Checklist" | "Table" | "Cards" | "Calendar" | "Note";
export const REGISTRY: Record<ComponentName, { purpose: string; schema: z.ZodType<any> }> = {
  Timeline: { purpose: "the itinerary, one block per day", schema: TimelineProps },
  BudgetBars: { purpose: "money breakdown with an optional cap line", schema: BudgetBarsProps },
  Checklist: { purpose: "bookings and prep tasks with done state", schema: ChecklistProps },
  Table: { purpose: "options comparison table (e.g. three stays)", schema: TableProps },
  Cards: { purpose: "shortlist of places/options as cards", schema: CardsProps },
  Calendar: { purpose: "a month calendar with marked dates", schema: CalendarProps },
  Note: { purpose: "the agent's one-line rationale; use sparingly", schema: NoteProps },
};
export const COMPONENT_NAMES = Object.keys(REGISTRY) as ComponentName[];

export type RenderCall = { component: ComponentName; props: any; slot: string };
export function validateRender(component: string, props: unknown) {
  const def = (REGISTRY as any)[component];
  if (!def) return { ok: false as const, error: `unknown component "${component}". Allowed: ${COMPONENT_NAMES.join(", ")}` };
  const r = def.schema.safeParse(props);
  if (!r.success) {
    const issues = r.error.issues.map((i: any) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    return { ok: false as const, error: `Invalid props for ${component} — ${issues}`, issues: r.error.issues };
  }
  return { ok: true as const, props: r.data };
}

/* ---------- TripState: the only source of truth ---------- */
export const TripState = z.object({
  destination: z.string().default(""),
  travellers: z.number().int().min(1).max(20).default(2),
  currency: z.string().default("INR"),
  budgetCap: z.number().positive().nullable().default(null),
  acknowledgedCap: z.number().positive().nullable().default(null),
  budgetRows: z.array(z.object({ label: z.string(), amount: z.number() })).default([]),
  startDate: z.string().nullable().default(null),
  endDate: z.string().nullable().default(null),
  daysCount: z.number().int().min(0).default(0),
  itinerary: z.array(z.object({ label: z.string(), date: z.string().optional(), items: z.array(z.object({ time: z.string(), title: z.string(), note: z.string().optional() })) })).default([]),
  stays: z.array(z.object({ name: z.string(), pricePerNight: z.number(), rating: z.number().optional(), area: z.string().optional(), recommended: z.boolean().default(false), reason: z.string().optional() })).default([]),
  shortlist: z.array(z.string()).default([]),
  booked: z.array(z.object({ text: z.string(), done: z.boolean() })).default([]),
  notes: z.array(z.string()).default([]),
});
export type Trip = z.infer<typeof TripState>;
export const emptyTrip = (): Trip => TripState.parse({});

export type Block = { slot: string; component: ComponentName; props: any; turn: number };
export const MAX_BLOCKS = 9;

/** Same reducer for agent tools and human edits — both sides write the same state. */
export type Action =
  | { type: "set_field"; field: string; value: unknown }
  | { type: "add_item"; field: "booked" | "notes" | "shortlist"; item: any }
  | { type: "remove_item"; field: "booked" | "notes" | "shortlist"; index: number }
  | { type: "toggle_booked"; index: number }
  | { type: "set_budget_cap"; cap: number }
  | { type: "set_budget_row"; index: number; amount: number };

export function applyAction(state: Trip, a: Action): Trip {
  const s = TripState.parse(structuredClone(state));
  switch (a.type) {
    case "set_field": (s as any)[a.field] = a.value; return TripState.parse(s);
    case "add_item": {
      if (a.field === "booked") (s.booked as any).push(typeof a.item === "string" ? { text: a.item, done: false } : a.item);
      else (s[a.field] as string[]).push(String(a.item));
      return TripState.parse(s);
    }
    case "remove_item": (s[a.field] as any[]).splice(a.index, 1); return TripState.parse(s);
    case "toggle_booked": if (s.booked[a.index]) s.booked[a.index].done = !s.booked[a.index].done; return TripState.parse(s);
    case "set_budget_cap": s.budgetCap = a.cap; return TripState.parse(s);
    case "set_budget_row": if (s.budgetRows[a.index]) s.budgetRows[a.index].amount = a.amount; return TripState.parse(s);
  }
}

/** Upsert a block by slot (max 9); re-rendering a slot updates in place. */
export function upsertBlock(blocks: Block[], call: RenderCall, turn: number): { blocks: Block[]; rejected?: string } {
  const v = validateRender(call.component, call.props);
  if (!v.ok) return { blocks, rejected: v.error };
  const next = blocks.slice();
  const i = next.findIndex((b) => b.slot === call.slot);
  if (i >= 0) next[i] = { slot: call.slot, component: call.component, props: v.props, turn: next[i].turn };
  else if (next.length < MAX_BLOCKS) next.push({ slot: call.slot, component: call.component, props: v.props, turn });
  else return { blocks, rejected: `page already has ${MAX_BLOCKS} blocks; reuse an existing slot` };
  return { blocks: next };
}

export const fmtMoney = (n: number, cur = "INR") => (cur === "INR" ? "₹" : cur + " ") + Math.round(n).toLocaleString("en-IN");
export const addDays = (iso: string, n: number) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const monthOf = (iso: string) => iso.slice(0, 7);
