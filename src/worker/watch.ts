import { Hono } from "hono";
import type { Env } from "./index";
import { config } from "../config";
import { sendMail } from "./mail";

export const watch = new Hono<{ Bindings: Env }>();

const bad = (c: any, message: string) => c.json({ error: message }, 400);
const iso = (t: string | null) => (t ? t.replace(" ", "T") + (t.includes("Z") ? "" : "Z") : null);
const sql = (d = new Date()) => d.toISOString().slice(0, 19).replace("T", " ");
const brisbane = (t: string | null) => {
  if (!t) return "";
  const d = new Date(iso(t)!);
  return d.toLocaleString("en-AU", { timeZone: config.timezone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
};

// ---------- sites ----------

type SiteRow = { id: number; name: string; url: string; client_id: number | null; client: string | null; kind: string; status: string; fails: number; since: string | null };

function checkUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  if (!v) return "";
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    return /^https?:$/.test(u.protocol) && u.hostname.includes(".") ? u.toString() : null;
  } catch { return null; }
}

export async function loadSites(db: D1Database) {
  const rows = (await db.prepare("select s.*, c.name client from sites s left join clients c on c.id = s.client_id order by s.id").all<SiteRow>()).results;
  const since30 = sql(new Date(Date.now() - 30 * 86400_000));
  const out = [];
  for (const s of rows) {
    const [stat, last, outage] = await Promise.all([
      db.prepare("select count(*) n, coalesce(sum(ok), 0) ok from site_checks where site_id = ? and checked_at >= ?").bind(s.id, since30).first<{ n: number; ok: number }>(),
      db.prepare("select ok, http_status, ms, note, checked_at from site_checks where site_id = ? order by id desc limit 1").bind(s.id).first<{ ok: number; http_status: number | null; ms: number | null; note: string | null; checked_at: string }>(),
      db.prepare("select started_at, ended_at from site_outages where site_id = ? order by id desc limit 1").bind(s.id).first<{ started_at: string; ended_at: string | null }>(),
    ]);
    out.push({
      id: s.id, name: s.name, url: s.url, clientId: s.client_id, client: s.client ?? "", kind: s.kind,
      status: s.url ? s.status : "needs_url", since: iso(s.since),
      uptime: stat && stat.n ? Math.round((stat.ok / stat.n) * 10000) / 100 : null,
      checks: stat?.n ?? 0,
      lastCheck: last ? { ok: !!last.ok, httpStatus: last.http_status, ms: last.ms, note: last.note, at: iso(last.checked_at) } : null,
      lastOutage: outage ? { startedAt: iso(outage.started_at), endedAt: iso(outage.ended_at) } : null,
    });
  }
  return out;
}

async function probe(site: SiteRow, env: Env): Promise<{ ok: boolean; status: number | null; ms: number; note: string }> {
  const t0 = Date.now();
  if (site.kind === "self") {
    try { await env.DB.prepare("select 1").first(); return { ok: true, status: 200, ms: Date.now() - t0, note: "Worker and database answering" }; }
    catch (e) { return { ok: false, status: null, ms: Date.now() - t0, note: (e as Error).message.slice(0, 120) }; }
  }
  try {
    const res = await fetch(site.url, { redirect: "follow", headers: { "User-Agent": "AgencyDeskWatch/1.0" }, signal: AbortSignal.timeout(config.siteTimeoutMs) });
    await res.body?.cancel();
    return { ok: res.status < 500 && res.status !== 404 && res.status !== 410, status: res.status, ms: Date.now() - t0, note: res.ok ? "OK" : `HTTP ${res.status}` };
  } catch (e) {
    const err = e as Error;
    return { ok: false, status: null, ms: Date.now() - t0, note: err.name === "TimeoutError" ? "No answer in 10 seconds" : "Could not connect" };
  }
}

