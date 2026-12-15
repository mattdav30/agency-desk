import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Icon } from "../icons";
import { useApp } from "../ctx";
import { Card, PageHead } from "../ui";
import { ConfirmDelete } from "../forms";
import { api, type JobInfo, type PlatformInfo, type Rhythm, type SiteInfo } from "../api";
import { niceDate } from "../util";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-AU", { timeZone: "Australia/Brisbane", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) : "None");
const statusText = { up: "Up", down: "Down", unknown: "Checking", needs_url: "Needs address" } as const;
const partText: Record<string, string> = { reporting: "Reporting", delivery: "Delivery", creation: "Creation", other: "General" };

function SiteRowEdit({ site, onDone }: { site?: SiteInfo; onDone: () => void }) {
  const { clients, notify, refreshNeeds } = useApp();
  const [name, setName] = useState(site?.name ?? "");
  const [url, setUrl] = useState(site?.url ?? "");
  const [clientId, setClientId] = useState(site?.clientId ? String(site.clientId) : "");
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body = { name, url, clientId: clientId ? Number(clientId) : null };
      await api(site ? `/sites/${site.id}` : "/sites", site ? "PATCH" : "POST", body);
      notify(site ? "Site saved." : "Site added. Checks start within five minutes.");
      refreshNeeds();
      onDone();
    } catch (err) { notify((err as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <form className="panel-form" onSubmit={save}>
      <div className="form-row">
        <label className="field"><span className="label">Name</span><input value={name} onChange={(e) => setName(e.target.value)} required /></label>
        <label className="field"><span className="label">Web address</span><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com" inputMode="url" /></label>
        <label className="field"><span className="label">Client</span>
          <select value={clientId} onChange={(e) => setClientId(e.target.value)}>
            <option value="">No client</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      </div>
      <div className="form-actions">
        <button className="btn small amber" disabled={busy}>{busy ? "Saving" : "Save site"}</button>
        <button type="button" className="btn small" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

function Sites() {
  const { notify, refreshNeeds } = useApp();
  const [sites, setSites] = useState<SiteInfo[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setSites((await api<{ sites: SiteInfo[] }>("/sites")).sites); } catch { notify("Sites are taking a moment to load."); } }, [notify]);
  useEffect(() => { load(); }, [load]);
  const done = () => { setAdding(false); setEditing(null); load(); };
  const checkNow = async () => {
    setBusy(true);
    try { setSites((await api<{ sites: SiteInfo[] }>("/sites/check", "POST")).sites); refreshNeeds(); }
    catch (e) { notify((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Card title="Site watch" label="Every 5 minutes" tilt={false} className="full" action={
      <span className="row-actions">
        <button className="btn small" onClick={checkNow} disabled={busy}><Icon name="pulse" size={14} />{busy ? "Checking" : "Check now"}</button>
        <button className="btn small amber" onClick={() => setAdding(!adding)}><Icon name={adding ? "close" : "plus"} size={14} />{adding ? "Close" : "Add site"}</button>
      </span>
    }>
      {adding && <SiteRowEdit onDone={done} />}
      <p className="note">A site counts as down after two failed checks in a row. Down and back up alerts go by email once email is set up.</p>
      {!sites ? <p className="empty">Loading</p> : (
        <div className="scroll">
          <table>
            <thead><tr><th>Site</th><th>Status</th><th className="num">Uptime, 30 days</th><th>Last outage</th><th>Last check</th><th /></tr></thead>
            <tbody>
              {sites.map((s) => editing === s.id ? (
                <tr key={s.id}><td colSpan={6}><SiteRowEdit site={s} onDone={done} /></td></tr>
              ) : (
                <tr key={s.id}>
                  <td><strong>{s.name}</strong><br /><span className="muted">{s.client ? `${s.client}. ` : ""}{s.url ? s.url.replace(/^https?:\/\//, "") : "No address yet"}</span></td>
                  <td><span className={`status ${s.status === "up" ? "on" : s.status === "down" ? "down" : "setup"}`}><i />{statusText[s.status]}</span></td>
                  <td className="num">{s.uptime === null ? "Waiting" : `${s.uptime}%`}</td>
                  <td className="muted">{s.lastOutage ? `${when(s.lastOutage.startedAt)}${s.lastOutage.endedAt ? ` to ${when(s.lastOutage.endedAt)}` : ", still down"}` : "None recorded"}</td>
                  <td className="muted">{s.lastCheck ? `${when(s.lastCheck.at)}${s.lastCheck.ms ? `, ${s.lastCheck.ms} ms` : ""}` : "Waiting"}</td>
                  <td>
                    <span className="row-actions">
                      <button className="btn small" onClick={() => setEditing(s.id)}><Icon name="pen" size={14} />Edit</button>
                      {s.kind !== "self" && <ConfirmDelete onConfirm={async () => { try { await api(`/sites/${s.id}`, "DELETE"); notify(`${s.name} removed.`); load(); refreshNeeds(); } catch (e) { notify((e as Error).message); } }} />}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Platforms() {
  const { notify } = useApp();
  const [items, setItems] = useState<PlatformInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<{ platforms: PlatformInfo[] }>("/platform").then((d) => setItems(d.platforms)).catch(() => notify("Platform status is taking a moment to load.")); }, [notify]);
  const refresh = async () => {
    setBusy(true);
    try { setItems((await api<{ platforms: PlatformInfo[] }>("/platform/refresh", "POST")).platforms); } catch (e) { notify((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Card title="Ad platform status" label="Every 15 minutes" tilt={false} className="full" action={<button className="btn small" onClick={refresh} disabled={busy}><Icon name="pulse" size={14} />{busy ? "Reading" : "Read now"}</button>}>
      {!items ? <p className="empty">Loading</p> : (
        <ul className="platforms">
          {items.map((p) => {
            const active = p.issues.filter((i) => i.active);
            const state = p.reachable === null ? "Waiting for first read" : p.reachable ? (active.length ? `${active.length} active ${active.length === 1 ? "issue" : "issues"}` : "No active issues") : "No public feed found";
            return (
              <li key={p.key}>
                <div className="platform-head">
                  <strong>{p.name}</strong>
                  <span className={`status ${p.reachable && !active.length ? "on" : active.length ? "down" : "missing"}`}><i />{state}</span>
                </div>
                {p.reachable === false && <p className="muted">{p.note} <a className="cell-link" href={p.page} target="_blank" rel="noreferrer">Open the status page</a></p>}
                {p.checked && <p className="muted small">Read {when(p.checked)}</p>}
                {p.issues.length > 0 && (
                  <ul className="issue-list">
                    {p.issues.map((i) => (
                      <li key={i.id} className={i.active ? "hot" : ""}>
                        <span><strong>{i.title}</strong><span className="muted">{partText[i.part] ?? i.part}. Started {when(i.startedAt)}{i.endedAt ? `. Ended ${when(i.endedAt)}` : ""}</span></span>
                        <span className={`status ${i.active ? "setup" : "on"}`}><i />{i.active ? "Active" : "Ended"}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function Rhythms() {
  const { clients, notify, refreshNeeds } = useApp();
  const [rows, setRows] = useState<Rhythm[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [every, setEvery] = useState("3");
  const [clientId, setClientId] = useState("");
  const load = useCallback(async () => { try { setRows((await api<{ rhythms: Rhythm[] }>("/rhythms")).rhythms); } catch { notify("Posting rhythms are taking a moment to load."); } }, [notify]);
  useEffect(() => { load(); }, [load]);
  const run = async (fn: () => Promise<{ rhythms: Rhythm[] }>) => { try { setRows((await fn()).rhythms); refreshNeeds(); } catch (e) { notify((e as Error).message); } };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    await run(() => api("/rhythms", "POST", { name, everyDays: Number(every), clientId: clientId ? Number(clientId) : null }));
    setName(""); setAdding(false);
  };
  return (
    <Card title="Posting rhythm" label="Per page" tilt={false} className="full" action={<button className="btn small amber" onClick={() => setAdding(!adding)}><Icon name={adding ? "close" : "plus"} size={14} />{adding ? "Close" : "Add page"}</button>}>
      {adding && (
        <form className="panel-form" onSubmit={add}>
          <div className="form-row">
            <label className="field"><span className="label">Page name</span><input value={name} onChange={(e) => setName(e.target.value)} required placeholder="Coal Australia page" /></label>
            <label className="field"><span className="label">Post every</span>
              <select value={every} onChange={(e) => setEvery(e.target.value)}>
                {[1, 2, 3, 5, 7, 14].map((n) => <option key={n} value={n}>{n === 1 ? "Day" : `${n} days`}</option>)}
              </select>
            </label>
            <label className="field"><span className="label">Client</span>
              <select value={clientId} onChange={(e) => setClientId(e.target.value)}>
                <option value="">No client</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          </div>
          <div className="form-actions"><button className="btn small amber">Save page</button></div>
        </form>
      )}
      {!rows ? <p className="empty">Loading</p> : rows.length === 0 ? <p className="empty">Add a page and its rhythm. A post that is due appears in Needs you on the Overview page.</p> : (
        <ul className="list">
          {rows.map((r) => (
            <li key={r.id} className={r.due ? "hot" : ""}>
              <div className="row-btn static">
                <span><strong>{r.name}</strong><span className="muted">{r.client ? `${r.client}. ` : ""}Every {r.everyDays} {r.everyDays === 1 ? "day" : "days"}. {r.lastPosted ? `Last post ${niceDate(r.lastPosted)}` : "No post marked yet"}</span></span>
                <span className="row-actions">
                  <span className={`status ${r.due ? "setup" : "on"}`}><i />{r.due ? "Post due" : `Next ${niceDate(r.nextDue)}`}</span>
                  <button className="btn small" onClick={() => run(() => api(`/rhythms/${r.id}`, "PATCH", { posted: true }))}><Icon name="check" size={14} />Posted today</button>
                  <ConfirmDelete onConfirm={() => run(() => api(`/rhythms/${r.id}`, "DELETE"))} />
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Jobs() {
  const { notify, refreshNeeds } = useApp();
  const [jobs, setJobs] = useState<JobInfo[]>([]);
  const [busy, setBusy] = useState("");
  const load = useCallback(() => api<{ jobs: JobInfo[] }>("/jobs").then((d) => setJobs(d.jobs)).catch(() => undefined), []);
  useEffect(() => { load(); }, [load]);
  const runNow = async (j: JobInfo) => {
    setBusy(j.name);
    try { const d = await api<{ jobs: JobInfo[] }>(`/jobs/${j.name}/run`, "POST"); setJobs(d.jobs); refreshNeeds(); notify(`${j.label} ran.`); }
    catch (e) { notify((e as Error).message); }
    setBusy("");
  };
  return (
    <Card title="Background jobs" label="One trigger, every 5 minutes" tilt={false} className="full">
      <ul className="issue-list">
        {jobs.map((j) => (
          <li key={j.name} className={j.overdue ? "hot" : ""}>
            <span><strong>{j.label}</strong><span className="muted">{j.schedule}. {j.last ? `Last run ${when(j.last.at)}. ${j.last.result}` : "No run saved yet."}{j.overdue ? ` Overdue. ${j.why}` : ""}</span></span>
            <button className="btn small" disabled={busy === j.name} onClick={() => runNow(j)}>{busy === j.name ? "Running" : "Run now"}</button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function WatchPage() {
  return (
    <>
      <PageHead label="Watch" title="Sites and platforms" lede="Your sites, the ad platforms and each page's posting rhythm. Anything that needs you appears on the Overview page and in the morning email." />
      <div className="grid">
        <Jobs />
        <Sites />
        <Platforms />
        <Rhythms />
      </div>
    </>
  );
}
