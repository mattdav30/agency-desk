import { Hono } from "hono";
import type { Env } from "./index";
import { config } from "../config";
import { addDays, diffDays, todayIn } from "../shared/schedule";
import { loadSites, loadPlatforms } from "./watch";
import { mailReady, sendMail } from "./mail";
import { loadJobs } from "./jobs";

export const needs = new Hono<{ Bindings: Env }>();

const bad = (c: any, message: string) => c.json({ error: message }, 400);

export type Need = { id: string; kind: "site" | "platform" | "connector" | "news" | "post" | "job"; title: string; detail: string; fix?: string; expires?: string; link: string };

const brisbane = (t: string | null) => (t ? new Date(t).toLocaleString("en-AU", { timeZone: config.timezone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) : "");

export async function loadRhythms(db: D1Database) {
  const today = todayIn(config.timezone);
  const rows = (await db.prepare("select r.*, c.name client from page_rhythms r left join clients c on c.id = r.client_id order by r.name").all<any>()).results;
  return rows.map((r) => {
    const due = r.last_posted ? addDays(r.last_posted, r.every_days) : today;
    return { id: r.id, name: r.name, clientId: r.client_id, client: r.client ?? "", everyDays: r.every_days, lastPosted: r.last_posted, nextDue: due, daysOver: Math.max(0, diffDays(today, due)), due: due <= today };
  });
}

export async function buildNeeds(env: Env): Promise<Need[]> {
  const out: Need[] = [];
  const [sites, platforms, rhythms, jobs] = await Promise.all([loadSites(env.DB), loadPlatforms(env), loadRhythms(env.DB), loadJobs(env)]);

  for (const j of jobs.filter((x) => x.overdue)) {
    out.push({ id: `job-${j.name}`, kind: "job", title: `${j.label} is overdue`, detail: j.why, fix: "Open Watch and press Run now on this job. If it stays overdue, check the cron trigger in the Cloudflare dashboard.", link: "watch" });
  }

  for (const s of sites) {
    if (s.status === "down") out.push({ id: `site-${s.id}`, kind: "site", title: `${s.name} is down`, detail: `Down since ${brisbane(s.since)}. ${s.lastCheck?.note ?? ""}`.trim(), fix: "Open the site, then check hosting and the domain.", link: "watch" });
    else if (s.status === "needs_url") out.push({ id: `site-${s.id}`, kind: "site", title: `${s.name} needs a web address`, detail: "Site watch starts once the address is added.", fix: "Open Watch, press Edit on this site and paste its web address.", link: "watch" });
  }
  for (const p of platforms) for (const i of p.issues.filter((x) => x.active)) {
    out.push({ id: `platform-${i.id}`, kind: "platform", title: `${p.name}: ${i.title}`, detail: `Affects ${i.part === "other" ? "the platform" : i.part}. Started ${brisbane(i.startedAt)}.`, link: "watch" });
  }

  if (!env.OPENROUTER_API_KEY) out.push({ id: "conn-openrouter", kind: "connector", title: "OpenRouter needs its key", detail: "Jarvis, news picks and post drafts wait for it.", fix: "Create a key at openrouter.ai/keys with a US$10 limit, then run: npx wrangler secret put OPENROUTER_API_KEY", link: "overview" });
  if (!mailReady(env)) out.push({ id: "conn-email", kind: "connector", title: "Email alerts need setup", detail: "Down alerts and the morning digest stay in the app until email is set up.", fix: "In Cloudflare open Email Routing on your domain and verify your address. Then run: npx wrangler secret put ALERT_EMAIL (your address) and npx wrangler secret put ALERT_FROM (an address on that domain).", link: "overview" });

  const ideas = (await env.DB.prepare("select headline, tag from news_items where saved = 0 and run_date >= ? and post_idea is not null order by id desc").bind(addDays(todayIn(config.timezone), -1)).all<{ headline: string; tag: string }>()).results;
  if (ideas.length) out.push({ id: "news", kind: "news", title: `${ideas.length} post ${ideas.length === 1 ? "idea" : "ideas"} from the news radar`, detail: ideas[0].headline, link: "overview" });

  for (const r of rhythms.filter((x) => x.due)) {
    out.push({ id: `post-${r.id}`, kind: "post", title: `${r.name} is due a post`, detail: r.lastPosted ? `Last post ${r.lastPosted}. Rhythm is every ${r.everyDays} ${r.everyDays === 1 ? "day" : "days"}.` : "No post marked yet.", link: "watch" });
  }
  return out;
}

export async function sendDigest(env: Env): Promise<{ sent: boolean; count: number }> {
  const items = await buildNeeds(env);
  const groups: [string, Need["kind"]][] = [["Background jobs", "job"], ["Sites", "site"], ["Ad platforms", "platform"], ["Connectors", "connector"], ["News ideas", "news"], ["Posts due", "post"]];
  const lines = [`Good morning, ${config.owner}.`, ""];
  if (!items.length) lines.push("Everything is on track. Nothing needs you today.");
  for (const [label, kind] of groups) {
    const g = items.filter((i) => i.kind === kind);
    if (!g.length) continue;
    lines.push(label.toUpperCase());
    for (const i of g) { lines.push(`- ${i.title}. ${i.detail}`); if (i.fix) lines.push(`  Fix: ${i.fix}`); }
    lines.push("");
  }
  const sent = await sendMail(env, items.length ? `Agency Desk morning digest: ${items.length} ${items.length === 1 ? "thing needs" : "things need"} you` : "Agency Desk morning digest: all clear", lines.join("\n"));
  return { sent, count: items.length };
}

needs.get("/needs", async (c) => c.json({ items: await buildNeeds(c.env), email: mailReady(c.env) }));
needs.post("/digest/send", async (c) => c.json(await sendDigest(c.env)));

// ---------- posting rhythm ----------

needs.get("/rhythms", async (c) => c.json({ rhythms: await loadRhythms(c.env.DB) }));

needs.post("/rhythms", async (c) => {
  const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const name = typeof b.name === "string" ? b.name.trim().slice(0, 80) : "";
  const every = Number(b.everyDays);
  if (!name) return bad(c, "Name the page.");
  if (!Number.isInteger(every) || every < 1 || every > 90) return bad(c, "Pick a rhythm from 1 to 90 days.");
  const clientId = b.clientId === null || b.clientId === "" || b.clientId === undefined ? null : Number(b.clientId);
  await c.env.DB.prepare("insert into page_rhythms (name, client_id, every_days) values (?, ?, ?)").bind(name, clientId, every).run();
  return c.json({ rhythms: await loadRhythms(c.env.DB) });
});

needs.patch("/rhythms/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
  if (b.posted) await c.env.DB.prepare("update page_rhythms set last_posted = ? where id = ?").bind(todayIn(config.timezone), id).run();
  if (b.everyDays !== undefined) {
    const every = Number(b.everyDays);
    if (!Number.isInteger(every) || every < 1 || every > 90) return bad(c, "Pick a rhythm from 1 to 90 days.");
    await c.env.DB.prepare("update page_rhythms set every_days = ? where id = ?").bind(every, id).run();
  }
  return c.json({ rhythms: await loadRhythms(c.env.DB) });
});

needs.delete("/rhythms/:id", async (c) => {
  await c.env.DB.prepare("delete from page_rhythms where id = ?").bind(Number(c.req.param("id"))).run();
  return c.json({ rhythms: await loadRhythms(c.env.DB) });
});
