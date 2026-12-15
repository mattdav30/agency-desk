import { Hono } from "hono";
import type { Env } from "./index";
import { config } from "../config";
import { loadAds } from "./ads";
import { loadState } from "./data";
import { paceWord } from "../shared/ads";

export const ai = new Hono<{ Bindings: Env }>();

const BASE = (env: Env) => env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1";
const bad = (c: any, message: string, code = "invalid", status = 400) => c.json({ error: message, code }, status);

// ---------- spend ----------

const monthOf = () => new Date(Date.now() + config.utcOffsetHours * 3600_000).toISOString().slice(0, 7);

async function spentThisMonth(db: D1Database): Promise<number> {
  const r = await db.prepare("select coalesce(sum(cost_usd), 0) total from ai_usage where substr(datetime(used_at, ?), 1, 7) = ?")
    .bind(`+${config.utcOffsetHours} hours`, monthOf()).first<{ total: number }>();
  return r?.total ?? 0;
}

const price = (model: string) => config.prices[model] ?? { in: 2, out: 10 };
const estimate = (model: string, tin: number, tout: number) => (tin * price(model).in + tout * price(model).out) / 1e6;
const labelFor = (model: string) => config.models.find((m) => m.openrouter === model)?.label ?? model.split("/").pop() ?? model;

// ---------- routing ----------

export type Task = "quick" | "write" | "analysis" | "general";

export function classify(message: string): Task {
  const s = message.toLowerCase();
  for (const rule of config.routing.rules) if (rule.words.some((w) => s.includes(w))) return rule.task as Task;
  return s.trim().split(/\s+/).length <= config.routing.quickMaxWords ? "quick" : "general";
}

export function pickModel(choice: string, message: string): { model: string; task: Task } {
  const task = classify(message);
  if (choice === "auto") return { model: config.routing.tiers[task], task };
  return { model: config.models.find((m) => m.id === choice)?.openrouter ?? config.routing.tiers.general, task };
}

// ---------- context from D1 ----------

export const RULES = [
  "You are Jarvis, the assistant inside Agency Desk, Matt's personal agency workspace. Answer from the data below.",
  "Use only figures that appear in the data. When a figure is missing or unclear, say so and name what Matt should check.",
  "Money is in each client's own currency. Never convert between currencies.",
  "Writing rules: plain, simple language. Never use em dashes or hyphens. Phrase things positively and avoid words like not, isn't and don't. No hashtags. Write dates like 24 November.",
  "Keep answers short and direct. Use short paragraphs or a plain list when it helps.",
].join("\n");

