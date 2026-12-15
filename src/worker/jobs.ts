import { Hono } from "hono";
import type { Env } from "./index";
import { config } from "../config";
import { runSiteChecks, runPlatformStatus, loadSites, loadPlatforms } from "./watch";
import { runNews } from "./news";
import { sendDigest } from "./needs";

export type JobName = "site" | "platform" | "news" | "digest";
export type JobState = { at: string; ok: boolean; ms: number; result: string };
export type JobView = { name: JobName; label: string; schedule: string; last: JobState | null; overdue: boolean; why: string };

export const JOB_NAMES: JobName[] = ["site", "platform", "news", "digest"];
const BRISBANE_OFFSET_MS = 10 * 3600_000; // Brisbane is UTC+10 all year, no daylight saving.
const jobKey = (n: JobName) => `job:${n}`;

/** Brisbane wall clock for a moment in time. */
function brisbaneParts(ms: number) {
  const d = new Date(ms + BRISBANE_OFFSET_MS);
  return { date: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), weekday: d.getUTCDay() >= 1 && d.getUTCDay() <= 5 };
}
const slotMinutes = (s: { hour: number; minute: number }) => s.hour * 60 + s.minute;

async function readState(env: Env, name: JobName): Promise<JobState | null> {
  return env.KV.get<JobState>(jobKey(name), "json");
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const runners: Record<JobName, (env: Env) => Promise<string>> = {
  async site(env) {
    await runSiteChecks(env);
    const sites = (await loadSites(env.DB)).filter((s) => s.status !== "needs_url");
    const down = sites.filter((s) => s.status === "down");
    return `Checked ${plural(sites.length, "site")}. ${down.length ? `Down: ${down.map((s) => s.name).join(", ")}.` : "All up."}`;
  },
  async platform(env) {
    await runPlatformStatus(env);
    const platforms = await loadPlatforms(env);
    const parts = platforms.map((p) => `${p.name} ${p.issues.filter((i) => i.active).length} active`);
    return `Read ${plural(platforms.length, "platform")}. ${parts.join(", ")}.`;
  },
  async news(env) {
    const r = await runNews(env);
    return `${r.saved} saved from ${plural(r.topics, "topic")}${r.ai ? " with AI picks" : ""}. ${r.note}`.trim();
  },
  async digest(env) {
    const r = await sendDigest(env);
    return `${plural(r.count, "item")} in the digest. ${r.sent ? "Email sent." : "Email waiting on setup, so nothing was sent."}`;
  },
};

/** Runs one job, saves when it ran and what it found. A failure is saved too. */
export async function runJob(env: Env, name: JobName): Promise<JobState> {
  const t0 = Date.now();
  let state: JobState;
  try {
    const result = await runners[name](env);
    state = { at: new Date(t0).toISOString(), ok: true, ms: Date.now() - t0, result };
  } catch (e) {
    console.error("job", name, (e as Error).message);
    state = { at: new Date(t0).toISOString(), ok: false, ms: Date.now() - t0, result: `Failed: ${(e as Error).message.slice(0, 160)}` };
  }
  await env.KV.put(jobKey(name), JSON.stringify(state));
  return state;
}

/** Plain slot test for the weekday jobs: due from the slot time until the catch up window closes, once per day. */
function slotDue(slot: { hour: number; minute: number }, now: number, last: JobState | null) {
  const b = brisbaneParts(now);
  const start = slotMinutes(slot);
  if (!b.weekday || b.minutes < start || b.minutes >= start + config.jobs.catchUpMinutes) return false;
  return !last || brisbaneParts(Date.parse(last.at)).date !== b.date;
}

/** Decides which jobs this tick runs. Site watch runs every time. */
export function dueJobs(now: number, last: Record<JobName, JobState | null>): JobName[] {
  const due: JobName[] = ["site"];
  const p = last.platform;
  if (!p || now - Date.parse(p.at) >= config.jobs.platformEveryMinutes * 60_000 - 60_000) due.push("platform");
  if (slotDue(config.jobs.news, now, last.news)) due.push("news");
  if (slotDue(config.jobs.digest, now, last.digest)) due.push("digest");
  return due;
}

async function loadAll(env: Env) {
  const entries = await Promise.all(JOB_NAMES.map(async (n) => [n, await readState(env, n)] as const));
  return Object.fromEntries(entries) as Record<JobName, JobState | null>;
}

/** The one scheduled entry point. News runs before the digest so the digest sees fresh ideas. */
export async function tick(env: Env, now = Date.now()) {
  const last = await loadAll(env);
  // Run now requests left in KV (used for testing without touching triggers).
  const asked = (await env.KV.get<JobName[]>("jobs:requested", "json")) ?? [];
  if (asked.length) await env.KV.delete("jobs:requested");
  const names = new Set<JobName>([...dueJobs(now, last), ...asked.filter((n) => JOB_NAMES.includes(n))]);
  for (const n of JOB_NAMES) if (names.has(n)) await runJob(env, n);
}

/** A job is overdue when its last run is older than the allowance, or a slot has passed without a run. */
export function overdueReason(name: JobName, last: JobState | null, now: number): string {
  const ageMin = last ? (now - Date.parse(last.at)) / 60_000 : Infinity;
  const ago = last ? `Last run ${Math.round(ageMin)} minutes ago.` : "It has not run yet.";
  if (name === "site" || name === "platform") {
    const every = name === "site" ? config.jobs.siteEveryMinutes : config.jobs.platformEveryMinutes;
    return ageMin > every * config.jobs.missedRunsBeforeOverdue ? ago : "";
  }
  const slot = config.jobs[name];
  const b = brisbaneParts(now);
  const passed = b.weekday && b.minutes >= slotMinutes(slot) + config.jobs.overdueAfterMinutes;
  const ranToday = last && brisbaneParts(Date.parse(last.at)).date === b.date;
  return passed && !ranToday ? `Due at ${slot.label} Brisbane time today. ${ago}` : "";
}

const LABELS: Record<JobName, [string, string]> = {
  site: ["Site watch", "Every 5 minutes"],
  platform: ["Platform status", "Every 15 minutes"],
  news: ["News radar", `Weekdays ${config.jobs.news.label} Brisbane`],
  digest: ["Morning digest", `Weekdays ${config.jobs.digest.label} Brisbane`],
};

export async function loadJobs(env: Env, now = Date.now()): Promise<JobView[]> {
  const last = await loadAll(env);
  return JOB_NAMES.map((name) => {
    const why = overdueReason(name, last[name], now);
    return { name, label: LABELS[name][0], schedule: LABELS[name][1], last: last[name], overdue: !!why, why };
  });
}

export const jobs = new Hono<{ Bindings: Env }>();
jobs.get("/jobs", async (c) => c.json({ jobs: await loadJobs(c.env) }));

// Run now. The whole app sits behind Cloudflare Access. This also needs a custom header, which
// a web page on another site cannot send, so a stray link or form cannot start a job.
jobs.post("/jobs/:name/run", async (c) => {
  if (c.req.header("x-agency-desk") !== "run") return c.json({ error: "This action needs the Agency Desk app." }, 403);
  const name = c.req.param("name") as JobName;
  if (!JOB_NAMES.includes(name)) return c.json({ error: "That job is not on the list." }, 404);
  const state = await runJob(c.env, name);
  return c.json({ name, state, jobs: await loadJobs(c.env) });
});
