import { config } from "../config";
import { describeSchedule, diffDays, nextDue, timeLabel, todayIn, type Frequency } from "../shared/schedule";

export type ClientRow = { id: number; name: string; channels: string; note: string; currency: string; active: number };
export type TaskRow = { id: number; client_id: number | null; title: string; due_date: string | null; done: number };
export type ReportRow = { id: number; client_id: number | null; client_label: string | null; name: string; frequency: Frequency; due_time: string | null; due_day: number | null };

export async function loadReport(db: D1Database, id: number, today: string) {
  const r = await db.prepare("select r.*, c.name as client_name from reports r left join clients c on c.id = r.client_id where r.id = ?").bind(id).first<ReportRow & { client_name: string | null }>();
  if (!r) return null;
  const runs = await db.prepare("select run_date from report_runs where report_id = ? order by run_date desc limit 62").bind(id).all<{ run_date: string }>();
  return shapeReport(r, runs.results.map((x) => x.run_date), today);
}

export function shapeReport(r: ReportRow & { client_name: string | null }, runDates: string[], today: string) {
  const s = { frequency: r.frequency, dueDay: r.due_day };
  const due = nextDue(s, today, runDates);
  return {
    id: r.id,
    name: r.name,
    clientId: r.client_id,
    client: r.client_name ?? r.client_label ?? "",
    clientLabel: r.client_label ?? "",
    frequency: r.frequency,
    dueTime: r.due_time ?? "",
    dueDay: r.due_day,
    schedule: describeSchedule(s, r.due_time),
    at: r.due_time ? timeLabel(r.due_time) : "",
    nextDue: due,
    days: diffDays(due, today),
    doneToday: runDates.includes(today),
  };
}

export function shapeTask(t: TaskRow & { client_name: string | null }) {
  return { id: t.id, title: t.title, clientId: t.client_id, client: t.client_name ?? "", dueDate: t.due_date, done: !!t.done };
}

export const taskSql = "select t.*, c.name as client_name from tasks t left join clients c on c.id = t.client_id";


/** Clients, tasks and reports as the app and Jarvis see them. */
export async function loadState(db: D1Database) {
  const today = todayIn(config.timezone);
  const [clients, tasks, reports, runs] = await Promise.all([
    db.prepare("select * from clients where active = 1 order by id").all<ClientRow>(),
    db.prepare(`${taskSql} order by t.done, t.due_date is null, t.due_date, t.id`).all<TaskRow & { client_name: string | null }>(),
    db.prepare("select r.*, c.name as client_name from reports r left join clients c on c.id = r.client_id order by r.id").all<ReportRow & { client_name: string | null }>(),
    db.prepare("select report_id, run_date from report_runs where run_date >= date(?, '-70 days')").bind(today).all<{ report_id: number; run_date: string }>(),
  ]);
  const byReport = new Map<number, string[]>();
  for (const r of runs.results) byReport.set(r.report_id, [...(byReport.get(r.report_id) ?? []), r.run_date]);
  const reportList = reports.results
    .map((r) => shapeReport(r, byReport.get(r.id) ?? [], today))
    .sort((a, b) => a.nextDue.localeCompare(b.nextDue) || a.at.localeCompare(b.at));
  return {
    today,
    clients: clients.results.map((x) => ({ id: x.id, name: x.name, channels: x.channels, note: x.note, currency: x.currency })),
    tasks: tasks.results.map(shapeTask),
    reports: reportList,
  };
}