export async function checkSite(env: Env, site: SiteRow) {
  const db = env.DB;
  const r = await probe(site, env);
  await db.prepare("insert into site_checks (site_id, ok, http_status, ms, note) values (?, ?, ?, ?, ?)").bind(site.id, r.ok ? 1 : 0, r.status, r.ms, r.note).run();
  const now = sql();
  if (r.ok) {
    if (site.status === "down") {
      const o = await db.prepare("select id, started_at from site_outages where site_id = ? and ended_at is null order by id desc limit 1").bind(site.id).first<{ id: number; started_at: string }>();
      await db.batch([
        db.prepare("update sites set status = 'up', fails = 0, since = ? where id = ?").bind(now, site.id),
        db.prepare("update site_outages set ended_at = ? where site_id = ? and ended_at is null").bind(now, site.id),
      ]);
      await sendMail(env, `${site.name} is back up`, `${site.name} answers again as of ${brisbane(now)} Brisbane time.\n${o ? `It went down at ${brisbane(o.started_at)}.\n` : ""}${site.url}\n`);
    } else if (site.status !== "up" || site.fails) {
      await db.prepare("update sites set status = 'up', fails = 0, since = coalesce(since, ?) where id = ?").bind(now, site.id).run();
    }
    return;
  }
  const fails = site.fails + 1;
  if (fails >= config.siteFailsToDown && site.status !== "down") {
    await db.batch([
      db.prepare("update sites set status = 'down', fails = ?, since = ? where id = ?").bind(fails, now, site.id),
      db.prepare("insert into site_outages (site_id, started_at) values (?, ?)").bind(site.id, now),
    ]);
    await sendMail(env, `${site.name} is down`, `${site.name} failed ${fails} checks in a row as of ${brisbane(now)} Brisbane time.\nLast result: ${r.note}.\n${site.url}\nYou get another email when it answers again.\n`);
  } else {
    await db.prepare("update sites set fails = ? where id = ?").bind(fails, site.id).run();
  }
}

export async function runSiteChecks(env: Env) {
  const sites = (await env.DB.prepare("select s.*, null client from sites s where url != ''").all<SiteRow>()).results;
  await Promise.all(sites.map((s) => checkSite(env, s).catch((e) => console.error("site", s.name, (e as Error).message))));
  await env.DB.prepare("delete from site_checks where checked_at < ?").bind(sql(new Date(Date.now() - 35 * 86400_000))).run();
}

watch.get("/sites", async (c) => c.json({ sites: await loadSites(c.env.DB) }));

watch.post("/sites", async (c) => {
  const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const name = typeof b.name === "string" ? b.name.trim().slice(0, 80) : "";
  const url = checkUrl(b.url);
  if (!name) return bad(c, "Give the site a name.");
  if (url === null) return bad(c, "That web address needs a look. Try a full address like https://example.com.");
  const clientId = Number.isInteger(Number(b.clientId)) && b.clientId !== null && b.clientId !== "" ? Number(b.clientId) : null;
  const r = await c.env.DB.prepare("insert into sites (name, url, client_id) values (?, ?, ?)").bind(name, url, clientId).run();
  return c.json({ id: r.meta.last_row_id });
});

watch.patch("/sites/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const cur = await c.env.DB.prepare("select * from sites where id = ?").bind(id).first<SiteRow>();
  if (!cur) return c.json({ error: "That site is no longer here." }, 404);
  const name = typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 80) : cur.name;
  const url = b.url === undefined ? cur.url : checkUrl(b.url);
  if (url === null) return bad(c, "That web address needs a look. Try a full address like https://example.com.");
  const clientId = b.clientId === undefined ? cur.client_id : b.clientId === null || b.clientId === "" ? null : Number(b.clientId);
  const changed = url !== cur.url;
  await c.env.DB.prepare("update sites set name = ?, url = ?, client_id = ?, status = ?, fails = ?, since = ? where id = ?")
    .bind(name, url, clientId, changed ? "unknown" : cur.status, changed ? 0 : cur.fails, changed ? null : cur.since, id).run();
  if (changed && url && cur.kind !== "self") await checkSite(c.env, { ...cur, url, status: "unknown", fails: 0 }).catch(() => undefined);
  return c.json({ ok: true });
});

watch.delete("/sites/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const s = await c.env.DB.prepare("select kind from sites where id = ?").bind(id).first<{ kind: string }>();
  if (s?.kind === "self") return bad(c, "Agency Desk stays on the list so you always see its own health.");
  await c.env.DB.prepare("delete from sites where id = ?").bind(id).run();
  return c.json({ ok: true });
});

watch.post("/sites/check", async (c) => {
  await runSiteChecks(c.env);
  return c.json({ sites: await loadSites(c.env.DB) });
});

// ---------- platform status ----------

type Item = { id: string; title: string; text: string; startedAt: string | null; ended: boolean; endedAt: string | null; url: string | null };

