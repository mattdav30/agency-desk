// One place for settings you may want to change.
// Secrets never go here. Use `wrangler secret put`.

export const config = {
  appName: "Agency Desk",
  owner: "Matt",
  timezone: "Australia/Brisbane",

  // Hard monthly cap on paid AI calls, in US dollars.
  monthlySpendCapUsd: 10,

  // Hours ahead of UTC for the timezone above. Brisbane has no daylight saving.
  utcOffsetHours: 10,

  // ---- Jarvis and models (Phase 4) ----
  // Every paid call goes through OpenRouter with one key (the OPENROUTER_API_KEY secret).
  // Defaults chosen on 15 Dec 2026 from live OpenRouter prices. Change any id here.
  // Prices are US$ per million tokens and only used to estimate a cost when OpenRouter sends none.
  models: [
    { id: "auto", label: "Auto" },
    { id: "claude", label: "Claude", openrouter: "anthropic/claude-sonnet-5.5" },
    { id: "gpt6", label: "GPT 6", openrouter: "openai/gpt-6.2-sol" },
    { id: "ollama", label: "Ollama local" },
  ] as { id: string; label: string; openrouter?: string }[],

  prices: {
    "anthropic/claude-haiku-5.5": { in: 0.1, out: 0.5 },
    "anthropic/claude-sonnet-5.5": { in: 2, out: 10 },
    "openai/gpt-6.2-sol": { in: 2, out: 10 },
    "deepseek/deepseek-v4.1-flash": { in: 0.05, out: 0.48 },
  } as Record<string, { in: number; out: number }>,

  // Auto mode picks a model by task type. The first rule that matches the question wins.
  routing: {
    tiers: {
      quick: "anthropic/claude-haiku-5.5",      // short lookups: what is due, how is X pacing
      write: "anthropic/claude-sonnet-5.5",     // drafts, captions, emails, rewrites
      analysis: "openai/gpt-6.2-sol",           // comparing, explaining and planning with numbers
      general: "anthropic/claude-sonnet-5.5",   // everything else
    },
    rules: [
      { task: "write", words: ["write", "draft", "caption", "headline", "email", "reply", "rewrite", "post", "blurb", "summary for", "report for"] },
      { task: "analysis", words: ["why", "compare", "analyse", "analyze", "explain", "plan", "strategy", "recommend", "forecast", "trend", "best way", "should i"] },
      { task: "quick", words: ["what is due", "what's due", "due today", "due this", "how is", "how much", "pacing", "pace", "spent", "budget", "list", "show", "when"] },
    ],
    // Questions of this many words or fewer count as quick when no rule matched.
    quickMaxWords: 8,
    // A second model to try when the first one fails at the provider.
    fallback: "deepseek/deepseek-v4.1-flash",
    // When the month nears the cap, calls move to this model so Jarvis keeps answering.
    cheapest: "anthropic/claude-haiku-5.5",
  },
  maxReplyTokens: 1000,
  historyMessages: 10,
  ollamaUrl: "http://localhost:11434",

  // ---- Phase 5 ----
  // One cron trigger in wrangler.jsonc (every 5 minutes) wakes the Worker. The scheduled handler
  // then decides what runs, using these times. Brisbane is UTC+10 all year.
  jobs: {
    siteEveryMinutes: 5,
    platformEveryMinutes: 15,
    news: { hour: 6, minute: 50, label: "6:50am" },   // weekdays, Brisbane
    digest: { hour: 7, minute: 0, label: "7:00am" },  // weekdays, Brisbane
    // A missed tick can still run its job for this long after the slot time.
    catchUpMinutes: 60,
    // A job shows as overdue after this many missed runs (every 5 and 15 minute jobs)...
    missedRunsBeforeOverdue: 3,
    // ...or this many minutes past the slot (news and digest).
    overdueAfterMinutes: 30,
  },
  // News comes from Google News RSS search, which is free and needs no key.
  newsFeed: "https://news.google.com/rss/search?hl=en-AU&gl=AU&ceid=AU:en&q=",
  newsMaxPicks: 6,
  newsMinPicks: 3,

  // A site counts as down after this many failed checks in a row.
  siteFailsToDown: 2,
  siteTimeoutMs: 10000,

  // Status pages. The Worker reads the first feed that answers.
  // Meta and Google publish public pages. LinkedIn and StackAdapt are checked and reported on the Watch page.
  platforms: [
    { key: "meta", name: "Meta", page: "https://metastatus.com/ads-manager", feeds: ["https://metastatus.com/rss"], only: ["ads reporting", "ads delivery", "ads creation", "ads manager", "marketing api"] },
    { key: "google", name: "Google Ads", page: "https://ads.google.com/status", feeds: ["https://ads.google.com/status/publicfeed", "https://ads.google.com/status/incidents.json"], only: [] },
    { key: "linkedin", name: "LinkedIn", page: "https://www.linkedin-apistatus.com", feeds: [], only: [] },
    { key: "stackadapt", name: "StackAdapt", page: "https://status.stackadapt.com", feeds: [], only: [] },
  ] as { key: string; name: string; page: string; feeds: string[]; only: string[] }[],
} as const;
