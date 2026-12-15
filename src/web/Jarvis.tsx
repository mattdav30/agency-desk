import { useEffect, useRef, useState, type FormEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { config } from "../config";
import { Icon } from "./icons";
import { useApp } from "./ctx";
import { api, type Ads, type ChatMsg, type ChatReply } from "./api";
import { money, monthName } from "./util";
import { paceWord } from "../shared/ads";
import type { Report, Task } from "./api";

const modelNotes: Record<string, string> = {
  auto: "Auto picks the best model for each question. Quick questions use a fast model and longer analysis uses a stronger one.",
  claude: "Claude answers every question until you change the model.",
  gpt6: "GPT 6 answers every question until you change the model.",
  ollama: "Ollama answers on your own PC. Open it first and Jarvis connects.",
};

export function JarvisBar() {
  const { model, setModel, notify, openChat } = useApp();
  const [text, setText] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    openChat(text.trim());
    setText("");
  };
  return (
    <form className="jarvis" onSubmit={submit}>
      <select value={model} onChange={(e) => { setModel(e.target.value); notify(modelNotes[e.target.value]); }} aria-label="Model">
        {config.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
      </select>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask Jarvis" aria-label="Ask Jarvis" />
      <button type="submit" className="icon-btn" aria-label="Open chat"><Icon name="send" /></button>
    </form>
  );
}

type Msg = { role: "user" | "assistant"; text: string; label?: string | null; note?: string };

function answer(q: string, open: Task[], reports: Report[], today: string, model: string, ads: Ads | null): string {
  const s = q.toLowerCase();
  if (s.includes("due") || s.includes("today")) {
    const t = open.filter((x) => !x.dueDate || x.dueDate <= today).map((x) => x.title).join(", ") || "No open tasks";
    const r = reports.filter((x) => x.days === 0 && !x.doneToday).map((x) => `${x.name} for ${x.client || "no client"}${x.at ? " at " + x.at : ""}`).join(", ") || "no reports";
    return `Tasks: ${t}. Reports due today: ${r}.`;
  }
  const hit = ads?.clients.find((c) => c.name.toLowerCase().split(" ").some((w) => w.length > 2 && s.includes(w)));
  if (s.includes("pac") || s.includes("spend") || hit) {
    if (!ads || !ads.clients.length) return "No ad spend is saved yet. Upload an export on the Ad spend page and I can report on pace.";
    const c = hit ?? ads.clients[0];
    const where = `${c.name} has spent ${money(c.spent, c.currency, 2)} in ${monthName(ads.month, true)}`;
    return c.budget ? `${where} of a ${money(c.budget, c.currency)} budget. Pace reads ${paceWord(c.spent, c.budget, ads.expected).toLowerCase()}.` : `${where}. Add a budget on the Ad spend page to see pace.`;
  }
  const label = config.models.find((m) => m.id === model)?.label ?? model;
  return `${label} is selected. Open ended answers go live in Phase 4. Try asking what is due today or how Woodside is pacing.`;
}

const hello: Msg = { role: "assistant", text: "Hi Matt. I am Jarvis. Ask about your clients, tasks, reports or ad spend." };

export function ChatPanel() {
  const { chatOpen, closeChat, chatPrefill, tasks, reports, today, model, ads, ai, refreshAi, ollama, notify } = useApp();
  const [msgs, setMsgs] = useState<Msg[]>([hello]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  // Saved history loads once when the app starts.
  useEffect(() => {
    api<{ messages: ChatMsg[] }>("/chat")
      .then((d) => setMsgs(d.messages.length ? d.messages.map((m) => ({ role: m.role, text: m.content, label: m.label })) : [hello]))
      .catch(() => undefined)
      .finally(() => setLoaded(true));
  }, []);

  const add = (m: Msg) => setMsgs((x) => [...x, m]);

  async function askOllama(q: string, history: Msg[]) {
    const name = ollama.models[0];
    if (!ollama.online || !name) {
      add({ role: "assistant", text: "Ollama is closed right now. Open it on your own PC, then ask again. Pick Auto to use the online models." });
      return;
    }
    const ctx = await api<{ system: string; history: number }>("/ai/context");
    const turns = history.filter((m) => m !== hello).slice(-ctx.history).map((m) => ({ role: m.role, content: m.text }));
    const res = await fetch(`${config.ollamaUrl}/api/chat`, {
      method: "POST",
      body: JSON.stringify({ model: name, stream: false, messages: [{ role: "system", content: ctx.system }, ...turns, { role: "user", content: q }] }),
    });
    if (!res.ok) throw new Error("Ollama could not answer. Check the model is downloaded.");
    const d = (await res.json()) as { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number };
    const reply = (d.message?.content ?? "").replace(/\s*[\u2013\u2014]\s*/g, ", ").trim() || "Ollama sent an empty answer. Try again.";
    add({ role: "assistant", text: reply, label: name });
    api("/chat/log", "POST", { message: q, reply, model: name, tokensIn: d.prompt_eval_count, tokensOut: d.eval_count }).catch(() => undefined);
  }

  const send = async (raw: string) => {
    const q = raw.trim();
    if (!q || busy) return;
    const history = msgs;
    add({ role: "user", text: q });
    setBusy(true);
    try {
      if (model === "ollama") await askOllama(q, history);
      else {
        const r = await api<ChatReply>("/chat", "POST", { message: q, model });
        add({ role: "assistant", text: r.reply, label: r.label, note: r.switched ? "Switched to the lowest cost model to stay inside the monthly limit." : undefined });
        refreshAi();
      }
    } catch (e) {
      const err = e as Error & { code?: string };
      // Without a key, Jarvis still answers the basics from saved data.
      if (err.code === "not_configured" || /needs its key/.test(err.message)) {
        add({ role: "assistant", text: answer(q, tasks.filter((t) => !t.done), reports, today, model, ads), note: "Basic answer from your saved data. Full answers start once the OpenRouter key is added." });
      } else add({ role: "assistant", text: err.message || "That answer needs another try." });
      refreshAi();
    } finally { setBusy(false); input.current?.focus(); }
  };

  useEffect(() => {
    if (!chatOpen || !loaded) return;
    if (chatPrefill) send(chatPrefill);
    input.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatOpen, chatPrefill, loaded]);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs, busy]);
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === "Escape" && chatOpen && closeChat();
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [chatOpen, closeChat]);

  const clear = async () => {
    try { await api("/chat", "DELETE"); setMsgs([hello]); notify("Chat cleared."); }
    catch { notify("The chat is still here. Try clearing again."); }
  };
  const live = ai?.configured ?? false;

  return (
    <AnimatePresence>
      {chatOpen && (
        <motion.aside className="chat" role="dialog" aria-label="Jarvis chat" initial={{ opacity: 0, y: 40, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 30, scale: 0.97 }} transition={{ type: "spring", stiffness: 320, damping: 30 }}>
          <header className="card-head">
            <h2>Jarvis {live && <small className="status on chat-live"><i />Live</small>}</h2>
            <span className="head-actions">
              <button className="pill ghost small" onClick={clear}>Clear</button>
              <button className="icon-btn ghost" onClick={closeChat} aria-label="Close chat"><Icon name="close" /></button>
            </span>
          </header>
          <div className="chat-body">
            {msgs.map((m, i) => (
              <motion.div key={i} className={`msg-wrap ${m.role}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
                <p className={`msg ${m.role}`}>{m.text}</p>
                {m.role === "assistant" && (m.label || m.note) && <span className="msg-meta">{[m.label, m.note].filter(Boolean).join(". ")}</span>}
              </motion.div>
            ))}
            {busy && <p className="msg assistant thinking" aria-label="Jarvis is thinking"><i /><i /><i /></p>}
            <div ref={end} />
          </div>
          <div className="suggest">
            {["What is due today?", "How is Amicus pacing?"].map((q) => <button key={q} className="pill ghost small" onClick={() => send(q)}>{q}</button>)}
          </div>
          <form className="chat-form" onSubmit={(e) => { e.preventDefault(); const q = text; setText(""); send(q); }}>
            <input ref={input} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask Jarvis" aria-label="Message" />
            <button className="icon-btn" aria-label="Send" disabled={busy}><Icon name="send" /></button>
          </form>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