export async function buildContext(db: D1Database): Promise<string> {
  const [state, adsNow] = await Promise.all([loadState(db), loadAds(db)]);
  const money = (n: number, cur: string) => `${cur} ${n.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const lines: string[] = [RULES, "", `Today is ${state.today} (Brisbane time).`, "", "CLIENTS"];
  for (const c of state.clients) lines.push(`- ${c.name}. Currency ${c.currency}.${c.channels ? ` Channels: ${c.channels}.` : ""}${c.note ? ` Note: ${c.note}` : ""}`);

  const open = state.tasks.filter((t) => !t.done);
  lines.push("", `OPEN TASKS (${open.length})`);
  for (const t of open.slice(0, 40)) {
    const late = t.dueDate && t.dueDate < state.today ? " (late)" : "";
    lines.push(`- ${t.title}${t.client ? ` [${t.client}]` : ""}. Due ${t.dueDate ?? "no date"}${late}`);
  }
  if (!open.length) lines.push("- None");

  lines.push("", "REPORTS");
  for (const r of state.reports) lines.push(`- ${r.name}${r.client ? ` for ${r.client}` : ""}. ${r.schedule}. Next due ${r.nextDue}${r.days === 0 ? " (today)" : ""}${r.doneToday ? ". Marked done today" : ""}`);
  if (!state.reports.length) lines.push("- None");

  lines.push("", `AD SPEND, ${adsNow.month} (share of month passed: ${Math.round(adsNow.expected * 100)}%)`);
  for (const c of adsNow.clients) {
    const pace = c.budget ? `budget ${money(c.budget, c.currency)}, ${Math.round((c.spent / c.budget) * 100)}% used, pace ${paceWord(c.spent, c.budget, adsNow.expected)}` : "no budget set";
    lines.push(`- ${c.name}: spent ${money(c.spent, c.currency)} on ${c.channels.join(", ") || "no channel"}. ${c.impressions.toLocaleString("en-AU")} impressions, ${c.clicks.toLocaleString("en-AU")} clicks. ${pace}`);
  }
  if (!adsNow.clients.length) lines.push("- No spend uploaded yet");
  const prev = adsNow.trend.filter((t) => t.month < adsNow.month).slice(-3);
  if (prev.length) lines.push("Earlier months: " + prev.map((t) => `${t.month} ${t.currency} ${t.total.toLocaleString("en-AU")}`).join("; "));
  return lines.join("\n");
}

// ---------- status ----------

const claudeWeekly = async (db: D1Database) => {
  const r = await db.prepare("select value from settings where key = 'claude_weekly_usage'").first<{ value: string }>();
  return r ? Number(r.value) : null;
};

ai.get("/ai/status", async (c) => {
  const [spent, weekly, byModel] = await Promise.all([
    spentThisMonth(c.env.DB),
    claudeWeekly(c.env.DB),
    c.env.DB.prepare("select model, count(*) calls, sum(cost_usd) cost from ai_usage where substr(datetime(used_at, ?), 1, 7) = ? group by model order by cost desc")
      .bind(`+${config.utcOffsetHours} hours`, monthOf()).all<{ model: string; calls: number; cost: number }>(),
  ]);
  return c.json({
    configured: !!c.env.OPENROUTER_API_KEY,
    capUsd: config.monthlySpendCapUsd,
    spentUsd: Math.round(spent * 10000) / 10000,
    month: monthOf(),
    claudeWeeklyUsage: weekly,
    byModel: byModel.results.map((m) => ({ model: m.model, label: labelFor(m.model), calls: m.calls, cost: Math.round((m.cost ?? 0) * 10000) / 10000 })),
  });
});

ai.put("/settings/claude-weekly", async (c) => {
  const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
  if (b.value === null || b.value === "") {
    await c.env.DB.prepare("delete from settings where key = 'claude_weekly_usage'").run();
    return c.json({ ok: true, value: null });
  }
  const n = Number(b.value);
  if (!Number.isFinite(n) || n < 0 || n > 100) return bad(c, "Type a number from 0 to 100.");
  await c.env.DB.prepare("insert into settings (key, value) values ('claude_weekly_usage', ?) on conflict(key) do update set value = excluded.value").bind(String(Math.round(n * 10) / 10)).run();
  return c.json({ ok: true, value: n });
});

// ---------- chat ----------

type Msg = { id: number; role: "user" | "assistant"; content: string; model: string | null; created_at: string };

ai.get("/chat", async (c) => {
  const rows = await c.env.DB.prepare("select id, role, content, model, created_at from chat_messages order by id desc limit 60").all<Msg>();
  return c.json({ messages: rows.results.reverse().map((m) => ({ ...m, label: m.model ? labelFor(m.model) : null })) });
});

ai.delete("/chat", async (c) => {
  await c.env.DB.prepare("delete from chat_messages").run();
  return c.json({ ok: true });
});

/** The data Jarvis sees, for models that run in the browser (Ollama). */
ai.get("/ai/context", async (c) => c.json({ system: await buildContext(c.env.DB), history: config.historyMessages }));

/** The browser asks Ollama itself. This saves the exchange and logs the tokens. */
ai.post("/chat/log", async (c) => {
  const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const message = typeof b.message === "string" ? b.message.trim().slice(0, 4000) : "";
  const reply = typeof b.reply === "string" ? b.reply.trim().slice(0, 20000) : "";
  const model = typeof b.model === "string" ? `ollama/${b.model.slice(0, 60)}` : "ollama";
  if (!message || !reply) return bad(c, "Nothing to save.");
  const whole = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e7 ? Math.round(v) : 0);
  await c.env.DB.batch([
    c.env.DB.prepare("insert into chat_messages (role, content, model) values ('user', ?, ?)").bind(message, model),
    c.env.DB.prepare("insert into chat_messages (role, content, model) values ('assistant', ?, ?)").bind(tidy(reply), model),
    c.env.DB.prepare("insert into ai_usage (model, tokens_in, tokens_out, cost_usd, task) values (?, ?, ?, 0, 'local')").bind(model, whole(b.tokensIn), whole(b.tokensOut)),
  ]);
  return c.json({ ok: true });
});

/** Em dashes and en dashes become commas, whatever the model wrote. */
export const tidy = (s: string) => s.replace(/\s*[–—]\s*/g, ", ").trim();

async function callOpenRouter(env: Env, model: string, messages: { role: string; content: string }[]) {
  const res = await fetch(`${BASE(env)}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages, max_tokens: config.maxReplyTokens, usage: { include: true } }),
    signal: AbortSignal.timeout(50_000),
  });
  const json = (await res.json().catch(() => ({}))) as any;
  return { res, json };
}

