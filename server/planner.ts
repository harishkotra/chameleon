import { applyAction, addDays, type Trip, type RenderCall, fmtMoney } from "../shared/registry.js";

const MONTHS: Record<string, number> = { january:0,february:1,march:2,april:3,may:4,june:5,july:6,august:7,september:8,october:9,november:10,december:11 };
export function nextMonthDate(monthIdx: number, day = 10): string {
  const now = new Date(); let y = now.getUTCFullYear();
  let d = new Date(Date.UTC(y, monthIdx, day));
  if (d.getTime() <= now.getTime()) d = new Date(Date.UTC(y + 1, monthIdx, day));
  return d.toISOString().slice(0, 10);
}
const Hampi = [
  [["07:00","Sunrise at Matanga Hill","Climb before 7:30 for clear light"],["10:00","Virupaksha Temple & Hampi Bazaar"],["16:30","Vittala Temple & stone chariot"],["19:00","Dinner by the Tungabhadra"]],
  [["06:30","Hemakuta Hill at dawn"],["09:30","Anegundi — banana plantations & river crossing"],["13:00","Lunch in Anegundi village"],["17:00","Sunset at Sanapur lake"]],
  [["08:00","Queen's Bath, Zanana Enclosure & Lotus Mahal"],["11:00","Elephant Stables & watch tower"],["15:00","Coracle ride on the Tungabhadra"],["18:30","Packing & early dinner"]],
  [["07:30","Kodandarama Temple quiet hour"],["10:30","Shopping — lambani craft & banana fibre"],["12:30","Final lunch, checkout by 13:00"]],
  [["08:00","Optional extra: Kishkinda — monkey sanctuary trail"],["12:00","Slow morning, late checkout"],["15:00","Head home"]],
];
const Generic = [
  [["09:00","Arrive & check in"],["11:00","Orientation walk in the old town"],["16:00","Main sights block 1"],["19:30","Dinner near the stay"]],
  [["08:00","Early start — main sights block 2"],["13:00","Local lunch"],["15:30","Market / neighbourhood wander"],["19:00","Sunset viewpoint"]],
  [["09:00","Free morning — pick from the shortlist"],["12:00","Workshop or day trip"],["17:00","Souvenirs & packing"]],
  [["09:30","Slow checkout morning"],["12:00","Departure"]],
  [["08:00","Bonus day — revisit favourites"],["14:00","Head home"]],
];
function itineraryFor(dest: string, days: number, startIso: string | null) {
  const src = /hampi/i.test(dest) ? Hampi : Generic;
  return Array.from({ length: days }, (_, i) => ({
    label: `Day ${i + 1}`,
    date: startIso ? addDays(startIso, i) : undefined,
    items: (src[Math.min(i, src.length - 1)] ?? Generic[0]).map(([time, title, note]) => ({ time, title, ...(note ? { note } : {}) })),
  }));
}
function staysFor(dest: string, limit: number | null, cap: number | null, nights: number) {
  const place = dest || "the area";
  const pool = [
    { name: `Heritage haveli stay, ${place}`, pricePerNight: 3600, rating: 4.6, area: "Old town" },
    { name: `Riverside guesthouse, ${place}`, pricePerNight: 2800, rating: 4.3, area: "Near the river" },
    { name: `Boutique hotel, ${place}`, pricePerNight: 4600, rating: 4.8, area: "Centre, walkable" },
    { name: `Budget backpacker dorms, ${place}`, pricePerNight: 1400, rating: 4.0, area: "Old town" },
  ];
  let rows = pool.filter((s) => (limit == null || s.pricePerNight <= limit) && (cap == null || s.pricePerNight * nights <= cap * 0.45));
  if (rows.length < 3) rows = [...rows, ...pool.filter((s) => !rows.includes(s))].slice(0, 3);
  rows = rows.slice(0, 3);
  const rec = rows.reduce((best, s) => (s.rating ?? 0) > (best.rating ?? 0) && s.pricePerNight <= (limit ?? Infinity) ? s : best, rows[0]);
  return rows.map((s) => ({ ...s, recommended: s === rec, reason: s === rec ? `Best rating (${s.rating}) within your limit at ${fmtMoney(s.pricePerNight)}/night` : undefined }));
}

export type PlanResult = { state: Trip; calls: RenderCall[]; reply: string; usedCapAck: boolean };