const decode = (s: string) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const ENDED = /\b(resolved|completed|restored|fixed|closed|ended|no longer|has been mitigated)\b/i;
const toIso = (v: unknown): string | null => {
  if (!v) return null;
  const d = new Date(typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export function partOf(text: string): "reporting" | "delivery" | "creation" | "other" {
  const s = text.toLowerCase();
  if (/report|insight|metric|analytics|conversion/.test(s)) return "reporting";
  if (/deliver|serving|auction|impression|spend|bidding/.test(s)) return "delivery";
  if (/creat|publish|upload|edit|campaign manager|ads manager/.test(s)) return "creation";
  return "other";
}

export function parseFeed(body: string): Item[] {
  const t = body.trim();
  if (t.startsWith("{") || t.startsWith("[")) {
    let j: any; try { j = JSON.parse(t); } catch { return []; }
    const arr: any[] = Array.isArray(j) ? j : j.incidents ?? j.data ?? j.items ?? j.events ?? j.statuses ?? j.entries ?? [];
    if (!Array.isArray(arr)) return [];
    return arr.slice(0, 80).map((o, i) => {
      const title = decode(String(o.title ?? o.external_desc ?? o.summary ?? o.name ?? o.description ?? o.status_impact ?? "Issue"));
      const status = String(o.status ?? o.most_recent_update?.status ?? o.state ?? "");
      const endedAt = toIso(o.end ?? o.ended_at ?? o.resolved_at ?? o.resolved ?? o.endTime);
      return {
        id: String(o.id ?? o.number ?? o.incident_id ?? o.uri ?? `${title}-${i}`).slice(0, 200),
        title, text: `${title} ${o.service_name ?? ""} ${o.affected_products?.map?.((p: any) => p.title ?? p).join(" ") ?? ""} ${o.product ?? ""} ${o.component ?? ""}`,
        startedAt: toIso(o.begin ?? o.start ?? o.started_at ?? o.created_at ?? o.published ?? o.startTime ?? o.timestamp),
        ended: !!endedAt || ENDED.test(status),
        endedAt: endedAt,
        url: typeof o.uri === "string" ? o.uri : typeof o.url === "string" ? o.url : null,
      };
    });
  }
  const items: Item[] = [];
  const re = /<(item|entry)[\s>][\s\S]*?<\/\1>/g;
  const tag = (blk: string, n: string) => { const m = blk.match(new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`, "i")); return m ? decode(m[1]) : ""; };
  for (const m of t.matchAll(re)) {
    const blk = m[0];
    const title = tag(blk, "title");
    const desc = tag(blk, "description") || tag(blk, "summary") || tag(blk, "content");
    const link = blk.match(/<link[^>]*href="([^"]+)"/i)?.[1] ?? (tag(blk, "link") || null);
    const when = tag(blk, "pubDate") || tag(blk, "published") || tag(blk, "updated");
    items.push({ id: (tag(blk, "guid") || tag(blk, "id") || link || title).slice(0, 200), title, text: `${title} ${desc}`, startedAt: toIso(when), ended: ENDED.test(`${title} ${desc.slice(0, 400)}`), endedAt: ENDED.test(`${title} ${desc.slice(0, 400)}`) ? toIso(tag(blk, "updated") || when) : null, url: link });
    if (items.length >= 80) break;
  }
  return items;
}

type Probe = { ok: boolean; at: string; feedUrl: string | null; pageStatus: number | null; note: string; items: number };

async function get(url: string) {
  const res = await fetch(url, { headers: { "User-Agent": "AgencyDeskWatch/1.0", Accept: "application/json, application/atom+xml, application/rss+xml, text/xml, text/html" }, signal: AbortSignal.timeout(12000), redirect: "follow" });
  return { res, body: await res.text() };
}

export async function runPlatformStatus(env: Env) {
  const db = env.DB;
  for (const p of config.platforms) {
    const probeRes: Probe = { ok: false, at: new Date().toISOString(), feedUrl: null, pageStatus: null, note: "", items: 0 };
    try {
      let items: Item[] | null = null;
      const candidates = [...p.feeds];
      // Pages often advertise their own feed.
      try {
        const page = await get(p.page);
        probeRes.pageStatus = page.res.status;
        if (page.res.ok) {
          for (const m of page.body.matchAll(/<link[^>]+rel=["']alternate["'][^>]*>/gi)) {
            const type = m[0].match(/type=["']([^"']+)/i)?.[1] ?? "", href = m[0].match(/href=["']([^"']+)/i)?.[1];
            if (href && /rss|atom|xml|json/i.test(type)) candidates.unshift(new URL(href, p.page).toString());
          }
        }
      } catch { probeRes.note = "Page did not answer. "; }
      for (const url of [...new Set(candidates)]) {
        try {
          const { res, body } = await get(url);
          if (!res.ok) continue;
          const parsed = parseFeed(body);
          if (parsed.length || /<(rss|feed)[\s>]/i.test(body) || /^\s*[\[{]/.test(body)) { items = parsed; probeRes.feedUrl = url; break; }
        } catch { /* try the next one */ }
      }
      if (items === null) {
        probeRes.note += probeRes.pageStatus && probeRes.pageStatus < 400 ? "A page exists but no machine readable feed was found." : "No public status page or feed answered.";
      } else {
        const keep = items.filter((i) => !p.only.length || p.only.some((w) => i.text.toLowerCase().includes(w)));
        const recent = keep.filter((i) => !i.ended || !i.startedAt || Date.now() - new Date(i.startedAt).getTime() < 14 * 86400_000);
        probeRes.ok = true; probeRes.items = recent.length;
        const seen = new Set<string>();
        for (const i of recent) {
          seen.add(i.id);
          const part = partOf(i.text);
          const ex = await db.prepare("select id from platform_issues where platform = ? and ext_id = ?").bind(p.key, i.id).first();
          if (ex) await db.prepare("update platform_issues set title = ?, part = ?, ended_at = coalesce(ended_at, ?) where id = ?").bind(i.title.slice(0, 200), part, i.ended ? sql(new Date(i.endedAt ?? Date.now())) : null, (ex as any).id).run();
          else await db.prepare("insert into platform_issues (platform, ext_id, title, part, started_at, ended_at, url, emailed_start, emailed_end) values (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(p.key, i.id, i.title.slice(0, 200), part, sql(new Date(i.startedAt ?? Date.now())), i.ended ? sql(new Date(i.endedAt ?? Date.now())) : null, i.url, i.ended ? 1 : 0, i.ended ? 1 : 0).run();
        }
        // An open issue missing from a healthy feed has ended.
        const open = (await db.prepare("select id, ext_id from platform_issues where platform = ? and ended_at is null").bind(p.key).all<{ id: number; ext_id: string }>()).results;
        for (const o of open) if (!seen.has(o.ext_id)) await db.prepare("update platform_issues set ended_at = ? where id = ?").bind(sql(), o.id).run();
      }
    } catch (e) { probeRes.note += (e as Error).message.slice(0, 120); }
    await env.KV.put(`platform:${p.key}`, JSON.stringify(probeRes));
  }
  await mailPlatformIssues(env);
}

async function mailPlatformIssues(env: Env) {
  const db = env.DB;
  const names = Object.fromEntries(config.platforms.map((p) => [p.key, p.name]));
  const starts = (await db.prepare("select * from platform_issues where part in ('reporting','delivery') and ended_at is null and emailed_start = 0").all<any>()).results;
  for (const i of starts) {
    if (await sendMail(env, `${names[i.platform]} issue: ${i.title}`, `${names[i.platform]} reports an issue with ${i.part}.\n${i.title}\nStarted ${brisbane(i.started_at)} Brisbane time.\n${i.url ?? ""}\nYou get another email when it ends.\n`))
      await db.prepare("update platform_issues set emailed_start = 1 where id = ?").bind(i.id).run();
  }
  const ends = (await db.prepare("select * from platform_issues where part in ('reporting','delivery') and ended_at is not null and emailed_start = 1 and emailed_end = 0").all<any>()).results;
  for (const i of ends) {
    if (await sendMail(env, `${names[i.platform]} issue ended: ${i.title}`, `${names[i.platform]} says this ${i.part} issue ended at ${brisbane(i.ended_at)} Brisbane time.\n${i.title}\n`))
      await db.prepare("update platform_issues set emailed_end = 1 where id = ?").bind(i.id).run();
  }
}

export async function loadPlatforms(env: Env) {
  const issues = (await env.DB.prepare("select * from platform_issues where ended_at is null or ended_at >= ? order by started_at desc").bind(sql(new Date(Date.now() - 7 * 86400_000))).all<any>()).results;
  const out = [];
  for (const p of config.platforms) {
    const raw = await env.KV.get(`platform:${p.key}`);
    const pr: Probe | null = raw ? JSON.parse(raw) : null;
    out.push({
      key: p.key, name: p.name, page: p.page, checked: pr?.at ?? null, reachable: pr?.ok ?? null, note: pr?.note ?? "",
      issues: issues.filter((i) => i.platform === p.key).map((i) => ({ id: i.id, title: i.title, part: i.part, startedAt: iso(i.started_at), endedAt: iso(i.ended_at), url: i.url, active: !i.ended_at })),
    });
  }
  return out;
}

watch.get("/platform", async (c) => c.json({ platforms: await loadPlatforms(c.env) }));
watch.post("/platform/refresh", async (c) => {
  await runPlatformStatus(c.env);
  return c.json({ platforms: await loadPlatforms(c.env) });
});