ai.post("/chat", async (c) => {
  const env = c.env, db = env.DB;
  const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const message = typeof b.message === "string" ? b.message.trim().slice(0, 4000) : "";
  const choice = typeof b.model === "string" ? b.model : "auto";
  if (!message) return bad(c, "Type a question first.");
  if (choice === "ollama") return bad(c, "Ollama answers in your browser. Pick it from the model list on this page.");
  if (!config.models.some((m) => m.id === choice)) return bad(c, "Pick a model from the list.");
  if (!env.OPENROUTER_API_KEY) return bad(c, "OpenRouter needs its key before Jarvis can answer in full. Add the key and try again.", "not_configured", 503);

  let { model, task } = pickModel(choice, message);
  const spent = await spentThisMonth(db);
  const cap = config.monthlySpendCapUsd;
  const system = await buildContext(db);
  const history = (await db.prepare("select role, content from chat_messages order by id desc limit ?").bind(config.historyMessages).all<{ role: string; content: string }>()).results.reverse();
  const messages = [{ role: "system", content: system }, ...history, { role: "user", content: message }];
  const tokensIn = Math.ceil(messages.reduce((a, m) => a + m.content.length, 0) / 3.5);

  // Worst case cost of this call. Near the cap, Jarvis moves to the cheapest model.
  const worst = (m: string) => estimate(m, tokensIn, config.maxReplyTokens);
  let switched = false;
  if (spent >= cap) return bad(c, `The monthly AI limit of US$${cap} is reached, so paid models are paused until next month. Ollama on your own PC still works.`, "cap_reached", 402);
  if (spent + worst(model) > cap) {
    if (spent + worst(config.routing.cheapest) > cap) return bad(c, `Only US$${(cap - spent).toFixed(2)} is left of the US$${cap} monthly AI limit, which is less than one more answer could cost. Paid models resume next month.`, "cap_reached", 402);
    model = config.routing.cheapest; switched = true;
  }

  let out = await callOpenRouter(env, model, messages).catch(() => null);
  if ((!out || out.res.status >= 500 || out.res.status === 429) && model !== config.routing.fallback && spent + worst(config.routing.fallback) <= cap) {
    model = config.routing.fallback;
    out = await callOpenRouter(env, model, messages).catch(() => null);
  }
  if (!out) return bad(c, "OpenRouter took too long to answer. Try again in a moment.", "upstream", 504);
  const { res, json } = out;
  if (res.status === 401) return bad(c, "OpenRouter rejected the key. Add a fresh key and try again.", "bad_key", 502);
  if (res.status === 402) return bad(c, "OpenRouter says the account has no credit left. Add credit at openrouter.ai and try again.", "no_credit", 502);
  const text = json?.choices?.[0]?.message?.content;
  if (!res.ok || typeof text !== "string" || !text.trim()) {
    console.error("openrouter", res.status, JSON.stringify(json?.error ?? {}).slice(0, 300));
    return bad(c, "That model could not answer just now. Try again, or pick a different model.", "upstream", 502);
  }

  const tin = Number(json.usage?.prompt_tokens) || tokensIn;
  const tout = Number(json.usage?.completion_tokens) || Math.ceil(text.length / 3.5);
  const cost = Number.isFinite(Number(json.usage?.cost)) && json.usage?.cost !== undefined ? Number(json.usage.cost) : estimate(model, tin, tout);
  const reply = tidy(text);
  await db.batch([
    db.prepare("insert into chat_messages (role, content, model) values ('user', ?, ?)").bind(message, model),
    db.prepare("insert into chat_messages (role, content, model) values ('assistant', ?, ?)").bind(reply, model),
    db.prepare("insert into ai_usage (model, tokens_in, tokens_out, cost_usd, task) values (?, ?, ?, ?, ?)").bind(model, tin, tout, cost, task),
  ]);
  return c.json({ reply, model, label: labelFor(model), task, costUsd: cost, spentUsd: spent + cost, capUsd: cap, switched });
});

/**
 * One shot model call for background jobs (news picks, post drafts).
 * Follows the same monthly cap and writes the same ai_usage row as chat.
 */
export async function aiComplete(env: Env, task: Task, system: string, user: string): Promise<string> {
  if (!env.OPENROUTER_API_KEY) throw new Error("OpenRouter needs its key before this can run.");
  const db = env.DB, cap = config.monthlySpendCapUsd;
  let model: string = config.routing.tiers[task];
  const spent = await spentThisMonth(db);
  const tokensIn = Math.ceil((system.length + user.length) / 3.5);
  const worst = (m: string) => estimate(m, tokensIn, config.maxReplyTokens);
  if (spent >= cap) throw new Error(`The monthly AI limit of US$${cap} is reached.`);
  if (spent + worst(model) > cap) {
    if (spent + worst(config.routing.cheapest) > cap) throw new Error(`The monthly AI limit of US$${cap} is nearly reached.`);
    model = config.routing.cheapest;
  }
  const messages = [{ role: "system", content: system }, { role: "user", content: user }];
  let out = await callOpenRouter(env, model, messages).catch(() => null);
  if ((!out || out.res.status >= 500 || out.res.status === 429) && model !== config.routing.fallback && spent + worst(config.routing.fallback) <= cap) {
    model = config.routing.fallback;
    out = await callOpenRouter(env, model, messages).catch(() => null);
  }
  const text = out?.json?.choices?.[0]?.message?.content;
  if (!out || !out.res.ok || typeof text !== "string" || !text.trim()) throw new Error("The model could not answer just now.");
  const tin = Number(out.json.usage?.prompt_tokens) || tokensIn;
  const tout = Number(out.json.usage?.completion_tokens) || Math.ceil(text.length / 3.5);
  const cost = out.json.usage?.cost !== undefined && Number.isFinite(Number(out.json.usage.cost)) ? Number(out.json.usage.cost) : estimate(model, tin, tout);
  await db.prepare("insert into ai_usage (model, tokens_in, tokens_out, cost_usd, task) values (?, ?, ?, ?, ?)").bind(model, tin, tout, cost, task).run();
  return tidy(text);
}
