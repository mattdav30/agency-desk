import { Hono } from "hono";
import type { Env } from "./index";
import { config } from "../config";
import { aiComplete, RULES } from "./ai";
import { todayIn } from "../shared/schedule";

export const news = new Hono<{ Bindings: Env }>();

const bad = (c: any, message: string, status = 400) => c.json({ error: message }, status);
const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

type Story = { headline: string; source: string; url: string; published: string | null };

/** Google News RSS: titles look like "Headline - Source". */
export function parseNews(xml: string): Story[] {
  const out: Story[] = [];
  const seen = new Set<string>();
  for (const m of xml.matchAll(/<item>[\s\S]*?<\/item>/g)) {
    const blk = m[0];
    const tag = (n: string) => { const x = blk.match(new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`, "i")); return x ? decode(x[1]) : ""; };
    let headline = tag("title"), source = tag("source");
    const cut = headline.lastIndexOf(" - ");
    if (cut > 10) { source = source || headline.slice(cut + 3); headline = headline.slice(0, cut); }
    const key = headline.toLowerCase().slice(0, 60);
    if (!headline || seen.has(key)) continue;
    seen.add(key);
    const d = new Date(tag("pubDate"));
    out.push({ headline, source: source || "News", url: tag("link"), published: Number.isNaN(d.getTime()) ? null : d.toISOString() });
  }
  return out;
}

type Pick = { n: number; tag?: string; stat?: string; idea?: string; format?: string };

function parsePicks(text: string): Pick[] {
  const a = text.indexOf("["), b = text.lastIndexOf("]");
  if (a < 0 || b < a) return [];
  try { const j = JSON.parse(text.slice(a, b + 1)); return Array.isArray(j) ? j : []; } catch { return []; }
}

const FORMATS = ["Single graphic", "Carousel", "Short video"];

export async function runNews(env: Env): Promise<{ topics: number; saved: number; ai: boolean; note: string }> {
  const db = env.DB;
  const runDate = todayIn(config.timezone);
  const topics = (await db.prepare("select id, name, brief from news_topics where active = 1").all<{ id: number; name: string; brief: string | null }>()).results;
  let saved = 0, aiOn = !!env.OPENROUTER_API_KEY, note = "";
  for (const t of topics) {
    let stories: Story[] = [];
    try {
      const res = await fetch(`${config.newsFeed}${encodeURIComponent(`${t.name} when:1d`)}`, { headers: { "User-Agent": "AgencyDeskNews/1.0" }, signal: AbortSignal.timeout(15000) });
      if (res.ok) stories = parseNews(await res.text()).slice(0, 25);
      else note = `The news feed answered with HTTP ${res.status}.`;
    } catch { note = "The news feed did not answer."; }
    if (!stories.length) { note ||= "No stories came back for the last 24 hours."; continue; }

    let picks: Pick[] = [];
    if (aiOn) {
      const list = stories.map((s, i) => `${i + 1}. ${s.headline} (${s.source})`).join("\n");
      try {
        const text = await aiComplete(env, "analysis",
          `${RULES}\nYou choose news stories for social posts on a page about: ${t.name}. ${t.brief ?? ""}`,
          `Pick the ${config.newsMinPicks} to ${config.newsMaxPicks} best stories for social posts from the list below. Favour stories with a real figure, a clear audience reaction or a decision.\n` +
          `Reply with only a JSON array. Each item has: n (the list number), tag (one word such as Prices, Approvals, Jobs, Policy, Companies), stat (a figure taken word for word from the headline, or the text "Figure to check" when the headline has none), idea (one plain sentence describing the post), format (one of: ${FORMATS.join(", ")}).\n\n${list}`);
        picks = parsePicks(text).filter((p) => Number.isInteger(p.n) && p.n >= 1 && p.n <= stories.length).slice(0, config.newsMaxPicks);
      } catch (e) { aiOn = false; note = (e as Error).message; }
    }
    if (!picks.length) picks = stories.slice(0, config.newsMinPicks + 2).map((s, i) => ({ n: i + 1 }));

    await db.prepare("delete from news_items where topic_id = ? and run_date = ? and saved = 0").bind(t.id, runDate).run();
    const have = new Set((await db.prepare("select url from news_items where topic_id = ?").bind(t.id).all<{ url: string }>()).results.map((r) => r.url));
    for (const p of picks) {
      const s = stories[p.n - 1];
      if (have.has(s.url)) continue;
      const format = FORMATS.includes(p.format ?? "") ? p.format! : null;
      await db.prepare("insert into news_items (topic_id, tag, source, published_at, headline, key_stat, post_idea, post_format, url, run_date) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(t.id, (p.tag ?? "News").slice(0, 24), s.source, s.published, s.headline, p.stat ?? "Figure to check", p.idea ?? null, format, s.url, runDate).run();
      saved++;
    }
  }
  await db.prepare("delete from news_items where saved = 0 and run_date < ?").bind(new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10)).run();
  await env.KV.put("news:lastRun", JSON.stringify({ at: new Date().toISOString(), saved, ai: aiOn, note }));
  return { topics: topics.length, saved, ai: aiOn, note };
}

export async function loadNews(env: Env) {
  const db = env.DB;
  const topics = (await db.prepare("select id, name from news_topics where active = 1 order by id").all<{ id: number; name: string }>()).results;
  const items = (await db.prepare(
    `select i.id, i.topic_id, i.tag, i.source, i.published_at, i.headline, i.key_stat, i.post_idea, i.post_format, i.url, i.saved, i.draft, i.run_date
     from news_items i where i.run_date = (select max(run_date) from news_items x where x.topic_id = i.topic_id) or i.saved = 1
     order by i.run_date desc, i.id`).all<any>()).results;
  const last = await env.KV.get("news:lastRun");
  return {
    topics,
    lastRun: last ? JSON.parse(last) : null,
    items: items.map((i) => ({ id: i.id, topicId: i.topic_id, tag: i.tag ?? "News", source: i.source ?? "", publishedAt: i.published_at, headline: i.headline, stat: i.key_stat ?? "Figure to check", idea: i.post_idea, format: i.post_format, url: i.url, saved: !!i.saved, draft: i.draft, runDate: i.run_date })),
  };
}

news.get("/news", async (c) => c.json(await loadNews(c.env)));

news.post("/news/run", async (c) => {
  const r = await runNews(c.env);
  return c.json({ ...r, ...(await loadNews(c.env)) });
});

news.post("/news/topics", async (c) => {
  const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const name = typeof b.name === "string" ? b.name.trim().slice(0, 60) : "";
  if (!name) return bad(c, "Type a topic name.");
  const dup = await c.env.DB.prepare("select id from news_topics where lower(name) = lower(?)").bind(name).first();
  if (dup) return bad(c, "That topic is already on the list.");
  await c.env.DB.prepare("insert into news_topics (name) values (?)").bind(name).run();
  return c.json(await loadNews(c.env));
});

news.delete("/news/topics/:id", async (c) => {
  await c.env.DB.prepare("delete from news_topics where id = ?").bind(Number(c.req.param("id"))).run();
  return c.json(await loadNews(c.env));
});

news.patch("/news/items/:id", async (c) => {
  const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
  await c.env.DB.prepare("update news_items set saved = ? where id = ?").bind(b.saved ? 1 : 0, Number(c.req.param("id"))).run();
  return c.json({ ok: true });
});

news.post("/news/items/:id/draft", async (c) => {
  const id = Number(c.req.param("id"));
  const it = await c.env.DB.prepare("select i.*, t.name topic, t.brief from news_items i join news_topics t on t.id = i.topic_id where i.id = ?").bind(id).first<any>();
  if (!it) return bad(c, "That story is no longer here.", 404);
  if (!c.env.OPENROUTER_API_KEY) return c.json({ error: "Draft post starts once the OpenRouter key is added.", code: "not_configured" }, 503);
  try {
    const text = await aiComplete(c.env, "write",
      `${RULES}\nYou write social posts for a page about: ${it.topic}. ${it.brief ?? ""} Use only figures that appear in the story details given. If no figure is given, write the post without one and add a last line starting with "Check:" naming the figure Matt should find.`,
      `Story: ${it.headline} (${it.source})\nKey stat: ${it.key_stat}\nIdea: ${it.post_idea ?? "none yet"}\nFormat: ${it.post_format ?? "Single graphic"}\n\nWrite two parts with these labels on their own lines:\nHeadline: a bold graphic headline of 9 words or fewer.\nBlurb: a blurb of 39 words or fewer, stat driven.`);
    await c.env.DB.prepare("update news_items set draft = ? where id = ?").bind(text, id).run();
    return c.json({ draft: text });
  } catch (e) {
    return bad(c, (e as Error).message, 502);
  }
});
