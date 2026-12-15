export type Client = { id: number; name: string; channels: string; note: string; currency: string };
export type Task = { id: number; title: string; clientId: number | null; client: string; dueDate: string | null; done: boolean };
export type Frequency = "daily" | "weekly" | "monthly";
export type Report = {
  id: number; name: string; clientId: number | null; client: string; clientLabel: string;
  frequency: Frequency; dueTime: string; dueDay: number | null; schedule: string; at: string;
  nextDue: string; days: number; doneToday: boolean;
};
export type State = { today: string; clients: Client[]; tasks: Task[]; reports: Report[] };

export async function api<T>(path: string, method = "GET", data?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...(data === undefined ? {} : { "Content-Type": "application/json" }), ...(method === "POST" && path.endsWith("/run") ? { "x-agency-desk": "run" } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const j = json as { error?: string; code?: string };
    throw Object.assign(new Error(j.error ?? "Something went wrong. Try again."), { code: j.code });
  }
  return json as T;
}

export type AdClient = { id: number; name: string; currency: string; spent: number; impressions: number; clicks: number; channels: string[]; budget: number | null; lastBudget: number | null };
export type ImportRow = {
  id: number; source: string; filename: string; client_id: number | null; client_name: string | null; currency: string | null;
  period_start: string | null; period_end: string | null; row_count: number; total_spend: number; skipped: number; created_at: string; live: number;
};
export type Ads = {
  month: string; today: string; expected: number; months: string[];
  clients: AdClient[]; trend: { month: string; currency: string; total: number }[]; imports: ImportRow[];
};

export async function upload<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(`/api${path}`, { method: "POST", body: form });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const j = json as { error?: string; code?: string };
    throw Object.assign(new Error(j.error ?? "Something went wrong. Try again."), { code: j.code });
  }
  return json as T;
}

export type AiStatus = {
  configured: boolean; capUsd: number; spentUsd: number; month: string; claudeWeeklyUsage: number | null;
  byModel: { model: string; label: string; calls: number; cost: number }[];
};
export type ChatMsg = { id: number; role: "user" | "assistant"; content: string; model: string | null; label: string | null };
export type ChatReply = { reply: string; model: string; label: string; task: string; costUsd: number; spentUsd: number; capUsd: number; switched: boolean };

export type SiteInfo = {
  id: number; name: string; url: string; clientId: number | null; client: string; kind: string;
  status: "up" | "down" | "unknown" | "needs_url"; since: string | null; uptime: number | null; checks: number;
  lastCheck: { ok: boolean; httpStatus: number | null; ms: number | null; note: string | null; at: string | null } | null;
  lastOutage: { startedAt: string | null; endedAt: string | null } | null;
};
export type PlatformInfo = {
  key: string; name: string; page: string; checked: string | null; reachable: boolean | null; note: string;
  issues: { id: number; title: string; part: string; startedAt: string | null; endedAt: string | null; url: string | null; active: boolean }[];
};
export type Need = { id: string; kind: "site" | "platform" | "connector" | "news" | "post" | "job"; title: string; detail: string; fix?: string; expires?: string; link: string };
export type Rhythm = { id: number; name: string; clientId: number | null; client: string; everyDays: number; lastPosted: string | null; nextDue: string; daysOver: number; due: boolean };
export type NewsItem = { id: number; topicId: number; tag: string; source: string; publishedAt: string | null; headline: string; stat: string; idea: string | null; format: string | null; url: string | null; saved: boolean; draft: string | null; runDate: string };
export type NewsData = { topics: { id: number; name: string }[]; items: NewsItem[]; lastRun: { at: string; saved: number; ai: boolean; note: string } | null };

export type JobInfo = { name: string; label: string; schedule: string; last: { at: string; ok: boolean; ms: number; result: string } | null; overdue: boolean; why: string };
