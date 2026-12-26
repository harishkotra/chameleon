import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import { streamText, tool, stepCountIs } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { REGISTRY, validateRender, TripState, upsertBlock, applyAction, type Trip, type Block, type RenderCall, fmtMoney } from "../shared/registry.js";
import { plan } from "./planner.js";

const app = new Hono();
app.use("*", cors());

app.get("/api/health", (c) => c.json({ ok: true, port: 8791 }));

app.post("/api/validate-render", async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const v = validateRender(b.component ?? "", b.props ?? {});
  return c.json(v.ok ? { ok: true, component: b.component, props: v.props } : { ok: false, error: v.error, issues: (v as any).issues }, v.ok ? 200 : 422);
});

app.post("/api/test-connection", async (c) => {
  const { baseURL, apiKey, model }: any = await c.req.json().catch(() => ({}));
  const base = String(baseURL || "https://api.particle.ai/v1").replace(/\/$/, "");
  try {
    const r = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ model: model || "deepseek-v4.1-flash", messages: [{ role: "user", content: "ping" }], max_tokens: 1 }),
    });
    const text = await r.text();
    if (!r.ok) return c.json({ ok: false, status: r.status, error: text.slice(0, 600) }, 200);
    const j = JSON.parse(text);
    return c.json({ ok: true, status: r.status, model: j.model, usage: j.usage ?? null, reply: j.choices?.[0]?.message?.content ?? "(empty)" });
  } catch (e: any) { return c.json({ ok: false, error: String(e?.message ?? e) }, 200); }
});

type Settings = { baseURL?: string; apiKey?: string; model?: string; mode?: string };

async function runLLM(prompt: string, stateIn: Trip, blocksIn: Block[], settings: Settings, emit: (t: string, d: any) => void) {
  const baseURL = (settings.baseURL || "https://api.particle.ai/v1").replace(/\/$/, "");
  const modelName = settings.model || "deepseek-v4.1-flash";
  const provider = createOpenAICompatible({ name: "custom", baseURL, apiKey: settings.apiKey || "" });
  let state = TripState.parse(stateIn); let blocks = blocksIn.slice(); let modelCalls = 0; let toolCalls = 0;
  const registryText = Object.entries(REGISTRY).map(([n, d]) => `- ${n}: ${d.purpose}; props JSON-schema-ish: ${JSON.stringify((d.schema as any)._def ?? {})}`).join("\n");
  const render = tool({
    description: "Render a registry component into a slot. Props are zod-validated; invalid props return the real error to retry.",
    inputSchema: z.object({ component: z.enum(["Timeline","BudgetBars","Checklist","Table","Cards","Calendar","Note"] as any), props: z.record(z.string(), z.unknown()), slot: z.string() }),
    execute: async ({ component, props, slot }: any) => {
      toolCalls++;
      const v = validateRender(component, props);
      emit("TOOL_CALL_RESULT", { tool: "render", component, slot, ok: v.ok, ...(v.ok ? {} : { error: (v as any).error }) });
      if (!v.ok) return { ok: false, error: (v as any).error };
      const r = upsertBlock(blocks, { component, props: v.props, slot } as RenderCall, 0);
      if ((r as any).rejected) return { ok: false, error: (r as any).rejected };
      blocks = r.blocks;
      return { ok: true };
    },
  });
  const setField = tool({
    description: "Write a field of shared TripState",
    inputSchema: z.object({ field: z.string(), value: z.unknown() }),
    execute: async ({ field, value }: any) => { toolCalls++; try { state = applyAction(state, { type: "set_field", field, value }); return { ok: true }; } catch (e: any) { return { ok: false, error: String(e.message) }; } },
  });
  const result = streamText({
    model: provider.chatModel(modelName),
    system: `You plan trips by assembling UI. You NEVER write chat prose to the user except a 1-2 sentence final reply. Use render() for every visual. Registry:\n${registryText}\nShared TripState (only source of truth, reads/writes via set_field): ${JSON.stringify(state)}\nExisting page slots: ${JSON.stringify(blocks.map(b=>b.slot))}. Re-render into the same slot to update in place. Max 9 blocks. NEVER invent props with wrong types (amounts are numbers). Human edits are already in TripState — reason from them numerically.`,
    messages: [{ role: "user", content: prompt }],
    tools: { render, set_field: setField },
    stopWhen: stepCountIs(8),
  });
  let reply = ""; let usage: any = null;
  for await (const part of result.fullStream as any) {
    if (part.type === "start-step") modelCalls++;
    if (part.type === "text-delta") { reply += part.text; emit("TEXT_MESSAGE_CONTENT", { delta: part.text }); }
    if (part.type === "tool-call") emit("TOOL_CALL_START", { tool: part.toolName, input: part.input });
    if (part.type === "tool-result") emit("TOOL_CALL_END", { tool: part.toolName, ok: (part.output as any)?.ok, error: (part.output as any)?.error });
    if (part.type === "finish-step") usage = part.usage ?? usage;
    if (part.type === "error") throw part.error;
  }
  const u = await Promise.resolve(result.usage).catch(() => usage);
  return { state, blocks, reply: reply || "Done — page updated from shared state.", modelCalls: Math.max(modelCalls, 1), toolCalls, usage: u ?? usage };
}

