// Sends one prompt to an AI provider and returns the JSON answer.
// Providers are used in this order (only if their key is in .env):
//   1. Gemini   GEMINI_API_KEY   (GEMINI_MODEL, default gemini-3.5-flash-lite)
//   2. Custom   AI_API_KEY + AI_BASE_URL + AI_MODEL  (any OpenAI-compatible service)
// If the first one fails or is slow (HEDGE_MS), the next one is started and the first answer wins.

const HEDGE_MS = 2500;

const fail = (status, message) => Object.assign(new Error(message), { status });

function parseJson(text) {
  const t = String(text || "").replace(/```json|```/g, "");
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  return JSON.parse(a >= 0 && b > a ? t.slice(a, b + 1) : t);
}

async function readError(res) {
  const body = await res.json().catch(() => ({}));
  const detail = body?.error?.message || body?.message || "";
  return Object.assign(new Error(`HTTP ${res.status}`), { code: res.status, detail: String(detail).slice(0, 200) });
}

async function gemini(prompt, ms) {
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0.6 },
    }),
    signal: AbortSignal.timeout(ms),
  });
  if (!res.ok) throw await readError(res);
  const data = await res.json();
  return parseJson((data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join(""));
}

async function openAiStyle(baseUrl, key, model, prompt, ms, jsonMode) {
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: prompt }],
      temperature: 0.6,
      ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
    }),
    signal: AbortSignal.timeout(ms),
  });
  if (!res.ok) throw await readError(res);
  const data = await res.json();
  return parseJson(data.choices?.[0]?.message?.content);
}

const PROVIDERS = {
  gemini: {
    enabled: () => !!process.env.GEMINI_API_KEY,
    call: gemini,
  },
  custom: {
    enabled: () => !!(process.env.AI_API_KEY && process.env.AI_BASE_URL && process.env.AI_MODEL),
    call: (p, ms) => openAiStyle(process.env.AI_BASE_URL, process.env.AI_API_KEY, process.env.AI_MODEL, p, ms, false),
  },
};

export function activeProviders() {
  const order = (process.env.AI_ORDER || "gemini,custom").split(",").map((s) => s.trim());
  return order.filter((n) => PROVIDERS[n]?.enabled());
}

export function askAI(prompt, ms) {
  const list = activeProviders();
  if (!list.length) {
    return Promise.reject(fail(500, "No AI key found. Add GEMINI_API_KEY to the backend .env file."));
  }

  return new Promise((resolve, reject) => {
    const errors = [];
    const timers = [];
    let started = 0;
    let failed = 0;
    let done = false;

    const finish = (fn, value) => {
      if (done) return;
      done = true;
      timers.forEach(clearTimeout);
      fn(value);
    };

    const launch = () => {
      if (done || started >= list.length) return;
      const name = list[started++];
      if (started < list.length) timers.push(setTimeout(launch, HEDGE_MS)); // slow? also try the next one
      PROVIDERS[name].call(prompt, ms).then(
        (data) => finish(resolve, data),
        (err) => {
          err.provider = name;
          errors.push(err);
          failed++;
          if (failed === list.length) finish(reject, errors);
          else launch(); // failed? try the next one now
        }
      );
    };

    launch();
  });
}

// Turns provider errors into one clear message for the app.
export function explain(list) {
  const e = Array.isArray(list) ? list : [list];
  if (e[0]?.status) return e[0];
  const tried = [...new Set(e.map((x) => x.provider).filter(Boolean))].join(", ");

  console.error("AI error:", e.map((x) => `${x.provider}: ${x.code || x.name} ${x.detail || x.message}`).join(" | "));

  if (e.every((x) => x.name === "TimeoutError" || x.name === "AbortError")) {
    return fail(504, "The AI took too long to answer. Please try again, or try fewer days.");
  }
  if (e.some((x) => x.code === 429)) return fail(429, `The AI is busy right now (${tried}). Wait a minute and try again.`);
  const first = e.find((x) => x.code) || e[0];
  const why = first.detail ? ` ${first.detail}` : first instanceof SyntaxError ? " It sent an unreadable answer." : "";
  return fail(502, `The AI request failed (${tried}${first.code ? `, ${first.code}` : ""}).${why} Check the keys and model names in the backend .env.`);
}