export function plan(promptRaw: string, stateIn: Trip): PlanResult {
  let state: Trip = structuredClone(stateIn);
  const prompt = promptRaw.toLowerCase(); const calls: RenderCall[] = [];
  const set = (field: string, value: unknown) => { state = applyAction(state, { type: "set_field", field, value }); };
  const pushNote = (text: string) => { calls.push({ component: "Note", props: { text, tone: "info" }, slot: "note" }); if (!state.notes.includes(text)) state.notes.push(text); };

  // 0) Human cap edit not yet acknowledged -> acknowledge numerically first (the human-in-the-loop proof)
  let usedCapAck = false;
  if (state.budgetCap && state.acknowledgedCap && state.budgetCap !== state.acknowledgedCap) {
    usedCapAck = true;
    pushNote(`Cap changed by you to ${fmtMoney(state.budgetCap)} (was ${fmtMoney(state.acknowledgedCap)}). I read that from shared state — adjusting recommendations against ${fmtMoney(state.budgetCap)}.`);
    state = applyAction(state, { type: "set_field", field: "acknowledgedCap", value: state.budgetCap });
  }

  // parse shared facts
  const daysM = prompt.match(/(\d+)\s*-?\s*days?/);
  const destM = promptRaw.match(/\b(?:in|to|for)\s+([A-Z][a-zA-Z]{2,}(?:\s+[A-Z][a-zA-Z]{2,})?)/);
  const travM = prompt.match(/(\d+)\s*(?:of us|people|persons|travellers|travelers)/);
  const budM = prompt.match(/budget\s*(?:of)?\s*₹?\s*([\d,]+)/) || prompt.match(/under\s*₹?\s*([\d,]+)/);
  const monthName = Object.keys(MONTHS).find((m) => prompt.includes(m));
  if (destM && !/add a day|compare|book/i.test(prompt)) set("destination", destM[1].trim());
  if (travM) set("travellers", parseInt(travM[1]));
  if (budM && !/under/.test(prompt)) { const cap = parseInt(budM[1].replace(/,/g, "")); set("budgetCap", cap); set("acknowledgedCap", cap); }
  if (monthName && !state.startDate) set("startDate", nextMonthDate(MONTHS[monthName]));
  if (daysM && !/add a day/.test(prompt)) set("daysCount", parseInt(daysM[1]));

  const ensureDates = () => {
    if (!state.startDate) set("startDate", nextMonthDate(monthName ? MONTHS[monthName] : 1));
    if (state.daysCount > 0) set("endDate", addDays(state.startDate!, state.daysCount - 1));
  };
  const budgetRender = () => {
    if (!state.budgetCap) return;
    const cap = state.budgetCap;
    if (usedCapAck && state.budgetRows.length) set("budgetRows", state.budgetRows.map((r) => ({ ...r, amount: Math.round(cap * (r.amount / Math.max(1, state.budgetRows.reduce((s, x) => s + x.amount, 0)))) })));
    const rows = state.budgetRows.length ? state.budgetRows : [
      { label: "Stays", amount: Math.round(cap * 0.36) }, { label: "Food", amount: Math.round(cap * 0.24) },
      { label: "Transport", amount: Math.round(cap * 0.2) }, { label: "Activities & buffer", amount: Math.round(cap * 0.2) },
    ];
    set("budgetRows", rows);
    calls.push({ component: "BudgetBars", props: { currency: state.currency, rows, cap }, slot: "budget" });
  };
  const calendarRender = () => {
    if (!state.startDate) return; ensureDates();
    const marked = state.itinerary.map((d, i) => ({ date: addDays(state.startDate!, i), label: d.label }));
    calls.push({ component: "Calendar", props: { month: state.startDate.slice(0, 7), marked }, slot: "calendar" });
  };
  const timelineRender = () => {
    if (!state.daysCount) return; ensureDates();
    set("itinerary", itineraryFor(state.destination || "your trip", state.daysCount, state.startDate));
    calls.push({ component: "Timeline", props: { days: state.itinerary }, slot: "timeline" });
  };

  // 1) add a day
  if (/add a day|one more day|extra day/.test(prompt)) {
    set("daysCount", (state.daysCount || 3) + 1); ensureDates();
    timelineRender(); calendarRender();
    pushNote(`Added a day — now ${state.daysCount} days${state.endDate ? `, ending ${state.endDate}` : ""}.`);
    return { state, calls, reply: `Added a day. Timeline and calendar updated in place — now ${state.daysCount} days.`, usedCapAck };
  }
  // 2) compare stays
  if (/compare|stay|hotel|under\s*₹?\s*[\d,]+\s*a night|per night/.test(prompt)) {
    const limit = budM ? parseInt(budM[1].replace(/,/g, "")) : null;
    const nights = Math.max(1, state.daysCount || 3);
    set("stays", staysFor(state.destination, limit, state.budgetCap, nights));
    const rec = state.stays.find((s) => s.recommended);
    const columns = ["Stay", "Per night", "Rating", "Area", "Verdict"];
    const rows = state.stays.map((s) => [s.name, fmtMoney(s.pricePerNight), String(s.rating ?? "—"), s.area ?? "—", s.recommended ? `★ Recommended — ${s.reason}` : "—"]);
    calls.push({ component: "Table", props: { columns, rows }, slot: "stays" });
    budgetRender();
    if (!usedCapAck && state.budgetCap) pushNote(`Against your ${fmtMoney(state.budgetCap)} cap${limit ? ` and ${fmtMoney(limit)}/night limit` : ""}: ${rec?.name} wins — ${rec?.reason}.`);
    else if (rec) pushNote(`Recommended: ${rec.name} — ${rec.reason}.`);
    return { state, calls, reply: rec ? `Compared ${state.stays.length} stays. Recommended ${rec.name} (${fmtMoney(rec.pricePerNight)}/night, ${rec.reason}).` : "Compared stays.", usedCapAck };
  }
  // 3) bookings checklist
  if (/book|still need|checklist|prep/.test(prompt)) {
    const items = [
      { text: state.stays.find((s) => s.recommended) ? `Book recommended stay: ${state.stays.find((s) => s.recommended)!.name}` : `Book stay for ${state.destination || "the trip"}`, done: state.booked.some((b) => /stay|hotel/i.test(b.text) && b.done) },
      { text: `Reserve transport to ${state.destination || "destination"}`, done: state.booked.some((b) => /transport/i.test(b.text) && b.done) },
      { text: "Tickets / entry passes for main sights", done: false },
      { text: `Confirm dates with ${state.travellers} traveller(s) (${state.startDate ?? "dates TBD"})`, done: false },
      { text: state.budgetCap ? `Keep spend inside ${fmtMoney(state.budgetCap)} cap` : "Set a budget cap", done: !!state.budgetCap },
    ];
    // merge existing booked items, keep their done flags
    const merged = items.map((it) => { const ex = state.booked.find((b) => b.text === it.text); return ex ? ex : it; });
    set("booked", merged);
    calls.push({ component: "Checklist", props: { title: "Still to book", items: merged }, slot: "checklist" });
    const open = merged.filter((i) => !i.done).length;
    return { state, calls, reply: `${open} thing(s) still to book — checklist rendered from trip state.`, usedCapAck };
  }
  // 4) shortlist / places
  if (/shortlist|places|recommend.*(see|visit)|where.*go/.test(prompt) && !destM) {
    const cards = [
      { title: "Heritage core", subtitle: "Half a day", body: "Temples, bazaar lanes and the main tank — go at opening time." },
      { title: "River & hills", subtitle: "Sunrise + sunset", body: "Bookend the day with hilltop sunrise and a riverside sunset." },
      { title: "Villages beyond", subtitle: "Day trip", body: "A quieter loop through villages across the river." },
    ];
    set("shortlist", cards.map((c) => c.title));
    calls.push({ component: "Cards", props: { cards }, slot: "shortlist" });
    return { state, calls, reply: "Shortlisted three place clusters as cards.", usedCapAck };
  }
  // 5) planning / trip setup (also default)
  if (state.destination || state.daysCount || monthName || destM) {
    ensureDates();
    if (!state.destination && destM) set("destination", destM[1]);
    if (!calls.some((c) => c.component === "Note"))
      pushNote(`Trip to ${state.destination || "—"}: ${state.daysCount || "?"} days, ${state.travellers} traveller(s)${state.budgetCap ? `, cap ${fmtMoney(state.budgetCap)}` : ""}. Here's the shape from what I know so far.`);
    calendarRender(); timelineRender(); budgetRender();
    if (!state.destination) pushNote("Tell me the destination and I'll fill Timeline in properly.");
    return { state, calls, reply: `Planned ${state.destination || "your trip"}${state.daysCount ? ` — ${state.daysCount} days` : ""}. Calendar, timeline and budget rendered from shared state.`, usedCapAck };
  }
  // 6) bare opener
  pushNote("Here's what I need: destination, dates (month is fine), travellers, and a budget cap.");
  if (monthName) calendarRender();
  return { state, calls, reply: "No chat — tell me destination, month, travellers and budget, and I'll build the page.", usedCapAck };
}