app.post("/api/run", async (c) => {
  const body: any = await c.req.json().catch(() => ({}));
  const prompt = String(body.prompt ?? "");
  const settings: Settings = body.settings ?? {};
  let state = TripState.parse(body.state ?? {});
  const blocksIn: Block[] = Array.isArray(body.blocks) ? body.blocks : [];
  const turn = Number(body.turn ?? 1);
  const useLLM = settings.apiKey && settings.mode !== "scripted";

  const stream = new ReadableStream({
    start: async (controller) => {
      const enc = new TextEncoder();
      const emit = (type: string, data: any) => controller.enqueue(enc.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data, ts: Date.now() })}\n\n`));
      const started = Date.now();
      try {
        emit("RUN_STARTED", { turn, prompt });
        emit("STEP_STARTED", { phase: useLLM ? "thinking (real model)" : "thinking (scripted agent — no API key configured)" });
        await new Promise((r) => setTimeout(r, 180));
        let finalState: Trip, finalBlocks: Block[], reply: string, modelCalls = 0, usage: any = null, mode: string;
        if (useLLM) {
          mode = "llm";
          const r = await runLLM(prompt, state, blocksIn, settings, emit);
          finalState = r.state; finalBlocks = r.blocks.map((b) => ({ ...b, turn: blocksIn.find((x) => x.slot === b.slot)?.turn ?? turn }));
          reply = r.reply; modelCalls = r.modelCalls; usage = r.usage;
          // rewrite turn stamps for newly rendered slots
          finalBlocks = finalBlocks.map((b) => blocksIn.some((x) => x.slot === b.slot && JSON.stringify(x.props) === JSON.stringify(b.props)) ? b : { ...b, turn });
        } else {
          mode = "scripted";
          const p = plan(prompt, state);
          finalState = p.state; reply = p.reply;
          modelCalls = 0;
          let blocks = blocksIn.slice();
          for (const call of p.calls) {
            emit("TOOL_CALL_START", { tool: "render", component: call.component, slot: call.slot, props: call.props });
            const v = validateRender(call.component, call.props);
            emit("TOOL_CALL_RESULT", { tool: "render", component: call.component, slot: call.slot, ok: v.ok, ...(v.ok ? {} : { error: (v as any).error }) });
            const r = upsertBlock(blocks, call, turn);
            if ((r as any).rejected) emit("REJECTED_PROPS", { error: (r as any).rejected });
            blocks = r.blocks;
            emit("TOOL_CALL_END", { tool: "render", component: call.component, slot: call.slot, ok: v.ok });
          }
          finalBlocks = blocks;
          emit("TEXT_MESSAGE_CONTENT", { delta: reply });
        }
        emit("STATE_SNAPSHOT", { state: finalState });
        emit("RUN_FINISHED", { turn, mode, reply, modelCalls, usage, ms: Date.now() - started });
        controller.enqueue(enc.encode(`event: done\ndata: ${JSON.stringify({ state: finalState, blocks: finalBlocks, reply, mode, modelCalls, usage, turn })}\n\n`));
      } catch (e: any) {
        emit("RUN_ERROR", { error: String(e?.message ?? e) });
        controller.enqueue(enc.encode(`event: done\ndata: ${JSON.stringify({ error: String(e?.message ?? e), state, blocks: blocksIn, mode: useLLM ? "llm" : "scripted", modelCalls: 0, usage: null, turn })}\n\n`));
      } finally { controller.close(); }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" } });
});

const port = 8791;
serve({ fetch: app.fetch, port }, () => console.log(`chameleon runtime (AG-UI events) on :${port}`));
