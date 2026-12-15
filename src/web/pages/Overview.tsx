import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { config } from "../../config";
import { Icon } from "../icons";
import { useApp } from "../ctx";
import { Bar, Card, CountUp, Reveal } from "../ui";
import { HeroField } from "../HeroField";
import { MemoryMap } from "../MemoryMap";
import { emails } from "../seed";
import { api, type NewsData, type NewsItem } from "../api";
import { PaceCell } from "./AdSpend";
import { TaskForm } from "../forms";
import { TaskList } from "../tasklist";
import { dueLabel, greeting, money, monthName, symbol } from "../util";
import { href, type RouteName } from "../hooks";

const stateLabel = { on: "On", setup: "Needs setup", missing: "Missing" } as const;
type Conn = { name: string; state: keyof typeof stateLabel; note: string; hint: string };

export function Overview() {
  const now = useMemo(() => new Date(), []);
  const { tasks, clients, reports, today, ready, notify, openChat, ads, ai, ollama, setClaudeWeekly, needs, needsEmail, refreshNeeds } = useApp();
  const [editingUsage, setEditingUsage] = useState(false);
  const [usageDraft, setUsageDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [newsData, setNewsData] = useState<NewsData | null>(null);
  const [topicId, setTopicId] = useState<number | null>(null);
  const [addingTopic, setAddingTopic] = useState(false);
  const [topicDraft, setTopicDraft] = useState("");
  const [running, setRunning] = useState(false);
  const [drafting, setDrafting] = useState<number | null>(null);
  const loadNews = useCallback(async () => { try { setNewsData(await api<NewsData>("/news")); } catch { /* card shows its loading note */ } }, []);
  useEffect(() => { loadNews(); }, [loadNews]);
  const topics = newsData?.topics ?? [];
  const topic = topics.find((t) => t.id === topicId) ?? topics[0];

  const open = tasks.filter((t) => !t.done).length;
  const dueToday = reports.filter((r) => r.days === 0 && !r.doneToday).length;
  const todays = tasks.filter((t) => (t.done ? t.dueDate === today : !t.dueDate || t.dueDate <= today));
  const upNext = tasks.filter((t) => !t.done && t.dueDate && t.dueDate > today).slice(0, 4);
  const waiting = emails.filter((e) => e.unread).length;
  const cap = ai?.capUsd ?? config.monthlySpendCapUsd;
  const spent = ai?.spentUsd ?? 0;
  const connectors: Conn[] = [
    ai?.configured
      ? { name: "OpenRouter", state: "on", note: "Claude, GPT 6 and Auto", hint: "OpenRouter is connected. Every call is logged against your monthly limit." }
      : { name: "OpenRouter", state: "setup", note: "Add the API key", hint: "Create a key at openrouter.ai/keys with a US$10 limit, then run: npx wrangler secret put OPENROUTER_API_KEY" },
    ollama.online
      ? { name: "Ollama", state: "on", note: ollama.models[0] ?? "Running on this PC", hint: "Ollama is running on this PC. Pick it from the model list." }
      : { name: "Ollama", state: "setup", note: "Open it on your own PC", hint: `Start Ollama on this PC, then reload. Allow this site with: OLLAMA_ORIGINS=${window.location.origin}` },
    { name: "Gmail", state: "missing", note: "Planned for Phase 6", hint: "Gmail connects in Phase 6." },
    { name: "Outlook", state: "missing", note: "Planned for Phase 6", hint: "Outlook connects in Phase 6." },
    { name: "Cloudflare", state: "on", note: "Worker, D1, KV and R2 live", hint: "Cloudflare is connected. The Worker, D1, KV and R2 are live." },
  ];
  const saveUsage = async (e: FormEvent) => {
    e.preventDefault();
    const v = usageDraft.trim();
    if (await setClaudeWeekly(v === "" ? null : Number(v))) { setEditingUsage(false); notify(v === "" ? "Usage number cleared." : "Usage saved."); }
  };

  const submitTopic = async (e: FormEvent) => {
    e.preventDefault();
    const t = topicDraft.trim();
    if (t) {
      try { const d = await api<NewsData>("/news/topics", "POST", { name: t }); setNewsData(d); setTopicId(d.topics.find((x) => x.name === t)?.id ?? null); notify(`${t} added. It joins the next daily search, or press Run now.`); }
      catch (err) { notify((err as Error).message); }
    }
    setTopicDraft(""); setAddingTopic(false);
  };
  const runNow = async () => {
    setRunning(true);
    try {
      const d = await api<NewsData & { saved: number; ai: boolean; note: string }>("/news/run", "POST");
      setNewsData(d); refreshNeeds();
      notify(d.saved ? `${d.saved} new ${d.saved === 1 ? "story" : "stories"} saved.${d.ai ? "" : " Post ideas start once the OpenRouter key is added."}` : d.note || "No new stories right now.");
    } catch (err) { notify((err as Error).message); } finally { setRunning(false); }
  };
  const toggleSave = async (n: NewsItem) => {
    setNewsData((d) => d && { ...d, items: d.items.map((x) => (x.id === n.id ? { ...x, saved: !n.saved } : x)) });
    try { await api(`/news/items/${n.id}`, "PATCH", { saved: !n.saved }); notify(n.saved ? "Removed from saved." : "Saved."); }
    catch { loadNews(); notify("That save needs another try."); }
  };
  const draftPost = async (n: NewsItem) => {
    setDrafting(n.id);
    try { const r = await api<{ draft: string }>(`/news/items/${n.id}/draft`, "POST"); setNewsData((d) => d && { ...d, items: d.items.map((x) => (x.id === n.id ? { ...x, draft: r.draft } : x)) }); }
    catch (err) { notify((err as Error).message); } finally { setDrafting(null); }
  };
  const stories = newsData ? newsData.items.filter((i) => i.topicId === topic?.id) : [];

  return (
    <>
      <section className="hello">
        <HeroField />
        <Reveal><p className="label">{now.toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p></Reveal>
        <Reveal delay={0.1}><h1>{greeting(now)}, {config.owner}.</h1></Reveal>
        <Reveal delay={0.2}>
          <p className="lede">
            <CountUp to={open} /> open tasks, <CountUp to={dueToday} /> {dueToday === 1 ? "report" : "reports"} due today and <CountUp to={waiting} /> waiting emails.
          </p>
        </Reveal>
        <Reveal delay={0.3}><p className="sample">Clients, tasks, reports, ad spend, news and site watch come from your saved data. Email shows sample data until Phase 6.</p></Reveal>
      </section>

      {needs.length > 0 && (
        <Reveal className="needs-wrap">
          <section className="needs" aria-label="Needs you">
            <header><h2><Icon name="alert" size={18} />Needs you</h2><span className="label">{needs.length} {needs.length === 1 ? "item" : "items"}</span></header>
            <ul>
              {needs.map((n) => (
                <li key={n.id} className={n.kind}>
                  <a href={href((n.link === "watch" ? "watch" : "overview") as RouteName)}>
                    <strong>{n.title}</strong>
                    <span className="muted">{n.detail}</span>
                  </a>
                  {n.fix && <p className="fix"><span className="label">Fix</span>{n.fix}</p>}
                </li>
              ))}
            </ul>
            {!needsEmail && <p className="note">Email alerts and the morning digest stay in the app until email is set up. The step is listed above.</p>}
          </section>
        </Reveal>
      )}

      <div className="grid">
        <Card title="AI models" label="This month" delay={0}>
          <div className="stat-row">
            <div>
              <span className="label">Claude weekly usage</span>
              {editingUsage ? (
                <form className="inline-edit" onSubmit={saveUsage}>
                  <input inputMode="decimal" autoFocus value={usageDraft} onChange={(e) => setUsageDraft(e.target.value)} placeholder="0 to 100" aria-label="Claude weekly usage percent" />
                  <button className="pill amber small">Save</button>
                  <button type="button" className="pill ghost small" onClick={() => setEditingUsage(false)}>Cancel</button>
                </form>
              ) : ai?.claudeWeeklyUsage != null ? (
                <button className="big-btn" onClick={() => { setUsageDraft(String(ai.claudeWeeklyUsage)); setEditingUsage(true); }} aria-label="Edit Claude weekly usage">
                  <span className="big"><CountUp to={ai.claudeWeeklyUsage} suffix="%" /></span>
                </button>
              ) : (
                <button className="pill ghost small add-number" onClick={() => { setUsageDraft(""); setEditingUsage(true); }}>Add your number</button>
              )}
            </div>
            <div>
              <span className="label">API spend</span>
              <div className="big"><CountUp to={spent} prefix="US$" decimals={2} /> <small>of US${cap}</small></div>
            </div>
          </div>
          <Bar value={Math.min(1, spent / cap)} />
          <ul className="chips">
            {config.models.filter((m) => m.id !== "ollama" || ollama.online).map((m) => <li key={m.id}>{m.label}</li>)}
          </ul>
          {ai && ai.byModel.length > 0 && (
            <ul className="mini-list">
              {ai.byModel.slice(0, 4).map((m) => <li key={m.model}><span>{m.label}</span><span className="mono">{m.calls} {m.calls === 1 ? "call" : "calls"}, US${m.cost.toFixed(2)}</span></li>)}
            </ul>
          )}
          {ai && !ai.configured && <p className="sample">Add the OpenRouter key to switch on live answers.</p>}
        </Card>

        <Card title="Connectors" delay={0.08}>
          <ul className="list">
            {connectors.map((c) => (
              <li key={c.name}>
                <button className="row-btn" onClick={() => notify(c.hint)}>
                  <span><strong>{c.name}</strong><span className="muted">{c.note}</span></span>
                  <span className={`status ${c.state}`}><i />{stateLabel[c.state]}</span>
                </button>
              </li>
            ))}
          </ul>
        </Card>

        <Card title="Reports due" label="This week" className="tab-full" delay={0.16} action={<a className="more" href={href("reports")}>All reports</a>}>
          {reports.length ? (
            <ul className="list">
              {reports.slice(0, 5).map((r) => {
                const hot = r.days === 0 && !r.doneToday;
                return (
                  <li key={r.id} className={hot ? "hot" : ""}>
                    <a className="row-btn" href={href("reports")}>
                      <span><strong>{r.name}</strong><span className="muted">{r.client || "No client"}</span></span>
                      <span className="when"><Icon name="clock" size={14} />{r.doneToday && r.days > 0 ? "Done, next " : ""}{dueLabel(now, r.days, r.at)}</span>
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : <p className="empty">{ready ? "No reports yet. Add one on the Reports page." : "Loading"}</p>}
        </Card>

        <Card title="Memory map" label={`${clients.length} clients`} className="full" delay={0.05} tilt={false}>
          <MemoryMap />
        </Card>

        <Card title="Today" label={`${open} open`} className="stretch tab-full" delay={0.1}>
          <div className="grow">
            <TaskList tasks={todays} empty={ready ? "Nothing on for today. Add a task to start." : "Loading"} />
            {upNext.length > 0 && (
              <>
                <p className="label subhead">Up next</p>
                <TaskList tasks={upNext} empty="" />
              </>
            )}
          </div>
          {adding ? (
            <TaskForm onDone={() => setAdding(false)} />
          ) : (
            <div><button className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={16} />Add task</button></div>
          )}
        </Card>

        <Card title="News radar" label="Weekdays 6:50 am" className="wide" delay={0.05}>
          <div className="topics">
            {topics.map((t) => <button key={t.id} className={`pill ${topic?.id === t.id ? "active" : ""}`} onClick={() => setTopicId(t.id)}>{t.name}</button>)}
            {addingTopic ? (
              <form className="inline-form" onSubmit={submitTopic}>
                <input autoFocus value={topicDraft} onChange={(e) => setTopicDraft(e.target.value)} placeholder="Topic name" aria-label="Topic name" />
                <button className="btn small amber">Add</button>
              </form>
            ) : (
              <button className="pill ghost" onClick={() => setAddingTopic(true)}><Icon name="plus" size={14} />Add topic</button>
            )}
            <button className="pill ghost" onClick={runNow} disabled={running}>{running ? "Searching" : "Run now"}</button>
          </div>
          {newsData?.lastRun && <p className="note">Last search {new Date(newsData.lastRun.at).toLocaleString("en-AU", { timeZone: "Australia/Brisbane", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true })}. Stories come from Google News.{!newsData.lastRun.ai && " Post ideas start once the OpenRouter key is added."}</p>}
          {stories.length ? (
            <div className="stories">
              {stories.map((n, i) => (
                <Reveal key={n.id} as="article" className="story" delay={i * 0.1}>
                  <div className="meta"><span className="tag">{n.tag}</span><span className="label">{n.source}{n.publishedAt ? ` · ${new Date(n.publishedAt).toLocaleTimeString("en-AU", { timeZone: "Australia/Brisbane", hour: "numeric", minute: "2-digit", hour12: true })}` : ""}</span></div>
                  <h3>{n.headline}</h3>
                  <p className="flag">{n.stat}</p>
                  {n.idea ? <p className="idea"><span className="label">{n.format ?? "Post"}</span>{n.idea}</p> : <p className="idea"><span className="label">Post idea</span>Arrives once the OpenRouter key is added.</p>}
                  {n.draft && <p className="draft">{n.draft}</p>}
                  <div className="actions">
                    <button className="btn small amber" onClick={() => draftPost(n)} disabled={drafting === n.id}><Icon name="pen" size={14} />{drafting === n.id ? "Writing" : n.draft ? "Redraft" : "Draft post"}</button>
                    <button className={`btn small ${n.saved ? "on" : ""}`} aria-pressed={n.saved} onClick={() => toggleSave(n)}><Icon name="bookmark" size={14} filled={n.saved} />{n.saved ? "Saved" : "Save"}</button>
                    {n.url && <a className="btn small" href={n.url} target="_blank" rel="noreferrer"><Icon name="arrow" size={14} />Read</a>}
                  </div>
                </Reveal>
              ))}
            </div>
          ) : (
            <p className="soon"><span className="label">{newsData ? "No stories yet" : "Loading"}</span>{newsData ? `${topic?.name ?? "This topic"} gets stories at 6:50 am on weekdays. Press Run now to search straight away.` : "Fetching your topics."}</p>
          )}
        </Card>

        <Card title="Ad spend" label={ads ? monthName(ads.month, true) : "This month"} className="full" delay={0.05} action={<a className="more" href={href("ad-spend")}>Details</a>}>
          {!ads ? <p className="empty">Loading</p> : ads.clients.length === 0 ? (
            <p className="soon"><span className="label">Start here</span>Upload an export on the <a className="cell-link amber" href={href("ad-spend")}>Ad spend page</a> and your spend and pace appear here.</p>
          ) : (
            <>
              <div className="scroll">
                <table>
                  <thead><tr><th>Client</th><th>Channels</th><th className="num">Spent</th><th className="num">Budget</th><th>Pace</th></tr></thead>
                  <tbody>
                    {ads.clients.map((r, i) => (
                      <tr key={r.id}>
                        <td><a className="cell-link" href={href("clients", r.name)}><strong>{r.name}</strong></a></td>
                        <td className="muted">{r.channels.join(", ") || "None"}</td>
                        <td className="num"><CountUp to={r.spent} prefix={symbol(r.currency)} decimals={2} /></td>
                        <td className="num">{r.budget ? money(r.budget, r.currency) : <a className="cell-link amber" href={href("ad-spend")}>Set budget</a>}</td>
                        <td><PaceCell c={r} expected={ads.expected} showMarker delay={i * 0.08} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button className="pill ghost mt" onClick={() => openChat(`How is ${ads.clients[0].name} pacing?`)}>Ask Jarvis about pace</button>
            </>
          )}
        </Card>
      </div>
    </>
  );
}
